// .gitignore support tests (src/core/ignore.ts and the scanner hook).
// The scan must skip what git would not show you: with 16k C/C++ files in
// a large project and 11.5k of them under tmp/, ignoring rules are the difference
// between a 30 s and a sub-second scan.
//
//   node test/run.js test/core/ignore.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { IgnoreMatcher, parseIgnoreRule, translateGitignorePattern } = require('../../src/core/ignore.ts');
const { scanFiles } = require('../../src/core/scan.ts');

let passed = 0;
function ok(name, fn) {
    try {
        fn();
    } catch (err) {
        console.error(`FAIL ${name}: ${err.message}`);
        process.exit(1);
    }
    passed++;
    console.log(`ok - ${name}`);
}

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

// ---- pattern translation ----------------------------------------------------

ok('* matches the basename only', () => {
    assert(translateGitignorePattern('*.o').includes('[^/]*'));
    const m = new IgnoreMatcher();
    m.addLines('', '*.o');
    assert.strictEqual(m.isIgnored('a.o', false), true);
    assert.strictEqual(m.isIgnored('dir/b.o', false), true);
    assert.strictEqual(m.isIgnored('a.cpp', false), false);
});

ok('** crosses directories', () => {
    const m = new IgnoreMatcher();
    m.addLines('', 'build/**/*.o');
    assert.strictEqual(m.isIgnored('build/x.o', false), true);
    assert.strictEqual(m.isIgnored('build/a/b/x.o', false), true);
    assert.strictEqual(m.isIgnored('src/x.o', false), false);
});

ok('a pattern with a slash is anchored at the rules directory', () => {
    const m = new IgnoreMatcher();
    m.addLines('', 'tmp/*');
    assert.strictEqual(m.isIgnored('tmp/x.c', false), true);
    assert.strictEqual(m.isIgnored('a/tmp/x.c', false), false);
});

ok('a nested rules file only applies below itself', () => {
    const m = new IgnoreMatcher();
    m.addLines('src', '*.gen.c');
    assert.strictEqual(m.isIgnored('src/x.gen.c', false), true);
    assert.strictEqual(m.isIgnored('src/deep/x.gen.c', false), true);
    assert.strictEqual(m.isIgnored('other/x.gen.c', false), false);
});

ok('last matching rule wins, including re-includes', () => {
    const m = new IgnoreMatcher();
    m.addLines('', '*.o\n!keep.o');
    assert.strictEqual(m.isIgnored('a.o', false), true);
    assert.strictEqual(m.isIgnored('keep.o', false), false);
});

ok('a trailing slash matches directories only', () => {
    const m = new IgnoreMatcher();
    m.addLines('', 'out/');
    assert.strictEqual(m.isIgnored('out', true), true);
    assert.strictEqual(m.isIgnored('out', false), false);
    assert.strictEqual(m.isIgnored('a/out', true), true);
});

ok('comments, blank lines and escaped # are handled', () => {
    const m = new IgnoreMatcher();
    m.addLines('', '# comment\n\n\\#hash\n');
    assert.strictEqual(m.isIgnored('#hash', false), true);
    assert.strictEqual(m.size, 1);
    assert.strictEqual(parseIgnoreRule('', '# comment'), undefined);
    assert.strictEqual(parseIgnoreRule('', '   '), undefined);
});

(async () => {
    await okAsync('the scanner skips ignored files and reports the count', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-ignore-'));
        const write = (rel, text) => {
            const abs = path.join(root, rel);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, text);
        };
        write('.gitignore', 'tmp/\n*.log\n');
        write('a.cpp', 'int a();\n');
        write('tmp/b.cpp', 'int b();\n');
        write('debug.log', 'x\n');
        write('sub/.gitignore', '*.gen.cpp\n');
        write('sub/c.cpp', 'int c();\n');
        write('sub/d.gen.cpp', 'int d();\n');

        const res = await scanFiles(root, {});
        assert.deepStrictEqual(
            res.files.map((f) => f.path).sort(),
            ['a.cpp', 'sub/c.cpp'],
        );
        assert(res.ignored >= 3, `ignored=${res.ignored}`);

        const all = await scanFiles(root, { respectGitignore: false });
        assert.strictEqual(all.files.length, 4);
        fs.rmSync(root, { recursive: true, force: true });
    });
    console.log(`ignore: ${passed} checks passed`);
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
