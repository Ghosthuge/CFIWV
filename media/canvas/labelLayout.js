// media/canvas/labelLayout.js
// Geometry for the canvas label overlay. Pure (no React, no DOM):
//  - pathPointsForEdge: the polyline the renderer actually draws (or a faithful sample);
//  - pointAtRatio: anchor + local tangent at 50% of the path length;
//  - buildLabelLayout: entries + obstacles -> placed label boxes (labels.js).
//
// The sampled path is only used to place labels and to keep them off their own line.
// It is never used for hit testing: edge hit area stays React Flow's interactionWidth.

import { NODE_H, NODE_W } from './cluster.js';
import { edgePoints as measuredEdgePoints } from './edgeGeometry.js';
import { estimateLabelBox, LABEL_EDGE_CLEARANCE, placeLabels, segmentBox } from './labels.js';
import { portPoint } from './ports.js';
import { routeCrossBand } from './routing.js';

const SMOOTHSTEP_OFFSET = 20;
const BUNDLE_CURVATURE = 0.25;

function controlOffset(distance, curvature) {
    return distance >= 0 ? 0.5 * distance * curvature : 0.5 * distance;
}

function controlPoint(from, handle, to, curvature) {
    switch (handle) {
        case 'l':
            return { x: from.x - controlOffset(from.x - to.x, curvature), y: from.y };
        case 't':
            return { x: from.x, y: from.y - controlOffset(from.y - to.y, curvature) };
        case 'b':
            return { x: from.x, y: from.y + controlOffset(to.y - from.y, curvature) };
        case 'r':
        default:
            return { x: from.x + controlOffset(to.x - from.x, curvature), y: from.y };
    }
}

function sampleBezier(source, c1, c2, target, steps = 9) {
    const points = [];
    for (let i = 0; i <= steps; i += 1) {
        const t = i / steps;
        const u = 1 - t;
        points.push({
            x: u * u * u * source.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * target.x,
            y: u * u * u * source.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * target.y,
        });
    }
    return points;
}

function smoothStepPoints(source, sourceHandle, target, targetHandle) {
    const horizontal = sourceHandle === 'l' || sourceHandle === 'r';
    if (horizontal) {
        const dir = sourceHandle === 'l' ? -1 : 1;
        const midX = source.x + dir * SMOOTHSTEP_OFFSET;
        const endX = target.x - dir * SMOOTHSTEP_OFFSET;
        const midY = (source.y + target.y) / 2;
        return [
            source,
            { x: midX, y: source.y },
            { x: midX, y: midY },
            { x: endX, y: midY },
            { x: endX, y: target.y },
            target,
        ];
    }
    const dir = sourceHandle === 't' ? -1 : 1;
    const midY = source.y + dir * SMOOTHSTEP_OFFSET;
    const endY = target.y - dir * SMOOTHSTEP_OFFSET;
    const midX = (source.x + target.x) / 2;
    return [
        source,
        { x: source.x, y: midY },
        { x: midX, y: midY },
        { x: midX, y: endY },
        { x: target.x, y: endY },
        target,
    ];
}

/**
 * Polyline for one rendered edge. `ctx = { positions: Map, bands: [{id,minX,minY,maxX,maxY}] }`.
 * Returns [] when either endpoint has no position (edge not rendered yet).
 */
export function pathPointsForEdge(edge, ctx) {
    // Canvas edges (`cfChannelEdge` / `cfStepEdge`) draw from edgeGeometry.routeEdge, and the
    // metrics must measure exactly that polyline — including the handle anchors React Flow
    // uses. Only the retired React Flow edge types keep the sampling below.
    const measured = measuredEdgePoints(edge, { positions: ctx && ctx.positions });
    if (measured) {
        return measured;
    }
    const positions = (ctx && ctx.positions) || new Map();
    const from = positions.get(edge.source);
    const to = positions.get(edge.target);
    if (!from || !to) {
        return [];
    }
    const sourceHandle = edge.sourceHandle || 'r';
    const targetHandle = edge.targetHandle || 'l';
    const source = portPoint(from, sourceHandle);
    const target = portPoint(to, targetHandle);
    if (edge.type === 'cfChannelEdge') {
        const data = edge.data || {};
        const routed = routeCrossBand({
            source,
            target,
            sourceBand: data.sourceBand,
            targetBand: data.targetBand,
            bands: data.bandRects || (ctx && ctx.bands) || [],
            lane: data.lane || 0,
            orientation: data.orientation,
        });
        return routed.points;
    }
    if (edge.type === 'cfBundleEdge') {
        const c1 = controlPoint(source, 'r', target, BUNDLE_CURVATURE);
        const c2 = controlPoint(target, 'l', source, BUNDLE_CURVATURE);
        return sampleBezier(source, c1, c2, target);
    }
    if (edge.type === 'default' && edge.pathOptions && Number.isFinite(edge.pathOptions.curvature)) {
        const curvature = edge.pathOptions.curvature;
        const c1 = controlPoint(source, sourceHandle, target, curvature);
        const c2 = controlPoint(target, targetHandle, source, curvature);
        return sampleBezier(source, c1, c2, target);
    }
    return smoothStepPoints(source, sourceHandle, target, targetHandle);
}

