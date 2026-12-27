// test/core/canvas-layout-isolation.test.js
// Layout contract: saved coordinates of the CURRENT level are reused and coordinates of other
// levels never act as anchors. (The old L3 module strip is gone with the L3 retirement.)
const assert = require('assert');
const path = require('path');
const { applyModelLayout } = require(path.join(__dirname, '..', '..', 'media', 'canvas', 'model.js'));

const point = (posMap, sym) => posMap.get(sym);

// ① current-level coordinates win, even far away
{
    const model = {
        level: 2,
        nodes: [{ sym: 'group:a', kind: 'group' }, { sym: 'group:b', kind: 'group' }],
        edges: [],
        layout: {},
    };
    const posMap = new Map([['group:a', { x: 9999, y: 9999 }]]);
    applyModelLayout(model, posMap);
    assert.deepStrictEqual(point(posMap, 'group:a'), { x: 9999, y: 9999 });
    const other = point(posMap, 'group:b');
    assert.ok(Number.isFinite(other.x) && Number.isFinite(other.y));
    assert.notDeepStrictEqual(other, { x: 9999, y: 9999 });
    console.log('ok - saved current-level coordinates are reused, missing ones get a finite spot');
}

// ② another level's coordinates are dropped instead of anchoring the new level
{
    const model = {
        level: 2,
        nodes: [{ sym: 'group:a', kind: 'group' }],
        edges: [],
        layout: {},
    };
    const posMap = new Map([['function:x', { x: 9999, y: 9999 }]]);
    applyModelLayout(model, posMap);
    assert.strictEqual(posMap.has('function:x'), false);
    assert.ok(point(posMap, 'group:a').y < 9999);
    console.log('ok - foreign-level coordinates do not drag the new level');
}

// ③ L2 layout is repeatable: same anchors in, same spots out (no drift on re-render)
{
    const level2 = {
        level: 2,
        nodes: [{ sym: 'group:a', kind: 'group' }, { sym: 'group:b', kind: 'group' }],
        edges: [],
        layout: { 'group:a': { x: 40, y: 60 } },
    };
    const first = applyModelLayout(level2, new Map());
    const snapshot = new Map(first);
    const second = applyModelLayout(level2, new Map());
    assert.deepStrictEqual([...second.entries()], [...snapshot.entries()]);
    assert.deepStrictEqual(point(first, 'group:a'), { x: 40, y: 60 });
    console.log('ok - L2 layout is repeatable');
}
