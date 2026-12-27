#!/usr/bin/env node
// canvas-size-probe.cjs
// 统计目标目录的源文件数与顶层目录，输出规模档（小/中/大）与 references/02 里对应的建议区间。
//
//   node scripts/canvas-size-probe.cjs --root <dir>
//   node scripts/canvas-size-probe.cjs --help
//
// 纯 Node（>=18），无第三方依赖。退出码：0 正常；2 参数/路径错误。
'use strict';

const fs = require('fs');
const path = require('path');

const EXTS = new Set([
    'c', 'cc', 'cpp', 'cxx', 'c++', 'h', 'hh', 'hpp', 'hxx', 'h++', 'inl', 'ipp', 'tpp', 'm', 'mm',
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
    'py', 'go', 'rs', 'java', 'kt', 'kts', 'cs', 'rb', 'php', 'swift', 'scala', 'lua', 'sh', 'bash',
    'zsh', 'sql', 'vue', 'svelte', 'dart', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj', 'groovy', 'pl',
    'jl', 'f', 'f90', 'f95', 'asm', 's',
]);

const IGNORE = new Set([
    '.git', '.hg', '.svn', 'node_modules', 'out', 'dist', 'build', 'build-x86', 'bin', 'obj',
    'target', '.cache', '.cfiwv', '.vscode', '.idea', 'third_party', 'thirdparty', 'third-party',
    'external', 'vendor', 'deps', '__pycache__', '.venv', 'venv', 'env', 'coverage', '.next',
    '.nuxt', 'logs', 'tmp', '.tmp', '.gradle', '.mvn', 'cmake-build-debug', 'cmake-build-release',
]);

const TIERS = [
    { id: 'small', label: '小', ranges: { L2: '2–4', L1: '4–8', L0: '15–30', EDGE: '15–40' } },
    { id: 'medium', label: '中', ranges: { L2: '4–8', L1: '8–16', L0: '25–60', EDGE: '25–60' } },
    { id: 'large', label: '大', ranges: { L2: '8–15', L1: '16–30', L0: '60–120', EDGE: '60–150' } },
];

function usage() {
    console.log(`canvas-size-probe — 源文件/目录统计 → 规模档 + 建议区间

用法:
  node scripts/canvas-size-probe.cjs --root <dir>
  node scripts/canvas-size-probe.cjs --help

说明:
  统计 <dir> 下的源文件数（按常见扩展名）与顶层目录数，给出规模档与
  references/02-规模与预算.md 里的 L2/L1/L0/边建议区间。
  区间是护栏不是配额：模块数 = 真实容器/子系统数。

  --root 指向目标工程根目录（不是插件仓）。
  默认忽略 .git / node_modules / out / build / dist / bin / obj / target /
  third_party / vendor / deps / .cfiwv 等构建与依赖目录，也不跟随软链。

退出码: 0 正常；2 参数或路径错误。`);
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--help' || arg === '-h') {
            out.help = true;
        } else if (arg === '--root') {
            out.root = argv[i + 1];
            i += 1;
        } else if (arg.startsWith('--root=')) {
            out.root = arg.slice('--root='.length);
        } else {
            console.error(`canvas-size-probe: 未知参数 ${arg}`);
            console.error('提示: 用 --help 看用法');
            process.exit(2);
        }
    }
    return out;
}

function isSourceFile(name) {
    const dot = name.lastIndexOf('.');
    if (dot <= 0) return false;
    return EXTS.has(name.slice(dot + 1).toLowerCase());
}

function scan(root) {
    const topDirs = [];
    const byTopDir = new Map();
    const byExt = new Map();
    let files = 0;

    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || IGNORE.has(entry.name)) continue;
        topDirs.push(entry.name);
        byTopDir.set(entry.name, 0);
    }
    topDirs.sort((a, b) => a.localeCompare(b));

    const walk = (dir, top) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isSymbolicLink()) continue; // 不跟随软链：避免环与重复计数
            if (entry.isDirectory()) {
                if (entry.name.startsWith('.') || IGNORE.has(entry.name)) continue;
                walk(full, top);
                continue;
            }
            if (!entry.isFile() || !isSourceFile(entry.name)) continue;
            files += 1;
            const ext = entry.name.slice(entry.name.lastIndexOf('.') + 1).toLowerCase();
            byExt.set(ext, (byExt.get(ext) || 0) + 1);
            if (top) byTopDir.set(top, (byTopDir.get(top) || 0) + 1);
        }
    };

    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (entry.name.startsWith('.') || IGNORE.has(entry.name)) continue;
            walk(path.join(root, entry.name), entry.name);
        } else if (entry.isFile() && isSourceFile(entry.name)) {
            files += 1;
            const ext = entry.name.slice(entry.name.lastIndexOf('.') + 1).toLowerCase();
            byExt.set(ext, (byExt.get(ext) || 0) + 1);
        }
    }

    return { root, files, topDirs, byTopDir, byExt };
}

function tierFor(files) {
    if (files < 50) return TIERS[0];
    if (files <= 500) return TIERS[1];
    return TIERS[2];
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        usage();
        process.exit(0);
    }
    if (!args.root) {
        console.error('canvas-size-probe: 缺少 --root <dir>');
        console.error('提示: 用 --help 看用法');
        process.exit(2);
    }
    const root = path.resolve(args.root);
    let stat;
    try {
        stat = fs.statSync(root);
    } catch {
        console.error(`canvas-size-probe: --root ${root} 不存在或不可读`);
        process.exit(2);
    }
    if (!stat.isDirectory()) {
        console.error(`canvas-size-probe: --root ${root} 不是目录`);
        process.exit(2);
    }

    const result = scan(root);
    const tier = tierFor(result.files);
    const extList = [...result.byExt.entries()].sort((a, b) => b[1] - a[1]);
    const topList = [...result.byTopDir.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    console.log(`canvas-size-probe: ${root}`);
    console.log('');
    console.log('== 统计 ==');
    console.log(`源文件      ${result.files} 个`);
    console.log(`顶层目录    ${result.topDirs.length} 个${result.topDirs.length ? `：${result.topDirs.join(' / ')}` : ''}`);
    if (topList.length) {
        const shown = topList
            .slice(0, 12)
            .map(([name, count]) => `${name} ${count}`)
            .join(' · ');
        const more = topList.length > 12 ? ` · …（另 ${topList.length - 12} 个）` : '';
        console.log(`目录源文件  ${shown}${more}`);
    }
    if (extList.length) {
        const shown = extList
            .slice(0, 10)
            .map(([ext, count]) => `.${ext} ${count}`)
            .join(' · ');
        const more = extList.length > 10 ? ` · …（另 ${extList.length - 10} 种扩展名）` : '';
        console.log(`扩展名分布  ${shown}${more}`);
    }
    if (result.files === 0) {
        console.log('注意: 没扫到源文件，确认 --root 是否指到了工程根目录');
    }
    console.log('');
    console.log(`== 规模档：${tier.label}（${tier.id}）==`);
    console.log('参考区间（references/02-规模与预算.md）：');
    console.log(`  L2 模块   ${tier.ranges.L2}`);
    console.log(`  L1 构件   ${tier.ranges.L1}`);
    console.log(`  L0 节点   ${tier.ranges.L0}`);
    console.log(`  L0 边     ${tier.ranges.EDGE}`);
    console.log('');
    console.log('区间是护栏，不是配额：模块数 = 真实容器/子系统数。');
    console.log('checker 也按同一档位区间判 BUDGET-*（只是 warn）；不要为消 warn 删真实模块/节点。');
    process.exit(0);
}

main();
