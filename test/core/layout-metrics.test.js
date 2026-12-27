// test/core/layout-metrics.test.js
// "布线太乱" is three measurable defects, not a taste: edges crossing, labels printed on top
// of each other, and an edge cutting through a band it does not belong to.
//
// ① The counting rules are asserted on small, hand-checkable fixtures — including a real X,
//    a fan-out out of one card, a shared-endpoint crossing FAR from the card (the M4 case),
//    a label overlap and a band-piercing route — so the numbers cannot silently become
//    "always 0" or count fans of the same node as crossings.
// ② The plugin's own graph (L0 38 functions / L1 12 blocks / L2 5 modules) is pinned in
//    test/fixtures/canvas-layout-baseline.json:
//      expected.auto       fullLayout() baseline = the acceptance baseline (checkout-independent)
//      expected.reference  frozen 4ab6435 coordinates = a reproducible reference frame
//      oracle              hand-checked pairs that must stay counted (or stay uncounted)
//    so a routing change must update the snapshot explicitly — exactly the review gate.
// ③ The geometry contract: handle anchors, orthogonal step routes, and the measured path
//    being the renderer's geometry (the DOM proof lives in scripts/canvas-geometry-check.mjs).
// ④ scripts/canvas-metrics.cjs must stay usable: --help, --json, --saved, strict args, exit codes.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const canvasDir = path.join(REPO, 'media', 'canvas');
const metrics = require(path.join(canvasDir, 'layoutMetrics.js'));
const geometry = require(path.join(canvasDir, 'edgeGeometry.js'));
const { NODE_H, NODE_W, buildFlowEdges, clampStepLane, fullLayout, stepLaneOptions } = require(path.join(canvasDir, 'model.js'));
const { measureFrame } = require(path.join(canvasDir, 'frameMetrics.js'));
const { buildLabelLayout, pathPointsForEdge } = require(path.join(canvasDir, 'labelLayout.js'));
const { bandHits, bandRectsOf, pathFromPoints, pathSegments } = require(path.join(canvasDir, 'routing.js'));
const { clusterTitleOf } = require(path.join(canvasDir, 'cluster.js'));
const FIXTURE = path.join(REPO, 'test', 'fixtures', 'canvas-layout-baseline.json');
const CLI = path.join(REPO, 'scripts', 'canvas-metrics.cjs');
// The layout baseline is frozen: it measures the old 5-module map kept under fixtures,
// not the repo's evolving .cfiwv/groups.yaml (otherwise every architecture-map edit
// forces a routing-baseline regeneration and invalidates the oracle pairs).
const LAYOUT_MAP = path.join(REPO, 'test', 'fixtures', 'layout-map');

const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

// ---------------------------------------------------------------- counting rules

// segment collisions: what counts, what does not
{
    const horizontal = [{ x: 0, y: 50 }, { x: 100, y: 50 }];
    const vertical = [{ x: 50, y: 0 }, { x: 50, y: 100 }];
    assert.strictEqual(metrics.segmentCollision(horizontal[0], horizontal[1], vertical[0], vertical[1]).kind, 'proper', 'a real X is a proper crossing');
    assert.strictEqual(metrics.segmentsMeet({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 10 }), false, 'a shared corner is not a collision');
    assert.strictEqual(metrics.segmentsMeet({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }), false, 'a shared endpoint is not a collision');
    assert.strictEqual(metrics.segmentsMeet({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 10 }, { x: 100, y: 10 }), false, 'parallel lines never collide');
    const overlap = metrics.segmentCollision({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 20, y: 0 }, { x: 80, y: 0 });
    assert.strictEqual(overlap.kind, 'overlap', 'a collinear overlap is a collision (two lines printed on each other)');
    assert.deepStrictEqual([overlap.x, overlap.y], [50, 0], 'an overlap reports its midpoint');
    assert.strictEqual(metrics.segmentCollision({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }).kind, 't', 'a T-junction is a collision');
    console.log('ok - segment collisions are classified');
}

// countEdgeCrossings on a hand-checkable graph
{
    const xEdges = [
        { id: 'h', source: 'a', target: 'b' },
        { id: 'v', source: 'c', target: 'd' },
    ];
    const xPaths = new Map([
        ['h', [{ x: 0, y: 50 }, { x: 100, y: 50 }]],
        ['v', [{ x: 50, y: 0 }, { x: 50, y: 100 }]],
    ]);
    assert.deepStrictEqual(metrics.edgeCrossingPairs(xEdges, xPaths), [['h', 'v']]);
    assert.strictEqual(metrics.countEdgeCrossings(xEdges, xPaths), 1);
    // accepting a plain object keeps callers simple
    assert.strictEqual(metrics.countEdgeCrossings(xEdges, { h: xPaths.get('h'), v: xPaths.get('v') }), 1);

    // a pair that crosses twice still counts once
    const twice = new Map([
        ['zig', [{ x: 0, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 90 }, { x: 0, y: 90 }]],
        ['line', [{ x: 50, y: 0 }, { x: 50, y: 100 }]],
    ]);
    assert.strictEqual(metrics.countEdgeCrossings([
        { id: 'zig', source: 'p', target: 'q' },
        { id: 'line', source: 'r', target: 's' },
    ], twice), 1);
    console.log('ok - edge crossings count unordered pairs, once per pair');
}

