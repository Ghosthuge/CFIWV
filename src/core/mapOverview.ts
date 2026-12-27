// src/core/mapOverview.ts
// A zero-dependency architecture overview: L2 modules grouped by band, each listing its
// L1 components, plus the L0-edge-aggregated module pairs. Renders as Mermaid (no Graphviz,
// no browser, no Chromium) or plain JSON, so `cfiwv map overview` works in CI/WSL/VSIX.
//
// It is a *reading view* of the same map as `groups.yaml`: no node copies, no coordinates,
// no invented relations. `cfiwv map --layer W|I` remains the canvas projection; this is the
// "explain the framework on one page" export.

import { buildMapFacts, type MapFacts, type MapFactsModule, type MapFactsPair } from './mapFacts';

export interface MapOverviewModule extends MapFactsModule {
    /** Mermaid-safe node id. */
    nodeId: string;
}

export interface MapOverviewBand {
    id: string;
    title: string;
    modules: MapOverviewModule[];
}

export interface MapOverview {
    profile: string;
    summary: string;
    bands: MapOverviewBand[];
    edges: MapFactsPair[];
    /** Declared `group:` -> `group:` relations per pair (subset of `edges` counts). */
    declaredPairs: MapFactsPair[];
    nodes: number;
    edgesCount: number;
    l1: number;
    l2: number;
}

export type MapOverviewOutcome = { ok: true; overview: MapOverview } | { ok: false; reason: string };

function mermaidId(prefix: string, id: string): string {
    return `${prefix}_${id.replace(/[^A-Za-z0-9_]/g, '_')}`;
}

function esc(text: string): string {
    // Mermaid quoted labels: keep the text one line and avoid unescaped double quotes.
    return text.replace(/"/g, "'").replace(/\r?\n/g, ' ').trim();
}

export function buildMapOverview(root: string): MapOverviewOutcome {
    const outcome = buildMapFacts(root);
    if (!outcome.ok) return outcome;
    const facts = outcome.facts;
    const modules: MapOverviewModule[] = facts.modules.map((m) => ({
        ...m,
        nodeId: mermaidId('m', m.id),
    }));
    const byId = new Map(modules.map((m) => [m.id, m]));
    const bands: MapOverviewBand[] = facts.bands.map((band) => ({
        id: band.id,
        title: band.title,
        modules: modules.filter((m) => m.band === band.id),
    }));
    // Modules on an undeclared band (should not happen; checker rejects it) still appear.
    const placed = new Set(bands.flatMap((b) => b.modules.map((m) => m.id)));
    for (const m of modules) {
        if (!placed.has(m.id)) {
            const fallback = bands.find((b) => b.id === m.band);
            if (fallback) fallback.modules.push(m);
            else bands.push({ id: m.band, title: m.band, modules: [m] });
        }
    }
    // Resolve edge endpoints in module order (facts already sorted pairs).
    const edges = facts.crossPairs
        .filter((p) => byId.has(p.from) && byId.has(p.to))
        .map((p) => ({ from: p.from, to: p.to, count: p.count }));
    const declaredPairs = facts.declaredPairs
        .filter((p) => byId.has(p.from) && byId.has(p.to))
        .map((p) => ({ from: p.from, to: p.to, count: p.count }));
    return {
        ok: true,
        overview: {
            profile: facts.profile,
            summary: facts.summary,
            bands,
            edges,
            declaredPairs,
            nodes: facts.nodes,
            edgesCount: facts.edges,
            l1: facts.l1,
            l2: facts.l2,
        },
    };
}

/** Mermaid flowchart with subgraphs = bands, cards = L2 modules, arrows = edge counts. */
export function renderMapOverviewMermaid(overview: MapOverview): string {
    const lines: string[] = ['flowchart TB'];
    lines.push('  %% CFIWV overview · generated from .cfiwv/groups.yaml; arrows = L0-edge counts + declared relations');
    for (const band of overview.bands) {
        const bandId = mermaidId('band', band.id);
        lines.push(`  subgraph ${bandId}["${esc(band.title)} · ${esc(band.id)}"]`);
        lines.push('    direction TB');
        for (const m of band.modules) {
            const parts: string[] = [
                esc(m.title),
                `L1 ×${m.l1} · L0 ×${m.l0}`,
                ...m.components.map((c) => `• ${esc(c)}`),
            ];
            lines.push(`    ${m.nodeId}["${parts.join('<br/>')}"]`);
        }
        lines.push('  end');
    }
    const nodeOf = new Map<string, string>();
    for (const band of overview.bands) for (const m of band.modules) nodeOf.set(m.id, m.nodeId);
    const declaredOf = new Map((overview.declaredPairs ?? []).map((p) => [`${p.from}\u0000${p.to}`, p.count]));
    for (const edge of overview.edges) {
        const a = nodeOf.get(edge.from);
        const b = nodeOf.get(edge.to);
        if (!a || !b) continue;
        const declared = declaredOf.get(`${edge.from}\u0000${edge.to}`) ?? 0;
        const jumps = edge.count - declared;
        const parts: string[] = [];
        if (declared > 0) parts.push(`${declared} 条声明边`);
        if (jumps > 0) parts.push(`${jumps} 条 L0 边`);
        lines.push(`  ${a} -->|"${parts.join(' + ') || '0 条边'}"| ${b}`);
    }
    return lines.join('\n') + '\n';
}
