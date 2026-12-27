const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { loadMapDoc, replaceCanvasDoc, addNode, updateAnnotation, moveNodeToGroup } = require('../../src/core/groups.ts');
const {
    acceptProposal,
    workbenchModel,
    inspectWalk,
    knowledgeIssues,
    moduleStub,
    revisionOf,
} = require('../../src/core/workbench.ts');
const { buildCanvasModel } = require('../../src/core/canvasModel.ts');
const { designIssues } = require('../../src/core/designRules.ts');
const { removeNode, deleteGroupInMap } = require('../../src/core/groups.ts');
const { validateAgainstSchema } = require('../../src/core/schemaCheck.ts');
const { GROUPS_FILE_SCHEMA } = require('../../src/core/schemas.ts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-work-'));
const read = () => loadMapDoc(root).doc;
const rev = () => revisionOf(read());
const apply = (...ops) => acceptProposal(root, rev(), ops);
const layer = (level) => buildCanvasModel({ ...read(), level, layout: {} });
const moduleDraft = (id) => ({
    op: 'module',
    id,
    title: id,
    description: '调度',
    interfaces: 'get()',
    nonGoals: '硬件访问',
});
const link = (a, b) => ({ op: 'link', from: 'group:' + a, to: 'group:' + b, label: '读取', rationale: '获取数据' });
try {
    const empty = read();
    apply(
        moduleDraft('a'),
        moduleDraft('b'),
        { op: 'goal', id: 'R-1', module: 'a', text: '可读取', acceptance: '命中缓存' },
        { op: 'component', module: 'a', id: 'read', title: '读取', contract: 'key -> value' },
        { op: 'component', module: 'b', id: 'save', title: '保存', contract: 'value -> id' },
        link('a', 'b'),
        link('read', 'save'),
    );
    assert.strictEqual(read().mode, 'design');
    assert.strictEqual(read().requirements[0].acceptance, '命中缓存');
    const generated = rev();
    apply({ op: 'module', title: '自动模块', description: '自动职责', interfaces: 'run()', nonGoals: '无' });
    assert.ok(read().groups.some((group) => group.title === '自动模块' && /^mod-/.test(group.id)));
    assert.notStrictEqual(rev(), generated);
    assert.deepStrictEqual(read().groups[0].satisfies, ['R-1']);
    assert.strictEqual(layer(1).edges[0].rationale, '获取数据');
    assert.strictEqual(layer(2).edges.length, 1);
    assert.strictEqual(layer(2).edges[0].supportingCount, 1);
    assert.strictEqual(layer(2).edges[0].id, 'edge:group:a->group:b');
    const before = rev();
    assert.throws(() => apply(moduleDraft('c'), link('a', 'bad')), /端点/);
    assert.strictEqual(rev(), before);
    apply(
        { op: 'concept', id: 'user', title: '用户态', refs: [], x: 10, y: 20 },
        { op: 'link', from: 'concept:user', to: 'group:a', label: '发起请求', rationale: '读取缓存' },
    );
    assert.throws(() => acceptProposal(root, before, [moduleDraft('c')]), /变化/);
    assert.strictEqual(workbenchModel(read()).links.length, 1);
    assert.throws(
        () => apply({ op: 'reviseConcept', id: 'user', title: '用户态', refs: ['group:missing'], x: 0, y: 0 }),
        /映射/,
    );
    const file = 'src/cache.ts';
    const draft = moduleStub(root, 'a', file, rev());
    assert(draft.includes('key -> value'));
    assert(!fs.existsSync(path.join(root, file)));
    assert.throws(() => moduleStub(root, 'a', '../src/file.ts', rev()));
    moduleStub(root, 'a', file, rev(), draft);
    assert.throws(() => moduleStub(root, 'a', file, rev(), draft), /已存在/);
    const sym = 'function:' + file + ':read';
    addNode(root, sym);
    updateAnnotation(root, sym, { file, line: 1, label: 'read' });
    moveNodeToGroup(root, sym, 'read');
    assert(designIssues(read()).some((i) => i.code === 'DESIGN-HAS-EVIDENCE'));
    apply({ op: 'status', id: 'read', status: 'impl' });
    assert(!designIssues(read()).some((i) => i.code === 'DESIGN-HAS-EVIDENCE'));
    apply({
        op: 'path',
        id: 'hit',
        sym,
        title: '命中',
        condition: 'key 存在',
        steps: [{ title: '检查', line: 1, end: 2, state: '返回' }],
    });
    const info = inspectWalk(root, read(), 'hit');
    const saved = { schema: read().schema, knowledge: read().knowledge };
    assert.deepStrictEqual(validateAgainstSchema(saved, GROUPS_FILE_SCHEMA), []);
    saved.knowledge.paths[0].steps[0].line = 0;
    assert(validateAgainstSchema(saved, GROUPS_FILE_SCHEMA).some(issue => issue.path.endsWith('.line')));
    assert.throws(() => removeNode(root, sym), /命中/);
    assert.match(deleteGroupInMap(root, read().groups, 'a').reason, /发起请求/);
    assert(info.steps[0].code.includes(file));
    apply({ op: 'review', id: 'hit', revision: info.revision });
    assert(workbenchModel(read()).paths[0].reviewed);
    fs.appendFileSync(path.join(root, file), '\n// change');
    assert(inspectWalk(root, read(), 'hit').stale);
    assert(knowledgeIssues(read(), root).warnings.length);
    assert.throws(() => apply({ op: 'review', id: 'hit', revision: info.revision }), /已变化/);
    assert.throws(
        () =>
            apply({
                op: 'path',
                sym,
                title: 'x',
                id: 'bad',
                condition: 'y',
                steps: [{ title: 'z', state: 'x', line: 999 }],
            }),
        /越界/,
    );
    const latest = read();
    replaceCanvasDoc(root, empty);
    assert(!read().knowledge && !read().requirements && !read().mode && !read().groups.length);
    replaceCanvasDoc(root, latest);
    assert.strictEqual(read().knowledge.paths[0].id, 'hit');
    console.log('OK workbench: round trip, explicit edges, stub, review, drift, undo');
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
