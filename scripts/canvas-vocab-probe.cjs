#!/usr/bin/env node
// canvas-vocab-probe.cjs
// 目标仓自己的词汇探针（fs-only）：给 AI 一份「候选模块名池」，让它用目标仓自己的词
// 命名 L2 模块，而不是退回 CFIWV 的通用带名（宿主层 / 功能层 / 支撑层 …）。
//
//   node scripts/canvas-vocab-probe.cjs --root <target> [--json] [--max 40]
//                                       [--max-files 20000] [--max-scan 5000]
//                                       [--max-scan-bytes 50331648] [--time-budget 4000]
//   node scripts/canvas-vocab-probe.cjs --help
//
// 只读目录结构 / 构建清单 / README 标题 / 有界 grep：**不解析、不 tree-sitter、不建 IR**。
// `cfiwv modules suggest` 走 buildFacts（全量解析），在 98k 文件的内核树上跑不动；
// 这个探针用一次有界 BFS 目录遍历 + 有界读取，几秒内出结果。
//
// 输出四段：目录（按源文件数 + 是否带构建清单）、构建目标、README/docs 标题、注册符号（按目录）。
// **全部是候选，不是答案**：模块划分与命名由人按目标仓的真实容器/子系统决定。
//
// 纯 Node，无第三方依赖。退出码：0 正常；2 参数/路径错误。
'use strict';

const fs = require('fs');
const path = require('path');

// 与 canvas-size-probe.cjs 一致的源文件扩展名
const EXTS = new Set([
    'c', 'cc', 'cpp', 'cxx', 'c++', 'h', 'hh', 'hpp', 'hxx', 'h++', 'inl', 'ipp', 'tpp', 'm', 'mm',
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
    'py', 'go', 'rs', 'java', 'kt', 'kts', 'cs', 'rb', 'php', 'swift', 'scala', 'lua', 'sh', 'bash',
    'zsh', 'sql', 'vue', 'svelte', 'dart', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj', 'groovy', 'pl',
    'jl', 'f', 'f90', 'f95', 'asm', 's',
]);

// 与 canvas-size-probe.cjs 一致的忽略目录
const IGNORE = new Set([
    '.git', '.hg', '.svn', 'node_modules', 'out', 'dist', 'build', 'build-x86', 'bin', 'obj',
    'target', '.cache', '.cfiwv', '.vscode', '.idea', 'third_party', 'thirdparty', 'third-party',
    'external', 'vendor', 'deps', '__pycache__', '.venv', 'venv', 'env', 'coverage', '.next',
    '.nuxt', 'logs', 'tmp', '.tmp', '.gradle', '.mvn', 'cmake-build-debug', 'cmake-build-release',
]);

// 文档目录（README 之外，项目自己的说明文字）
const DOC_DIRS = new Set(['docs', 'doc', 'documentation']);
const DOC_EXTS = new Set(['md', 'markdown', 'mdx', 'rst', 'txt', 'adoc']);

// 构建清单文件名 → 种类
const MANIFEST_KINDS = new Map([
    ['Makefile', 'make'],
    ['makefile', 'make'],
    ['GNUmakefile', 'make'],
    ['Kbuild', 'make'],
    ['Kconfig', 'kconfig'],
    ['CMakeLists.txt', 'cmake'],
    ['package.json', 'npm'],
    ['go.mod', 'gomod'],
    ['Cargo.toml', 'cargo'],
    ['meson.build', 'meson'],
]);

// 界（全部有界，保证 98k 文件的树也能几秒内跑完）
const DEFAULT_MAX = 40;
const DEFAULT_MAX_FILES = 20000;
const DEFAULT_MAX_SCAN = 5000;
const DEFAULT_MAX_SCAN_BYTES = 48 * 1024 * 1024;
const DEFAULT_TIME_BUDGET_MS = 4000;
const WALK_BUDGET_RATIO = 0.5; // 目录遍历最多吃掉一半时间预算，剩下的留给读取/扫描
const PER_FILE_BYTES = 256 * 1024;
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_FILES = 400;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_DOC_FILES = 200;
const MAX_HEADINGS_PER_FILE = 40;
const MAX_TARGETS_PER_FILE = 60;
const MAX_SYMBOLS_PER_DIR = 200;
const SYMBOLS_PER_DIR_SHOWN = 12;
const MAX_TEXT_LEN = 160;

