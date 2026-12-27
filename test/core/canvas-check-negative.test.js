// test/core/canvas-check-negative.test.js
// canvas-check must fail the "completion criteria" it promises (one owner, description,
// note) and keep budget/summary problems as warnings.
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const CHECKER = path.join(REPO, 'scripts', 'canvas-check.cjs');

function fixture(overrides = {}) {
    const doc = {
        summary: overrides.summary === undefined ? '测试：一句话说明这个系统' : overrides.summary,
        groups: overrides.groups || [
            group('g1', 1, ['function:a.cpp:a', 'function:a.cpp:b'], '构件一', overrides.description1),
            group('g2', 1, ['function:a.cpp:c'], '构件二', '第二个构件'),
            group('mod-host', 2, ['group:g1'], '宿主', '宿主模块', 'host'),
            group('mod-feature', 2, ['group:g2'], '功能', '功能模块', 'feature'),
            group('mod-support', 2, [], '支撑', '支撑模块', 'support'),
        ],
        // extra group only used by the duplicate-owner case
        nodes: ['function:a.cpp:a', 'function:a.cpp:b', 'function:a.cpp:c'],
        edges: overrides.edges || [
            { from: 'function:a.cpp:a', to: 'function:a.cpp:b', kind: 'manual' },
            { from: 'function:a.cpp:b', to: 'function:a.cpp:c', kind: 'manual' },
        ],
        notes: overrides.notes === undefined ? true : overrides.notes,
    };
    return doc;
}

function group(id, level, members, title, description, layer) {
    const lines = [`  - id: ${id}`, `    title: ${title}`, `    level: ${level}`];
    if (layer) lines.push(`    layer: ${layer}`);
    if (description !== null) lines.push(`    description: ${description || '职责说明'}`);
    if (members.length > 0) {
        lines.push('    members:');
        for (const member of members) lines.push(`      - ${member}`);
    }
    return lines.join('\n');
}

function render(doc) {
    const lines = ['schema: cfiwv-groups/1'];
    if (doc.summary) lines.push(`summary: ${doc.summary}`);
    lines.push('symbols:');
    for (const sym of doc.nodes) {
        lines.push(`  ${sym}:`);
        lines.push(`    label: ${sym.split(':').pop()}`);
        if (doc.notes) lines.push('    note: 负责一件事；失败就返回空结果');
        lines.push('    file: src/a.cpp');
        lines.push('    line: 1');
        lines.push('    kind: function');
    }
    lines.push('nodes:');
    for (const sym of doc.nodes) lines.push(`  - ${sym}`);
    lines.push('groups:');
    lines.push(...doc.groups);
    lines.push('edges:');
    for (const edge of doc.edges) {
        lines.push(`  - from: ${edge.from}`);
        lines.push(`    to: ${edge.to}`);
        lines.push(`    kind: ${edge.kind}`);
    }
    return lines.join('\n') + '\n';
}

