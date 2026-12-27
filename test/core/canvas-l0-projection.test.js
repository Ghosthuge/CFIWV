// test/core/canvas-l0-projection.test.js
// L0 is the code layer: every box drawn there must be a code symbol that carries file:line
// (so a click jumps to code) and a block band. Group edges are L1/L2 relations — their
// `group:` endpoints used to leak into L0 as placeholder nodes with no file and no owner
// ("未分组", unjumpable). The projection now keeps them out; canvas-check enforces the
// contract so bad data fails loudly instead of rendering phantom boxes.
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const CHECKER = path.join(REPO, 'scripts', 'canvas-check.cjs');

const { buildCanvasModel } = require('../../src/core/canvasModel.ts');

const A = 'function:src/a.cpp:a';
const B = 'function:src/b.cpp:b';
const C = 'function:src/c.cpp:c';
const D = 'function:src/d.cpp:d';

function symbols() {
    return {
        [A]: { file: 'src/a.cpp', line: 10, kind: 'function', label: 'a' },
        [B]: { file: 'src/b.cpp', line: 20, kind: 'function', label: 'b' },
        [C]: { file: 'src/c.cpp', line: 30, kind: 'function', label: 'c' },
        [D]: { file: 'src/d.cpp', line: 40, kind: 'function', label: 'd' },
    };
}

const groups = [
    { id: 'g1', title: '构件一', level: 1, members: [A, B] },
    { id: 'g2', title: '构件二', level: 1, members: [C, D] },
    { id: 'mod-1', title: '模块一', level: 2, members: ['group:g1'], layer: 'host' },
    { id: 'mod-2', title: '模块二', level: 2, members: ['group:g2'], layer: 'feature' },
];

const edges = [
    { from: A, to: B, kind: 'manual' },
    { from: C, to: D, kind: 'manual' },
    { from: 'group:g1', to: 'group:g2', kind: 'manual', label: '构件关系' },
    { from: 'group:mod-1', to: 'group:mod-2', kind: 'manual', label: '模块关系' },
];

function build(level, nodes, allEdges, syms) {
    return buildCanvasModel({
        groups,
        nodes,
        edges: allEdges,
        symbols: syms,
        layout: {},
        level,
        parentGroupId: undefined,
    });
}

// 1) L0 draws the four symbols only: no group placeholders, no group edges.
{
    const l0 = build(0, [A, B, C, D], edges, symbols());
    assert.deepStrictEqual(
        l0.nodes.map((entry) => entry.sym).sort(),
        [A, B, C, D].sort(),
        'L0 nodes are exactly the declared code symbols',
    );
    assert.deepStrictEqual(
        l0.edges.map((entry) => entry.id).sort(),
        [`edge:${A}->${B}`, `edge:${C}->${D}`].sort(),
        'L0 edges are the symbol edges only',
    );
    for (const entry of l0.nodes) {
        assert.ok(entry.sym.startsWith('function:'), `${entry.sym} is a code symbol`);
        assert.ok(entry.file, `${entry.sym} carries a file so it can jump to code`);
        assert.ok(entry.band, `${entry.sym} has a block band (not 未分组)`);
    }
    console.log('ok - L0 has no group placeholders and keeps file/band');
}

// Drilling must not undo filtering or recursively pull in the rest of the graph.
{
    const model = buildCanvasModel({
        groups, nodes: [A, B, C, D, 'group:mod-2'], symbols: symbols(), layout: {},
        level: 0, parentGroupId: 'g1',
        edges: [...edges, { from: A, to: 'group:g2' }, { from: 'group:g2', to: B },
            { from: B, to: C }, { from: A, to: 'undeclared' }],
    });
    assert.deepStrictEqual(model.nodes.map(n => n.sym), [A, B, C]);
    assert.strictEqual(model.stats.ungrouped, 0);
    assert.deepStrictEqual(model.edges.map(e => [e.from, e.to]), [[A, B], [B, C]]);
    assert.deepStrictEqual(build(0, [A], [{from:A,to:'unknown'}], symbols()).nodes.map(n => n.sym), [A]);
}

// 2) L1/L2 still draw the group edges at their own level.
{
    const l1 = build(1, [A, B, C, D], edges, symbols());
    assert.ok(
        l1.edges.some((entry) => entry.from === 'group:g1' && entry.to === 'group:g2'),
        'L1 keeps the block edge',
    );
    const l2 = build(2, [A, B, C, D], edges, symbols());
    assert.ok(
        l2.edges.some((entry) => entry.from === 'group:mod-1' && entry.to === 'group:mod-2'),
        'L2 keeps the module edge',
    );
    console.log('ok - L1/L2 keep the group edges');
}

