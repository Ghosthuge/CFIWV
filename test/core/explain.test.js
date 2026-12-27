// test/core/explain.test.js
// explain() is a pure query over a CanvasModel: deterministic order, tree->story
// linearisation, contiguous group runs, budget, and a fail-closed verifier.
const assert = require('assert');
const { explain, verifyExplain } = require('../../src/core/explain.ts');

function node(sym, band, label) {
    return {
        sym,
        label: label || sym,
        baseLabel: label || sym,
        kind: 'function',
        level: 0,
        band: band ? { id: band, title: band.toUpperCase() } : undefined,
        ancestors: band ? [{ level: 1, id: band, title: band.toUpperCase() }] : [],
        inEdges: 0,
        outEdges: 0,
        file: 'src/a.ts',
        line: 1,
    };
}

function edge(from, to, kind = 'manual') {
    return { id: `edge:${from}->${to}`, from, to, kind };
}

function model(nodes, edges) {
    return {
        schema: 'cfiwv-canvas/1',
        level: 0,
        nodes,
        edges,
        layout: {},
        allGroups: [
            { id: 'g1', title: 'G1', level: 1 },
            { id: 'g2', title: 'G2', level: 1 },
        ],
        stats: { nodes: nodes.length, edges: edges.length, groups: 2, ungrouped: 0 },
    };
}

// --- linear story ---
{
    const m = model([node('a:f:a'), node('b:f:b'), node('c:f:c')], [edge('a:f:a', 'b:f:b'), edge('b:f:b', 'c:f:c')]);
    const result = explain({ model: m, anchor: 'a:f:a' });
    assert.deepStrictEqual(result.steps.map((s) => s.sym), ['a:f:a', 'b:f:b', 'c:f:c']);
    assert.strictEqual(result.steps[0].parent, undefined);
    assert.strictEqual(result.steps[1].parent, 'step:a:f:a');
    assert.strictEqual(result.steps[1].edge.kind, 'manual');
    assert.strictEqual(result.levels.L0.length, 3);
    console.log('ok - explain linearises a chain into a story');
}

// --- order does not depend on edge input order ---
{
    const nodes = [node('a:f:a'), node('b:f:b'), node('c:f:c'), node('d:f:d')];
    const edges = [edge('a:f:a', 'b:f:b'), edge('a:f:a', 'c:f:c'), edge('b:f:b', 'd:f:d')];
    const forward = explain({ model: model(nodes, edges), anchor: 'a:f:a' });
    const backward = explain({ model: model(nodes, edges.slice().reverse()), anchor: 'a:f:a' });
    assert.deepStrictEqual(forward.steps.map((s) => s.sym), backward.steps.map((s) => s.sym));
    console.log('ok - story order is deterministic regardless of edge order');
}

// --- cycles terminate ---
{
    const m = model([node('a:f:a'), node('b:f:b')], [edge('a:f:a', 'b:f:b'), edge('b:f:b', 'a:f:a')]);
    const result = explain({ model: m, anchor: 'a:f:a' });
    assert.deepStrictEqual(result.steps.map((s) => s.sym), ['a:f:a', 'b:f:b']);
    console.log('ok - cycles terminate');
}

// --- budget ---
{
    const nodes = [node('a:f:a'), node('b:f:b'), node('c:f:c')];
    const edges = [edge('a:f:a', 'b:f:b'), edge('b:f:b', 'c:f:c')];
    const result = explain({ model: model(nodes, edges), anchor: 'a:f:a', maxSteps: 2 });
    assert.strictEqual(result.steps.length, 2);
    assert.strictEqual(result.meta.truncated, true);
    assert.ok(result.unknowns.some((u) => u.kind === 'truncated'));
    console.log('ok - budget truncates explicitly');
}

// --- non-symbol anchors are refused honestly ---
{
    const m = model([node('a:f:a')], []);
    assert.ok(explain({ model: m, anchor: 'band:g1' }).unknowns.some((u) => u.kind === 'edge-anchor-unsupported'));
    assert.ok(explain({ model: m, anchor: 'aggregate:g1|g2' }).unknowns.some((u) => u.kind === 'bundle-anchor-unsupported'));
    const missing = explain({ model: m, anchor: 'a:f:missing' });
    assert.ok(missing.unknowns.some((u) => u.kind === 'anchor-not-attached'));
    assert.strictEqual(missing.steps.length, 0);
    console.log('ok - unsupported anchors are reported, not invented');
}

