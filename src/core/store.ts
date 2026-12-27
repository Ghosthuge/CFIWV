// src/core/store.ts
//
// Workspace layout + persistence for the facts layer:
//   .cfiwv/config.yaml         include/exclude/maxFiles/... (human, committed)
//   .cfiwv/modules.yaml        module overlay (human, committed) — modules.ts
//   .cfiwv/modules.suggest.yaml generated draft (human, editable)
//   .cfiwv/graph.json          cfiwv-map cache (generated, gitignored)
//   .cfiwv/trails/             named trails (P2)
//   .cfiwv/exports/            dot/mermaid exports
//
// Writes are atomic (temp file in the same directory + rename) so a crashed
// extension never leaves a half-written cache behind.

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import yaml from 'js-yaml';

import type { ParsedSource } from './static';
import type { CfiwvConfig, FileStamp, GraphCache, IrDoc, SourceFile, WorkspacePaths } from './types';

const CFIWV_DIR = '.cfiwv';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function configError(file: string, message: string): Error {
    return new Error(`${file}: ${message}`);
}

/** Canonical paths under the workspace root. */
export function workspacePaths(root: string): WorkspacePaths {
    const absRoot = path.resolve(root);
    const cfiwvDir = path.join(absRoot, CFIWV_DIR);
    return {
        root: absRoot,
        cfiwvDir,
        graphFile: path.join(cfiwvDir, 'graph.json'),
        configFile: path.join(cfiwvDir, 'config.yaml'),
        modulesFile: path.join(cfiwvDir, 'modules.yaml'),
        modulesSuggestFile: path.join(cfiwvDir, 'modules.suggest.yaml'),
        trailsDir: path.join(cfiwvDir, 'trails'),
        exportsDir: path.join(cfiwvDir, 'exports'),
        cacheDir: path.join(cfiwvDir, 'cache'),
        parsedFile: path.join(cfiwvDir, 'cache', 'parsed.json'),
    };
}

function optionalStringArray(value: unknown, file: string, field: string): string[] | undefined {
    if (value === undefined || value === null) return undefined;
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        throw configError(file, `"${field}" must be a list of strings`);
    }
    return value as string[];
}

function optionalPositiveInt(value: unknown, file: string, field: string): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
        throw configError(file, `"${field}" must be a positive integer`);
    }
    return Math.floor(value);
}

/**
 * Read `.cfiwv/config.yaml`. Returns {} when absent (defaults apply); throws with
 * the file and field when present but malformed.
 */
export function readConfig(root: string): CfiwvConfig {
    const file = workspacePaths(root).configFile;
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
        throw new Error(`${file}: cannot read: ${(err as Error).message}`);
    }

    let raw: unknown;
    try {
        raw = yaml.load(text);
    } catch (err) {
        throw configError(file, `invalid YAML: ${(err as Error).message}`);
    }
    if (raw === undefined || raw === null) return {};
    if (!isRecord(raw)) throw configError(file, 'config must be a mapping');

    const config: CfiwvConfig = {};
    const include = optionalStringArray(raw.include, file, 'include');
    if (include) config.include = include;
    const exclude = optionalStringArray(raw.exclude, file, 'exclude');
    if (exclude) config.exclude = exclude;
    const maxFiles = optionalPositiveInt(raw.maxFiles, file, 'maxFiles');
    if (maxFiles !== undefined) config.maxFiles = maxFiles;
    const maxFileBytes = optionalPositiveInt(raw.maxFileBytes, file, 'maxFileBytes');
    if (maxFileBytes !== undefined) config.maxFileBytes = maxFileBytes;
    if (raw.unassigned !== undefined && raw.unassigned !== null) {
        if (raw.unassigned !== 'forbid' && raw.unassigned !== 'allow') {
            throw configError(file, '"unassigned" must be "forbid" or "allow"');
        }
        config.unassigned = raw.unassigned;
    }
    if (raw.includeThirdParty !== undefined && raw.includeThirdParty !== null) {
        if (typeof raw.includeThirdParty !== 'boolean') {
            throw configError(file, '"includeThirdParty" must be a boolean');
        }
        config.includeThirdParty = raw.includeThirdParty;
    }
    if (raw.respectGitignore !== undefined && raw.respectGitignore !== null) {
        if (typeof raw.respectGitignore !== 'boolean') {
            throw configError(file, '"respectGitignore" must be a boolean');
        }
        config.respectGitignore = raw.respectGitignore;
    }
    if (raw.budgets !== undefined && raw.budgets !== null) {
        if (!isRecord(raw.budgets)) throw configError(file, '"budgets" must be a mapping');
        const budgets: NonNullable<CfiwvConfig['budgets']> = {};
        const maxModules = optionalPositiveInt(raw.budgets.maxModules, file, 'budgets.maxModules');
        const maxEdges = optionalPositiveInt(raw.budgets.maxEdges, file, 'budgets.maxEdges');
        const maxNodes = optionalPositiveInt(raw.budgets.maxNodes, file, 'budgets.maxNodes');
        if (maxModules !== undefined) budgets.maxModules = maxModules;
        if (maxEdges !== undefined) budgets.maxEdges = maxEdges;
        if (maxNodes !== undefined) budgets.maxNodes = maxNodes;
        config.budgets = budgets;
    }
    return config;
}

