// src/core/sceneOverview.ts
// The whole scene at one layer, for the canvas 「图」 dock.
//
// A scene step is a projection of ONE moment. While a scene plays the dock must instead
// show the whole call chain of the scene at the layer on screen and merely FOCUS the
// current step (ViewSvg already fades everything outside `focus`), so the reader can
// pause, click a node and walk the chain step by step without the picture disappearing.
//
// The picture is still a projection, never a second source of truth: this module folds
// every step of the scene into one synthetic step and calls the SAME `projectStep()` the
// host uses for a single step. Steps that live on another layer are lifted through
// `model.liftIndex` (the same `liftBeat()` the player uses); a symbol that cannot be
// mapped onto the current canvas is skipped and reported, never invented.
//
// Pure: no fs, so the webview bundles it and node tests require it directly.

import type { CanvasModel } from './canvasModel';
import type { LiftIndex } from './lift';
import { liftBeat } from './lift';
import type { PlayScene, PlayStep } from './playback';
import type { ViewEdge, ViewIssue, ViewKind, ViewNode, ViewSpec } from './viewProject';
import { projectStep, renderMermaid } from './viewProject';

const RENDER_KINDS = new Set(['swimlane', 'sequence', 'callflow']);
const LEVEL_LABEL: Record<number, string> = { 0: 'L0', 1: 'L1', 2: 'L2' };

/** Framework and swimlane share the same lane data, with distinct dock renderers. */
export function overviewRenderKind(kind: string | null | undefined): ViewKind {
    return kind && RENDER_KINDS.has(kind) ? (kind as ViewKind) : 'swimlane';
}

/** Kinds the dock offers on one layer: framework only at L2, like the per-step picture. */
export function overviewKindsFor(level: number): string[] {
    return Number(level) === 2
        ? ['framework', 'swimlane', 'sequence', 'callflow']
        : ['sequence', 'swimlane', 'callflow'];
}

/**
 * Normalize the reader's dressing choice for the current layer: an L2 framework picture
 * must not leak onto an L0 scene (the level tabs do not offer it there), and a junk kind
 * falls back to the level default.
 */
export function overviewKindFor(level: number, requested?: string | null): string {
    return overviewKindsFor(level).includes(requested || '')
        ? (requested as string)
        : (Number(level) === 2 ? 'framework' : 'swimlane');
}

/** One step's contribution at `level`: its symbols plus the flow pairs it names. */
export interface StepAtLevel {
    syms: string[];
    flow: Array<[string, string]>;
    /** Authored on another layer: symbols that could not be mapped onto this one. */
    unmapped: number;
    lifted: boolean;
    liftable: boolean;
}

/**
 * Symbols one step contributes at `level`, plus the flow pairs it names.
 *
 * A step authored for this layer is used verbatim (the host validates its symbols). A
 * step authored for another layer goes through `liftBeat()`, which is exactly what the
 * player uses to decide whether that step can be shown here at all.
 */
export function stepSymsAtLevel(
    step: PlayStep | null | undefined,
    level: number,
    liftIndex?: LiftIndex,
    model?: Pick<CanvasModel, 'nodes' | 'edges'> | null,
): StepAtLevel {
    const syms = Array.isArray(step?.syms) ? step!.syms.slice() : [];
    const flow: Array<[string, string]> = Array.isArray(step?.flow)
        ? step!.flow
              .filter((pair) => Array.isArray(pair) && pair.length >= 2)
              .map((pair) => [pair[0], pair[1]] as [string, string])
        : [];
    if (!step || step.level === level) {
        return { syms, flow, unmapped: 0, lifted: false, liftable: syms.length > 0 };
    }
    const lifted = liftBeat(
        { title: step.title, note: step.note, syms, flow },
        level,
        liftIndex || {},
        model || { nodes: [], edges: [] },
    );
    return {
        syms: lifted.syms.slice(),
        flow: lifted.flow.map((pair) => [pair[0], pair[1]] as [string, string]),
        unmapped: lifted.unmapped,
        lifted: true,
        liftable: lifted.liftable,
    };
}

