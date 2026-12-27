// .drawio export: the canvas is an editor, drawio is where people look at it next to
// Visio/Confluence. Modules become swimlanes, blocks nested swimlanes, functions rounded
// boxes, and hand-drawn edges become orthogonal connectors between real cells.
const assert = require('assert');

const { buildCanvasModel } = require('../../src/core/canvasModel.ts');
const { drawioFromModel, droppedEdges } = require('../../src/core/exportDrawio.ts');

const RUN = 'function:src/a.ts:run';
const HANDLE = 'function:src/b.ts:handle';
const LOOSE = 'function:src/c.ts:orphan';

const groups = [
    { id: 'mod-a', title: '模块甲', level: 2, layer: 'host', members: ['group:g-run'] },
    { id: 'g-run', title: '运行构件', level: 1, members: [RUN, HANDLE] },
];

const build = (level) =>
    buildCanvasModel({
        groups,
        nodes: [RUN, HANDLE, LOOSE],
        edges: [{ from: RUN, to: HANDLE, label: '调用' }],
        symbols: {},
        layout: {},
        level,
    });

try {
    const model = build(0);
    const result = drawioFromModel(model, { name: '测试图' });
    const xml = result.xml;

    const drawn = new Set([RUN, HANDLE, LOOSE]);
    const drawable = model.edges.filter((edge) => drawn.has(edge.from) && drawn.has(edge.to));
    assert.strictEqual(result.nodes, 3, `nodes ${result.nodes}`);
    assert.strictEqual(result.edges, drawable.length, `edges ${result.edges} vs ${drawable.length}`);
    // One real module + the "未归入模块" bucket that carries the loose node.
    assert.strictEqual(result.modules, 2, `modules ${result.modules}`);
    // 运行构件 + the「未归入构件」bucket that carries the loose function.
    assert.strictEqual(result.blocks, 2, `blocks ${result.blocks}`);

    assert.ok(xml.startsWith('<mxfile host="cfiwv"'), xml.slice(0, 80));
    assert.ok(xml.includes('<diagram '), 'one diagram');
    assert.ok(xml.includes('name="测试图"'), 'diagram name');
    assert.ok(xml.includes('<mxGraphModel'), 'graph model');
    assert.ok(xml.includes('模块甲'), 'module swimlane title');
    assert.ok(xml.includes('运行构件'), 'block swimlane title');
    assert.ok(xml.includes('未归入模块'), 'loose node bucket');
    assert.ok(xml.includes('edgeStyle=orthogonalEdgeStyle'), 'orthogonal edges');
    assert.ok(xml.includes('调用'), 'edge label');

    // Every connector points at a cell that exists in the document.
    const cellIds = new Set([...xml.matchAll(/<mxCell id="(c\d+)"/g)].map((match) => match[1]));
    for (const match of xml.matchAll(/<mxCell[^>]*edge="1"[^>]*source="(c\d+)"[^>]*target="(c\d+)"/g)) {
        assert.ok(cellIds.has(match[1]), `dangling source ${match[1]}`);
        assert.ok(cellIds.has(match[2]), `dangling target ${match[2]}`);
    }

    // The block is nested inside the module: the block cell must carry the module as parent.
    const moduleCell = [...xml.matchAll(/<mxCell id="(c\d+)"[^>]*value="模块甲"/g)][0];
    const blockCell = [...xml.matchAll(/<mxCell id="(c\d+)" value="运行构件"[^>]*parent="(c\d+)"/g)][0];
    assert.ok(moduleCell && blockCell, 'module and block cells exist');
    assert.strictEqual(blockCell[2], moduleCell[1], 'block parented to its module');

    // Edges whose endpoints are not drawn are reported, never silently dropped.
    const ghost = { ...model, edges: [...model.edges, { id: 'ghost', from: RUN, to: 'function:src/x.ts:gone', kind: 'manual' }] };
    const ghostResult = drawioFromModel(ghost);
    assert.strictEqual(ghostResult.edges, drawable.length, 'only the drawable edges');
    const dropped = droppedEdges(ghost, ghostResult);
    assert.strictEqual(dropped.length, 1, `dropped ${dropped.length}`);
    assert.ok(
        dropped.every((edge) => !drawn.has(edge.from) || !drawn.has(edge.to)),
        'dropped edges are exactly the ones with a missing endpoint',
    );
    assert.strictEqual(dropped[0].to, 'function:src/x.ts:gone');

    // A ghost edge in the MIDDLE must be identified by identity, not by index.
    const middleGhost = {
        ...model,
        edges: [
            { id: 'ghost-1', from: RUN, to: 'function:src/x.ts:gone', kind: 'manual' },
            ...model.edges,
            { id: 'ghost-2', from: 'function:src/y.ts:gone', to: HANDLE, kind: 'manual' },
        ],
    };
    const middleResult = drawioFromModel(middleGhost);
    const middleDropped = droppedEdges(middleGhost, middleResult);
    assert.strictEqual(middleDropped.length, 2, `middle dropped ${middleDropped.length}`);
    assert.deepStrictEqual(
        middleDropped.map((edge) => edge.id).sort(),
        ['ghost-1', 'ghost-2'],
        'the middle ghost edges themselves are reported, not the last model edges',
    );

    // The group-level model keeps the same structure (block swimlanes inside modules).
    const grouped = build(1);
    assert.ok(grouped.nodes.length >= 1, 'L1 model has block nodes');
    const groupedResult = drawioFromModel(grouped);
    assert.ok(groupedResult.modules >= 1, 'L1 export keeps modules');

    // XML escaping: a title with < and & must not break the document.
    const risky = drawioFromModel(build(0), { name: 'a<b&c' });
    assert.ok(risky.xml.includes('a&lt;b&amp;c'), 'name escaped');

    console.log('OK export-drawio: 3 nodes / 1 module / 2 blocks, nested swimlanes, orthogonal edges, dropped ones identified by identity');
} finally {
    // pure in-memory test
}
