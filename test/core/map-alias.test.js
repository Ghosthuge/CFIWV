// test/core/map-alias.test.js
// Two things cut the tokens an author spends on `.cfiwv/*.yaml`:
//   - `.cfiwv/aliases.yaml`: a `$name` stands for a 36-character symbol id everywhere it is
//     quoted (nodes, symbols keys, members, edges, scene syms/flow, view nodes/lanes), and
//     one deep walk at the raw-YAML boundary of every loader expands it;
//   - derived annotation fields: `kind` / `file` / `className` are what the id already says,
//     so the loader fills them and the writer drops them.
// What must hold:
//   1. every loader sees through an alias (main file, fragment, scenes v1 + v2, views);
//   2. an unknown alias is not silently swallowed — it stays a broken id and is reported;
//   3. a writer never bakes an alias into a file, so deleting the table cannot orphan an id;
//   4. derived fields round-trip: authored values win, and the file stops repeating the id;
//   5. the alias module itself (names, keys, text scan, table errors).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const {
    aliasName,
    expandAliases,
    expandAliasesInText,
    loadAliases,
    ALIASES_SCHEMA,
} = require('../../src/core/alias.ts');
const { loadMapDoc, updateCanvasDoc } = require('../../src/core/groups.ts');
const { loadScenes } = require('../../src/core/scenes.ts');
const { loadScenes2 } = require('../../src/core/scenes2.ts');
const { loadViews } = require('../../src/core/views.ts');
const { validateMapFiles } = require('../../src/core/schemaCheck.ts');
const { derivedAnnotationFields } = require('../../src/core/sym.ts');

const roots = [];
function makeRoot(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-alias-'));
    roots.push(root);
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

const RUN = 'function:src/a.c:run';
const AREA = 'method:src/b.h:geo::Shape::area';
const HELPER = 'function:src/c.c:helper';

const ALIASES = [
    `schema: ${ALIASES_SCHEMA}`,
    'aliases:',
    `  a.run: ${RUN}`,
    `  b.area: ${AREA}`,
    `  c.helper: ${HELPER}`,
    '',
].join('\n');

// ---- 1. every loader sees through an alias ---------------------------------------------
{
    const root = makeRoot({
        '.cfiwv/aliases.yaml': ALIASES,
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            '  - $a.run',
            '  - $b.area',
            'includes:',
            '  - maps/mod.yaml',
            'symbols:',
            '  $a.run:',
            '    label: 跑一遍',
            'groups:',
            '  - id: block',
            '    level: 1',
            '    members:',
            '      - $a.run',
            '      - $b.area',
            'edges:',
            '  - from: $a.run',
            '    to: $b.area',
            '',
        ].join('\n'),
        '.cfiwv/maps/mod.yaml': [
            'schema: cfiwv-fragment/1',
            'id: mod',
            'nodes:',
            '  - $c.helper',
            '',
        ].join('\n'),
        '.cfiwv/scenes.yaml': [
            'schema: cfiwv-scenes/2',
            'scenes:',
            '  - id: s',
            '    frames:',
            '      - id: f',
            '        level: 0',
            '        steps:',
            '          - title: 一步',
            '            syms:',
            '              - $a.run',
            '              - $b.area',
            '            flow:',
            '              - [$a.run, $b.area]',
            '',
        ].join('\n'),
        '.cfiwv/views.yaml': [
            'schema: cfiwv-views/1',
            'views:',
            '  - id: v',
            '    title: 一张图',
            '    level: 0',
            '    kind: sequence',
            '    nodes:',
            '      - $a.run',
            '      - $b.area',
            '    edges:',
            '      - [$a.run, $b.area]',
            '    layout:',
            '      lanes:',
            '        - $a.run',
            '',
        ].join('\n'),
    });

    const loaded = loadMapDoc(root);
    assert.deepStrictEqual(loaded.errors, [], 'an aliased map composes without include errors');
    assert.deepStrictEqual(loaded.doc.nodes, [RUN, AREA, HELPER], 'nodes expand, fragment included');
    assert.ok(loaded.doc.symbols[RUN], 'a symbols: key written as an alias expands');
    assert.strictEqual(loaded.doc.symbols[RUN].label, '跑一遍', 'the annotation under an aliased key is kept');
    assert.deepStrictEqual(loaded.doc.groups[0].members, [RUN, AREA], 'group members expand');
    assert.deepStrictEqual(loaded.doc.edges.map((edge) => `${edge.from}->${edge.to}`), [`${RUN}->${AREA}`], 'edge endpoints expand');

    const scenes2 = loadScenes2(root).doc;
    const step = scenes2.scenes[0].frames[0].steps[0];
    assert.deepStrictEqual(step.syms, [RUN, AREA], 'a v2 step expands its syms');
    assert.deepStrictEqual(step.flow, [[RUN, AREA]], 'a v2 step expands its flow pairs');

    const views = loadViews(root).doc;
    const view = views.views[0];
    assert.deepStrictEqual(view.nodes, [RUN, AREA], 'a view expands its nodes');
    assert.deepStrictEqual(view.edges, [[RUN, AREA]], 'a view expands its edge pairs');
    assert.deepStrictEqual(view.layout.lanes, [RUN], 'a view expands its lanes');

    // v1 scenes go through the other loader; the same file must not need a second table.
    fs.writeFileSync(
        path.join(root, '.cfiwv', 'scenes.yaml'),
        [
            'schema: cfiwv-scenes/1',
            'scenes:',
            '  - id: s',
            '    beats:',
            '      - title: 一拍',
            '        syms:',
            '          - $a.run',
            '',
        ].join('\n'),
        'utf8',
    );
    assert.deepStrictEqual(loadScenes(root).doc.scenes[0].beats[0].syms, [RUN], 'a v1 beat expands its syms');

    assert.deepStrictEqual(
        validateMapFiles(root).map((issue) => issue.code),
        [],
        'an aliased map has no schema or alias issues',
    );
    console.log('ok - aliases expand in the map, its fragments, scenes v1/v2 and views');
}

