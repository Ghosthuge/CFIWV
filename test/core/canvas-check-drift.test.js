// test/core/canvas-check-drift.test.js
// Git drift detection: `cfiwv map check --code <tree>` tells the author which referenced
// files may be stale because the code moved since the map was last verified (`verified_at`),
// and `cfiwv map drift [--json]` reports the same thing as a table / machine-readable JSON.
//
// Everything here runs against real git repositories created in temp dirs: a drift report
// that cannot survive a real `git diff` is not worth having.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const pluginRoot = path.join(__dirname, '..', '..');
const cli = path.join(pluginRoot, 'out', 'cli', 'cfiwv.js');
// CORE_SCHEMA: plain maps/lists/scalars only, so a map file can never construct objects.
const yaml = require(path.join(pluginRoot, 'node_modules', 'js-yaml'));
const loadYaml = (text) => yaml.load(text, { schema: yaml.CORE_SCHEMA });

// --- keep the bundle honest: the test drives out/cli/cfiwv.js, so it must be current ---
function newestSourceMtime() {
    let newest = 0;
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.name.endsWith('.ts')) {
                newest = Math.max(newest, fs.statSync(full).mtimeMs);
            }
        }
    };
    walk(path.join(pluginRoot, 'src', 'core'));
    const cliSource = path.join(pluginRoot, 'cli', 'cfiwv.ts');
    if (fs.existsSync(cliSource)) newest = Math.max(newest, fs.statSync(cliSource).mtimeMs);
    return newest;
}

if (!fs.existsSync(cli) || fs.statSync(cli).mtimeMs < newestSourceMtime()) {
    execFileSync(process.execPath, [path.join(pluginRoot, 'scripts', 'build-cli.js')], {
        cwd: pluginRoot,
        stdio: 'ignore',
    });
}

// --- helpers ---------------------------------------------------------------------------

/** Create a git repo with one commit containing `files`; returns the commit hash. */
function makeGitRepo(root, files, message = 'init') {
    fs.mkdirSync(root, { recursive: true });
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@test.com'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root, stdio: 'ignore' });
    for (const [file, content] of Object.entries(files)) {
        const full = path.join(root, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }
    execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', message], { cwd: root, stdio: 'ignore' });
    return head(root);
}

function head(root) {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

/** Rewrite one file in a repo and commit it; returns the new HEAD. */
function commitChange(root, file, content, message = 'change') {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    execFileSync('git', ['add', '--', file], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', message], { cwd: root, stdio: 'ignore' });
    return head(root);
}

function makeWorkspace(prefix) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
    return tmp;
}

function writeMap(root, yamlText) {
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), yamlText);
}

function readMap(root) {
    return fs.readFileSync(path.join(root, '.cfiwv', 'groups.yaml'), 'utf8');
}

function runCli(args) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    return {
        stdout: result.stdout || '',
        stderr: result.stderr || '',
        exitCode: result.status === null ? -1 : result.status,
    };
}

function runCheck(root, code, extra = []) {
    return runCli(['map', 'check', '--root', root, '--code', code, ...extra]);
}

function cleanup(dir) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

/** A minimal map that passes every rule (so `--stamp` is allowed to write). */
function mapYaml({ files, verifiedAt, groups }) {
    const nodes = files.map((file, index) => `  - fn:s${index}`);
    const symbols = files
        .map((file, index) => `  fn:s${index}:\n    file: ${file}\n    line: 1\n    note: does ${index}`)
        .join('\n');
    const members = files.map((_, index) => `fn:s${index}`).join(', ');
    const groupLines = (groups || [{ id: 'core', title: 'KernelCore', description: 'the core' }])
        .map((group) => `  - id: ${group.id}\n    title: ${group.title}\n    members: [${group.members || members}]\n    description: ${group.description}`)
        .join('\n');
    const verified = verifiedAt === undefined ? '' : `verified_at: ${verifiedAt}\n`;
    return [
        'schema: cfiwv-groups/1',
        'summary: drift test map',
        verified + 'nodes:',
        nodes.join('\n'),
        'symbols:',
        symbols,
        'groups:',
        groupLines,
        '',
    ].join('\n');
}

const allOutput = (result) => `${result.stdout}\n${result.stderr}`;

