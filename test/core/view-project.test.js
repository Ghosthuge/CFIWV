// viewProject: one scene step -> swimlane / sequence / call-flow, plus Mermaid text.
// The spec must stay a projection of the step (never a new source of truth), so these
// tests pin: lanes come from the map, arrows come from the step (plus real edges for
// callflow), and unknown nodes degrade to warnings instead of throwing.
const assert = require('assert');

const { VIEW_KINDS, isViewKind, viewKit, projectStep, renderMermaid, mermaidText, callDepths } = require(
    '../../src/core/viewProject'
);

const fn = (sym, label, ancestors) => ({
    sym,
    label,
    baseLabel: label,
    kind: 'function',
    level: 0,
    ancestors,
    inEdges: 0,
    outEdges: 0,
});
const grp = (id, title, ancestors) => ({
    sym: `group:${id}`,
    label: title,
    baseLabel: title,
    kind: 'group',
    level: 1,
    ancestors,
    inEdges: 0,
    outEdges: 0,
});

const HOST = { level: 2, id: 'm-host', title: '宿主接入' };
const CORE = { level: 2, id: 'm-core', title: '画布内核' };

const model = {
    nodes: [
        fn('function:src/ext.ts:activate', '激活入口', [HOST]),
        fn('function:src/panel.ts:open', '打开面板', [HOST]),
        fn('function:src/model.ts:build', '装配模型', [CORE]),
        grp('g-entry', '命令与激活', [HOST]),
    ],
    edges: [
        { id: 'e1', from: 'function:src/ext.ts:activate', to: 'function:src/panel.ts:open', kind: 'manual' },
        { id: 'e2', from: 'function:src/panel.ts:open', to: 'function:src/model.ts:build', kind: 'manual', label: '装配' },
    ],
    allGroups: [
        { id: 'm-host', title: '宿主接入', level: 2 },
        { id: 'm-core', title: '画布内核', level: 2 },
        { id: 'g-entry', title: '命令与激活', level: 1 },
    ],
};

const step = (over) =>
    Object.assign(
        {
            index: 0,
            sceneId: 's1',
            level: 0,
            kind: 'flow',
            title: '一次打开',
            note: '命令只是注册',
            syms: [],
            flow: [],
            intervalMs: 3000,
        },
        over
    );

// --- the kits are the contract the CLI/panels list -----------------------------------
assert.strictEqual(VIEW_KINDS.length, 3);
assert.deepStrictEqual(
    VIEW_KINDS.map((k) => k.kind),
    ['swimlane', 'sequence', 'callflow']
);
assert.ok(isViewKind('swimlane') && !isViewKind('erd'));
assert.strictEqual(viewKit('nope').kind, 'swimlane');

// --- swimlane: lanes from the module ancestors, arrows from the step ----------------
{
    const spec = projectStep(
        model,
        step({
            syms: ['function:src/ext.ts:activate', 'function:src/panel.ts:open', 'function:src/model.ts:build'],
            flow: [
                ['function:src/ext.ts:activate', 'function:src/panel.ts:open'],
                ['function:src/panel.ts:open', 'function:src/model.ts:build'],
            ],
        }),
        'swimlane'
    );
    assert.strictEqual(spec.schema, 'cfiwv-view-spec/1');
    assert.strictEqual(spec.lanes.length, 2);
    assert.deepStrictEqual(
        spec.lanes.map((l) => l.title),
        ['宿主接入', '画布内核']
    );
    assert.deepStrictEqual(
        spec.nodes.map((n) => n.lane),
        ['group:m-host', 'group:m-host', 'group:m-core']
    );
    assert.strictEqual(spec.nodes[0].label, '激活入口');
    assert.strictEqual(spec.edges.length, 2);
    assert.strictEqual(spec.issues.length, 0);
    assert.strictEqual(spec.subtitle, '命令只是注册');
}

// --- sequence: participants in step order, single-node step gets a self message -----
{
    const spec = projectStep(
        model,
        step({
            kind: 'internal',
            syms: ['function:src/panel.ts:open'],
            internal: { label: '读配置' },
        }),
        'sequence'
    );
    assert.strictEqual(spec.nodes.length, 1);
    assert.strictEqual(spec.edges.length, 1);
    assert.strictEqual(spec.edges[0].from, spec.edges[0].to);
    assert.strictEqual(spec.edges[0].label, '读配置');
}

// --- group: symbols are legal nodes and report their own title ----------------------
{
    const spec = projectStep(model, step({ level: 1, syms: ['group:g-entry'] }), 'swimlane');
    assert.strictEqual(spec.nodes[0].kind, 'group');
    assert.strictEqual(spec.nodes[0].label, '命令与激活');
    assert.strictEqual(spec.nodes[0].lane, 'group:m-host');
}

// --- callflow: pulls the real edges between the step's nodes ------------------------
{
    const spec = projectStep(
        model,
        step({
            syms: ['function:src/ext.ts:activate', 'function:src/panel.ts:open', 'function:src/model.ts:build'],
            flow: [['function:src/ext.ts:activate', 'function:src/panel.ts:open']],
        }),
        'callflow'
    );
    assert.strictEqual(spec.edges.length, 2, 'one scripted arrow + one real edge');
    const depth = callDepths(spec);
    assert.strictEqual(depth.get('function:src/ext.ts:activate'), 0);
    assert.strictEqual(depth.get('function:src/panel.ts:open'), 1);
    assert.strictEqual(depth.get('function:src/model.ts:build'), 2);
}

