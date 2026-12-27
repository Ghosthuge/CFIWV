'use strict';
// Frame-union diagrams: one click turns "what this frame talks about" into an authored view.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const {
    VIEWS_SCHEMA, VIEW_MAX_NODES, buildFrameView, viewYaml, appendView,
    defaultFrameKind, sanitizeViewId, uniqueViewId,
} = require('../../src/core/views.ts');

function node(sym, level) {
    return { sym, label: sym.split(':').pop(), kind: sym.split(':')[0], level, x: 0, y: 0 };
}
function model(level, syms, edges) {
    return {
        schema: 'cfiwv-canvas/1', level, crumbs: [],
        nodes: syms.map((sym) => node(sym, level)),
        edges: (edges || []).map(([from, to]) => ({ from, to, kind: 'call' })),
        layout: {},
        allGroups: [],
    };
}
function step(index, level, syms, flow, extra) {
    return {
        index, level, kind: syms.length > 1 ? 'flow' : 'internal', title: 'step-' + index,
        note: index === 1 ? '这一帧的说明' : '', syms, flow: flow || [], intervalMs: 3000, ...extra,
    };
}
function scene(steps, frames) {
    return {
        id: 'demo', title: '演示', intervalMs: 3000,
        frames: frames || [{ id: 'f0', level: steps[0].level, from: 0, count: steps.length }],
        steps,
    };
}

const A = 'group:g-host';
const B = 'group:g-core';
const C = 'function:src/a.cpp:boot';

// 1. union of the frame's steps, intersected with the level model, real edges only
{
    const steps = [step(0, 1, [A, B]), step(1, 1, [B])];
    const sc = scene(steps);
    const m = model(1, [A, B, 'group:unrelated'], [[A, B], [A, 'group:unrelated']]);
    const out = buildFrameView(sc, 0, m, {});
    assert.ok(out.view, 'expected a view');
    assert.deepStrictEqual(out.view.nodes, [A, B], 'frame union keeps order and drops unrelated nodes');
    assert.deepStrictEqual(out.view.edges, [[A, B]], 'only edges with both ends on the map');
    assert.strictEqual(out.view.level, 1);
    assert.strictEqual(out.view.kind, 'swimlane');
    assert.strictEqual(out.view.source, 'ai');
    assert.strictEqual(out.view.id, 'frame-demo-f0');
    assert.strictEqual(out.view.title, '演示 · 第 1 步');
    assert.strictEqual(out.issues.length, 0, JSON.stringify(out.issues));
}

// 2. L0 defaults to a call chain, L2 to the framework dressing
assert.strictEqual(defaultFrameKind(0), 'callflow');
assert.strictEqual(defaultFrameKind(1), 'swimlane');
assert.strictEqual(defaultFrameKind(2), 'framework');

// 3. missing symbols warn but the picture still gets made
{
    const sc = scene([step(0, 0, [C, 'function:gone.cpp:lost'])]);
    const out = buildFrameView(sc, 0, model(0, [C]));
    assert.ok(out.view);
    assert.deepStrictEqual(out.view.nodes, [C]);
    assert.ok(out.issues.some((i) => i.code === 'VIEW-FRAME-MISSING' && i.severity === 'warn'), 'expected VIEW-FRAME-MISSING');
}

// 4. nothing paintable is an error, no view
{
    const sc = scene([step(0, 0, ['function:gone.cpp:lost'])]);
    const out = buildFrameView(sc, 0, model(0, [C]));
    assert.strictEqual(out.view, undefined);
    assert.ok(out.issues.some((i) => i.code === 'VIEW-FRAME-EMPTY' && i.severity === 'error'));
}

// 5. too many nodes is an error (should be split into two pictures)
{
    const many = Array.from({ length: VIEW_MAX_NODES + 1 }, (_, i) => `function:big.cpp:f${i}`);
    const sc = scene([step(0, 0, many)]);
    const out = buildFrameView(sc, 0, model(0, many));
    assert.ok(out.issues.some((i) => i.code === 'VIEW-FRAME-TOO-MANY' && i.severity === 'error'));
}

// 6. bad kind is reported
{
    const sc = scene([step(0, 1, [A])]);
    const out = buildFrameView(sc, 0, model(1, [A]), { kind: 'pie' });
    assert.ok(out.issues.some((i) => i.code === 'VIEW-FRAME-BAD-KIND'));
}

// 7. explicit options win; a frame flow is painted only when the level model really has that edge
{
    const steps = [step(0, 1, [A, B], [[A, B]])];
    const out = buildFrameView(scene(steps), 0, model(1, [A, B], [[A, B]]), { id: 'My Own ID', title: 'T', kind: 'sequence', note: 'n' });
    assert.strictEqual(out.view.id, 'my-own-id');
    assert.strictEqual(out.view.kind, 'sequence');
    assert.strictEqual(out.view.title, 'T');
    assert.strictEqual(out.view.note, 'n');
    assert.deepStrictEqual(out.view.edges, [[A, B]], 'model-backed flow is painted');
}

// 8. ids
assert.strictEqual(sanitizeViewId('Frame demo/f0'), 'frame-demo-f0');
assert.strictEqual(sanitizeViewId('  ***  '), 'view');
assert.strictEqual(uniqueViewId(['a'], 'a'), 'a-2');
assert.strictEqual(uniqueViewId(['a', 'a-2'], 'a'), 'a-3');
assert.strictEqual(uniqueViewId([], 'a'), 'a');

