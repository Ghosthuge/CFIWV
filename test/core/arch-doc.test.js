// archDoc: the generated half of docs/arch is derived from groups.yaml +
// code-map.yaml; the hand-written half is never overwritten.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadCanvasDoc } = require('../../src/core/groups');
const { loadCodeMap, validateCodeMap } = require('../../src/core/codeMap');
const { buildArchDoc, writeArchDoc, isArchDocGenerated } = require('../../src/core/archDoc');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-archdoc-'));
const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
};

write(
    path.join(TMP, '.cfiwv', 'groups.yaml'),
    `schema: cfiwv-groups/1
summary: 测试用架构
nodes:
  - function:src/core/run.ts:run
  - function:src/lang/cpp.ts:parse
groups:
  - id: g-run
    title: 运行
    level: 1
    members:
      - function:src/core/run.ts:run
  - id: g-parse
    title: 解析
    level: 1
    members:
      - function:src/lang/cpp.ts:parse
  - id: mod-core
    title: 核心
    level: 2
    layer: host
    members:
      - group:g-run
  - id: mod-lang
    title: 语言
    level: 2
    layer: feature
    members:
      - group:g-parse
edges:
  - from: group:mod-core
    to: group:mod-lang
    label: 调用
  - from: group:g-run
    to: group:g-parse
`
);
write(
    path.join(TMP, '.cfiwv', 'code-map.yaml'),
    `schema: cfiwv-codemap/1
layout:
  - path: src/core
  - path: src/lang
modules:
  - id: mod-core
    dir: src/core
    lang: ts
    files: [run.ts]
  - id: mod-lang
    dir: src/lang
    lang: cpp
    files: [cpp.ts]
`
);

const doc = loadCanvasDoc(TMP);
assert.strictEqual(doc.groups.length, 4);
const loaded = loadCodeMap(TMP);
const report = validateCodeMap(TMP, loaded.doc, ['mod-core', 'mod-lang']);
assert.strictEqual(report.ok, true);

// --- build in memory ----------------------------------------------------------------
const files = buildArchDoc(TMP, { summary: doc.summary, groups: doc.groups, edges: doc.edges, report });
const paths = files.map((file) => file.path);
for (const expected of [
    'README.md',
    '02-building-blocks.md',
    '05-code-map.md',
    'modules/mod-core.md',
    'modules/mod-lang.md',
    '01-context.md',
    '03-runtime.md',
    '04-decisions/README.md',
]) {
    assert.ok(paths.includes(expected), `missing ${expected}`);
}
assert.ok(!paths.includes('modules/g-run.md'), 'L1 groups do not get their own file');

const readme = files.find((file) => file.path === 'README.md');
assert.strictEqual(readme.generated, true);
assert.ok(readme.text.includes('核心'));
assert.ok(readme.text.includes('src/core'));
assert.ok(isArchDocGenerated('modules/mod-core.md'));
assert.ok(!isArchDocGenerated('01-context.md'));

const blocks = files.find((file) => file.path === '02-building-blocks.md');
assert.ok(blocks.text.includes('运行'), 'L1 block listed');
assert.ok(blocks.text.includes('函数') || blocks.text.includes('run.ts'), 'block row mentions its members');

const codeMap = files.find((file) => file.path === '05-code-map.md');
assert.ok(codeMap.text.includes('`src/core`'));

const moduleFile = files.find((file) => file.path === 'modules/mod-core.md');
assert.ok(moduleFile.text.includes('src/core'));
assert.ok(moduleFile.text.includes('run.ts'));

// --- write, re-run, drift -----------------------------------------------------------
const out = path.join('docs', 'arch');
const first = writeArchDoc(TMP, out, files, true);
assert.ok(first.written.length >= 8, `wrote ${first.written.length}`);
assert.ok(fs.existsSync(path.join(TMP, out, 'README.md')));
assert.ok(fs.existsSync(path.join(TMP, out, 'modules', 'mod-core.md')));

const second = writeArchDoc(TMP, out, buildArchDoc(TMP, { summary: doc.summary, groups: doc.groups, edges: doc.edges, report }), true);
assert.strictEqual(second.drifted.length, 0);
assert.strictEqual(second.written.length, 0);
assert.ok(second.unchanged.length >= 8);

// A generated file that someone edited by hand is reported as drift and rewritten.
write(path.join(TMP, out, 'README.md'), '# hand edit\n');
const third = writeArchDoc(TMP, out, buildArchDoc(TMP, { summary: doc.summary, groups: doc.groups, edges: doc.edges, report }), false);
assert.ok(third.drifted.includes('README.md'));