/** Point and local tangent at `ratio` (0..1) of the polyline length. */
export function pointAtRatio(points, ratio = 0.5) {
    if (!Array.isArray(points) || points.length === 0) {
        return { point: { x: 0, y: 0 }, tangent: { x: 1, y: 0 } };
    }
    if (points.length === 1) {
        return { point: { ...points[0] }, tangent: { x: 1, y: 0 } };
    }
    const lengths = [];
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
        const length = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
        lengths.push(length);
        total += length;
    }
    if (total < 1e-6) {
        return { point: { ...points[0] }, tangent: { x: 1, y: 0 } };
    }
    const target = Math.max(0, Math.min(1, ratio)) * total;
    let walked = 0;
    for (let i = 0; i < lengths.length; i += 1) {
        if (walked + lengths[i] >= target) {
            const local = lengths[i] < 1e-6 ? 0 : (target - walked) / lengths[i];
            const a = points[i];
            const b = points[i + 1];
            return {
                point: { x: a.x + (b.x - a.x) * local, y: a.y + (b.y - a.y) * local },
                tangent: { x: b.x - a.x, y: b.y - a.y },
            };
        }
        walked += lengths[i];
    }
    const last = points[points.length - 1];
    const prev = points[points.length - 2];
    return { point: { ...last }, tangent: { x: last.x - prev.x, y: last.y - prev.y } };
}

/** Numeric width/height from `style` (`"500px"`), when the node carries it there. */
function styleSize(value) {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function nodeSize(node) {
    const style = node.style || {};
    const width = (node.measured && node.measured.width) || node.width || styleSize(style.width) || NODE_W;
    const height = (node.measured && node.measured.height) || node.height || styleSize(style.height) || NODE_H;
    return { width, height };
}

/** Opaque rectangles from live nodes: cards, band titles and module blocks. */
export function buildObstacles(nodes) {
    const rects = [];
    for (const node of nodes || []) {
        // L2 partition panels are surfaces, not solids: a label may sit anywhere inside them.
        if (node.type === 'cfBandArea') {
            continue;
        }
        const position = node.position || (node.data && node.data.position);
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
            continue;
        }
        const size = nodeSize(node);
        rects.push({ x: position.x, y: position.y, width: size.width, height: size.height });
    }
    return rects;
}

export function edgeLabelText(edge) {
    const data = edge.data || {};
    if (typeof data.label === 'string' && data.label.length > 0) {
        return data.label;
    }
    return typeof edge.label === 'string' && edge.label.length > 0 ? edge.label : '';
}

/**
 * Placed edge labels for one canvas frame.
 * Returns [{ id, text, x, y, width, height }].
 *
 * Every drawn line is an obstacle for the *other* labels (LABEL_EDGE_CLEARANCE away), so a
 * caption no longer has to sit on a passing edge just because the card rects allow it.
 */
export function buildLabelLayout({ nodes, edges, positions, bands, limit = 300 }) {
    const list = edges || [];
    const focusOnly = list.length > limit;
    // Clearing every label against every other line is O(labels x routes); on a very dense
    // frame the label layer falls back to the hard obstacles (cards / placed labels / its own
    // path) so the editor stays responsive.
    const useRoutes = list.length <= 200;
    const entries = [];
    const routes = [];
    for (const edge of list) {
        const path = pathPointsForEdge(edge, { positions, bands });
        if (path.length < 2) {
            continue;
        }
        if (useRoutes && (!focusOnly || edge.selected)) {
            for (let i = 1; i < path.length; i += 1) {
                routes.push({ id: edge.id, box: segmentBox(path[i - 1], path[i], LABEL_EDGE_CLEARANCE) });
            }
        }
        if (focusOnly && !edge.selected) {
            continue;
        }
        const text = edgeLabelText(edge);
        if (!text) {
            continue;
        }
        const { point, tangent } = pointAtRatio(path, 0.5);
        entries.push({
            id: edge.id,
            text,
            anchor: point,
            tangent,
            path,
        });
    }
    const placed = placeLabels(entries, buildObstacles(nodes), { routes });
    return entries.map((entry) => {
        const point = placed.get(entry.id) || { x: entry.anchor.x, y: entry.anchor.y };
        const box = estimateLabelBox(entry.text);
        return {
            id: entry.id,
            text: entry.text,
            x: point.x,
            y: point.y,
            width: box.width,
            height: box.height,
        };
    });
}
