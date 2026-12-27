// test/core/cli-skills-install.test.js
// Distribution path for the CLI + skills:
//   - `cfiwv skill install|check` require an explicit `--dest DIR` (no guessed ~/.dsh/skills),
//     write exactly there, and different dests never overwrite each other;
//   - `scripts/install-cli.sh` turns an installed extension's out/cli/cfiwv.js + a node binary
//     into a `cfiwv` wrapper that works from any cwd, with --ext/--node/--dest and auto-detect.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const CLI = path.join(REPO, 'out', 'cli', 'cfiwv.js');
const BUILD_CLI = path.join(REPO, 'scripts', 'build-cli.js');
const INSTALL_CLI = path.join(REPO, 'scripts', 'install-cli.sh');

// --- keep the bundle current: these tests drive out/cli/cfiwv.js -----------------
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
    walk(path.join(REPO, 'src', 'core'));
    const cliSource = path.join(REPO, 'cli', 'cfiwv.ts');
    if (fs.existsSync(cliSource)) newest = Math.max(newest, fs.statSync(cliSource).mtimeMs);
    return newest;
}

if (!fs.existsSync(CLI) || fs.statSync(CLI).mtimeMs < newestSourceMtime()) {
    execFileSync(process.execPath, [BUILD_CLI], { cwd: REPO, stdio: 'inherit' });
}

const roots = [];
function makeTemp(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    roots.push(dir);
    return dir;
}

process.on('exit', () => {
    for (const root of roots) {
        try {
            fs.rmSync(root, { recursive: true, force: true });
        } catch {
            /* best effort */
        }
    }
});

