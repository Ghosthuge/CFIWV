// The canvas model: L0..L3 layers, drill-down and hand-drawn edge aggregation.
// Pure functions — the test builds the input in memory (plus a throwaway tmp dir so
// the contract "no disk access" can be checked by leaving nothing behind).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-canvas-'));

const {
    bandIdOf,
    buildCanvasModel,
    levelTitle,
    shortSymbolName,
} = require('../../src/core/canvasModel.ts');

const A = 'function:src/a.cpp:main';
const B = 'method:src/b.cpp:ns::Cls::run';
const C = 'function:src/c.cpp:gamma';
const D = 'function:src/d.cpp:delta';
const E = 'function:src/e.cpp:epsilon';
const F = 'function:src/f.cpp:zeta';

function build(input) {
    return buildCanvasModel({
        groups: input.groups || [],
        nodes: input.nodes || [],
        edges: input.edges || [],
        symbols: input.symbols || {},
        layout: input.layout || {},
        level: input.level,
        parentGroupId: input.parentGroupId,
    });
}

function node(model, sym) {
    const found = model.nodes.find((entry) => entry.sym === sym);
    assert.ok(found, `node ${sym} is missing from ${model.nodes.map((entry) => entry.sym).join(',')}`);
    return found;
}

try {
    // 1. L0: two attached anchors and one hand-drawn edge; in/out degrees are counted.
    const l0 = build({
        level: 0,
        nodes: [A, B],
        edges: [{ from: A, to: B, label: 'calls run' }],
        symbols: { [A]: { label: 'Main Entry', className: 'ns::Cls', file: 'src/a.cpp', line: 16 } },
    });
    assert.strictEqual(l0.schema, 'cfiwv-canvas/1');
    assert.strictEqual(l0.level, 0);
    assert.strictEqual(l0.nodes.length, 2);
    assert.strictEqual(l0.edges.length, 1);
    assert.strictEqual(l0.edges[0].id, `edge:${A}->${B}`);
    assert.strictEqual(l0.edges[0].kind, 'manual');
    assert.strictEqual(l0.edges[0].label, 'calls run');
    assert.strictEqual(node(l0, A).outEdges, 1);
    assert.strictEqual(node(l0, A).inEdges, 0);
    assert.strictEqual(node(l0, B).inEdges, 1);
    assert.strictEqual(node(l0, B).outEdges, 0);
    // Annotation wins for the label; the short symbol name stays as baseLabel.
    assert.strictEqual(node(l0, A).label, 'Main Entry');
    assert.strictEqual(node(l0, A).baseLabel, 'main');
    assert.strictEqual(node(l0, A).className, 'ns::Cls');
    assert.strictEqual(node(l0, A).file, 'src/a.cpp');
    assert.strictEqual(node(l0, A).line, 16);
    assert.deepStrictEqual(l0.stats, { nodes: 2, edges: 1, groups: 0, ungrouped: 2 });

    // 2. L0: same block => same colour; an ungrouped anchor has no colour.
    const coloured = build({
        level: 0,
        nodes: [A, B, C],
        groups: [{ id: 'block-1', title: 'Block One', level: 1, members: [A, B], color: '#ff0000' }],
    });
    assert.strictEqual(node(coloured, A).color, '#ff0000');
    assert.strictEqual(node(coloured, B).color, '#ff0000');
    assert.strictEqual(node(coloured, C).color, undefined);
    assert.strictEqual(node(coloured, C).label, 'gamma');

    // 3. L0 drill: a parent block narrows the visible anchors to its members.
    const drilledL0 = build({
        level: 0,
        parentGroupId: 'block-1',
        nodes: [A, B, C],
        edges: [],
        groups: [{ id: 'block-1', title: 'Block One', level: 1, members: [A, B], color: '#ff0000' }],
    });
    assert.deepStrictEqual(drilledL0.nodes.map((entry) => entry.sym), [A, B]);
    assert.strictEqual(drilledL0.parentGroupId, 'block-1');

    const blocks = [
        { id: 'block-1', title: 'Block One', level: 1, members: [A, B] },
        { id: 'block-2', title: 'Block Two', level: 1, members: [C, D] },
    ];

    // 4. L1 aggregation: two cross edges roll into one edge with n = 2; inside edges vanish.
    const l1 = build({
        level: 1,
        groups: blocks,
        edges: [
            { from: A, to: B }, // inside block-1: folded away
            { from: A, to: C, label: 'first' },
            { from: A, to: D, label: 'second' },
        ],
    });
    assert.deepStrictEqual(l1.nodes.map((entry) => entry.sym), ['group:block-1', 'group:block-2']);
    assert.strictEqual(l1.nodes.length, 2);
    assert.strictEqual(l1.edges.length, 1, 'inside-block edge must not surface');
    const agg = l1.edges[0];
    assert.strictEqual(agg.id, 'agg:group:block-1->group:block-2');
    assert.strictEqual(agg.n, 2);
    assert.ok(String(agg.label).includes('2'), `aggregate label mentions the count: ${agg.label}`);
    assert.strictEqual(node(l1, 'group:block-1').outEdges, 2);
    assert.strictEqual(node(l1, 'group:block-2').inEdges, 2);
    assert.strictEqual(node(l1, 'group:block-1').memberCount, 2);
    assert.strictEqual(l1.stats.ungrouped, 0);

    // 5. L1: an edge with an ungrouped end is skipped and counted exactly once.
    const ungrouped = build({
        level: 1,
        groups: [blocks[0]],
        edges: [
            { from: A, to: B }, // inside the only block: skipped, not "ungrouped"
            { from: A, to: C }, // C is in no group
            { from: E, to: A }, // E is in no group
        ],
    });
    assert.strictEqual(ungrouped.nodes.length, 1);
    assert.strictEqual(ungrouped.edges.length, 0);
    assert.strictEqual(ungrouped.stats.ungrouped, 2);

    // 6. L2: three-level nesting; cross-module edges aggregate, inside-module ones fold.
    const nestedGroups = [
        { id: 'block-1', title: 'Block One', level: 1, members: [A, B] },
        { id: 'block-2', title: 'Block Two', level: 1, members: [C, D] },
        { id: 'block-3', title: 'Block Three', level: 1, members: [E] },
        { id: 'module-1', title: 'Module One', level: 2, members: ['group:block-1', 'group:block-2'] },
        { id: 'module-2', title: 'Module Two', level: 2, members: ['group:block-3'] },
    ];
    const l2 = build({
        level: 2,
        groups: nestedGroups,
        edges: [
            { from: A, to: C }, // block-1 -> block-2: inside module-1
            { from: A, to: E }, // module-1 -> module-2
            { from: B, to: E }, // module-1 -> module-2
        ],
    });
    assert.deepStrictEqual(l2.nodes.map((entry) => entry.sym), ['group:module-1', 'group:module-2']);
    assert.strictEqual(l2.nodes.length, 2);
    assert.strictEqual(l2.edges.length, 1);
    assert.strictEqual(l2.edges[0].n, 2);
    assert.strictEqual(l2.edges[0].from, 'group:module-1');
    assert.strictEqual(l2.edges[0].to, 'group:module-2');
    assert.strictEqual(node(l2, 'group:module-1').memberCount, 4);
    assert.deepStrictEqual(levelTitle(2), 'L2 模块');

    // 7. Crumbs: drilling into module-1 shows its blocks and the root->current chain.
    const drilled = build({
        level: 1,
        parentGroupId: 'module-1',
        groups: nestedGroups,
        edges: [{ from: A, to: C }],
    });
    assert.deepStrictEqual(drilled.nodes.map((entry) => entry.sym), ['group:block-1', 'group:block-2']);
    assert.deepStrictEqual(drilled.crumbs.map((crumb) => crumb.title), ['L0 函数', 'Module One', 'L1 构件']);
    assert.strictEqual(drilled.parentGroupId, 'module-1');
    // L3 is a real layer now: a group of modules is an L3, and the canvas renders it.
    const l3 = build({ level: 3, groups: nestedGroups });
    assert.strictEqual(l3.level, 3);
    assert.deepStrictEqual(l3.crumbs.map((crumb) => crumb.title), ['L0 函数', 'L3 整体']);
    // L0 without a drill: only the root crumb.
    assert.deepStrictEqual(l0.crumbs.map((crumb) => crumb.title), ['L0 函数']);

    // 8. Short symbol names strip the kind, the file and the class path.
    assert.strictEqual(shortSymbolName('method:src/a.cpp:ns::Cls::run'), 'run');
    assert.strictEqual(shortSymbolName('function:src/a.cpp:main'), 'main');
    assert.strictEqual(shortSymbolName('file:examples/x/demo.cpp'), 'demo.cpp');

    // The model is a pure function: the throwaway root stays empty.
    assert.deepStrictEqual(fs.readdirSync(TMP), []);

    // 9. Ancestors: a function knows its block -> module -> whole chain (inner first).
    const chainGroups = [
        { id: 'block-1', title: 'Init', level: 1, members: [A] },
        { id: 'module-1', title: 'Media', level: 2, members: ['group:block-1'] },
        { id: 'whole-1', title: 'Player', level: 3, members: ['group:module-1'] },
    ];
    const withAncestors = build({ level: 0, nodes: [A], groups: chainGroups });
    assert.deepStrictEqual(node(withAncestors, A).ancestors.map((entry) => entry.level), [1, 2, 3]);
    assert.deepStrictEqual(node(withAncestors, A).ancestors.map((entry) => entry.title), [
        'Init',
        'Media',
        'Player',
    ]);

    // 10. Edges keep the ports the user dragged from/to; old edges stay undefined.
    const ported = build({
        level: 0,
        nodes: [A, C],
        edges: [
            { from: A, to: C, fromHandle: 'b', toHandle: 't' },
            { from: C, to: A },
        ],
    });
    const drawnPorted = ported.edges.find((edge) => edge.from === A && edge.to === C);
    assert.strictEqual(drawnPorted.fromHandle, 'b');
    assert.strictEqual(drawnPorted.toHandle, 't');
    assert.strictEqual(
        ported.edges.find((edge) => edge.from === C && edge.to === A).fromHandle,
        undefined,
        'renderer defaults to r/l',
    );

    // 11. Group nodes expose description, flattened members and the layer above;
    // allGroups is the full tree for the "move into block" picker.
    const described = build({
        level: 1,
        groups: [
            { id: 'block-1', title: 'Init', level: 1, members: [A, C], description: '负责初始化' },
            { id: 'module-1', title: 'Media', level: 2, members: ['group:block-1'] },
        ],
        symbols: { [A]: { label: 'InitAll' } },
    });
    const blockNode = node(described, 'group:block-1');
    assert.strictEqual(blockNode.description, '负责初始化');
    assert.deepStrictEqual(blockNode.memberSyms.map((entry) => entry.label), ['InitAll', 'gamma']);
    assert.deepStrictEqual(blockNode.ancestors.map((entry) => entry.id), ['module-1']);
    assert.deepStrictEqual(described.allGroups.map((entry) => entry.id), ['block-1', 'module-1']);

    // 12. `status` reaches the canvas node only when groups.yaml authored it: an unlabelled
    // group must not gain a default (the webview draws a badge from this key alone).
    const statused = build({
        level: 1,
        groups: [
            { id: 'block-1', title: 'Init', level: 1, members: [A], status: 'design' },
            { id: 'block-2', title: 'Run', level: 1, members: [C], status: 'verified' },
            { id: 'block-3', title: 'Idle', level: 1, members: [D] },
        ],
    });
    assert.strictEqual(node(statused, 'group:block-1').status, 'design');
    assert.strictEqual(node(statused, 'group:block-2').status, 'verified');
    assert.ok(!('status' in node(statused, 'group:block-3')), 'an unlabelled group carries no status key');
    assert.strictEqual(node(statused, 'group:block-3').status, undefined);
    // A plain function node never gets one either.
    const fnOnly = build({ level: 0, nodes: [A] });
    assert.ok(!('status' in node(fnOnly, A)), 'function nodes carry no status');
    // L2 module cards carry it the same way.
    const statusedL2 = build({
        level: 2,
        groups: [
            { id: 'block-1', title: 'Init', level: 1, members: [A], status: 'impl' },
            { id: 'module-1', title: 'Media', level: 2, members: ['group:block-1'], status: 'impl' },
            { id: 'module-2', title: 'Idle', level: 2, members: [] },
        ],
    });
    assert.strictEqual(node(statusedL2, 'group:module-1').status, 'impl');
    assert.ok(!('status' in node(statusedL2, 'group:module-2')), 'an unlabelled module carries no status key');

    console.log('canvas-model: ok');
} finally {
    fs.rmSync(TMP, { recursive: true, force: true });
}

