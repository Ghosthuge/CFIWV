// Facts layer tests (src/core/{scan,modules,ir,store,facts}.ts).
// Builds a throw-away C++ workspace, runs the whole facts pass and checks the
// contract-facing shapes: scan filtering, cfiwv-map/1 IR, module assignment,
// drop counters and the .cfiwv store round-trip.
//
//   node test/run.js test/core/facts.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildFacts } = require('../../src/core/facts.ts');
const { cppStatic } = require('../../src/parser/support.ts');
const {
    DEFAULT_MAX_FILES,
    collectFiles,
    globToRegExp,
    matchAnyGlob,
    matchGlob,
    scanFiles,
} = require('../../src/core/scan.ts');
const {
    MODULES_SCHEMA,
    assignModules,
    loadModulesDoc,
    suggestModules,
} = require('../../src/core/modules.ts');
const {
    computeFingerprint,
    graphCacheIsFresh,
    loadGraphCache,
    readConfig,
    readJsonFile,
    saveGraphCache,
    workspacePaths,
    writeJsonAtomic,
} = require('../../src/core/store.ts');

const repoRoot = path.resolve(__dirname, '../..');
const paths = { asAbsolutePath: (p) => path.join(repoRoot, p) };

// ---------------------------------------------------------------------------
// fixture
// ---------------------------------------------------------------------------

const MODULES_YAML = [
    'schema: cfiwv-modules/1',
    'unassigned: forbid',
    'modules:',
    '  - id: core',
    '    title: Core',
    '    responsibility: domain types and their behaviour',
    '    classes:',
    '      - demo::Impl',
    '      - demo::Base',
    '  - id: entry',
    '    title: Entry',
    '    files:',
    '      - src/main.cpp',
    '  - id: util',
    '    title: Utilities',
    '    files:',
    '      - src/a.cpp',
    '      - src/b.cpp',
    '      - src/impl.cpp',
    '',
].join('\n');

function writeFile(root, rel, text) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
}

function makeFixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-facts-'));
    writeFile(root, 'include/impl.h', [
        '#pragma once',
        'namespace demo {',
        'class Base {',
        'public:',
        '    virtual ~Base();',
        '};',
        'class Impl : public Base {',
        'public:',
        '    void run();',
        '    int compute(int x) const;',
        'private:',
        '    int count_;',
        '};',
        '}',
        'int external_api(int value);',
        'void import_data();',
        '',
    ].join('\n'));
    writeFile(root, 'src/main.cpp', [
        '#include "../include/impl.h"',
        '#include <vector>',
        '',
        'int main(int argc, char** argv)',
        '{',
        '    demo::Impl impl;',
        '    impl.run();',
        '    int n = impl.compute(argc);',
        '    external_api(n);',
        '    import_data();',
        '    std::vector<int> values;',
        '    values.push_back(n);',
        '    return argc == 0 ? n : 0;',
        '}',
        '',
    ].join('\n'));
    writeFile(root, 'src/impl.cpp', [
        '#include "../include/impl.h"',
        '',
        'namespace demo {',
        '',
        'Base::~Base() {}',
        '',
        'void Impl::run()',
        '{',
        '    memcpy_like();',
        '}',
        '',
        'int Impl::compute(int x) const',
        '{',
        '    return x + count_;',
        '}',
        '',
        '}',
        '',
        'void memcpy_like()',
        '{',
        '}',
        '',
    ].join('\n'));
    writeFile(root, 'src/a.cpp', '#include "../include/impl.h"\n\nvoid import_data()\n{\n}\n');
    writeFile(root, 'src/b.cpp', '#include "../include/impl.h"\n\nvoid import_data()\n{\n}\n');
    writeFile(root, 'vendor/lib.cpp', 'int vendor_helper()\n{\n    return 1;\n}\n');
    writeFile(root, '.cfiwv/modules.yaml', MODULES_YAML);
    return root;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function mustNode(ir, id) {
    const node = ir.nodes.find((n) => n.id === id);
    assert.ok(node, `IR is missing node ${id}`);
    return node;
}

