// Checks src/core/project.ts (W/I/F/C projection layers) and src/core/export.ts
// (dot / mermaid / json / sequenceDiagram exports):
//   node test/run.js test/core/project.test.js
//
// Fixture: 3 modules (app, config, runtime), 6 functions + 1 class, 2 cross-module
// call edges (one high, one needs-review), plus intra-module calls and a class
// `contains` edge that must never be drawn by F.
const assert = require('assert');
const { projectIR } = require('../../src/core/project.ts');
const { toDot, toMermaid, toJson, toSequenceMermaid } = require('../../src/core/export.ts');

// ---------------------------------------------------------------------------
// fixture
// ---------------------------------------------------------------------------
const MAIN = 'function:src/main.cpp:main';
const PARSE_ARGS = 'function:src/main.cpp:parse_args';
const LOAD_CONFIG = 'function:src/config.cpp:load_config';
const VALIDATE_CONFIG = 'function:src/config.cpp:validate_config';
const RUN = 'function:src/runtime.cpp:run';
const DISPATCH = 'function:src/runtime.cpp:dispatch';
const IMPL = 'class:src/runtime.cpp:RuntimeImpl';

const fn = (id, name, module, file, line) => ({
  id,
  kind: 'function',
  name,
  qname: name,
  module,
  file,
  line,
  signature: `${name}()`,
});

const nodes = [
  fn(MAIN, 'main', 'app', 'src/main.cpp', 10),
  fn(PARSE_ARGS, 'parse_args', 'app', 'src/main.cpp', 30),
  fn(LOAD_CONFIG, 'load_config', 'config', 'src/config.cpp', 12),
  fn(VALIDATE_CONFIG, 'validate_config', 'config', 'src/config.cpp', 40),
  fn(RUN, 'run', 'runtime', 'src/runtime.cpp', 8),
  fn(DISPATCH, 'dispatch', 'runtime', 'src/runtime.cpp', 22),
  {
    id: IMPL,
    kind: 'class',
    name: 'RuntimeImpl',
    qname: 'RuntimeImpl',
    module: 'runtime',
    file: 'src/runtime.cpp',
    line: 5,
    endLine: 60,
  },
];

const call = (from, to, extra) => ({
  from,
  to,
  kind: 'call',
  evidence: 'fixture',
  confidence: 'high',
  ...extra,
});

const edges = [
  call(MAIN, PARSE_ARGS),
  call(MAIN, LOAD_CONFIG, { n: 3 }),
  call(LOAD_CONFIG, VALIDATE_CONFIG),
  call(RUN, DISPATCH),
  call(DISPATCH, LOAD_CONFIG, {
    confidence: 'needs-review',
    confidence_why: 'cross-TU heuristic: macro/declaration split',
    sites: ['src/runtime.cpp:26'],
  }),
  {
    from: IMPL,
    to: RUN,
    kind: 'contains',
    evidence: 'fixture',
    confidence: 'high',
  },
];

const ir = {
  schema: 'cfiwv-map/1',
  subject: { what: 'fixture', root: '/repo' },
  nodes,
  edges,
  unknowns: [],
  evidence: [],
  stats: { files: 3, nodes: 7, edges: 6, calls: 5, uncertain: 1, errors: 0 },
  generatedAt: '2026-01-01T00:00:00.000Z',
};

const withoutModules = {
  ...ir,
  nodes: ir.nodes.map((node) => {
    const copy = { ...node };
    delete copy.module;
    return copy;
  }),
};

const allOneModule = {
  ...ir,
  nodes: ir.nodes.map((node) => ({ ...node, module: 'app' })),
};

const withModuleNode = {
  ...ir,
  nodes: [
    ...ir.nodes,
    {
      id: 'module:app',
      kind: 'module',
      name: 'Application',
      responsibility: 'CLI entry point',
    },
  ],
};

const ids = (projection) => projection.nodes.map((node) => node.id);
const symbolIds = (projection) =>
  projection.nodes.filter((node) => node.kind !== 'module').map((node) => node.id);
const moduleIds = (projection) =>
  projection.nodes.filter((node) => node.kind === 'module').map((node) => node.id);

