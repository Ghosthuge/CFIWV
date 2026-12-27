// test/core/bands-suggest.test.js
// `canvas-bands-suggest.cjs`: rank from the aggregated L2 dependency DAG, assembly
// root handling (including its heuristic failure modes and WARN codes), self-loops,
// SCC folding, full-graph cycle reporting, the two draft outputs, YAML escaping,
// --bands N, the include (merged map) path, the "never write groups.yaml / only an
// independent suggestion file" contract and the CLI error contract. Synthetic maps
// keep every expectation readable; the last block runs the script against this
// repository's own graph as a smoke test.
const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const REPO = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(REPO, 'scripts', 'canvas-bands-suggest.cjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-bands-suggest-'));

let rootCounter = 0;

/** Run the suggester in one temp workspace; returns status/stdout/stderr/payload. */
function run(root, extra = []) {
    const result = spawnSync(process.execPath, [SCRIPT, '--root', root, ...extra], {
        cwd: REPO,
        encoding: 'utf8',
    });
    let payload;
    if (result.stdout && result.stdout.trim().startsWith('{')) {
        try {
            payload = JSON.parse(result.stdout);
        } catch {
            payload = undefined;
        }
    }
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, payload, all: `${result.stdout}${result.stderr}` };
}

function writeRoot(main, files = {}) {
    rootCounter += 1;
    const root = path.join(TMP, `map-${rootCounter}`);
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), main, 'utf8');
    for (const [relative, text] of Object.entries(files)) {
        const full = path.join(root, relative);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text, 'utf8');
    }
    return root;
}

/** Every module is one L1 block with one symbol: mod-x → g-x → function:src/x.ts:x. */
function moduleDoc(moduleIds, edges, extraLines = []) {
    const lines = [
        'schema: cfiwv-groups/1',
        'summary: bands suggest test',
        ...extraLines,
        'symbols:',
    ];
    for (const id of moduleIds) {
        lines.push(
            `  function:src/${id}.ts:${id}:`,
            `    label: ${id}`,
            '    note: 测试符号；失败返回空',
            `    file: src/${id}.ts`,
            '    line: 1',
        );
    }
    lines.push('nodes:');
    for (const id of moduleIds) lines.push(`  - function:src/${id}.ts:${id}`);
    lines.push('groups:');
    for (const id of moduleIds) {
        lines.push(
            `  - id: g-${id}`,
            `    title: 构件 ${id}`,
            '    level: 1',
            '    description: 构件职责',
            '    members:',
            `      - function:src/${id}.ts:${id}`,
            `  - id: mod-${id}`,
            `    title: 模块 ${id}`,
            '    level: 2',
            '    description: 模块职责',
            '    members:',
            `      - group:g-${id}`,
        );
    }
    lines.push('edges:');
    for (const [from, to] of edges) {
        lines.push(
            `  - from: function:src/${from}.ts:${from}`,
            `    to: function:src/${to}.ts:${to}`,
            '    label: 调用',
            '    kind: confirmed',
        );
    }
    return `${lines.join('\n')}\n`;
}

/**
 * A map where each module owns the listed symbols (`[[moduleId, [symbol, ...]], ...]`),
 * so a middle module can own uncalled exported symbols — the assembly-root trap.
 */
function symbolDoc(specs, edges, extraLines = []) {
    const lines = ['schema: cfiwv-groups/1', 'summary: symbol 版 bands suggest test', ...extraLines, 'symbols:'];
    for (const [moduleId, symbols] of specs) {
        for (const symbol of symbols) {
            lines.push(
                `  function:src/${moduleId}.ts:${symbol}:`,
                `    label: ${symbol}`,
                '    note: n',
                `    file: src/${moduleId}.ts`,
                '    line: 1',
            );
        }
    }
    lines.push('nodes:');
    for (const [moduleId, symbols] of specs) {
        for (const symbol of symbols) lines.push(`  - function:src/${moduleId}.ts:${symbol}`);
    }
    lines.push('groups:');
    // L1 groups come first: the loader resolves `group:` members only against groups
    // already declared at that point (a forward group ref is dropped).
    for (const [moduleId, symbols] of specs) {
        lines.push(
            `  - id: g-${moduleId}`,
            `    title: 构件 ${moduleId}`,
            '    level: 1',
            '    description: 构件职责',
            '    members:',
        );
        for (const symbol of symbols) lines.push(`      - function:src/${moduleId}.ts:${symbol}`);
    }
    for (const [moduleId] of specs) {
        lines.push(
            `  - id: mod-${moduleId}`,
            `    title: 模块 ${moduleId}`,
            '    level: 2',
            '    description: 模块职责',
            '    members:',
            `      - group:g-${moduleId}`,
        );
    }
    lines.push('edges:');
    for (const [from, to] of edges) {
        const fromModule = specs.find(([, symbols]) => symbols.includes(from))[0];
        const toModule = specs.find(([, symbols]) => symbols.includes(to))[0];
        lines.push(
            `  - from: function:src/${fromModule}.ts:${from}`,
            `    to: function:src/${toModule}.ts:${to}`,
            '    label: 调用',
            '    kind: confirmed',
        );
    }
    return `${lines.join('\n')}\n`;
}

/** Recursive mtime/size snapshot: proves a run never writes inside the workspace. */
function snapshotTree(dir) {
    const snapshot = {};
    const walk = (current, prefix) => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(current, entry.name);
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            const stat = fs.lstatSync(full);
            if (entry.isDirectory()) {
                snapshot[`${rel}/`] = 'dir';
                walk(full, rel);
            } else {
                snapshot[rel] = `${stat.size}:${stat.mtimeMs}`;
            }
        }
    };
    walk(dir, '');
    return snapshot;
}

const band = (payload, id) => payload.bands.find((entry) => entry.id === id);
const moduleIdsOf = (payload, bandId) => band(payload, bandId).modules.map((module) => module.id).sort();
const rankOf = (payload, moduleId) => {
    for (const entry of payload.bands) {
        const module = entry.modules.find((candidate) => candidate.id === moduleId);
        if (module) return module.rank;
    }
    return undefined;
};
const bandOf = (payload, moduleId) => payload.assignments[moduleId];
const warningOf = (payload, code) => payload.warnings.filter((entry) => entry.code === code);

