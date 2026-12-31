// media/canvas/sceneHighlight.js
// Pure rules for the two things a running scene must make obvious:
//   1. which lines belong to the current step (bright, optionally flowing) and which ones
//      are background (dimmed) — an internal step legitimately has no line, a two-node
//      step must light its arrow;
//   2. which lines are related to the user's selection (a selected node lights its lines,
//      a selected edge lights itself).
// Kept dependency-free on purpose: app.jsx applies the result, node tests assert it.

/** The bright accent for the current step. canvas.css uses the same value. */
export const SCENE_STROKE = '#5ee1ff';
/** The selection accent. canvas.css uses the same value. */
export const RELATED_STROKE = '#ffd166';

const edgeKey = (edge) => `${edge && edge.source}->${edge && edge.target}`;

// A visible stub can stand for several real endpoints. Match the original
// pairs for filters and playback, the drawn endpoints for pointer selection.
function membersOf(edge) {
    return edge.data?.edge?.members || edge.data?.members;
}

export function matchesLink(edge, matches) {
    const members = membersOf(edge);
    return members?.length
        ? members.some(({ from, to }) => matches(from, to))
        : matches(edge.source, edge.target);
}

export function matchesNode(node, syms) {
    return syms.has(node.id) || node.data?.node?.foldedSyms?.some(sym => syms.has(sym));
}

/** True when the edge's own data already marks it as a summary (aggregate) line. */
function isSummary(edge) {
    return Boolean(edge && edge.data && edge.data.summary);
}

/**
 * Pairs of symbols the current step animates / highlights.
 *
 * `lifted.flow` is authoritative when the scene names explicit flow pairs (it is already
 * lifted to the shown level). Otherwise every edge whose ends both belong to the step is
 * the step's business — that is what reads as "these two talk" without extra authoring.
 * A collapsed partition edge (L2 compact view) carries its member edges: a step line that
 * lives inside one of those members still lights the aggregate bundle.
 */
export function sceneFlowKeysOf({ sceneStep, lifted, sceneSyms, edges } = {}) {
    if (!sceneStep) {
        return null;
    }
    const explicit = lifted?.flow?.length > 0;
    const pairs = pairKeys(lifted?.flow);
    const keys = new Set(pairs);
    const matches = explicit
        ? (from, to) => pairs.has(from + '->' + to)
        : (from, to) => sceneSyms?.has(from) && sceneSyms.has(to);
    for (const edge of edges || []) {
        if (matchesLink(edge, matches)) keys.add(edgeKey(edge));
    }
    return keys;
}

/** `a->b` keys of the flow pairs that really exist as edges on this level (may animate). */
export function animatedKeysOf(lifted) {
    return pairKeys(lifted?.animated);
}

function pairKeys(pairs) {
    const keys = new Set();
    if (Array.isArray(pairs)) {
        for (const pair of pairs) {
            if (Array.isArray(pair) && pair.length >= 2) {
                keys.add(`${pair[0]}->${pair[1]}`);
            }
        }
    }
    return keys;
}

function withClass(edge, extra) {
    const base = typeof edge.className === 'string' && edge.className.length > 0 ? edge.className : 'cf-edge';
    return extra ? `${base} ${extra}` : base;
}

/**
 * Apply the step's highlight. `flowKeys === null` means "no scene": the list is returned
 * untouched. Edges outside the step get `cf-scene-dim`; the step's own edges get
 * `cf-scene-edge` (and `cf-scene-flow` while playback is running and the pair is real).
 *
 * The stroke/width go into the edge style as well as the class: React Flow puts the
 * class on the `<g>` wrapper while the colour is an inline style on the `<path>`, and a
 * scene line must stay obvious even if a stylesheet is slow to load.
 */
export function decorateSceneEdges(edges, { flowKeys, animatedKeys, playing } = {}) {
    if (!flowKeys) {
        return edges;
    }
    const animated = animatedKeys instanceof Set ? animatedKeys : new Set();
    let order = 0;
    return (edges || []).map((edge) => {
        const key = edgeKey(edge);
        if (!flowKeys.has(key)) {
            return {
                ...edge,
                className: withClass(edge, 'cf-scene-dim'),
                data: edge.data ? { ...edge.data, dimmed: true } : edge.data,
            };
        }
        const delay = order * 240;
        order += 1;
        const canFlow = Boolean(playing) && !isSummary(edge) &&
            matchesLink(edge, (from, to) => animated.has(from + '->' + to));
        const style = edge.style || {};
        const width = Number(style.strokeWidth);
        return {
            ...edge,
            className: withClass(edge, canFlow ? 'cf-scene-edge cf-scene-flow' : 'cf-scene-edge'),
            style: {
                ...style,
                stroke: SCENE_STROKE,
                strokeWidth: Number.isFinite(width) ? Math.max(3, width) : 3,
                filter: 'drop-shadow(0 0 4px rgba(94, 225, 255, 0.55))',
                animationDelay: `${delay}ms`,
            },
            // A bright line with the old grey arrowhead still reads as "not really lit".
            markerEnd: edge.markerEnd && typeof edge.markerEnd === 'object'
                ? { ...edge.markerEnd, color: SCENE_STROKE }
                : edge.markerEnd,
            data: edge.data ? { ...edge.data, flow: canFlow, scene: true } : edge.data,
        };
    });
}

