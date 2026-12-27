// src/core/viewProject.ts
// Project one scene step into a standalone view: the same IR, three dressings.
//
// A step already names the nodes it is about (`syms`) and the arrows between
// them (`flow`). Rendering that as a swimlane / sequence / call-flow diagram is
// therefore a *projection*, not a second source of truth: the map stays in
// groups.yaml, the story stays in scenes.yaml, and this file only says how to
// draw one moment of it. `renderMermaid()` turns a spec into text the user can
// paste anywhere (docs, PR, wiki) without the plugin.

import type { CanvasModel, CanvasNode } from './canvasModel';
import type { PlayStep } from './playback';
import type { ViewDef } from './views';

export type ViewKind = 'swimlane' | 'sequence' | 'callflow';

export interface ViewKit {
    kind: ViewKind;
    title: string;
    blurb: string;
}

/** The three v1 renderers. Kept small on purpose: one IR, few dressings. */
export const VIEW_KINDS: ViewKit[] = [
    { kind: 'swimlane', title: '泳道图', blurb: '谁在哪条泳道里动手：按模块/层分列，箭头是调用。' },
    { kind: 'sequence', title: '时序图', blurb: '按发生顺序排：每个参与者一条竖线，消息依次落下。' },
    { kind: 'callflow', title: '调用流', blurb: '按深度分层：从入口出发，第几跳在第几行。' },
];

export function isViewKind(value: unknown): value is ViewKind {
    return value === 'swimlane' || value === 'sequence' || value === 'callflow';
}

export function viewKit(kind: ViewKind): ViewKit {
    return VIEW_KINDS.find((k) => k.kind === kind) ?? VIEW_KINDS[0];
}

export interface ViewIssue {
    code: string;
    severity: 'error' | 'warn';
    detail: string;
}

export interface ViewLane {
    /** band:<layer> for whole-view lanes, group:<id> for modules, lane:unassigned otherwise. */
    id: string;
    title: string;
}

export interface ViewNode {
    id: string;
    /** Node sym as written in scenes.yaml (function:… / group:… / band:…). */
    sym: string;
    label: string;
    kind: 'group' | 'function';
    level: number;
    lane: string;
}

export interface ViewEdge {
    /** Scene sequence only. Repeated messages have distinct source steps. */
    stepIndex?: number;
    from: string;
    to: string;
    label?: string;
}

export interface ViewSpec {
    schema: 'cfiwv-view-spec/1';
    kind: ViewKind;
    title: string;
    subtitle?: string;
    lanes: ViewLane[];
    nodes: ViewNode[];
    edges: ViewEdge[];
    issues: ViewIssue[];
}

const UNASSIGNED = 'lane:unassigned';
const BAND_TITLE: Record<string, string> = {
    host: '宿主层',
    feature: '功能层',
    support: '支撑层',
    unlayered: '未分层',
};

/** Title of a custom band (`model.bands`); undefined on a legacy map. */
function customBandTitle(model: CanvasModel, id: string): string | undefined {
    const band = Array.isArray(model.bands) ? model.bands.find((entry) => entry.id === id) : undefined;
    return band ? band.title : undefined;
}

function nodeOf(model: CanvasModel, sym: string): CanvasNode | undefined {
    return model.nodes.find((n) => n.sym === sym);
}

function groupTitle(model: CanvasModel, id: string): string | undefined {
    return model.allGroups.find((g) => g.id === id)?.title;
}

