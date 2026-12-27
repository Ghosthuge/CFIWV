// test/core/bands.test.js
// Data-driven L2 bands (`bands:` + `band:`) end to end, without a webview or checker:
// parse/save, validation codes, the canvas model, the packed layout/fold ids, and the
// `framework` view lanes. The legacy (no `bands:`) path is checked to stay untouched.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-bands-'));
fs.mkdirSync(path.join(TMP, '.cfiwv'), { recursive: true });

const {
    loadCanvasDoc,
    saveGroups,
    createGroup,
    sortBands,
    validateBands,
    declaredBands,
    groupBandId,
    isCustomBands,
} = require('../../src/core/groups.ts');
const { bandIdOf, bandIdsOf, buildCanvasModel } = require('../../src/core/canvasModel.ts');
const { doctorMap } = require('../../src/core/mapDoctor.ts');
const canvasDir = path.join(REPO, 'media', 'canvas');
const { bandInfoOf, clusterIdOf, clusterLayout } = require(path.join(canvasDir, 'cluster.js'));
const { buildFlowNodes, clusterAreaNodes, fullLayout, panelBandsOf } = require(path.join(canvasDir, 'model.js'));
const { bandRectsOf } = require(path.join(canvasDir, 'routing.js'));
const { projectStep } = require('../../src/core/viewProject.ts');
const { hiddenBandsFor, VIEW_SCHEMA } = require('../../src/core/view.ts');

const MODULES = ['mod-access', 'mod-domain', 'mod-base'];
const SYMS = [
    'function:src/access.ts:handle',
    'function:src/domain.ts:run',
    'function:src/base.ts:boot',
];
const BLOCKS = ['g-access', 'g-domain', 'g-base'];

function groups(bandField) {
    return [
        ...BLOCKS.map((id, index) => ({
            id,
            title: `构件${index + 1}`,
            level: 1,
            members: [SYMS[index]],
            description: `构件${index + 1}的职责`,
        })),
        ...MODULES.map((id, index) => ({
            id,
            title: `模块${index + 1}`,
            level: 2,
            ...(bandField(index)),
            members: [`group:${BLOCKS[index]}`],
            description: `模块${index + 1}的职责`,
        })),
    ];
}

/** The band field for a custom map: mod-access=access, mod-domain=domain, mod-base=base. */
const CUSTOM_BANDS = [
    { id: 'domain', title: '领域引擎', order: 20 },
    { id: 'access', title: '接入与协议', order: 10 },
    { id: 'base', title: '运行基座', order: 30 },
];
const customGroupBand = (index) => ({ band: ['access', 'domain', 'base'][index] });
const legacyGroupLayer = (index) => ({ layer: ['host', 'feature', 'support'][index] });

function modelOf(extra = {}) {
    return buildCanvasModel({
        groups: extra.groups || groups(extra.custom === false ? legacyGroupLayer : customGroupBand),
        nodes: SYMS,
        edges: extra.edges || [],
        symbols: Object.fromEntries(SYMS.map((sym) => [sym, { file: 'src/x.ts', note: '负责一件事；失败返回空' }])),
        layout: {},
        level: 2,
        ...(extra.bands === undefined ? (extra.custom === false ? {} : { bands: CUSTOM_BANDS }) : { bands: extra.bands }),
    });
}

const bySym = (model, sym) => model.nodes.find((node) => node.sym === sym);

// ---- 1. sortBands: order ascending, then declaration order -------------------------
{
    const shuffled = [
        { id: 'c', title: 'C', order: 30 },
        { id: 'a', title: 'A', order: 10, color: '#123456' },
        { id: 'free-1', title: 'F1' },
        { id: 'b', title: 'B', order: 20 },
        { id: 'free-2', title: 'F2' },
    ];
    assert.deepStrictEqual(sortBands(shuffled).map((band) => band.id), ['a', 'b', 'c', 'free-1', 'free-2']);
    assert.deepStrictEqual(
        sortBands([{ id: 'x', title: 'X', order: Number.NaN }, { id: 'y', title: 'Y' }]).map((band) => band.id),
        ['x', 'y'],
        'an invalid order is treated as missing and keeps declaration order',
    );
    assert.deepStrictEqual(declaredBands({ bands: [{ id: 'only', title: 'Only', order: 5 }] }).map((band) => band.id), ['only']);
    assert.strictEqual(declaredBands({}), undefined, 'no bands: is a legacy map');
    assert.strictEqual(isCustomBands({ bands: [] }), true, 'an explicitly empty list counts as declared');
    console.log('ok - sortBands puts ordered bands first and keeps declaration order for the rest');
}

