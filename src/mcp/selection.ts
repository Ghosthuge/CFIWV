// src/mcp/selection.ts
// The "which node did the user point at" hand-off between the VS Code canvas and the MCP
// server. The canvas writes two files:
//
//   <workspace>/.cfiwv/local/ai-selection.json   (per project, gitignored)
//   ~/.cfiwv/ai-selection.json                  (most recent selection, carries the root)
//
// The server reads them to answer `cfiwv_selected_node`, so this module is a trust
// boundary as well as a file format:
// - a root is only accepted when it is an existing directory containing `.cfiwv/groups.yaml`;
// - the file is validated field by field (unknown fields are ignored);
// - writes are atomic (tmp file + rename), the directory is 0700 and the file 0600;
// - the MCP tools never call the write side; only the extension does.
//
// Pure Node (no `vscode`, no network): unit-testable and safe to bundle into the CLI.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Version of the selection file contract. */
export const SELECTION_VERSION = 1;
/** File name used inside `.cfiwv/local/` and `~/.cfiwv/`. */
export const SELECTION_FILE = 'ai-selection.json';
/** Workspace-relative path of the per-project selection file (POSIX, for docs/tests). */
export const WORKSPACE_SELECTION_REL = '.cfiwv/local/ai-selection.json';
/** Selection files are tiny; anything bigger is not one of ours. */
export const MAX_SELECTION_BYTES = 64 * 1024;

/**
 * One selection hand-off. `sym` is a canvas id (`function:…` / `method:…` / `group:<id>`);
 * an empty `sym` means "nothing is selected" (the MCP server reports that instead of
 * returning a stale node).
 */
export interface SelectionRecord {
    v: typeof SELECTION_VERSION;
    /** Canonical absolute workspace root (also stored globally, so MCP knows where to look). */
    root: string;
    /** Selected canvas node id, or `''` when the canvas has no single-node selection. */
    sym: string;
    /** Hash of the map the selection was made against (informational; staleness is detected). */
    mapHash: string;
    /** Canvas level the user was looking at. */
    level: number;
    /** ISO-8601 timestamp written by the extension. */
    updatedAt: string;
}

export type RootResult = { ok: true; root: string } | { ok: false; reason: string };

/**
 * The home directory that owns `~/.cfiwv/ai-selection.json`.
 *
 * The extension host runs with `HOME=/root`, but a process launched as
 * `wsl.exe -d … -- /root/.local/bin/cfiwv-mcp mcp serve` inherits the Windows `HOME`
 * value (`/` in this setup): libuv then reports `os.homedir() === '/'`, which would put
 * the server's global selection at `/.cfiwv/ai-selection.json` while the extension wrote
 * `/root/.cfiwv/ai-selection.json`. Both sides must agree, so a `/`/empty HOME falls back
 * to the passwd home (`os.userInfo().homedir`). Tests override HOME with a temp directory.
 */
export function defaultHome(): string {
    const envHome = typeof process.env.HOME === 'string' ? process.env.HOME.trim() : '';
    if (envHome.length > 0 && envHome !== '/' && path.isAbsolute(envHome)) {
        return envHome;
    }
    try {
        const homedir = os.userInfo().homedir;
        if (typeof homedir === 'string' && homedir.length > 0) {
            return homedir;
        }
    } catch {
        // No passwd entry (rare containers): fall through to the platform answer.
    }
    return os.homedir();
}

/** `~/.cfiwv` (the home directory is overridable for tests and for the CLI). */
export function globalSelectionDir(home: string = defaultHome()): string {
    return path.join(home, '.cfiwv');
}

/** `~/.cfiwv/ai-selection.json`. */
export function globalSelectionPath(home: string = defaultHome()): string {
    return path.join(globalSelectionDir(home), SELECTION_FILE);
}

/** `<root>/.cfiwv/local/ai-selection.json`. */
export function workspaceSelectionPath(root: string): string {
    return path.join(path.resolve(root), '.cfiwv', 'local', SELECTION_FILE);
}

/**
 * Resolve a root to a canonical absolute path and prove it is a CFIWV workspace.
 * Refusals never include the caller-supplied path in the reason: the MCP server turns
 * them into `isError` text, which must not leak a machine layout.
 */
