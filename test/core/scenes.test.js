// test/core/scenes.test.js
// Scenes are authored by a skill; the validator is the only gate before the play button.
// Contract under test: total (never throws), severity (errors exclude, warnings playable),
// strict flow direction, flow endpoints inside the beat, plus the rule table.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadScenes, validateScenes, SCENES_SCHEMA, SCENE_RULES } = require('../../src/core/scenes.ts');

function node(sym) {
    return { sym, label: sym, baseLabel: sym, kind: 'function', level: 0, inEdges: 0, outEdges: 0 };
}
function model(nodes, edges) {
    return { schema: 'cfiwv-canvas/1', level: 0, nodes, edges, layout: {}, allGroups: [], stats: { nodes: nodes.length, edges: edges.length, groups: 0, ungrouped: 0 } };
}
const edge = (from, to) => ({ id: `edge:${from}->${to}`, from, to, kind: 'manual' });
const M = model([node('a'), node('b'), node('c')], [edge('a', 'b'), edge('b', 'c')]);

const good = () => ({
    schema: SCENES_SCHEMA,
    scenes: [{
        id: 's1',
        title: 'A→B→C',
        beats: [
            { title: 'start', note: 'begin', syms: ['a'] },
            { title: 'flow', note: 'walk', syms: ['a', 'b', 'c'], flow: [['a', 'b'], ['b', 'c']] },
        ],
    }],
});

// --- valid scene passes ---
{
    const result = validateScenes(M, good());
    assert.deepStrictEqual(result.issues, []);
    assert.strictEqual(result.scenes.length, 1);
    console.log('ok - a valid scene is listed');
}

// --- warnings do not exclude a playable scene ---
{
    const doc = good();
    doc.scenes[0].beats[0].note = '';
    doc.scenes[0].beats[1].title = 'x'.repeat(40);
    const result = validateScenes(M, doc);
    assert.strictEqual(result.scenes.length, 1, 'warnings stay playable');
    const codes = result.issues.map((issue) => issue.code);
    assert.ok(codes.includes('BEAT-NO-NOTE'));
    assert.ok(codes.includes('BEAT-TITLE-LONG'));
    assert.ok(result.issues.every((issue) => issue.severity === 'warn'));
    console.log('ok - warnings keep the scene playable');
}

// --- errors exclude the scene ---
{
    const doc = {
        schema: SCENES_SCHEMA,
        scenes: [
            { id: 'unknown', title: 'u', beats: [{ title: 'x', note: 'n', syms: ['zzz'] }] },
            { id: 'bad-edge', title: 'e', beats: [{ title: 'x', note: 'n', syms: ['a', 'b'], flow: [['a', 'c']] }] },
            { id: 'reversed', title: 'r', beats: [{ title: 'x', note: 'n', syms: ['a', 'b'], flow: [['b', 'a']] }] },
            { id: 'outside', title: 'o', beats: [{ title: 'x', note: 'n', syms: ['a'], flow: [['a', 'b']] }] },
            { id: 'group', title: 'g', beats: [{ title: 'x', note: 'n', syms: ['group:g1'] }] },
            { id: 'dupsym', title: 'd', beats: [{ title: 'x', note: 'n', syms: ['a', 'a'] }] },
            { id: 'dupflow', title: 'f', beats: [{ title: 'x', note: 'n', syms: ['a', 'b'], flow: [['a', 'b'], ['a', 'b']] }] },
            { id: 'nobeats', title: 'b', beats: [] },
            { id: 'unknown', title: 'dup', beats: [{ title: 'x', note: 'n', syms: ['a'] }] },
        ],
    };
    const result = validateScenes(M, doc);
    assert.strictEqual(result.scenes.length, 0);
    const codes = new Set(result.issues.map((issue) => issue.code));
    for (const code of ['BEAT-UNKNOWN-SYM', 'BEAT-EDGE-MISSING', 'BEAT-FLOW-ENDPOINT', 'BEAT-GROUP-SYM', 'BEAT-DUP-SYM', 'BEAT-FLOW-DUP', 'SCENE-NO-BEATS', 'SCENE-DUP-ID']) {
        assert.ok(codes.has(code), `missing ${code}`);
    }
    console.log('ok - errors exclude scenes with rule codes');
}

// --- total: malformed input never throws ---
{
    const malformed = [null, 42, 'nope', [], {}, { schema: SCENES_SCHEMA }, { schema: SCENES_SCHEMA, scenes: [null, 42] }, { schema: SCENES_SCHEMA, scenes: [{ id: 'x', beats: [null, 42] }] }, { schema: SCENES_SCHEMA, scenes: [{ id: 'x', beats: [{ syms: 'a' }] }] }, { schema: SCENES_SCHEMA, scenes: [{ id: 'x', beats: [{ syms: ['a'], flow: 'a->b' }] }] }];
    for (const input of malformed) {
        const result = validateScenes(M, input);
        assert.ok(Array.isArray(result.issues) && result.issues.length > 0);
        assert.ok(result.issues.every((issue) => issue.severity === 'error' || issue.severity === 'warn'));
    }
    console.log('ok - validateScenes is total (malformed input yields issues)');
}

// --- YAML errors carry 1-based line/column ---
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-scenes-'));
    fs.mkdirSync(path.join(dir, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.cfiwv', 'scenes.yaml'), 'schema: cfiwv-scenes/1\nscenes: [\n');
    const loaded = loadScenes(dir);
    assert.ok(loaded.error && loaded.error.code === 'SCENE-YAML');
    assert.ok(loaded.error.line >= 1, 'line is 1-based');
    console.log('ok - YAML errors carry a line number');
}

// --- missing file = empty doc ---
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-scenes-'));
    assert.deepStrictEqual(loadScenes(dir).doc, { schema: SCENES_SCHEMA, scenes: [] });
    console.log('ok - missing scenes file is not an error');
}

// --- the rule table is the single source of truth ---
{
    assert.ok(SCENE_RULES.length >= 15);
    assert.ok(SCENE_RULES.every((rule) => rule.code && rule.severity && rule.fix));
    console.log('ok - SCENE_RULES table is complete');
}
