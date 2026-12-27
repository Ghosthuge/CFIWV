// test/core/canvas-check-lineno.test.js
// YAML source location: error messages carry `(groups.yaml:LINE)` so the author can
// jump straight to the offending entry instead of grepping for the id.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const pluginRoot = path.join(__dirname, '..', '..');
const cli = path.join(pluginRoot, 'out', 'cli', 'cfiwv.js');

function runCheck(groupsYaml, extraArgs = []) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-lineno-'));
    fs.mkdirSync(path.join(tmp, '.cfiwv'));
    fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), groupsYaml);
    try {
        const stdout = execFileSync(process.execPath, [cli, 'map', 'check', '--root', tmp, ...extraArgs], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { stdout, stderr: '', exitCode: 0, tmp };
    } catch (e) {
        return { stdout: e.stdout || '', stderr: e.stderr || '', exitCode: e.status, tmp };
    }
}

function cleanup(tmp) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* node 12 */ }
}

// --- Test 1: SYMBOL-MISSING carries the line where the node is listed --------
{
    const yaml = `schema: cfiwv-groups/1
summary: lineno test
nodes:
  - function:src/a.c:run
  - function:src/b.c:handle
symbols:
  function:src/a.c:run:
    label: run
    note: entry
    file: src/a.c
    line: 10
    kind: function
groups:
  - id: block-1
    title: Block 1
    level: 1
    description: a block
    members:
      - function:src/a.c:run
edges: []
`;
    const result = runCheck(yaml);
    // function:src/b.c:handle is on line 5 of the YAML
    assert.ok(
        result.stderr.includes('groups.yaml:5'),
        `SYMBOL-MISSING should carry groups.yaml:5, got: ${result.stderr}`,
    );
    assert.ok(
        result.stderr.includes('SYMBOL-MISSING'),
        'should still report SYMBOL-MISSING',
    );
    cleanup(result.tmp);
}

// --- Test 2: group-referencing warnings carry the group definition line -------
{
    const yaml = `schema: cfiwv-groups/1
summary: lineno test
nodes:
  - function:src/a.c:run
symbols:
  function:src/a.c:run:
    label: run
    note: entry
    file: src/a.c
    line: 10
    kind: function
groups:
  - id: block-1
    title: Block 1
    level: 1
    description: a block
    members:
      - function:src/a.c:run
edges: []
`;
    const result = runCheck(yaml);
    // block-1 is defined at line 13; COMPONENT-SIZE mentions it
    assert.ok(
        result.stdout.includes('groups.yaml:13') || result.stderr.includes('groups.yaml:13'),
        `group warning should carry groups.yaml:13, stdout: ${result.stdout} stderr: ${result.stderr}`,
    );
    cleanup(result.tmp);
}

// --- Test 3: messages without a known id are not annotated -------------------
{
    const yaml = `schema: cfiwv-groups/1
summary: lineno test
nodes: []
symbols: {}
groups: []
edges: []
`;
    const result = runCheck(yaml);
    // GROUPS-EMPTY mentions no id; must not get a bogus line number
    const emptyLine = result.stderr.split('\n').find((l) => l.includes('GROUPS-EMPTY'));
    assert.ok(emptyLine, 'should report GROUPS-EMPTY');
    assert.ok(
        !emptyLine.includes('groups.yaml:'),
        `GROUPS-EMPTY should not carry a line number, got: ${emptyLine}`,
    );
    cleanup(result.tmp);
}

console.log('OK canvas-check-lineno: id → line mapping, group line, no false annotation');
