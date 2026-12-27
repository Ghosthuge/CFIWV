// src/core/export.ts
//
// Static exports of a Projection: Graphviz DOT, Mermaid flowchart, JSON and a
// Mermaid sequenceDiagram for trails.
//
// The exporters read a Projection only (never the IR), always return a string,
// and export a refused projection as a valid empty graph with the reason in a
// comment. Visual semantics follow the layer definitions.

import { leafQName } from './sym';
import type { Layer, ModuleBox, PEdge, PNode, Projection } from './types';

export interface DotExportOptions {
    /** graph label; defaults to `CFIWV <layer> · <layer description>` */
    title?: string;
    /** graph direction, defaults to LR */
    rankdir?: 'LR' | 'TB' | 'BT' | 'RL';
    /** optional clickable URL (e.g. vscode://file/<abs>:<line>) per node */
    url?: (node: PNode) => string | undefined;
}

/** One hop of a trail, in the shape of TrailHop (extra fields are ignored). */
export interface TrailSequenceHop {
    sym: string;
    note?: string;
    why?: string;
    /** 'sequence' marks an observed (human) order hop, not a call edge */
    kind?: string;
    via?: { from?: string; kind?: string; confidence?: string };
}

const MERMAID_NODE_LIMIT = 15;
const GRAPH_FONT = 'Helvetica';
const CALL_COLOR = '#c0392b';
const REVIEW_COLOR = '#e67e22';
const MODULE_FILL = '#eef4fb';
const MODULE_BORDER = '#7a9cc6';
const FOCUS_FILL = '#fff3cd';
const FOCUS_BORDER = '#c8960c';

const LAYER_DESCRIPTION: Record<Layer, string> = {
    W: 'module map',
    I: 'module interfaces',
    F: 'focus neighbourhood',
    C: 'symbol card',
};

// ---------------------------------------------------------------------------
// escaping
// ---------------------------------------------------------------------------

/**
 * Escape a text for a DOT quoted string / quoted id:
 * `"` must be quoted, newlines become `\n`, and `<` / `>` are escaped as
 * `\<` / `\>` so Graphviz records keep them literally (verified with dot 2.43:
 * the SVG shows `<` and `>` again). Backslashes are escaped first so the
 * escapes added below survive.
 */
export function escapeDotText(text: string): string {
    return text
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\r\n?/g, '\n')
        .replace(/\n/g, '\\n')
        .replace(/</g, '\\<')
        .replace(/>/g, '\\>');
}