/** Lane for one node: its band, then its module ancestor, then itself, then unassigned. */
function laneOf(model: CanvasModel, sym: string): ViewLane {
    const node = nodeOf(model, sym);
    if (sym.startsWith('band:')) {
        const id = sym.slice('band:'.length);
        const custom = customBandTitle(model, id);
        return { id: sym, title: custom ?? BAND_TITLE[id] ?? id };
    }
    // Custom-band maps: the host attaches `band` to L2 module nodes; the lane id keeps the
    // `band:<id>` convention so scene symbols and lane lists agree.
    if (node?.level === 2 && node.band?.id) {
        return { id: `band:${node.band.id}`, title: node.band.title || node.band.id };
    }
    if (node?.layer) return { id: `band:${node.layer}`, title: BAND_TITLE[node.layer] ?? node.layer };
    const module = node?.ancestors?.find((a) => a.level === 2);
    if (module) return { id: `group:${module.id}`, title: module.title };
    const own = sym.startsWith('group:') ? groupTitle(model, sym.slice('group:'.length)) : undefined;
    if (own) return { id: sym, title: own };
    return { id: UNASSIGNED, title: '未归属' };
}

const LAYER_ORDER = ['host', 'feature', 'support', 'unlayered'];

/**
 * Band lanes follow the map's own order: the authored `bands:` on a custom map, the
 * legacy host -> feature -> support order otherwise. Other lanes keep encounter order.
 */
function sortLanes(lanes: ViewLane[], model: CanvasModel): void {
    const order = Array.isArray(model.bands) && model.bands.length > 0
        ? model.bands.map((band) => band.id)
        : LAYER_ORDER;
    const rank = (lane: ViewLane): number => {
        if (!lane.id.startsWith('band:')) return order.length + 1;
        const index = order.indexOf(lane.id.slice('band:'.length));
        return index < 0 ? order.length : index;
    };
    lanes.sort((a, b) => rank(a) - rank(b));
}

function labelOf(model: CanvasModel, sym: string): string {
    const node = nodeOf(model, sym);
    if (node) return node.label;
    if (sym.startsWith('group:')) return groupTitle(model, sym.slice('group:'.length)) ?? sym;
    if (sym.startsWith('band:')) {
        const id = sym.slice('band:'.length);
        return customBandTitle(model, id) ?? BAND_TITLE[id] ?? sym;
    }
    return sym;
}

function kindOf(model: CanvasModel, sym: string): 'group' | 'function' {
    if (sym.startsWith('group:') || sym.startsWith('band:')) return 'group';
    return nodeOf(model, sym)?.kind ?? 'function';
}

/**
 * Project one step. Never throws: unknown symbols / empty steps are reported as
 * issues so the player can show "this step has nothing to draw" instead of a
 * blank canvas.
 */
/**
 * Project an authored view (`.cfiwv/views.yaml`) into a ViewSpec.
 *
 * A view is a node subset of ONE level; edges default to the real edges inside
 * that subset, so a hand-authored diagram cannot disagree with the canvas.
 */
export function projectView(model: CanvasModel, view: ViewDef, kind?: ViewKind): ViewSpec {
    const kindValue: ViewKind = kind ?? (view.kind === 'framework' ? 'swimlane' : (view.kind as ViewKind));
    const nodeSet = new Set(view.nodes);
    const flow: Array<[string, string]> = view.edges.length > 0 || kindValue === 'sequence'
        ? view.edges
        : model.edges
              .filter((edge) => nodeSet.has(edge.from) && nodeSet.has(edge.to))
              .map((edge) => [edge.from, edge.to] as [string, string]);
    const step: PlayStep = {
        index: 0,
        sceneId: `view:${view.id}`,
        frameId: view.id,
        frameTitle: view.title,
        level: view.level,
        kind: flow.length > 0 ? 'flow' : 'internal',
        title: view.title,
        note: view.note,
        syms: view.nodes,
        flow,
        intervalMs: 0,
    };
    const spec = projectStep(model, step, kindValue);
    if (kindValue === 'sequence' && !flow.length) {
        spec.edges = [];
        spec.issues.push({code:'VIEW-NO-SEQUENCE',severity:'warn',detail:'没有编排消息顺序，请打开方案的时序图或为视图指定有序边'});
    }
    return { ...spec, title: view.title, subtitle: view.note || spec.subtitle, kind: kindValue };
}