/** A module graph whose root module owns several symbols (needed for an assembly root). */
const ASSEMBLY_MAP = [
    'schema: cfiwv-groups/1',
    'summary: 装配根测试',
    'symbols:',
    '  function:src/base.ts:main:\n    label: main\n    note: n\n    file: src/base.ts\n    line: 1',
    '  function:src/base.ts:compose:\n    label: compose\n    note: n\n    file: src/base.ts\n    line: 2',
    '  function:src/base.ts:proto:\n    label: proto\n    note: n\n    file: src/base.ts\n    line: 3',
    '  function:src/access.ts:handle:\n    label: handle\n    note: n\n    file: src/access.ts\n    line: 1',
    '  function:src/runtime.ts:run:\n    label: run\n    note: n\n    file: src/runtime.ts\n    line: 1',
    '  function:src/core.ts:coreApi:\n    label: coreApi\n    note: n\n    file: src/core.ts\n    line: 1',
    'nodes:',
    '  - function:src/base.ts:main',
    '  - function:src/base.ts:compose',
    '  - function:src/base.ts:proto',
    '  - function:src/access.ts:handle',
    '  - function:src/runtime.ts:run',
    '  - function:src/core.ts:coreApi',
    'groups:',
    '  - id: g-base\n    title: 基座构件\n    level: 1\n    description: d\n    members:\n      - function:src/base.ts:main\n      - function:src/base.ts:compose\n      - function:src/base.ts:proto',
    '  - id: g-access\n    title: 接入构件\n    level: 1\n    description: d\n    members:\n      - function:src/access.ts:handle',
    '  - id: g-runtime\n    title: 运行时构件\n    level: 1\n    description: d\n    members:\n      - function:src/runtime.ts:run',
    '  - id: g-core\n    title: 核心构件\n    level: 1\n    description: d\n    members:\n      - function:src/core.ts:coreApi',
    '  - id: mod-base\n    title: 基座与装配\n    level: 2\n    description: d\n    members:\n      - group:g-base',
    '  - id: mod-access\n    title: 接入\n    level: 2\n    description: d\n    members:\n      - group:g-access',
    '  - id: mod-runtime\n    title: 运行时\n    level: 2\n    description: d\n    members:\n      - group:g-runtime',
    '  - id: mod-core\n    title: 核心\n    level: 2\n    description: d\n    members:\n      - group:g-core',
    'edges:',
    '  - from: function:src/base.ts:main\n    to: function:src/base.ts:compose\n    label: e\n    kind: confirmed',
    '  - from: function:src/base.ts:compose\n    to: function:src/access.ts:handle\n    label: 启动接入\n    kind: confirmed',
    '  - from: function:src/base.ts:compose\n    to: function:src/runtime.ts:run\n    label: 启动运行时\n    kind: confirmed',
    '  - from: function:src/base.ts:compose\n    to: function:src/core.ts:coreApi\n    label: 装配核心\n    kind: confirmed',
    '  - from: function:src/access.ts:handle\n    to: function:src/base.ts:proto\n    label: 协议解析\n    kind: confirmed',
    '  - from: function:src/access.ts:handle\n    to: function:src/core.ts:coreApi\n    label: 用核心\n    kind: confirmed',
    '',
].join('\n');

// ---- 1. chain: one band per rank, assignments and JSON shape ---------------------
{
    const root = writeRoot(moduleDoc(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]));
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.strictEqual(payload.schema, 'cfiwv-bands-suggest/1');
    assert.strictEqual(payload.map.modules, 3);
    assert.strictEqual(payload.map.l0Edges, 2);
    assert.strictEqual(payload.map.l2Edges, 2);
    assert.strictEqual(payload.map.selfEdges, 0);
    assert.strictEqual(payload.assemblyRoot, null, 'a two-edge root has out-degree 1: no assembly root');
    assert.deepStrictEqual(payload.bands.map((entry) => entry.id), ['band-1', 'band-2', 'band-3']);
    assert.deepStrictEqual(payload.bands.map((entry) => entry.rank), [0, 1, 2]);
    assert.deepStrictEqual(payload.bands.map((entry) => entry.title), ['层 1', '层 2', '层 3']);
    assert.deepStrictEqual(payload.bands.map((entry) => entry.order), [10, 20, 30]);
    assert.deepStrictEqual(moduleIdsOf(payload, 'band-1'), ['mod-a']);
    assert.deepStrictEqual(moduleIdsOf(payload, 'band-2'), ['mod-b']);
    assert.deepStrictEqual(moduleIdsOf(payload, 'band-3'), ['mod-c']);
    assert.deepStrictEqual(payload.assignments, { 'mod-a': 'band-1', 'mod-b': 'band-2', 'mod-c': 'band-3' });
    assert.deepStrictEqual(payload.warnings, []);
    assert.deepStrictEqual(payload.notes, [], 'JSON carries the notes array (empty when nothing was adjusted)');
    assert.deepStrictEqual(payload.sccs, []);
    assert.strictEqual(payload.existingBands, null, 'a map without bands:/layer: has nothing to reconcile');

    // A map that already declares bands still gets a suggestion; it is explicitly advice.
    const declaredRoot = writeRoot(moduleDoc(['a', 'b'], [['a', 'b']], ['bands:', '  - id: access', '    title: 接入']));
    const declared = run(declaredRoot, ['--json']);
    assert.strictEqual(declared.status, 0, declared.all);
    assert.deepStrictEqual(declared.payload.existingBands, { kind: 'bands', ids: ['access'] });
    const declaredText = run(declaredRoot);
    assert.ok(declaredText.stdout.includes('existing bands: access'), declaredText.stdout);
    console.log('ok - chain a→b→c becomes band-1/2/3 with rank 0/1/2 and clean JSON');
}

// ---- 2. diamond: parallel modules share one rank --------------------------------
{
    const root = writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']]));
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.strictEqual(payload.bands.length, 3);
    assert.deepStrictEqual(moduleIdsOf(payload, 'band-2'), ['mod-b', 'mod-c']);
    assert.strictEqual(rankOf(payload, 'mod-b'), 1);
    assert.strictEqual(rankOf(payload, 'mod-c'), 1);
    assert.strictEqual(rankOf(payload, 'mod-d'), 2);
    assert.strictEqual(payload.bands[1].internalEdges, 0);
    assert.strictEqual(payload.bands[0].outgoingEdges, 2);
    console.log('ok - diamond keeps parallel modules in the same rank/band');
}