// ---- 2. parse + save: bands and module band survive a write ------------------------
{
    const yaml = [
        'schema: cfiwv-groups/1',
        'summary: 自定义带测试',
        'bands:',
        '  - id: access',
        '    title: 接入与协议',
        '    order: 10',
        '  - id: domain',
        '    title: 领域引擎',
        '    order: 20',
        '  - id: base',
        '    order: 30',
        '    color: "#9aa7b8"',
        'nodes:',
        ...SYMS.map((sym) => `  - ${sym}`),
        'groups:',
        ...groups(customGroupBand).flatMap((group) => [
            `  - id: ${group.id}`,
            `    title: ${group.title}`,
            `    level: ${group.level}`,
            ...(group.band ? [`    band: ${group.band}`] : []),
            ...(group.description ? [`    description: ${group.description}`] : []),
            '    members:',
            ...group.members.map((member) => `      - ${member}`),
        ]),
        '',
    ].join('\n');
    fs.writeFileSync(path.join(TMP, '.cfiwv', 'groups.yaml'), yaml, 'utf8');
    let doc = loadCanvasDoc(TMP);
    assert.strictEqual(doc.bands.length, 3);
    assert.strictEqual(doc.bands[2].title, 'base', 'missing title falls back to the id');
    assert.strictEqual(doc.bands[2].color, '#9aa7b8');
    assert.strictEqual(doc.groups.find((group) => group.id === 'mod-domain').band, 'domain');
    assert.strictEqual(groupBandId(doc.groups.find((group) => group.id === 'mod-domain')), 'domain');

    // A writer (canvas save, group edit) must not drop the bands or the module band.
    const created = createGroup(doc.groups, { members: ['group:g-access'], title: '新模块' });
    assert.ok(created.group, created.reason);
    saveGroups(TMP, created.groups);
    doc = loadCanvasDoc(TMP);
    assert.deepStrictEqual(doc.bands.map((band) => band.id), ['access', 'domain', 'base']);
    assert.strictEqual(doc.groups.find((group) => group.id === 'mod-domain').band, 'domain');
    console.log('ok - bands and module band survive load -> save -> load');
}

// ---- 3. validation: BAND-* codes (fail closed) ------------------------------------
{
    const valid = validateBands({ bands: CUSTOM_BANDS, groups: groups(customGroupBand) });
    assert.deepStrictEqual(valid, []);

    const dup = validateBands({
        bands: [{ id: 'a', title: 'A' }, { id: 'a', title: 'A2', order: 5 }],
        groups: groups(() => ({ band: 'a' })),
    });
    assert.ok(dup.some((issue) => issue.code === 'BAND-DUP'), JSON.stringify(dup));

    const unknown = validateBands({ bands: CUSTOM_BANDS, groups: groups(() => ({ band: 'nope' })) });
    assert.ok(unknown.some((issue) => issue.code === 'BAND-UNKNOWN'), JSON.stringify(unknown));

    const missing = validateBands({ bands: CUSTOM_BANDS, groups: groups(() => ({})) });
    assert.ok(missing.filter((issue) => issue.code === 'BAND-MISSING').length === MODULES.length, JSON.stringify(missing));

    const conflict = validateBands({
        bands: CUSTOM_BANDS,
        groups: groups((index) => ({ band: 'access', layer: 'domain' })),
    });
    assert.ok(conflict.some((issue) => issue.code === 'BAND-CONFLICT'), JSON.stringify(conflict));

    const badOrder = validateBands({ bands: [{ id: 'a', title: 'A', order: Number.NaN }], groups: groups(() => ({ band: 'a' })) });
    assert.ok(badOrder.some((issue) => issue.code === 'BAND-ORDER'), JSON.stringify(badOrder));

    const empty = validateBands({ bands: [], groups: groups(() => ({ band: 'a' })) });
    assert.ok(empty.some((issue) => issue.code === 'BAND-EMPTY'), JSON.stringify(empty));

    const noDecl = validateBands({ groups: groups(() => ({ band: 'access' })) });
    assert.strictEqual(noDecl.length, MODULES.length, JSON.stringify(noDecl));
    assert.ok(noDecl.every((issue) => issue.code === 'BAND-NO-DECL'), JSON.stringify(noDecl));

    const level1 = validateBands({
        bands: CUSTOM_BANDS,
        groups: [...groups(customGroupBand), { id: 'g-extra', title: '构件', level: 1, members: [], band: 'access' }],
    });
    assert.ok(level1.some((issue) => issue.code === 'BAND-LEVEL'), JSON.stringify(level1));

    // Same rule on a legacy map: a stray `band:` on an L1 block is not silently ignored.
    const legacyLevel1 = validateBands({
        groups: [...groups(() => ({})), { id: 'g-extra', title: '构件', level: 1, members: [], band: 'access' }],
    });
    assert.ok(legacyLevel1.some((issue) => issue.code === 'BAND-LEVEL'), JSON.stringify(legacyLevel1));
    console.log('ok - validateBands reports BAND-DUP/UNKNOWN/MISSING/CONFLICT/ORDER/EMPTY/NO-DECL/LEVEL');
}