export function projectStep(model: CanvasModel, step: PlayStep, kind: ViewKind): ViewSpec {
    const issues: ViewIssue[] = [];
    const nodes: ViewNode[] = [];
    const lanes: ViewLane[] = [];
    const seen = new Set<string>();

    const add = (sym: string): void => {
        if (seen.has(sym)) return;
        seen.add(sym);
        const lane = laneOf(model, sym);
        if (!lanes.some((l) => l.id === lane.id)) lanes.push(lane);
        nodes.push({
            id: sym,
            sym,
            label: labelOf(model, sym),
            kind: kindOf(model, sym),
            level: step.level,
            lane: lane.id,
        });
    };

    for (const sym of step.syms) {
        if (!nodeOf(model, sym) && !sym.startsWith('group:') && !sym.startsWith('band:')) {
            issues.push({ code: 'VIEW-STEP-UNKNOWN-NODE', severity: 'warn', detail: `节点 ${sym} 不在当前层（跳过）` });
            continue;
        }
        add(sym);
    }

    const edges: ViewEdge[] = [];
    const seenEdge = new Set<string>();
    const pushEdge = (from: string, to: string, label?: string): void => {
        if (!seen.has(from) || !seen.has(to)) return;
        const key = `${from}->${to}`;
        if (kind !== 'sequence' && seenEdge.has(key)) return;
        seenEdge.add(key);
        edges.push(label ? { from, to, label } : { from, to });
    };

    for (const [from, to] of step.flow) pushEdge(from, to);

    // A call-flow is about the call graph, not just this step's scripted arrows:
    // pull in the real edges between the step's nodes (they were verified by the
    // scene validator, so they exist).
    if (kind === 'callflow' && step.level === 0) {
        for (const edge of model.edges) {
            if (seen.has(edge.from) && seen.has(edge.to)) pushEdge(edge.from, edge.to, edge.label);
        }
    }

    // Sequence of a single-node step still needs one message, otherwise the
    // diagram would be empty while the scene is saying "this one works inside".
    if (kind === 'sequence' && edges.length === 0 && nodes.length === 1 && !step.flow.length) {
        const only = nodes[0];
        edges.push({ from: only.id, to: only.id, label: step.internal?.label || '内部工作' });
    }

    if (nodes.length === 0) {
        issues.push({ code: 'VIEW-EMPTY-STEP', severity: 'error', detail: '这一步没有任何可画的节点' });
    }

    sortLanes(lanes, model);

    return {
        schema: 'cfiwv-view-spec/1',
        kind,
        title: step.title,
        subtitle: [step.frameTitle, step.note].filter(Boolean).join(' · ') || undefined,
        lanes,
        nodes,
        edges,
        issues,
    };
}

