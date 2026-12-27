// test/core/bands-suggest-core.test.js
// `src/core/bandsSuggest.ts`: the band suggestion that used to be checkout-only in
// `scripts/canvas-bands-suggest.cjs` (which `.vscodeignore` drops from the VSIX) now has
// to behave identically from inside core. Contract under test: rank from the aggregated L2
// dependency DAG, the default banding (one band per rank, >6 ranks merged down to 6) and
// `bands: N`, assembly-root handling with its heuristic failure modes and WARN codes, self
// loops, SCC folding, full-graph cycle reporting, the include (merged map) path, the
// "never write groups.yaml / only an independent suggestion file" contract, the safe
// `ok: false` reasons and the "candidate, not an answer" output. The last blocks spawn the
// original script on the very same fixtures and diff the two producers.
const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const { suggestBands, formatBandsSuggest } = require('../../src/core/bandsSuggest.ts');

const REPO = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(REPO, 'scripts', 'canvas-bands-suggest.cjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-bands-suggest-core-'));

let rootCounter = 0;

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
    const lines = ['schema: cfiwv-groups/1', 'summary: bands suggest core test', ...extraLines, 'symbols:'];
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
 * A map where each module owns the listed symbols (`[[moduleId, [symbol, ...]], ...]`), so a
 * middle module can own uncalled exported symbols — the assembly-root trap.
 */
function symbolDoc(specs, edges, extraLines = []) {
    const lines = ['schema: cfiwv-groups/1', 'summary: symbol 版 bands suggest core test', ...extraLines, 'symbols:'];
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
    // L1 groups come first: the loader resolves `group:` members only against groups already
    // declared at that point (a forward group ref is dropped).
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

function suggest(root, options) {
    const result = suggestBands(root, options);
    assert.ok(result.ok, `expected a suggestion, got: ${result.reason}`);
    return result.report;
}

function refuse(root, options) {
    const result = suggestBands(root, options);
    assert.ok(!result.ok, 'expected a refusal');
    // A reason is shown to a human: it must never echo back a caller-supplied path.
    assert.ok(!result.reason.includes(root), `reason leaks the root: ${result.reason}`);
    assert.ok(!result.reason.includes(TMP), `reason leaks the temp dir: ${result.reason}`);
    return result.reason;
}

const band = (report, id) => report.bands.find((entry) => entry.id === id);
const moduleIdsOf = (report, bandId) => band(report, bandId).modules.map((module) => module.id).sort();
const rankOf = (report, moduleId) => {
    for (const entry of report.bands) {
        const module = entry.modules.find((candidate) => candidate.id === moduleId);
        if (module) return module.rank;
    }
    return undefined;
};
const bandOf = (report, moduleId) => report.assignments[moduleId];
const warningOf = (report, code) => report.warnings.filter((entry) => entry.code === code);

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

// ---- 1. chain: one band per rank, assignments and report shape -------------------
{
    const root = writeRoot(moduleDoc(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]));
    const report = suggest(root);
    assert.strictEqual(report.schema, 'cfiwv-bands-suggest/1');
    assert.strictEqual(report.root, root);
    assert.strictEqual(report.map.modules, 3);
    assert.strictEqual(report.map.l0Edges, 2);
    assert.strictEqual(report.map.l2Edges, 2);
    assert.strictEqual(report.map.l2Pairs, 2);
    assert.strictEqual(report.map.selfEdges, 0);
    assert.strictEqual(report.map.files, 1);
    assert.deepStrictEqual(report.map.fragments, []);
    assert.strictEqual(report.assemblyRoot, null, 'a two-edge root has out-degree 1: no assembly root');
    assert.deepStrictEqual(report.bands.map((entry) => entry.id), ['band-1', 'band-2', 'band-3']);
    assert.deepStrictEqual(report.bands.map((entry) => entry.rank), [0, 1, 2]);
    assert.deepStrictEqual(report.bands.map((entry) => entry.title), ['层 1', '层 2', '层 3']);
    assert.deepStrictEqual(report.bands.map((entry) => entry.order), [10, 20, 30]);
    assert.deepStrictEqual(moduleIdsOf(report, 'band-1'), ['mod-a']);
    assert.deepStrictEqual(moduleIdsOf(report, 'band-2'), ['mod-b']);
    assert.deepStrictEqual(moduleIdsOf(report, 'band-3'), ['mod-c']);
    assert.deepStrictEqual(report.assignments, { 'mod-a': 'band-1', 'mod-b': 'band-2', 'mod-c': 'band-3' });
    assert.deepStrictEqual(report.warnings, []);
    assert.deepStrictEqual(report.notes, []);
    assert.deepStrictEqual(report.sccs, []);
    assert.strictEqual(report.existingBands, null);
    assert.strictEqual(report.suggestionFile, undefined, 'nothing is written unless asked');

    // A map that already declares bands still gets a suggestion; it stays explicitly advice.
    const declaredRoot = writeRoot(moduleDoc(['a', 'b'], [['a', 'b']], ['bands:', '  - id: access', '    title: 接入']));
    const declared = suggest(declaredRoot);
    assert.deepStrictEqual(declared.existingBands, { kind: 'bands', ids: ['access'] });
    assert.ok(formatBandsSuggest(declared).includes('existing bands: access'));
    console.log('ok - chain a→b→c becomes band-1/2/3 with rank 0/1/2 and a clean report');
}

