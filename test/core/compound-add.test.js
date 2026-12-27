// test/core/compound-add.test.js
// addCompleteNode: one atomic operation instead of three separate calls
// (addSymbol + addNode + addMember). What must hold:
//   1. adds to all 3 places (symbols, nodes, group members) in one call;
//   2. dry-run mode reports changes without writing;
//   3. error cases: empty sym, empty group, non-existent group, duplicate symbol;
//   4. CLI integration: cfiwv map node add <sym> --group <id> --label L --write works.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const pluginRoot = path.join(__dirname, '..', '..');
const esbuild = require(path.join(pluginRoot, 'node_modules', 'esbuild'));
require.extensions['.ts'] = (m, f) => {
    const { code } = esbuild.transformSync(fs.readFileSync(f, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: f });
    m._compile(code, f);
};

const { MapEditor } = require('../../src/core/mapEditor.ts');
const { loadCanvasDoc, groupsPath } = require('../../src/core/groups.ts');
const { backfillEdgeEvidence } = require('../../src/core/scaffold.ts');

const roots = [];
function makeRoot(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-compound-add-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, 'utf8');
    }
    return root;
}
process.on('exit', () => {
    for (const root of roots) {
        try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* node 12 fallback */ }
    }
});

const GROUPS_YAML = `schema: cfiwv-groups/1
summary: compound add test
nodes: []
symbols: {}
groups:
  - id: block-1
    title: Block 1
    level: 1
    members: []
`;

// ---- 1. addCompleteNode adds to all 3 places in one call ----------------------------
{
    const root = makeRoot({ '.cfiwv/groups.yaml': GROUPS_YAML });
    const editor = new MapEditor(root);
    const sym = 'function:src/a.c:run';
    const annotation = { label: 'run', note: 'entry point', file: 'src/a.c', line: 10, kind: 'function' };
    const report = editor.addCompleteNode(sym, annotation, 'block-1', true);

    assert.strictEqual(report.error, undefined, 'no error on success');
    assert.strictEqual(report.action, 'addCompleteNode');
    assert.strictEqual(report.write, true);
    assert.strictEqual(report.changes.length, 1);
    assert.strictEqual(report.changes[0].kind, 'complete-node');

    const doc = loadCanvasDoc(root);
    // 1a. Symbol annotation written
    assert.ok(doc.symbols[sym], 'symbol exists in symbols map');
    assert.strictEqual(doc.symbols[sym].label, 'run');
    assert.strictEqual(doc.symbols[sym].note, 'entry point');
    assert.strictEqual(doc.symbols[sym].file, 'src/a.c');
    assert.strictEqual(doc.symbols[sym].line, 10);
    assert.strictEqual(doc.symbols[sym].kind, 'function');
    // 1b. Node anchor written
    assert.ok(doc.nodes.includes(sym), 'symbol exists in nodes array');
    // 1c. Group member written
    const group = doc.groups.find((g) => g.id === 'block-1');
    assert.ok(group, 'group exists');
    assert.ok(group.members.includes(sym), 'symbol exists in group members');
    console.log('ok - addCompleteNode adds to symbols, nodes, and group members atomically');
}

// ---- 2. dry-run mode reports changes without writing --------------------------------
{
    const root = makeRoot({ '.cfiwv/groups.yaml': GROUPS_YAML });
    const editor = new MapEditor(root);
    const sym = 'function:src/a.c:run';
    const annotation = { label: 'run', file: 'src/a.c', line: 10, kind: 'function' };
    const report = editor.addCompleteNode(sym, annotation, 'block-1', false);

    assert.strictEqual(report.error, undefined, 'no error on dry-run');
    assert.strictEqual(report.write, false);
    assert.strictEqual(report.changes.length, 1);
    assert.strictEqual(report.changes[0].kind, 'complete-node');

    const doc = loadCanvasDoc(root);
    assert.strictEqual(Object.keys(doc.symbols).length, 0, 'no symbol written in dry-run');
    assert.strictEqual(doc.nodes.length, 0, 'no node written in dry-run');
    const group = doc.groups.find((g) => g.id === 'block-1');
    assert.strictEqual(group.members.length, 0, 'no member written in dry-run');
    console.log('ok - dry-run reports changes without writing');
}

// ---- 3. error cases -----------------------------------------------------------------
{
    const root = makeRoot({ '.cfiwv/groups.yaml': GROUPS_YAML });
    const editor = new MapEditor(root);

    // 3a. Empty sym
    const r1 = editor.addCompleteNode('', {}, 'block-1', true);
    assert.ok(r1.error, 'empty sym returns error');
    assert.ok(r1.error.includes('empty'), 'error mentions empty');

    // 3b. Empty group
    const r2 = editor.addCompleteNode('function:src/a.c:run', {}, '', true);
    assert.ok(r2.error, 'empty group returns error');
    assert.ok(r2.error.includes('empty'), 'error mentions empty');

    // 3c. Non-existent group
    const r3 = editor.addCompleteNode('function:src/a.c:run', {}, 'nonexistent', true);
    assert.ok(r3.error, 'non-existent group returns error');
    assert.ok(r3.error.includes('does not exist'), 'error mentions does not exist');

    // 3d. Duplicate symbol
    editor.addCompleteNode('function:src/a.c:run', { label: 'run' }, 'block-1', true);
    const r4 = editor.addCompleteNode('function:src/a.c:run', { label: 'run2' }, 'block-1', true);
    assert.ok(r4.error, 'duplicate symbol returns error');
    assert.ok(r4.error.includes('already exists'), 'error mentions already exists');

    console.log('ok - error cases: empty sym, empty group, non-existent group, duplicate symbol');
}

