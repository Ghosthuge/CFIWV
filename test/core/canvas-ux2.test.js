// test/core/canvas-ux2.test.js
// UX round 2 acceptance, pure/host-free side:
//   1. every level draws titled band panels (L0 block / L1 module / L2 layer) and the old
//      floating `clusterLabelNodes` title is gone;
//   2. folding a band keeps its title panel on every level (the double-click target);
//   3. the current scene step's lines get a bright class + accent and every other line is
//      dimmed — an internal step (no edges) leaves them all dim, which is honest;
//   4. selection lights the selected edge itself, not only a selected node's lines;
//   5. the 「打开图」 request picks the right dressing/level default;
//   6. the old "click the pane -> exit the scene" wiring cannot come back.
// The browser-level checks (pause keeps the scene, collapsible 内容, real DOM classes) live
// in scripts/interaction-smoke.mjs.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const canvasDir = path.join(REPO, 'media', 'canvas');
const model = require(path.join(canvasDir, 'model.js'));
const highlight = require(path.join(canvasDir, 'sceneHighlight.js'));
const fixture = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'canvas-layout-baseline.json'), 'utf8'));

function scene(level) {
    return fixture.levels.find((entry) => entry.level === level);
}

function flowFor(entry, hidden = []) {
    const positions = new Map(Object.entries(entry.positions).map(([sym, point]) => [sym, { x: point[0], y: point[1] }]));
    const canvasModel = { level: entry.level, nodes: entry.nodes, edges: entry.edges };
    return { positions, canvasModel, flowNodes: model.buildFlowNodes(canvasModel, positions, new Set(), hidden) };
}

// ---- 1. band panels at every level; no floating label ----------------------------------
{
    const expected = {
        0: { areas: 12, unit: '个函数' },
        1: { areas: 5, unit: '个构件' },
        2: { areas: 3, unit: '个模块' },
    };
    for (const level of [0, 1, 2]) {
        const entry = scene(level);
        const areas = model.clusterAreaNodes(flowFor(entry).flowNodes);
        const wanted = expected[level];
        assert.strictEqual(areas.length, wanted.areas, `L${level} has one panel per band`);
        const ids = new Set();
        for (const area of areas) {
            assert.strictEqual(area.type, 'cfBandArea', 'the panel is the cfBandArea node type');
            assert.ok(area.data && area.data.band && area.data.band.title, `L${level} panel carries its title`);
            assert.strictEqual(area.data.unit, wanted.unit, `L${level} panel counts its own kind of card`);
            assert.strictEqual(area.data.folded, false, 'nothing is folded by default');
            assert.strictEqual(area.style.pointerEvents, 'none', 'the panel surface never eats a pan/box-select');
            assert.ok(Number.isFinite(area.position.x) && Number.isFinite(area.position.y));
            assert.ok(area.width > 0 && area.height > 0, 'explicit size keeps the panel visible');
            ids.add(area.data.band.id);
        }
        assert.strictEqual(ids.size, areas.length, `L${level} draws each band exactly once`);
    }
    // The old mechanism is fully removed, not merely unused.
    assert.strictEqual(typeof model.clusterLabelNodes, 'undefined', 'clusterLabelNodes is gone from the model');
    const css = fs.readFileSync(path.join(canvasDir, 'canvas.css'), 'utf8');
    assert.ok(!css.includes('.cf-cluster-label {'), 'the floating label style is gone from canvas.css');
    const app = fs.readFileSync(path.join(canvasDir, 'app.jsx'), 'utf8');
    assert.ok(!app.includes('clusterLabelNodes'), 'app.jsx no longer composes floating band labels');
    assert.ok(!app.includes('ClusterLabel'), 'the floating label node component is not registered');
    console.log('ok - band panels at every level, no floating band label');
}

// ---- 2. a folded band keeps its panel (double-click target) ------------------------------
{
    const cases = [
        [0, 'g-entry'],
        [1, 'mod-host'],
        [2, 'layer:feature'],
    ];
    for (const [level, bandId] of cases) {
        const entry = scene(level);
        const flowNodes = model.buildFlowNodes({ level, nodes: entry.nodes, edges: entry.edges }, flowFor(entry).positions, new Set(), [bandId]);
        const areas = model.clusterAreaNodes(flowNodes);
        assert.strictEqual(areas.length, 3 + (level === 0 ? 9 : level === 1 ? 2 : 0), `L${level}: folding hides cards, never panels`);
        const folded = areas.filter((area) => area.data.folded);
        assert.strictEqual(folded.length, 1, `L${level}: only the folded band is marked folded`);
        assert.strictEqual(folded[0].data.band.id, bandId);
        assert.ok(folded[0].data.count >= 1, 'the folded panel keeps the member count');
    }
    console.log('ok - a folded band keeps its title panel on L0/L1/L2');
}

// ---- 3. scene step lines: bright + flowing, everything else dim -------------------------
const A = 'function:src/a.ts:a';
const B = 'function:src/a.ts:b';
const C = 'function:src/a.ts:c';

