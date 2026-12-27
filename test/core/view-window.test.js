'use strict';
const assert = require('assert');
const {
    VIEW_WINDOW_SCHEMA, VIEW_WINDOW_MIN_W, VIEW_WINDOW_MIN_H, VIEW_WINDOW_DEFAULT,
    normaliseViewRect, viewWindowDoc,
} = require('../../src/core/viewWindow.ts');

const junk = normaliseViewRect({ x: 'left', y: null, width: -20, height: 0 });
assert.deepStrictEqual(junk, { ...VIEW_WINDOW_DEFAULT, width: VIEW_WINDOW_MIN_W, height: VIEW_WINDOW_MIN_H });

assert.deepStrictEqual(normaliseViewRect(undefined), VIEW_WINDOW_DEFAULT);
assert.deepStrictEqual(normaliseViewRect({}), VIEW_WINDOW_DEFAULT);

const rounded = normaliseViewRect({ x: 12.6, y: -40, width: 812.2, height: 590.7 });
assert.deepStrictEqual(rounded, { x: 13, y: 0, width: 812, height: 591 });

const small = normaliseViewRect({ x: 500, y: 500, width: 1200, height: 900 }, { width: 700, height: 500 });
assert.ok(small.width >= VIEW_WINDOW_MIN_W && small.height >= VIEW_WINDOW_MIN_H);
assert.ok(small.x >= 0 && small.x + small.width <= 700);
assert.ok(small.y >= 0 && small.y + small.height <= 500);

const big = normaliseViewRect({ x: 100, y: 90, width: 760, height: 520 }, { width: 1600, height: 1000 });
assert.deepStrictEqual(big, { x: 100, y: 90, width: 760, height: 520 });

const doc = viewWindowDoc({ rect: { x: 1, y: 2, width: 9999, height: 3 } });
assert.strictEqual(doc.schema, VIEW_WINDOW_SCHEMA);
assert.strictEqual(doc.rect.x, 1);
assert.strictEqual(doc.rect.height, VIEW_WINDOW_MIN_H);

const saved = viewWindowDoc({ rect: { x: 140, y: 96, width: 820, height: 540 } });
assert.deepStrictEqual(viewWindowDoc(JSON.parse(JSON.stringify(saved))).rect, { x: 140, y: 96, width: 820, height: 540 });

console.log('OK view-window: defaults, minimum size, rounding, viewport clamp, doc round-trip');