function usage() {
    console.log(`canvas-vocab-probe — 目标仓自己的词汇 → 候选模块名池（候选，不是答案）

用法:
  node scripts/canvas-vocab-probe.cjs --root <dir> [选项]
  node scripts/canvas-vocab-probe.cjs --help

说明:
  只读文件系统（目录结构 / 构建清单 / README 标题 / 有界 grep），不解析、不建 IR，
  所以在 98k 文件的内核树上也只要几秒（\x60cfiwv modules suggest\x60 要全量解析，跑不动）。
  输出四段候选：目录、构建目标、README/docs 标题、注册符号（按目录）。
  --root 指向目标工程根目录（不是插件仓）。

选项:
  --root <dir>            目标仓根目录（必填）
  --json                  输出结构化 JSON（四段 + 统计 + 截断原因）
  --max N                 每段最多打印/输出多少条（默认 ${DEFAULT_MAX}）
  --max-files N           目录遍历最多访问多少个文件条目（默认 ${DEFAULT_MAX_FILES}）
  --max-scan N            注册符号 grep 最多扫多少个源文件（默认 ${DEFAULT_MAX_SCAN}）
  --max-scan-bytes N      注册符号 grep 最多读多少字节（默认 ${DEFAULT_MAX_SCAN_BYTES}）
  --time-budget <ms>      总时间预算，超时即截断（默认 ${DEFAULT_TIME_BUDGET_MS}）
  --help, -h              显示本帮助

候选，不是答案:
  目录 / 构建目标 / 标题 / 注册符号都只是目标仓出现过的词，用来起名和划分模块；
  模块数与命名要按目标仓的真实容器/子系统定，不要退回 宿主层/功能层/支撑层 这类通用带名。

退出码: 0 正常；2 参数或路径错误。`);
}

function fail(message) {
    console.error(`canvas-vocab-probe: ${message}`);
    console.error('提示: 用 --help 看用法');
    process.exit(2);
}

function parsePositiveInt(name, raw) {
    const text = String(raw).trim();
    if (!/^\d+$/.test(text)) fail(`--${name} 需要正整数（收到 ${JSON.stringify(raw)}）`);
    const value = Number(text);
    if (value < 1) fail(`--${name} 需要正整数（收到 ${JSON.stringify(raw)}）`);
    return value;
}

function parseArgs(argv) {
    const flags = new Set(['help', 'h', 'json']);
    const values = new Set(['root', 'max', 'max-files', 'max-scan', 'max-scan-bytes', 'time-budget']);
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const token = argv[i];
        if (token === '-h') {
            out.h = true;
            continue;
        }
        if (!token.startsWith('--')) fail(`无法识别的参数 ${JSON.stringify(token)}`);
        const body = token.slice(2);
        const eq = body.indexOf('=');
        const name = eq >= 0 ? body.slice(0, eq) : body;
        if (flags.has(name)) {
            if (eq >= 0) fail(`--${name} 不接受取值`);
            out[name] = true;
            continue;
        }
        if (!values.has(name)) fail(`未知选项 --${name}`);
        let value = eq >= 0 ? body.slice(eq + 1) : argv[i + 1];
        if (eq < 0) i += 1;
        if (value === undefined || value === '' || (eq < 0 && value.startsWith('--'))) {
            fail(`--${name} 需要一个值`);
        }
        out[name] = value;
    }
    return out;
}

// --- 小工具 -----------------------------------------------------------------

function isSourceFile(name) {
    const dot = name.lastIndexOf('.');
    if (dot <= 0) return false;
    return EXTS.has(name.slice(dot + 1).toLowerCase());
}

