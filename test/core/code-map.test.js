// codeMap: `.cfiwv/code-map.yaml` owns the directory decision, so validation and
// scaffolding can stay honest: no folder is inferred from a group title, and an
// existing file is never overwritten.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    CODEMAP_SCHEMA,
    codeMapPath,
    loadCodeMap,
    validateCodeMap,
    planScaffold,
    applyScaffold,
    renderCodeMapMarkdown,
    isScaffoldLang,
} = require('../../src/core/codeMap');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-codemap-'));
const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
};

write(
    codeMapPath(TMP),
    `schema: ${CODEMAP_SCHEMA}
layout:
  - path: src
  - path: docs
modules:
  - id: mod-host
    dir: src/host
    lang: ts
    entry: index.ts
    files: [index.ts, activate.ts]
    note: 激活与命令注册
  - id: mod-core
    dir: src/core
    lang: cpp
    files: [core.hpp, core.cpp]
`
);

// --- load ---------------------------------------------------------------------------
const loaded = loadCodeMap(TMP);
assert.ok(loaded.doc, 'doc parsed');
assert.strictEqual(loaded.doc.schema, CODEMAP_SCHEMA);
assert.strictEqual(loaded.doc.modules.length, 2);
assert.deepStrictEqual(loaded.doc.modules[0].files, ['index.ts', 'activate.ts']);
assert.strictEqual(loaded.doc.layout.length, 2);

// --- validate: a drawn module without a code-map entry is fine; the reverse warns ---
{
    const report = validateCodeMap(TMP, loaded.doc, ['mod-host', 'mod-core', 'mod-undrawn']);
    assert.strictEqual(report.ok, true);
    assert.strictEqual(report.modules.length, 2);
    assert.ok(!report.issues.some((issue) => issue.code === 'MODULE-UNKNOWN-GROUP'));
    // An id that was never drawn warns but does not fail.
    const unknown = validateCodeMap(TMP, loaded.doc, ['mod-host']);
    assert.ok(unknown.issues.some((issue) => issue.code === 'MODULE-UNKNOWN-GROUP' && issue.severity === 'warn'));
    assert.strictEqual(unknown.ok, true);
}

// --- validation: unsafe paths and duplicate ids are errors --------------------------
{
    const bad = {
        schema: CODEMAP_SCHEMA,
        layout: [{ path: '../outside' }],
        modules: [
            { id: 'a', dir: '/abs/path', files: [] },
            { id: 'b', dir: 'src/a', files: ['../escape.cpp'] },
            { id: 'b', dir: 'src/b', files: [] },
        ],
    };
    const report = validateCodeMap(TMP, bad, []);
    assert.strictEqual(report.ok, false);
    const codes = report.issues.map((issue) => issue.code);
    assert.ok(codes.includes('DIR-UNSAFE'));
    assert.ok(codes.includes('MODULE-DUP-ID'));
    assert.ok(codes.includes('FILE-UNSAFE'));
}

// --- plan: existing files are skipped, missing ones become stubs --------------------
{
    write(path.join(TMP, 'src/host/index.ts'), 'export const handWritten = true;\n');
    const report = validateCodeMap(TMP, loaded.doc, ['mod-host', 'mod-core']);
    const plan = planScaffold(TMP, report, { lang: 'ts', titles: new Map([['mod-host', '宿主接入']]) });
    const files = plan.entries.filter((entry) => entry.kind === 'file').map((entry) => entry.path);
    assert.ok(!files.includes('src/host/index.ts'), 'hand-written file is kept out of the plan');
    assert.ok(files.includes('src/host/activate.ts'));
    assert.ok(files.includes('src/core/core.hpp'));
    assert.ok(plan.entries.some((entry) => entry.kind === 'dir' && entry.path === 'src/host'));
    const stub = plan.entries.find((entry) => entry.path === 'src/host/activate.ts').content;
    assert.ok(stub.includes('模块：mod-host（宿主接入）'));
}

