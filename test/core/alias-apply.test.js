// test/core/alias-apply.test.js
// The alias table is read-side only on purpose (a save must never bake a `$name` into a
// file, or deleting the table could orphan an id). The cost of that invariant is that a
// hand-written `$rk_est_link` is expanded back to the full id by the first canvas save, so
// getting the short form *back* has to be an explicit command — `map alias apply` — and
// proposing names for ids that are quoted again and again has to be another one —
// `map alias suggest`.
//
// What must hold:
//   1. apply rewrites the raw text of every authored file to `$name`, and the map still
//      loads to exactly the same document;
//   2. apply is dry-run by default and idempotent (a second run reports zero changes);
//   3. the collision guard refuses an alias whose name is itself an id of the map;
//   4. suggest proposes a name for every id quoted >= 2 times and never for a one-off;
//   5. local/layout.json and local/view.json are never touched (nothing expands them).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    ALIASES_SCHEMA,
    DEFAULT_MIN_USES,
    aliasTargetFiles,
    applyAliasesToMap,
    shortNameFor,
    suggestAliases,
} = require('../../src/core/alias.ts');
const { loadAliases } = require('../../src/core/alias.ts');
const { loadMapDoc } = require('../../src/core/groups.ts');

const roots = [];
function makeRoot(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-alias-apply-'));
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
const ONCE = 'function:src/c.c:once';

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/** The parts of a loaded map that quote ids, so a rewrite can be proven lossless. */
function mapShape(root) {
    const doc = loadMapDoc(root).doc;
    return {
        nodes: doc.nodes,
        symbols: Object.keys(doc.symbols).sort(),
        members: doc.groups.map((group) => group.members),
        edges: doc.edges.map((edge) => `${edge.from}->${edge.to}`),
    };
}

// ---- 1 + 2. apply rewrites, is lossless, dry by default and idempotent ----------------
{
    const groups = [
        'schema: cfiwv-groups/1',
        'nodes:',
        `  - ${RUN}`,
        `  - ${AREA}`,
        `  - ${ONCE}`,
        'symbols:',
        `  ${RUN}:`,
        '    label: 跑一遍',
        'groups:',
        '  - id: block',
        '    members:',
        `      - ${RUN}`,
        `      - ${AREA}`,
        'edges:',
        `  - from: ${RUN}`,
        `    to: ${AREA}`,
        '',
    ].join('\n');
    const root = makeRoot({
        '.cfiwv/aliases.yaml': [`schema: ${ALIASES_SCHEMA}`, 'aliases:', `  a.run: ${RUN}`, `  b.area: ${AREA}`, ''].join('\n'),
        '.cfiwv/groups.yaml': groups,
        '.cfiwv/maps/mod.yaml': [
            'schema: cfiwv-fragment/1',
            'id: mod',
            'nodes:',
            `  - ${RUN}`,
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
            `              - ${RUN}`,
            '            flow:',
            `              - [${RUN}, ${AREA}]`,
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
            `      - ${RUN}`,
            `      - ${AREA}`,
            '',
        ].join('\n'),
        '.cfiwv/local/layout.json': JSON.stringify({ schema: 'cfiwv-layout/3', positions: { [RUN]: { x: 1, y: 2 } } }),
        '.cfiwv/local/view.json': JSON.stringify({ schema: 'cfiwv-view/1', visible: { 0: ['g-entry'] } }),
    });
    const before = mapShape(root);
    const aliasesBefore = read(root, '.cfiwv/aliases.yaml');
    const layoutBefore = read(root, '.cfiwv/local/layout.json');
    const viewBefore = read(root, '.cfiwv/local/view.json');

    // Dry run: reports every file it would touch and writes nothing.
    const dry = applyAliasesToMap(root);
    assert.strictEqual(dry.write, false, 'apply is a dry run unless --write');
    assert.ok(dry.total > 0, 'the dry run counts what it would rewrite');
    assert.deepStrictEqual(
        dry.changes.map((change) => change.file).sort(),
        ['.cfiwv/groups.yaml', '.cfiwv/maps/mod.yaml', '.cfiwv/scenes.yaml', '.cfiwv/views.yaml'],
        'every authored file that quotes an aliased id is reported',
    );
    assert.strictEqual(read(root, '.cfiwv/groups.yaml'), groups, 'a dry run leaves the file alone');

    // The real run.
    const applied = applyAliasesToMap(root, { write: true });
    assert.strictEqual(applied.write, true);
    assert.strictEqual(
        applied.total,
        dry.total,
        'the written run rewrites exactly what the dry run promised',
    );
    const written = read(root, '.cfiwv/groups.yaml');
    assert.ok(written.includes('$a.run') && written.includes('$b.area'), 'ids became $name');
    assert.ok(!written.includes(RUN) && !written.includes(AREA), 'no full id is left behind');
    assert.ok(written.includes(ONCE), 'an id without an alias is untouched');
    assert.ok(written.includes('  $a.run:\n'), 'a symbols: key is rewritten too');
    assert.ok(read(root, '.cfiwv/maps/mod.yaml').includes('$a.run'), 'fragments are rewritten');
    assert.ok(read(root, '.cfiwv/scenes.yaml').includes('[$a.run, $b.area]'), 'scene flow pairs are rewritten');
    assert.ok(read(root, '.cfiwv/views.yaml').includes('$a.run'), 'views are rewritten');
    assert.deepStrictEqual(mapShape(root), before, 'the map still loads to exactly the same document');
    assert.strictEqual(read(root, '.cfiwv/aliases.yaml'), aliasesBefore, 'the table itself is never rewritten');
    assert.strictEqual(read(root, '.cfiwv/local/layout.json'), layoutBefore, 'layout.json is left alone');
    assert.strictEqual(read(root, '.cfiwv/local/view.json'), viewBefore, 'view.json is left alone');
    assert.ok(
        !aliasTargetFiles(root).some((file) => file.includes(`${path.sep}local${path.sep}`)),
        'local/*.json is not a target: nothing on that path expands an alias',
    );
    console.log('ok - apply rewrites every authored file to $name and the map loads unchanged');
    console.log('ok - apply is dry-run by default and leaves layout.json / view.json alone');

    // Idempotent: nothing is left to rewrite.
    const again = applyAliasesToMap(root, { write: true });
    assert.strictEqual(again.total, 0, 'a second run has nothing left to do');
    assert.deepStrictEqual(again.changes, [], 'a second run reports no file');
    assert.strictEqual(read(root, '.cfiwv/groups.yaml'), written, 'a second run does not change the bytes');
    console.log('ok - apply is idempotent (the second run reports 0 changes)');
}

// ---- 3. the collision guard ---------------------------------------------------------
{
    const root = makeRoot({
        '.cfiwv/aliases.yaml': [`schema: ${ALIASES_SCHEMA}`, 'aliases:', `  foo: ${AREA}`, `  a.run: ${RUN}`, ''].join('\n'),
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            '  - foo', // a bare-word id that happens to be the alias name
            `  - ${RUN}`,
            `  - ${AREA}`,
            'edges:',
            `  - from: ${RUN}`,
            `    to: ${AREA}`,
            '',
        ].join('\n'),
    });
    const before = mapShape(root);
    const report = applyAliasesToMap(root, { write: true });

    assert.strictEqual(report.skipped.length, 1, 'exactly the colliding entry is skipped');
    assert.strictEqual(report.skipped[0].name, 'foo');
    assert.strictEqual(report.skipped[0].id, AREA);
    const text = read(root, '.cfiwv/groups.yaml');
    assert.ok(text.includes(AREA), 'the colliding alias is not applied');
    assert.ok(text.includes('  - foo\n'), 'the id that shares the alias name is left alone');
    assert.ok(text.includes('$a.run'), 'the other entries are still applied');
    assert.deepStrictEqual(mapShape(root), before, 'the map is unchanged');
    console.log('ok - an alias whose name is itself an id of the map is not applied');
}

