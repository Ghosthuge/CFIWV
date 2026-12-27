// media/canvas/edgeGeometry.js
// ONE geometry source for canvas edges.
//
// Why this module exists: the acceptance numbers of P1 are only meaningful if they measure
// the line the user actually sees. Before this, the renderer let React Flow compute a
// smoothstep/bezier while the label layer and the metrics re-derived a *different* polyline
// from node positions — same edges, two geometries, and the review measured the drift
// (endpoints off by the handle offset, 5/21 channel edges leaving in another direction).
//
// Now both sides go through `routeEdge`:
//   edgeTypes.jsx  -> routeEdge({ kind, anchors: {sourceX..}, data, handles })  (what is drawn)
//   labelLayout.js -> routeEdge({ kind, anchors: handlePoint(position, handle), ... })  (what is measured)
// `handlePoint` reproduces the anchor React Flow measures from the DOM (`.cf-card` 228x84 +
// `.cf-port` 16px box + `@xyflow/react` base.css handle transforms), so both anchors agree.
// scripts/canvas-geometry-check.mjs renders the real canvas headlessly and asserts the DOM
// `d` and the measured polyline agree to 0.01px; without that check these constants would
// be an unverified guess.
//
// Pure data in/out: no React, no DOM, no store.

import { NODE_H, NODE_W } from './cluster.js';
import { routeAround, routeCrossBand } from './routing.js';

/**
 * Where React Flow puts a handle's anchor on a 228x84 card, in flow units.
 * Measured from the rendered DOM (see canvas-geometry-check): right/bottom sit 7px outside
 * the card, left/top 4/7px outside it, and the top/bottom ports are not exactly on the
 * card's centre line because `.cf-card` has a border inside the node box. The numbers are
 * pinned by test/core/layout-metrics.test.js and re-verified against the DOM.
 */
export const HANDLE_ANCHOR = {
    r: { dx: NODE_W + 7, dy: NODE_H / 2 },
    l: { dx: -4, dy: NODE_H / 2 },
    t: { dx: 115.5, dy: -7 },
    b: { dx: 115.5, dy: NODE_H + 7 },
};

/** Anchor point of one port on a card whose top-left is `position`. */
export function handlePoint(position, handle = 'r') {
    const anchor = HANDLE_ANCHOR[handle] || HANDLE_ANCHOR.r;
    const x = position && Number.isFinite(position.x) ? position.x : 0;
    const y = position && Number.isFinite(position.y) ? position.y : 0;
    return { x: x + anchor.dx, y: y + anchor.dy };
}

/** Stub length of a step route: how far the line leaves the port before turning. */
export const STEP_OFFSET = 20;
/** Distance between the two directions of an A->B / B->A pair. */
export const STEP_LANE = 16;

function samePoint(a, b) {
    return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
}

/** Drop duplicate points and points that lie on the straight line between their neighbours. */
function simplify(points) {
    const out = [];
    for (const point of points) {
        if (out.length > 0 && samePoint(out[out.length - 1], point)) {
            continue;
        }
        out.push(point);
        while (out.length >= 3) {
            const a = out[out.length - 3];
            const b = out[out.length - 2];
            const c = out[out.length - 1];
            const collinear =
                (Math.abs(a.x - b.x) < 1e-9 && Math.abs(b.x - c.x) < 1e-9) ||
                (Math.abs(a.y - b.y) < 1e-9 && Math.abs(b.y - c.y) < 1e-9);
            if (!collinear) {
                break;
            }
            out.splice(out.length - 2, 1);
        }
    }
    return out;
}

/**
 * Step ("Z") route between two ports: leave along the port direction, turn once into a
 * middle lane, arrive from the target side. This is the shape React Flow's smoothstep drew
 * for these edges, kept here so switching the renderer to our own path does not change the
 * picture — and so `lane` can separate A->B from B->A without an unmeasurable bezier.
 *
 * `trunkX`/`trunkY` (bus routing): edges leaving the same port share one trunk segment
 * before fanning out to their targets. The trunk coordinate replaces the per-edge midpoint
 * `(source + target) / 2`, so a node with several outgoing edges draws one stem instead of
 * a comb of independent Z-shapes.
 */
