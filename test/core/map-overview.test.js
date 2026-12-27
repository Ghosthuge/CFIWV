// test/core/map-overview.test.js
// `map overview`: zero-dependency architecture overview (bands -> L2 modules -> L1 + edge counts).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildMapOverview, renderMapOverviewMermaid } = require('../../src/core/mapOverview.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-map-overview-'));
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), `schema: cfiwv-groups/1
summary: overview fixture
nodes: [fn:a, fn:b, fn:c, fn:d]
symbols:
  fn:a: { label: a, note: "a; ok", file: a.c, line: 1 }
  fn:b: { label: b, note: "b; ok", file: a.c, line: 2 }
  fn:c: { label: c, note: "c; ok", file: c.c, line: 1 }
  fn:d: { label: d, note: "d; ok", file: d.c, line: 1 }
groups:
  - { id: g-a1, title: A1, level: 1, members: [fn:a, fn:b], description: first }
  - { id: g-a2, title: A2, level: 1, members: [fn:c], description: second }
  - { id: g-b1, title: B1, level: 1, members: [fn:d], description: third }
  - { id: mod-a, title: "Module A", level: 2, layer: feature, members: [group:g-a1, group:g-a2], description: module a }
  - { id: mod-b, title: "Module B", level: 2, layer: support, members: [group:g-b1], description: module b }
edges:
  - { from: fn:a, to: fn:b, label: same-l1, kind: manual }
  - { from: fn:a, to: fn:c, label: cross-l1, kind: manual }
  - { from: fn:a, to: fn:d, label: cross-module, kind: manual }
`, 'utf8');

const outcome = buildMapOverview(tmp);
assert.strictEqual(outcome.ok, true, outcome.ok ? '' : outcome.reason);
const o = outcome.overview;
assert.strictEqual(o.l2, 2);
assert.strictEqual(o.l1, 3);
assert.deepStrictEqual(o.bands.map((b) => [b.id, b.title, b.modules.map((m) => m.id)]), [
    ['feature', '功能层', ['mod-a']],
    ['support', '支撑层', ['mod-b']],
]);
assert.deepStrictEqual(o.bands[0].modules[0].components, ['A1', 'A2']);
assert.deepStrictEqual(o.edges, [{ from: 'mod-a', to: 'mod-b', count: 1 }]);

const mmd = renderMapOverviewMermaid(o);
assert.ok(mmd.startsWith('flowchart TB'), mmd);
assert.ok(mmd.includes('subgraph band_feature["功能层 · feature"]'), mmd);
assert.ok(mmd.includes('subgraph band_support["支撑层 · support"]'), mmd);
assert.ok(mmd.includes('m_mod_a["Module A<br/>L1 ×2 · L0 ×3<br/>• A1<br/>• A2"]'), mmd);
assert.ok(mmd.includes('m_mod_a -->|"1 条 L0 边"| m_mod_b'), mmd);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('OK map-overview: bands/modules/components/edge counts + mermaid');
