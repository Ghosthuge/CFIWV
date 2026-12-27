// test/core/scene-suggest.test.js
// `scene suggest` ranks the L0 anchors of a loaded map so the scene author starts from a
// shortlist instead of a grep. Contract under test: the five signals (cross-module degree,
// band crossings, path start, hub, failure boundary), the weighted ranking, the reasons
// column that explains a candidate, the `--max` cap and the "no fs / no vscode" purity.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
    DEFAULT_SCENE_SUGGEST_MAX,
    suggestSceneBeats,
} = require('../../src/core/sceneSuggest.ts');

const ENTRY = 'function:src/entry.ts:entry';
const MID = 'function:src/mid.ts:mid';
const HUB = 'function:src/hub.ts:hub';
const LEAF = 'function:src/leaf.ts:leaf';
const GUARD = 'function:src/guard.ts:guard';
const ISOLATED = 'function:src/iso.ts:isolated';

/** Three modules (one band each); every symbol is an L0 anchor of exactly one module. */
function doc(extra = {}) {
    return {
        schema: 'cfiwv-groups/1',
        nodes: [ENTRY, MID, HUB, LEAF, GUARD, ISOLATED],
        symbols: {
            [ENTRY]: { label: '入口' },
            [GUARD]: { note: '超时后回退到缓存' },
        },
        groups: [
            { id: 'g-a', title: 'A 构件', level: 1, members: [ENTRY] },
            { id: 'g-b', title: 'B 构件', level: 1, members: [MID, HUB] },
            { id: 'g-c', title: 'C 构件', level: 1, members: [LEAF, GUARD, ISOLATED] },
            { id: 'mod-a', title: '模块 A', level: 2, band: 'host', members: ['group:g-a'] },
            { id: 'mod-b', title: '模块 B', level: 2, band: 'feature', members: ['group:g-b'] },
            { id: 'mod-c', title: '模块 C', level: 2, band: 'support', members: ['group:g-c'] },
        ],
        edges: [
            { from: ENTRY, to: MID },
            { from: ENTRY, to: HUB },
            { from: HUB, to: LEAF },
            { from: HUB, to: GUARD },
            { from: MID, to: LEAF },
        ],
        ...extra,
    };
}

const bySym = (list, sym) => {
    const found = list.find((candidate) => candidate.sym === sym);
    assert.ok(found, `${sym} is missing from ${list.map((candidate) => candidate.sym).join(',')}`);
    return found;
};

// ---- 1. a path start outranks a leaf ------------------------------------------
{
    const ranked = suggestSceneBeats(doc());
    const entry = bySym(ranked, ENTRY);
    const leaf = bySym(ranked, LEAF);
    assert.ok(entry.reasons.includes('跨模块入口'), JSON.stringify(entry.reasons));
    assert.ok(entry.score > leaf.score, `entry ${entry.score} must outrank leaf ${leaf.score}`);
    assert.ok(!leaf.reasons.includes('跨模块入口'), 'a leaf is called from another module, so it starts nothing');
    console.log('ok - a path start scores higher than a leaf');
}

// ---- 2. a hub outranks an isolated symbol --------------------------------------
{
    const ranked = suggestSceneBeats(doc());
    const hub = bySym(ranked, HUB);
    const isolated = bySym(ranked, ISOLATED);
    assert.ok(hub.reasons.includes('hub（1进2出）'), JSON.stringify(hub.reasons));
    assert.ok(hub.score > isolated.score, `hub ${hub.score} must outrank isolated ${isolated.score}`);
    assert.deepStrictEqual(isolated.reasons, [], 'an isolated symbol has nothing to explain');
    assert.strictEqual(isolated.score, 0);
    console.log('ok - a hub scores higher than an isolated symbol');
}

// ---- 3. a note that names a failure mode earns the failure-boundary reason ------
{
    const ranked = suggestSceneBeats(doc());
    const guard = bySym(ranked, GUARD);
    assert.ok(guard.reasons.includes('note 含失败边界'), JSON.stringify(guard.reasons));
    const withoutNote = suggestSceneBeats(doc({ symbols: { [ENTRY]: { label: '入口' } } }));
    assert.ok(!bySym(withoutNote, GUARD).reasons.includes('note 含失败边界'), 'no note, no failure boundary');

    // Every documented marker fires, in Chinese and in English.
    for (const note of ['失败', '异常', '超时', '回退', 'reject', 'fail', 'error', 'timeout', 'fallback']) {
        const marked = suggestSceneBeats(doc({ symbols: { [ISOLATED]: { note } } }));
        assert.ok(bySym(marked, ISOLATED).reasons.includes('note 含失败边界'), `marker ${note}`);
    }
    const clean = suggestSceneBeats(doc({ symbols: { [ISOLATED]: { note: '正常路径' } } }));
    assert.deepStrictEqual(bySym(clean, ISOLATED).reasons, []);
    console.log('ok - a note that mentions a failure gets the failure-boundary reason');
}