// Shared endpoints: fan-out is not a crossing, but a crossing away from the card is (M4)
{
    const card = { x: 0, y: 0, width: 228, height: 84 };
    const nodeRects = new Map([['src', card], ['a', { x: 400, y: 0, width: 228, height: 84 }], ['b', { x: 600, y: 0, width: 228, height: 84 }]]);
    // Both edges leave src's right port (235,42): the shared stub must not be charged...
    const fan = [
        { id: 'fan1', source: 'src', target: 'a' },
        { id: 'fan2', source: 'src', target: 'b' },
    ];
    const fanPaths = new Map([
        ['fan1', [{ x: 235, y: 42 }, { x: 255, y: 42 }, { x: 255, y: 200 }, { x: 500, y: 200 }]],
        ['fan2', [{ x: 235, y: 42 }, { x: 255, y: 42 }, { x: 255, y: 400 }, { x: 500, y: 400 }]],
    ]);
    assert.strictEqual(metrics.countEdgeCrossings(fan, fanPaths, { nodeRects }), 0, 'a fan-out out of one card is not a crossing');
    // ...but two edges of the same card crossing 400px away are a real crossing.
    const crossing = new Map([
        ['fan1', [{ x: 235, y: 42 }, { x: 400, y: 42 }, { x: 400, y: 300 }, { x: 500, y: 300 }]],
        ['fan2', [{ x: 235, y: 42 }, { x: 600, y: 42 }, { x: 600, y: 150 }, { x: 300, y: 150 }]],
    ]);
    assert.strictEqual(metrics.countEdgeCrossings(fan, crossing, { nodeRects }), 1, 'a shared endpoint must not hide a crossing far from the card');
    // Without card geometry the shared polyline anchors are guarded instead (same rule).
    assert.strictEqual(metrics.countEdgeCrossings(fan, crossing), 1, 'the shared-endpoint rule also works without node rects');
    // Same-line overlap of two edges out of one port stays fan-out, even beyond the card;
    // a fan line that branches off the shared run is a T, not an X.
    const alongLine = new Map([
        ['fan1', [{ x: 235, y: 42 }, { x: 700, y: 42 }, { x: 700, y: 200 }]],
        ['fan2', [{ x: 235, y: 42 }, { x: 500, y: 42 }, { x: 500, y: 300 }]],
    ]);
    assert.strictEqual(metrics.countEdgeCrossings(fan, alongLine, { nodeRects }), 0, 'a branch off the shared run is not a crossing');
    const pureOverlap = new Map([
        ['fan1', [{ x: 235, y: 42 }, { x: 700, y: 42 }, { x: 700, y: 200 }]],
        ['fan2', [{ x: 235, y: 42 }, { x: 700, y: 42 }, { x: 700, y: 300 }]],
    ]);
    assert.strictEqual(metrics.countEdgeCrossings(fan, pureOverlap, { nodeRects }), 0, 'a shared-port same-line run is overlap, not a crossing');
    console.log('ok - shared-endpoint pairs are judged away from the shared card');
}

// countLabelOverlaps: positive-area overlap only
{
    const box = (id, x, y, width = 100, height = 20) => ({ id, x, y, width, height });
    assert.strictEqual(metrics.countLabelOverlaps([box('a', 0, 0), box('b', 50, 10)]), 1);
    assert.strictEqual(metrics.countLabelOverlaps([box('a', 0, 0), box('b', 100, 0)]), 0, 'labels that only touch are fine');
    assert.strictEqual(metrics.countLabelOverlaps([box('a', 0, 0), box('b', 50, 10), box('c', 25, 5)]), 3, 'three stacked labels = three pairs');
    assert.strictEqual(metrics.countLabelOverlaps([]), 0);
    assert.strictEqual(metrics.countLabelOverlaps([box('a', 0, 0), { id: 'bad', x: 5, y: 5, width: 0, height: 0 }]), 0, 'zero-size boxes are not labels');
    console.log('ok - label overlaps need a positive overlap area');
}

// countBandHits: one charge per (edge, band), own bands exempt
{
    const bands = [
        { id: 'left', minX: 0, minY: 0, maxX: 100, maxY: 100 },
        { id: 'right', minX: 200, minY: 0, maxX: 300, maxY: 100 },
    ];
    const through = new Map([
        ['e1', [{ x: -50, y: 50 }, { x: 400, y: 50 }]],
    ]);
    assert.strictEqual(metrics.countBandHits(through, bands), 2, 'one segment through two bands = 2 (edge, band) pairs');
    assert.deepStrictEqual(metrics.bandHitPairs(through, bands), [['e1', 'left'], ['e1', 'right']]);
    assert.strictEqual(metrics.countBandHits(through, bands, new Map([['e1', ['left', 'right']]])), 0, 'an edge is never charged for its own bands');
    assert.strictEqual(metrics.countBandHits(through, bands, () => ['right']), 1, 'ignore can be a function');
    assert.strictEqual(metrics.countBandHits(through, bands, ['left', 'right']), 0, 'ignore can be an array');
    // the same band hit by three segments of one polyline is still one (edge, band) pair
    const inside = new Map([
        ['e2', [{ x: -10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 90 }, { x: -10, y: 90 }]],
    ]);
    assert.strictEqual(metrics.countBandHits(inside, bands), 1, 'a band is charged once per edge, not once per segment');
    console.log('ok - band hits count unique (edge, band) pairs, own bands excluded');
}

// summariseLayout is the exact object the CLI prints and the fixture pins
{
    const summary = metrics.summariseLayout({
        edges: [{ id: 'e1', source: 'a', target: 'b' }],
        paths: new Map([['e1', [{ x: 0, y: 0 }, { x: 10, y: 10 }]]]),
        labels: [{ id: 'l', x: 0, y: 0, width: 10, height: 10 }],
        bands: [{ id: 'g', minX: 100, minY: 100, maxX: 200, maxY: 200 }],
    });
    assert.deepStrictEqual(summary, { edges: 1, drawnPaths: 1, labels: 1, crossings: 0, labelOverlaps: 0, bandHits: 0 });
    console.log('ok - summariseLayout returns the documented shape');
}

// the crossing budget refuses an unreadable frame instead of freezing the editor
{
    const many = Array.from({ length: 401 }, (_, index) => ({ id: 'e' + index, source: 'n' + index, target: 'n' + (index + 1) }));
    const paths = new Map(many.map((edge) => [edge.id, [{ x: 0, y: 0 }, { x: 1, y: 1 }]]));
    assert.throws(() => metrics.countEdgeCrossings(many, paths), /exceed the 400-edge crossing budget/);
    // 400 edges are allowed; parallel paths so the count is a real 0.
    const parallel = new Map(many.map((edge, index) => [edge.id, [{ x: 0, y: index }, { x: 1, y: index }]]));
    assert.strictEqual(metrics.countEdgeCrossings(many.slice(0, 400), parallel), 0);
    console.log('ok - the O(E^2) crossing metric has a documented edge budget');
}

// the metric module is pure data: no React, no DOM, no I/O
{
    const source = fs.readFileSync(path.join(canvasDir, 'layoutMetrics.js'), 'utf8');
    for (const forbidden of ['react', 'document', 'window', 'require(']) {
        assert.ok(!source.includes(forbidden), `layoutMetrics.js must stay React/DOM/I-O free (found ${forbidden})`);
    }
    console.log('ok - layoutMetrics.js is a pure module');
}

// --------------------------------------------------- geometry: one source for draw + measure

