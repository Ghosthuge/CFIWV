// src/mcp/edgeContext.ts
// The `cfiwv-edge-context/1` payload for an authored edge. Edges are independent map
// entities (`groups.yaml` -> `edges:`), not merely decorations of two nodes, so the agent
// can read one by id and explain the relationship itself.

import { type CanvasDoc, type StoredEdge } from '../core/groups';
import { sanitizeText } from './nodeContext';

export const EDGE_CONTEXT_SCHEMA = 'cfiwv-edge-context/1';

export interface EdgeContextPayload {
    schema: typeof EDGE_CONTEXT_SCHEMA;
    v: 1;
    map: {
        summary: string;
        profile: string;
        scale: { nodes: number; edges: number; groups: number };
        level: number;
    };
    maxContextChars: number;
    mapHash: string;
    kind: 'edge';
    edgeId: string;
    from: { sym: string; label: string; note?: string };
    to: { sym: string; label: string; note?: string };
    edge: { label: string; kind: string; evidence?: string; rationale?: string };
}

export interface ResolvedEdge {
    edge: StoredEdge;
    id: string;
}

/** Accept `edge:<from>-><to>`, `<from>-><to>`, or a raw from/to pair. */
export function resolveEdge(doc: CanvasDoc, edgeId: string): ResolvedEdge | undefined {
    const raw = edgeId.startsWith('edge:') ? edgeId.slice('edge:'.length) : edgeId;
    const at = raw.indexOf('->');
    if (at > 0) {
        const from = raw.slice(0, at);
        const to = raw.slice(at + 2);
        const edge = doc.edges.find((entry) => entry.from === from && entry.to === to);
        return edge ? { edge, id: `edge:${from}->${to}` } : undefined;
    }
    return undefined;
}

function labelOf(doc: CanvasDoc, sym: string): string {
    const symbol = doc.symbols[sym];
    const raw = symbol && typeof symbol.label === 'string' && symbol.label.trim().length > 0 ? symbol.label : sym;
    return sanitizeText(raw, 200);
}

function noteOf(doc: CanvasDoc, sym: string): string | undefined {
    const note = doc.symbols[sym]?.note;
    return typeof note === 'string' && note.trim().length > 0 ? sanitizeText(note, 500) : undefined;
}

export function buildEdgeContext(
    doc: CanvasDoc,
    edgeId: string,
    level: number,
    mapHash: string,
    maxContextChars: number,
): EdgeContextPayload | undefined {
    const resolved = resolveEdge(doc, edgeId);
    if (!resolved) {
        return undefined;
    }
    const { edge, id } = resolved;
    const fromNote = noteOf(doc, edge.from);
    const toNote = noteOf(doc, edge.to);
    return {
        schema: EDGE_CONTEXT_SCHEMA,
        v: 1,
        map: {
            summary: sanitizeText(doc.summary ?? '', 500),
            profile: sanitizeText(doc.profile ?? 'plugin', 50),
            scale: { nodes: doc.nodes.length, edges: doc.edges.length, groups: doc.groups.length },
            level,
        },
        maxContextChars,
        mapHash,
        kind: 'edge',
        edgeId: id,
        from: { sym: edge.from, label: labelOf(doc, edge.from), ...(fromNote ? { note: fromNote } : {}) },
        to: { sym: edge.to, label: labelOf(doc, edge.to), ...(toNote ? { note: toNote } : {}) },
        edge: {
            label: sanitizeText(edge.label ?? '', 300),
            kind: edge.kind ?? 'manual',
            ...(edge.evidence ? { evidence: sanitizeText(edge.evidence, 300) } : {}),
            ...(edge.rationale ? { rationale: sanitizeText(edge.rationale, 300) } : {}),
        },
    };
}
