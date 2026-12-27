// test/core/canvas-labels.test.js
const assert = require('assert');
const path = require('path');
const canvasDir = path.join(__dirname, '..', '..', 'media', 'canvas');
const { estimateLabelBox, placeLabels, LABEL_HEIGHT, LABEL_PAD } = require(path.join(canvasDir, 'labels.js'));
const { pathPointsForEdge, pointAtRatio, buildLabelLayout, edgeLabelText } = require(path.join(canvasDir, 'labelLayout.js'));

function overlaps(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function labelBox(placed, id, text) {
    const box = estimateLabelBox(text);
    return { x: placed.get(id).x, y: placed.get(id).y, ...box };
}

function coversPath(box, points, inflate = 0) {
    for (let i = 1; i < points.length; i += 1) {
        const a = points[i - 1];
        const b = points[i];
        const segment = {
            x: Math.min(a.x, b.x) - inflate,
            y: Math.min(a.y, b.y) - inflate,
            width: Math.max(1, Math.abs(b.x - a.x) + inflate * 2),
            height: Math.max(1, Math.abs(b.y - a.y) + inflate * 2),
        };
        if (overlaps(box, segment)) {
            return true;
        }
    }
    return false;
}

// width estimate: CJK wider than ASCII
assert.ok(estimateLabelBox('打开面板').width > estimateLabelBox('open').width);
console.log('ok - label width estimated by script class');

// the CSS box and the estimate agree (padding + border are in the model)
assert.strictEqual(LABEL_PAD, 7);
assert.strictEqual(LABEL_HEIGHT, 18);
assert.ok(estimateLabelBox('').width === LABEL_PAD * 2);
console.log('ok - label box constants mirror canvas.css');

// two labels at the same anchor never overlap
{
    const placed = placeLabels(
        [
            { id: 'a', text: '打开面板', anchor: { x: 100, y: 100 } },
            { id: 'b', text: '打开面板', anchor: { x: 100, y: 100 } },
        ],
        [],
    );
    assert.strictEqual(overlaps(labelBox(placed, 'a', '打开面板'), labelBox(placed, 'b', '打开面板')), false);
    console.log('ok - stacked labels are displaced, not overlapped');
}

// an obstacle pushes the label away
{
    const obstacle = { x: 80, y: 80, width: 60, height: 40 };
    const placed = placeLabels([{ id: 'a', text: 'x', anchor: { x: 100, y: 100 } }], [obstacle]);
    assert.strictEqual(overlaps(labelBox(placed, 'a', 'x'), obstacle), false);
    console.log('ok - obstacles repel labels');
}

// deterministic + empty-safe
{
    const entries = [{ id: 'a', text: 'A', anchor: { x: 10, y: 10 } }, { id: 'b', text: 'B', anchor: { x: 40, y: 10 } }];
    const first = placeLabels(entries, []);
    const second = placeLabels(entries, []);
    assert.deepStrictEqual([...first.entries()], [...second.entries()]);
    assert.strictEqual(placeLabels([], []).size, 0);
    console.log('ok - placement is deterministic and empty-safe');
}

// a vertical segment must not collect its label: fixed 8-way offsets used to sit on the line
{
    const vertical = [{ x: 60, y: 0 }, { x: 60, y: 140 }];
    const text = '打开面板设置';
    const placed = placeLabels(
        [{ id: 'v', text, anchor: { x: 60, y: 70 }, tangent: { x: 0, y: 1 }, path: vertical }],
        [],
    );
    const box = labelBox(placed, 'v', text);
    assert.strictEqual(coversPath(box, vertical, 0), false);
    console.log('ok - vertical segment label steps sideways off its own path');
}

// the same rule holds for long text on a short diagonal segment
{
    const diagonal = [{ x: 0, y: 0 }, { x: 40, y: 60 }];
    const text = 'A→B';
    const placed = placeLabels(
        [{ id: 'd', text, anchor: { x: 20, y: 30 }, tangent: { x: 40, y: 60 }, path: diagonal }],
        [],
    );
    assert.strictEqual(coversPath(labelBox(placed, 'd', text), diagonal, 0), false);
    console.log('ok - diagonal segment label avoids its own path');
}

// pointAtRatio walks arc length, and reports the local tangent
{
    const points = [{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }];
    const corner = pointAtRatio(points, 0.5);
    assert.ok(Math.abs(corner.point.x) < 1e-6 && Math.abs(corner.point.y - 100) < 1e-6);
    const mid = pointAtRatio(points, 0.75);
    assert.ok(Math.abs(mid.point.x - 50) < 1e-6 && Math.abs(mid.point.y - 100) < 1e-6);
    assert.ok(Math.abs(mid.tangent.x - 100) < 1e-6 && Math.abs(mid.tangent.y) < 1e-6);
    const start = pointAtRatio(points, 0);
    assert.deepStrictEqual(start.point, { x: 0, y: 0 });
    console.log('ok - pointAtRatio uses arc length and local tangent');
}

// pathPointsForEdge: channel edge routes through the gutter and starts at the port
{
    const positions = new Map([['a', { x: 0, y: 0 }], ['b', { x: 400, y: 0 }]]);
    const bands = [
        { id: 'left', minX: 0, minY: 0, maxX: 228, maxY: 84 },
        { id: 'right', minX: 400, minY: 0, maxX: 628, maxY: 84 },
    ];
    const edge = {
        id: 'e1',
        source: 'a',
        target: 'b',
        type: 'cfChannelEdge',
        sourceHandle: 'r',
        targetHandle: 'l',
        data: { sourceBand: 'left', targetBand: 'right', bandRects: bands, lane: 0 },
    };
    const points = pathPointsForEdge(edge, { positions, bands });
    assert.ok(points.length >= 4);
    // The canvas anchors edges on the React Flow DOM handle (card right edge + 7px), not on
    // the card edge itself; scripts/canvas-geometry-check.mjs asserts the rendered `d` and
    // this measured polyline are identical, so the metrics describe the picture.
    assert.deepStrictEqual(points[0], { x: 235, y: 42 });
    assert.notDeepStrictEqual(points[0], points[points.length - 1]);
    console.log('ok - channel edge path points follow the routed gutter');
}

// pathPointsForEdge: reverse (mirror) edges sample their own curvature
{
    const positions = new Map([['a', { x: 0, y: 0 }], ['b', { x: 400, y: 200 }]]);
    const edge = {
        id: 'e2',
        source: 'a',
        target: 'b',
        type: 'default',
        sourceHandle: 'r',
        targetHandle: 'l',
        pathOptions: { curvature: 0.4 },
    };
    const points = pathPointsForEdge(edge, { positions });
    assert.ok(points.length === 10);
    assert.deepStrictEqual(points[0], { x: 228, y: 42 });
    assert.ok(points[4].y > 42);
    console.log('ok - reverse edge path points sample the mirrored bezier');
}

// buildLabelLayout: one label per edge that has text, never on a node card
{
    const nodes = [
        { id: 'a', position: { x: 0, y: 0 }, width: 228, height: 84 },
        { id: 'b', position: { x: 600, y: 0 }, width: 228, height: 84 },
    ];
    const positions = new Map(nodes.map((node) => [node.id, node.position]));
    const edges = [
        { id: 'e1', source: 'a', target: 'b', type: 'smoothstep', sourceHandle: 'r', targetHandle: 'l', data: { label: '打开面板' } },
        { id: 'e2', source: 'a', target: 'b', type: 'smoothstep', sourceHandle: 'r', targetHandle: 'l', data: { label: '×12' } },
        { id: 'e3', source: 'a', target: 'b', type: 'smoothstep', sourceHandle: 'r', targetHandle: 'l' },
    ];
    const labels = buildLabelLayout({ nodes, edges, positions });
    assert.strictEqual(labels.length, 2);
    for (const label of labels) {
        for (const node of nodes) {
            assert.strictEqual(overlaps(label, { ...node.position, width: 228, height: 84 }), false, label.id);
        }
    }
    assert.strictEqual(edgeLabelText(edges[0]), '打开面板');
    assert.strictEqual(edgeLabelText(edges[2]), '');
    console.log('ok - buildLabelLayout labels every text edge off the cards');
}

// an edge whose endpoint is not on this level (folded band) produces no label
{
    const nodes = [{ id: 'a', position: { x: 0, y: 0 }, width: 228, height: 84 }];
    const edges = [
        { id: 'e1', source: 'a', target: 'ghost', type: 'smoothstep', data: { label: '隐藏' } },
    ];
    const labels = buildLabelLayout({ nodes, edges, positions: new Map([['a', { x: 0, y: 0 }]]) });
    assert.strictEqual(labels.length, 0);
    console.log('ok - edges folded away from this level carry no label');

// P1-B: a label prefers a spot clear of the other edges' lines (node cards stay hard)
{
    const entry = { id: 'a', text: 'x', anchor: { x: 150, y: 110 } };
    const other = { id: 'other', box: { x: 90, y: 95, width: 120, height: 30 } };
    const placed = placeLabels([entry], [], { routes: [other] });
    assert.strictEqual(overlaps(labelBox(placed, 'a', 'x'), other.box), false, 'labels step off another edge when they can');
    // A label's own line is not a foreign obstacle: same placement as with no routes at all.
    const own = { id: 'a', box: other.box };
    assert.deepStrictEqual(
        [...placeLabels([entry], [], { routes: [own] }).entries()],
        [...placeLabels([entry], []).entries()],
        'the label does not avoid its own edge twice',
    );
    console.log('ok - labels keep clear of other edges');
}
}
