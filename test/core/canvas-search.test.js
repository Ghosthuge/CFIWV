// test/core/canvas-search.test.js
// Header search is a pure ranking function: exact > prefix > substring, deterministic.
const assert = require('assert');
const path = require('path');

const { searchNodes } = require(path.join(__dirname, '..', '..', 'media', 'canvas', 'search.js'));

const nodes = [
    { sym: 'function:src/canvasPanel.ts:attachFromEditor', label: 'attachFromEditor', file: 'src/canvasPanel.ts', line: 163 },
    { sym: 'function:src/canvasPanel.ts:attachFocus', label: 'attachFocus', file: 'src/canvasPanel.ts', note: '写 groups.yaml' },
    { sym: 'function:src/lang/cpp.ts:resolveAt', label: 'resolveAt', file: 'src/lang/cpp.ts', line: 20 },
    { sym: 'function:src/core/groups.ts:addNode', label: 'addNode', file: 'src/core/groups.ts', note: '追加接入锚点' },
    { sym: 'group:g-attach', label: '接入解析（光标 → 符号）', kind: 'group' },
];

// --- prefix beats substring; deterministic order ---
{
    const hits = searchNodes(nodes, 'attach');
    assert.deepStrictEqual(hits.slice(0, 2).map((hit) => hit.label), ['attachFocus', 'attachFromEditor']);
    assert.ok(hits.slice(0, 2).every((hit) => hit.why === '名称前缀匹配'));
    assert.ok(hits.some((hit) => hit.why === '符号 id 匹配'), 'sym matches rank last');
    console.log('ok - prefix matches rank first and are deterministic');
}

// --- exact match outranks prefix ---
{
    const hits = searchNodes(nodes, 'resolveAt');
    assert.strictEqual(hits[0].label, 'resolveAt');
    assert.strictEqual(hits[0].why, '名称完全匹配');
    console.log('ok - exact match ranks first');
}

// --- note / file fallbacks + group labels + empty query ---
{
    assert.strictEqual(searchNodes(nodes, 'groups.yaml')[0].label, 'attachFocus');
    assert.strictEqual(searchNodes(nodes, 'cpp.ts')[0].label, 'resolveAt');
    assert.strictEqual(searchNodes(nodes, '接入')[0].kind, 'group');
    assert.deepStrictEqual(searchNodes(nodes, '   '), []);
    assert.deepStrictEqual(searchNodes(nodes, 'zzzz'), []);
    console.log('ok - note/file/group matching and empty query');
}

// --- limit ---
{
    const many = Array.from({ length: 30 }, (_, i) => ({ sym: `function:a.ts:f${i}`, label: `fn${i}` }));
    assert.strictEqual(searchNodes(many, 'fn').length, 12);
    console.log('ok - results are limited');
}

// Titles split by PDF layout, approximate descriptions and exact symbols.
{
    const entries = [
        {sym:'first',label:'ＰＣＩｅ\n接口',description:'上电使能后至少延迟 20 ms。'},
        {sym:'second',label:'first'},
    ];
    assert.equal(searchNodes(entries,'first')[0].id,'first');
    assert.equal(searchNodes(entries,'pcie 接口')[0].id,'first');
    assert.equal(searchNodes(entries,'上电使能延迟')[0].why,'相似文字');
    assert.deepEqual(searchNodes(entries,'上电使能延迟 10 ms'),[]);
}
