// src/core/explain.ts
// "Explain this phenomenon": turn one anchor on the canvas into an ordered, evidence-bound
// step list, and project the same walk onto L0 (functions), L1 (blocks) and L2 (modules).
//
// Design constraints (reviewed):
//  - input is a CanvasModel, never a second graph; no groupProjection import, no vscode.
//  - BFS builds a tree, DFS linearises it (deterministic neighbour order), because a BFS
//    order is not a story.
//  - every L1/L2 entry carries evidenceStepIds that must exist in the step list.
//  - nothing is persisted here: explain is a query, not a document.

import type { CanvasModel, CanvasNode, CanvasEdge } from './canvasModel';
import type { StaticEvidence } from './staticGraph';

export const EXPLAIN_SCHEMA = 'cfiwv-explain/1';

export type ExplainDirection = 'callees' | 'callers' | 'both';
export type ExplainEvidenceMode = 'priority' | 'all';

export interface ExplainUnknown {
    kind:
        | 'truncated'
        | 'cycle'
        | 'anchor-not-attached'
        | 'edge-anchor-unsupported'
        | 'bundle-anchor-unsupported'
        | 'fanout-trimmed'
        | 'evidence-stale'
        | 'ir-not-joined';
    detail: string;
}

export interface ExplainEdgeRef {
    from: string;
    to: string;
    /** How we know this edge: drawn on the canvas, or resolved by the offline compiler. */
    kind: 'manual' | 'confirmed' | 'static';
    /** True when the canvas edge and the compiler edge agree (`1 + 1 = strongest`). */
    agreement?: true;
    label?: string;
}

export interface ExplainStep {
    /** Stable: `step:<sym>`. */
    id: string;
    sym: string;
    label: string;
    kind: 'function' | 'group';
    /** Linear index in the story. */
    index: number;
    /** Which step led here (absent for the anchor). */
    parent?: string;
    depth: number;
    groupChain: Array<{ id: string; title: string }>;
    edge?: ExplainEdgeRef;
    note?: string;
    code?: { file: string; line?: number };
}

/** A contiguous run of steps inside one group (A→B→A yields three runs, not two). */
export interface ExplainRun {
    groupId: string;
    title: string;
    count: number;
    evidenceStepIds: string[];
    fromStep: string;
    toStep: string;
}

export interface ExplainResult {
    schema: typeof EXPLAIN_SCHEMA;
    anchor: string;
    steps: ExplainStep[];
    levels: {
        L0: ExplainStep[];
        L1: ExplainRun[];
        L2: ExplainRun[];
    };
    unknowns: ExplainUnknown[];
    evidence?: {
        mode: ExplainEvidenceMode;
        staticEdges: number;
        attachedEdges: number;
        unattachedEdges: number;
        unresolvedCalls: number;
        stale: boolean;
        head?: string;
        /** How many of the steps in this story actually used a static edge. */
        staticUsed: number;
    };
    meta: {
        source: { level: number; nodeCount: number; edgeCount: number };
        direction: ExplainDirection;
        truncated: boolean;
        reason?: string;
    };
}

export interface ExplainInput {
    model: CanvasModel;
    anchor: string;
    direction?: ExplainDirection;
    depth?: number;
    maxSteps?: number;
    /** Offline compiler evidence; only edges between attached symbols are used. */
    evidence?: StaticEvidence;
    /** priority: a node with canvas edges never falls back to static (default). */
    evidenceMode?: ExplainEvidenceMode;
    /** Per-node branch cap; trimmed neighbours are reported, never silently dropped. */
    maxFanout?: number;
}

const DEFAULT_DEPTH = 3;
const DEFAULT_MAX_STEPS = 40;

function groupChainOf(node: CanvasNode): Array<{ id: string; title: string }> {
    if (node.band) {
        const chain: Array<{ id: string; title: string }> = [{ id: node.band.id, title: node.band.title }];
        for (const ancestor of node.ancestors || []) {
            if (ancestor.id !== node.band.id) {
                chain.push({ id: ancestor.id, title: ancestor.title });
            }
        }
        return chain;
    }
    return (node.ancestors || []).map((ancestor) => ({ id: ancestor.id, title: ancestor.title }));
}

/** Neighbour ordering: declaration order of the band, then label, then id — deterministic. */
function orderKey(node: CanvasNode, bandOrder: Map<string, number>): [number, string, string] {
    const band = node.band ? bandOrder.get(node.band.id) : undefined;
    return [band === undefined ? Number.MAX_SAFE_INTEGER : band, node.label || '', node.sym];
}

