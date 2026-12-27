// src/core/vocabProbe.ts
//
// L2 模块要叫目标仓自己的名字，所以这里先给出一份「候选模块名池」：目录、构建目标、
// README/docs 标题、注册符号四段，全是目标仓里出现过的词。
//
// 只读文件系统（目录结构 / 构建清单 / 文档标题 / 有界 grep），不解析、不 tree-sitter、
// 不建 IR：`cfiwv modules suggest` 走全量解析，在 98k 文件的内核树上跑不动，而一次
// 有界 BFS + 有界读取几秒就够。所有上限（文件条目 / 扫描文件 / 字节 / 时间）都如实写进
// `truncated`：超限的结果只是浅层优先的取样，不能当全量统计用。
//
// 纯 node（fs/path），不碰 vscode：CLI 是入口，测试直接 require 这个模块。

import * as fs from 'node:fs';
import * as path from 'node:path';

export const VOCAB_PROBE_SCHEMA = 'cfiwv-vocab-probe/1';

/** 与 `scripts/canvas-vocab-probe.cjs` 的缺省值一致，CLI 的 --help 直接引用。 */
export const VOCAB_PROBE_DEFAULTS = {
    max: 40,
    maxFiles: 20000,
    maxScan: 5000,
    maxScanBytes: 48 * 1024 * 1024,
    timeBudgetMs: 4000,
} as const;

export interface VocabProbeOptions {
    max?: number;
    maxFiles?: number;
    maxScan?: number;
    maxScanBytes?: number;
    timeBudgetMs?: number;
}

export interface VocabProbeLimits {
    max: number;
    maxFiles: number;
    maxScan: number;
    maxScanBytes: number;
    timeBudgetMs: number;
}

export interface VocabProbeStats {
    filesVisited: number;
    dirsVisited: number;
    dirsTotal: number;
    sourceFiles: number;
    manifestsRead: number;
    manifestBytes: number;
    docFilesRead: number;
    filesScanned: number;
    scanBytes: number;
    elapsedMs: number;
}

export interface VocabProbeDir {
    path: string;
    depth: number;
    files: number;
    manifests: string[];
}

export interface VocabProbeTarget {
    kind: string;
    text: string;
    file: string;
}

export interface VocabProbeHeading {
    level: number;
    text: string;
    file: string;
}

export interface VocabProbeSymbolGroup {
    dir: string;
    count: number;
    names: string[];
}

export interface VocabProbeReport {
    schema: string;
    root: string;
    disclaimer: string;
    limits: VocabProbeLimits;
    stats: VocabProbeStats;
    /** 非空即代表被某个上限截断；每项形如 `walk:max-files` / `scan:time-budget`。 */
    truncated: string[];
    dirs: VocabProbeDir[];
    buildTargets: VocabProbeTarget[];
    headings: VocabProbeHeading[];
    symbols: VocabProbeSymbolGroup[];
}

const DISCLAIMER =
    '候选，不是答案：以下是目标仓自己出现过的词，只用于起名/划分参考；模块划分与命名由人按真实容器/子系统决定。';

// 与 scripts/canvas-size-probe.cjs 保持一致：两支探针对「什么是源文件」的判断必须相同，
// 否则同一棵树在两处给出不同的规模与词汇。
const EXTS = new Set([
    'c', 'cc', 'cpp', 'cxx', 'c++', 'h', 'hh', 'hpp', 'hxx', 'h++', 'inl', 'ipp', 'tpp', 'm', 'mm',
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
    'py', 'go', 'rs', 'java', 'kt', 'kts', 'cs', 'rb', 'php', 'swift', 'scala', 'lua', 'sh', 'bash',
    'zsh', 'sql', 'vue', 'svelte', 'dart', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj', 'groovy', 'pl',
    'jl', 'f', 'f90', 'f95', 'asm', 's',
]);