function extOf(name) {
    const dot = name.lastIndexOf('.');
    return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function manifestKind(name) {
    const kind = MANIFEST_KINDS.get(name);
    if (kind) return kind;
    if (/\.pro$/i.test(name)) return 'qmake';
    return null;
}

function isReadmeName(name) {
    return /^readme/i.test(name);
}

function isDocFileName(name) {
    return DOC_EXTS.has(extOf(name));
}

function clip(text) {
    const clean = String(text).replace(/\s+/g, ' ').trim();
    if (clean.length <= MAX_TEXT_LEN) return clean;
    return clean.slice(0, MAX_TEXT_LEN - 3) + '...';
}

/** 只读文件前 capBytes 字节；返回 { buffer, size, read } 或 null。 */
function readCapped(file, capBytes) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
    } catch (error) {
        return null;
    }
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) return null;
        const len = Math.min(stat.size, capBytes);
        if (len <= 0) return { buffer: Buffer.alloc(0), size: stat.size, read: 0 };
        const buffer = Buffer.allocUnsafe(len);
        let total = 0;
        while (total < len) {
            const n = fs.readSync(fd, buffer, total, len - total, total);
            if (n <= 0) break;
            total += n;
        }
        return { buffer, size: stat.size, read: total };
    } catch (error) {
        return null;
    } finally {
        try {
            fs.closeSync(fd);
        } catch (error) {
            /* ignore */
        }
    }
}

function looksBinary(buffer, read) {
    const head = Math.min(read, 8000);
    if (head <= 0) return false;
    const index = buffer.indexOf(0);
    return index >= 0 && index < head;
}

/** 目录按前两级归组（kernel/power/suspend/core.c → kernel/power）。 */
function groupKey(relDir) {
    if (!relDir) return '.';
    const parts = relDir.split('/');
    return parts.slice(0, 2).join('/');
}

// --- 有界目录遍历（BFS：浅层优先，预算内覆盖面最大）-------------------------

function walkTree(root, limits, walkDeadline, stats) {
    const dirs = new Map(); // rel -> { path, depth, files, manifests:Set }
    const manifests = [];
    const docFiles = [];
    const scanCandidates = [];
    const truncated = [];

    const ensureDir = (rel, depth) => {
        let record = dirs.get(rel);
        if (!record) {
            record = { path: rel || '.', depth, files: 0, manifests: new Set() };
            dirs.set(rel, record);
        }
        return record;
    };

    const bumpSource = (relDir) => {
        if (!relDir) return;
        const parts = relDir.split('/');
        const top = Math.min(parts.length, 2);
        for (let i = 1; i <= top; i += 1) {
            const record = dirs.get(parts.slice(0, i).join('/'));
            if (record) record.files += 1;
        }
    };

    const queue = [{ dir: root, rel: '', depth: 0 }];
    ensureDir('', 0);
    let cursor = 0;
    let stopped = null;

    while (cursor < queue.length) {
        if (stats.filesVisited >= limits.maxFiles) {
            stopped = 'max-files';
            break;
        }
        if (stats.dirsVisited >= limits.maxFiles) {
            stopped = 'max-dirs';
            break;
        }
        if (Date.now() > walkDeadline) {
            stopped = 'time-budget';
            break;
        }
        const item = queue[cursor];
        cursor += 1;
        stats.dirsVisited += 1;

        let entries;
        try {
            entries = fs.readdirSync(item.dir, { withFileTypes: true });
        } catch (error) {
            continue;
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const record = ensureDir(item.rel, item.depth);

        for (const entry of entries) {
            if (stats.filesVisited >= limits.maxFiles) {
                stopped = stopped || 'max-files';
                break;
            }
            const name = entry.name;
            if (entry.isSymbolicLink()) continue; // 不跟随软链：避免环与重复计数
            if (entry.isDirectory()) {
                if (name.startsWith('.') || IGNORE.has(name)) continue;
                const childRel = item.rel ? item.rel + '/' + name : name;
                ensureDir(childRel, item.depth + 1);
                queue.push({ dir: path.join(item.dir, name), rel: childRel, depth: item.depth + 1 });
                continue;
            }
            if (!entry.isFile()) continue;
            stats.filesVisited += 1;

            const full = path.join(item.dir, name);
            const rel = item.rel ? item.rel + '/' + name : name;

            const kind = manifestKind(name);
            if (kind) {
                record.manifests.add(name);
                manifests.push({ file: full, rel, dir: item.rel, depth: item.depth, kind });
            }

            const readme = isReadmeName(name) && item.depth <= 3 && (isDocFileName(name) || extOf(name) === '');
            const doc = !readme && item.depth >= 1 && item.depth <= 2
                && DOC_DIRS.has(item.rel.split('/')[0].toLowerCase()) && isDocFileName(name);
            if (readme || doc) {
                docFiles.push({ file: full, rel, kind: readme ? 'readme' : 'docs' });
            }

            if (isSourceFile(name)) {
                stats.sourceFiles += 1;
                bumpSource(item.rel);
                scanCandidates.push({ file: full, rel, dir: item.rel });
            }
        }
        if (stopped) break;
    }

    if (cursor < queue.length || stopped) truncated.push('walk:' + (stopped || 'max-files'));
    stats.dirsTotal = dirs.size;
    return { dirs, manifests, docFiles, scanCandidates, truncated };
}

// --- 构建目标抽取 -----------------------------------------------------------

function pushTarget(sink, kind, text, file) {
    const clean = clip(text);
    if (!clean) return;
    sink.push({ kind, text: clean, file });
}

function extractMake(text, file, sink) {
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
        if (count >= MAX_TARGETS_PER_FILE) return;
        const line = raw.replace(/\\\s*$/, '');
        const m = /^[ \t]*((?:obj|lib|hostprogs|hostprogs-y|targets|modules|dtb|always)[A-Za-z0-9_]*)(-\$\(([A-Za-z0-9_]+)\)|-(?:y|m|n))?[ \t]*([:+?]?=)[ \t]*(.*)$/.exec(line);
        if (!m) continue;
        const value = m[5].replace(/#.*$/, '').trim();
        if (!value) continue;
        count += 1;
        pushTarget(sink, 'make', `${m[1]}${m[2] || ''} ${m[4]} ${value}`, file);
    }
}

function extractKconfig(text, file, sink) {
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
        if (count >= MAX_TARGETS_PER_FILE) return;
        const line = raw.replace(/#.*$/, '');
        let m = /^[ \t]*menu[ \t]+"?([^"\n]+?)"?[ \t]*$/.exec(line);
        if (m) {
            count += 1;
            pushTarget(sink, 'kconfig-menu', `menu "${m[1].trim()}"`, file);
            continue;
        }
        m = /^[ \t]*source[ \t]+"?([^"\n]+?)"?[ \t]*$/.exec(line);
        if (m) {
            count += 1;
            pushTarget(sink, 'kconfig-source', `source "${m[1].trim()}"`, file);
            continue;
        }
        m = /^[ \t]*config[ \t]+([A-Za-z0-9_]+)[ \t]*$/.exec(line);
        if (m) {
            count += 1;
            pushTarget(sink, 'kconfig-config', `config ${m[1]}`, file);
        }
    }
}

