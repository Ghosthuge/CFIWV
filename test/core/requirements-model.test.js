// test/core/requirements-model.test.js
//
// The "requirements -> architecture" data model:
//   * `requirements:` / `decisions:` load (and survive a save/merge) on the main file only;
//   * `satisfies:` on an L2 module is parsed;
//   * the shape/coverage rules (`REQ-*`, `ADR-*`, `MODULE-NO-DRIVER`) fire where they should;
//   * `buildMapSnapshot` exports the whole authored model read-only;
//   * `arch doc` renders the requirement -> module coverage matrix (missing coverage marked)
//     without touching the existing generated files.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const { loadMapDoc, loadCanvasDoc, updateCanvasDoc } = require('../../src/core/groups.ts');
const {
    REQUIREMENT_RULES,
    decisionShapeIssues,
    requirementCoverage,
    requirementShapeIssues,
    requirementTraceIssues,
} = require('../../src/core/requirements.ts');
const { buildMapSnapshot, MapSnapshotError, MAP_SNAPSHOT_SCHEMA } = require('../../src/core/mapSnapshot.ts');
const { buildArchDoc, isArchDocGenerated, writeArchDoc } = require('../../src/core/archDoc.ts');
const { validateAgainstSchema, validateMapFiles } = require('../../src/core/schemaCheck.ts');
const { GROUPS_FILE_SCHEMA } = require('../../src/core/schemas.ts');

const tempRoots = [];

function makeWorkspace(files, label = 'req') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `cfiwv-${label}-`));
    tempRoots.push(root);
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, 'utf8');
    }
    return root;
}

