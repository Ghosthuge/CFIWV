// Geometry for the dock. Rows are aligned in both layouts, so every pair
// has a clear track just outside its row even when hop columns wrap.
export const NODE_H = 34;
const MIN_NODE_W = 110;
const MAX_NODE_W = 300;
export const PAD = 14;
const LANE_HEAD = 26;
const LANE_GAP = 12;
const COL_GAP = 56;
const ROW_GAP = 26;
const GUTTER = 118;
export const COLORS = ['#4f9cf9', '#34d399', '#fbbf24', '#c084fc', '#f87171', '#22d3ee'];

export const labelOf = (node) => (node && node.label ? node.label : (node && node.sym) || '?');

function textWidth(text) {
    let width = 0;
    for (const char of String(text)) {
        width += char.codePointAt(0) > 0x2e80 ? 12 : 7;
    }
    return width;
}

export function nodeWidth(text) {
    return Math.max(MIN_NODE_W, Math.min(MAX_NODE_W, textWidth(text) + 28));
}

function layoutSwimlane(spec) {
    const lanes = spec.lanes && spec.lanes.length
        ? spec.lanes
        : [{ id: 'lane:unassigned', title: '未归属' }];
    const byLane = new Map(lanes.map((lane) => [lane.id, []]));
    for (const node of spec.nodes) {
        const key = byLane.has(node.lane) ? node.lane : lanes[0].id;
        byLane.get(key).push(node);
    }
    const position = new Map();
    const bands = [];
    let top = PAD;
    let contentW = 0;
    // Long lane titles ("扩展宿主（VS Code 集成）") must widen the gutter, or the
    // title renders on top of the first node.
    const headW = lanes.reduce((max, lane) => Math.max(max, textWidth(lane.title) + 24), GUTTER);
    lanes.forEach((lane, laneIndex) => {
        const items = byLane.get(lane.id) || [];
        let left = PAD + headW;
        const height = LANE_HEAD + NODE_H + 16;
        for (const node of items) {
            const width = nodeWidth(labelOf(node));
            position.set(node.id, {
                node, x: left, y: top + LANE_HEAD + 8, w: width, h: NODE_H,
                lane: lane.id, bandTop: top, bandBottom: top + height,
            });
            left += width + COL_GAP;
        }
        contentW = Math.max(contentW, left - COL_GAP - (PAD + headW));
        bands.push({ lane, x: PAD, y: top, w: 0, h: height, color: COLORS[laneIndex % COLORS.length] });
        top += height + LANE_GAP;
    });
    const width = PAD * 2 + headW + Math.max(contentW, 0);
    for (const band of bands) {
        band.w = width - PAD * 2;
    }
    return { width, height: top + PAD - LANE_GAP, bands, position, kind: 'swimlane', headW };
}

function layoutCallflow(spec, depthMap) {
    const depths = depthMap || new Map();
    const nodes = spec.nodes;
    const columns = new Map();
    for (const node of nodes) {
        const level = depths.get(node.sym) ?? depths.get(node.id) ?? 0;
        if (!columns.has(level)) {
            columns.set(level, []);
        }
        columns.get(level).push(node);
    }
    const levels = [...columns.keys()].sort((a, b) => a - b);
    const position = new Map();
    // Wrap after four hop-columns so a wide call chain stays inside the window
    // instead of pushing its tail off-screen.
    const MAX_COLS = 4;
    let left = PAD;
    let width = MIN_NODE_W + PAD * 2;
    let rowTop = PAD;
    let height = PAD;
    levels.forEach((level, index) => {
        const items = columns.get(level);
        if (index > 0 && index % MAX_COLS === 0) {
            left = PAD;
            rowTop = height + ROW_GAP * 2;
        }
        let top = rowTop;
        let columnW = MIN_NODE_W;
        for (const node of items) {
            const width = nodeWidth(labelOf(node));
            columnW = Math.max(columnW, width);
            position.set(node.id, { node, x: left, y: top, w: width, h: NODE_H });
            top += NODE_H + ROW_GAP;
        }
        height = Math.max(height, top - ROW_GAP + PAD);
        width = Math.max(width, left + columnW + PAD);
        left += columnW + COL_GAP;
    });
    return { width, height, position, kind: 'callflow' };
}

