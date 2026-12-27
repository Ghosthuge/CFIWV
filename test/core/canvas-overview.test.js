// sceneOverview: the 「图」 dock shows the WHOLE scene at one layer while a scene plays.
//
// The overview is a projection, not a second source of truth, so these tests pin:
//   - the node set is the union of every step's symbols at the current layer (in playback
//     order), NOT the current step's subset;
//   - edges are the steps' explicit flow plus the real canvas edges between those nodes;
//   - steps authored on another layer are lifted through model.liftIndex, and symbols that
//     cannot be mapped are skipped + reported instead of invented;
//   - the dressing (swimlane / sequence / callflow / framework) never changes the node set;
//   - `stepIndexOfSym` finds the FIRST step that talks about a node (used by the paused
//     click-to-jump interaction).
const assert = require('assert');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const overview = require(path.join(REPO, 'src', 'core', 'sceneOverview.ts'));
const { projectStep } = require(path.join(REPO, 'src', 'core', 'viewProject.ts'));

const fn = (sym, label, module) => ({
    sym,
    label,
    baseLabel: label,
    kind: 'function',
    level: 0,
    band: { id: module, title: module.toUpperCase() },
    ancestors: [{ level: 1, id: module, title: module.toUpperCase() }],
    inEdges: 0,
    outEdges: 0,
});
const grp = (id, title) => ({
    sym: `group:${id}`,
    label: title,
    baseLabel: title,
    kind: 'group',
    level: 1,
    inEdges: 0,
    outEdges: 0,
});

const A = 'function:src/a.ts:a';
const B = 'function:src/a.ts:b';
const C = 'function:src/a.ts:c';
const D = 'function:src/b.ts:d';

const model = {
    schema: 'cfiwv-canvas/1',
    level: 0,
    nodes: [fn(A, 'a', 'g1'), fn(B, 'b', 'g1'), fn(C, 'c', 'g2'), fn(D, 'd', 'g2')],
    edges: [
        { id: `e:${A}->${B}`, from: A, to: B, kind: 'manual', label: '调用' },
        { id: `e:${B}->${C}`, from: B, to: C, kind: 'manual', label: '转交' },
        { id: `e:${C}->${D}`, from: C, to: D, kind: 'manual', label: '无关' },
    ],
    layout: {},
    allGroups: [
        { id: 'g1', title: 'G1', level: 1 },
        { id: 'g2', title: 'G2', level: 1 },
    ],
    stats: { nodes: 4, edges: 3, groups: 2, ungrouped: 0 },
    liftIndex: { [A]: { 1: 'g1' }, [B]: { 1: 'g1' }, [C]: { 1: 'g2' }, [D]: { 1: 'g2' } },
};

const step = (over) =>
    Object.assign(
        {
            index: 0,
            sceneId: 's1',
            frameId: 'f0',
            frameTitle: '帧',
            level: 0,
            kind: 'internal',
            title: '一步',
            syms: [],
            flow: [],
            intervalMs: 3000,
        },
        over,
    );

const scene = {
    id: 's1',
    title: '打开流程',
    subtitle: '三步',
    steps: [
        step({ index: 0, title: '入口', syms: [A], flow: [] }),
        step({ index: 1, title: 'a 调 b', kind: 'flow', syms: [A, B], flow: [[A, B]] }),
        step({ index: 2, title: 'b 转 c', kind: 'flow', syms: [B, C], flow: [[B, C]] }),
    ],
};

// ---- 1. dressings: framework only at L2, junk falls back to the level default ---------
{
    assert.deepStrictEqual(overview.overviewKindsFor(0), ['sequence', 'swimlane', 'callflow']);
    assert.deepStrictEqual(overview.overviewKindsFor(2), ['framework', 'swimlane', 'sequence', 'callflow']);
    assert.strictEqual(overview.overviewKindFor(0, 'framework'), 'swimlane', 'framework is L2-only');
    assert.strictEqual(overview.overviewKindFor(0, 'bogus'), 'swimlane', 'junk kind falls back');
    assert.strictEqual(overview.overviewKindFor(0, 'sequence'), 'sequence', 'a choice the level offers is kept');
    assert.strictEqual(overview.overviewKindFor(2, null), 'framework', 'L2 defaults to the framework dressing');
    assert.strictEqual(overview.overviewKindFor(2, 'sequence'), 'sequence', 'a hand-picked dressing wins at L2');
    assert.strictEqual(overview.overviewRenderKind('framework'), 'swimlane', 'framework draws with the lane renderer');
    assert.strictEqual(overview.overviewRenderKind('nope'), 'swimlane');
    console.log('ok - overview dressings: framework only at L2, junk never leaks');
}