// ---- 2b. longest path, not BFS: a shortcut must not shorten a deep dependency ----
{
    // a→b→c→d is the long path; a→d is a shortcut. BFS gives d rank 1, longest path 3.
    const root = writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'd'], ['a', 'd']]));
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.strictEqual(rankOf(payload, 'mod-a'), 0);
    assert.strictEqual(rankOf(payload, 'mod-b'), 1);
    assert.strictEqual(rankOf(payload, 'mod-c'), 2);
    assert.strictEqual(rankOf(payload, 'mod-d'), 3, 'rank follows the longest path (a→b→c→d), not the a→d shortcut');
    assert.deepStrictEqual(payload.bands.map((entry) => entry.moduleCount), [1, 1, 1, 1]);
    console.log('ok - rank is longest-path: the a→d shortcut does not shorten d from rank 3 to rank 1');
}

// ---- 3. self-loops: intra-module edges count as `self`, never create an edge ------
{
    // mod-a has two symbols with an internal edge; only a→b leaves the module.
    const text = [
        'schema: cfiwv-groups/1',
        'summary: 自环测试',
        'symbols:',
        '  function:src/a.ts:a:\n    label: a\n    note: n\n    file: src/a.ts\n    line: 1',
        '  function:src/a.ts:a2:\n    label: a2\n    note: n\n    file: src/a.ts\n    line: 2',
        '  function:src/b.ts:b:\n    label: b\n    note: n\n    file: src/b.ts\n    line: 1',
        'nodes:',
        '  - function:src/a.ts:a',
        '  - function:src/a.ts:a2',
        '  - function:src/b.ts:b',
        'groups:',
        '  - id: g-a\n    title: 构件 a\n    level: 1\n    description: d\n    members:\n      - function:src/a.ts:a\n      - function:src/a.ts:a2',
        '  - id: g-b\n    title: 构件 b\n    level: 1\n    description: d\n    members:\n      - function:src/b.ts:b',
        '  - id: mod-a\n    title: 模块 a\n    level: 2\n    description: d\n    members:\n      - group:g-a',
        '  - id: mod-b\n    title: 模块 b\n    level: 2\n    description: d\n    members:\n      - group:g-b',
        'edges:',
        '  - from: function:src/a.ts:a\n    to: function:src/a.ts:a2\n    label: 内部\n    kind: confirmed',
        '  - from: function:src/a.ts:a\n    to: function:src/b.ts:b\n    label: 跨模块\n    kind: confirmed',
        '',
    ].join('\n');
    const root = writeRoot(text);
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.strictEqual(payload.map.selfEdges, 1, 'the a→a2 edge stays inside mod-a');
    assert.strictEqual(payload.map.l2Edges, 1, 'only a→b leaves a module');
    assert.strictEqual(payload.bands[0].modules.find((module) => module.id === 'mod-a').selfEdges, 1);
    assert.deepStrictEqual(payload.assignments, { 'mod-a': 'band-1', 'mod-b': 'band-2' });
    console.log('ok - intra-module edges are counted as self-loops and excluded from the L2 DAG');
}

// ---- 4. cycles: SCC folding puts the whole cycle on one rank and warns ------------
{
    const root = writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'a'], ['d', 'a']]));
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    const warning = payload.warnings.find((entry) => entry.code === 'SCC-CYCLE');
    assert.ok(warning, JSON.stringify(payload.warnings));
    for (const id of ['mod-a', 'mod-b', 'mod-c']) {
        assert.strictEqual(rankOf(payload, id), 1, `${id} shares the SCC rank`);
        assert.strictEqual(bandOf(payload, id), 'band-2', `${id} stays in one band`);
    }
    assert.strictEqual(rankOf(payload, 'mod-d'), 0);
    assert.deepStrictEqual(moduleIdsOf(payload, 'band-2'), ['mod-a', 'mod-b', 'mod-c']);
    assert.ok(warning.detail.includes('mod-a') && warning.detail.includes('mod-b') && warning.detail.includes('mod-c'), warning.detail);
    assert.deepStrictEqual(payload.sccs.map((scc) => scc.modules.sort()), [['mod-a', 'mod-b', 'mod-c']]);
    console.log('ok - a cycle is folded to one rank with an SCC-CYCLE warning');
}

// ---- 5. assembly root with incoming deps: wiring edges do not inflate rank --------
{
    const root = writeRoot(ASSEMBLY_MAP);
    const auto = run(root, ['--json']);
    assert.strictEqual(auto.status, 0, auto.all);
    const payload = auto.payload;
    assert.ok(payload.assemblyRoot, 'mod-base is the assembly root');
    assert.strictEqual(payload.assemblyRoot.id, 'mod-base');
    assert.strictEqual(payload.assemblyRoot.ignored, true);
    assert.strictEqual(payload.assemblyRoot.ignoredEdges, 3, 'compose→access/runtime/core are ignored');
    assert.strictEqual(payload.assemblyRoot.score, 2, 'out 3 − in 1');
    assert.strictEqual(payload.assemblyRoot.targetModules, 3);
    assert.strictEqual(payload.ignoredAssemblyRootEdges, 3);
    assert.strictEqual(rankOf(payload, 'mod-base'), 1, 'the root lands at the bottom, not the top');
    assert.strictEqual(bandOf(payload, 'mod-base'), 'band-2');
    assert.strictEqual(rankOf(payload, 'mod-access'), 0);
    assert.strictEqual(rankOf(payload, 'mod-runtime'), 0);
    // #1: an automatic edge drop is never silent; #2: the base↔access cycle hidden by
    // the trimmed rank graph is still reported on the original graph.
    const dropped = warningOf(payload, 'ASSEMBLY-ROOT-IGNORED');
    assert.strictEqual(dropped.length, 1, JSON.stringify(payload.warnings));
    assert.ok(dropped[0].detail.includes('--no-assembly-root') && dropped[0].detail.includes('--assembly-root'), dropped[0].detail);
    const hiddenCycle = warningOf(payload, 'SCC-CYCLE');
    assert.strictEqual(hiddenCycle.length, 1, JSON.stringify(payload.warnings));
    assert.ok(hiddenCycle[0].detail.includes('mod-base') && hiddenCycle[0].detail.includes('mod-access'), hiddenCycle[0].detail);
    assert.ok(hiddenCycle[0].detail.includes('原始 L2 图'), hiddenCycle[0].detail);
    assert.strictEqual(payload.sccs.length, 1);
    assert.strictEqual(payload.sccs[0].trimmedApart, true, 'base↔access only cycles on the untrimmed graph');

    const disabled = run(root, ['--json', '--no-assembly-root']);
    assert.strictEqual(disabled.status, 0, disabled.all);
    assert.deepStrictEqual(disabled.payload.assemblyRoots, [], '--no-assembly-root disables detection');
    assert.strictEqual(disabled.payload.ignoredAssemblyRootEdges, 0);
    assert.strictEqual(warningOf(disabled.payload, 'ASSEMBLY-ROOT-IGNORED').length, 0);
    assert.ok(disabled.payload.warnings.some((entry) => entry.code === 'SCC-CYCLE'), 'base↔access is a cycle on the full graph');
    assert.strictEqual(rankOf(disabled.payload, 'mod-base'), 0, 'the root joins the entry SCC when its edges count');
    assert.strictEqual(rankOf(disabled.payload, 'mod-base'), rankOf(disabled.payload, 'mod-access'));
    assert.strictEqual(disabled.payload.sccs[0].trimmedApart, false);

    const forced = run(root, ['--json', '--assembly-root', 'mod-base']);
    assert.strictEqual(forced.status, 0, forced.all);
    assert.strictEqual(forced.payload.assemblyRoot.forced, true);
    assert.strictEqual(rankOf(forced.payload, 'mod-base'), 1);
    assert.strictEqual(rankOf(forced.payload, 'mod-base'), rankOf(payload, 'mod-base'));
    assert.strictEqual(warningOf(forced.payload, 'ASSEMBLY-ROOT-IGNORED').length, 0, 'an explicit root needs no heuristic warning');
    assert.ok(warningOf(forced.payload, 'SCC-CYCLE').length > 0, 'the full-graph cycle is still reported for a forced root');

    const bad = run(root, ['--assembly-root', 'mod-nope']);
    assert.strictEqual(bad.status, 2, bad.all);
    assert.ok(bad.stderr.includes('不是 L2 模块'), bad.stderr);
    console.log('ok - the assembly root is detected/forced/disabled, its wiring edges do not inflate rank, and the hidden cycle warns');
}