// ---- 4. --max caps the output ---------------------------------------------------
{
    const all = suggestSceneBeats(doc());
    assert.strictEqual(all.length, 6, 'every L0 anchor is ranked when nothing is capped');
    assert.strictEqual(suggestSceneBeats(doc(), { max: 2 }).length, 2);
    assert.strictEqual(suggestSceneBeats(doc(), { max: 0 }).length, 0);
    assert.strictEqual(suggestSceneBeats(doc(), { max: 99 }).length, 6);
    assert.strictEqual(DEFAULT_SCENE_SUGGEST_MAX, 7, 'the documented default is 7');

    // The cap keeps the best, never a random slice.
    const capped = suggestSceneBeats(doc(), { max: 2 });
    assert.deepStrictEqual(capped.map((candidate) => candidate.sym), all.slice(0, 2).map((candidate) => candidate.sym));
    console.log('ok - --max caps the output and keeps the best candidates');
}

// ---- 5. ranking is descending and stable ---------------------------------------
{
    const ranked = suggestSceneBeats(doc());
    for (let index = 1; index < ranked.length; index += 1) {
        assert.ok(ranked[index - 1].score >= ranked[index].score, 'scores must not increase');
    }
    assert.deepStrictEqual(suggestSceneBeats(doc()), ranked, 'the same map always produces the same list');
    assert.strictEqual(bySym(ranked, ENTRY).label, '入口', 'an authored label wins');
    assert.strictEqual(bySym(ranked, LEAF).label, 'leaf', 'otherwise the short symbol name is used');
    console.log('ok - the list is ranked descending and deterministic');
}

// ---- 6. band crossings and the module fallback ---------------------------------
{
    const ranked = suggestSceneBeats(doc());
    // entry(host) → mid/hub(feature) and hub/mid(feature) → leaf/guard(support).
    assert.ok(bySym(ranked, ENTRY).reasons.includes('跨带 2 条'), JSON.stringify(bySym(ranked, ENTRY).reasons));
    assert.ok(bySym(ranked, LEAF).reasons.includes('跨带 2 条'), JSON.stringify(bySym(ranked, LEAF).reasons));

    // An L1-only map still has modules: the blocks play that role.
    const blocksOnly = doc();
    blocksOnly.groups = blocksOnly.groups.filter((group) => group.level === 1);
    const blockRanked = suggestSceneBeats(blocksOnly);
    assert.ok(bySym(blockRanked, ENTRY).reasons.includes('跨模块入口'), JSON.stringify(bySym(blockRanked, ENTRY).reasons));
    assert.ok(!bySym(blockRanked, ENTRY).reasons.some((reason) => reason.startsWith('跨带')), 'no L2, no band');

    // A map without any group cannot claim anything cross-module: guessing would invent beats.
    const flat = doc();
    flat.groups = [];
    const flatRanked = suggestSceneBeats(flat);
    assert.deepStrictEqual(bySym(flatRanked, ENTRY).reasons, []);
    assert.strictEqual(bySym(flatRanked, ENTRY).score, 0);
    console.log('ok - band crossings need two known bands, and a map without groups claims nothing');
}

// ---- 7. an ungrouped symbol never claims to start a cross-module chain ---------
{
    const withFreeloader = doc();
    withFreeloader.nodes.push('function:src/free.ts:free');
    withFreeloader.edges.push({ from: 'function:src/free.ts:free', to: MID });
    const ranked = suggestSceneBeats(withFreeloader);
    const free = bySym(ranked, 'function:src/free.ts:free');
    assert.ok(!free.reasons.includes('跨模块入口'), JSON.stringify(free.reasons));
    assert.ok(free.reasons.some((reason) => reason.startsWith('跨模块')), 'its edge still leaves a module');
    console.log('ok - an ungrouped symbol is never called a cross-module entry point');
}

// ---- 8. purity: no fs, no vscode ----------------------------------------------
{
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'core', 'sceneSuggest.ts'), 'utf8');
    assert.ok(!/from\s+['"](node:)?fs['"]/.test(source), 'sceneSuggest must not import fs');
    assert.ok(!/from\s+['"]vscode['"]/.test(source), 'sceneSuggest must not import vscode');
    assert.ok(/import type\s+\{[^}]*\}\s+from\s+'\.\/groups'/.test(source), 'groups.ts is a type-only import');
    console.log('ok - the module stays pure (no fs, no vscode, type-only groups import)');
}

console.log('all scene-suggest checks passed');
