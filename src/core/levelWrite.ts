// src/core/levelWrite.ts
// `cfiwv map levels --write`: persist the level the tree already gives every group, so the
// file stops carrying a number the author has to keep in sync by hand.
//
// This module reads and writes YAML, so it must never be imported from the webview bundle.

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { loadMapDoc } from './groups';
import { groupHeights } from './levels';

export interface LevelChange {
    id: string;
    file: string;
    declared?: number;
    derived?: number;
    /** True when the group keeps its declared level because the tree cannot measure it. */
    unmeasurable: boolean;
}

export interface LevelWriteReport {
    ok: boolean;
    error?: string;
    /** Groups whose stored level differs from the derived one (or is missing). */
    changes: LevelChange[];
    /** Groups already in sync. */
    unchanged: number;
    written: boolean;
}

/** Every map file that can define groups: the main document plus its includes. */
function mapFiles(root: string, seen = new Set<string>(), out: string[] = []): string[] {
    const main = path.join(root, '.cfiwv', 'groups.yaml');
    if (!fs.existsSync(main) || seen.has(main)) {
        return out;
    }
    seen.add(main);
    out.push(main);
    let raw: unknown;
    try {
        raw = yaml.load(fs.readFileSync(main, 'utf8'));
    } catch {
        return out;
    }
    const includes = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).includes : undefined;
    if (!Array.isArray(includes)) {
        return out;
    }
    for (const entry of includes) {
        if (typeof entry !== 'string') {
            continue;
        }
        const file = path.resolve(root, '.cfiwv', entry);
        if (seen.has(file) || !fs.existsSync(file)) {
            continue;
        }
        seen.add(file);
        out.push(file);
        mapFilesFrom(file, seen, out);
    }
    return out;
}

function mapFilesFrom(file: string, seen: Set<string>, out: string[]): void {
    let raw: unknown;
    try {
        raw = yaml.load(fs.readFileSync(file, 'utf8'));
    } catch {
        return;
    }
    const includes = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).includes : undefined;
    if (!Array.isArray(includes)) {
        return;
    }
    for (const entry of includes) {
        if (typeof entry !== 'string') {
            continue;
        }
        const next = path.resolve(path.dirname(file), entry);
        if (seen.has(next) || !fs.existsSync(next)) {
            continue;
        }
        seen.add(next);
        out.push(next);
        mapFilesFrom(next, seen, out);
    }
}

/**
 * Report — and with `write`, persist — the level every group derives from the tree.
 *
 * A group the tree cannot measure (empty, or on a membership cycle) is left alone: there is
 * nothing to write, and its declared level is the only thing that says what it is meant to be.
 */
export function writeDerivedLevels(root: string, write: boolean): LevelWriteReport {
    const result = loadMapDoc(root);
    if (result.errors && result.errors.length > 0) {
        const first = result.errors[0];
        return { ok: false, error: `${first.code}: ${first.detail}`, changes: [], unchanged: 0, written: false };
    }
    const doc = result.doc;
    const heights = groupHeights(doc.groups);
    const byId = new Map(doc.groups.map((group) => [group.id, group]));
    const changes: LevelChange[] = [];
    let unchanged = 0;
    for (const group of doc.groups) {
        const derived = heights.get(group.id);
        if (derived === undefined) {
            changes.push({ id: group.id, file: '', declared: group.declaredLevel, derived: undefined, unmeasurable: true });
            continue;
        }
        if (group.declaredLevel === derived) {
            unchanged += 1;
            continue;
        }
        changes.push({ id: group.id, file: '', declared: group.declaredLevel, derived, unmeasurable: false });
    }
    if (!write || changes.length === 0) {
        return { ok: true, changes, unchanged, written: false };
    }

    const pending = new Map(changes.filter((change) => !change.unmeasurable).map((change) => [change.id, change.derived as number]));
    let wrote = false;
    for (const file of mapFiles(root)) {
        let raw: Record<string, unknown>;
        try {
            const parsed = yaml.load(fs.readFileSync(file, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                continue;
            }
            raw = parsed as Record<string, unknown>;
        } catch {
            continue;
        }
        const groups = raw.groups;
        if (!Array.isArray(groups)) {
            continue;
        }
        let touched = false;
        for (const entry of groups) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                continue;
            }
            const record = entry as Record<string, unknown>;
            const id = typeof record.id === 'string' ? record.id : undefined;
            if (!id || !pending.has(id) || !byId.has(id)) {
                continue;
            }
            const derived = pending.get(id) as number;
            if (record.level === derived) {
                continue;
            }
            record.level = derived;
            touched = true;
            const change = changes.find((candidate) => candidate.id === id);
            if (change) {
                change.file = path.relative(root, file);
            }
        }
        if (!touched) {
            continue;
        }
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, yaml.dump(raw, { lineWidth: 200, noRefs: true, sortKeys: false }), 'utf8');
        fs.renameSync(tmp, file);
        wrote = true;
    }
    return { ok: true, changes, unchanged, written: wrote };
}
