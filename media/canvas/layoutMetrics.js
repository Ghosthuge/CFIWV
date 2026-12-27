// media/canvas/layoutMetrics.js
// Objective "messiness" numbers for one canvas frame: edge crossings, label overlaps and
// cross-band hits (an edge cutting through an unrelated band).
//
// Why numbers: "布线太乱" is a complaint, but the same complaint has three measurable
// causes — two lines trading places, two captions printed on top of each other, and a line
// that runs through a neighbourhood it does not belong to. Turning them into counts is what
// lets a routing rule be accepted or rejected on evidence instead of taste.
//
// The paths passed in MUST be the polylines the renderer draws. `media/canvas/frameMetrics.js`
// builds them through `edgeGeometry` (the renderer's own geometry source) and
// `scripts/canvas-geometry-check.mjs` asserts the DOM path and the measured path agree, so
// these numbers describe the picture, not a model of it.
//
// Pure functions only (no React, no DOM, no store). Nothing here may be used to hide a real
// edge or node: the only inputs are the edges the renderer already drew and the label boxes
// it drew.

import { bandsHit, pathSegments } from './routing.js';

const EPS = 1e-6;

/**
 * Pairwise polyline checks are O(E^2 * S^2). 400 drawn edges is far beyond any readable
 * canvas (the plugin's own L0 has 44); a caller with more must narrow the frame (a level,
 * a drill-down or a folded band) instead of freezing the editor.
 */
export const MAX_CROSSING_EDGES = 400;

/**
 * How far around a shared node a meeting point is still "the fan-out at the card" instead of
 * a real crossing. Covers the port handle (7px outside the card) plus the step route's
 * 20px stub, so two edges of an A->B / B->A pair that overlap on their shared stub are not
 * charged as a crossing.
 */
export const DEFAULT_PORT_MARGIN = 28;

function isPoint(point) {
    return Boolean(point) && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function cleanPoints(points) {
    return Array.isArray(points) ? points.filter(isPoint) : [];
}

/**
 * Normalise the path containers used across the canvas into `Map<edgeId, points[]>`.
 * Accepts a Map (what `app.jsx` builds), a plain `{ id: points }` object, or an array of
 * `{ id, points }` — the metrics are shared by tests, the CLI and the webview, and none of
 * them should have to care which shape the caller had.
 */
export function pathEntries(paths) {
    const out = new Map();
    const add = (id, points) => {
        const clean = cleanPoints(points);
        if (id != null && clean.length >= 2) {
            out.set(id, clean);
        }
    };
    if (paths instanceof Map) {
        for (const [id, points] of paths) add(id, points);
    } else if (Array.isArray(paths)) {
        for (const item of paths) {
            if (item && item.id != null) add(item.id, item.points || item.path);
        }
    } else if (paths && typeof paths === 'object') {
        for (const id of Object.keys(paths)) add(id, paths[id]);
    }
    return out;
}

function orient(a, b, c) {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a, b, point) {
    return (
        Math.min(a.x, b.x) - EPS <= point.x &&
        point.x <= Math.max(a.x, b.x) + EPS &&
        Math.min(a.y, b.y) - EPS <= point.y &&
        point.y <= Math.max(a.y, b.y) + EPS
    );
}

function segmentLength(a, b) {
    return Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
}

/**
 * Where two straight segments collide, or null when they do not.
 * A proper crossing, a T-junction (one segment ending on the other) and a collinear overlap
 * all count; two segments merely sharing a corner point do not (every polyline corner would
 * otherwise count against its own neighbours). Collinear overlaps report their midpoint.
 */
export function segmentCollision(a, b, c, d) {
    if (!isPoint(a) || !isPoint(b) || !isPoint(c) || !isPoint(d)) {
        return null;
    }
    if (segmentLength(a, b) < EPS || segmentLength(c, d) < EPS) {
        return null;
    }
    const o1 = orient(a, b, c);
    const o2 = orient(a, b, d);
    const o3 = orient(c, d, a);
    const o4 = orient(c, d, b);
    const proper =
        ((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS)) &&
        ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS));
    if (proper) {
        const denominator = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
        const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / denominator;
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, kind: 'proper' };
    }
    // Collinear overlap: all four orientations vanish and the projections overlap.
    if (Math.abs(o1) <= EPS && Math.abs(o2) <= EPS) {
        const useX = Math.abs(a.x - b.x) >= Math.abs(a.y - b.y);
        const start = useX ? Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) : Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
        const end = useX ? Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) : Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y));
        if (end - start > EPS) {
            const mid = (start + end) / 2;
            return useX ? { x: mid, y: a.y, kind: 'overlap' } : { x: a.x, y: mid, kind: 'overlap' };
        }
        return null;
    }
    // T-junction: exactly one of the four points lies on the other segment.
    const touches = [
        Math.abs(o1) <= EPS && onSegment(a, b, c) ? c : null,
        Math.abs(o2) <= EPS && onSegment(a, b, d) ? d : null,
        Math.abs(o3) <= EPS && onSegment(c, d, a) ? a : null,
        Math.abs(o4) <= EPS && onSegment(c, d, b) ? b : null,
    ].filter(Boolean);
    return touches.length === 1 ? { ...touches[0], kind: 't' } : null;
}