// ---- 2. diamond + longest path (not BFS) ----------------------------------------
{
    const diamond = suggest(writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']])));
    assert.strictEqual(diamond.bands.length, 3);
    assert.deepStrictEqual(moduleIdsOf(diamond, 'band-2'), ['mod-b', 'mod-c']);
    assert.strictEqual(rankOf(diamond, 'mod-b'), 1);
    assert.strictEqual(rankOf(diamond, 'mod-c'), 1);
    assert.strictEqual(rankOf(diamond, 'mod-d'), 2);
    assert.strictEqual(diamond.bands[0].outgoingEdges, 2);

    // a→b→c→d is the long path; a→d is a shortcut. BFS gives d rank 1, longest path 3.
    const shortcut = suggest(writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'd'], ['a', 'd']])));
    assert.deepStrictEqual(['mod-a', 'mod-b', 'mod-c', 'mod-d'].map((id) => rankOf(shortcut, id)), [0, 1, 2, 3]);
    console.log('ok - parallel modules share a rank and rank follows the longest path');
}

// ---- 3. self-loops: intra-module edges count as `self`, never create an edge ------
{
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
    const report = suggest(writeRoot(text));
    assert.strictEqual(report.map.selfEdges, 1, 'the a→a2 edge stays inside mod-a');
    assert.strictEqual(report.map.l2Edges, 1, 'only a→b leaves a module');
    assert.strictEqual(report.bands[0].modules.find((module) => module.id === 'mod-a').selfEdges, 1);
    assert.deepStrictEqual(report.assignments, { 'mod-a': 'band-1', 'mod-b': 'band-2' });
    console.log('ok - intra-module edges are counted as self-loops and excluded from the L2 DAG');
}

// ---- 4. cycles: SCC folding puts the whole cycle on one rank and warns ------------
{
    const report = suggest(writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'a'], ['d', 'a']])));
    const warning = report.warnings.find((entry) => entry.code === 'SCC-CYCLE');
    assert.ok(warning, JSON.stringify(report.warnings));
    for (const id of ['mod-a', 'mod-b', 'mod-c']) {
        assert.strictEqual(rankOf(report, id), 1, `${id} shares the SCC rank`);
        assert.strictEqual(bandOf(report, id), 'band-2', `${id} stays in one band`);
    }
    assert.strictEqual(rankOf(report, 'mod-d'), 0);
    assert.deepStrictEqual(moduleIdsOf(report, 'band-2'), ['mod-a', 'mod-b', 'mod-c']);
    assert.ok(warning.detail.includes('mod-a') && warning.detail.includes('mod-b') && warning.detail.includes('mod-c'), warning.detail);
    assert.deepStrictEqual(report.sccs.map((scc) => scc.modules.slice().sort()), [['mod-a', 'mod-b', 'mod-c']]);
    console.log('ok - a cycle is folded to one rank with an SCC-CYCLE warning');
}