// --- L1 runs are contiguous (A->B->A is three runs) ---
{
    const m = model(
        [node('a:f:a', 'g1'), node('b:f:b', 'g2'), node('c:f:c', 'g1')],
        [edge('a:f:a', 'b:f:b'), edge('b:f:b', 'c:f:c')],
    );
    const result = explain({ model: m, anchor: 'a:f:a' });
    assert.deepStrictEqual(result.levels.L1.map((run) => run.groupId), ['g1', 'g2', 'g1']);
    for (const run of result.levels.L1) {
        assert.ok(run.evidenceStepIds.length > 0);
        for (const id of run.evidenceStepIds) {
            assert.ok(result.steps.some((step) => step.id === id));
        }
    }
    console.log('ok - L1 runs are contiguous and every run cites real steps');
}

// --- verifier: unknown step / missing edge / subsequence / missing file ---
{
    const m = model([node('a:f:a'), node('b:f:b'), node('c:f:c')], [edge('a:f:a', 'b:f:b'), edge('b:f:b', 'c:f:c')]);
    const ok = verifyExplain(m, { anchor: 'a:f:a', steps: ['step:a:f:a', 'step:b:f:b'] }, { fileExists: () => true });
    assert.strictEqual(ok.length, 0, 'a legal main-trunk subsequence passes');

    const unknown = verifyExplain(m, { anchor: 'a:f:a', steps: ['step:a:f:a', 'step:zzz'] }, { fileExists: () => true });
    assert.ok(unknown.some((i) => i.rule === 'EXPLAIN-STEP-UNKNOWN' && i.level === 'error'));

    const broken = verifyExplain(m, { anchor: 'a:f:a', steps: ['step:a:f:a', 'step:c:f:c'] }, { fileExists: () => true });
    assert.ok(broken.some((i) => i.rule === 'EXPLAIN-EDGE-MISSING'));

    // Tree-shaped story: b and c are siblings of a (a->b, a->c). Jumping b->c is legal
    // only when c declares its parent; without the declaration it is an unexplained hop.
    const star = model(
        [node('a:f:a'), node('b:f:b'), node('c:f:c')],
        [edge('a:f:a', 'b:f:b'), edge('a:f:a', 'c:f:c')],
    );
    const branched = verifyExplain(
        star,
        { anchor: 'a:f:a', steps: [{ id: 'step:a:f:a' }, { id: 'step:b:f:b' }, { id: 'step:c:f:c', parent: 'step:a:f:a' }] },
        { fileExists: () => true },
    );
    assert.strictEqual(branched.length, 0, 'a declared branch passes');
    const unmarked = verifyExplain(
        star,
        { anchor: 'a:f:a', steps: [{ id: 'step:a:f:a' }, { id: 'step:b:f:b' }, { id: 'step:c:f:c' }] },
        { fileExists: () => true },
    );
    assert.ok(unmarked.some((i) => i.rule === 'EXPLAIN-EDGE-MISSING'), 'an undeclared sibling hop fails');

    const missingFile = verifyExplain(m, { anchor: 'a:f:a', steps: ['step:a:f:a'] }, { fileExists: () => false });
    assert.ok(missingFile.some((i) => i.rule === 'EXPLAIN-FILE-MISSING'));
    console.log('ok - verifyExplain is fail-closed but allows subsequences');
}


