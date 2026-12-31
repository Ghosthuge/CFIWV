// test/core/canvas-l2.test.js
// Stage C: L2 architecture partitions (groups.yaml layer), the compact default view (≤12
// visible elements on the first screen), one-click reversible expand, and pinned coordinates
// that the partition layout must never overwrite.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const canvasDir = path.join(REPO, 'media', 'canvas');
const { bandInfoOf, clusterIdOf, clusterTitleOf, layerBandOf } = require(path.join(canvasDir, 'cluster.js'));
const {
    applyModelLayout,
    buildFlowEdges,
    buildFlowGraph,
    resolveSelection,
    buildFlowNodes,
    clusterAreaNodes,
    fullLayout,
} = require(path.join(canvasDir, 'model.js'));
const { bandRectsOf } = require(path.join(canvasDir, 'routing.js'));

const fixture = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'canvas-layout-baseline.json'), 'utf8'));
const l2 = fixture.levels.find((entry) => entry.level === 2);
const l0 = fixture.levels.find((entry) => entry.level === 0);
const model = { level: 2, nodes: l2.nodes, edges: l2.edges };
const POSITIONS = fullLayout(model);
const MODULES = ['group:mod-host', 'group:mod-lang', 'group:mod-core', 'group:mod-render', 'group:mod-tooling'];

const flowNodesOf = (positions = POSITIONS) => buildFlowNodes(model, positions, new Set(), []);

// ---- 1. the three architecture partitions come from the authored layer field ----
{
    for (const node of model.nodes) {
        assert.ok(layerBandOf(node), `${node.sym} has a layer partition`);
        assert.strictEqual(clusterIdOf(node), 'layer:' + node.layer);
    }
    assert.deepStrictEqual(
        [...new Set(model.nodes.map((node) => clusterTitleOf(node)))],
        ['宿主层', '功能层', '支撑层'],
        'partition titles are the architecture layers',
    );
    const band = bandInfoOf(model.nodes[0]);
    assert.deepStrictEqual(band, { id: 'layer:host', title: '宿主层' });
    // The band panel is built from bandInfoOf, so it lists exactly the three partitions.
    const panel = new Map();
    for (const node of model.nodes) {
        const info = bandInfoOf(node);
        panel.set(info.id, panel.get(info.id) || { title: info.title, count: 0 });
        panel.get(info.id).count += 1;
    }
    assert.deepStrictEqual([...panel.keys()], ['layer:host', 'layer:feature', 'layer:support']);
    assert.deepStrictEqual([...panel.values()].map((entry) => entry.count), [1, 3, 1]);
    console.log('ok - L2 partitions come from the authored layer field');
}

// ---- 2. partitions are stacked in architecture order (host / feature / support) ----
{
    const bands = bandRectsOf(l2.nodes, POSITIONS);
    assert.deepStrictEqual(bands.map((band) => band.id), ['layer:host', 'layer:feature', 'layer:support']);
    for (let index = 1; index < bands.length; index += 1) {
        assert.ok(bands[index].minY > bands[index - 1].maxY, 'partitions are stacked top-down, never side by side');
    }
    console.log('ok - L2 partitions are stacked host/feature/support');
}

// ---- 2b. a first open without .cfiwv/local/layout.json still stacks the partitions ----
{
    const empty = new Map();
    applyModelLayout({ ...model, layout: {} }, empty);
    const bands = bandRectsOf(l2.nodes, empty);
    assert.deepStrictEqual(bands.map((band) => band.id), ['layer:host', 'layer:feature', 'layer:support']);
    for (let index = 1; index < bands.length; index += 1) {
        assert.ok(bands[index].minY > bands[index - 1].maxY, 'first open (no saved layout) is stacked, not side by side');
    }
    const auto = fullLayout(model);
    for (const [sym, point] of auto) {
        assert.deepStrictEqual(empty.get(sym), point, `${sym} lands on the stacked auto layout on first open`);
    }
    console.log('ok - first open without saved coordinates is still stacked host/feature/support');
}

// ---- 3. default compact view: ≤12 visible elements, every module edge still counted ----
{
    const compactEdges = buildFlowEdges(model, POSITIONS, [], { compactL2: true });
    const areas = clusterAreaNodes(flowNodesOf());
    const firstScreen = flowNodesOf().length + compactEdges.length + areas.length;
    assert.ok(firstScreen <= 12, `L2 first screen must show ≤12 elements, got ${firstScreen}`);
    assert.strictEqual(areas.length, 3, 'one panel per architecture partition');
    assert.ok(compactEdges.some((edge) => edge.id.startsWith('partition:')), 'cross-partition wiring is one aggregated link');
    const weight = (edges) => edges.reduce((sum, edge) => sum + (Number.isFinite(edge.data.edge.n) ? edge.data.edge.n : 1), 0);
    const fullEdges = buildFlowEdges(model, POSITIONS, [], {});
    assert.strictEqual(weight(compactEdges), weight(fullEdges), 'the compact view keeps every underlying edge weight');
    for (const edge of compactEdges.filter((entry) => entry.id.startsWith('partition:'))) {
        assert.ok(MODULES.includes(edge.source) && MODULES.includes(edge.target), `${edge.id} keeps real module endpoints`);
    }
    console.log(`ok - L2 default view shows ${firstScreen} elements and hides no wiring`);
}

