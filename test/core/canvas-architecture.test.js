const assert = require('assert');
const { architectureIndex, architectureLayout, pairKey, stepFocus } = require('../../media/canvas/architecture.js');
const { bandHits, pathSegments } = require('../../media/canvas/routing.js');

const modules = Array.from('abcdefg', (id) => ({ id, band: 'core', title: id }));
const groups = modules.map(({ id }) => ({ id, level: 2, members: ['group:unit-' + id] }));
for (const { id } of modules) groups.push({ id: 'unit-' + id, level: 1, members: [id + '1', id + '2'] });
const relations = [
    { from: 'a1', to: 'b2', label: 'read' },
    { from: 'group:unit-a', to: 'group:b', label: 'delegate' },
];
const data = { groups, functions: [], relations, framework: { modules, crossPairs: [{ from: 'a', to: 'b', count: 2 }] } };
const index = architectureIndex(data);
assert.deepStrictEqual(index.pairs.get(pairKey('group:a', 'group:b')).links, relations);
const bundle = links => architectureIndex({...data,relations:links}).pairs.get(pairKey('group:a','group:b'));
assert.equal(bundle(relations).caption,undefined,'heterogeneous relations do not take the first label');
assert.equal(bundle(relations.map(l=>({...l,flow:'data'}))).flow,'data');
assert.equal(bundle([{...relations[0],flow:'data'},relations[1]]).flow,undefined);
assert.equal(bundle([...relations,{from:'group:a',to:'group:b',flow:'depends'}]).flow,'depends');
const at = (syms, flow = []) => stepFocus(index, { syms, flow });
assert.deepStrictEqual([...at(['group:unit-a', 'a2']).focus], ['group:a']);
assert.strictEqual(at(['a1', 'a2'], [['a1', 'a2']]).flows.size, 0);
assert.strictEqual(at(['a1', 'b2']).flows.size, 0);
assert.strictEqual(at(['a1', 'b2'], [['b2', 'a1']]).flows.size, 0);
assert.strictEqual(at(['a1', 'b2'], [['a1', 'b2']]).flows.size, 1);
assert.strictEqual(at(['missing']).unmapped, 1);
const grid = [
    ['group:a', 'group:b', 'group:c'],
    ['group:d', 'group:e', 'group:f'],
    ['group:d', 'group:g', 'group:f'],
];
const board = architectureLayout(index, grid, 1050);
const partial = architectureLayout(index, grid.slice(0, 2), 1050);
assert.strictEqual(partial.boxes.size, modules.length);
assert.deepStrictEqual(partial.boxes.get('group:a'), board.boxes.get('group:a'));
assert.strictEqual(board.boxes.get('group:d').maxY, board.boxes.get('group:g').maxY);
assert.strictEqual(board.boxes.get('group:d').minY, board.boxes.get('group:e').minY);
assert.strictEqual(board.regions.length, 1);
assert.strictEqual(partial.regions.length, 0, 'a ragged band is not a rectangle');
const split = modules.map((m) => ({ ...m, band: 'eg'.includes(m.id) ? 'shared' : 'outside' }));
const regions = architectureLayout(architectureIndex({ ...data, framework: { modules: split, crossPairs: [] } }), grid, 1050).regions;
assert.deepStrictEqual(
    regions.map((r) => r.band),
    ['shared'],
    'never imply the two outer modules own the core',
);
const crossPairs = modules.flatMap((a) => modules.filter((b) => b !== a).map((b) => ({ from: a.id, to: b.id, count: 1 })));
const full = architectureIndex({ ...data, framework: { modules, crossPairs } });
for (const width of [320, 740, 1080, 2000]) {
    for (const positions of [
        grid,
        undefined,
        [
            ['group:a', 'group:b'],
            ['group:a', 'group:c'],
            ['group:a', 'group:d'],
        ],
    ]) {
        const layout = architectureLayout(full, positions, width);
        assert.strictEqual(layout.routes.length, 42);
        assert.deepStrictEqual(layout.boxes, architectureLayout(index, positions, width).boxes);
        for (const { points, edge } of layout.routes) {
            assert.strictEqual(bandHits(points, [...layout.boxes.values()], [edge.from, edge.to]), 0, edge.key);
            for (const p of points) assert.ok(p.x >= 0 && p.x <= layout.width && p.y >= 0 && p.y <= layout.height, edge.key);
            for (const [a, b] of pathSegments(points)) assert.ok(a.x === b.x || a.y === b.y);
        }
    }
}
console.log('OK architecture: ownership, scene flow, live module additions, stable grid and orthogonal routes');