// ---- 5. assembly root with incoming deps: wiring edges do not inflate rank --------
{
    const root = writeRoot(ASSEMBLY_MAP);
    const report = suggest(root);
    assert.ok(report.assemblyRoot, 'mod-base is the assembly root');
    assert.strictEqual(report.assemblyRoot.id, 'mod-base');
    assert.strictEqual(report.assemblyRoot.ignored, true);
    assert.strictEqual(report.assemblyRoot.ignoredEdges, 3, 'compose→access/runtime/core are ignored');
    assert.strictEqual(report.assemblyRoot.score, 2, 'out 3 − in 1');
    assert.strictEqual(report.assemblyRoot.targetModules, 3);
    assert.strictEqual(report.ignoredAssemblyRootEdges, 3);
    assert.strictEqual(rankOf(report, 'mod-base'), 1, 'the root lands at the bottom, not the top');
    assert.strictEqual(bandOf(report, 'mod-base'), 'band-2');
    assert.strictEqual(rankOf(report, 'mod-access'), 0);
    assert.strictEqual(rankOf(report, 'mod-runtime'), 0);
    // An automatic edge drop is never silent, and the base↔access cycle hidden by the
    // trimmed rank graph is still reported on the original graph.
    const dropped = warningOf(report, 'ASSEMBLY-ROOT-IGNORED');
    assert.strictEqual(dropped.length, 1, JSON.stringify(report.warnings));
    assert.ok(dropped[0].detail.includes('--no-assembly-root') && dropped[0].detail.includes('--assembly-root'), dropped[0].detail);
    const hiddenCycle = warningOf(report, 'SCC-CYCLE');
    assert.strictEqual(hiddenCycle.length, 1, JSON.stringify(report.warnings));
    assert.ok(hiddenCycle[0].detail.includes('mod-base') && hiddenCycle[0].detail.includes('mod-access'), hiddenCycle[0].detail);
    assert.ok(hiddenCycle[0].detail.includes('原始 L2 图'), hiddenCycle[0].detail);
    assert.strictEqual(report.sccs.length, 1);
    assert.strictEqual(report.sccs[0].trimmedApart, true, 'base↔access only cycles on the untrimmed graph');

    const disabled = suggest(root, { noAssemblyRoot: true });
    assert.deepStrictEqual(disabled.assemblyRoots, [], 'noAssemblyRoot disables detection');
    assert.strictEqual(disabled.ignoredAssemblyRootEdges, 0);
    assert.strictEqual(warningOf(disabled, 'ASSEMBLY-ROOT-IGNORED').length, 0);
    assert.ok(disabled.warnings.some((entry) => entry.code === 'SCC-CYCLE'), 'base↔access is a cycle on the full graph');
    assert.strictEqual(rankOf(disabled, 'mod-base'), 0, 'the root joins the entry SCC when its edges count');
    assert.strictEqual(rankOf(disabled, 'mod-base'), rankOf(disabled, 'mod-access'));
    assert.strictEqual(disabled.sccs[0].trimmedApart, false);

    const forced = suggest(root, { assemblyRoot: 'mod-base' });
    assert.strictEqual(forced.assemblyRoot.forced, true);
    assert.strictEqual(rankOf(forced, 'mod-base'), 1);
    assert.strictEqual(rankOf(forced, 'mod-base'), rankOf(report, 'mod-base'));
    assert.strictEqual(warningOf(forced, 'ASSEMBLY-ROOT-IGNORED').length, 0, 'an explicit root needs no heuristic warning');
    assert.ok(warningOf(forced, 'SCC-CYCLE').length > 0, 'the full-graph cycle is still reported for a forced root');

    const unknown = refuse(root, { assemblyRoot: 'mod-nope' });
    assert.ok(unknown.includes('不是 L2 模块'), unknown);
    assert.ok(refuse(root, { assemblyRoot: 'mod-base', noAssemblyRoot: true }).includes('不能同时使用'));
    console.log('ok - the assembly root is detected/forced/disabled, its wiring edges do not inflate rank, and the hidden cycle warns');
}