// 同上：忽略目录集合必须与 canvas-size-probe.cjs 一致。
const IGNORE = new Set([
    '.git', '.hg', '.svn', 'node_modules', 'out', 'dist', 'build', 'build-x86', 'bin', 'obj',
    'target', '.cache', '.cfiwv', '.vscode', '.idea', 'third_party', 'thirdparty', 'third-party',
    'external', 'vendor', 'deps', '__pycache__', '.venv', 'venv', 'env', 'coverage', '.next',
    '.nuxt', 'logs', 'tmp', '.tmp', '.gradle', '.mvn', 'cmake-build-debug', 'cmake-build-release',
]);

const DOC_DIRS = new Set(['docs', 'doc', 'documentation']);
const DOC_EXTS = new Set(['md', 'markdown', 'mdx', 'rst', 'txt', 'adoc']);

const MANIFEST_KINDS = new Map<string, string>([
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

const WALK_BUDGET_RATIO = 0.5; // 遍历最多吃掉一半时间预算，剩下的留给读取/扫描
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

// --- 小工具 -----------------------------------------------------------------

function isSourceFile(name: string): boolean {
    const dot = name.lastIndexOf('.');
    if (dot <= 0) return false;
    return EXTS.has(name.slice(dot + 1).toLowerCase());
}

function extOf(name: string): string {
    const dot = name.lastIndexOf('.');
    return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function manifestKind(name: string): string | null {
    const kind = MANIFEST_KINDS.get(name);
    if (kind) return kind;
    if (/\.pro$/i.test(name)) return 'qmake';
    return null;
}

function isReadmeName(name: string): boolean {
    return /^readme/i.test(name);
}

function isDocFileName(name: string): boolean {
    return DOC_EXTS.has(extOf(name));
}

function clip(text: string): string {
    const clean = String(text).replace(/\s+/g, ' ').trim();
    if (clean.length <= MAX_TEXT_LEN) return clean;
    return clean.slice(0, MAX_TEXT_LEN - 3) + '...';
}

interface CappedRead {
    buffer: Buffer;
    size: number;
    read: number;
}

/** 只读前 capBytes 字节：内核树里单个生成文件就能把时间预算吃光。 */
function readCapped(file: string, capBytes: number): CappedRead | null {
    let fd: number;
    try {
        fd = fs.openSync(file, 'r');
    } catch {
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
    } catch {
        return null;
    } finally {
        try {
            fs.closeSync(fd);
        } catch {
            /* ignore */
        }
    }
}

function looksBinary(buffer: Buffer, read: number): boolean {
    const head = Math.min(read, 8000);
    if (head <= 0) return false;
    const index = buffer.indexOf(0);
    return index >= 0 && index < head;
}

/** 目录按前两级归组（kernel/power/suspend/core.c → kernel/power）：符号按子系统聚才有词可挑。 */
function groupKey(relDir: string): string {
    if (!relDir) return '.';
    const parts = relDir.split('/');
    return parts.slice(0, 2).join('/');
}

// --- 有界目录遍历（BFS：浅层优先，预算内覆盖面最大）-------------------------

interface DirRecord {
    path: string;
    depth: number;
    files: number;
    manifests: Set<string>;
}

interface ManifestRef {
    file: string;
    rel: string;
    dir: string;
    depth: number;
    kind: string;
}

interface DocRef {
    file: string;
    rel: string;
    kind: 'readme' | 'docs';
}

interface ScanRef {
    file: string;
    rel: string;
    dir: string;
}

interface WalkResult {
    dirs: Map<string, DirRecord>;
    manifests: ManifestRef[];
    docFiles: DocRef[];
    scanCandidates: ScanRef[];
    truncated: string[];
}

function walkTree(root: string, limits: VocabProbeLimits, walkDeadline: number, stats: VocabProbeStats): WalkResult {
    const dirs = new Map<string, DirRecord>();
    const manifests: ManifestRef[] = [];
    const docFiles: DocRef[] = [];
    const scanCandidates: ScanRef[] = [];
    const truncated: string[] = [];

    const ensureDir = (rel: string, depth: number): DirRecord => {
        let record = dirs.get(rel);
        if (!record) {
            record = { path: rel || '.', depth, files: 0, manifests: new Set<string>() };
            dirs.set(rel, record);
        }
        return record;
    };

    const bumpSource = (relDir: string): void => {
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
    let stopped: string | null = null;

    while (cursor < queue.length) {
        if (stats.filesVisited >= limits.maxFiles) {
            stopped = 'max-files';
            break;
        }
        // 目录数沿用文件条目的上限：脚本原本如此，保持一致以免两处口径分叉。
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

        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(item.dir, { withFileTypes: true });
        } catch {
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

type Extractor = (text: string, file: string, sink: VocabProbeTarget[]) => void;

function pushTarget(sink: VocabProbeTarget[], kind: string, text: string, file: string): void {
    const clean = clip(text);
    if (!clean) return;
    sink.push({ kind, text: clean, file });
}

function extractMake(text: string, file: string, sink: VocabProbeTarget[]): void {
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

function extractKconfig(text: string, file: string, sink: VocabProbeTarget[]): void {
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

function extractCMake(text: string, file: string, sink: VocabProbeTarget[]): void {
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
        if (count >= MAX_TARGETS_PER_FILE) return;
        const m = /^[ \t]*(add_library|add_executable|add_subdirectory|project)[ \t]*\([ \t]*([A-Za-z0-9_.:+-]+)/i.exec(raw);
        if (!m) continue;
        count += 1;
        pushTarget(sink, 'cmake', `${m[1]} ${m[2]}`, file);
    }
}

function extractNpm(text: string, file: string, sink: VocabProbeTarget[]): void {
    let pkg: any;
    try {
        pkg = JSON.parse(text);
    } catch {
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

function extractGoMod(text: string, file: string, sink: VocabProbeTarget[]): void {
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

function extractCargo(text: string, file: string, sink: VocabProbeTarget[]): void {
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

function extractMeson(text: string, file: string, sink: VocabProbeTarget[]): void {
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
        if (count >= MAX_TARGETS_PER_FILE) return;
        const m = /^[ \t]*(project|library|shared_library|static_library|executable|subdir|dependency)[ \t]*\([ \t]*['"]([^'"]+)['"]/.exec(raw);
        if (!m) continue;
        count += 1;
        pushTarget(sink, 'meson', `${m[1]} ${m[2]}`, file);
    }
}

function extractQmake(text: string, file: string, sink: VocabProbeTarget[]): void {
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
        if (count >= MAX_TARGETS_PER_FILE) return;
        const m = /^[ \t]*(TARGET|TEMPLATE|SUBDIRS|QT)[ \t]*(\+?=)[ \t]*(.+)$/.exec(raw);
        if (!m) continue;
        count += 1;
        pushTarget(sink, 'qmake', `${m[1]} ${m[2]} ${m[3].trim()}`, file);
    }
}

const EXTRACTORS: Record<string, Extractor> = {
    make: extractMake,
    kconfig: extractKconfig,
    cmake: extractCMake,
    npm: extractNpm,
    gomod: extractGoMod,
    cargo: extractCargo,
    meson: extractMeson,
    qmake: extractQmake,
};

function collectBuildTargets(
    manifests: ManifestRef[],
    deadline: number,
    stats: VocabProbeStats,
): { targets: VocabProbeTarget[]; truncated: string[] } {
    const targets: VocabProbeTarget[] = [];
    const truncated: string[] = [];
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

    // 同一个目标在很多 Makefile 里重复出现，去重后保留第一次出现的文件，候选池才不至于被一个词刷屏。
    const seen = new Set<string>();
    const unique: VocabProbeTarget[] = [];
    for (const target of targets) {
        const key = target.kind + '\u0000' + target.text;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(target);
    }
    return { targets: unique, truncated };
}

// --- README / docs 标题 -----------------------------------------------------

function collectHeadings(
    docFiles: DocRef[],
    deadline: number,
    stats: VocabProbeStats,
): { headings: VocabProbeHeading[]; truncated: string[] } {
    const headings: VocabProbeHeading[] = [];
    const truncated: string[] = [];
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
        let fence: string | null = null;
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

    const seen = new Set<string>();
    const unique: VocabProbeHeading[] = [];
    for (const heading of headings) {
        const key = heading.level + '\u0000' + heading.text;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(heading);
    }
    return { headings: unique, truncated };
}

// --- 注册符号（有界 grep，按目录归组）---------------------------------------

const SYMBOL_PATTERNS: { kind: string; re: RegExp; group: number }[] = [
    { kind: 'initcall', re: /\b(?:module_init|module_exit|subsys_initcall|device_initcall|fs_initcall|arch_initcall|postcore_initcall|core_initcall|security_initcall|console_initcall|late_initcall|early_initcall|rootfs_initcall|__initcall)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)/g, group: 1 },
    { kind: 'export', re: /\bEXPORT_SYMBOL(?:_[A-Z0-9]+)?\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)/g, group: 1 },
    { kind: 'define', re: /\bDEFINE_([A-Z0-9_]+)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)/g, group: 2 },
    { kind: 'register', re: /\b(register_[A-Za-z0-9_]+)\s*\(/g, group: 1 },
];

function scanSymbols(
    candidates: ScanRef[],
    limits: VocabProbeLimits,
    deadline: number,
    stats: VocabProbeStats,
): { symbols: VocabProbeSymbolGroup[]; truncated: string[] } {
    const groups = new Map<string, Map<string, number>>(); // dir -> Map(name -> count)
    const truncated: string[] = [];
    let scanned = 0;
    let bytes = 0;
    let stopped: string | null = null;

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
            bucket = new Map<string, number>();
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

    const result: VocabProbeSymbolGroup[] = [];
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

// --- 入口 -------------------------------------------------------------------

function resolveLimits(options: VocabProbeOptions): { ok: true; limits: VocabProbeLimits } | { ok: false; reason: string } {
    const limits: VocabProbeLimits = { ...VOCAB_PROBE_DEFAULTS };
    const keys: (keyof VocabProbeOptions)[] = ['max', 'maxFiles', 'maxScan', 'maxScanBytes', 'timeBudgetMs'];
    for (const key of keys) {
        const raw = options[key];
        if (raw === undefined) continue;
        if (!Number.isInteger(raw) || raw < 1) {
            return { ok: false, reason: `参数错误：${key} 需要正整数` };
        }
        limits[key] = raw;
    }
    return { ok: true, limits };
}

export function probeVocab(
    root: string,
    options: VocabProbeOptions = {},
): { ok: true; report: VocabProbeReport } | { ok: false; reason: string } {
    if (typeof root !== 'string' || root.trim() === '') {
        return { ok: false, reason: '目标目录路径为空：需要目标工程根目录' };
    }
    const resolved = resolveLimits(options);
    if (!resolved.ok) return { ok: false, reason: resolved.reason };
    const limits = resolved.limits;

    const target = path.resolve(root);
    let stat: fs.Stats;
    try {
        stat = fs.statSync(target);
    } catch {
        return { ok: false, reason: '目标目录不存在或不可读：确认 --root 指向目标工程根目录（不是插件仓）' };
    }
    if (!stat.isDirectory()) {
        return { ok: false, reason: '目标路径不是目录：--root 需要指向工程根目录' };
    }

    const started = Date.now();
    const deadline = started + limits.timeBudgetMs;
    const walkDeadline = started + Math.max(200, Math.floor(limits.timeBudgetMs * WALK_BUDGET_RATIO));
    const stats: VocabProbeStats = {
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

    const walked = walkTree(target, limits, walkDeadline, stats);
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

    const report: VocabProbeReport = {
        schema: VOCAB_PROBE_SCHEMA,
        root: target,
        disclaimer: DISCLAIMER,
        limits,
        stats,
        truncated: walked.truncated.concat(built.truncated, docs.truncated, scanned.truncated),
        dirs: chosen.map((record) => ({
            path: record.path,
            depth: record.depth,
            files: record.files,
            manifests: [...record.manifests].sort(),
        })),
        buildTargets: built.targets.slice(0, limits.max),
        headings: docs.headings.slice(0, limits.max),
        symbols: scanned.symbols.slice(0, limits.max).map((group) => ({
            dir: group.dir,
            count: group.count,
            names: group.names.slice(0, SYMBOLS_PER_DIR_SHOWN),
        })),
    };

    return { ok: true, report };
}

function padEnd(text: string, width: number): string {
    return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

/** 脚本 `canvas-vocab-probe.cjs` 打印的人读文本（不含结尾换行）。 */
export function formatVocabProbe(report: VocabProbeReport): string {
    const lines: string[] = [];
    lines.push(`canvas-vocab-probe: ${report.root}`);
    lines.push('候选模块名池（目标仓自己的词汇，候选不是答案）');
    lines.push('');

    lines.push('目录（按源文件数）:');
    if (report.dirs.length === 0) {
        lines.push('  （无：没扫到带源文件或构建清单的目录，确认 --root 是否指到了工程根目录）');
    } else {
        const width = Math.min(40, report.dirs.reduce((max, dir) => Math.max(max, dir.path.length), 0));
        for (const dir of report.dirs) {
            const manifests = dir.manifests.length ? `  [${dir.manifests.join(', ')}]` : '';
            lines.push(`  ${padEnd(dir.path, width)}  ${dir.files} files${manifests}`);
        }
    }
    lines.push('');

    lines.push('构建目标:');
    if (report.buildTargets.length === 0) {
        lines.push('  （无：没读到 Makefile/Kbuild/Kconfig/CMakeLists.txt/package.json/go.mod/Cargo.toml/meson.build/*.pro）');
    } else {
        for (const target of report.buildTargets) lines.push(`  ${target.text}`);
    }
    lines.push('');

    lines.push('README/docs 标题:');
    if (report.headings.length === 0) {
        lines.push('  （无：没找到 README* 或 docs/** 的 H1/H2）');
    } else {
        for (const heading of report.headings) lines.push(`  ${'#'.repeat(heading.level)} ${heading.text}`);
    }
    lines.push('');

    lines.push('注册符号（按目录）:');
    if (report.symbols.length === 0) {
        lines.push('  （无：扫描范围内没有 module_init / subsys_initcall / EXPORT_SYMBOL / DEFINE_ / register_*）');
    } else {
        for (const group of report.symbols) {
            const shown = group.names.slice(0, SYMBOLS_PER_DIR_SHOWN).join(', ');
            const more = group.count > SYMBOLS_PER_DIR_SHOWN ? `, …（另 ${group.count - SYMBOLS_PER_DIR_SHOWN} 个）` : '';
            lines.push(`  ${group.dir}: ${shown}${more}`);
        }
    }
    lines.push('');

    lines.push('== 统计 ==');
    const stats = report.stats;
    lines.push(`访问文件条目 ${stats.filesVisited} · 源文件 ${stats.sourceFiles} · 目录 ${stats.dirsVisited}/${stats.dirsTotal}`);
    lines.push(`读构建清单 ${stats.manifestsRead} 个 · 读文档 ${stats.docFilesRead} 个 · grep 源文件 ${stats.filesScanned} 个（${stats.scanBytes} 字节）`);
    lines.push(`用时 ${stats.elapsedMs} ms（预算 ${report.limits.timeBudgetMs} ms）`);
    if (report.truncated.length) {
        lines.push(`截断: ${report.truncated.join(' / ')}（结果按浅层优先顺序取样，不是全量统计）`);
    }
    lines.push('');
    lines.push('以上全是候选，不是答案：模块划分与命名按目标仓的真实容器/子系统定，');
    lines.push('不要退回 宿主层 / 功能层 / 支撑层 这类 CFIWV 通用带名。');
    return lines.join('\n');
}
