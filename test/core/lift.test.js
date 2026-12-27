// test/core/lift.test.js
// L0 scenes must be projectable onto L1/L2/L3 without a second authored copy. The rules:
// ancestors are resolved by level (never by array index), a target group must exist on the
// level, and flow pairs that stay inside a group are counted instead of pretending to animate.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { buildLiftIndex, liftBeat, LEVEL_LABEL } = require('../../src/core/lift.ts');

function fn(sym, band, module_, whole) {
    const ancestors = [];
    if (band) ancestors.push({ level: 1, id: band, title: band });
    if (module_) ancestors.push({ level: 2, id: module_, title: module_ });
    if (whole) ancestors.push({ level: 3, id: whole, title: whole });
    return { sym, label: sym, baseLabel: sym, kind: 'function', level: 0, band: band ? { id: band, title: band } : undefined, ancestors, inEdges: 0, outEdges: 0 };
}
function group(sym) {
    return { sym, label: sym, baseLabel: sym, kind: 'group', level: 1, inEdges: 0, outEdges: 0 };
}
function model(nodes, edges = []) {
    return { schema: 'cfiwv-canvas/1', level: 0, nodes, edges, layout: {}, allGroups: [], stats: { nodes: nodes.length, edges: edges.length, groups: 0, ungrouped: 0 } };
}
const edge = (from, to) => ({ id: `e:${from}->${to}`, from, to, kind: 'manual' });

const L0 = model([
    fn('function:a.ts:a', 'g1', 'm1', 'w1'),
    fn('function:a.ts:b', 'g1', 'm1', 'w1'),
    fn('function:b.ts:c', 'g2', 'm1', 'w1'),
], [edge('function:a.ts:a', 'function:a.ts:b'), edge('function:a.ts:b', 'function:b.ts:c')]);

// --- buildLiftIndex resolves by level, not by array index ---
{
    const index = buildLiftIndex(L0);
    assert.deepStrictEqual(index['function:a.ts:a'], { 1: 'g1', 2: 'm1', 3: 'w1' });
    assert.deepStrictEqual(index['function:b.ts:c'], { 1: 'g2', 2: 'm1', 3: 'w1' });
    console.log('ok - lift index resolves ancestors by level');
}

// --- level 1: dedupe to groups, count in-group flow ---
{
    const index = buildLiftIndex(L0);
    const l1 = model([group('group:g1'), group('group:g2')], [edge('group:g1', 'group:g2')]);
    const beat = { title: 'flow', syms: ['function:a.ts:a', 'function:a.ts:b', 'function:b.ts:c'], flow: [['function:a.ts:a', 'function:a.ts:b'], ['function:a.ts:b', 'function:b.ts:c']] };
    const lifted = liftBeat(beat, 1, index, l1);
    assert.deepStrictEqual(lifted.syms, ['group:g1', 'group:g2']);
    assert.strictEqual(lifted.internal, 1, 'a->b stays inside g1');
    assert.strictEqual(lifted.unanimated, 0);
    assert.deepStrictEqual(lifted.animated, [['group:g1', 'group:g2']]);
    assert.strictEqual(lifted.liftable, true);
    console.log('ok - level 1 lifts symbols to blocks and counts internal flow');
}

// --- level 2 with one module: flow collapses, still liftable ---
{
    const index = buildLiftIndex(L0);
    const l2 = model([group('group:m1')], []);
    const beat = { title: 'flow', syms: ['function:a.ts:a', 'function:b.ts:c'], flow: [['function:a.ts:a', 'function:b.ts:c']] };
    const lifted = liftBeat(beat, 2, index, l2);
    assert.deepStrictEqual(lifted.syms, ['group:m1']);
    assert.strictEqual(lifted.animated.length, 0);
    assert.strictEqual(lifted.internal, 1);
    assert.strictEqual(lifted.liftable, true);
    assert.strictEqual(lifted.unanimated, 0);
    console.log('ok - level 2 collapses intra-module flow without faking animation');
}

// --- level 3 with no whole layer is not liftable ---
{
    const index = buildLiftIndex(L0);
    const empty = model([]);
    const beat = { title: 'x', syms: ['function:a.ts:a'] };
    const lifted = liftBeat(beat, 3, index, empty);
    assert.strictEqual(lifted.liftable, false);
    assert.strictEqual(lifted.unmapped, 1);
    const twoBlocks = model([group('group:g1'), group('group:g2')], []);
    const cross = liftBeat(
        { title: 'cross', syms: ['function:a.ts:a', 'function:b.ts:c'], flow: [['function:a.ts:a', 'function:b.ts:c']] },
        1,
        index,
        twoBlocks,
    );
    assert.strictEqual(cross.unanimated, 1, 'mapped cross-group flow without a real edge');
    console.log('ok - a missing layer is reported as not liftable');
}

// --- lift.ts must not pull runtime values into the webview bundle ---
{
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'core', 'lift.ts'), 'utf8');
    const runtimeImports = source
        .split('\n')
        .filter((line) => /^\s*import\s/.test(line) && !/^\s*import\s+type\s/.test(line));
    assert.deepStrictEqual(runtimeImports, [], 'lift.ts may only use `import type`');
    assert.ok(LEVEL_LABEL[1] && LEVEL_LABEL[2]);
    assert.ok(LEVEL_LABEL[1] && LEVEL_LABEL[2] && LEVEL_LABEL[3], 'L1/L2/L3 labels are defined');
    console.log('ok - lift.ts uses type-only imports');
}