/** Escape a text for a Mermaid quoted string (HTML entities + <br/> newlines). */
export function escapeMermaidText(text: string): string {
    return text
        .replace(/"/g, '#quot;')
        .replace(/</g, '#lt;')
        .replace(/>/g, '#gt;')
        .replace(/\|/g, '#124;')
        .replace(/\r\n?/g, '\n')
        .replace(/\n/g, '<br/>');
}

/** Collapse text so it fits on one `//` / `%%` comment line. */
function commentText(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

function countText(box: ModuleBox | undefined): string | undefined {
    if (!box) return undefined;
    const parts = [`${box.files} files`, `${box.symbols} symbols`];
    if (box.classes > 0) parts.push(`${box.classes} classes`);
    return parts.join(' · ');
}

// ---------------------------------------------------------------------------
// DOT export
// ---------------------------------------------------------------------------

function moduleBoxMap(projection: Projection): Map<string, ModuleBox> {
    const boxes = new Map<string, ModuleBox>();
    for (const box of projection.modules) boxes.set(box.id, box);
    return boxes;
}

function defaultTitle(projection: Projection): string {
    return `CFIWV ${projection.layer} · ${LAYER_DESCRIPTION[projection.layer]}`;
}

function dotNodeLine(
    node: PNode,
    box: ModuleBox | undefined,
    options: DotExportOptions,
    indent: string,
): string {
    const attrs: string[] = [];
    const labelParts: string[] = [escapeDotText(node.label)];

    if (node.kind === 'module') {
        const counts = countText(box);
        if (counts) labelParts.push(escapeDotText(counts));
        attrs.push(`label="${labelParts.join('\\n')}"`);
        attrs.push('shape=box');
        attrs.push('style="rounded,filled"');
        attrs.push(`fillcolor="${MODULE_FILL}"`);
        attrs.push(`color="${MODULE_BORDER}"`);
        if (box?.responsibility) {
            attrs.push(`tooltip="${escapeDotText(box.responsibility)}"`);
        }
    } else {
        if (node.file) {
            const location = node.line !== undefined ? `${node.file}:${node.line}` : node.file;
            labelParts.push(escapeDotText(location));
        }
        attrs.push(`label="${labelParts.join('\\n')}"`);
        attrs.push('shape=box');
        attrs.push('style="rounded,filled"');
        if (node.focus) {
            attrs.push(`fillcolor="${FOCUS_FILL}"`);
            attrs.push(`color="${FOCUS_BORDER}"`);
            attrs.push('penwidth=2');
        } else {
            attrs.push('fillcolor="#ffffff"');
            attrs.push('color="#9e9e9e"');
        }
        if (node.signature) {
            attrs.push(`tooltip="${escapeDotText(node.signature)}"`);
        }
        if (node.hop !== undefined) {
            attrs.push(`xlabel="hop ${node.hop}"`);
        }
    }

    const url = options.url?.(node);
    if (url) attrs.push(`URL="${escapeDotText(url)}"`);
    return `${indent}"${escapeDotText(node.id)}" [${attrs.join(', ')}];`;
}

function dotEdgeLine(edge: PEdge): string {
    const attrs: string[] = [];
    const needsReview = edge.dashed === true || edge.confidence === 'needs-review';

    if (edge.kind === 'aggregate') {
        const count = edge.n ?? 1;
        const share = Math.round((edge.uncertainShare ?? 0) * 100);
        let label = `${count} calls`;
        if (share > 0) label += ` · ${share}% unverified`;
        attrs.push(`label="${escapeDotText(label)}"`);
        attrs.push(`color="${needsReview ? REVIEW_COLOR : CALL_COLOR}"`);
        attrs.push('penwidth=1.6');
    } else {
        // Symbol-level edges stay unlabelled: a paragraph of name-matching
        // reasoning on every arrow drowns the picture. The dash + colour carry
        // the confidence, the reason lives in the tooltip.
        const count = edge.n ?? 1;
        if (count > 1) attrs.push(`label="${count} calls"`);
        attrs.push(`color="${needsReview ? REVIEW_COLOR : CALL_COLOR}"`);
    }
    if (edge.confidence_why) {
        attrs.push(`tooltip="${escapeDotText(edge.confidence_why)}"`);
    }
    if (needsReview) attrs.push('style=dashed');
    return `  "${escapeDotText(edge.from)}" -> "${escapeDotText(edge.to)}" [${attrs.join(', ')}];`;
}

function uniqueClusterName(moduleId: string, used: Set<string>): string {
    const base = 'cluster_' + (moduleId.replace(/[^A-Za-z0-9_]/g, '_') || 'module');
    let name = base;
    let suffix = 2;
    while (used.has(name)) {
        name = `${base}_${suffix}`;
        suffix += 1;
    }
    used.add(name);
    return name;
}

/**
 * Export a projection as Graphviz DOT.
 *
 * W: module boxes only, deliberately no arrows (the map must not imply call
 *    directions). I: module boxes plus aggregated `"N calls"` arrows. F: one
 *    dashed, transparent `subgraph cluster_<module>` per module with the
 *    functions inside; needs-review edges are dashed and carry the review note.
 * C: plain function boxes (code card neighbourhood).
 */
export function toDot(projection: Projection, options: DotExportOptions = {}): string {
    const lines: string[] = [];
    lines.push(`digraph ${projection.layer} {`);
    lines.push(
        `  graph [rankdir=${options.rankdir ?? 'LR'}, fontname="${GRAPH_FONT}", fontsize=11, ` +
            `label="${escapeDotText(options.title ?? defaultTitle(projection))}", labelloc="t"];`,
    );
    lines.push(`  node [shape=box, fontname="${GRAPH_FONT}", fontsize=10];`);
    lines.push(`  edge [fontname="${GRAPH_FONT}", fontsize=9];`);
    if (projection.layer === 'F') {
        lines.push('  graph [nodesep=0.14, ranksep=0.5, splines=spline];');
    } else if (projection.layer === 'I') {
        lines.push('  graph [nodesep=0.5, ranksep=1.1, splines=true];');
    }

    if (projection.nodes.length === 0) {
        const reason = projection.refusedReason ?? 'empty projection';
        lines.push(`  // projection refused: ${commentText(reason)}`);
        lines.push('}');
        return lines.join('\n') + '\n';
    }

    const boxes = moduleBoxMap(projection);
    const moduleNodes = projection.nodes.filter((node) => node.kind === 'module');
    const symbolNodes = projection.nodes.filter((node) => node.kind !== 'module');
    const emitted = new Set<string>();

    if (projection.layer === 'F') {
        const childrenByParent = new Map<string, PNode[]>();
        const orphans: PNode[] = [];
        for (const node of symbolNodes) {
            if (node.parent) {
                const children = childrenByParent.get(node.parent);
                if (children) children.push(node);
                else childrenByParent.set(node.parent, [node]);
            } else {
                orphans.push(node);
            }
        }

        const usedNames = new Set<string>();
        for (const moduleNode of moduleNodes) {
            const cluster = uniqueClusterName(moduleNode.id, usedNames);
            lines.push(`  subgraph ${cluster} {`);
            lines.push(`    label="${escapeDotText(moduleNode.label)}";`);
            lines.push('    style=dashed;');
            lines.push('    bgcolor="transparent";');
            lines.push('    color="#8c99a8";');
            lines.push('    penwidth=1.2;');
            emitted.add(moduleNode.id);
            for (const child of childrenByParent.get(moduleNode.id) ?? []) {
                lines.push(dotNodeLine(child, undefined, options, '    '));
                emitted.add(child.id);
            }
            lines.push('  }');
            childrenByParent.delete(moduleNode.id);
        }
        // functions whose module was not drawn (defensive: should not happen)
        for (const children of childrenByParent.values()) {
            for (const child of children) {
                lines.push(dotNodeLine(child, undefined, options, '  '));
                emitted.add(child.id);
            }
        }
        // Symbols that no modules.yaml entry claims are still drawn, but in one
        // labelled box of their own: "unassigned" must be visible, not scattered.
        if (orphans.length > 0) {
            lines.push('  subgraph cluster_unassigned {');
            lines.push('    label="unassigned (no module in modules.yaml)";');
            lines.push('    style=dashed;');
            lines.push('    bgcolor="transparent";');
            lines.push('    color="#c9a227";');
            lines.push('    penwidth=1.2;');
            for (const orphan of orphans) {
                lines.push(dotNodeLine(orphan, undefined, options, '    '));
                emitted.add(orphan.id);
            }
            lines.push('  }');
        }
    } else {
        // W / I: module boxes. C: function boxes.
        for (const node of moduleNodes) {
            lines.push(dotNodeLine(node, boxes.get(node.id), options, '  '));
            emitted.add(node.id);
        }
        for (const node of symbolNodes) {
            lines.push(dotNodeLine(node, undefined, options, '  '));
            emitted.add(node.id);
        }
    }

    let skipped = 0;
    for (const edge of projection.edges) {
        if (!emitted.has(edge.from) || !emitted.has(edge.to)) {
            skipped += 1;
            continue;
        }
        lines.push(dotEdgeLine(edge));
    }
    if (skipped > 0) {
        lines.push(`  // skipped ${skipped} edge(s) whose endpoints are not drawn`);
    }

    lines.push('}');
    return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Mermaid flowchart export
// ---------------------------------------------------------------------------

/** Focus first so that truncation never hides the symbol the view is about. */
function mermaidNodeOrder(projection: Projection): PNode[] {
    const nodes = [...projection.nodes];
    const focusIndex = nodes.findIndex((node) => node.focus === true);
    if (focusIndex > 0) {
        const [focus] = nodes.splice(focusIndex, 1);
        nodes.unshift(focus);
    }
    return nodes;
}

/**
 * Export a projection as a Mermaid flowchart (`flowchart TB`).
 *
 * A snapshot is capped at 15 nodes: static mermaid pictures must stay legible,
 * so anything beyond that is truncated with an explanatory `%%` comment (layer
 * semantics stay available through DOT export).
 */
export function toMermaid(projection: Projection): string {
    const lines: string[] = ['flowchart TB'];
    lines.push('  %% CFIWV projection snapshot · 观察顺序 ≠ 运行时序：本图只表达 call/aggregate 关系');

    if (projection.nodes.length === 0) {
        lines.push(`  %% refused: ${commentText(projection.refusedReason ?? 'empty projection')}`);
        return lines.join('\n') + '\n';
    }

    const ordered = mermaidNodeOrder(projection);
    const kept = ordered.slice(0, MERMAID_NODE_LIMIT);
    const keptIds = new Map<string, string>();
    kept.forEach((node, index) => keptIds.set(node.id, `n${index}`));

    if (ordered.length > kept.length) {
        lines.push(
            `  %% truncated: ${MERMAID_NODE_LIMIT} of ${ordered.length} nodes ` +
                `(mermaid snapshot limit ${MERMAID_NODE_LIMIT})`,
        );
    }
    if (projection.meta.truncated) {
        lines.push(
            `  %% projection truncated by budgets: ${projection.meta.drawnNodes}/` +
                `${projection.meta.totalNodes} nodes, ${projection.meta.drawnEdges}/` +
                `${projection.meta.totalEdges} edges`,
        );
    }

    const boxes = moduleBoxMap(projection);
    for (const node of kept) {
        const id = keptIds.get(node.id);
        if (!id) continue;
        const labelParts = [escapeMermaidText(node.label)];
        const counts = countText(boxes.get(node.id));
        if (counts) labelParts.push(escapeMermaidText(counts));
        lines.push(`  ${id}["${labelParts.join('<br/>')}"]`);
    }

    let skipped = 0;
    for (const edge of projection.edges) {
        const from = keptIds.get(edge.from);
        const to = keptIds.get(edge.to);
        if (!from || !to) {
            skipped += 1;
            continue;
        }
        const needsReview = edge.dashed === true || edge.confidence === 'needs-review';
        const arrow = needsReview ? '-.->' : '-->';
        let label = '';
        if (edge.kind === 'aggregate') {
            label = `${edge.n ?? 1} calls`;
        } else if (needsReview) {
            label = edge.confidence_why ? `needs-review: ${edge.confidence_why}` : 'needs-review';
        } else if (edge.label && edge.label.length > 0) {
            label = edge.label;
        }
        const text = label ? `|"${escapeMermaidText(label)}"|` : '';
        lines.push(`  ${from} ${arrow}${text} ${to}`);
    }
    if (skipped > 0) {
        lines.push(`  %% skipped ${skipped} edge(s) whose endpoints are not in the snapshot`);
    }

    return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// JSON export
// ---------------------------------------------------------------------------

/** Export a projection as pretty JSON (stable, 2-space indented, trailing \n). */
export function toJson(projection: Projection): string {
    return JSON.stringify(projection, null, 2) + '\n';
}

// ---------------------------------------------------------------------------
// Mermaid sequence diagram (trail export)
// ---------------------------------------------------------------------------

function shortSymbolName(sym: string): string {
    const lastColon = sym.lastIndexOf(':');
    const tail = lastColon >= 0 ? sym.slice(lastColon + 1) : sym;
    return leafQName(tail) || sym;
}

function labelFor(sym: string, labels: Record<string, string>): string {
    return labels[sym] ?? shortSymbolName(sym);
}

function describeHop(hop: TrailSequenceHop, labels: Record<string, string>): string {
    const pieces: string[] = [];
    if (hop.note) pieces.push(hop.note);
    if (hop.why) pieces.push(hop.why);
    return pieces.length > 0 ? pieces.join(' - ') : labelFor(hop.sym, labels);
}

/**
 * Export an observed trail as a Mermaid sequence diagram.
 *
 * A trail records the order in which a human followed symbols - which is *not*
 * a runtime call order. Call hops are drawn solid (`->>`), observed "next"
 * hops dashed (`-->>`), and every sequence hop carries a comment saying so.
 */
export function toSequenceMermaid(
    path: TrailSequenceHop[],
    labels: Record<string, string> = {},
): string {
    const lines: string[] = ['sequenceDiagram'];
    lines.push('  %% 观察顺序 ≠ 运行时序：记录的是「看过的下一步」，不是 call 边；调用关系见 F 层。');
    lines.push('  %% solid ->> = call hop, dashed -->> = observed sequence hop (order, not a call).');

    if (path.length === 0) {
        lines.push('  %% (empty trail: no hops to export)');
        return lines.join('\n') + '\n';
    }

    lines.push('  autonumber');

    // participants in first-appearance order, declared before any message
    const participantIds = new Map<string, string>();
    const participants: string[] = [];
    const ensureParticipant = (sym: string): void => {
        if (participantIds.has(sym)) return;
        participantIds.set(sym, `p${participants.length}`);
        participants.push(sym);
    };
    for (const hop of path) {
        if (hop.via?.from) ensureParticipant(hop.via.from);
        ensureParticipant(hop.sym);
    }
    for (const sym of participants) {
        const id = participantIds.get(sym);
        if (id) lines.push(`  participant ${id} as ${escapeMermaidText(labelFor(sym, labels))}`);
    }

    let previous: string | undefined;
    path.forEach((hop, index) => {
        const hopNumber = index + 1;
        const target = participantIds.get(hop.sym);
        if (!target) return; // defensive: ensureParticipant() registered it above
        const fromSym = hop.via?.from ?? previous;
        const text = escapeMermaidText(describeHop(hop, labels));
        const isSequence = hop.kind === 'sequence' || hop.via?.kind === 'sequence';

        if (!fromSym) {
            lines.push(`  Note over ${target}: ${text}`);
        } else {
            const from = participantIds.get(fromSym) ?? target;
            const arrow = isSequence ? '-->>' : '->>';
            if (isSequence) {
                lines.push(`  %% hop ${hopNumber} is a sequence hop (order, not a call)`);
            }
            lines.push(`  ${from}${arrow}${target}: ${text}`);
        }
        previous = hop.sym;
    });

    return lines.join('\n') + '\n';
}
