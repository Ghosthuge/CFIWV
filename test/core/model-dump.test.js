// test/core/model-dump.test.js
// `src/core/modelDump.ts`: the exact CanvasModel the panel posts, as data, so a headless
// reader (screenshot tooling, CI, an agent) sees the same assembly — merged map, layout, lift
// index, validated scenes, authored views, projections — instead of an approximation.
// Contract under test: the level decides which groups become nodes, the lift index is built
// from the L0 model whatever level was asked for, a missing scenes file still yields a
// validated (empty) scene list, the dump survives a JSON round trip, and a broken map is a
// path-free refusal.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { dumpCanvasModel } = require('../../src/core/modelDump.ts');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-model-dump-'));

const MAP = `schema: cfiwv-groups/1
summary: model dump test
symbols:
  function:src/a.ts:a:
    label: a
    file: src/a.ts
    line: 1
  function:src/b.ts:b:
    label: b
    file: src/b.ts
    line: 1
nodes:
  - function:src/a.ts:a
  - function:src/b.ts:b
groups:
  - id: g-a
    title: 构件 A
    level: 1
    members:
      - function:src/a.ts:a
  - id: mod-a
    title: 模块 A
    level: 2
    members:
      - group:g-a
  - id: g-b
    title: 构件 B
    level: 1
    members:
      - function:src/b.ts:b
  - id: mod-b
    title: 模块 B
    level: 2
    members:
      - group:g-b
edges:
  - from: function:src/a.ts:a
    to: function:src/b.ts:b
    label: 调用
`;

function workspace(name, text) {
    const root = path.join(TMP, name);
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    if (text !== null) {
        fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), text, 'utf8');
    }
    return root;
}

const root = workspace('map', MAP);

// --- L2: one node per module, the a → b edge aggregated up -------------------------------
const l2 = dumpCanvasModel(root, 2);
assert.strictEqual(l2.ok, true, l2.ok ? '' : l2.reason);
const ids = l2.model.nodes.map((node) => node.sym);
assert.strictEqual(l2.model.level, 2, 'the dump reports the level it built');
assert.ok(ids.some((id) => id.includes('mod-a')), `mod-a missing from ${ids.join(',')}`);
assert.ok(ids.some((id) => id.includes('mod-b')), `mod-b missing from ${ids.join(',')}`);
assert.ok(l2.model.edges.length >= 1, 'the a → b call is aggregated onto the module level');
assert.strictEqual(l2.model.summary, 'model dump test', 'the doc summary travels with the model');

// --- L0: the two functions --------------------------------------------------------------
const l0 = dumpCanvasModel(root, 0);
assert.strictEqual(l0.ok, true, l0.ok ? '' : l0.reason);
const l0ids = l0.model.nodes.map((node) => node.sym);
assert.strictEqual(l0.model.level, 0, 'the dump reports the level it built');
assert.strictEqual(l0ids.length, 2, `L0 nodes: ${l0ids.join(',')}`);

// --- what every reader needs regardless of the requested level --------------------------
assert.ok(l0.model.liftIndex && typeof l0.model.liftIndex === 'object', 'the lift index is built from L0');
// No scenes.yaml: the panel still posts a validated scene document, and v2 is what an
// authored file is upgraded to, so an empty workspace reports v2 with an empty list.
assert.strictEqual(l0.model.scenes.schema, 'cfiwv-scenes/2', 'a missing scenes.yaml yields a validated v2 document');
assert.ok(Array.isArray(l0.model.scenes.scenes), 'the scene list is an array');
assert.ok(Array.isArray(l0.model.scenes.issues), 'scene issues are reported rather than thrown');

// The dump is data: it must survive the JSON round trip the CLI and the shot tool rely on.
const roundTripped = JSON.parse(JSON.stringify(l0.model));
assert.deepStrictEqual(Object.keys(roundTripped).sort(), Object.keys(l0.model).sort());

// L3 has no arch layout in this workspace; the dump still answers with data, not a throw.
const l3 = dumpCanvasModel(root, 3);
assert.strictEqual(l3.ok, true, 'an out-of-range level is data, not a crash');

// --- refusal is path-free --------------------------------------------------------------
const broken = dumpCanvasModel(workspace('broken', 'groups: [\n'), 0);
assert.strictEqual(broken.ok, false);
assert.ok(broken.reason.includes('groups.yaml'), broken.reason);
assert.ok(!broken.reason.includes(TMP), `refusal leaked the path: ${broken.reason}`);

fs.rmSync(TMP, { recursive: true, force: true });
console.log('ok - model dump: L2/L0 assembly, lift index, scene list, JSON round trip, path-free refusal');
