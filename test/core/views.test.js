'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const {
    VIEWS_SCHEMA, VIEW_MAX_NODES, VIEW_RULES, validateViews, isViewsSchema,
    loadViews, viewsPath, frameUnionSyms, implicitViewForStep, checkSceneViews, VIEW_DEF_KINDS,
} = require('../../src/core/views.ts');
const { projectView } = require('../../src/core/viewProject.ts');

function model(level, nodes, edges, allGroups) {
    return {
        schema: 'cfiwv-canvas/1', level, crumbs: [],
        nodes: nodes.map((sym) => ({ sym, label: sym, kind: sym.split(':')[0], level })),
        edges: edges.map(([from, to]) => ({ from, to, kind: 'call' })),
        layout: {},
        allGroups: allGroups || [],
    };
}

const l0 = model(0, ['function:a.cpp:foo', 'function:a.cpp:bar', 'method:b.cpp:Baz::qux'], [
    ['function:a.cpp:foo', 'function:a.cpp:bar'],
]);
const l1 = model(1, ['group:g-run', 'group:g-io'], [['group:g-run', 'group:g-io']], [
    { id: 'g-run', title: 'run', level: 1 }, { id: 'g-io', title: 'io', level: 1 },
]);
const l2 = model(2, ['group:m-core', 'group:m-host'], [['group:m-host', 'group:m-core']], [
    { id: 'm-core', title: 'core', level: 2 }, { id: 'm-host', title: 'host', level: 2 },
]);

function doc(views) { return { schema: VIEWS_SCHEMA, views }; }
const code = (report, want) => report.issues.filter((item) => item.code === want).length;

// 1. schema
assert.strictEqual(isViewsSchema(doc([])), true);
assert.strictEqual(isViewsSchema({ schema: 'cfiwv-views/2' }), false);
assert.strictEqual(code(validateViews({}, {}), 'VIEWS-SCHEMA'), 1);

// 2. valid views of every kind, plus framework on level 2 only
const good = doc([
    { id: 'seq-start', title: '启动时序', level: 0, kind: 'sequence', nodes: ['function:a.cpp:foo', 'function:a.cpp:bar'], edges: [['function:a.cpp:foo', 'function:a.cpp:bar']] },
    { id: 'call-start', title: '启动调用流', level: 0, kind: 'callflow', nodes: ['function:a.cpp:foo', 'method:b.cpp:Baz::qux'] },
    { id: 'lane-build', title: '构建泳道', level: 1, kind: 'swimlane', nodes: ['group:g-run', 'group:g-io'] },
    { id: 'frame-modules', title: '模块框架', level: 2, kind: 'framework', nodes: ['group:m-host', 'group:m-core'] },
]);
const report = validateViews({ 0: l0, 1: l1, 2: l2 }, good);
assert.strictEqual(report.views.length, 4);
assert.deepStrictEqual(report.views.map((view) => view.id), ['seq-start', 'call-start', 'lane-build', 'frame-modules']);
assert.strictEqual(report.issues.filter((item) => item.severity === 'error').length, 0, JSON.stringify(report.issues));
assert.deepStrictEqual(VIEW_DEF_KINDS, ['sequence', 'swimlane', 'callflow', 'framework']);

// A task projection can sit beside the canonical framework without becoming the
// default overview. `basis` keeps the relationship explicit and machine-checkable.
const roles = validateViews({ 2: l2 }, doc([
    { id: 'arch', title: '真实架构', level: 2, kind: 'framework', role: 'architecture', nodes: ['group:m-host', 'group:m-core'] },
    { id: 'driver-start', title: '驱动启动', level: 2, kind: 'framework', role: 'perspective', basis: 'arch', nodes: ['group:m-host', 'group:m-core'] },
]));
assert.strictEqual(roles.views[1].role, 'perspective');
assert.strictEqual(roles.views[1].basis, 'arch');
assert.strictEqual(roles.issues.filter((item) => item.severity === 'error').length, 0);
const missingBasis = validateViews({ 2: l2 }, doc([
    { id: 'task', title: '任务视角', level: 2, kind: 'framework', role: 'perspective', basis: 'missing', nodes: ['group:m-host'] },
]));
assert.ok(code(missingBasis, 'VIEW-BAD-BASIS') >= 1);

