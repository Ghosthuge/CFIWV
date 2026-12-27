'use strict';
// view migrate: an in-line `step.view: <kind>` becomes a real view in views.yaml + an id reference.
const assert = require('assert');
const yaml = require('js-yaml');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    findLegacyViews, planMigrations, buildMigrations, replaceStepView, dumpScenesYaml, scenesYamlPath, writeScenesYaml,
} = require('../../src/core/viewMigrate.ts');
const { validateScenes2 } = require('../../src/core/scenes2.ts');
const { validateViews } = require('../../src/core/views.ts');

function node(sym, level) {
    return { sym, label: sym.split(':').pop(), kind: sym.split(':')[0], level, x: 0, y: 0 };
}
function model(level, syms) {
    return {
        schema: 'cfiwv-canvas/1', level, crumbs: [],
        nodes: syms.map((sym) => node(sym, level)),
        edges: [],
        layout: {},
        allGroups: [],
    };
}
const A = 'function:src/a.cpp:boot';
const B = 'function:src/b.cpp:load';

function raw() {
    return {
        schema: 'cfiwv-scenes/2',
        scenes: [
            {
                id: 'boot', title: '启动', interval: 2,
                frames: [
                    {
                        id: 'l0', level: 0,
                        steps: [
                            { title: '入口', syms: [A], view: 'callflow' },
                            { title: '装载', syms: [B] },
                        ],
                    },
                    {
                        id: 'l1', level: 0,
                        steps: [{ title: '汇合', syms: [A, B] }],
                    },
                ],
                views: ['existing-l1'],
            },
            {
                id: 'other', title: '别的', frames: [{ id: 'f', level: 0, steps: [{ title: 'x', syms: [A] }] }],
            },
        ],
    };
}

// 1. only bare kinds are targets; an authored id is left alone
{
    const plan = findLegacyViews(raw());
    assert.strictEqual(plan.issues.length, 0);
    assert.strictEqual(plan.targets.length, 1);
    const t = plan.targets[0];
    assert.strictEqual(t.sceneId, 'boot');
    assert.strictEqual(t.stepIndex, 0);
    assert.strictEqual(t.kind, 'callflow');
}

// 2. buildMigrations produces a reference-only view for that step
{
    const doc = raw();
    const scenes = validateScenes2(model(0, [A, B]), doc).scenes;
    const items = buildMigrations(doc, scenes, () => model(0, [A, B]), []);
    assert.strictEqual(items.length, 1);
    assert.ok(items[0].view, 'expected a view');
    assert.strictEqual(items[0].view.kind, 'callflow');
    // the union is the FRAME's nodes (both steps of l0), not just this step
    assert.deepStrictEqual(items[0].view.nodes, [A, B]);
    assert.strictEqual(items[0].view.source, 'hand');
    assert.ok(items[0].view.id.startsWith('migrated-boot-l0-callflow'), items[0].view.id);
    const parsed = yaml.load('schema: cfiwv-views/1\nviews:\n' + items[0].yaml);
    assert.deepStrictEqual(parsed.views[0].nodes, [A, B]);
    // the migrated view is valid on its own level
    const report = validateViews({ 0: model(0, [A, B]) }, { schema: 'cfiwv-views/1', views: parsed.views });
    assert.ok(!report.issues.some((issue) => issue.severity === 'error'), JSON.stringify(report.issues));
}

// 3. replaceStepView swaps the reference and keeps the original document untouched
{
    const doc = raw();
    const before = JSON.stringify(doc);
    const next = replaceStepView(doc, 'boot', 0, 'migrated-boot-l0-callflow');
    assert.strictEqual(JSON.stringify(doc), before, 'input must not be mutated');
    assert.strictEqual(next.scenes[0].frames[0].steps[0].view, 'migrated-boot-l0-callflow');
    assert.strictEqual(next.scenes[0].frames[0].steps[1].view, undefined);
    // a second pass finds nothing left to migrate
    assert.strictEqual(findLegacyViews(next).targets.length, 0);
}

// 4. dumpScenesYaml round-trips and points at views.yaml
{
    const doc = replaceStepView(raw(), 'boot', 0, 'v1');
    const text = dumpScenesYaml(doc);
    assert.ok(text.startsWith('# 由 cfiwv view migrate 重写'));
    const parsed = yaml.load(text);
    assert.strictEqual(parsed.schema, 'cfiwv-scenes/2');
    assert.strictEqual(parsed.scenes[0].frames[0].steps[0].view, 'v1');
}

// 5. a target whose scene is not playable is reported, not silently dropped
{
    const doc = raw();
    const items = buildMigrations(doc, [], () => model(0, [A, B]), []);
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].view, undefined);
    assert.ok(items[0].issues.some((issue) => issue.code === 'VIEW-MIGRATE-MISSING'));
}

assert.strictEqual(scenesYamlPath('/tmp/x'), '/tmp/x/.cfiwv/scenes.yaml');
// 6. a frame that is too big is an error and hands back no view (so --write can refuse up front)
{
    const many = Array.from({ length: 30 }, (_, i) => `function:src/m${i}.cpp:f${i}`);
    const doc = raw();
    doc.scenes[1].frames[0].steps[0].view = 'swimlane';
    doc.scenes[1].frames[0].steps[0].syms = many;
    const scenes = validateScenes2(model(0, many), doc).scenes;
    const items = buildMigrations(doc, scenes, () => model(0, many), []);
    const tooMany = items.find((item) => item.ref.sceneId === 'other');
    assert.ok(tooMany, 'expected the big frame to be a target');
    assert.ok(tooMany.issues.some((issue) => issue.code === 'VIEW-FRAME-TOO-MANY' && issue.severity === 'error'));
    assert.strictEqual(tooMany.view, undefined, 'an error must not hand back a view');
}

// 7. whitespace around an inline kind is still a target (the writer trims it)
{
    const doc = raw();
    doc.scenes[0].frames[0].steps[0].view = ' swimlane ';
    const plan = findLegacyViews(doc);
    assert.strictEqual(plan.targets.length, 1);
    assert.strictEqual(plan.targets[0].kind, 'swimlane');
}

// 8. an identical existing view is reused instead of being duplicated
{
    const doc = raw();
    const scenes = validateScenes2(model(0, [A, B]), doc).scenes;
    const first = planMigrations(doc, scenes, () => model(0, [A, B]), { ids: [], views: [] });
    assert.ok(first.items[0].view);
    const second = planMigrations(doc, scenes, () => model(0, [A, B]), {
        ids: ['existing-id'],
        views: [{ ...first.items[0].view, id: 'existing-id' }],
    });
    assert.strictEqual(second.items[0].reuse, true);
    assert.strictEqual(second.items[0].view.id, 'existing-id');
    assert.ok(second.items[0].issues.every((issue) => issue.severity !== 'error'));
}

// 9. writing scenes.yaml is atomic and reports instead of throwing
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-migrate-'));
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    const result = writeScenesYaml(root, raw());
    assert.strictEqual(result.written, true);
    const text = fs.readFileSync(path.join(root, '.cfiwv', 'scenes.yaml'), 'utf8');
    assert.match(text, /cfiwv-scenes\/2/);
    const leftovers = fs.readdirSync(path.join(root, '.cfiwv')).filter((name) => name.includes('.tmp'));
    assert.deepStrictEqual(leftovers, [], 'no temp files should be left behind');
}

console.log('OK view-migrate: plan, build, replace, dump');