// --- 1. stale: the code moved after the map was verified -------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-stale-');
    const baseline = makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n', 'b.c': 'int b(void) { return 2; }\n' });
    writeMap(tmp, mapYaml({ files: ['a.c', 'b.c'], verifiedAt: baseline }));
    commitChange(tmp, 'a.c', 'int a(void) { return 42; }\n', 'touch a.c');

    const result = runCheck(tmp, tmp);
    const out = allOutput(result);
    assert.ok(out.includes('DRIFT-STALE'), `expected DRIFT-STALE, got:\n${out}`);
    assert.ok(out.includes('a.c'), `the changed referenced file is named:\n${out}`);
    assert.ok(!out.includes('b.c'), `an unchanged referenced file is not named:\n${out}`);
    assert.ok(out.includes('已提交的变更 1 个'), `the committed-change count is reported:\n${out}`);

    // The same facts, machine-readable, for an agent.
    const json = runCli(['map', 'drift', '--root', tmp, '--code', tmp, '--json']);
    const parsed = JSON.parse(json.stdout);
    assert.strictEqual(parsed.length, 1, 'one repo');
    assert.strictEqual(parsed[0].status, 'stale');
    assert.deepStrictEqual(parsed[0].changedReferenced, ['a.c'], 'changedReferenced names the file');
    assert.strictEqual(parsed[0].unchangedReferenced, 1);
    assert.strictEqual(json.exitCode, 1, 'a stale map exits 1');
    assert.ok(parsed[0].diffCmd && parsed[0].diffCmd.includes('a.c'), 'a ready-to-run diff command is offered');
    cleanup(tmp);
    console.log('ok - a referenced file that changed after the baseline is reported as DRIFT-STALE');
}

// --- 2. ok: verified_at is still HEAD --------------------------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-ok-');
    const baseline = makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    writeMap(tmp, mapYaml({ files: ['a.c'], verifiedAt: baseline }));

    const result = runCheck(tmp, tmp);
    const out = allOutput(result);
    assert.ok(out.includes('ok   drift'), `expected an ok drift line, got:\n${out}`);
    assert.ok(!out.includes('DRIFT-'), `no drift warning when nothing moved:\n${out}`);
    assert.strictEqual(result.exitCode, 0, 'drift never fails a passing map');
    cleanup(tmp);
    console.log('ok - a baseline equal to HEAD reports ok and no warning');
}

// --- 3. unstamped: nothing was ever verified -------------------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-unstamped-');
    makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    writeMap(tmp, mapYaml({ files: ['a.c'] }));

    const result = runCheck(tmp, tmp);
    const out = allOutput(result);
    assert.ok(out.includes('DRIFT-UNSTAMPED'), `expected DRIFT-UNSTAMPED, got:\n${out}`);
    assert.strictEqual(result.exitCode, 0, 'an unstamped map is advisory, not a failure');
    cleanup(tmp);
    console.log('ok - a map without verified_at reports DRIFT-UNSTAMPED');
}

// --- 4. no-git: --code is not a git work tree ------------------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-nogit-');
    fs.writeFileSync(path.join(tmp, 'a.c'), 'int a(void) { return 1; }\n');
    writeMap(tmp, mapYaml({ files: ['a.c'] }));

    const result = runCheck(tmp, tmp);
    const out = allOutput(result);
    assert.ok(out.includes('DRIFT-NO-GIT'), `expected DRIFT-NO-GIT, got:\n${out}`);
    assert.strictEqual(result.exitCode, 0, 'a non-git code tree still passes the map check');
    cleanup(tmp);
    console.log('ok - a non-git --code tree reports DRIFT-NO-GIT');
}

// --- 5. baseline-gone: the recorded commit is no longer in the history -----------------
{
    const tmp = makeWorkspace('cfiwv-drift-gone-');
    makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    // 40 hex chars: shaped like a commit, but this one was never in this repository.
    writeMap(tmp, mapYaml({ files: ['a.c'], verifiedAt: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }));

    const result = runCheck(tmp, tmp);
    const out = allOutput(result);
    assert.ok(out.includes('DRIFT-BASELINE-GONE'), `expected DRIFT-BASELINE-GONE, got:\n${out}`);
    assert.ok(!out.includes('DRIFT-STALE'), 'a missing baseline is not reported as stale');
    cleanup(tmp);
    console.log('ok - a baseline that is not in the history reports DRIFT-BASELINE-GONE');
}

