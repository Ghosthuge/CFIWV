// test/core/cli-map-tooling.test.js
// CLI tooling surface added for distribution and headless use:
//   - `map --help` / top-level usage must list every real subcommand (new ones included);
//   - `map export --format json` exports the whole authored model (read-only);
//   - `map check --json` forwards --json to the core checker and never silently drops it;
//   - `map --format svg` falls back to the built-in layered SVG when graphviz is unavailable;
//   - the VSIX ships all six skills under `skills/` and `scripts/install-cli.sh`.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const CLI = path.join(REPO, 'out', 'cli', 'cfiwv.js');
const BUILD_CLI = path.join(REPO, 'scripts', 'build-cli.js');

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

// --- fixture: a small, valid evidence-mode map -----------------------------------
const GROUPS_YAML = `schema: cfiwv-groups/1
summary: fixture map for CLI tooling tests
nodes:
  - function:src/a.c:handle
  - function:src/b.c:run
symbols:
  function:src/a.c:handle:
    label: handle
    note: 收到请求后做校验并转交
    file: src/a.c
    line: 10
    kind: function
  function:src/b.c:run:
    label: run
    note: 按任务顺序调用下游
    file: src/b.c
    line: 20
    kind: function
groups:
  - id: mod-a
    title: 接入入口
    level: 2
    layer: host
    members: [group:block-a]
    description: 把外部请求接进来并校验
  - id: mod-b
    title: 编排核心
    level: 2
    layer: feature
    members: [group:block-b]
    description: 编排各构件完成一次处理
  - id: block-a
    title: 请求接入
    level: 1
    members:
      - function:src/a.c:handle
    description: 收到请求后做校验并转交
  - id: block-b
    title: 处理编排
    level: 1
    members:
      - function:src/b.c:run
    description: 按任务顺序调用下游
edges:
  - from: function:src/a.c:handle
    to: function:src/b.c:run
    label: 调用
    rationale: 接入后交给编排
    kind: confirmed
    evidence: src/a.c:12
`;

const roots = [];
function makeMap() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-cli-tooling-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), GROUPS_YAML, 'utf8');
    return root;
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

