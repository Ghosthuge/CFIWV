// TypeScript/JavaScript adapter checks (src/lang/typescript.ts) — no VS Code session.
//
//     node test/run.js test/lang/typescript.test.js
//
// The adapter imports 'vscode' at load time, so a minimal stub is installed on
// Module._load before it is required (same approach as test/core/wiring.test.js).
// The provider is faked at the boundary: `vscode.commands.executeCommand` returns the
// DocumentSymbol tree the language server would return, and nothing below it is mocked.
'use strict';

// --- vscode stub: the adapter only calls `commands.executeCommand`. ----------------
const vscodeStub = { commands: { executeCommand: async () => [] } };
const load = require('module')._load;
require('module')._load = function (request, parent, isMain) {
    if (request === 'vscode') {
        return vscodeStub;
    }
    return load.call(this, request, parent, isMain);
};

const assert = require('assert');
const { typescriptSupport } = require('../../src/lang/typescript');

let passed = 0;
async function okAsync(name, fn) {
    try {
        await fn();
    } catch (err) {
        console.error(`FAIL ${name}: ${err.message}`);
        process.exit(1);
    }
    passed++;
    console.log(`ok - ${name}`);
}

// --- fixture: one class with a property and a method, a free function, an arrow ----
//    and a plain data constant (which must never be listed as a function).
const SOURCE = [
    'export class Cls {', //                           0
    '    value = 1;', //                               1
    '', //                                             2
    '    method(): void {', //                         3
    '        return;', //                              4
    '    }', //                                        5
    '}', //                                            6
    '', //                                             7
    'export function helper(): void {', //             8
    '    return;', //                                  9
    '}', //                                            10
    '', //                                             11
    'export const arrow = (x: number) => x * 2;', //    12
    '', //                                             13
    'const count = 42;', //                            14
];

function range(start, end) {
    return { start: { line: start, character: 0 }, end: { line: end, character: 0 } };
}

function makeDocument() {
    const uri = { fsPath: '/root/proj/src/example.ts', scheme: 'file' };
    return {
        uri,
        lineCount: SOURCE.length,
        lineAt: (i) => ({ text: SOURCE[i] }),
    };
}

const SYMBOLS = [
    {
        name: 'Cls',
        kind: 4, // Class
        range: range(0, 6),
        selectionRange: range(0, 0),
        children: [
            { name: 'value', kind: 6, range: range(1, 1), selectionRange: range(1, 1), children: [] },
            { name: 'method', kind: 5, range: range(3, 5), selectionRange: range(3, 3), children: [] },
        ],
    },
    { name: 'helper', kind: 11, range: range(8, 10), selectionRange: range(8, 8), children: [] },
    // TS reports an arrow function assigned to a binding as Variable (12), not Function (11).
    { name: 'arrow', kind: 12, range: range(12, 12), selectionRange: range(12, 12), children: [] },
    { name: 'count', kind: 12, range: range(14, 14), selectionRange: range(14, 14), children: [] },
];

const REL = 'src/example.ts';