// Handle anchors are the ones React Flow measures from the real DOM (pinned by the headless
// geometry check): right/bottom +7px outside the card, left -4, top -7.
{
    assert.deepStrictEqual(geometry.handlePoint({ x: 0, y: 0 }, 'r'), { x: 235, y: 42 });
    assert.deepStrictEqual(geometry.handlePoint({ x: 0, y: 0 }, 'l'), { x: -4, y: 42 });
    assert.deepStrictEqual(geometry.handlePoint({ x: 0, y: 0 }, 't'), { x: 115.5, y: -7 });
    assert.deepStrictEqual(geometry.handlePoint({ x: 0, y: 0 }, 'b'), { x: 115.5, y: 91 });
    assert.deepStrictEqual(geometry.handlePoint({ x: 100, y: 50 }, 'r'), { x: 335, y: 92 });
    console.log('ok - handle anchors match the React Flow DOM anchors');
}

// Step routes are orthogonal, start/end exactly at the ports, and reverse pairs get lanes.
{
    const source = geometry.handlePoint({ x: 0, y: 0 }, 'r');
    const target = geometry.handlePoint({ x: 600, y: 200 }, 'l');
    const points = geometry.routeStep({ source, target, sourceHandle: 'r', targetHandle: 'l' });
    assert.deepStrictEqual(points[0], source);
    assert.deepStrictEqual(points[points.length - 1], target);
    for (let i = 1; i < points.length; i += 1) {
        const a = points[i - 1];
        const b = points[i];
        assert.ok(Math.abs(a.x - b.x) < 1e-9 || Math.abs(a.y - b.y) < 1e-9, `segment ${i} must be axis-aligned`);
    }
    const d = pathFromPoints(points);
    assert.ok(d.startsWith('M ') && !/NaN/.test(d));
    const vertical = geometry.routeStep({
        source: geometry.handlePoint({ x: 0, y: 0 }, 'b'),
        target: geometry.handlePoint({ x: 0, y: 400 }, 't'),
        sourceHandle: 'b',
        targetHandle: 't',
    });
    assert.deepStrictEqual(vertical, [geometry.handlePoint({ x: 0, y: 0 }, 'b'), geometry.handlePoint({ x: 0, y: 400 }, 't')], 'a straight vertical stays two points');
    // A->B and B->A: opposite lanes, so the two long middle verticals are 2*STEP_LANE apart.
    const aToB = geometry.routeStep({ source, target, sourceHandle: 'r', targetHandle: 'l', lane: 1 });
    const bToA = geometry.routeStep({ source: target, target: source, sourceHandle: 'l', targetHandle: 'r', lane: -1 });
    const longestVerticalX = (points) => {
        let laneX = null;
        let length = 0;
        for (let i = 1; i < points.length; i += 1) {
            if (Math.abs(points[i - 1].x - points[i].x) > 1e-9) continue;
            const run = Math.abs(points[i - 1].y - points[i].y);
            if (run > length) {
                length = run;
                laneX = points[i].x;
            }
        }
        return laneX;
    };
    assert.strictEqual(Math.abs(longestVerticalX(aToB) - longestVerticalX(bToA)), 2 * geometry.STEP_LANE, 'reverse pairs are separated by two lanes');
    console.log('ok - step routes are orthogonal and lane-separated');
}

// ------------------------------------------------- the plugin's own graph, pinned

function modelOf(entry) {
    return { level: entry.level, nodes: entry.nodes, edges: entry.edges };
}

function framesFor(entry) {
    const model = modelOf(entry);
    const referencePositions = new Map();
    for (const [sym, point] of Object.entries(entry.positions)) {
        referencePositions.set(sym, { x: point[0], y: point[1] });
    }
    return {
        model,
        reference: measureFrame({ model, positions: referencePositions }),
        auto: measureFrame({ model, positions: fullLayout(model) }),
    };
}

assert.strictEqual(fixture.schema, 'cfiwv-canvas-layout-baseline/2');
assert.strictEqual(fixture.levels.length, 3, 'the baseline covers L0, L1 and L2');
const frames = new Map();
{
    let measuredEdges = 0;
    for (const entry of fixture.levels) {
        const frame = framesFor(entry);
        frames.set(entry.level, frame);
        assert.deepStrictEqual(frame.auto.summary, entry.expected.auto, `L${entry.level} auto-layout metrics must match the recorded baseline`);
        assert.deepStrictEqual(frame.reference.summary, entry.expected.reference, `L${entry.level} reference-frame metrics must match the recorded snapshot`);
        // Deterministic by contract: same input -> same numbers.
        assert.deepStrictEqual(framesFor(entry).auto.summary, frame.auto.summary, `L${entry.level} measurement is deterministic`);
        measuredEdges += frame.auto.summary.edges;
        // The pinned frame records both the remaining crossings and the P1-B routing result:
        // no edge cuts through an unrelated band on the deterministic auto layout any more.
        if (entry.level < 2) {
            assert.ok(frame.auto.summary.crossings > 0, `L${entry.level} baseline must record real crossings`);
        }
        assert.strictEqual(frame.auto.summary.bandHits, 0, `L${entry.level} auto layout must have no unrelated band hits`);
        if (entry.level === 0) {
            assert.ok(frame.reference.summary.bandHits > 0, 'the reference frame still records band hits (the metric must be able to see them)');
        }
    }
    assert.strictEqual(measuredEdges, 44 + 18 + 6, 'every drawn edge of the real graph is measured');
    // C: L2 is partitioned by the authored architecture layer (groups.yaml layer):
    // host / feature / support, drawn top-down and never crossed by an unrelated edge.
    const l2Bands = frames.get(2).auto.bands;
    assert.strictEqual(l2Bands.length, 3, 'L2 has the three architecture partitions');
    assert.deepStrictEqual(
        l2Bands.map((band) => band.id),
        ['layer:host', 'layer:feature', 'layer:support'],
        'L2 partitions are the architecture layers, in host/feature/support order',
    );
    const l2Model = fixture.levels.find((entry) => entry.level === 2);
    const l2Titles = [...new Set(l2Model.nodes.map((node) => clusterTitleOf(node)))];
    assert.deepStrictEqual(l2Titles, ['宿主层', '功能层', '支撑层'], 'the partitions carry their architecture titles');
    assert.strictEqual(frames.get(2).auto.summary.bandHits, 0, 'L2 layer partitions never get an unrelated band hit');
    assert.strictEqual(frames.get(2).reference.summary.bandHits, 0, 'L2 reference frame is band-clean too');
    console.log('ok - the plugin graph metrics match the pinned baseline (auto + reference frame)');
}

