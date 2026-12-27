// test/core/explain-static.test.js
// Static call evidence is "ours", but it must stay honest: schema checked, only attached
// pairs used, root/head mismatches visible, unresolved counted from stats (not the capped
// unknowns array), and verify accepts a story that legitimately uses static edges.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadStaticGraph, normalizeStaticEvidence, STATIC_GRAPH_SCHEMA } = require('../../src/core/staticGraph.ts');
const { verifyExplain } = require('../../src/core/explain.ts');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-static-'));

function node(sym) {
    return { sym, label: sym, baseLabel: sym, kind: 'function', level: 0, inEdges: 0, outEdges: 0, file: 'src/a.ts', line: 1 };
}
function model(nodes, edges) {
    return { schema: 'cfiwv-canvas/1', level: 0, nodes, edges, layout: {}, allGroups: [], stats: { nodes: nodes.length, edges: edges.length, groups: 0, ungrouped: 0 } };
}

// --- schema + load ---
{
    const file = path.join(TMP, 'bad.json');
    fs.writeFileSync(file, JSON.stringify({ schema: 'something-else' }));
    assert.strictEqual(loadStaticGraph(file).ok, false);
    const good = path.join(TMP, 'good.json');
    fs.writeFileSync(good, JSON.stringify({ schema: STATIC_GRAPH_SCHEMA, root: '/repo', head: 'h1', edges: [], stats: {} }));
    const loaded = loadStaticGraph(good);
    assert.ok(loaded.ok);
    console.log('ok - static graph schema is checked');
}

// --- attached-only filtering + unresolved from stats + root/head ---
{
    const m = model(
        [node('a'), node('b')],
        [{ id: 'e1', from: 'a', to: 'b', kind: 'manual' }],
    );
    const doc = {
        schema: STATIC_GRAPH_SCHEMA,
        root: '/other/checkout',
        head: 'old',
        edges: [
            { from: 'a', to: 'b' },
            { from: 'a', to: 'zzz' },
            { from: 'zzz', to: 'a' },
        ],
        unknowns: new Array(5).fill({ reason: 'x' }),
        stats: { unresolved: 1847 },
    };
    const evidence = normalizeStaticEvidence(doc, m, { head: 'new', root: '/repo' });
    assert.strictEqual(evidence.edges.length, 1, 'only the attached pair is usable');
    assert.strictEqual(evidence.unattachedEdges, 2);
    assert.strictEqual(evidence.unresolvedCalls, 1847, 'stats.unresolved wins over the capped unknowns array');
    assert.strictEqual(evidence.stale, true);
    assert.strictEqual(evidence.rootOk, false);
    console.log('ok - static evidence filters attached pairs and reports root/head issues');
}

// --- verify accepts a story that uses a static edge ---
{
    const m = model([node('a'), node('b')], []);
    const issues = verifyExplain(
        m,
        { anchor: 'a', steps: ['a', 'b'] },
        { staticEdges: [{ from: 'a', to: 'b' }] },
    );
    assert.deepStrictEqual(issues, []);
    const noStatic = verifyExplain(m, { anchor: 'a', steps: ['a', 'b'] }, {});
    assert.ok(noStatic.some((i) => i.rule === 'EXPLAIN-EDGE-MISSING'));
    console.log('ok - verify can be given the same static evidence the story used');
}
