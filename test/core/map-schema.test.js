// test/core/map-schema.test.js
// The authored `.cfiwv/*.yaml` files are checked against JSON Schemas in three places: the
// editor (`contributes.yamlValidation` -> media/schemas/*.json), `cfiwv map schema` and the
// extension host. What must hold:
//   1. the committed schema files are exactly what src/core/schemas.ts emits (no drift);
//   2. package.json contributes every schema, with the same globs;
//   3. this repository's own map files pass — the strongest drift guard there is;
//   4. the validator catches what a hand-written map gets wrong (typo'd key, wrong shape,
//      bad enum, wrong schema id) and picks the right `oneOf` branch for scenes v1/v2.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const { MAP_SCHEMAS, GROUPS_FILE_SCHEMA, SCENES_FILE_SCHEMA, VIEWS_FILE_SCHEMA } = require('../../src/core/schemas.ts');
const { validateAgainstSchema, validateMapFiles } = require('../../src/core/schemaCheck.ts');

const codes = (value, schema) => validateAgainstSchema(value, schema).map((violation) => violation.code);

// ---- 1 + 2. the emitted files and the contribution cannot drift -------------------------
{
    for (const entry of MAP_SCHEMAS) {
        const file = path.join(REPO, 'media', 'schemas', `${entry.name}.json`);
        assert.ok(fs.existsSync(file), `media/schemas/${entry.name}.json exists`);
        assert.strictEqual(
            fs.readFileSync(file, 'utf8'),
            `${JSON.stringify(entry.schema, null, 2)}\n`,
            `media/schemas/${entry.name}.json is what schemas.ts emits (run: node scripts/emit-schemas.cjs)`,
        );
    }
    const contributed = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).contributes.yamlValidation;
    assert.ok(Array.isArray(contributed), 'package.json contributes yamlValidation');
    for (const entry of MAP_SCHEMAS) {
        const match = contributed.find((item) => item.url === `./media/schemas/${entry.name}.json`);
        assert.ok(match, `package.json contributes ${entry.name}.json`);
        assert.deepStrictEqual(match.fileMatch, entry.fileMatch, `${entry.name} is contributed for ${entry.fileMatch.join(', ')}`);
    }
    assert.strictEqual(contributed.length, MAP_SCHEMAS.length, 'no schema is contributed that schemas.ts does not emit');
    console.log(`ok - ${MAP_SCHEMAS.length} schemas are emitted, committed and contributed in step`);
}

// ---- 3. this repository's own map files pass -------------------------------------------
{
    const issues = validateMapFiles(REPO);
    assert.deepStrictEqual(
        issues.map((issue) => `${issue.file} ${issue.path}: ${issue.detail}`),
        [],
        'the committed .cfiwv/*.yaml conform to the schemas',
    );
    console.log('ok - the repository map files conform to the schemas');
}