function centreOf(rect) {
    return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

function routeSwimlane(a, b, index) {
    if (a === b) {
        const cx = a.x + a.w;
        const cy = a.y + a.h / 2;
        const out = 22 + (index % 3) * 8;
        return {
            points: [
                { x: cx, y: cy },
                { x: cx + out, y: cy },
                { x: cx + out, y: cy + 16 },
                { x: cx + 3, y: cy + 16 },
            ],
            labelX: cx + out + 10,
            labelY: cy - 4,
        };
    }
    const sameLane = a.lane && b.lane && a.lane === b.lane;
    if (sameLane) {
        const rightward = b.x >= a.x;
        const ax = rightward ? a.x + a.w : a.x;
        const bx = rightward ? b.x : b.x + b.w;
        const y = a.y + a.h / 2;
        return {
            points: [{ x: ax, y }, { x: bx, y }],
            labelX: (ax + bx) / 2,
            labelY: y - 6,
        };
    }
    const downward = (b.bandTop || 0) >= (a.bandBottom || 0);
    const ax = a.x + Math.min(a.w / 2, 60);
    const bx = b.x + Math.min(b.w / 2, 60);
    const offset = (index % 4) * 5;
    if (downward) {
        const ay = a.y + a.h;
        const by = b.y;
        const gap = (a.bandBottom + (b.bandTop - a.bandBottom) / 2) + offset;
        return {
            points: [{ x: ax, y: ay }, { x: ax, y: gap }, { x: bx, y: gap }, { x: bx, y: by }],
            labelX: (ax + bx) / 2,
            labelY: gap - 5,
        };
    }
    const ay = a.y;
    const by = b.y + b.h;
    const gap = (b.bandBottom + (a.bandTop - b.bandBottom) / 2) - offset;
    return {
        points: [{ x: ax, y: ay }, { x: ax, y: gap }, { x: bx, y: gap }, { x: bx, y: by }],
        labelX: (ax + bx) / 2,
        labelY: gap - 5,
    };
}

function routeCallflow(a, b, index) {
    if (a === b) {
        const cx = a.x + a.w;
        const cy = a.y + a.h / 2;
        const out = 22 + (index % 3) * 8;
        return {
            points: [
                { x: cx, y: cy },
                { x: cx + out, y: cy },
                { x: cx + out, y: cy + 16 },
                { x: cx + 3, y: cy + 16 },
            ],
            labelX: cx + out + 10,
            labelY: cy - 4,
        };
    }
    const ac = centreOf(a);
    const bc = centreOf(b);
    const rightward = b.x >= a.x + a.w;
    const leftward = b.x + b.w <= a.x;
    if (rightward || leftward) {
        const ax = rightward ? a.x + a.w : a.x;
        const bx = rightward ? b.x : b.x + b.w;
        if (Math.abs(ac.y - bc.y) < 2) {
            return {
                points: [{ x: ax, y: ac.y }, { x: bx, y: bc.y }],
                labelX: (ax + bx) / 2,
                labelY: ac.y - 6,
            };
        }
        const mx = (ax + bx) / 2;
        return {
            points: [
                { x: ax, y: ac.y },
                { x: mx, y: ac.y },
                { x: mx, y: bc.y },
                { x: bx, y: bc.y },
            ],
            labelX: mx,
            labelY: (ac.y + bc.y) / 2 - 5,
        };
    }
    const ax = ac.x;
    const bx = bc.x;
    const down = bc.y >= ac.y;
    const ay = down ? a.y + a.h : a.y;
    const by = down ? b.y : b.y + b.h;
    if (Math.abs(ax - bx) < 2) {
        const off = (index % 2 === 0 ? 1 : -1) * (12 + (index % 3) * 6);
        const midY = (ay + by) / 2;
        return {
            points: [
                { x: ax, y: ay },
                { x: ax, y: midY },
                { x: ax + off, y: midY },
                { x: ax + off, y: by + (down ? 10 : -10) },
                { x: bx, y: by + (down ? 10 : -10) },
                { x: bx, y: by },
            ],
            labelX: ax + off + 10,
            labelY: midY - 5,
        };
    }
    const my = (ay + by) / 2;
    return {
        points: [
            { x: ax, y: ay },
            { x: ax, y: my },
            { x: bx, y: my },
            { x: bx, y: by },
        ],
        labelX: (ax + bx) / 2,
        labelY: my - 5,
    };
}

function withEdges(spec, layout) {
    const edges = [];
    (spec.edges || []).forEach((edge, index) => {
        const from = layout.position.get(edge.from);
        const to = layout.position.get(edge.to);
        if (!from || !to) {
            return;
        }
        const route = layout.kind === 'swimlane'
            ? routeSwimlane(from, to, index)
            : routeCallflow(from, to, index);
        edges.push({
            ...edge,
            nodeFrom: edge.from,
            nodeTo: edge.to,
            points: route.points,
            labelX: route.labelX,
            labelY: route.labelY,
        });
    });
    return { ...layout, edges };
}

export function layoutDiagram(spec, depths) {
    if (!spec || !Array.isArray(spec.nodes) || spec.nodes.length === 0) {
        return null;
    }
    if (spec.kind === 'callflow') {
        return withEdges(spec, layoutCallflow(spec, depths));
    }
    return withEdges(spec, layoutSwimlane(spec));
}

