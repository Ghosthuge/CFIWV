// `cfiwv map relocate`: a symbol id (or a path prefix) is quoted in eight places —
// groups.yaml (nodes / symbols keys / members / edges), every maps/*.yaml fragment,
// local/layout.json, local/view.json, scenes.yaml, views.yaml and the aliases.yaml
// *values*. Renaming a directory by hand used to mean rewriting the whole map; the
// relocate rewrites all of them, dry-run by default, with a .bak per touched file.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { relocateSymbol } = require('../../src/core/relocate.ts');
const { doctorMap, scenesPath } = require('../../src/core/mapDoctor.ts');
const { groupsPath, loadMapDoc } = require('../../src/core/groups.ts');
const { layoutPath, loadLayout } = require('../../src/core/layout.ts');
const { viewPath, loadView } = require('../../src/core/view.ts');
const { viewsPath } = require('../../src/core/views.ts');
const { aliasesPath, loadAliases, ALIASES_SCHEMA } = require('../../src/core/alias.ts');

const roots = [];
function makeRoot(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-relocate-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, '.cfiwv', 'maps'), { recursive: true });
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, 'utf8');
    }
    return root;
}
process.on('exit', () => {
    for (const root of roots) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

const read = (file) => fs.readFileSync(file, 'utf8');
const codes = (report) => report.issues.map((issue) => issue.code);

const OLD = 'function:drivers/pci/controller/dwc/pcie.c:probe';
const NEW = 'function:drivers/pci/controller/dwc2/pcie.c:probe';
const OTHER = 'function:drivers/pci2/host.c:boot';

/** One map that quotes OLD in every file type the relocate has to touch. */
function fullMap() {
    return makeRoot({
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'summary: 迁移用图',
            'includes:',
            '  - maps/dwc.yaml',
            'nodes:',
            `  - ${OLD}`,
            `  - ${OTHER}`,
            'symbols:',
            `  ${OLD}:`,
            '    label: 探测',
            'groups:',
            '  - id: g-probe',
            '    title: 探测',
            '    level: 1',
            '    members:',
            `      - ${OLD}`,
            'edges:',
            `  - from: ${OLD}`,
            `    to: ${OTHER}`,
            '',
        ].join('\n'),
        '.cfiwv/maps/dwc.yaml': [
            'schema: cfiwv-fragment/1',
            'id: dwc',
            'title: DWC',
            'nodes:',
            `  - ${OLD}`,
            'symbols:',
            `  ${OLD}:`,
            '    label: 片段里的探测',
            'groups:',
            '  - id: g-dwc',
            '    title: DWC 构件',
            '    level: 1',
            '    members:',
            `      - ${OLD}`,
            '',
        ].join('\n'),
        '.cfiwv/local/layout.json': JSON.stringify({
            schema: 'cfiwv-layout/3',
            positions: { [OLD]: { x: 10, y: 20 }, [OTHER]: { x: 30, y: 40 } },
        }),
        '.cfiwv/local/view.json': JSON.stringify({
            schema: 'cfiwv-view/1',
            visible: { 1: [OLD] },
            folded: { 1: [OTHER] },
            compact: { 1: false },
        }),
        '.cfiwv/scenes.yaml': [
            'schema: cfiwv-scenes/2',
            'scenes:',
            '  - id: demo',
            '    title: 演示',
            '    frames:',
            '      - id: l0',
            '        level: 0',
            '        steps:',
            '          - kind: internal',
            '            title: 探测',
            '            syms:',
            `              - ${OLD}`,
            '',
        ].join('\n'),
        '.cfiwv/views.yaml': [
            'schema: cfiwv-views/1',
            'views:',
            '  - id: probe-l0',
            '    title: 探测',
            '    level: 0',
            '    kind: sequence',
            '    nodes:',
            `      - ${OLD}`,
            '',
        ].join('\n'),
        '.cfiwv/aliases.yaml': [`schema: ${ALIASES_SCHEMA}`, 'aliases:', `  dwc.probe: ${OLD}`, ''].join('\n'),
    });
}

// ---- 1. dry run reports every file and writes nothing ---------------------------------
{
    const root = fullMap();
    const before = read(groupsPath(root));
    const report = relocateSymbol(root, OLD, NEW, false);
    assert.strictEqual(report.error, undefined, report.error);
    assert.strictEqual(report.write, false);
    assert.strictEqual(report.prefix, false);
    const files = report.changes.map((change) => change.file);
    for (const expected of [
        '.cfiwv/groups.yaml',
        '.cfiwv/maps/dwc.yaml',
        '.cfiwv/local/layout.json',
        '.cfiwv/local/view.json',
        '.cfiwv/scenes.yaml',
        '.cfiwv/views.yaml',
        '.cfiwv/aliases.yaml',
    ]) {
        assert.ok(files.includes(expected), `missing ${expected} in ${JSON.stringify(files)}`);
    }
    for (const change of report.changes) {
        assert.ok(change.count > 0, `${change.file} reported with count ${change.count}`);
    }
    assert.strictEqual(read(groupsPath(root)), before, 'dry run must not write');
    assert.ok(!fs.existsSync(`${groupsPath(root)}.bak`), 'dry run must not leave a .bak');
    console.log('ok - dry run reports every touched file and writes nothing');
}

// ---- 2. exact relocation rewrites all 8 file types ------------------------------------
{
    const root = fullMap();
    const report = relocateSymbol(root, OLD, NEW, true);
    assert.strictEqual(report.error, undefined, report.error);
    assert.strictEqual(report.changes.length, 7);

    // groups.yaml: nodes / symbols key / member / edge endpoint
    const doc = loadMapDoc(root).doc;
    assert.ok(doc.nodes.includes(NEW), 'nodes rewritten');
    assert.ok(!doc.nodes.includes(OLD), 'old node gone');
    assert.ok(Object.keys(doc.symbols).includes(NEW), 'symbols key rewritten');
    assert.deepStrictEqual(doc.groups.find((group) => group.id === 'g-probe').members, [NEW]);
    assert.strictEqual(doc.edges[0].from, NEW);

    // fragment
    assert.ok(read(path.join(root, '.cfiwv', 'maps', 'dwc.yaml')).includes(NEW), 'fragment rewritten');
    assert.ok(!read(path.join(root, '.cfiwv', 'maps', 'dwc.yaml')).includes(OLD));

    // layout / view
    assert.deepStrictEqual(Object.keys(loadLayout(root).positions).sort(), [NEW, OTHER].sort());
    assert.deepStrictEqual(loadView(root).visible['1'], [NEW]);
    assert.deepStrictEqual(loadView(root).folded['1'], [OTHER], 'an untouched id stays');
    assert.strictEqual(loadView(root).compact['1'], false, 'the L2 view mode survives');

    // scenes / views / aliases
    assert.ok(read(scenesPath(root)).includes(NEW), 'scenes step syms rewritten');
    assert.ok(read(viewsPath(root)).includes(NEW), 'views node refs rewritten');
    assert.strictEqual(loadAliases(root).table.get('dwc.probe'), NEW, 'alias value rewritten');

    // the untouched neighbour is intact, and every touched file has a .bak
    assert.ok(read(groupsPath(root)).includes(OTHER));
    for (const change of report.changes) {
        const file = path.join(root, change.file);
        assert.ok(fs.existsSync(`${file}.bak`), `missing backup for ${change.file}`);
        assert.ok(read(`${file}.bak`).includes(OLD), `${change.file}.bak keeps the original`);
    }
    console.log('ok - exact relocation rewrites groups/fragments/layout/view/scenes/views/aliases');
}

// ---- 3. prefix relocation, and the trailing `/` boundary ------------------------------
{
    const root = fullMap();
    // A prefix without the trailing slash is refused outright.
    const refused = relocateSymbol(root, 'drivers/pci/controller/dwc', 'drivers/pci/controller/dwc2', true, { prefix: true });
    assert.match(refused.error, /以 \/ 结尾/, refused.error);

    const report = relocateSymbol(root, 'drivers/pci/controller/dwc/', 'drivers/pci/controller/dwc2/', true, { prefix: true });
    assert.strictEqual(report.error, undefined, report.error);
    assert.strictEqual(report.prefix, true);
    const doc = loadMapDoc(root).doc;
    assert.ok(doc.nodes.includes(NEW), `expected ${NEW} in ${JSON.stringify(doc.nodes)}`);
    assert.ok(!doc.nodes.includes(OLD));
    assert.ok(
        doc.nodes.includes(OTHER),
        'drivers/pci/ must never match the longer path drivers/pci2/host.c',
    );
    assert.ok(read(groupsPath(root)).includes(OTHER));
    assert.strictEqual(loadAliases(root).table.get('dwc.probe'), NEW);
    console.log('ok - prefix relocation requires the trailing / and never eats a longer path');
}

// ---- 4. `drivers/pci/` must not match `drivers/pci2/` ---------------------------------
{
    const root = makeRoot({
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            '  - function:drivers/pci/probe.c:run',
            '  - function:drivers/pci2/host.c:boot',
            '',
        ].join('\n'),
    });
    const report = relocateSymbol(root, 'drivers/pci/', 'drivers/pci/v2/', true, { prefix: true });
    assert.strictEqual(report.error, undefined, report.error);
    const doc = loadMapDoc(root).doc;
    assert.deepStrictEqual(doc.nodes, ['function:drivers/pci/v2/probe.c:run', 'function:drivers/pci2/host.c:boot']);
    console.log('ok - a prefix ending in / cannot corrupt a longer sibling path');
}