// A single pass over visible edges also handles folded stubs. A partition link
// represents several module pairs: only mark neighbours actually linked to the
// selection, even if another module is the visible anchor of that bundle.
export function selectionScope(edges, { nodeIds = [], edgeIds = [] }) {
    if (!nodeIds.length && !edgeIds.length) return null;
    const selected = new Set(nodeIds);
    const selectedEdges = new Set(edgeIds);
    const singleEdge = !nodeIds.length && edgeIds.length === 1;
    const roles = new Map(nodeIds.map(id => [id, 'selected']));
    const related = new Set();
    function mark(sym, role) {
        if (selected.has(sym)) return;
        const previous = roles.get(sym);
        roles.set(sym, previous && previous !== role ? 'both' : role);
    }
    for (const edge of edges) {
        const members = edge.data?.edge?.folded ? null : membersOf(edge);
        function connect(from, to) {
            if (selectedEdges.has(edge.id)) {
                related.add(edge.id);
                mark(from, singleEdge ? 'source' : 'upstream');
                mark(to, singleEdge ? 'target' : 'downstream');
                return;
            }
            if (selected.has(from)) {
                related.add(edge.id);
                mark(to, 'downstream');
            }
            if (selected.has(to)) {
                related.add(edge.id);
                mark(from, 'upstream');
            }
        }
        if (members?.length) {
            for (const { from, to } of members) connect(from, to);
        } else {
            connect(edge.source, edge.target);
        }
    }
    return roles.size ? { roles, related } : null;
}

/** Mark the related lines with the selection accent (after the scene layer, so it wins). */
export function decorateRelatedEdges(edges, relatedIds, dimOthers = false) {
    if (!relatedIds) return edges;
    return (edges || []).map((edge) => {
        if (!relatedIds.has(edge.id)) {
            return dimOthers ? {
                ...edge,
                className: withClass(edge, 'cf-edge-muted'),
                data: { ...edge.data, dimmed: true },
            } : edge;
        }
        const style = edge.style || {};
        return {
            ...edge,
            className: withClass(edge, 'cf-edge-related'),
            data: { ...edge.data, dimmed: false },
            zIndex: edge.selected ? 3 : 2,
            style: {
                ...style,
                stroke: RELATED_STROKE,
                strokeWidth: Number.isFinite(Number(style.strokeWidth)) ? Math.max(3.2, Number(style.strokeWidth)) : 3.2,
            },
            markerEnd: edge.markerEnd && typeof edge.markerEnd === 'object'
                ? { ...edge.markerEnd, color: RELATED_STROKE, width: 10, height: 10 }
                : edge.markerEnd,
        };
    });
}

/** Diagram dressings offered by the view window for one level. */
export function viewKindsFor(level) {
    return Number(level) === 2
        ? ['framework', 'swimlane', 'sequence', 'callflow']
        : ['sequence', 'swimlane', 'callflow'];
}

const VIEW_KINDS = new Set(['sequence', 'swimlane', 'callflow', 'framework']);

/**
 * What the 「打开图」 button asks the host for: an authored view id when the step points at
 * one, the step's own dressing when it names a kind, otherwise a sensible default for the
 * level (L2 reads as the framework, L0/L1 as lanes). Returns `null` when no step is active.
 */
export function stepViewRequest(sceneStep, authoredViews, level) {
    if (!sceneStep) {
        return null;
    }
    const views = Array.isArray(authoredViews) ? authoredViews : [];
    if (typeof sceneStep.view === 'string' && sceneStep.view.length > 0) {
        if (views.some((view) => view && view.id === sceneStep.view)) {
            return { viewId: sceneStep.view };
        }
        if (VIEW_KINDS.has(sceneStep.view)) {
            return { kind: sceneStep.view };
        }
    }
    const stepLevel = sceneStep.level != null ? sceneStep.level : level;
    return { kind: Number(stepLevel) === 2 ? 'framework' : 'swimlane' };
}

/**
 * What an ALREADY OPEN dock asks for when the scene moves to `sceneStep` (UX3: the
 * dock refreshes with the step instead of closing). Precedence:
 *   1. the new step names an authored view, or an explicit dressing -> the step wins;
 *   2. the reader switched the dressing by hand -> that choice follows the step;
 *   3. otherwise the same level default 「打开图」 would pick.
 * Returns `null` when there is no step to project.
 */
export function refreshStepViewRequest(sceneStep, authoredViews, level, previousView) {
    const base = stepViewRequest(sceneStep, authoredViews, level);
    if (!base) {
        return null;
    }
    if (base.viewId || (sceneStep && VIEW_KINDS.has(sceneStep.view))) {
        return base;
    }
    // The next step may live on another level: never carry a dressing the level's tabs do
    // not even offer (e.g. an L2 `framework` picture moving to an L0 step).
    const available = viewKindsFor(sceneStep.level != null ? sceneStep.level : level);
    const previousKind = previousView && available.includes(previousView.kind) ? previousView.kind : null;
    return previousKind ? { kind: previousKind } : base;
}