// P1-B acceptance: measured on the same deterministic auto layout as A's baseline (20c2e26).
// These are constants on purpose: regenerating the fixture cannot move the acceptance line.
{
    const A_BASELINE = {
        0: { crossings: 166, labelOverlaps: 1, bandHits: 71 },
        1: { crossings: 8, labelOverlaps: 0, bandHits: 4 },
        2: { crossings: 2, labelOverlaps: 0, bandHits: 0 },
    };
    const B_TARGET = {
        0: { crossings: 132, labelOverlaps: 1, bandHits: 71 },
        1: { crossings: 6, labelOverlaps: 0, bandHits: 4 },
        2: { crossings: 1, labelOverlaps: 0, bandHits: 0 },
    };
    for (const level of [0, 1, 2]) {
        const now = frames.get(level).auto.summary;
        assert.ok(
            now.crossings <= B_TARGET[level].crossings,
            `L${level} crossings ${now.crossings} must be <= ${B_TARGET[level].crossings} (A baseline ${A_BASELINE[level].crossings})`,
        );
        assert.ok(now.labelOverlaps <= B_TARGET[level].labelOverlaps, `L${level} label overlaps must not grow`);
        assert.ok(now.bandHits <= B_TARGET[level].bandHits, `L${level} band hits must not grow`);
    }
    // Every non-adjacent route is band-free on the auto layout: it travels along the gaps
    // between band rows, not through a band.
    const frame = frames.get(0).auto;
    const hitEdges = new Set(metrics.bandHitPairs(frame.paths, frame.bands, frame.ignoreBands).map((pair) => pair[0]));
    let aroundRoutes = 0;
    for (const edge of frame.flowEdges) {
        if (edge.data && edge.data.route && edge.data.route.kind === 'around') {
            aroundRoutes += 1;
            assert.ok(!hitEdges.has(edge.id), `around route ${edge.id} must not cut an unrelated band`);
        }
    }
    assert.ok(aroundRoutes > 0, 'the auto layout really uses around routes');
    // MF1 (review): corridor lines must never be reused. The previous delivery packed 9
    // routes onto xv=1578 and 6 onto xv=6; one line per (route, corridor) is the whole point.
    assertCorridorLinesUnique(frames.get(0).auto);
    assertCorridorLinesUnique(frames.get(1).auto);
    // ...and the fix must not buy cleanliness with more crossings: strictly below 101.
    assert.ok(
        frames.get(0).auto.summary.crossings < 101,
        `L0 crossings ${frames.get(0).auto.summary.crossings} must stay below the first P1-B delivery (101)`,
    );
    for (const level of [0, 1, 2]) {
        assert.deepStrictEqual(metricOverlapPairs(frames.get(level).auto), [], `L${level} auto frame must have no collinear overlap between two drawn lines`);
    }
    console.log('ok - P1-B acceptance lines hold on the auto layout (no reused corridor line, no overlap)');
}

/**
 * Corridor lines used by around routes: every vertical line and every target-side horizontal
 * line may belong to exactly one route. A line shared by two routes is two edges printed on top
 * of each other — the defect MF1 reported (9 routes on xv=1578, 6 on xv=6).
 *
 * The first horizontal corridor (h1) is the one exception: routes leaving the SAME card share
 * it on purpose, so a fan-out reads as one stem with branches instead of a comb of parallel
 * lines. Two different cards on one h1 line would still be the MF1 defect.
 */
function assertCorridorLinesUnique(frame) {
    // The bus key is `${card}|${exit side}` — two ports of one card may not share an h1 either.
    const portOf = new Map(frame.flowEdges.map((edge) => [edge.id, `${edge.source}|${edge.sourceHandle}`]));
    const h1 = new Map();
    const h2 = new Map();
    const xv = new Map();
    const round = (value) => Math.round(value * 10) / 10;
    for (const edge of frame.flowEdges) {
        const route = edge.data && edge.data.route;
        if (!route || route.kind !== 'around') {
            continue;
        }
        for (const [lines, value] of [[h1, round(route.h1)], [h2, round(route.h2)], [xv, round(route.xv)]]) {
            if (!lines.has(value)) {
                lines.set(value, new Set());
            }
            lines.get(value).add(edge.id);
        }
    }
    for (const [value, ids] of h2) {
        assert.strictEqual(ids.size, 1, `target corridor line ${value} is shared by ${[...ids].join(' / ')}`);
    }
    for (const [value, ids] of xv) {
        assert.strictEqual(ids.size, 1, `vertical corridor line ${value} is shared by ${[...ids].join(' / ')}`);
    }
    for (const [value, ids] of h1) {
        const ports = new Set([...ids].map((id) => portOf.get(id)));
        assert.strictEqual(ports.size, 1, `source corridor line ${value} is shared by ports ${[...ports].join(' / ')}`);
    }
}

/** Pairs the metric charges as a collinear overlap (independent pairs only, guards excluded). */
function metricOverlapPairs(frame) {
    const bySym = new Map(frame.flowEdges.map((edge) => [edge.id, edge]));
    const pairs = metrics.edgeCrossingPairs(frame.flowEdges, frame.paths, { nodeRects: frame.nodeRects });
    const out = [];
    for (const [a, b] of pairs) {
        const edgeA = bySym.get(a);
        const edgeB = bySym.get(b);
        const shared = [edgeA.source, edgeA.target].filter((sym) => sym === edgeB.source || sym === edgeB.target);
        if (shared.length > 0) {
            continue; // the metric ignores overlap/T for a pair that shares a card
        }
        const guards = shared.map((sym) => frame.nodeRects.get(sym)).filter(Boolean);
        let overlap = false;
        for (const [a1, a2] of pathSegments(frame.paths.get(a))) {
            for (const [b1, b2] of pathSegments(frame.paths.get(b))) {
                const hit = metrics.segmentCollision(a1, a2, b1, b2);
                if (!hit || hit.kind !== 'overlap') {
                    continue;
                }
                const guarded = guards.some(
                    (guard) => hit.x >= guard.x - 28 && hit.x <= guard.x + guard.width + 28 && hit.y >= guard.y - 28 && hit.y <= guard.y + guard.height + 28,
                );
                if (!guarded) {
                    overlap = true;
                }
            }
        }
        if (overlap) {
            out.push([a, b]);
        }
    }
    return out;
}