// ---- 6. a topmost assembly root (no incoming deps) keeps its outgoing edges ------
{
    const report = suggest(writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']])));
    assert.strictEqual(report.assemblyRoot.id, 'mod-a');
    assert.strictEqual(report.assemblyRoot.ignored, false, 'no module depends on the entry, so its edges are real dependencies');
    assert.strictEqual(report.ignoredAssemblyRootEdges, 0);
    assert.deepStrictEqual(report.warnings, [], 'a topmost root drops nothing, so there is nothing to warn about');
    assert.strictEqual(report.map.l2Edges, 4);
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
    const report = suggest(root);
    assert.deepStrictEqual(report.map.fragments, ['.cfiwv/maps/b.yaml']);
    assert.strictEqual(report.map.files, 2);
    assert.strictEqual(report.map.modules, 2);
    assert.strictEqual(report.map.l2Edges, 1, 'the cross-fragment edge a→b is aggregated');
    assert.strictEqual(rankOf(report, 'mod-b'), 1);
    assert.strictEqual(bandOf(report, 'mod-b'), 'band-2');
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
    const report = suggest(writeRoot(text));
    assert.strictEqual(report.map.unresolvedEdges, 1);
    assert.ok(report.warnings.some((entry) => entry.code === 'UNMAPPED-NODE'), JSON.stringify(report.warnings));
    assert.ok(report.warnings.some((entry) => entry.code === 'UNRESOLVED-EDGE'), JSON.stringify(report.warnings));
    assert.strictEqual(report.map.l2Edges, 0);
    console.log('ok - edges with endpoints outside every L2 module are reported as UNRESOLVED-EDGE');
}

// ---- 9. assembly-root false positive: a single-target chain is not a root --------
{
    const specs = [
        ['a', ['a1']],
        ['b', ['b1', 'b2', 'b3']],
        ['c', ['c1', 'c2', 'c3']],
    ];
    const root = writeRoot(symbolDoc(specs, [['a1', 'b1'], ['b1', 'c1'], ['b2', 'c2'], ['b3', 'c3']]));
    const report = suggest(root);
    assert.strictEqual(report.assemblyRoot, null, 'wiring into one module is a call chain, not an assembly root');
    assert.deepStrictEqual(report.assemblyRoots, []);
    assert.strictEqual(warningOf(report, 'ASSEMBLY-ROOT-IGNORED').length, 0, 'nothing was dropped, so no heuristic warning');
    assert.deepStrictEqual(report.bands.map((entry) => entry.rank), [0, 1, 2]);
    // Falsifiable: forcing b as the root really does move c, which is why the automatic guess
    // is not allowed to do it silently.
    const forced = suggest(root, { assemblyRoot: 'mod-b' });
    assert.notStrictEqual(bandOf(forced, 'mod-c'), bandOf(report, 'mod-c'), 'forcing the wrong root changes the bands');
    console.log('ok - a middle module wiring into a single target is not silently treated as the assembly root');
}

// ---- 10. assembly-root false positive: a multi-target guess warns, and the escape
//           hatches really change the result ----------------------------------------
{
    const specs = [
        ['a', ['a1']],
        ['b', ['b1', 'b2', 'b3']],
        ['c', ['c1']],
        ['d', ['d1']],
    ];
    const root = writeRoot(symbolDoc(specs, [['a1', 'b1'], ['b2', 'c1'], ['b3', 'd1']]));
    const report = suggest(root);
    assert.strictEqual(report.assemblyRoot.id, 'mod-b');
    assert.strictEqual(report.assemblyRoot.ignored, true);
    const warning = warningOf(report, 'ASSEMBLY-ROOT-IGNORED');
    assert.strictEqual(warning.length, 1, JSON.stringify(report.warnings));
    assert.ok(warning[0].detail.includes('--assembly-root <id>'), warning[0].detail);
    assert.deepStrictEqual(['mod-b', 'mod-c', 'mod-d'].map((id) => rankOf(report, id)), [1, 0, 0]);

    const disabled = suggest(root, { noAssemblyRoot: true });
    assert.strictEqual(disabled.assemblyRoot, null);
    assert.strictEqual(warningOf(disabled, 'ASSEMBLY-ROOT-IGNORED').length, 0);
    assert.deepStrictEqual(['mod-b', 'mod-c', 'mod-d'].map((id) => rankOf(disabled, id)), [1, 2, 2], 'all edges count: c/d sit below b');
    console.log('ok - an auto-detected root warns, and noAssemblyRoot restores the untrimmed ranks');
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
    const report = suggest(root);
    assert.deepStrictEqual(report.assemblyRoots, [], 'close candidates are not guessed');
    assert.strictEqual(report.ignoredAssemblyRootEdges, 0);
    const ambiguous = warningOf(report, 'AMBIGUOUS-ASSEMBLY-ROOT');
    assert.strictEqual(ambiguous.length, 1, JSON.stringify(report.warnings));
    assert.ok(ambiguous[0].detail.includes('mod-x') && ambiguous[0].detail.includes('mod-y'), ambiguous[0].detail);
    assert.ok(ambiguous[0].detail.includes('--assembly-root') && ambiguous[0].detail.includes('--no-assembly-root'), ambiguous[0].detail);
    assert.deepStrictEqual(['mod-x', 'mod-y'].map((id) => rankOf(report, id)), [1, 1]);

    const forced = suggest(root, { assemblyRoot: 'mod-x' });
    assert.strictEqual(forced.assemblyRoot.forced, true);
    assert.strictEqual(warningOf(forced, 'AMBIGUOUS-ASSEMBLY-ROOT').length, 0, 'an explicit choice is not ambiguous');
    assert.notStrictEqual(rankOf(forced, 'mod-p'), rankOf(report, 'mod-p'), 'forcing x drops its out-edges');
    console.log('ok - near-tie assembly-root candidates warn AMBIGUOUS-ASSEMBLY-ROOT and drop nothing');
}

// ---- 12. a cycle hidden by the trimmed rank graph is still reported --------------
{
    const specs = [
        ['root', ['main', 'wire']],
        ['leaf', ['leafFn']],
        ['other', ['otherFn']],
    ];
    const root = writeRoot(symbolDoc(specs, [
        ['main', 'leafFn'], ['main', 'otherFn'], ['wire', 'leafFn'], ['leafFn', 'wire'],
    ]));
    const report = suggest(root);
    assert.strictEqual(report.assemblyRoot.id, 'mod-root');
    assert.strictEqual(report.assemblyRoot.ignored, true);
    const cycle = warningOf(report, 'SCC-CYCLE');
    assert.strictEqual(cycle.length, 1, JSON.stringify(report.warnings));
    assert.ok(cycle[0].detail.includes('mod-root') && cycle[0].detail.includes('mod-leaf'), cycle[0].detail);
    assert.ok(cycle[0].detail.includes('被拆开'), 'the warning explains the rank graph no longer contains the cycle');
    assert.strictEqual(report.sccs[0].trimmedApart, true);
    assert.strictEqual(rankOf(report, 'mod-leaf'), 0);
    assert.strictEqual(rankOf(report, 'mod-root'), 1, 'rank uses the trimmed graph');

    const disabled = suggest(root, { noAssemblyRoot: true });
    assert.strictEqual(disabled.assemblyRoot, null);
    assert.strictEqual(disabled.sccs[0].trimmedApart, false);
    assert.strictEqual(rankOf(disabled, 'mod-root'), 0, 'the cycle is one SCC source rank');
    assert.strictEqual(bandOf(disabled, 'mod-root'), bandOf(disabled, 'mod-leaf'));
    console.log('ok - a cycle created by the assembly root out-edges is warned even though rank uses the trimmed graph');
}

// ---- 13. bands: N — default guardrail and the merge override ---------------------
{
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const edges = [];
    for (let index = 0; index < ids.length - 1; index += 1) edges.push([ids[index], ids[index + 1]]);
    const root = writeRoot(moduleDoc(ids, edges));

    const auto = suggest(root);
    assert.strictEqual(auto.bands.length, 6, '8 rank levels auto-merge down to the 6-band guardrail');
    assert.strictEqual(auto.bands.reduce((sum, entry) => sum + entry.moduleCount, 0), 8, 'no module is lost');
    assert.ok(auto.notes.some((note) => note.includes('超过 6 个带的护栏')), JSON.stringify(auto.notes));

    // ≤ 6 rank levels stay one-band-per-rank (no merge).
    const six = suggest(writeRoot(moduleDoc(ids.slice(0, 6), edges.filter(([, to]) => ids.indexOf(to) < 6 && ids.indexOf(to) > 0))));
    assert.strictEqual(six.bands.length, 6, '6 rank levels stay 6 bands');
    assert.deepStrictEqual(six.notes, [], 'no auto-merge note at the guardrail');

    const seven = suggest(writeRoot(moduleDoc(ids.slice(0, 7), edges.slice(0, 6))));
    assert.strictEqual(seven.bands.length, 6, '7 rank levels merge down to 6');
    assert.ok(seven.notes.some((note) => note.includes('超过 6 个带的护栏')), JSON.stringify(seven.notes));

    const three = suggest(root, { bands: 3 });
    assert.deepStrictEqual(three.bands.map((entry) => entry.moduleCount), [2, 3, 3]);
    const flat = three.bands.flatMap((entry) => entry.modules.map((module) => module.id));
    assert.deepStrictEqual(flat, ids.map((id) => `mod-${id}`), 'module order follows rank order');
    assert.ok(three.notes.some((note) => note.includes('--bands 3 合并')), JSON.stringify(three.notes));

    const one = suggest(root, { bands: 1 });
    assert.strictEqual(one.bands.length, 1);
    assert.strictEqual(one.bands[0].moduleCount, 8);

    assert.ok(refuse(root, { bands: 0 }).includes('1–64'));
    assert.ok(refuse(root, { bands: 65 }).includes('1–64'));
    assert.ok(refuse(root, { bands: 1.5 }).includes('正整数'));
    assert.ok(refuse(root, { bands: Number.NaN }).includes('正整数'));
    console.log('ok - default banding freezes at 6 rank levels and bands: N merges the weakest boundaries');
}

// ---- 14. bands: N — split at SCC boundaries (never inside an SCC) -----------------
{
    const root = writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'd'], ['b', 'd'], ['c', 'd']]));
    assert.strictEqual(suggest(root).bands.length, 2);

    const four = suggest(root, { bands: 4 });
    assert.strictEqual(four.bands.length, 4);
    assert.deepStrictEqual(four.bands.map((entry) => entry.moduleCount), [1, 1, 1, 1]);
    assert.strictEqual(rankOf(four, 'mod-d'), 1, 'the dependent module stays last');
    assert.ok(four.notes.some((note) => note.includes('--bands 4 拆分')), JSON.stringify(four.notes));

    // A single SCC cannot be split: 2 modules in a cycle + one independent root.
    const cycleRoot = writeRoot(moduleDoc(['x', 'y', 'z'], [['x', 'y'], ['y', 'x']]));
    const impossible = suggest(cycleRoot, { bands: 3 });
    assert.ok(impossible.bands.length < 3, 'the SCC stays whole instead of being split');
    assert.strictEqual(bandOf(impossible, 'mod-x'), bandOf(impossible, 'mod-y'));
    assert.ok(impossible.notes.some((note) => note.includes('SCC 内不能再拆')), JSON.stringify(impossible.notes));
    assert.ok(formatBandsSuggest(impossible).includes('SCC 内不能再拆'));
    console.log('ok - bands: N splits only at SCC boundaries and reports when a SCC blocks it');
}

