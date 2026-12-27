// test/core/canvas-routing.test.js
// Cross-band edges are routed through band gutters by pure functions, so the geometry can
// be asserted without a browser: no NaN, no loops around the canvas, deterministic lanes.
const assert = require('assert');
const path = require('path');

const routing = require(path.join(__dirname, '..', '..', 'media', 'canvas', 'routing.js'));
const { bandRectsOf, assignLanes, routeCrossBand, pathFromPoints, bandHits, ROUTE_DEFAULTS, freeCorridors, nextCorridorOffset, routeAround, clampMagnitude } = routing;

function node(sym, band) {
    return { sym, label: sym, ancestors: band ? [{ level: 1, id: band, title: band }] : [] };
}
const positions = new Map([
    ['a:n:a', { x: 0, y: 0 }],
    ['a:n:b', { x: 0, y: 200 }],
    ['b:n:c', { x: 600, y: 0 }],
    ['b:n:d', { x: 600, y: 200 }],
    ['c:n:e', { x: 0, y: 500 }],
]);

// --- band rects come from live positions, per band ---
{
    const bands = bandRectsOf([node('a:n:a', 'g1'), node('a:n:b', 'g1'), node('b:n:c', 'g2')], positions);
    assert.strictEqual(bands.length, 2);
    const g1 = bands.find((band) => band.id === 'g1');
    assert.strictEqual(g1.minX, 0);
    assert.strictEqual(g1.maxY, 200 + 84);
    console.log('ok - band rects aggregate node positions');
}

// --- lanes are deterministic, centred and separated ---
{
    const items = [
        { id: 'e1', sourceBand: 'g1', targetBand: 'g2', fromY: 200, toY: 10 },
        { id: 'e2', sourceBand: 'g1', targetBand: 'g2', fromY: 10, toY: 20 },
        { id: 'e3', sourceBand: 'g1', targetBand: 'g2', fromY: 100, toY: 30 },
    ];
    const lanes = assignLanes(items);
    // sorted by fromY: e2 (10) → -1, e3 (100) → 0, e1 (200) → 1
    assert.strictEqual(lanes.get('e2').lane, -1);
    assert.strictEqual(lanes.get('e3').lane, 0);
    assert.strictEqual(lanes.get('e1').lane, 1);
    const again = assignLanes(items.slice().reverse());
    for (const [id, lane] of lanes.entries()) {
        assert.strictEqual(again.get(id).lane, lane.lane, `${id} lane is input-order independent`);
    }
    // reverse-direction edges share the same channel (undirected lane key)
    const both = assignLanes([
        { id: 'fwd', sourceBand: 'g1', targetBand: 'g2', fromY: 10, toY: 20 },
        { id: 'rev', sourceBand: 'g2', targetBand: 'g1', fromY: 30, toY: 40 },
    ]);
    assert.notStrictEqual(both.get('fwd').lane, both.get('rev').lane, 'opposite directions get different lanes');
    console.log('ok - lanes are deterministic');
}