function runCli(args, options = {}) {
    const result = spawnSync(process.execPath, [CLI, ...args], {
        cwd: options.cwd || REPO,
        encoding: 'utf8',
        env: { ...process.env, ...(options.env || {}) },
        timeout: 120000,
    });
    assert.strictEqual(result.error, undefined, `spawn failed: ${result.error}`);
    return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// --- 1. skill install/check require an explicit --dest ---------------------------
{
    for (const sub of ['install', 'check']) {
        const run = runCli(['skill', sub, '--json']);
        assert.strictEqual(run.code, 2, `skill ${sub} without --dest must exit 2, got ${run.code}\n${run.stdout}\n${run.stderr}`);
        assert.match(run.stderr, /--dest/, `skill ${sub} must say --dest is required`);
        assert.match(run.stderr, /必填|REQUIRED|required/i, `skill ${sub} must say --dest is required in words`);
        assert.ok(!run.stdout.includes('installed'), 'nothing may be installed without --dest');
    }
}

// --- 2. install really writes into the given directory ---------------------------
{
    const dest = path.join(makeTemp('cfiwv-skill-dest-'), 'agent-skills');
    const installed = runCli(['skill', 'install', '--dest', dest, '--json']);
    assert.strictEqual(installed.code, 0, installed.stderr);
    let result;
    try {
        result = JSON.parse(installed.stdout);
    } catch (error) {
        assert.fail(`skill install --json must print JSON: ${error.message}\n${installed.stdout.slice(0, 400)}`);
    }
    assert.strictEqual(path.resolve(result.dest), path.resolve(dest));
    assert.deepStrictEqual(result.conflicts, []);
    // All six skills are installed from the single skills/ tree.
    for (const name of ['cfiwv-architecture', 'cfiwv-design', 'cfiwv-scene', 'cfiwv-diagram', 'cfiwv-guide', 'cfiwv-node-context']) {
        assert.ok(result.installed.includes(name), `${name} must be installed into --dest (got ${result.installed.join(', ')})`);
        assert.ok(fs.existsSync(path.join(dest, name, 'SKILL.md')), `${name}/SKILL.md must exist under ${dest}`);
    }
    assert.ok(fs.existsSync(path.join(dest, 'shared', '00-运行环境与命令速查.md')), 'skills/shared must be installed next to the skills');

    // The exact same command is a no-op, and `check --dest` accepts the copy.
    const second = runCli(['skill', 'install', '--dest', dest, '--json']);
    assert.strictEqual(second.code, 0, second.stderr);
    assert.deepStrictEqual(JSON.parse(second.stdout).installed, []);
    const check = runCli(['skill', 'check', '--dest', dest, '--json']);
    assert.strictEqual(check.code, 0, check.stderr);
    assert.strictEqual(JSON.parse(check.stdout).ok, true);

    // A different --dest gets its own copy; the first directory is untouched.
    const other = path.join(makeTemp('cfiwv-skill-dest-b-'), 'agent-skills');
    const before = fs.readFileSync(path.join(dest, 'cfiwv-node-context', 'SKILL.md'), 'utf8');
    const otherInstall = runCli(['skill', 'install', '--dest', other, '--json']);
    assert.strictEqual(otherInstall.code, 0, otherInstall.stderr);
    assert.ok(fs.existsSync(path.join(other, 'cfiwv-node-context', 'SKILL.md')));
    assert.strictEqual(fs.readFileSync(path.join(dest, 'cfiwv-node-context', 'SKILL.md'), 'utf8'), before, 'installing into another dest must not modify the first copy');

    // `~` expands to HOME even when the shell passed it through literally.
    const home = makeTemp('cfiwv-skill-home-');
    const tilde = runCli(['skill', 'install', '--dest', '~/agent-skills', '--json'], { env: { HOME: home } });
    assert.strictEqual(tilde.code, 0, tilde.stderr);
    assert.strictEqual(path.resolve(JSON.parse(tilde.stdout).dest), path.join(home, 'agent-skills'));
    assert.ok(fs.existsSync(path.join(home, 'agent-skills', 'cfiwv-guide', 'SKILL.md')), '--dest ~/... must resolve against HOME');
}

// --- 3. install-cli.sh: explicit extension + node -------------------------------
{
    const dir = makeTemp('cfiwv-install-cli-');
    const binDir = path.join(dir, 'bin');
    const run = spawnSync('bash', [INSTALL_CLI, '--dest', binDir, '--ext', REPO, '--node', process.execPath, '--force'], {
        encoding: 'utf8',
        timeout: 120000,
    });
    assert.strictEqual(run.status, 0, `install-cli.sh failed:\n${run.stdout}\n${run.stderr}`);
    const wrapper = path.join(binDir, 'cfiwv');
    assert.ok(fs.existsSync(wrapper), 'wrapper must be written to --dest');
    assert.ok((fs.statSync(wrapper).mode & 0o111) !== 0, 'wrapper must be executable');
    const body = fs.readFileSync(wrapper, 'utf8');
    assert.ok(body.includes(`CFIWV_CLI='${path.join(REPO, 'out', 'cli', 'cfiwv.js')}'`), `wrapper must point at the extension CLI:\n${body}`);
    assert.ok(body.startsWith('#!/bin/sh'), 'wrapper must be a plain sh script');

    // Version check printed by the script itself + the wrapper must work from any cwd.
    assert.match(run.stdout, /cfiwv v\d+\.\d+\.\d+/, `install-cli.sh must verify the wrapper:\n${run.stdout}`);
    const version = spawnSync(wrapper, ['--version'], { cwd: '/', encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(version.status, 0, version.stderr);
    assert.match(version.stdout.trim(), /^cfiwv v\d+\.\d+\.\d+$/);

    // Re-running without --force is fine for our own wrapper.
    const again = spawnSync('bash', [INSTALL_CLI, '--dest', binDir, '--ext', REPO, '--node', process.execPath], { encoding: 'utf8' });
    assert.strictEqual(again.status, 0, again.stderr);

    // A foreign file at the target path is refused unless --force is passed.
    const foreignDir = path.join(dir, 'foreign');
    fs.mkdirSync(foreignDir, { recursive: true });
    const foreign = path.join(foreignDir, 'cfiwv');
    fs.writeFileSync(foreign, '#!/bin/sh\necho not-cfiwv\n', 'utf8');
    const refused = spawnSync('bash', [INSTALL_CLI, '--dest', foreignDir, '--ext', REPO, '--node', process.execPath], { encoding: 'utf8' });
    assert.strictEqual(refused.status, 2, 'a foreign cfiwv file must be refused without --force');
    assert.match(refused.stderr, /--force/);
    assert.strictEqual(fs.readFileSync(foreign, 'utf8'), '#!/bin/sh\necho not-cfiwv\n', 'refusal must not touch the foreign file');
    const forced = spawnSync('bash', [INSTALL_CLI, '--dest', foreignDir, '--ext', REPO, '--node', process.execPath, '--force'], { encoding: 'utf8' });
    assert.strictEqual(forced.status, 0, forced.stderr);
    assert.ok(fs.readFileSync(foreign, 'utf8').includes('CFIWV_CLI='), '--force must replace the foreign file with a wrapper');
}

// --- 4. install-cli.sh: auto-detect the installed extension ----------------------
// Simulate a VSIX-only machine: the script lives outside the checkout, no --ext is passed, and
// the only extension under the fake HOME is a versioned dir holding out/cli/cfiwv.js.
{
    const home = makeTemp('cfiwv-install-home-');
    const extDir = path.join(home, '.vscode-server', 'extensions', 'cpp-code-graph.cpp-code-graph-cfiwv-9.9.9');
    fs.mkdirSync(path.join(extDir, 'out', 'cli'), { recursive: true });
    fs.symlinkSync(path.join(REPO, 'out', 'cli', 'cfiwv.js'), path.join(extDir, 'out', 'cli', 'cfiwv.js'));
    const scriptDir = makeTemp('cfiwv-install-script-');
    const script = path.join(scriptDir, 'install-cli.sh');
    fs.copyFileSync(INSTALL_CLI, script);
    fs.chmodSync(script, 0o755);

    const binDir = path.join(scriptDir, 'bin');
    const run = spawnSync('bash', [script, '--dest', binDir, '--node', process.execPath], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home, CFIWV_EXT: '', CFIWV_NODE: '' },
        timeout: 120000,
    });
    assert.strictEqual(run.status, 0, `auto-detect failed:\n${run.stdout}\n${run.stderr}`);
    assert.ok(run.stdout.includes(extDir), `auto-detect must pick the installed extension under HOME:\n${run.stdout}`);
    const body = fs.readFileSync(path.join(binDir, 'cfiwv'), 'utf8');
    assert.ok(body.includes(path.join(extDir, 'out', 'cli', 'cfiwv.js')), `wrapper must point into the detected extension:\n${body}`);
}

console.log('OK cli-skills-install: explicit --dest, per-dest installs, ~ expansion, install-cli.sh explicit + auto-detect');
