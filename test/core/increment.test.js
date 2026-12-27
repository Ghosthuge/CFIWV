const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadMapDoc, addNode, replaceCanvasDoc } = require('../../src/core/groups.ts');
const { acceptProposal, workbenchModel, revisionOf } = require('../../src/core/workbench.ts');
const { selectionRequest, proposalScope, checkStep, isStepReplyId, stepReplyPath } = require('../../src/core/increment.ts');
const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cf-step-'));
const read = () => loadMapDoc(root).doc;
const model = () => workbenchModel(read());
const submit = (scope, ...actions) => acceptProposal(root, revisionOf(read()), actions, scope);
const scope = (intent, anchor = '') => ({ intent, anchor });
const card = (id, refs = []) => ({ op: 'concept', id, title: id, refs, x: 10, y: 20 });
const moduleOf = (id) => ({ op: 'module', id, title: id, description: '负责读取', nonGoals: '写入', interfaces: 'get()' });
const goal = { op: 'goal', id: 'read', module: 'cache', text: '读取缓存', acceptance: '命中时读取一次' };
const component = { op: 'component', id: 'read-cache', module: 'cache', title: '读', contract: 'key -> value' };
const relation = (from, to) => ({ op: 'link', from, to, label: '读取', rationale: '仅访问本地' });
try {
    // Only one objective. No change (including the first item) if a later operation spills over.
    const initial = read();
    assert.throws(() => submit(scope('module'), moduleOf('cache'), moduleOf('disk')), /范围/);
    assert.strictEqual(fs.existsSync(path.join(root, '.cfiwv/groups.yaml')), false);
    submit(scope('module'), moduleOf('cache'), goal);
    const part = scope('component', 'group:cache');
    const before = model();
    const replyFile = stepReplyPath('round-1');
    assert.strictEqual(replyFile, '.cfiwv/local/proposals/round-1.json');
    assert(isStepReplyId('round-1') && !isStepReplyId('../escape') && !isStepReplyId(''));
    assert.throws(() => stepReplyPath('../escape'), /请求号/);
    const {prompt,guide} = selectionRequest(before, part, '未命中时怎么办？', 'round-1');
    assert(prompt.includes('未命中时怎么办') && prompt.includes('group:cache') && !prompt.includes('JSON'));
    assert(guide.startsWith('# CFIWV 单步补图'));
    assert(guide.includes(replyFile) && guide.includes('component 提供') && !guide.includes('path 必填'));
    assert(guide.includes('只创建或覆盖这一个文件') && guide.includes('不要改动其他文件'));
    assert(selectionRequest(before, {anchor:''}, '', 'test').prompt.endsWith('我的需求：'));
    assert.throws(() => selectionRequest(before, part, 'x', '../escape'), /请求号/);
    assert.strictEqual(proposalScope(before,{anchor:part.anchor},[component]).intent, 'component');
    const generated = { op: 'component', title: '自动构件', contract: 'input -> output' };
    const generatedItems = [generated];
    proposalScope(before, { anchor: part.anchor }, generatedItems);
    assert.match(generatedItems[0].id, /^component-/);
    assert.strictEqual(generatedItems[0].module, 'cache');
    assert.throws(() => proposalScope(before,part,[goal]),/范围/);
    assert.throws(() => proposalScope(before,{anchor:part.anchor},[moduleOf('other')]),/范围/);
    submit(scope('module'), moduleOf('disk'));
    assert.throws(() => acceptProposal(root, before.revision, [component], part), /变化/);
    assert.throws(() => submit(part, { ...component, module: 'disk' }), /当前模块/);
    submit(part, component);
    assert.deepStrictEqual(read().groups.find((g) => g.id === 'cache').members, ['group:read-cache']);
    assert.deepStrictEqual(read().groups.find((g) => g.id === 'disk').members, []);
    assert.throws(() => submit(scope('link', 'group:cache'), relation('group:disk', 'group:read-cache')), /当前对象/);
    submit(scope('link', 'group:cache'), relation('group:cache', 'group:disk'));
    assert.strictEqual(read().edges.length, 1);
    const edge = { intent:'concept', anchor:'group:cache', to:'group:disk' };
    const pair = card('miss', [edge.anchor, edge.to]);
    assert(selectionRequest(model(),edge,'解释关系','one').prompt.includes('group:cache) → disk (group:disk'));
    submit(edge, card('miss', [edge.anchor]));
    assert.deepStrictEqual(model().concepts[0].refs, [edge.anchor, edge.to]);
    assert.throws(() => submit({...edge, anchor:edge.to, to:edge.anchor}, pair), /方向/);
    assert.strictEqual(model().concepts.length, 1);
    assert.strictEqual(read().edges.length, 1);
    const framework = model().framework;
    assert.deepStrictEqual(framework.crossPairs, [{from:'cache',to:'disk',count:1}]);
    assert.deepStrictEqual(framework.modules[0].components, ['读']);

    const sym = 'function:a.ts:get';
    addNode(root, sym);
    fs.writeFileSync(path.join(root, 'a.ts'), 'function get() { return 1; }');
    const branch = {
        op: 'path',
        id: 'hit',
        sym,
        title: '命中',
        condition: '已缓存',
        steps: [{ title: '命中', state: '返回', line: 1 }],
    };
    assert.throws(() => submit(scope('path', sym), branch, { ...branch, id: 'miss' }), /范围/);
    assert.throws(() => submit(scope('path', sym), { ...branch, sym: 'other' }), /当前函数/);
    submit(scope('path', sym), branch);
    assert.strictEqual(model().paths.length, 1);

    replaceCanvasDoc(root, initial);
    submit(scope('concept'), card('total'));
    const basis = scope('basis', 'concept:total');
    const ref = { op: 'reference', from: basis.anchor, to: 'concept:weight' };
    assert.throws(() => submit(basis, card('unrelated'), ref), /依据/);
    assert.throws(() => submit(basis, card('weight', ['concept:total']), ref), /依据/);
    assert.throws(() => submit(basis, { op: 'removeConcept', id: 'total' }), /依据/);
    const autoCard = [card('other')];
    proposalScope(model(), scope('concept', basis.anchor), autoCard);
    assert.deepStrictEqual(autoCard[0].refs, [basis.anchor]);
    assert.strictEqual(model().concepts.length, 1);
    assert.deepStrictEqual(proposalScope(model(), {anchor:basis.anchor}, [card('weight'),ref]), basis);
    submit(basis, card('weight'), ref);
    submit(scope('concept'), card('grade'));
    const old = read();
    submit(scope('basis', 'concept:grade'), { ...ref, from: 'concept:grade' });
    assert.deepStrictEqual(
        model().concepts.map((c) => c.refs),
        [[ref.to], [], [ref.to]],
    );
    assert.throws(() => submit(basis, ref), /已存在/);
    assert.throws(() => checkStep(model(), scope('basis', 'concept:unknown'), [ref]), /失效/);
    const mapped = { intent:'concept', anchor:'concept:grade', to:'concept:weight' };
    submit(mapped, card('note', [mapped.anchor, mapped.to]));
    assert.strictEqual(model().concepts.length,4);
    replaceCanvasDoc(root, old);
    assert.deepStrictEqual(
        model().concepts.map((c) => c.refs),
        [[ref.to], [], []],
    );
    console.log('OK scoped increments: one change, existing references, stale revisions, isolation and rollback');
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