// ---- 2. the node set is the union of the steps, not the current step -------------------
{
    const view = overview.buildSceneOverview(scene, model, 'swimlane');
    assert.strictEqual(view.nodes, 3, 'union of {A}, {A,B} and {B,C} is A+B+C');
    assert.deepStrictEqual(view.spec.nodes.map((node) => node.sym), [A, B, C], 'playback order is kept');
    assert.strictEqual(view.edges, 2, 'explicit step flows are the chain: A->B, B->C');
    assert.deepStrictEqual(
        view.spec.edges.map((edge) => edge.from + '->' + edge.to),
        [`${A}->${B}`, `${B}->${C}`],
        'the A->B flow is not duplicated by the real edge',
    );
    assert.ok(view.title.indexOf('打开流程') >= 0 && view.title.indexOf('全览') >= 0, 'the title names the scene overview');
    assert.ok(view.text.indexOf('flowchart') === 0, 'Mermaid text is produced locally');

    // Falsifiability: a per-step rebuild would show the current step's subset, which is
    // strictly smaller than the overview for at least two of the three steps.
    const stepCounts = scene.steps.map((entry) => projectStep(model, entry, 'swimlane').nodes.length);
    assert.deepStrictEqual(stepCounts, [1, 2, 2]);
    assert.ok(stepCounts.every((count) => count < view.nodes), 'overview is larger than every single step');
    assert.ok(projectStep(model, scene.steps[0], 'swimlane').edges.length < view.edges, 'and has more edges than step one');
    console.log('ok - overview = union of every step (nodes/edges larger than any single-step picture)');
}

// ---- 3. real canvas edges between the union nodes complete the chain -------------------
{
    // The scene names A and B and scripts no flow: the real A->B edge still draws the
    // chain (it exists on the canvas even when the author did not write the arrow).
    const wiringScene = {
        id: 's2',
        title: '真实调用链',
        steps: [step({ index: 0, title: '两端', kind: 'flow', syms: [A, B], flow: [] })],
    };
    const view = overview.buildSceneOverview(wiringScene, model, 'swimlane');
    assert.deepStrictEqual(view.spec.nodes.map((node) => node.sym), [A, B]);
    assert.deepStrictEqual(
        view.spec.edges.map((edge) => edge.from + '->' + edge.to),
        [A + '->' + B],
        'the real A->B edge fills in the chain',
    );
    // ...but only edges with BOTH ends inside the scene: C->D, B->C and D are not pulled in.
    assert.ok(view.spec.nodes.every((node) => node.sym !== C && node.sym !== D), 'unrelated nodes stay out');
    assert.ok(view.spec.edges.every((edge) => edge.to !== D), 'unrelated edge C->D stays out');
    assert.ok(view.edges > 0, 'the overview has the completing edge');
    console.log('ok - real canvas edges between the union nodes complete the chain (no stray nodes)');
}

// ---- 4. sequences / callflow keep the same node set -----------------------------------
{
    const swim = overview.buildSceneOverview(scene, model, 'swimlane');
    const seq = overview.buildSceneOverview(scene, model, 'sequence');
    const flow = overview.buildSceneOverview(scene, model, 'callflow');
    const syms = (view) => view.spec.nodes.map((node) => node.sym);
    assert.deepStrictEqual(syms(seq), syms(swim));
    assert.deepStrictEqual(syms(flow), syms(swim));
    assert.strictEqual(seq.kind, 'sequence');
    assert.strictEqual(seq.spec.kind, 'sequence');
    assert.strictEqual(flow.spec.kind, 'callflow');
    console.log('ok - every dressing projects the same node set');
}

{
    const repeated = { ...scene, steps: [
        scene.steps[0], scene.steps[1],
        step({ index: 2, syms: [C], title: '核对' }),
        step({ index: 3, syms: [A, B], kind: 'flow', flow: [[A, B], [A, B]], title: '重试' }),
    ] };
    const seq = overview.buildSceneOverview(repeated, model, 'sequence');
    assert.deepStrictEqual(seq.spec.edges.map(e => [e.stepIndex, e.from, e.to]), [
        [0,A,A], [1,A,B], [2,C,C], [3,A,B], [3,A,B],
    ]);
    assert.strictEqual(seq.text.split('重试').length, 3);
    const lifted = overview.buildSceneOverview(repeated, { ...model, level:1,
        nodes:[grp('g1','G1'),grp('g2','G2')], edges:[] }, 'sequence');
    assert.deepStrictEqual(lifted.spec.edges.map(e => e.stepIndex), [0,1,2,3,3]);
    assert(lifted.spec.edges.every(e => e.from === e.to));
    console.log('ok - timeline preserves repeats and internal actions without inventing static calls');
}

