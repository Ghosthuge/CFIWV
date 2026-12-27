// test/core/size-probe.test.js
// `src/core/sizeProbe.ts`: the census that used to be checkout-only
// (`scripts/canvas-size-probe.cjs`) now ships with the plugin, so an installed extension can
// answer "how big is this repo" without a checkout. Contract under test: only source files
// count, build/vendor/VCS directories and symlinks stay out, both histograms are ordered by
// count, the tier thresholds match `references/02-规模与预算.md`, the printer names the tier,
// and a refusal never echoes the caller's path back.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { probeSize, formatSizeProbe } = require('../../src/core/sizeProbe.ts');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-size-probe-'));
const TREE = path.join(TMP, 'tree');

function write(rel, text = 'int x;\n') {
    const file = path.join(TREE, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
}

write('src/a.c');
write('src/b.cpp');
write('src/extra.c');
write('src/nested/c.h');
write('lib/d.ts');
write('main.py'); // a file directly under the root still counts (no top dir)
write('docs/readme.md'); // not a source extension
write('build/gen.c'); // build output
write('node_modules/dep/x.c'); // dependency
write('third_party/lib/y.c'); // vendored
write('.git/objects/ab/cdef.c'); // VCS metadata
try {
    fs.symlinkSync(path.join(TREE, 'src'), path.join(TREE, 'link'));
} catch {
    // A filesystem without symlinks can still run the rest of the contract.
}

const probe = probeSize(TREE);
assert.strictEqual(probe.ok, true, 'a plain source tree is probed');
const result = probe.result;

// 4 under src (a.c, b.cpp, extra.c, nested/c.h) + lib/d.ts + main.py.
assert.strictEqual(result.files, 6, `source files: ${result.files}`);
assert.deepStrictEqual(result.topDirs, ['docs', 'lib', 'src'], 'every top-level dir is listed, ignored ones are not');
assert.deepStrictEqual(
    result.byTopDir.map((item) => [item.dir, item.files]),
    [['src', 4], ['lib', 1], ['docs', 0]],
    'byTopDir is ordered by count; the symlinked dir never appears',
);
assert.deepStrictEqual(
    result.byExt.map((item) => [item.ext, item.files]),
    [['c', 2], ['cpp', 1], ['h', 1], ['py', 1], ['ts', 1]],
    'byExt is ordered by count, then by extension',
);
assert.strictEqual(result.tier.id, 'small', '6 files is the small tier');
assert.strictEqual(result.tier.label, '小');
assert.deepStrictEqual(result.tier.ranges, { L2: '2–4', L1: '4–8', L0: '15–30', EDGE: '15–40' });

const text = formatSizeProbe(result);
assert.ok(/源文件\s+6 个/.test(text), text);
assert.ok(text.includes('规模档：小（small）'), text);
assert.ok(text.includes('L2 模块   2–4'), text);

// Refusals stay path-free: this text is printed to whoever reads the map.
const missing = probeSize(path.join(TMP, 'nope'));
assert.strictEqual(missing.ok, false);
assert.ok(!missing.reason.includes(TMP), `refusal leaked the path: ${missing.reason}`);

const file = path.join(TMP, 'note.txt');
fs.writeFileSync(file, 'x', 'utf8');
const notDir = probeSize(file);
assert.strictEqual(notDir.ok, false);
assert.strictEqual(notDir.reason, 'root 不是目录');

// Tier boundaries are the documented ones, not "roughly a few hundred".
const boundary = (count) => {
    const dir = fs.mkdtempSync(path.join(TMP, 'tier-'));
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    for (let i = 0; i < count; i += 1) {
        fs.writeFileSync(path.join(dir, 'src', `f${i}.c`), 'int x;\n', 'utf8');
    }
    return probeSize(dir).result.tier.id;
};
assert.strictEqual(boundary(49), 'small');
assert.strictEqual(boundary(50), 'medium');
assert.strictEqual(boundary(500), 'medium');
assert.strictEqual(boundary(501), 'large');

fs.rmSync(TMP, { recursive: true, force: true });
console.log('ok - size probe: source-only census, histograms, tier boundaries, path-free refusal');