// --- side-by-side bands: one vertical channel between them ---
{
    const bands = bandRectsOf([node('a:n:a', 'g1'), node('b:n:c', 'g2')], positions);
    const route = routeCrossBand({
        source: { x: 228, y: 42 },
        target: { x: 600, y: 42 },
        sourceBand: 'g1',
        targetBand: 'g2',
        bands,
    });
    const xs = route.points.map((point) => point.x);
    assert.ok(xs.includes(route.label.x), 'label sits on the channel');
    assert.ok(route.points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
    assert.ok(route.points[1].x > 228 && route.points[1].x < 600, 'channel is between the bands');
    assert.strictEqual(bandHits(route.points, bands, ['g1', 'g2']), 0);
    console.log('ok - side-by-side bands get a channel route');
}

// --- stacked bands: route through the horizontal gutter, not around the canvas ---
{
    const bands = bandRectsOf([node('a:n:a', 'g1'), node('c:n:e', 'g3')], positions);
    const route = routeCrossBand({
        source: { x: 114, y: 42 },
        target: { x: 114, y: 542 },
        sourceBand: 'g1',
        targetBand: 'g3',
        bands,
    });
    const ys = route.points.map((point) => point.y);
    assert.ok(Math.min(...ys) >= 0, 'route does not loop above the canvas');
    // points[0] port → points[1] elbow → points[2] row gutter
    assert.ok(route.points[2].y > 84 && route.points[2].y < 500, 'row gutter is between the rows');
    console.log('ok - stacked bands route through the row gutter');
}

// --- rounded path is a real SVG path with no NaN ---
{
    const d = pathFromPoints([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 8);
    assert.ok(d.startsWith('M '));
    assert.ok(d.includes('Q '));
    assert.ok(!/NaN/.test(d));
    console.log('ok - rounded orthogonal path is well formed');

// --- P1-B: lanes are wider and clamped to the gutter ---
{
    assert.strictEqual(ROUTE_DEFAULTS.laneStep, 18, 'parallel lanes are 18px apart');
    const bands = bandRectsOf([node('a:n:a', 'g1'), node('c:n:e', 'g3')], positions);
    const route = routeCrossBand({
        source: { x: 114, y: 42 },
        target: { x: 114, y: 542 },
        sourceBand: 'g1',
        targetBand: 'g3',
        bands,
        lane: 12,
    });
    // points[2] is the gutter row (the ports themselves sit on the cards, outside the gutter)
    assert.ok(route.points[2].y > 84 && route.points[2].y < 500, 'a crowded gutter keeps its lanes inside the gutter');
    assert.strictEqual(bandHits(route.points, bands, ['g1', 'g3']), 0, 'no lane is pushed into a band');
}

// --- P1-B: free corridors are the gaps of the band union plus one outer line each side ---
{
    const bands = [
        { id: 'a', minX: 0, minY: 0, maxX: 100, maxY: 100 },
        { id: 'b', minX: 0, minY: 300, maxX: 100, maxY: 400 },
    ];
    const corridors = freeCorridors(bands, { margin: 30, padding: 10 });
    assert.strictEqual(corridors.horizontal.length, 3, 'top outer, one gap, bottom outer');
    assert.strictEqual(corridors.horizontal[0].outer, true);
    assert.strictEqual(corridors.horizontal[0].value, -30);
    assert.strictEqual(corridors.horizontal[1].value, 200);
    assert.deepStrictEqual([corridors.horizontal[1].lo, corridors.horizontal[1].hi], [110, 290], 'a lane may slide inside the gap');
    assert.ok(corridors.vertical.every((line) => line.outer), 'no vertical gap inside the band x range');
}

// --- P1-B: routeAround is orthogonal and follows the chosen corridors ---
{
    const points = routeAround({ source: { x: 10, y: 0 }, target: { x: 50, y: 300 }, h1: -30, h2: 200, xv: 400 });
    assert.deepStrictEqual(points[0], { x: 10, y: 0 });
    assert.deepStrictEqual(points[points.length - 1], { x: 50, y: 300 });
    for (let i = 1; i < points.length; i += 1) {
        assert.ok(
            Math.abs(points[i - 1].x - points[i].x) < 1e-9 || Math.abs(points[i - 1].y - points[i].y) < 1e-9,
            'every segment is axis-aligned',
        );
    }
    assert.ok(points.some((point) => point.x === 400 && point.y === -30), 'the route uses the vertical corridor');
    assert.strictEqual(clampMagnitude(500, 40), 40);
    assert.strictEqual(clampMagnitude(-500, 40), -40);
    assert.strictEqual(clampMagnitude(5, 0), 0);
}

// --- P1-B: lanes are shared per corridor, not per band pair ---
{
    const lanes = assignLanes([
        { id: 'a', group: 'gutter:h:200', fromY: 0, toY: 0 },
        { id: 'b', group: 'gutter:h:200', fromY: 10, toY: 10 },
        { id: 'c', group: 'gutter:h:900', fromY: 20, toY: 20 },
    ]);
    assert.notStrictEqual(lanes.get('a').lane, lanes.get('b').lane, 'two edges in one gutter get different lanes');
    assert.strictEqual(lanes.get('c').lane, 0, 'a different gutter starts at its centre lane');
    console.log('ok - P1-B lane and corridor rules');

// --- P1-B review MF1: corridor lines are allocated without ever reusing a line ---
{
    const corridor = { value: 100, lo: -Infinity, hi: Infinity, outer: true };
    assert.deepStrictEqual(nextCorridorOffset(corridor, new Set()), { lane: 0, value: 100, key: 100 });
    // the outer corridor keeps growing past ±3 instead of falling back to 0
    const used = new Set([100, 118, 82, 136, 64, 154, 46]);
    const next = nextCorridorOffset(corridor, used);
    assert.strictEqual(used.has(next.key), false, 'never reuses an occupied line');
    assert.ok(Math.abs(next.lane) >= 4, `small lane set would have given up; got lane ${next.lane}`);
    // a bounded gap clamps, and a lane that clamps onto an occupied line is skipped
    const bounded = { value: 200, lo: 0, hi: 200, outer: false };
    const clamped = nextCorridorOffset(bounded, new Set([200]));
    assert.strictEqual(clamped.value, 182);
    // a corridor that cannot offer a fresh line says so instead of returning 0 again
    const exhausted = { value: 100, lo: 100, hi: 100, outer: false };
    assert.strictEqual(nextCorridorOffset(exhausted, new Set([100])), null);
    // bias picks the route's own side of the gap: after the centre line a downward exit keeps
    // stepping up, an upward exit keeps stepping down.
    const lowFirst = nextCorridorOffset(corridor, new Set(), { bias: 'low' });
    const lowSecond = nextCorridorOffset(corridor, new Set([lowFirst.key]), { bias: 'low' });
    assert.ok(lowSecond.value < lowFirst.value, 'bias low moves towards the top of the gap');
    const highFirst = nextCorridorOffset(corridor, new Set(), { bias: 'high' });
    const highSecond = nextCorridorOffset(corridor, new Set([highFirst.key]), { bias: 'high' });
    assert.ok(highSecond.value > highFirst.value, 'bias high moves towards the bottom of the gap');
    console.log('ok - corridor lines are never reused (outer lanes keep expanding)');
}

// --- P1-B review SF1: narrow band gaps (< 2*padding) still get a corridor ---
{
    const bands = [
        { id: 'a', minX: 0, minY: 0, maxX: 100, maxY: 100 },
        { id: 'b', minX: 0, minY: 115, maxX: 100, maxY: 200 },
    ];
    const corridors = freeCorridors(bands, { margin: 30, padding: 10 });
    const gap = corridors.horizontal.find((line) => line.value > 100 && line.value < 115);
    assert.ok(gap, 'the 15px gap still produces a corridor line');
    assert.ok(gap.value > 100 && gap.value < 115, 'the line sits inside the narrow gap');
    assert.ok(gap.lo >= 100 && gap.hi <= 115, 'its lanes stay inside the gap');
}
}
}