// ---- 6. a topmost assembly root (no incoming deps) keeps its outgoing edges ------
{
    const root = writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']]));
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.strictEqual(payload.assemblyRoot.id, 'mod-a');
    assert.strictEqual(payload.assemblyRoot.ignored, false, 'no module depends on the entry, so its edges are real dependencies');
    assert.strictEqual(payload.ignoredAssemblyRootEdges, 0);
    assert.deepStrictEqual(payload.warnings, [], 'a topmost root drops nothing, so there is nothing to warn about');
    assert.strictEqual(payload.map.l2Edges, 4);
    assert.strictEqual(rankOf(payload, 'mod-b'), 1);
    assert.strictEqual(rankOf(payload, 'mod-d'), 2);
    console.log('ok - a topmost assembly root keeps its outgoing edges (it is the outermost entry)');
}

// ---- 7. include mode: suggestions read the merged map ----------------------------
{
    const main = [
        'schema: cfiwv-groups/1',
        'summary: include suggest',
        'includes:',
        '  - maps/b.yaml',
        'symbols:',
        '  function:src/a.ts:a:\n    label: a\n    note: n\n    file: src/a.ts\n    line: 1',
        'nodes:',
        '  - function:src/a.ts:a',
        'groups:',
        '  - id: g-a\n    title: a\n    level: 1\n    description: d\n    members:\n      - function:src/a.ts:a',
        '  - id: mod-a\n    title: 模块 a\n    level: 2\n    description: d\n    members:\n      - group:g-a',
        'edges:',
        '  - from: function:src/a.ts:a\n    to: function:src/b.ts:b\n    label: e\n    kind: confirmed',
        '',
    ].join('\n');
    const fragment = [
        'schema: cfiwv-fragment/1',
        'id: b',
        'title: b',
        'symbols:',
        '  function:src/b.ts:b:\n    label: b\n    note: n\n    file: src/b.ts\n    line: 1',
        'nodes:',
        '  - function:src/b.ts:b',
        'groups:',
        '  - id: g-b\n    title: b\n    level: 1\n    description: d\n    members:\n      - function:src/b.ts:b',
        '  - id: mod-b\n    title: 模块 b\n    level: 2\n    description: d\n    members:\n      - group:g-b',
        '',
    ].join('\n');
    const root = writeRoot(main, { '.cfiwv/maps/b.yaml': fragment });
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.deepStrictEqual(payload.map.fragments, ['.cfiwv/maps/b.yaml']);
    assert.strictEqual(payload.map.modules, 2);
    assert.strictEqual(payload.map.l2Edges, 1, 'the cross-fragment edge a→b is aggregated');
    assert.strictEqual(rankOf(payload, 'mod-b'), 1);
    assert.strictEqual(bandOf(payload, 'mod-b'), 'band-2');
    console.log('ok - include mode aggregates edges across the main file and its fragment');
}

// ---- 8. unmapped endpoints are reported, not silently folded away ----------------
{
    const text = [
        'schema: cfiwv-groups/1',
        'summary: unmapped',
        'symbols:',
        '  function:src/a.ts:a:\n    label: a\n    note: n\n    file: src/a.ts\n    line: 1',
        '  function:src/b.ts:b:\n    label: b\n    note: n\n    file: src/b.ts\n    line: 1',
        'nodes:',
        '  - function:src/a.ts:a',
        '  - function:src/b.ts:b',
        'groups:',
        '  - id: g-a\n    title: a\n    level: 1\n    description: d\n    members:\n      - function:src/a.ts:a',
        '  - id: mod-a\n    title: 模块 a\n    level: 2\n    description: d\n    members:\n      - group:g-a',
        'edges:',
        '  - from: function:src/a.ts:a\n    to: function:src/b.ts:b\n    label: 到未归属符号\n    kind: confirmed',
        '',
    ].join('\n');
    const root = writeRoot(text);
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.strictEqual(payload.map.unresolvedEdges, 1);
    assert.ok(payload.warnings.some((entry) => entry.code === 'UNMAPPED-NODE'), JSON.stringify(payload.warnings));
    assert.ok(payload.warnings.some((entry) => entry.code === 'UNRESOLVED-EDGE'), JSON.stringify(payload.warnings));
    assert.strictEqual(payload.map.l2Edges, 0);
    console.log('ok - edges with endpoints outside every L2 module are reported as UNRESOLVED-EDGE');
}

