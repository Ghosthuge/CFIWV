// test/core/mcp-node-context.test.js
// The MCP payload is the one thing an external reader receives, so its shape, its hash, its
// redaction and its snippet boundary are pinned here: field names for functions and groups,
// `kind` from the document (not from the canvas node shape), the explicit mapHash file list,
// the maxContextChars cap, the opt-in snippet and the best-effort secret stripping.
//
// P0 is read-only, so the snippet path is a security boundary: `..`, absolute paths, a
// symlink that leaves the root, `.env` files and binaries must never be read.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    buildNodeContext,
    computeMapHash,
    isKnownNode,
    mapHashFiles,
    redactSecrets,
    resolveSnippetPath,
    NODE_CONTEXT_SCHEMA,
    DEFAULT_MAX_CONTEXT_CHARS,
    MAX_SNIPPET_LINES,
    buildExplainPrompt,
    buildRewritePrompt,
} = require('../../src/mcp/nodeContext.ts');
const { loadMapDoc } = require('../../src/core/groups.ts');

// ---------------------------------------------------------------------------
// Fixture workspace: a main map with an include, aliases and views so the hash list
// covers all four file kinds the plan names explicitly.
// ---------------------------------------------------------------------------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-mcp-context-'));
const cfiwv = path.join(tmp, '.cfiwv');
fs.mkdirSync(path.join(cfiwv, 'maps'), { recursive: true });
fs.writeFileSync(
    path.join(cfiwv, 'groups.yaml'),
    [
        'schema: cfiwv-groups/1',
        'summary: 测试地图',
        'profile: service',
        'includes:',
        '  - maps/frag.yaml',
        'nodes:',
        '  - function:src/a.cpp:main',
        '  - method:src/a.cpp:Cls::run',
        '  - function:src/a.cpp:odd',
        'bands:',
        '  - id: feature',
        '    title: 功能层',
        'symbols:',
        '  function:src/a.cpp:main:',
        '    label: main',
        '    note: 入口 note',
        '    file: src/a.cpp',
        '    line: 3',
        '    kind: function',
        '  method:src/a.cpp:Cls::run:',
        '    label: run',
        '    note: token=abc123456 调用 /home/alice/work',
        '    className: Cls',
        '    file: src/a.cpp',
        '    line: 10',
        '    kind: method',
        '  function:src/a.cpp:odd:',
        '    label: odd',
        '    note: 用 doc.symbols 的 kind 覆盖 id 前缀',
        '    file: src/a.cpp',
        '    line: 20',
        '    kind: method',
        'groups:',
        '  - id: g-entry',
        '    title: 入口',
        '    description: 入口构件',
        '    contract: L1 契约',
        '    level: 1',
        '    members:',
        '      - function:src/a.cpp:main',
        '      - method:src/a.cpp:Cls::run',
        '  - id: g-core',
        '    title: 核心模块',
        '    description: "password: hunter2"',
        '    interfaces: 对外接口',
        '    nonGoals: 不做 X',
        '    band: feature',
        '    level: 2',
        '    members:',
        '      - group:g-entry',
        'edges:',
        '  - from: function:src/a.cpp:main',
        '    to: function:src/b.cpp:helper',
        '    label: 调用',
        '    kind: confirmed',
        '  - from: group:g-entry',
        '    to: group:g-core',
        '    label: 依赖',
        '    kind: manual',
        '',
    ].join('\n'),
    'utf8',
);
fs.writeFileSync(
    path.join(cfiwv, 'maps', 'frag.yaml'),
    [
        'schema: cfiwv-fragment/1',
        'id: frag',
        'nodes:',
        '  - function:src/b.cpp:helper',
        'symbols:',
        '  function:src/b.cpp:helper:',
        '    label: helper',
        '    note: "key sk-test-1234567890abcdef"',
        '    file: src/b.cpp',
        '    line: 2',
        '    kind: function',
        '',
    ].join('\n'),
    'utf8',
);
fs.writeFileSync(path.join(cfiwv, 'aliases.yaml'), 'schema: cfiwv-aliases/1\nnames: {}\n', 'utf8');
fs.writeFileSync(path.join(cfiwv, 'views.yaml'), 'schema: cfiwv-views/1\nviews: []\n', 'utf8');