// 9. viewYaml appends as a list item under views:, and parses back
{
    const sc = scene([step(0, 1, [A])]);
    const out = buildFrameView(sc, 0, model(1, [A]));
    const text = 'schema: ' + VIEWS_SCHEMA + '\nviews:\n' + viewYaml(out.view);
    const parsed = yaml.load(text);
    assert.strictEqual(parsed.schema, VIEWS_SCHEMA);
    assert.strictEqual(parsed.views.length, 1);
    assert.strictEqual(parsed.views[0].id, out.view.id);
    assert.deepStrictEqual(parsed.views[0].nodes, [A]);
}

// 10. appendView creates the file, appends without rewriting, and refuses duplicates
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-frame-'));
    const sc = scene([step(0, 1, [A])]);
    const first = buildFrameView(sc, 0, model(1, [A])).view;
    const one = appendView(root, first);
    assert.ok(one.written, one.error);
    assert.strictEqual(JSON.parse(JSON.stringify(appendView(root, first))).written, false, 'same id twice is refused');
    const second = buildFrameView(sc, 0, model(1, [A, B]), { id: 'second' }).view;
    assert.ok(appendView(root, second).written);
    const parsed = yaml.load(fs.readFileSync(path.join(root, '.cfiwv', 'views.yaml'), 'utf8'));
    assert.strictEqual(parsed.views.length, 2);
    assert.strictEqual(parsed.views[1].id, 'second');
    fs.rmSync(root, { recursive: true, force: true });
}

// 11. appendView refuses a foreign schema / missing views: list / broken yaml
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-frame-'));
    const view = buildFrameView(scene([step(0, 1, [A])]), 0, model(1, [A])).view;
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    const file = path.join(root, '.cfiwv', 'views.yaml');
    fs.writeFileSync(file, 'schema: something-else\nviews: []\n', 'utf8');
    assert.strictEqual(appendView(root, view).written, false);
    fs.writeFileSync(file, 'schema: ' + VIEWS_SCHEMA + '\n', 'utf8');
    assert.strictEqual(appendView(root, view).written, false, 'no views: list');
    fs.writeFileSync(file, 'schema: [broken\n', 'utf8');
    assert.strictEqual(appendView(root, view).written, false, 'broken yaml');
    fs.rmSync(root, { recursive: true, force: true });
}

// 12. appendView refuses to append after a later top-level key (would be stranded / corrupt)
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-frame-'));
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'views.yaml'), [
        `schema: ${VIEWS_SCHEMA}`,
        'views:',
        'meta:',
        '  owner: me',
    ].join('\n'));
    const out = buildFrameView(scene([step(0, 1, [A])]), 0, model(1, [A]), {});
    const written = appendView(root, out.view);
    assert.strictEqual(written.written, false, 'views: must be the last top-level key');
    assert.match(written.error, /最后一个顶层字段/);
    assert.match(fs.readFileSync(path.join(root, '.cfiwv', 'views.yaml'), 'utf8'), /owner: me/, 'file untouched');
}

// 13. an indented / nested `views:` is refused instead of stranding the item
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-frame-'));
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'views.yaml'), [
        `schema: ${VIEWS_SCHEMA}`,
        'meta:',
        '  views: []',
    ].join('\n'));
    const out = buildFrameView(scene([step(0, 1, [A])]), 0, model(1, [A]), {});
    const written = appendView(root, out.view);
    assert.strictEqual(written.written, false);
    assert.match(written.error, /顶格/);
}

// 14. append is atomic and the result re-parses with the new view last
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-frame-'));
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'views.yaml'), [
        `schema: ${VIEWS_SCHEMA}`,
        'views:',
    ].join('\n'));
    const out = buildFrameView(scene([step(0, 1, [A])]), 0, model(1, [A]), { id: 'v-atomic' });
    const written = appendView(root, out.view);
    assert.strictEqual(written.written, true);
    const parsed = yaml.load(fs.readFileSync(path.join(root, '.cfiwv', 'views.yaml'), 'utf8'));
    assert.deepStrictEqual(parsed.views.map((entry) => entry.id), ['v-atomic']);
    assert.ok(!fs.existsSync(path.join(root, '.cfiwv', `views.yaml.tmp-${process.pid}`)), 'temp file cleaned up');
}

// 15. a flow pair that the model does not have is never painted (validateViews rejects such edges)
{
    const steps = [step(0, 1, [A, B], [[A, B]]), step(1, 1, [B])];
    const sc = scene(steps);
    const m = model(1, [A, B]); // no edges at all
    const out = buildFrameView(sc, 0, m, {});
    assert.deepStrictEqual(out.view.edges, [], 'conceptual flow is not a paintable edge');
    const report = require('../../src/core/views.ts').validateViews({ 1: m }, { schema: VIEWS_SCHEMA, views: [out.view] });
    assert.deepStrictEqual(report.issues.filter((issue) => issue.severity === 'error'), [], 'generated view must pass validation');
}

// 16. framework only belongs to L2
{
    const out = buildFrameView(scene([step(0, 1, [A])]), 0, model(1, [A]), { kind: 'framework' });
    assert.ok(out.issues.some((issue) => issue.code === 'VIEW-FRAME-BAD-KIND'));
}

// 17. a step outside every frame only paints its own symbols
{
    const steps = [step(0, 1, [A]), step(1, 1, [B])];
    const sc = scene(steps, [{ id: 'f0', level: 1, from: 0, count: 1 }]);
    const out = buildFrameView(sc, 1, model(1, [A, B]), {});
    assert.deepStrictEqual(out.view.nodes, [B]);
    assert.ok(out.issues.some((issue) => issue.code === 'VIEW-FRAME-NO-FRAME'));
}

console.log('OK views-frame: union, missing/empty/too-many, kinds, ids, yaml, appendView');