// --- static evidence: manual wins, static fills gaps, agreement is marked ---
{
    const m = model(
        [node('a:f:a'), node('b:f:b'), node('c:f:c')],
        [edge('a:f:a', 'b:f:b')],
    );
    const evidence = {
        edges: [{ from: 'a:f:a', to: 'b:f:b' }, { from: 'a:f:a', to: 'c:f:c' }],
        totalEdges: 2,
        attachedEdges: 2,
        unattachedEdges: 0,
        unresolvedCalls: 0,
        stale: false,
    };
    const priority = explain({ model: m, anchor: 'a:f:a', evidence });
    assert.deepStrictEqual(priority.steps.map((s) => s.sym), ['a:f:a', 'b:f:b'], 'canvas edges win in priority mode');
    assert.strictEqual(priority.steps[1].edge.kind, 'manual');
    assert.strictEqual(priority.steps[1].edge.agreement, true, 'agreement is recorded, not counted twice');

    const all = explain({ model: m, anchor: 'a:f:a', evidence, evidenceMode: 'all' });
    assert.deepStrictEqual(all.steps.map((s) => s.sym).sort(), ['a:f:a', 'b:f:b', 'c:f:c']);
    assert.ok(all.steps.some((s) => s.edge && s.edge.kind === 'static'));
    console.log('ok - static evidence fills gaps without overriding canvas edges');
}

// --- stale evidence is a warn, not a failure ---
{
    const m = model([node('a:f:a')], []);
    const result = explain({
        model: m,
        anchor: 'a:f:a',
        evidence: { edges: [], totalEdges: 0, attachedEdges: 0, unattachedEdges: 0, unresolvedCalls: 7, stale: true, head: 'deadbeef' },
    });
    assert.ok(result.unknowns.some((u) => u.kind === 'evidence-stale'));
    assert.strictEqual(result.evidence.unresolvedCalls, 7);
    console.log('ok - stale evidence warns without failing');
}

// --- fanout cap is explicit ---
{
    const kids = ['b', 'c', 'd', 'e', 'f'].map((k) => node('n:f:' + k));
    const m = model([node('a:f:a')].concat(kids), kids.map((k) => edge('a:f:a', k.sym)));
    const result = explain({ model: m, anchor: 'a:f:a', maxFanout: 2 });
    assert.strictEqual(result.steps.length, 3, 'anchor + 2 children');
    assert.ok(result.unknowns.some((u) => u.kind === 'fanout-trimmed'));
    console.log('ok - fanout cap reports what it trimmed');
}

// --- anchor search is deterministic and scored ---
{
    const { searchAnchors } = require('../../src/core/explain.ts');
    const m = model(
        [
            { ...node('a:f:attachFromEditor'), label: 'attachFromEditor' },
            { ...node('b:f:attachFocus'), label: 'attachFocus', note: '把节点写进 groups.yaml' },
            node('c:f:other', 'g1', 'unrelated'),
        ],
        [],
    );
    const hits = searchAnchors(m, 'attach');
    assert.deepStrictEqual(hits.map((h) => h.sym), ['b:f:attachFocus', 'a:f:attachFromEditor']);
    assert.ok(hits[0].score >= hits[1].score);
    assert.ok(hits.every((h) => h.why.length > 0));
    const byNote = searchAnchors(m, 'groups.yaml');
    assert.strictEqual(byNote.length, 1);
    assert.strictEqual(searchAnchors(m, 'zzz').length, 0);
    console.log('ok - searchAnchors returns ranked candidates with a reason');
}

// --- verifier: first step must be the anchor; a declared parent must be a real edge ---
{
    const m = model(
        [node('a:f:a'), node('b:f:b'), node('c:f:c')],
        [edge('a:f:a', 'b:f:b'), edge('a:f:a', 'c:f:c')],
    );
    const wrongStart = verifyExplain(m, { anchor: 'a:f:a', steps: ['step:b:f:b', 'step:a:f:a'] });
    assert.ok(wrongStart.some((i) => i.rule === 'EXPLAIN-STEP-UNKNOWN'));
    const fakeParent = verifyExplain(m, {
        anchor: 'a:f:a',
        steps: [{ id: 'step:a:f:a' }, { id: 'step:b:f:b' }, { id: 'step:c:f:c', parent: 'step:b:f:b' }],
    });
    assert.ok(fakeParent.some((i) => i.rule === 'EXPLAIN-EDGE-MISSING'), 'parent must be a real edge');
    console.log('ok - verify pins the anchor and the declared parent edge');
}
