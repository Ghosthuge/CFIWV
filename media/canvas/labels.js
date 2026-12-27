// media/canvas/labels.js
// Deterministic label placement for the canvas-overlay label layer.
// Pure: text width is estimated (CJK ~1em, ASCII ~0.55em) so tests do not need a browser.
//
// The constants below mirror `.cf-edge-label` in canvas.css:
//   padding: 1px 6px; border: 1px solid; font-size: 11px
// so LABEL_PAD = 6 (padding) + 1 (border) per side; LABEL_HEIGHT matches the rendered box.
// test/core/canvas-labels.test.js pins them together.
//
// The wide-char regex below matches src/core/textWidth.ts's WIDE exactly. The two files
// cannot import each other (this one is ESM for the browser bundle, that one is TypeScript
// loaded through a CJS require hook in Node), so test/core/text-width.test.js sweeps the
// code points and fails if the classes ever diverge.

const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;
const CHAR_CJK = 11;
const CHAR_ASCII = 6.1;
export const LABEL_HEIGHT = 18;
export const LABEL_PAD = 7;
/** Clearance (px) kept between a label box and another edge's line. */
export const LABEL_EDGE_CLEARANCE = 6;

export function estimateLabelBox(text) {
    let width = LABEL_PAD * 2;
    for (const char of String(text || '')) {
        width += WIDE.test(char) ? CHAR_CJK : CHAR_ASCII;
    }
    return { width, height: LABEL_HEIGHT };
}

function intersects(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function normalise(vector, fallback) {
    const x = Number(vector && vector.x);
    const y = Number(vector && vector.y);
    const length = Math.hypot(x, y);
    if (!Number.isFinite(length) || length < 1e-6) {
        return fallback;
    }
    return { x: x / length, y: y / length };
}

/** Box that covers a path segment with `inflate` pixels of clearance. */
export function segmentBox(a, b, inflate) {
    const minX = Math.min(a.x, b.x) - inflate;
    const maxX = Math.max(a.x, b.x) + inflate;
    const minY = Math.min(a.y, b.y) - inflate;
    const maxY = Math.max(a.y, b.y) + inflate;
    return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

/**
 * Candidate boxes for one label, ordered deterministically.
 * `entry.tangent` is the local direction of the edge at the anchor; the first candidates
 * step away from the path along the perpendicular, so a vertical segment gets horizontal
 * offsets (a fixed 8-direction table would sit on the path there).
 */
function candidateBoxes(entry, box, anchor) {
    const tangent = normalise(entry.tangent, { x: 1, y: 0 });
    const perp = { x: -tangent.y, y: tangent.x };
    // Smallest perpendicular offset that clears the label's own half-extent plus 6px.
    const base = Math.abs(perp.x) * (box.width / 2) + Math.abs(perp.y) * (box.height / 2) + 6;
    const centers = [];
    for (const extra of [0, 10, 22, 36]) {
        const distance = base + extra;
        centers.push({ x: perp.x * distance, y: perp.y * distance });
        centers.push({ x: -perp.x * distance, y: -perp.y * distance });
    }
    const along = box.width / 2 + 12;
    centers.push({ x: tangent.x * along, y: tangent.y * along });
    centers.push({ x: -tangent.x * along, y: -tangent.y * along });
    return centers.map((offset) => ({
        x: anchor.x + offset.x - box.width / 2,
        y: anchor.y + offset.y - box.height / 2,
        width: box.width,
        height: box.height,
    }));
}

function ownPathObstacles(entry, inflate) {
    const path = Array.isArray(entry.path) ? entry.path : [];
    const boxes = [];
    for (let i = 1; i < path.length; i += 1) {
        boxes.push(segmentBox(path[i - 1], path[i], inflate));
    }
    return boxes;
}

/**
 * entries: [{ id, text, anchor: {x,y}, tangent?, path?: [{x,y}], title? }]
 * obstacles: [{x,y,width,height}] — node cards, band titles, anything opaque.
 * options.routes: [{ id, box: {x,y,width,height} }] — the other edges' lines, inflated by
 *   LABEL_EDGE_CLEARANCE. A label prefers a spot clear of them, but node cards and already
 *   placed labels remain hard constraints (an edge must never win over a card).
 * Returns Map id -> {x,y} (top-left).
 *
 * Constraints, in order: node/obstacle rects, already placed labels, the entry's own path
 * (6px inflated), then the other edges' lines. When every candidate fails, the first
 * candidate that clears the hard rects is used, and only then the very first candidate
 * (deterministic fallback).
 */
export function placeLabels(entries, obstacles, options = {}) {
    const placed = [];
    const out = new Map();
    const opaque = (obstacles || []).filter((rect) => rect && rect.width > 0 && rect.height > 0);
    const routes = (options.routes || []).filter((route) => route && route.box && route.box.width > 0 && route.box.height > 0);
    for (const entry of entries || []) {
        const box = estimateLabelBox(entry.text);
        const anchor = entry.anchor || { x: 0, y: 0 };
        const candidates = candidateBoxes(entry, box, anchor);
        const self = ownPathObstacles(entry, 6);
        const foreign = routes.filter((route) => route.id !== entry.id);
        const blocked = (candidate) =>
            opaque.some((obstacle) => intersects(candidate, obstacle))
            || placed.some((other) => intersects(candidate, other));
        const crossesSelf = (candidate) => self.some((segment) => intersects(candidate, segment));
        const crossesRoute = (candidate) => foreign.some((route) => intersects(candidate, route.box));
        let choice = candidates.find((candidate) => !blocked(candidate) && !crossesSelf(candidate) && !crossesRoute(candidate));
        if (!choice) {
            choice = candidates.find((candidate) => !blocked(candidate) && !crossesSelf(candidate));
        }
        if (!choice) {
            choice = candidates.find((candidate) => !blocked(candidate));
        }
        if (!choice) {
            choice = candidates[0];
        }
        placed.push(choice);
        out.set(entry.id, { x: choice.x, y: choice.y });
    }
    return out;
}
