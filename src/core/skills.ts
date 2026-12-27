// src/core/skills.ts
//
// The "how to draw an architecture map" know-how lives *in the plugin*: the
// `skills/` folder ships with the checkout, and `cfiwv skill` lists, resolves,
// installs and verifies those skills. That keeps the instructions and the
// checker they call in one versioned place instead of a hand-copied file in a
// dotfile directory.
//
// Pure node: fs/os/path/crypto only, no vscode — the CLI is the entry point and
// the tests exercise this module directly.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

export const SKILL_FILE = 'SKILL.md';

export interface SkillInfo {
    /** Frontmatter `name` (falls back to the directory name). */
    name: string;
    /** Frontmatter `description`, used by the skill catalog. */
    description: string;
    dir: string;
    file: string;
    bytes: number;
    /** Hash of SKILL.md alone — what `cfiwv skill list` prints. */
    sha256: string;
    /**
     * Hash of every file in the skill directory. A skill is not just its SKILL.md:
     * `references/` and `examples/` are what the body points the agent at, so install and
     * check compare the whole tree — a locally edited reference must count as drift.
     */
    treeHash: string;
}

export interface SkillInstallResult {
    dest: string;
    installed: string[];
    skipped: string[];
    conflicts: string[];
    /**
     * `skills/shared` — the reference docs four skills point at with `../shared/...`. It has
     * no SKILL.md, so it is not a skill, but the agent needs it next to them or those
     * references dangle.
     */
    shared: 'installed' | 'skipped' | 'conflict' | 'absent';
}

export interface SkillDrift {
    name: string;
    builtin: string;
    /** null when the skill is not installed at all. */
    installed: string | null;
}

export interface SkillCheckResult {
    ok: boolean;
    builtin: SkillInfo[];
    drift: SkillDrift[];
    /** Same question for `skills/shared`: null builtin means this checkout ships none. */
    shared: { ok: boolean; builtin: string | null; installed: string | null };
}

/** `<checkout>/skills` — the skills travel with the plugin checkout. */
export function skillsDir(checkout: string): string {
    return path.join(checkout, 'skills');
}

/** Every root `listSkills` scans. All six skills (including DSH entry skills) live under `skills/`. */
export function skillRoots(checkout: string): string[] {
    return [skillsDir(checkout)];
}

/**
 * `<checkout>/skills/shared` — reference docs several skills point at with `../shared/...`.
 * It carries no SKILL.md, so `listSkills` never sees it; install ships it anyway, because
 * without it those references resolve to nothing in the agent's skill directory.
 */
export function sharedDir(checkout: string): string {
    return path.join(skillsDir(checkout), 'shared');
}

/**
 * The directory most agent runtimes read skills from (`~/.dsh/skills`).
 *
 * Kept as a named helper for callers/tests, but the CLI no longer uses it as an implicit
 * install target: `cfiwv skill install` / `skill check` require an explicit `--dest DIR`,
 * because guessing the destination either hides the skill from the agent or overwrites the
 * user's own same-named skill.
 */
export function defaultSkillDest(home: string = os.homedir()): string {
    return path.join(home, '.dsh', 'skills');
}