// P1-C MF1: L2 module nodes carry `layer`, not `band`; the host must still hand the webview a
// band id to fold by (layer:host|feature|support), otherwise the BandPanel fold bounces.
{
    const groups = [
        { id: 'block-1', title: 'Block 1', level: 1, members: [A] },
        { id: 'block-2', title: 'Block 2', level: 1, members: [C] },
        { id: 'mod-host', title: '宿主', level: 2, layer: 'host', members: ['group:block-1'] },
        { id: 'mod-core', title: '核心', level: 2, layer: 'feature', members: ['group:block-2'] },
    ];
    const l2 = build({ level: 2, groups, nodes: [A, C] });
    assert.strictEqual(node(l2, 'group:mod-host').band, undefined, 'L2 module nodes carry no band, only layer');
    assert.strictEqual(bandIdOf(node(l2, 'group:mod-host')), 'layer:host');
    assert.strictEqual(bandIdOf(node(l2, 'group:mod-core')), 'layer:feature');

    // L1 keeps folding by its owning module band.
    const l1 = build({ level: 1, groups, nodes: [A, C] });
    assert.strictEqual(bandIdOf(node(l1, 'group:block-1')), 'mod-host');
    assert.strictEqual(bandIdOf(node(l1, 'group:block-2')), 'mod-core');

    // A plain function without a band never invents a layer id.
    assert.strictEqual(bandIdOf({ sym: A, kind: 'function', level: 0, label: 'a', baseLabel: 'a', inEdges: 0, outEdges: 0 }), undefined);
    console.log('ok - bandIdOf exposes the L2 layer partition to the host fold state');
}