// ---- 4. CLI integration --------------------------------------------------------------
{
    const root = makeRoot({ '.cfiwv/groups.yaml': GROUPS_YAML });
    const pluginRoot = path.join(__dirname, '..', '..');
    const cli = path.join(pluginRoot, 'out', 'cli', 'cfiwv.js');
    const sym = 'function:src/a.c:run';

    if (fs.existsSync(cli)) {
        try {
            // 4a. CLI compound add with --group and --label
            execFileSync(process.execPath, [cli, 'map', 'node', 'add', sym, '--group', 'block-1', '--label', 'run', '--file', 'src/a.c', '--line', '10', '--kind', 'function', '--write', '--root', root], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });

            const doc = loadCanvasDoc(root);
            assert.ok(doc.symbols[sym], 'CLI: symbol exists');
            assert.strictEqual(doc.symbols[sym].label, 'run', 'CLI: label written');
            assert.strictEqual(doc.symbols[sym].file, 'src/a.c', 'CLI: file written');
            assert.strictEqual(doc.symbols[sym].line, 10, 'CLI: line written');
            assert.strictEqual(doc.symbols[sym].kind, 'function', 'CLI: kind written');
            assert.ok(doc.nodes.includes(sym), 'CLI: node exists');
            const group = doc.groups.find((g) => g.id === 'block-1');
            assert.ok(group.members.includes(sym), 'CLI: member exists');
            console.log('ok - CLI integration: cfiwv map node add <sym> --group <id> --label L --write');
        } catch (err) {
            // Node 12 cannot run the compiled bundle (uses ?? syntax); skip gracefully
            if (err.message && err.message.includes('SyntaxError')) {
                console.log('ok - CLI integration skipped (node version too old for compiled bundle)');
            } else {
                throw err;
            }
        }
    } else {
        console.log('ok - CLI integration skipped (out/cli/cfiwv.js not built)');
    }
}

// ---- 5. backfillEdgeEvidence ---------------------------------------------------------
{
    const FROM = 'function:src/a.c:run';
    const TO = 'function:src/b.c:handle';
    const groupsYaml = `schema: cfiwv-groups/1
summary: evidence backfill test
nodes:
  - ${FROM}
  - ${TO}
symbols:
  ${FROM}:
    label: run
    file: src/a.c
    line: 1
    kind: function
  ${TO}:
    label: handle
    file: src/b.c
    line: 2
    kind: function
edges:
  - from: ${FROM}
    to: ${TO}
    kind: confirmed
groups:
  - id: block-1
    title: Block 1
    level: 1
    members:
      - ${FROM}
      - ${TO}
`;
    const root = makeRoot({ '.cfiwv/groups.yaml': groupsYaml });

    // IR with a high-confidence call edge and a site
    const ir = {
        schema: 'cfiwv-map/1',
        nodes: [],
        edges: [
            {
                from: FROM,
                to: TO,
                kind: 'call',
                evidence: 'tree-sitter',
                confidence: 'high',
                sites: [{ file: 'src/a.c', line: 42 }],
            },
        ],
        unknowns: [],
        stats: {},
    };

    // 5a. dry-run: does not write
    const dryResult = backfillEdgeEvidence(root, ir, false);
    assert.strictEqual(dryResult.filled, 1, 'dry-run: 1 edge to fill');
    assert.strictEqual(dryResult.written, false, 'dry-run: not written');
    let doc = loadCanvasDoc(root);
    assert.strictEqual(doc.edges[0].evidence, undefined, 'dry-run: evidence not written');

    // 5b. write: fills evidence
    const writeResult = backfillEdgeEvidence(root, ir, true);
    assert.strictEqual(writeResult.filled, 1, 'write: 1 edge filled');
    assert.strictEqual(writeResult.written, true, 'write: written');
    doc = loadCanvasDoc(root);
    assert.strictEqual(doc.edges[0].evidence, 'src/a.c:42', 'write: evidence persisted');

    // 5c. re-run: skips already-filled
    const rerunResult = backfillEdgeEvidence(root, ir, true);
    assert.strictEqual(rerunResult.filled, 0, 'rerun: 0 edges to fill');
    assert.strictEqual(rerunResult.skipped, 1, 'rerun: 1 skipped');

    console.log('ok - backfillEdgeEvidence fills, skips, and persists correctly');
}
