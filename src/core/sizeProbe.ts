// src/core/sizeProbe.ts
//
// Size tier of a target repo: how many source files it has and which top-level
// directories they live in, mapped to the L2/L1/L0/edge ranges that
// `references/02-规模与预算.md` gives as guardrails. The agent runs this before drawing so
// it knows which budget band it is in — the ranges are guardrails, not quotas.
//
// It reads nothing but the directory tree: no parsing, no IR, no facts layer, so it answers
// in milliseconds even on a tree `cfiwv index` could not finish.
//
// Pure node (fs/path) on purpose: the CLI bundle must stay free of `vscode`, and this has
// to work on a repo this process never parsed.

import * as fs from 'node:fs';
import * as path from 'node:path';

/** Source-file extensions counted as "code" — same set the vocab probe uses. */
const EXTS = new Set([
    'c', 'cc', 'cpp', 'cxx', 'c++', 'h', 'hh', 'hpp', 'hxx', 'h++', 'inl', 'ipp', 'tpp', 'm', 'mm',
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
    'py', 'go', 'rs', 'java', 'kt', 'kts', 'cs', 'rb', 'php', 'swift', 'scala', 'lua', 'sh', 'bash',
    'zsh', 'sql', 'vue', 'svelte', 'dart', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj', 'groovy', 'pl',
    'jl', 'f', 'f90', 'f95', 'asm', 's',
]);

/** Build output, dependencies and VCS metadata: counting them says nothing about size. */
const IGNORE = new Set([
    '.git', '.hg', '.svn', 'node_modules', 'out', 'dist', 'build', 'build-x86', 'bin', 'obj',
    'target', '.cache', '.cfiwv', '.vscode', '.idea', 'third_party', 'thirdparty', 'third-party',
    'external', 'vendor', 'deps', '__pycache__', '.venv', 'venv', 'env', 'coverage', '.next',
    '.nuxt', 'logs', 'tmp', '.tmp', '.gradle', '.mvn', 'cmake-build-debug', 'cmake-build-release',
]);

export interface SizeTier {
    id: 'small' | 'medium' | 'large';
    label: string;
    ranges: { L2: string; L1: string; L0: string; EDGE: string };
}

const TIERS: SizeTier[] = [
    { id: 'small', label: '小', ranges: { L2: '2–4', L1: '4–8', L0: '15–30', EDGE: '15–40' } },
    { id: 'medium', label: '中', ranges: { L2: '4–8', L1: '8–16', L0: '25–60', EDGE: '25–60' } },
    { id: 'large', label: '大', ranges: { L2: '8–15', L1: '16–30', L0: '60–120', EDGE: '60–150' } },
];

export interface SizeProbeResult {
    root: string;
    files: number;
    topDirs: string[];
    byTopDir: Array<{ dir: string; files: number }>;
    byExt: Array<{ ext: string; files: number }>;
    tier: SizeTier;
}

export type SizeProbeOutcome = { ok: true; result: SizeProbeResult } | { ok: false; reason: string };

function isSourceFile(name: string): boolean {
    const dot = name.lastIndexOf('.');
    if (dot <= 0) {
        return false;
    }
    return EXTS.has(name.slice(dot + 1).toLowerCase());
}

/** Count source files under `root` with the same filter `probeSize` uses. */
export function countSourceFiles(root: string): number {
    return scan(root).files;
}

function tierFor(files: number): SizeTier {
    if (files < 50) {
        return TIERS[0];
    }
    if (files <= 500) {
        return TIERS[1];
    }
    return TIERS[2];
}