// 3) A design map with no L0 nodes and only group edges has an empty L0.
{
    const designL0 = build(0, [], [{ from: 'group:mod-1', to: 'group:mod-2', kind: 'manual' }], {});
    assert.strictEqual(designL0.nodes.length, 0, 'design map has no L0 placeholders');
    assert.strictEqual(designL0.edges.length, 0, 'group edges do not draw at L0');
    console.log('ok - a design map has no L0 placeholders');
}

// ---- canvas-check: the L0 contract ------------------------------------------------

function group(id, level, members, title, layer) {
    const lines = [`  - id: ${id}`, `    title: ${title}`, `    level: ${level}`];
    if (layer) lines.push(`    layer: ${layer}`);
    lines.push('    description: 职责说明');
    if (members.length > 0) {
        lines.push('    members:');
        for (const member of members) lines.push(`      - ${member}`);
    }
    return lines.join('\n');
}

function render(nodes, docEdges) {
    const lines = ['schema: cfiwv-groups/1', 'summary: 测试：一句话说明这个系统', 'symbols:'];
    for (const sym of nodes) {
        lines.push(`  ${sym}:`);
        lines.push(`    label: ${sym.split(':').pop()}`);
        lines.push('    note: 负责一件事；失败就返回空结果');
        lines.push('    file: src/a.cpp');
        lines.push('    line: 1');
        lines.push('    kind: function');
    }
    lines.push('nodes:');
    for (const sym of nodes) lines.push(`  - ${sym}`);
    lines.push('groups:');
    lines.push(group('g1', 1, [A, B], '构件一'));
    lines.push(group('g2', 1, [C], '构件二'));
    lines.push(group('mod-host', 2, ['group:g1'], '宿主', 'host'));
    lines.push(group('mod-feature', 2, ['group:g2'], '功能', 'feature'));
    lines.push(group('mod-support', 2, [], '支撑', 'support'));
    lines.push('edges:');
    for (const edge of docEdges) {
        lines.push(`  - from: ${edge.from}`);
        lines.push(`    to: ${edge.to}`);
        lines.push('    kind: manual');
    }
    return lines.join('\n') + '\n';
}

function check(nodes, docEdges) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-l0-'));
    try {
        fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
        fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), render(nodes, docEdges), 'utf8');
        try {
            const stdout = execFileSync(process.execPath, [CHECKER, '--root', root], {
                cwd: REPO,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            return { status: 0, output: stdout };
        } catch (error) {
            return { status: error.status || 1, output: `${error.stdout || ''}${error.stderr || ''}` };
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

// 4) A valid map with an L1 edge between blocks passes and reports no L0-* problem.
{
    const result = check(
        [A, B, C],
        [
            { from: A, to: B },
            { from: B, to: C },
            { from: 'group:mod-host', to: 'group:mod-feature' },
        ],
    );
    assert.strictEqual(result.status, 0, `valid map must pass:\n${result.output}`);
    assert.ok(/canvas map OK/.test(result.output), 'checker prints the success banner');
    assert.ok(!/L0-NON-SYMBOL|L0-NO-FILE/.test(result.output), `no L0 problem on valid data:\n${result.output}`);
    console.log('ok - a valid map with group edges passes with no L0 problem');
}

// 5) An L0 edge endpoint that is not a declared symbol has no file:line → EDGE-ENDPOINT + L0-NO-FILE.
{
    const result = check(
        [A, B, C],
        [
            { from: A, to: B },
            { from: A, to: D },
        ],
    );
    assert.strictEqual(result.status, 1, 'undeclared endpoint must fail the check');
    assert.ok(/EDGE-ENDPOINT/.test(result.output), `EDGE-ENDPOINT is reported:\n${result.output}`);
    assert.ok(/L0-NO-FILE/.test(result.output), `L0-NO-FILE is reported:\n${result.output}`);
    console.log('ok - an undeclared symbol endpoint is flagged as L0-NO-FILE');
}

// 6) A group reference written into `nodes` is not a code symbol → L0-NON-SYMBOL.
{
    const result = check(
        [A, B, C, 'group:mod-support'],
        [{ from: A, to: B }],
    );
    assert.strictEqual(result.status, 1, 'a group reference in nodes must fail the check');
    assert.ok(/L0-NON-SYMBOL/.test(result.output), `L0-NON-SYMBOL is reported:\n${result.output}`);
    console.log('ok - a group reference in nodes is flagged as L0-NON-SYMBOL');
}

console.log('all ok');