// Folding must preserve both the actual relations and the visible neighbours.
// Two drivers share a destination but only one also links to a second module.
{
    const { edgeCount } = require(path.join(canvasDir, 'cluster.js'));
    const { selectionScope, sceneFlowKeysOf, matchesLink, matchesNode, decorateSceneEdges } =
        require(path.join(canvasDir, 'sceneHighlight.js'));
    const nodes = ['A','B','C','D'].map((sym, i) => ({ sym, band: { id: i < 2 ? 'drivers' : 'core' } }));
    const edges = [
        { id:'init', from:'A', to:'B', n:3 },
        { id:'a', from:'A', to:'C', n:5, fromHandle:'l' },
        { id:'b', from:'B', to:'C', n:2, declared:true },
        { id:'d', from:'A', to:'D', label:'注册', fromHandle:'t', toHandle:'l' },
        { id:'back', from:'C', to:'A', label:'回调' },
    ];
    const before = JSON.stringify({nodes, edges});
    const positions = fullLayout({level:2, nodes, edges});
    const stub = 'band:drivers';
    for (const level of [0, 1, 2]) for (const compactL2 of [true, false]) {
        const graph = hidden => buildFlowGraph({nodes, edges, level}, positions, new Set([stub]), hidden, {compactL2});
        const open = graph([]);
        const folded = graph(['drivers']);
        const card = folded.nodes.find(n => n.id === stub);
        assert.ok(card.selected && matchesNode(card, new Set(['B'])));
        const {incoming, outgoing, internal} = card.data.node;
        assert.deepStrictEqual([edgeCount(incoming), edgeCount(outgoing), edgeCount(internal)], [1, 8, 3]);
        assert.equal(folded.edges.length, 3);
        const c = folded.edges.find(e => e.target === 'C');
        const d = folded.edges.find(e => e.target === 'D');
        const back = folded.edges.find(e => e.source === 'C');
        assert.equal(c.source, stub);
        assert.equal(c.data.label, '7 条');
        assert.equal(d.data.label, '注册');
        assert.equal(d.data.edge.fromHandle, undefined);
        assert.equal(d.targetHandle, 'l');
        assert.equal(back.target, stub);
        assert.ok(matchesLink(c, (a, b) => a === 'B' && b === 'C'));
        assert.deepStrictEqual(resolveSelection(folded.nodes, folded.edges, {nodeIds: [stub], edgeIds: [c.id]}).source,
            {nodeIds:['A','B'], edgeIds:['a','b']});
        const focus = selectionScope(folded.edges, {nodeIds:[stub]});
        assert.equal(focus.roles.get('C'), 'both');
        assert.equal(focus.roles.get('D'), 'downstream');
        for (const flow of [[], [['B','C']]]) {
            const keys = sceneFlowKeysOf({sceneStep:{}, lifted:{flow}, sceneSyms:new Set(['B','C','D']), edges:folded.edges});
            assert.ok(keys.has(stub + '->C') && !keys.has(stub + '->D') && !keys.has('C->' + stub));
        }
        const [lit] = decorateSceneEdges([d], {flowKeys:new Set([stub + '->D']), animatedKeys:new Set(['A->D']), playing:true});
        assert.ok(lit.data.flow);
        const both = graph(['core', 'drivers']);
        assert.equal(both.edges.length, 2);
        assert.deepStrictEqual(both.edges.map(e => e.data.edge.n || 1).sort(), [1,8]);
        for (const view of [open, folded, both]) {
            const original = view.edges.flatMap(e => e.data.edge.members || [e.data.edge])
                .concat(view.nodes.flatMap(n => n.data.node.internal || []));
            assert.deepStrictEqual(original.map(e => e.id).sort(), edges.map(e => e.id).sort());
        }
        assert.deepStrictEqual(graph([]), open);
    }
    assert.equal(JSON.stringify({nodes, edges}), before);
    console.log('ok - fold keeps every directed endpoint, underlying edge, weight, scene and selection');
}

