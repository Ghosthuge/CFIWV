// media/canvas/model.js
// CanvasModel (cfiwv-canvas/1) -> React Flow nodes / edges, plus the
// deterministic fallback layout used for symbols that have no saved position.

import { MarkerType } from '@xyflow/react';
import { bandInfoOf, clusterIdOf, clusterLayout, clusterTitleOf, foldGraph } from './cluster.js';
import { handlePoint, routeStep, routeBypass, STEP_OFFSET } from './edgeGeometry.js';
import { DEFAULT_PORT_MARGIN, segmentCollision } from './layoutMetrics.js';
import { assignLanes, bandRectsOf, bandsHit, freeCorridors, nextCorridorOffset, routeAround, routeCrossBand } from './routing.js';
import { portPoint, portSides, rectOf } from './ports.js';
export { portPoint };
export { neighbourhood } from './cluster.js';

export const NODE_W = 228;
export const NODE_H = 84;

/** Straight-line laxity of the hard detour cap (see isDetourLap: length > direct*2.5 + 400). */
export const DETOUR_CAP_RATIO = 2.5;
/** Absolute slack of the hard detour cap in px (absorbs port stubs and grid offsets). */
export const DETOUR_CAP_SLACK = 400;

/**
 * C2 hard cap on an around-route detour. The weighted detour term in the greedy score only
 * *charges* a long shape; when every candidate shape is long (a small pair stranded between
 * crowded bands) a lap around the whole picture could still win — the frozen reference frame
 * drew 6068px for a 1081px pair, a U-turn around the picture edge that reads as "this edge is
 * disconnected". A shape is a LAP when BOTH bounds fail:
 *   * longer than `direct * 2.5 + 400`: a deliberate detour to dodge bands is normal, the
 *     straight-line ratio alone would punish every band-free route on a busy canvas, and
 *   * longer than the canvas diagonal: a local U-turn around one band can be worth a crossing
 *     saved; a route longer than the whole picture never is.
 * A lap is not a candidate while any non-lap shape exists. If EVERY shape for an edge is a lap
 * the edge still has to be drawn band-free, so the shape with the smallest length/direct ratio
 * wins: the least absurd detour rather than a dropped edge.
 */
export function isDetourLap(length, direct, frameDiagonal) {
    return length > direct * DETOUR_CAP_RATIO + DETOUR_CAP_SLACK && length > frameDiagonal;
}
// L3 "whole" view: one tall card per module, components listed inside.
export const MODULE_W = 320;
export const MODULE_GAP = 40;
const MODULE_HEAD = 66;
const MODULE_ROW = 26;
const MODULE_TAIL = 42;

function moduleHeight(node) {
    const rows = Array.isArray(node && node.components) ? node.components.length : 0;
    return MODULE_HEAD + Math.max(1, rows) * MODULE_ROW + MODULE_TAIL;
}

const NEUTRAL_ACCENT = '#5c6675';

/** `group:<id>` -> `<id>`; plain symbol -> null. */
export function groupIdOf(sym) {
    return typeof sym === 'string' && sym.startsWith('group:') ? sym.slice('group:'.length) : null;
}

export function isGroupSym(sym) {
    return groupIdOf(sym) !== null;
}

/** Accept #rgb / #rrggbb / rgb() / rgba(); returns null when unparsable. */
export function parseColor(input) {
    if (typeof input !== 'string') {
        return null;
    }
    const value = input.trim();
    const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
        let digits = hex[1];
        if (digits.length === 3) {
            digits = digits[0] + digits[0] + digits[1] + digits[1] + digits[2] + digits[2];
        }
        return {
            r: parseInt(digits.slice(0, 2), 16),
            g: parseInt(digits.slice(2, 4), 16),
            b: parseInt(digits.slice(4, 6), 16),
        };
    }
    const rgb = value.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
    if (rgb) {
        return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) };
    }
    return null;
}

export function normalizeColor(input) {
    const rgb = parseColor(input);
    if (!rgb) {
        return null;
    }
    const hex = (n) => n.toString(16).padStart(2, '0');
    return '#' + hex(rgb.r) + hex(rgb.g) + hex(rgb.b);
}

export function accentOf(color) {
    return normalizeColor(color) || NEUTRAL_ACCENT;
}

export function tintOf(color, alpha) {
    const rgb = parseColor(color);
    if (!rgb) {
        return 'rgba(92, 102, 117, ' + alpha * 0.7 + ')';
    }
    return 'rgba(' + rgb.r + ', ' + rgb.g + ', ' + rgb.b + ', ' + alpha + ')';
}


function orderNodes(a, b) {
    const left = (a.label || a.baseLabel || a.sym || '').toLowerCase();
    const right = (b.label || b.baseLabel || b.sym || '').toLowerCase();
    if (left !== right) {
        return left < right ? -1 : 1;
    }
    return (a.sym || '') < (b.sym || '') ? -1 : (a.sym || '') > (b.sym || '') ? 1 : 0;
}

/** L1..L3 deterministic layout: 3 columns, 320 x 200 cells. */
export function gridLayout(nodes) {
    const list = Array.isArray(nodes) ? nodes.slice() : [];
    const positions = new Map();
    list.sort(orderNodes).forEach((node, index) => {
        positions.set(node.sym, { x: (index % 3) * 320, y: Math.floor(index / 3) * 200 });
    });
    return positions;
}

/** `model.bands` is sent only for custom `bands:` maps; legacy maps keep layer:* order. */
function bandsForLayout(model) {
    return model && model.level === 2 && Array.isArray(model.bands) && model.bands.length > 0
        ? model.bands
        : undefined;
}

/** Fresh layout over every node of the model (used by the "自动布局" button). */
export function fullLayout(model) {
    const nodes = Array.isArray(model && model.nodes) ? model.nodes : [];
    // Every level is banded by its owning group (L0 by block, L1+ by module). Levels with
    // no owners collapse into a single band, which clusterLayout still lays out by edges.
    // L2 draws the authored bands as stacked rows, in the order the host declared them.
    return clusterLayout(nodes, model.edges || [], {
        stacked: (model && model.level) === 2,
        bands: bandsForLayout(model),
    }).positions;
}

/**
 * Merge model.layout into `posMap` and assign a deterministic fallback position
 * to every node that still has none. Existing coordinates are never touched, so
 * newly discovered symbols land in a fresh area below the current content.
 */
export function applyModelLayout(model, posMap) {
    const layout = (model && model.layout) || {};
    for (const sym of Object.keys(layout)) {
        const point = layout[sym];
        if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
            posMap.set(sym, { x: point.x, y: point.y });
        }
    }
    const all = Array.isArray(model && model.nodes) ? model.nodes : [];
    // Positions of other levels must not act as anchors: entering a group would otherwise
    // push the new level below the whole previous map (drill-down looked empty).
    const currentSyms = new Set(all.map((node) => node.sym));
    const isArchKey = (key) => key.startsWith('arch:');
    for (const key of [...posMap.keys()]) {
        if (!isArchKey(key) && !currentSyms.has(key)) {
            posMap.delete(key);
        }
    }
    const missing = all.filter((node) => !posMap.has(node.sym));
    if (missing.length === 0) {
        return posMap;
    }
    const known = all.filter((node) => posMap.has(node.sym));
    let baseX = 0;
    let baseY = 0;
    if (known.length > 0) {
        baseX = Math.min(...known.map((node) => posMap.get(node.sym).x));
        baseY = Math.max(...known.map((node) => posMap.get(node.sym).y)) + 220;
    }
    const missingIds = new Set(missing.map((node) => node.sym));
    // L2 has bands only through the architecture layer (no `ancestors`), so the old
    // `ancestors` test sent first opens to gridLayout and the partitions ended up side by
    // side. L2 always uses the cluster (stacked) placement, saved coordinates or not.
    const stackedL2 = Boolean(model) && model.level === 2;
    const banded =
        stackedL2 || (Boolean(model) && all.some((node) => Array.isArray(node.ancestors) && node.ancestors.length > 0));
    // clusterPlacementForMissing already returns absolute coordinates (anchored to a placed
    // node or offset past the existing content), so base must not be added twice.
    const placed = banded
        ? clusterPlacementForMissing(model, all, missingIds, posMap, baseX, baseY, stackedL2)
        : gridLayout(missing);
    for (const [sym, point] of placed) {
        posMap.set(sym, banded ? point : { x: baseX + point.x, y: baseY + point.y });
    }
    return posMap;
}