// ---- 5. refuses when the target id already exists -------------------------------------
{
    const root = fullMap();
    const before = read(groupsPath(root));
    const report = relocateSymbol(root, OLD, OTHER, true);
    assert.match(report.error, /已经存在/, report.error);
    assert.deepStrictEqual(report.changes, []);
    assert.strictEqual(read(groupsPath(root)), before, 'a refusal must not touch the map');

    // Same for a prefix move that would land on an existing id.
    const clash = makeRoot({
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            '  - function:src/a.c:run',
            '  - function:lib/a.c:run',
            '',
        ].join('\n'),
    });
    const clashReport = relocateSymbol(clash, 'src/', 'lib/', true, { prefix: true });
    assert.match(clashReport.error, /已经存在/, clashReport.error);
    console.log('ok - a relocation onto an existing id is refused');
}

// ---- 6. aliases are seen through and keep their authored form -----------------------
{
    const root = makeRoot({
        '.cfiwv/aliases.yaml': [`schema: ${ALIASES_SCHEMA}`, 'aliases:', `  dwc.probe: ${OLD}`, ''].join('\n'),
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            '  - $dwc.probe',
            `  - ${OLD}`,
            'symbols:',
            '  $dwc.probe:',
            '    label: 用别名写的',
            '',
        ].join('\n'),
    });
    const report = relocateSymbol(root, OLD, NEW, true);
    assert.strictEqual(report.error, undefined, report.error);
    const text = read(groupsPath(root));
    assert.ok(text.includes('$dwc.probe'), `the alias token keeps its authored form: ${text}`);
    assert.ok(text.includes(NEW), 'a spelled-out id is rewritten in place');
    assert.ok(!text.includes(OLD), 'no occurrence of the old id is left');
    assert.strictEqual(loadAliases(root).table.get('dwc.probe'), NEW, 'the alias value follows the id');
    const doc = loadMapDoc(root).doc;
    assert.deepStrictEqual(doc.nodes, [NEW], 'both the token and the spelled-out id resolve to the new id');
    console.log('ok - alias tokens survive the relocation and still resolve to the new id');
}