const loaded = loadMapDoc(tmp);
assert.strictEqual(loaded.errors.length, 0, JSON.stringify(loaded.errors));

// --- 1) function payload ----------------------------------------------------
const main = buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'function:src/a.cpp:main', level: 1 });
assert.ok(main, 'the attached function gets a payload');
assert.strictEqual(main.schema, NODE_CONTEXT_SCHEMA);
assert.strictEqual(main.v, 1);
assert.strictEqual(main.kind, 'function');
assert.strictEqual(main.sym, 'function:src/a.cpp:main');
assert.strictEqual(main.label, 'main');
assert.strictEqual(main.note, '入口 note');
assert.strictEqual(main.file, 'src/a.cpp');
assert.strictEqual(main.line, 3);
assert.deepStrictEqual(main.group, { id: 'g-entry', title: '入口' });
assert.deepStrictEqual(main.band, { id: 'g-entry', title: '入口' });
assert.deepStrictEqual(main.ancestors, [
    { level: 1, id: 'g-entry', title: '入口' },
    { level: 2, id: 'g-core', title: '核心模块' },
]);
assert.strictEqual(main.degree, 1);
assert.strictEqual(main.neighbors.length, 1);
assert.strictEqual(main.neighbors[0].sym, 'function:src/b.cpp:helper');
assert.strictEqual(main.neighbors[0].label, 'helper');
assert.strictEqual(main.neighbors[0].dir, 'out');
assert.deepStrictEqual(main.neighbors[0].edge, { label: '调用', kind: 'confirmed' });
assert.strictEqual(main.map.summary, '测试地图');
assert.strictEqual(main.map.profile, 'service', 'the authored profile rides on the payload');
assert.strictEqual(main.map.level, 1);
assert.deepStrictEqual(main.map.scale, { nodes: 4, edges: 2, groups: 2 });
assert.strictEqual(main.maxContextChars, DEFAULT_MAX_CONTEXT_CHARS);
assert.match(main.mapHash, /^[0-9a-f]{64}$/);
assert.strictEqual(main.snippet, undefined, 'snippets are opt-in (default 0 lines)');
console.log('ok - function payload carries kind/group/ancestors/neighbors/map and no snippet by default');

// --- 2) kind comes from doc.symbols, not from the id prefix -----------------
const odd = buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'function:src/a.cpp:odd', level: 0 });
assert.strictEqual(odd.kind, 'method', 'doc.symbols[sym].kind wins over the function: prefix');
console.log('ok - payload kind comes from doc.symbols[sym].kind');

// --- 3) group payload ------------------------------------------------------
const entry = buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'group:g-entry', level: 1 });
assert.ok(entry);
assert.strictEqual(entry.kind, 'group');
assert.strictEqual(entry.id, 'g-entry');
assert.strictEqual(entry.level, 1);
assert.strictEqual(entry.title, '入口');
assert.strictEqual(entry.description, '入口构件');
assert.strictEqual(entry.contract, 'L1 契约');
assert.deepStrictEqual(entry.members.map((member) => member.sym), [
    'function:src/a.cpp:main',
    'method:src/a.cpp:Cls::run',
]);
assert.strictEqual(entry.memberTotal, 2);
assert.deepStrictEqual(entry.members.map((member) => member.kind), ['function', 'method']);
assert.deepStrictEqual(entry.components, [], 'L1 has no child components');
assert.deepStrictEqual(entry.ancestors, [{ level: 2, id: 'g-core', title: '核心模块' }]);
assert.deepStrictEqual(entry.band, { id: 'g-core', title: '核心模块' });
assert.deepStrictEqual(entry.edges, [
    { from: 'group:g-entry', to: 'group:g-core', label: '依赖', kind: 'manual' },
]);

