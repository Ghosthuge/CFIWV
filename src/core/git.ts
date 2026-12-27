// src/core/git.ts
//
// Minimal, synchronous git helpers. Two consumers:
//   - the incremental fact cache (store.ts), where everything is best-effort: when git is
//     missing, the folder is not a work tree, or a command fails, callers fall back to the
//     size+mtime stamp diff;
//   - canvas drift detection (`cfiwv map check` / `cfiwv map drift`), which compares the
//     commit a map was verified at with the current HEAD of every repo it references.
// No state is cached between calls, so a repo switched under us cannot poison the next build.

import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface GitRepo {
    /** absolute work-tree root */
    repoRoot: string;
    /** prefix of `root` inside the work tree (`''` at the top, `sub/dir/` below) */
    prefix: string;
}

export interface GitStatus {
    /** HEAD commit, undefined on an unborn branch */
    head?: string;
    /** paths under `root` that differ from HEAD or are untracked (root-relative, sorted) */
    dirty: string[];
    /** number of untracked files among `dirty` */
    untracked: number;
}

const GIT_TIMEOUT_MS = 15000;

function runGit(root: string, args: string[]): { ok: boolean; status: number; stdout: string } {
    const result = spawnSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
    });
    if (result.error) return { ok: false, status: -1, stdout: '' };
    return { ok: result.status === 0, status: result.status ?? -1, stdout: result.stdout ?? '' };
}

/** Work-tree root above `root`, or undefined when `root` is not inside a git repo. */
export function gitRepo(root: string): GitRepo | undefined {
    const res = runGit(root, ['rev-parse', '--show-toplevel', '--show-prefix']);
    if (!res.ok) return undefined;
    const [top, prefix = ''] = res.stdout.replace(/\r/g, '').split('\n');
    if (!top) return undefined;
    return { repoRoot: path.resolve(top), prefix };
}

/** HEAD commit of the repo containing `root` (undefined outside git / unborn branch). */
export function gitHead(root: string): string | undefined {
    const res = runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    const head = res.stdout.trim();
    return res.ok && head ? head : undefined;
}

function toRootRelative(repoRoot: string, root: string, repoRel: string): string | undefined {
    const abs = path.join(repoRoot, repoRel);
    const rel = path.relative(path.resolve(root), abs);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
    return rel.replace(/\\/g, '/');
}

/**
 * HEAD + the set of files under `root` that git considers modified, staged,
 * renamed or untracked. `undefined` when `root` is not inside a git work tree.
 */
export function gitStatus(root: string): GitStatus | undefined {
    const repo = gitRepo(root);
    if (!repo) return undefined;
    const head = gitHead(root);
    const res = runGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']);
    if (!res.ok) return { head, dirty: [], untracked: 0 };

    const chunks = res.stdout.split('\u0000');
    const dirty = new Set<string>();
    let untracked = 0;
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (chunk.length < 4) continue;
        const code = chunk.slice(0, 2);
        const repoRel = chunk.slice(3);
        const rel = toRootRelative(repo.repoRoot, root, repoRel);
        if (rel) {
            dirty.add(rel);
            if (code === '??') untracked++;
        }
        // rename / copy entries carry the source path in the next chunk
        if (code.includes('R') || code.includes('C')) i++;
    }
    return { head, dirty: [...dirty].sort(), untracked };
}

/** Paths under `root` that changed between two commits (all paths when `from` is missing). */
export function gitChangedSince(root: string, from: string | undefined, to: string | undefined): string[] | undefined {
    const repo = gitRepo(root);
    if (!repo) return undefined;
    const target = to ?? 'HEAD';
    const args = from ? ['diff', '--name-only', '-z', from, target, '--', '.'] : ['diff', '--name-only', '-z', 'HEAD', '--', '.'];
    const res = runGit(root, args);
    if (!res.ok) return undefined;
    const out = new Set<string>();
    for (const repoRel of res.stdout.split('\u0000')) {
        const rel = repoRel ? toRootRelative(repo.repoRoot, root, repoRel) : undefined;
        if (rel) out.add(rel);
    }
    return [...out].sort();
}

/** One-line git summary for `cfiwv doctor` / build reports. */
export function describeGit(root: string): string {
    const repo = gitRepo(root);
    if (!repo) return 'not a git work tree (incremental rebuild falls back to size+mtime)';
    const status = gitStatus(root);
    const head = status?.head ? status.head.slice(0, 10) : 'no commits yet';
    return `${path.basename(repo.repoRoot)} @ ${head}${status ? ` · ${status.dirty.length} dirty` : ''}`;
}

// ---------------------------------------------------------------------------
// Drift detection: has the code moved since the map was last verified?
//
// Everything below is *advisory*: a stale baseline never fails a check, it only tells
// the author (or an agent) which referenced files to re-read. The one hard rule is that
// nothing taken from a YAML file ever reaches git without passing `isValidCommit`, and
// that every command runs through `execFileSync` with an argument array — never a shell
// string — so a hostile `verified_at` cannot execute anything.
// ---------------------------------------------------------------------------

