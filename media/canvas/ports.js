// media/canvas/ports.js
// Which side of a card an edge should leave from / arrive at.
//
// React Flow v12 has no `sourcePosition` edge field (that is an argument to a custom
// edge, not an EdgeBase property), so the only stable way to avoid the "目标在左上方 →
// 从右边出、绕一大圈" path is to choose the handle ids per edge from the two rectangles.
// Pure on purpose: model.js uses it, tests use it, no React Flow import here.

import { NODE_H, NODE_W } from './cluster.js';

/** Rectangle of a card whose top-left is `point`. */
export function rectOf(point) {
    return { x: point.x, y: point.y, width: NODE_W, height: NODE_H };
}

/**
 * Nearest pair of sides between two cards.
 * Horizontal dominance -> right/left, vertical dominance -> bottom/top.
 */
/**
 * Flow-space centre of one port on a card whose top-left is `position`.
 * Ports sit on the middle of each side of the 228x84 card, so this is also the
 * point where an edge visually meets the node.
 */
export function portPoint(position, handle) {
    const x = position && Number.isFinite(position.x) ? position.x : 0;
    const y = position && Number.isFinite(position.y) ? position.y : 0;
    switch (handle) {
        case 't':
            return { x: x + NODE_W / 2, y };
        case 'b':
            return { x: x + NODE_W / 2, y: y + NODE_H };
        case 'l':
            return { x, y: y + NODE_H / 2 };
        case 'r':
        default:
            return { x: x + NODE_W, y: y + NODE_H / 2 };
    }
}

export function portSides(from, to) {
    const fx = from.x + from.width / 2;
    const fy = from.y + from.height / 2;
    const tx = to.x + to.width / 2;
    const ty = to.y + to.height / 2;
    const dx = tx - fx;
    const dy = ty - fy;
    if (Math.abs(dx) >= Math.abs(dy)) {
        return dx >= 0 ? { from: 'r', to: 'l' } : { from: 'l', to: 'r' };
    }
    return dy >= 0 ? { from: 'b', to: 't' } : { from: 't', to: 'b' };
}