/** The first step (in playback order) that talks about `sym` at `level`, or -1. */
export function stepIndexOfSym(
    steps: ReadonlyArray<PlayStep> | null | undefined,
    sym: string | null | undefined,
    options: {
        level?: number;
        liftIndex?: LiftIndex;
        model?: (Pick<CanvasModel, 'nodes' | 'edges'> & { liftIndex?: LiftIndex }) | null;
    } = {},
): number {
    if (!sym || !Array.isArray(steps)) {
        return -1;
    }
    const level = typeof options.level === 'number' ? options.level : 0;
    // A caller that already has the model does not have to pass the index separately.
    const liftIndex = options.liftIndex || options.model?.liftIndex || {};
    for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index];
        if (!step) {
            continue;
        }
        const mapped = stepSymsAtLevel(step, level, liftIndex, options.model);
        if (mapped.syms.includes(sym)) {
            return typeof step.index === 'number' ? step.index : index;
        }
    }
    return -1;
}

/** The shape the host posts for one step, so ViewDock needs no special case. */
export interface SceneOverviewView {
    sceneId: string;
    /** The requested representation, including the dedicated framework layout. */
    kind: string;
    renderKind: ViewKind;
    title: string;
    text: string;
    spec: ViewSpec;
    level: number;
    nodes: number;
    edges: number;
    issues: ViewIssue[];
}

