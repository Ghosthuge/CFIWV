// src/core/scan.ts
//
// Headless source-file collection for the facts layer. Plain `node:fs` walk —
// no `vscode.workspace.findFiles` — so the same code runs in the extension host
// and in the CLI. Globs support `**`, `*`, `?` and `{a,b}` alternation, which is
// everything `.cfiwv/config.yaml` and the defaults in types.ts need.
//
// Deliberately deterministic: directory entries and the final file list are
// sorted, the maxFiles cut keeps the lexicographically first N paths, and every
// path is repo-relative with forward slashes.

import * as fsSync from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';

import { IgnoreMatcher } from './ignore';
import { DEFAULT_EXCLUDE, DEFAULT_INCLUDE, type CollectOptions, type SourceFile } from './types';

/** Safety cap when the caller (or config) does not set one. */
export const DEFAULT_MAX_FILES = 3000;
/** Per-file size cap: a generated header must never be pulled into the heap whole. */
export const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024;

/** Why a matched path did not become a `files` entry. */
export type SkipReason = 'unreadable' | 'too-large';

export interface SkippedFile {
    /** repo-relative, forward slashes */
    path: string;
    reason: SkipReason;
    /** size on disk, when it is known */
    bytes?: number;
}

export interface ScanResult {
    /** Readable files that survived include/exclude/maxFiles, sorted by path. */
    files: SourceFile[];
    /** Every path that survived include/exclude/maxFiles, readable or not, sorted. */
    paths: string[];
    /** Number of paths that matched include/exclude before the maxFiles cut. */
    matched: number;
    /** True when more files matched than maxFiles allowed. */
    truncated: boolean;
    /** Matched paths whose text could not be read, and why. */
    skipped: SkippedFile[];
    /** Files and directories skipped because a .gitignore rule ignored them. */
    ignored: number;
}

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

function escapeRegexChar(ch: string): string {
    return REGEX_SPECIAL.test(ch) ? `\\${ch}` : ch;
}

/**
 * Translate one glob into an anchored RegExp. Semantics:
 *   `**`    any number of path segments (`**\/` may also match nothing)
 *   `*`     any run of characters inside one segment
 *   `?`     exactly one non-`/` character
 *   `{a,b}` alternation
 */
export function globToRegExp(glob: string): RegExp {
    const src = glob.replace(/\\/g, '/');
    let out = '';
    let braceDepth = 0;
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (ch === '*') {
            if (src[i + 1] === '*') {
                i++;
                if (src[i + 1] === '/') {
                    i++;
                    out += '(?:.*/)?';
                } else {
                    out += '.*';
                }
            } else {
                out += '[^/]*';
            }
        } else if (ch === '?') {
            out += '[^/]';
        } else if (ch === '{') {
            braceDepth++;
            out += '(?:';
        } else if (ch === '}' && braceDepth > 0) {
            braceDepth--;
            out += ')';
        } else if (ch === ',' && braceDepth > 0) {
            out += '|';
        } else {
            out += escapeRegexChar(ch);
        }
    }
    return new RegExp(`^${out}$`);
}

/** Test a repo-relative posix path against one glob. */
export function matchGlob(glob: string, relPath: string): boolean {
    return globToRegExp(glob).test(relPath.replace(/\\/g, '/'));
}

/** Test a repo-relative posix path against any glob in the list. */
export function matchAnyGlob(globs: readonly string[], relPath: string): boolean {
    return globs.some((glob) => matchGlob(glob, relPath));
}

/**
 * Derive the directory prefix of an exclude glob (`**\/vendor/**` -> `**\/vendor`)
 * so subdirectories of an excluded folder can be pruned instead of walked.
 */
function excludedDirPrefixes(globs: readonly string[]): RegExp[] {
    const out: RegExp[] = [];
    for (const glob of globs) {
        const norm = glob.replace(/\\/g, '/');
        let prefix = norm;
        if (prefix.endsWith('/**')) prefix = prefix.slice(0, -3);
        else if (prefix.endsWith('**')) prefix = prefix.slice(0, -2);
        if (prefix.endsWith('/')) prefix = prefix.slice(0, -1);
        if (!prefix || prefix === '/' || prefix === '.') continue;
        out.push(globToRegExp(prefix));
    }
    return out;
}

interface MatchedPath {
    rel: string;
    abs: string;
}

interface Selection {
    /** the maxFiles cut applied, sorted by path */
    selected: MatchedPath[];
    /** paths that matched include/exclude before the cut */
    matched: number;
    ignored: number;
}

/**
 * Walk `root` and select the paths `opts` asks for. Reads no file text: callers that only
 * need the file set (stamps, ignore counts) must not pay for reading a whole repository.
 */
