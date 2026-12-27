// Groups: block (level 1, functions) -> module (level 2) -> whole (level 3), and the
// .cfiwv/groups.yaml file that keeps the user's manual structure next to the trail.
// S1 adds the canvas data layer on the same file: attached function anchors
// (`nodes:`), hand-drawn `edges:` and the extended symbol annotations.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-groups-'));

const {
    groupRefId,
    isGroupRef,
    makeGroupRef,
    loadGroups,
    saveGroups,
    nextGroupId,
    levelForMembers,
    suggestGroupTitle,
    createGroup,
    updateGroup,
    updateEdge,
    moveNodeToGroup,
    deleteGroup,
    symbolsOf,
    groupOfSymbol,
    // S1 canvas data layer
    loadCanvasDoc,
    loadNodes,
    addNode,
    removeNode,
    loadEdges,
    addEdge,
    removeEdge,
    GROUP_PALETTE,
    paletteColorFor,
    groupColor,
    sanitizeAnnotation,
    mergeAnnotation,
    saveAnnotations,
    updateAnnotation,
} = require('../../src/core/groups.ts');

const A = 'method:src/a.cpp:ns::Cls::run';
const B = 'function:src/b.cpp:handler';
const C = 'function:src/c.cpp:init';
const D = 'function:src/c.cpp:tick';