// ---- 7. doctor reports the three new stale-symbol codes -------------------------------
{
    const root = makeRoot({
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            '  - function:src/a.c:run',
            '',
        ].join('\n'),
        '.cfiwv/scenes.yaml': [
            'schema: cfiwv-scenes/2',
            'scenes:',
            '  - id: demo',
            '    frames:',
            '      - id: l0',
            '        level: 0',
            '        steps:',
            '          - title: 没了',
            '            syms: [function:src/gone.c:missing]',
            '',
        ].join('\n'),
        '.cfiwv/views.yaml': [
            'schema: cfiwv-views/1',
            'views:',
            '  - id: v1',
            '    title: 没了',
            '    level: 0',
            '    kind: sequence',
            '    nodes: [function:src/gone.c:missing]',
            '',
        ].join('\n'),
        '.cfiwv/aliases.yaml': [
            `schema: ${ALIASES_SCHEMA}`,
            'aliases:',
            '  gone: function:src/gone.c:missing',
            '',
        ].join('\n'),
    });
    const report = doctorMap(root);
    assert.ok(codes(report).includes('SCENE-STALE-SYM'), JSON.stringify(report.issues));
    assert.ok(codes(report).includes('VIEW-STALE-SYM'), JSON.stringify(report.issues));
    assert.ok(codes(report).includes('ALIAS-STALE-ID'), JSON.stringify(report.issues));
    assert.strictEqual(report.issues.filter((issue) => issue.severity === 'error').length, 0, 'these are warnings');
    console.log('ok - doctor reports SCENE-STALE-SYM / VIEW-STALE-SYM / ALIAS-STALE-ID');
}

// ---- 8. a healthy map stays clean -----------------------------------------------------
{
    const root = fullMap();
    const before = doctorMap(root).issues;
    relocateSymbol(root, OLD, NEW, true);
    const after = doctorMap(root).issues;
    assert.deepStrictEqual(
        after.filter((issue) => issue.code.endsWith('-STALE-SYM')),
        [],
        `relocating must not leave a stale symbol: ${JSON.stringify(after)}`,
    );
    assert.ok(before.every((issue) => !['SCENE-STALE-SYM', 'VIEW-STALE-SYM', 'ALIAS-STALE-ID'].includes(issue.code)));
    console.log('ok - a relocated map stays doctor-clean');
}

console.log('OK relocate');