function sha256(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// --- 1. help completeness --------------------------------------------------------
// Derive the real dispatcher entries from the source, then require the help text to list
// them. A new subcommand therefore fails this test until `MAP_USAGE` documents it.
{
    const cliSource = fs.readFileSync(path.join(REPO, 'cli', 'cfiwv.ts'), 'utf8');
    // Only the `cfiwv map` dispatcher: view/scene/codemap have their own subcommands and help.
    const mapSource = (() => {
        const start = cliSource.indexOf('async function cmdMap(');
        assert.ok(start > 0, 'cmdMap dispatcher not found in cli/cfiwv.ts');
        const end = cliSource.indexOf('\nfunction render(', start);
        assert.ok(end > start, 'end of cmdMap dispatcher not found');
        return cliSource.slice(start, end);
    })();
    const subcommands = [...mapSource.matchAll(/if \(args\.sub === '([a-z0-9-]+)'\)/g)].map((match) => match[1]);
    assert.ok(subcommands.length >= 25, `expected the map dispatcher to have >= 25 subcommands, got ${subcommands.length}`);
    for (const required of ['check', 'drift', 'export', 'import', 'doctor', 'schema', 'scaffold', 'evidence', 'rename', 'relocate', 'levels', 'node', 'symbol', 'group', 'edge', 'band', 'include', 'size-probe', 'diff', 'model-dump', 'bands-suggest', 'vocab-probe', 'anchor']) {
        assert.ok(subcommands.includes(required), `dispatcher is missing ${required}: ${subcommands.join(', ')}`);
    }

    const mapHelp = runCli(['map', 'help']);
    assert.strictEqual(mapHelp.code, 0, mapHelp.stderr);
    for (const sub of subcommands) {
        assert.ok(mapHelp.stdout.includes(`cfiwv map ${sub}`), `map help does not list subcommand "${sub}"`);
    }
    assert.ok(mapHelp.stdout.includes('--json'), 'map help must document --json (map check)');
    assert.ok(mapHelp.stdout.includes('map export --format json'), 'map help must document the JSON author-model export');

    const usage = runCli(['--help']);
    assert.strictEqual(usage.code, 0, usage.stderr);
    const topCommands = [...cliSource.matchAll(/case '([a-z]+)':\n\s+return cmd/g)].map((match) => match[1]);
    assert.ok(topCommands.length >= 10, `expected >= 10 top-level commands, got ${topCommands.length}`);
    for (const command of topCommands) {
        assert.ok(usage.stdout.includes(`cfiwv ${command}`), `usage does not list top-level command "${command}"`);
    }
    assert.ok(usage.stdout.includes('cfiwv help'), 'usage must list `cfiwv help` itself');
    assert.ok(usage.stdout.includes('skill install --dest DIR'), 'usage must show --dest as required for skill install');
}

// --- 2. map anchor: enumerate evidence candidates without choosing duplicates --------
{
    const root = makeMap();
    const evidence = path.join(root, 'data.json');
    fs.writeFileSync(evidence, '{\n  "frames_total": 12,\n  "frames_total": 13\n}\n', 'utf8');
    const json = runCli(['map', 'anchor', '--root', root, '--file', 'data.json', '--key', 'frames_total', '--json']);
    assert.strictEqual(json.code, 0, json.stderr);
    const report = JSON.parse(json.stdout);
    assert.strictEqual(report.schema, 'cfiwv-anchor/1');
    assert.equal(report.revision,crypto.createHash('sha256').update(fs.readFileSync(evidence)).digest('hex'));
    assert.deepStrictEqual(report.matches.map((item) => item.line), [2, 3]);
    const text = runCli(['map', 'anchor', '--root', root, '--file', 'data.json', '--text', 'frames_total']);
    assert.strictEqual(text.code, 0, text.stderr);
    assert.ok(text.stdout.includes('data.json:2:'), text.stdout);
    fs.writeFileSync(evidence, '{"MAX_LEN":1,"info":[{"LEN":2},{"LEN":3}]}');
    const field = runCli(['map','anchor','--root',root,'--file','data.json','--pointer','/info/1/LEN','--json']);
    assert.strictEqual(field.code,0,field.stderr);
    assert.deepStrictEqual(JSON.parse(field.stdout).matches.map(m=>m.text),['"LEN":3']);
    fs.writeFileSync(path.join(root,'guide.md'),'# 上电流程\n\n电源上电使能后\n至少延迟 20 ms。');
    const match = runCli(['map','anchor','--root',root,'--file','guide.md','--text','上电使能延迟','--similar','--json']);
    assert.strictEqual(match.code,0,match.stderr);
    assert.deepStrictEqual(JSON.parse(match.stdout).matches.map(m=>[m.line,m.end]),[[3,4]]);
    const missing = runCli(['map', 'anchor', '--root', root, '--file', 'data.json', '--key', 'missing_key']);
    assert.strictEqual(missing.code, 1, 'missing evidence anchor should be a non-zero result');
}

// Architectural labels are optional, independent of review state and citations.
{
    const root = makeMap();
    const cli = (...args) => runCli(['map', ...args, '--root',root,'--json']);
    const edit = (...args) => {
        const r = cli(...args,'--write');
        assert.strictEqual(r.code,0,r.stderr + r.stdout);
    };
    const pair = ['function:src/a.c:handle','function:src/b.c:run'];
    const before = JSON.parse(cli('edge','get',...pair).stdout);
    edit('group','set','mod-b','--role','storage');
    edit('edge','set',...pair,'--flow','data');
    assert.deepStrictEqual(JSON.parse(cli('edge','get',...pair).stdout),{...before,flow:'data'});
    assert.equal(JSON.parse(cli('group','get','mod-b').stdout).role,'storage');
    assert.notEqual(cli('group','set','mod-a','--role','unknown').code,0);
    assert.notEqual(cli('edge','set',...pair,'--flow','optional-unknown').code,0);
    const model = JSON.parse(cli('model-dump','--level','2').stdout);
    assert.equal(model.nodes.find(n=>n.sym==='group:mod-b').role,'storage');
    assert.equal(model.edges[0].flow,'data');
}

// --- 3. map export --format json: the whole authored model, read-only ------------
{
    const root = makeMap();
    const groupsFile = path.join(root, '.cfiwv', 'groups.yaml');
    const before = sha256(groupsFile);

    const stdoutRun = runCli(['map', 'export', '--root', root, '--format', 'json']);
    assert.strictEqual(stdoutRun.code, 0, stdoutRun.stderr);
    let model;
    try {
        model = JSON.parse(stdoutRun.stdout);
    } catch (error) {
        assert.fail(`map export --format json did not print JSON: ${error.message}\n${stdoutRun.stdout.slice(0, 400)}`);
    }
    assert.strictEqual(model.schema, 'cfiwv-map-export/1');
    assert.deepStrictEqual(model.nodes, ['function:src/a.c:handle', 'function:src/b.c:run']);
    assert.strictEqual(model.groups.length, 4);
    assert.strictEqual(model.edges.length, 1);
    assert.strictEqual(model.edges[0].from, 'function:src/a.c:handle');
    assert.strictEqual(model.edges[0].to, 'function:src/b.c:run');
    assert.deepStrictEqual(Object.keys(model.symbols).sort(), ['function:src/a.c:handle', 'function:src/b.c:run']);
    assert.strictEqual(model.symbols['function:src/a.c:handle'].label, 'handle');
    // Optional sections are null when this map does not declare them (absent != empty).
    assert.strictEqual(model.bands, null);
    assert.strictEqual(model.requirements, null);
    assert.strictEqual(model.decisions, null);
    assert.strictEqual(model.views, null);
    // Map metadata + counts are part of the author model, so a consumer can trust the export
    // without re-reading groups.yaml.
    assert.strictEqual(model.mode, 'evidence');
    assert.strictEqual(model.summary, 'fixture map for CLI tooling tests');
    assert.ok(typeof model.generatedAt === 'string' && !Number.isNaN(Date.parse(model.generatedAt)), 'generatedAt must be an ISO timestamp');
    assert.deepStrictEqual(model.counts, { nodes: 2, symbols: 2, groups: 4, edges: 1, requirements: 0, decisions: 0, views: 0 });
    for (const group of model.groups) {
        assert.ok(typeof group.id === 'string' && group.id.length > 0, 'groups are exported by id');
        assert.ok(Array.isArray(group.members), `${group.id}: members must be an array`);
    }

    const outRun = runCli(['map', 'export', '--root', root, '--format', 'json', '--out', '.cfiwv/exports/map.json']);
    assert.strictEqual(outRun.code, 0, outRun.stderr);
    const outFile = path.join(root, '.cfiwv', 'exports', 'map.json');
    const written = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.strictEqual(written.schema, 'cfiwv-map-export/1');
    assert.strictEqual(written.nodes.length, 2);
    assert.ok(outRun.stdout.includes('只读'), `expected an explicit read-only note, got: ${outRun.stdout}`);

    // Read-only means read-only: the authored map is byte-identical afterwards.
    assert.strictEqual(sha256(groupsFile), before, 'map export must not modify groups.yaml');

    // Requirements / decisions / satisfies travel through the export (the "requirements ->
    // architecture" trace has to survive into the machine-readable reviewer artifact).
    const traced = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-cli-tooling-req-'));
    roots.push(traced);
    fs.mkdirSync(path.join(traced, '.cfiwv'), { recursive: true });
    const tracedYaml = GROUPS_YAML.replace(
        'summary: fixture map for CLI tooling tests\n',
        'summary: fixture map for CLI tooling tests\nrequirements:\n  - id: REQ-01\n    text: 外部请求必须校验后交给编排\n    type: functional\n    priority: must\n    acceptance: 一次请求验收\ndecisions:\n  - id: ADR-01\n    title: 接入与编排分离\n    decision: 拆成两个 L2\n    status: accepted\n',
    ).replace(
        '    description: 把外部请求接进来并校验\n',
        '    description: 把外部请求接进来并校验\n    satisfies: [REQ-01]\n',
    );
    fs.writeFileSync(path.join(traced, '.cfiwv', 'groups.yaml'), tracedYaml, 'utf8');
    const tracedRun = runCli(['map', 'export', '--root', traced, '--format', 'json']);
    assert.strictEqual(tracedRun.code, 0, tracedRun.stderr);
    const tracedModel = JSON.parse(tracedRun.stdout);
    assert.strictEqual(tracedModel.requirements.length, 1);
    assert.strictEqual(tracedModel.requirements[0].id, 'REQ-01');
    assert.strictEqual(tracedModel.decisions.length, 1);
    assert.strictEqual(tracedModel.decisions[0].id, 'ADR-01');
    assert.deepStrictEqual(tracedModel.groups.find((group) => group.id === 'mod-a').satisfies, ['REQ-01']);
    assert.strictEqual(tracedModel.counts.requirements, 1);
    assert.strictEqual(tracedModel.counts.decisions, 1);
}

// The compact inspection must match the real drill without unrelated scene metadata.
{
    const root = makeMap();
    const args = ['map','model-dump','--root',root,'--level','0','--compact','--group'];
    const result = runCli([...args, 'block-a']);
    assert.strictEqual(result.code, 0, result.stderr);
    const view = JSON.parse(result.stdout);
    assert.strictEqual(view.parentGroupId, 'block-a');
    assert.deepStrictEqual(view.nodes.map(n => n.band), ['block-a', 'block-b']);
    assert.strictEqual(view.edges.length, 1);
    assert.ok(!('layout' in view) && !('scenes' in view));
    assert.notStrictEqual(runCli([...args, 'mod-a']).code, 0);
    const before = sha256(path.join(root,'.cfiwv/groups.yaml'));
    const add = ['map','node','add','function:src/a.c:extra','--file','src/a.c','--line','1','--root',root,'--write'];
    assert.strictEqual(runCli(add).code, 1, 'never discard annotations silently');
    assert.strictEqual(runCli([...add,'--group','mod-a']).code, 1, 'no symbols directly in modules');
    assert.strictEqual(sha256(path.join(root,'.cfiwv/groups.yaml')), before);
    const mixed = GROUPS_YAML.replace('members: [group:block-a]', 'members: [group:block-a, function:src/b.c:run]')
        .replace('    members:\n      - function:src/b.c:run', '    members: []').replace('    line: 20','');
    fs.writeFileSync(path.join(root,'.cfiwv/groups.yaml'), mixed);
    fs.mkdirSync(path.join(root,'src'));
    fs.writeFileSync(path.join(root,'src/a.c'), '\n'.repeat(9)+'int handle() {}\n\n\n');
    fs.writeFileSync(path.join(root,'src/b.c'), 'int run() {}\n');
    const bad = runCli(['map','check','--root',root,'--code',root,'--verify-lines','--json']);
    assert.strictEqual(bad.code, 1);
    const report = JSON.parse(bad.stdout);
    assert.deepStrictEqual(report.counts.l0, {nodes:2,ungrouped:1,missingLocation:1});
    for (const code of ['L0-NO-L1','L0-NO-LINE']) {
        assert.ok(report.issues.some(i => i.code === code && i.where === 'function:src/b.c:run' && i.fix));
    }
}

// --- 3. map check --json is forwarded, never silently ignored --------------------
{
    const root = makeMap();

    const textRun = runCli(['map', 'check', '--root', root, '--no-size']);
    assert.strictEqual(textRun.code, 0, `fixture map should pass the text checker:\n${textRun.stdout}\n${textRun.stderr}`);
    assert.ok(textRun.stdout.includes('canvas map OK'), 'text mode contract unchanged');

    const jsonRun = runCli(['map', 'check', '--root', root, '--no-size', '--json']);
    if (jsonRun.code === 0) {
        // The core JSON receipt landed: it must be parseable and not mixed with prose.
        assert.ok(jsonRun.stdout.trim().startsWith('{'), `--json stdout must be JSON, got:\n${jsonRun.stdout.slice(0, 400)}`);
        const report = JSON.parse(jsonRun.stdout);
        assert.strictEqual(typeof report.ok, 'boolean');
        assert.ok(Array.isArray(report.issues), 'JSON receipt must carry an issues array');
        if (report.schema !== undefined) {
            assert.strictEqual(report.schema, 'cfiwv-check/1');
        }
        assert.ok(!jsonRun.stdout.includes('canvas map OK'), 'JSON mode must not also print the prose receipt');
    } else {
        // Core JSON output is not implemented yet: the CLI must say so, not pretend.
        assert.strictEqual(jsonRun.code, 2, `unexpected exit ${jsonRun.code}\n${jsonRun.stdout}\n${jsonRun.stderr}`);
        assert.match(jsonRun.stderr, /JSON/, 'the failure must name the missing JSON output');
        assert.ok(!jsonRun.stdout.includes('canvas map OK'), 'a JSON request must not fall back to the prose receipt silently');
    }
}

// --- 4. SVG fallback when graphviz is unavailable --------------------------------
{
    const root = makeMap();
    const projectionRun = runCli(['map', '--root', root, '--layer', 'I', '--format', 'json']);
    assert.strictEqual(projectionRun.code, 0, projectionRun.stderr);
    const projection = JSON.parse(projectionRun.stdout);
    assert.strictEqual(projection.nodes.length, 2);
    assert.strictEqual(projection.edges.length, 1);

    const svgRun = runCli(['map', '--root', root, '--layer', 'I', '--format', 'svg'], {
        env: { CFIWV_DOT: '/nonexistent/cfiwv-dot-for-the-fallback-test' },
    });
    assert.strictEqual(svgRun.code, 0, svgRun.stderr);
    assert.ok(svgRun.stdout.startsWith('<?xml'), `expected an SVG document, got:\n${svgRun.stdout.slice(0, 200)}`);
    assert.ok(svgRun.stdout.includes('<svg'), 'fallback must be a real SVG document');
    assert.ok(svgRun.stdout.includes('data-renderer="cfiwv-simple-svg"'), 'fallback is marked as the built-in renderer');
    const nodeTags = svgRun.stdout.match(/data-node-id="/g) || [];
    const edgeTags = svgRun.stdout.match(/data-edge-id="/g) || [];
    assert.strictEqual(nodeTags.length, projection.nodes.length, 'the fallback must contain every drawn node');
    assert.strictEqual(edgeTags.length, projection.edges.length, 'the fallback must contain every drawn edge');
    for (const node of projection.nodes) {
        assert.ok(svgRun.stdout.includes(node.label), `fallback SVG is missing the label of ${node.id}`);
    }
    assert.match(svgRun.stderr, /graphviz/i, 'the fallback must say why graphviz was not used');

    // A dot binary that exists but exits non-zero must fall back too, not emit a broken file.
    const failedDot = runCli(['map', '--root', root, '--layer', 'I', '--format', 'svg'], {
        env: { CFIWV_DOT: '/bin/false' },
    });
    assert.strictEqual(failedDot.code, 0, failedDot.stderr);
    assert.ok(failedDot.stdout.includes('data-renderer="cfiwv-simple-svg"'), 'a failing dot must fall back to the built-in SVG');
    assert.strictEqual((failedDot.stdout.match(/data-node-id="/g) || []).length, projection.nodes.length);

    // When graphviz is installed the graphviz path must still win.
    const hasDot = (() => {
        try {
            return spawnSync('dot', ['-V'], { encoding: 'utf8' }).status === 0;
        } catch {
            return false;
        }
    })();
    if (hasDot) {
        const dotRun = runCli(['map', '--root', root, '--layer', 'I', '--format', 'svg'], { env: { CFIWV_DOT: '' } });
        assert.strictEqual(dotRun.code, 0, dotRun.stderr);
        assert.ok(!dotRun.stdout.includes('data-renderer="cfiwv-simple-svg"'), 'graphviz output must be preferred when dot exists');
    }
}

// --- 5. the VSIX file set includes all skills + the CLI installer ----------------
{
    const packed = require(path.join(REPO, 'scripts', 'package.js'));
    assert.ok(Array.isArray(packed.include), 'package.js must export its include list for this test');
    assert.ok(packed.include.some((item) => item.replace(/\\/g, '/') === 'scripts/install-cli.sh'), 'the VSIX must ship scripts/install-cli.sh');
    assert.ok(packed.include.includes('skills'), 'the mainline skills must still ship');
    for (const rel of ['skills/cfiwv-guide/SKILL.md', 'skills/cfiwv-node-context/SKILL.md', 'scripts/install-cli.sh']) {
        assert.ok(fs.existsSync(path.join(REPO, rel)), `${rel} must exist for the packaged file set`);
    }
}

console.log('OK cli-map-tooling: help coverage, export json, check --json wiring, SVG fallback, package include');
