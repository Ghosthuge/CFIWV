// test/core/canvas-check-generic.test.js
// GENERIC-NAME and BAND-AS-MODULE gates: catch the "宿主层/功能层/支撑层" anti-pattern.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const pluginRoot = path.join(__dirname, '..', '..');
const checker = path.join(pluginRoot, 'scripts', 'canvas-check.cjs');

function runCheck(groupsYaml) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-generic-'));
    fs.mkdirSync(path.join(tmp, '.cfiwv'));
    fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), groupsYaml);
    try {
        const stdout = execFileSync('node', [checker, '--root', tmp, '--code', tmp], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { stdout, exitCode: 0 };
    } catch (error) {
        return { stdout: error.stdout || '', stderr: error.stderr || '', exitCode: error.status };
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

// --- GENERIC-NAME: Chinese generic labels ------------------------------------
const chineseGeneric = `
schema: cfiwv-groups/2
nodes:
  - id: fn:a
    file: a.c
    line: 1
groups:
  - id: host
    title: 宿主层
    layer: host
    members: [fn:a]
    description: test
`;
const chineseResult = runCheck(chineseGeneric);
assert.ok(
    chineseResult.stdout.includes('GENERIC-NAME') || (chineseResult.stderr && chineseResult.stderr.includes('GENERIC-NAME')),
    'should warn on 宿主层',
);

// --- GENERIC-NAME: English generic labels ------------------------------------
const englishGeneric = `
schema: cfiwv-groups/2
nodes:
  - id: fn:a
    file: a.c
    line: 1
groups:
  - id: utils
    title: utils
    layer: support
    members: [fn:a]
    description: test
`;
const englishResult = runCheck(englishGeneric);
assert.ok(
    englishResult.stdout.includes('GENERIC-NAME') || (englishResult.stderr && englishResult.stderr.includes('GENERIC-NAME')),
    'should warn on utils',
);

// --- BAND-AS-MODULE: single-module band --------------------------------------
const singleModuleBand = `
schema: cfiwv-groups/2
bands:
  - id: host
    title: Host
nodes:
  - id: fn:a
    file: a.c
    line: 1
groups:
  - id: mod1
    title: Module One
    band: host
    members: [fn:a]
    description: test
`;
const bandResult = runCheck(singleModuleBand);
assert.ok(
    bandResult.stdout.includes('BAND-AS-MODULE') || (bandResult.stderr && bandResult.stderr.includes('BAND-AS-MODULE')),
    'should warn on single-module band',
);

// --- no warning: specific names + multi-module band --------------------------
const good = `
schema: cfiwv-groups/2
bands:
  - id: host
    title: Host
nodes:
  - id: fn:a
    file: a.c
    line: 1
  - id: fn:b
    file: b.c
    line: 1
groups:
  - id: vfs
    title: VFS
    band: host
    members: [fn:a]
    description: test
  - id: netfs
    title: NetFS
    band: host
    members: [fn:b]
    description: test
`;
const goodResult = runCheck(good);
assert.ok(
    !goodResult.stdout.includes('GENERIC-NAME') && !goodResult.stdout.includes('BAND-AS-MODULE'),
    'should not warn on specific names + multi-module band',
);

console.log('OK canvas-check-generic: GENERIC-NAME + BAND-AS-MODULE gates');