// ---------------------------------------------------------------------------
// W - module map: boxes only, no arrows
// ---------------------------------------------------------------------------
const w = projectIR(ir, { layer: 'W' });

assert.strictEqual(w.type, 'projection');
assert.strictEqual(w.layer, 'W');
assert.strictEqual(w.edges.length, 0, 'W must not draw arrows');
assert.strictEqual(w.nodes.length, 3);
assert(w.nodes.every((node) => node.kind === 'module'), 'W nodes are module boxes');
assert(w.nodes.every((node) => node.parent === undefined), 'W modules have no parent');
// most symbol-rich module first, then id
assert.deepStrictEqual(ids(w), ['runtime', 'app', 'config']);
assert.strictEqual(w.nodes.find((node) => node.id === 'app').label, 'app');

assert.strictEqual(w.modules.length, 3);
const appBox = w.modules.find((box) => box.id === 'app');
const runtimeBox = w.modules.find((box) => box.id === 'runtime');
assert.deepStrictEqual(
  { files: appBox.files, symbols: appBox.symbols, classes: appBox.classes },
  { files: 1, symbols: 2, classes: 0 },
);
assert.deepStrictEqual(
  { files: runtimeBox.files, symbols: runtimeBox.symbols, classes: runtimeBox.classes },
  { files: 1, symbols: 3, classes: 1 },
);

assert.strictEqual(w.meta.schema, 'cfiwv-projection/1');
assert.strictEqual(w.meta.layer, 'W');
assert.strictEqual(w.meta.totalNodes, 3);
assert.strictEqual(w.meta.drawnNodes, 3);
assert.strictEqual(w.meta.totalEdges, 0);
assert.strictEqual(w.meta.drawnEdges, 0);
assert.strictEqual(w.meta.truncated, false);
assert.strictEqual(w.meta.uncertainShare, 0);
assert.strictEqual(w.refusedReason, undefined);
assert.ok(!Number.isNaN(Date.parse(w.meta.generatedAt)), 'generatedAt is a timestamp');

// dropped comes from the (undeclared) stats.dropped field, default {0,0,0}
assert.deepStrictEqual(w.meta.dropped, { generic: 0, external: 0, thirdParty: 0 });
const withDropped = projectIR(
  { ...ir, stats: { ...ir.stats, dropped: { generic: 4, external: 2, thirdParty: 1 } } },
  { layer: 'W' },
);
assert.deepStrictEqual(withDropped.meta.dropped, { generic: 4, external: 2, thirdParty: 1 });

// maxModules budget: truncate but never hide the look of the layer
const wBudget = projectIR(ir, { layer: 'W', budgets: { maxModules: 2 } });
assert.strictEqual(wBudget.nodes.length, 2);
assert.strictEqual(wBudget.meta.truncated, true);
assert.strictEqual(wBudget.meta.totalNodes, 3);
assert.strictEqual(wBudget.meta.drawnNodes, 2);

// a module node on top of symbol.module still works and contributes title/responsibility
const wTitled = projectIR(withModuleNode, { layer: 'W' });
assert.strictEqual(wTitled.nodes.find((node) => node.id === 'app').label, 'Application');
assert.strictEqual(
  wTitled.modules.find((box) => box.id === 'app').responsibility,
  'CLI entry point',
);

// no module attribution anywhere: refusal, not an exception
const wRefused = projectIR(withoutModules, { layer: 'W' });
assert.deepStrictEqual(ids(wRefused), []);
assert.deepStrictEqual(wRefused.edges, []);
assert.strictEqual(wRefused.meta.noModuleMap, true);
assert.strictEqual(typeof wRefused.refusedReason, 'string');
assert(wRefused.refusedReason.length > 0);
assert(wRefused.refusedReason.includes('W-NO-MODULE-MAP'));

// ---------------------------------------------------------------------------
// I - module interfaces: aggregated cross-module call edges
// ---------------------------------------------------------------------------
const i = projectIR(ir, { layer: 'I' });