function extractCMake(text, file, sink) {
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
        if (count >= MAX_TARGETS_PER_FILE) return;
        const m = /^[ \t]*(add_library|add_executable|add_subdirectory|project)[ \t]*\([ \t]*([A-Za-z0-9_.:+-]+)/i.exec(raw);
        if (!m) continue;
        count += 1;
        pushTarget(sink, 'cmake', `${m[1]} ${m[2]}`, file);
    }
}

function extractNpm(text, file, sink) {
    let pkg;
    try {
        pkg = JSON.parse(text);
    } catch (error) {
        return;
    }
    if (!pkg || typeof pkg !== 'object') return;
    if (typeof pkg.name === 'string') pushTarget(sink, 'npm', `package name: ${pkg.name}`, file);
    if (typeof pkg.main === 'string') pushTarget(sink, 'npm', `main: ${pkg.main}`, file);
    if (typeof pkg.exports === 'string') {
        pushTarget(sink, 'npm', `exports: ${pkg.exports}`, file);
    } else if (pkg.exports && typeof pkg.exports === 'object') {
        for (const key of Object.keys(pkg.exports).slice(0, MAX_TARGETS_PER_FILE)) {
            pushTarget(sink, 'npm', `exports[${key}]`, file);
        }
    }
    if (pkg.scripts && typeof pkg.scripts === 'object') {
        for (const key of Object.keys(pkg.scripts).slice(0, MAX_TARGETS_PER_FILE)) {
            const value = typeof pkg.scripts[key] === 'string' ? pkg.scripts[key] : '';
            pushTarget(sink, 'npm', `scripts.${key} = ${value}`, file);
        }
    }
    const workspaces = Array.isArray(pkg.workspaces)
        ? pkg.workspaces
        : (pkg.workspaces && Array.isArray(pkg.workspaces.packages) ? pkg.workspaces.packages : []);
    for (const item of workspaces.slice(0, MAX_TARGETS_PER_FILE)) {
        pushTarget(sink, 'npm', `workspace: ${item}`, file);
    }
}

