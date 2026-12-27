// Edge `evidence` (file:line) must survive every write path, and `kind: confirmed` must be
// verifiable. The bug this guards: a field only the parser knows (or only the cleaner
// knows) is silently dropped the next time the canvas saves groups.yaml.
//
// What must hold:
//   1. load -> save -> load keeps `evidence` (updateCanvasDoc, undo/redo replace, and the
//      explicit addEdge/updateEdge writers);
//   2. the emitted JSON Schema accepts `evidence` (parser + schema must land together);
//   3. `map scaffold --edges` fills `evidence` from the IR call site and leaves `kind`
//      unset — a machine having seen a call site is not a human having verified it;
//   4. canvas-check refuses a `confirmed` edge nobody can verify (EDGE-CONFIRMED-NO-EVIDENCE)
//      and a malformed value (EDGE-EVIDENCE-BAD), with or without --code.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
    groupsPath,
    loadCanvasDoc,
    replaceCanvasDoc,
    addNode,
    addEdge,
    updateEdge,
} = require('../../src/core/groups.ts');
const { planMapScaffold, applyMapScaffold } = require('../../src/core/scaffold.ts');
const { validateMapFiles } = require('../../src/core/schemaCheck.ts');

const roots = [];
function makeRoot(prefix) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    roots.push(root);
    return root;
}
process.on('exit', () => {
    for (const root of roots) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

const EVIDENCE = 'drivers/pci/controller/dwc/pcie-dw-rockchip.c:812';
const FROM = 'function:src/a.ts:run';
const TO = 'function:src/b.ts:handle';

const INITIAL = `schema: cfiwv-groups/1
summary: evidence 往返测试
nodes:
  - ${FROM}
  - ${TO}
symbols:
  ${FROM}:
    label: run
    note: 跑一遍；失败返回空
    file: src/a.ts
    line: 1
    kind: function
  ${TO}:
    label: handle
    note: 处理一下；失败返回空
    file: src/b.ts
    line: 2
    kind: function
edges:
  - from: ${FROM}
    to: ${TO}
    label: 调用
    kind: confirmed
    evidence: "${EVIDENCE}"
`;

// ---- 1. load -> save -> load ----------------------------------------------------------
{
    const root = makeRoot('cfiwv-edge-evidence-');
    const file = groupsPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, INITIAL, 'utf8');

    const loaded = loadCanvasDoc(root);
    assert.strictEqual(loaded.edges.length, 1);
    assert.strictEqual(loaded.edges[0].evidence, EVIDENCE, 'the parser reads evidence');
    assert.strictEqual(loaded.edges[0].kind, 'confirmed');

    // A save through the canvas write path (updateCanvasDoc -> cleanEdges).
    addNode(root, 'function:src/c.ts:extra');
    let text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(`evidence: ${EVIDENCE}`) || text.includes(`evidence: "${EVIDENCE}"`), 'the cleaner writes evidence back');
    let reread = loadCanvasDoc(root);
    assert.strictEqual(reread.edges[0].evidence, EVIDENCE, 'evidence survives a canvas save');

    // Undo/redo replaces the whole document.
    replaceCanvasDoc(root, reread);
    reread = loadCanvasDoc(root);
    assert.strictEqual(reread.edges[0].evidence, EVIDENCE, 'evidence survives an undo/redo snapshot');

    // An unrelated edge patch must not touch it.
    updateEdge(root, FROM, TO, { label: '改个标签' });
    reread = loadCanvasDoc(root);
    assert.strictEqual(reread.edges[0].label, '改个标签');
    assert.strictEqual(reread.edges[0].evidence, EVIDENCE, 'patching another field keeps evidence');

    // addEdge on an existing pair without evidence leaves it alone; with evidence it writes.
    addEdge(root, { from: FROM, to: TO, color: '#4aa3ff' });
    assert.strictEqual(loadCanvasDoc(root).edges[0].evidence, EVIDENCE, 'addEdge without evidence keeps it');
    addEdge(root, { from: FROM, to: TO, evidence: '  src/b.ts:9  ' });
    assert.strictEqual(loadCanvasDoc(root).edges[0].evidence, 'src/b.ts:9', 'addEdge writes a trimmed evidence');

    // updateEdge sets and clears it.
    updateEdge(root, FROM, TO, { evidence: 'src/a.ts:3' });
    assert.strictEqual(loadCanvasDoc(root).edges[0].evidence, 'src/a.ts:3');
    updateEdge(root, FROM, TO, { evidence: '' });
    assert.strictEqual(loadCanvasDoc(root).edges[0].evidence, undefined, 'an empty evidence clears the field');

    // A new edge can be created with evidence.
    const created = addEdge(root, { from: TO, to: 'function:src/c.ts:extra', kind: 'manual', evidence: EVIDENCE });
    assert.strictEqual(created.find((edge) => edge.from === TO).evidence, EVIDENCE);
    assert.strictEqual(loadCanvasDoc(root).edges.find((edge) => edge.from === TO).evidence, EVIDENCE);

    // ---- 2. the emitted schema accepts the field (additionalProperties: false) ----------
    const issues = validateMapFiles(root).filter((issue) => issue.severity === 'error');
    assert.deepStrictEqual(
        issues.map((issue) => `${issue.file} ${issue.path}: ${issue.detail}`),
        [],
        'a map with edge evidence passes the JSON Schemas',
    );
    console.log('ok - evidence survives load -> save -> load on every write path, and the schema accepts it');
}