// P1-B routing rules, end to end on a synthetic graph: a non-adjacent pair is routed around
// the bands in between (the old adjacentBands() called two stacked bands of different widths
// "adjacent" and sent the line straight through the middle band).
{
    const synthetic = [
        { sym: 'a', label: 'a', kind: 'function', band: { id: 'g1', title: 'G1' } },
        { sym: 'b', label: 'b', kind: 'function', band: { id: 'g1', title: 'G1' } },
        { sym: 'c', label: 'c', kind: 'function', band: { id: 'g2', title: 'G2' } },
        { sym: 'd', label: 'd', kind: 'function', band: { id: 'g3', title: 'G3' } },
        { sym: 'e', label: 'e', kind: 'function', band: { id: 'g3', title: 'G3' } },
    ];
    const positions = new Map([
        ['a', { x: 0, y: 0 }],
        ['b', { x: 600, y: 0 }],
        ['c', { x: 0, y: 300 }],
        ['d', { x: 0, y: 900 }],
        ['e', { x: 600, y: 900 }],
    ]);
    const model = { level: 0, nodes: synthetic, edges: [{ id: 'far', from: 'a', to: 'd', kind: 'manual' }] };
    const flowEdges = buildFlowEdges(model, positions, []);
    assert.strictEqual(flowEdges.length, 1);
    assert.strictEqual(flowEdges[0].type, 'cfStepEdge');
    assert.strictEqual(flowEdges[0].data.route && flowEdges[0].data.route.kind, 'around', 'a non-adjacent pair goes around, not through');
    const bands = bandRectsOf(synthetic, positions);
    const points = pathPointsForEdge(flowEdges[0], { positions, bands });
    assert.strictEqual(bandHits(points, bands, ['g1', 'g3']), 0, 'the around route never cuts the band in between');
    assert.ok(
        points.some((point) => point.x < 0 || point.x > 828),
        'the route travels around the outside of the band stack',
    );
    console.log('ok - non-adjacent bands are routed around the bands in between');
}

// Independent oracle: the reference frame's hand-checked pairs
{
    const frame = frames.get(0).reference;
    const crossings = new Set(metrics.edgeCrossingPairs(frame.flowEdges, frame.paths, { nodeRects: frame.nodeRects }).map((pair) => pair.join(' × ')));
    const hits = new Set(metrics.bandHitPairs(frame.paths, frame.bands, frame.ignoreBands).map((pair) => pair.join(' @ ')));
    for (const pair of fixture.oracle.mustCross) {
        assert.ok(crossings.has(pair.join(' × ')), `oracle: ${pair.join(' × ')} must count as a crossing`);
    }
    for (const pair of fixture.oracle.mustNotCross) {
        assert.ok(!crossings.has(pair.join(' × ')), `oracle: ${pair.join(' × ')} must not count as a crossing`);
    }
    for (const pair of fixture.oracle.mustHit) {
        assert.ok(hits.has(pair.join(' @ ')), `oracle: ${pair.join(' @ ')} must count as a band hit`);
    }
    for (const pair of fixture.oracle.mustNotHit) {
        assert.ok(!hits.has(pair.join(' @ ')), `oracle: ${pair.join(' @ ')} must not count as a band hit`);
    }
    console.log('ok - the oracle pairs still hold in the reference frame');
}

// ---------------------------------------- band panels are rendered surfaces, not obstacles

{
    const frame = frames.get(0).reference;
    const areas = frame.displayNodes.filter((node) => node.type === 'cfBandArea');
    assert.strictEqual(areas.length, 12, 'every L0 band contributes its panel to the rendered frame');
    assert.ok(areas.every((area) => typeof area.data.unit === 'string' && area.data.unit.length > 0), 'each panel knows what it counts');
    assert.strictEqual(frame.displayNodes.filter((node) => node.type === 'cluster').length, 0, 'the old floating band titles are gone');
    // A band panel is a decorative surface: labelLayout.buildObstacles skips cfBandArea, so
    // labels land exactly where they would without any panel. Measurement and picture agree.
    const withoutPanels = buildLabelLayout({
        nodes: frame.flowNodes,
        edges: frame.flowEdges,
        positions: new Map(frame.flowNodes.map((node) => [node.id, node.position])),
        bands: frame.bands,
    });
    assert.deepStrictEqual(withoutPanels, frame.labels, 'band panels never become label obstacles');
    // Pin one placement so silently changing label placement still fails loudly.
    const pinned = frame.labels.find((label) => label.id === 'edge:function:src/extension.ts:activate->method:src/codeLens.ts:AttachCodeLensProvider::provideCodeLenses');
    assert.ok(pinned, 'the pinned label is still drawn');
    assert.deepStrictEqual({ x: pinned.x, y: pinned.y }, { x: 1003.55, y: 1507.05 }, 'label placement is pinned');
    console.log('ok - band panels are measured as rendered surfaces, not label obstacles');
}

