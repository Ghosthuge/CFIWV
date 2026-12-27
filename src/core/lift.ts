// src/core/lift.ts
// Project an authored L0 scene onto whatever level the canvas is showing.
//
// Scenes stay authored in L0 symbols (the only source of truth); at L1/L2/L3 a symbol is
// lifted to the group that owns it, and flow pairs become group-to-group transitions.
// Only `import type` is allowed here: this module is bundled into the webview, and a
// runtime import of groups.ts/canvasModel.ts would drag node:fs into the canvas bundle.

import type { CanvasModel, CanvasNode } from './canvasModel';
import type { SceneBeat } from './scenes';

export type LiftLevel = number;

/** sym -> group id per level; the levels present depend on how deep the tree goes. */
export interface LiftIndex {
    [sym: string]: Partial<Record<LiftLevel, string>>;
}

export interface LiftedBeat {
    level: number;
    /** Canvas symbols at this level (L0 symbols, or `group:<id>` above). */
    syms: string[];
    /** Every flow pair that could be lifted (direction kept). */
    flow: Array<[string, string]>;
    /** Pairs that also exist as real edges at this level, so they may be animated. */
    animated: Array<[string, string]>;
    /** Lifted pairs that stay inside one group (no visible transition at this level). */
    internal: number;
    /** Lifted cross-group pairs that have no real edge on this level (highlight only). */
    unanimated: number;
    /** Symbols whose mapped group does not exist on this level (whole layer not built). */
    unmapped: number;
    /** False when nothing can be shown honestly at this level. */
    liftable: boolean;
}

function ancestorAt(node: CanvasNode, level: number): string | undefined {
    if (level === 1 && node.band) {
        return node.band.id;
    }
    const hit = (node.ancestors || []).find((ancestor) => ancestor.level === level);
    return hit ? hit.id : undefined;
}

/** Build the per-level mapping from a full L0 model (host builds it once per post). */
export function buildLiftIndex(l0: CanvasModel): LiftIndex {
    // The levels worth indexing are whatever the tree actually has, so a map that nests
    // deeper than three layers still lifts instead of silently losing its top.
    const levels = new Set<number>();
    for (const node of l0.nodes || []) {
        for (const ancestor of node.ancestors || []) {
            levels.add(ancestor.level);
        }
    }
    const index: LiftIndex = {};
    for (const node of l0.nodes || []) {
        if (node.kind !== 'function') {
            continue;
        }
        const entry: Partial<Record<LiftLevel, string>> = {};
        for (const level of levels) {
            const id = ancestorAt(node, level);
            if (id) {
                entry[level] = id;
            }
        }
        if (Object.keys(entry).length > 0) {
            index[node.sym] = entry;
        }
    }
    return index;
}

/**
 * Map one beat to `level`. A beat is only "liftable" when every symbol has a group that
 * actually exists in the current model; otherwise the player must say so instead of
 * dimming an empty canvas.
 */
export function liftBeat(
    beat: SceneBeat,
    level: number,
    liftIndex: LiftIndex,
    // Only the node/edge sets are read; the webview's scene overview passes the same
    // model the player has without having to fabricate the rest of CanvasModel.
    model: Pick<CanvasModel, 'nodes' | 'edges'>,
): LiftedBeat {
    const nodeSyms = new Set((model.nodes || []).map((node) => node.sym));
    const edgeKeys = new Set<string>();
    for (const edge of model.edges || []) {
        edgeKeys.add(`${edge.from}->${edge.to}`);
    }
    const flow = (beat.flow || []).map((pair) => [pair[0], pair[1]] as [string, string]);

    if (level === 0) {
        const animated = flow.filter((pair) => edgeKeys.has(`${pair[0]}->${pair[1]}`));
        return {
            level: 0,
            syms: beat.syms.slice(),
            flow,
            animated,
            internal: 0,
            unanimated: flow.length - animated.length,
            unmapped: 0,
            liftable: beat.syms.length > 0,
        };
    }

    const syms: string[] = [];
    let unmapped = 0;
    for (const sym of beat.syms) {
        // v2 steps may already speak in groups (`group:<id>`) at L1+: use them verbatim.
        if (sym.startsWith('group:')) {
            if (nodeSyms.has(sym)) {
                if (!syms.includes(sym)) {
                    syms.push(sym);
                }
            } else {
                unmapped += 1;
            }
            continue;
        }
        const groupId = liftIndex[sym]?.[level as LiftLevel];
        if (!groupId) {
            unmapped += 1;
            continue;
        }
        const target = `group:${groupId}`;
        if (!nodeSyms.has(target)) {
            unmapped += 1;
            continue;
        }
        if (!syms.includes(target)) {
            syms.push(target);
        }
    }

    const liftedFlow: Array<[string, string]> = [];
    let internal = 0;
    for (const [from, to] of flow) {
        const fromGroup = from.startsWith('group:') ? from.slice('group:'.length) : liftIndex[from]?.[level as LiftLevel];
        const toGroup = to.startsWith('group:') ? to.slice('group:'.length) : liftIndex[to]?.[level as LiftLevel];
        if (!fromGroup || !toGroup) {
            continue;
        }
        const pair: [string, string] = [from.startsWith('group:') ? from : `group:${fromGroup}`, to.startsWith('group:') ? to : `group:${toGroup}`];
        if (pair[0] === pair[1]) {
            internal += 1;
            continue;
        }
        if (!liftedFlow.some(([a, b]) => a === pair[0] && b === pair[1])) {
            liftedFlow.push(pair);
        }
    }
    const animated = liftedFlow.filter((pair) => edgeKeys.has(`${pair[0]}->${pair[1]}`));
    return {
        level,
        syms,
        flow: liftedFlow,
        animated,
        internal,
        unanimated: Math.max(0, flow.length - internal - animated.length),
        unmapped,
        liftable: syms.length > 0 && unmapped === 0,
    };
}

export const LEVEL_LABEL: Record<number, string> = {
    0: '',
    1: 'L1 构件',
    2: 'L2 模块',
    3: 'L3 整体',
};
