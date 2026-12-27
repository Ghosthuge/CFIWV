// test/core/canvas-c2.test.js
// C2 (P1-C wrap-up) acceptance, pure/host side:
//   1. hard detour cap on around routes (no 6000px lap around the whole picture);
//   2. the L2 compact view is persisted in `.cfiwv/local/view.json` and survives a reopen;
//   3. a folded L2 partition keeps its title panel (the double-click target) instead of
//      disappearing with its cards. The real double click is covered by interaction-smoke.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installVscodeStub, vscodeStub } = require('../lib/vscode-stub');

const REPO = path.resolve(__dirname, '..', '..');
const canvasDir = path.join(REPO, 'media', 'canvas');
const { bandRectsOf, freeCorridors, routeAround } = require(path.join(canvasDir, 'routing.js'));
const { handlePoint } = require(path.join(canvasDir, 'edgeGeometry.js'));
const { pathPointsForEdge } = require(path.join(canvasDir, 'labelLayout.js'));
const {
    DETOUR_CAP_RATIO,
    DETOUR_CAP_SLACK,
    NODE_H,
    NODE_W,
    buildFlowEdges,
    buildFlowNodes,
    chooseAroundCandidates,
    clusterAreaNodes,
    fullLayout,
    isDetourLap,
} = require(path.join(canvasDir, 'model.js'));
const { VIEW_SCHEMA, compactViewFor, loadView, saveView } = require('../../src/core/view.ts');

const fixture = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'canvas-layout-baseline.json'), 'utf8'));

function lengthOf(points) {
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
        total += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
    }
    return total;
}

function directOf(edge, positions) {
    const from = positions.get(edge.source);
    const to = positions.get(edge.target);
    const source = handlePoint(from, edge.sourceHandle);
    const target = handlePoint(to, edge.targetHandle);
    return Math.abs(source.x - target.x) + Math.abs(source.y - target.y);
}

function diagonalOf(bands) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const band of bands) {
        minX = Math.min(minX, band.minX);
        minY = Math.min(minY, band.minY);
        maxX = Math.max(maxX, band.maxX);
        maxY = Math.max(maxY, band.maxY);
    }
    return Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY) : Infinity;
}

// ---- 1. the cap rule itself -------------------------------------------------------------
assert.strictEqual(DETOUR_CAP_RATIO, 2.5, 'the documented ratio cap is 2.5x the straight port distance');
assert.strictEqual(DETOUR_CAP_SLACK, 400, 'the documented absolute slack is 400px');
assert.strictEqual(isDetourLap(2000, 500, 1000), true, 'a long route around the whole picture is a lap');
assert.strictEqual(isDetourLap(1500, 500, 500), false, 'inside the straight-line ratio cap: a normal band dodge');
assert.strictEqual(isDetourLap(2000, 500, 5000), false, 'below the canvas diagonal: a local U-turn is allowed');
assert.strictEqual(isDetourLap(500, 500, 100), false, 'a short route is never a lap');
console.log('ok - C2 detour cap: one rule, both bounds');

// ---- 2. the committed frames contain no lap around the whole picture --------------------
// The reference frame used to draw 6068px for a 1081px pair (a U-turn around the picture
// edge). The cap must keep every around route out of that class on BOTH measured frames.
{
    let checked = 0;
    let flagged = null;
    for (const entry of fixture.levels) {
        const model = { level: entry.level, nodes: entry.nodes, edges: entry.edges };
        const frames = [
            ['auto', fullLayout(model)],
            [
                'reference',
                new Map(Object.entries(entry.positions).map(([sym, point]) => [sym, { x: point[0], y: point[1] }])),
            ],
        ];
        for (const [frameName, positions] of frames) {
            const bands = bandRectsOf(model.nodes, positions);
            const diagonal = diagonalOf(bands);
            const flowEdges = buildFlowEdges(model, positions, []);
            for (const edge of flowEdges) {
                if (!edge.data || !edge.data.route || edge.data.route.kind !== 'around') {
                    continue;
                }
                checked += 1;
                const length = lengthOf(pathPointsForEdge(edge, { positions, bands }));
                const direct = directOf(edge, positions);
                assert.ok(
                    !isDetourLap(length, direct, diagonal),
                    `L${entry.level} ${frameName}: ${edge.id} is a ${length.toFixed(0)}px lap (direct ${direct.toFixed(0)}, diagonal ${diagonal.toFixed(0)})`,
                );
                if (edge.id === 'edge:method:src/canvasPanel.ts:CanvasPanel::attachFocus->function:src/core/groups.ts:updateAnnotation') {
                    flagged = { length, direct, frameName };
                }
            }
        }
    }
    assert.ok(checked > 20, `the cap is checked against the real around routes (got ${checked})`);
    assert.ok(flagged, 'the edge that used to take the 6068px lap is still routed');
    assert.ok(flagged.length < 5600, `the flagged reference-frame lap shrank (${flagged.length.toFixed(0)}px, was 6068px)`);
    console.log(`ok - C2 detour cap: ${checked} around routes, none is a picture lap (flagged edge now ${flagged.length.toFixed(0)}px)`);
}

