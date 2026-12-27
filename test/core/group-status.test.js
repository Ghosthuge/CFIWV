// The design fields an AI has to write from the command line (contract / interfaces /
// nonGoals) plus the optional per-group `status` (design | impl | verified):
//   - parse: only the three values survive, anything else is reported, never silently kept;
//   - serialize: an unlabelled group stays unlabelled (no behaviour change for old maps);
//   - checks: status vs. evidence are warnings only;
//   - MapEditor: dry run by default, --write really persists the fields.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-group-status-'));

const {
    groupsPath,
    loadCanvasDoc,
    loadMapDoc,
    saveGroups,
    updateGroup,
    groupStatusIssues,
    groupStatusCounts,
    GROUP_STATUSES,
} = require('../../src/core/groups.ts');
const { MapEditor } = require('../../src/core/mapEditor.ts');
const { GROUPS_FILE_SCHEMA } = require('../../src/core/schemas.ts');
const { validateAgainstSchema } = require('../../src/core/schemaCheck.ts');

const file = groupsPath(TMP);
const write = (text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
};
const codes = (value, schema) => validateAgainstSchema(value, schema).map((violation) => violation.code);

const DESIGN_MAP = `schema: cfiwv-groups/1
mode: design
nodes: []
symbols: {}
groups:
  - id: mod-a
    title: 模块甲
    level: 2
    description: 接收命令
    interfaces: activate()
    nonGoals: 不负责绘制
    status: design
    members:
      - group:g-run
  - id: g-run
    title: 运行构件
    level: 1
    contract: 输入命令 -> 输出模型
    members: []
edges: []
`;

try {
    // 1. A valid status round-trips; a group without one does not gain one on save.
    write(DESIGN_MAP);
    let doc = loadCanvasDoc(TMP);
    assert.deepStrictEqual([...GROUP_STATUSES], ['design', 'impl', 'verified']);
    assert.strictEqual(doc.groups.find((g) => g.id === 'mod-a').status, 'design');
    assert.strictEqual(doc.groups.find((g) => g.id === 'g-run').status, undefined);
    saveGroups(TMP, updateGroup(doc.groups, 'g-run', { status: 'impl' }));
    doc = loadCanvasDoc(TMP);
    assert.strictEqual(doc.groups.find((g) => g.id === 'g-run').status, 'impl');
    saveGroups(TMP, updateGroup(doc.groups, 'g-run', { status: '' }));
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes('status: impl'), 'clearing the status removes the key');
    assert.strictEqual(loadCanvasDoc(TMP).groups.find((g) => g.id === 'g-run').status, undefined);

    // 2. An unknown status is dropped and reported through the existing issue channel.
    write(DESIGN_MAP.replace('status: design', 'status: done'));
    const loaded = loadMapDoc(TMP);
    assert.strictEqual(loaded.doc.groups.find((g) => g.id === 'mod-a').status, undefined);
    const unknown = loaded.warnings.filter((issue) => issue.code === 'GROUP-STATUS-UNKNOWN');
    assert.strictEqual(unknown.length, 1, 'the typo is reported once');
    assert.strictEqual(unknown[0].severity, 'warn');
    assert.ok(unknown[0].detail.includes('group:mod-a'));

    // 3. Warnings only: design map + impl/verified without evidence, evidence map + design with evidence.
    write(DESIGN_MAP.replace('status: design', 'status: impl'));
    let issues = groupStatusIssues(loadCanvasDoc(TMP));
    assert.deepStrictEqual(issues.map((issue) => issue.code), ['STATUS-NO-EVIDENCE']);
    assert.strictEqual(issues[0].severity, 'warn');
    // design + design: nothing to say.
    write(DESIGN_MAP);
    assert.deepStrictEqual(groupStatusIssues(loadCanvasDoc(TMP)), []);

    write(`schema: cfiwv-groups/1
nodes:
  - function:src/a.cpp:run
symbols:
  function:src/a.cpp:run:
    file: src/a.cpp
    line: 12
groups:
  - id: g-run
    title: 运行构件
    level: 1
    status: design
    members:
      - function:src/a.cpp:run
edges: []
`);
    issues = groupStatusIssues(loadCanvasDoc(TMP));
    assert.deepStrictEqual(issues.map((issue) => issue.code), ['STATUS-DESIGN-WITH-EVIDENCE']);
    assert.strictEqual(issues[0].severity, 'warn');
    // evidence map + impl: consistent, no warning.
    saveGroups(TMP, updateGroup(loadCanvasDoc(TMP).groups, 'g-run', { status: 'impl' }));
    assert.deepStrictEqual(groupStatusIssues(loadCanvasDoc(TMP)), []);

    // 4. Counts cover L1/L2 groups only.
    write(`schema: cfiwv-groups/1
groups:
  - id: a
    title: A
    level: 2
    status: design
    members: []
  - id: b
    title: B
    level: 2
    status: impl
    members: []
  - id: c
    title: C
    level: 1
    status: verified
    members: []
  - id: d
    title: D
    level: 1
    members: []
edges: []
`);
    assert.deepStrictEqual(groupStatusCounts(loadCanvasDoc(TMP)), { design: 1, impl: 1, verified: 1, unset: 1 });

    // 5. The schema declares the enum (additionalProperties: false would reject it otherwise).
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', groups: [{ id: 'a', status: 'impl' }] }, GROUPS_FILE_SCHEMA),
        [],
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', groups: [{ id: 'a', status: 'done' }] }, GROUPS_FILE_SCHEMA),
        ['SCHEMA-ENUM'],
    );

    // 6. MapEditor: dry run by default, --write persists contract/interfaces/nonGoals/status.
    write(`schema: cfiwv-groups/1
nodes: []
symbols: {}
groups:
  - id: mod-host
    title: 宿主
    level: 2
    members: []
edges: []
`);
    const editor = new MapEditor(TMP);
    const before = fs.readFileSync(file, 'utf8');
    const dry = editor.setGroup('mod-host', { contract: 'x', interfaces: 'y', nonGoals: 'z', status: 'impl' }, false);
    assert.strictEqual(dry.error, undefined);
    assert.strictEqual(dry.write, false);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'a dry run never touches the file');

    const bad = editor.setGroup('mod-host', { status: 'done' }, false);
    assert.ok(bad.error && bad.error.includes('invalid status'), 'a bad --status is refused even in a dry run');

    const written = editor.setGroup('mod-host', { contract: 'x', interfaces: 'y', nonGoals: 'z', status: 'impl' }, true);
    assert.strictEqual(written.error, undefined);
    const group = editor.getGroup('mod-host');
    assert.strictEqual(group.contract, 'x');
    assert.strictEqual(group.interfaces, 'y');
    assert.strictEqual(group.nonGoals, 'z');
    assert.strictEqual(group.status, 'impl');
    assert.ok(editor.listGroups().some((item) => item.id === 'mod-host' && item.status === 'impl'));

    // 500-char cap, same as the loader.
    editor.setGroup('mod-host', { contract: 'x'.repeat(900) }, true);
    assert.strictEqual(editor.getGroup('mod-host').contract.length, 500);

    // addGroup carries the same fields.
    const added = editor.addGroup('g-new', { title: '新构件', level: 1, contract: 'c', status: 'design' }, true);
    assert.strictEqual(added.error, undefined);
    assert.strictEqual(editor.getGroup('g-new').contract, 'c');
    assert.strictEqual(editor.getGroup('g-new').status, 'design');

    console.log('group-status: ok');
} finally {
    fs.rmSync(TMP, { recursive: true, force: true });
}