function compareKeys(a: [number, string, string], b: [number, string, string]): number {
    if (a[0] !== b[0]) return a[0] - b[0];
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;
}

export function explain(input: ExplainInput): ExplainResult {
    const { model, anchor } = input;
    const direction: ExplainDirection = input.direction || 'callees';
    const depth = Number.isFinite(input.depth) ? Math.max(0, Math.trunc(input.depth as number)) : DEFAULT_DEPTH;
    const maxSteps = Number.isFinite(input.maxSteps) ? Math.max(1, Math.trunc(input.maxSteps as number)) : DEFAULT_MAX_STEPS;

    const nodes = new Map<string, CanvasNode>();
    for (const node of model.nodes || []) {
        nodes.set(node.sym, node);
    }
    const edges = (model.edges || []) as CanvasEdge[];
    const bandOrder = new Map<string, number>();
    (model.allGroups || []).forEach((group, index) => bandOrder.set(group.id, index));

    const result: ExplainResult = {
        schema: EXPLAIN_SCHEMA,
        anchor,
        steps: [],
        levels: { L0: [], L1: [], L2: [] },
        unknowns: [],
        meta: {
            source: { level: model.level, nodeCount: nodes.size, edgeCount: edges.length },
            direction,
            truncated: false,
        },
    };

    // Anchors that are not L0 symbols: say so instead of inventing a node.
    if (anchor.startsWith('band:')) {
        result.unknowns.push({ kind: 'edge-anchor-unsupported', detail: `折叠带 ${anchor} 不是符号；先在「内容」里展开它` });
        return result;
    }
    if (anchor.startsWith('aggregate:') || anchor.startsWith('agg:')) {
        result.unknowns.push({ kind: 'bundle-anchor-unsupported', detail: `汇总边 ${anchor} 是摘要，不是一条可解释的调用；请选它连接的节点` });
        return result;
    }
    const startSym = anchor.startsWith('edge:') ? anchor.slice(5).split('->')[0] : anchor;
    const start = nodes.get(startSym);
    if (!start) {
        result.unknowns.push({ kind: 'anchor-not-attached', detail: `${startSym} 未接入画布；只有接入过的符号才能被解释` });
        return result;
    }

    const mode: ExplainEvidenceMode = input.evidenceMode || 'priority';
    const maxFanout = Number.isFinite(input.maxFanout) ? Math.max(1, Math.trunc(input.maxFanout as number)) : 6;
    const manualAdj = new Map<string, Array<{ next: string; edge: CanvasEdge }>>();
    const staticAdj = new Map<string, string[]>();
    const pushManual = (sym: string, next: string, edge: CanvasEdge) => {
        const list = manualAdj.get(sym) || [];
        if (!list.some((entry) => entry.next === next)) {
            list.push({ next, edge });
        }
        manualAdj.set(sym, list);
    };
    for (const edge of edges) {
        if (!nodes.has(edge.from) || !nodes.has(edge.to)) {
            continue;
        }
        if (direction !== 'callers') {
            pushManual(edge.from, edge.to, edge);
        }
        if (direction !== 'callees') {
            pushManual(edge.to, edge.from, edge);
        }
    }
    for (const edge of input.evidence?.edges || []) {
        if (!nodes.has(edge.from) || !nodes.has(edge.to)) {
            continue;
        }
        if (direction !== 'callers') {
            staticAdj.set(edge.from, (staticAdj.get(edge.from) || []).concat([edge.to]));
        }
        if (direction !== 'callees') {
            staticAdj.set(edge.to, (staticAdj.get(edge.to) || []).concat([edge.from]));
        }
    }
    // Direction matters: a canvas A->B must never be called "in agreement" with a static B->A.
    const staticPair = new Set<string>();
    for (const edge of input.evidence?.edges || []) {
        staticPair.add(`${edge.from}->${edge.to}`);
    }

    let trimmed = 0;
    let staticUsed = 0;

    // BFS: parent + depth (a tree, not a story yet). Neighbours are chosen per node:
    // a canvas edge always wins; static edges only fill nodes that have none (mode=priority).
    const parent = new Map<string, string | undefined>();
    const parentEdge = new Map<string, CanvasEdge | undefined>();
    const parentKind = new Map<string, ExplainEdgeRef>();
    const depthOf = new Map<string, number>();
    const queue: string[] = [startSym];
    parent.set(startSym, undefined);
    depthOf.set(startSym, 0);
    const seen = new Set<string>([startSym]);
    for (let i = 0; i < queue.length; i += 1) {
        const sym = queue[i];
        const currentDepth = depthOf.get(sym) || 0;
        if (currentDepth >= depth) {
            continue;
        }
        const manual = (manualAdj.get(sym) || []).slice();
        const fromStaticOnly = mode === 'all' || manual.length === 0;
        const neighbours: Array<{ next: string; ref: ExplainEdgeRef }> = [];
        const seenNext = new Set<string>();
        for (const entry of manual) {
            neighbours.push({
                next: entry.next,
                ref: {
                    from: entry.edge.from,
                    to: entry.edge.to,
                    kind: entry.edge.kind === 'confirmed' ? 'confirmed' : 'manual',
                    ...(staticPair.has(`${entry.edge.from}->${entry.edge.to}`) ? { agreement: true as const } : {}),
                    ...(entry.edge.label ? { label: entry.edge.label } : {}),
                },
            });
            seenNext.add(entry.next);
        }
        if (fromStaticOnly) {
            for (const next of staticAdj.get(sym) || []) {
                if (seenNext.has(next)) {
                    continue;
                }
                seenNext.add(next);
                neighbours.push({
                    next,
                    ref: { from: sym, to: next, kind: 'static' },
                });
            }
        }
        neighbours.sort((a, b) => {
            const na = nodes.get(a.next);
            const nb = nodes.get(b.next);
            return compareKeys(
                orderKey(na || ({ sym: a.next } as CanvasNode), bandOrder),
                orderKey(nb || ({ sym: b.next } as CanvasNode), bandOrder),
            );
        });
        if (neighbours.length > maxFanout) {
            trimmed += neighbours.length - maxFanout;
            neighbours.length = maxFanout;
        }
        for (const entry of neighbours) {
            const next = entry.next;
            if (seen.has(next)) {
                continue;
            }
            seen.add(next);
            parent.set(next, sym);
            parentEdge.set(next, entry.ref.kind === 'static' ? undefined : (manualAdj.get(sym) || []).find((item) => item.next === next)?.edge);
            parentKind.set(next, entry.ref);
            depthOf.set(next, currentDepth + 1);
            if (entry.ref.kind === 'static') {
                staticUsed += 1;
            }
            queue.push(next);
        }
    }

    // DFS linearisation (deterministic): a BFS listing is not a narrative.
    const children = new Map<string, string[]>();
    for (const sym of queue) {
        const p = parent.get(sym);
        if (!p) continue;
        const list = children.get(p) || [];
        list.push(sym);
        children.set(p, list);
    }
    const order = (a: string, b: string) =>
        compareKeys(orderKey(nodes.get(a)!, bandOrder), orderKey(nodes.get(b)!, bandOrder));
    const ordered: string[] = [];
    const stack: string[] = [startSym];
    while (stack.length > 0) {
        const sym = stack.pop() as string;
        ordered.push(sym);
        const kids = (children.get(sym) || []).slice().sort(order);
        for (let i = kids.length - 1; i >= 0; i -= 1) {
            stack.push(kids[i]);
        }
    }

    const stepOf = new Map<string, ExplainStep>();
    let truncated = false;
    for (const sym of ordered) {
        if (result.steps.length >= maxSteps) {
            truncated = true;
            break;
        }
        const node = nodes.get(sym)!;
        const parentSym = parent.get(sym);
        const step: ExplainStep = {
            id: `step:${sym}`,
            sym,
            label: node.label,
            kind: node.kind,
            index: result.steps.length,
            depth: depthOf.get(sym) || 0,
            groupChain: groupChainOf(node),
        };
        if (parentSym) {
            step.parent = `step:${parentSym}`;
            const ref = parentKind.get(sym);
            if (ref) {
                step.edge = ref;
            } else {
                const edge = parentEdge.get(sym);
                if (edge) {
                    step.edge = { from: edge.from, to: edge.to, kind: edge.kind === 'confirmed' ? 'confirmed' : 'manual', label: edge.label };
                }
            }
        }
        if (node.note) {
            step.note = node.note;
        }
        if (node.file) {
            step.code = node.line !== undefined ? { file: node.file, line: node.line } : { file: node.file };
        }
        stepOf.set(sym, step);
        result.steps.push(step);
    }
    if (trimmed > 0) {
        result.unknowns.push({ kind: 'fanout-trimmed', detail: `每个节点最多展开 ${maxFanout} 个分支，共剪掉 ${trimmed} 个` });
    }
    if (input.evidence) {
        result.evidence = {
            mode,
            staticEdges: input.evidence.totalEdges,
            attachedEdges: input.evidence.attachedEdges,
            unattachedEdges: input.evidence.unattachedEdges,
            unresolvedCalls: input.evidence.unresolvedCalls,
            stale: input.evidence.stale,
            head: input.evidence.head,
            staticUsed,
        };
        if (input.evidence.stale) {
            result.unknowns.push({ kind: 'evidence-stale', detail: `静态调用图来自 ${input.evidence.head || '未知提交'}，与当前 HEAD 不一致（仅警告）` });
        }
    }
    if (truncated) {
        result.meta.truncated = true;
        result.meta.reason = `max-steps(${maxSteps})`;
        result.unknowns.push({ kind: 'truncated', detail: `超过 ${maxSteps} 步已截断；可用 --max-steps 或减少 depth` });
    }
    result.levels.L0 = result.steps;

    // L1 = band runs, L2 = module runs; contiguous only (A→B→A is three runs).
    const runsFor = (groupIdOf: (step: ExplainStep) => string | undefined): ExplainRun[] => {
        const runs: ExplainRun[] = [];
        for (const step of result.steps) {
            const groupId = groupIdOf(step);
            if (!groupId) {
                continue;
            }
            const last = runs[runs.length - 1];
            if (last && last.groupId === groupId) {
                last.count += 1;
                last.evidenceStepIds.push(step.id);
                last.toStep = step.id;
                continue;
            }
            const chain = step.groupChain.find((entry) => entry.id === groupId);
            runs.push({
                groupId,
                title: chain ? chain.title : groupId,
                count: 1,
                evidenceStepIds: [step.id],
                fromStep: step.id,
                toStep: step.id,
            });
        }
        return runs;
    };
    result.levels.L1 = runsFor((step) => (step.groupChain[0] ? step.groupChain[0].id : undefined));
    result.levels.L2 = runsFor((step) => (step.groupChain[1] ? step.groupChain[1].id : undefined));
    return result;
}