/** Do two straight segments meet anywhere that reads as a collision? */
export function segmentsMeet(a, b, c, d) {
    return segmentCollision(a, b, c, d) !== null;
}

/** Do two polylines touch anywhere? */
export function polylinesCross(a, b) {
    const left = cleanPoints(a);
    const right = cleanPoints(b);
    if (left.length < 2 || right.length < 2) {
        return false;
    }
    for (const [a1, a2] of pathSegments(left)) {
        for (const [b1, b2] of pathSegments(right)) {
            if (segmentsMeet(a1, a2, b1, b2)) {
                return true;
            }
        }
    }
    return false;
}

function insideRect(point, rect, margin) {
    return (
        point.x >= rect.x - margin &&
        point.x <= rect.x + rect.width + margin &&
        point.y >= rect.y - margin &&
        point.y <= rect.y + rect.height + margin
    );
}

/**
 * Collision points of two polylines, minus the ones that fall inside `guards`.
 * A guard is `{ rect }` (a node card) or `{ point }` (a bare anchor); both are inflated by
 * `margin`. Used for edges that share a node: their fan-out starts inside/at the card, so a
 * meeting there is not a crossing — but a genuine crossing 200px away still is.
 */
function collisionsOutside(a, b, guards, margin, options = {}) {
    const left = cleanPoints(a);
    const right = cleanPoints(b);
    if (left.length < 2 || right.length < 2) {
        return false;
    }
    for (const [a1, a2] of pathSegments(left)) {
        for (const [b1, b2] of pathSegments(right)) {
            const point = segmentCollision(a1, a2, b1, b2);
            if (!point) {
                continue;
            }
            // Edges that share a card also share its ports: their first run is necessarily the
            // same line, and a route that peels off that line is a branch, not a crossing.
            // Only a strict interior crossing away from the card counts for such a pair (B's
            // port fan removes the remaining overlap).
            if (options.strict && point.kind !== 'proper') {
                continue;
            }
            const guarded = guards.some((guard) =>
                guard.rect ? insideRect(point, guard.rect, margin) : Math.hypot(point.x - guard.point.x, point.y - guard.point.y) <= margin,
            );
            if (!guarded) {
                return true;
            }
        }
    }
    return false;
}

/** Node ids shared by two edges (an edge pair that fans out of / merges into the same card). */
export function sharedNodeIds(a, b) {
    const shared = new Set();
    for (const end of [a.source, a.target]) {
        if (end == null) {
            continue;
        }
        if (end === b.source || end === b.target) {
            shared.add(end);
        }
    }
    return [...shared];
}

/**
 * Edge pairs whose drawn polylines collide away from a card they share.
 *
 * Edges that share an endpoint node are not skipped outright: they necessarily meet at the
 * card, but two of them can also cross far away (a fan that folds back, an A->B / B->A pair
 * that trades sides). The shared card(s) — or, when `nodeRects` is not supplied, the shared
 * polyline endpoints — act as guards inflated by `portMargin`; any collision outside them
 * counts. One pair counts once no matter how many segments intersect.
 *
 * `options.nodeRects`: Map(node sym -> {x,y,width,height}).
 * `options.portMargin`: default DEFAULT_PORT_MARGIN.
 * `options.maxEdges`: default MAX_CROSSING_EDGES.
 */