// ---- 3. when EVERY shape is a lap, the least absurd one is drawn (not nothing) ----------
// The reference-frame pathology in miniature: one band spans above and below both cards, so
// the only free corridors are its outer ring and every band-free shape is a picture lap.
{
    const nodes = [
        { sym: 'blob:a', label: 'a', kind: 'function', band: { id: 'gb', title: 'GB' } },
        { sym: 'blob:z', label: 'z', kind: 'function', band: { id: 'gb', title: 'GB' } },
        { sym: 's', label: 's', kind: 'function', band: { id: 'ga', title: 'GA' } },
        { sym: 't', label: 't', kind: 'function', band: { id: 'gt', title: 'GT' } },
    ];
    const positions = new Map([
        ['blob:a', { x: 150, y: -2000 }],
        ['blob:z', { x: 150, y: 2000 }],
        ['s', { x: 0, y: 0 }],
        ['t', { x: 0, y: 60 }],
    ]);
    const model = { level: 0, nodes, edges: [{ id: 'detour', from: 's', to: 't', kind: 'manual' }] };
    const bands = bandRectsOf(nodes, positions);
    const diagonal = diagonalOf(bands);
    const corridors = freeCorridors(bands);
    const cardRects = nodes.map((node) => ({ sym: node.sym, ...positions.get(node.sym), width: NODE_W, height: NODE_H }));
    const candidates = chooseAroundCandidates({
        from: 's',
        to: 't',
        fromPos: positions.get('s'),
        toPos: positions.get('t'),
        corridors,
        cardRects,
    });
    assert.ok(candidates.length > 0, 'the scenario has around shapes');
    const ratios = candidates.map((candidate) => {
        const source = handlePoint(positions.get('s'), candidate.fromSide);
        const target = handlePoint(positions.get('t'), candidate.toSide);
        const points = routeAround({
            source,
            target,
            h1: candidate.h1.value,
            h2: candidate.h2.value,
            xv: candidate.xv.value,
        });
        const direct = Math.abs(source.x - target.x) + Math.abs(source.y - target.y);
        const length = lengthOf(points);
        assert.strictEqual(isDetourLap(length, direct, diagonal), true, 'every shape in this layout is a lap');
        return length / Math.max(1, direct);
    });
    const edges = buildFlowEdges(model, positions, []);
    assert.strictEqual(edges.length, 1, 'the edge is still drawn');
    const edge = edges[0];
    assert.strictEqual(edge.data && edge.data.route && edge.data.route.kind, 'around', 'the all-lap edge still goes around');
    const length = lengthOf(pathPointsForEdge(edge, { positions, bands }));
    const direct = directOf(edge, positions);
    const chosenRatio = length / Math.max(1, direct);
    assert.strictEqual(isDetourLap(length, direct, diagonal), true, 'no non-lap shape exists, so the fallback draws a lap');
    // The fallback is "smallest length/direct ratio": the drawn shape may not be worse than
    // the cheapest corridor-centre candidate the generator offers.
    assert.ok(
        chosenRatio <= Math.min(...ratios) + 1e-9,
        `the least absurd shape wins (chosen ratio ${chosenRatio.toFixed(3)}, best candidate ${Math.min(...ratios).toFixed(3)})`,
    );
    console.log(`ok - C2 detour cap: all-lap fallback draws the least absurd shape (ratio ${chosenRatio.toFixed(1)})`);
}

// ---- 4. a folded partition keeps the panel the double click needs -----------------------
{
    const l2 = fixture.levels.find((entry) => entry.level === 2);
    const model = { level: 2, nodes: l2.nodes, edges: l2.edges };
    const positions = fullLayout(model);
    const open = clusterAreaNodes(buildFlowNodes(model, positions, new Set(), []));
    assert.deepStrictEqual(open.map((area) => area.data.band.id), ['layer:host', 'layer:feature', 'layer:support']);
    for (const area of open) {
        assert.strictEqual(area.data.folded, false, `${area.data.band.id} starts expanded`);
        assert.ok(area.data.band.title, 'each panel carries its title');
        assert.strictEqual(area.type, 'cfBandArea');
    }
    const folded = buildFlowNodes(model, positions, new Set(), ['layer:feature']);
    const stub = folded.find((node) => node.id === 'band:layer:feature');
    assert.ok(stub, 'the folded partition is drawn as one stub card');
    const areas = clusterAreaNodes(folded);
    assert.strictEqual(areas.length, 3, 'the folded partition keeps its title panel');
    const feature = areas.find((area) => area.data.band.id === 'layer:feature');
    assert.strictEqual(feature.data.folded, true);
    assert.strictEqual(feature.data.count, 3, 'the folded panel keeps the module count');
    assert.strictEqual(feature.data.band.title, '功能层');
    assert.ok(feature.position.y < stub.position.y, 'the title strip sits above the stub card, so it stays clickable');
    const host = areas.find((area) => area.data.band.id === 'layer:host');
    assert.strictEqual(host.data.folded, false, 'the other partitions stay expanded');
    console.log('ok - C2 folded partition keeps its title panel (double-click target)');
}