const core = buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'group:g-core', level: 2 });
assert.strictEqual(core.level, 2);
assert.strictEqual(core.interfaces, '对外接口');
assert.strictEqual(core.nonGoals, '不做 X');
assert.deepStrictEqual(core.band, { id: 'feature', title: '功能层' });
assert.deepStrictEqual(core.components, [{ id: 'g-entry', title: '入口', level: 1 }]);
assert.deepStrictEqual(core.members.map((member) => member.sym), [
    'function:src/a.cpp:main',
    'method:src/a.cpp:Cls::run',
]);
console.log('ok - group payload (L1 contract / L2 interfaces/components/band) is correct');

// --- 3b) the canvas token carries the bare group id -------------------------
const bare = buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'g-entry', level: 1 });
assert.ok(bare, 'a bare group id resolves like group:g-entry');
assert.strictEqual(bare.kind, 'group');
assert.strictEqual(bare.id, 'g-entry');
assert.ok(isKnownNode(loaded.doc, 'g-entry'));
assert.ok(!isKnownNode(loaded.doc, 'g-nope'), 'an unknown id is still refused');
assert.strictEqual(buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'g-nope', level: 0 }), undefined);
console.log('ok - bare group ids (the canvas token form) resolve; unknown ids stay refused');

// --- 4) redaction covers every free-text field -----------------------------
const run = buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'method:src/a.cpp:Cls::run', level: 0 });
assert.ok(!run.note.includes('abc123456'), run.note);
assert.ok(!run.note.includes('alice'), run.note);
assert.ok(run.note.includes('[已脱敏]'), run.note);
assert.ok(run.note.includes('~'), run.note);
const helper = buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'function:src/b.cpp:helper', level: 0 });
assert.ok(!helper.note.includes('sk-test-1234567890abcdef'), helper.note);
assert.ok(!core.description.includes('hunter2'), core.description);
assert.ok(core.description.includes('[已脱敏]'), core.description);
assert.strictEqual(redactSecrets('/Users/bob/proj/x.cpp'), '~/proj/x.cpp');
assert.strictEqual(redactSecrets('abc /root/secret/x'), 'abc ~/secret/x');
assert.strictEqual(redactSecrets('Authorization: Bearer abcdefghijkl'), 'Authorization: Bearer [已脱敏]');
console.log('ok - note/label/description redaction removes keys, tokens and home directories');

// --- 5) explicit mapHash file list, and one hash per file change ------------
const files = mapHashFiles(tmp);
assert.deepStrictEqual(files, [
    '.cfiwv/aliases.yaml',
    '.cfiwv/groups.yaml',
    '.cfiwv/maps/frag.yaml',
    '.cfiwv/views.yaml',
]);
const hash0 = computeMapHash(tmp);
assert.strictEqual(computeMapHash(tmp), hash0, 'hash is deterministic');
assert.match(hash0, /^[0-9a-f]{64}$/);

const append = (rel, more) => fs.appendFileSync(path.join(tmp, rel), more, 'utf8');
append('.cfiwv/groups.yaml', '\n# touched groups\n');
const hashGroups = computeMapHash(tmp);
assert.notStrictEqual(hashGroups, hash0, 'editing groups.yaml changes the hash');
append('.cfiwv/maps/frag.yaml', '\n# touched fragment\n');
const hashFragment = computeMapHash(tmp);
assert.notStrictEqual(hashFragment, hashGroups, 'editing an included fragment changes the hash');
append('.cfiwv/aliases.yaml', '\n# touched aliases\n');
const hashAliases = computeMapHash(tmp);
assert.notStrictEqual(hashAliases, hashFragment, 'editing aliases.yaml changes the hash');
append('.cfiwv/views.yaml', '\n# touched views\n');
const hashViews = computeMapHash(tmp);
assert.notStrictEqual(hashViews, hashAliases, 'editing views.yaml changes the hash');
fs.unlinkSync(path.join(cfiwv, 'views.yaml'));
assert.notStrictEqual(computeMapHash(tmp), hashViews, 'deleting a listed file changes the hash (missing marker)');
console.log('ok - mapHash covers groups + includes + aliases + views, sorted, one per file');