/** Read + parse a JSON file. Missing file -> undefined; bad JSON -> throws with path. */
export function readJsonFile<T = unknown>(file: string): T | undefined {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw new Error(`${file}: cannot read: ${(err as Error).message}`);
    }
    try {
        return JSON.parse(text) as T;
    } catch (err) {
        throw new Error(`${file}: invalid JSON: ${(err as Error).message}`);
    }
}

/** Write JSON atomically: mkdir -p, temp file in the same dir, then rename. */
export function writeJsonAtomic(file: string, value: unknown): void {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now().toString(36)}.tmp`);
    try {
        fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2) ?? 'null'}\n`, 'utf8');
        fs.renameSync(tmp, file);
    } catch (err) {
        try {
            fs.unlinkSync(tmp);
        } catch {
            /* best effort */
        }
        throw err;
    }
}

function toRelSet(root: string, files: ReadonlyArray<SourceFile | string>): string[] {
    const absRoot = path.resolve(root);
    const rels = new Set<string>();
    for (const entry of files) {
        const raw = typeof entry === 'string' ? entry : entry.path;
        const rel = path.isAbsolute(raw) ? path.relative(absRoot, raw) : raw;
        rels.add(rel.replace(/\\/g, '/'));
    }
    return [...rels].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Per-file identity (size + mtime) keyed by repo-relative path, sorted by path. */
export function computeStamps(root: string, files: ReadonlyArray<SourceFile | string>): Record<string, FileStamp> {
    const absRoot = path.resolve(root);
    const stamps: Record<string, FileStamp> = {};
    for (const rel of toRelSet(root, files)) {
        try {
            const stat = fs.statSync(path.join(absRoot, rel));
            stamps[rel] = { size: stat.size, mtimeMs: stat.mtimeMs };
        } catch {
            // missing file: keep the sentinel so the fingerprint still changes
            stamps[rel] = { size: -1, mtimeMs: 0 };
        }
    }
    return stamps;
}

/** Stable fingerprint of a stamp map: sha256 over sorted `path\0size\0mtimeMs` lines. */
export function stampsFingerprint(stamps: Record<string, FileStamp>): string {
    const hash = createHash('sha256');
    for (const rel of Object.keys(stamps).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
        const stamp = stamps[rel];
        hash.update(`${rel}\u0000${stamp.size}\u0000${stamp.mtimeMs}\n`);
    }
    return hash.digest('hex');
}

/**
 * Stable fingerprint of the scanned file set. Used to tell whether
 * .cfiwv/graph.json is stale when no stamp map is available.
 */
export function computeFingerprint(root: string, files: ReadonlyArray<SourceFile | string>): string {
    return stampsFingerprint(computeStamps(root, files));
}

export interface StampDiff {
    /** same path, different size or mtime */
    changed: string[];
    /** present now, absent in the previous cache */
    added: string[];
    /** present before, absent now */
    removed: string[];
}

/** Cheap set diff between the previous cache stamps and the current scan. */
export function diffStamps(previous: Record<string, FileStamp> | undefined, next: Record<string, FileStamp>): StampDiff {
    const diff: StampDiff = { changed: [], added: [], removed: [] };
    if (!previous) {
        diff.added = Object.keys(next).sort();
        return diff;
    }
    for (const rel of Object.keys(next).sort()) {
        const before = previous[rel];
        const after = next[rel];
        if (!before) diff.added.push(rel);
        else if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) diff.changed.push(rel);
    }
    for (const rel of Object.keys(previous).sort()) {
        if (!next[rel]) diff.removed.push(rel);
    }
    return diff;
}

/** True when the cache was written for exactly this scanned file set. */
export function graphCacheIsFresh(cache: GraphCache | undefined, fingerprint: string): boolean {
    if (!cache) return false;
    if (cache.schema !== 'cfiwv-map/1') return false;
    if (typeof cache.fingerprint !== 'string' || cache.fingerprint !== fingerprint) return false;
    return cache.ir !== undefined && cache.ir.schema === 'cfiwv-map/1';
}

/**
 * Persist a cfiwv-map/1 cache next to its IR. `target` may be a WorkspacePaths
 * (preferred) or the graph.json path directly.
 */