// ---- 3. `map scaffold --edges` records where the call was seen, and no kind ------------
{
    const root = makeRoot('cfiwv-edge-evidence-scaffold-');
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    const NODE_A = { id: 'function:src/a.c:run', kind: 'function', name: 'run', qname: 'run', file: 'src/a.c', line: 12 };
    const NODE_B = { id: 'function:src/b.c:helper', kind: 'function', name: 'helper', qname: 'helper', file: 'src/b.c', line: 5 };
    const ir = {
        schema: 'cfiwv-map/1',
        nodes: [NODE_A, NODE_B],
        edges: [
            {
                from: NODE_A.id,
                to: NODE_B.id,
                kind: 'call',
                evidence: 'tree-sitter',
                confidence: 'high',
                sites: [{ file: 'src/a.c', line: 42 }, { file: 'src/a.c', line: 77 }],
            },
            {
                from: NODE_B.id,
                to: NODE_A.id,
                kind: 'call',
                evidence: 'tree-sitter',
                confidence: 'high',
                // no sites: nothing to record
            },
        ],
        unknowns: [],
        stats: {},
    };
    const plan = planMapScaffold(root, ir, { edges: true });
    const drafted = plan.edges.find((edge) => edge.from === NODE_A.id);
    assert.strictEqual(drafted.evidence, 'src/a.c:42', 'evidence comes from sites[0] as file:line');
    assert.strictEqual(drafted.kind, undefined, 'a scaffolded edge is not confirmed: kind stays unset');
    const withoutSite = plan.edges.find((edge) => edge.from === NODE_B.id);
    assert.strictEqual(withoutSite.evidence, undefined, 'an edge with no call site gets no evidence');

    applyMapScaffold(root, plan, true);
    const written = loadCanvasDoc(root).edges.find((edge) => edge.from === NODE_A.id);
    assert.strictEqual(written.evidence, 'src/a.c:42', 'applyMapScaffold writes the evidence it planned');
    assert.strictEqual(written.kind, undefined, 'the drafted edge stays manual by default');
    console.log('ok - scaffold drafts evidence from the IR call site and never sets kind');
}

// ---- 4. the checker rules --------------------------------------------------------------
const REPO = path.resolve(__dirname, '..', '..');
const CHECKER = path.join(REPO, 'scripts', 'canvas-check.cjs');

