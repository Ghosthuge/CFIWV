// test/core/canvas-line-check.test.js
// canvas-line-check now shares the core loader + verifyLines: aliases expand, file is derived
// from the symbol id when omitted, and only the annotated line counts.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const repo = path.join(__dirname, '..', '..');
const lineCheck = path.join(repo, 'scripts', 'canvas-line-check.cjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-line-check-'));
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'a.c'), 'int compute() { return 1; }\n// ----\n', 'utf8');
fs.writeFileSync(path.join(tmp, '.cfiwv', 'aliases.yaml'), 'schema: cfiwv-aliases/1\naliases:\n  compute: function:a.c:compute\n', 'utf8');

function writeMap(line2) {
    fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), `schema: cfiwv-groups/2
summary: line-check fixture
nodes:
  - $compute
symbols:
  function:a.c:compute:
    label: compute
    note: "compute; ok"
    line: ${line2}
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
    members: [$compute]
    description: block
`, 'utf8');
}

function run() {
    return spawnSync(process.execPath, [lineCheck, '--root', tmp, '--code', tmp, '--json'], { encoding: 'utf8' });
}

writeMap(1);
const ok = run();
assert.strictEqual(ok.status, 0, `${ok.stdout}\n${ok.stderr}`);
const okJson = JSON.parse(ok.stdout);
assert.strictEqual(okJson.checked, 1, 'alias expanded and file derived from id');
assert.deepStrictEqual(okJson.mismatches, []);

writeMap(2);
const bad = run();
assert.strictEqual(bad.status, 1, `${bad.stdout}\n${bad.stderr}`);
const badJson = JSON.parse(bad.stdout);
assert.strictEqual(badJson.checked, 1);
assert.strictEqual(badJson.mismatches[0].reason, 'name-not-on-line');
assert.strictEqual(badJson.mismatches[0].suggestion.line, 1);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('OK canvas-line-check: alias + derived file + exact line');