assert.strictEqual(i.layer, 'I');
assert.deepStrictEqual(ids(i), ['app', 'config', 'runtime'], 'I nodes are involved modules');
assert(i.nodes.every((node) => node.kind === 'module'));
assert.strictEqual(i.edges.length, 2, 'only cross-module calls become I arrows');
assert(i.edges.every((edge) => edge.kind === 'aggregate'));
assert.strictEqual(i.modules.length, 3);

const appToConfig = i.edges.find((edge) => edge.from === 'app' && edge.to === 'config');
assert.strictEqual(appToConfig.label, '3 calls');
assert.strictEqual(appToConfig.n, 3);
assert.strictEqual(appToConfig.confidence, 'high');
assert.strictEqual(appToConfig.uncertainShare, 0);
assert.strictEqual(appToConfig.dashed, undefined);
assert.strictEqual(appToConfig.id, 'agg:app->config');

const runtimeToConfig = i.edges.find((edge) => edge.from === 'runtime' && edge.to === 'config');
assert.strictEqual(runtimeToConfig.label, '1 calls');
assert.strictEqual(runtimeToConfig.confidence, 'needs-review');
assert.strictEqual(runtimeToConfig.dashed, true);
assert(runtimeToConfig.confidence_why.includes('cross-TU'));
assert.strictEqual(runtimeToConfig.uncertainShare, 1);

assert.strictEqual(i.meta.totalNodes, 3);
assert.strictEqual(i.meta.drawnNodes, 3);
assert.strictEqual(i.meta.totalEdges, 2);
assert.strictEqual(i.meta.drawnEdges, 2);
assert.strictEqual(i.meta.truncated, false);
assert.strictEqual(i.meta.uncertainShare, 0.5, '1 of 2 aggregate edges needs review');
assert.deepStrictEqual(i.meta.dropped, { generic: 0, external: 0, thirdParty: 0 });

// only intra-module calls: refusal
const iRefused = projectIR(allOneModule, { layer: 'I' });
assert.deepStrictEqual(ids(iRefused), []);
assert.deepStrictEqual(iRefused.edges, []);
assert.strictEqual(iRefused.meta.noCrossModule, true);
assert(iRefused.refusedReason.includes('I-NO-CROSSMOD'));

// ---------------------------------------------------------------------------
// F - focus neighbourhood: undirected BFS, module boxes as compound parents
// ---------------------------------------------------------------------------
const f = projectIR(ir, { layer: 'F', focus: 'main' });

assert.strictEqual(f.layer, 'F');
assert.strictEqual(f.focus, MAIN, 'focus resolves name -> canonical symbol id');
assert.strictEqual(f.meta.radius, 2, 'default radius is 2');
assert.deepStrictEqual(moduleIds(f).sort(), ['app', 'config', 'runtime']);
assert.deepStrictEqual(
  symbolIds(f).sort(),
  [MAIN, PARSE_ARGS, LOAD_CONFIG, VALIDATE_CONFIG, DISPATCH].sort(),
  'BFS radius 2 reaches both config functions and dispatch, but not run (3 hops)',
);
assert.strictEqual(f.nodes.find((node) => node.id === MAIN).focus, true);
assert(f.nodes.find((node) => node.id === MAIN).parent === 'app');
assert(f.nodes.find((node) => node.id === DISPATCH).parent === 'runtime');

assert(f.edges.every((edge) => edge.kind === 'call'), 'F draws call edges only');
assert.strictEqual(f.edges.length, 4);
const reviewEdge = f.edges.find(
  (edge) => edge.from === DISPATCH && edge.to === LOAD_CONFIG,
);
assert.strictEqual(reviewEdge.confidence, 'needs-review');
assert.strictEqual(reviewEdge.dashed, true);
assert(reviewEdge.confidence_why.includes('cross-TU'));
assert(!f.edges.some((edge) => edge.kind === 'aggregate' || edge.kind === 'contains'));

assert.strictEqual(f.meta.totalNodes, 5);
assert.strictEqual(f.meta.drawnNodes, 5);
assert.strictEqual(f.meta.totalEdges, 4);
assert.strictEqual(f.meta.drawnEdges, 4);
assert.strictEqual(f.meta.truncated, false);
assert.strictEqual(f.meta.uncertainShare, 0.25);
assert.strictEqual(f.modules.length, 3);
assert.strictEqual(f.meta.dropped.generic, 0);