// ---- 4. expand / collapse is reversible and the expanded view is the old full wiring ----
{
    const compact = buildFlowEdges(model, POSITIONS, [], { compactL2: true }).map((edge) => [edge.id, edge.data.label]);
    const expanded = buildFlowEdges(model, POSITIONS, [], {});
    assert.strictEqual(expanded.length, model.edges.length, 'expanding shows every module edge');
    assert.deepStrictEqual(expanded.map((edge) => edge.id), model.edges.map((edge) => edge.id));
    assert.ok(!expanded.some((edge) => edge.id.startsWith('partition:')), 'the expanded view has no aggregation left');
    const collapsedAgain = buildFlowEdges(model, POSITIONS, [], { compactL2: true }).map((edge) => [edge.id, edge.data.label]);
    assert.deepStrictEqual(collapsedAgain, compact, 'collapse -> expand -> collapse is reversible');
    console.log('ok - L2 partition view expands and collapses reversibly');
}

// ---- 5. pinned coordinates are never overwritten by the partition layout ----
{
    const pinned = new Map(MODULES.map((sym, index) => [sym, { x: 120 + index * 37, y: 80 + index * 53 }]));
    const layout = {};
    for (const [sym, point] of pinned) {
        layout[sym] = point;
    }
    const positions = new Map();
    applyModelLayout({ ...model, layout }, positions);
    for (const [sym, point] of pinned) {
        assert.deepStrictEqual(positions.get(sym), point, `${sym} keeps its pinned coordinate`);
    }
    for (const node of flowNodesOf(positions)) {
        assert.deepStrictEqual(node.position, pinned.get(node.id), `${node.id} renders at its pinned coordinate`);
    }
    const before = JSON.stringify([...positions.entries()].sort());
    buildFlowEdges(model, positions, [], { compactL2: true });
    buildFlowEdges(model, positions, [], {});
    clusterAreaNodes(flowNodesOf(positions));
    assert.strictEqual(JSON.stringify([...positions.entries()].sort()), before, 'switching the L2 view never moves a pinned card');
    console.log('ok - pinned L2 coordinates survive the partition layout and view toggles');
}

// ---- 6. the L2 view mode must not touch L0/L1 visuals ----
{
    const l0Model = { level: 0, nodes: l0.nodes, edges: l0.edges };
    const l0Positions = fullLayout(l0Model);
    const compact = buildFlowEdges(l0Model, l0Positions, [], { compactL2: true });
    const plain = buildFlowEdges(l0Model, l0Positions, [], {});
    assert.deepStrictEqual(
        compact.map((edge) => [edge.id, edge.type, edge.data.label, edge.data.lane]),
        plain.map((edge) => [edge.id, edge.type, edge.data.label, edge.data.lane]),
        'compactL2 is ignored outside L2',
    );
    const l1Entry = fixture.levels.find((entry) => entry.level === 1);
    const l1Model = { level: 1, nodes: l1Entry.nodes, edges: l1Entry.edges };
    const l1Positions = fullLayout(l1Model);
    assert.deepStrictEqual(
        buildFlowEdges(l1Model, l1Positions, [], { compactL2: true }).map((edge) => [edge.id, edge.type, edge.data.label, edge.data.lane]),
        buildFlowEdges(l1Model, l1Positions, [], {}).map((edge) => [edge.id, edge.type, edge.data.label, edge.data.lane]),
        'compactL2 is ignored outside L2 (L1 checked too)',
    );
    console.log('ok - the L2 partition view leaves L0/L1 wiring untouched');
}

// ---- 7. the fixture pins concrete geometry, not just summary numbers (B2 route fingerprints) ----
{
    assert.deepStrictEqual(l2.positions['group:mod-host'], [170, 363], 'L2 host module frozen reference position is pinned in the fixture');
    assert.strictEqual(Object.keys(l2.positions).length, 5, 'all five L2 modules have a pinned position');
    assert.strictEqual(l2.edges.length, 6, 'the L2 fixture pins the six module edges');

    const l0Model = { level: 0, nodes: l0.nodes, edges: l0.edges };
    const l0ById = new Map(buildFlowEdges(l0Model, fullLayout(l0Model), []).map((edge) => [edge.id, edge]));
    const showEdge = l0ById.get('edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::show');
    assert.deepStrictEqual(showEdge.data.route, { kind: 'around', h1: 372, h2: 732, xv: -30, sx: 0, tx: 14 });
    assert.deepStrictEqual([showEdge.sourceHandle, showEdge.targetHandle], ['b', 'b']);

    const l1Entry = fixture.levels.find((entry) => entry.level === 1);
    const l1Model = { level: 1, nodes: l1Entry.nodes, edges: l1Entry.edges };
    const l1ById = new Map(buildFlowEdges(l1Model, fullLayout(l1Model), []).map((edge) => [edge.id, edge]));
    const hostLink = l1ById.get('agg:group:g-host->group:g-canvas-model');
    // g-host's four outgoing links leave on one bus: shared first corridor line and shared
    // port stub, so the fan-out reads as one stem with branches.
    assert.deepStrictEqual(hostLink.data.route, { kind: 'around', h1: 26, h2: 840, xv: -30, sx: 0, tx: 0 });
    console.log('ok - fixture and L0/L1 route fingerprints are pinned');
}