// --- 6. multi-repo: each git repo is judged on its own ---------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-multi-');
    const kernel = path.join(tmp, 'kernel');
    const vendor = path.join(tmp, 'vendor', 'rockchip');
    const kernelBase = makeGitRepo(kernel, { 'drivers/pci/probe.c': 'int probe(void) { return 1; }\n' });
    const vendorBase = makeGitRepo(vendor, { 'hal.c': 'int hal(void) { return 1; }\n' });
    writeMap(tmp, mapYaml({
        files: ['kernel/drivers/pci/probe.c', 'vendor/rockchip/hal.c'],
        verifiedAt: `{"kernel": "${kernelBase}", "vendor/rockchip": "${vendorBase}"}`,
        groups: [
            { id: 'pci', title: 'PciProbe', members: 'fn:s0', description: 'pci probing' },
            { id: 'hal', title: 'RockchipHal', members: 'fn:s1', description: 'vendor hal' },
        ],
    }));
    commitChange(kernel, 'drivers/pci/probe.c', 'int probe(void) { return 2; }\n', 'touch probe.c');

    const result = runCheck(tmp, tmp);
    const out = allOutput(result);
    assert.ok(out.includes('DRIFT-STALE') && out.includes('kernel'), `kernel is stale:\n${out}`);
    assert.ok(out.includes('vendor/rockchip') && out.includes('ok   drift'), `vendor is ok:\n${out}`);
    assert.ok(!/DRIFT-STALE[^\n]*vendor/.test(out), 'the clean repo is not reported as stale');

    const json = runCli(['map', 'drift', '--root', tmp, '--code', tmp, '--json']);
    const parsed = JSON.parse(json.stdout);
    assert.strictEqual(parsed.length, 2, 'both repos are reported separately');
    const byRepo = Object.fromEntries(parsed.map((entry) => [entry.repo, entry]));
    assert.strictEqual(byRepo.kernel.status, 'stale');
    assert.strictEqual(byRepo['vendor/rockchip'].status, 'ok');
    assert.deepStrictEqual(byRepo.kernel.changedReferenced, ['drivers/pci/probe.c']);
    // The command is meant to be copy-pasted from any cwd, so it uses the absolute repo root.
    assert.ok(
        byRepo.kernel.diffCmd.startsWith(`git -C ${kernel} diff `),
        `the diff command names the repo absolutely:\n${byRepo.kernel.diffCmd}`,
    );
    cleanup(tmp);
    console.log('ok - two repos under one --code root are reported separately (one stale, one ok)');
}

// --- 6b. a sibling repo referenced through `../` is still tracked ----------------------
{
    // `07-环境与仓适配` §3 tells authors to point `--code` at the main repo and reference the
    // others with `../` paths, so drift must follow those out of the code root.
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-drift-sibling-'));
    const main = path.join(base, 'main');
    const uboot = path.join(base, 'u-boot');
    const mainBase = makeGitRepo(main, { 'a.c': 'int a(void) { return 1; }\n' });
    const ubootBase = makeGitRepo(uboot, { 'board.c': 'int board(void) { return 1; }\n' });
    writeMap(main, mapYaml({
        files: ['a.c', '../u-boot/board.c'],
        verifiedAt: `{".": "${mainBase}", "../u-boot": "${ubootBase}"}`,
    }));
    commitChange(uboot, 'board.c', 'int board(void) { return 2; }\n', 'touch board.c');

    const json = runCli(['map', 'drift', '--root', main, '--code', main, '--json']);
    const parsed = JSON.parse(json.stdout);
    const byRepo = Object.fromEntries(parsed.map((entry) => [entry.repo, entry]));
    assert.ok(byRepo['../u-boot'], `the sibling repo is reported:\n${json.stdout}`);
    assert.strictEqual(byRepo['../u-boot'].status, 'stale', 'the sibling repo is judged on its own');
    assert.deepStrictEqual(byRepo['../u-boot'].changedReferenced, ['board.c']);
    assert.strictEqual(byRepo['.'].status, 'ok', 'the main repo is unaffected');
    cleanup(base);
    console.log('ok - a sibling repo referenced through ../ is tracked too');
}

