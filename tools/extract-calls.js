#!/usr/bin/env node
// Deterministic TS/JS call-graph extractor using the TypeScript compiler API.
// Follows the code-analysis-framework idea: extract facts (IR) first, render later.
// Output: JSON { schema, nodes[], edges[], unknowns[], evidence[], stats }
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(process.argv[2] || process.cwd());
const OUT = process.argv[3] || path.join(ROOT, '.cfiwv', 'static', 'callgraph.json');
const tsLib = [
    process.env.TS_LIB,
    path.join(ROOT, 'node_modules/typescript/lib/typescript.js'),
    '/root/.vscode-server/bin/a5b500951314efd502d07465bd138dfbd714a960/extensions/node_modules/typescript/lib/typescript.js',
].filter(Boolean).find((f) => fs.existsSync(f));
if (!tsLib) {
    console.error('no TypeScript compiler API found');
    process.exit(1);
}
const ts = require(tsLib);
console.error('using TS', ts.version, 'from', tsLib);

const configFile = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT);
// tsconfig includes src/** only; the headless CLI lives in cli/ and must be analysed too.
const extraRoots = [];
for (const dir of ['cli']) {
    try {
        for (const f of fs.readdirSync(path.join(ROOT, dir))) {
            if (f.endsWith('.ts')) extraRoots.push(path.join(ROOT, dir, f));
        }
    } catch { /* no cli dir */ }
}
const rootNames = [...new Set([...parsed.fileNames, ...extraRoots])];
const program = ts.createProgram({
    rootNames,
    options: { ...parsed.options, noEmit: true },
});
const checker = program.getTypeChecker();

const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');
const isProjectFile = (f) => !f.includes('node_modules') && !f.endsWith('.d.ts') && f.startsWith(ROOT);

function classNameOf(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isClassDeclaration(cur) && cur.name) return cur.name.text;
    if (ts.isClassExpression(cur) && cur.name) return cur.name.text;
    cur = cur.parent;
  }
  return undefined;
}

/** Which function/method (if any) this node defines. */
function definedBy(node) {
  if (ts.isFunctionDeclaration(node)) return { name: node.name ? node.name.text : '(anonymous)', cls: classNameOf(node) };
  if (ts.isMethodDeclaration(node)) return { name: node.name.getText(), cls: classNameOf(node) };
  if (ts.isConstructorDeclaration(node)) return { name: 'constructor', cls: classNameOf(node) };
  if (ts.isGetAccessor(node) || ts.isSetAccessor(node)) return { name: node.name.getText(), cls: classNameOf(node) };
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const p = node.parent;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return { name: p.name.text, cls: classNameOf(node) };
    if (ts.isPropertyAssignment(p)) return { name: p.name.getText(), cls: classNameOf(node) };
  }
  return undefined;
}

/** Nearest enclosing function-like node, i.e. the caller. */
function callerOf(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isFunctionLike(cur)) {
      const d = definedBy(cur);
      if (d) return { node: cur, ...d };
    }
    cur = cur.parent;
  }
  return undefined;
}

const nameOf = (file, def) => (def.cls ? `${def.cls}::${def.name}` : def.name);
const idOf = (file, def) => `${def.cls ? 'method' : 'function'}:${rel(file)}:${nameOf(file, def)}`;

const nodes = new Map();
const edges = [];
const unknowns = [];
const evidence = [];
let calls = 0;

function collectFunctions(file) {
  const sf = program.getSourceFile(file);
  if (!sf) return;
  const visit = (node) => {
    if (ts.isFunctionLike(node)) {
      const def = definedBy(node);
      if (def) {
        const id = idOf(file, def);
        if (!nodes.has(id)) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
          nodes.set(id, {
            id,
            kind: def.cls ? 'method' : 'function',
            name: def.name,
            qname: nameOf(file, def),
            className: def.cls,
            file: rel(file),
            line: line + 1,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

const files = program.getSourceFiles().filter((sf) => isProjectFile(sf.fileName));
for (const sf of files) collectFunctions(sf.fileName);

for (const sf of files) {
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      calls += 1;
      const caller = callerOf(node);
      if (!caller) return;
      const callerDef = { name: caller.name, cls: caller.cls };
      const callerId = idOf(sf.fileName, callerDef);
      let sym = checker.getSymbolAtLocation(node.expression);
      if (!sym && ts.isPropertyAccessExpression(node.expression)) sym = checker.getSymbolAtLocation(node.expression.name);
      // Imported names are alias symbols: resolve to the real declaration in the project.
      if (sym && (sym.flags & ts.SymbolFlags.Alias)) {
        try { sym = checker.getAliasedSymbol(sym); } catch { /* keep the alias */ }
      }
      let targets = [];
      if (sym) {
        for (const d of sym.getDeclarations() || []) {
          const owner = ts.isFunctionLike(d) ? definedBy(d) : undefined;
          const declFile = d.getSourceFile();
          if (!owner) continue;
          targets.push({ def: owner, file: declFile.fileName, external: !isProjectFile(declFile.fileName) });
        }
      }
      if (targets.length === 0) {
        // Fallback: the resolved signature points at the declaration even when the
        // expression itself has no useful symbol (e.g. imported arrows).
        const sig = checker.getResolvedSignature(node);
        const decl = sig && sig.getDeclaration ? sig.getDeclaration() : undefined;
        if (decl && ts.isFunctionLike(decl)) {
          const owner = definedBy(decl);
          if (owner) targets.push({ def: owner, file: decl.getSourceFile().fileName, external: !isProjectFile(decl.getSourceFile().fileName) });
        }
      }
      if (targets.length === 0) {
        unknowns.push({ reason: 'unresolved-call', caller: callerId, at: `${rel(sf.fileName)}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, text: node.expression.getText().slice(0, 60) });
        return;
      }
      for (const t of targets) {
        if (t.external) continue; // keep the graph inside the project
        const targetId = idOf(t.file, t.def);
        if (targetId === callerId) continue;
        edges.push({
          from: callerId,
          to: targetId,
          kind: 'call',
          confidence: 'high',
          evidence: { tool: 'tsc-api', file: rel(sf.fileName), line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1 },
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

// dedupe edges (same from/to)
const seen = new Set();
const unique = [];
for (const e of edges) {
  const key = `${e.from} -> ${e.to}`;
  if (seen.has(key)) continue;
  seen.add(key);
  unique.push(e);
}

evidence.push({ step: 'extract', command: 'node extract-calls.js (TypeScript compiler API)', files: files.length, calls, edges: unique.length, unknowns: unknowns.length });

const head = (() => {
  try {
    return require('child_process').execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
})();
const out = {
  schema: 'cfiwv-callgraph/1',
  root: ROOT,
  head,
  nodes: [...nodes.values()].filter((n) => unique.some((e) => e.from === n.id || e.to === n.id)),
  edges: unique,
  unknowns: unknowns.slice(0, 200),
  evidence,
  stats: { files: files.length, nodes: nodes.size, edges: unique.length, calls, unresolved: unknowns.length },
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out.stats));
