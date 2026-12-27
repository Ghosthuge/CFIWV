// test/core/canvas-ports.test.js
// The route shape and the ports an edge is drawn from must agree.
//
// `buildFlowEdges` emits `sourceHandle`/`targetHandle` — the model's declared `fromHandle`/
// `toHandle` when it has them, the geometric sides otherwise — and `edgeGeometry.edgePoints`
// anchors the line at exactly those ports. So the shape has to be chosen for the same ports:
// an around route only exists for top/bottom ports (its corridors are horizontal lines reached
// by a vertical stub) and a channel route runs through the gutter its orientation names.
// Choosing the shape from the geometric sides while the edge declares other ports drew the line
// out of a port the corridors were never picked for.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const canvasDir = path.join(REPO, 'media', 'canvas');
const { buildFlowEdges, fullLayout } = require(path.join(canvasDir, 'model.js'));

const fixture = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'canvas-layout-baseline.json'), 'utf8'));
const VERTICAL = new Set(['t', 'b']);
const HORIZONTAL = new Set(['l', 'r']);

// Every level of the pinned layout, once per way of declaring ports. `null` keeps the fixture
// as it is (nothing declared, so the geometric sides decide).
const VARIANTS = [
    { name: 'undeclared', declare: null },
    { name: 'right-to-left', declare: ['r', 'l'] },
    { name: 'left-to-right', declare: ['l', 'r'] },
    { name: 'top-to-bottom', declare: ['t', 'b'] },
    { name: 'bottom-to-top', declare: ['b', 't'] },
];

for (const variant of VARIANTS) {
    let around = 0;
    let channel = 0;
    for (const entry of fixture.levels) {
        const model = {
            level: entry.level,
            nodes: entry.nodes,
            edges: variant.declare
                ? entry.edges.map((edge) => ({ ...edge, fromHandle: variant.declare[0], toHandle: variant.declare[1] }))
                : entry.edges,
        };
        const edges = buildFlowEdges(model, fullLayout(model), []);
        assert.strictEqual(edges.length, entry.edges.length, `${variant.name} L${entry.level}: no edge is dropped by the fallback`);

        for (const edge of edges) {
            if (variant.declare) {
                assert.strictEqual(edge.sourceHandle, variant.declare[0], `${edge.id} keeps its declared source port`);
                assert.strictEqual(edge.targetHandle, variant.declare[1], `${edge.id} keeps its declared target port`);
            }
            const route = edge.data && edge.data.route;
            if (route && route.kind === 'around') {
                around += 1;
                assert.ok(
                    VERTICAL.has(edge.sourceHandle) && VERTICAL.has(edge.targetHandle),
                    `${variant.name} L${entry.level}: ${edge.id} is routed around from ${edge.sourceHandle}/${edge.targetHandle}, but an around route only exists for top/bottom ports`,
                );
            }
            if (edge.type === 'cfChannelEdge') {
                channel += 1;
                const orientation = edge.data && edge.data.orientation;
                const ports = orientation === 'horizontal' ? HORIZONTAL : orientation === 'vertical' ? VERTICAL : null;
                assert.ok(ports, `${variant.name} L${entry.level}: ${edge.id} is a channel with a known orientation`);
                assert.ok(
                    ports.has(edge.sourceHandle) && ports.has(edge.targetHandle),
                    `${variant.name} L${entry.level}: ${edge.id} is a ${orientation} channel drawn from ${edge.sourceHandle}/${edge.targetHandle}`,
                );
            }
        }
    }
    if (variant.declare && HORIZONTAL.has(variant.declare[0])) {
        assert.strictEqual(around, 0, `${variant.name}: horizontal ports can never take an around route`);
    }
    console.log(`ok - ${variant.name}: ${around} around / ${channel} channel routes all match the ports they are drawn from`);
}

console.log('OK canvas-ports: route shapes are chosen for the ports the edge declares');