function extractGoMod(text, file, sink) {
    let requires = 0;
    let inRequire = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\/\/.*$/, '').trim();
        if (!line) continue;
        if (/^require[ \t]*\(/.test(line)) {
            inRequire = true;
            continue;
        }
        if (inRequire && line === ')') {
            inRequire = false;
            continue;
        }
        let m = /^module[ \t]+(\S+)/.exec(line);
        if (m) {
            pushTarget(sink, 'go', `module ${m[1]}`, file);
            continue;
        }
        m = /^require[ \t]+(\S+)([ \t]+\S+)?/.exec(line);
        if (m) {
            if (requires < 12) {
                requires += 1;
                pushTarget(sink, 'go', `require ${m[1]}${m[2] || ''}`, file);
            }
            continue;
        }
        if (inRequire && requires < 12) {
            const parts = line.split(/\s+/);
            requires += 1;
            pushTarget(sink, 'go', `require ${parts[0]}${parts[1] ? ' ' + parts[1] : ''}`, file);
        }
    }
}

function extractCargo(text, file, sink) {
    let section = '';
    let deps = 0;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/#[^"']*$/, '').trim();
        if (!line) continue;
        const sec = /^\[\[?([A-Za-z0-9_.-]+)\]\]?$/.exec(line);
        if (sec) {
            section = sec[1];
            continue;
        }
        const named = /^name[ \t]*=[ \t]*"([^"]+)"/.exec(line);
        if (named && (section === '' || section === 'package' || section === 'bin' || section === 'lib')) {
            pushTarget(sink, 'cargo', `${section || 'package'} name = ${named[1]}`, file);
            continue;
        }
        if (/^(dependencies|dev-dependencies|build-dependencies)$/.test(section) && deps < 12) {
            const key = /^([A-Za-z0-9_.-]+)[ \t]*=/.exec(line);
            if (key) {
                deps += 1;
                pushTarget(sink, 'cargo-dep', `dep ${key[1]}`, file);
            }
        }
    }
}

function extractMeson(text, file, sink) {
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
        if (count >= MAX_TARGETS_PER_FILE) return;
        const m = /^[ \t]*(project|library|shared_library|static_library|executable|subdir|dependency)[ \t]*\([ \t]*['"]([^'"]+)['"]/.exec(raw);
        if (!m) continue;
        count += 1;
        pushTarget(sink, 'meson', `${m[1]} ${m[2]}`, file);
    }
}

function extractQmake(text, file, sink) {
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
        if (count >= MAX_TARGETS_PER_FILE) return;
        const m = /^[ \t]*(TARGET|TEMPLATE|SUBDIRS|QT)[ \t]*(\+?=)[ \t]*(.+)$/.exec(raw);
        if (!m) continue;
        count += 1;
        pushTarget(sink, 'qmake', `${m[1]} ${m[2]} ${m[3].trim()}`, file);
    }
}

const EXTRACTORS = {
    make: extractMake,
    kconfig: extractKconfig,
    cmake: extractCMake,
    npm: extractNpm,
    gomod: extractGoMod,
    cargo: extractCargo,
    meson: extractMeson,
    qmake: extractQmake,
};

function collectBuildTargets(manifests, deadline, stats) {
    const targets = [];
    const truncated = [];
    let bytes = 0;
    let read = 0;
    for (const manifest of manifests) {
        if (read >= MAX_MANIFEST_FILES) {
            truncated.push('build:max-manifests');
            break;
        }
        if (bytes >= MAX_MANIFEST_BYTES) {
            truncated.push('build:max-bytes');
            break;
        }
        if (Date.now() > deadline) {
            truncated.push('build:time-budget');
            break;
        }
        const got = readCapped(manifest.file, PER_FILE_BYTES);
        if (!got || got.read === 0) continue;
        if (looksBinary(got.buffer, got.read)) continue;
        read += 1;
        bytes += got.read;
        const text = got.buffer.toString('utf8', 0, got.read);
        const extractor = EXTRACTORS[manifest.kind];
        if (extractor) extractor(text, manifest.rel, targets);
    }
    stats.manifestsRead = read;
    stats.manifestBytes = bytes;

    // 去重（同一个目标在很多 Makefile 里重复出现），保留第一次出现的文件
    const seen = new Set();
    const unique = [];
    for (const target of targets) {
        const key = target.kind + '\u0000' + target.text;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(target);
    }
    return { targets: unique, truncated };
}

