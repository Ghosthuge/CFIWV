const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  buildPdfIndexFromPages,
  documentContext,
  documentNodesForQuery,
  documentPreviewHtml,
  writeDocumentIndex,
  readDocumentIndex,
} = require('../../src/core/documentGraph.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-document-'));
try {
  const index = buildPdfIndexFromPages('/tmp/riemann.pdf', [
    '1 Introduction\n\nDefinition 1.1 A zeta function.\n\nTheorem 1.2 Main result.',
    '2 Proof\n\nProof 1.2. By Lemma 1.3, the result follows.\n\nLemma 1.3 A supporting fact.',
  ], { root: '/tmp' });
  assert.strictEqual(index.schema, 'cfiwv-document/1');
  assert.strictEqual(index.source.pages, 2);
  assert.ok(index.nodes.some((node) => node.kind === 'section' && node.title.startsWith('1 Introduction')));
  assert.ok(index.nodes.some((node) => node.kind === 'theorem'));
  assert.ok(index.nodes.some((node) => node.kind === 'lemma'));
  assert.ok(index.edges.some((edge) => edge.kind === 'uses'));
  const theorem = index.nodes.find((node) => node.kind === 'theorem');
  assert.strictEqual(documentNodesForQuery(index, 'Theorem 1.2')[0].id, theorem.id);
  const context = documentContext(index, theorem.id);
  assert.strictEqual(context.schema, 'cfiwv-document-context/1');
  const html = documentPreviewHtml(index, '/tmp/riemann.pdf');
  assert.ok(html.includes('#page=1'));
  assert.ok(html.includes('candidate'));
  const file = writeDocumentIndex(tmp, index);
  assert.ok(file.includes('.cfiwv'));
  assert.strictEqual(readDocumentIndex(file).source.id, index.source.id);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('OK document graph');
