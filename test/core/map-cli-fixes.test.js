// test/core/map-cli-fixes.test.js
// Fixes from the 0.9.2 map CLI audit (branch fix/map-cli-correctness):
//   1. group:<id> endpoints in declared edges project onto the shown level (W/I);
//   2. map facts/overview keep declared relations apart from L0 call edges;
//   3. map refs answers for group:<id> and function symbols from the drawn map;
//   4. include mode: CLI CRUD writes through --fragment and refuses cross-owner edits;
//   5. `cfiwv map doc | head` never truncates at 64 KiB (exitCode + drained stdout);
//   6. `modules suggest` is a dry run unless --write is given.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const yaml = require('js-yaml');

const pluginRoot = path.join(__dirname, '..', '..');
const esbuild = require(path.join(pluginRoot, 'node_modules', 'esbuild'));
require.extensions['.ts'] = (m, f) => {
    const { code } = esbuild.transformSync(fs.readFileSync(f, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: f });
    m._compile(code, f);
};

const { projectGroupLayer } = require('../../src/core/groupProjection.ts');
const { mapFactsForDoc, renderMapFactsMarkdown } = require('../../src/core/mapFacts.ts');
const { mapReferenceReport } = require('../../src/core/knowledgeGraph.ts');
const { MapEditor } = require('../../src/core/mapEditor.ts');
const { loadMapDoc, FRAGMENT_SCHEMA } = require('../../src/core/groups.ts');

const CLI = path.join(pluginRoot, 'out', 'cli', 'cfiwv.js');
const roots = [];
function makeRoot(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-cli-fixes-'));
    roots.push(root);
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, 'utf8');
    }
    return root;
}
function runCli(args, opts = {}) {
    return execFileSync(process.execPath, [CLI, ...args], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...opts,
    });
}
/** Refused writes exit non-zero; the JSON report still lands on stdout. */
function runCliJson(args) {
    try {
        return JSON.parse(runCli(args));
    } catch (error) {
        return JSON.parse(String(error.stdout ?? '{}'));
    }
}

const fnA = 'function:src/a.ts:f';
const fnB = 'function:src/b.ts:g';
const gA = { id: 'g-a', title: 'GA', level: 1, members: [fnA] };
const gB = { id: 'g-b', title: 'GB', level: 1, members: [fnB] };
const mA = { id: 'mod-a', title: 'MA', level: 2, members: ['group:g-a'] };
const mB = { id: 'mod-b', title: 'MB', level: 2, members: ['group:g-b'] };
const whole = { id: 'whole', title: 'W', level: 3, members: ['group:mod-a', 'group:mod-b'] };
const declared = { from: 'group:mod-a', to: 'group:mod-b' };

