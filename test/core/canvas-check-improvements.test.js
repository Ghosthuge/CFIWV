// test/core/canvas-check-improvements.test.js
// Tests for canvas-check.cjs improvements:
//   1. No ?? syntax error (Node 12 compat)
//   2. Checker fingerprint line
//   3. Failure collapsing (>5 same-rule)
//   4. Remediation hints
//   5. --baseline mode
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const pluginRoot = path.join(__dirname, '..', '..');
const checker = path.join(pluginRoot, 'scripts', 'canvas-check.cjs');

function runCheck(groupsYaml, extraArgs = [], files = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-improve-'));
    fs.mkdirSync(path.join(tmp, '.cfiwv'));
    fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), groupsYaml);
    for (const [filePath, content] of Object.entries(files)) {
        const fullPath = path.join(tmp, filePath);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, content);
    }
    try {
        const stdout = execFileSync('node', [checker, '--root', tmp, '--code', tmp, ...extraArgs], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { stdout, stderr: '', exitCode: 0, tmp };
    } catch (error) {
        return { stdout: error.stdout || '', stderr: error.stderr || '', exitCode: error.status, tmp };
    }
}

function cleanup(tmp) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* node 12 */ }
}

// --- Test 1: No ?? syntax error (script parses without SyntaxError) ----------
{
    // A valid minimal map: nodes as plain strings, symbols as a map.
    const yaml = `
schema: cfiwv-groups/2
summary: test
nodes:
  - fn:a
symbols:
  fn:a:
    file: a.c
    line: 1
    label: a
    note: test
groups:
  - id: core
    title: Core
    layer: feature
    members: [fn:a]
    description: test
`;
    const result = runCheck(yaml, [], { 'a.c': 'int a() { return 1; }\n' });
    assert.ok(
        !result.stderr.includes('SyntaxError'),
        'should not have SyntaxError from ?? operator',
    );
    cleanup(result.tmp);
}

// --- Test 2: Fingerprint line appears in output ------------------------------
{
    const yaml = `
schema: cfiwv-groups/2
summary: test
nodes:
  - fn:a
symbols:
  fn:a:
    file: a.c
    line: 1
    label: a
    note: test
groups:
  - id: core
    title: Core
    layer: feature
    members: [fn:a]
    description: test
`;
    const result = runCheck(yaml, [], { 'a.c': 'int a() { return 1; }\n' });
    assert.ok(
        result.stdout.includes('ok   checker '),
        'should print checker fingerprint line',
    );
    const match = /checker ([0-9a-f]{12})/.exec(result.stdout);
    assert.ok(match, 'fingerprint should contain a 12-char hex hash');
    assert.ok(result.stdout.includes('· root '), 'fingerprint should contain root path');
    assert.ok(result.stdout.includes('· code '), 'fingerprint should contain code path');
    cleanup(result.tmp);
}

// --- Test 3: Failure collapsing (>5 same-rule failures) ----------------------
{
    // Create 7 nodes without symbol annotations -> 7 SYMBOL-MISSING failures
    const nodeList = [];
    const symbolList = [];
    const members = [];
    for (let i = 1; i <= 7; i++) {
        nodeList.push(`  - fn:n${i}`);
        members.push(`fn:n${i}`);
    }
    // Only annotate fn:n1, leave fn:n2..fn:n7 without symbols => 6 SYMBOL-MISSING
    // Actually, let's annotate none of them => 7 SYMBOL-MISSING
    const yaml = `
schema: cfiwv-groups/2
summary: test
nodes:
${nodeList.join('\n')}
symbols: {}
groups:
  - id: core
    title: CoreModule
    layer: feature
    members: [${members.join(', ')}]
    description: test
`;
    const result = runCheck(yaml);
    assert.ok(
        result.stderr.includes('…and') && result.stderr.includes('more'),
        `should collapse same-rule failures when >5, got stderr: ${result.stderr}`,
    );
    cleanup(result.tmp);
}

// --- Test 4: Remediation hints appear on failure -----------------------------
{
    // SYMBOL-MISSING is in the REMEDIATION map
    const yaml = `
schema: cfiwv-groups/2
summary: test
nodes:
  - fn:a
symbols: {}
groups:
  - id: core
    title: CoreModule
    layer: feature
    members: [fn:a]
    description: test
`;
    const result = runCheck(yaml);
    assert.ok(
        result.stderr.includes('修复提示'),
        `should show remediation hints, got stderr: ${result.stderr}`,
    );
    assert.ok(
        result.stderr.includes('SYMBOL-MISSING'),
        'remediation hints should mention SYMBOL-MISSING',
    );
    cleanup(result.tmp);
}

// --- Test 5: --baseline mode filters old failures ----------------------------
{
    // First run: produce failures (SYMBOL-MISSING for fn:a)
    const yaml = `
schema: cfiwv-groups/2
summary: test
nodes:
  - fn:a
symbols: {}
groups:
  - id: core
    title: CoreModule
    layer: feature
    members: [fn:a]
    description: test
`;
    const result1 = runCheck(yaml);
    // Save the full stderr as a baseline file (it contains FAIL lines)
    const baselineFile = path.join(result1.tmp, 'baseline.txt');
    fs.writeFileSync(baselineFile, result1.stderr, 'utf8');

    // Second run with --baseline: same failures should be filtered out
    const result2 = runCheck(yaml, ['--baseline', baselineFile]);
    assert.ok(
        result2.stdout.includes('baseline OK') || result2.exitCode === 0,
        `same failures should be filtered by baseline, exitCode=${result2.exitCode} stdout=${result2.stdout} stderr=${result2.stderr}`,
    );
    cleanup(result1.tmp);
}

// --- Test 5b: --baseline mode reports NEW failures ---------------------------
{
    const yaml = `
schema: cfiwv-groups/2
summary: test
nodes:
  - fn:a
symbols: {}
groups:
  - id: core
    title: CoreModule
    layer: feature
    members: [fn:a]
    description: test
`;
    const result1 = runCheck(yaml);
    const baselineFile = path.join(result1.tmp, 'baseline.txt');
    // Write a baseline that only has a different rule's failure (not SYMBOL-MISSING)
    fs.writeFileSync(baselineFile, 'FAIL EDGE-ENDPOINT         some-edge\n', 'utf8');

    // Current run still has SYMBOL-MISSING, which is NOT in the baseline
    const result2 = runCheck(yaml, ['--baseline', baselineFile]);
    assert.ok(
        result2.exitCode === 1,
        `new failures should cause exit 1, got exitCode=${result2.exitCode}`,
    );
    assert.ok(
        result2.stderr.includes('new issue(s)') || result2.stderr.includes('SYMBOL-MISSING'),
        `should report new issues not in baseline, stderr: ${result2.stderr}`,
    );
    cleanup(result1.tmp);
}

console.log('OK canvas-check-improvements: ?? removal, fingerprint, collapsing, remediation, baseline');