// ---- 4. suggest ---------------------------------------------------------------------
{
    const root = makeRoot({
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            `  - ${RUN}`,
            `  - ${AREA}`,
            `  - ${ONCE}`,
            'symbols:',
            `  ${RUN}:`,
            '    label: 跑一遍',
            'edges:',
            `  - from: ${RUN}`,
            `    to: ${AREA}`,
            `  - from: ${AREA}`,
            `    to: ${RUN}`,
            '',
        ].join('\n'),
    });

    assert.strictEqual(DEFAULT_MIN_USES, 2, 'the default threshold is 2 (break-even at 96-char ids)');
    assert.strictEqual(shortNameFor(RUN), 'run', 'the segment after the last : when there is no scope');
    assert.strictEqual(shortNameFor(AREA), 'area', 'the last :: segment when the id has a scope');

    const report = suggestAliases(root);
    assert.strictEqual(report.write, false, 'suggest is a dry run unless --write');
    assert.strictEqual(report.minUses, 2);
    const byId = new Map(report.suggestions.map((item) => [item.id, item]));
    assert.ok(byId.has(RUN), 'an id quoted 4 times is proposed');
    assert.ok(byId.has(AREA), 'an id quoted 3 times is proposed');
    assert.ok(!byId.has(ONCE), 'an id quoted once is not proposed');
    assert.strictEqual(byId.get(RUN).name, 'run');
    assert.strictEqual(byId.get(AREA).name, 'area');
    assert.strictEqual(byId.get(RUN).uses, 4);
    assert.strictEqual(loadAliases(root).table.size, 0, 'a dry run writes no table');

    const strict = suggestAliases(root, { minUses: 5 });
    assert.deepStrictEqual(strict.suggestions, [], '--min-uses raises the bar');

    const written = suggestAliases(root, { write: true });
    assert.strictEqual(written.written, 2, 'both suggestions are appended');
    const table = loadAliases(root).table;
    assert.strictEqual(table.get('run'), RUN);
    assert.strictEqual(table.get('area'), AREA);
    assert.strictEqual(table.size, 2);

    // suggest -> apply is the whole loop, and it stays idempotent.
    const applied = applyAliasesToMap(root, { write: true });
    assert.ok(applied.total > 0, 'the freshly proposed names apply cleanly');
    assert.strictEqual(applyAliasesToMap(root, { write: true }).total, 0, 'and apply stays idempotent');
    assert.deepStrictEqual(
        suggestAliases(root).suggestions,
        [],
        'an id that already has an alias is never proposed again',
    );
    console.log('ok - suggest proposes names for ids quoted >= 2 times and never for a one-off');
}

// ---- 5. suggest never collides with itself or with an existing name -------------------
{
    const root = makeRoot({
        '.cfiwv/aliases.yaml': [`schema: ${ALIASES_SCHEMA}`, 'aliases:', `  area: ${ONCE}`, ''].join('\n'),
        '.cfiwv/groups.yaml': [
            'schema: cfiwv-groups/1',
            'nodes:',
            `  - ${AREA}`,
            `  - method:src/d.h:geo::Other::area`,
            'edges:',
            `  - from: ${AREA}`,
            `    to: method:src/d.h:geo::Other::area`,
            '',
        ].join('\n'),
    });
    const names = suggestAliases(root).suggestions.map((item) => item.name).sort();
    assert.deepStrictEqual(names, ['area2', 'area3'], 'a taken name gets a numeric suffix');
    console.log('ok - a proposed name never collides with the table or with another proposal');
}
