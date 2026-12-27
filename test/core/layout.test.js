// Layout persistence: every manual drag is saved under .cfiwv/local/layout.json so a
// reload (or a new session) keeps the picture the user built by hand.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-layout-'));

const { LAYOUT_SCHEMA, layoutPath, loadLayout, mergeLayout, pruneLayout } = require('../../src/core/layout.ts');

const A = 'method:src/a.cpp:ns::Cls::run';
const B = 'function:src/b.cpp:handler';

try {
    // 1. Nothing saved yet: an empty document at the documented path.
    assert.strictEqual(path.relative(TMP, layoutPath(TMP)), path.join('.cfiwv', 'local', 'layout.json'));
    const empty = loadLayout(TMP);
    assert.strictEqual(empty.schema, LAYOUT_SCHEMA);
    assert.deepStrictEqual(empty.positions, {});

    // 2. A delta is merged, not replacing what is already there, and coordinates are
    //    rounded so the file stays readable and diff-friendly.
    const first = mergeLayout(TMP, { [A]: { x: 1.4, y: -2.6 } });
    assert.deepStrictEqual(first.positions[A], { x: 1, y: -3 });
    const second = mergeLayout(TMP, { [B]: { x: 120, y: 240 } });
    assert.deepStrictEqual(second.positions[A], { x: 1, y: -3 });
    assert.deepStrictEqual(second.positions[B], { x: 120, y: 240 });

    // 3. The file on disk is the source of truth for a fresh load.
    const raw = JSON.parse(fs.readFileSync(layoutPath(TMP), 'utf8'));
    assert.strictEqual(raw.schema, LAYOUT_SCHEMA);
    assert.deepStrictEqual(raw.positions[B], { x: 120, y: 240 });
    assert.deepStrictEqual(loadLayout(TMP).positions[A], { x: 1, y: -3 });

    // 4. Garbage deltas never reach the file.
    const afterGarbage = mergeLayout(TMP, { [A]: { x: Number.NaN, y: 3 }, C: { x: 1, y: 2 } });
    assert.deepStrictEqual(afterGarbage.positions[A], { x: 1, y: -3 });
    assert.deepStrictEqual(afterGarbage.positions.C, { x: 1, y: 2 });

    // 5. Pruning forgets nodes that are gone from the chain but keeps the rest.
    const pruned = pruneLayout(TMP, (key) => key === A);
    assert.deepStrictEqual(Object.keys(pruned.positions), [A]);

    // 6. A broken file degrades to "nothing saved", never to a crash.
    fs.writeFileSync(layoutPath(TMP), '{ not json', 'utf8');
    assert.deepStrictEqual(loadLayout(TMP).positions, {});

    console.log('layout: ok');
} finally {
    fs.rmSync(TMP, { recursive: true, force: true });
}