// ---- 5. L2 compact view persistence: view.json + host message + reopen ------------------
{
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-c2-'));
    fs.mkdirSync(path.join(tmp, '.cfiwv', 'local'), { recursive: true });
    const viewFile = path.join(tmp, '.cfiwv', 'local', 'view.json');

    // Old files (no `compact`) keep working and keep the compact default.
    fs.writeFileSync(viewFile, JSON.stringify({ schema: VIEW_SCHEMA, visible: { '2': ['layer:host'] } }), 'utf8');
    const legacy = loadView(tmp);
    assert.strictEqual(legacy.schema, VIEW_SCHEMA, 'old view.json keeps the cfiwv-view/1 schema');
    assert.strictEqual(legacy.compact, undefined, 'a legacy file has no compact entry');
    assert.strictEqual(compactViewFor(legacy, 2), true, 'a legacy file defaults to the compact L2 view');
    assert.deepStrictEqual(legacy.visible['2'], ['layer:host'], 'the old fold state is not lost');

    // Round-trip: expanded stays expanded, and a level that was never toggled stays compact.
    saveView(tmp, { ...legacy, compact: { '2': false } });
    const saved = JSON.parse(fs.readFileSync(viewFile, 'utf8'));
    assert.strictEqual(saved.schema, VIEW_SCHEMA, 'saving compact keeps the schema');
    assert.deepStrictEqual(saved.compact, { '2': false });
    const reopened = loadView(tmp);
    assert.strictEqual(compactViewFor(reopened, 2), false, 'an expanded L2 view survives a reopen');
    assert.strictEqual(compactViewFor(reopened, 1), true, 'an untouched level still defaults to compact');
    // Switching back is an explicit true, and non-boolean junk is ignored rather than guessed.
    saveView(tmp, { ...reopened, compact: { '2': true } });
    assert.strictEqual(compactViewFor(loadView(tmp), 2), true, 'compact round-trips back');
    fs.writeFileSync(viewFile, JSON.stringify({ schema: VIEW_SCHEMA, visible: {}, compact: { '2': 'yes' } }), 'utf8');
    assert.strictEqual(compactViewFor(loadView(tmp), 2), true, 'a non-boolean compact entry cannot expand the view');

    // Host side: model.viewCompact mirrors view.json and the webview message persists it.
    installVscodeStub();
    const { CanvasPanel } = require('../../src/canvasPanel.ts');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-c2-panel-'));
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.cfiwv', 'groups.yaml'),
        [
            'schema: cfiwv-groups/1',
            'symbols:',
            '  function:a.cpp:main:',
            '    label: main',
            '    file: a.cpp',
            '    line: 1',
            '    kind: function',
            'nodes:',
            '  - function:a.cpp:main',
            'groups:',
            '  - id: g-entry',
            '    title: 入口',
            '    level: 1',
            '    members:',
            '      - function:a.cpp:main',
            '',
        ].join('\n'),
        'utf8',
    );
    const context = { extensionUri: vscodeStub.Uri.file(path.join(root, 'ext')), subscriptions: [] };
    const panel = new CanvasPanel(context);
    vscodeStub.workspace.workspaceFolders = [{ uri: vscodeStub.Uri.file(root), name: 'w', index: 0 }];
    const last = (type) => {
        const entry = vscodeStub.__panels[0];
        for (let i = entry.messages.length - 1; i >= 0; i -= 1) {
            if (entry.messages[i].type === type) return entry.messages[i];
        }
        return undefined;
    };
    panel.show();
    assert.strictEqual(last('canvas').model.viewCompact, true, 'a fresh panel opens compact');
    assert.ok(!fs.existsSync(path.join(root, '.cfiwv', 'local', 'view.json')), 'opening alone writes no view.json');
    panel.onMessage({ type: 'setCompactView', compact: false });
    assert.strictEqual(last('canvas').model.viewCompact, false, 'the message is reflected in the next model');
    const hostViewFile = path.join(root, '.cfiwv', 'local', 'view.json');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(hostViewFile, 'utf8')).compact, { '0': false }, 'the host persists the choice');
    panel.reload();
    assert.strictEqual(last('canvas').model.viewCompact, false, 'a reopen (reload) keeps the expanded view');
    panel.onMessage({ type: 'setLevel', level: 2 });
    assert.strictEqual(last('canvas').model.viewCompact, true, 'L2 is untouched, so it keeps the compact default');
    panel.onMessage({ type: 'setCompactView', compact: false });
    assert.strictEqual(last('canvas').model.viewCompact, false, 'L2 expanded is reflected too');
    panel.reload();
    assert.strictEqual(last('canvas').model.viewCompact, false, 'L2 expanded survives a reopen');
    panel.onMessage({ type: 'setLevel', level: 0, parentGroupId: 'g-entry' });
    panel.onMessage({ type: 'leaveGroup' });
    assert.strictEqual(last('canvas').model.level, 1, 'a restored subgraph with no history exits to its parent');
    assert.strictEqual(last('canvas').model.parentGroupId, undefined);
    console.log('ok - C2 L2 compact view round-trips through view.json and the host model');
}