// ---- 4. custom model: sorted bands, node band, palette colours --------------------
{
    const model = modelOf();
    assert.deepStrictEqual(model.bands.map((band) => band.id), ['access', 'domain', 'base']);
    assert.deepStrictEqual(model.bands.map((band) => band.title), ['接入与协议', '领域引擎', '运行基座']);
    assert.deepStrictEqual(model.bands.map((band) => band.order), [10, 20, 30]);
    assert.ok(model.bands.every((band) => /^#[0-9a-f]{6}$/.test(band.color)), JSON.stringify(model.bands));

    // Colours follow DECLARATION order, not the sorted order: changing `order` must not
    // silently repaint a band, while `color:` always wins.
    const accessFirst = modelOf({ bands: [{ id: 'access', title: '接入' }, { id: 'domain', title: '领域', order: 10 }] });
    const accessLast = modelOf({ bands: [{ id: 'domain', title: '领域', order: 10 }, { id: 'access', title: '接入' }] });
    const colorOf = (entry, id) => entry.bands.find((band) => band.id === id).color;
    assert.notStrictEqual(colorOf(accessFirst, 'access'), colorOf(accessLast, 'access'), 'declaration order decides the palette slot');
    assert.strictEqual(colorOf(accessFirst, 'access'), colorOf(accessLast, 'domain'), 'slot 0 keeps the same colour');
    assert.strictEqual(colorOf(accessFirst, 'domain'), colorOf(accessLast, 'access'), 'slot 1 keeps the same colour');
    const authored = modelOf({ bands: [{ id: 'access', title: '接入', color: '#123456' }, ...CUSTOM_BANDS.filter((band) => band.id !== 'access')] });
    assert.strictEqual(colorOf(authored, 'access'), '#123456', 'authored colour wins over the palette');

    for (const [sym, bandId] of [['group:mod-access', 'access'], ['group:mod-domain', 'domain'], ['group:mod-base', 'base']]) {
        const node = bySym(model, sym);
        assert.strictEqual(node.band.id, bandId, `${sym} carries its authored band`);
        assert.strictEqual(node.band.title, model.bands.find((band) => band.id === bandId).title);
        assert.strictEqual(bandIdOf(node), bandId);
        assert.strictEqual(node.layer, undefined, 'custom maps do not pretend the band is a legacy layer');
        assert.strictEqual(node.color, model.bands.find((band) => band.id === bandId).color, 'card colour follows the band palette');
    }
    console.log('ok - custom model exposes sorted bands and attaches band id/title/colour to L2 nodes');
}

// ---- 5. legacy model is untouched (same fields, no model.bands) -------------------
{
    const model = modelOf({ custom: false });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(model, 'bands'), false, 'legacy model gains no bands key');
    for (const [sym, layer] of [['group:mod-access', 'host'], ['group:mod-domain', 'feature'], ['group:mod-base', 'support']]) {
        const node = bySym(model, sym);
        assert.strictEqual(node.layer, layer);
        assert.strictEqual(node.band, undefined, 'legacy L2 node keeps only layer (P1-C MF1 contract)');
        assert.strictEqual(bandIdOf(node), `layer:${layer}`);
    }
    console.log('ok - legacy model output is unchanged (no bands list, nodes keep layer)');
}

// ---- 6. webview: band order drives the stacked L2 layout --------------------------
{
    const model = modelOf({ edges: [{ from: SYMS[2], to: SYMS[0] }] });
    const layout = fullLayout(model);
    const positions = new Map();
    for (const [sym, point] of layout) positions.set(sym, point);
    const rects = new Map(bandRectsOf(model.nodes, positions).map((rect) => [rect.id, rect]));
    assert.deepStrictEqual([...rects.keys()], model.bands.map((band) => band.id), 'view order = authored band order');
    for (let index = 1; index < model.bands.length; index += 1) {
        assert.ok(
            rects.get(model.bands[index].id).minY > rects.get(model.bands[index - 1].id).maxY,
            'custom bands stack top-down in display order',
        );
    }
    assert.deepStrictEqual(
        clusterLayout(model.nodes, model.edges, { stacked: true, bands: model.bands }).clusters.map((cluster) => cluster.id),
        model.bands.map((band) => band.id),
        'cluster order comes from model.bands, not edge topology',
    );
    console.log('ok - custom bands stack in authored order at L2');
}

// ---- 7. webview: folding uses `band:<id>` and keeps the band title/colour --------
{
    const model = modelOf();
    const positions = fullLayout(model);
    const folded = buildFlowNodes(model, positions, new Set(), ['domain']);
    const stub = folded.find((node) => node.id === 'band:domain');
    assert.ok(stub, 'folding domain draws a band:domain stub');
    assert.strictEqual(stub.data.node.label, '领域引擎');
    assert.strictEqual(stub.data.node.band.title, '领域引擎');
    assert.strictEqual(bandInfoOf(stub.data.node).title, '领域引擎');
    assert.strictEqual(clusterIdOf(bySym(model, 'group:mod-domain')), 'domain');

    const areas = clusterAreaNodes(folded, model.bands);
    const area = areas.find((node) => node.id === 'bandarea:domain');
    assert.ok(area, 'folded band keeps its panel');
    assert.deepStrictEqual(area.data.band, {
        id: 'domain',
        title: '领域引擎',
        color: model.bands.find((band) => band.id === 'domain').color,
    });
    assert.ok(areas.every((node) => node.data.band.title && node.data.band.id), 'every panel has id + title');
    console.log('ok - fold id is band:<id> and the panel title/colour come from bands');
}

// ---- 8. framework view lanes: titles/order from bands ----------------------------
{
    const model = modelOf();
    const step = {
        index: 0,
        sceneId: 's',
        frameId: 'f',
        frameTitle: '框架',
        level: 2,
        kind: 'flow',
        title: '框架图',
        syms: ['group:mod-base', 'group:mod-access'],
        flow: [['group:mod-base', 'group:mod-access']],
        intervalMs: 0,
    };
    const spec = projectStep(model, step, 'swimlane');
    assert.deepStrictEqual(spec.lanes.map((lane) => lane.id), ['band:access', 'band:base'], 'lanes follow band order');
    assert.deepStrictEqual(spec.lanes.map((lane) => lane.title), ['接入与协议', '运行基座']);
    assert.strictEqual(spec.nodes.find((node) => node.sym === 'group:mod-access').lane, 'band:access');

    const legacy = modelOf({ custom: false });
    const legacySpec = projectStep(legacy, { ...step, syms: ['group:mod-domain', 'group:mod-access'], flow: [] }, 'swimlane');
    assert.deepStrictEqual(legacySpec.lanes.map((lane) => lane.title), ['宿主层', '功能层'], 'legacy titles unchanged');
    console.log('ok - framework/swimlane lanes take titles and order from the authored bands');
}

// ---- 9. map doctor reports the band contract too ---------------------------------
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-bands-doctor-'));
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.cfiwv', 'groups.yaml'),
        [
            'schema: cfiwv-groups/1',
            'bands:',
            '  - id: access',
            '    title: 接入',
            'groups:',
            '  - id: mod-x',
            '    title: 模块',
            '    level: 2',
            '    description: 职责',
            '',
        ].join('\n'),
        'utf8',
    );
    const report = doctorMap(root);
    assert.ok(report.issues.some((issue) => issue.code === 'BAND-MISSING'), JSON.stringify(report.issues));
    fs.rmSync(root, { recursive: true, force: true });
    console.log('ok - map doctor surfaces BAND-* codes');
}