// --- README / docs 标题 -----------------------------------------------------

function collectHeadings(docFiles, deadline, stats) {
    const headings = [];
    const truncated = [];
    let read = 0;
    for (const doc of docFiles) {
        if (read >= MAX_DOC_FILES) {
            truncated.push('docs:max-files');
            break;
        }
        if (Date.now() > deadline) {
            truncated.push('docs:time-budget');
            break;
        }
        const got = readCapped(doc.file, PER_FILE_BYTES);
        if (!got || got.read === 0) continue;
        if (looksBinary(got.buffer, got.read)) continue;
        read += 1;
        const text = got.buffer.toString('utf8', 0, got.read);
        const lines = text.split(/\r?\n/);
        let perFile = 0;
        let fence = null;
        for (let i = 0; i < lines.length; i += 1) {
            if (perFile >= MAX_HEADINGS_PER_FILE) break;
            const line = lines[i];
            // 代码围栏里的 `# 注释` 不是标题：跳过，别把 shell 注释当成项目词汇
            const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
            if (fenceMatch) {
                const marker = fenceMatch[1][0];
                if (fence === null) fence = marker;
                else if (fence === marker) fence = null;
                continue;
            }
            if (fence !== null) continue;
            const atx = /^(#{1,2})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
            if (atx) {
                perFile += 1;
                headings.push({ level: atx[1].length, text: clip(atx[2]), file: doc.rel });
                continue;
            }
            const next = lines[i + 1];
            if (!next || !line.trim()) continue;
            if (/^=+[ \t]*$/.test(next)) {
                perFile += 1;
                headings.push({ level: 1, text: clip(line), file: doc.rel });
                i += 1;
            } else if (/^-+[ \t]*$/.test(next) && !/^[-*+ ][ \t]/.test(line)) {
                perFile += 1;
                headings.push({ level: 2, text: clip(line), file: doc.rel });
                i += 1;
            }
        }
    }
    stats.docFilesRead = read;

    const seen = new Set();
    const unique = [];
    for (const heading of headings) {
        const key = heading.level + '\u0000' + heading.text;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(heading);
    }
    return { headings: unique, truncated };
}

// --- 注册符号（有界 grep，按目录归组）---------------------------------------

const SYMBOL_PATTERNS = [
    { kind: 'initcall', re: /\b(?:module_init|module_exit|subsys_initcall|device_initcall|fs_initcall|arch_initcall|postcore_initcall|core_initcall|security_initcall|console_initcall|late_initcall|early_initcall|rootfs_initcall|__initcall)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)/g, group: 1 },
    { kind: 'export', re: /\bEXPORT_SYMBOL(?:_[A-Z0-9]+)?\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)/g, group: 1 },
    { kind: 'define', re: /\bDEFINE_([A-Z0-9_]+)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)/g, group: 2 },
    { kind: 'register', re: /\b(register_[A-Za-z0-9_]+)\s*\(/g, group: 1 },
];