export function edgeCrossingPairs(edges, paths, options = {}) {
    const byId = pathEntries(paths);
    const list = (Array.isArray(edges) ? edges : []).filter((edge) => edge && byId.has(edge.id));
    const limit = Number.isFinite(options.maxEdges) ? options.maxEdges : MAX_CROSSING_EDGES;
    if (list.length > limit) {
        throw new RangeError(
            `layoutMetrics: ${list.length} edges with paths exceed the ${limit}-edge crossing budget ` +
                '(O(E^2*S^2)); measure one level / one drill-down instead of the whole workspace',
        );
    }
    const nodeRects = options.nodeRects instanceof Map ? options.nodeRects : null;
    const margin = Number.isFinite(options.portMargin) ? options.portMargin : DEFAULT_PORT_MARGIN;
    const pairs = [];
    for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
            const a = list[i];
            const b = list[j];
            if (a.id === b.id) {
                continue;
            }
            const leftPath = byId.get(a.id);
            const rightPath = byId.get(b.id);
            const shared = sharedNodeIds(a, b);
            if (shared.length === 0) {
                if (polylinesCross(leftPath, rightPath)) {
                    pairs.push([a.id, b.id]);
                }
                continue;
            }
            const guards = [];
            for (const sym of shared) {
                const rect = nodeRects ? nodeRects.get(sym) : undefined;
                if (rect) {
                    guards.push({ rect });
                }
            }
            if (guards.length === 0) {
                // No card geometry: guard the shared polyline anchors (start for a shared
                // source, end for a shared target) so the fan-out at the port stays free.
                for (const sym of shared) {
                    if (a.source === sym || b.source === sym) {
                        guards.push({ point: leftPath[0] }, { point: rightPath[0] });
                    }
                    if (a.target === sym || b.target === sym) {
                        guards.push({ point: leftPath[leftPath.length - 1] }, { point: rightPath[rightPath.length - 1] });
                    }
                }
            }
            if (collisionsOutside(leftPath, rightPath, guards, margin, { strict: true })) {
                pairs.push([a.id, b.id]);
            }
        }
    }
    return pairs;
}

/** Number of unordered edge pairs whose paths cross (or overlap) away from shared cards. */
export function countEdgeCrossings(edges, paths, options = {}) {
    return edgeCrossingPairs(edges, paths, options).length;
}

function boxesOverlap(a, b) {
    return (
        a.x < b.x + b.width - EPS &&
        b.x < a.x + a.width - EPS &&
        a.y < b.y + b.height - EPS &&
        b.y < a.y + a.height - EPS
    );
}

/** Label pairs whose boxes overlap with positive area (boxes that only touch are fine). */
export function labelOverlapPairs(labels) {
    const boxes = (Array.isArray(labels) ? labels : []).filter(
        (label) =>
            label &&
            Number.isFinite(label.x) &&
            Number.isFinite(label.y) &&
            Number.isFinite(label.width) &&
            Number.isFinite(label.height) &&
            label.width > 0 &&
            label.height > 0,
    );
    const pairs = [];
    for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
            if (boxesOverlap(boxes[i], boxes[j])) {
                pairs.push([boxes[i].id, boxes[j].id]);
            }
        }
    }
    return pairs;
}

/** Number of unordered label pairs that print on top of each other. */
export function countLabelOverlaps(labels) {
    return labelOverlapPairs(labels).length;
}

function ignoredFor(ignore) {
    if (typeof ignore === 'function') {
        return ignore;
    }
    if (ignore instanceof Map) {
        return (id) => ignore.get(id) || [];
    }
    const list = Array.isArray(ignore) ? ignore : [];
    return () => list;
}

/**
 * Number of (edge, band) pairs where the edge cuts through a band that is not its own.
 * Each edge is charged once per band it trespasses (the "how many neighbourhoods" reading);
 * `routing.bandsHit` owns the single definition of "cuts through".
 */
export function countBandHits(paths, bands, ignore) {
    const byId = pathEntries(paths);
    const ignored = ignoredFor(ignore);
    let total = 0;
    for (const [id, points] of byId) {
        total += bandsHit(points, bands, ignored(id)).length;
    }
    return total;
}

/** The (edge, band) pairs behind countBandHits, for `--pairs` diagnostics. */
export function bandHitPairs(paths, bands, ignore) {
    const byId = pathEntries(paths);
    const ignored = ignoredFor(ignore);
    const pairs = [];
    for (const [id, points] of byId) {
        for (const bandId of bandsHit(points, bands, ignored(id))) {
            pairs.push([id, bandId]);
        }
    }
    return pairs;
}

/** One shot summary of a frame; the CLI prints exactly this object. */
export function summariseLayout({ edges, paths, labels, bands, ignoreBands, nodeRects, portMargin, maxEdges } = {}) {
    const crossingPairs = edgeCrossingPairs(edges, paths, { nodeRects, portMargin, maxEdges });
    const overlapPairs = labelOverlapPairs(labels);
    return {
        edges: Array.isArray(edges) ? edges.length : 0,
        drawnPaths: pathEntries(paths).size,
        labels: Array.isArray(labels) ? labels.length : 0,
        crossings: crossingPairs.length,
        labelOverlaps: overlapPairs.length,
        bandHits: countBandHits(paths, bands, ignoreBands),
    };
}