// ---- 10. MF1: custom bands never leak into L0/L1 models or panels -----------------
{
    const symbols = Object.fromEntries(SYMS.map((sym) => [sym, { label: sym.split(':').pop() }]));
    const levelModel = (level, bands = CUSTOM_BANDS) => buildCanvasModel({
        groups: groups(customGroupBand),
        nodes: SYMS,
        edges: [],
        symbols,
        layout: {},
        level,
        bands,
    });

    // L0: functions group by their L1 block; the custom L2 band list must not be seeded.
    const l0 = levelModel(0);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(l0, 'bands'), false, 'L0 model carries no model.bands');
    assert.deepStrictEqual(bandIdsOf(l0), BLOCKS, 'L0 folds only its block bands');
    const l0Panel = panelBandsOf(l0);
    assert.deepStrictEqual(l0Panel.map((band) => band.id), BLOCKS);
    assert.deepStrictEqual(l0Panel.map((band) => band.title), ['构件1', '构件2', '构件3']);
    assert.ok(!l0Panel.some((band) => ['接入与协议', '领域引擎', '运行基座'].includes(band.title)), 'no ghost custom bands at L0');
    assert.ok(l0Panel.every((band) => band.count === 1));

    // L1: components group by their L2 module; again no custom band list.
    const l1 = levelModel(1);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(l1, 'bands'), false, 'L1 model carries no model.bands');
    assert.deepStrictEqual(bandIdsOf(l1), MODULES, 'L1 folds only its module bands');
    const l1Panel = panelBandsOf(l1);
    assert.deepStrictEqual(l1Panel.map((band) => band.id), MODULES);
    assert.deepStrictEqual(l1Panel.map((band) => band.title), ['模块1', '模块2', '模块3']);
    assert.ok(l1Panel.every((band) => band.count === 1), 'one component per module panel');
    console.log('ok - MF1: model.bands and the Content panel stay L2-only (no ghost bands at L0/L1)');
}