function cleanup() {
    for (const root of tempRoots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

const MAIN_YAML = `schema: cfiwv-groups/1
summary: 需求到架构的测试地图
mode: design
profile: plugin
bands:
  - id: core
    title: 核心
requirements:
  - id: REQ-001
    text: 用户能保存地图
    type: functional
    priority: must
    acceptance: 保存后重开地图一致
    status: accepted
  - id: REQ-002
    text: 地图打开在 1s 内
    type: quality
    priority: should
    acceptance: p95 < 1000ms
  - id: REQ-003
    text: 必须离线可用
    type: constraint
    priority: could
  - id: REQ-001
    text: 重复的 id 会被 loader 丢掉
    type: functional
    priority: must
  - id: bad id
    text: 形状坏
    type: weird
    priority: nope
decisions:
  - id: ADR-001
    title: 用 YAML 存地图
    context: 作者要能手改
    decision: 选 YAML
    alternatives: JSON
    consequences: 缩进敏感
    status: accepted
  - id: ADR-002
    title: 先画设计再写代码
    context: 代码未就绪
    decision: "先按 design 模式画，再补代码"
    status: proposed
groups:
  - id: mod-save
    title: 保存
    level: 2
    band: core
    description: 负责保存
    interfaces: save()
    nonGoals: 不管 UI
    satisfies: [REQ-001, REQ-999]
  - id: mod-load
    title: 装载
    level: 2
    band: core
    description: 负责装载
    interfaces: load()
    nonGoals: 不管 UI
    satisfies: [REQ-002]
  - id: block-flow
    title: 流程
    level: 1
    description: 串起保存和装载
    contract: 输入 -> 输出
    members: []
edges:
  - from: group:mod-save
    to: group:mod-load
    rationale: 保存后装载
`;

try {
    // --- 1. load: main-file model + satisfies + lenient parsing ----------------------
    const root = makeWorkspace({ '.cfiwv/groups.yaml': MAIN_YAML });
    const loaded = loadMapDoc(root);
    assert.deepStrictEqual(loaded.errors, [], 'requirements on the main file are legal');
    const doc = loaded.doc;
    assert.strictEqual(doc.requirements.length, 3, 'malformed + duplicate requirement entries are dropped by the loader');
    assert.deepStrictEqual(doc.requirements[0], {
        id: 'REQ-001',
        text: '用户能保存地图',
        type: 'functional',
        priority: 'must',
        acceptance: '保存后重开地图一致',
        status: 'accepted',
    });
    assert.strictEqual(doc.requirements[2].acceptance, undefined, 'absent acceptance stays absent');
    assert.deepStrictEqual(doc.decisions.map((decision) => decision.id), ['ADR-001', 'ADR-002']);
    assert.strictEqual(doc.decisions[0].alternatives, 'JSON');
    assert.strictEqual(doc.decisions[1].status, 'proposed');
    const modSave = doc.groups.find((group) => group.id === 'mod-save');
    assert.deepStrictEqual(modSave.satisfies, ['REQ-001', 'REQ-999']);
    console.log('ok - requirements/decisions/satisfies load from groups.yaml');

    // --- 2. a save keeps the model (updateCanvasDoc only mutates what it is asked to) --
    updateCanvasDoc(root, (current) => {
        const group = current.groups.find((entry) => entry.id === 'mod-load');
        group.description = '负责装载（已更新）';
        return true;
    });
    const reloaded = loadCanvasDoc(root);
    assert.strictEqual(reloaded.requirements.length, 3, 'requirements survive a canvas save');
    assert.strictEqual(reloaded.decisions.length, 2, 'decisions survive a canvas save');
    assert.deepStrictEqual(reloaded.groups.find((group) => group.id === 'mod-save').satisfies, ['REQ-001', 'REQ-999']);
    console.log('ok - a save preserves requirements/decisions/satisfies');

    // --- 3. requirements are main-file only -------------------------------------------
    const fragmentRoot = makeWorkspace({
        '.cfiwv/groups.yaml': 'schema: cfiwv-groups/1\nincludes: [maps/mod.yaml]\n',
        '.cfiwv/maps/mod.yaml': `schema: cfiwv-fragment/1
id: mod
requirements:
  - id: REQ-900
    text: fragment 里不许写需求
    type: functional
    priority: must
decisions:
  - id: ADR-900
    title: fragment 里不许写 ADR
    context: x
    decision: y
    status: accepted
`,
    }, 'fragment');
    const fragmentLoaded = loadMapDoc(fragmentRoot);
    const fragmentCodes = fragmentLoaded.errors.map((issue) => issue.code);
    assert.ok(fragmentCodes.includes('REQ-IN-FRAGMENT'), `expected REQ-IN-FRAGMENT, got ${fragmentCodes.join(',')}`);
    assert.ok(fragmentCodes.includes('ADR-IN-FRAGMENT'), `expected ADR-IN-FRAGMENT, got ${fragmentCodes.join(',')}`);
    console.log('ok - requirements/decisions are refused in a fragment');

    // --- 4. JSON schema: shape is enforced while authoring ----------------------------
    const schemaCodes = (value) => validateAgainstSchema(value, GROUPS_FILE_SCHEMA).map((violation) => violation.code);
    assert.ok(
        schemaCodes({ schema: 'cfiwv-groups/1', requirements: [{ id: 'REQ-001', text: '缺少 type/priority' }] }).includes('SCHEMA-REQUIRED'),
        'requirement type/priority are required by the schema',
    );
    assert.ok(
        schemaCodes({ schema: 'cfiwv-groups/1', requirements: [{ id: 'REQ-001', text: 'x', type: 'nope', priority: 'must' }] }).includes('SCHEMA-ENUM'),
        'requirement type enum is enforced',
    );
    assert.ok(
        schemaCodes({ schema: 'cfiwv-groups/1', decisions: [{ id: 'ADR-001', title: 't', context: 'c', decision: 'd' }] }).includes('SCHEMA-REQUIRED'),
        'decision status is required by the schema',
    );
    assert.ok(
        schemaCodes({ schema: 'cfiwv-groups/1', groups: [{ id: 'g', satisfies: 'REQ-001' }] }).includes('SCHEMA-TYPE'),
        'satisfies must be a list',
    );
    assert.deepStrictEqual(validateMapFiles(root), [], 'the fixture map passes the JSON schemas');
    console.log('ok - the JSON schema enforces the requirements model');

    // --- 5. shape rules (raw YAML) ----------------------------------------------------
    const rawShape = [
        'not-an-object',
        { id: 'REQ-1', text: 'x', type: 'functional', priority: 'must' },
        { id: 'REQ-1', text: 'dup', type: 'functional', priority: 'must' },
        { id: 'bad id', text: '', type: 'weird', priority: 'nope', acceptance: '', status: 'nope' },
    ];
    const shapeIssues = requirementShapeIssues(rawShape);
    const shapeCodes = shapeIssues.map((issue) => issue.code);
    assert.ok(shapeCodes.includes('REQ-SHAPE'), 'shape violations are flagged');
    assert.ok(shapeCodes.includes('REQ-DUP'), 'duplicate ids are flagged');
    assert.strictEqual(shapeIssues.filter((issue) => issue.code === 'REQ-DUP').length, 1, 'one REQ-DUP for one duplicate');
    for (const issue of shapeIssues) {
        assert.strictEqual(issue.severity, 'error', `${issue.code} should be an error`);
        assert.ok(issue.fix && issue.fix.length > 4, `${issue.code} carries a fix`);
        assert.ok(issue.where && issue.where.length > 0, `${issue.code} carries a where`);
    }
    const decisionIssues = decisionShapeIssues([
        { id: 'ADR-1', title: 't' },
        { id: 'ADR-1', title: 'dup', context: 'c', decision: 'd', status: 'accepted' },
        { id: 'ADR-2', title: 't', context: 'c', decision: 'd', status: 'bogus' },
    ]);
    const decisionCodes = decisionIssues.map((issue) => issue.code);
    assert.ok(decisionCodes.includes('ADR-SHAPE') && decisionCodes.includes('ADR-DUP'), 'ADR shape/dup are flagged');
    console.log('ok - REQ-SHAPE/REQ-DUP/ADR-SHAPE/ADR-DUP carry severity + fix + where');

    // --- 6. coverage rules (parsed model) --------------------------------------------
    const coverage = requirementCoverage(doc);
    assert.deepStrictEqual(coverage.rows.find((row) => row.requirement.id === 'REQ-001').modules, ['mod-save']);
    assert.deepStrictEqual(coverage.unknown, [{ group: 'mod-save', requirement: 'REQ-999' }]);
    const traceIssues = requirementTraceIssues(doc);
    const traceCodes = traceIssues.map((issue) => issue.code);
    for (const code of ['REQ-UNKNOWN', 'REQ-NO-ACCEPTANCE', 'REQ-UNMAPPED']) {
        assert.ok(traceCodes.includes(code), `expected ${code}`);
    }
    assert.ok(!traceCodes.includes('MODULE-NO-DRIVER'), 'both modules do satisfy a requirement');
    assert.strictEqual(traceIssues.find((issue) => issue.code === 'REQ-UNKNOWN').severity, 'error');
    assert.strictEqual(traceIssues.find((issue) => issue.code === 'REQ-UNMAPPED').severity, 'error');
    assert.strictEqual(traceIssues.find((issue) => issue.code === 'REQ-NO-ACCEPTANCE').severity, 'warn');
    // A module with no satisfies is a warning while the map tracks requirements.
    const noDriverIssues = requirementTraceIssues({
        requirements: [{ id: 'REQ-1', text: 'x', type: 'functional', priority: 'must', acceptance: 'a' }],
        groups: [
            { id: 'm1', level: 2, satisfies: ['REQ-1'] },
            { id: 'm2', level: 2, satisfies: [] },
        ],
    });
    assert.deepStrictEqual(noDriverIssues.map((issue) => issue.code), ['MODULE-NO-DRIVER']);
    const l1Claim = requirementTraceIssues({
        requirements: [{ id: 'REQ-1', text: 'x', type: 'functional', priority: 'must', acceptance: 'a' }],
        groups: [
            { id: 'block', level: 1, satisfies: ['REQ-1'] },
            { id: 'm1', level: 2, satisfies: ['REQ-1'] },
        ],
    });
    assert.ok(l1Claim.some((issue) => issue.code === 'REQ-NOT-L2' && issue.severity === 'error'), 'L1 satisfies is an error');
    // No requirements list: `satisfies` pointing nowhere is still an error, but no noise.
    assert.deepStrictEqual(
        requirementTraceIssues({ groups: [{ id: 'm1', level: 2, satisfies: ['REQ-404'] }] }).map((issue) => issue.code),
        ['REQ-UNKNOWN'],
    );
    // Every rule the module emits is in the shared rule table.
    const table = new Map(REQUIREMENT_RULES.map((rule) => [rule.code, rule]));
    for (const code of [...shapeCodes, ...decisionCodes, ...traceCodes, ...noDriverIssues.map((issue) => issue.code), 'REQ-NOT-L2']) {
        assert.ok(table.has(code), `${code} is missing from REQUIREMENT_RULES`);
    }
    console.log('ok - REQ-UNKNOWN/REQ-NO-ACCEPTANCE/REQ-UNMAPPED/MODULE-NO-DRIVER and the rule table');

    // --- 7. map snapshot: the whole author model, read-only, JSON-serialisable -------
    fs.writeFileSync(path.join(root, '.cfiwv', 'views.yaml'), `schema: cfiwv-views/1
views:
  - id: save-and-load
    title: 保存后装载
    level: 1
    kind: sequence
    nodes: [group:mod-save, group:mod-load]
    edges: [[group:mod-save, group:mod-load]]
`, 'utf8');
    const selection = {
        v: 1,
        root: fs.realpathSync(root),
        sym: 'group:mod-save',
        mapHash: 'deadbeef',
        level: 2,
        updatedAt: '2026-01-02T03:04:05.000Z',
    };
    fs.mkdirSync(path.join(root, '.cfiwv', 'local'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'local', 'ai-selection.json'), `${JSON.stringify(selection, null, 2)}\n`, 'utf8');
    const beforeHash = fs.readFileSync(path.join(root, '.cfiwv', 'groups.yaml'), 'utf8');

    const snapshot = buildMapSnapshot(root, { now: new Date('2026-01-02T03:04:05Z') });
    assert.strictEqual(snapshot.schema, MAP_SNAPSHOT_SCHEMA);
    assert.strictEqual(snapshot.generatedAt, '2026-01-02T03:04:05.000Z');
    assert.deepStrictEqual(snapshot.counts, {
        nodes: 0,
        symbols: 0,
        groups: 3,
        edges: 1,
        requirements: 3,
        decisions: 2,
        views: 1,
    });
    assert.deepStrictEqual(snapshot.groups.find((group) => group.id === 'mod-save').satisfies, ['REQ-001', 'REQ-999']);
    assert.deepStrictEqual(snapshot.bands.map((band) => band.id), ['core']);
    assert.strictEqual(snapshot.mode, 'design');
    assert.strictEqual(snapshot.summary, '需求到架构的测试地图');
    assert.deepStrictEqual(snapshot.requirements.map((requirement) => requirement.id), ['REQ-001', 'REQ-002', 'REQ-003']);
    assert.deepStrictEqual(snapshot.decisions.map((decision) => decision.id), ['ADR-001', 'ADR-002']);
    assert.deepStrictEqual(snapshot.views.map((view) => view.id), ['save-and-load']);
    assert.deepStrictEqual(snapshot.selection, {
        sym: 'group:mod-save',
        level: 2,
        mapHash: 'deadbeef',
        updatedAt: '2026-01-02T03:04:05.000Z',
        source: 'workspace',
    });
    assert.ok(snapshot.sources === undefined, 'a single-file map carries no fragment provenance');
    // Absent optional sections are `null`, not `undefined` (JSON keeps "not declared").
    const plainSnapshot = buildMapSnapshot(makeWorkspace({
        '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: 无可选段的地图
nodes: []
groups: []
edges: []
`,
    }, 'snapshot-plain'));
    for (const key of ['bands', 'requirements', 'decisions', 'views', 'selection']) {
        assert.strictEqual(plainSnapshot[key], null, `absent ${key} is null`);
    }
    assert.strictEqual(fs.readFileSync(path.join(root, '.cfiwv', 'groups.yaml'), 'utf8'), beforeHash, 'the snapshot is read-only');
    const roundTrip = JSON.parse(JSON.stringify(snapshot));
    assert.deepStrictEqual(roundTrip.requirements, snapshot.requirements, 'the snapshot is plain JSON');
    assert.throws(() => buildMapSnapshot(fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-empty-'))), MapSnapshotError, 'a missing map is refused');
    console.log('ok - buildMapSnapshot exports bands/groups/nodes/symbols/edges/requirements/decisions/views/selection');

    // --- 8. arch doc: requirement -> module coverage matrix --------------------------
    const archInput = {
        summary: doc.summary,
        mode: doc.mode,
        groups: doc.groups,
        edges: doc.edges,
        report: { ok: true, modules: [], dirs: [], issues: [] },
    };
    const files = buildArchDoc(root, archInput);
    const byPath = new Map(files.map((file) => [file.path, file]));
    assert.ok(byPath.has('06-requirements.md'), 'requirements page is generated');
    assert.ok(byPath.has('07-decisions.md'), 'decisions page is generated');
    assert.strictEqual(byPath.get('06-requirements.md').generated, true);
    assert.strictEqual(isArchDocGenerated('06-requirements.md'), true);
    assert.strictEqual(isArchDocGenerated('07-decisions.md'), true);
    const matrix = byPath.get('06-requirements.md').text;
    assert.ok(matrix.includes('| 需求 | 内容 | 类型 | 优先级 | 验收 | 覆盖模块 | 状态 |'), 'matrix header');
    assert.ok(matrix.includes('| REQ-001 | 用户能保存地图 | functional | must |'), 'requirement row is filled');
    assert.ok(matrix.includes('保存（`mod-save`）'), 'covered requirement names its module');
    assert.ok(matrix.includes('**未覆盖**'), 'uncovered requirement is marked, not omitted');
    assert.ok(matrix.includes('REQ-999'), 'dangling satisfies is listed');
    const readme = byPath.get('README.md').text;
    assert.ok(readme.includes('[06 需求覆盖](06-requirements.md)'), 'README links the matrix');
    assert.ok(readme.includes('[07 决策记录](07-decisions.md)'), 'README links the decisions');
    assert.ok(readme.includes('需求 3 条 · 决策 2 条'), 'README counts requirements/decisions');
    const modulePage = byPath.get('modules/mod-save.md').text;
    assert.ok(modulePage.includes('满足需求') && modulePage.includes('REQ-001'), 'module page names its requirements');
    const decisionsPage = byPath.get('07-decisions.md').text;
    assert.ok(decisionsPage.includes('ADR-001：用 YAML 存地图') && decisionsPage.includes('**背景**'), 'ADR page renders the record');

    // Stable output: a second build is identical, so `arch doc --check` cannot drift.
    const again = buildArchDoc(root, archInput).find((file) => file.path === '06-requirements.md');
    assert.strictEqual(again.text, matrix, 'the matrix is deterministic');
    const outDir = path.join(root, 'arch-out');
    const first = writeArchDoc(root, outDir, files, true);
    const second = writeArchDoc(root, outDir, buildArchDoc(root, archInput), true);
    assert.ok(first.written.includes('06-requirements.md'));
    assert.strictEqual(second.drifted.length, 0, `unexpected drift: ${second.drifted.join(',')}`);
    assert.strictEqual(second.unchanged.length, files.length, 'every generated file is stable');
    // An explicit empty model means "do not generate these pages", even if the map has them.
    const explicitEmpty = buildArchDoc(root, { ...archInput, requirements: [], decisions: [] });
    assert.ok(!explicitEmpty.some((file) => file.path === '06-requirements.md'), 'explicit empty requirements skip the page');
    // A map without requirements keeps the old file set exactly (no new pages).
    const plainRoot = makeWorkspace({
        '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: 没有需求的地图
nodes: []
groups:
  - id: mod-a
    title: 模块甲
    level: 2
    layer: host
    members: []
edges: []
`,
    }, 'plain');
    const plainDoc = loadMapDoc(plainRoot).doc;
    const plainFiles = buildArchDoc(plainRoot, {
        summary: plainDoc.summary,
        mode: plainDoc.mode,
        groups: plainDoc.groups,
        edges: plainDoc.edges,
        report: { ok: true, modules: [], dirs: [], issues: [] },
    });
    assert.ok(!plainFiles.some((file) => file.path === '06-requirements.md' || file.path === '07-decisions.md'));
    // A module with no satisfies is listed as "no requirement basis" (MODULE-NO-DRIVER).
    const driverRoot = makeWorkspace({
        '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: 有无需求依据模块的地图
requirements:
  - id: REQ-001
    text: 有一条需求
    type: functional
    priority: must
    acceptance: 能验证
groups:
  - id: mod-a
    title: 有依据
    level: 2
    layer: host
    members: []
    satisfies: [REQ-001]
  - id: mod-b
    title: 没依据
    level: 2
    layer: host
    members: []
edges: []
`,
    }, 'driver');
    const driverDoc = loadMapDoc(driverRoot).doc;
    const driverFiles = buildArchDoc(driverRoot, {
        summary: driverDoc.summary,
        mode: driverDoc.mode,
        groups: driverDoc.groups,
        edges: driverDoc.edges,
        report: { ok: true, modules: [], dirs: [], issues: [] },
    });
    const driverMatrix = driverFiles.find((file) => file.path === '06-requirements.md').text;
    assert.ok(driverMatrix.includes('没有需求依据的模块'), 'modules without a driver are listed');
    assert.ok(driverMatrix.includes('没依据') && driverMatrix.includes('mod-b'), 'the module without a driver is named');
    console.log('ok - arch doc renders the coverage matrix and leaves requirement-free maps unchanged');

    console.log('OK requirements-model: load/save/main-only/schema/rules/snapshot/arch-matrix');
} finally {
    cleanup();
}