function canvasEdges() {
    const make = (id, source, target) => ({
        id,
        source,
        target,
        className: 'cf-edge cf-edge-manual',
        style: { stroke: '#8b95a7', strokeWidth: 1.4, fill: 'none' },
        markerEnd: { type: 'ArrowClosed', color: '#8b95a7' },
        data: { label: '调用' },
    });
    return [make('e1', A, B), make('e2', B, C)];
}

{
    const edges = canvasEdges();
    const sceneStep = { syms: [A, B], level: 0, flow: [[A, B]] };
    const lifted = { level: 0, syms: [A, B], flow: [[A, B]], animated: [[A, B]], internal: 0, unanimated: 0, unmapped: 0, liftable: true };
    const keys = highlight.sceneFlowKeysOf({ sceneStep, lifted, sceneSyms: new Set([A, B]), edges });
    assert.deepStrictEqual([...keys], [`${A}->${B}`], 'the explicit flow pair owns its line');

    const paused = highlight.decorateSceneEdges(edges, {
        flowKeys: keys,
        animatedKeys: highlight.animatedKeysOf(lifted),
        playing: false,
    });
    assert.ok(paused[0].className.includes('cf-scene-edge'), 'the current step line carries cf-scene-edge');
    assert.ok(!paused[0].className.includes('cf-scene-flow'), 'a paused step does not animate');
    assert.strictEqual(paused[0].style.stroke, highlight.SCENE_STROKE, 'the line gets the bright accent');
    assert.ok(paused[0].style.strokeWidth >= 3, 'the line gets a visible width');
    assert.strictEqual(paused[0].markerEnd.color, highlight.SCENE_STROKE, 'the arrowhead follows the line');
    assert.ok(paused[1].className.includes('cf-scene-dim'), 'an unrelated line is dimmed');
    assert.strictEqual(paused[1].data.dimmed, true, 'its label dims too');
    assert.strictEqual(paused[1].style.stroke, '#8b95a7', 'dimming does not repaint the line');

    const playing = highlight.decorateSceneEdges(edges, {
        flowKeys: keys,
        animatedKeys: highlight.animatedKeysOf(lifted),
        playing: true,
    });
    assert.ok(playing[0].className.includes('cf-scene-flow'), 'a real pair flows while playing');
    assert.strictEqual(playing[0].data.flow, true);

    // An internal step names one symbol and no flow: every line recedes, none is invented.
    const internalKeys = highlight.sceneFlowKeysOf({
        sceneStep: { syms: [A], level: 0, flow: [] },
        lifted: { level: 0, syms: [A], flow: [], animated: [], internal: 0, unanimated: 0, unmapped: 0, liftable: true },
        sceneSyms: new Set([A]),
        edges,
    });
    assert.strictEqual(internalKeys.size, 0, 'an internal step owns no line');
    const dimOnly = highlight.decorateSceneEdges(edges, { flowKeys: internalKeys, playing: true });
    assert.ok(dimOnly.every((edge) => edge.className.includes('cf-scene-dim')), 'internal step: every line is background');

    // No scene at all: decoration is identity (the idle canvas keeps its own colours).
    assert.strictEqual(highlight.decorateSceneEdges(edges, { flowKeys: null }), edges);
    console.log('ok - current-step lines are bright (and flow while playing), others dim');
}

// ---- 4. a collapsed partition edge still shows the step's line --------------------------
{
    const bundle = {
        id: 'partition:layer',
        source: A,
        target: C,
        className: 'cf-edge cf-edge-bundle',
        style: { stroke: '#b68cff', strokeWidth: 1.6, fill: 'none' },
        data: { summary: true, members: [{ from: A, to: B }, { from: C, to: B }] },
    };
    const keys = highlight.sceneFlowKeysOf({
        sceneStep: { syms: [A, B], level: 2, flow: [[A, B]] },
        lifted: { flow: [[A, B]], animated: [] },
        sceneSyms: new Set([A, B]),
        edges: [bundle],
    });
    assert.ok(keys.has(`${A}->${C}`), 'the aggregate that contains the step pair lights up');
    const decorated = highlight.decorateSceneEdges([bundle], { flowKeys: keys, playing: true });
    assert.ok(decorated[0].className.includes('cf-scene-edge'));
    assert.ok(!decorated[0].className.includes('cf-scene-flow'), 'a summary line never flows');
    console.log('ok - L2 aggregate link lights when the step edge lives inside it');
}

