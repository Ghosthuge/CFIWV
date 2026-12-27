// test/core/groups-layer.test.js
// The `layer` field (host/feature/support) must survive load -> save -> load, and group
// edits must not quietly drop it.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-layer-'));
fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
const yaml = [
    'schema: cfiwv-groups/1',
    'nodes:',
    '  - function:a.cpp:a',
    '  - function:a.cpp:b',
    '  - function:a.cpp:c',
    'groups:',
    '  - id: g1',
    '    title: 构件一',
    '    level: 1',
    '    members:',
    '      - function:a.cpp:a',
    '  - id: g2',
    '    title: 构件二',
    '    level: 1',
    '    members:',
    '      - function:a.cpp:b',
    '  - id: mod-host',
    '    title: 宿主',
    '    level: 2',
    '    layer: host',
    '    members:',
    '      - group:g1',
    '  - id: mod-feature',
    '    title: 功能',
    '    level: 2',
    '    layer: feature',
    '    members:',
    '      - group:g2',
    '  - id: mod-plain',
    '    title: 未分层模块',
    '    level: 2',
    '    members:',
    '      - function:a.cpp:c',
    '',
].join('\n');
fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), yaml, 'utf8');

const { loadCanvasDoc, saveGroups, createGroup, updateGroup } = require('../../src/core/groups.ts');

const first = loadCanvasDoc(root);
const layerOf = (doc, id) => (doc.groups.find((group) => group.id === id) || {}).layer;

assert.strictEqual(layerOf(first, 'mod-host'), 'host');
assert.strictEqual(layerOf(first, 'mod-feature'), 'feature');
assert.strictEqual(layerOf(first, 'mod-plain'), undefined);
console.log('ok - layer survives the first parse');

saveGroups(root, first.groups);
const second = loadCanvasDoc(root);
assert.strictEqual(layerOf(second, 'mod-host'), 'host');
assert.strictEqual(layerOf(second, 'mod-feature'), 'feature');
assert.strictEqual(layerOf(second, 'mod-plain'), undefined);
console.log('ok - layer survives load -> save -> load');

// A new L2 group has no layer yet (no guessing): it must be visibly unlayered, not invented.
const created = createGroup(second.groups, { members: ['group:g1'], title: '新模块' });
assert.ok(created.group && created.group.level === 2, JSON.stringify(created.reason));
assert.strictEqual(created.group.layer, undefined);
saveGroups(root, created.groups);
const third = loadCanvasDoc(root);
assert.strictEqual(layerOf(third, created.group.id), undefined);
// mod-host lost its only member (moved into the new module) and is gone; the untouched
// module keeps its layer, which is the behaviour this test guards.
assert.strictEqual(layerOf(third, 'mod-feature'), 'feature');
console.log('ok - createGroup keeps other layers and leaves the new module unlayered');

// Renaming a module keeps its layer.
const renamed = updateGroup(third.groups, 'mod-feature', { title: '功能（改名）' });
assert.strictEqual(renamed.find((group) => group.id === 'mod-feature').layer, 'feature');
console.log('ok - updateGroup preserves layer');