// ---- 4. the validator rejects what a hand-written map gets wrong -----------------------
{
    assert.deepStrictEqual(codes({ schema: 'cfiwv-groups/1' }, GROUPS_FILE_SCHEMA), [], 'a minimal map is valid');

    assert.deepStrictEqual(codes({}, GROUPS_FILE_SCHEMA), ['SCHEMA-REQUIRED'], 'schema is required');
    assert.deepStrictEqual(codes({ schema: 'cfiwv-groups/2' }, GROUPS_FILE_SCHEMA), ['SCHEMA-CONST'], 'a wrong schema id is caught');
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', nodes: 'function:a.c:run' }, GROUPS_FILE_SCHEMA),
        ['SCHEMA-TYPE'],
        'a scalar where a list belongs is caught',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', symbols: { 'function:a.c:run': { lable: 'typo' } } }, GROUPS_FILE_SCHEMA),
        ['SCHEMA-UNKNOWN-KEY'],
        'a typo inside an annotation is caught (the loader would silently drop it)',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', edges: [{ from: 'a', to: 'b', fromHandle: 'x' }] }, GROUPS_FILE_SCHEMA),
        ['SCHEMA-ENUM'],
        'an unknown port is caught',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', groups: [{ id: 'g', level: 4 }] }, GROUPS_FILE_SCHEMA),
        [],
        'a level >= 4 is valid (unbounded hierarchy)',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', groups: [{ id: 'g', level: 0 }] }, GROUPS_FILE_SCHEMA),
        ['SCHEMA-RANGE'],
        'a level < 1 is caught',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', groups: [{ id: 'g', level: 1 }] }, GROUPS_FILE_SCHEMA),
        [],
        'members may be omitted (the loader defaults to an empty list)',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', summary: 'x'.repeat(201) }, GROUPS_FILE_SCHEMA),
        ['SCHEMA-LENGTH'],
        'a summary over 200 characters is caught',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-groups/1', unknownSection: 1 }, GROUPS_FILE_SCHEMA),
        ['SCHEMA-UNKNOWN-KEY'],
        'an unknown top-level key is caught',
    );

    // scenes.yaml is one file with two live formats; the branch the document claims decides
    // which problems get reported.
    const v1 = { schema: 'cfiwv-scenes/1', scenes: [{ id: 's', beats: [{ title: 'b', syms: ['function:a.c:run'] }] }] };
    const v2 = { schema: 'cfiwv-scenes/2', scenes: [{ id: 's', frames: [{ id: 'f', level: 0, steps: [{ title: 't', syms: ['function:a.c:run'] }] }] }] };
    assert.deepStrictEqual(codes(v1, SCENES_FILE_SCHEMA), [], 'a v1 document is valid');
    assert.deepStrictEqual(codes(v2, SCENES_FILE_SCHEMA), [], 'a v2 document is valid');
    assert.deepStrictEqual(
        codes({ ...v2, scenes: [{ id: 's', frames: [{ id: 'f', level: 3, steps: [] }] }] }, SCENES_FILE_SCHEMA),
        ['SCHEMA-ITEMS'],
        'a v2 document is judged by the v2 branch (level 3 is valid, empty steps caught)',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-scenes/9', scenes: [] }, SCENES_FILE_SCHEMA),
        ['SCHEMA-ONEOF'],
        'a document that claims neither format gets one clear complaint',
    );

    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-views/1', views: [{ id: 'v', title: 't', level: 0, kind: 'sequence', nodes: [] }] }, VIEWS_FILE_SCHEMA),
        ['SCHEMA-ITEMS'],
        'a view without nodes is caught',
    );
    assert.deepStrictEqual(
        codes({ schema: 'cfiwv-views/1', views: [{ id: 'v 1', title: 't', level: 0, kind: 'sequence', nodes: ['a'] }] }, VIEWS_FILE_SCHEMA),
        ['SCHEMA-PATTERN'],
        'a view id with a space is caught',
    );
    console.log('ok - typos, wrong shapes and bad enums are caught; scenes v1/v2 pick their own branch');
}

// ---- 5. the subset validator itself ----------------------------------------------------
{
    assert.deepStrictEqual(codes('x', { type: ['string', 'number'] }), [], 'a type union accepts either');
    assert.deepStrictEqual(codes(3, { type: 'integer' }), [], 'an integer satisfies integer and number');
    assert.deepStrictEqual(codes(3.5, { type: 'integer' }), ['SCHEMA-TYPE'], 'a float is not an integer');
    assert.deepStrictEqual(codes([1, 2], { type: 'array', items: { type: 'string' } }), ['SCHEMA-TYPE', 'SCHEMA-TYPE'], 'items are validated one by one');
    assert.deepStrictEqual(codes({ a: 1 }, { type: 'object', properties: { a: { type: 'string' } } }), ['SCHEMA-TYPE'], 'a known property is validated');
    assert.deepStrictEqual(codes({ a: 1 }, { type: 'object', properties: { a: { type: 'number' } }, additionalProperties: true }), [], 'unknown keys pass when allowed');
    assert.deepStrictEqual(
        codes({ x: { y: 1 } }, { type: 'object', additionalProperties: { type: 'object', properties: { y: { type: 'string' } }, additionalProperties: false } }),
        ['SCHEMA-TYPE'],
        'a map of one shape checks every value, not just the named properties',
    );
    assert.deepStrictEqual(
        codes({ x: { z: 1 } }, { type: 'object', additionalProperties: { type: 'object', properties: { y: { type: 'string' } }, additionalProperties: false } }),
        ['SCHEMA-UNKNOWN-KEY'],
        'and an unknown key inside such a value is caught too',
    );
    assert.deepStrictEqual(codes(1, { oneOf: [{ type: 'string' }, { type: 'boolean' }] }), ['SCHEMA-ONEOF'], 'oneOf with no match reports once');
    assert.deepStrictEqual(codes('x', { oneOf: [{ type: 'string' }, { type: 'string' }] }), ['SCHEMA-ONEOF'], 'oneOf matching twice is a violation');
    console.log('ok - the validator implements the keyword subset the schemas use');
}