export function validateRoot(root: unknown): RootResult {
    if (typeof root !== 'string' || root.trim().length === 0 || root.includes('\u0000')) {
        return { ok: false, reason: '工作区 root 无效' };
    }
    const resolved = path.resolve(root.trim());
    let stat: fs.Stats;
    try {
        stat = fs.statSync(resolved);
    } catch {
        return { ok: false, reason: '工作区 root 不存在或不可读' };
    }
    if (!stat.isDirectory()) {
        return { ok: false, reason: '工作区 root 不是目录' };
    }
    let canonical = resolved;
    try {
        canonical = fs.realpathSync(resolved);
    } catch {
        return { ok: false, reason: '工作区 root 不可读' };
    }
    const groups = path.join(canonical, '.cfiwv', 'groups.yaml');
    try {
        if (!fs.statSync(groups).isFile()) {
            return { ok: false, reason: '工作区缺少 .cfiwv/groups.yaml' };
        }
    } catch {
        return { ok: false, reason: '工作区缺少 .cfiwv/groups.yaml' };
    }
    return { ok: true, root: canonical };
}

/** Structural validation; unknown fields are ignored, malformed ones reject the file. */
export function isSelectionRecord(value: unknown): value is SelectionRecord {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    if (record.v !== SELECTION_VERSION) {
        return false;
    }
    if (typeof record.root !== 'string' || record.root.length === 0 || !path.isAbsolute(record.root)) {
        return false;
    }
    if (typeof record.sym !== 'string' || record.sym.length > 500 || /[\r\n\u0000]/.test(record.sym)) {
        return false;
    }
    if (typeof record.mapHash !== 'string' || record.mapHash.length > 128) {
        return false;
    }
    if (typeof record.level !== 'number' || !Number.isFinite(record.level) || record.level < 0 || record.level > 10) {
        return false;
    }
    if (typeof record.updatedAt !== 'string' || record.updatedAt.length === 0 || record.updatedAt.length > 40) {
        return false;
    }
    return true;
}

export type SelectionReadResult =
    | { ok: true; record: SelectionRecord }
    | { ok: false; reason: 'missing' | 'unreadable' | 'invalid' };

/** Read + validate one selection file. Never throws. */
export function readSelectionFile(file: string): SelectionReadResult {
    let raw: string;
    try {
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_SELECTION_BYTES) {
            return { ok: false, reason: 'invalid' };
        }
        raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return { ok: false, reason: code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { ok: false, reason: 'invalid' };
    }
    return isSelectionRecord(parsed) ? { ok: true, record: parsed } : { ok: false, reason: 'invalid' };
}

/**
 * Write one selection file atomically: a private temp file in the same directory, then
 * `rename`. The parent directory is created 0700 and re-chmodded, so a pre-existing
 * `.cfiwv/local` cannot leave the file world-readable.
 */

/**
 * M1: a repository can commit `.cfiwv/local` as a symlink to an arbitrary directory.
 * `mkdirSync(recursive)` would follow it and the old `chmodSync` would retarget it. Walk
 * every component below a trusted base with lstat and refuse symlinks/non-directories.
 */
function assertSafeDirUnderBase(dir: string, base: string): void {
    const baseReal = fs.realpathSync(path.resolve(base));
    const target = path.resolve(dir);
    const rel = path.relative(baseReal, target);
    if (rel === '') {
        return;
    }
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error('selection path escapes its workspace');
    }
    let current = baseReal;
    for (const part of rel.split(path.sep)) {
        if (part.length === 0) {
            continue;
        }
        current = path.join(current, part);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(current);
        } catch {
            fs.mkdirSync(current, { mode: 0o700 });
            stat = fs.lstatSync(current);
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            throw new Error('selection directory contains a symlink or non-directory');
        }
    }
}

export function writeSelectionFile(file: string, record: SelectionRecord, base: string): void {
    if (!isSelectionRecord(record)) {
        throw new Error('refusing to write an invalid selection record');
    }
    const dir = path.dirname(file);
    assertSafeDirUnderBase(dir, base);
    const body = `${JSON.stringify(record, null, 2)}\n`;
    const tmp = path.join(dir, `.${SELECTION_FILE}.${process.pid}.${Date.now().toString(36)}.tmp`);
    try {
        fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, file);
    } catch (error) {
        try {
            fs.unlinkSync(tmp);
        } catch {
            // The temp file may never have been created.
        }
        throw error;
    }
    try {
        fs.chmodSync(file, 0o600);
    } catch {
        // Not every filesystem supports chmod; the rename already succeeded.
    }
}

