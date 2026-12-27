// test/core/map-scaffold.test.js
// `cfiwv map scaffold`: the mechanical half of groups.yaml comes from the IR, never from a
// retyped id. What must hold:
//   1. the draft is complete and mechanical (id + file/kind/line/className; no label/note);
//   2. it is additive: curated fields survive, an existing edge is not duplicated, and a
//      fragment-owned annotation is never copied into the main file;
//   3. the caps and the needs-review filter are visible in the plan, not silent;
//   4. a broken include composition refuses instead of writing;
//   5. the gate: the scaffolded map passes `map doctor` and the JSON Schemas with zero issues.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    applyMapScaffold,
    mechanicalAnnotation,
    planMapScaffold,
    DEFAULT_MAX_NODES,
} = require('../../src/core/scaffold.ts');
const { loadMapDoc } = require('../../src/core/groups.ts');
const { doctorMap } = require('../../src/core/mapDoctor.ts');
const { validateMapFiles } = require('../../src/core/schemaCheck.ts');

const roots = [];
function makeRoot(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-scaffold-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, '.cfiwv', 'maps'), { recursive: true });
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, 'utf8');
    }
    return root;
}
process.on('exit', () => {
    for (const root of roots) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

function ir(nodes, edges = []) {
    return { schema: 'cfiwv-map/1', nodes, edges, unknowns: [], stats: {} };
}

const NODE_A = { id: 'function:src/a.c:run', kind: 'function', name: 'run', qname: 'run', file: 'src/a.c', line: 12 };
const NODE_B = {
    id: 'method:src/b.h:geo::Shape::area',
    kind: 'method',
    name: 'area',
    qname: 'geo::Shape::area',
    file: 'src/b.h',
    line: 30,
};
const NODE_C = { id: 'function:src/c.c:helper', kind: 'function', name: 'helper', qname: 'helper', file: 'src/c.c', line: 5 };
const NODE_STRUCT = { id: 'struct:src/b.h:geo::Shape', kind: 'struct', name: 'Shape', qname: 'geo::Shape', file: 'src/b.h', line: 8 };

// ---- 1. the draft is complete and mechanical ------------------------------------------
{
    const root = makeRoot({});
    const plan = planMapScaffold(root, ir([NODE_B, NODE_A, NODE_C, NODE_STRUCT]), { edges: true });
    // Deterministic order: by file, then line. The struct is not a default kind.
    assert.deepStrictEqual(plan.nodes, [NODE_A.id, NODE_B.id, NODE_C.id], 'nodes are drafted in file/line order, kinds filtered');
    assert.strictEqual(plan.offered, 3, 'only function/method are candidates by default');
    assert.deepStrictEqual(plan.symbols[NODE_A.id], { kind: 'function', file: 'src/a.c', line: 12 });
    assert.deepStrictEqual(
        plan.symbols[NODE_B.id],
        { kind: 'method', file: 'src/b.h', className: 'Shape', line: 30 },
        'a method carries its owner class; nothing authored (label/note) is invented',
    );
    assert.ok(!('label' in plan.symbols[NODE_A.id]) && !('note' in plan.symbols[NODE_A.id]), 'no authored fields are drafted');

    const applied = applyMapScaffold(root, plan, true);
    assert.strictEqual(applied.written, true);
    const doc = loadMapDoc(root).doc;
    assert.deepStrictEqual(doc.nodes, [NODE_A.id, NODE_B.id, NODE_C.id]);
    assert.strictEqual(doc.symbols[NODE_B.id].className, 'Shape');
    assert.strictEqual(doc.edges.length, 0, 'no IR edge was offered');

    // The draft must be a valid map, not just a written file.
    assert.deepStrictEqual(doctorMap(root).issues, [], 'the scaffolded map passes map doctor');
    assert.deepStrictEqual(validateMapFiles(root), [], 'the scaffolded map passes the JSON Schemas');
    console.log('ok - scaffold drafts the mechanical half and the result passes doctor + schema');
}

// ---- 2. additive: curated content survives, fragment-owned ids are never copied --------
{
    const root = makeRoot({
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            `  - ${NODE_A.id}`,
            `  - ${NODE_B.id}`,
            'symbols:',
            `  ${NODE_A.id}:`,
            '    label: 跑一遍',
            '    note: 人写的说明',
            'edges:',
            `  - from: ${NODE_A.id}`,
            `    to: ${NODE_B.id}`,
            '    label: 调用',
            'includes:',
            '  - maps/mod.yaml',
            '',
        ].join('\n'),
        '.cfiwv/maps/mod.yaml': [
            'schema: cfiwv-fragment/1',
            'id: mod',
            'nodes:',
            `  - ${NODE_C.id}`,
            'symbols:',
            `  ${NODE_C.id}:`,
            '    label: 片段里的',
            '',
        ].join('\n'),
    });
    const authoredCall = { from: NODE_A.id, to: NODE_B.id, kind: 'call', evidence: 'tree-sitter', confidence: 'high' };
    const plan = planMapScaffold(root, ir([NODE_A, NODE_B, NODE_C], [authoredCall]), { edges: true });
    // A is already a node with a curated annotation that is missing `file`/`kind`/`line`.
    assert.deepStrictEqual(plan.nodes, [], 'nothing new to attach');
    assert.deepStrictEqual(Object.keys(plan.symbols), [NODE_B.id], 'only the node without an annotation gets one');
    assert.deepStrictEqual(
        plan.symbols[NODE_B.id],
        { kind: 'method', file: 'src/b.h', className: 'Shape', line: 30 },
        'the drafted annotation is mechanical only',
    );
    assert.deepStrictEqual(
        plan.fills[NODE_A.id],
        { line: 12 },
        'only the field the id cannot derive is filled (kind/file/className come from the id at load time)',
    );
    assert.ok(!plan.fills[NODE_C.id], 'a fragment-owned annotation is not filled from the main file');
    assert.strictEqual(plan.existing.nodes, 3, 'the three candidates are already on the map');
    assert.strictEqual(plan.existing.edges, 1, 'the authored edge is counted as existing, not redrafted');
    assert.deepStrictEqual(plan.edges, [], 'an edge the map already has is never drafted twice');

    applyMapScaffold(root, plan, true);
    const loaded = loadMapDoc(root);
    assert.deepStrictEqual(loaded.errors, [], 'the fragment was not duplicated into the main file');
    assert.strictEqual(loaded.doc.symbols[NODE_A.id].label, '跑一遍', 'curated label survives');
    assert.strictEqual(loaded.doc.symbols[NODE_A.id].note, '人写的说明', 'curated note survives');
    assert.strictEqual(loaded.doc.symbols[NODE_A.id].line, 12, 'the missing mechanical field is filled');
    assert.strictEqual(loaded.doc.symbols[NODE_C.id].label, '片段里的', 'the fragment annotation is untouched');
    assert.strictEqual(loaded.doc.edges.length, 1, 'the authored edge is not duplicated');
    assert.deepStrictEqual(doctorMap(root).issues, [], 'the merged map still passes map doctor');
    console.log('ok - scaffold only adds: curated fields, existing edges and fragment ownership survive');
}

// ---- 3. caps and the needs-review filter are reported ---------------------------------
{
    const root = makeRoot({});
    const calls = [
        { from: NODE_A.id, to: NODE_B.id, kind: 'call', evidence: 'tree-sitter', confidence: 'high' },
        { from: NODE_B.id, to: NODE_A.id, kind: 'call', evidence: 'tree-sitter', confidence: 'needs-review' },
        { from: NODE_A.id, to: NODE_A.id, kind: 'call', evidence: 'tree-sitter', confidence: 'high' },
        { from: NODE_C.id, to: 'function:src/gone.c:missing', kind: 'call', evidence: 'tree-sitter', confidence: 'high' },
    ];
    const capped = planMapScaffold(root, ir([NODE_A, NODE_B, NODE_C], calls), { maxNodes: 2, edges: true });
    assert.deepStrictEqual(capped.nodes, [NODE_A.id, NODE_B.id], 'the cap keeps the first candidates in order');
    assert.strictEqual(capped.dropped.nodes, 1, 'the dropped candidate is counted');
    assert.deepStrictEqual(capped.edges.map((edge) => `${edge.from}->${edge.to}`), [`${NODE_A.id}->${NODE_B.id}`], 'only high-confidence calls between kept nodes');
    assert.strictEqual(capped.dropped.uncertainEdges, 1, 'a needs-review call is skipped, not drafted');
    assert.strictEqual(capped.dropped.edges, 0, 'an endpoint outside the map is not a capped edge');

    const all = planMapScaffold(root, ir([NODE_A, NODE_B, NODE_C], calls), { maxNodes: 0, edges: true, maxEdges: 0 });
    assert.strictEqual(all.nodes.length, 3, '--max-nodes 0 lifts the cap');
    assert.strictEqual(all.edges.length, 1, 'self calls and off-map endpoints are never drafted');
    assert.strictEqual(DEFAULT_MAX_NODES, 400, 'the default cap is a curation-sized draft');
    console.log('ok - caps, off-map endpoints and needs-review calls are filtered and reported');
}

// ---- 4. a broken include composition refuses ------------------------------------------
{
    const root = makeRoot({
        '.cfiwv/groups.yaml': ['schema: cfiwv-groups/1', 'includes:', '  - maps/missing.yaml', ''].join('\n'),
    });
    const plan = planMapScaffold(root, ir([NODE_A]));
    assert.ok(plan.issues.some((issue) => issue.code === 'SCAFFOLD-INCLUDES-BROKEN'), 'the plan reports the broken composition');
    const applied = applyMapScaffold(root, plan, true);
    assert.strictEqual(applied.written, false, 'nothing is written');
    assert.ok(!fs.readFileSync(path.join(root, '.cfiwv/groups.yaml'), 'utf8').includes(NODE_A.id), 'the map is untouched');
    console.log('ok - a broken include composition refuses instead of writing');
}

// ---- 5. mechanicalAnnotation is the id, plus the IR line ------------------------------
{
    assert.deepStrictEqual(mechanicalAnnotation('function:src/a.c:run'), { kind: 'function', file: 'src/a.c' });
    assert.deepStrictEqual(mechanicalAnnotation('method:src/b.h:geo::Shape::area', 30), {
        kind: 'method',
        file: 'src/b.h',
        className: 'Shape',
        line: 30,
    });
    assert.deepStrictEqual(mechanicalAnnotation('function:src/a.c:ns::run'), { kind: 'function', file: 'src/a.c' }, 'a namespaced free function has no owner class');
    assert.deepStrictEqual(mechanicalAnnotation('struct:src/b.h:Shape'), { kind: 'struct', file: 'src/b.h' });
    console.log('ok - mechanical fields come from the id (and the IR line), never from a guess');
}