/**
 * Positions for nodes that have no saved coordinate yet, keeping the block bands of
 * `clusterLayout` intact: if a block already has one node placed by the user, the whole
 * block is shifted to that node instead of being stacked with everything else.
 */
function clusterPlacementForMissing(model, all, missingIds, posMap, baseX, baseY, stackedL2 = false) {
    const { positions, clusters } = clusterLayout(all, (model && model.edges) || [], {
        stacked: stackedL2,
        bands: bandsForLayout(model),
    });
    const out = new Map();
    for (const box of clusters) {
        const members = all.filter((node) => positions.has(node.sym) && clusterIdOf(node) === box.id);
        if (members.length === 0) {
            continue;
        }
        const anchor = members.find((node) => posMap.has(node.sym) && !missingIds.has(node.sym));
        let dx = baseX;
        let dy = baseY;
        if (anchor) {
            const target = posMap.get(anchor.sym);
            const local = positions.get(anchor.sym);
            dx = target.x - local.x;
            dy = target.y - local.y;
        }
        for (const node of members) {
            if (!missingIds.has(node.sym)) {
                continue;
            }
            const point = positions.get(node.sym);
            out.set(node.sym, { x: point.x + dx, y: point.y + dy });
        }
    }
    return out;
}

export function buildFlowNodes(model, posMap, selectedSet, hiddenBands) {
    const raw = Array.isArray(model && model.nodes) ? model.nodes : [];
    const folded = foldGraph(raw, (model && model.edges) || [], hiddenBands || [], posMap);
    const nodes = folded.nodes;
    const flow = nodes.map((node) => {
        const point = posMap.get(node.sym) || { x: 0, y: 0 };
        return {
            id: node.sym,
            type: 'cfNode',
            position: { x: point.x, y: point.y },
            data: { node },
            selected: selectedSet ? selectedSet.has(node.sym) : false,
            draggable: true,
            connectable: true,
            style: { width: NODE_W + 'px', height: NODE_H + 'px' },
        };
    });
    for (const stub of folded.stubs) {
        flow.push({
            id: stub.sym,
            type: 'cfNode',
            position: { x: stub.x, y: stub.y },
            data: { node: stub },
            selected: false,
            draggable: true,
            connectable: false,
            style: { width: NODE_W + 'px', height: NODE_H + 'px' },
        });
    }
    return flow;
}

/**
 * The bands listed by the right-hand 「内容」 panel. The authored `model.bands` are an L2
 * contract: seed them only at level 2 (custom maps, empty bands included); every level then
 * adds the bands its own nodes draw (L0 blocks, L1 modules). MF1: seeding them on L0/L1
 * created ghost 0-count entries and could override a colliding block/module title.
 */
export function panelBandsOf(model) {
    const seen = new Map();
    const custom = model && model.level === 2 && Array.isArray(model.bands) ? model.bands : [];
    for (const band of custom) {
        seen.set(band.id, { id: band.id, title: band.title, color: band.color, count: 0 });
    }
    for (const node of (model && model.nodes) || []) {
        const band = bandInfoOf(node);
        if (!band) {
            continue;
        }
        if (!seen.has(band.id)) {
            seen.set(band.id, { id: band.id, title: band.title, count: 0 });
        }
        seen.get(band.id).count += 1;
    }
    return [...seen.values()];
}

/**
 * One translucent panel per band, at EVERY level: an L1 block on L0, an L2 module on L1,
 * the authored band (legacy host/feature/support or custom `bands:`) on L2. Derived from
 * the LIVE node positions so it follows drags and 自动布局.
 *
 * The surface itself never eats a click (pan / box-select / cards stay untouched); only the
 * title strip is interactive, and app.jsx hands the panel the host's band toggle so
 * double-clicking it folds / unfolds the band. A folded band has no member cards left, so
 * its panel is built around the stub card instead — that keeps "double-click to expand"
 * reachable. The old floating title above the cards (`clusterLabelNodes`) is gone: one
 * mechanism, one title per band.
 */
export function clusterAreaNodes(flowNodes, bands) {
    const boxes = new Map();
    // Custom-band titles/colours come from the host (`model.bands`, L2 only); L0/L1 and
    // legacy maps pass nothing and the panel keeps deriving its title from the node.
    const bandById = new Map((Array.isArray(bands) ? bands : []).map((band) => [band.id, band]));
    for (const flow of Array.isArray(flowNodes) ? flowNodes : []) {
        const node = flow && flow.data ? flow.data.node : undefined;
        if (!node || !flow.position) continue;
        const id = clusterIdOf(node);
        if (!boxes.has(id)) {
            const sent = bandById.get(id);
            boxes.set(id, {
                id,
                title: (sent && sent.title) || clusterTitleOf(node),
                color: sent && typeof sent.color === 'string' && sent.color.length > 0 ? sent.color : undefined,
                minX: Infinity,
                minY: Infinity,
                maxX: -Infinity,
                maxY: -Infinity,
                count: 0,
                folded: false,
                // Unit of the cards inside this band: the title strip says "18 个函数" on L0
                // and "12 个构件" on L1 instead of calling every level a module.
                level: null,
                hasFunctions: false,
            });
        }
        const box = boxes.get(id);
        if (node.stub) {
            // The folded band's single stub card is the whole band; its count is the member count.
            box.folded = true;
            box.count = node.memberCount != null ? node.memberCount : Math.max(box.count, 1);
        } else {
            box.count += 1;
            if (node.kind !== 'group') {
                box.hasFunctions = true;
            }
            if (box.level == null && node.level != null) {
                box.level = node.level;
            }
        }
        box.minX = Math.min(box.minX, flow.position.x);
        box.minY = Math.min(box.minY, flow.position.y);
        box.maxX = Math.max(box.maxX, flow.position.x + NODE_W);
        box.maxY = Math.max(box.maxY, flow.position.y + NODE_H);
    }
    const PAD = 24;
    return [...boxes.values()].map((box) => {
        const width = box.maxX - box.minX + PAD * 2;
        const height = box.maxY - box.minY + PAD * 2 + 46;
        return {
            id: 'bandarea:' + box.id,
            type: 'cfBandArea',
            position: { x: box.minX - PAD, y: box.minY - 46 - PAD / 2 },
            // Explicit dimensions keep the panel visible: React Flow hides a node it has no
            // measurement for, and a derived node never receives one.
            width,
            height,
            data: {
                band: {
                    id: box.id,
                    title: box.title,
                    ...(box.color ? { color: box.color } : {}),
                },
                count: box.count,
                folded: box.folded,
                unit: box.hasFunctions ? '个函数' : box.level === 1 ? '个构件' : '个模块',
            },
            draggable: true,
            dragHandle: '.cf-band-area-head',
            selectable: false,
            connectable: false,
            deletable: false,
            // Behind every card and edge; pan/box-select must pass through to the canvas.
            zIndex: -1,
            // Decorative surface: never a tab stop (the BandPanel checkbox is the a11y entry).
            focusable: false,
            style: {
                width: width + 'px',
                height: height + 'px',
                pointerEvents: 'none',
            },
        };
    });
}

const EDGE_STYLE = {
    confirmed: { stroke: '#4f9cf9', width: 2, dash: undefined },
    manual: { stroke: '#8b95a7', width: 1.4, dash: undefined },
    // Bundles are double solid lines (see edgeTypes.jsx); dashed is reserved for motion.
    aggregate: { stroke: '#b68cff', width: 1.6, dash: undefined },
    bundle: { stroke: '#b68cff', width: 1.6 },
};

function edgeLabel(edge) {
    if (edge.kind === 'aggregate') {
        if (typeof edge.label === 'string' && edge.label.length > 0) {
            return edge.label;
        }
        return (edge.n != null ? edge.n : 1) + ' 条';
    }
    return typeof edge.label === 'string' && edge.label.length > 0 ? edge.label : undefined;
}

/**
 * L2 partition view: collapse the module-level wiring into one link per pair of architecture
 * layers (host/feature/support), while same-layer links stay inside their partition. The link
 * carries the summed weight (`14 条`), so nothing is hidden — 展开全部边 switches back to the
 * full module wiring. View-only: model/groups.yaml data is untouched.
 */
