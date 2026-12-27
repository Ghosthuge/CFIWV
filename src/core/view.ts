// src/core/view.ts
// Canvas view state that is NOT coordinates: which bands (blocks/modules) the user has
// collapsed. Kept in its own file on purpose — `layout.json` is rewritten wholesale on
// every drag (and only reads `positions`), so folding it in there would be wiped within
// one debounce tick.
//
// Shape: `visible` is a per-level allow-list. Missing level = everything visible; an
// explicit list (possibly empty) means "only these bands".

import * as fs from 'fs';
import * as path from 'path';

export const VIEW_SCHEMA = 'cfiwv-view/1';
/** Allow-list sentinel for "every band folded"; an empty list keeps meaning "all expanded". */
export const ALL_HIDDEN = '__all-hidden__';

export interface ViewDoc {
    schema: string;
    /** level -> band ids that stay expanded (folded = every band not listed). */
    visible: Record<string, string[]>;
    /** level -> folded module syms inside that level's bands. */
    folded?: Record<string, string[]>;
    /**
     * level -> L2 partition view: `false` = the full module wiring, `true`/`undefined` = the
     * compact one-panel-per-architecture-layer view (the default). Written by the
     * `setCompactView` webview message, one entry per level the user ever expanded.
     */
    compact?: Record<string, boolean>;
}

export function viewPath(root: string): string {
    return path.join(root, '.cfiwv', 'local', 'view.json');
}

export function loadView(root: string): ViewDoc {
    try {
        const parsed = JSON.parse(fs.readFileSync(viewPath(root), 'utf8')) as Record<string, unknown>;
        const visible: Record<string, string[]> = {};
        const raw = parsed && typeof parsed === 'object' ? parsed.visible : undefined;
        if (raw && typeof raw === 'object') {
            for (const [level, list] of Object.entries(raw as Record<string, unknown>)) {
                if (Array.isArray(list)) {
                    visible[level] = list.filter((id): id is string => typeof id === 'string');
                }
            }
        }
        const folded: Record<string, string[]> = {};
        const rawFolded = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>).folded : undefined;
        if (rawFolded && typeof rawFolded === 'object') {
            for (const [level, list] of Object.entries(rawFolded as Record<string, unknown>)) {
                if (Array.isArray(list)) {
                    const ids = list.filter((id): id is string => typeof id === 'string');
                    if (ids.length > 0) {
                        folded[level] = ids;
                    }
                }
            }
        }
        const compact: Record<string, boolean> = {};
        const rawCompact = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>).compact : undefined;
        if (rawCompact && typeof rawCompact === 'object') {
            for (const [level, value] of Object.entries(rawCompact as Record<string, unknown>)) {
                // Old files have no `compact` at all; anything that is not a boolean is ignored
                // rather than guessed, and the missing entry keeps the compact default.
                if (typeof value === 'boolean') {
                    compact[level] = value;
                }
            }
        }
        const doc: ViewDoc = { schema: VIEW_SCHEMA, visible };
        if (Object.keys(folded).length > 0) {
            doc.folded = folded;
        }
        if (Object.keys(compact).length > 0) {
            doc.compact = compact;
        }
        return doc;
    } catch {
        return { schema: VIEW_SCHEMA, visible: {} };
    }
}

export function saveView(root: string, doc: ViewDoc): void {
    const file = viewPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    const folded: Record<string, string[]> = {};
    for (const [level, list] of Object.entries(doc.folded ?? {})) {
        const ids = list.filter((id) => typeof id === 'string');
        if (ids.length > 0) {
            folded[level] = ids;
        }
    }
    const compact: Record<string, boolean> = {};
    for (const [level, value] of Object.entries(doc.compact ?? {})) {
        if (typeof value === 'boolean') {
            compact[level] = value;
        }
    }
    const payload: Record<string, unknown> = { schema: VIEW_SCHEMA, visible: doc.visible };
    if (Object.keys(folded).length > 0) {
        payload.folded = folded;
    }
    if (Object.keys(compact).length > 0) {
        payload.compact = compact;
    }
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 0)}\n`, 'utf8');
    fs.renameSync(tmp, file);
}

/** Bands hidden at `level` (the complement of the allow-list). */
export function hiddenBandsFor(view: ViewDoc, level: number, allBandIds: string[]): string[] {
    const allowed = view.visible[String(level)];
    // No entry (or an empty allow-list) means "everything expanded".
    if (!allowed || allowed.length === 0) {
        return [];
    }
    // A UI that folds the last visible band cannot send an empty allow-list (that
    // means "all expanded"), so it sends this sentinel instead.
    if (allowed.includes(ALL_HIDDEN)) {
        return [...allBandIds];
    }
    const keep = new Set(allowed);
    return allBandIds.filter((id) => !keep.has(id));
}

/** Modules folded inside their band at `level` (empty when nothing is folded). */
export function foldedModulesFor(view: ViewDoc, level: number): string[] {
    return view.folded?.[String(level)] ?? [];
}

/**
 * The L2 partition view saved for `level`: `false` only when the user explicitly expanded
 * every module edge. Old view.json files (and levels never touched) keep the compact default.
 */
export function compactViewFor(view: ViewDoc, level: number): boolean {
    return view.compact?.[String(level)] !== false;
}