// 3. framework is level-2 only
const badFramework = validateViews({ 0: l0 }, doc([{ id: 'x', title: 'x', level: 0, kind: 'framework', nodes: ['function:a.cpp:foo'] }]));
assert.strictEqual(code(badFramework, 'VIEW-FRAMEWORK-LEVEL'), 1);

// Project-specific layout references existing modules and cannot silently lose or clone one.
{
    const [a,b] = ['group:m-host', 'group:m-core'];
    const checkGrid = (grid, kind = 'framework') => validateViews({ 2: l2 },
        doc([{ id:'grid', title:'共享核心', level:2, kind, nodes:[a,b], layout:{grid} }]));
    const valid = [[a,b],[a]];
    assert.deepStrictEqual(checkGrid(valid).views[0].layout.grid, valid);
    assert.deepStrictEqual(checkGrid(valid).issues, []);
    assert.deepStrictEqual(checkSceneViews([],checkGrid(valid).views), []);
    for (const grid of [[],[[]],[[a]],[[a,b,b]],[[a],[b],[a]],[[a,b,'group:missing']],['bad']]) {
        const result = checkGrid(grid);
        assert.strictEqual(result.views.length, 0);
        assert.ok(result.issues.some(i => i.code === 'VIEW-BAD-GRID' && i.severity === 'error'));
    }
    assert.strictEqual(checkGrid(valid, 'sequence').views.length, 0);
}

// 4. nodes: unknown / dup / too many / empty
const unknownNode = validateViews({ 0: l0 }, doc([{ id: 'u', title: 'u', level: 0, kind: 'sequence', nodes: ['function:a.cpp:nope'] }]));
assert.strictEqual(code(unknownNode, 'VIEW-UNKNOWN-NODE'), 1);
assert.strictEqual(unknownNode.views.length, 0);
assert.strictEqual(unknownNode.rejected.length, 1);

const dupNode = validateViews({ 0: l0 }, doc([{ id: 'd', title: 'd', level: 0, kind: 'sequence', nodes: ['function:a.cpp:foo', 'function:a.cpp:foo'] }]));
assert.strictEqual(code(dupNode, 'VIEW-DUP-NODE'), 1);

const many = Array.from({ length: VIEW_MAX_NODES + 1 }, (_, index) => `function:a.cpp:f${index}`);
const tooMany = validateViews({ 0: l0 }, doc([{ id: 'm', title: 'm', level: 0, kind: 'sequence', nodes: many }]));
assert.strictEqual(code(tooMany, 'VIEW-TOO-MANY-NODES'), 1);

const emptyNodes = validateViews({ 0: l0 }, doc([{ id: 'e', title: 'e', level: 0, kind: 'sequence', nodes: [] }]));
assert.strictEqual(code(emptyNodes, 'VIEW-NO-NODES'), 1);

// 5. edges must be real and inside the node set
const ghostEdge = validateViews({ 0: l0 }, doc([{
    id: 'g', title: 'g', level: 0, kind: 'callflow',
    nodes: ['function:a.cpp:foo', 'function:a.cpp:bar'],
    edges: [['function:a.cpp:bar', 'function:a.cpp:foo']],
}]));
assert.ok(code(ghostEdge, 'VIEW-EDGE-UNKNOWN') >= 1, 'direction matters: bar->foo is not an edge');

const outsideEdge = validateViews({ 0: l0 }, doc([{
    id: 'o', title: 'o', level: 0, kind: 'callflow',
    nodes: ['function:a.cpp:foo'],
    edges: [['function:a.cpp:foo', 'function:a.cpp:bar']],
}]));
assert.ok(code(outsideEdge, 'VIEW-EDGE-UNKNOWN') >= 1);