// ---- 11. MF1 collision: a band id equal to a block/module id cannot repaint it ----
{
    const symbols = Object.fromEntries(SYMS.map((sym) => [sym, { label: sym.split(':').pop() }]));
    const l1 = buildCanvasModel({
        groups: groups(customGroupBand),
        nodes: SYMS,
        edges: [],
        symbols,
        layout: {},
        level: 1,
        bands: [{ id: 'mod-base', title: '撞名带', order: 10, color: '#ff0000' }],
    });
    const panel = panelBandsOf(l1);
    const collided = panel.find((band) => band.id === 'mod-base');
    assert.ok(collided, 'the module band still exists at L1');
    assert.strictEqual(collided.title, '模块3', 'module title wins, not the colliding band title');
    assert.strictEqual(collided.color, undefined, 'module panel keeps its own colour');

    const positions = fullLayout(l1);
    const areas = clusterAreaNodes(buildFlowNodes(l1, positions, new Set(), []), l1.bands);
    const area = areas.find((node) => node.id === 'bandarea:mod-base');
    assert.ok(area);
    assert.strictEqual(area.data.band.title, '模块3');
    assert.strictEqual(area.data.band.color, undefined);
    console.log('ok - MF1: a colliding custom band id no longer overwrites the L1 module panel');
}

// ---- 12. empty authored band stays foldable (view.json round-trip) ----------------
{
    const bands = [...CUSTOM_BANDS, { id: 'telemetry', title: '空带', order: 40 }];
    const model = modelOf({ bands });
    assert.ok(model.bands.some((band) => band.id === 'telemetry'), 'empty band is still sent to the webview');
    assert.deepStrictEqual(bandIdsOf(model), ['access', 'domain', 'base', 'telemetry'], 'fold ids include the empty band');
    // The allow-list the webview sends lists the visible bands; the host must still know the
    // empty band so an unchecked one comes back as hidden instead of bouncing.
    const hidden = hiddenBandsFor({ schema: VIEW_SCHEMA, visible: { 2: ['access', 'domain', 'base'] } }, 2, bandIdsOf(model));
    assert.deepStrictEqual(hidden, ['telemetry']);
    console.log('ok - empty authored band is a fold id (no checkbox rebound)');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('all bands checks passed');