export interface ExplainVerifyIssue {
    rule: 'EXPLAIN-STEP-UNKNOWN' | 'EXPLAIN-EDGE-MISSING' | 'EXPLAIN-FILE-MISSING';
    level: 'error' | 'warn';
    detail: string;
}

export interface ExplainVerifyDoc {
    anchor: string;
    /** `parent` marks a branch (a step that is not the previous step's neighbour but a child
     *  of an earlier one), which is how a tree-shaped story is allowed to be told. */
    steps: Array<string | { id?: string; sym?: string; parent?: string }>;
}

/**
 * Verify a claimed step sequence against the real L0 model. It deliberately does not
 * require the sequence to equal BFS order — a legal story may tell only the main trunk
 * (subsequences are fine) — but every step must exist, every consecutive pair must be a
 * real edge, and the file must exist.
 */
export function verifyExplain(
    model: CanvasModel,
    doc: ExplainVerifyDoc,
    options: {
        direction?: ExplainDirection;
        fileExists?: (file: string) => boolean;
        /** Static edges the story may legitimately use (same shape as explain's evidence). */
        staticEdges?: Array<{ from: string; to: string }>;
    } = {},
): ExplainVerifyIssue[] {
    const direction = options.direction || 'both';
    const anchorSym = (doc.anchor || '').replace(/^step:/, '');
    const nodes = new Map<string, CanvasNode>();
    for (const node of model.nodes || []) {
        nodes.set(node.sym, node);
    }
    const edgeKeys = new Set<string>();
    for (const edge of (model.edges || []) as CanvasEdge[]) {
        edgeKeys.add(`${edge.from}->${edge.to}`);
        if (direction === 'both') {
            edgeKeys.add(`${edge.to}->${edge.from}`);
        }
    }
    for (const edge of options.staticEdges || []) {
        edgeKeys.add(`${edge.from}->${edge.to}`);
        if (direction === 'both') {
            edgeKeys.add(`${edge.to}->${edge.from}`);
        }
    }
    const issues: ExplainVerifyIssue[] = [];
    const syms: string[] = [];
    const declaredParent = new Map<string, string>();
    for (const entry of doc.steps || []) {
        const id = typeof entry === 'string' ? entry : entry.id || '';
        const sym = typeof entry === 'string'
            ? (id.startsWith('step:') ? id.slice(5) : id)
            : (entry.sym || id.replace(/^step:/, ''));
        if (!nodes.has(sym)) {
            issues.push({ rule: 'EXPLAIN-STEP-UNKNOWN', level: 'error', detail: `${sym} 不在当前画布模型中` });
        }
        if (typeof entry === 'object' && entry.parent) {
            declaredParent.set(sym, entry.parent.replace(/^step:/, ''));
        }
        syms.push(sym);
    }
    if (doc.anchor && !nodes.has(doc.anchor.replace(/^step:/, ''))) {
        issues.push({ rule: 'EXPLAIN-STEP-UNKNOWN', level: 'error', detail: `锚点 ${doc.anchor} 不在当前画布模型中` });
    }
    if (syms.length > 0 && anchorSym && syms[0] !== anchorSym) {
        issues.push({ rule: 'EXPLAIN-STEP-UNKNOWN', level: 'error', detail: `第一步 ${syms[0]} 不是锚点 ${anchorSym}` });
    }
    for (let i = 1; i < syms.length; i += 1) {
        const forward = `${syms[i - 1]}->${syms[i]}`;
        const backward = `${syms[i]}->${syms[i - 1]}`;
        if (!edgeKeys.has(forward) && !edgeKeys.has(backward)) {
            // A tree-shaped story may jump to a sibling: that is legal only when the step
            // declares its parent and the parent appears earlier in the document.
            const parent = declaredParent.get(syms[i]);
            const parentEdgeOk = parent
                ? edgeKeys.has(`${parent}->${syms[i]}`) || (options.direction === undefined ? false : edgeKeys.has(`${syms[i]}->${parent}`))
                : false;
            const parentEarlier = parent ? syms.slice(0, i).includes(parent) : false;
            if (!parentEarlier || !parentEdgeOk) {
                issues.push({ rule: 'EXPLAIN-EDGE-MISSING', level: 'error', detail: `${syms[i - 1]} 与 ${syms[i]} 之间没有边` });
            }
        }
    }
    if (options.fileExists) {
        for (const step of doc.steps || []) {
            const sym = typeof step === 'string' ? step.replace(/^step:/, '') : (step.sym || (step.id || '').replace(/^step:/, ''));
            const node = nodes.get(sym);
            if (!node || !node.file) {
                continue;
            }
            if (!options.fileExists(node.file)) {
                issues.push({ rule: 'EXPLAIN-FILE-MISSING', level: 'error', detail: `${node.file} 不存在` });
            }
        }
    }
    return issues;
}