async function selectPaths(root: string, opts: CollectOptions): Promise<Selection> {
    const rootAbs = path.resolve(root);
    let rootStat;
    try {
        rootStat = await fs.stat(rootAbs);
    } catch {
        throw new Error(`scan: workspace root does not exist: ${rootAbs}`);
    }
    if (!rootStat.isDirectory()) {
        throw new Error(`scan: workspace root is not a directory: ${rootAbs}`);
    }

    // Absent options mean "defaults"; an explicit empty array means "match nothing".
    const include = opts.include ?? DEFAULT_INCLUDE;
    const exclude = opts.exclude ?? DEFAULT_EXCLUDE;
    const excludeRegexes = exclude.map((glob) => globToRegExp(glob));
    const excludeDirRegexes = excludedDirPrefixes(exclude);

    // .gitignore rules: the root file first, then one rules file per directory as
    // the walk enters it. Deeper rules are appended later, which is exactly the
    // precedence git gives them (last matching rule wins).
    const matcher = opts.respectGitignore === false ? undefined : new IgnoreMatcher();
    if (matcher) {
        matcher.addFile(rootAbs, '', readTextFile);
        matcher.addRulesFile(path.join(rootAbs, '.git', 'info', 'exclude'), '', readTextFile);
    }
    let ignored = 0;

    const matchedPaths: MatchedPath[] = [];

    const walk = async (dirAbs: string, dirRel: string): Promise<void> => {
        if (matcher) matcher.addFile(dirAbs, dirRel, readTextFile);
        let entries;
        try {
            entries = await fs.readdir(dirAbs, { withFileTypes: true });
        } catch {
            return; // unreadable directory: ignore, not fatal
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of entries) {
            const rel = dirRel === '' ? entry.name : `${dirRel}/${entry.name}`;
            if (entry.isSymbolicLink()) continue; // avoid cycles / surprises
            if (entry.isDirectory()) {
                if (matcher && matcher.isIgnored(rel, true)) {
                    ignored++;
                    continue;
                }
                if (excludeDirRegexes.some((re) => re.test(rel) || re.test(`${rel}/`))) continue;
                await walk(path.join(dirAbs, entry.name), rel);
                continue;
            }
            if (!entry.isFile()) continue;
            if (matcher && matcher.isIgnored(rel, false)) {
                ignored++;
                continue;
            }
            if (!matchAnyGlob(include, rel)) continue;
            if (excludeRegexes.some((re) => re.test(rel))) continue;
            matchedPaths.push({ rel, abs: path.join(dirAbs, entry.name) });
        }
    };

    await walk(rootAbs, '');
    matchedPaths.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

    const matched = matchedPaths.length;
    const cap = opts.maxFiles === undefined
        ? DEFAULT_MAX_FILES
        : opts.maxFiles === Infinity
            ? matched
            : Math.max(0, Math.floor(opts.maxFiles));
    return { selected: matchedPaths.slice(0, cap), matched, ignored };
}

/**
 * Walk `root` and return the files selected by `opts`, plus truncation info.
 * Unreadable directories are ignored; files that cannot be read, or that exceed
 * `opts.maxFileBytes`, land in `skipped` with the reason.
 */
export async function scanFiles(root: string, opts: CollectOptions = {}): Promise<ScanResult> {
    const { selected, matched, ignored } = await selectPaths(root, opts);
    const cap = opts.maxFileBytes === undefined
        ? DEFAULT_MAX_FILE_BYTES
        : opts.maxFileBytes === Infinity
            ? Infinity
            : Math.max(0, Math.floor(opts.maxFileBytes));

    const files: SourceFile[] = [];
    const skipped: SkippedFile[] = [];
    for (const candidate of selected) {
        let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
        try {
            // open + fstat + read: one path lookup, and the size is known before a single
            // byte of a huge generated file reaches the heap.
            handle = await fs.open(candidate.abs, 'r');
            const stat = await handle.stat();
            if (stat.size > cap) {
                skipped.push({ path: candidate.rel, reason: 'too-large', bytes: stat.size });
                continue;
            }
            files.push({ path: candidate.rel, text: await handle.readFile('utf8') });
        } catch {
            skipped.push({ path: candidate.rel, reason: 'unreadable' });
        } finally {
            await handle?.close().catch(() => undefined);
        }
    }

    return {
        files,
        paths: selected.map((candidate) => candidate.rel),
        matched,
        truncated: matched > selected.length,
        skipped,
        ignored,
    };
}

/**
 * The same walk and selection as `scanFiles`, without reading any file text: `files` stays
 * empty and nothing is reported as skipped, because nothing was read. Use it for the
 * stamps / ignore-count pre-scan, where the text would be read and thrown away.
 */
export async function scanPaths(root: string, opts: CollectOptions = {}): Promise<ScanResult> {
    const { selected, matched, ignored } = await selectPaths(root, opts);
    return {
        files: [],
        paths: selected.map((candidate) => candidate.rel),
        matched,
        truncated: matched > selected.length,
        skipped: [],
        ignored,
    };
}

/** Synchronous small-file read used for .gitignore files. */
function readTextFile(file: string): string | undefined {
    try {
        return fsSync.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}

/**
 * Contract API: repo-relative source files (sorted, posix) for the facts build.
 * Truncation metadata is attached to the returned array (`truncated`, `matched`,
 * `skipped`, `ignored`) so callers that only need the list can still report it.
 */
export async function collectFiles(root: string, opts: CollectOptions = {}): Promise<SourceFile[]> {
    const result = await scanFiles(root, opts);
    const files = result.files as SourceFile[] & {
        truncated?: boolean;
        matched?: number;
        skipped?: SkippedFile[];
        ignored?: number;
    };
    files.truncated = result.truncated;
    files.matched = result.matched;
    files.skipped = result.skipped;
    files.ignored = result.ignored;
    return files;
}
