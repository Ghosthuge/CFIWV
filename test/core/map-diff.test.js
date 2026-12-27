// test/core/map-diff.test.js
// `src/core/mapDiff.ts`: the "回改前后留档" diff that used to live only in
// `scripts/canvas-map-diff.cjs`. Contract under test: every authored field is compared (not
// just the ones the first script knew), ids are the keys, edges key on `from -> to`, added /
// removed / changed are sorted so two runs of the same pair are byte-identical, a refusal is
// path-free, and the report never turns a difference into a failure.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { diffMapFiles, formatMapDiff } = require('../../src/core/mapDiff.ts');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-map-diff-'));

const OLD = `schema: cfiwv-groups/1
summary: 旧的一句话
symbols:
  function:src/a.ts:a:
    label: a
    note: 说明
    file: src/a.ts
    line: 10
  function:src/b.ts:b:
    label: b
    file: src/b.ts
    line: 20
nodes:
  - function:src/a.ts:a
  - function:src/b.ts:b
groups:
  - id: mod-a
    title: 模块 A
    level: 2
    description: 模块职责
    members:
      - group:g-a
  - id: g-a
    title: 构件 A
    level: 1
    description: 构件职责
    members:
      - function:src/a.ts:a
edges:
  - from: function:src/a.ts:a
    to: function:src/b.ts:b
    label: 调用
`;

const NEW = `schema: cfiwv-groups/1
summary: 新的一句话
symbols:
  function:src/a.ts:a:
    label: a
    note: 说明
    file: src/a.ts
    line: 10
  function:src/c.ts:c:
    label: c
    file: src/c.ts
    line: 30
nodes:
  - function:src/a.ts:a
  - function:src/c.ts:c
groups:
  - id: mod-a
    title: 模块 A
    level: 2
    description: 模块职责
    members:
      - group:g-a
  - id: mod-b
    title: 模块 B
    level: 2
    description: 新模块
  - id: g-a
    title: 构件 A
    level: 1
    description: 构件职责（改）
    members:
      - function:src/a.ts:a
edges:
  - from: function:src/a.ts:a
    to: function:src/b.ts:b
    label: 调用
  - from: function:src/a.ts:a
    to: function:src/c.ts:c
    label: 调用
`;

const oldFile = path.join(TMP, 'old.yaml');
const newFile = path.join(TMP, 'new.yaml');
fs.writeFileSync(oldFile, OLD, 'utf8');
fs.writeFileSync(newFile, NEW, 'utf8');

const outcome = diffMapFiles(oldFile, newFile);
assert.strictEqual(outcome.ok, true);
const diff = outcome.result;

assert.deepStrictEqual(
    diff.counts.map((item) => [item.key, item.before, item.after, item.delta]),
    [['L2', 1, 2, 1], ['L1', 1, 1, 0], ['L0', 2, 2, 0], ['EDGE', 1, 2, 1]],
    'counts read L2/L1/L0/EDGE straight off both documents',
);
assert.strictEqual(diff.grew, 2, 'grew is the sum of |delta|');

assert.strictEqual(diff.summary.changed, true);
assert.strictEqual(diff.summary.before, '旧的一句话');
assert.strictEqual(diff.summary.after, '新的一句话');

assert.deepStrictEqual(diff.symbols.added, ['function:src/c.ts:c']);
assert.deepStrictEqual(diff.symbols.removed, ['function:src/b.ts:b']);
assert.deepStrictEqual(diff.symbols.changed, []);

assert.deepStrictEqual(diff.groups.added, ['mod-b']);
assert.deepStrictEqual(diff.groups.removed, []);
assert.deepStrictEqual(diff.groups.changed, [{ key: 'g-a', fields: ['description'] }], 'description is a compared field');

assert.deepStrictEqual(diff.nodes.added, ['function:src/c.ts:c']);
assert.deepStrictEqual(diff.nodes.removed, ['function:src/b.ts:b']);

assert.deepStrictEqual(diff.edges.added, ['function:src/a.ts:a -> function:src/c.ts:c']);
assert.deepStrictEqual(diff.edges.removed, []);
assert.deepStrictEqual(diff.edges.changed, []);
assert.ok(diff.totals.total > 0, 'totals aggregate every section');

// Determinism: the same pair always prints the same report (it is committed as evidence).
const again = diffMapFiles(oldFile, newFile);
assert.strictEqual(JSON.stringify(again.result), JSON.stringify(diff));

const text = formatMapDiff(diff);
assert.ok(text.includes('map-diff'), text.slice(0, 200));
assert.ok(text.includes('== 计数 =='), 'the count table is printed');
assert.ok(text.includes('L2 模块   1 → 2'), text);
assert.deepStrictEqual(
    [diff.totals.added, diff.totals.removed, diff.totals.changed, diff.totals.total],
    [4, 2, 2, 8],
    'totals add up every section: 4 added / 2 removed / 2 changed',
);
assert.ok(text.includes('增 4 / 删 2 / 改 2（共 8 处变化）'), text);

// Diffing a map against itself is a clean zero, not an error.
const same = diffMapFiles(oldFile, oldFile);
assert.strictEqual(same.ok, true);
assert.strictEqual(same.result.totals.total, 0);

// Refusals stay path-free.
const missing = diffMapFiles(path.join(TMP, 'nope.yaml'), newFile);
assert.strictEqual(missing.ok, false);
assert.ok(missing.reason.startsWith('旧文件'), missing.reason);
assert.ok(!missing.reason.includes(TMP), `refusal leaked the path: ${missing.reason}`);

const brokenFile = path.join(TMP, 'broken.yaml');
fs.writeFileSync(brokenFile, 'groups: [\n', 'utf8');
const broken = diffMapFiles(oldFile, brokenFile);
assert.strictEqual(broken.ok, false);
assert.ok(broken.reason.startsWith('新文件'), broken.reason);

fs.rmSync(TMP, { recursive: true, force: true });
console.log('ok - map diff: counts/fields/sets, determinism, self-diff, path-free refusals');
