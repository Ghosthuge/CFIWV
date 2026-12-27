// A view arranges the L2 modules. Membership, relationships and navigation
// always come from the current map, including modules added since the view.
import { bandHits, pathSegments } from './routing.js';

export const pairKey = (from, to) => JSON.stringify([from, to]);

export function architectureIndex(data) {
    const groups = new Map(data.groups.map((g) => ['group:' + g.id, g]));
    const owners = new Map();
    const modules = data.framework.modules.map((m) => ({ ...m, sym: 'group:' + m.id }));
    function visit(ref, root) {
        if (owners.has(ref)) return;
        owners.set(ref, root);
        for (const id of groups.get(ref)?.members || []) visit(id, root);
    }
    for (const { sym } of modules) visit(sym, sym);
    const pairs = new Map(
        data.framework.crossPairs.map(({ from, to, count }) => {
            const a = 'group:' + from,
                b = 'group:' + to;
            const key = pairKey(a, b);
            return [key, { key, from: a, to: b, count, links: [] }];
        }),
    );
    for (const e of data.relations) {
        const pair = pairs.get(pairKey(owners.get(e.from), owners.get(e.to)));
        if (!pair) continue;
        pair.links.push(e);
        if (pair.from === e.from && pair.to === e.to) pair.authored = e;
    }
    return { modules, groups, owners, pairs, bands: data.framework.bands, functions: new Map(data.functions.map((f) => [f.sym, f])) };
}

// A highlighted arrow must be both an explicit step flow and an existing
// cross-module relationship. Same-module steps only highlight the module.
export function stepFocus(index, step) {
    const ids = step.syms.map((sym) => index.owners.get(sym));
    const focus = new Set(ids.filter(Boolean));
    const flows = new Set();
    for (const [from, to] of step.flow || []) {
        const key = pairKey(index.owners.get(from), index.owners.get(to));
        if (index.pairs.has(key)) flows.add(key);
    }
    return { focus, flows, unmapped: ids.filter((id) => !id).length };
}

// Stable row/column placement, independent of selection, scene and graph degree.
// The available width stretches the gaps/card widths, never changes node order.
export function architectureLayout(index, grid, available) {
    const rows = grid ? grid.map((row) => [...row]) : [];
    const placed = new Set(rows.flat());
    const byBand = new Map((index.bands || []).map((b) => [b.id, []]));
    for (const m of index.modules) {
        if (placed.has(m.sym)) continue;
        if (!byBand.has(m.band)) byBand.set(m.band, []);
        byBand.get(m.band).push(m.sym);
    }
    const columns = grid
        ? Math.max(...grid.map((r) => r.length))
        : Math.min(3, Math.max(1, ...[...byBand.values()].map((r) => r.length)));
    for (const list of byBand.values()) {
        for (let i = 0; i < list.length; i += columns) rows.push(list.slice(i, i + columns));
    }
    const narrow = available < 700;
    const gap = narrow ? 54 : 100,
        margin = 36,
        h = 92,
        pitch = 146;
    const w = Math.max(narrow ? 116 : 142, Math.min(324, Math.floor((available - 2 * margin - gap * (columns - 1)) / columns)));
    const width = columns * w + (columns - 1) * gap + 2 * margin;
    const height = rows.length * pitch + 2 * margin - (pitch - h) + 16;
    const boxes = new Map();
    rows.forEach((row, r) =>
        row.forEach((id, c) => {
            const minX = margin + c * (w + gap),
                y = margin + r * pitch;
            const minY = boxes.get(id)?.minY ?? y;
            boxes.set(id, { id, minX, minY, maxX: minX + w, maxY: y + h, col: c });
        }),
    );
    const rects = [...boxes.values()];
    const routes = [];
    const labels = [];
    for (const edge of index.pairs.values()) {
        const a = boxes.get(edge.from),
            b = boxes.get(edge.to);
        if (!a || !b) continue;
        const twoWay = index.pairs.has(pairKey(edge.to, edge.from));
        const offset = twoWay ? (edge.from < edge.to ? -13 : 13) : 0;
        const points = route(a, b, rects, offset);
        const spans = pathSegments(points);
        const [p, q] = spans[Math.floor(spans.length / 2)];
        const x = (p.x + q.x) / 2,
            y = (p.y + q.y) / 2;
        // Prefer an uncluttered wire to a caption that covers a card or another label.
        const label =
            !twoWay &&
            !labels.some((l) => Math.abs(l.x - x) < 88 && Math.abs(l.y - y) < 23) &&
            !bandHits(
                [
                    { x: x - 43, y: y - 11 },
                    { x: x + 43, y: y + 11 },
                ],
                rects,
            )
                ? { x, y }
                : null;
        if (label) labels.push(label);
        routes.push({ edge, points, label });
    }
    return { width, height, boxes, routes, regions: bandRegions(rows, boxes, index.modules) };
}