// ---- 2. an unknown alias stays visible and is reported ---------------------------------
{
    const root = makeRoot({
        '.cfiwv/aliases.yaml': ALIASES,
        '.cfiwv/groups.yaml': ['schema: cfiwv-groups/1', 'nodes:', '  - $a.run', '  - $nope', ''].join('\n'),
    });
    const loaded = loadMapDoc(root);
    assert.deepStrictEqual(loaded.doc.nodes, [RUN, '$nope'], 'an unknown token is left exactly as written');
    const codes = validateMapFiles(root).map((issue) => issue.code);
    assert.deepStrictEqual(codes, ['ALIAS-UNKNOWN', 'ALIAS-UNUSED', 'ALIAS-UNUSED'], 'unknown is an error, unused entries are warnings');
    const unknown = validateMapFiles(root).find((issue) => issue.code === 'ALIAS-UNKNOWN');
    assert.strictEqual(unknown.file, '.cfiwv/groups.yaml', 'the file that used the token is named');
    console.log('ok - an unknown alias is reported instead of silently becoming a node');
}

// ---- 3. a writer never bakes an alias into a file --------------------------------------
{
    const root = makeRoot({
        '.cfiwv/aliases.yaml': ALIASES,
        '.cfiwv/groups.yaml': ['schema: cfiwv-groups/1', 'nodes:', '  - $a.run', 'symbols:', '  $a.run:', '    label: 跑一遍', ''].join('\n'),
    });
    updateCanvasDoc(root, (doc) => {
        doc.nodes.push(AREA);
        return true;
    });
    const text = fs.readFileSync(path.join(root, '.cfiwv', 'groups.yaml'), 'utf8');
    assert.ok(!text.includes('$a.run'), 'the saved file spells ids out');
    assert.ok(text.includes(RUN) && text.includes(AREA), 'both ids are written in full');
    assert.ok(
        fs.readFileSync(path.join(root, '.cfiwv', 'aliases.yaml'), 'utf8').includes('a.run'),
        'the table itself is never rewritten by a canvas save',
    );
    assert.deepStrictEqual(loadMapDoc(root).doc.nodes, [RUN, AREA], 'the map still loads after the save');
    console.log('ok - a canvas save writes full ids and leaves the table alone');
}