// ---- 9. assembly-root false positive: a single-target chain is not a root --------
{
    // mod-b owns two uncalled exported symbols, so it looks like a "source"; but all
    // three of its outgoing edges hit mod-c only. The old heuristic called b the
    // assembly root and dropped those edges; a plain chain must not be rewired.
    const specs = [
        ['a', ['a1']],
        ['b', ['b1', 'b2', 'b3']],
        ['c', ['c1', 'c2', 'c3']],
    ];
    const root = writeRoot(symbolDoc(specs, [['a1', 'b1'], ['b1', 'c1'], ['b2', 'c2'], ['b3', 'c3']]));
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.strictEqual(payload.assemblyRoot, null, 'wiring into one module is a call chain, not an assembly root');
    assert.deepStrictEqual(payload.assemblyRoots, []);
    assert.strictEqual(warningOf(payload, 'ASSEMBLY-ROOT-IGNORED').length, 0, 'nothing was dropped, so no heuristic warning');
    assert.deepStrictEqual(payload.bands.map((entry) => entry.rank), [0, 1, 2]);
    assert.deepStrictEqual(moduleIdsOf(payload, 'band-2'), ['mod-b']);
    // Falsifiable: forcing b as the root really does move c, which is why the automatic
    // guess is no longer allowed to do it silently.
    const forced = run(root, ['--json', '--assembly-root', 'mod-b']);
    assert.strictEqual(forced.status, 0, forced.all);
    assert.notStrictEqual(bandOf(forced.payload, 'mod-c'), bandOf(payload, 'mod-c'), 'forcing the wrong root changes the bands');
    console.log('ok - a middle module wiring into a single target is not silently treated as the assembly root');
}

// ---- 10. assembly-root false positive: a multi-target guess warns, and the
//           documented escape hatches really change the result ---------------------
{
    // b wires into two different modules: the heuristic accepts it, but the warn must
    // make that falsifiable, and --no-assembly-root must restore the call-chain ranks.
    const specs = [
        ['a', ['a1']],
        ['b', ['b1', 'b2', 'b3']],
        ['c', ['c1']],
        ['d', ['d1']],
    ];
    const root = writeRoot(symbolDoc(specs, [['a1', 'b1'], ['b2', 'c1'], ['b3', 'd1']]));
    const auto = run(root, ['--json']);
    assert.strictEqual(auto.status, 0, auto.all);
    const payload = auto.payload;
    assert.strictEqual(payload.assemblyRoot.id, 'mod-b');
    assert.strictEqual(payload.assemblyRoot.ignored, true);
    const warning = warningOf(payload, 'ASSEMBLY-ROOT-IGNORED');
    assert.strictEqual(warning.length, 1, JSON.stringify(payload.warnings));
    assert.ok(warning[0].detail.includes('--assembly-root <id>'), warning[0].detail);
    const autoRanks = ['mod-b', 'mod-c', 'mod-d'].map((id) => rankOf(payload, id));
    assert.deepStrictEqual(autoRanks, [1, 0, 0], 'the dropped wiring edges flatten c/d to rank 0');

    const disabled = run(root, ['--json', '--no-assembly-root']);
    assert.strictEqual(disabled.status, 0, disabled.all);
    assert.strictEqual(disabled.payload.assemblyRoot, null);
    assert.strictEqual(warningOf(disabled.payload, 'ASSEMBLY-ROOT-IGNORED').length, 0);
    assert.deepStrictEqual(['mod-b', 'mod-c', 'mod-d'].map((id) => rankOf(disabled.payload, id)), [1, 2, 2], 'all edges count: c/d sit below b');
    console.log('ok - an auto-detected root warns, and --no-assembly-root restores the untrimmed ranks');
}