export interface GraphCacheExtra {
    files?: Record<string, FileStamp>;
    git?: { head?: string; dirty?: string[] };
    build?: GraphCache['build'];
}

export function saveGraphCache(
    target: WorkspacePaths | string,
    ir: IrDoc,
    fingerprint: string,
    extra: GraphCacheExtra = {},
): GraphCache {
    const file = typeof target === 'string' ? target : target.graphFile;
    const root = typeof target === 'string' ? path.resolve(ir.subject.root) : target.root;
    const cache: GraphCache = {
        schema: 'cfiwv-map/1',
        generatedAt: new Date().toISOString(),
        root,
        fingerprint,
        ...extra,
        ir,
    };
    writeJsonAtomic(file, cache);
    return cache;
}

// ---------------------------------------------------------------------------
// Persisted parse results (.cfiwv/cache/parsed.json) — the other half of the
// incremental rebuild: without them a changed file would force a full re-parse.
// ---------------------------------------------------------------------------

const PARSED_SCHEMA = 'cfiwv-parsed/1';
/** Above this size the parse cache is not written (a huge workspace rebuilds). */
export const DEFAULT_MAX_PARSED_BYTES = 64 * 1024 * 1024;

/**
 * Load the persisted parse cache; missing/corrupt/incompatible files return undefined.
 * `isParsed` comes from the adapter: an entry that is not one of its parse results is dropped
 * so the next build simply re-parses instead of handing a foreign shape to the builder.
 */
export function loadParsedCache<Parsed extends ParsedSource>(
    paths: WorkspacePaths,
    isParsed: (value: unknown) => value is Parsed,
): Map<string, Parsed> | undefined {
    let raw: unknown;
    try {
        raw = readJsonFile<unknown>(paths.parsedFile);
    } catch {
        return undefined;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const doc = raw as { schema?: unknown; root?: unknown; parsed?: unknown };
    if (doc.schema !== PARSED_SCHEMA) return undefined;
    if (typeof doc.root !== 'string' || path.resolve(doc.root) !== path.resolve(paths.root)) return undefined;
    if (!doc.parsed || typeof doc.parsed !== 'object' || Array.isArray(doc.parsed)) return undefined;
    const cache = new Map<string, Parsed>();
    for (const [rel, value] of Object.entries(doc.parsed as Record<string, unknown>)) {
        if (isParsed(value)) cache.set(rel.replace(/\\/g, '/'), value);
    }
    return cache;
}

/**
 * Persist parse results. Returns false when the cache exceeds `maxBytes` (the
 * caller keeps working, the next build is simply a cold one).
 */
export function saveParsedCache<Parsed extends ParsedSource = ParsedSource>(
    paths: WorkspacePaths,
    parsed: Map<string, Parsed> | Record<string, Parsed>,
    maxBytes: number = DEFAULT_MAX_PARSED_BYTES,
): boolean {
    const entries: Record<string, Parsed> = {};
    const source = parsed instanceof Map ? [...parsed.entries()] : Object.entries(parsed);
    for (const [rel, value] of source) entries[rel.replace(/\\/g, '/')] = value;
    const body = JSON.stringify({ schema: PARSED_SCHEMA, root: paths.root, parsed: entries });
    const bytes = Buffer.byteLength(body, 'utf8');
    if (bytes > maxBytes) return false;
    fs.mkdirSync(paths.cacheDir, { recursive: true });
    const tmp = path.join(paths.cacheDir, `.parsed.${process.pid}.${Date.now().toString(36)}.tmp`);
    try {
        fs.writeFileSync(tmp, body, 'utf8');
        fs.renameSync(tmp, paths.parsedFile);
        return true;
    } catch {
        try {
            fs.unlinkSync(tmp);
        } catch {
            /* best effort */
        }
        throw new Error(`cannot write ${paths.parsedFile}`);
    }
}

/**
 * Load .cfiwv/graph.json. Missing or malformed/corrupt caches return undefined:
 * the cache is derived data, so callers just rebuild instead of failing.
 */
export function loadGraphCache(target: WorkspacePaths | string): GraphCache | undefined {
    const file = typeof target === 'string' ? target : target.graphFile;
    let raw: unknown;
    try {
        raw = readJsonFile<unknown>(file);
    } catch {
        return undefined;
    }
    if (raw === undefined || !isRecord(raw)) return undefined;
    if (raw.schema !== 'cfiwv-map/1') return undefined;
    if (typeof raw.fingerprint !== 'string') return undefined;
    if (typeof raw.root !== 'string') return undefined;
    if (!isRecord(raw.ir) || raw.ir.schema !== 'cfiwv-map/1') return undefined;
    return raw as unknown as GraphCache;
}