function partitionViewEdges(nodes, edges) {
    const bandOf = new Map(nodes.map((node) => [node.sym, clusterIdOf(node)]));
    const groups = new Map();
    const inner = [];
    for (const edge of edges) {
        const from = bandOf.get(edge.from);
        const to = bandOf.get(edge.to);
        if (!from || !to || from === to || edge.declared) {
            inner.push(edge);
            continue;
        }
        const key = JSON.stringify([from, to]);
        if (!groups.has(key)) {
            groups.set(key, { from, to, edges: [] });
        }
        groups.get(key).edges.push(edge);
    }
    const out = [];
    for (const [key, group] of groups) {
        const total = group.edges.reduce((sum, edge) => sum + (Number.isFinite(edge.n) ? edge.n : 1), 0);
        const representative = group.edges
            .slice()
            .sort((a, b) => (b.n || 1) - (a.n || 1) || (a.id < b.id ? -1 : 1))[0];
        out.push({
            id: 'partition:' + key,
            from: representative.from,
            to: representative.to,
            kind: 'aggregate',
            n: total,
            label: total + ' 条',
            members: group.edges,
        });
    }
    out.sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1));
    return out.concat(inner);
}

/**
 * `options.compactL2` (webview only) renders the L2 partition view described above. It is not
 * a data-contract field: the canvas passes it, measurement/CLI never do.
 */