// 6. coordinates are rejected, note/level/kind/title validation
const withCoord = validateViews({ 0: l0 }, doc([{
    id: 'c', title: 'c', level: 0, kind: 'sequence', nodes: ['function:a.cpp:foo'],
    layout: { nodes: [{ sym: 'function:a.cpp:foo', x: 10, y: 20 }] },
}]));
assert.strictEqual(code(withCoord, 'VIEW-ABS-COORD'), 1);
assert.strictEqual(withCoord.views.length, 0);

const shapes = validateViews({ 0: l0 }, doc([
    { id: 'level3', title: 'l', level: 3, kind: 'sequence', nodes: ['function:a.cpp:foo'] },
    { id: 'kind', title: 'k', level: 0, kind: 'pie', nodes: ['function:a.cpp:foo'] },
    { id: 'notitle', level: 0, kind: 'sequence', nodes: ['function:a.cpp:foo'] },
    { id: 'bad id', title: 'b', level: 0, kind: 'sequence', nodes: ['function:a.cpp:foo'] },
    { id: 'dup', title: 'a', level: 0, kind: 'sequence', nodes: ['function:a.cpp:foo'] },
    { id: 'dup', title: 'b', level: 0, kind: 'sequence', nodes: ['function:a.cpp:foo'] },
]));
assert.strictEqual(code(shapes, 'VIEW-BAD-LEVEL'), 1);
assert.strictEqual(code(shapes, 'VIEW-BAD-KIND'), 1);
assert.strictEqual(code(shapes, 'VIEW-NO-TITLE'), 1);
assert.strictEqual(code(shapes, 'VIEW-BAD-ID'), 1);
assert.strictEqual(code(shapes, 'VIEW-DUP-ID'), 1);

// 7. missing model → warn, view kept
const noModel = validateViews({}, doc([{ id: 'w', title: 'w', level: 1, kind: 'swimlane', nodes: ['group:g-run'] }]));
assert.strictEqual(code(noModel, 'VIEW-NO-MODEL'), 1);
assert.strictEqual(noModel.views.length, 1);

// 8. file IO + yaml error
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-views-'));
fs.mkdirSync(path.join(root, '.cfiwv'));
assert.strictEqual(loadViews(root).doc, undefined);
fs.writeFileSync(viewsPath(root), `schema: ${VIEWS_SCHEMA}\nviews:\n  - id: a\n    title: A\n    level: 0\n    kind: sequence\n    nodes: [function:a.cpp:foo]\n`);
const loaded = loadViews(root);
assert.ok(isViewsSchema(loaded.doc));
assert.strictEqual(validateViews({ 0: l0 }, loaded.doc).views.length, 1);
fs.writeFileSync(viewsPath(root), 'views: [\n');
assert.ok(loadViews(root).error, 'broken yaml reports a line/column error');

// 9. frame union + implicit view + scene consistency
const scene = {
    id: 'play', title: '播放', intervalMs: 3000,
    frames: [{ id: 'f0', level: 0, from: 0, count: 2 }, { id: 'f1', level: 1, from: 2, count: 1 }],
    steps: [
        { index: 0, sceneId: 'play', level: 0, kind: 'internal', title: 'a', syms: ['function:a.cpp:foo'], flow: [], intervalMs: 3000 },
        { index: 1, sceneId: 'play', level: 0, kind: 'flow', title: 'b', syms: ['function:a.cpp:bar'], flow: [['function:a.cpp:foo', 'function:a.cpp:bar']], intervalMs: 3000 },
        { index: 2, sceneId: 'play', level: 1, kind: 'flow', title: 'c', syms: ['group:g-run'], flow: [], intervalMs: 3000, view: 'swimlane' },
    ],
};
assert.deepStrictEqual(frameUnionSyms(scene, 1), ['function:a.cpp:foo', 'function:a.cpp:bar']);
const implicit = implicitViewForStep(scene, 2);
assert.strictEqual(implicit.id, 'implicit-play-2');
assert.strictEqual(implicit.level, 1);
assert.deepStrictEqual(implicit.nodes, ['group:g-run']);