// explicit radius
const f1 = projectIR(ir, { layer: 'F', focus: 'main', radius: 1 });
assert.strictEqual(f1.meta.radius, 1);
assert.deepStrictEqual(symbolIds(f1).sort(), [MAIN, PARSE_ARGS, LOAD_CONFIG].sort());
assert.strictEqual(f1.edges.length, 2);
assert.deepStrictEqual(moduleIds(f1).sort(), ['app', 'config']);

// focus by canonical id / qname
assert.deepStrictEqual(
  symbolIds(projectIR(ir, { layer: 'F', focus: VALIDATE_CONFIG })).sort(),
  [MAIN, LOAD_CONFIG, VALIDATE_CONFIG, DISPATCH].sort(),
);
assert.strictEqual(
  projectIR(ir, { layer: 'F', focus: 'validate_config' }).focus,
  VALIDATE_CONFIG,
);

// maxNodes budget: cut by BFS distance, mark truncated
const fBudget = projectIR(ir, { layer: 'F', focus: 'main', budgets: { maxNodes: 2 } });
assert.strictEqual(fBudget.meta.drawnNodes, 2);
assert.strictEqual(fBudget.meta.truncated, true);
assert.strictEqual(fBudget.meta.totalNodes, 5);
assert.strictEqual(symbolIds(fBudget).length, 2);
assert.strictEqual(symbolIds(fBudget).includes(MAIN), true, 'focus always survives the budget');

// refusal: no focus at all
const fNoFocus = projectIR(ir, { layer: 'F' });
assert.strictEqual(fNoFocus.meta.noFocusCalls, true);
assert(fNoFocus.refusedReason.includes('F-NO-FOCUS-CALLS'));
assert.strictEqual(fNoFocus.focus, undefined);

// refusal: unknown focus
const fUnknown = projectIR(ir, { layer: 'F', focus: 'does_not_exist' });
assert.strictEqual(fUnknown.meta.noFocusCalls, true);
assert(fUnknown.refusedReason.includes('does_not_exist'));

// refusal: focus exists but carries no call edge (class only has a contains edge)
const fNoCalls = projectIR(ir, { layer: 'F', focus: 'RuntimeImpl' });
assert.strictEqual(fNoCalls.meta.noFocusCalls, true);
assert.deepStrictEqual(fNoCalls.edges, []);
assert(fNoCalls.refusedReason.includes('RuntimeImpl'));

// ---------------------------------------------------------------------------
// C - symbol card neighbourhood: focus +-1 hop, no module compound parents
// ---------------------------------------------------------------------------
const c = projectIR(ir, { layer: 'C', focus: 'main' });

assert.strictEqual(c.layer, 'C');
assert.strictEqual(c.focus, MAIN);
assert.strictEqual(c.meta.radius, 1);
assert.deepStrictEqual(symbolIds(c).sort(), [MAIN, PARSE_ARGS, LOAD_CONFIG].sort());
assert(c.nodes.every((node) => node.kind !== 'module'), 'C has no module boxes');
assert(c.nodes.every((node) => node.parent === undefined), 'C has no compound parents');
assert.deepStrictEqual(c.modules, []);
assert.strictEqual(c.edges.length, 2);
assert.strictEqual(c.meta.drawnEdges, 2);
assert.strictEqual(c.meta.truncated, false);

const cNoFocus = projectIR(ir, { layer: 'C' });
assert.strictEqual(cNoFocus.meta.noFocusCalls, true);
assert(typeof cNoFocus.refusedReason === 'string');

// ---------------------------------------------------------------------------
// trail overlay: path/hopIndex, hops outside the projection are ignored
// ---------------------------------------------------------------------------
const trail = {
  schema: 'cfiwv-trail/1',
  name: 'main entry',
  root: 'main',
  status: 'ok',
  start: MAIN,
  hops: [
    { i: 1, sym: 'main', why: 'entry point' },
    { i: 2, sym: 'function:src/config.cpp:load_config', why: 'load config' },
    { i: 3, sym: RUN, why: 'outside radius-2 projection' },
    { i: 4, sym: 'function:nowhere:nope', why: 'not in the IR at all' },
  ],
};