// --- 7. --stamp: a passing check records the current HEAD ------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-stamp-');
    const baseline = makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    writeMap(tmp, mapYaml({ files: ['a.c'], verifiedAt: baseline }));
    const newHead = commitChange(tmp, 'a.c', 'int a(void) { return 7; }\n', 'touch a.c');

    const before = runCheck(tmp, tmp);
    assert.ok(allOutput(before).includes('DRIFT-STALE'), 'stale before stamping');

    const stamped = runCheck(tmp, tmp, ['--stamp']);
    assert.strictEqual(stamped.exitCode, 0, `a passing map with --stamp exits 0:\n${allOutput(stamped)}`);
    const yamlText = readMap(tmp);
    // Parse rather than substring-match: a bare `includes(newHead)` would also pass if the
    // hash leaked into an unrelated field, or if verified_at were written as a list.
    const stampedDoc = loadYaml(yamlText);
    assert.strictEqual(stampedDoc.verified_at, newHead, `verified_at holds exactly HEAD:\n${yamlText}`);

    const after = runCheck(tmp, tmp);
    assert.ok(allOutput(after).includes('ok   drift'), 'the map is no longer stale after stamping');
    assert.ok(!allOutput(after).includes('DRIFT-STALE'), 'and no stale warning remains');

    // A map that still has issues must not be stamped.
    const broken = makeWorkspace('cfiwv-drift-stamp-broken-');
    makeGitRepo(broken, { 'a.c': 'int a(void) { return 1; }\n' });
    writeMap(broken, mapYaml({ files: ['a.c'] }).replace('    note: does 0\n', ''));
    const failed = runCheck(broken, broken, ['--stamp']);
    assert.notStrictEqual(failed.exitCode, 0, 'a map with issues still fails');
    assert.ok(!readMap(broken).includes('verified_at'), 'and --stamp wrote nothing');
    cleanup(tmp);
    cleanup(broken);
    console.log('ok - --stamp writes verified_at only when the check passes');
}

// --- 8. injection: a hostile verified_at is ignored, never executed --------------------
{
    const tmp = makeWorkspace('cfiwv-drift-inject-');
    makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    const canary = path.join(tmp, 'canary.txt');
    // The value never reaches a shell: git runs through execFileSync with an argument array,
    // and anything that is not 7-40 hex chars is rejected before the first git call.
    writeMap(tmp, mapYaml({ files: ['a.c'], verifiedAt: '"; touch canary.txt; rm -rf /"' }));

    const result = runCheck(tmp, tmp);
    const out = allOutput(result);
    assert.ok(out.includes('DRIFT-UNSTAMPED'), `a non-commit baseline is treated as unstamped:\n${out}`);
    assert.ok(!out.includes('DRIFT-STALE'), 'and never as a stale baseline');
    assert.ok(!fs.existsSync(canary), 'nothing was executed');
    assert.ok(fs.existsSync(path.join(tmp, 'a.c')), 'the repository is untouched');
    assert.strictEqual(result.exitCode, 0, 'the map itself still checks out');

    const json = runCli(['map', 'drift', '--root', tmp, '--code', tmp, '--json']);
    const parsed = JSON.parse(json.stdout);
    assert.strictEqual(parsed[0].status, 'unstamped', 'the JSON view agrees');
    cleanup(tmp);
    console.log('ok - a shell-looking verified_at is ignored (treated as unstamped) and never executed');
}

// --- 9. `map drift --json` is valid JSON ------------------------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-json-');
    const baseline = makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    writeMap(tmp, mapYaml({ files: ['a.c'], verifiedAt: baseline }));

    const result = runCli(['map', 'drift', '--root', tmp, '--code', tmp, '--json']);
    assert.strictEqual(result.exitCode, 0, `an up-to-date map exits 0:\n${allOutput(result)}`);
    let parsed;
    try {
        parsed = JSON.parse(result.stdout);
    } catch (error) {
        assert.fail(`map drift --json must print valid JSON, got:\n${result.stdout}\n${error}`);
    }
    assert.ok(Array.isArray(parsed), 'the payload is an array of per-repo results');
    assert.strictEqual(parsed[0].repo, '.', 'the root repo is named "."');
    assert.strictEqual(parsed[0].status, 'ok');
    assert.strictEqual(parsed[0].behind, 0);
    for (const key of ['repo', 'repoRoot', 'status', 'baseline', 'head', 'behind', 'changedReferenced', 'dirtyReferenced', 'untrackedReferenced', 'unchangedReferenced', 'diffCmd', 'worktreeCmd']) {
        assert.ok(key in parsed[0], `every result carries ${key}`);
    }

    const table = runCli(['map', 'drift', '--root', tmp, '--code', tmp]);
    assert.ok(table.stdout.includes('变更/引用'), `the human table is printed by default:\n${table.stdout}`);
    cleanup(tmp);
    console.log('ok - cfiwv map drift --json prints a valid JSON array (and the table without --json)');
}