export function buildFlowEdges(model, posMap, hiddenBands, options = {}) {
    const rawEdges = Array.isArray(model && model.edges) ? model.edges : [];
    const rawNodes = Array.isArray(model && model.nodes) ? model.nodes : [];
    const folded = foldGraph(rawNodes, rawEdges, hiddenBands || [], posMap);
    const nodes = folded.nodes.concat(folded.stubs);
    // Folded bands are stubs: they are real cards on screen, so their edges must be routed
    // and measured against the stub position too (React Flow renders them from stub.x/y).
    const nodeBySym = new Map(nodes.map((node) => [node.sym, node]));
    const edgePos = new Map(posMap || []);
    for (const stub of folded.stubs) {
        edgePos.set(stub.sym, { x: stub.x, y: stub.y });
    }
    const bands = bandRectsOf(folded.nodes, posMap);
    const corridors = freeCorridors(bands);
    // Scale of the picture on screen: the diagonal of every visible band. A route longer than
    // this is a lap around the whole diagram (see DETOUR_CAP_RATIO); with no bands there is no
    // around routing at all, so the cap is disabled instead of dividing by an empty frame.
    const frameDiagonal = (() => {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const band of bands) {
            if (!Number.isFinite(band.minX) || !Number.isFinite(band.minY)) {
                continue;
            }
            minX = Math.min(minX, band.minX);
            minY = Math.min(minY, band.minY);
            maxX = Math.max(maxX, band.maxX);
            maxY = Math.max(maxY, band.maxY);
        }
        return Number.isFinite(minX) ? Math.sqrt((maxX - minX) ** 2 + (maxY - minY) ** 2) : Infinity;
    })();
    const cardRects = [];
    const cardOf = new Map();
    for (const node of nodes) {
        const point = edgePos.get(node.sym);
        if (!point) {
            continue;
        }
        const rect = { sym: node.sym, x: point.x, y: point.y, width: NODE_W, height: NODE_H };
        cardRects.push(rect);
        cardOf.set(node.sym, rect);
    }
    const level0 = model && model.level === 0;

    // L0 is the F layer: functions calling functions, one line per call. There are no
    // blocks here, so nothing may be folded into a "block-to-block bundle" (that belongs
    // to L1+, where the nodes themselves are groups).
    const compactL2 = Boolean(options.compactL2) && model && model.level === 2;
    const visibleEdges = compactL2 ? partitionViewEdges(nodes, folded.edges) : folded.edges;
    const bundles = [];
    // Dense frames keep the editor responsive: the greedy shape/lane search is O(E^2), so
    // beyond 120 edges it drops to the two cheapest shapes and one lane per corridor (the
    // numbers stay deterministic; only the optimisation depth changes).
    const dense = visibleEdges.length > 120;
    // Search budget. B2's full search cost 195ms on the real 44-edge L0 frame and ~900ms on a
    // 100-edge workspace; the quality it buys past ten candidate shapes is noise. Small frames
    // (the real L1/L2 views) keep the full search so their routing does not change at all.
    const searchCandidates = dense ? 2 : visibleEdges.length > 60 ? 6 : visibleEdges.length > 30 ? 10 : 12;
    const searchWanted = dense ? 1 : visibleEdges.length > 60 ? 2 : 4;
    const jogChoices = dense ? [0] : visibleEdges.length > 60 ? [0, 14, -14] : [0, 14, -14, 28, -28];

    // Every visible edge is drawn by our own geometry (edgeGeometry.js), so the metrics can
    // measure the exact line on screen. Three route shapes, one per real situation:
    //   channel  two adjacent bands: through the one empty gutter between them;
    //   around   two non-adjacent bands: along the free corridors between band rows, never
    //            through the bands in between (P1-B: a long edge may not cut neighbourhoods);
    //   step     same band: one Z route inside it.
    // The shape is then chosen greedily per edge: count how many already-placed routes the
    // candidate would cross (same rule as layoutMetrics, shared cards exempt) and keep the
    // cheapest. Deterministic because the edge order is the model order.
    const channelLaneItems = [];
    const stepLaneItems = [];
    const routeInfo = new Map();
    const aroundCandidates = new Map();
    const classify = (edge) => {
        const id = flowEdgeId(edge);
        const from = edge.from;
        const to = edge.to;
        const a = nodeBySym.get(from);
        const b = nodeBySym.get(to);
        if (!a || !b) {
            return;
        }
        const sourceBand = clusterIdOf(a);
        const targetBand = clusterIdOf(b);
        const sides = effectiveSides(edge, sidesFor(edge, edgePos));
        const fromPos = edgePos.get(from);
        const toPos = edgePos.get(to);
        if (!sides || !fromPos || !toPos) {
            return;
        }
        const horizontalPorts = sides.from === 'r' || sides.from === 'l';
        if (!sourceBand || !targetBand || sourceBand === targetBand) {
            routeInfo.set(id, { kind: 'step' });
            stepLaneItems.push({
                id,
                group: `band:${sourceBand}:${horizontalPorts ? 'h' : 'v'}:${Math.round(horizontalPorts ? Math.min(fromPos.x, toPos.x) : Math.min(fromPos.y, toPos.y))}`,
                fromY: fromPos.y,
                toY: toPos.y,
            });
            return;
        }
        const sourceRect = bands.find((band) => band.id === sourceBand);
        const targetRect = bands.find((band) => band.id === targetBand);
        if (!sourceRect || !targetRect) {
            routeInfo.set(id, { kind: 'step' });
            return;
        }
        const rightward = (targetRect.minX + targetRect.maxX) / 2 >= (sourceRect.minX + sourceRect.maxX) / 2;
        const below = targetRect.minY > sourceRect.maxY + 4;
        const above = targetRect.maxY < sourceRect.minY - 4;
        // A gutter route leaves along the port the edge actually uses. If the nearest port
        // faces away from the target band, the gutter would cut through the card; the step
        // route handles that case instead.
        const horizontal =
            (sides.from === 'r' && rightward && sides.to === 'l') ||
            (sides.from === 'l' && !rightward && sides.to === 'r');
        const vertical =
            (sides.from === 'b' && below && sides.to === 't') ||
            (sides.from === 't' && above && sides.to === 'b');
        const adjacent = adjacentBands(sourceBand, targetBand, bands);
        if (adjacent && (horizontal || vertical)) {
            const orientation = horizontal ? 'horizontal' : 'vertical';
            const gutterKey = vertical
                ? Math.round(below ? (sourceRect.maxY + targetRect.minY) / 2 : (targetRect.maxY + sourceRect.minY) / 2)
                : Math.round(rightward ? (sourceRect.maxX + targetRect.minX) / 2 : (targetRect.maxX + sourceRect.minX) / 2);
            routeInfo.set(id, { kind: 'channel', sourceBand, targetBand, orientation });
            channelLaneItems.push({ id, group: `gutter:${orientation}:${gutterKey}`, fromY: fromPos.y, toY: toPos.y });
            return;
        }
        const candidates = adjacent
            ? []
            : chooseAroundCandidates({ from, to, fromPos, toPos, bands, corridors, cardRects });
        if (candidates.length > 0) {
            routeInfo.set(id, { kind: 'around' });
            aroundCandidates.set(id, candidates);
            return;
        }
        // Non-adjacent without a free corridor (tiny/odd workspace) or an adjacent pair whose
        // ports face away: fall back to the step route instead of dropping the edge.
        routeInfo.set(id, { kind: 'step' });
    };
    for (const edge of visibleEdges) {
        classify(edge);
    }
    const channelLanes = assignLanes(channelLaneItems);
    const stepLanes = assignLanes(stepLaneItems);

    // Shared cards are exempt from the crossing score for a pair, exactly like the metric.
    const guardRectsFor = (aSource, aTarget, b) => {
        const guards = [];
        for (const sym of [aSource, aTarget]) {
            if (sym && (sym === b.source || sym === b.target)) {
                const rect = cardOf.get(sym);
                if (rect) {
                    guards.push(rect);
                }
            }
        }
        return guards;
    };
    const insideGuard = (hit, guard) =>
        hit.x >= guard.x - DEFAULT_PORT_MARGIN &&
        hit.x <= guard.x + guard.width + DEFAULT_PORT_MARGIN &&
        hit.y >= guard.y - DEFAULT_PORT_MARGIN &&
        hit.y <= guard.y + guard.height + DEFAULT_PORT_MARGIN;
    // Collision index: `collisionsWithPlaced` used to walk every placed path for every candidate
    // shape (up to 768 shapes x 44 routes x ~6 segments on a real L0 frame). Two segments can
    // only collide when their bounding boxes overlap, so a uniform grid answers the exact same
    // question (in the exact same pair order, so scoring stays byte-identical) much faster.
    const CELL = 120;
    const segmentGrid = new Map();
    const routeById = new Map();
    let segmentSeq = 0;
    const cellsOf = (minX, maxX, minY, maxY) => {
        const keys = [];
        const x0 = Math.floor(minX / CELL);
        const x1 = Math.floor(maxX / CELL);
        const y0 = Math.floor(minY / CELL);
        const y1 = Math.floor(maxY / CELL);
        for (let x = x0; x <= x1; x += 1) {
            for (let y = y0; y <= y1; y += 1) {
                // Numeric key (no string allocation on the hot path).
                keys.push(x * 100003 + y);
            }
        }
        return keys;
    };
    const commitPlaced = (id, source, target, points) => {
        routeById.set(id, { source, target });
        for (let i = 1; i < points.length; i += 1) {
            const a = points[i - 1];
            const b = points[i];
            if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) {
                continue;
            }
            segmentSeq += 1;
            const segment = {
                seq: segmentSeq,
                id,
                x1: a.x,
                y1: a.y,
                x2: b.x,
                y2: b.y,
            };
            for (const key of cellsOf(Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y))) {
                const bucket = segmentGrid.get(key);
                if (bucket) {
                    bucket.push(segment);
                } else {
                    segmentGrid.set(key, [segment]);
                }
            }
        }
    };
    const collisionsWithPlaced = (points, source, target) => {
        if (routeById.size === 0) {
            return { pairs: 0, overlaps: 0 };
        }
        let pairs = 0;
        let overlaps = 0;
        // Per-other-route acceptance state: a route counts once, and an overlap outranks a
        // crossing. The first hit used to decide the kind for good, so a T-junction met before
        // a collinear overlap hid the overlap from the score — while the metric charges the
        // pair as an overlap when ANY of its segment pairs prints on top of each other.
        const overlapByRoute = new Map();
        for (let i = 1; i < points.length; i += 1) {
            const a = points[i - 1];
            const b = points[i];
            const keys = cellsOf(Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y));
            const nearby = [];
            const seen = new Set();
            for (const key of keys) {
                const bucket = segmentGrid.get(key);
                if (!bucket) {
                    continue;
                }
                for (const segment of bucket) {
                    if (seen.has(segment.seq)) {
                        continue;
                    }
                    seen.add(segment.seq);
                    nearby.push(segment);
                }
            }
            // Preserve the old pair order: candidate segment by segment, other segments in
            // commit order.
            nearby.sort((left, right) => left.seq - right.seq);
            for (const segment of nearby) {
                const alreadyOverlap = overlapByRoute.get(segment.id);
                if (alreadyOverlap) {
                    continue;
                }
                const collision = segmentCollision(a, b, { x: segment.x1, y: segment.y1 }, { x: segment.x2, y: segment.y2 });
                if (!collision) {
                    continue;
                }
                const route = routeById.get(segment.id);
                if (!route) {
                    continue;
                }
                const guards = guardRectsFor(source, target, route);
                if (guards.some((guard) => insideGuard(collision, guard))) {
                    continue;
                }
                if (guards.length > 0 && collision.kind !== 'proper') {
                    continue;
                }
                overlapByRoute.set(segment.id, collision.kind === 'overlap');
            }
        }
        for (const overlap of overlapByRoute.values()) {
            pairs += 1;
            if (overlap) {
                overlaps += 1;
            }
        }
        return { pairs, overlaps };
    };
    // A line printed on top of another line reads worse than two lines crossing, so the greedy
    // score charges an overlap more than a crossing; otherwise a reverse pair can be "cheaper"
    // drawn as one collinear line (and the metric would count it as a crossing anyway).
    const OVERLAP_WEIGHT = 3600;
    const lengthOf = (points) => {
        let length = 0;
        for (let i = 1; i < points.length; i += 1) {
            length += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
        }
        return length;
    };
    // Greedy score: crossings dominate (one crossing is worth ~1200px of extra line), but a
    // route that wanders far around the canvas still pays for its detour, so "fewest
    // crossings" can never win with a line twice as long as a straight one.
    const CROSSING_WEIGHT = 1200;
    const better = (candidate, best) =>
        best === null ||
        candidate.cost < best.cost - 1e-6 ||
        (Math.abs(candidate.cost - best.cost) <= 1e-6 && candidate.length < best.length - 1e-9);
    const corridorUsed = new Map(); // corridor key -> Set of clamped values already taken
    const corridorKeyOf = (corridor) =>
        `${corridor.outer ? (corridor.lo === -Infinity ? 'lo' : 'hi') : 'inner'}:${Math.round(corridor.value * 10) / 10}`;
    /**
     * Up to `wanted` lines in one corridor that no committed route uses yet. `bias` keeps a
     * route on its own side of the gap (downward exits near the top, upward exits near the
     * bottom), which keeps port stubs short and out of each other's way.
     */
    const freeOffsets = (corridor, wanted, bias = 'center') => {
        const simulated = new Set(corridorUsed.get(corridorKeyOf(corridor)) || []);
        const out = [];
        while (out.length < wanted) {
            const next = nextCorridorOffset(corridor, simulated, { bias });
            if (!next) {
                break;
            }
            out.push(next);
            simulated.add(next.key);
        }
        return out;
    };
    // Port stubs of two routes in the SAME card column overlap when they run towards each
    // other inside one gap. Instead of rejecting those shapes (which pushed long edges back to
    // the step route and cut bands), a conflicting stub is charged in the score, so the greedy
    // prefers a free column/side but never gives up the band-free around route.
    // A route that cuts through an unrelated band is the very defect the metric exists for, so
    // it costs more than any number of crossings; the detour term keeps the fewest-crossing
    // route from wandering twice around the canvas.
    const BAND_WEIGHT = 20000;
    const DETOUR_RATIO = 1.8;
    const DETOUR_SLACK = 300;
    const DETOUR_WEIGHT = 2;
    // Two routes leaving the same card column towards the same gap would share one vertical
    // stub line and print on top of each other. A small sideways jog (always inside the card's
    // own column, so it stays clear of cards) keeps them as separate parallel lines.
    const STUB_JOGS = [0, 14, -14, 28, -28, 42, -42];
    const committedStubs = [];
    // Bus for around routes, keyed by source card and exit side: the first route out of a port
    // commits the corridor line and the port stub it leaves on, and every later route from that
    // same port reuses both. Without it each route takes its own line in the corridor and the
    // fan-out draws as a comb of parallel lines instead of one stem with branches.
    const aroundBus = new Map();
    const pickStubJog = (columnX, portY, lineY, ignoreSym) => {
        const lo = Math.min(portY, lineY);
        const hi = Math.max(portY, lineY);
        for (const jog of STUB_JOGS) {
            const x = columnX + jog;
            const taken = committedStubs.some(
                (stub) => Math.abs(stub.x - x) < 0.5 && lo < stub.hi - 0.5 && hi > stub.lo + 0.5,
            );
            if (taken) {
                continue;
            }
            // The jog must not push the stub (or its own sideways step) through a card: the
            // candidates were only validated for the un-jogged line (B review should-fix).
            if (!segmentClearOfCards(x, portY, lineY, cardRects, ignoreSym)) {
                continue;
            }
            if (jog !== 0 && !segmentClearOfCardsX(portY, columnX, x, cardRects, ignoreSym)) {
                continue;
            }
            return jog;
        }
        return 0;
    };
    const commitPathVerticals = (points) => {
        for (let i = 1; i < points.length; i += 1) {
            if (Math.abs(points[i].x - points[i - 1].x) > 1e-9) {
                continue;
            }
            committedStubs.push({
                x: points[i].x,
                lo: Math.min(points[i].y, points[i - 1].y),
                hi: Math.max(points[i].y, points[i - 1].y),
            });
        }
    };
    const layoutAroundRoute = (edge, fromPos, toPos) => {
        // Dense frames evaluate fewer shapes/lanes; normal frames try the 12 cheapest shapes.
        // An edge that declares its own ports can only be routed from them: a shape built for
        // another port pair would be drawn from a port the edge does not use.
        const candidateList = (aroundCandidates.get(flowEdgeId(edge)) || [])
            .filter(
                (candidate) =>
                    (!edge.fromHandle || candidate.fromSide === edge.fromHandle) &&
                    (!edge.toHandle || candidate.toSide === edge.toHandle),
            )
            .slice(0, searchCandidates);
        const wanted = searchWanted;
        const ownBands = [nodeBySym.get(edge.from), nodeBySym.get(edge.to)]
            .filter(Boolean)
            .map((node) => clusterIdOf(node));
        // Bus: every route leaving this port shares the first corridor line and the port stub,
        // so the fan-out reads as one stem with branches instead of a comb of parallel lines.
        // A member may still leave the bus when the shared stem would cost it a crossing or a
        // line printed on top of another one. The comparison is on `hits` alone: the bus is a
        // readability feature, so a member joins whenever the stem costs it no extra collision,
        // even when its own free line would be a few pixels shorter.
        const bus = (fromSide) => aroundBus.get(`${edge.from}|${fromSide}`);
        const onBus = (candidate) => {
            const shared = bus(candidate.fromSide);
            return Boolean(shared && shared.corridorKey === corridorKeyOf(candidate.h1));
        };
        const search = (useBus) => {
            let best = null;
            // Over-cap fallback: only consulted when no shape is inside the cap (see the comment
            // on DETOUR_CAP_RATIO). Tracked separately because "cheapest score" must not decide it.
            let bestOver = null;
            for (const candidate of candidateList) {
                // With the bus on, only the shared stem is in play: a candidate that cannot join
                // it scores exactly what search(false) already scored, so re-evaluating it would
                // repeat that (expensive) free-offset search for nothing.
                if (useBus && !onBus(candidate)) {
                    continue;
                }
                const shared = useBus ? bus(candidate.fromSide) : null;
                const h1Options = shared
                    ? [{ lane: 0, value: shared.value, key: shared.key }]
                    : freeOffsets(candidate.h1, wanted, candidate.fromSide === 'b' ? 'low' : 'high');
                const h2Options = freeOffsets(candidate.h2, wanted, candidate.toSide === 'b' ? 'low' : 'high');
                const xvOptions = freeOffsets(candidate.xv, wanted);
                if (h1Options.length === 0 || h2Options.length === 0 || xvOptions.length === 0) {
                    continue;
                }
                const source = handlePoint(fromPos, candidate.fromSide);
                const target = handlePoint(toPos, candidate.toSide);
                const direct = Math.abs(source.x - target.x) + Math.abs(source.y - target.y);
                for (const h1Option of h1Options) {
                    const sourceJog = shared ? shared.jog : pickStubJog(source.x, source.y, h1Option.value, edge.from);
                    for (const h2Option of h2Options) {
                        const targetJog = pickStubJog(target.x, target.y, h2Option.value, edge.to);
                        for (const xvOption of xvOptions) {
                            const points = routeAround({
                                source,
                                target,
                                h1: h1Option.value,
                                h2: h2Option.value,
                                xv: xvOption.value,
                                sx: sourceJog,
                                tx: targetJog,
                            });
                            const length = lengthOf(points);
                            const overCap = isDetourLap(length, direct, frameDiagonal);
                            if (best) {
                                // A shape inside the cap already exists: never trade it for a lap.
                                if (overCap) {
                                    continue;
                                }
                                // cost >= length (every weight is non-negative), so a shape longer than
                                // the best cost so far can never win: skip its (expensive) collision scan.
                                if (length >= best.cost) {
                                    continue;
                                }
                            }
                            const collisions = collisionsWithPlaced(points, edge.from, edge.to);
                            const bandHits = bandsHit(points, bands, ownBands).length;
                            const detour = Math.max(0, length - (direct * DETOUR_RATIO + DETOUR_SLACK));
                            const hits =
                                bandHits * BAND_WEIGHT +
                                collisions.pairs * CROSSING_WEIGHT +
                                collisions.overlaps * OVERLAP_WEIGHT;
                            const scored = {
                                cost: hits + detour * DETOUR_WEIGHT + length,
                                hits,
                                length,
                                candidate,
                                h1Option,
                                h2Option,
                                xvOption,
                                sourceJog,
                                targetJog,
                                points,
                                source,
                                target,
                            };
                            if (overCap) {
                                const ratio = length / Math.max(1, direct);
                                if (
                                    bestOver === null ||
                                    ratio < bestOver.ratio - 1e-9 ||
                                    (Math.abs(ratio - bestOver.ratio) <= 1e-9 && better(scored, bestOver))
                                ) {
                                    bestOver = { ...scored, ratio };
                                }
                            } else if (better(scored, best)) {
                                best = scored;
                            }
                        }
                    }
                }
            }
            // Every shape was over the cap: draw the least absurd detour instead of nothing.
            return { best: best || bestOver, inCap: Boolean(best) };
        };
        let best = search(false).best;
        if (candidateList.some(onBus)) {
            const busResult = search(true);
            if (busResult.best && (!best || (busResult.inCap === Boolean(best) && busResult.best.hits <= best.hits))) {
                best = busResult.best;
            }
        }
        if (!best) {
            return null;
        }
        const mark = (corridor, option) => {
            const key = corridorKeyOf(corridor);
            if (!corridorUsed.has(key)) {
                corridorUsed.set(key, new Set());
            }
            corridorUsed.get(key).add(option.key);
        };
        mark(best.candidate.h1, best.h1Option);
        mark(best.candidate.h2, best.h2Option);
        mark(best.candidate.xv, best.xvOption);
        const busKey = `${edge.from}|${best.candidate.fromSide}`;
        if (!aroundBus.has(busKey)) {
            aroundBus.set(busKey, {
                corridorKey: corridorKeyOf(best.candidate.h1),
                value: best.h1Option.value,
                key: best.h1Option.key,
                jog: best.sourceJog,
            });
        }
        commitPathVerticals(best.points);
        const route = {
            kind: 'around',
            h1: best.h1Option.value,
            h2: best.h2Option.value,
            xv: best.xvOption.value,
            sx: best.sourceJog,
            tx: best.targetJog,
        };
        return {
            plan: {
                kind: 'around',
                route,
                handles: { from: best.candidate.fromSide, to: best.candidate.toSide },
            },
            points: best.points,
        };
    };
    const plan = new Map();
    // Bus routing: edges leaving the same port of the same card share one trunk segment
    // before fanning out to their targets. Without it every edge computes its own midpoint
    // `(source + target) / 2`, so a card with three outgoing edges draws a comb of independent
    // Z-shapes that visibly fan out at different x positions — the reader cannot tell at a
    // glance that they all leave the same port. With a trunk they share one stem and branch,
    // which is also what makes a card's fan-out count readable at a glance.
    const busTrunks = new Map();
    {
        // A bus only exists where the edges really travel together: two edges that leave the
        // same port in OPPOSITE directions share nothing but the port stub, so forcing them
        // onto one trunk would move both verticals next to the port — where they cross more —
        // without drawing a single shared line. Group by exit direction as well as by port, and
        // require the nearest branch to be far enough from the port that the stem is visible.
        const BUS_MIN_RUN = 40;
        const groups = new Map();
        for (const edge of visibleEdges) {
            const id = flowEdgeId(edge);
            const info = routeInfo.get(id);
            if (!info || info.kind !== 'step') {
                continue;
            }
            const sides = effectiveSides(edge, sidesFor(edge, edgePos));
            const fromPos = edgePos.get(edge.from);
            const toPos = edgePos.get(edge.to);
            if (!sides || !fromPos || !toPos) {
                continue;
            }
            const source = handlePoint(fromPos, sides.from);
            const target = handlePoint(toPos, sides.to);
            const horizontal = sides.from === 'l' || sides.from === 'r';
            const run = horizontal ? target.y - source.y : target.x - source.x;
            if (Math.abs(run) < BUS_MIN_RUN) {
                continue;
            }
            const key = `${edge.from}|${sides.from}|${run > 0 ? 'p' : 'n'}`;
            const list = groups.get(key) || [];
            list.push({ id, sides, fromPos, toPos });
            groups.set(key, list);
        }
        // Two different cards can share one trunk line when they sit in the same column and
        // exit through the same side; without a per-group offset their vertical branches would
        // print on top of each other. The offset only ever moves the trunk further OUT from the
        // port: a trunk behind the port fails routeStep's validity test and costs the whole
        // group its bus, so the jog is signed by the exit direction and never negative.
        const TRUNK_JOGS = [0, 14, 28, 42];
        const usedTrunks = new Set(); // "h|v" + rounded trunk coordinate
        const trunkKey = (axis, value) => `${axis}:${Math.round(value * 10) / 10}`;
        for (const list of groups.values()) {
            if (list.length < 2) {
                continue;
            }
            const { sides, fromPos } = list[0];
            const horizontal = sides.from === 'l' || sides.from === 'r';
            const dir = horizontal ? (sides.from === 'l' ? -1 : 1) : (sides.from === 't' ? -1 : 1);
            const source = handlePoint(fromPos, sides.from);
            // The trunk sits one stub length from the port: far enough that the fan-out is
            // visible as a branch instead of a kink at the port, near enough that the stem
            // stays short. routeStep re-validates per edge (a target closer than the trunk
            // falls back to the plain Z shape), so a group with one very close target still
            // routes correctly.
            const axis = horizontal ? 'h' : 'v';
            const base = horizontal ? source.x + dir * STEP_OFFSET : source.y + dir * STEP_OFFSET;
            let value = base;
            for (const candidate of TRUNK_JOGS) {
                if (!usedTrunks.has(trunkKey(axis, base + dir * candidate))) {
                    value = base + dir * candidate;
                    break;
                }
            }
            usedTrunks.add(trunkKey(axis, value));
            const trunk = horizontal ? { trunkX: value } : { trunkY: value };
            for (const item of list) {
                busTrunks.set(item.id, trunk);
            }
        }
    }
    // A clear band gutter does not guarantee a clear path to it. A second card in the
    // same row/column can hide a long stretch of the edge. Only repair blocked routes.
    const clear = (points) => points.every((b, i) => {
        if (!i) return true;
        const a = points[i - 1];
        return a.x === b.x ? segmentClearOfCards(a.x, a.y, b.y, cardRects)
            : segmentClearOfCardsX(a.y, a.x, b.x, cardRects);
    });
    const blocked = [];
    const place = (edge, sides, choice, points) => {
        const id = flowEdgeId(edge);
        plan.set(id, choice);
        if (!clear(points)) {
            // Score repairs after the other edges, including the long around routes.
            blocked.push({ edge, sides, points });
            return;
        }
        commitPathVerticals(points);
        commitPlaced(id, edge.from, edge.to, points);
    };
    // Channels are placed first: their port stubs are fixed short lines, and the around router
    // treats every committed stub as an obstacle it must jog around. Around routes come next
    // (they are the long, constrained ones), plain step routes last.
    const planOrder = [];
    for (const kind of ['channel', 'around', 'step']) {
        const batch = visibleEdges.filter(edge => routeInfo.get(flowEdgeId(edge))?.kind === kind);
        if (kind === 'around') {
            // Reserve the nearby gaps for short, local spans before long routes fan out.
            const first = edge => aroundCandidates.get(flowEdgeId(edge))[0];
            const span = c => Math.abs(c.sourceY - c.targetY);
            batch.sort((a, b) => span(first(a)) - span(first(b)) || first(a).cost - first(b).cost);
        }
        planOrder.push(...batch);
    }
    for (const edge of planOrder) {
        const id = flowEdgeId(edge);
        const info = routeInfo.get(id);
        const sides = effectiveSides(edge, sidesFor(edge, edgePos));
        const fromPos = edgePos.get(edge.from);
        const toPos = edgePos.get(edge.to);
        if (!info || !sides || !fromPos || !toPos) {
            continue;
        }
        if (info.kind === 'channel') {
            const lane = (channelLanes.get(id) || { lane: 0 }).lane;
            const points = routeCrossBand({
                source: handlePoint(fromPos, sides.from),
                target: handlePoint(toPos, sides.to),
                sourceBand: info.sourceBand,
                targetBand: info.targetBand,
                bands,
                lane,
                orientation: info.orientation,
            }).points;
            place(edge, sides, { kind: 'channel', lane }, points);
            continue;
        }
        if (info.kind === 'around') {
            const routed = layoutAroundRoute(edge, fromPos, toPos);
            if (routed) {
                plan.set(id, routed.plan);
                commitPlaced(id, edge.from, edge.to, routed.points);
                continue;
            }
            info.kind = 'step';
        }
        const preferred = (stepLanes.get(id) || { lane: 0 }).lane;
        const pairKey = [edge.from, edge.to].sort().join('|');
        const pairCount = visibleEdges.filter((other) => [other.from, other.to].sort().join('|') === pairKey).length;
        // Scoring and drawing must use the SAME lane: stepLaneOptions() clamps first, so an
        // assignLanes lane of ±1.5/±2.5 can never be scored at one value and drawn at another.
        // stepFlowEdge re-applies the same clamp to data.lane.
        const options = stepLaneOptions(preferred, pairCount > 1 ? (edge.from < edge.to ? 1 : -1) : 0, dense);
        // Vertical step routes run along their port column; two of them can share that line.
        // A small sideways jog (inside the card's own column) keeps them parallel, exactly like
        // the around routes' stubs.
        const verticalPorts = sides.from === 'b' || sides.from === 't';
        const jogs = verticalPorts ? jogChoices : [0];
        const trunk = busTrunks.get(id) || {};
        let best = null;
        for (const lane of options) {
            for (const sx of jogs) {
                for (const tx of jogs) {
                    const points = routeStep({
                        source: handlePoint(fromPos, sides.from),
                        target: handlePoint(toPos, sides.to),
                        sourceHandle: sides.from,
                        targetHandle: sides.to,
                        lane,
                        sx,
                        tx,
                        trunkX: trunk.trunkX,
                        trunkY: trunk.trunkY,
                    });
                    const collisions = collisionsWithPlaced(points, edge.from, edge.to);
                    const length = lengthOf(points);
                    const scored = {
                        cost: collisions.pairs * CROSSING_WEIGHT + collisions.overlaps * OVERLAP_WEIGHT + length,
                        length,
                        lane,
                        sx,
                        tx,
                        points,
                    };
                    if (better(scored, best)) {
                        best = scored;
                    }
                }
            }
        }
        place(edge, sides, {
            kind: 'step',
            lane: best.lane,
            sx: best.sx,
            tx: best.tx,
            trunkX: trunk.trunkX,
            trunkY: trunk.trunkY,
        }, best.points);
    }

    for (const { edge, sides, points } of blocked) {
        const id = flowEdgeId(edge);
        const a = cardOf.get(edge.from);
        const b = cardOf.get(edge.to);
        const ignore = [edge.from, edge.to].map(sym => clusterIdOf(nodeBySym.get(sym)));
        const direct = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
        const pairs = [sides];
        // Explicit ports are fixed. Limit the number of alternatives on dense maps.
        const ports = ['l', 'r', 't', 'b'];
        if (!dense) {
            for (const from of edge.fromHandle ? [edge.fromHandle] : ports) {
                for (const to of edge.toHandle ? [edge.toHandle] : ports) {
                    if (from !== sides.from || to !== sides.to) pairs.push({ from, to });
                }
            }
        }
        let best = null;
        for (const route of bypassLanes(a, b, corridors)) {
            for (const handles of pairs) {
                const source = handlePoint(a, handles.from);
                const target = handlePoint(b, handles.to);
                const path = routeBypass(source, target, handles.from, handles.to, route);
                if (path.length < 2 || !clear(path)) continue;
                const length = lengthOf(path);
                if (length > direct * DETOUR_CAP_RATIO + DETOUR_CAP_SLACK) continue;
                const hits = bandsHit(path, bands, ignore).length;
                if (best && hits * BAND_WEIGHT + length >= best.cost) continue;
                const collisions = collisionsWithPlaced(path, edge.from, edge.to);
                const cost = hits * BAND_WEIGHT + collisions.pairs * CROSSING_WEIGHT +
                    collisions.overlaps * OVERLAP_WEIGHT + length + path.length * 12;
                const candidate = { route, handles, cost, length, path };
                if (better(candidate, best)) best = candidate;
            }
        }
        // A bypass can change port orientation and no longer uses the channel gutter.
        if (best) plan.set(id, { kind: 'step', lane: 0, route: best.route, handles: best.handles });
        commitPlaced(id, edge.from, edge.to, best?.path || points);
    }

    const out = [];
    for (const edge of visibleEdges) {
        const id = flowEdgeId(edge);
        const info = routeInfo.get(id);
        const choice = plan.get(id);
        if (!info || !choice) {
            continue;
        }
        const sides = choice.handles || effectiveSides(edge, sidesFor(edge, edgePos));
        if (choice.kind === 'channel') {
            out.push(channelFlowEdge(edge, {
                bands,
                ...info,
                lane: choice.lane,
                sides,
                summary: isSummaryEdge(edge),
            }));
            continue;
        }
        out.push(stepFlowEdge(edge, {
            sides,
            lane: choice.lane ?? 0,
            route: choice.route,
            sx: choice.sx,
            tx: choice.tx,
            trunkX: choice.trunkX,
            trunkY: choice.trunkY,
            summary: isSummaryEdge(edge),
        }));
    }
    for (const bundle of bundles) {
        out.push(bundleFlowEdge(bundle));
    }
    return out;
}
function flowEdgeId(edge) {
    return edge.id || `edge:${edge.from}->${edge.to}`;
}

