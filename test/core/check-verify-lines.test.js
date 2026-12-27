// test/core/check-verify-lines.test.js
// `--verify-lines` is exact now: an off-by-one line is FAIL LINE-WRONG (never 1/1 pass).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const repo = path.join(__dirname, '..', '..');
const checker = path.join(repo, 'scripts', 'canvas-check.cjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-verify-lines-'));
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'a.c'), 'int compute() { return 1; }\n// ----\n', 'utf8');

function writeMap(line) {
    fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), `schema: cfiwv-groups/2
summary: verify-lines fixture
nodes:
  - fn:compute
symbols:
  fn:compute:
    label: compute
    note: "compute; ok"
    file: a.c
    line: ${line}
groups:
  - id: mod-a
    title: Module A
    level: 2
    layer: feature
    members: [group:g-a]
    description: module
  - id: g-a
    title: G A
    level: 1
    members: [fn:compute]
    description: block
`, 'utf8');
}

function run() {
    try {
        return { status: 0, output: execFileSync(process.execPath, [checker, '--root', tmp, '--code', tmp, '--verify-lines'], {
            encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        }) };
    } catch (error) {
        return { status: error.status, output: `${error.stdout || ''}${error.stderr || ''}` };
    }
}

// Off-by-one: symbol is on line 1, annotation says line 2.
writeMap(2);
const wrong = run();
assert.strictEqual(wrong.status, 1, wrong.output);
assert.ok(wrong.output.includes('FAIL LINE-WRONG'), wrong.output);
assert.ok(wrong.output.includes('verify-lines 0/1 通过（1 行号偏'), wrong.output);
assert.ok(!/\bok\s+verify-lines\s+1\/1/.test(wrong.output), wrong.output);
assert.ok(wrong.output.includes('最近匹配 1'), wrong.output);

// Exact line: passes and keeps the familiar ok line.
writeMap(1);
const right = run();
assert.strictEqual(right.status, 0, right.output);
assert.ok(right.output.includes('ok   verify-lines 1/1 通过（0 行号偏'), right.output);
assert.ok(right.output.includes('canvas map OK'), right.output);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('OK check-verify-lines: off-by-one fails LINE-WRONG, exact line passes');