const fTrail = projectIR(ir, { layer: 'F', focus: 'main', trail });
assert.deepStrictEqual(fTrail.path, [MAIN, LOAD_CONFIG]);
assert.deepStrictEqual(fTrail.hopIndex, { [MAIN]: 1, [LOAD_CONFIG]: 2 });
assert.strictEqual(fTrail.nodes.find((node) => node.id === MAIN).hop, 1);
assert.strictEqual(fTrail.nodes.find((node) => node.id === LOAD_CONFIG).hop, 2);
assert.strictEqual(fTrail.nodes.find((node) => node.id === PARSE_ARGS).hop, undefined);

// a project without trail keeps path/hopIndex absent
assert.strictEqual(f.path, undefined);
assert.strictEqual(f.hopIndex, undefined);

// ---------------------------------------------------------------------------
// exports: DOT
// ---------------------------------------------------------------------------
const wDot = toDot(w);
assert(wDot.startsWith('digraph W {'));
assert(!wDot.includes('->'), 'W dot has no arrows');
assert(!wDot.includes('subgraph'));
assert(wDot.includes('label="app\\n1 files · 2 symbols"'));
assert(wDot.endsWith('}\n'));

const iDot = toDot(i);
assert(iDot.startsWith('digraph I {'));
assert(iDot.includes('"app" -> "config"'));
assert(iDot.includes('label="3 calls"'));
assert(iDot.includes('style=dashed'), 'needs-review aggregate is dashed');

const fDot = toDot(f);
assert(fDot.startsWith('digraph F {'));
assert(fDot.includes('subgraph cluster_app'));
assert(fDot.includes('subgraph cluster_config'));
assert(fDot.includes('subgraph cluster_runtime'));
assert(fDot.includes('style=dashed'), 'F module boxes are dashed');
assert(fDot.includes('bgcolor="transparent"'));
assert(fDot.includes('"function:src/main.cpp:main"'));
assert(fDot.includes('tooltip="cross-TU'), 'needs-review reason lives in the tooltip');
assert(
    !fDot.includes('label="needs-review'),
    'long name-matching reasoning must not be drawn as an edge label',
);
assert(fDot.includes('label="main\\nsrc/main.cpp:10"'));
assert(fDot.includes('cluster_app {'));
assert(fDot.includes('style=dashed'));

const cDot = toDot(c);
assert(cDot.startsWith('digraph C {'));
assert(!cDot.includes('subgraph'), 'C has no clusters');

// options: title, direction, clickable URL
const fDotOpts = toDot(f, {
  title: 'Focus: main',
  rankdir: 'TB',
  url: (node) => (node.file ? `vscode://file/repo/${node.file}:${node.line}` : undefined),
});
assert(fDotOpts.includes('rankdir=TB'));
assert(fDotOpts.includes('label="Focus: main"'));
assert(fDotOpts.includes('URL="vscode://file/repo/src/main.cpp:10"'));

// escaping: quotes, newlines, angle brackets
const weirdProjection = {
  type: 'projection',
  layer: 'F',
  modules: [],
  nodes: [{ id: 'f<1>"x"', kind: 'function', label: 'a"b<c>\nd' }],
  edges: [
    {
      id: 'e1',
      from: 'f<1>"x"',
      to: 'f<1>"x"',
      kind: 'call',
      confidence: 'needs-review',
      confidence_why: 'why "q" <x>',
      dashed: true,
    },
  ],
  meta: {
    schema: 'cfiwv-projection/1',
    layer: 'F',
    totalNodes: 1,
    drawnNodes: 1,
    totalEdges: 1,
    drawnEdges: 1,
    truncated: false,
    dropped: { generic: 0, external: 0, thirdParty: 0 },
    uncertainShare: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
  },
};
const weirdDot = toDot(weirdProjection);
assert(weirdDot.includes('\\"'), 'dot escapes double quotes');
assert(weirdDot.includes('\\n'), 'dot escapes newlines');
assert(weirdDot.includes('\\<'), 'dot escapes <');
assert(weirdDot.includes('\\>'), 'dot escapes >');