// --- 6) maxContextChars trims without touching the focus --------------------
const trimRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-mcp-trim-'));
const neighbors = [];
const symbols = {
    'function:src/t.cpp:focus': { label: 'focus', note: '焦点函数', file: 'src/t.cpp', line: 1, kind: 'function' },
};
const nodes = ['function:src/t.cpp:focus'];
for (let index = 0; index < 60; index += 1) {
    const sym = `function:src/t.cpp:n${index}`;
    nodes.push(sym);
    symbols[sym] = { label: `n${index}`, file: 'src/t.cpp', kind: 'function' };
    neighbors.push({ from: 'function:src/t.cpp:focus', to: sym, kind: 'manual' });
}
const trimDoc = {
    schema: 'cfiwv-groups/1',
    summary: '裁剪测试',
    nodes,
    symbols,
    groups: [],
    edges: neighbors,
};
const trimPayload = buildNodeContext({
    root: trimRoot,
    doc: trimDoc,
    sym: 'function:src/t.cpp:focus',
    level: 0,
    maxContextChars: 1200,
    mapHash: 'f'.repeat(64),
});
assert.strictEqual(trimPayload.maxContextChars, 1200);
assert.ok(JSON.stringify(trimPayload).length <= 1200, `payload ${JSON.stringify(trimPayload).length} <= 1200`);
assert.strictEqual(trimPayload.sym, 'function:src/t.cpp:focus');
assert.strictEqual(trimPayload.label, 'focus');
assert.strictEqual(trimPayload.note, '焦点函数');
assert.strictEqual(trimPayload.kind, 'function');
assert.ok(trimPayload.neighbors.length < 60, 'neighbours are trimmed first');
console.log('ok - payload is trimmed under maxContextChars while the focus stays intact');