// A hand-written template is never overwritten and never reported as drift.
write(path.join(TMP, out, '01-context.md'), '# 我自己的上下文\n');
const fourth = writeArchDoc(TMP, out, buildArchDoc(TMP, { summary: doc.summary, groups: doc.groups, edges: doc.edges, report }), true);
assert.ok(!fourth.drifted.includes('01-context.md'));
assert.strictEqual(fs.readFileSync(path.join(TMP, out, '01-context.md'), 'utf8'), '# 我自己的上下文\n');
assert.strictEqual(fs.readFileSync(path.join(TMP, out, 'README.md'), 'utf8'), readme.text);

// --- stale generated pages are reported and removed --------------------------------
write(path.join(TMP, out, '06-requirements.md'), '# stale requirements page\n');
const orphanCheck = writeArchDoc(TMP, out, buildArchDoc(TMP, { summary: doc.summary, groups: doc.groups, edges: doc.edges, report }), false);
assert.ok(orphanCheck.orphaned.includes('06-requirements.md'), 'stale generated page is reported');
assert.strictEqual(fs.existsSync(path.join(TMP, out, '06-requirements.md')), true, '--check does not delete');
const orphanClean = writeArchDoc(TMP, out, buildArchDoc(TMP, { summary: doc.summary, groups: doc.groups, edges: doc.edges, report }), true);
assert.ok(orphanClean.orphaned.includes('06-requirements.md'));
assert.strictEqual(fs.existsSync(path.join(TMP, out, '06-requirements.md')), false, 'write removes stale generated page');

// --- a hand-written template that does not exist yet is created once ----------------
const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-archdoc-fresh-'));
write(path.join(fresh, '.cfiwv', 'groups.yaml'), 'schema: cfiwv-groups/1\nnodes: []\ngroups: []\nedges: []\n');
const emptyDoc = loadCanvasDoc(fresh);
const emptyFiles = buildArchDoc(fresh, { groups: emptyDoc.groups, edges: emptyDoc.edges, report: { ok: true, modules: [], dirs: [], issues: [] } });
const created = writeArchDoc(fresh, out, emptyFiles, true);
assert.ok(created.written.includes('01-context.md'));

// --- design mode is carried through groups.yaml and surfaced in the README ----------
{
    const file = path.join(TMP, '.cfiwv', 'groups.yaml');
    let text = fs.readFileSync(file, 'utf8').replace('schema: cfiwv-groups/1', 'schema: cfiwv-groups/1\nmode: design');
    // Design fields: duty/interface/non-goals on the module, contract on the block,
    // rationale on the edge — with newlines and a pipe to prove the markdown stays valid.
    text = text.replace(
        '    title: 核心\n    level: 2\n    layer: host',
        '    title: 核心\n    level: 2\n    layer: host\n    description: 把事实变成可讲的图\n    interfaces: |\n      读 groups.yaml\n      写 canvas 模型\n    nonGoals: |\n      不解析源码\n      不做持久化',
    );
    text = text.replace('    title: 运行\n    level: 1', '    title: 运行\n    level: 1\n    contract: 输入 L0 符号，输出 L1 节点');
    text = text.replace('    label: 调用', '    label: 调用\n    rationale: 核心层调用语言层拿到符号');
    fs.writeFileSync(file, text, 'utf8');
    const designDoc = loadCanvasDoc(TMP);
    assert.strictEqual(designDoc.mode, 'design');
    const designFiles = buildArchDoc(TMP, {
        summary: designDoc.summary,
        mode: designDoc.mode,
        groups: designDoc.groups,
        edges: designDoc.edges,
        report,
    });
    const readme = designFiles.find((f) => f.path === 'README.md').text;
    const blocksDoc = designFiles.find((f) => f.path === '02-building-blocks.md').text;
    const moduleDoc = designFiles.find((f) => f.path === 'modules/mod-core.md').text;
    assert.ok(readme.includes('设计态'));
    assert.ok(readme.includes('对外接口') && readme.includes('读 groups.yaml'), 'interfaces in README');
    assert.ok(readme.includes('不做的事') && readme.includes('不解析源码'), 'non-goals in README');
    assert.ok(!readme.includes('对外接口**：读 groups.yaml\n'), 'multi-line interface stays on one line');
    assert.ok(blocksDoc.includes('| 构件 | 职责 | 契约 | 函数 |'), 'contract column in 02');
    assert.ok(blocksDoc.includes('输入 L0 符号，输出 L1 节点'), 'contract text in 02');
    assert.ok(blocksDoc.includes('核心层调用语言层拿到符号'), 'edge rationale in 02 relations');
    assert.ok(moduleDoc.includes('对外接口') && moduleDoc.includes('不解析源码'), 'module page carries design fields');
    assert.ok(
        !designFiles.some((f) => f.text.includes('undefined')),
        'no undefined leaked into the generated docs',
    );
}

console.log('OK arch-doc');