function isSummaryEdge(edge) {
    return edge.kind === 'aggregate' || Number(edge.n) > 1;
}

// Keep the search local even when there are hundreds of bands. Try lines beside
// either endpoint and the nearest empty band gaps on each side of the pair.
function* bypassLanes(a, b, corridors) {
    for (const axis of ['x', 'y']) {
        const size = axis === 'x' ? NODE_W : NODE_H;
        const lo = Math.min(a[axis], b[axis]);
        const hi = Math.max(a[axis], b[axis]) + size;
        const lines = axis === 'x' ? corridors.vertical : corridors.horizontal;
        const values = new Set([lo - 24, hi + 24, (lo + hi) / 2, lo + size + 24, hi - size - 24,
            nearestCorridor(lines, lo, -1)?.value, nearestCorridor(lines, hi, 1)?.value]);
        for (const value of values) {
            if (Number.isFinite(value)) yield { kind: 'bypass', axis, value };
        }
    }
}

/** Nearest free corridor strictly beyond `value` in direction `dir` (+1 down/right, -1 up/left). */
function nearestCorridor(lines, value, dir) {
    let best = null;
    for (const line of lines) {
        const delta = line.value - value;
        if (dir > 0 ? delta <= 0 : delta >= 0) {
            continue;
        }
        if (best === null || Math.abs(delta) < Math.abs(best.value - value)) {
            best = line;
        }
    }
    return best;
}