// P1-B review MF2: the lane that is scored and the lane that is drawn are the same clamped
// value. assignLanes can hand out ±1.5/±2.5, but stepFlowEdge draws at most ±1.
{
    assert.strictEqual(clampStepLane(1.5), 1);
    assert.strictEqual(clampStepLane(2.5), 1);
    assert.strictEqual(clampStepLane(-2.5), -1);
    assert.strictEqual(clampStepLane(0), 0);
    assert.strictEqual(clampStepLane(Number.NaN), 0);
    assert.ok(!stepLaneOptions(2.5, 0).includes(2.5), 'the raw lane is never scored');
    assert.ok(stepLaneOptions(2.5, 0).every((lane) => Math.abs(lane) <= 1), 'step lane options are all drawable');
    // Six same-band horizontal edges in one lane group: assignLanes gives lanes -2.5..2.5.
    const cards = [];
    const positions = new Map();
    for (let row = 0; row < 3; row += 1) {
        for (const side of ['l', 'r']) {
            const sym = `${side}${row}`;
            cards.push({ sym, label: sym, kind: 'function', band: { id: 'g1', title: 'G1' } });
            positions.set(sym, { x: side === 'l' ? 0 : 284, y: row * 110 });
        }
    }
    const edges = [];
    for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < 2; col += 1) {
            edges.push({ id: `e${row}${col}`, from: `l${row}`, to: `r${col}`, kind: 'manual' });
        }
    }
    const flowEdges = buildFlowEdges({ level: 0, nodes: cards, edges }, positions, []);
    assert.strictEqual(flowEdges.length, 6);
    for (const edge of flowEdges) {
        assert.ok(Math.abs(edge.data.lane) <= 1, `drawn step lane ${edge.data.lane} must be drawable`);
        assert.strictEqual(edge.data.lane, clampStepLane(edge.data.lane), 'data lane is already clamped');
        const expected = geometry.routeStep({
            source: geometry.handlePoint(positions.get(edge.source), edge.sourceHandle),
            target: geometry.handlePoint(positions.get(edge.target), edge.targetHandle),
            sourceHandle: edge.sourceHandle,
            targetHandle: edge.targetHandle,
            lane: edge.data.lane,
            sx: edge.data.sx,
            tx: edge.data.tx,
            trunkX: edge.data.trunkX,
            trunkY: edge.data.trunkY,
        });
        assert.deepStrictEqual(pathPointsForEdge(edge, { positions }), expected, `scored lane and drawn lane differ for ${edge.id}`);
    }
    // The bus stem: the two edges leaving l2 both travel up the same trunk, so they draw one
    // line out of the port and branch — not two Z-shapes with their own middle lane. l0/l1 have
    // one edge that runs straight across (same row, nothing to share) and one that branches, and
    // a single branch is not a bus.
    const trunked = flowEdges.filter((edge) => Number.isFinite(edge.data.trunkX));
    assert.deepStrictEqual(trunked.map((edge) => edge.source), ['l2', 'l2']);
    for (const edge of trunked) {
        assert.strictEqual(
            edge.data.trunkX,
            geometry.handlePoint(positions.get(edge.source), 'r').x + geometry.STEP_OFFSET,
            'the trunk sits one stub length from the port',
        );
    }
    // A claimed trunk must be a drawn trunk. routeStep falls back to the plain Z when the trunk
    // fails its validity test, but the plan still records trunkX — so a group whose trunk lands
    // behind the port would claim a bus and draw none, and only this assertion would catch it.
    for (const edge of flowEdges) {
        for (const axis of ['trunkX', 'trunkY']) {
            if (!Number.isFinite(edge.data[axis])) {
                continue;
            }
            const port = geometry.handlePoint(positions.get(edge.source), edge.sourceHandle);
            const points = pathPointsForEdge(edge, { positions });
            const coordinate = axis === 'trunkX' ? 'x' : 'y';
            const onTrunk = points.some(
                (point, index) =>
                    index > 0 &&
                    Math.abs(point[coordinate] - edge.data[axis]) < 1e-6 &&
                    Math.abs(points[index - 1][coordinate] - edge.data[axis]) < 1e-6,
            );
            assert.ok(onTrunk, `${edge.id} claims ${axis}=${edge.data[axis]} but draws no segment on it (port at ${port.x},${port.y})`);
        }
    }
    // The per-group jog exists so two cards in one column do not print their trunk on the same
    // line; keying the de-duplication on the base instead of the resulting line let two groups
    // 14px apart land on one trunk.
    const trunkOwners = new Map();
    for (const edge of flowEdges) {
        for (const axis of ['trunkX', 'trunkY']) {
            if (!Number.isFinite(edge.data[axis])) {
                continue;
            }
            const key = `${axis}:${edge.data[axis]}`;
            const owners = trunkOwners.get(key) || new Set();
            owners.add(edge.source);
            trunkOwners.set(key, owners);
        }
    }
    for (const [key, owners] of trunkOwners) {
        assert.strictEqual(owners.size, 1, `trunk ${key} is shared by cards ${[...owners].join(' / ')}`);
    }
    console.log('ok - step routes score and draw the same clamped lane');
}

// The top/bottom port trunk. No pinned frame produces a `trunkY` (every real fan-out leaves
// through a left/right port or takes the around router), so this shape is covered directly
// against routeStep rather than through a layout.
{
    const at = (x, y) => geometry.handlePoint({ x, y }, 'b');
    const top = (x, y) => geometry.handlePoint({ x, y }, 't');
    // A bottom port's trunk is a horizontal line one stub below the card; the branch leaves it at
    // the target's column, so the target has to sit outside the source card's own column.
    const source = at(0, 0);
    const target = top(600, 400);
    assert.deepStrictEqual(
        geometry.routeStep({ source, target, sourceHandle: 'b', targetHandle: 't', trunkY: source.y + geometry.STEP_OFFSET }),
        [source, { x: source.x, y: source.y + geometry.STEP_OFFSET }, { x: target.x, y: source.y + geometry.STEP_OFFSET }, target],
        'a bottom port runs one stem along the trunk and branches at the target column',
    );
    // The mirror case: a top port's trunk sits above the card.
    const fromTop = top(0, 400);
    const toBottom = at(600, 0);
    assert.deepStrictEqual(
        geometry.routeStep({ source: fromTop, target: toBottom, sourceHandle: 't', targetHandle: 'b', trunkY: fromTop.y - geometry.STEP_OFFSET }),
        [fromTop, { x: fromTop.x, y: fromTop.y - geometry.STEP_OFFSET }, { x: toBottom.x, y: fromTop.y - geometry.STEP_OFFSET }, toBottom],
        'a top port runs the same stem upwards',
    );
    // A target in the source card's own column would send the branch back through the card the
    // edge just left, so it keeps the plain Z shape — no segment on the trunk line.
    const sameColumn = top(0, 400);
    const trunkY = source.y + geometry.STEP_OFFSET;
    const fallback = geometry.routeStep({ source, target: sameColumn, sourceHandle: 'b', targetHandle: 't', trunkY });
    assert.ok(
        !fallback.some((point, index) => index > 0 && point.y === trunkY && fallback[index - 1].y === trunkY),
        'a branch inside the source card column falls back to the plain Z',
    );
    // A trunk behind the port is not a trunk: model.js only ever jogs the trunk outwards, and
    // this is what a wrong-signed jog would have produced.
    const behind = geometry.routeStep({ source, target, sourceHandle: 'b', targetHandle: 't', trunkY: source.y - geometry.STEP_OFFSET });
    assert.ok(
        !behind.some((point, index) => index > 0 && point.y === source.y - geometry.STEP_OFFSET && behind[index - 1].y === source.y - geometry.STEP_OFFSET),
        'a trunk behind the port is rejected, not drawn',
    );
    console.log('ok - a top/bottom port trunk branches outside the source card column');
}