function findEdge(ir, from, to, kind) {
    return ir.edges.find((e) => e.from === from && e.to === to && e.kind === kind);
}

function mustEdge(ir, from, to, kind) {
    const edge = findEdge(ir, from, to, kind);
    assert.ok(edge, `IR is missing edge ${kind} ${from} -> ${to}`);
    return edge;
}

const TMP_DIRS = [];
function tmpDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    TMP_DIRS.push(dir);
    return dir;
}

// ---------------------------------------------------------------------------
// tests
// ---------------------------------------------------------------------------

(async () => {
    const root = makeFixture();
    TMP_DIRS.push(root);

    // ---- scan: defaults, ordering, globs, cap ----
    assert.strictEqual(DEFAULT_MAX_FILES, 3000);
    assert.ok(globToRegExp('**/*.cpp') instanceof RegExp);
    assert.ok(matchGlob('**/*.cpp', 'src/main.cpp'));
    assert.ok(matchGlob('src/**', 'src/deep/file.cpp'));
    assert.ok(matchGlob('**/*.{c,cc,cpp,h}', 'include/impl.h'));
    assert.ok(!matchGlob('src/**', 'include/impl.h'));
    assert.ok(matchAnyGlob(['include/**', 'src/**'], 'src/a.cpp'));
    assert.ok(!matchAnyGlob([], 'src/a.cpp'));

    const scan = await scanFiles(root);
    assert.strictEqual(scan.matched, 5);
    assert.strictEqual(scan.truncated, false);
    assert.deepStrictEqual(scan.skipped, []);
    assert.deepStrictEqual(
        scan.files.map((f) => f.path),
        ['include/impl.h', 'src/a.cpp', 'src/b.cpp', 'src/impl.cpp', 'src/main.cpp'],
    );
    assert.ok(scan.files.every((f) => typeof f.text === 'string' && f.text.length > 0));
    assert.ok(!scan.files.some((f) => f.path.includes('vendor/')), 'vendor/ is in DEFAULT_EXCLUDE');

    const capped = await scanFiles(root, { maxFiles: 2 });
    assert.strictEqual(capped.matched, 5);
    assert.strictEqual(capped.truncated, true);
    assert.deepStrictEqual(capped.files.map((f) => f.path), ['include/impl.h', 'src/a.cpp']);

    const viaCollect = await collectFiles(root, { maxFiles: 2 });
    assert.strictEqual(viaCollect.length, 2);
    assert.strictEqual(viaCollect.truncated, true);
    assert.strictEqual(viaCollect.matched, 5);
    assert.ok(Array.isArray(viaCollect.skipped));

    const vendorOnly = await scanFiles(root, { include: ['vendor/**/*.cpp'], exclude: [] });
    assert.deepStrictEqual(vendorOnly.files.map((f) => f.path), ['vendor/lib.cpp']);

    const none = await scanFiles(root, { include: [] });
    assert.strictEqual(none.files.length, 0);
    assert.strictEqual(none.matched, 0);

    // ---- build warnings: an empty fact table must say why it is empty ----
    const healthy = await buildFacts({ root, paths, support: cppStatic });
    assert.deepStrictEqual(healthy.build.warnings, [], 'a normal build warns about nothing');

    const noMatch = await buildFacts({ root, paths, support: cppStatic, collect: { include: ['**/*.nope'] } });
    assert.deepStrictEqual(noMatch.build.warnings.map((w) => w.code), ['SCAN-NO-FILES']);
    assert.strictEqual(noMatch.build.warnings[0].severity, 'warn');
    assert.ok(noMatch.build.warnings[0].detail.includes('**/*.nope'), 'the detail names the include globs');

    const matchNothing = await buildFacts({ root, paths, support: cppStatic, collect: { include: [] } });
    assert.deepStrictEqual(matchNothing.build.warnings.map((w) => w.code), ['SCAN-NO-FILES']);
    assert.ok(matchNothing.build.warnings[0].detail.includes('include 为空'), 'an explicit empty include gets its own wording');

    // Matched but capped to nothing: not "no files matched", so it gets its own code.
    const cappedOut = await buildFacts({ root, paths, support: cppStatic, collect: { maxFiles: 0 } });
    assert.deepStrictEqual(cappedOut.build.warnings.map((w) => w.code), ['SCAN-UNREADABLE']);
    assert.ok(cappedOut.build.warnings[0].detail.includes('maxFiles=0'));

    await assert.rejects(scanFiles(path.join(root, 'does-not-exist')), /does not exist/);

    // ---- buildFacts: default run ----
    const bundle = await buildFacts({ root, paths, support: cppStatic });
    const { graph, ir, assignment } = bundle;
    assert.ok(typeof bundle.elapsedMs === 'number' && bundle.elapsedMs >= 0);

    assert.strictEqual(ir.schema, 'cfiwv-map/1');
    assert.strictEqual(ir.subject.root, path.resolve(root));
    assert.strictEqual(ir.subject.what, path.basename(root));
    assert.ok(Array.isArray(ir.evidence) && ir.evidence.length >= 1);
    assert.strictEqual(ir.evidence[0].cmd, 'buildIR: tree-sitter static parse');
    assert.strictEqual(ir.evidence[0].cwd, path.resolve(root));
    assert.strictEqual(ir.evidence[0].exit, 0);
    assert.ok(ir.unknowns.length >= 3);
    for (const u of ir.unknowns) {
        assert.ok(typeof u.what === 'string' && u.what.length > 0);
        assert.ok(typeof u.why === 'string' && u.why.length > 0);
        assert.ok(['V', 'W', 'I', 'F', 'C'].includes(u.layer), `bad unknown layer ${u.layer}`);
    }

    // graph: render-oriented nodes stay out of the IR; stats are filled.
    assert.strictEqual(graph.stats.files, 5);
    assert.strictEqual(graph.stats.truncated, false);
    assert.strictEqual(graph.stats.maxFiles, DEFAULT_MAX_FILES);
    assert.deepStrictEqual(graph.stats.errors, []);
    assert.ok(graph.nodes.some((n) => n.kind === 'dir') && graph.nodes.some((n) => n.kind === 'file'));
    assert.ok(!ir.nodes.some((n) => n.kind === 'dir' || n.kind === 'file'), 'IR must not carry dir/file nodes');

    // IR nodes: ids match the graph ids; kinds/layers/classes are mapped.
    const mainId = 'function:src/main.cpp:main';
    const main = mustNode(ir, mainId);
    assert.strictEqual(main.kind, 'function');
    assert.strictEqual(main.layer, 'F');
    assert.strictEqual(main.name, 'main');
    assert.strictEqual(main.file, 'src/main.cpp');
    assert.strictEqual(main.module, 'entry');

    const classImplId = 'class:include/impl.h:demo::Impl';
    const classImpl = mustNode(ir, classImplId);
    assert.strictEqual(classImpl.kind, 'class');
    assert.strictEqual(classImpl.layer, 'C');
    assert.strictEqual(classImpl.qname, 'demo::Impl');
    assert.strictEqual(classImpl.module, 'core');
    assert.strictEqual(mustNode(ir, 'class:include/impl.h:demo::Base').module, 'core');

    const runId = 'method:include/impl.h:demo::Impl::run';
    const run = mustNode(ir, runId);
    assert.strictEqual(run.kind, 'method');
    assert.strictEqual(run.layer, 'F');
    assert.strictEqual(run.class, 'demo::Impl');
    assert.strictEqual(run.module, 'core');
    assert.strictEqual(run.container, classImplId);
    assert.strictEqual(mustNode(ir, 'method:include/impl.h:demo::Impl::compute').class, 'demo::Impl');

    const field = mustNode(ir, 'field:include/impl.h:demo::Impl::count_');
    assert.strictEqual(field.kind, 'field');
    assert.strictEqual(field.layer, 'C');
    assert.strictEqual(field.class, 'demo::Impl');
    assert.strictEqual(field.module, 'core');

    // W layer gets one module node per modules.yaml entry.
    for (const [id, title] of [['core', 'Core'], ['entry', 'Entry'], ['util', 'Utilities']]) {
        const moduleNode = mustNode(ir, `module:${id}`);
        assert.strictEqual(moduleNode.kind, 'module');
        assert.strictEqual(moduleNode.layer, 'W');
        assert.strictEqual(moduleNode.name, title);
        assert.strictEqual(moduleNode.qname, id);
        assert.strictEqual(moduleNode.module, id);
    }

    // IR edges: symbol edges only, confidence follows name resolution.
    assert.strictEqual(ir.edges.filter((e) => e.kind === 'call').length, 4);
    assert.strictEqual(ir.edges.filter((e) => e.kind === 'type-use').length, 1);
    assert.strictEqual(ir.edges.filter((e) => e.kind === 'inherits').length, 1);
    assert.strictEqual(ir.edges.filter((e) => e.kind === 'contains').length, 4);
    assert.ok(!ir.edges.some((e) => e.kind === 'include'), 'file-level include edges are not IR edges');

    const callRun = mustEdge(ir, mainId, runId, 'call');
    assert.strictEqual(callRun.confidence, 'high');
    assert.strictEqual(callRun.evidence, 'tree-sitter+name-resolve');
    assert.strictEqual(callRun.n, 1);
    assert.ok(Array.isArray(callRun.sites) && callRun.sites.length >= 1);
    assert.strictEqual(callRun.sites[0].file, 'src/main.cpp');

    const callCompute = mustEdge(ir, mainId, 'method:include/impl.h:demo::Impl::compute', 'call');
    assert.strictEqual(callCompute.confidence, 'high');

    const callA = mustEdge(ir, mainId, 'function:src/a.cpp:import_data', 'call');
    const callB = mustEdge(ir, mainId, 'function:src/b.cpp:import_data', 'call');
    for (const call of [callA, callB]) {
        assert.strictEqual(call.confidence, 'needs-review');
        assert.ok(typeof call.confidence_why === 'string' && call.confidence_why.length > 0);
    }

    const containsField = mustEdge(ir, classImplId, 'field:include/impl.h:demo::Impl::count_', 'contains');
    assert.strictEqual(containsField.confidence, 'high');
    mustEdge(ir, classImplId, runId, 'contains');
    const inherits = mustEdge(ir, classImplId, 'class:include/impl.h:demo::Base', 'inherits');
    assert.strictEqual(inherits.confidence, 'high');
    assert.strictEqual(mustEdge(ir, mainId, classImplId, 'type-use').confidence, 'high');

    // Stats: counts, uncertainty and the extra `dropped` projection hook.
    assert.strictEqual(ir.stats.files, 5);
    assert.strictEqual(ir.stats.nodes, 12);
    assert.strictEqual(ir.stats.edges, 10);
    assert.strictEqual(ir.stats.calls, 4);
    assert.strictEqual(ir.stats.uncertain, 2);
    assert.strictEqual(ir.stats.errors, 0);
    assert.deepStrictEqual(ir.stats.dropped, { generic: 1, external: 2, thirdParty: 0 });
    assert.ok(!ir.nodes.some((n) => n.id === 'function:src/impl.cpp:memcpy_like'), 'generic names are folded');

    // Assignment: every kept symbol node resolves through modules.yaml.
    assert.strictEqual(assignment.byNode.get(runId), 'core');
    assert.strictEqual(assignment.byNode.get(mainId), 'entry');
    assert.strictEqual(assignment.byNode.get('function:src/a.cpp:import_data'), 'util');
    assert.strictEqual(assignment.unassigned.length, 0);
    assert.strictEqual(assignment.conflicts.length, 0);
    assert.deepStrictEqual([...assignment.byModule.keys()].sort(), ['core', 'entry', 'util']);
    assert.ok(assignment.byModule.get('core').includes(classImplId));
    assert.ok(assignment.byModule.get('core').includes(runId));
    assert.deepStrictEqual(assignment.byModule.get('entry'), [mainId]);

    // ---- buildFacts: subject override, parsed-cache reuse ----
    const renamed = await buildFacts({ root, paths, support: cppStatic, subject: 'Demo' });
    assert.strictEqual(renamed.ir.subject.what, 'Demo');
    assert.strictEqual(renamed.graph.title, 'Demo');
    assert.strictEqual(renamed.ir.subject.root, path.resolve(root));

    const cache = new Map();
    const first = await buildFacts({ root, paths, support: cppStatic, parsedCache: cache });
    // The bundle owns a copy: pruning stale entries must not mutate the caller's map.
    assert.strictEqual(cache.size, 0);
    assert.strictEqual(first.parsedCache.size, 5);
    const second = await buildFacts({ root, paths, support: cppStatic, incremental: { parsedCache: first.parsedCache } });
    assert.strictEqual(second.build.parsed, 0);
    assert.strictEqual(second.ir.nodes.length, first.ir.nodes.length);

    // ---- buildFacts: third-party scanning / includeThirdParty ----
    const withVendor = await buildFacts({ root, paths, support: cppStatic, collect: { exclude: [] } });
    assert.strictEqual(withVendor.graph.stats.files, 6);
    assert.deepStrictEqual(withVendor.ir.stats.dropped, { generic: 1, external: 2, thirdParty: 1 });
    assert.ok(!withVendor.ir.nodes.some((n) => n.id === 'function:vendor/lib.cpp:vendor_helper'));

    const keepVendor = await buildFacts({ root, paths, support: cppStatic, collect: { exclude: [] }, includeThirdParty: true });
    assert.deepStrictEqual(keepVendor.ir.stats.dropped, { generic: 1, external: 2, thirdParty: 0 });
    const vendorId = 'function:vendor/lib.cpp:vendor_helper';
    assert.strictEqual(mustNode(keepVendor.ir, vendorId).module, undefined);
    assert.ok(keepVendor.assignment.unassigned.includes(vendorId));

    // ---- buildFacts: explicit modules doc, unassigned policy ----
    const onlyEntry = {
        schema: MODULES_SCHEMA,
        unassigned: 'forbid',
        modules: [{ id: 'entry', title: 'Entry', files: ['src/main.cpp'] }],
    };
    const partial = await buildFacts({ root, paths, support: cppStatic, modules: onlyEntry });
    assert.strictEqual(partial.ir.nodes.find((n) => n.id === mainId).module, 'entry');
    assert.ok(partial.assignment.unassigned.includes(classImplId));
    assert.strictEqual(partial.ir.nodes.find((n) => n.id === classImplId).module, undefined);

    const allowDoc = {
        schema: MODULES_SCHEMA,
        unassigned: 'allow',
        modules: [{ id: 'all', title: 'All', files: ['src/**'] }],
    };
    const allowBundle = await buildFacts({ root, paths, support: cppStatic, modules: allowDoc });
    assert.strictEqual(allowBundle.ir.nodes.find((n) => n.id === mainId).module, 'all');
    assert.deepStrictEqual(allowBundle.assignment.unassigned, []);

    // ---- modules: loadModulesDoc / suggestModules / assignModules ----
    const doc = loadModulesDoc(root);
    assert.ok(doc, 'modules.yaml should load');
    assert.strictEqual(doc.schema, MODULES_SCHEMA);
    assert.strictEqual(doc.unassigned, 'forbid');
    assert.deepStrictEqual(doc.modules.map((m) => m.id), ['core', 'entry', 'util']);
    assert.ok(path.isAbsolute(doc.sourceFile) && doc.sourceFile.endsWith(path.join('.cfiwv', 'modules.yaml')));

    const emptyRoot = tmpDir('cfiwv-facts-empty-');
    assert.strictEqual(loadModulesDoc(emptyRoot), undefined);

    const badRoot = tmpDir('cfiwv-facts-bad-');
    writeFile(badRoot, '.cfiwv/modules.yaml', 'schema: cfiwv-modules/2\nmodules: []\n');
    assert.throws(() => loadModulesDoc(badRoot), /schema|cfiwv-modules/i);
    writeFile(badRoot, '.cfiwv/modules.yaml', 'schema: cfiwv-modules/1\nmodules:\n  - id: x\n    files: src/main.cpp\n');
    assert.throws(() => loadModulesDoc(badRoot), /files/i);

    const suggested = suggestModules(graph);
    assert.strictEqual(suggested.schema, MODULES_SCHEMA);
    assert.strictEqual(suggested.unassigned, 'allow');
    assert.deepStrictEqual(suggested.modules.map((m) => m.id).sort(), ['include', 'src']);
    assert.ok(suggested.modules.every((m) => Array.isArray(m.files) && m.files.length > 0));

    const drawn = assignModules(graph, doc);
    assert.strictEqual(drawn.byNode.get(runId), 'core');
    assert.strictEqual(drawn.byNode.get(mainId), 'entry');
    assert.deepStrictEqual(drawn.unassigned.slice().sort(), [
        'prototype:include/impl.h:external_api',
        'prototype:include/impl.h:import_data',
    ]);

    // symbols > classes > files, and best-tier ties keep document order + warn.
    const priorityDoc = {
        schema: MODULES_SCHEMA,
        unassigned: 'allow',
        modules: [
            { id: 'file-rule', title: 'Files', files: ['src/main.cpp'] },
            { id: 'symbol-rule', title: 'Symbols', symbols: ['main'] },
        ],
    };
    assert.strictEqual(assignModules(graph, priorityDoc).byNode.get(mainId), 'symbol-rule');

    const conflictDoc = {
        schema: MODULES_SCHEMA,
        unassigned: 'allow',
        modules: [
            { id: 'broad', title: 'Broad', files: ['src/**'] },
            { id: 'narrow', title: 'Narrow', files: ['src/main.cpp'] },
        ],
    };
    const conflicted = assignModules(graph, conflictDoc);
    assert.strictEqual(conflicted.byNode.get(mainId), 'broad');
    assert.ok(conflicted.conflicts.length >= 1);
    assert.ok(conflicted.conflicts.every((c) => c.code === 'MOD-CONFLICT' && c.severity === 'warn'));
    assert.ok(conflicted.conflicts.some((c) => c.where === mainId));

    // A method declared outside its class body only carries a qualified name, so the class
    // rule has to match the owner it derives from it — including a single-segment owner,
    // where the label and the owner qname are the same word.
    const ownerGraph = {
        nodes: [
            {
                id: 'method:src/shape.cpp:Circle::area',
                kind: 'method',
                label: 'area',
                qname: 'Circle::area',
                file: 'src/shape.cpp',
                line: 1,
            },
            {
                id: 'method:src/shape.cpp:geo::Canvas::draw',
                kind: 'method',
                label: 'draw',
                qname: 'geo::Canvas::draw',
                file: 'src/shape.cpp',
                line: 2,
            },
        ],
        edges: [],
    };
    const ownerDoc = {
        schema: MODULES_SCHEMA,
        unassigned: 'allow',
        modules: [{ id: 'shape', title: 'Shape', classes: ['Circle', 'Canvas'] }],
    };
    const ownerAssignment = assignModules(ownerGraph, ownerDoc);
    assert.strictEqual(ownerAssignment.byNode.get('method:src/shape.cpp:Circle::area'), 'shape');
    assert.strictEqual(ownerAssignment.byNode.get('method:src/shape.cpp:geo::Canvas::draw'), 'shape');

    // The owner label must be the whole last segment. A rule may only match it, so an owner
    // whose label is a proper suffix of its qname tells the two apart: dropping the first
    // character would hand `CShape::area` to a module that claims `Shape` (and raise a
    // conflict), while the correct label leaves it with the module that claims `CShape`.
    const labelGraph = {
        nodes: [
            {
                id: 'method:src/shape.cpp:CShape::area',
                kind: 'method',
                label: 'area',
                qname: 'CShape::area',
                file: 'src/shape.cpp',
                line: 1,
            },
        ],
        edges: [],
    };
    const labelDoc = {
        schema: MODULES_SCHEMA,
        unassigned: 'allow',
        modules: [
            { id: 'wrong', title: 'Wrong', classes: ['Shape'] },
            { id: 'right', title: 'Right', classes: ['CShape'] },
        ],
    };
    const labelAssignment = assignModules(labelGraph, labelDoc);
    assert.strictEqual(labelAssignment.byNode.get('method:src/shape.cpp:CShape::area'), 'right');
    assert.deepStrictEqual(labelAssignment.conflicts, []);

    // ---- store: paths, config, atomic json, cache, fingerprint ----
    const wp = workspacePaths(root);
    assert.strictEqual(wp.root, path.resolve(root));
    assert.strictEqual(wp.cfiwvDir, path.join(root, '.cfiwv'));
    assert.strictEqual(wp.graphFile, path.join(root, '.cfiwv', 'graph.json'));
    assert.strictEqual(wp.configFile, path.join(root, '.cfiwv', 'config.yaml'));
    assert.strictEqual(wp.modulesFile, path.join(root, '.cfiwv', 'modules.yaml'));
    assert.strictEqual(wp.modulesSuggestFile, path.join(root, '.cfiwv', 'modules.suggest.yaml'));
    assert.strictEqual(wp.trailsDir, path.join(root, '.cfiwv', 'trails'));
    assert.strictEqual(wp.exportsDir, path.join(root, '.cfiwv', 'exports'));

    assert.deepStrictEqual(readConfig(root), {});
    const configText = ['include:', '  - src/**/*.cpp', 'maxFiles: 12', 'unassigned: allow', 'includeThirdParty: true', ''].join('\n');
    fs.writeFileSync(wp.configFile, configText);
    const config = readConfig(root);
    assert.deepStrictEqual(config.include, ['src/**/*.cpp']);
    assert.strictEqual(config.maxFiles, 12);
    assert.strictEqual(config.unassigned, 'allow');
    assert.strictEqual(config.includeThirdParty, true);
    fs.writeFileSync(wp.configFile, 'maxFiles: 0\n');
    assert.throws(() => readConfig(root), /maxFiles/i);
    fs.rmSync(wp.configFile);

    const jsonFile = path.join(root, '.cfiwv', 'roundtrip.json');
    assert.strictEqual(readJsonFile(jsonFile), undefined);
    writeJsonAtomic(jsonFile, { schema: 'x', list: [1, 2, 3] });
    assert.deepStrictEqual(readJsonFile(jsonFile), { schema: 'x', list: [1, 2, 3] });
    fs.writeFileSync(jsonFile, '{ not json');
    assert.throws(() => readJsonFile(jsonFile), /JSON|json/i);

    const scanFilesAgain = await scanFiles(root);
    const fingerprint = computeFingerprint(root, scanFilesAgain.files);
    assert.match(fingerprint, /^[0-9a-f]{64}$/);
    assert.strictEqual(computeFingerprint(root, scanFilesAgain.files), fingerprint);

    const cacheDoc = saveGraphCache(wp, ir, fingerprint);
    assert.strictEqual(cacheDoc.schema, 'cfiwv-map/1');
    assert.strictEqual(cacheDoc.root, path.resolve(root));
    assert.strictEqual(cacheDoc.fingerprint, fingerprint);
    assert.ok(fs.existsSync(wp.graphFile));
    const loaded = loadGraphCache(wp);
    assert.ok(loaded);
    assert.strictEqual(loaded.schema, 'cfiwv-map/1');
    assert.strictEqual(loaded.fingerprint, fingerprint);
    assert.strictEqual(loaded.ir.schema, 'cfiwv-map/1');
    assert.ok(graphCacheIsFresh(loaded, fingerprint));
    assert.ok(!graphCacheIsFresh(loaded, 'deadbeef'));
    assert.ok(!graphCacheIsFresh(undefined, fingerprint));
    assert.strictEqual(loadGraphCache(path.join(root, '.cfiwv', 'nope.json')), undefined);

    fs.appendFileSync(path.join(root, 'src/a.cpp'), '\n// touched\n');
    const changed = await scanFiles(root);
    assert.notStrictEqual(computeFingerprint(root, changed.files), fingerprint);

    console.log('facts.test.js: all assertions passed');
})().catch((err) => {
    console.error(err);
    process.exitCode = 1;
}).finally(() => {
    for (const dir of TMP_DIRS) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            /* best effort */
        }
    }
});
