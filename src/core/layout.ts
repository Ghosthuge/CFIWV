// src/core/layout.ts
// Manual node positions for the chain canvas.
//
// The user drags nodes around and the canvas must remember it; otherwise every
// relayout throws the picture away. Positions are view state, not project
// knowledge, so they live under `.cfiwv/local/` (git-ignored) and are written
// with a debounce + atomic rename. Only entries that actually changed are
// merged, so a long session does not rewrite the whole file each drag.
//
// Schema 2: coordinates are produced by the banded layout (blocks grouped). A file
// written with schema 1 holds grid coordinates that would tear the bands apart, so
// the canvas host ignores it once and tells the user to re-layout.

import * as fs from 'fs';
import * as path from 'path';

export const LAYOUT_SCHEMA = 'cfiwv-layout/3';

export interface Point {
    x: number;
    y: number;
}

export interface LayoutDoc {
    schema: string;
    /** Keyed by the same ids the Markov uses: symbol ids and `group:<id>` boxes. */
    positions: Record<string, Point>;
}

export function layoutPath(root: string): string {
    return path.join(root, '.cfiwv', 'local', 'layout.json');
}

function readDoc(file: string): LayoutDoc | undefined {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
    try {
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== 'object') {
            return undefined;
        }
        const record = parsed as Record<string, unknown>;
        const positions: Record<string, Point> = {};
        const raw = record.positions;
        if (raw && typeof raw === 'object') {
            for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
                if (!value || typeof value !== 'object') {
                    continue;
                }
                const point = value as Record<string, unknown>;
                const x = Number(point.x);
                const y = Number(point.y);
                if (Number.isFinite(x) && Number.isFinite(y)) {
                    positions[key] = { x, y };
                }
            }
        }
        return { schema: typeof record.schema === 'string' ? record.schema : LAYOUT_SCHEMA, positions };
    } catch {
        return undefined;
    }
}

/** Read the saved positions; a missing or broken file means "nothing saved yet". */
export function loadLayout(root: string): LayoutDoc {
    return readDoc(layoutPath(root)) ?? { schema: LAYOUT_SCHEMA, positions: {} };
}

/** Merge a delta of positions and write atomically. Returns the merged document. */
export function mergeLayout(
    root: string,
    delta: Record<string, Point>,
    keep?: (key: string) => boolean,
): LayoutDoc {
    const file = layoutPath(root);
    const current = loadLayout(root);
    const positions: Record<string, Point> = {};
    for (const [key, point] of Object.entries(current.positions)) {
        // A save must not resurrect coordinates for symbols that no longer exist.
        if (!keep || keep(key)) {
            positions[key] = point;
        }
    }
    for (const [key, value] of Object.entries(delta)) {
        if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y)) {
            continue;
        }
        positions[key] = { x: Math.round(value.x), y: Math.round(value.y) };
    }
    const doc: LayoutDoc = { schema: LAYOUT_SCHEMA, positions };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 0)}\n`, 'utf8');
    fs.renameSync(tmp, file);
    return doc;
}

/** Replace the whole position map (used by renames: the caller already merged). */
export function writeLayout(root: string, positions: Record<string, Point>): LayoutDoc {
    const file = layoutPath(root);
    const clean: Record<string, Point> = {};
    for (const [key, point] of Object.entries(positions)) {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
            continue;
        }
        clean[key] = { x: Math.round(point.x), y: Math.round(point.y) };
    }
    const doc: LayoutDoc = { schema: LAYOUT_SCHEMA, positions: clean };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 0)}\n`, 'utf8');
    fs.renameSync(tmp, file);
    return doc;
}

/** Positions to forget (e.g. a node disappeared); returns the merged document. */
export function pruneLayout(root: string, keep: (key: string) => boolean): LayoutDoc {
    const current = loadLayout(root);
    const positions: Record<string, Point> = {};
    for (const [key, value] of Object.entries(current.positions)) {
        if (keep(key)) {
            positions[key] = value;
        }
    }
    const file = layoutPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const doc: LayoutDoc = { schema: LAYOUT_SCHEMA, positions };
    fs.writeFileSync(file, `${JSON.stringify(doc, null, 0)}\n`, 'utf8');
    return doc;
}