// Two cards in one column exit through the same side on the same trunk line unless the second
// group jogs. The jog is de-duplicated on the resulting line, not on the port base: with three
// groups where two share a base and the third sits one jog away, keying on the base lets the
// third group's first choice (base + 0) land exactly on the second group's jogged line.
{
    const cards = [];
    const positions = new Map();
    const add = (sym, x, y) => {
        cards.push({ sym, label: sym, kind: 'function', band: { id: 'g1', title: 'G1' } });
        positions.set(sym, { x, y });
    };
    // a and b share a column, so their right ports share a base; c sits 14px to the right, so
    // its base is exactly one jog past theirs.
    add('a', 0, 0);
    add('b', 0, 400);
    add('c', 14, 800);
    add('t1', 600, 100);
    add('t2', 600, 200);
    add('t3', 600, 500);
    add('t4', 600, 600);
    add('t5', 600, 900);
    add('t6', 600, 1000);
    const edges = [
        { id: 'a1', from: 'a', to: 't1', kind: 'manual' },
        { id: 'a2', from: 'a', to: 't2', kind: 'manual' },
        { id: 'b1', from: 'b', to: 't3', kind: 'manual' },
        { id: 'b2', from: 'b', to: 't4', kind: 'manual' },
        { id: 'c1', from: 'c', to: 't5', kind: 'manual' },
        { id: 'c2', from: 'c', to: 't6', kind: 'manual' },
    ];
    const flowEdges = buildFlowEdges({ level: 0, nodes: cards, edges }, positions, []);
    const trunks = new Map();
    for (const edge of flowEdges) {
        assert.ok(Number.isFinite(edge.data.trunkX), `${edge.id} joins its card's bus`);
        const owners = trunks.get(edge.data.trunkX) || new Set();
        owners.add(edge.source);
        trunks.set(edge.data.trunkX, owners);
    }
    assert.strictEqual(trunks.size, 3, 'each fan-out group gets its own trunk line');
    for (const [trunkX, owners] of trunks) {
        assert.strictEqual(owners.size, 1, `trunk ${trunkX} is shared by cards ${[...owners].join(' / ')}`);
    }
    console.log('ok - fan-out groups in one column never share a trunk line');
}

// P1-B review SF1: a <20px band gap still gets its corridor. The old freeLines skipped gaps
// narrower than 2*padding, so the route jumped to the outer ring and its stub cut through the
// band in between.
{
    const nodes = [
        { sym: 'a', label: 'a', kind: 'function', band: { id: 'g1', title: 'G1' } },
        { sym: 'a2', label: 'a2', kind: 'function', band: { id: 'g1', title: 'G1' } },
        { sym: 'b', label: 'b', kind: 'function', band: { id: 'g2', title: 'G2' } },
        { sym: 'b2', label: 'b2', kind: 'function', band: { id: 'g2', title: 'G2' } },
        { sym: 'c', label: 'c', kind: 'function', band: { id: 'g3', title: 'G3' } },
        { sym: 'c2', label: 'c2', kind: 'function', band: { id: 'g3', title: 'G3' } },
    ];
    const positions = new Map([
        ['a', { x: 0, y: 0 }],
        ['a2', { x: 600, y: 0 }],
        ['b', { x: 0, y: 99 }],
        ['b2', { x: 600, y: 99 }],
        ['c', { x: 0, y: 400 }],
        ['c2', { x: 600, y: 400 }],
    ]);
    const model = { level: 0, nodes, edges: [{ id: 'narrow', from: 'a', to: 'c', kind: 'manual' }] };
    const flowEdges = buildFlowEdges(model, positions, []);
    const route = flowEdges[0].data.route;
    assert.ok(route && route.kind === 'around', 'a non-adjacent pair is routed around');
    assert.ok(route.h1 > 84 && route.h1 < 99, `the narrow 15px gap must be used (got h1=${route.h1})`);
    const bands = bandRectsOf(nodes, positions);
    const points = pathPointsForEdge(flowEdges[0], { positions, bands });
    assert.strictEqual(bandHits(points, bands, ['g1', 'g3']), 0, 'the narrow-gap route still never cuts another band');
    console.log('ok - narrow band gaps still provide a corridor');
}

// P1-B review SF6: the dense-frame degradation has a budget and stays deterministic.
{
    const synthetic = (edgeCount) => {
        const nodes = [];
        const edges = [];
        const bandCount = Math.max(4, Math.ceil(edgeCount / 8));
        for (let band = 0; band < bandCount; band += 1) {
            for (let i = 0; i < 8; i += 1) {
                nodes.push({ sym: `n${band}_${i}`, label: `n${band}_${i}`, kind: 'function', band: { id: `g${band}`, title: `G${band}` } });
            }
        }
        for (let i = 0; i < edgeCount; i += 1) {
            const from = nodes[i % nodes.length];
            const to = nodes[(i * 37 + 5) % nodes.length];
            if (from.sym !== to.sym) {
                edges.push({ id: `e${i}`, from: from.sym, to: to.sym, kind: 'manual' });
            }
        }
        return { level: 0, nodes, edges };
    };
    for (const count of [150, 200, 300]) {
        const model = synthetic(count);
        const positions = fullLayout(model);
        const startedAt = Date.now();
        const first = buildFlowEdges(model, positions, []);
        const elapsed = Date.now() - startedAt;
        assert.strictEqual(first.length, model.edges.length, `dense frame kept every edge (${count})`);
        assert.ok(elapsed < 2000, `dense buildFlowEdges with ${count} edges took ${elapsed}ms (budget 2000ms)`);
        const second = buildFlowEdges(model, positions, []);
        assert.deepStrictEqual(
            second.map((edge) => [edge.id, edge.data && edge.data.route, edge.data && edge.data.lane]),
            first.map((edge) => [edge.id, edge.data && edge.data.route, edge.data && edge.data.lane]),
            `dense routing is deterministic (${count})`,
        );
    }
    console.log('ok - dense frames are deterministic and inside the routing budget');
}