// ---- 15. the text report stays a candidate, never an answer ----------------------
{
    const root = writeRoot(moduleDoc(['a', 'b'], [['a', 'b']]));
    const report = suggest(root);
    const text = formatBandsSuggest(report);
    assert.ok(text.includes('cfiwv bands suggest —'), text);
    assert.ok(text.includes('suggested draft'), text);
    assert.ok(text.includes('  - id: "band-1"'), text, 'YAML string scalars are quoted for safety');
    assert.ok(text.includes('    title: "层 1"'), text);
    assert.ok(text.includes('    order: 10'), text);
    assert.ok(text.includes('  - id: "mod-a"    # 模块 a'), text);
    assert.ok(text.includes('    band: "band-1"'), text);
    assert.ok(text.includes('rank 0') && text.includes('internal edges'), text);
    // Placeholder naming is honest: the machine only gives rank, the human names the bands.
    assert.ok(text.includes('自动只给 rank'), text);
    assert.ok(text.includes('不是 groups.yaml'), text);
    assert.ok(!text.includes('wrote suggestion'), 'nothing was written, so no write line');
    console.log('ok - the formatted report prints the two drafts plus the basis and stays a candidate');
}

// ---- 16. writeSuggestion: an escaped, parseable YAML draft -----------------------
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
        '  - id: "g: core"\n    title: "构件: # x"\n    level: 1\n    description: d\n    members:\n      - function:src/x.ts:weird',
        '  - id: g-two\n    title: 构件 two\n    level: 1\n    description: d\n    members:\n      - function:src/y.ts:other',
        '  - id: "mod: core"\n    title: "核心: #1 \'quoted\'"\n    level: 2\n    description: d\n    members:\n      - "group:g: core"',
        '  - id: "-mod: two"\n    title: |-\n      第一行标题\n      第二行 # 不是注释: 仍是标题\n    level: 2\n    description: d\n    members:\n      - group:g-two',
        'edges:',
        '  - from: function:src/x.ts:weird',
        '    to: function:src/y.ts:other',
        '    label: 调用',
        '    kind: confirmed',
        '',
    ].join('\n');
    const root = writeRoot(oddMap);
    const out = path.join(root, 'suggest', 'bands.yaml');
    const report = suggest(root, { writeSuggestion: out });
    assert.strictEqual(report.suggestionFile, out);
    const raw = fs.readFileSync(out, 'utf8');
    assert.ok(raw.includes('"mod: core"'), raw);
    assert.ok(raw.includes('# 建议的模块带'), raw);
    const draft = yaml.load(raw);
    assert.deepStrictEqual(draft.bands.map((entry) => entry.id), report.bands.map((entry) => entry.id));
    assert.deepStrictEqual(draft.bands.map((entry) => entry.title), report.bands.map((entry) => entry.title));
    for (const entry of draft.groups) {
        assert.strictEqual(entry.band, report.assignments[entry.id], `draft band of ${entry.id}`);
    }
    assert.deepStrictEqual(draft.groups.map((entry) => entry.id).sort(), ['-mod: two', 'mod: core']);
    assert.ok(raw.includes('# 当前图已有手写 bands: b: #1'), raw, 'comments are sanitized to one line');
    assert.ok(formatBandsSuggest(report).includes('wrote suggestion'), 'the write is reported back');
    console.log('ok - the written draft quotes ids/titles and js-yaml parses "mod: core" and a multi-line title');
}