/** Escape one label for Mermaid: no pipes/quotes/newlines, no accidental HTML. */
export function mermaidText(value: string): string {
    return value
        .replace(/\r?\n/g, ' ')
        .replace(/["|]/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

function mermaidId(index: number): string {
    return `n${index}`;
}

/**
 * Render a spec as Mermaid. Deliberately plain: subgraph per lane for the
 * swimlane dress, participants for the sequence dress, and a TD flowchart for
 * the call flow. Callers put the result in a ```mermaid fence.
 */
export function renderMermaid(spec: ViewSpec): string {
    const ids = new Map<string, string>();
    spec.nodes.forEach((node, index) => ids.set(node.sym, mermaidId(index)));
    const name = (sym: string): string => ids.get(sym) ?? sym;
    const label = (sym: string): string => mermaidText(spec.nodes.find((n) => n.sym === sym)?.label ?? sym);

    if (spec.kind === 'sequence') {
        const lines = ['sequenceDiagram'];
        lines.push(`    autonumber`);
        for (const node of spec.nodes) {
            lines.push(`    participant ${name(node.sym)} as ${mermaidText(node.label)}`);
        }
        if (spec.nodes.length === 0) lines.push('    Note over ' + name(spec.nodes[0]?.sym ?? '') + ': 空');
        for (const edge of spec.edges) {
            const from = name(edge.from);
            const to = name(edge.to);
            if (from === to) lines.push(`    ${from}->>${from}: ${mermaidText(edge.label ?? '内部工作')}`);
            else lines.push(`    ${from}->>${to}: ${mermaidText(edge.label ?? '→')}`);
        }
        return lines.join('\n');
    }

    const direction = spec.kind === 'callflow' ? 'TD' : 'LR';
    const lines = [`flowchart ${direction}`];
    const byLane = new Map<string, ViewNode[]>();
    for (const node of spec.nodes) {
        const list = byLane.get(node.lane) ?? [];
        list.push(node);
        byLane.set(node.lane, list);
    }
    const unassigned = byLane.get(UNASSIGNED);
    byLane.delete(UNASSIGNED);

    let laneIndex = 0;
    for (const lane of spec.lanes) {
        const members = byLane.get(lane.id);
        if (!members || members.length === 0) continue;
        if (spec.kind === 'swimlane') {
            lines.push(`    subgraph lane_${laneIndex++}["${mermaidText(lane.title)}"]`);
            for (const node of members) lines.push(`        ${name(node.sym)}["${mermaidText(node.label)}"]`);
            lines.push('    end');
        } else {
            for (const node of members) lines.push(`    ${name(node.sym)}["${mermaidText(node.label)}"]`);
        }
    }
    for (const node of unassigned ?? []) lines.push(`    ${name(node.sym)}["${mermaidText(node.label)}"]`);

    // callflow draws the depth as bands, computed from the arrows we have.
    if (spec.kind === 'callflow') {
        const depth = callDepths(spec);
        const buckets = new Map<number, ViewNode[]>();
        for (const node of spec.nodes) {
            const d = depth.get(node.sym) ?? 0;
            const list = buckets.get(d) ?? [];
            list.push(node);
            buckets.set(d, list);
        }
        lines.length = 1;
        for (const d of [...buckets.keys()].sort((a, b) => a - b)) {
            lines.push(`    subgraph hop_${d}["第 ${d} 跳"]`);
            for (const node of buckets.get(d) ?? []) lines.push(`        ${name(node.sym)}["${mermaidText(node.label)}"]`);
            lines.push('    end');
        }
    }

    for (const edge of spec.edges) {
        const arrow = edge.label ? `-->|${mermaidText(edge.label)}|` : '-->';
        lines.push(`    ${name(edge.from)} ${arrow} ${name(edge.to)}`);
    }
    if (spec.nodes.length === 0) lines.push('    empty["（这一步没有节点）"]');
    return lines.join('\n');
}

/** BFS depth from the step's roots (nodes with no incoming arrow). */
export function callDepths(spec: ViewSpec): Map<string, number> {
    const incoming = new Map<string, number>();
    for (const node of spec.nodes) incoming.set(node.sym, 0);
    for (const edge of spec.edges) {
        if (edge.from !== edge.to) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    }
    const depth = new Map<string, number>();
    const roots = spec.nodes.filter((n) => (incoming.get(n.sym) ?? 0) === 0).map((n) => n.sym);
    const queue: string[] = roots.length > 0 ? roots : spec.nodes.slice(0, 1).map((n) => n.sym);
    for (const root of queue) depth.set(root, 0);
    while (queue.length > 0) {
        const current = queue.shift() as string;
        const d = depth.get(current) ?? 0;
        for (const edge of spec.edges) {
            if (edge.from !== current || edge.to === current) continue;
            const next = (depth.get(edge.to) ?? Number.POSITIVE_INFINITY);
            if (next > d + 1) {
                depth.set(edge.to, d + 1);
                queue.push(edge.to);
            }
        }
    }
    return depth;
}