function check(doc, { strict = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-check-'));
    try {
        fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
        fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), render(doc), 'utf8');
        try {
            const args = [CHECKER, '--root', root].concat(strict ? ['--strict'] : []);
            const stdout = execFileSync(process.execPath, args, {
                cwd: REPO,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            return { status: 0, output: stdout };
        } catch (error) {
            return { status: error.status || 1, output: `${error.stdout || ''}${error.stderr || ''}` };
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

// 1) a valid map passes (budgets may warn, but exit 0)
{
    const result = check(fixture());
    assert.strictEqual(result.status, 0, result.output);
    assert.ok(result.output.includes('canvas map OK'), result.output);
    assert.ok(result.output.includes('FILE-CHECK-SKIPPED'), result.output);
    console.log('ok - valid map passes canvas-check and reports the skipped file check');
}

// 2) a symbol owned by two L1 groups is an error
{
    const doc = fixture();
    doc.groups.push(group('g3', 1, ['function:a.cpp:a'], '重复构件', '重复归属'));
    const result = check(doc);
    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('OWNER-DUPLICATE'), result.output);
    console.log('ok - duplicate L1 ownership fails');
}

// 3) a group without description is an error
{
    const doc = fixture({ description1: null });
    const result = check(doc);
    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('GROUP-DESCRIPTION'), result.output);
    console.log('ok - missing description fails');
}

// 4) a symbol without note is an error
{
    const doc = fixture({ notes: false });
    const result = check(doc);
    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('SYMBOL-NOTE'), result.output);
    console.log('ok - missing note fails');
}

// 5) a missing summary is only a warning (exit 0)
{
    const doc = fixture({ summary: '' });
    const result = check(doc);
    assert.strictEqual(result.status, 0, result.output);
    assert.ok(result.output.includes('W-MISSING-SUMMARY'), result.output);
    console.log('ok - missing summary is a warning, not a failure');
}

// 6) an over-long summary is measured on the raw file and only warns in default mode
{
    const doc = fixture({ summary: '长'.repeat(240) });
    const relaxed = check(doc);
    assert.strictEqual(relaxed.status, 0, relaxed.output);
    assert.ok(relaxed.output.includes('SUMMARY-LENGTH'), relaxed.output);
    const strict = check(doc, { strict: true });
    assert.strictEqual(strict.status, 1, strict.output);
    console.log('ok - long summary warns (and fails under --strict)');
}

// 7) a one-function L1 component gets a size warning
{
    const doc = fixture();
    doc.nodes.push('function:a.cpp:d');
    doc.groups.push(group('g-solo', 1, ['function:a.cpp:d'], '单函数构件', '只有一个函数'));
    const result = check(doc);
    assert.strictEqual(result.status, 0, result.output);
    assert.ok(result.output.includes('COMPONENT-SIZE'), result.output);
    console.log('ok - one-function component is reported');
}

// --- a map that cannot be read must never look like a pass (false green) -----------
// Before this, `.cfiwv/groups.yaml` missing / unparsable / empty collapsed into an empty
// document, every rule below passed, and the receipt still ended with "canvas map OK".
function runChecker(root, extraArgs = []) {
    try {
        const stdout = execFileSync(process.execPath, [CHECKER, '--root', root].concat(extraArgs), {
            cwd: REPO,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { status: 0, output: stdout };
    } catch (error) {
        return { status: error.status || 1, output: `${error.stdout || ''}${error.stderr || ''}` };
    }
}

function withRoot(prefix, files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    for (const [name, text] of Object.entries(files)) {
        fs.writeFileSync(path.join(root, '.cfiwv', name), text, 'utf8');
    }
    return root;
}

// 8) unparsable YAML is an error, not "canvas map OK"
{
    const root = withRoot('cfiwv-check-badyaml-', { 'groups.yaml': 'schema: cfiwv-groups/1\nsummary: [broken\n' });
    try {
        const result = runChecker(root);
        assert.strictEqual(result.status, 1, result.output);
        assert.ok(result.output.includes('GROUPS-PARSE-ERROR'), result.output);
        assert.ok(!result.output.includes('canvas map OK'), result.output);
        console.log('ok - unparsable groups.yaml fails with GROUPS-PARSE-ERROR');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

// 9) an empty groups.yaml is an error too
{
    const root = withRoot('cfiwv-check-empty-', { 'groups.yaml': '' });
    try {
        const result = runChecker(root);
        assert.strictEqual(result.status, 1, result.output);
        assert.ok(result.output.includes('GROUPS-EMPTY'), result.output);
        assert.ok(!result.output.includes('canvas map OK'), result.output);
        console.log('ok - empty groups.yaml fails with GROUPS-EMPTY');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

// 10) a --root with no .cfiwv at all is an error (S0 "look at the current state" must say so)
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-check-nomap-'));
    try {
        const result = runChecker(root);
        assert.strictEqual(result.status, 1, result.output);
        assert.ok(result.output.includes('GROUPS-MISSING'), result.output);
        console.log('ok - missing .cfiwv/groups.yaml fails with GROUPS-MISSING');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

// 11) --help documents the new fatal rules and exits 0
{
    const result = execFileSyncSafe();
    assert.strictEqual(result.status, 0, result.output);
    assert.ok(result.output.includes('GROUPS-PARSE-ERROR'), result.output);
    assert.ok(result.output.includes('--strict'), result.output);
    console.log('ok - --help documents the fatal rules and exits 0');
}

function execFileSyncSafe() {
    try {
        const stdout = execFileSync(process.execPath, [CHECKER, '--help'], { cwd: REPO, encoding: 'utf8' });
        return { status: 0, output: stdout };
    } catch (error) {
        return { status: error.status || 1, output: `${error.stdout || ''}${error.stderr || ''}` };
    }
}