/** Build a record with a canonical root; `sym: ''` means "nothing selected". */
export function buildSelectionRecord(
    root: string,
    selection: { sym?: string; mapHash?: string; level?: number },
    now: Date = new Date(),
): SelectionRecord {
    const checked = validateRoot(root);
    if (!checked.ok) {
        throw new Error(checked.reason);
    }
    const sym = typeof selection.sym === 'string' ? selection.sym.trim() : '';
    const mapHash = typeof selection.mapHash === 'string' ? selection.mapHash : '';
    const level = typeof selection.level === 'number' && Number.isFinite(selection.level)
        ? Math.max(0, Math.min(10, Math.trunc(selection.level)))
        : 0;
    return {
        v: SELECTION_VERSION,
        root: checked.root,
        sym: sym.length > 500 ? sym.slice(0, 500) : sym,
        mapHash,
        level,
        updatedAt: now.toISOString(),
    };
}

/** Write the workspace + global copies (the extension-side write path). */
export function writeSelection(
    root: string,
    selection: { sym?: string; mapHash?: string; level?: number },
    home: string = defaultHome(),
    now: Date = new Date(),
): { workspace: string; global: string; record: SelectionRecord } {
    const record = buildSelectionRecord(root, selection, now);
    const workspace = workspaceSelectionPath(record.root);
    const global = globalSelectionPath(home);
    writeSelectionFile(workspace, record, record.root);
    writeSelectionFile(global, record, path.resolve(home));
    return { workspace, global, record };
}

/** Select "nothing": both files keep the root + level but drop the node. */
export function clearSelection(
    root: string,
    options: { level?: number; home?: string; mapHash?: string } = {},
): SelectionRecord {
    return writeSelection(
        root,
        { sym: '', mapHash: options.mapHash ?? '', level: options.level ?? 0 },
        options.home ?? defaultHome(),
    ).record;
}

/** The workspace selection if it belongs to `root`; never another workspace's record. */
export function readWorkspaceSelection(root: string, home: string = defaultHome()): SelectionRecord | undefined {
    const result = readSelectionFile(workspaceSelectionPath(root));
    if (!result.ok) {
        return undefined;
    }
    const canonical = validateRoot(root);
    if (!canonical.ok || result.record.root !== canonical.root) {
        return undefined;
    }
    return result.record;
}

/** The global (most recent) selection, without re-validating its root. */
export function readGlobalSelection(home: string = defaultHome()): SelectionRecord | undefined {
    const result = readSelectionFile(globalSelectionPath(home));
    return result.ok ? result.record : undefined;
}

/**
 * Resolve the root the MCP server must use: an explicit `--root` wins (and is validated),
 * otherwise the root recorded in the global selection. Refusals are user-safe strings.
 */
export function resolveSelectionRoot(options: { root?: string; home?: string } = {}): RootResult {
    if (typeof options.root === 'string' && options.root.trim().length > 0) {
        return validateRoot(options.root);
    }
    const global = readGlobalSelection(options.home ?? defaultHome());
    if (!global) {
        return { ok: false, reason: '没有可用的工作区：先在 VS Code 画布里选中一个节点，或用 --root 指定' };
    }
    return validateRoot(global.root);
}

/**
 * The selection that applies to `root`:
 * 1. the workspace copy, when it is valid and its recorded root is `root`;
 * 2. otherwise the global copy, when it is valid and its recorded root is `root`.
 *
 * A global record from *another* workspace is never used — the server must not answer with
 * a node from a different project.
 */
export function readSelectionForRoot(
    root: string,
    home: string = defaultHome(),
): { record: SelectionRecord; source: 'workspace' | 'global' } | undefined {
    const canonical = validateRoot(root);
    if (!canonical.ok) {
        return undefined;
    }
    const workspace = readWorkspaceSelection(canonical.root, home);
    if (workspace) {
        return { record: workspace, source: 'workspace' };
    }
    const global = readGlobalSelection(home);
    if (global && global.root === canonical.root) {
        return { record: global, source: 'global' };
    }
    return undefined;
}