// --- apply: dry run writes nothing; --write creates dirs/stubs + manifest ----------
{
    const report = validateCodeMap(TMP, loaded.doc, ['mod-host']);
    const plan = planScaffold(TMP, report, { lang: 'cpp' });

    const dry = applyScaffold(TMP, plan, false);
    assert.ok(dry.created.includes('src/host/activate.ts'));
    assert.ok(!fs.existsSync(path.join(TMP, 'src/host/activate.ts')), 'dry run must not write');
    assert.ok(!fs.existsSync(path.join(TMP, 'src/core/core.cpp')));

    const real = applyScaffold(TMP, plan, true);
    assert.ok(real.created.length > 0);
    assert.ok(fs.existsSync(path.join(TMP, 'src/host/activate.ts')));
    assert.ok(fs.readFileSync(path.join(TMP, 'src/host/activate.ts'), 'utf8').includes('TODO: activate'));
    assert.ok(fs.existsSync(path.join(TMP, '.cfiwv/scaffold.json')));
    const manifest = JSON.parse(fs.readFileSync(path.join(TMP, '.cfiwv/scaffold.json'), 'utf8'));
    assert.strictEqual(manifest.schema, 'cfiwv-scaffold/1');
    assert.ok(manifest.entries.length > 0);

    // Second run: everything exists, so nothing is created again.
    const again = applyScaffold(TMP, planScaffold(TMP, validateCodeMap(TMP, loaded.doc, ['mod-host']), {}), true);
    assert.strictEqual(again.created.length, 0);
}

// --- markdown for docs/arch/05 -----------------------------------------------------
{
    const md = renderCodeMapMarkdown(validateCodeMap(TMP, loaded.doc, ['mod-host', 'mod-core']), new Map([['mod-host', '宿主接入']]));
    assert.ok(md.includes('# 05 代码目录分配'));
    assert.ok(md.includes('宿主接入 (`mod-host`)'));
    assert.ok(md.includes('`src/host`'));
}

// --- lang guard + missing file -----------------------------------------------------
assert.ok(isScaffoldLang('cpp') && isScaffoldLang('ts') && !isScaffoldLang('rust'));
{
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-codemap-empty-'));
    const missing = loadCodeMap(empty);
    assert.ok(missing.error && missing.error.code === 'CODEMAP-MISSING');
    const report = validateCodeMap(empty, missing.doc, []);
    assert.strictEqual(report.ok, false);
}