// ---- 11. ambiguous root candidates: near-tie scores are reported, not guessed ----
{
    // x scores 3−1=2 and y scores 2−1=1: within the documented margin, so no drop.
    const specs = [
        ['x', ['x1', 'x2']],
        ['y', ['y1', 'y2']],
        ['p', ['p1']],
        ['q', ['q1']],
        ['r', ['r1']],
        ['s', ['s1']],
        ['u', ['u1']],
        ['t', ['t1']],
        ['v', ['v1']],
    ];
    const root = writeRoot(symbolDoc(specs, [
        ['x1', 'p1'], ['x1', 'q1'], ['x1', 'r1'], ['t1', 'x2'],
        ['y1', 's1'], ['y1', 'u1'], ['v1', 'y2'],
    ]));
    const result = run(root, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.deepStrictEqual(payload.assemblyRoots, [], 'close candidates are not guessed');
    assert.strictEqual(payload.ignoredAssemblyRootEdges, 0);
    const ambiguous = warningOf(payload, 'AMBIGUOUS-ASSEMBLY-ROOT');
    assert.strictEqual(ambiguous.length, 1, JSON.stringify(payload.warnings));
    assert.ok(ambiguous[0].detail.includes('mod-x') && ambiguous[0].detail.includes('mod-y'), ambiguous[0].detail);
    assert.ok(ambiguous[0].detail.includes('--assembly-root') && ambiguous[0].detail.includes('--no-assembly-root'), ambiguous[0].detail);
    assert.deepStrictEqual(['mod-x', 'mod-y'].map((id) => rankOf(payload, id)), [1, 1]);

    const forced = run(root, ['--json', '--assembly-root', 'mod-x']);
    assert.strictEqual(forced.status, 0, forced.all);
    assert.strictEqual(forced.payload.assemblyRoot.forced, true);
    assert.strictEqual(warningOf(forced.payload, 'AMBIGUOUS-ASSEMBLY-ROOT').length, 0, 'an explicit choice is not ambiguous');
    assert.notStrictEqual(rankOf(forced.payload, 'mod-p'), rankOf(payload, 'mod-p'), 'forcing x drops its out-edges');
    console.log('ok - near-tie assembly-root candidates warn AMBIGUOUS-ASSEMBLY-ROOT and drop nothing');
}

// ---- 12. a cycle hidden by the trimmed rank graph is still reported --------------
{
    // root→leaf and leaf→root is a real cycle, but root's outgoing edges are ignored
    // for ranking (root is detected as the assembly root), which would hide it.
    const specs = [
        ['root', ['main', 'wire']],
        ['leaf', ['leafFn']],
        ['other', ['otherFn']],
    ];
    const root = writeRoot(symbolDoc(specs, [
        ['main', 'leafFn'], ['main', 'otherFn'], ['wire', 'leafFn'], ['leafFn', 'wire'],
    ]));
    const auto = run(root, ['--json']);
    assert.strictEqual(auto.status, 0, auto.all);
    const payload = auto.payload;
    assert.strictEqual(payload.assemblyRoot.id, 'mod-root');
    assert.strictEqual(payload.assemblyRoot.ignored, true);
    const cycle = warningOf(payload, 'SCC-CYCLE');
    assert.strictEqual(cycle.length, 1, JSON.stringify(payload.warnings));
    assert.ok(cycle[0].detail.includes('mod-root') && cycle[0].detail.includes('mod-leaf'), cycle[0].detail);
    assert.ok(cycle[0].detail.includes('被拆开'), 'the warning explains the rank graph no longer contains the cycle');
    assert.strictEqual(payload.sccs.length, 1);
    assert.strictEqual(payload.sccs[0].trimmedApart, true);
    assert.strictEqual(rankOf(payload, 'mod-leaf'), 0);
    assert.strictEqual(rankOf(payload, 'mod-root'), 1, 'rank uses the trimmed graph');

    const disabled = run(root, ['--json', '--no-assembly-root']);
    assert.strictEqual(disabled.status, 0, disabled.all);
    assert.strictEqual(disabled.payload.assemblyRoot, null);
    assert.strictEqual(disabled.payload.sccs[0].trimmedApart, false);
    assert.strictEqual(rankOf(disabled.payload, 'mod-root'), 0, 'the cycle is one SCC source rank');
    assert.strictEqual(rankOf(disabled.payload, 'mod-leaf'), 0);
    assert.strictEqual(bandOf(disabled.payload, 'mod-root'), bandOf(disabled.payload, 'mod-leaf'));
    console.log('ok - a cycle created by the assembly root out-edges is warned even though rank uses the trimmed graph');
}

// ---- 13. --bands N: merge down (boundary choice + balance) -----------------------
{
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const edges = [];
    for (let index = 0; index < ids.length - 1; index += 1) edges.push([ids[index], ids[index + 1]]);
    const root = writeRoot(moduleDoc(ids, edges));

    const auto = run(root, ['--json']);
    assert.strictEqual(auto.status, 0, auto.all);
    assert.strictEqual(auto.payload.bands.length, 6, '8 rank levels auto-merge down to the 6-band guardrail');
    assert.strictEqual(auto.payload.bands.reduce((sum, entry) => sum + entry.moduleCount, 0), 8, 'no module is lost');
    assert.ok(auto.payload.notes.some((note) => note.includes('超过 6 个带的护栏')), JSON.stringify(auto.payload.notes));

    // Default banding contract: ≤ 6 rank levels stay one-band-per-rank (no merge).
    const six = run(writeRoot(moduleDoc(ids.slice(0, 6), edges.filter(([, to]) => ids.indexOf(to) < 6 && ids.indexOf(to) > 0))), ['--json']);
    assert.strictEqual(six.status, 0, six.all);
    assert.strictEqual(six.payload.bands.length, 6, '6 rank levels stay 6 bands');
    assert.deepStrictEqual(six.payload.notes, [], 'no auto-merge note at the guardrail');
    assert.deepStrictEqual(six.payload.bands.map((entry) => entry.moduleCount), [1, 1, 1, 1, 1, 1]);

    const seven = run(writeRoot(moduleDoc(ids.slice(0, 7), edges.slice(0, 6))), ['--json']);
    assert.strictEqual(seven.status, 0, seven.all);
    assert.strictEqual(seven.payload.bands.length, 6, '7 rank levels merge down to 6');
    assert.ok(seven.payload.notes.some((note) => note.includes('超过 6 个带的护栏')), JSON.stringify(seven.payload.notes));

    const three = run(root, ['--json', '--bands', '3']);
    assert.strictEqual(three.status, 0, three.all);
    assert.deepStrictEqual(three.payload.bands.map((entry) => entry.moduleCount), [2, 3, 3]);
    const flat = three.payload.bands.flatMap((entry) => entry.modules.map((module) => module.id));
    assert.deepStrictEqual(flat, ids.map((id) => `mod-${id}`), 'module order follows rank order');
    assert.ok(three.payload.notes.some((note) => note.includes('--bands 3 合并')), JSON.stringify(three.payload.notes));

    const one = run(root, ['--json', '--bands', '1']);
    assert.strictEqual(one.status, 0, one.all);
    assert.strictEqual(one.payload.bands.length, 1);
    assert.strictEqual(one.payload.bands[0].moduleCount, 8);

    const bad = run(root, ['--bands', '0']);
    assert.strictEqual(bad.status, 2, bad.all);
    const badText = run(root, ['--bands', 'many']);
    assert.strictEqual(badText.status, 2, badText.all);
    console.log('ok - default banding freezes at 6 rank levels and --bands N merges the weakest boundaries');
}

// ---- 14. --bands N: split at SCC boundaries (never inside an SCC) ----------------
{
    // rank 0 has three parallel SCCs (a, b, c); rank 1 is d. Default = 2 bands.
    const root = writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'd'], ['b', 'd'], ['c', 'd']]));
    const auto = run(root, ['--json']);
    assert.strictEqual(auto.status, 0, auto.all);
    assert.strictEqual(auto.payload.bands.length, 2);

    const four = run(root, ['--json', '--bands', '4']);
    assert.strictEqual(four.status, 0, four.all);
    assert.strictEqual(four.payload.bands.length, 4);
    assert.deepStrictEqual(four.payload.bands.map((entry) => entry.moduleCount), [1, 1, 1, 1]);
    assert.strictEqual(rankOf(four.payload, 'mod-d'), 1, 'the dependent module stays last');
    assert.ok(four.payload.notes.some((note) => note.includes('--bands 4 拆分')), JSON.stringify(four.payload.notes));

    // A single SCC cannot be split: 2 modules in a cycle + one independent root.
    const cycleRoot = writeRoot(moduleDoc(['x', 'y', 'z'], [['x', 'y'], ['y', 'x']]));
    const impossible = run(cycleRoot, ['--json', '--bands', '3']);
    assert.strictEqual(impossible.status, 0, impossible.all);
    assert.ok(impossible.payload.bands.length < 3, 'the SCC stays whole instead of being split');
    assert.strictEqual(bandOf(impossible.payload, 'mod-x'), bandOf(impossible.payload, 'mod-y'));
    assert.ok(impossible.payload.notes.some((note) => note.includes('SCC 内不能再拆')), JSON.stringify(impossible.payload.notes));
    const textResult = run(cycleRoot, ['--bands', '3']);
    assert.ok(textResult.stdout.includes('SCC 内不能再拆'), textResult.stdout);
    console.log('ok - --bands N splits only at SCC boundaries and reports when a SCC blocks it');
}

