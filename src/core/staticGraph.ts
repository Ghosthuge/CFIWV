// src/core/staticGraph.ts
// Read + validate + normalise an offline call graph (`cfiwv-callgraph/1`, produced by
// `npm run static` with the TypeScript compiler API). This is *evidence*, not a second
// source of truth: only edges whose two ends are already attached to the canvas may be
// used by `explain`, and everything else is counted so the gap stays visible.

import * as fs from 'fs';
import type { CanvasModel } from './canvasModel';

export const STATIC_GRAPH_SCHEMA = 'cfiwv-callgraph/1';

export interface StaticCallGraphDoc {
    schema: string;
    root?: string;
    head?: string;
    nodes?: Array<{ id?: string; file?: string }>;
    edges?: Array<{ from?: string; to?: string }>;
    unknowns?: unknown[];
    stats?: Record<string, number>;
}

export interface StaticEvidence {
    /** Only edges whose both ends are attached to the canvas. */
    edges: Array<{ from: string; to: string }>;
    totalEdges: number;
    attachedEdges: number;
    unattachedEdges: number;
    unresolvedCalls: number;
    stale: boolean;
    head?: string;
    /** False when the file was produced for another checkout (same ids, different repo). */
    rootOk: boolean;
}

export type StaticLoadResult =
    | { ok: true; doc: StaticCallGraphDoc }
    | { ok: false; error: string };

export function loadStaticGraph(file: string): StaticLoadResult {
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        return { ok: false, error: `cannot read ${file}: ${err instanceof Error ? err.message : String(err)}` };
    }
    const doc = parsed as StaticCallGraphDoc;
    if (!doc || typeof doc !== 'object' || doc.schema !== STATIC_GRAPH_SCHEMA) {
        return { ok: false, error: `${file} is not a ${STATIC_GRAPH_SCHEMA} document` };
    }
    return { ok: true, doc };
}

/**
 * Reduce the static graph to evidence the canvas can use.
 * `head` is only compared when both sides know it; a mismatch is a warn (stale), never a
 * failure — otherwise every commit would invalidate the evidence.
 */
export function normalizeStaticEvidence(
    doc: StaticCallGraphDoc,
    model: CanvasModel,
    options: { head?: string; root?: string } = {},
): StaticEvidence {
    const attached = new Set<string>();
    for (const node of model.nodes || []) {
        attached.add(node.sym);
    }
    const edges: Array<{ from: string; to: string }> = [];
    let attachedEdges = 0;
    let unattachedEdges = 0;
    const seen = new Set<string>();
    for (const edge of doc.edges || []) {
        const from = typeof edge.from === 'string' ? edge.from : '';
        const to = typeof edge.to === 'string' ? edge.to : '';
        if (!from || !to || from === to) {
            continue;
        }
        if (!attached.has(from) || !attached.has(to)) {
            unattachedEdges += 1;
            continue;
        }
        const key = `${from}->${to}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        attachedEdges += 1;
        edges.push({ from, to });
    }
    const stale = Boolean(doc.head && options.head && doc.head !== options.head);
    // `unknowns` in the call graph is capped at 200 for size; the real number lives in stats.
    const unresolvedCalls = typeof doc.stats?.unresolved === 'number'
        ? doc.stats.unresolved
        : (Array.isArray(doc.unknowns) ? doc.unknowns.length : 0);
    const rootOk = !doc.root || !options.root
        ? true
        : doc.root.replace(/\\/g, '/').toLowerCase() === options.root.replace(/\\/g, '/').toLowerCase();
    return {
        edges,
        totalEdges: Array.isArray(doc.edges) ? doc.edges.length : 0,
        attachedEdges,
        unattachedEdges,
        unresolvedCalls,
        stale,
        head: doc.head,
        rootOk,
    };
}