/** A step route may use two lanes at most (±16px); clamp once for both scoring and drawing. */
export const STEP_LANE_LIMIT = 1;

/** Clamp a step lane into the drawable range (single source: scoring and drawing share it). */
export function clampStepLane(lane) {
    const value = Number.isFinite(lane) ? lane : 0;
    return Math.max(-STEP_LANE_LIMIT, Math.min(STEP_LANE_LIMIT, value));
}

/** Lane values a step edge may be scored and drawn at (all clamped, deterministic order). */
export function stepLaneOptions(preferred, pairLane = 0, dense = false) {
    const base = clampStepLane(pairLane !== 0 ? pairLane : preferred);
    const wishlist = dense ? [base] : [base, 0, 1, -1];
    const options = [];
    for (const lane of wishlist) {
        const drawable = clampStepLane(lane);
        if (!options.includes(drawable)) {
            options.push(drawable);
        }
    }
    return options;
}

/** Is the horizontal segment at y clear of every card except ignoreSym? */
function segmentClearOfCardsX(y, x1, x2, cardRects, ignoreSym) {
    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    for (const rect of cardRects) {
        if (rect.sym === ignoreSym) {
            continue;
        }
        if (y < rect.y - 1 || y > rect.y + rect.height + 1) {
            continue;
        }
        if (hi < rect.x - 1 || lo > rect.x + rect.width + 1) {
            continue;
        }
        return false;
    }
    return true;
}