// ---- 17. writeSuggestion: never groups.yaml, via realpath/symlink/relative -------
{
    const root = writeRoot(moduleDoc(['a', 'b'], [['a', 'b']]));
    const groupsFile = path.join(root, '.cfiwv', 'groups.yaml');
    const before = fs.readFileSync(groupsFile, 'utf8');
    const out = path.join(root, 'suggest', 'bands.yaml');
    const report = suggest(root, { writeSuggestion: out });
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'), before, 'groups.yaml is never modified');
    assert.strictEqual(report.suggestionFile, out);
    const draft = yaml.load(fs.readFileSync(out, 'utf8'));
    assert.deepStrictEqual(draft.bands.map((entry) => entry.id), ['band-1', 'band-2']);
    assert.deepStrictEqual(draft.bands.map((entry) => entry.title), ['层 1', '层 2']);
    assert.deepStrictEqual(draft.groups, [
        { id: 'mod-a', band: 'band-1' },
        { id: 'mod-b', band: 'band-2' },
    ]);

    // Direct path, relative path, another workspace's map and a symlink to it all fail.
    const direct = refuse(root, { writeSuggestion: groupsFile });
    assert.ok(direct.includes('不能指向任何 groups.yaml'), direct);
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'), before);

    const relative = refuse(root, { writeSuggestion: path.relative(process.cwd(), groupsFile) });
    assert.ok(relative.includes('groups.yaml'), relative);

    const otherRoot = writeRoot(moduleDoc(['c', 'd'], [['c', 'd']]));
    const otherGroups = path.join(otherRoot, '.cfiwv', 'groups.yaml');
    const otherBefore = fs.readFileSync(otherGroups, 'utf8');
    assert.ok(refuse(root, { writeSuggestion: otherGroups }).includes('不能指向任何 groups.yaml'));
    assert.strictEqual(fs.readFileSync(otherGroups, 'utf8'), otherBefore, 'another workspace is protected by the same rule');

    const link = path.join(root, 'link-to-map.yaml');
    fs.symlinkSync(groupsFile, link);
    assert.ok(refuse(root, { writeSuggestion: link }).includes('groups.yaml'));
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'), before, 'a symlink cannot rewrite groups.yaml');

    const plainTarget = path.join(root, 'existing-suggestion.yaml');
    fs.writeFileSync(plainTarget, 'keep\n', 'utf8');
    const plainLink = path.join(root, 'link-to-plain.yaml');
    fs.symlinkSync(plainTarget, plainLink);
    assert.ok(refuse(root, { writeSuggestion: plainLink }).includes('symlink'));
    assert.strictEqual(fs.readFileSync(plainTarget, 'utf8'), 'keep\n', 'writing through a symlink is refused, not followed');

    assert.ok(refuse(root, { writeSuggestion: root }).includes('目录'));
    console.log('ok - writeSuggestion writes YAML, keeps groups.yaml byte-identical and refuses symlink/relative/other-workspace maps');
}

