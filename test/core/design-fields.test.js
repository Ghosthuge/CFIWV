// Design fields round-trip: `mode`, interfaces/non-goals (L2), contract (L1) and edge
// rationale live in groups.yaml next to the graph, so the canvas can edit them and the
// undo stack can restore the whole document without losing the unknown keys.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-design-fields-'));

const {
    groupsPath,
    loadCanvasDoc,
    replaceCanvasDoc,
    updateGroup,
    addEdge,
    updateEdge,
} = require('../../src/core/groups.ts');

const rawFile = groupsPath(TMP);

const initial = `schema: cfiwv-groups/1
mode: design
summary: 设计态测试
extra:
  keep: me
nodes: []
symbols: {}
groups:
  - id: mod-a
    title: 模块甲
    level: 2
    layer: host
    description: 接收命令
    interfaces: |-
      activate(context)
      dispose()
    nonGoals: 不负责绘制
    members:
      - group:g-run
  - id: g-run
    title: 运行构件
    level: 1
    contract: 输入命令 -> 输出模型
    members: []
edges:
  - from: group:mod-a
    to: group:g-run
    rationale: 甲把命令交给运行构件
`;

try {
    fs.mkdirSync(path.dirname(rawFile), { recursive: true });
    fs.writeFileSync(rawFile, initial, 'utf8');

    const doc = loadCanvasDoc(TMP);
    assert.strictEqual(doc.mode, 'design');
    assert.strictEqual(doc.summary, '设计态测试');
    const module = doc.groups.find((group) => group.id === 'mod-a');
    assert.strictEqual(module.interfaces, 'activate(context)\ndispose()');
    assert.strictEqual(module.nonGoals, '不负责绘制');
    assert.strictEqual(module.description, '接收命令');
    const block = doc.groups.find((group) => group.id === 'g-run');
    assert.strictEqual(block.contract, '输入命令 -> 输出模型');
    assert.strictEqual(doc.edges[0].rationale, '甲把命令交给运行构件');

    // A whole-document replacement (what undo/redo does) keeps unknown keys and the fields.
    const next = replaceCanvasDoc(TMP, {
        ...doc,
        groups: doc.groups.map((group) =>
            group.id === 'mod-a' ? { ...group, nonGoals: '不负责发布' } : group,
        ),
    });
    assert.strictEqual(next.groups.find((group) => group.id === 'mod-a').nonGoals, '不负责发布');
    const reread = loadCanvasDoc(TMP);
    assert.strictEqual(reread.mode, 'design');
    assert.strictEqual(reread.groups.find((group) => group.id === 'mod-a').interfaces, 'activate(context)\ndispose()');
    assert.strictEqual(reread.groups.find((group) => group.id === 'mod-a').nonGoals, '不负责发布');
    const text = fs.readFileSync(rawFile, 'utf8');
    assert.ok(text.includes('keep: me'), 'unknown keys survive a replace');

    // updateGroup patches the design fields in place and clears on empty string.
    const patched = updateGroup(reread.groups, 'g-run', { contract: '读图 -> 写回' });
    assert.strictEqual(patched.find((group) => group.id === 'g-run').contract, '读图 -> 写回');
    const cleared = updateGroup(patched, 'g-run', { contract: '' });
    assert.strictEqual(cleared.find((group) => group.id === 'g-run').contract, undefined);
    const capped = updateGroup(patched, 'mod-a', { interfaces: 'x'.repeat(900) });
    assert.strictEqual(capped.find((group) => group.id === 'mod-a').interfaces.length, 500);

    // Edge rationale is patched and cleared the same way.
    const edges = addEdge(TMP, { from: 'function:src/a.ts:run', to: 'function:src/b.ts:handle' });
    assert.ok(edges.length >= 1);
    const withWhy = updateEdge(TMP, 'function:src/a.ts:run', 'function:src/b.ts:handle', {
        rationale: '因为顺序',
    });
    const target = withWhy.find((edge) => edge.from === 'function:src/a.ts:run');
    assert.strictEqual(target.rationale, '因为顺序');
    const withoutWhy = updateEdge(TMP, 'function:src/a.ts:run', 'function:src/b.ts:handle', {
        rationale: '',
    });
    assert.strictEqual(withoutWhy.find((edge) => edge.from === 'function:src/a.ts:run').rationale, undefined);

    console.log('OK design-fields: mode + interfaces/nonGoals/contract/rationale round-trip, unknown keys kept, empty clears');
} finally {
    fs.rmSync(TMP, { recursive: true, force: true });
}