function writeMap(root, evidenceLine) {
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    const lines = [
        'schema: cfiwv-groups/1',
        'summary: 一句话说明这个系统',
        'nodes:',
        '  - function:src/a.cpp:a',
        '  - function:src/a.cpp:b',
        'symbols:',
        '  function:src/a.cpp:a:',
        '    label: a',
        '    note: 负责一件事；失败就返回空结果',
        '    file: src/a.cpp',
        '    line: 1',
        '    kind: function',
        '  function:src/a.cpp:b:',
        '    label: b',
        '    note: 负责一件事；失败就返回空结果',
        '    file: src/a.cpp',
        '    line: 2',
        '    kind: function',
        'groups:',
        '  - id: g1',
        '    title: 构件一',
        '    level: 1',
        '    description: 构件说明',
        '    members:',
        '      - function:src/a.cpp:a',
        '      - function:src/a.cpp:b',
        'edges:',
        '  - from: function:src/a.cpp:a',
        '    to: function:src/a.cpp:b',
        '    kind: confirmed',
    ];
    if (evidenceLine !== undefined) lines.push(evidenceLine);
    fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), `${lines.join('\n')}\n`, 'utf8');
}

function check(root, extraArgs = []) {
    try {
        const stdout = execFileSync(process.execPath, [CHECKER, '--root', root].concat(extraArgs), {
            cwd: REPO,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { status: 0, output: stdout };
    } catch (error) {
        return { status: error.status || 1, output: `${error.stdout || ''}${error.stderr || ''}` };
    }
}

function withCode(files) {
    const root = makeRoot('cfiwv-edge-evidence-check-');
    const code = makeRoot('cfiwv-edge-evidence-code-');
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(code, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, 'utf8');
    }
    return { root, code };
}

{
    // confirmed without evidence: an error even when nothing can be verified
    const root = makeRoot('cfiwv-edge-evidence-check-');
    writeMap(root);
    const result = check(root);
    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('EDGE-CONFIRMED-NO-EVIDENCE'), result.output);
    console.log('ok - a confirmed edge without evidence fails');
}

{
    // malformed value: an error with or without --code
    const { root, code } = withCode({ 'src/a.cpp': 'int a();\nint b();\n' });
    writeMap(root, '    evidence: src/a.cpp');
    const noCode = check(root);
    assert.strictEqual(noCode.status, 1, noCode.output);
    assert.ok(noCode.output.includes('EDGE-EVIDENCE-BAD'), noCode.output);
    const checked = check(root, ['--code', code]);
    assert.ok(checked.output.includes('EDGE-EVIDENCE-BAD'), checked.output);
    console.log('ok - a malformed evidence value fails with and without --code');
}

{
    // under --code the file must exist and the line must be in range
    const { root, code } = withCode({ 'src/a.cpp': 'int a();\nint b();\n' });
    writeMap(root, '    evidence: src/a.cpp:99');
    const outOfRange = check(root, ['--code', code]);
    assert.strictEqual(outOfRange.status, 1, outOfRange.output);
    assert.ok(outOfRange.output.includes('EDGE-CONFIRMED-NO-EVIDENCE'), outOfRange.output);

    writeMap(root, '    evidence: src/gone.cpp:1');
    const missing = check(root, ['--code', code]);
    assert.strictEqual(missing.status, 1, missing.output);
    assert.ok(missing.output.includes('EDGE-CONFIRMED-NO-EVIDENCE'), missing.output);

    writeMap(root, '    evidence: src/a.cpp:2');
    const good = check(root, ['--code', code]);
    assert.ok(!good.output.includes('EDGE-CONFIRMED-NO-EVIDENCE'), good.output);
    assert.ok(!good.output.includes('EDGE-EVIDENCE-BAD'), good.output);
    console.log('ok - a confirmed edge is verifiable only when its file:line really exists');
}
