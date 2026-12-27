// test/core/canvas-check-adaptive.test.js
// canvas-check adapts its budgets to the source-size tier (small/medium/large) and reads
// `profile` from the top level of groups.yaml (with a --profile override for experiments).
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const CHECKER = path.join(REPO, 'scripts', 'canvas-check.cjs');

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

// A small, structurally valid map: every symbol has one owner, a note and a description.
function fixture(overrides = {}) {
    return {
        profile: overrides.profile,
        summary: '测试：一句话说明这个系统',
        nodes: ['function:a.cpp:a', 'function:a.cpp:b', 'function:a.cpp:c', 'function:a.cpp:d'],
        groups: [
            group('g1', 1, ['function:a.cpp:a', 'function:a.cpp:b'], '构件一', '第一个构件'),
            group('g2', 1, ['function:a.cpp:c', 'function:a.cpp:d'], '构件二', '第二个构件'),
            group('mod-host', 2, ['group:g1'], '宿主', '宿主模块', 'host'),
            group('mod-feature', 2, ['group:g2'], '功能', '功能模块', 'feature'),
            group('mod-support', 2, [], '支撑', '支撑模块', 'support'),
        ],
        edges: [
            { from: 'function:a.cpp:a', to: 'function:a.cpp:b' },
            { from: 'function:a.cpp:b', to: 'function:a.cpp:c' },
            { from: 'function:a.cpp:c', to: 'function:a.cpp:d' },
        ],
    };
}

function render(doc) {
    const lines = ['schema: cfiwv-groups/1'];
    if (doc.profile !== undefined) lines.push(`profile: ${doc.profile}`);
    if (doc.summary) lines.push(`summary: ${doc.summary}`);
    lines.push('symbols:');
    for (const sym of doc.nodes) {
        lines.push(`  ${sym}:`);
        lines.push(`    label: ${sym.split(':').pop()}`);
        lines.push('    note: 负责一件事；失败就返回空结果');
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
        lines.push('    kind: manual');
    }
    return lines.join('\n') + '\n';
}

const temps = [];
function tempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    temps.push(dir);
    return dir;
}

function mapRoot(doc) {
    const root = tempDir('cfiwv-adaptive-map-');
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), render(doc), 'utf8');
    return root;
}

// src/a.cpp must exist under --code so the fixture's file:line annotations stay valid.
function codeRoot(files) {
    const root = tempDir('cfiwv-adaptive-code-');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'a.cpp'), 'int a() { return 0; }\n', 'utf8');
    for (const file of files) {
        const full = path.join(root, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, '', 'utf8');
    }
    return root;
}

function check(doc, options = {}) {
    const root = mapRoot(doc);
    const args = [CHECKER, '--root', root];
    if (options.code) args.push('--code', options.code);
    if (options.profile) args.push('--profile', options.profile);
    if (options.strict) args.push('--strict');
    try {
        const stdout = execFileSync(process.execPath, args, {
            cwd: REPO,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { status: 0, output: stdout };
    } catch (error) {
        return { status: error.status || 1, output: `${error.stdout || ''}${error.stderr || ''}` };
    }
}

try {
    // 1) a small tree with `profile: service` lands in the 小/small tier and uses its ranges
    {
        const code = codeRoot(['lib/b.cpp', 'lib/c.cpp', 'lib/d.cpp']);
        const result = check(fixture({ profile: 'service' }), { code });
        assert.strictEqual(result.status, 0, result.output);
        assert.ok(result.output.includes('canvas map OK'), result.output);
        assert.ok(result.output.includes('小'), result.output);
        assert.ok(result.output.includes('small'), result.output);
        assert.ok(result.output.includes('预算 顶层组 2–4 / 构件 4–8 / 符号 15–30 / 边 15–40'), result.output);
        assert.ok(result.output.includes('profile service'), result.output);
        console.log('ok - small tree + profile service selects small-tier budgets');
    }

    // 2) 600 extra .cpp files under --code push the map into the 大/large tier
    {
        const files = [];
        for (let dir = 0; dir < 6; dir += 1) {
            for (let file = 0; file < 100; file += 1) files.push(`gen/d${dir}/f${file}.cpp`);
        }
        const code = codeRoot(files);
        const result = check(fixture(), { code });
        assert.strictEqual(result.status, 0, result.output);
        assert.ok(result.output.includes('大'), result.output);
        assert.ok(result.output.includes('large'), result.output);
        assert.ok(result.output.includes('预算 顶层组 8–15'), result.output);
        assert.ok(result.output.includes('601 源文件'), result.output);
        console.log('ok - a 600+ file code root selects the large-tier budgets');
    }

    // 3) an unknown profile warns PROFILE-UNKNOWN, falls back to plugin, and still passes
    {
        const code = codeRoot([]);
        const result = check(fixture({ profile: 'weird' }), { code });
        assert.strictEqual(result.status, 0, result.output);
        assert.ok(result.output.includes('PROFILE-UNKNOWN'), result.output);
        assert.ok(result.output.includes('profile plugin'), result.output);
        console.log('ok - unknown profile warns and falls back to plugin');
    }

    // 4) --profile overrides the file value (experiments), without touching the map
    {
        const code = codeRoot([]);
        const result = check(fixture({ profile: 'service' }), { code, profile: 'library' });
        assert.strictEqual(result.status, 0, result.output);
        assert.ok(result.output.includes('profile library'), result.output);
        assert.ok(!result.output.includes('profile service'), result.output);
        console.log('ok - --profile overrides the groups.yaml profile');
    }

    // 5) the adaptive budget still fails under --strict when a count is outside the tier
    {
        const code = codeRoot(['lib/b.cpp']);
        const result = check(fixture(), { code, strict: true });
        assert.strictEqual(result.status, 1, result.output);
        assert.ok(result.output.includes('BUDGET-LEAFGROUPS'), result.output);
        assert.ok(result.output.includes('STRICT'), result.output);
        console.log(`ok - out-of-tier budget fails under --strict (${result.output.split('\n').find((line) => line.includes('BUDGET-LEAFGROUPS'))?.trim()})`);
    }
} finally {
    for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
}