try {
    // ---- 1. declared group edges project onto the shown level -----------------------
    {
        const w = projectGroupLayer({ layer: 'W', groups: [gA, gB, mA, mB], jumps: [declared] });
        assert.strictEqual(w.nodes.length, 2, 'W nodes are the two L2 modules');
        assert.strictEqual(w.edges.length, 1, 'the declared edge survives at W');
        assert.strictEqual(w.edges[0].from, 'mod-a');
        assert.strictEqual(w.edges[0].to, 'mod-b');
        assert.strictEqual(w.edges[0].label, '1 declared edge');
        assert.strictEqual(w.edges[0].n, 1);
        assert.strictEqual(w.meta.ungroupedJumps, 0, 'group: endpoints are not ungrouped jumps');

        const mixed = projectGroupLayer({ layer: 'W', groups: [gA, gB, mA, mB], jumps: [declared, { from: fnA, to: fnB }] });
        const pair = mixed.edges.find((e) => e.from === 'mod-a' && e.to === 'mod-b');
        assert.ok(pair, 'W has the declared+L0 pair edge');
        assert.strictEqual(pair.label, '1 declared edge + 1 jump', 'declared and L0 counts never blur together');
        assert.strictEqual(pair.n, 2);

        // I shows L1 blocks; a declared edge between two L2 modules is a W-level
        // statement and is skipped there — never counted as an ungrouped jump.
        const i = projectGroupLayer({ layer: 'I', groups: [gA, gB, mA, mB], jumps: [declared, { from: fnA, to: fnB }] });
        assert.strictEqual(i.nodes.length, 2, 'I shows the two L1 blocks');
        assert.strictEqual(i.edges.length, 1, 'only the L0 jump shows at I');
        assert.strictEqual(i.edges[0].label, '1 jump');
        assert.strictEqual(i.meta.ungroupedJumps, 0, 'above-level declared edges are skipped, not ungrouped');

        const w3 = projectGroupLayer({ layer: 'W', groups: [gA, gB, mA, mB, whole], jumps: [declared] });
        assert.strictEqual(w3.nodes.length, 1);
        assert.strictEqual(w3.edges.length, 0, 'both ends in one whole box: folded, not ungrouped');
        assert.strictEqual(w3.meta.ungroupedJumps, 0);
        console.log('ok - declared group edges project onto the shown level');
    }

    // ---- 2. facts keep declared relations apart from L0 edges ----------------------
    {
        const doc = {
            schema: 'cfiwv-groups/1',
            summary: 'fixture',
            nodes: [fnA, fnB],
            symbols: {
                [fnA]: { label: 'f', file: 'src/a.ts', line: 1, kind: 'function' },
                [fnB]: { label: 'g', file: 'src/b.ts', line: 2, kind: 'function' },
            },
            groups: [gA, gB, mA, mB],
            edges: [declared, { from: fnA, to: fnB }],
        };
        const facts = mapFactsForDoc(doc);
        assert.strictEqual(facts.declaredEdges, 1);
        assert.strictEqual(facts.l0Edges, 1);
        const pair = facts.crossPairs.find((p) => p.from === 'mod-a' && p.to === 'mod-b');
        assert.ok(pair, 'crossPairs still aggregates both kinds');
        assert.strictEqual(pair.count, 2);
        const md = renderMapFactsMarkdown(facts);
        assert.ok(md.includes('声明边 1（L0 边 1）'), 'facts markdown names the edge split: ' + md.split('\n')[0]);
        console.log('ok - map facts split declared edges from L0 edges');
    }

    // ---- 3. map refs over the drawn map ---------------------------------------------
    {
        const base = { concepts: [], groups: [], functions: [], links: [] };
        const groups = [
            { id: 'mod-a', title: 'MA', members: ['group:g-a'] },
            { id: 'g-a', title: 'GA', members: [fnA] },
        ];
        const edges = [declared, { from: fnA, to: 'group:g-a' }];
        const byGroup = mapReferenceReport(base, groups, edges, 'group:g-a');
        assert.ok(byGroup.direct.includes('group:mod-a'), 'the parent group references the block');
        assert.ok(byGroup.refs.includes(fnA), 'members are what the block refers to');
        assert.ok(byGroup.links.some((l) => l.from === fnA && l.to === 'group:g-a'));
        const byFn = mapReferenceReport(base, groups, edges, fnA);
        assert.ok(byFn.direct.includes('group:g-a'), 'a symbol is used by its block');
        assert.ok(byFn.refs.includes('group:g-a'), 'and can point at its block');
        assert.throws(() => mapReferenceReport(base, groups, edges, 'group:missing'), /找不到映射对象/);
        console.log('ok - map refs answers for group ids and function symbols');
    }

    // ---- 4. include mode: CLI CRUD writes through --fragment -----------------------
    {
        const main = `schema: cfiwv-groups/1
summary: 主图
includes:
  - maps/task.yaml
nodes:
  - function:src/main.ts:run
symbols:
  function:src/main.ts:run:
    label: 主入口
    file: src/main.ts
    line: 1
    kind: function
groups:
  - id: g-main
    title: 主构件
    level: 1
    description: 主图自己的构件
    members:
      - function:src/main.ts:run
`;
        const frag = `schema: ${FRAGMENT_SCHEMA}
id: task
title: 任务生成
layer: feature
owner: agent-task
nodes:
  - function:src/task.ts:create
symbols:
  function:src/task.ts:create:
    label: create
    file: src/task.ts
    line: 3
    kind: function
groups:
  - id: g-task
    title: 任务生成
    level: 1
    description: 生成任务
    members:
      - function:src/task.ts:create
`;
        const root = makeRoot({ '.cfiwv/groups.yaml': main, '.cfiwv/maps/task.yaml': frag });
        // reads see the merged map
        const merged = loadMapDoc(root).doc;
        assert.ok(merged.symbols['function:src/task.ts:create'], 'symbol list reads the fragment');

        // add symbol into the fragment
        const addJson = runCliJson(['map', 'symbol', 'add', 'function:src/task.ts:extra', '--label', 'extra', '--write', '--fragment', 'maps/task.yaml', '--root', root, '--json']);
        assert.ok(!addJson.error, 'fragment add must succeed: ' + addJson.error);
        const fragText = fs.readFileSync(path.join(root, '.cfiwv', 'maps', 'task.yaml'), 'utf8');
        assert.ok(fragText.includes('function:src/task.ts:extra'), 'the symbol landed in maps/task.yaml');
        assert.ok(!fs.readFileSync(path.join(root, '.cfiwv', 'groups.yaml'), 'utf8').includes('extra'), 'and not in groups.yaml');

        // editing a main-owned group while pointing --fragment at the other file is refused
        const wrongJson = runCliJson(['map', 'group', 'set', 'g-main', '--title', 'X', '--write', '--fragment', 'maps/task.yaml', '--root', root, '--json']);
        assert.ok(wrongJson.error && /fragment/.test(wrongJson.error), 'cross-owner write must explain the owner: ' + wrongJson.error);

        // editing a fragment-owned group without --fragment is refused too
        const missingJson = runCliJson(['map', 'group', 'set', 'g-task', '--title', 'Y', '--write', '--root', root, '--json']);
        assert.ok(missingJson.error && /fragment/.test(missingJson.error), 'main write must point at the fragment: ' + missingJson.error);

        // editing a fragment-owned group with the right --fragment succeeds
        const rightJson = runCliJson(['map', 'group', 'set', 'g-task', '--title', '任务生成 v2', '--write', '--fragment', 'maps/task.yaml', '--root', root, '--json']);
        assert.ok(!rightJson.error, 'owned fragment write must succeed: ' + rightJson.error);
        assert.ok(fs.readFileSync(path.join(root, '.cfiwv', 'maps', 'task.yaml'), 'utf8').includes('任务生成 v2'));

        // adding a member to a fragment-owned group routes to that fragment automatically
        const memberJson = runCliJson(['map', 'group', 'add-member', 'g-task', 'function:src/task.ts:create', '--write', '--root', root, '--json']);
        assert.ok(!memberJson.error, 'membership routes to the group owner: ' + memberJson.error);
        console.log('ok - include mode: CLI CRUD writes through --fragment and guards ownership');
    }

    // ---- 5. big map doc piped through head never truncates at 64 KiB ----------------
    {
        const nodes = [];
        const symbols = {};
        const edges = [];
        for (let i = 0; i < 420; i += 1) {
            const sym = `function:src/generated/file${i}.ts:handler${i}`;
            nodes.push(sym);
            symbols[sym] = { label: `handler${i} ${'很长很长的说明'.repeat(4)}`, file: `src/generated/file${i}.ts`, line: i + 1, kind: 'function' };
            if (i > 0) {
                edges.push({ from: sym, to: `function:src/generated/file${i - 1}.ts:handler${i - 1}`, label: `调用 handler${i - 1} ${'补位'.repeat(8)}` });
            }
        }
        const doc = { schema: 'cfiwv-groups/1', summary: 'big', nodes, symbols, groups: [], edges };
        const root = makeRoot({ '.cfiwv/groups.yaml': yaml.dump(doc, { lineWidth: 200, noRefs: true }) });
        const raw = runCli(['map', 'doc', '--root', root]);
        assert.ok(raw.length > 65536, 'fixture must exceed the 64 KiB pipe buffer (got ' + raw.length + ')');
        assert.ok(raw.trimEnd().endsWith('}'), 'doc output must be complete, not cut at 64 KiB');
        const parsed = JSON.parse(raw);
        assert.strictEqual(parsed.nodes.length, 420);
        assert.strictEqual(parsed.edges.length, 419);
        console.log('ok - map doc > 64 KiB survives a slow/early-closing pipe');
    }

    // ---- 6. modules suggest is a dry run unless --write ------------------------------
    {
        const root = makeRoot({
            'src/a.cpp': 'int alpha(int x) { return x + 1; }\nint beta(int x) { return alpha(x); }\n',
        });
        const dry = runCli(['modules', 'suggest', '--root', root]);
        assert.ok(/dry-run/.test(dry), 'default must not write: ' + dry);
        assert.ok(!fs.existsSync(path.join(root, '.cfiwv', 'modules.suggest.yaml')), 'dry run leaves no file');
        const wrote = runCli(['modules', 'suggest', '--write', '--root', root]);
        assert.ok(/wrote/.test(wrote), '--write creates the draft');
        assert.ok(fs.existsSync(path.join(root, '.cfiwv', 'modules.suggest.yaml')));
        console.log('ok - modules suggest is a dry run unless --write');
    }

    console.log('OK map-cli-fixes');
} finally {
    for (const root of roots) {
        fs.rmSync(root, { recursive: true, force: true });
    }
}