export function routeStep({ source, target, sourceHandle = 'r', targetHandle = 'l', lane = 0, sx = 0, tx = 0, trunkX, trunkY }) {
    const horizontal = sourceHandle === 'l' || sourceHandle === 'r';
    const dir = horizontal
        ? sourceHandle === 'l' ? -1 : 1
        : sourceHandle === 't' ? -1 : 1;
    const span = horizontal ? target.x - source.x : target.y - source.y;
    const gap = Math.min(STEP_OFFSET, Math.max(4, Math.abs(span) / 2));
    const perp = (Number.isFinite(lane) ? lane : 0) * STEP_LANE;
    // Bus routing: one shared stem from the port, then a branch to the target's row/column.
    // The trunk must sit between the port and the target (a trunk behind the target would
    // send the line back over the card it just left).
    if (horizontal && Number.isFinite(trunkX)) {
        const forward = dir > 0 ? trunkX - source.x : source.x - trunkX;
        if (forward > 0 && (dir > 0 ? trunkX < target.x - gap : trunkX > target.x + gap)) {
            const points = [
                { x: source.x, y: source.y },
                { x: trunkX, y: source.y },
                { x: trunkX, y: target.y + perp },
                { x: target.x - dir * gap, y: target.y + perp },
                { x: target.x - dir * gap, y: target.y },
                { x: target.x, y: target.y },
            ];
            const result = simplify(points);
            return result.length >= 2 ? result : [source, target];
        }
    }
    if (!horizontal && Number.isFinite(trunkY)) {
        // A top/bottom port's trunk is a horizontal line one stub outside the card, so the
        // constraint is on the branch, not on the trunk: the branch leaves the trunk at the
        // target's column, and a target in the card's own column would run that branch back
        // through the card the edge just left. Such a target keeps the plain Z shape.
        const forward = dir > 0 ? trunkY - source.y : source.y - trunkY;
        const cardLeft = source.x - HANDLE_ANCHOR.t.dx;
        const branchX = target.x + tx + perp;
        const branchOutsideCard = branchX < cardLeft - 4 || branchX > cardLeft + NODE_W + 4;
        if (forward > 0 && branchOutsideCard) {
            const points = [
                { x: source.x, y: source.y },
                { x: source.x + sx, y: source.y },
                { x: source.x + sx, y: trunkY },
                { x: branchX, y: trunkY },
                { x: branchX, y: target.y - dir * gap },
                { x: target.x + tx, y: target.y - dir * gap },
                { x: target.x, y: target.y },
            ];
            const result = simplify(points);
            return result.length >= 2 ? result : [source, target];
        }
    }
    const points = horizontal
        ? [
            { x: source.x, y: source.y },
            { x: source.x + dir * gap, y: source.y },
            ...(perp === 0 ? [] : [{ x: source.x + dir * gap, y: source.y + perp }]),
            { x: (source.x + target.x) / 2 + perp, y: source.y + perp },
            { x: (source.x + target.x) / 2 + perp, y: target.y + perp },
            ...(perp === 0 ? [] : [{ x: target.x - dir * gap, y: target.y + perp }]),
            { x: target.x - dir * gap, y: target.y },
            { x: target.x, y: target.y },
        ]
        : [
            // Vertical step: `sx`/`tx` jog the port stubs sideways (a few px inside the card's
            // own column) so two routes in one column do not print on the same vertical line.
            { x: source.x, y: source.y },
            ...(sx === 0 ? [] : [{ x: source.x + sx, y: source.y }]),
            { x: source.x + sx, y: source.y + dir * gap },
            ...(perp === 0 ? [] : [{ x: source.x + sx + perp, y: source.y + dir * gap }]),
            { x: source.x + sx + perp, y: (source.y + target.y) / 2 + perp },
            { x: target.x + tx + perp, y: (source.y + target.y) / 2 + perp },
            ...(perp === 0 ? [] : [{ x: target.x + tx + perp, y: target.y - dir * gap }]),
            { x: target.x + tx, y: target.y - dir * gap },
            ...(tx === 0 ? [] : [{ x: target.x + tx, y: target.y }]),
            { x: target.x, y: target.y },
        ];
    const result = simplify(points);
    return result.length >= 2 ? result : [source, target];
}