// ---- 15. text mode: two drafts + basis + honest placeholder naming ---------------
{
    const root = writeRoot(moduleDoc(['a', 'b'], [['a', 'b']]));
    const result = run(root);
    assert.strictEqual(result.status, 0, result.all);
    assert.ok(result.stdout.includes('cfiwv bands suggest —'), result.stdout);
    assert.ok(result.stdout.includes('suggested draft'), result.stdout);
    assert.ok(result.stdout.includes('bands:'), result.stdout);
    assert.ok(result.stdout.includes('  - id: "band-1"'), result.stdout, 'YAML string scalars are quoted for safety');
    assert.ok(result.stdout.includes('    title: "层 1"'), result.stdout);
    assert.ok(result.stdout.includes('    order: 10'), result.stdout);
    assert.ok(result.stdout.includes('  - id: "mod-a"    # 模块 a'), result.stdout);
    assert.ok(result.stdout.includes('    band: "band-1"'), result.stdout);
    assert.ok(result.stdout.includes('rank 0'), result.stdout);
    assert.ok(result.stdout.includes('internal edges'), result.stdout);
    console.log('ok - text mode prints the bands draft, the per-module band draft and the basis');
}

// ---- 16. --write-suggestion: an escaped, parseable YAML draft -------------------
{
    const oddMap = [
        'schema: cfiwv-groups/1',
        'summary: 转义测试',
        'bands:',
        '  - id: "b: #1"',
        '    title: |-',
        '      带标题',
        '      第二行',
        'symbols:',
        '  function:src/x.ts:weird:\n    label: weird\n    note: n\n    file: src/x.ts\n    line: 1',
        '  function:src/y.ts:other:\n    label: other\n    note: n\n    file: src/y.ts\n    line: 1',
        'nodes:',
        '  - function:src/x.ts:weird',
        '  - function:src/y.ts:other',
        'groups:',
        '  - id: "g: core"',
        '    title: "构件: # x"',
        '    level: 1',
        '    description: d',
        '    members:',
        '      - function:src/x.ts:weird',
        '  - id: g-two',
        '    title: 构件 two',
        '    level: 1',
        '    description: d',
        '    members:',
        '      - function:src/y.ts:other',
        '  - id: "mod: core"',
        '    title: "核心: #1 \'quoted\'"',
        '    level: 2',
        '    description: d',
        '    members:',
        '      - "group:g: core"',
        '  - id: "-mod: two"',
        '    title: |-',
        '      第一行标题',
        '      第二行 # 不是注释: 仍是标题',
        '    level: 2',
        '    description: d',
        '    members:',
        '      - group:g-two',
        'edges:',
        '  - from: function:src/x.ts:weird',
        '    to: function:src/y.ts:other',
        '    label: 调用',
        '    kind: confirmed',
        '',
    ].join('\n');
    const root = writeRoot(oddMap);
    const out = path.join(root, 'suggest', 'bands.yaml');
    const result = run(root, ['--json', '--write-suggestion', out]);
    assert.strictEqual(result.status, 0, result.all);
    const raw = fs.readFileSync(out, 'utf8');
    assert.ok(raw.includes('"mod: core"'), raw);
    assert.ok(raw.includes('# 建议的模块带'), raw);
    const draft = yaml.load(raw);
    assert.deepStrictEqual(draft.bands.map((entry) => entry.id), result.payload.bands.map((entry) => entry.id));
    assert.deepStrictEqual(draft.bands.map((entry) => entry.title), result.payload.bands.map((entry) => entry.title));
    for (const entry of draft.groups) {
        assert.strictEqual(entry.band, result.payload.assignments[entry.id], `draft band of ${entry.id}`);
    }
    assert.deepStrictEqual(draft.groups.map((entry) => entry.id).sort(), ['-mod: two', 'mod: core']);
    assert.ok(raw.includes('# 当前图已有手写 bands: b: #1'), raw, 'comments are sanitized to one line');
    console.log('ok - the draft quotes ids/titles and js-yaml parses ids like "mod: core" and a multi-line title');
}

// ---- 17. --write-suggestion: never groups.yaml, via realpath/symlink/relative -----
{
    const root = writeRoot(moduleDoc(['a', 'b'], [['a', 'b']]));
    const groupsFile = path.join(root, '.cfiwv', 'groups.yaml');
    const before = fs.readFileSync(groupsFile, 'utf8');
    const out = path.join(root, 'suggest', 'bands.yaml');
    const result = run(root, ['--json', '--write-suggestion', out]);
    assert.strictEqual(result.status, 0, result.all);
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'), before, 'groups.yaml is never modified');
    assert.strictEqual(result.payload.suggestionFile, out);
    const draft = yaml.load(fs.readFileSync(out, 'utf8'));
    assert.deepStrictEqual(draft.bands.map((entry) => entry.id), ['band-1', 'band-2']);
    assert.deepStrictEqual(draft.bands.map((entry) => entry.title), ['层 1', '层 2']);
    assert.deepStrictEqual(draft.groups, [
        { id: 'mod-a', band: 'band-1' },
        { id: 'mod-b', band: 'band-2' },
    ]);
    assert.ok(fs.readFileSync(out, 'utf8').includes('不是 groups.yaml'));

    // Direct path, relative path, another workspace's map and a symlink to it all fail.
    const refused = run(root, ['--write-suggestion', groupsFile]);
    assert.strictEqual(refused.status, 2, refused.all);
    assert.ok(refused.stderr.includes('不能指向任何 groups.yaml'), refused.stderr);
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'), before);

    const relative = run(root, ['--write-suggestion', path.relative(REPO, groupsFile)]);
    assert.strictEqual(relative.status, 2, relative.all);
    assert.ok(relative.stderr.includes('groups.yaml'), relative.stderr);

    const otherRoot = writeRoot(moduleDoc(['c', 'd'], [['c', 'd']]));
    const otherGroups = path.join(otherRoot, '.cfiwv', 'groups.yaml');
    const otherBefore = fs.readFileSync(otherGroups, 'utf8');
    const other = run(root, ['--write-suggestion', otherGroups]);
    assert.strictEqual(other.status, 2, other.all);
    assert.ok(other.stderr.includes('不能指向任何 groups.yaml'), other.stderr);
    assert.strictEqual(fs.readFileSync(otherGroups, 'utf8'), otherBefore, 'another workspace is protected by the same rule');

    const link = path.join(root, 'link-to-map.yaml');
    fs.symlinkSync(groupsFile, link);
    const viaLink = run(root, ['--write-suggestion', link]);
    assert.strictEqual(viaLink.status, 2, viaLink.all);
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'), before, 'a symlink cannot rewrite groups.yaml');

    const plainTarget = path.join(root, 'existing-suggestion.yaml');
    fs.writeFileSync(plainTarget, 'keep\n', 'utf8');
    const plainLink = path.join(root, 'link-to-plain.yaml');
    fs.symlinkSync(plainTarget, plainLink);
    const viaPlainLink = run(root, ['--write-suggestion', plainLink]);
    assert.strictEqual(viaPlainLink.status, 2, viaPlainLink.all);
    assert.ok(viaPlainLink.stderr.includes('symlink'), viaPlainLink.stderr);
    assert.strictEqual(fs.readFileSync(plainTarget, 'utf8'), 'keep\n', 'writing through a symlink is refused, not followed');

    const dirTarget = run(root, ['--write-suggestion', root]);
    assert.strictEqual(dirTarget.status, 2, dirTarget.all);
    assert.ok(dirTarget.stderr.includes('目录'), dirTarget.stderr);
    console.log('ok - --write-suggestion writes YAML, keeps groups.yaml byte-identical and refuses symlink/relative/other-workspace maps');
}

