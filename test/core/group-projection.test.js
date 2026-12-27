// W / I projections are built from the groups the user drew (.cfiwv/groups.yaml)
// plus the edges the user drew by hand (`edges:`). No groups -> refused with a
// hint; there is no modules.yaml / directory-suggestion fallback any more.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-groups-proj-'));

const {
    groupLevels,
    jumpsFromTrails,
    projectGroupLayer,
    projectGroupsForRoot,
    targetGroupLevel,
} = require('../../src/core/groupProjection.ts');
const { addEdge, saveGroups } = require('../../src/core/groups.ts');

const A = 'function:src/a.cpp:alpha';
const B = 'method:src/b.cpp:ns::Cls::beta';
const C = 'function:src/c.cpp:gamma';
const D = 'function:src/d.cpp:delta';

const blockA = { id: 'block-1', title: 'Alpha', level: 1, members: [A, B] };
const blockB = { id: 'block-2', title: 'Gamma', level: 1, members: [C] };
const module1 = { id: 'module-1', title: 'Core', level: 2, members: ['group:block-1', 'group:block-2'] };
const whole1 = { id: 'whole-1', title: 'Everything', level: 3, members: ['group:module-1'] };

try {
    // 1. No groups at all: refuse instead of inventing modules from folder names.
    const none = projectGroupLayer({ layer: 'I', groups: [], jumps: [] });
    assert.strictEqual(none.meta.noGroupMap, true);
    assert.strictEqual(none.nodes.length, 0);
    assert.ok(/还没有分组/.test(none.refusedReason || ''), 'refusal explains how to build the first block');

    // 2. Blocks only: W and I both show level 1.
    assert.deepStrictEqual(groupLevels([blockA, blockB]), [1]);
    assert.strictEqual(targetGroupLevel('W', [blockA, blockB]), 1);
    assert.strictEqual(targetGroupLevel('I', [blockA, blockB]), 1);

    // 3. Edges between two blocks aggregate into one edge; an edge inside one block is
    //    folded away; an edge with an ungrouped end is counted, never silently lost.
    const blocks = projectGroupLayer({
        layer: 'I',
        groups: [blockA, blockB],
        jumps: [{ from: A, to: C }, { from: B, to: C }, { from: A, to: B }, { to: D }],
    });
    assert.strictEqual(blocks.nodes.length, 2);
    assert.strictEqual(blocks.edges.length, 1);
    assert.strictEqual(blocks.edges[0].from, 'block-1');
    assert.strictEqual(blocks.edges[0].to, 'block-2');
    assert.strictEqual(blocks.edges[0].n, 2);
    assert.strictEqual(blocks.edges[0].label, '2 jumps');
    assert.strictEqual(blocks.meta.ungroupedJumps, 1);

    // 4. Adding a module moves W up one level while I keeps showing blocks.
    assert.strictEqual(targetGroupLevel('W', [blockA, blockB, module1]), 2);
    assert.strictEqual(targetGroupLevel('I', [blockA, blockB, module1]), 1);
    const w = projectGroupLayer({ layer: 'W', groups: [blockA, blockB, module1], jumps: [{ from: A, to: C }] });
    assert.strictEqual(w.nodes.length, 1);
    assert.strictEqual(w.nodes[0].id, 'module-1');
    assert.strictEqual(w.meta.groupLevel, 2);
    // The jump now happens inside the module: no edge at W, nothing ungrouped.
    assert.strictEqual(w.edges.length, 0);
    assert.strictEqual(w.meta.ungroupedJumps, 0);

    // 5. A whole level on top: W = whole, I = modules.
    assert.strictEqual(targetGroupLevel('W', [blockA, blockB, module1, whole1]), 3);
    assert.strictEqual(targetGroupLevel('I', [blockA, blockB, module1, whole1]), 2);
    const whole = projectGroupLayer({ layer: 'W', groups: [blockA, blockB, module1, whole1], jumps: [] });
    assert.strictEqual(whole.nodes[0].id, 'whole-1');

    // 6. Budgets truncate and say so instead of dropping boxes quietly.
    const truncated = projectGroupLayer({
        layer: 'I',
        groups: [blockA, blockB],
        jumps: [{ from: A, to: C }],
        budgets: { maxModules: 1, maxEdges: 1, maxNodes: 1 },
    });
    assert.strictEqual(truncated.nodes.length, 1);
    assert.strictEqual(truncated.meta.truncated, true);

    // 7. Workspace path: groups.yaml groups + hand-drawn edges are read from .cfiwv.
    saveGroups(TMP, [blockA, blockB]);
    addEdge(TMP, { from: A, to: C, label: 'alpha -> gamma', kind: 'confirmed' });
    addEdge(TMP, { from: C, to: D });
    addEdge(TMP, { from: D, to: A });

    const jumps = jumpsFromTrails(TMP);
    assert.strictEqual(jumps.length, 3);
    assert.deepStrictEqual(
        jumps.map((jump) => ({ from: jump.from, to: jump.to })),
        [
            { from: A, to: C },
            { from: C, to: D },
            { from: D, to: A },
        ],
        'the deprecated name now reads the edges block',
    );

    const fromFiles = projectGroupsForRoot(TMP, 'I');
    assert.strictEqual(fromFiles.nodes.length, 2);
    assert.strictEqual(fromFiles.edges.length, 1);
    assert.strictEqual(fromFiles.edges[0].n, 1);
    assert.strictEqual(fromFiles.edges[0].from, 'block-1');
    assert.strictEqual(fromFiles.edges[0].to, 'block-2');
    // C->D and D->A each have one ungrouped end: both are counted exactly once.
    assert.strictEqual(fromFiles.meta.ungroupedJumps, 2);

    // 8. Removing groups.yaml goes back to the refusal (never a silent empty graph).
    fs.rmSync(path.join(TMP, '.cfiwv', 'groups.yaml'));
    const again = projectGroupsForRoot(TMP, 'W');
    assert.strictEqual(again.meta.noGroupMap, true);

    // mermaid snapshot keeps the rolled-up count on group edges
    {
        const { toMermaid } = require('../../out/../src/core/export.ts');
        const projection = projectGroupLayer({
            layer: 'I',
            groups: [
                { id: 'block-1', title: 'A', level: 1, members: ['function:s/a.cpp:main'] },
                { id: 'block-2', title: 'B', level: 1, members: ['function:s/b.cpp:infer'] },
            ],
            jumps: [
                { from: 'function:s/a.cpp:main', to: 'function:s/b.cpp:infer' },
                { from: 'function:s/a.cpp:main', to: 'function:s/b.cpp:infer' },
            ],
        });
        const mermaid = toMermaid(projection);
        assert(/\|"2 jumps"\|/.test(mermaid), 'mermaid keeps jump count: ' + mermaid);
    }
    console.log('group-projection: ok');
} finally {
    fs.rmSync(TMP, { recursive: true, force: true });
}
