const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cf-knowledge-'));
const { loadMapDoc, addNode, replaceCanvasDoc } = require('../../src/core/groups.ts');
const { acceptProposal, revisionOf, workbenchModel } = require('../../src/core/workbench.ts');
const { validateMapFiles } = require('../../src/core/schemaCheck.ts');
const read = () => loadMapDoc(root).doc;
const apply = (...changes) => acceptProposal(root, revisionOf(read()), changes);
const card = (id, refs = []) => ({ op: 'concept', id, title: id, refs, x: 10, y: 10 });
const exact = '9007199254740993123456789.00001';
try {
    const empty = read();
    apply({ ...card('base'), kind: 'quantity', expression: exact, domain: '数学', unit: '米', source: '例题 1' },
        { ...card('a', ['concept:base']), kind: 'formula', conditions: 'x > 0', reasoning: '第一步\n第二步' },
        card('b', ['concept:base']), card('c', ['concept:a', 'concept:b']));
    const { referenceReport } = require('../../src/core/knowledgeGraph.ts');
    const model = () => workbenchModel(read());
    const base = model().concepts[0];
    assert.strictEqual(base.expression, exact);
    assert.strictEqual(base.kind, 'quantity');
    assert.deepStrictEqual(validateMapFiles(root), []);
    const report = referenceReport(model(), 'concept:base');
    assert.deepStrictEqual(report.direct, ['concept:a', 'concept:b']);
    assert.deepStrictEqual(report.indirect, [{ ref:'concept:c', via:'concept:a', depth:2 }]);
    assert.throws(() => referenceReport(model(), 'concept:missing'), /找不到/);
    const before = revisionOf(read());
    assert.throws(() => apply({ op:'removeConcept', id:'base' }), /base/);
    assert.throws(() => apply(card('self', ['concept:self'])), /自身/);
    assert.throws(() => apply(card('dup', ['concept:a','concept:a'])), /重复/);
    assert.throws(() => apply({ ...card('bad'), expression: 1234 }), /文本/);
    assert.strictEqual(revisionOf(read()), before);
    apply({ ...base, op:'reviseConcept', refs:['concept:c'] });
    assert.deepStrictEqual(referenceReport(model(),'concept:base').indirect, report.indirect);
    const sym = 'function:sum.py:total';
    addNode(root, sym);
    apply(card('one',[sym]), card('two',[sym]));
    assert.deepStrictEqual(referenceReport(model(),sym).direct, ['concept:one','concept:two']);
    assert.strictEqual(read().nodes.length, 1);
    replaceCanvasDoc(root, empty);
    assert.strictEqual(read().knowledge, undefined);
    apply(...require('../../examples/knowledge.json'));
    require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../../scripts/build-cli.js')]);
    const cli = (...args) => require('child_process').execFileSync(process.execPath,
        [path.resolve(__dirname, '../../out/cli/cfiwv.js'), 'map', ...args, '--root', root], { encoding:'utf8' });
    const query = JSON.parse(cli('refs', '--ref', 'concept:weighted', '--json'));
    assert.deepStrictEqual(query.direct, ['concept:grade','concept:price']);
    assert.strictEqual(JSON.parse(cli('export','--format','json')).knowledge.concepts.length, 3);
    cli('schema');
    cli('doctor');
    cli('check','--strict');
    console.log('OK knowledge: exact text, shared references, cycles, deletion, undo');
} finally {
    fs.rmSync(root, { recursive:true, force:true });
}