// ---- 18. nothing is written unless a suggestion file was asked for ----------------
{
    const root = writeRoot(moduleDoc(['a', 'b', 'c', 'd', 'e', 'f', 'g'], [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'f'], ['f', 'g']]));
    const before = snapshotTree(root);
    for (const options of [undefined, { bands: 2 }, { noAssemblyRoot: true }, { assemblyRoot: 'mod-a' }]) {
        suggest(root, options);
    }
    assert.deepStrictEqual(snapshotTree(root), before, 'plain runs must not change a single file (size/mtime snapshot)');
    const outside = path.join(TMP, 'outside-suggestion.yaml');
    suggest(root, { writeSuggestion: outside });
    assert.deepStrictEqual(snapshotTree(root), before, 'a suggestion file outside the root leaves the workspace untouched');
    console.log('ok - the read-only guarantee holds for the whole workspace tree (size/mtime snapshot)');
}

// ---- 19. refusals: ok:false with a path-free reason ------------------------------
{
    const okRoot = writeRoot(moduleDoc(['a', 'b'], [['a', 'b']]));
    assert.ok(refuse(path.join(TMP, 'missing-dir')).includes('不存在或不是目录'));

    const emptyRoot = fs.mkdtempSync(path.join(TMP, 'empty-'));
    fs.mkdirSync(path.join(emptyRoot, '.cfiwv'), { recursive: true });
    assert.ok(refuse(emptyRoot).includes('groups.yaml'));

    const noModules = writeRoot('schema: cfiwv-groups/1\nsummary: 无模块\ngroups: []\n');
    assert.ok(refuse(noModules).includes('没有 L2 模块'));

    const broken = writeRoot('schema: cfiwv-groups/1\nsummary: [unclosed\n');
    const brokenReason = refuse(broken);
    assert.ok(brokenReason.includes('解析失败'), brokenReason);
    assert.ok(!fs.existsSync(path.join(broken, 'suggest')), 'a broken map must not write anything');

    const badInclude = writeRoot('schema: cfiwv-groups/1\nsummary: 坏 include\nincludes:\n  - ../escape.yaml\n');
    assert.ok(refuse(badInclude).includes('include'), 'a broken include composition is refused');

    // The core entry point never throws, whatever the caller passes.
    const result = suggestBands(okRoot, undefined);
    assert.ok(result.ok);
    console.log('ok - unusable maps come back as ok:false with a reason that never echoes the caller path');
}

// ---- 20. cross-check with the original script (same fixture, same facts) ----------
function runScript(root, extra = []) {
    const result = spawnSync(process.execPath, [SCRIPT, '--root', root, '--json', ...extra], { cwd: REPO, encoding: 'utf8' });
    assert.strictEqual(result.status, 0, `${result.stdout}${result.stderr}`);
    return JSON.parse(result.stdout);
}

