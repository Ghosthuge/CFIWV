// Incremental facts tests (src/core/facts.ts + src/core/store.ts).
// The user-visible promise: after the first `cfiwv index`, editing one file must
// re-parse one file — not the whole workspace. These tests pin that down.
//
//   node test/run.js test/core/incremental.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildFacts } = require('../../src/core/facts.ts');
const { cppStatic } = require('../../src/parser/support.ts');
const { gitStatus } = require('../../src/core/git.ts');
const { loadParsedCache, saveParsedCache, workspacePaths } = require('../../src/core/store.ts');

const repoRoot = path.resolve(__dirname, '../..');
const paths = { asAbsolutePath: (p) => path.join(repoRoot, p) };

let passed = 0;
async function ok(name, fn) {
    try {
        await fn();
    } catch (err) {
        console.error(`FAIL ${name}: ${err.message}`);
        process.exit(1);
    }
    passed++;
    console.log(`ok - ${name}`);
}

function workspace() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-incr-'));
    const write = (rel, text) => {
        const abs = path.join(root, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, text);
    };
    write('a.cpp', 'int alpha() { return 1; }\n');
    write('b.cpp', 'int beta() { return 2; }\n');
    write('include/c.h', 'int gamma();\n');
    return { root, write };
}

(async () => {
    const ws = workspace();
    const opts = { root: ws.root, subject: 'incr', paths, support: cppStatic, collect: {} };

    const cold = await buildFacts(opts);
    await ok('cold build parses every file', () => {
        assert.strictEqual(cold.build.parsed, 3, `parsed=${cold.build.parsed}`);
        assert.strictEqual(cold.build.reused, 0);
        assert.strictEqual(Object.keys(cold.stamps).length, 3);
    });

    await ok('a persisted parse cache alone lets a rebuild reuse every file', async () => {
        const again = await buildFacts({ ...opts, incremental: { parsedCache: cold.parsedCache } });
        assert.strictEqual(again.build.parsed, 0, `parsed=${again.build.parsed}`);
        assert.strictEqual(again.build.reused, 3);
    });

    ws.write('b.cpp', 'int beta() { return 22; }\nint beta2() { return 23; }\n');
    const incr = await buildFacts({
        ...opts,
        incremental: { previousStamps: cold.stamps, parsedCache: cold.parsedCache, dirty: [] },
    });
    await ok('editing one file re-parses one file', () => {
        assert.strictEqual(incr.build.parsed, 1, `parsed=${incr.build.parsed}`);
        assert.strictEqual(incr.build.reused, 2, `reused=${incr.build.reused}`);
        assert.notStrictEqual(incr.build.scanMs + incr.build.parseMs + incr.build.graphMs, NaN);
    });

    await ok('the rebuild reflects the new source', () => {
        const names = incr.graph.nodes.map((n) => n.label || n.name);
        assert(names.some((n) => String(n).includes('beta2')), 'beta2 missing from the graph');
    });

    await ok('a git-dirty file is re-parsed even when its stamps did not change', async () => {
        const forced = await buildFacts({
            ...opts,
            incremental: { previousStamps: incr.stamps, parsedCache: incr.parsedCache, dirty: ['a.cpp'] },
        });
        assert.strictEqual(forced.build.parsed, 1, `parsed=${forced.build.parsed}`);
        assert.strictEqual(forced.build.reused, 2);
    });

    await ok('deleting a file drops it from the cache and the graph', async () => {
        fs.rmSync(path.join(ws.root, 'include/c.h'));
        const after = await buildFacts({
            ...opts,
            incremental: { previousStamps: incr.stamps, parsedCache: incr.parsedCache, dirty: [] },
        });
        assert.strictEqual(after.build.parsed, 0, `parsed=${after.build.parsed}`);
        assert.strictEqual(after.build.reused, 2);
        assert(!Object.keys(after.parsedCache).includes('include/c.h'));
    });

    await ok('save/loadParsedCache round-trips through .cfiwv/cache/parsed.json', async () => {
        const wp = workspacePaths(ws.root);
        const saved = saveParsedCache(wp, incr.parsedCache);
        assert.strictEqual(saved, true);
        const loaded = loadParsedCache(wp, cppStatic.isParsed);
        assert(loaded, 'parsed cache not loaded');
        assert.strictEqual(loaded.size, 3);
        const entry = loaded.get('b.cpp');
        assert(entry && typeof entry.hash === 'string', 'entry shape changed');
    });

    await ok('a persisted entry that is not a parse result is dropped, not handed to the builder', () => {
        const wp = workspacePaths(ws.root);
        const doc = JSON.parse(fs.readFileSync(wp.parsedFile, 'utf8'));
        const real = doc.parsed['b.cpp'];
        // Same filePath/hash/language as a real result, but none of the collections the builder
        // reads: core cannot tell, so the adapter's guard has to.
        doc.parsed['b.cpp'] = { filePath: 'b.cpp', hash: real.hash, language: 'cpp', hasErrors: false };
        // ...and an entry whose collections exist but hold something the builder would crash on.
        doc.parsed['a.cpp'] = { ...real, filePath: 'a.cpp', functions: [null], includes: [null] };
        fs.writeFileSync(wp.parsedFile, JSON.stringify(doc), 'utf8');
        const loaded = loadParsedCache(wp, cppStatic.isParsed);
        assert.strictEqual(loaded.size, 1, 'both unusable entries must be dropped so the files are re-parsed');
    });

    await ok('gitStatus is undefined outside a git work tree', () => {
        assert.strictEqual(gitStatus(ws.root), undefined);
    });

    await ok('gitStatus reports this repository and its dirty files', () => {
        const status = gitStatus(repoRoot);
        assert(status, 'gitStatus(repoRoot) is undefined');
        assert.strictEqual(typeof status.head, 'string');
        assert(Array.isArray(status.dirty));
    });

    fs.rmSync(ws.root, { recursive: true, force: true });
    console.log(`incremental: ${passed} checks passed`);
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