function segmentClearOfCards(x, y1, y2, cardRects, ignoreSym) {
    const lo = Math.min(y1, y2);
    const hi = Math.max(y1, y2);
    for (const rect of cardRects) {
        if (rect.sym === ignoreSym) {
            continue;
        }
        if (x < rect.x - 1 || x > rect.x + rect.width + 1) {
            continue;
        }
        if (hi < rect.y - 1 || lo > rect.y + rect.height + 1) {
            continue;
        }
        return false;
    }
    return true;
}

/** Nearest `count` free corridors beyond `value` in direction `dir` (+1 down/right, -1 up/left). */
function nearbyCorridors(lines, value, dir, count) {
    const beyond = [];
    for (const line of lines) {
        const delta = line.value - value;
        if (dir > 0 ? delta <= 0 : delta >= 0) {
            continue;
        }
        beyond.push(line);
    }
    beyond.sort((a, b) => Math.abs(a.value - value) - Math.abs(b.value - value) || a.value - b.value);
    return beyond.slice(0, count);
}

/**
 * Every free-corridor shape for a NON-adjacent pair: exit the source card up or down into one
 * of the nearest band gaps whose stub misses every card, enter the target the same way, and
 * connect the two horizontal corridors through an outer vertical corridor.
 *
 * Both horizontal lines are gaps in the union of band intervals (band-free at every x) and
 * the vertical line is outside every band, so the only bands a route touches are its own at
 * the two stubs — this is why non-adjacent edges stopped cutting through the bands in
 * between. Several corridors per direction are offered so that a crowded gap can be skipped
 * instead of reusing a lane; buildFlowEdges scores them against the routes already placed and
 * keeps the one that crosses the fewest.
 */
