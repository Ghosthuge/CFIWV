// test/core/canvas-check-requirements.test.js
//
// The checker side of the "requirements -> architecture" work:
//   * REQ-* / ADR-* / MODULE-NO-DRIVER and the design-mode quality heuristics;
//   * the prefix diagnostics (EDGE-GROUP-PREFIX / GROUP-MEMBER-PREFIX);
//   * symbols key trailing-colon normalisation (and that `context node` can resolve it);
//   * the design budget tier (ROOTS/LEAFGROUPS no longer hard-capped by the evidence tier)
//     while `budget_override` keeps suppressing;
//   * `map check --json` (`cfiwv-check/1`) agreeing with the text receipt on exit codes.
//
// The checker is exercised through `runCanvasCheck` in a child process: it is a CLI entry
// point that prints and sets exit codes, so spawning it is closer to what an agent sees than
// monkey-patching the console in-process.
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const { loadMapDoc } = require('../../src/core/groups.ts');
const { isKnownNode, buildNodeContext } = require('../../src/mcp/nodeContext.ts');

const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-check-runner-'));
const RUNNER = path.join(RUN_DIR, 'run-check.cjs');
fs.writeFileSync(RUNNER, `
const fs = require('fs');
const esbuild = require(${JSON.stringify(path.join(REPO, 'node_modules', 'esbuild'))});
require.extensions['.ts'] = (module, filename) => {
    const { code } = esbuild.transformSync(fs.readFileSync(filename, 'utf8'), {
        loader: 'ts', format: 'cjs', target: 'node18', sourcefile: filename,
    });
    module._compile(code, filename);
};
const { runCanvasCheck } = require(${JSON.stringify(path.join(REPO, 'src/core/canvasCheck.ts'))});
runCanvasCheck(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => { console.error(error); process.exitCode = 2; },
);
`, 'utf8');

