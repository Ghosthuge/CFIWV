const assert = require('assert');
const { ownerAt, levelFocus } = require('../../media/canvas/levelNavigation.js');

const trail = new Map();
const block = { level: 1, id: 'block' };
const moduleGroup = { level: 2, id: 'module' };
const l0 = {
    level: 0,
    nodes: ['a','b'].map(sym => ({ sym, kind: 'function', ancestors: [block, moduleGroup] })),
};
const l1 = {
    level: 1,
    nodes: [{ sym: 'group:block', kind: 'group', ancestors: [moduleGroup] }],
};
const l2 = {
    level: 2,
    nodes: [{ sym: 'group:module', kind: 'group', band: { id: 'layer:host' } }],
};
const inside = { ...l0, parentGroupId: 'block' };
assert.strictEqual(ownerAt(l2, l2.nodes[0], 3), undefined, 'a partition is not a parent');
assert.deepStrictEqual(levelFocus(l1, inside, 'group:block', trail), ['a','b'], 'frame the whole group on first visit');
assert.deepStrictEqual(levelFocus(l0, l2, 'b', trail), ['group:module']);
assert.deepStrictEqual(levelFocus(l2, l1, 'group:module', trail), ['group:block']);
assert.deepStrictEqual(levelFocus(l1, inside, 'group:block', trail), ['b']);
assert.deepStrictEqual(levelFocus(inside, l1, null, trail), ['group:block']);
assert.deepStrictEqual(levelFocus(l1, {...inside, nodes: [l0.nodes[0]]}, 'group:block', trail), ['a']);
assert.deepStrictEqual(levelFocus(l1, {...l0, nodes: [{sym:'b'}]}, 'group:block', trail), []);
console.log('ok - cross-level focus, drill history and stale membership');
