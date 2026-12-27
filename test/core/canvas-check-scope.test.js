// test/core/canvas-check-scope.test.js
// scope.paths and budget_override: let subsystem diagrams opt out of whole-repo budgets.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const pluginRoot = path.join(__dirname, '..', '..');
const checker = path.join(pluginRoot, 'scripts', 'canvas-check.cjs');

function runCheck(groupsYaml, files = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-scope-'));
    fs.mkdirSync(path.join(tmp, '.cfiwv'));
    fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), groupsYaml);
    for (const [filePath, content] of Object.entries(files)) {
        const fullPath = path.join(tmp, filePath);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, content);
    }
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

// --- scope.paths: count only files within declared paths ---------------------
const withScope = `
schema: cfiwv-groups/2
scope:
  paths: [src/core]
  reason: 只画核心模块，不含测试和工具
nodes:
  - id: fn:a
    file: src/core/a.c
    line: 1
groups:
  - id: core
    title: Core
    layer: feature
    members: [fn:a]
    description: 核心功能
`;
const scopeFiles = {
    'src/core/a.c': 'int a() { return 1; }\n',
    'src/core/b.c': 'int b() { return 2; }\n',
    'src/utils/c.c': 'int c() { return 3; }\n',
    'test/d.c': 'int d() { return 4; }\n',
};
const scopeResult = runCheck(withScope, scopeFiles);
assert.ok(
    scopeResult.stdout.includes('scope src/core'),
    'should show scope in receipt',
);
assert.ok(
    scopeResult.stdout.includes('2 源文件'),
    'should count only 2 files in src/core, not 4 total',
);

// --- budget_override: suppress warning when actual equals declared -----------
const withOverride = `
schema: cfiwv-groups/2
budget_override:
  reason: 小模块，只有 1 个顶层组是合理的
  roots: 1
  leafGroups: 1
nodes:
  - id: fn:a
    file: a.c
    line: 1
groups:
  - id: solo
    title: Solo Module
    layer: feature
    members: [fn:a]
    description: 独立模块
`;
const overrideResult = runCheck(withOverride, { 'a.c': 'int a() {}\n' });
assert.ok(
    !overrideResult.stdout.includes('BUDGET-ROOTS'),
    'should not warn on BUDGET-ROOTS when budget_override.roots matches',
);
assert.ok(
    !overrideResult.stdout.includes('BUDGET-LEAFGROUPS'),
    'should not warn on BUDGET-LEAFGROUPS when budget_override.leafGroups matches (camelCase key)',
);

// --- budget_override: warn when actual does NOT equal declared ---------------
const withWrongOverride = `
schema: cfiwv-groups/2
budget_override:
  reason: 错误声明
  roots: 5
nodes:
  - id: fn:a
    file: a.c
    line: 1
groups:
  - id: solo
    title: Solo Module
    layer: feature
    members: [fn:a]
    description: 独立模块
`;
const wrongOverrideResult = runCheck(withWrongOverride, { 'a.c': 'int a() {}\n' });
assert.ok(
    wrongOverrideResult.stdout.includes('BUDGET-ROOTS'),
    'should still warn when actual (1) does not equal declared (5)',
);

console.log('OK canvas-check-scope: scope.paths + budget_override');
