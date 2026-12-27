// Resolve the CFIWV project a command or editor action belongs to.
//
// A VS Code window may contain several repositories and a repository may be opened from
// a child directory.  Choosing workspaceFolders[0] in either case can write a valid edit
// into the wrong map.  This module has no vscode dependency so the CLI and extension use
// the same conservative rule.

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface RootCandidate {
    root: string;
    groups: string;
}

export type RootResolution =
    | { kind: 'explicit' | 'nearest' | 'single'; root: string; candidates: RootCandidate[] }
    | { kind: 'ambiguous'; candidates: RootCandidate[] }
    | { kind: 'none'; candidates: RootCandidate[] };

const SKIP_DIRS = new Set(['.git', 'node_modules', 'out', 'dist', 'media', '.cache', '.venv', 'build', 'target']);

/** Test fixtures can contain valid maps for layout/parser tests, but they are not user projects. */
function isTestFixtureDirectory(value: string): boolean {
    const parts = path.resolve(value).split(path.sep).map((part) => part.toLowerCase());
    return parts.some((part, index) =>
        (part === 'test' || part === 'tests') && parts[index + 1] === 'fixtures'
    );
}

function canonicalDirectory(value: string): string | undefined {
    try {
        const resolved = path.resolve(value);
        if (!fs.statSync(resolved).isDirectory()) return undefined;
        return fs.realpathSync(resolved);
    } catch {
        return undefined;
    }
}

function groupsFile(root: string): string {
    return path.join(root, '.cfiwv', 'groups.yaml');
}

export function isCfiwvRoot(value: string): boolean {
    try {
        return fs.statSync(groupsFile(value)).isFile();
    } catch {
        return false;
    }
}

function candidate(root: string): RootCandidate | undefined {
    const canonical = canonicalDirectory(root);
    return canonical && isCfiwvRoot(canonical)
        ? { root: canonical, groups: groupsFile(canonical) }
        : undefined;
}

/** Find the closest authored map while walking from a file or directory upwards. */
export function findNearestCfiwvRoot(start: string): string | undefined {
    let current = canonicalDirectory(start);
    if (!current) {
        try { current = canonicalDirectory(path.dirname(path.resolve(start))); } catch { return undefined; }
    }
    while (current) {
        const found = candidate(current);
        if (found) return found.root;
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return undefined;
}

/**
 * Discover maps below a workspace for an explicit user choice.  This is intentionally
 * bounded and skips generated/dependency trees.  Discovery is only a fallback when no
 * ancestor map can be identified.
 */
export function findCfiwvRoots(workspaceFolders: readonly string[], maxDirs = 4096): RootCandidate[] {
    const result = new Map<string, RootCandidate>();
    const queue: string[] = [];
    for (const folder of workspaceFolders) {
        const root = canonicalDirectory(folder);
        if (root) queue.push(root);
    }
    let visited = 0;
    while (queue.length > 0 && visited < maxDirs) {
        const current = queue.shift()!;
        visited += 1;
        if (isTestFixtureDirectory(current)) continue;
        const found = candidate(current);
        if (found) {
            result.set(found.root, found);
            // A nested map is independent, so keep walking.  The skip list still avoids
            // traversing dependency/build output below it.
        }
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
            if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
            const child = path.join(current, entry.name);
            if (isTestFixtureDirectory(child)) continue;
            queue.push(child);
        }
    }
    return [...result.values()].sort((a, b) => a.root.localeCompare(b.root));
}

export function resolveCfiwvRoot(options: {
    explicit?: string;
    activePath?: string;
    workspaceFolders?: readonly string[];
} = {}): RootResolution {
    if (options.explicit && options.explicit.trim()) {
        const found = candidate(options.explicit);
        return found
            ? { kind: 'explicit', root: found.root, candidates: [found] }
            : { kind: 'none', candidates: [] };
    }
    if (options.activePath) {
        const nearest = findNearestCfiwvRoot(options.activePath);
        if (nearest) {
            const found = candidate(nearest)!;
            return { kind: 'nearest', root: found.root, candidates: [found] };
        }
    }
    const candidates = findCfiwvRoots(options.workspaceFolders ?? []);
    if (candidates.length === 1) return { kind: 'single', root: candidates[0].root, candidates };
    if (candidates.length > 1) return { kind: 'ambiguous', candidates };
    return { kind: 'none', candidates };
}