export interface AnchorCandidate {
    sym: string;
    label: string;
    score: number;
    why: string;
}

/**
 * Deterministic anchor search for natural-language phenomena. It never picks a winner:
 * the caller must choose one of the candidates (or ask the user to attach the function).
 */
export function searchAnchors(model: CanvasModel, query: string, limit = 20): AnchorCandidate[] {
    const text = (query || '').trim().toLowerCase();
    if (!text) {
        return [];
    }
    const scored: AnchorCandidate[] = [];
    for (const node of model.nodes || []) {
        if (node.kind !== 'function' && node.kind !== 'group') {
            continue;
        }
        const label = (node.label || '').toLowerCase();
        const sym = node.sym.toLowerCase();
        const file = (node.file || '').toLowerCase();
        const note = (node.note || '').toLowerCase();
        let score = 0;
        let why = '';
        if (label === text) {
            score = 100;
            why = 'label 完全匹配';
        } else if (label.startsWith(text)) {
            score = 80;
            why = 'label 前缀匹配';
        } else if (label.includes(text)) {
            score = 60;
            why = 'label 包含关键词';
        } else if (note.includes(text)) {
            score = 40;
            why = 'note 包含关键词';
        } else if (file.includes(text)) {
            score = 30;
            why = '文件路径包含关键词';
        } else if (sym.includes(text)) {
            score = 20;
            why = '符号 id 包含关键词';
        }
        if (score > 0) {
            scored.push({ sym: node.sym, label: node.label, score, why });
        }
    }
    scored.sort((a, b) => b.score - a.score || (a.label < b.label ? -1 : 1) || (a.sym < b.sym ? -1 : 1));
    return scored.slice(0, Math.max(1, limit));
}