// Only enclose a band when it fills its rectangle. A boundary must never
// suggest that an intervening module belongs to the wrong subsystem.
function bandRegions(rows, boxes, modules) {
    const members = new Map();
    for (const { band, sym } of modules) {
        if (!band || band === '(none)') continue;
        if (!members.has(band)) members.set(band, new Set());
        members.get(band).add(sym);
    }
    const regions = [];
    for (const [band, refs] of members) {
        if (refs.size < 2) continue;
        const cards = [...refs].map((ref) => boxes.get(ref));
        const left = Math.min(...cards.map((c) => c.minX));
        const top = Math.min(...cards.map((c) => c.minY));
        const right = Math.max(...cards.map((c) => c.maxX));
        const bottom = Math.max(...cards.map((c) => c.maxY));
        const first = Math.min(...cards.map((c) => c.col)),
            last = Math.max(...cards.map((c) => c.col));
        const inside = rows.filter((row) => row.some((ref) => refs.has(ref)));
        if (
            rows.indexOf(inside.at(-1)) - rows.indexOf(inside[0]) + 1 !== inside.length ||
            inside.some((row) => row.length <= last || row.slice(first, last + 1).some((ref) => !refs.has(ref)))
        )
            continue;
        regions.push({ band, left: left - 10, top: top - 10, width: right - left + 20, height: bottom - top + 20 });
    }
    return regions;
}

function route(a, b, rects, offset) {
    const dx = Math.sign(b.col - a.col);
    const x1 = (a.minX + a.maxX) / 2 + offset,
        x2 = (b.minX + b.maxX) / 2 + offset;
    const lo = Math.max(a.minY, b.minY),
        hi = Math.min(a.maxY, b.maxY);
    if (lo < hi) {
        const y = (lo + hi) / 2 + offset;
        if (Math.abs(a.col - b.col) === 1) {
            return [
                { x: dx > 0 ? a.maxX : a.minX, y },
                { x: dx > 0 ? b.minX : b.maxX, y },
            ];
        }
        for (const side of ['maxY', 'minY']) {
            const track = (side === 'maxY' ? Math.max(a.maxY, b.maxY) + 23 : Math.min(a.minY, b.minY) - 22) + offset;
            const path = [
                { x: x1, y: a[side] },
                { x: x1, y: track },
                { x: x2, y: track },
                { x: x2, y: b[side] },
            ];
            if (!bandHits(path, rects, [a.id, b.id])) return path;
        }
    } else {
        const down = b.minY > a.maxY;
        const y1 = down ? a.maxY : a.minY,
            y2 = down ? b.minY : b.maxY;
        if (!dx && Math.abs(y2 - y1) < 100)
            return [
                { x: x1, y: y1 },
                { x: x2, y: y2 },
            ];
        if (dx && Math.abs(y2 - y1) < 100) {
            const y = (y1 + y2) / 2 + offset;
            const left = x1 + dx * 38,
                right = x2 - dx * 38;
            const path = [
                { x: left, y: y1 },
                { x: left, y },
                { x: right, y },
                { x: right, y: y2 },
            ];
            if (!bandHits(path, rects, [a.id, b.id])) return path;
        }
    }
    // Vertical gutters are always clear, even with multi-row modules.
    const source = dx < 0 ? a.minX : a.maxX,
        target = dx > 0 ? b.minX : b.maxX;
    const sx = source + (dx < 0 ? -20 : 20) + offset,
        tx = target + (dx > 0 ? -20 : 20) + offset;
    const y1 = (a.minY + a.maxY) / 2 + offset,
        y2 = (b.minY + b.maxY) / 2 + offset;
    const path = [
        { x: source, y: y1 },
        { x: sx, y: y1 },
    ];
    if (sx !== tx) path.push({ x: sx, y: 18 + offset }, { x: tx, y: 18 + offset });
    return [...path, { x: tx, y: y2 }, { x: target, y: y2 }];
}
