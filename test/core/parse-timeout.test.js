// Parse budget (src/parser/index.ts): a file that never finishes parsing must be a clean,
// distinguishable skip — not a hung build, not a poisoned parser, not a poisoned parse cache.
//
// What must hold:
//   1. a parse over its time budget throws ParseTimeoutError, not the generic parse failure;
//   2. a genuine "tree-sitter returned no tree" failure stays a plain Error;
//   3. the shared per-language parser starts clean after a cancelled parse (web-tree-sitter
//      resumes where it stopped, which would parse the next file from this file's tail);
//   4. a timed-out file never enters the parse cache and the rest of the build survives.
//
//   node test/run.js test/core/parse-timeout.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    DEFAULT_PARSE_TIMEOUT_MS,
    ParseTimeoutError,
    hasCppFiles,
    languageFor,
    parseSource,
} = require('../../src/parser');
const loader = require('../../src/parser/loader.ts');
const { parserFor } = loader;
const { buildGraph } = require('../../src/graph/builder.ts');
const { buildFacts } = require('../../src/core/facts.ts');
const { cppStatic } = require('../../src/parser/support.ts');

const repoRoot = path.resolve(__dirname, '../..');
const paths = { asAbsolutePath: (p) => path.join(repoRoot, p) };

const BIG_UNIT = 'namespace big {\nclass Thing { public: void run(); int x_; };\nvoid Thing::run() { helper(); }\nint helper() { return 1; }\n}\n';
const SMALL = 'int small_fn()\n{\n    return 1;\n}\n';

const TMP_DIRS = [];
function tmpDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    TMP_DIRS.push(dir);
    return dir;
}

function writeFile(root, rel, text) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
}

(async () => {
    assert.strictEqual(DEFAULT_PARSE_TIMEOUT_MS, 10_000);

    const big = BIG_UNIT.repeat(14_000); // ~2 MiB: parses in ~500 ms, so a 1 ms budget always trips
    assert.ok(big.length > 1024 * 1024);

    // ---- 1. a parse over budget is a timeout, not a parse failure ---------------------
    let timeoutError;
    try {
        parseSource('big.cpp', big, 'cpp', { timeoutMs: 1 });
    } catch (err) {
        timeoutError = err;
    }
    assert.ok(timeoutError, 'a parse over its budget must throw instead of hanging');
    assert.ok(timeoutError instanceof ParseTimeoutError, `got ${timeoutError && timeoutError.name}`);
    assert.strictEqual(timeoutError.name, 'ParseTimeoutError');
    assert.strictEqual(timeoutError.filePath, 'big.cpp');
    assert.strictEqual(timeoutError.timeoutMs, 1);
    assert.match(timeoutError.message, /timed out after 1 ms: big\.cpp/);

    // ---- 2. a genuine "no tree" failure stays a plain Error ---------------------------
    // A parser with no grammar returns null from parse() without any budget involved.
    const parser = parserFor('cpp');
    const grammar = parser.language;
    parser.setLanguage(null);
    try {
        assert.throws(
            () => parseSource('x.cpp', 'int x;', 'cpp'),
            (err) => {
                assert.ok(!(err instanceof ParseTimeoutError), 'a parse failure must not look like a timeout');
                assert.strictEqual(err.name, 'Error');
                assert.strictEqual(err.message, 'tree-sitter failed to parse x.cpp');
                return true;
            },
        );
    } finally {
        parser.setLanguage(grammar);
    }

    // ---- 3. the shared parser is clean after a cancelled parse ------------------------
    const after = parseSource('small.cpp', SMALL, 'cpp');
    assert.strictEqual(after.filePath, 'small.cpp');
    assert.strictEqual(after.functions.length, 1, 'the next file must parse from its own start');
    assert.strictEqual(after.functions[0].name, 'small_fn');

    // No budget pressure: the same source parses normally.
    const withinBudget = parseSource('big.cpp', big, 'cpp', { timeoutMs: Infinity });
    assert.ok(withinBudget.types.length > 0);

    // ---- 4. a timed-out file never enters the parse cache -----------------------------
    const root = tmpDir('cfiwv-parse-timeout-');
    writeFile(root, 'huge.cpp', big);
    writeFile(root, 'small.cpp', SMALL);

    const support = {
        meta: cppStatic.meta,
        vocab: cppStatic.vocab,
        init: async () => {},
        unitResolver: (allPaths) => {
            const hasCpp = hasCppFiles(allPaths);
            return (file) => languageFor(file, hasCpp);
        },
        parse: (file, text, unit) =>
            parseSource(file, text, unit === 'c' ? 'c' : 'cpp', {
                timeoutMs: file === 'huge.cpp' ? 1 : DEFAULT_PARSE_TIMEOUT_MS,
            }),
        buildGraph: (sources, parsed) => buildGraph([...sources], parsed),
        isParsed: () => true,
    };

    const bundle = await buildFacts({ root, paths, support });
    assert.ok(!bundle.parsedCache.has('huge.cpp'), 'a timed-out file must not be cached');
    assert.strictEqual(bundle.parsedCache.size, 1);
    assert.strictEqual(bundle.build.parsed, 1);
    const failure = bundle.graph.stats.errors.find((entry) => entry.file === 'huge.cpp');
    assert.ok(failure, 'the timed-out file is reported in graph.stats.errors');
    assert.match(failure.error, /timed out after 1 ms: huge\.cpp/);
    assert.ok(
        bundle.graph.nodes.some((n) => n.file === 'small.cpp' && n.label === 'small_fn'),
        'the file parsed after the timeout is intact',
    );
    assert.ok(!bundle.graph.nodes.some((n) => n.file === 'huge.cpp'));

    console.log('parse-timeout.test.js: all assertions passed');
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