// ---- 5. cross-layer steps: lift real symbols, never invent nodes ----------------------
{
    const l1Model = {
        ...model,
        level: 1,
        nodes: [grp('g1', 'G1'), grp('g2', 'G2'), grp('g3', 'G3')],
        edges: [{ id: 'agg:g1->g2', from: 'group:g1', to: 'group:g2', kind: 'manual', label: '1 条' }],
        layout: {},
        allGroups: [
            { id: 'g1', title: 'G1', level: 1 },
            { id: 'g2', title: 'G2', level: 1 },
            { id: 'g3', title: 'G3', level: 1 },
        ],
    };
    // Same scene authored at L0, seen at L1: both steps lift to their groups.
    const liftedView = overview.buildSceneOverview(scene, l1Model, 'swimlane');
    assert.deepStrictEqual(liftedView.spec.nodes.map((node) => node.sym), ['group:g1', 'group:g2']);
    assert.strictEqual(liftedView.issues.some((issue) => issue.code === 'VIEW-OVERVIEW-OTHER-LEVEL'), true);
    assert.ok(liftedView.issues.every((issue) => issue.severity !== 'error'));

    // A step that already speaks in groups is used verbatim, and a group that does not
    // exist on this canvas is skipped (not drawn as a phantom node).
    const groupScene = {
        id: 's3',
        title: '组场景',
        steps: [
            step({ index: 0, level: 1, title: '真实组', syms: ['group:g1'], flow: [] }),
            step({ index: 1, level: 1, title: '缺失组', syms: ['group:ghost'], flow: [] }),
        ],
    };
    const groupView = overview.buildSceneOverview(groupScene, l1Model, 'swimlane');
    assert.deepStrictEqual(groupView.spec.nodes.map((node) => node.sym), ['group:g1'], 'ghost group is not drawn');
    assert.strictEqual(groupView.issues.some((issue) => issue.code === 'VIEW-OVERVIEW-OTHER-LEVEL'), false, 'same-level scene has no cross-layer issue');
    assert.strictEqual(groupView.issues.some((issue) => issue.code === 'VIEW-OVERVIEW-MISSING'), true, 'the skipped symbol is reported');
    console.log('ok - cross-layer steps lift through liftIndex; unmappable symbols are reported, not faked');
}

// ---- 6. stepIndexOfSym (paused click-to-jump) -----------------------------------------
{
    const steps = scene.steps;
    assert.strictEqual(overview.stepIndexOfSym(steps, B, { level: 0, model }), 1, 'B is first mentioned by step 2');
    assert.strictEqual(overview.stepIndexOfSym(steps, C, { level: 0, model }), 2, 'C is first mentioned by step 3');
    assert.strictEqual(overview.stepIndexOfSym(steps, A, { level: 0, model }), 0, 'A is first mentioned by step 1');
    assert.strictEqual(overview.stepIndexOfSym(steps, D, { level: 0, model }), -1, 'a node no step names does not jump');
    assert.strictEqual(overview.stepIndexOfSym(steps, '', { level: 0, model }), -1);
    assert.strictEqual(overview.stepIndexOfSym(null, A, { level: 0, model }), -1);
    // At L1 the same click matches the lifted group.
    const l1Steps = scene.steps.map((entry, index) => step({ index, level: 0, syms: entry.syms, flow: entry.flow }));
    const l1Model = { ...model, level: 1, nodes: [grp('g1', 'G1'), grp('g2', 'G2')] };
    assert.strictEqual(
        overview.stepIndexOfSym(l1Steps, 'group:g2', { level: 1, model: l1Model }),
        2,
        'group:g2 is first lifted from C (step 3)',
    );
    console.log('ok - stepIndexOfSym finds the first step naming a symbol (raw or lifted)');
}

// ---- 7. empty overview is honest ------------------------------------------------------
{
    const empty = overview.buildSceneOverview({ id: 'e', title: '空', steps: [] }, model, 'swimlane');
    assert.strictEqual(empty.nodes, 0);
    assert.strictEqual(empty.spec.issues.some((issue) => issue.code === 'VIEW-EMPTY-STEP'), true);
    assert.strictEqual(empty.issues.some((issue) => issue.code === 'VIEW-OVERVIEW-EMPTY'), true);
    assert.ok(empty.text.indexOf('flowchart') === 0, 'Mermaid still renders (empty note)');
    console.log('ok - an empty overview reports it instead of drawing a blank picture');
}

console.log('canvas-overview: all checks passed');