(async () => {
    // --- 1. a class method resolves to a `method:` id, with its class. -------------
    await okAsync('resolveAt: method body -> method:Cls::method with className', async () => {
        vscodeStub.commands.executeCommand = async () => SYMBOLS;
        const result = await typescriptSupport.resolveAt(makeDocument(), REL, 4);
        assert.strictEqual(result.source, 'symbols');
        assert.strictEqual(result.focus.sym, 'method:src/example.ts:Cls::method');
        assert.strictEqual(result.focus.className, 'Cls');
        assert.strictEqual(result.focus.kind, 'method');
        assert.strictEqual(result.focus.qname, 'Cls::method');
        assert.strictEqual(result.focus.label, 'Cls::method');
        // The focus reports the definition line (1-based), not the cursor line.
        assert.strictEqual(result.focus.line, 4);
        assert.strictEqual(result.focus.file, REL);
    });

    // --- 2. a class property is not a function: the adapter refuses. ---------------
    await okAsync('resolveAt: class property -> not-a-function', async () => {
        vscodeStub.commands.executeCommand = async () => SYMBOLS;
        const result = await typescriptSupport.resolveAt(makeDocument(), REL, 1);
        assert.deepStrictEqual(result, { reason: 'not-a-function' });
    });

    await okAsync('resolveAt: blank line inside the class -> not-a-function', async () => {
        vscodeStub.commands.executeCommand = async () => SYMBOLS;
        const result = await typescriptSupport.resolveAt(makeDocument(), REL, 2);
        assert.deepStrictEqual(result, { reason: 'not-a-function' });
    });

    // --- 3. provider failures are reported, never papered over with text. ----------
    await okAsync('resolveAt: provider throws -> provider-error', async () => {
        vscodeStub.commands.executeCommand = async () => {
            throw new Error('no symbol provider');
        };
        const result = await typescriptSupport.resolveAt(makeDocument(), REL, 4);
        assert.deepStrictEqual(result, { reason: 'provider-error' });
    });

    await okAsync('resolveAt: provider returns no array -> no-provider', async () => {
        vscodeStub.commands.executeCommand = async () => undefined;
        const result = await typescriptSupport.resolveAt(makeDocument(), REL, 4);
        assert.deepStrictEqual(result, { reason: 'no-provider' });
    });

    await okAsync('resolveAt: provider returns an empty tree -> not-a-function', async () => {
        vscodeStub.commands.executeCommand = async () => [];
        const result = await typescriptSupport.resolveAt(makeDocument(), REL, 4);
        assert.deepStrictEqual(result, { reason: 'not-a-function' });
    });

    // --- 4. arrow functions (Variable kind) are functions, not variables. ----------
    await okAsync('resolveAt: arrow binding (Variable kind) -> function:arrow', async () => {
        vscodeStub.commands.executeCommand = async () => SYMBOLS;
        const result = await typescriptSupport.resolveAt(makeDocument(), REL, 12);
        assert.strictEqual(result.focus.sym, 'function:src/example.ts:arrow');
        assert.strictEqual(result.focus.label, 'arrow');
        assert.strictEqual(result.focus.kind, 'function');
        assert.strictEqual(result.focus.className, undefined);
        assert.strictEqual(result.focus.line, 13);
    });

    // --- 5. the CodeLens list: methods and functions, one entry each, right lines. -
    await okAsync('listFunctions: method + function + arrow, plain data constant skipped', async () => {
        vscodeStub.commands.executeCommand = async () => SYMBOLS;
        const entries = await typescriptSupport.listFunctions(makeDocument());
        assert.deepStrictEqual(entries, [
            { label: 'Cls::method', line: 3, kind: 'method', qname: 'Cls::method' },
            { label: 'helper', line: 8, kind: 'function', qname: 'helper' },
            { label: 'arrow', line: 12, kind: 'function', qname: 'arrow' },
        ]);
        // `const count = 42` is classified Variable too, but its initializer is not callable.
        assert.strictEqual(entries.some((entry) => entry.qname === 'count'), false);
    });

    await okAsync('listFunctions: provider failure -> empty list', async () => {
        vscodeStub.commands.executeCommand = async () => {
            throw new Error('no symbol provider');
        };
        assert.deepStrictEqual(await typescriptSupport.listFunctions(makeDocument()), []);
    });

    await okAsync('listFunctions: provider returns no array -> empty list', async () => {
        vscodeStub.commands.executeCommand = async () => undefined;
        assert.deepStrictEqual(await typescriptSupport.listFunctions(makeDocument()), []);
    });

    // --- 6. the declared surface matches the contract. -----------------------------
    await okAsync('support: id, extensions and languageIds', async () => {
        assert.strictEqual(typescriptSupport.id, 'typescript');
        assert.deepStrictEqual(typescriptSupport.extensions, [
            '.ts',
            '.tsx',
            '.mts',
            '.cts',
            '.js',
            '.jsx',
            '.mjs',
            '.cjs',
        ]);
        assert.deepStrictEqual(typescriptSupport.languageIds, [
            'typescript',
            'typescriptreact',
            'javascript',
            'javascriptreact',
        ]);
        assert.strictEqual(typeof typescriptSupport.resolveAt, 'function');
        assert.strictEqual(typeof typescriptSupport.listFunctions, 'function');
    });

    console.log(`lang/typescript: all ${passed} checks passed`);
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
