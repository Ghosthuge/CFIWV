// test/core/view.test.js
// Folding state is persisted in `.cfiwv/local/view.json`, separate from layout.json
// (which is rewritten wholesale on every drag and only reads `positions`).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadView, saveView, hiddenBandsFor, VIEW_SCHEMA, ALL_HIDDEN } = require('../../src/core/view.ts');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-view-'));

const empty = loadView(TMP);
assert.strictEqual(empty.schema, VIEW_SCHEMA);
assert.deepStrictEqual(empty.visible, {});

saveView(TMP, { schema: VIEW_SCHEMA, visible: { '0': ['g-a', 'g-c'], '1': ['m-1'] } });
const back = loadView(TMP);
assert.deepStrictEqual(back.visible['0'], ['g-a', 'g-c']);
assert.deepStrictEqual(back.visible['1'], ['m-1']);
console.log('ok - view state round-trips');

assert.deepStrictEqual(hiddenBandsFor(back, 0, ['g-a', 'g-b', 'g-c']), ['g-b']);
assert.deepStrictEqual(hiddenBandsFor(back, 2, ['x', 'y']), [], 'a level with no entry shows everything');
assert.deepStrictEqual(hiddenBandsFor({ schema: VIEW_SCHEMA, visible: { '0': [] } }, 0, ['g-a']), [], 'empty list is treated as unset');
assert.deepStrictEqual(
    hiddenBandsFor({ schema: VIEW_SCHEMA, visible: { '2': [ALL_HIDDEN] } }, 2, ['layer:host', 'layer:feature', 'layer:support']),
    ['layer:host', 'layer:feature', 'layer:support'],
    'the all-hidden sentinel folds every band',
);
console.log('ok - hiddenBandsFor complements the allow-list');

// A missing/broken file must not throw.
fs.writeFileSync(path.join(TMP, '.cfiwv', 'local', 'view.json'), '{not json', 'utf8');
assert.deepStrictEqual(loadView(TMP).visible, {});
console.log('ok - broken view.json is ignored');

// P1-C MF1: the L2 layer partitions fold through the same allow-list. The host now feeds
// layer:* ids, and a folded partition must survive a canvas reopen (view.json round-trip).
{
    const viewPath = path.join(TMP, '.cfiwv', 'local', 'view.json');
    fs.mkdirSync(path.dirname(viewPath), { recursive: true });
    fs.writeFileSync(viewPath, JSON.stringify({ schema: VIEW_SCHEMA, visible: {} }), 'utf8');
    const layerBands = ['layer:host', 'layer:feature', 'layer:support'];
    const foldedFeature = { schema: VIEW_SCHEMA, visible: { '2': ['layer:host', 'layer:support'] } };
    assert.deepStrictEqual(hiddenBandsFor(foldedFeature, 2, layerBands), ['layer:feature']);
    saveView(TMP, foldedFeature);
    const reopened = loadView(TMP);
    assert.deepStrictEqual(reopened.visible['2'], ['layer:host', 'layer:support'], 'the allow-list is persisted');
    assert.deepStrictEqual(hiddenBandsFor(reopened, 2, layerBands), ['layer:feature'], 'a folded L2 partition survives a reopen');
    // Expanding every partition stores "everything visible" (empty allow-list == no fold).
    saveView(TMP, { schema: VIEW_SCHEMA, visible: {} });
    assert.deepStrictEqual(hiddenBandsFor(loadView(TMP), 2, layerBands), [], 'all-expanded persists as no fold');
    console.log('ok - L2 layer partitions fold through view.json');
}