const dedupeIssues = (issues: ViewIssue[]): ViewIssue[] => {
    const seen = new Set<string>();
    const all: ViewIssue[] = [];
    for (const issue of issues) {
        if (!issue) {
            continue;
        }
        const key = `${issue.code}|${issue.detail}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        all.push(issue);
    }
    return all;
};

/**
 * Fold every step of the scene into one `cfiwv-view-spec/1` projection at `model.level`.
 *
 * Nodes: union of the steps' symbols at this layer, in playback order.
 * Edges: the steps' explicit `flow` pairs plus every real canvas edge between those
 * nodes (that is the call chain the author described). An authored view referenced by a
 * single step is deliberately NOT opened here: the overview is the scene, not one step.
 */
export function buildSceneOverview(
    scene: Pick<PlayScene, 'id' | 'title' | 'steps'> & { subtitle?: string },
    model: CanvasModel,
    kind?: string | null,
): SceneOverviewView {
    const steps = Array.isArray(scene?.steps) ? scene.steps : [];
    const level = typeof model?.level === 'number' ? model.level : 0;
    const requestedKind = overviewKindFor(level, kind);
    const renderKind = overviewRenderKind(requestedKind);
    const liftIndex = model?.liftIndex || {};
    const nodeSyms = new Set((model?.nodes || []).map((node) => node && node.sym).filter(Boolean));

    const syms: string[] = [];
    const flow: Array<[string, string]> = [];
    const seenSym = new Set<string>();
    const seenFlow = new Set<string>();
    const timeline: ViewEdge[] = [];
    const otherLevels = new Set<number>();
    let otherSteps = 0;
    let unmappedSteps = 0;
    let missingSyms = 0;

    const addSym = (sym: string): void => {
        if (typeof sym !== 'string' || !sym || seenSym.has(sym)) {
            return;
        }
        seenSym.add(sym);
        syms.push(sym);
    };
    const addFlow = (pair: Array<string | undefined> | string[]): void => {
        if (!Array.isArray(pair) || pair.length < 2) {
            return;
        }
        const from = pair[0];
        const to = pair[1];
        if (typeof from !== 'string' || typeof to !== 'string') {
            return;
        }
        const key = `${from}->${to}`;
        if (seenFlow.has(key)) {
            return;
        }
        seenFlow.add(key);
        flow.push([from, to]);
    };

    for (const step of steps) {
        if (!step) {
            continue;
        }
        const sameLevel = step.level === level;
        const mapped = stepSymsAtLevel(step, level, liftIndex, model);
        // A timeline records occurrences, not graph adjacency. Map each original pair
        // separately because liftBeat collapses repeated and intra-module transitions.
        if (renderKind === 'sequence') {
            const project = (sym: string) => {
                if (sameLevel || sym.startsWith('group:')) return sym;
                const group = liftIndex[sym]?.[level as 1 | 2];
                return group ? 'group:' + group : '';
            };
            const label = step.internal?.label || step.title;
            const event = (from: string, to: string) => {
                if (from && to) timeline.push({ from, to, label, stepIndex: step.index });
            };
            if (!step.flow.length && step.syms.length === 1) event(project(step.syms[0]), project(step.syms[0]));
            for (const [from, to] of step.flow) event(project(from), project(to));
        }
        if (!sameLevel) {
            otherLevels.add(step.level);
            otherSteps += 1;
            // Another layer: only symbols that really exist on this canvas enter the
            // picture. A group that cannot be resolved on this layer, or a removed node,
            // is skipped (the issue below says so) instead of drawing a node that is not
            // there.
            const present = mapped.syms.filter((sym) => nodeSyms.has(sym));
            if (present.length === 0 && mapped.syms.length > 0) {
                unmappedSteps += 1;
            }
            const presentSet = new Set(present);
            present.forEach(addSym);
            mapped.flow.forEach((pair) => {
                if (presentSet.has(pair[0]) && presentSet.has(pair[1])) {
                    addFlow(pair);
                }
            });
            continue;
        }
        // Same layer: a symbol that is no longer on this canvas (a removed node, a stale
        // group id) is skipped and reported. `band:` symbols are pseudo nodes (the whole
        // band), not canvas nodes, so they stay.
        mapped.syms.forEach((sym) => {
            if (nodeSyms.has(sym) || sym.startsWith('band:')) {
                addSym(sym);
            } else {
                missingSyms += 1;
            }
        });
        mapped.flow.forEach(addFlow);
    }

    const title = `${scene?.title || scene?.id || '场景'} · 全览`;
    const synthetic: PlayStep = {
        index: 0,
        sceneId: scene?.id || '',
        frameId: scene?.id || '',
        frameTitle: scene?.title,
        level,
        kind: 'flow',
        title,
        note: scene?.subtitle,
        syms,
        flow,
        intervalMs: 0,
    };
    const spec = projectStep(model, synthetic, renderKind);

    // A call chain is more than the scripted arrows: every real edge between the nodes
    // of the scene is part of the picture (the step's own flow keeps its label/order).
    const present = new Set(spec.nodes.map((node: ViewNode) => node.id));
    if (renderKind === 'sequence') {
        spec.edges = timeline.filter(e => present.has(e.from) && present.has(e.to));
    }
    const edgeKeys = new Set(spec.edges.map((edge: ViewEdge) => `${edge.from}->${edge.to}`));
    for (const edge of renderKind === 'sequence' ? [] : model?.edges || []) {
        if (!edge || !present.has(edge.from) || !present.has(edge.to) || edge.from === edge.to) {
            continue;
        }
        const key = `${edge.from}->${edge.to}`;
        if (edgeKeys.has(key)) {
            continue;
        }
        edgeKeys.add(key);
        spec.edges.push(edge.label ? { from: edge.from, to: edge.to, label: edge.label } : { from: edge.from, to: edge.to });
    }

    const issues: ViewIssue[] = [];
    if (missingSyms > 0) {
        issues.push({
            code: 'VIEW-OVERVIEW-MISSING',
            severity: 'warn',
            detail: missingSyms + ' 个符号不在当前层画布上，已跳过',
        });
    }
    if (otherSteps > 0) {
        const labels = [...otherLevels]
            .filter((value) => typeof value === 'number')
            .sort((a, b) => a - b)
            .map((value) => LEVEL_LABEL[value] || `L${value}`)
            .join('/');
        issues.push({
            code: 'VIEW-OVERVIEW-OTHER-LEVEL',
            severity: 'warn',
            detail: `另有 ${otherSteps} 步在 ${labels}：本层只画抬升得到的节点${unmappedSteps > 0 ? `（${unmappedSteps} 步在本层没有对应节点，已跳过）` : ''}`,
        });
    }
    if (spec.issues.some((issue) => issue.severity === 'error')) {
        issues.push({
            code: 'VIEW-OVERVIEW-EMPTY',
            severity: 'warn',
            detail: '这个场景在当前层没有可画的节点：先切到场景所在的层。',
        });
    }

    return {
        sceneId: scene?.id || '',
        kind: requestedKind,
        renderKind,
        title,
        text: renderMermaid(spec),
        spec,
        level,
        nodes: spec.nodes.length,
        edges: spec.edges.length,
        issues: dedupeIssues([...spec.issues, ...issues]),
    };
}
