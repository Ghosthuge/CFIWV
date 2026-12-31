// media/canvas/cluster.js
// Pure (dependency-free) layout + edge-aggregation for every canvas level.
//
// Why this exists: L0 used to lay every attached function out by BFS depth across the
// whole canvas, and draw every call edge. With 38 functions and 48 edges the picture was
// a hairball with no visible structure. This module groups functions by their L1 block
// ("构件"), lays each block out as its own band, and turns cross-block call edges into one
// aggregate line per block pair — so the same data reads as "a few blocks wired together",
// which is the architecture, instead of a web of individual calls.
//
// It is pure JS on purpose: the webview imports it, and tests import it in node.

export const NODE_W = 228;
export const NODE_H = 84;

const COL_GAP = 56;
const ROW_GAP = 72;
const CLUSTER_GAP = 120;
const PAD = 36;
const MAX_ROW_WIDTH = 1780;
const GRID_X = 40;
/** Isolated nodes wrap instead of forming one very tall column. */
const GRID_COLS = 4;

/** Sorted-bands cache keyed by the array identity the host sent. */
const BAND_ORDER_CACHE = new WeakMap();

/** L2 partition titles for the legacy architecture layer each module belongs to. */
export const LAYER_TITLES = { host: '宿主层', feature: '功能层', support: '支撑层' };
/** Legacy architecture layers are always drawn top-down: host, feature, support. */
export const LAYER_ORDER = ['host', 'feature', 'support'];

/**
 * Band order the host sent in `model.bands` (custom `bands:` maps). The host already
 * sorted by `order`, so the layout only needs the id -> index map; `null` means a
 * legacy map, whose order is the LAYER_ORDER constant below.
 */
function bandRankOf(bands) {
    if (!Array.isArray(bands) || bands.length === 0) {
        return null;
    }
    let rank = BAND_ORDER_CACHE.get(bands);
    if (!rank) {
        rank = new Map(bands.map((band, index) => [band.id, index]));
        BAND_ORDER_CACHE.set(bands, rank);
    }
    return rank;
}

/**
 * L2 domain partition of a module node, from the authored `layer: host|feature|support`
 * field (`groups.yaml`, already validated by canvas-check). This is not a new data contract:
 * it only reads a field the model already carries. `null` when the node has no layer.
 */
export function layerBandOf(node) {
    if (!node || node.kind !== 'group' || node.level !== 2 || typeof node.layer !== 'string' || node.layer.length === 0) {
        return null;
    }
    return { id: 'layer:' + node.layer, title: LAYER_TITLES[node.layer] || node.layer };
}

/**
 * The band a node belongs to: the host-sent `band` wins, then the L2 layer partition, then the
 * legacy `ancestors` fallback. Returning the band (not just its id) lets the L2 partition keep
 * one title everywhere the canvas reads it.
 */
export function bandInfoOf(node) {
    if (!node) {
        return null;
    }
    if (node.band && node.band.id) {
        return { id: node.band.id, title: node.band.title || node.band.id };
    }
    const layer = layerBandOf(node);
    if (layer) {
        return layer;
    }
    const ancestors = Array.isArray(node.ancestors) ? node.ancestors : [];
    if (ancestors.length > 0 && ancestors[0] && ancestors[0].id) {
        return { id: ancestors[0].id, title: ancestors[0].title || ancestors[0].id };
    }
    return null;
}

/**
 * Which band a node belongs to. `canvasModel` owns the ancestor order and now sends
 * `band` explicitly; `ancestors` stays as a fallback for older models and tests, so the
 * layout never re-derives a convention it does not own.
 */
export function clusterIdOf(node) {
    const band = bandInfoOf(node);
    return band ? band.id : '__ungrouped';
}

export function clusterTitleOf(node) {
    const band = bandInfoOf(node);
    if (band) {
        return band.title;
    }
    // A group node with no owner is the top level ("全部"), not "未分组".
    return node && node.kind === 'group' ? '全部' : '未分组';
}

/**
 * Band order = the order the nodes arrived in (i.e. the declaration order of groups in
 * groups.yaml), with the ungrouped bucket last. Declaration order is stable across
 * reloads and matches what the user drew; size ordering reshuffled bands on every edit.
 */
