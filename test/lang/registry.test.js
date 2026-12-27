// test/lang/registry.test.js
// The registry is pure logic: extension -> adapter, selector generation, id factory.
// It must not depend on the extension host, so `vscode` is stubbed to an empty object.
const assert = require('assert');
const Module = require('module');

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
        return {};
    }
    return originalLoad.call(this, request, parent, isMain);
};

const { detectByFile, byLanguageId, forDocument, documentSelectors, includeGlobs, symbolId, allSupports } =
    require('../../src/lang/registry');

// --- extension detection -----------------------------------------------------
assert.strictEqual(detectByFile('a.cpp').id, 'cpp', 'cpp files map to the cpp adapter');
assert.strictEqual(detectByFile('A.HPP').id, 'cpp', 'extension matching is case-insensitive');
assert.strictEqual(detectByFile('a.ts').id, 'typescript', 'ts files map to the typescript adapter');
assert.strictEqual(detectByFile('a.TSX').id, 'typescript', 'tsx is typescript too, case-insensitively');
assert.strictEqual(detectByFile('a.js').id, 'typescript', 'javascript shares the typescript adapter');
assert.strictEqual(detectByFile('a.unknownext'), undefined, 'unknown extension has no adapter');
assert.strictEqual(detectByFile('Makefile'), undefined, 'a file without extension has no adapter');
console.log('ok - detectByFile maps extensions, case-insensitively, and refuses unknowns');

// --- language id detection ---------------------------------------------------
assert.strictEqual(byLanguageId('cpp').id, 'cpp');
assert.strictEqual(byLanguageId('nonsense'), undefined);
assert.strictEqual(forDocument({ languageId: 'cpp', fileName: 'whatever' }).id, 'cpp');
assert.strictEqual(forDocument({ languageId: 'plaintext', fileName: 'a.c' }).id, 'cpp', 'file name is the fallback');
console.log('ok - byLanguageId / forDocument prefer the language id and fall back to the file name');

// --- selector ---------------------------------------------------------------
const selectors = documentSelectors();
const languages = selectors.filter(s => typeof s === 'object' && s.language).map(s => s.language);
const patterns = selectors.filter(s => typeof s === 'object' && s.pattern).map(s => s.pattern);
assert.ok(languages.includes('cpp'), 'selector has the cpp language id');
assert.strictEqual(patterns.length, 1, 'exactly one pattern fallback entry');
assert.ok(patterns[0].endsWith('}'), 'pattern lists extensions');
assert.ok(patterns[0].includes('cpp'), 'pattern covers .cpp');
assert.ok(patterns[0].includes('ts'), 'pattern covers .ts');
console.log('ok - documentSelectors() has language entries plus one pattern fallback');

// --- static fact table is still C/C++ only ----------------------------------
const globs = includeGlobs();
assert.ok(globs.some(g => g.includes('c,cpp')), 'the fact table still includes C/C++');
assert.ok(!globs.some(g => g.includes('ts')), 'the fact table must not feed TypeScript to the C/C++ parsers');
console.log('ok - includeGlobs() stays C/C++ (tree-sitter parsers are C/C++)');

// --- id factory -------------------------------------------------------------
assert.strictEqual(symbolId('method', 'src/a.cpp', ['Cls', 'run']), 'method:src/a.cpp:Cls::run');
assert.strictEqual(symbolId('function', 'src/a.cpp'), 'function:src/a.cpp');
assert.strictEqual(symbolId('function', 'src\\a.cpp', []), 'function:src/a.cpp', 'paths are normalised to forward slashes');
console.log('ok - symbolId is the single id factory (ADR D8)');

// --- adapters are registered ------------------------------------------------
const ids = allSupports().map(s => s.id);
assert.ok(ids.includes('cpp'));
assert.ok(ids.includes('typescript'));
console.log('ok - registered adapters:', ids.join(', '));