// A single extra lane, joined to short outward stubs at both live anchors.
// Recompute the joins while dragging so the line never detaches from its ports.
export function routeBypass(source, target, from, to, { axis, value }) {
    const stub = (p, side) => ({
        x: p.x + (side === 'r' ? STEP_OFFSET : side === 'l' ? -STEP_OFFSET : 0),
        y: p.y + (side === 'b' ? STEP_OFFSET : side === 't' ? -STEP_OFFSET : 0),
    });
    const a = stub(source, from);
    const b = stub(target, to);
    const path = simplify([source, a, { ...a, [axis]: value }, { ...b, [axis]: value }, b, target]);
    return path.length >= 2 ? path : [source, target];
}

/** Cross-band route through the band gutter (unchanged routing, one call site). */
export function routeAcrossBands({ source, target, sourceBand, targetBand, bands, lane = 0, orientation }) {
    return routeCrossBand({ source, target, sourceBand, targetBand, bands, lane, orientation }).points;
}

/**
 * The one route dispatch. `kind` is 'channel' (cross-band through a gutter) or 'step'
 * (same-band / non-adjacent bands: one turn into a middle lane).
 */
export function routeEdge({ kind, anchors, data = {}, sourceHandle = 'r', targetHandle = 'l' }) {
    const source = anchors && anchors.source;
    const target = anchors && anchors.target;
    if (!source || !target) {
        return [];
    }
    if (data.route?.kind === 'bypass') {
        return routeBypass(source, target, sourceHandle, targetHandle, data.route);
    }
    if (data.route && data.route.kind === 'around') {
        // Non-adjacent bands: model.js picked the free corridors and port jogs; this is the
        // shared shape (the metrics call the same branch through edgePoints).
        return routeAround({
            source,
            target,
            h1: data.route.h1,
            h2: data.route.h2,
            xv: data.route.xv,
            sx: data.route.sx,
            tx: data.route.tx,
        });
    }
    if (kind === 'channel') {
        return routeAcrossBands({
            source,
            target,
            sourceBand: data.sourceBand,
            targetBand: data.targetBand,
            bands: data.bandRects,
            lane: data.lane,
            orientation: data.orientation,
        });
    }
    return routeStep({
        source,
        target,
        sourceHandle,
        targetHandle,
        lane: data.lane,
        sx: data.sx,
        tx: data.tx,
        trunkX: data.trunkX,
        trunkY: data.trunkY,
    });
}

/**
 * Measured polyline of one rendered edge. Returns null when the edge type is not ours
 * (legacy React Flow smoothstep/bezier edges, bundle summaries) so the caller can fall
 * back to the old sampling path.
 */
export function edgePoints(edge, { positions } = {}) {
    if (!edge || !positions || !positions.get) {
        return null;
    }
    const from = positions.get(edge.source);
    const to = positions.get(edge.target);
    if (!from || !to) {
        return null;
    }
    if (edge.type !== 'cfChannelEdge' && edge.type !== 'cfStepEdge') {
        return null;
    }
    const around = edge.type === 'cfStepEdge' && edge.data && edge.data.route && edge.data.route.kind === 'around';
    return routeEdge({
        kind: around ? 'around' : edge.type === 'cfChannelEdge' ? 'channel' : 'step',
        anchors: {
            source: handlePoint(from, edge.sourceHandle),
            target: handlePoint(to, edge.targetHandle),
        },
        data: edge.data || {},
        sourceHandle: edge.sourceHandle,
        targetHandle: edge.targetHandle,
    });
}