function orderClusters(clusters, edges, bandRank) {
    const list = [...clusters.values()];
    const ids = new Set(list.map((cluster) => cluster.id));
    const adjacency = new Map();
    const indegree = new Map(list.map((cluster) => [cluster.id, 0]));
    const seen = new Set();
    for (const edge of edges || []) {
        const from = edge && edge.__fromCluster;
        const to = edge && edge.__toCluster;
        if (!from || !to || from === to || !ids.has(from) || !ids.has(to)) {
            continue;
        }
        const key = `${from}->${to}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        adjacency.set(from, (adjacency.get(from) || []).concat(to));
        indegree.set(to, (indegree.get(to) || 0) + 1);
    }
    // Kahn with declaration order as the stable tie-break; cycles fall back to declaration order.
    const remaining = list.map((cluster) => cluster.id);
    const out = [];
    const ready = remaining.filter((id) => (indegree.get(id) || 0) === 0);
    while (ready.length > 0) {
        ready.sort((a, b) => remaining.indexOf(a) - remaining.indexOf(b));
        const id = ready.shift();
        remaining.splice(remaining.indexOf(id), 1);
        out.push(clusters.get(id));
        for (const next of adjacency.get(id) || []) {
            indegree.set(next, (indegree.get(next) || 1) - 1);
            if (indegree.get(next) === 0) {
                ready.push(next);
            }
        }
    }
    for (const id of remaining) {
        out.push(clusters.get(id));
    }
    // L2 layer partitions read top-down in architecture order (host, feature, support),
    // not in edge-topology order: the user thinks in layers, not in call direction.
    const layerRank = (id) => {
        if (typeof id !== 'string' || !id.startsWith('layer:')) {
            return -1;
        }
        const index = LAYER_ORDER.indexOf(id.slice('layer:'.length));
        return index >= 0 ? index : LAYER_ORDER.length;
    };
    if (out.length > 1 && out.every((cluster) => layerRank(cluster.id) >= 0)) {
        out.sort((a, b) => layerRank(a.id) - layerRank(b.id));
    }
    // Custom bands: the host owns the display order (`model.bands`, already sorted by
    // `order`), so the layout must not re-derive it from edge topology or ids.
    if (bandRank && out.length > 1 && out.every((cluster) => bandRank.has(cluster.id))) {
        out.sort((a, b) => bandRank.get(a.id) - bandRank.get(b.id));
    }
    return out.sort((a, b) => (a.id === '__ungrouped' ? 1 : b.id === '__ungrouped' ? -1 : 0));
}

function gridPoints(nodes) {
    const local = new Map();
    nodes.forEach((node, index) => {
        local.set(node.sym, {
            x: PAD + (index % GRID_COLS) * (NODE_W + COL_GAP),
            y: PAD + Math.floor(index / GRID_COLS) * (NODE_H + ROW_GAP),
        });
    });
    return local;
}

/**
 * BFS depth (column) + row inside a cluster, using only edges internal to it.
 *
 * Cycles are common (A calls B calls A). A naive longest-path relaxation never
 * terminates on them, so depth is assigned exactly once per node: the first BFS from
 * the roots, then one more BFS seeded at every node still unreached (pure cycles).
 */
function layoutCluster(nodes, edges) {
    const local = new Map();
    if (edges.length === 0) {
        const points = gridPoints(nodes);
        const cols = Math.min(nodes.length, GRID_COLS);
        const rows = Math.ceil(nodes.length / GRID_COLS);
        return {
            local: points,
            width: PAD * 2 + cols * NODE_W + Math.max(0, cols - 1) * COL_GAP,
            height: PAD * 2 + rows * NODE_H + Math.max(0, rows - 1) * ROW_GAP,
        };
    }
    const ids = new Set(nodes.map((node) => node.sym));
    const out = new Map(nodes.map((node) => [node.sym, []]));
    const preds = new Map(nodes.map((node) => [node.sym, []]));
    const indegree = new Map(nodes.map((node) => [node.sym, 0]));
    for (const edge of edges) {
        if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) continue;
        out.get(edge.from).push(edge.to);
        preds.get(edge.to).push(edge.from);
        indegree.set(edge.to, (indegree.get(edge.to) || 0) + 1);
    }
    const sorted = nodes.slice().sort((a, b) => ((a.label || a.sym) < (b.label || b.sym) ? -1 : 1));
    const depth = new Map();
    const queue = [];
    let cursor = 0;
    for (const node of sorted) {
        if ((indegree.get(node.sym) || 0) === 0) {
            depth.set(node.sym, 0);
            queue.push(node.sym);
        }
    }
    const drain = () => {
        while (cursor < queue.length) {
            const sym = queue[cursor];
            cursor += 1;
            for (const child of out.get(sym) || []) {
                if (!depth.has(child)) {
                    depth.set(child, depth.get(sym) + 1);
                    queue.push(child);
                }
            }
        }
    };
    drain();
    for (const node of sorted) {
        if (depth.has(node.sym)) continue;
        depth.set(node.sym, 0);
        queue.push(node.sym);
        drain();
    }

    const columns = new Map();
    for (const node of sorted) {
        const column = depth.get(node.sym) || 0;
        if (!columns.has(column)) columns.set(column, []);
        columns.get(column).push(node);
    }
    const columnKeys = [...columns.keys()].sort((a, b) => a - b);
    // Barycentre pass: order each column by the average row of its neighbours in the
    // adjacent column. Without it, nodes are ordered by name and edges cross the band
    // needlessly; two passes are enough for a 10-20 node block.
    for (let pass = 0; pass < 2; pass += 1) {
        const rowOf = new Map();
        for (const key of columnKeys) {
            columns.get(key).forEach((node, row) => rowOf.set(node.sym, row));
        }
        const order = pass % 2 === 0 ? columnKeys.slice(1) : columnKeys.slice(0, -1).reverse();
        for (const key of order) {
            const list = columns.get(key);
            const score = (node) => {
                const ps = (pass % 2 === 0 ? preds.get(node.sym) : out.get(node.sym)) || [];
                const seen = ps.filter((sym) => rowOf.has(sym));
                if (seen.length === 0) return Number.MAX_SAFE_INTEGER;
                return seen.reduce((sum, sym) => sum + rowOf.get(sym), 0) / seen.length;
            };
            list.sort((a, b) => {
                const sa = score(a);
                const sb = score(b);
                if (sa !== sb) return sa - sb;
                return (a.label || a.sym) < (b.label || b.sym) ? -1 : 1;
            });
        }
    }
    let maxRows = 0;
    for (const column of columnKeys) {
        const list = columns.get(column);
        maxRows = Math.max(maxRows, list.length);
        list.forEach((node, row) => {
            local.set(node.sym, {
                x: PAD + column * (NODE_W + COL_GAP),
                y: PAD + row * (NODE_H + ROW_GAP),
            });
        });
    }
    return {
        local,
        width: PAD * 2 + columnKeys.length * NODE_W + Math.max(0, columnKeys.length - 1) * COL_GAP,
        height: PAD * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP,
    };
}

/**
 * Lay out L0 nodes cluster by cluster.
 * Returns `{ positions: Map<sym, {x,y}>, clusters: [{id,title,x,y,width,height,count}] }`.
 */
export function clusterLayout(nodes, edges, options = {}) {
    const list = Array.isArray(nodes) ? nodes : [];
    const stacked = Boolean(options && options.stacked);
    const bandRank = bandRankOf(options && options.bands);
    const positions = new Map();
    const clusters = new Map();
    const nodeById = new Map(list.map((node) => [node.sym, node]));
    for (const node of list) {
        const id = clusterIdOf(node);
        if (!clusters.has(id)) {
            clusters.set(id, { id, title: clusterTitleOf(node), nodes: [] });
        }
        clusters.get(id).nodes.push(node);
    }
    const ordered = orderClusters(
        clusters,
        (Array.isArray(edges) ? edges : []).map((edge) => {
            const from = nodeById.get(edge.from);
            const to = nodeById.get(edge.to);
            return { __fromCluster: from ? clusterIdOf(from) : undefined, __toCluster: to ? clusterIdOf(to) : undefined };
        }),
        bandRank,
    );
    const edgeList = Array.isArray(edges) ? edges : [];
    const boxes = [];
    let cursorX = 0;
    let cursorY = 0;
    let rowHeight = 0;
    for (const cluster of ordered) {
        const internal = edgeList.filter((edge) => {
            const from = nodeById.get(edge.from);
            const to = nodeById.get(edge.to);
            return from && to && clusterIdOf(from) === cluster.id && clusterIdOf(to) === cluster.id;
        });
        const laid = layoutCluster(cluster.nodes, internal);
        if (stacked) {
            // L2 architecture partitions are horizontal rows: host on top, then feature,
            // then support. Row routing (and the band-free corridor logic) assumes rows.
            cursorX = 0;
        }
        let nextX = cursorX;
        if (nextX > 0) {
            nextX = Math.ceil((nextX + laid.width + CLUSTER_GAP) / GRID_X) * GRID_X;
        }
        if (!stacked && cursorX > 0 && nextX - CLUSTER_GAP > MAX_ROW_WIDTH) {
            cursorX = 0;
            cursorY += rowHeight + CLUSTER_GAP;
            rowHeight = 0;
        }
        for (const [sym, point] of laid.local) {
            positions.set(sym, { x: cursorX + point.x, y: cursorY + point.y });
        }
        boxes.push({
            id: cluster.id,
            title: cluster.title,
            x: cursorX,
            y: cursorY,
            width: laid.width,
            height: laid.height,
            count: cluster.nodes.length,
        });
        if (stacked) {
            cursorY += laid.height + CLUSTER_GAP;
        } else {
            // Quantize to a grid so gutters line up across rows (ragged x is what reads as "messy").
            cursorX = Math.ceil((cursorX + laid.width + CLUSTER_GAP) / GRID_X) * GRID_X;
            rowHeight = Math.max(rowHeight, laid.height);
        }
    }
    return { positions, clusters: boxes };
}

/**
 * Split call edges into same-block details and one aggregate per block pair.
 * `options.keepIndividual(edge)` lets hand-drawn / labelled edges escape aggregation:
 * a manual edge with a label is a statement the user made, not a statistic to merge.
 */
export function aggregateEdges(nodes, edges, options = {}) {
    const list = Array.isArray(nodes) ? nodes : [];
    const keepIndividual = typeof options.keepIndividual === 'function' ? options.keepIndividual : null;
    const nodeById = new Map(list.map((node) => [node.sym, node]));
    const intra = [];
    const groups = new Map();
    for (const edge of edges || []) {
        const from = nodeById.get(edge.from);
        const to = nodeById.get(edge.to);
        if (!from || !to) continue;
        const fromCluster = clusterIdOf(from);
        const toCluster = clusterIdOf(to);
        if (fromCluster === toCluster || (keepIndividual && keepIndividual(edge))) {
            intra.push(edge);
            continue;
        }
        const key = `${fromCluster}->${toCluster}`;
        if (!groups.has(key)) {
            groups.set(key, { fromCluster, toCluster, edges: [] });
        }
        groups.get(key).edges.push(edge);
    }
    const aggregates = [];
    for (const group of groups.values()) {
        // A "1 条" summary is not a summary: a single cross-block edge is drawn as the
        // real edge instead, so the dashed line always means "several edges collapsed".
        if (group.edges.length === 1) {
            intra.push(group.edges[0]);
            continue;
        }
        const outCount = new Map();
        const inCount = new Map();
        for (const edge of group.edges) {
            outCount.set(edge.from, (outCount.get(edge.from) || 0) + 1);
            inCount.set(edge.to, (inCount.get(edge.to) || 0) + 1);
        }
        const from = [...outCount.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
        const to = [...inCount.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
        aggregates.push({
            id: `aggregate:${group.fromCluster}->${group.toCluster}`,
            from,
            to,
            count: group.edges.length,
            fromCluster: group.fromCluster,
            toCluster: group.toCluster,
            // Kept so the UI can explain the summary ("汇总自 A → B、C → D").
            members: group.edges,
        });
    }
    aggregates.sort((a, b) => b.count - a.count);
    return { intra, aggregates };
}

/**
 * Undirected N-hop neighbourhood of `seeds` (used by the "聚焦" mode).
 * Cycles are handled by the visited set; unknown seeds and dangling edges are ignored.
 */
export function neighbourhood(edges, seeds, radius = 2) {
    const wanted = new Set((seeds || []).filter((id) => typeof id === 'string' && id.length > 0));
    if (wanted.size === 0 || !(radius >= 0)) {
        return wanted;
    }
    const adjacency = new Map();
    for (const edge of edges || []) {
        if (!edge || !edge.from || !edge.to) continue;
        if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
        if (!adjacency.has(edge.to)) adjacency.set(edge.to, []);
        adjacency.get(edge.from).push(edge.to);
        adjacency.get(edge.to).push(edge.from);
    }
    let frontier = [...wanted];
    for (let hop = 0; hop < radius; hop += 1) {
        const next = [];
        for (const sym of frontier) {
            for (const neighbour of adjacency.get(sym) || []) {
                if (!wanted.has(neighbour)) {
                    wanted.add(neighbour);
                    next.push(neighbour);
                }
            }
        }
        if (next.length === 0) break;
        frontier = next;
    }
    return wanted;
}


/**
 * `A→B` and `B→A` are two bundles on the same pair of blocks; drawing both produces a
 * loop. Merge them into one entry with both counts.
 */
export function mergeBidirectional(aggregates) {
    const merged = new Map();
    for (const agg of aggregates) {
        const key = [agg.fromCluster, agg.toCluster].sort().join('|');
        if (!merged.has(key)) {
            merged.set(key, { pair: key, first: agg, second: null });
        } else {
            merged.get(key).second = agg;
        }
    }
    return [...merged.values()].map(({ pair, first, second }) => {
        const primary = second && second.count > first.count ? second : first;
        const reverse = second ? (primary === first ? second : first) : null;
        return { pair, primary, reverse };
    });
}

/** Weight is the number of relations represented on the current level. */
export function edgeCount(edges) {
    return edges.reduce((sum, edge) => sum + (Number.isFinite(edge.n) ? edge.n : 1), 0);
}

/** Keep the model intact. Each original relation lives either inside a stub or on a
 * visible link. Retain its actual endpoints for scenes, selection and inspection. */
export function foldGraph(nodes, edges, hiddenBands, positions) {
    const hidden = new Set(hiddenBands || []);
    if (hidden.size === 0) {
        return { nodes: Array.isArray(nodes) ? nodes : [], edges: Array.isArray(edges) ? edges : [], stubs: [] };
    }
    const list = Array.isArray(nodes) ? nodes : [];
    const owner = new Map();
    const kept = [];
    const folded = new Map();
    for (const node of list) {
        const band = clusterIdOf(node);
        if (!hidden.has(band)) {
            kept.push(node);
            continue;
        }
        if (!folded.has(band)) {
            folded.set(band, { id: band, title: clusterTitleOf(node), members: [] });
        }
        folded.get(band).members.push(node);
    }
    const stubs = [];
    for (const [band, info] of folded) {
        const points = info.members
            .map((member) => (positions && positions.get(member.sym)) || null)
            .filter(Boolean);
        const x = points.length > 0 ? Math.min(...points.map((point) => point.x)) : 0;
        const y = points.length > 0 ? Math.min(...points.map((point) => point.y)) : 0;
        const stub = {
            sym: 'band:' + band,
            foldedSyms: info.members.map(node => node.sym),
            incoming: [], outgoing: [], internal: [],
            kind: 'group',
            label: info.title,
            baseLabel: info.title,
            band: { id: band, title: info.title },
            memberCount: info.members.length,
            stub: true,
            x,
            y,
        };
        stubs.push(stub);
        for (const sym of stub.foldedSyms) owner.set(sym, stub);
    }
    const outEdges = [];
    for (const edge of Array.isArray(edges) ? edges : []) {
        const source = owner.get(edge.from);
        const target = owner.get(edge.to);
        if (!source && !target) {
            outEdges.push(edge);
        } else if (source === target) {
            source.internal.push(edge);
        } else {
            source?.outgoing.push(edge);
            target?.incoming.push(edge);
            outEdges.push({
                ...edge, folded: true, members: [edge],
                from: source?.sym ?? edge.from, to: target?.sym ?? edge.to,
                fromHandle: source ? undefined : edge.fromHandle,
                toHandle: target ? undefined : edge.toHandle,
            });
        }
    }
    return { nodes: kept, edges: outEdges, stubs };
}
