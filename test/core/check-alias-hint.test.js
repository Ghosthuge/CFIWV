// test/core/check-alias-hint.test.js
// ALIAS-HINT asks for an alias; once that id has an alias, the warning disappears.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const repo = path.join(__dirname, '..', '..');
const checker = path.join(repo, 'scripts', 'canvas-check.cjs');
const LONG = 'function:src/a.ts:veryLongFunctionNameForAliasHintTesting';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-alias-hint-'));
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });

function map(useAlias) {
    const id = useAlias ? '$long' : LONG;
    return `schema: cfiwv-groups/1
summary: alias hint fixture
nodes: [${id}, b, c, d, e]
symbols:
  ${LONG}: { label: long, note: "long; ok", file: src/a.ts, line: 1 }
  b: { label: b, note: "b; ok", file: src/a.ts, line: 2 }
  c: { label: c, note: "c; ok", file: src/a.ts, line: 3 }
  d: { label: d, note: "d; ok", file: src/a.ts, line: 4 }
  e: { label: e, note: "e; ok", file: src/a.ts, line: 5 }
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
    members: [${id}, b, c, d, e]
    description: block
edges:
  - { from: ${id}, to: b, kind: manual }
  - { from: ${id}, to: c, kind: manual }
  - { from: ${id}, to: d, kind: manual }
  - { from: ${id}, to: e, kind: manual }
`;
}

function run() {
    try {
        return { status: 0, output: execFileSync(process.execPath, [checker, '--root', tmp], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (error) {
        return { status: error.status, output: `${error.stdout || ''}${error.stderr || ''}` };
    }
}

// No alias: the long id is repeated >= 5 times -> hint appears.
fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), map(false), 'utf8');
const before = run();
assert.strictEqual(before.status, 0, before.output);
assert.ok(/WARN ALIAS-HINT/.test(before.output), before.output);

// With alias used in nodes/members/edges: no hint for that id.
fs.writeFileSync(path.join(tmp, '.cfiwv', 'aliases.yaml'), `schema: cfiwv-aliases/1\naliases:\n  long: ${LONG}\n`, 'utf8');
fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), map(true), 'utf8');
const after = run();
assert.strictEqual(after.status, 0, after.output);
assert.ok(!/ALIAS-HINT/.test(after.output), after.output);
assert.ok(after.output.includes('canvas map OK'), after.output);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('OK check-alias-hint: hint before alias, silent after alias');