// --- 10. a missing or unparsable map is reported, not read as "nothing to check" ------
{
    const missing = makeWorkspace('cfiwv-drift-nomap-');
    const r1 = runCli(['map', 'drift', '--root', missing, '--code', missing]);
    assert.strictEqual(r1.exitCode, 1, `a missing map exits 1:\n${allOutput(r1)}`);
    assert.ok(r1.stdout.includes('groups.yaml 不存在'), `the missing file is named:\n${r1.stdout}`);
    assert.ok(!r1.stdout.includes('漂移检测跳过'), 'a missing map must not be reported as "nothing to check"');
    cleanup(missing);

    const broken = makeWorkspace('cfiwv-drift-badmap-');
    fs.mkdirSync(path.join(broken, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(broken, '.cfiwv', 'groups.yaml'), 'schema: [unclosed\n', 'utf8');
    const r2 = runCli(['map', 'drift', '--root', broken, '--code', broken]);
    assert.strictEqual(r2.exitCode, 1, `an unparsable map exits 1:\n${allOutput(r2)}`);
    assert.ok(r2.stdout.includes('解析失败'), `the parse failure is reported:\n${r2.stdout}`);
    cleanup(broken);

    console.log('ok - a missing or unparsable map is reported as such, never as "no repos found"');
}

// --- 11. uncommitted worktree edits count as drift --------------------------------------
{
    // The common authoring case: baseline still equals HEAD, but the file the diagram points
    // at has been edited and not yet committed. Reporting "ok / 无需核对" here would be the
    // single most misleading answer the tool could give.
    const tmp = makeWorkspace('cfiwv-drift-dirty-');
    const baseline = makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n', 'b.c': 'int b(void) { return 2; }\n' });
    writeMap(tmp, mapYaml({ files: ['a.c', 'b.c'], verifiedAt: baseline }));
    fs.writeFileSync(path.join(tmp, 'a.c'), 'int a(void) { return 99; }\n', 'utf8');

    const json = runCli(['map', 'drift', '--root', tmp, '--code', tmp, '--json']);
    const parsed = JSON.parse(json.stdout);
    assert.strictEqual(parsed[0].status, 'stale', `an uncommitted edit makes the repo stale:\n${json.stdout}`);
    assert.deepStrictEqual(parsed[0].changedReferenced, [], 'nothing changed between baseline and HEAD');
    assert.deepStrictEqual(parsed[0].dirtyReferenced, ['a.c'], 'the edited file is named as dirty');
    assert.ok(parsed[0].worktreeCmd && parsed[0].worktreeCmd.includes('a.c'), 'a worktree diff command is offered');
    assert.strictEqual(parsed[0].diffCmd, null, 'no committed-range diff is offered');

    const out = allOutput(runCheck(tmp, tmp));
    assert.ok(out.includes('DRIFT-STALE') && out.includes('未提交的改动'), `the check warns about it:\n${out}`);
    cleanup(tmp);
    console.log('ok - an uncommitted edit to a referenced file is reported as drift');
}

// --- 12. non-ASCII names and renames are matched against the referenced path -------------
{
    const tmp = makeWorkspace('cfiwv-drift-names-');
    const baseline = makeGitRepo(tmp, {
        'src/中文.c': 'int zh(void) { return 1; }\n',
        'src/old.c': 'int old(void) { return 1; }\n',
    });
    writeMap(tmp, mapYaml({ files: ['src/中文.c', 'src/old.c'], verifiedAt: baseline }));
    // One non-ASCII file edited, one file renamed: git would otherwise octal-escape the first
    // and list the second only under its new name.
    fs.writeFileSync(path.join(tmp, 'src/中文.c'), 'int zh(void) { return 2; }\n', 'utf8');
    execFileSync('git', ['mv', 'src/old.c', 'src/new.c'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-am', 'edit + rename'], { cwd: tmp, stdio: 'ignore' });

    const json = runCli(['map', 'drift', '--root', tmp, '--code', tmp, '--json']);
    const parsed = JSON.parse(json.stdout);
    assert.strictEqual(parsed[0].status, 'stale');
    assert.ok(
        parsed[0].changedReferenced.includes('src/中文.c'),
        `the non-ASCII path is matched unescaped:\n${json.stdout}`,
    );
    assert.ok(
        parsed[0].changedReferenced.includes('src/old.c'),
        `the renamed file is reported under the path the diagram references:\n${json.stdout}`,
    );
    cleanup(tmp);
    console.log('ok - non-ASCII names and renames are matched against the referenced path');
}

// --- 13. a symlinked code root still attributes files to the right repo -----------------
{
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-drift-symlink-'));
    const real = path.join(base, 'real');
    const baseline = makeGitRepo(real, { 'src/a.c': 'int a(void) { return 1; }\n' });
    writeMap(real, mapYaml({ files: ['src/a.c'], verifiedAt: baseline }));
    commitChange(real, 'src/a.c', 'int a(void) { return 2; }\n', 'touch a.c');
    const link = path.join(base, 'link');
    fs.symlinkSync(real, link);

    const json = runCli(['map', 'drift', '--root', link, '--code', link, '--json']);
    const parsed = JSON.parse(json.stdout);
    assert.strictEqual(parsed.length, 1, `one repo is found through the symlink:\n${json.stdout}`);
    assert.strictEqual(parsed[0].status, 'stale', 'the changed file is not silently reported as unchanged');
    assert.deepStrictEqual(parsed[0].changedReferenced, ['src/a.c'], 'the repo-relative path matches git output');
    cleanup(base);
    console.log('ok - a symlinked code root attributes files to the right repo');
}

// --- 14. a repo that tracks none of the referenced files is not treated as their owner ---
{
    // Walking up from an unrelated directory can land in a repo that owns none of the files
    // (a dotfiles repo at $HOME). It must not be stamped as their baseline.
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-drift-untracked-'));
    const outer = path.join(base, 'outer');
    const inner = path.join(outer, 'inner');
    fs.mkdirSync(inner, { recursive: true });
    makeGitRepo(outer, { 'unrelated.txt': 'x\n' });
    fs.writeFileSync(path.join(inner, 'a.c'), 'int a(void) { return 1; }\n', 'utf8');
    writeMap(inner, mapYaml({ files: ['a.c'] }));

    const json = runCli(['map', 'drift', '--root', inner, '--code', inner, '--json']);
    const parsed = JSON.parse(json.stdout);
    assert.strictEqual(parsed.length, 1, `the ancestor repo is found:\n${json.stdout}`);
    assert.strictEqual(parsed[0].status, 'untracked', 'it is reported as not owning the files');
    assert.deepStrictEqual(parsed[0].untrackedReferenced, ['inner/a.c'], 'paths are relative to the owning repo');

    const stamped = runCheck(inner, inner, ['--stamp']);
    assert.ok(!readMap(inner).includes('verified_at'), `an untracked repo is never stamped:\n${allOutput(stamped)}`);
    cleanup(base);
    console.log('ok - a repo that tracks none of the referenced files is not treated as their owner');
}

// --- 15. a baseline from another branch is reported, not silently diffed ----------------
{
    const tmp = makeWorkspace('cfiwv-drift-branch-');
    makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    const mainBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: tmp, encoding: 'utf8' }).trim();
    // The baseline commit lives only on `side`; HEAD goes on without it, so it is genuinely
    // not an ancestor and a `baseline..HEAD` diff would be meaningless.
    execFileSync('git', ['checkout', '-q', '-b', 'side'], { cwd: tmp, stdio: 'ignore' });
    const baseline = commitChange(tmp, 'a.c', 'int a(void) { return 2; }\n', 'side change');
    execFileSync('git', ['checkout', '-q', mainBranch], { cwd: tmp, stdio: 'ignore' });
    commitChange(tmp, 'b.c', 'int b(void) { return 1; }\n', 'main change');
    writeMap(tmp, mapYaml({ files: ['a.c'], verifiedAt: baseline }));

    const json = runCli(['map', 'drift', '--root', tmp, '--code', tmp, '--json']);
    const parsed = JSON.parse(json.stdout);
    assert.strictEqual(parsed[0].status, 'not-ancestor', `a diverged baseline is not diffed:\n${json.stdout}`);
    assert.strictEqual(parsed[0].diffCmd, null, 'no misleading diff command is offered');
    cleanup(tmp);
    console.log('ok - a baseline from another branch is reported as not-an-ancestor');
}

// --- 16. --baseline together with --stamp still stamps ---------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-basestamp-');
    const baseline = makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    writeMap(tmp, mapYaml({ files: ['a.c'], verifiedAt: baseline }));
    const newHead = commitChange(tmp, 'a.c', 'int a(void) { return 3; }\n', 'touch a.c');

    // A receipt with no FAIL lines, so the baseline filter finds nothing new and the check
    // returns 0 — the stamp must still run on that path.
    const receipt = path.join(tmp, 'receipt.txt');
    fs.writeFileSync(receipt, 'ok   nothing wrong\n', 'utf8');
    const stamped = runCheck(tmp, tmp, ['--baseline', receipt, '--stamp']);
    assert.strictEqual(stamped.exitCode, 0, `baseline OK exits 0:\n${allOutput(stamped)}`);
    assert.strictEqual(loadYaml(readMap(tmp)).verified_at, newHead, `--baseline must not swallow --stamp:\n${allOutput(stamped)}`);
    cleanup(tmp);
    console.log('ok - --baseline together with --stamp still stamps');
}