try {
    // 1. Symbol ids and group ids are one namespace with an explicit prefix.
    assert.strictEqual(makeGroupRef('block-1'), 'group:block-1');
    assert.strictEqual(groupRefId('group:block-1'), 'block-1');
    assert.ok(isGroupRef('group:block-1'));
    assert.ok(!isGroupRef(A));
    assert.deepStrictEqual(loadGroups(TMP), []);

    // 2. Symbols -> level 1; two symbols of the same file share a title prefix.
    const first = createGroup([], { members: [C, D] });
    assert.ok(first.group, first.reason);
    assert.strictEqual(first.group.level, 1);
    assert.strictEqual(first.group.id, 'block-1');
    assert.deepStrictEqual(first.group.members, [C, D]);

    const named = createGroup([], {
        members: [A, B],
        labels: { [A]: 'msd::Cls::run', [B]: 'msd::Cls::job' },
    });
    assert.strictEqual(named.group.title, 'msd::Cls');

    // 3. Level is derived from the members, never guessed from their count.
    assert.strictEqual(levelForMembers([], [A, B]), 1);
    const twoBlocks = createGroup(createGroup([], { members: [A] }).groups, { members: [B] }).groups;
    assert.strictEqual(levelForMembers(twoBlocks, [makeGroupRef('block-1'), makeGroupRef('block-2')]), 2);
    assert.strictEqual(levelForMembers([], [A, makeGroupRef('block-1')]), undefined);
    assert.strictEqual(suggestGroupTitle([], [A, B], {}), 'src');
    assert.strictEqual(nextGroupId([], 2), 'module-1');
    assert.strictEqual(nextGroupId([], 3), 'whole3-1');

    // 4. One node lives in one group per level: regrouping takes it away from the old block.
    const regroup = createGroup(first.groups, { members: [C], labels: { [C]: 'init' } });
    assert.strictEqual(regroup.groups.length, 2);
    assert.deepStrictEqual(regroup.groups[0].members, [D]);
    assert.deepStrictEqual(regroup.group.members, [C]);
    assert.strictEqual(regroup.group.title, 'init', 'labels feed the auto-title');

    // 5. Editing keeps the box; an empty title falls back to the id.
    const edited = updateGroup(first.groups, 'block-1', { title: '  Init & tick  ', color: '#3366ff' });
    assert.strictEqual(edited[0].title, 'Init & tick');
    assert.strictEqual(edited[0].color, '#3366ff');
    const cleared = updateGroup(edited, 'block-1', { title: '   ', color: null });
    assert.strictEqual(cleared[0].title, 'block-1');
    assert.strictEqual(cleared[0].color, undefined);

    // 6. Nested levels expand back to the functions they hold.
    const block = first.groups[0];
    const module = {
        id: 'module-1',
        title: 'Module',
        level: 2,
        members: [makeGroupRef(block.id)],
    };
    const whole = {
        id: 'whole-1',
        title: 'Whole',
        level: 3,
        members: [makeGroupRef(module.id)],
    };
    const nested = [block, module, whole];
    assert.deepStrictEqual(symbolsOf(nested, 'whole-1').sort(), [C, D].sort());
    assert.strictEqual(groupOfSymbol(nested, C).id, 'block-1');

    // 7. Deleting a group removes every reference to it (no dangling ids).
    const afterDelete = deleteGroup(nested, 'block-1');
    assert.strictEqual(afterDelete.length, 2);
    const moduleAfter = afterDelete.find((group) => group.id === 'module-1');
    assert.deepStrictEqual(moduleAfter.members, []);

    // 8. Roundtrip through .cfiwv/groups.yaml, keeping symbol notes and unknown keys.
    const file = path.join(TMP, '.cfiwv', 'groups.yaml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
        file,
        yaml.dump({
            schema: 'cfiwv-groups/1',
            symbols: { [A]: { label: 'Run', note: 'entry point' } },
            future: { keep: true },
        }),
        'utf8',
    );
    saveGroups(TMP, nested);
    const reread = loadGroups(TMP);
    assert.strictEqual(reread.length, 3);
    assert.deepStrictEqual(reread[0].members, block.members);
    assert.strictEqual(reread[2].level, 3);
    const raw = yaml.load(fs.readFileSync(file, 'utf8'));
    assert.deepStrictEqual(raw.future, { keep: true }, 'unknown keys survive a save');
    assert.strictEqual(raw.symbols[A].note, 'entry point', 'symbol annotations survive a save');
    assert.strictEqual(raw.groups[1].members[0], 'group:block-1');

    // 9. An empty list still leaves a valid file behind.
    saveGroups(TMP, []);
    assert.deepStrictEqual(loadGroups(TMP), []);
    assert.strictEqual(yaml.load(fs.readFileSync(file, 'utf8')).schema, 'cfiwv-groups/1');

    // 10. Canvas document: nodes / symbols / groups / edges are read in one pass.
    const CANVAS = path.join(TMP, 'canvas');
    const canvasFile = path.join(CANVAS, '.cfiwv', 'groups.yaml');
    fs.mkdirSync(path.dirname(canvasFile), { recursive: true });
    fs.writeFileSync(
        canvasFile,
        yaml.dump({
            schema: 'cfiwv-groups/1',
            nodes: [A, B, A],
            symbols: {
                [A]: { label: 'Run', note: 'entry', className: 'ns::Cls', file: 'src/a.cpp', line: 12.9, kind: ' method ' },
            },
            groups: [{ id: 'block-1', title: 'Alpha', level: 1, members: [A, B] }],
            edges: [
                { from: A, to: B, label: 'calls', kind: 'manual' },
                { from: B, to: B },
                { from: '  ', to: A },
            ],
            future: { keep: true },
        }),
        'utf8',
    );
    const doc = loadCanvasDoc(CANVAS);
    assert.deepStrictEqual(doc.nodes, [A, B], 'duplicate nodes are collapsed');
    assert.strictEqual(doc.schema, 'cfiwv-groups/1');
    assert.strictEqual(doc.symbols[A].className, 'ns::Cls');
    assert.strictEqual(doc.symbols[A].file, 'src/a.cpp');
    assert.strictEqual(doc.symbols[A].line, 12, 'line is truncated to an integer');
    assert.strictEqual(doc.symbols[A].kind, 'method');
    assert.strictEqual(doc.groups.length, 1);
    assert.strictEqual(doc.edges.length, 1, 'blank and self edges are dropped');
    assert.strictEqual(doc.edges[0].label, 'calls');

    // 11. Attached anchors: addNode dedupes, removeNode cleans every reference.
    assert.deepStrictEqual(addNode(CANVAS, C), [A, B, C]);
    assert.deepStrictEqual(addNode(CANVAS, C), [A, B, C], 'adding twice is a no-op');
    assert.deepStrictEqual(loadNodes(CANVAS), [A, B, C]);
    const written = yaml.load(fs.readFileSync(canvasFile, 'utf8'));
    assert.deepStrictEqual(written.future, { keep: true }, 'unknown keys survive a node write');
    assert.strictEqual(written.symbols[A].className, 'ns::Cls', 'symbol metadata survives a node write');

    // 12. Edges: from+to identifies the edge; a second add updates instead of duplicating.
    assert.strictEqual(addEdge(CANVAS, { from: A, to: C, label: 'x' }).length, 2);
    const updatedEdges = addEdge(CANVAS, { from: A, to: C, label: 'y', kind: 'confirmed' });
    assert.strictEqual(updatedEdges.length, 2);
    const updated = updatedEdges.find((edge) => edge.from === A && edge.to === C);
    assert.strictEqual(updated.label, 'y');
    assert.strictEqual(updated.kind, 'confirmed');
    assert.deepStrictEqual(loadEdges(CANVAS).map((edge) => `${edge.from}->${edge.to}`), [`${A}->${B}`, `${A}->${C}`]);

    // 13. removeEdge drops exactly that pair.
    const afterRemoveEdge = removeEdge(CANVAS, A, C);
    assert.deepStrictEqual(afterRemoveEdge.map((edge) => `${edge.from}->${edge.to}`), [`${A}->${B}`]);
    assert.deepStrictEqual(removeEdge(CANVAS, 'nope', 'nope'), afterRemoveEdge, 'missing pair is a no-op');

    // 14. removeNode also leaves groups, symbols and edges consistent.
    const afterRemoveNode = removeNode(CANVAS, A);
    assert.deepStrictEqual(afterRemoveNode, [B, C]);
    const afterRemoveDoc = loadCanvasDoc(CANVAS);
    assert.strictEqual(afterRemoveDoc.symbols[A], undefined, 'annotation goes with the anchor');
    assert.deepStrictEqual(afterRemoveDoc.groups[0].members, [B], 'group membership is cleaned');
    assert.strictEqual(afterRemoveDoc.edges.length, 0, 'edges touching the anchor are dropped');

    // 15. Palette: 8 dark-theme colours, stable by seed, explicit colour first.
    assert.strictEqual(GROUP_PALETTE.length, 8);
    assert.strictEqual(paletteColorFor('block-1'), paletteColorFor('block-1'));
    assert.ok(GROUP_PALETTE.includes(paletteColorFor('block-1')));
    assert.strictEqual(paletteColorFor(''), GROUP_PALETTE[0]);
    assert.strictEqual(
        groupColor({ id: 'block-9', title: 'X', level: 1, members: [], color: '#123456' }),
        '#123456',
    );
    assert.strictEqual(
        groupColor({ id: 'block-9', title: 'X', level: 1, members: [] }),
        paletteColorFor('block-9'),
    );

    // 16. Extended annotations: attach-time fields are kept / cleared like the old ones.
    assert.deepStrictEqual(
        sanitizeAnnotation({ label: '  X ', line: 4.7, kind: ' method ', junk: 1 }),
        { label: 'X', line: 4, kind: 'method' },
    );
    assert.strictEqual(sanitizeAnnotation({}), undefined);
    const merged = mergeAnnotation({}, A, { className: 'ns::Cls', line: 8 });
    assert.strictEqual(merged[A].className, 'ns::Cls');
    assert.strictEqual(merged[A].line, 8);
    const mergeCleared = mergeAnnotation(merged, A, { className: null, line: null });
    assert.deepStrictEqual(mergeCleared[A], undefined, 'null clears the attach-time fields');

    // 17. Writing the symbols block keeps the other canvas sections intact.
    saveAnnotations(CANVAS, { [B]: { label: 'Handler', className: 'ns::Cls', line: 3 } });
    const saved = loadCanvasDoc(CANVAS);
    assert.strictEqual(saved.symbols[B].label, 'Handler');
    assert.strictEqual(saved.symbols[B].line, 3);
    assert.deepStrictEqual(saved.nodes, [B, C], 'a symbols write keeps the attached anchors');
    assert.strictEqual(yaml.load(fs.readFileSync(canvasFile, 'utf8')).future.keep, true);

    // 18. updateAnnotation is the UI's one-call patch: it writes the symbols block
    // without touching the other sections (null clears a field).
    updateAnnotation(CANVAS, B, { label: 'FromLens', kind: 'method', line: 12 });
    const patched = loadCanvasDoc(CANVAS).symbols[B];
    assert.strictEqual(patched.label, 'FromLens');
    assert.strictEqual(patched.kind, 'method');
    assert.strictEqual(patched.line, 12);
    assert.deepStrictEqual(loadCanvasDoc(CANVAS).nodes, [B, C]);
    updateAnnotation(CANVAS, B, { label: null });
    assert.strictEqual(loadCanvasDoc(CANVAS).symbols[B].label, undefined);
    assert.strictEqual(yaml.load(fs.readFileSync(canvasFile, 'utf8')).future.keep, true);

    // 19. Handles: the port an edge was dragged from/to travels with it.
    addEdge(CANVAS, { from: A, to: C, kind: 'manual', fromHandle: 'b', toHandle: 't' });
    let ported = loadCanvasDoc(CANVAS).edges.find((item) => item.from === A && item.to === C);
    assert.strictEqual(ported.fromHandle, 'b');
    assert.strictEqual(ported.toHandle, 't');
    assert.strictEqual(ported.kind, 'manual');
    // A bogus handle is dropped instead of being written to the file.
    addEdge(CANVAS, { from: A, to: B, fromHandle: 'x', toHandle: 'q' });
    ported = loadCanvasDoc(CANVAS).edges.find((item) => item.from === A && item.to === B);
    assert.strictEqual(ported.fromHandle, undefined);
    assert.strictEqual(ported.toHandle, undefined);

    // 20. updateEdge patches one edge in place; null clears a field, kind survives.
    updateEdge(CANVAS, A, C, { label: '  先初始化  ', color: '#ff0000', kind: 'confirmed' });
    ported = loadCanvasDoc(CANVAS).edges.find((item) => item.from === A && item.to === C);
    assert.strictEqual(ported.label, '先初始化');
    assert.strictEqual(ported.color, '#ff0000');
    assert.strictEqual(ported.kind, 'confirmed');
    updateEdge(CANVAS, A, C, { label: null, color: null });
    ported = loadCanvasDoc(CANVAS).edges.find((item) => item.from === A && item.to === C);
    assert.strictEqual(ported.label, undefined);
    assert.strictEqual(ported.color, undefined);
    assert.strictEqual(ported.kind, 'confirmed', 'kind survives an unrelated patch');
    updateEdge(CANVAS, B, C, { label: 'nope' }); // missing edge: no-op, no throw
    assert.strictEqual(
        loadCanvasDoc(CANVAS).edges.filter((item) => item.from === B && item.to === C).length,
        0,
    );

    // 21. A group carries a description (trimmed, capped at 500, blank clears it).
    saveGroups(CANVAS, [{ id: 'block-1', title: 'Init', level: 1, members: [A], description: '  负责初始化  ' }]);
    assert.strictEqual(loadCanvasDoc(CANVAS).groups[0].description, '负责初始化');
    saveGroups(CANVAS, updateGroup(loadCanvasDoc(CANVAS).groups, 'block-1', { description: 'x'.repeat(600) }));
    assert.strictEqual(loadCanvasDoc(CANVAS).groups[0].description.length, 500);
    saveGroups(CANVAS, updateGroup(loadCanvasDoc(CANVAS).groups, 'block-1', { description: '   ' }));
    assert.strictEqual(loadCanvasDoc(CANVAS).groups[0].description, undefined);

    // 22. moveNodeToGroup moves a symbol between blocks (null = out of every block)
    // and drops the block the move left empty.
    saveGroups(CANVAS, [
        { id: 'block-1', title: 'Init', level: 1, members: [A] },
        { id: 'block-2', title: 'Run', level: 1, members: [B] },
    ]);
    const moved = moveNodeToGroup(CANVAS, A, 'block-2').groups;
    assert.deepStrictEqual(moved.find((group) => group.id === 'block-2').members.sort(), [A, B].sort());
    assert.strictEqual(moved.find((group) => group.id === 'block-1'), undefined, 'empty block is dropped');
    moveNodeToGroup(CANVAS, B, null);
    assert.deepStrictEqual(loadCanvasDoc(CANVAS).groups.map((group) => group.members), [[A]]);

    console.log('groups: ok');
} finally {
    fs.rmSync(TMP, { recursive: true, force: true });
}