function scan(root: string): { files: number; topDirs: string[]; byTopDir: Map<string, number>; byExt: Map<string, number> } {
    const topDirs: string[] = [];
    const byTopDir = new Map<string, number>();
    const byExt = new Map<string, number>();
    let files = 0;

    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
            continue;
        }
        if (entry.name.startsWith('.') || IGNORE.has(entry.name)) {
            continue;
        }
        topDirs.push(entry.name);
        byTopDir.set(entry.name, 0);
    }
    topDirs.sort((a, b) => a.localeCompare(b));

    const count = (name: string, top: string | undefined): void => {
        files += 1;
        const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
        byExt.set(ext, (byExt.get(ext) || 0) + 1);
        if (top) {
            byTopDir.set(top, (byTopDir.get(top) || 0) + 1);
        }
    };

    const walk = (dir: string, top: string): void => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            // A symlink is not followed: it would double-count a shared tree or loop forever.
            if (entry.isSymbolicLink()) {
                continue;
            }
            if (entry.isDirectory()) {
                if (entry.name.startsWith('.') || IGNORE.has(entry.name)) {
                    continue;
                }
                walk(path.join(dir, entry.name), top);
                continue;
            }
            if (!entry.isFile() || !isSourceFile(entry.name)) {
                continue;
            }
            count(entry.name, top);
        }
    };

    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (entry.name.startsWith('.') || IGNORE.has(entry.name)) {
                continue;
            }
            walk(path.join(root, entry.name), entry.name);
        } else if (entry.isFile() && isSourceFile(entry.name)) {
            count(entry.name, undefined);
        }
    }

    return { files, topDirs, byTopDir, byExt };
}

/**
 * Probe `root`. Refusals never echo the caller's path back: the agent prints this text, and
 * a machine layout is not something a map's reader needs.
 */
export function probeSize(root: string): SizeProbeOutcome {
    let stat: fs.Stats;
    try {
        stat = fs.statSync(root);
    } catch {
        return { ok: false, reason: 'root 不存在或不可读' };
    }
    if (!stat.isDirectory()) {
        return { ok: false, reason: 'root 不是目录' };
    }
    const scanned = scan(root);
    return {
        ok: true,
        result: {
            root: path.resolve(root),
            files: scanned.files,
            topDirs: scanned.topDirs,
            byTopDir: [...scanned.byTopDir.entries()]
                .map(([dir, files]) => ({ dir, files }))
                .sort((a, b) => b.files - a.files || a.dir.localeCompare(b.dir)),
            byExt: [...scanned.byExt.entries()]
                .map(([ext, files]) => ({ ext, files }))
                .sort((a, b) => b.files - a.files || a.ext.localeCompare(b.ext)),
            tier: tierFor(scanned.files),
        },
    };
}

export function formatSizeProbe(result: SizeProbeResult): string {
    const lines: string[] = [];
    lines.push(`size-probe: ${result.root}`);
    lines.push('');
    lines.push('== 统计 ==');
    lines.push(`源文件      ${result.files} 个`);
    lines.push(`顶层目录    ${result.topDirs.length} 个${result.topDirs.length ? `：${result.topDirs.join(' / ')}` : ''}`);
    if (result.byTopDir.length) {
        const shown = result.byTopDir.slice(0, 12).map((item) => `${item.dir} ${item.files}`).join(' · ');
        const more = result.byTopDir.length > 12 ? ` · …（另 ${result.byTopDir.length - 12} 个）` : '';
        lines.push(`目录源文件  ${shown}${more}`);
    }
    if (result.byExt.length) {
        const shown = result.byExt.slice(0, 10).map((item) => `.${item.ext} ${item.files}`).join(' · ');
        const more = result.byExt.length > 10 ? ` · …（另 ${result.byExt.length - 10} 种扩展名）` : '';
        lines.push(`扩展名分布  ${shown}${more}`);
    }
    if (result.files === 0) {
        lines.push('注意: 没扫到源文件，确认 --root 是否指到了工程根目录');
    }
    lines.push('');
    lines.push(`== 规模档：${result.tier.label}（${result.tier.id}）==`);
    lines.push('参考区间（references/02-规模与预算.md）：');
    lines.push(`  L2 模块   ${result.tier.ranges.L2}`);
    lines.push(`  L1 构件   ${result.tier.ranges.L1}`);
    lines.push(`  L0 节点   ${result.tier.ranges.L0}`);
    lines.push(`  L0 边     ${result.tier.ranges.EDGE}`);
    lines.push('');
    lines.push('区间是护栏，不是配额：模块数 = 真实容器/子系统数。');
    lines.push('checker 也按同一档位区间判 BUDGET-*（只是 warn）；不要为消 warn 删真实模块/节点。');
    return lines.join('\n');
}