// --- 17. a multi-repo map is stamped in the object form --------------------------------
{
    const tmp = makeWorkspace('cfiwv-drift-multistamp-');
    const kernel = path.join(tmp, 'kernel');
    const vendor = path.join(tmp, 'vendor', 'rockchip');
    const kernelBase = makeGitRepo(kernel, { 'probe.c': 'int probe(void) { return 1; }\n' });
    const vendorBase = makeGitRepo(vendor, { 'hal.c': 'int hal(void) { return 1; }\n' });
    writeMap(tmp, mapYaml({
        files: ['kernel/probe.c', 'vendor/rockchip/hal.c'],
        verifiedAt: `{"kernel": "${kernelBase}", "vendor/rockchip": "${vendorBase}"}`,
        groups: [
            { id: 'pci', title: 'PciProbe', members: 'fn:s0', description: 'pci probing' },
            { id: 'hal', title: 'RockchipHal', members: 'fn:s1', description: 'vendor hal' },
        ],
    }));
    const newKernel = commitChange(kernel, 'probe.c', 'int probe(void) { return 2; }\n', 'touch probe.c');

    const stamped = runCheck(tmp, tmp, ['--stamp']);
    assert.strictEqual(stamped.exitCode, 0, `a passing multi-repo map stamps:\n${allOutput(stamped)}`);
    const doc = loadYaml(readMap(tmp));
    assert.strictEqual(typeof doc.verified_at, 'object', `the object form is used for multi-repo:\n${readMap(tmp)}`);
    assert.strictEqual(doc.verified_at.kernel, newKernel, 'the stale repo advanced to HEAD');
    assert.strictEqual(doc.verified_at['vendor/rockchip'], vendorBase, 'the untouched repo keeps its baseline');
    assert.ok(
        allOutput(stamped).includes('STAMP-OVER-STALE'),
        `stamping over a stale repo is announced, never silent:\n${allOutput(stamped)}`,
    );
    cleanup(tmp);
    console.log('ok - a multi-repo map is stamped in the object form');
}

// --- 18. --strict does not promote drift, so --strict --stamp cannot deadlock -----------
{
    // Drift is a freshness signal, not a structural defect. Promoting it would fail CI on any
    // unrelated commit touching a referenced file, and would make a stale map impossible to
    // stamp (the check could never pass, so --stamp could never write).
    const tmp = makeWorkspace('cfiwv-drift-strict-');
    const baseline = makeGitRepo(tmp, { 'a.c': 'int a(void) { return 1; }\n' });
    writeMap(tmp, mapYaml({ files: ['a.c'], verifiedAt: baseline }));
    commitChange(tmp, 'a.c', 'int a(void) { return 2; }\n', 'touch a.c');

    const out = allOutput(runCheck(tmp, tmp, ['--strict']));
    assert.ok(out.includes('DRIFT-STALE'), `drift is still reported under --strict:\n${out}`);
    assert.ok(!/FAIL STRICT DRIFT-/.test(out), `drift is never promoted to a failure:\n${out}`);
    cleanup(tmp);
    console.log('ok - --strict reports drift but never promotes it to a failure');
}

console.log('ok - canvas-check git drift detection');