const consistent = checkSceneViews([scene], [{ ...implicit, id: 'lane-build', nodes: ['group:g-run', 'group:g-io'] }]);
assert.strictEqual(consistent.filter((item) => item.code === 'SCENE-VIEW-FOCUS').length, 0);

const legacy = checkSceneViews([scene], []);
assert.strictEqual(code({ issues: legacy }, 'SCENE-VIEW-LEGACY'), 1);

const badRef = checkSceneViews([{ ...scene, views: ['nope', 'nope'] }], []);
assert.ok(code({ issues: badRef }, 'SCENE-VIEW-UNKNOWN') >= 1);
assert.strictEqual(code({ issues: badRef }, 'SCENE-VIEWS-DUP'), 1);

const wrongLevel = checkSceneViews([{ ...scene, steps: [{ ...scene.steps[2], view: 'frame-modules' }] }], [
    { id: 'frame-modules', title: 'm', level: 2, kind: 'framework', nodes: ['group:m-core'], edges: [] },
]);
assert.strictEqual(code({ issues: wrongLevel }, 'SCENE-VIEW-LEVEL'), 1);

// 10. rules table is complete and consistent
const seenCodes = new Set();
for (const rule of VIEW_RULES) {
    assert.ok(/^[A-Z][A-Z0-9-]*$/.test(rule.code), rule.code);
    assert.ok(rule.fix && rule.fix.length > 4, rule.code);
    assert.ok(!seenCodes.has(rule.code), `duplicate rule ${rule.code}`);
    seenCodes.add(rule.code);
}
assert.ok(seenCodes.size >= 26, `expected >= 26 rules, got ${seenCodes.size}`);

console.log('OK views: schema, node/edge validation, coordinates, framework level, frame union, implicit views, scene refs, rules');

// ---- projectView: one node set, several dressings --------------------------------
const viewL1 = {
    id: 'v-run', title: 'run pipeline', level: 1, kind: 'swimlane', source: 'hand',
    nodes: ['group:g-run', 'group:g-io'], edges: [['group:g-run', 'group:g-io']],
};
const swim = projectView(l1, viewL1);
const seq = projectView(l1, viewL1, 'sequence');
const flow = projectView(l1, viewL1, 'callflow');
const ids = (spec) => spec.nodes.map((n) => n.id).sort();
assert.deepStrictEqual(ids(swim), ids(seq), 'switching the dressing must not change the node set');
assert.deepStrictEqual(ids(swim), ids(flow), 'callflow keeps the same nodes');
assert.strictEqual(swim.kind, 'swimlane');
assert.strictEqual(seq.kind, 'sequence');
assert.strictEqual(flow.kind, 'callflow');
assert.deepStrictEqual(swim.edges.map((e) => [e.from, e.to]), [['group:g-run', 'group:g-io']]);

const viewL2 = { id: 'v-fw', title: 'framework', level: 2, kind: 'framework', source: 'hand', nodes: ['group:m-host', 'group:m-core'], edges: [] };
const fw = projectView(l2, viewL2);
assert.strictEqual(fw.kind, 'swimlane', 'framework falls back to the band dressing');

const timeline = projectView(l2, viewL2, 'sequence');
assert.strictEqual(timeline.edges.length, 0);
assert(timeline.issues.some(i => i.code === 'VIEW-NO-SEQUENCE'));
const noEdges = projectView(l2, { ...viewL2, edges: [] });
assert.deepStrictEqual(noEdges.edges.map((e) => [e.from, e.to]), [['group:m-host', 'group:m-core']]);

console.log('OK views projectView: same node set across dressings, framework fallback, edges from model');