// --- docs: the drawn design travels into the stub header -------------------------
{
    const docReport = {
        ok: true,
        dirs: [],
        issues: [],
        modules: [
            { id: 'mod-doc', dir: 'src/doc-host', lang: 'ts', files: ['activate.ts'], note: '激活与命令注册' },
            { id: 'mod-doc-py', dir: 'src/doc-py', lang: 'py', files: ['main.py'] },
            { id: 'mod-nodoc', dir: 'src/doc-none', lang: 'cpp', files: ['core.cpp'] },
        ],
    };
    const titles = new Map([['mod-doc', '宿主接入']]);
    const contentOf = (plan, p) => plan.entries.find((entry) => entry.path === p).content;
    const head = '// 由 `cfiwv arch scaffold` 生成；写真正的实现时保留头两行或整段替换。';
    const headPy = head.replace('//', '#');

    // docs 缺省：逐字节等于改动前的内容。
    const plain = contentOf(planScaffold(TMP, docReport, { lang: 'ts', titles }), 'src/doc-host/activate.ts');
    assert.strictEqual(
        plain,
        '// src/doc-host/activate.ts\n// 模块：mod-doc（宿主接入） — 激活与命令注册\n' +
            `${head}\n\nexport {}; // TODO: activate\n`
    );
    const plainPy = contentOf(planScaffold(TMP, docReport, { lang: 'ts', titles }), 'src/doc-py/main.py');
    assert.strictEqual(
        plainPy,
        '# src/doc-py/main.py\n# 模块：mod-doc-py\n' + `${headPy}\n\n\n# TODO: main\n`
    );

    // docs 里没有这个模块 / 字段全空：同样逐字节不变。
    const emptyDocs = new Map([
        ['mod-doc', { description: '   ', components: [{ title: '  ' }, null] }],
        ['mod-nodoc', {}],
    ]);
    const withEmpty = planScaffold(TMP, docReport, { lang: 'ts', titles, docs: emptyDocs });
    assert.strictEqual(contentOf(withEmpty, 'src/doc-host/activate.ts'), plain);
    assert.strictEqual(contentOf(withEmpty, 'src/doc-py/main.py'), plainPy);
    assert.ok(!contentOf(withEmpty, 'src/doc-none/core.cpp').includes('职责'));

    // docs 存在：职责 / 对外接口 / 不做 / 构件契约都进头注释，位置在 TODO 行之前。
    const docs = new Map([
        [
            'mod-doc',
            {
                description: '负责扩展激活\n与命令注册',
                interfaces: 'activate() / deactivate()',
                nonGoals: '不管理配置持久化',
                components: [
                    { title: '解析器', contract: '输入 -> 输出\n失败时报错' },
                    { title: '渲染器' },
                ],
            },
        ],
        ['mod-doc-py', { description: '脚本入口', components: [{ title: '主循环', contract: '每帧一次' }] }],
    ]);
    const plan = planScaffold(TMP, docReport, { lang: 'ts', titles, docs });
    const stub = contentOf(plan, 'src/doc-host/activate.ts');
    const lines = stub.split('\n');
    assert.ok(stub.includes('// 职责：负责扩展激活'));
    assert.ok(stub.includes('// 对外接口：activate() / deactivate()'));
    assert.ok(stub.includes('// 不做：不管理配置持久化'));
    assert.ok(stub.includes('// TODO: 解析器 — 输入 -> 输出'));
    assert.ok(stub.includes('// TODO: 渲染器 — （契约待补）'));
    // 多行文本逐行加前缀：不加的话第二行就变成代码了。
    assert.ok(lines.includes('// 与命令注册'), '第二行也带注释前缀');
    assert.ok(lines.includes('// 失败时报错'));
    assert.ok(!stub.includes('负责扩展激活\n与命令注册'), '原文不能带着换行留在同一行注释里');
    assert.ok(lines.every((line) => line === '' || line.startsWith('// ') || line === 'export {}; // TODO: activate'));
    // 文档块在头注释之后、文件 TODO 之前。
    assert.ok(stub.indexOf('// 职责：') > stub.indexOf(head));
    assert.ok(stub.indexOf('// TODO: 解析器') < stub.indexOf('export {}; // TODO: activate'));
    // 只有 description 时只输出职责一行。
    const onlyDesc = contentOf(planScaffold(TMP, docReport, { lang: 'ts', titles, docs: new Map([['mod-doc', { description: '只写职责' }]]) }), 'src/doc-host/activate.ts');
    assert.ok(onlyDesc.includes('// 职责：只写职责'));
    assert.ok(!onlyDesc.includes('对外接口') && !onlyDesc.includes('不做') && !onlyDesc.includes('TODO: 解析器'));

    // python 用 `# ` 前缀。
    const py = contentOf(plan, 'src/doc-py/main.py');
    assert.ok(py.includes('# 职责：脚本入口'));
    assert.ok(py.includes('# TODO: 主循环 — 每帧一次'));
    assert.ok(!py.includes('// 职责'));
    assert.ok(py.split('\n').every((line) => line === '' || line.startsWith('# ') || line === '# TODO: main'));

    // 超长字段截断到 300 字符并加省略号。
    const long = 'x'.repeat(400);
    const clipped = contentOf(planScaffold(TMP, docReport, { lang: 'ts', titles, docs: new Map([['mod-doc', { description: long, components: [{ title: '长契约', contract: long }] }]]) }), 'src/doc-host/activate.ts');
    assert.ok(clipped.includes(`// 职责：${'x'.repeat(300)}…`));
    assert.ok(!clipped.includes('x'.repeat(301)));
    assert.ok(clipped.includes(`// TODO: 长契约 — ${'x'.repeat(300)}…`));
    assert.ok(clipped.length < 2000, '骨架不能因为一段设计文本变成巨型文件');
}

console.log('OK code-map');