// ---- 4. derived annotation fields round-trip -------------------------------------------
{
    assert.deepStrictEqual(derivedAnnotationFields(RUN), { kind: 'function', file: 'src/a.c' });
    assert.deepStrictEqual(derivedAnnotationFields(AREA), { kind: 'method', file: 'src/b.h', className: 'Shape' });
    assert.deepStrictEqual(derivedAnnotationFields('group:core'), {}, 'a group ref derives nothing');
    assert.deepStrictEqual(derivedAnnotationFields('core'), {}, 'a bare word derives nothing');

    const root = makeRoot({
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            `  - ${RUN}`,
            `  - ${AREA}`,
            'symbols:',
            `  ${RUN}:`,
            '    line: 12',
            `  ${AREA}:`,
            '    className: HandWritten',
            '    note: 人写的',
            '',
        ].join('\n'),
    });
    const loaded = loadMapDoc(root).doc;
    assert.deepStrictEqual(loaded.symbols[RUN], { kind: 'function', file: 'src/a.c', line: 12 }, 'missing fields are derived');
    assert.strictEqual(loaded.symbols[AREA].className, 'HandWritten', 'an authored className is never overwritten');
    assert.strictEqual(loaded.symbols[AREA].kind, 'method', 'the rest is still derived');

    updateCanvasDoc(root, (doc) => {
        doc.symbols[RUN].note = '加一句';
        return true;
    });
    const written = yaml.load(fs.readFileSync(path.join(root, '.cfiwv', 'groups.yaml'), 'utf8'));
    assert.deepStrictEqual(written.symbols[RUN], { note: '加一句', line: 12 }, 'derived fields are dropped, authored ones stay');
    assert.deepStrictEqual(written.symbols[AREA], { className: 'HandWritten', note: '人写的' }, 'a field that differs from the derived one is kept');
    assert.deepStrictEqual(loadMapDoc(root).doc.symbols[RUN], { kind: 'function', file: 'src/a.c', line: 12, note: '加一句' }, 'the next load is identical');
    console.log('ok - kind/file/className are derived on load and dropped on write');
}

// ---- 5. the alias module itself --------------------------------------------------------
{
    assert.strictEqual(aliasName('$a.run'), 'a.run');
    assert.strictEqual(aliasName('$100'), undefined, 'a name cannot start with a digit');
    assert.strictEqual(aliasName('a.run'), undefined, 'the sigil is what makes it a token');
    assert.strictEqual(aliasName(' $a.run '), 'a.run', 'a quoted token with spaces still counts');

    const table = new Map([['a', 'function:src/a.c:run'], ['a.b', 'function:src/b.c:run']]);
    const used = new Set();
    assert.deepStrictEqual(
        expandAliases({ nodes: ['$a'], symbols: { '$a.b': { label: 'x' } }, keep: '$nope' }, table, used),
        { nodes: ['function:src/a.c:run'], symbols: { 'function:src/b.c:run': { label: 'x' } }, keep: '$nope' },
        'arrays, values and object keys expand; an unknown token is untouched',
    );
    assert.deepStrictEqual([...used].sort(), ['a', 'a.b'], 'the used names are reported');
    assert.deepStrictEqual(expandAliases(['$a'], new Map()), ['$a'], 'no table means no work at all');

    assert.strictEqual(
        expandAliasesInText('syms: [$a, $a.b, $ab]', table),
        'syms: [function:src/a.c:run, function:src/b.c:run, $ab]',
        'the text scan does not let $a eat the start of $a.b or $ab',
    );

    const broken = makeRoot({
        '.cfiwv/aliases.yaml': [
            `schema: ${ALIASES_SCHEMA}`,
            'aliases:',
            '  9bad: function:src/a.c:run',
            '  ok: $other',
            '  empty: ""',
            '',
        ].join('\n'),
    });
    assert.deepStrictEqual(
        loadAliases(broken).issues.map((issue) => issue.code),
        ['ALIAS-BAD-NAME', 'ALIAS-CHAIN', 'ALIAS-BAD-ID'],
        'a bad name, a chained alias and an empty id are each reported',
    );
    assert.strictEqual(loadAliases(broken).table.size, 0, 'nothing invalid enters the table');
    assert.deepStrictEqual(loadAliases(makeRoot({})).issues, [], 'a workspace without the file has no issues');

    const wrongSchema = makeRoot({ '.cfiwv/aliases.yaml': 'schema: cfiwv-aliases/2\naliases: {}\n' });
    assert.deepStrictEqual(loadAliases(wrongSchema).issues.map((issue) => issue.code), ['ALIAS-SCHEMA']);
    console.log('ok - names, keys, the text scan and table errors behave');
}