// B review should-fix 2: the greedy shape search has an explicit budget, so a real frame
// cannot fall back to B2's 195ms (44 edges) / ~900ms (100 edges) rebuild.
{
    const l0 = fixture.levels.find((entry) => entry.level === 0);
    const l0Model = { level: 0, nodes: l0.nodes, edges: l0.edges };
    const l0Positions = fullLayout(l0Model);
    const median = (runs) => runs.slice().sort((a, b) => a - b)[Math.floor(runs.length / 2)];
    buildFlowEdges(l0Model, l0Positions, []); // warm up
    const runs = [];
    for (let i = 0; i < 7; i += 1) {
        const startedAt = Date.now();
        buildFlowEdges(l0Model, l0Positions, []);
        runs.push(Date.now() - startedAt);
    }
    const l0Median = median(runs);
    assert.ok(l0Median < 150, `real L0 (44 edges) buildFlowEdges median ${l0Median}ms must stay under the 150ms budget`);

    const synthetic = (edgeCount) => {
        const nodes = [];
        const edges = [];
        const bandCount = Math.max(4, Math.ceil(edgeCount / 8));
        for (let band = 0; band < bandCount; band += 1) {
            for (let i = 0; i < 8; i += 1) {
                nodes.push({ sym: `n${band}_${i}`, label: `n${band}_${i}`, kind: 'function', band: { id: `g${band}`, title: `G${band}` } });
            }
        }
        for (let i = 0; i < edgeCount; i += 1) {
            const from = nodes[i % nodes.length];
            const to = nodes[(i * 37 + 5) % nodes.length];
            if (from.sym !== to.sym) {
                edges.push({ id: `e${i}`, from: from.sym, to: to.sym, kind: 'manual' });
            }
        }
        return { level: 0, nodes, edges };
    };
    for (const count of [100, 150]) {
        const model = synthetic(count);
        const positions = fullLayout(model);
        buildFlowEdges(model, positions, []); // warm up
        const budgetRuns = [];
        for (let i = 0; i < 5; i += 1) {
            const startedAt = Date.now();
            buildFlowEdges(model, positions, []);
            budgetRuns.push(Date.now() - startedAt);
        }
        const value = median(budgetRuns);
        assert.ok(value < 400, `${count}-edge workspace buildFlowEdges median ${value}ms must stay under the 400ms budget`);
        const first = buildFlowEdges(model, positions, []);
        const second = buildFlowEdges(model, positions, []);
        assert.deepStrictEqual(
            second.map((edge) => [edge.id, edge.data && edge.data.route, edge.data && edge.data.lane]),
            first.map((edge) => [edge.id, edge.data && edge.data.route, edge.data && edge.data.lane]),
            `${count}-edge routing is deterministic`,
        );
    }
    console.log('ok - the greedy routing search stays inside its performance budget');
}

// Check all visible cards, including the endpoints, independently of the planner.
function assertClearCards(frame) {
    for (const [id, points] of frame.paths) {
        for (const [a, b] of pathSegments(points)) {
            assert.ok(a.x === b.x || a.y === b.y, id + ' must stay orthogonal');
            for (const [sym, r] of frame.nodeRects) {
                const hit = Math.max(a.x, b.x) > r.x && Math.min(a.x, b.x) < r.x + r.width &&
                    Math.max(a.y, b.y) > r.y && Math.min(a.y, b.y) < r.y + r.height;
                assert.ok(!hit, id + ' runs through ' + sym);
            }
        }
    }
}
for (const { auto, reference } of frames.values()) {
    assertClearCards(auto);
    assertClearCards(reference);
}
{
    const nodes = ['a', 'blocker', 'b'].map(sym => ({ sym, kind: 'function', label: sym }));
    const edge = { id: 'across', from: 'a', to: 'b', kind: 'manual', fromHandle: 'r', toHandle: 'l' };
    const model = { level: 0, nodes, edges: [edge] };
    const positions = new Map(nodes.map(({ sym }, i) => [sym, { x: 320 * i, y: 0 }]));
    const blocked = measureFrame({ model, positions });
    assertClearCards(blocked);
    const [drawn] = blocked.flowEdges;
    assert.strictEqual(drawn.data.route.kind, 'bypass');
    assert.strictEqual(drawn.sourceHandle, 'r');
    assert.strictEqual(drawn.targetHandle, 'l');
    positions.set('blocker', { x: 320, y: 250 });
    const clear = measureFrame({ model, positions });
    assert.strictEqual(clear.paths.get('across').length, 2, 'moving the obstacle away restores the direct route');
    console.log('ok - routes clear the cards in six measured frames and keep manually chosen ports');
}

// -------------------------------------------------------------- the CLI stays usable
{
    const run = (args) => {
        try {
            return { status: 0, stdout: execFileSync(process.execPath, [CLI, '--root', LAYOUT_MAP].concat(args), { cwd: REPO, encoding: 'utf8', stdio: 'pipe' }) };
        } catch (error) {
            return { status: error.status, stdout: String(error.stdout || '') };
        }
    };

    const help = run(['--help']);
    assert.strictEqual(help.status, 0);
    assert.ok(help.stdout.includes('--level 0|1|2'), 'help documents the level flag');
    assert.ok(help.stdout.includes('--saved'), 'help documents the saved-layout reference mode');
    assert.ok(help.stdout.includes('acceptance baseline') && help.stdout.includes('验收基线'), 'help says which layout mode is the acceptance baseline');
    assert.ok(help.stdout.includes('crossings') && help.stdout.includes('bandHits'), 'help explains the metrics');
    assert.ok(help.stdout.includes('退出码'), 'help documents the exit codes');

    // Default mode is the deterministic auto layout: the CLI number must equal the pinned one.
    const level1 = fixture.levels.find((entry) => entry.level === 1);
    const json = JSON.parse(run(['--level', '1', '--json']).stdout);
    assert.strictEqual(json.layout, 'auto');
    assert.deepStrictEqual(
        { crossings: json.crossings, labelOverlaps: json.labelOverlaps, bandHits: json.bandHits },
        { crossings: level1.expected.auto.crossings, labelOverlaps: level1.expected.auto.labelOverlaps, bandHits: level1.expected.auto.bandHits },
        'the CLI prints the auto-layout metrics the test pins',
    );
    const withPairs = JSON.parse(run(['--level', '1', '--json', '--pairs']).stdout);
    assert.ok(Array.isArray(withPairs.crossingPairs) && withPairs.crossingPairs.length === json.crossings, '--pairs exposes the pairs behind the count');

    // --saved must work on a clean checkout too (fallback positions), it is a reference mode.
    const saved = JSON.parse(run(['--level', '1', '--saved', '--json']).stdout);
    assert.strictEqual(saved.layout, 'saved');

    // Strict arguments: a missing value or an unknown flag is a usage error, not a silent 0.
    assert.strictEqual(run(['--level']).status, 2, '--level without a value exits 2');
    assert.strictEqual(run(['--max-crossings']).status, 2, '--max-crossings without a value exits 2');
    assert.strictEqual(run(['--bogus']).status, 2, 'an unknown flag exits 2');
    assert.strictEqual(run(['--level', '9']).status, 2, 'an out-of-range level exits 2');
    // A budget below the measured value must fail the build (that is the point of a gate).
    assert.strictEqual(run(['--level', '0', '--max-crossings', '0']).status, 1, 'a blown budget exits 1');
    console.log('ok - the metrics CLI has a documented interface and exit codes');
}