const tempRoots = [];
function makeWorkspace(files, label = 'check-req') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `cfiwv-${label}-`));
    tempRoots.push(root);
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, 'utf8');
    }
    return root;
}
function workspaceWithMap(yaml, label) {
    return makeWorkspace({ '.cfiwv/groups.yaml': yaml }, label);
}
function runCheck(root, extra = []) {
    try {
        const stdout = execFileSync(process.execPath, [RUNNER, '--root', root, '--tier', 'small', ...extra], {
            cwd: REPO,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        // Text mode prints FAIL lines to stderr and the receipt to stdout; code assertions
        // must read both (JSON mode only ever writes stdout).
        return { status: 0, stdout, stderr: '', output: stdout };
    } catch (error) {
        const stdout = error.stdout || '';
        const stderr = error.stderr || '';
        return { status: error.status === undefined ? 1 : error.status, stdout, stderr, output: `${stdout}${stderr}` };
    }
}
function checkJson(root, extra = []) {
    const result = runCheck(root, ['--json', ...extra]);
    let payload;
    try {
        payload = JSON.parse(result.stdout);
    } catch (error) {
        throw new Error(`--json did not print one JSON document (status ${result.status}): ${result.stdout.slice(0, 300)}`);
    }
    return { ...result, json: payload };
}
function codesOf(payload) {
    return payload.issues.map((issue) => issue.code);
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const VALID_DESIGN_MAP = `schema: cfiwv-groups/1
summary: 需求驱动的设计地图（完整）
mode: design
bands:
  - id: core
    title: 核心
requirements:
  - id: REQ-001
    text: 用户能保存地图
    type: functional
    priority: must
    acceptance: 保存后重开一致
  - id: REQ-002
    text: 地图打开在 1s 内
    type: quality
    priority: should
    acceptance: p95 < 1000ms
decisions:
  - id: ADR-001
    title: 用 YAML 存地图
    context: 作者要手改
    decision: 选 YAML
    status: accepted
groups:
  - id: mod-save
    title: 保存
    level: 2
    band: core
    description: 负责保存
    interfaces: save()
    nonGoals: 不管 UI
    satisfies: [REQ-001]
  - id: mod-load
    title: 装载
    level: 2
    band: core
    description: 负责装载
    interfaces: load()
    nonGoals: 不管 UI
    satisfies: [REQ-002]
  - id: block-save
    title: 保存构件
    level: 1
    description: 串保存
    contract: 输入 -> 落盘
    members: []
  - id: block-load
    title: 装载构件
    level: 1
    description: 串装载
    contract: 输入 -> 内存
    members: []
edges:
  - from: group:mod-save
    to: group:mod-load
    rationale: 保存后装载
`;

const BROKEN_MODEL_MAP = `schema: cfiwv-groups/1
summary: 坏需求模型
mode: design
bands:
  - id: core
    title: 核心
requirements:
  - id: REQ-001
    text: 保存
    type: functional
    priority: must
  - id: REQ-001
    text: 重复
    type: functional
    priority: must
    acceptance: x
  - id: REQ-002
    text: 装载
    type: quality
    priority: should
    acceptance: y
  - id: bad id
    text: 形状坏
    type: weird
    priority: nope
decisions:
  - id: ADR-001
    title: 有决定
    context: 有背景
    decision: 选 A
    status: accepted
  - id: ADR-001
    title: 重复
    context: x
    decision: y
    status: bogus
groups:
  - id: mod-save
    title: 保存
    level: 2
    band: core
    description: 负责保存
    interfaces: save()
    nonGoals: 不管 UI
    satisfies: [REQ-001, REQ-999]
  - id: mod-load
    title: 装载
    level: 2
    band: core
    description: 负责装载
    interfaces: load()
    nonGoals: 不管 UI
edges:
  - from: group:mod-save
    to: group:mod-load
    rationale: 保存后装载
`;

const PREFIX_MAP = `schema: cfiwv-groups/1
summary: 裸组 id 的前缀诊断
mode: design
bands:
  - id: core
    title: 核心
groups:
  - id: mod-a
    title: 模块甲
    level: 2
    band: core
    description: 甲
    interfaces: a()
    nonGoals: 无
  - id: block-a
    title: 构件甲
    level: 1
    description: 构件
    contract: 输入 -> 输出
    members: [mod-a]
edges:
  - from: mod-a
    to: group:block-a
    rationale: 甲调用构件
`;

const COLON_MAP = `schema: cfiwv-groups/1
summary: symbols key 带尾冒号的旧地图
nodes:
  - function:src/a.ts:run
symbols:
  "function:src/a.ts:run:":
    label: run
    note: 入口
    file: src/a.ts
    line: 1
groups:
  - id: block-run
    title: 运行
    level: 1
    description: 运行构件
    contract: 输入 -> 输出
    members: [function:src/a.ts:run]
edges: []
`;

function designModules(count, blocks) {
    const lines = ['schema: cfiwv-groups/1', 'summary: 设计预算地图', 'mode: design', 'bands:', '  - id: core', '    title: 核心', 'groups:'];
    for (let index = 1; index <= count; index += 1) {
        lines.push(
            `  - id: mod-${index}`,
            `    title: 模块${index}`,
            '    level: 2',
            '    band: core',
            `    description: 模块${index}的职责`,
            `    interfaces: api${index}()`,
            '    nonGoals: 不做别的',
            '    members:',
            `      - group:block-${index}`,
        );
    }
    for (let index = 1; index <= blocks; index += 1) {
        lines.push(
            `  - id: block-${index}`,
            `    title: 构件${index}`,
            '    level: 1',
            `    description: 构件${index}`,
            '    contract: 输入 -> 输出',
            '    members: []',
        );
    }
    lines.push('edges:');
    for (let index = 1; index < count; index += 1) {
        lines.push(`  - from: group:mod-${index}`, `    to: group:mod-${index + 1}`, `    rationale: ${index} 调用 ${index + 1}`);
    }
    return lines.join('\n') + '\n';
}

try {
    // --- 1. a complete requirement model passes --------------------------------------
    const validRoot = workspaceWithMap(VALID_DESIGN_MAP, 'valid');
    const validText = runCheck(validRoot);
    assert.strictEqual(validText.status, 0, `complete model should pass, got:\n${validText.output}`);
    assert.ok(validText.stdout.includes('canvas map OK'), 'text receipt ends with canvas map OK');
    for (const code of ['REQ-SHAPE', 'REQ-DUP', 'REQ-UNKNOWN', 'REQ-UNMAPPED', 'REQ-NO-ACCEPTANCE', 'MODULE-NO-DRIVER', 'ADR-SHAPE', 'ADR-DUP']) {
        assert.ok(!validText.output.includes(code), `complete model should not report ${code}`);
    }
    console.log('ok - a complete requirements model passes map check');

    // --- 2. broken model: REQ-* / ADR-* / MODULE-NO-DRIVER --------------------------
    const brokenRoot = workspaceWithMap(BROKEN_MODEL_MAP, 'broken');
    const brokenText = runCheck(brokenRoot);
    assert.strictEqual(brokenText.status, 1, 'a broken requirements model fails the check');
    for (const code of [
        'REQ-SHAPE',
        'REQ-DUP',
        'REQ-UNKNOWN',
        'REQ-NO-ACCEPTANCE',
        'REQ-UNMAPPED',
        'MODULE-NO-DRIVER',
        'ADR-SHAPE',
        'ADR-DUP',
    ]) {
        assert.ok(brokenText.output.includes(code), `expected ${code} in:\n${brokenText.output}`);
    }
    assert.ok(/REQ-UNKNOWN[\s\S]*REQ-999/.test(brokenText.output), 'REQ-UNKNOWN names the dangling requirement');
    console.log('ok - REQ-SHAPE/REQ-DUP/REQ-UNKNOWN/REQ-NO-ACCEPTANCE/REQ-UNMAPPED/MODULE-NO-DRIVER');

    // --- 3. prefix diagnostics -------------------------------------------------------
    const prefixRoot = workspaceWithMap(PREFIX_MAP, 'prefix');
    const prefixText = runCheck(prefixRoot);
    assert.strictEqual(prefixText.status, 1, 'bare group ids are errors');
    assert.ok(prefixText.output.includes('EDGE-GROUP-PREFIX'), 'bare edge endpoint gets its own code');
    assert.ok(prefixText.output.includes('GROUP-MEMBER-PREFIX'), 'bare group member gets its own code');
    assert.ok(prefixText.output.includes('group:mod-a'), 'the fix names the prefixed spelling');
    assert.ok(prefixText.output.includes('group:<id>'), 'the remediation hint names the prefix rule');
    assert.ok(!prefixText.output.includes('EDGE-ENDPOINT'), 'a bare declared group id is not a generic endpoint error');
    assert.ok(!prefixText.output.includes('GROUP-MEMBER-MISSING'), 'a bare declared group id is not a generic missing member');
    console.log('ok - EDGE-GROUP-PREFIX / GROUP-MEMBER-PREFIX replace the generic diagnostics');

    // --- 4. symbols key trailing colon: normalised, warned, context-resolvable ------
    const colonRoot = workspaceWithMap(COLON_MAP, 'colon');
    const colonDoc = loadMapDoc(colonRoot).doc;
    assert.ok(colonDoc.symbols['function:src/a.ts:run'], 'the symbols key is normalised at load');
    assert.strictEqual(colonDoc.symbols['function:src/a.ts:run:'], undefined, 'the trailing colon does not leak into the model');
    assert.strictEqual(isKnownNode(colonDoc, 'function:src/a.ts:run'), true, 'context node can resolve the normalised id');
    const contextPayload = buildNodeContext({ root: colonRoot, doc: colonDoc, sym: 'function:src/a.ts:run', level: 0, snippetLines: 0 });
    assert.ok(contextPayload, 'context node produces a payload for the normalised symbol');
    const colonText = runCheck(colonRoot);
    assert.strictEqual(colonText.status, 0, `a legacy colon map stays readable:\n${colonText.output}`);
    assert.ok(colonText.output.includes('SYMBOL-KEY-COLON'), 'the colon spelling is reported as a warning');
    assert.ok(!colonText.output.includes('SYMBOL-MISSING'), 'the normalised key is not reported missing');
    const colonJson = checkJson(colonRoot);
    const colonIssue = colonJson.json.issues.find((issue) => issue.code === 'SYMBOL-KEY-COLON');
    assert.ok(colonIssue, 'SYMBOL-KEY-COLON appears in JSON');
    assert.strictEqual(colonIssue.severity, 'warn');
    assert.strictEqual(colonIssue.where, 'function:src/a.ts:run', 'the warning points at the normalised symbol');

    // A map that writes BOTH spellings keeps both keys (normalising must never lose data).
    const conflictRoot = workspaceWithMap(`schema: cfiwv-groups/1
summary: 同一符号两种 key
nodes:
  - function:src/a.ts:run
symbols:
  "function:src/a.ts:run":
    label: plain
    note: 无冒号写法
    file: src/a.ts
    line: 1
  "function:src/a.ts:run:":
    label: colon
    note: 带冒号写法
    file: src/a.ts
    line: 2
groups:
  - id: block-run
    title: 运行
    level: 1
    description: 运行构件
    contract: 输入 -> 输出
    members: [function:src/a.ts:run]
edges: []
`, 'colon-conflict');
    const conflictDoc = loadMapDoc(conflictRoot).doc;
    assert.ok(conflictDoc.symbols['function:src/a.ts:run'], 'the exact key is kept');
    assert.ok(conflictDoc.symbols['function:src/a.ts:run:'], 'the colon key is kept too');
    assert.strictEqual(conflictDoc.symbols['function:src/a.ts:run'].label, 'plain');
    assert.strictEqual(conflictDoc.symbols['function:src/a.ts:run:'].label, 'colon');
    const conflictText = runCheck(conflictRoot);
    assert.strictEqual(conflictText.status, 0, `both spellings stay readable:\n${conflictText.output}`);
    assert.ok(conflictText.output.includes('两个 key 都保留'), 'the conflict is explained in the warning');
    console.log('ok - SYMBOL-KEY-COLON normalises the key, keeps both spellings and context resolves it');

    // --- 5. design budget: design tier, not the evidence small tier ------------------
    const sevenRoot = workspaceWithMap(designModules(7, 7), 'budget7');
    const sevenText = runCheck(sevenRoot);
    assert.ok(!sevenText.output.includes('BUDGET-ROOTS'), `7 design modules are within the design tier:\n${sevenText.output}`);
    assert.ok(!sevenText.output.includes('BUDGET-LEAFGROUPS'), '7 L1 components are within the design tier');
    assert.ok(sevenText.output.includes('design档') || sevenText.output.includes('设计态'), 'the receipt says the design tier is in effect');
    const nineRoot = workspaceWithMap(designModules(9, 9), 'budget9');
    const nineText = runCheck(nineRoot);
    assert.ok(nineText.output.includes('BUDGET-ROOTS'), '9 design modules exceed the design tier and warn');
    assert.ok(/BUDGET-ROOTS[^\n]*design档 2–8/.test(nineText.output), 'the warning names the design range');
    const overrideRoot = workspaceWithMap(
        designModules(9, 9).replace('bands:', 'budget_override:\n  reason: 真实设计就是 9 个模块\n  roots: 9\nbands:'),
        'budget-override',
    );
    const overrideText = runCheck(overrideRoot);
    assert.ok(!overrideText.output.includes('BUDGET-ROOTS'), 'budget_override still suppresses under the design tier');
    console.log('ok - design budget ROOTS/LEAFGROUPS use the design tier, budget_override still wins');

    // --- 6. --json: stable document, same exit code, actionable issues --------------
    const validJson = checkJson(validRoot);
    assert.strictEqual(validJson.json.schema, 'cfiwv-check/1');
    assert.strictEqual(validJson.json.ok, true);
    assert.strictEqual(validJson.json.exitCode, 0);
    assert.strictEqual(validJson.json.exitCode, validText.status, 'JSON exitCode matches the text mode exit code');
    assert.strictEqual(validJson.json.summary.errors, 0);
    assert.ok(validJson.json.summary.warnings > 0, 'warnings are counted');
    assert.strictEqual(validJson.json.summary.errors + validJson.json.summary.warnings, validJson.json.issues.length);
    assert.ok(validJson.stdout.trimStart().startsWith('{'), 'JSON mode prints only the document');

    const brokenJson = checkJson(brokenRoot);
    assert.strictEqual(brokenJson.status, 1);
    assert.strictEqual(brokenJson.json.ok, false);
    assert.strictEqual(brokenJson.json.exitCode, brokenText.status, 'JSON/text exit codes agree');
    assert.ok(brokenJson.json.summary.errors > 0);
    for (const issue of brokenJson.json.issues) {
        assert.ok(typeof issue.code === 'string' && issue.code.length > 0, 'every issue has a code');
        assert.ok(issue.severity === 'error' || issue.severity === 'warn', 'severity is error|warn');
        assert.ok(typeof issue.detail === 'string' && issue.detail.length > 0, 'every issue has a detail');
        assert.ok(typeof issue.where === 'string' && issue.where.length > 0, `every issue has a where: ${issue.code}`);
        if (issue.fix !== undefined) {
            assert.ok(issue.fix.length > 4, `fix is actionable: ${issue.code}`);
        }
    }
    const dupIssue = brokenJson.json.issues.find((issue) => issue.code === 'REQ-DUP');
    assert.ok(dupIssue.fix && dupIssue.related && dupIssue.related.includes('REQ-001'), 'REQ-DUP carries fix + related');
    const unknownIssue = brokenJson.json.issues.find((issue) => issue.code === 'REQ-UNKNOWN');
    assert.strictEqual(unknownIssue.where, 'group:mod-save');
    assert.deepStrictEqual(unknownIssue.related, ['REQ-999']);
    const brokenTextCodes = new Set(brokenText.output.match(/FAIL\s+([A-Z][A-Z0-9-]+)/g).map((line) => line.split(/\s+/)[1]));
    for (const code of ['REQ-SHAPE', 'REQ-DUP', 'REQ-UNKNOWN', 'ADR-DUP']) {
        assert.ok(Array.from(brokenTextCodes).includes(code), `${code} appears as FAIL in text mode too`);
    }

    const prefixJson = checkJson(prefixRoot);
    const prefixIssue = prefixJson.json.issues.find((issue) => issue.code === 'EDGE-GROUP-PREFIX');
    assert.ok(prefixIssue, 'EDGE-GROUP-PREFIX in JSON');
    assert.strictEqual(prefixIssue.where, 'group:mod-a');
    assert.strictEqual(prefixIssue.fix, 'group:mod-a');
    assert.deepStrictEqual(prefixIssue.related, ['mod-a']);
    const memberIssue = prefixJson.json.issues.find((issue) => issue.code === 'GROUP-MEMBER-PREFIX');
    assert.strictEqual(memberIssue.fix, 'group:mod-a');
    assert.ok(prefixJson.json.issues.every((issue) => !String(issue.code).includes('EDGE-ENDPOINT')));
    console.log('ok - map check --json: cfiwv-check/1, stable codes/where/fix/related, exit codes match');

    // --- 7. --strict promotes warnings (except drift) in both modes -----------------
    const strictJson = checkJson(validRoot, ['--strict']);
    assert.strictEqual(strictJson.status, 1, '--strict turns warnings into failure');
    assert.strictEqual(strictJson.json.exitCode, 1);
    assert.ok(
        strictJson.json.issues.some((issue) => issue.severity === 'error' && issue.code === 'FILE-CHECK-SKIPPED'),
        'a promoted warning is an error in the JSON list',
    );
    const strictText = runCheck(validRoot, ['--strict']);
    assert.strictEqual(strictText.status, 1);
    assert.ok(strictText.output.includes('STRICT'), 'text mode keeps the STRICT receipt');
    console.log('ok - --strict promotes warnings in text and JSON mode');

    // --- 8. usage errors stay exit 2 (and stay parseable under --json) --------------
    const missingRoot = path.join(RUN_DIR, 'does-not-exist');
    const usageJson = checkJson(missingRoot);
    assert.strictEqual(usageJson.status, 2, 'a missing --root is still exit 2');
    assert.strictEqual(usageJson.json.ok, false);
    assert.strictEqual(usageJson.json.exitCode, 2);
    assert.deepStrictEqual(usageJson.json.summary, { errors: 1, warnings: 0 });
    assert.strictEqual(usageJson.json.issues[0].code, 'CANVAS-CHECK-USAGE');
    assert.ok(usageJson.json.issues[0].detail.includes('不存在'));
    console.log('ok - usage failures keep exit code 2 and return a JSON issue');

    // --- 9. the committed repo map still passes through the core checker ------------
    const repoText = runCheck(REPO);
    assert.strictEqual(repoText.status, 0, `the repository map must stay green:\n${repoText.output.slice(-800)}`);
    assert.ok(repoText.stdout.includes('canvas map OK'));
    const repoJson = checkJson(REPO);
    assert.strictEqual(repoJson.json.exitCode, 0);
    assert.strictEqual(repoJson.json.ok, true);
    assert.strictEqual(codesOf(repoJson.json).includes('REQ-SHAPE'), false, 'the repo map has no requirements model yet');
    console.log('ok - the committed .cfiwv/groups.yaml is still accepted');

    console.log('OK canvas-check-requirements: REQ/ADR/design budget/prefix/colon/JSON');
} finally {
    for (const root of tempRoots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
    fs.rmSync(RUN_DIR, { recursive: true, force: true });
}