function scanSymbols(candidates, limits, deadline, stats) {
    const groups = new Map(); // dir -> Map(name -> count)
    const truncated = [];
    let scanned = 0;
    let bytes = 0;
    let stopped = null;

    for (const candidate of candidates) {
        if (scanned >= limits.maxScan) {
            stopped = 'max-scan';
            break;
        }
        if (bytes >= limits.maxScanBytes) {
            stopped = 'max-scan-bytes';
            break;
        }
        if (Date.now() > deadline) {
            stopped = 'time-budget';
            break;
        }
        const got = readCapped(candidate.file, PER_FILE_BYTES);
        if (!got || got.read === 0) continue;
        if (got.size > MAX_SCAN_FILE_BYTES) continue;
        if (looksBinary(got.buffer, got.read)) continue;
        scanned += 1;
        bytes += got.read;
        const text = got.buffer.toString('utf8', 0, got.read);
        const dirKey = groupKey(candidate.dir);
        let bucket = groups.get(dirKey);
        if (!bucket) {
            bucket = new Map();
            groups.set(dirKey, bucket);
        }
        for (const pattern of SYMBOL_PATTERNS) {
            pattern.re.lastIndex = 0;
            let match = pattern.re.exec(text);
            while (match) {
                const name = match[pattern.group];
                if (name && bucket.size < MAX_SYMBOLS_PER_DIR) {
                    bucket.set(name, (bucket.get(name) || 0) + 1);
                }
                match = pattern.re.exec(text);
            }
        }
    }
    if (stopped) truncated.push('scan:' + stopped);
    stats.filesScanned = scanned;
    stats.scanBytes = bytes;

    const result = [];
    for (const [dir, bucket] of groups) {
        if (bucket.size === 0) continue;
        const names = [...bucket.entries()]
            .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
            .map((entry) => entry[0]);
        result.push({ dir, count: names.length, names });
    }
    result.sort((a, b) => b.count - a.count || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
    return { symbols: result, truncated };
}

// --- 输出 -------------------------------------------------------------------

function padEnd(text, width) {
    return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

function renderText(payload) {
    const lines = [];
    lines.push(`canvas-vocab-probe: ${payload.root}`);
    lines.push('候选模块名池（目标仓自己的词汇，候选不是答案）');
    lines.push('');

    lines.push('目录（按源文件数）:');
    if (payload.dirs.length === 0) {
        lines.push('  （无：没扫到带源文件或构建清单的目录，确认 --root 是否指到了工程根目录）');
    } else {
        const width = Math.min(40, payload.dirs.reduce((max, dir) => Math.max(max, dir.path.length), 0));
        for (const dir of payload.dirs) {
            const manifests = dir.manifests.length ? `  [${dir.manifests.join(', ')}]` : '';
            lines.push(`  ${padEnd(dir.path, width)}  ${dir.files} files${manifests}`);
        }
    }
    lines.push('');

    lines.push('构建目标:');
    if (payload.buildTargets.length === 0) {
        lines.push('  （无：没读到 Makefile/Kbuild/Kconfig/CMakeLists.txt/package.json/go.mod/Cargo.toml/meson.build/*.pro）');
    } else {
        for (const target of payload.buildTargets) lines.push(`  ${target.text}`);
    }
    lines.push('');

    lines.push('README/docs 标题:');
    if (payload.headings.length === 0) {
        lines.push('  （无：没找到 README* 或 docs/** 的 H1/H2）');
    } else {
        for (const heading of payload.headings) lines.push(`  ${'#'.repeat(heading.level)} ${heading.text}`);
    }
    lines.push('');

    lines.push('注册符号（按目录）:');
    if (payload.symbols.length === 0) {
        lines.push('  （无：扫描范围内没有 module_init / subsys_initcall / EXPORT_SYMBOL / DEFINE_ / register_*）');
    } else {
        for (const group of payload.symbols) {
            const shown = group.names.slice(0, SYMBOLS_PER_DIR_SHOWN).join(', ');
            const more = group.count > SYMBOLS_PER_DIR_SHOWN ? `, …（另 ${group.count - SYMBOLS_PER_DIR_SHOWN} 个）` : '';
            lines.push(`  ${group.dir}: ${shown}${more}`);
        }
    }
    lines.push('');

    lines.push('== 统计 ==');
    const stats = payload.stats;
    lines.push(`访问文件条目 ${stats.filesVisited} · 源文件 ${stats.sourceFiles} · 目录 ${stats.dirsVisited}/${stats.dirsTotal}`);
    lines.push(`读构建清单 ${stats.manifestsRead} 个 · 读文档 ${stats.docFilesRead} 个 · grep 源文件 ${stats.filesScanned} 个（${stats.scanBytes} 字节）`);
    lines.push(`用时 ${stats.elapsedMs} ms（预算 ${payload.limits.timeBudgetMs} ms）`);
    if (payload.truncated.length) {
        lines.push(`截断: ${payload.truncated.join(' / ')}（结果按浅层优先顺序取样，不是全量统计）`);
    }
    lines.push('');
    lines.push('以上全是候选，不是答案：模块划分与命名按目标仓的真实容器/子系统定，');
    lines.push('不要退回 宿主层 / 功能层 / 支撑层 这类 CFIWV 通用带名。');
    return lines.join('\n');
}

// --- main -------------------------------------------------------------------

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help || args.h) {
        usage();
        process.exitCode = 0;
        return;
    }
    if (!args.root) fail('缺少 --root <dir>');
    const root = path.resolve(args.root);
    let stat;
    try {
        stat = fs.statSync(root);
    } catch (error) {
        fail(`--root ${root} 不存在或不可读`);
    }
    if (!stat.isDirectory()) fail(`--root ${root} 不是目录`);

    const limits = {
        max: args.max === undefined ? DEFAULT_MAX : parsePositiveInt('max', args.max),
        maxFiles: args['max-files'] === undefined ? DEFAULT_MAX_FILES : parsePositiveInt('max-files', args['max-files']),
        maxScan: args['max-scan'] === undefined ? DEFAULT_MAX_SCAN : parsePositiveInt('max-scan', args['max-scan']),
        maxScanBytes: args['max-scan-bytes'] === undefined
            ? DEFAULT_MAX_SCAN_BYTES
            : parsePositiveInt('max-scan-bytes', args['max-scan-bytes']),
        timeBudgetMs: args['time-budget'] === undefined
            ? DEFAULT_TIME_BUDGET_MS
            : parsePositiveInt('time-budget', args['time-budget']),
    };

    const started = Date.now();
    const deadline = started + limits.timeBudgetMs;
    const walkDeadline = started + Math.max(200, Math.floor(limits.timeBudgetMs * WALK_BUDGET_RATIO));
    const stats = {
        filesVisited: 0,
        dirsVisited: 0,
        dirsTotal: 0,
        sourceFiles: 0,
        manifestsRead: 0,
        manifestBytes: 0,
        docFilesRead: 0,
        filesScanned: 0,
        scanBytes: 0,
        elapsedMs: 0,
    };

    const walked = walkTree(root, limits, deadline, walkDeadline, stats);
    const built = collectBuildTargets(walked.manifests, deadline, stats);
    const docs = collectHeadings(walked.docFiles, deadline, stats);
    const scanned = scanSymbols(walked.scanCandidates, limits, deadline, stats);
    stats.elapsedMs = Date.now() - started;

    const allDirs = [...walked.dirs.values()]
        .filter((record) => record.depth >= 1 && record.depth <= 2 && (record.files > 0 || record.manifests.size > 0))
        .sort((a, b) => b.files - a.files || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    // 顶层与二级目录各占一半名额：内核这种树里 drivers/ 的源文件数会把所有 drivers/xxx 挤出窗口，
    // 而真正能拿来起模块名的是二级目录（kernel/power、drivers/base/power）。不足的一侧由另一侧补齐。
    const chosenTop = allDirs.filter((record) => record.depth === 1).slice(0, Math.ceil(limits.max / 2));
    const chosen = chosenTop.concat(
        allDirs.filter((record) => record.depth === 2).slice(0, Math.max(0, limits.max - chosenTop.length)),
    );
    if (chosen.length < limits.max) {
        const used = new Set(chosen.map((record) => record.path));
        for (const record of allDirs) {
            if (chosen.length >= limits.max) break;
            if (used.has(record.path)) continue;
            used.add(record.path);
            chosen.push(record);
        }
    }
    chosen.sort((a, b) => b.files - a.files || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const dirList = chosen.map((record) => ({
        path: record.path,
        depth: record.depth,
        files: record.files,
        manifests: [...record.manifests].sort(),
    }));

    const payload = {
        schema: 'cfiwv-vocab-probe/1',
        root,
        disclaimer: '候选，不是答案：以下是目标仓自己出现过的词，只用于起名/划分参考；模块划分与命名由人按真实容器/子系统决定。',
        limits,
        stats,
        truncated: walked.truncated.concat(built.truncated, docs.truncated, scanned.truncated),
        dirs: dirList,
        buildTargets: built.targets.slice(0, limits.max),
        headings: docs.headings.slice(0, limits.max),
        symbols: scanned.symbols.slice(0, limits.max).map((group) => ({
            dir: group.dir,
            count: group.count,
            names: group.names.slice(0, SYMBOLS_PER_DIR_SHOWN),
        })),
    };

    if (args.json) {
        process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
        process.exitCode = 0;
        return;
    }
    process.stdout.write(renderText(payload) + '\n');
    process.exitCode = 0;
}

main();
