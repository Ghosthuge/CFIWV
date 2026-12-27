// Map doctor + rename: groups.yaml is the source of truth, but layout/view/scenes quote
// its ids. Renaming by hand used to leave stale keys that fail silently (a coordinate is
// pruned, a step stops lifting) — so `map doctor` reports drift and `map rename` fixes it.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-mapdoctor-'));

const { doctorMap, renameGroupAcrossFiles, scenesPath } = require('../../src/core/mapDoctor.ts');
const { groupsPath, loadCanvasDoc } = require('../../src/core/groups.ts');
const { layoutPath, loadLayout } = require('../../src/core/layout.ts');
const { viewPath, loadView } = require('../../src/core/view.ts');

const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
};
const read = (file) => fs.readFileSync(file, 'utf8');
const codes = (report) => report.issues.map((issue) => issue.code);

try {
    // --- a small but complete canvas: L1 block inside an L2 module, one edge -----------
    write(groupsPath(TMP), `schema: cfiwv-groups/1
summary: 测试用图
nodes:
  - function:src/a.ts:run
  - function:src/b.ts:handle
groups:
  - id: g-run
    title: 运行
    level: 1
    members:
      - function:src/a.ts:run
  - id: g-core
    title: 核心
    level: 2
    layer: host
    members:
      - group:g-run
edges:
  - from: group:g-core
    to: group:g-run
    label: 调用
`);
    write(layoutPath(TMP), JSON.stringify({
        schema: 'cfiwv-layout/3',
        positions: {
            'group:g-core': { x: 10, y: 20 },
            'group:gone': { x: 30, y: 40 },
            'arch:module:group:g-core': { x: 50, y: 60 },
        },
    }));
    write(
        viewPath(TMP),
        JSON.stringify({
            schema: 'cfiwv-view/1',
            visible: { 2: ['group:g-core', 'group:g-run'] },
            folded: { 2: ['group:g-run'] },
            compact: { 2: false },
        }),
    );
    write(scenesPath(TMP), `schema: cfiwv-scenes/2
scenes:
  - id: demo
    title: 演示
    frames:
      - id: l1
        level: 1
        steps:
          - title: 进入
            syms: [group:g-core, group:gone]
`);

    // --- 1. doctor reports the stale references, and only as warnings ------------------
    let report = doctorMap(TMP);
    assert.strictEqual(report.groups, 2);
    assert.strictEqual(report.edges, 1);
    assert.strictEqual(report.layoutKeys, 3);
    assert.strictEqual(report.sceneRefs, 2);
    assert.ok(codes(report).includes('LAYOUT-STALE-GROUP'), `missing layout drift: ${codes(report)}`);
    assert.ok(codes(report).includes('SCENE-STALE-GROUP'), `missing scene drift: ${codes(report)}`);
    assert.ok(!codes(report).includes('GROUPS-PARSE-ERROR'));
    assert.strictEqual(report.issues.filter((issue) => issue.severity === 'error').length, 0);

    // --- 2. dry run: nothing on disk changes -----------------------------------------
    const beforeGroups = read(groupsPath(TMP));
    let rename = renameGroupAcrossFiles(TMP, 'g-core', 'g-kernel', false);
    assert.strictEqual(rename.error, undefined);
    assert.ok(rename.changes.some((change) => change.file.endsWith('groups.yaml')));
    assert.ok(rename.changes.some((change) => change.file.endsWith('layout.json')));
    assert.ok(rename.changes.some((change) => change.file.endsWith('scenes.yaml')));
    assert.strictEqual(read(groupsPath(TMP)), beforeGroups, 'dry run must not write');

    // Moving to an existing id, or to a bad id, is refused without touching files.
    assert.match(renameGroupAcrossFiles(TMP, 'g-core', 'g-run', true).error, /已经存在/);
    assert.match(renameGroupAcrossFiles(TMP, 'g-core', 'bad id!', true).error, /只能包含/);
    assert.match(renameGroupAcrossFiles(TMP, 'nope', 'g-x', true).error, /不存在/);

    // --- 3. --write renames every file ------------------------------------------------
    rename = renameGroupAcrossFiles(TMP, 'g-core', 'g-kernel', true);
    assert.strictEqual(rename.error, undefined);
    const doc = loadCanvasDoc(TMP);
    assert.ok(doc.groups.some((group) => group.id === 'g-kernel'));
    assert.ok(!doc.groups.some((group) => group.id === 'g-core'));
    assert.deepStrictEqual(doc.groups.find((group) => group.id === 'g-run').members, ['function:src/a.ts:run']);
    assert.strictEqual(doc.groups.find((group) => group.id === 'g-kernel').members[0], 'group:g-run');
    assert.strictEqual(doc.edges[0].from, 'group:g-kernel');
    const layout = loadLayout(TMP);
    assert.deepStrictEqual(Object.keys(layout.positions).sort(), ['arch:module:group:g-kernel', 'group:g-kernel', 'group:gone'].sort());
    assert.strictEqual(loadView(TMP).folded['2'][0], 'group:g-run');
    // C2: the rename rewrites view.json but the L2 compact preference must survive.
    assert.strictEqual(loadView(TMP).compact['2'], false, 'a rename must not drop the persisted L2 view mode');
    assert.deepStrictEqual(loadView(TMP).visible['2'], ['group:g-kernel', 'group:g-run']);
    assert.ok(read(scenesPath(TMP)).includes('group:g-kernel'));
    assert.ok(!read(scenesPath(TMP)).includes('group:g-core'));

    // --- 4. after the rename only the genuinely missing id is still reported ----------
    report = doctorMap(TMP);
    assert.ok(!codes(report).includes('LAYOUT-STALE-GROUP') || report.issues.some((issue) => issue.code === 'LAYOUT-STALE-GROUP' && issue.detail.includes('group:gone')));
    assert.ok(report.issues.some((issue) => issue.code === 'SCENE-STALE-GROUP' && issue.detail.includes('group:gone')));

    // --- 5. duplicate ids are an error, not a warning ---------------------------------
    const withDup = read(groupsPath(TMP)).replace('id: g-run', 'id: g-kernel');
    write(groupsPath(TMP), withDup);
    report = doctorMap(TMP);
    assert.ok(report.issues.some((issue) => issue.code === 'GROUP-DUP-ID' && issue.severity === 'error'));

    // The retired L3 layout keys are never renamed or pruned, and the helper names them exactly.
    const archKeys = require('../../src/core/archKeys.ts');
    assert.strictEqual(archKeys.archBandKey('host'), 'arch:band:host');
    assert.strictEqual(archKeys.archModuleKey('group:g-host'), 'arch:module:group:g-host');
    assert.ok(archKeys.isArchLayoutKey('arch:band:feature'));
    assert.ok(archKeys.isArchLayoutKey('arch:module:group:g-core'));
    assert.ok(!archKeys.isArchLayoutKey('group:g-host'));

    console.log('OK map-doctor');
} finally {
    fs.rmSync(TMP, { recursive: true, force: true });
}
