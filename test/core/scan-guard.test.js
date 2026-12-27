// Scan guards (src/core/scan.ts) and how facts reports them (src/core/facts.ts).
//
// What must hold:
//   1. the path-only pre-scan reads no file text — the CLI uses it for stamps, and reading
//      every file there just to throw the text away doubled the I/O of a build;
//   2. a file over `maxFileBytes` is skipped with a reason and is reported, never dropped
//      silently;
//   3. `truncated` still means "maxFiles cut", not "some file could not be read".
//
//   node test/run.js test/core/scan-guard.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fsp = require('fs/promises');

const { DEFAULT_MAX_FILE_BYTES, scanFiles, scanPaths } = require('../../src/core/scan.ts');
const { buildFacts } = require('../../src/core/facts.ts');
const { cppStatic } = require('../../src/parser/support.ts');

const repoRoot = path.resolve(__dirname, '../..');
const paths = { asAbsolutePath: (p) => path.join(repoRoot, p) };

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

const SMALL = 'int small_fn()\n{\n    return 1;\n}\n';
const BIG_UNIT = 'namespace big {\nclass Thing { public: void run(); int x_; };\nvoid Thing::run() { helper(); }\nint helper() { return 1; }\n}\n';

function makeFixture() {
    const root = tmpDir('cfiwv-scan-guard-');
    writeFile(root, 'small.cpp', SMALL);
    writeFile(root, 'big.cpp', BIG_UNIT.repeat(400)); // ~58 KiB
    writeFile(root, 'locked.cpp', 'int locked_fn() { return 2; }\n');
    return root;
}