// ---- 5. selection lights the selected edge itself ---------------------------------------
{
    const edges = canvasEdges();
    const fromNode = highlight.selectionScope(edges, { nodeIds: [A] });
    assert.deepStrictEqual([...fromNode.related], ['e1'], 'a selected node relates to its own lines');
    assert.deepStrictEqual([...fromNode.roles], [[A, 'selected'], [B, 'downstream']], 'stop after one hop');
    const ownEdge = highlight.selectionScope(edges, { edgeIds: ['e2'] });
    assert.deepStrictEqual([...ownEdge.related], ['e2'], 'a selected edge relates to itself');
    assert.deepStrictEqual([...ownEdge.roles], [[B, 'source'], [C, 'target']]);
    assert.strictEqual(highlight.selectionScope(edges, {}), null, 'nothing selected = no overlay');
    const mixed = highlight.selectionScope(edges, { nodeIds: [A], edgeIds: ['e1'] });
    assert.strictEqual(mixed.roles.get(B), 'downstream');
    const chain = highlight.selectionScope(edges, { edgeIds: ['e1', 'e2'] });
    assert.deepStrictEqual([...chain.roles], [[A, 'upstream'], [B, 'both'], [C, 'downstream']]);
    const cycle = highlight.selectionScope([...edges, {id:'back', source:B, target:A}], {nodeIds:[B]});
    assert.strictEqual(cycle.roles.get(A), 'both');
    assert.strictEqual(cycle.roles.get(C), 'downstream');
    const bundle = { id:'p', source:B, target:C, data:{edge:{members:[{from:A,to:C},{from:B,to:C}]}} };
    const wire = highlight.selectionScope([bundle], {edgeIds:['p']});
    assert.deepStrictEqual([...wire.roles], [[A,'source'],[C,'target'],[B,'source']]);
    const projected = highlight.selectionScope([bundle], {nodeIds:[A]});
    assert.deepStrictEqual([...projected.related], ['p']);
    assert.deepStrictEqual([...projected.roles], [[A,'selected'],[C,'downstream']]);
    const muted = highlight.decorateRelatedEdges(edges, fromNode.related, true);
    assert.strictEqual(muted.length, 2, 'the dim line remains clickable');
    assert.strictEqual(muted[1].data.dimmed, true);
    assert.strictEqual(edges[1].data.dimmed, undefined, 'the base edge is unchanged');

    const decorated = highlight.decorateRelatedEdges(edges, fromNode.related);
    assert.ok(decorated[0].className.includes('cf-edge-related'));
    assert.strictEqual(decorated[0].style.stroke, highlight.RELATED_STROKE);
    assert.ok(decorated[0].style.strokeWidth >= 3.2);
    assert.strictEqual(decorated[0].markerEnd.color, highlight.RELATED_STROKE);
    assert.deepStrictEqual(decorated[1], edges[1], 'unrelated lines are untouched');
    console.log('ok - selected edges and selected nodes both light their lines');
}

// ---- 6. the 「打开图」 request ---------------------------------------------------------
{
    assert.deepStrictEqual(highlight.stepViewRequest({ level: 0, syms: [A] }, [], 0), { kind: 'swimlane' }, 'L0 defaults to lanes');
    assert.deepStrictEqual(highlight.stepViewRequest({ level: 1, syms: ['group:g'] }, [], 1), { kind: 'swimlane' }, 'L1 defaults to lanes');
    assert.deepStrictEqual(highlight.stepViewRequest({ level: 2, syms: ['group:m'] }, [], 2), { kind: 'framework' }, 'L2 defaults to the framework dressing');
    assert.deepStrictEqual(highlight.stepViewRequest({ level: 0, syms: [A], view: 'sequence' }, [], 0), { kind: 'sequence' }, 'a step naming a dressing keeps it');
    assert.deepStrictEqual(highlight.stepViewRequest({ level: 1, syms: ['group:g'], view: 'my-view' }, [{ id: 'my-view' }], 1), { viewId: 'my-view' }, 'an authored view is opened by id');
    assert.deepStrictEqual(highlight.stepViewRequest({ level: 1, syms: ['group:g'], view: 'ghost' }, [], 1), { kind: 'swimlane' }, 'a dangling view id falls back to a dressing');
    assert.strictEqual(highlight.stepViewRequest(null, [], 0), null, 'no step = no request');

    assert.deepStrictEqual(highlight.viewKindsFor(0), ['sequence', 'swimlane', 'callflow'], 'L0/L1 offer three dressings');
    assert.ok(highlight.viewKindsFor(2).includes('framework'), 'L2 offers the framework dressing');
    console.log('ok - 打开图 picks the current step dressing and level default');
}

// ---- 7. the pane-click exit regression is gone ------------------------------------------
{
    const app = fs.readFileSync(path.join(canvasDir, 'app.jsx'), 'utf8');
    assert.ok(!app.includes('onPaneClick={() => scenePlayer && exitScene()}'), 'clicking the pane no longer exits the scene');
    assert.ok(!/onPaneClick=\{[^}]*exitScene/.test(app), 'no pane-click handler calls exitScene');
    assert.ok(app.includes('const exitScene = useCallback'), 'Esc / the 退出 button still exit explicitly');
    // The pause branch flips playing and nothing else: the scene object survives a pause.
    const pause = app.match(/if \(current\.playing\)\s*\{?\s*return \{ \.\.\.current, playing: false \};/);
    assert.ok(pause, 'the pause key only sets playing:false');
    console.log('ok - pane clicks never exit a scene; pause only pauses');
}