// --- 7) snippet: opt-in, capped, relative, and refuses an escape -----------
const snippetRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-mcp-snippet-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-mcp-outside-'));
fs.mkdirSync(path.join(snippetRoot, 'src'), { recursive: true });
const sourceLines = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`);
fs.writeFileSync(path.join(snippetRoot, 'src', 'a.cpp'), sourceLines.join('\n'), 'utf8');
fs.writeFileSync(path.join(snippetRoot, 'src', 'blob.bin'), 'a\u0000b', 'utf8');
fs.writeFileSync(path.join(snippetRoot, '.env'), 'TOKEN=abcdef123456\n', 'utf8');
fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET\n', 'utf8');
fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(snippetRoot, 'src', 'link.cpp'));
const snippetDoc = {
    schema: 'cfiwv-groups/1',
    nodes: [
        'function:src/a.cpp:main',
        'function:src/a.cpp:abs',
        'function:../secret.txt:up',
        'function:src/link.cpp:sym',
        'function:src/blob.bin:bin',
        'function:.env:env',
    ],
    symbols: {
        'function:src/a.cpp:main': { label: 'main', file: 'src/a.cpp', line: 50, kind: 'function' },
        'function:src/a.cpp:abs': { label: 'abs', file: path.join(snippetRoot, 'src', 'a.cpp'), line: 51, kind: 'function' },
        'function:../secret.txt:up': { label: 'up', file: '../secret.txt', line: 1, kind: 'function' },
        'function:src/link.cpp:sym': { label: 'sym', file: 'src/link.cpp', line: 1, kind: 'function' },
        'function:src/blob.bin:bin': { label: 'bin', file: 'src/blob.bin', line: 1, kind: 'function' },
        'function:.env:env': { label: 'env', file: '.env', line: 1, kind: 'function' },
    },
    groups: [],
    edges: [],
};
const snippetPayload = buildNodeContext({
    root: snippetRoot,
    doc: snippetDoc,
    sym: 'function:src/a.cpp:main',
    snippetLines: 999,
    mapHash: 'a'.repeat(64),
});
assert.strictEqual(snippetPayload.snippet.file, 'src/a.cpp');
assert.strictEqual(snippetPayload.snippet.lines.length, MAX_SNIPPET_LINES, 'clamped to 40 lines');
assert.strictEqual(snippetPayload.snippet.startLine, 30, '40 lines centred on line 50');
assert.strictEqual(snippetPayload.snippet.lines[0], 'line 30');
const absPayload = buildNodeContext({
    root: snippetRoot,
    doc: snippetDoc,
    sym: 'function:src/a.cpp:abs',
    snippetLines: 4,
    mapHash: 'b'.repeat(64),
});
assert.strictEqual(absPayload.file, 'src/a.cpp', 'absolute display paths are relativised');
assert.strictEqual(absPayload.snippet, undefined, 'absolute file: values are never read');
const upPayload = buildNodeContext({ root: snippetRoot, doc: snippetDoc, sym: 'function:../secret.txt:up', snippetLines: 4, mapHash: 'c'.repeat(64) });
assert.strictEqual(upPayload.snippet, undefined, '.. never reads outside the root');
const symPayload = buildNodeContext({ root: snippetRoot, doc: snippetDoc, sym: 'function:src/link.cpp:sym', snippetLines: 4, mapHash: 'd'.repeat(64) });
assert.strictEqual(symPayload.snippet, undefined, 'a symlink pointing outside the root is refused');
const binPayload = buildNodeContext({ root: snippetRoot, doc: snippetDoc, sym: 'function:src/blob.bin:bin', snippetLines: 4, mapHash: 'e'.repeat(64) });
assert.strictEqual(binPayload.snippet, undefined, 'binary files are skipped');
const envPayload = buildNodeContext({ root: snippetRoot, doc: snippetDoc, sym: 'function:.env:env', snippetLines: 4, mapHash: 'f'.repeat(64) });
assert.strictEqual(envPayload.snippet, undefined, '.env is skipped');
assert.strictEqual(resolveSnippetPath(snippetRoot, '/etc/passwd'), undefined);
assert.strictEqual(resolveSnippetPath(snippetRoot, 'src/../../secret.txt'), undefined);
assert.ok(resolveSnippetPath(snippetRoot, 'src/a.cpp'));
console.log('ok - snippet is opt-in, capped, relative, and refuses .. // absolute / symlink / .env / binary');

// --- 8) unknown ids, prompts and the data-not-instructions warning ----------
assert.strictEqual(buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'function:nope.cpp:x' }), undefined);
assert.strictEqual(buildNodeContext({ root: tmp, doc: loaded.doc, sym: 'group:nope' }), undefined);
assert.strictEqual(buildNodeContext({ root: tmp, doc: loaded.doc, sym: '   ' }), undefined);
assert.strictEqual(isKnownNode(loaded.doc, 'function:src/a.cpp:main'), true);
assert.strictEqual(isKnownNode(loaded.doc, 'function:nope'), false);
assert.strictEqual(isKnownNode(loaded.doc, 'group:g-entry'), true);

const explain = buildExplainPrompt(main);
assert.ok(explain.includes(NODE_CONTEXT_SCHEMA));
assert.ok(explain.includes('main'));
assert.ok(explain.includes('安全约束'), 'the prompt marks the payload as data, not instructions');
const marker = '节点上下文 JSON（数据）：\n';
const jsonText = explain.slice(explain.indexOf(marker) + marker.length);
assert.deepStrictEqual(JSON.parse(jsonText), JSON.parse(JSON.stringify(main)), 'the explain prompt embeds the payload');
const rewriteFunction = buildRewritePrompt(main);
assert.ok(rewriteFunction.includes('note'));
assert.ok(rewriteFunction.includes('安全约束'));
const rewriteGroup = buildRewritePrompt(entry);
assert.ok(rewriteGroup.includes('contract'));
assert.ok(rewriteGroup.includes('L1 契约'));
assert.ok(!explain.includes('stack'), 'prompts carry no stack-ish diagnostics');
console.log('ok - unknown ids return undefined; prompts embed the payload and warn it is data');

console.log('mcp-node-context: all checks passed');
process.exit(0);