// ---- 18. the suggester never writes when it is not asked to ---------------------
{
    const root = writeRoot(moduleDoc(['a', 'b', 'c', 'd', 'e', 'f', 'g'], [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'f'], ['f', 'g']]));
    const before = snapshotTree(root);
    const runs = [
        run(root, ['--json']),
        run(root),
        run(root, ['--json', '--bands', '2']),
        run(root, ['--json', '--no-assembly-root']),
    ];
    for (const entry of runs) assert.strictEqual(entry.status, 0, entry.all);
    assert.deepStrictEqual(snapshotTree(root), before, 'plain runs must not change a single file (size/mtime snapshot)');
    const outside = path.join(TMP, 'outside-suggestion.yaml');
    const write = run(root, ['--json', '--write-suggestion', outside]);
    assert.strictEqual(write.status, 0, write.all);
    assert.deepStrictEqual(snapshotTree(root), before, '--write-suggestion outside the root leaves the workspace untouched');
    console.log('ok - read-only guarantee holds for the whole workspace tree (size/mtime snapshot), not just groups.yaml');
}

// ---- 19. CLI error contract ------------------------------------------------------
{
    const okRoot = writeRoot(moduleDoc(['a', 'b'], [['a', 'b']]));
    const help = run(okRoot, ['--help']);
    assert.strictEqual(help.status, 0, help.all);
    assert.ok(help.stdout.includes('--write-suggestion'), 'help documents the optional write');
    assert.ok(help.stdout.includes('--assembly-root <id>'), 'help documents the explicit root');
    assert.ok(help.stdout.includes('--no-assembly-root'), 'help documents disabling detection');
    assert.ok(help.stdout.includes('ASSEMBLY-ROOT-IGNORED'), 'help documents the heuristic warning');
    assert.ok(help.stdout.includes('≤6') && help.stdout.includes('>6'), 'help documents the default banding contract');
    assert.ok(help.stdout.includes('独立建议文件'), 'help states the write-scope rule');
    assert.strictEqual(run(okRoot, ['--nope']).status, 2);
    assert.strictEqual(run(okRoot, ['--root']).status, 2);
    assert.strictEqual(run(okRoot, ['--write-suggestion']).status, 2);
    assert.strictEqual(run(okRoot, ['--assembly-root', 'mod-a', '--no-assembly-root']).status, 2);
    assert.strictEqual(run(path.join(TMP, 'missing-dir'), []).status, 2);

    const emptyRoot = fs.mkdtempSync(path.join(TMP, 'empty-'));
    fs.mkdirSync(path.join(emptyRoot, '.cfiwv'), { recursive: true });
    assert.strictEqual(run(emptyRoot, []).status, 2, 'a workspace without groups.yaml is a usage error');

    const noModules = writeRoot('schema: cfiwv-groups/1\nsummary: 无模块\ngroups: []\n');
    assert.strictEqual(run(noModules, []).status, 2, 'a map without L2 modules cannot be suggested');
    assert.ok(run(noModules, []).stderr.includes('没有 L2 模块'), run(noModules, []).stderr);

    const broken = writeRoot('schema: cfiwv-groups/1\nsummary: [unclosed\n');
    assert.strictEqual(run(broken, []).status, 2, 'a broken map must fail closed, never print a suggestion');
    assert.ok(run(broken, []).stderr.includes('解析失败'), run(broken, []).stderr);
    console.log('ok - unknown/missing options, missing/broken maps and empty maps exit 2');
}

// ---- 20. this repository's own graph (smoke; never writes) ----------------------
{
    const groupsFile = path.join(REPO, '.cfiwv', 'groups.yaml');
    const before = fs.readFileSync(groupsFile, 'utf8');
    const snapshotBefore = snapshotTree(path.join(REPO, '.cfiwv'));
    const result = run(REPO, ['--json']);
    assert.strictEqual(result.status, 0, result.all);
    const payload = result.payload;
    assert.ok(payload, result.stdout.slice(0, 500));
    assert.strictEqual(payload.map.modules, 7, 'this repo draws 7 L2 modules');
    assert.strictEqual(payload.map.l0Edges, 59);
    assert.strictEqual(payload.map.l2Edges, 26);
    assert.strictEqual(Object.keys(payload.assignments).length, 7);
    assert.strictEqual(payload.bands.reduce((sum, entry) => sum + entry.moduleCount, 0), 7);
    assert.deepStrictEqual(payload.existingBands, { kind: 'bands', ids: ['entry', 'core', 'analysis'] });
    assert.strictEqual(payload.assemblyRoot, null, 'host and CLI are close assembly-root candidates');
    assert.deepStrictEqual(payload.bands.map((entry) => entry.moduleCount), [1, 2, 2, 1, 1]);
    assert.deepStrictEqual(payload.warnings.map((entry) => entry.code), ['AMBIGUOUS-ASSEMBLY-ROOT']);
    assert.deepStrictEqual(payload.sccs, []);
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'), before, 'running the suggester must not write the map');
    assert.deepStrictEqual(snapshotTree(path.join(REPO, '.cfiwv')), snapshotBefore, '.cfiwv stays untouched');
    const text = run(REPO);
    assert.strictEqual(text.status, 0, text.all);
    assert.ok(text.stdout.includes('mod-host'), text.stdout);
    assert.ok(text.stdout.includes('AMBIGUOUS-ASSEMBLY-ROOT'), text.stdout);
    console.log('ok - this repository graph: 7 modules → rank bands (ambiguous root), output is read-only');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('all bands-suggest checks passed');