/** rank / assignments / warnings (code + detail) must match the script exactly. */
function assertSameFacts(report, payload, label) {
    const ranks = (source) => {
        const out = {};
        for (const entry of source.bands) {
            for (const module of entry.modules) out[module.id] = module.rank;
        }
        return out;
    };
    assert.deepStrictEqual(ranks(report), ranks(payload), `${label}: ranks`);
    assert.deepStrictEqual(report.assignments, payload.assignments, `${label}: assignments`);
    assert.deepStrictEqual(
        report.warnings.map((entry) => ({ code: entry.code, detail: entry.detail })),
        payload.warnings.map((entry) => ({ code: entry.code, detail: entry.detail })),
        `${label}: warnings`,
    );
    assert.deepStrictEqual(report.sccs, payload.sccs, `${label}: sccs`);
    assert.deepStrictEqual(report.notes, payload.notes, `${label}: notes`);
    assert.deepStrictEqual(report.bands, payload.bands, `${label}: bands`);
    assert.deepStrictEqual(report.assemblyRoots, payload.assemblyRoots, `${label}: assembly roots`);
    assert.deepStrictEqual(report.map, payload.map, `${label}: map summary`);
    assert.deepStrictEqual(report.existingBands, payload.existingBands, `${label}: existing bands`);
    assert.strictEqual(report.ignoredAssemblyRootEdges, payload.ignoredAssemblyRootEdges, `${label}: ignored edges`);
}

{
    // Cross-check 1: assembly root + hidden cycle + explicit/disables variants.
    const root = writeRoot(ASSEMBLY_MAP);
    assertSameFacts(suggest(root), runScript(root), 'assembly auto');
    assertSameFacts(suggest(root, { noAssemblyRoot: true }), runScript(root, ['--no-assembly-root']), 'assembly disabled');
    assertSameFacts(suggest(root, { assemblyRoot: 'mod-base' }), runScript(root, ['--assembly-root', 'mod-base']), 'assembly forced');

    // Cross-check 2: 8-rank chain — auto guardrail, merge and split overrides.
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const edges = [];
    for (let index = 0; index < ids.length - 1; index += 1) edges.push([ids[index], ids[index + 1]]);
    const chain = writeRoot(moduleDoc(ids, edges));
    assertSameFacts(suggest(chain), runScript(chain), 'chain auto');
    assertSameFacts(suggest(chain, { bands: 3 }), runScript(chain, ['--bands', '3']), 'chain --bands 3');
    assertSameFacts(suggest(chain, { bands: 12 }), runScript(chain, ['--bands', '12']), 'chain --bands 12');

    // Cross-check 3: ambiguous root + cycle folding on one graph.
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
    const ambiguous = writeRoot(symbolDoc(specs, [
        ['x1', 'p1'], ['x1', 'q1'], ['x1', 'r1'], ['t1', 'x2'],
        ['y1', 's1'], ['y1', 'u1'], ['v1', 'y2'],
    ]));
    assertSameFacts(suggest(ambiguous), runScript(ambiguous), 'ambiguous root');

    const cycle = writeRoot(moduleDoc(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'a'], ['d', 'a']]));
    assertSameFacts(suggest(cycle), runScript(cycle), 'scc folding');
    console.log('ok - core and scripts/canvas-bands-suggest.cjs agree on rank, bands, warnings and sccs for the same fixtures');
}

// ---- 21. cross-check: the human text and the written draft are byte-identical -----
{
    const root = writeRoot(ASSEMBLY_MAP);
    const text = spawnSync(process.execPath, [SCRIPT, '--root', root], { cwd: REPO, encoding: 'utf8' });
    assert.strictEqual(text.status, 0, `${text.stdout}${text.stderr}`);
    assert.strictEqual(`${formatBandsSuggest(suggest(root))}\n`, text.stdout, 'formatBandsSuggest reproduces the script text');

    const fromScript = path.join(TMP, 'script-draft.yaml');
    const fromCore = path.join(TMP, 'core-draft.yaml');
    const scripted = spawnSync(process.execPath, [SCRIPT, '--root', root, '--json', '--write-suggestion', fromScript], { cwd: REPO, encoding: 'utf8' });
    assert.strictEqual(scripted.status, 0, `${scripted.stdout}${scripted.stderr}`);
    suggest(root, { writeSuggestion: fromCore });
    assert.strictEqual(fs.readFileSync(fromCore, 'utf8'), fs.readFileSync(fromScript, 'utf8'), 'the written draft is byte-identical');
    console.log('ok - the formatted text and the written draft are byte-identical to the script output');
}

// ---- 22. cross-check: this repository's own graph (read-only) --------------------
{
    const before = snapshotTree(path.join(REPO, '.cfiwv'));
    const report = suggest(REPO);
    assertSameFacts(report, runScript(REPO), 'repository graph');
    assert.ok(report.bands.length >= 1);
    assert.deepStrictEqual(snapshotTree(path.join(REPO, '.cfiwv')), before, '.cfiwv stays untouched');
    console.log('ok - core agrees with the script on this repository graph and writes nothing');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('all bands-suggest-core checks passed');
