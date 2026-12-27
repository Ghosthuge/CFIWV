// test/core/explain-workflow.test.js
// docs/explain/workflow.json is a committed claim about how the attach flow runs.
// If the canvas graph changes, this test fails: the document cannot rot silently.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { loadCanvasDoc } = require('../../src/core/groups.ts');
const { buildCanvasModel } = require('../../src/core/canvasModel.ts');
const { verifyExplain } = require('../../src/core/explain.ts');

const claimed = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'explain', 'workflow.json'), 'utf8'));
const canvas = loadCanvasDoc(ROOT);
const model = buildCanvasModel({
    groups: canvas.groups,
    nodes: canvas.nodes,
    edges: canvas.edges,
    symbols: canvas.symbols,
    layout: {},
    level: 0,
    parentGroupId: undefined,
});

const issues = verifyExplain(model, claimed, {
    fileExists: (file) => fs.existsSync(path.join(ROOT, file)),
});
assert.deepStrictEqual(issues, [], 'docs/explain/workflow.json no longer matches the canvas graph');
assert.ok(Array.isArray(claimed.steps) && claimed.steps.length > 0);
console.log(`ok - docs/explain/workflow.json verifies (${claimed.steps.length} steps)`);
