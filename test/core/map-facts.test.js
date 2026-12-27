// test/core/map-facts.test.js
// `map facts`: canonical counts/module pairs from the merged map + --check of a report block.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    buildMapFacts,
    checkMapFactsFile,
    renderMapFactsMarkdown,
    writeMapFactsFile,
    FACTS_START,
    FACTS_END,
} = require('../../src/core/mapFacts.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-map-facts-'));
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
const map = `schema: cfiwv-groups/1
summary: facts fixture
nodes:
  - fn:a
  - fn:b
  - fn:c
  - fn:d
symbols:
  fn:a: { label: a, note: "a; ok", file: a.c, line: 1 }
  fn:b: { label: b, note: "b; ok", file: a.c, line: 2 }
  fn:c: { label: c, note: "c; ok", file: c.c, line: 1 }
  fn:d: { label: d, note: "d; ok", file: d.c, line: 1 }
groups:
  - id: g-a1
    title: A1
    level: 1
    members: [fn:a, fn:b]
    description: first block
  - id: g-a2
    title: A2
    level: 1
    members: [fn:c]
    description: second block
  - id: g-b1
    title: B1
    level: 1
    members: [fn:d]
    description: third block
  - id: mod-a
    title: Module A
    level: 2
    layer: feature
    members: [group:g-a1, group:g-a2]
    description: module a
  - id: mod-b
    title: Module B
    level: 2
    layer: support
    members: [group:g-b1]
    description: module b
edges:
  - { from: fn:a, to: fn:b, label: same-l1, kind: manual }
  - { from: fn:a, to: fn:c, label: cross-l1, kind: manual }
  - { from: fn:a, to: fn:d, label: cross-module, kind: manual }
`;
fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), map, 'utf8');

const outcome = buildMapFacts(tmp);
assert.strictEqual(outcome.ok, true, outcome.ok ? '' : outcome.reason);
const facts = outcome.facts;
assert.strictEqual(facts.nodes, 4);
assert.strictEqual(facts.edges, 3);
assert.strictEqual(facts.l1, 3);
assert.strictEqual(facts.l2, 2);
assert.deepStrictEqual(facts.modules.map((m) => [m.id, m.band, m.l1, m.l0]), [
    ['mod-a', 'feature', 2, 3],
    ['mod-b', 'support', 1, 1],
]);
assert.deepStrictEqual(facts.bands, [
    { id: 'feature', title: '功能层', modules: 1 },
    { id: 'support', title: '支撑层', modules: 1 },
]);
assert.deepStrictEqual(facts.crossPairs, [{ from: 'mod-a', to: 'mod-b', count: 1 }]);
assert.strictEqual(facts.crossTotal, 1);
assert.strictEqual(facts.internalTotal, 2);
assert.strictEqual(facts.sameL1, 1);
assert.strictEqual(facts.crossL1, 1);
assert.strictEqual(facts.unowned, 0);

// Canonical block is deterministic and contains the counts a report quotes.
const md = renderMapFactsMarkdown(facts);
assert.ok(md.startsWith(FACTS_START));
assert.ok(md.endsWith(FACTS_END));
assert.ok(md.includes('nodes 4 · edges 3 · symbols 4 · L1 3 · L2 2'), md);
assert.ok(md.includes('mod-a→mod-b 1'), md);
assert.ok(md.includes('同 L1 1 · 同 L2 跨 L1 1'), md);

// --check: matching block in surrounding prose passes; stale or missing blocks fail.
const report = path.join(tmp, 'report.md');
writeMapFactsFile(report, facts);
fs.appendFileSync(report, '\nprose after the block\n', 'utf8');
assert.deepStrictEqual(checkMapFactsFile(report, facts), { ok: true });

const stale = path.join(tmp, 'stale.md');
fs.writeFileSync(stale, md.replace('nodes 4', 'nodes 5'), 'utf8');
const staleResult = checkMapFactsFile(stale, facts);
assert.strictEqual(staleResult.ok, false);
assert.ok(/不一致/.test(staleResult.reason || ''), staleResult.reason);

const missing = path.join(tmp, 'missing.md');
fs.writeFileSync(missing, '# no facts block here\n', 'utf8');
assert.strictEqual(checkMapFactsFile(missing, facts).ok, false);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('OK map-facts: counts, modules, cross/internal split, --check match/stale/missing');
