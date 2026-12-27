// media/canvas/routing.js
// Deterministic orthogonal routing for cross-band edges. The canvas is a grid of bands
// (blocks at L0, modules above), so a channel between two bands is a real corridor: we
// route through it and never through a node or an unrelated band.
//
// Pure functions only (no React, no store): unit-tested in test/core/canvas-routing.test.js.

import { clusterIdOf } from './cluster.js';

export const ROUTE_DEFAULTS = {
    nodeW: 228,
    nodeH: 84,
    gap: 30,
    // Parallel edges in one gutter were 8px apart; 20 of them blurred into one line. 18px is
    // ~one edge-width of white space, and the offset is clamped to the gutter (see
    // routeCrossBand) so a crowded gutter can never push a lane into a band.
    laneStep: 18,
    // Port-side fan of a horizontal channel: enough to separate the lanes at the port without
    // the S-bend running through another row.
    fanStep: 12,
    fanCap: 36,
    // Closest a routed line may come to a band edge / card.
    padding: 10,
    radius: 8,
};

/** AABB of every visible band, derived from live node coordinates. */
export function bandRectsOf(nodes, posMap, options = {}) {
    const nodeW = options.nodeW ?? ROUTE_DEFAULTS.nodeW;
    const nodeH = options.nodeH ?? ROUTE_DEFAULTS.nodeH;
    const bands = new Map();
    for (const node of nodes || []) {
        const sym = node.sym || node.id;
        const position = posMap ? posMap.get(sym) : undefined;
        if (!position || !Number.isFinite(position.x)) {
            continue;
        }
        const id = clusterIdOf(node);
        const rect = bands.get(id) || { id, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        rect.minX = Math.min(rect.minX, position.x);
        rect.minY = Math.min(rect.minY, position.y);
        rect.maxX = Math.max(rect.maxX, position.x + nodeW);
        rect.maxY = Math.max(rect.maxY, position.y + nodeH);
        bands.set(id, rect);
    }
    return [...bands.values()].sort((a, b) => a.minX - b.minX || a.minY - b.minY || (a.id < b.id ? -1 : 1));
}

/**
 * Assign a lane offset per (source band, target band) pair so parallel edges never overlap.
 * Items: `{ id, sourceBand, targetBand, fromY, toY }`; result: Map id -> { lane, index, count }.
 */
export function assignLanes(items) {
    const groups = new Map();
    for (const item of items || []) {
        // `group` lets callers lane by the corridor that is actually shared (one gutter can
        // serve several band pairs), instead of only by the band pair.
        const key = item.group !== undefined ? `group:${item.group}` : [item.sourceBand, item.targetBand].sort().join('|');
        const list = groups.get(key) || [];
        list.push(item);
        groups.set(key, list);
    }
    const lanes = new Map();
    for (const list of groups.values()) {
        list.sort(
            (a, b) =>
                a.fromY - b.fromY ||
                a.toY - b.toY ||
                (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
        const count = list.length;
        list.forEach((item, index) => lanes.set(item.id, { lane: index - (count - 1) / 2, index, count }));
    }
    return lanes;
}

function centerX(rect) {
    return (rect.minX + rect.maxX) / 2;
}

function centerY(rect) {
    return (rect.minY + rect.maxY) / 2;
}

function segmentsIntersectRect(a, b, rect) {
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    return !(maxX < rect.minX || minX > rect.maxX || maxY < rect.minY || minY > rect.maxY);
}

export function pathSegments(points) {
    const segments = [];
    for (let i = 1; i < points.length; i += 1) {
        segments.push([points[i - 1], points[i]]);
    }
    return segments;
}

/** Number of unrelated band rectangles a polyline cuts through (per segment). */
export function bandHits(points, bands, ignore = []) {
    const ignored = new Set(ignore);
    let hits = 0;
    for (const [a, b] of pathSegments(points)) {
        for (const band of bands || []) {
            if (ignored.has(band.id)) {
                continue;
            }
            if (segmentsIntersectRect(a, b, band)) {
                hits += 1;
            }
        }
    }
    return hits;
}

/**
 * Ids of the unrelated bands a polyline cuts through, each band at most once.
 * `bandHits` counts per segment (the same band is charged twice on a polyline that leaves
 * and re-enters it); this is the "how many neighbourhoods does this edge trespass" form
 * used by the acceptance metric (`layoutMetrics.countBandHits`).
 */
export function bandsHit(points, bands, ignore = []) {
    const ignored = new Set(ignore);
    const segments = pathSegments(points);
    const hit = [];
    for (const band of bands || []) {
        if (ignored.has(band.id)) {
            continue;
        }
        if (segments.some(([a, b]) => segmentsIntersectRect(a, b, band))) {
            hit.push(band.id);
        }
    }
    return hit;
}

/**
 * Free horizontal/vertical lines for a band set: the gaps between the union of the band
 * intervals, plus one outer line on each side. Entry: `{ value, lo, hi, outer }` — `value`
 * is the line, `[lo, hi]` the range a lane may slide within while staying in the same
 * corridor (Infinity on the outside). A gap in the union of intervals is band-free at every
 * perpendicular coordinate by definition, so a line that runs along it never crosses a band.
 */
export function freeCorridors(bands, options = {}) {
    const margin = options.margin ?? ROUTE_DEFAULTS.gap;
    const padding = options.padding ?? ROUTE_DEFAULTS.padding;
    return {
        horizontal: freeLines(bands, 'y', margin, padding),
        vertical: freeLines(bands, 'x', margin, padding),
    };
}

function freeLines(bands, axis, margin, padding) {
    const list = Array.isArray(bands) ? bands : [];
    const intervals = list
        .map((band) => (axis === 'y' ? [band.minY, band.maxY] : [band.minX, band.maxX]))
        .filter(([lo, hi]) => Number.isFinite(lo) && Number.isFinite(hi))
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (intervals.length === 0) {
        return [];
    }
    const merged = [];
    for (const [lo, hi] of intervals) {
        const last = merged[merged.length - 1];
        if (last && lo <= last[1] + 0.5) {
            last[1] = Math.max(last[1], hi);
        } else {
            merged.push([lo, hi]);
        }
    }
    const lines = [{ value: merged[0][0] - margin, lo: -Infinity, hi: merged[0][0] - padding, outer: true }];
    for (let i = 0; i + 1 < merged.length; i += 1) {
        const gapLo = merged[i][1];
        const gapHi = merged[i + 1][0];
        const width = gapHi - gapLo;
        if (width < 4) {
            // Two bands almost touch: there is no room for a line at all.
            continue;
        }
        // Narrow gaps (e.g. 13px between two rows of a hand-placed frame) still get their
        // corridor: the padding shrinks so the line exists, just without room to fan out.
        const pad = Math.min(padding, Math.max(1, width / 2 - 1));
        lines.push({ value: (gapLo + gapHi) / 2, lo: gapLo + pad, hi: gapHi - pad, outer: false });
    }
    const last = merged[merged.length - 1];
    lines.push({ value: last[1] + margin, lo: last[1] + padding, hi: Infinity, outer: true });
    return lines;
}

function simplifyPoints(points) {
    const out = [];
    const same = (a, b) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
    for (const point of points) {
        if (out.length > 0 && same(out[out.length - 1], point)) {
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
 * Non-adjacent bands: go AROUND the bands in between instead of straight through them.
 * `h1`/`h2` are free horizontal corridors (source exit / target entry), `xv` a free vertical
 * corridor. Which corridors those are is decided by model.js (it has the card rects that
 * prove the port stubs miss every card); this function only builds the orthogonal polyline,
 * so the renderer and the metrics keep sharing one shape.
 */
export function routeAround({ source, target, h1, h2, xv, sx = 0, tx = 0 }) {
    // `sx`/`tx` jog the port stubs sideways (a few px inside the card's own column). Two routes
    // that leave the same column towards the same gap would otherwise run on the same vertical
    // line and print on top of each other; a small jog keeps the lines parallel and distinct
    // without leaving the band-free corridors.
    return simplifyPoints([
        { x: source.x, y: source.y },
        { x: source.x + sx, y: source.y },
        { x: source.x + sx, y: h1 },
        { x: xv, y: h1 },
        { x: xv, y: h2 },
        { x: target.x + tx, y: h2 },
        { x: target.x + tx, y: target.y },
        { x: target.x, y: target.y },
    ]);
}

/** Clamp a signed distance into [-max, max] (0 when the space cannot fit a lane at all). */
export function clampMagnitude(value, max) {
    if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) {
        return 0;
    }
    return Math.max(-max, Math.min(max, value));
}

/**
 * Next free line inside one corridor: start at the corridor centre, then step ±laneStep away,
 * clamping into [lo, hi]. `used` holds the already-taken *clamped* values (rounded to 0.1), so
 * a lane that clamps onto an occupied line is skipped instead of drawn on top of it — the
 * outer corridors have an unbounded side, so ±4, ±5, … keep providing fresh lines and the
 * allocator never falls back to "reuse lane 0". Returns `{ lane, value, key }` or null when
 * the corridor cannot offer another line.
 */
export function nextCorridorOffset(corridor, used, options = {}) {
    if (!corridor || !Number.isFinite(corridor.value)) {
        return null;
    }
    const step = options.laneStep ?? ROUTE_DEFAULTS.laneStep;
    const limit = options.limit ?? 64;
    const taken = used || new Set();
    const low = Number.isFinite(corridor.lo) ? corridor.lo : -Infinity;
    const high = Number.isFinite(corridor.hi) ? corridor.hi : Infinity;
    const keyOf = (value) => Math.round(value * 10) / 10;
    // `bias` keeps a route near its own side of a gap: an edge leaving downwards takes a line
    // near the top of the gap, one leaving upwards a line near the bottom. That keeps port
    // stubs short, and because the two directions consume opposite ends of the gap, stubs of
    // neighbouring routes cannot run towards each other and print on top of each other.
    const sequence = [];
    if (options.bias === 'low') {
        for (let k = 0; k <= limit; k += 1) sequence.push(-k);
        for (let k = 1; k <= limit; k += 1) sequence.push(k);
    } else if (options.bias === 'high') {
        for (let k = 0; k <= limit; k += 1) sequence.push(k);
        for (let k = 1; k <= limit; k += 1) sequence.push(-k);
    } else {
        for (let k = 0; k <= limit; k += 1) {
            sequence.push(k);
            if (k > 0) sequence.push(-k);
        }
    }
    for (const lane of sequence) {
        const value = Math.max(low, Math.min(high, corridor.value + lane * step));
        const key = keyOf(value);
        if (!taken.has(key)) {
            return { lane, value, key };
        }
    }
    return null;
}

function polylineLength(points) {
    let length = 0;
    for (const [a, b] of pathSegments(points)) {
        length += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    }
    return length;
}

function routeVia(source, target, c1x, c2x, rowY) {
    return [
        { x: source.x, y: source.y },
        { x: c1x, y: source.y },
        { x: c1x, y: rowY },
        { x: c2x, y: rowY },
        { x: c2x, y: target.y },
        { x: target.x, y: target.y },
    ];
}

/**
 * Route one cross-band edge as an orthogonal polyline through band gutters.
 * `source` / `target` are handle coordinates (React Flow gives them).
 * Returns `{ points, label }`; `label` is only the channel midpoint kept for routing
 * tests — the canvas label overlay anchors labels with `labelLayout.pointAtRatio`.
 */
export function routeCrossBand({ source, target, sourceBand, targetBand, bands, lane = 0, gap, laneStep, orientation }) {
    const g = gap ?? ROUTE_DEFAULTS.gap;
    const step = laneStep ?? ROUTE_DEFAULTS.laneStep;
    const all = bands || [];
    const sourceRect = all.find((band) => band.id === sourceBand);
    const targetRect = all.find((band) => band.id === targetBand);
    if (!sourceRect || !targetRect) {
        return { points: [source, target], label: { x: (source.x + target.x) / 2, y: (source.y + target.y) / 2 } };
    }
    // Port-side fan for horizontal channels, and the lane offset inside the corridor. Both
    // are clamped: a lane must stay in its gutter instead of sliding into the band next door.
    const fan = clampMagnitude(lane * Math.min(step, ROUTE_DEFAULTS.fanStep), ROUTE_DEFAULTS.fanCap);

    // Vertical (top/bottom ports, or bands stacked in different rows): use the horizontal
    // gutter between the rows. Orthogonal elbows leave the port without shearing the line.
    const targetBelow = targetRect.minY > sourceRect.maxY + 4;
    const targetAbove = targetRect.maxY < sourceRect.minY - 4;
    if (orientation === 'vertical' || (!orientation && (targetBelow || targetAbove))) {
        const sign = targetBelow || !targetAbove ? 1 : -1;
        const gutter = targetBelow
            ? Math.abs(targetRect.minY - sourceRect.maxY)
            : Math.abs(targetRect.maxY - sourceRect.minY);
        const offset = clampMagnitude(lane * step, Math.max(0, gutter / 2 - ROUTE_DEFAULTS.padding));
        const rowY = (targetBelow ? (sourceRect.maxY + targetRect.minY) / 2 : (targetRect.maxY + sourceRect.minY) / 2) + offset;
        const points = [
            { x: source.x, y: source.y },
            { x: source.x, y: source.y + sign * 10 },
            { x: source.x, y: rowY },
            { x: target.x, y: rowY },
            { x: target.x, y: target.y - sign * 10 },
            { x: target.x, y: target.y },
        ];
        return { points, label: { x: (source.x + target.x) / 2, y: rowY } };
    }

    // Horizontal (left/right ports): fan out with a vertical elbow at the port, then use the
    // vertical gutter between the two bands. The lane offset is clamped to that gutter too.
    const rightward = centerX(targetRect) >= centerX(sourceRect);
    const dir = rightward ? 1 : -1;
    const gutter =
        rightward && targetRect.minX > sourceRect.maxX
            ? targetRect.minX - sourceRect.maxX
            : !rightward && sourceRect.minX > targetRect.maxX
                ? sourceRect.minX - targetRect.maxX
                : g;
    const laneOffset = clampMagnitude(lane * step, Math.max(0, gutter / 2 - ROUTE_DEFAULTS.padding));
    const channelX = rightward
        ? (targetRect.minX > sourceRect.maxX ? (sourceRect.maxX + targetRect.minX) / 2 : sourceRect.maxX + g) + laneOffset
        : (targetRect.maxX < sourceRect.minX ? (targetRect.maxX + sourceRect.minX) / 2 : sourceRect.minX - g) - laneOffset;
    const points = [
        { x: source.x, y: source.y },
        { x: source.x + dir * 10, y: source.y },
        { x: source.x + dir * 10, y: source.y + fan },
        { x: channelX, y: source.y + fan },
        { x: channelX, y: target.y + fan },
        { x: target.x - dir * 10, y: target.y + fan },
        { x: target.x - dir * 10, y: target.y },
        { x: target.x, y: target.y },
    ];
    return { points, label: { x: channelX, y: (source.y + target.y) / 2 + fan } };
}

/** Rounded-corner SVG path from orthogonal points. */
export function pathFromPoints(points, radius = ROUTE_DEFAULTS.radius) {
    if (!Array.isArray(points) || points.length === 0) {
        return '';
    }
    if (points.length === 1) {
        return `M ${points[0].x} ${points[0].y}`;
    }
    const r = Math.max(0, radius);
    let d = `M ${points[0].x} ${points[0].y}`;
    for (let i = 1; i < points.length - 1; i += 1) {
        const prev = points[i - 1];
        const current = points[i];
        const next = points[i + 1];
        const inLength = Math.abs(current.x - prev.x) + Math.abs(current.y - prev.y);
        const outLength = Math.abs(next.x - current.x) + Math.abs(next.y - current.y);
        const radiusIn = Math.min(r, inLength / 2);
        const radiusOut = Math.min(r, outLength / 2);
        const before = {
            x: current.x + Math.sign(prev.x - current.x) * radiusIn || current.x,
            y: current.y + Math.sign(prev.y - current.y) * radiusIn || current.y,
        };
        const after = {
            x: current.x + Math.sign(next.x - current.x) * radiusOut || current.x,
            y: current.y + Math.sign(next.y - current.y) * radiusOut || current.y,
        };
        d += ` L ${before.x} ${before.y} Q ${current.x} ${current.y} ${after.x} ${after.y}`;
    }
    const last = points[points.length - 1];
    d += ` L ${last.x} ${last.y}`;
    return d;
}