// --- unknown / empty steps are issues, never throws --------------------------------
{
    const spec = projectStep(model, step({ syms: ['function:missing', 'function:src/panel.ts:open'] }), 'swimlane');
    assert.strictEqual(spec.nodes.length, 1);
    assert.ok(spec.issues.some((i) => i.code === 'VIEW-STEP-UNKNOWN-NODE' && i.severity === 'warn'));

    const empty = projectStep(model, step({ syms: [] }), 'swimlane');
    assert.strictEqual(empty.nodes.length, 0);
    assert.ok(empty.issues.some((i) => i.code === 'VIEW-EMPTY-STEP' && i.severity === 'error'));
}

// --- Mermaid: all three dressings are valid text with the right scaffolding --------
{
    const swim = renderMermaid(
        projectStep(
            model,
            step({
                syms: ['function:src/ext.ts:activate', 'function:src/panel.ts:open', 'function:src/model.ts:build'],
                flow: [
                    ['function:src/ext.ts:activate', 'function:src/panel.ts:open'],
                    ['function:src/panel.ts:open', 'function:src/model.ts:build'],
                ],
            }),
            'swimlane'
        )
    );
    assert.ok(swim.startsWith('flowchart LR'));
    assert.ok(swim.includes('subgraph lane_0["宿主接入"]'));
    assert.ok(swim.includes('n0["激活入口"]'));
    assert.ok(/n0 --> n1/.test(swim));

    const seq = renderMermaid(
        projectStep(model, step({ syms: ['function:src/ext.ts:activate', 'function:src/panel.ts:open'], flow: [
            ['function:src/ext.ts:activate', 'function:src/panel.ts:open'],
        ] }), 'sequence')
    );
    assert.ok(seq.startsWith('sequenceDiagram'));
    assert.ok(seq.includes('participant n0 as 激活入口'));
    assert.ok(seq.includes('n0->>n1'));

    const flow = renderMermaid(
        projectStep(
            model,
            step({
                syms: ['function:src/ext.ts:activate', 'function:src/panel.ts:open', 'function:src/model.ts:build'],
                flow: [['function:src/ext.ts:activate', 'function:src/panel.ts:open']],
            }),
            'callflow'
        )
    );
    assert.ok(flow.startsWith('flowchart TD'));
    assert.ok(flow.includes('subgraph hop_0["第 0 跳"]'));
    assert.ok(flow.includes('subgraph hop_2["第 2 跳"]'));

    const empty = renderMermaid(projectStep(model, step({ syms: [] }), 'swimlane'));
    assert.ok(empty.includes('（这一步没有节点）'));
}

// --- callDepths terminates on cycles (P0: the SVG callflow used to hang here) --------
// A->B->A is a legal L0 callflow step: two callbacks, or ping/pong mutual recursion.
// The old media-side longest-path BFS never terminated; core depths must stay finite.
const cyclicSpec = {
    schema: 'cfiwv-view-spec/1',
    kind: 'callflow',
    title: 'cycle',
    lanes: [],
    nodes: [
        { ...fn('function:a.ts:ping', 'ping'), id: 'function:a.ts:ping', lane: 'lane:unassigned' },
        { ...fn('function:b.ts:pong', 'pong'), id: 'function:b.ts:pong', lane: 'lane:unassigned' },
    ],
    edges: [
        { from: 'function:a.ts:ping', to: 'function:b.ts:pong' },
        { from: 'function:b.ts:pong', to: 'function:a.ts:ping' },
    ],
    issues: [],
};
const cyclicDepths = callDepths(cyclicSpec);
assert.strictEqual(cyclicDepths.size, 2, 'every node gets a depth');
for (const [sym, depth] of cyclicDepths) {
    assert.ok(Number.isFinite(depth) && depth >= 0 && depth < 100, `${sym} depth must stay finite (${depth})`);
}

// --- label escaping (Mermaid breaks on | and ") ------------------------------------
assert.strictEqual(mermaidText('a "b" | c\n d'), "a 'b' ' c d");

// --- L2 framework: lanes come from the group's layer field ------------
{
    const l2 = {
        nodes: [
            { sym: 'group:g-host', label: '宿主接入', kind: 'group', level: 2, layer: 'host', ancestors: [], inEdges: 0, outEdges: 0 },
            { sym: 'group:g-core', label: '画布内核', kind: 'group', level: 2, layer: 'feature', ancestors: [], inEdges: 0, outEdges: 0 },
            { sym: 'group:g-tool', label: '工具链', kind: 'group', level: 2, layer: 'support', ancestors: [], inEdges: 0, outEdges: 0 },
        ],
        edges: [{ id: 'e', from: 'group:g-host', to: 'group:g-core', kind: 'call' }],
        allGroups: [],
    };
    const spec = projectStep(
        l2,
        step({ index: 2, level: 2, syms: ['group:g-host', 'group:g-core', 'group:g-tool'], flow: [['group:g-host', 'group:g-core']] }),
        'framework'
    );
    assert.deepStrictEqual(
        spec.lanes.map((lane) => lane.id),
        ['band:host', 'band:feature', 'band:support'],
        'lanes follow host/feature/support and are sorted'
    );
}

console.log('OK view-project');