(async () => {
    assert.strictEqual(DEFAULT_MAX_FILE_BYTES, 8 * 1024 * 1024, 'the default size cap is 8 MiB');

    const root = makeFixture();
    const bigBytes = fs.statSync(path.join(root, 'big.cpp')).size;

    // ---- 1. the path-only scan reads nothing ------------------------------------------
    const realOpen = fsp.open;
    const realReadFile = fsp.readFile;
    let opened = 0;
    let read = 0;
    fsp.open = (...args) => {
        opened++;
        return realOpen(...args);
    };
    fsp.readFile = (...args) => {
        read++;
        return realReadFile(...args);
    };
    let pathsOnly;
    try {
        pathsOnly = await scanPaths(root);
    } finally {
        fsp.open = realOpen;
        fsp.readFile = realReadFile;
    }
    assert.strictEqual(opened, 0, 'scanPaths must not open a source file');
    assert.strictEqual(read, 0, 'scanPaths must not read a source file');
    assert.deepStrictEqual(pathsOnly.files, [], 'a path-only scan carries no text');
    assert.deepStrictEqual(pathsOnly.paths, ['big.cpp', 'locked.cpp', 'small.cpp']);
    assert.deepStrictEqual(pathsOnly.skipped, [], 'a path-only scan reads nothing, so nothing is skipped');
    assert.strictEqual(pathsOnly.matched, 3);
    assert.strictEqual(pathsOnly.truncated, false);
    assert.strictEqual(pathsOnly.ignored, 0);

    // The same selection as scanFiles — only the text is missing.
    // chmod(000) is still readable as root and is not portable to Windows.
    const scanWithLockedFile = async (options) => {
        fsp.open = async (file, ...args) => {
            if (file === path.join(root, 'locked.cpp')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
            return realOpen(file, ...args);
        };
        try {
            return await scanFiles(root, options);
        } finally {
            fsp.open = realOpen;
        }
    };
    const full = await scanWithLockedFile();
    assert.deepStrictEqual(full.paths, pathsOnly.paths);
    assert.deepStrictEqual(full.files.map((f) => f.path), ['big.cpp', 'small.cpp']);
    assert.ok(full.files.every((f) => typeof f.text === 'string' && f.text.length > 0));
    // An unreadable file is reported as skipped by the reading scan only.
    assert.deepStrictEqual(full.skipped, [{ path: 'locked.cpp', reason: 'unreadable' }]);
    assert.strictEqual(full.truncated, false, 'an unreadable file is not a maxFiles truncation');

    // ---- 2. the size cap --------------------------------------------------------------
    const capped = await scanWithLockedFile({ maxFileBytes: 1024 });
    assert.deepStrictEqual(capped.files.map((f) => f.path), ['small.cpp']);
    assert.deepStrictEqual(capped.paths, ['big.cpp', 'locked.cpp', 'small.cpp'], 'paths keeps every selected file');
    assert.deepStrictEqual(capped.skipped, [
        { path: 'big.cpp', reason: 'too-large', bytes: bigBytes },
        { path: 'locked.cpp', reason: 'unreadable' },
    ]);
    assert.strictEqual(capped.truncated, false, 'a size skip is not a maxFiles truncation');
    assert.strictEqual(capped.matched, 3);

    const unlimited = await scanFiles(root, { maxFileBytes: Infinity });
    assert.ok(unlimited.files.some((f) => f.path === 'big.cpp'), 'Infinity disables the cap');

    const stillCapped = await scanFiles(root, { maxFiles: 1 });
    assert.strictEqual(stillCapped.truncated, true, 'maxFiles still truncates');
    assert.deepStrictEqual(stillCapped.paths, ['big.cpp']);

    // ---- 3. facts reports the skip ----------------------------------------------------
    const factsRoot = tmpDir('cfiwv-scan-guard-facts-');
    writeFile(factsRoot, 'small.cpp', SMALL);
    writeFile(factsRoot, 'big.cpp', BIG_UNIT.repeat(400));

    const bundle = await buildFacts({ root: factsRoot, paths, support: cppStatic, collect: { maxFileBytes: 1024 } });
    assert.deepStrictEqual(bundle.build.warnings.map((w) => w.code), ['SCAN-FILE-TOO-LARGE']);
    const detail = bundle.build.warnings[0].detail;
    assert.ok(detail.includes('big.cpp'), `the detail names the file: ${detail}`);
    assert.ok(detail.includes('1 KiB'), `the detail names the cap: ${detail}`);
    assert.ok(!bundle.graph.nodes.some((n) => n.file === 'big.cpp'), 'an over-cap file never reaches the graph');
    assert.ok(bundle.graph.nodes.some((n) => n.file === 'small.cpp'));

    // Everything over the cap: the "matched but nothing made it" warning says why.
    const allCapped = await buildFacts({ root: factsRoot, paths, support: cppStatic, collect: { maxFileBytes: 1 } });
    assert.deepStrictEqual(allCapped.build.warnings.map((w) => w.code), ['SCAN-UNREADABLE', 'SCAN-FILE-TOO-LARGE']);
    const unreadable = allCapped.build.warnings.find((w) => w.code === 'SCAN-UNREADABLE');
    assert.ok(unreadable.detail.includes('超出大小上限 2 个'), `SCAN-UNREADABLE says why: ${unreadable.detail}`);
    assert.strictEqual(allCapped.graph.stats.files, 0);

    // `.cfiwv/config.yaml` overrides the cap the same way maxFiles does.
    const configRoot = tmpDir('cfiwv-scan-guard-config-');
    writeFile(configRoot, 'small.cpp', SMALL);
    writeFile(configRoot, 'big.cpp', BIG_UNIT.repeat(400));
    writeFile(configRoot, '.cfiwv/config.yaml', 'maxFileBytes: 1024\n');
    const fromConfig = await buildFacts({ root: configRoot, paths, support: cppStatic });
    assert.deepStrictEqual(fromConfig.build.warnings.map((w) => w.code), ['SCAN-FILE-TOO-LARGE']);
    assert.ok(!fromConfig.graph.nodes.some((n) => n.file === 'big.cpp'));

    // A healthy build warns about nothing.
    const healthyRoot = tmpDir('cfiwv-scan-guard-healthy-');
    writeFile(healthyRoot, 'small.cpp', SMALL);
    const healthy = await buildFacts({ root: healthyRoot, paths, support: cppStatic });
    assert.deepStrictEqual(healthy.build.warnings, []);

    console.log('scan-guard.test.js: all assertions passed');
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