export function chooseAroundCandidates({ from, to, fromPos, toPos, corridors, cardRects }) {
    if (!fromPos || !toPos) {
        return [];
    }
    const hLines = corridors.horizontal;
    const vLines = corridors.vertical;
    if (hLines.length === 0 || vLines.length === 0) {
        return [];
    }
    const candidates = [];
    for (const fromSide of ['b', 't']) {
        const source = handlePoint(fromPos, fromSide);
        for (const h1 of nearbyCorridors(hLines, source.y, fromSide === 'b' ? 1 : -1, 3)) {
            if (!segmentClearOfCards(source.x, source.y, h1.value, cardRects, from)) {
                continue;
            }
            for (const toSide of ['b', 't']) {
                const target = handlePoint(toPos, toSide);
                for (const h2 of nearbyCorridors(hLines, target.y, toSide === 'b' ? 1 : -1, 3)) {
                    if (!segmentClearOfCards(target.x, target.y, h2.value, cardRects, to)) {
                        continue;
                    }
                    for (const xv of vLines) {
                        const cost =
                            Math.abs(source.y - h1.value) +
                            Math.abs(source.x - xv.value) +
                            Math.abs(h1.value - h2.value) +
                            Math.abs(xv.value - target.x) +
                            Math.abs(h2.value - target.y);
                        candidates.push({ cost, fromSide, toSide, h1, h2, xv, sourceY: fromPos.y, targetY: toPos.y });
                    }
                }
            }
        }
    }
    // Cheapest first; duplicates impossible (one entry per corridor triple), but the same
    // geometric shape can come from different corridor objects, so keep the first.
    candidates.sort(
        (a, b) =>
            a.cost - b.cost ||
            (a.fromSide < b.fromSide ? -1 : a.fromSide > b.fromSide ? 1 : 0) ||
            (a.toSide < b.toSide ? -1 : a.toSide > b.toSide ? 1 : 0) ||
            a.xv.value - b.xv.value,
    );
    return candidates;
}
function rectsOverlap(a, b) {
    return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

/**
 * Two bands may be routed through one gutter only when that gutter is really empty.
 * The gutter between stacked bands spans their x extent; between side-by-side bands it spans
 * their y extent. (The old test built a degenerate rect out of `source.maxX/target.minX`,
 * which reported "adjacent" for two stacked bands of different widths and sent long edges
 * straight through the bands in between — the main source of bandHits.)
 * Otherwise the channel line would cut through a third band (= "被强制移过去") and the edge
 * belongs to the around route instead.
 */
function adjacentBands(sourceBand, targetBand, bands) {
    const list = bands || [];
    const source = list.find((band) => band.id === sourceBand);
    const target = list.find((band) => band.id === targetBand);
    if (!source || !target) {
        return false;
    }
    const overlapX = Math.min(source.maxX, target.maxX) - Math.max(source.minX, target.minX);
    const overlapY = Math.min(source.maxY, target.maxY) - Math.max(source.minY, target.minY);
    let corridor = null;
    if (overlapX > 0 && source.maxY <= target.minY) {
        corridor = { minX: Math.min(source.minX, target.minX), maxX: Math.max(source.maxX, target.maxX), minY: source.maxY, maxY: target.minY };
    } else if (overlapX > 0 && target.maxY <= source.minY) {
        corridor = { minX: Math.min(source.minX, target.minX), maxX: Math.max(source.maxX, target.maxX), minY: target.maxY, maxY: source.minY };
    } else if (overlapY > 0 && source.maxX <= target.minX) {
        corridor = { minX: source.maxX, maxX: target.minX, minY: Math.min(source.minY, target.minY), maxY: Math.max(source.maxY, target.maxY) };
    } else if (overlapY > 0 && target.maxX <= source.minX) {
        corridor = { minX: target.maxX, maxX: source.minX, minY: Math.min(source.minY, target.minY), maxY: Math.max(source.maxY, target.maxY) };
    }
    if (!corridor) {
        return false;
    }
    return !list.some(
        (band) => band.id !== sourceBand && band.id !== targetBand && rectsOverlap(band, corridor),
    );
}

function bandSideHandles(sourceBand, targetBand, bands) {
    const from = (bands || []).find((band) => band.id === sourceBand);
    const to = (bands || []).find((band) => band.id === targetBand);
    const rightward = !from || !to || (to.minX + to.maxX) / 2 >= (from.minX + from.maxX) / 2;
    return rightward ? { sourceHandle: 'r', targetHandle: 'l' } : { sourceHandle: 'l', targetHandle: 'r' };
}

/** Cross-band detail edge: routed through the gutter between bands. */
function channelFlowEdge(edge, { bands, sourceBand, targetBand, lane, sides, orientation, summary }) {
    const preset = EDGE_STYLE[edge.kind] || EDGE_STYLE.manual;
    const stroke = normalizeColor(edge.color) || (summary ? EDGE_STYLE.bundle.stroke : preset.stroke);
    // Respect the nearest side pair: a forced r/l made edges look like they were "moved"
    // to another port. The route orientation follows whatever side the edge actually uses.
    const handles = {
        sourceHandle: sides ? sides.from : 'r',
        targetHandle: sides ? sides.to : 'l',
    };
    const marker = { type: MarkerType.ArrowClosed, color: stroke, width: 16, height: 16 };
    return {
        id: flowEdgeId(edge),
        source: edge.from,
        target: edge.to,
        sourceHandle: edge.fromHandle || handles.sourceHandle,
        targetHandle: edge.toHandle || handles.targetHandle,
        type: 'cfChannelEdge',
        className: 'cf-edge cf-edge-' + (summary ? 'bundle' : edge.kind === 'confirmed' ? 'confirmed' : 'manual'),
        interactionWidth: 28,
        style: { stroke, strokeWidth: summary ? 1.6 : preset.width, fill: 'none' },
        markerEnd: marker,
        data: {
            edge,
            bandRects: bands,
            sourceBand,
            targetBand,
            orientation,
            lane,
            summary,
            label: edgeLabel(edge),
            counts: summary && edge.n ? { forward: Number(edge.n) || 1, reverse: 0 } : undefined,
        },
        selectable: !summary,
        deletable: false,
    };
}

/** Block-to-block bundle: double line + `×N` (or `9 ⇄ 8`) badge, never dashed. */
function bundleFlowEdge(bundle) {
    const { pair, primary, reverse } = bundle;
    const header = EDGE_STYLE.bundle;
    const marker = { type: MarkerType.ArrowClosed, color: header.stroke, width: 16, height: 16 };
    return {
        id: `aggregate:${pair}`,
        source: primary.from,
        target: primary.to,
        sourceHandle: 'r',
        targetHandle: 'l',
        type: 'cfBundleEdge',
        className: 'cf-edge cf-edge-bundle',
        interactionWidth: 16,
        style: { stroke: header.stroke, strokeWidth: header.width, fill: 'none' },
        markerEnd: marker,
        markerStart: reverse ? marker : undefined,
        data: {
            summary: true,
            label: reverse ? `${primary.count} ⇄ ${reverse.count}` : `×${primary.count}`,
            counts: { forward: primary.count, reverse: reverse ? reverse.count : 0 },
        },
        selectable: false,
        deletable: false,
    };
}

/** Handle pair for one edge, when both endpoints have coordinates. */
function sidesFor(edge, posMap) {
    if (!posMap || !posMap.has(edge.from) || !posMap.has(edge.to)) {
        return null;
    }
    return portSides(rectOf(posMap.get(edge.from)), rectOf(posMap.get(edge.to)));
}

/**
 * The ports the edge is really drawn from. The emitted edge declares `edge.fromHandle`, and the
 * renderer / label / dot code re-derives the path from that declaration, so the planner has to
 * route from the same port: an edge the reader dragged from another handle must not be planned
 * from the geometric guess and drawn from the declared one.
 */
function effectiveSides(edge, sides) {
    if (!sides) {
        return null;
    }
    return { from: edge.fromHandle || sides.from, to: edge.toHandle || sides.to };
}

/**
 * One model edge -> one custom step edge: same-band Z route, or a non-adjacent pair routed
 * around the bands (`data.route`). Geometry lives in edgeGeometry.routeEdge, which the
 * renderer and the metrics share.
 */
function stepFlowEdge(edge, { sides, lane, summary, route, sx = 0, tx = 0, trunkX, trunkY }) {
    const aggregate = typeof edge.id === 'string' && edge.id.startsWith('agg:');
    const preset = EDGE_STYLE[edge.kind] || EDGE_STYLE.manual;
    const stroke = normalizeColor(edge.color) || (summary ? EDGE_STYLE.bundle.stroke : preset.stroke);
    return {
        id: flowEdgeId(edge),
        source: edge.from,
        target: edge.to,
        sourceHandle: edge.fromHandle || sides?.from || 'r',
        targetHandle: edge.toHandle || sides?.to || 'l',
        type: 'cfStepEdge',
        className: 'cf-edge cf-edge-' + (summary ? 'bundle' : edge.kind === 'confirmed' ? 'confirmed' : 'manual'),
        interactionWidth: 28,
        style: { stroke, strokeWidth: summary ? 1.6 : preset.width, strokeDasharray: preset.dash, fill: 'none' },
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 16, height: 16 },
        data: { edge, label: edgeLabel(edge), lane: clampStepLane(lane), sx, tx, trunkX, trunkY, summary, route },
        selectable: !aggregate && !summary,
        deletable: false,
    };
}