export function hashText(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Hash of a whole directory: relative path + content of every file, sorted, so the same
 * tree always hashes the same regardless of readdir order. Symlinks hash their target
 * string instead of being followed — a skill tree must not depend on what it points at.
 */
export function hashTree(dir: string): string {
    const hash = createHash('sha256');
    const walk = (rel: string): void => {
        const entries = fs
            .readdirSync(path.join(dir, rel), { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            const childRel = rel ? `${rel}/${entry.name}` : entry.name;
            const abs = path.join(dir, childRel);
            if (entry.isSymbolicLink()) {
                hash.update(`l:${childRel}\0${fs.readlinkSync(abs)}\0`);
            } else if (entry.isDirectory()) {
                hash.update(`d:${childRel}\0`);
                walk(childRel);
            } else if (entry.isFile()) {
                hash.update(`f:${childRel}\0`);
                hash.update(fs.readFileSync(abs));
                hash.update('\0');
            }
        }
    };
    walk('');
    return hash.digest('hex');
}

/** Minimal YAML-frontmatter reader: `name:` / `description:` between --- lines. */
export function readFrontmatter(text: string): { name?: string; description?: string } {
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!match) {
        return {};
    }
    const out: { name?: string; description?: string } = {};
    for (const line of match[1].split(/\r?\n/)) {
        const field = /^(name|description):\s*(.*)$/.exec(line);
        if (!field) {
            continue;
        }
        const value = field[2].trim().replace(/^["']|["']$/g, '');
        if (field[1] === 'name') {
            out.name = value;
        } else {
            out.description = value;
        }
    }
    return out;
}

function readSkill(dir: string): SkillInfo | null {
    const file = path.join(dir, SKILL_FILE);
    if (!fs.existsSync(file)) {
        return null;
    }
    const text = fs.readFileSync(file, 'utf8');
    const meta = readFrontmatter(text);
    return {
        name: meta.name ?? path.basename(dir),
        description: meta.description ?? '',
        dir,
        file,
        bytes: Buffer.byteLength(text, 'utf8'),
        sha256: hashText(text),
        treeHash: hashTree(dir),
    };
}

/**
 * Skills shipped in this checkout: all six live under `skills/` (four authoring
 * skills + `cfiwv-guide` / `cfiwv-node-context`). The root is scanned one level
 * deep, only directories holding a `SKILL.md` count, and entries are sorted by
 * directory name so the output order is stable.
 */
export function listSkills(checkout: string): SkillInfo[] {
    const skills: SkillInfo[] = [];
    const seen = new Set<string>();
    for (const root of skillRoots(checkout)) {
        if (!fs.existsSync(root)) {
            continue;
        }
        const entries = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (seen.has(entry.name)) {
                continue;
            }
            const skill = readSkill(path.join(root, entry.name));
            if (!skill) {
                continue;
            }
            seen.add(entry.name);
            skills.push(skill);
        }
    }
    return skills;
}

/**
 * Tree hash of an installed skill, or null when it is not installed. A directory without
 * SKILL.md counts as absent, so a half-copied leftover is overwritten instead of being
 * reported as a local edit.
 */
function installedTreeHash(dest: string, dirName: string): string | null {
    const dir = path.join(dest, dirName);
    if (!fs.existsSync(path.join(dir, SKILL_FILE))) {
        return null;
    }
    return hashTree(dir);
}

/**
 * Copy the bundled skills into `dest` (an agent skill directory). Identical
 * files are skipped; a locally edited copy is reported as a conflict unless
 * `force` is set.
 *
 * All skills come from `listSkills`, so every entry owns a distinct
 * `dest/<dirName>` and two entries can never overwrite each other.
 */
export function installSkills(checkout: string, dest: string, options: { force?: boolean } = {}): SkillInstallResult {
    const result: SkillInstallResult = { dest, installed: [], skipped: [], conflicts: [], shared: 'absent' };
    const skills = listSkills(checkout);
    for (const skill of skills) {
        const dirName = path.basename(skill.dir);
        const current = installedTreeHash(dest, dirName);
        if (current === skill.treeHash) {
            result.skipped.push(skill.name);
            continue;
        }
        if (current !== null && !options.force) {
            result.conflicts.push(skill.name);
            continue;
        }
        fs.mkdirSync(dest, { recursive: true });
        fs.rmSync(path.join(dest, dirName), { recursive: true, force: true });
        fs.cpSync(skill.dir, path.join(dest, dirName), { recursive: true });
        result.installed.push(skill.name);
    }
    const shared = sharedDir(checkout);
    if (fs.existsSync(shared)) {
        const target = path.join(dest, 'shared');
        const wanted = hashTree(shared);
        const current = fs.existsSync(target) ? hashTree(target) : null;
        if (current === wanted) {
            result.shared = 'skipped';
        } else if (current !== null && !options.force) {
            result.shared = 'conflict';
        } else {
            fs.mkdirSync(dest, { recursive: true });
            fs.rmSync(target, { recursive: true, force: true });
            fs.cpSync(shared, target, { recursive: true });
            result.shared = 'installed';
        }
    }
    return result;
}

/** Compare what is installed in `dest` with what this checkout ships (all skills + shared). */
export function checkSkills(checkout: string, dest: string): SkillCheckResult {
    const builtin = listSkills(checkout);
    const drift: SkillDrift[] = [];
    for (const skill of builtin) {
        const installed = installedTreeHash(dest, path.basename(skill.dir));
        if (installed !== skill.treeHash) {
            drift.push({ name: skill.name, builtin: skill.treeHash, installed });
        }
    }
    const shared = sharedDir(checkout);
    const sharedBuiltin = fs.existsSync(shared) ? hashTree(shared) : null;
    const sharedTarget = path.join(dest, 'shared');
    const sharedInstalled = sharedBuiltin !== null && fs.existsSync(sharedTarget) ? hashTree(sharedTarget) : null;
    const sharedOk = sharedBuiltin === null || sharedInstalled === sharedBuiltin;
    return {
        ok: drift.length === 0 && sharedOk,
        builtin,
        drift,
        shared: { ok: sharedOk, builtin: sharedBuiltin, installed: sharedInstalled },
    };
}