/** Validate a git commit hash (7-40 hex chars). Rejects anything else to prevent injection. */
export function isValidCommit(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{7,40}$/.test(value);
}

/** Run a git command safely (no shell). Returns stdout verbatim, or null on any error. */
export function gitExecRaw(repoRoot: string, args: string[]): string | null {
    try {
        return execFileSync('git', ['-C', repoRoot, ...args], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 30000,
            windowsHide: true,
        });
    } catch {
        return null;
    }
}

/** Run a git command safely (no shell). Returns stdout trimmed, or null on any error. */
export function gitExec(repoRoot: string, args: string[]): string | null {
    return gitExecRaw(repoRoot, args)?.trim() ?? null;
}

/**
 * Walk up from a file to find the git repo that owns it. Returns null when the file is in
 * no repo at all.
 *
 * The walk is deliberately NOT bounded at the code root: a multi-repo tree may reference a
 * sibling checkout (`file: ../u-boot/board/x.c`, the pattern `07-环境与仓适配` §3 recommends),
 * and the repo that owns such a file is exactly the one drift has to be measured against.
 */
export function findGitRoot(absFile: string): string | null {
    let dir = path.dirname(absFile);
    // Resolve symlinks first so we don't follow a link out of the tree
    try { dir = fs.realpathSync(dir); } catch { /* keep as-is */ }
    while (true) {
        if (fs.existsSync(path.join(dir, '.git'))) return dir;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}

/**
 * Path of repoRoot relative to codeRoot, POSIX-style. '.' for the root repo itself.
 * codeRoot is realpath'd because repoRoot always is (see findGitRoot), so a symlinked root
 * would otherwise make every repo look like a sibling.
 */
export function repoRelPath(repoRoot: string, codeRoot: string): string {
    const realCode = (() => { try { return fs.realpathSync(codeRoot); } catch { return codeRoot; } })();
    const rel = path.relative(realCode, repoRoot).split(path.sep).join('/');
    return rel === '' ? '.' : rel;
}

export interface DriftResult {
    repo: string;           // relative path of the git root (display key)
    repoRoot: string;       // absolute path of the git root
    status: 'ok' | 'stale' | 'unstamped' | 'no-git' | 'baseline-gone' | 'not-ancestor' | 'shallow' | 'untracked';
    baseline: string | null;
    head: string | null;
    behind: number | null;
    /** Referenced files whose committed content changed between baseline and HEAD. */
    changedReferenced: string[];
    /** Referenced files edited in the worktree but not committed — the common authoring case. */
    dirtyReferenced: string[];
    /** Referenced files this repo does not track, so it cannot vouch for them. */
    untrackedReferenced: string[];
    /** Referenced files that are tracked and untouched. */
    unchangedReferenced: number;
    /** Ready-to-run git diff for the committed range. */
    diffCmd: string | null;
    /** Ready-to-run git diff for the uncommitted worktree changes. */
    worktreeCmd: string | null;
}

/** Single-quote a path for a copy-pasteable display command. */
function shellQuote(value: string): string {
    return /^[A-Za-z0-9@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Split a `-z` git output into entries, dropping the empty tail. */
function splitNul(output: string | null): string[] {
    return (output ?? '').split('\0').filter((entry) => entry.length > 0);
}

/**
 * Compute drift for one git repo.
 * referencedFiles: repo-root-relative paths of files the diagram references in this repo.
 */
export function repoDrift(
    repoRoot: string,
    repoRel: string,
    referencedFiles: string[],
    storedBaseline: string | null,
): DriftResult {
    const base = {
        repo: repoRel,
        repoRoot,
        baseline: null as string | null,
        head: null as string | null,
        behind: null as number | null,
        changedReferenced: [] as string[],
        dirtyReferenced: [] as string[],
        untrackedReferenced: [] as string[],
        unchangedReferenced: 0,
        diffCmd: null as string | null,
        worktreeCmd: null as string | null,
    };
    const done = (status: DriftResult['status'], extra: Partial<DriftResult> = {}): DriftResult =>
        ({ ...base, status, ...extra });

    // Not a git work tree at all — as opposed to a repo that simply has no commits yet.
    if (gitExec(repoRoot, ['rev-parse', '--git-dir']) === null) return done('no-git');
    const head = gitExec(repoRoot, ['rev-parse', 'HEAD']);
    if (!head || !isValidCommit(head)) return done('unstamped');

    // Ownership comes before the baseline: walking up from an unrelated directory can land in
    // a repo that tracks none of the referenced files (a dotfiles repo at $HOME), and such a
    // repo must not be treated as their owner or stamped as their baseline — whether or not a
    // baseline happens to be recorded.
    // `-z` output is NUL-delimited and whitespace-significant, so read it untrimmed.
    const tracked = new Set(splitNul(gitExecRaw(repoRoot, ['ls-files', '-z', '--', ...referencedFiles])));
    const goneAtHead = referencedFiles.filter((f) => !tracked.has(f));
    // A referenced path absent at HEAD but present at the baseline was deleted or renamed —
    // that is drift, not "this repo does not own the file".
    const baselineUsable = !!storedBaseline && isValidCommit(storedBaseline);
    const atBaseline = new Set(goneAtHead.length === 0 || !baselineUsable ? [] : splitNul(
        gitExecRaw(repoRoot, ['ls-tree', '-r', '-z', '--name-only', storedBaseline as string, '--', ...goneAtHead]),
    ));
    const untrackedReferenced = goneAtHead.filter((f) => !atBaseline.has(f));
    if (tracked.size === 0 && untrackedReferenced.length === referencedFiles.length) {
        return done('untracked', { baseline: storedBaseline, head, untrackedReferenced });
    }

    if (!storedBaseline || !isValidCommit(storedBaseline)) {
        // An absent baseline and one that cannot be a commit hash (a typo, a shell-looking
        // string) are the same situation: nothing was ever verified against this repo.
        return done('unstamped', { head, untrackedReferenced, unchangedReferenced: referencedFiles.length - untrackedReferenced.length });
    }
    // Baseline commit must still exist in this repo
    if (gitExec(repoRoot, ['cat-file', '-e', `${storedBaseline}^{commit}`]) === null) {
        // `.git` is a file in a submodule or linked worktree, so probing `.git/shallow` on
        // disk misses those; ask git instead.
        const shallow = gitExec(repoRoot, ['rev-parse', '--is-shallow-repository']) === 'true';
        return done(shallow ? 'shallow' : 'baseline-gone', { baseline: storedBaseline, head, untrackedReferenced });
    }
    // An abbreviated baseline (`a1b2c3d`) is legal YAML; every comparison below needs the
    // full hash git resolves it to.
    const resolved = gitExec(repoRoot, ['rev-parse', '--verify', `${storedBaseline}^{commit}`]);
    const baseline = resolved && isValidCommit(resolved) ? resolved : storedBaseline;
    const trackedFiles = referencedFiles.filter((f) => tracked.has(f));

    let changedReferenced: string[] = [];
    let behind: number | null = 0;
    if (baseline !== head) {
        // Baseline must be an ancestor of HEAD (not a different branch). `merge-base
        // --is-ancestor` exits 1 when it is not, which gitExec cannot tell apart from a real
        // git failure, so ask for the merge base itself: it equals the baseline exactly when
        // the baseline is reachable.
        const mergeBase = gitExec(repoRoot, ['merge-base', baseline, head]);
        if (!mergeBase || !isValidCommit(mergeBase) || mergeBase !== baseline) {
            return done('not-ancestor', { baseline: storedBaseline, head, untrackedReferenced });
        }
        const behindStr = gitExec(repoRoot, ['rev-list', '--count', `${baseline}..${head}`]);
        const parsed = behindStr ? Number.parseInt(behindStr, 10) : Number.NaN;
        behind = Number.isFinite(parsed) ? parsed : null;
        // `-z` stops core.quotePath from octal-escaping non-ASCII names, and `--no-renames`
        // keeps a renamed file listed under the path the diagram actually references. Match
        // against every referenced file, not just the still-tracked ones, so a deleted or
        // renamed path is reported as changed rather than dropped.
        const changedSet = new Set(splitNul(
            gitExecRaw(repoRoot, ['diff', '--name-only', '-z', '--no-renames', `${baseline}..${head}`]),
        ));
        changedReferenced = referencedFiles.filter((f) => changedSet.has(f));
    }

    // Uncommitted worktree changes: the common authoring case, where the baseline still
    // equals HEAD but the file the diagram points at has been edited since.
    // `gitExecRaw` — a porcelain entry starts with `XY ` where X may be a space, so trimming
    // the whole output would eat the first entry's status column and shift the path.
    const dirty = new Set<string>();
    for (const entry of splitNul(
        gitExecRaw(repoRoot, ['status', '--porcelain', '-z', '--no-renames', '--', ...trackedFiles]),
    )) {
        // `XY <path>`; renames are disabled above so there is never a second path field.
        if (entry.length > 3) dirty.add(entry.slice(3));
    }
    const dirtyReferenced = trackedFiles.filter((f) => dirty.has(f));

    const touched = new Set([...changedReferenced, ...dirtyReferenced, ...untrackedReferenced]);
    const unchangedReferenced = referencedFiles.filter((f) => !touched.has(f)).length;
    const stale = changedReferenced.length > 0 || dirtyReferenced.length > 0;
    const diffCmd = changedReferenced.length > 0
        ? `git -C ${shellQuote(repoRoot)} diff ${baseline}..${head} -- ${changedReferenced.map(shellQuote).join(' ')}`
        : null;
    const worktreeCmd = dirtyReferenced.length > 0
        ? `git -C ${shellQuote(repoRoot)} diff -- ${dirtyReferenced.map(shellQuote).join(' ')}`
        : null;
    return done(stale ? 'stale' : 'ok', {
        baseline: storedBaseline,
        head,
        behind,
        changedReferenced,
        dirtyReferenced,
        untrackedReferenced,
        unchangedReferenced,
        diffCmd,
        worktreeCmd,
    });
}