// refused projections still export a valid, explanatory graph
const refusedDot = toDot(wRefused);
assert(refusedDot.startsWith('digraph W {'));
assert(refusedDot.includes('// projection refused:'));
assert(refusedDot.endsWith('}\n'));

// ---------------------------------------------------------------------------
// exports: Mermaid flowchart
// ---------------------------------------------------------------------------
const fMermaid = toMermaid(f);
assert(fMermaid.startsWith('flowchart TB'));
assert(fMermaid.includes('-.->'), 'needs-review edges are dashed in mermaid');
assert(fMermaid.includes('needs-review'));
assert(fMermaid.includes('["main')); // focus-first ordering puts main first

const wMermaid = toMermaid(w);
assert(wMermaid.startsWith('flowchart TB'));
assert(!wMermaid.includes('-->'));

const manyNodes = {
  type: 'projection',
  layer: 'W',
  modules: [],
  nodes: Array.from({ length: 20 }, (_, index) => ({
    id: `m${index}`,
    kind: 'module',
    label: `M${index}`,
  })),
  edges: [],
  meta: {
    schema: 'cfiwv-projection/1',
    layer: 'W',
    totalNodes: 20,
    drawnNodes: 20,
    totalEdges: 0,
    drawnEdges: 0,
    truncated: false,
    dropped: { generic: 0, external: 0, thirdParty: 0 },
    uncertainShare: 0,
    generatedAt: '2026-01-01T00:00:00.000Z',
  },
};
const truncatedMermaid = toMermaid(manyNodes);
assert(truncatedMermaid.includes('truncated: 15 of 20 nodes'));
assert.strictEqual(
  truncatedMermaid.split('\n').filter((line) => /^ {2}n\d+\["/.test(line)).length,
  15,
);

// mermaid escaping
const weirdMermaid = toMermaid(weirdProjection);
assert(weirdMermaid.includes('#quot;'));
assert(weirdMermaid.includes('#lt;'));
assert(weirdMermaid.includes('<br/>'));

// ---------------------------------------------------------------------------
// exports: JSON
// ---------------------------------------------------------------------------
const json = toJson(f);
assert(json.endsWith('\n'));
assert.strictEqual(JSON.parse(json).meta.schema, 'cfiwv-projection/1');
assert.strictEqual(JSON.parse(json).layer, 'F');
assert.strictEqual(JSON.parse(json).nodes.length, f.nodes.length);

// ---------------------------------------------------------------------------
// exports: sequenceDiagram (trail; observed order is not call order)
// ---------------------------------------------------------------------------
const seq = toSequenceMermaid(
  [
    { sym: MAIN, note: 'entry point', why: 'start here' },
    {
      sym: LOAD_CONFIG,
      why: 'config is loaded lazily',
      via: { from: MAIN, kind: 'call' },
    },
    {
      sym: DISPATCH,
      why: 'jumped here while reading the trail',
      via: { from: LOAD_CONFIG, kind: 'sequence' },
    },
  ],
  { [MAIN]: 'main' },
);

assert(seq.startsWith('sequenceDiagram'));
assert(seq.includes('autonumber'));
assert(seq.includes('participant p0 as main'));
assert(seq.includes('participant p1 as load_config'));
assert(seq.includes('participant p2 as dispatch'));
assert(seq.includes('观察顺序 ≠ 运行时序'));
assert(seq.includes('Note over p0: entry point - start here'));
assert(seq.includes('p0->>p1: config is loaded lazily'));
assert(seq.includes('p1-->>p2:'), 'sequence hop is dashed, not a call');
assert(seq.includes('hop 3 is a sequence hop'));

// empty trail still yields a valid diagram
const emptySeq = toSequenceMermaid([]);
assert(emptySeq.startsWith('sequenceDiagram'));
assert(emptySeq.includes('empty trail'));

// ---------------------------------------------------------------------------
// summary
// ---------------------------------------------------------------------------
console.log('project: ok (W/I/F/C + dot/mermaid/json/sequence exports)');
