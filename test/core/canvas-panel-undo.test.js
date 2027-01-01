// test/core/canvas-panel-undo.test.js
// Undo/redo is a contract with the user: every message that changes the map (including
// attaching a function and dragging a node) must be one undoable step, and a redo must
// never resurrect an older snapshot over newer coordinates.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installVscodeStub, vscodeStub } = require('../lib/vscode-stub');

installVscodeStub();
const { CanvasPanel } = require('../../src/canvasPanel.ts');
const { loadLayout } = require('../../src/core/layout.ts');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'canvasPanel.ts'), 'utf8');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-undo-'));
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
const groupsFile = path.join(tmp, '.cfiwv', 'groups.yaml');
fs.writeFileSync(
    groupsFile,
    [
        'schema: cfiwv-groups/1',
        'symbols:',
        '  function:a.cpp:main:',
        '    label: main',
        '    file a.cpp'.replace('file ', 'file: '),
        '    line: 1',
        '    kind: function',
        'nodes:',
        '  - function:a.cpp:main',
        'groups:',
        '  - id: g-entry',
        '    title: 入口',
        '    level: 1',
        '    description: 把命令接住',
        '    members:',
        '      - function:a.cpp:main',
        '',
    ].join('\n'),
    'utf8',
);

vscodeStub.workspace.workspaceFolders = [{ uri: vscodeStub.Uri.file(tmp), name: 'w', index: 0 }];
const context = { extensionUri: vscodeStub.Uri.file(path.join(tmp, 'ext')), subscriptions: [] };
const panel = new CanvasPanel(context);
panel.show();

const last = (type) => {
    const entry = vscodeStub.__panels[0];
    for (let i = entry.messages.length - 1; i >= 0; i -= 1) {
        if (entry.messages[i].type === type) return entry.messages[i];
    }
    return undefined;
};
// An edit posts its model while the step is still being measured, so the model's own history
// flags are one message stale; the host follows it with a standalone `history` message. Both
// carry the same contract, so read whichever came last.
const history = () => {
    const entry = vscodeStub.__panels[0];
    for (let i = entry.messages.length - 1; i >= 0; i -= 1) {
        const message = entry.messages[i];
        if (message.type === 'history') {
            return { undo: message.undo === true, redo: message.redo === true };
        }
        if (message.type === 'canvas' && message.model.history) {
            return message.model.history;
        }
    }
    return { undo: false, redo: false };
};
const send = async (message) => {
    await panel.onMessage(message);
    return last('canvas');
};
const groupTitle = () => last('canvas').model.allGroups.find((group) => group.id === 'g-entry').title;
const settle = () => new Promise((resolve) => setTimeout(resolve, 900));

(async () => {
    // 1) a tracked edit makes undo available, redo starts empty --------------------
    await send({ type: 'updateGroup', id: 'g-entry', patch: { title: '入口 v2' } });
    assert.deepStrictEqual(history(), { undo: true, redo: false }, 'edit turns undo on');
    assert.strictEqual(groupTitle(), '入口 v2');
    console.log('ok - a tracked edit arms undo');

    // 2) an identical edit is not a second step ------------------------------------
    await send({ type: 'updateGroup', id: 'g-entry', patch: { title: '入口 v2' } });
    await send({ type: 'undo' });
    assert.strictEqual(groupTitle(), '入口', 'one undo reverts one real change');
    assert.deepStrictEqual(history(), { undo: false, redo: true });
    console.log('ok - no-op edits do not push history');

    // 3) redo re-applies it --------------------------------------------------------
    await send({ type: 'redo' });
    assert.strictEqual(groupTitle(), '入口 v2');
    assert.deepStrictEqual(history(), { undo: true, redo: false });
    console.log('ok - redo re-applies the change');

    // 4) the message list really covers attach + drag (the two that used to be missing)
    const block = SOURCE.slice(SOURCE.indexOf('const EDIT_MESSAGES'), SOURCE.indexOf(']);', SOURCE.indexOf('const EDIT_MESSAGES')));
    assert.ok(block.includes("'pickFunction'"), 'EDIT_MESSAGES covers pickFunction (attach)');
    assert.ok(block.includes("'saveLayout'"), 'EDIT_MESSAGES covers saveLayout (drag)');
    const cases = [...SOURCE.matchAll(/case '([A-Za-z]+)'/g)].map((match) => match[1]);
    const mutating = ['connect', 'reconnect', 'pickFunction', 'createGroup', 'deleteSelection', 'updateAnnotation', 'updateEdge', 'moveNode', 'updateGroup', 'saveLayout'];
    for (const name of mutating) {
        assert.ok(cases.includes(name), `case '${name}' exists`);
        assert.ok(block.includes(`'${name}'`), `EDIT_MESSAGES tracks '${name}'`);
    }
    console.log('ok - EDIT_MESSAGES covers every mutating message');

    // 5) dragging (saveLayout) is undoable; undo clears the coordinate, redo restores it
    await send({ type: 'saveLayout', positions: { 'group:g-entry': { x: 120, y: 80 } } });
    await settle();
    assert.deepStrictEqual(loadLayout(tmp).positions['group:g-entry'], { x: 120, y: 80 });
    assert.strictEqual(history().undo, true, 'drag is an undoable step');

    await send({ type: 'undo' });
    await settle();
    assert.ok(loadLayout(tmp).positions['group:g-entry'] === undefined, 'undo removes the dragged coordinate');

    await send({ type: 'redo' });
    await settle();
    assert.deepStrictEqual(loadLayout(tmp).positions['group:g-entry'], { x: 120, y: 80 }, 'redo restores the coordinate');
    console.log('ok - saveLayout participates in history (undo/redo coordinates)');

    // 6) undoing then making a fresh edit drops the redo branch --------------------
    await send({ type: 'undo' });
    await send({ type: 'updateGroup', id: 'g-entry', patch: { description: '另一句' } });
    assert.deepStrictEqual(history(), { undo: true, redo: false }, 'a new edit clears redo');
    console.log('ok - a fresh edit clears the redo branch');

    // 7) history is capped at 50 steps --------------------------------------------
    for (let i = 0; i < 55; i += 1) {
        await send({ type: 'updateGroup', id: 'g-entry', patch: { title: `v${i}` } });
    }
    let undos = 0;
    while (history().undo && undos < 80) {
        await send({ type: 'undo' });
        undos += 1;
    }
    assert.strictEqual(undos, 50, `history cap is 50 (undid ${undos})`);
    console.log('ok - history is capped at 50 steps');

    const revision = last('canvas').model.workbench.revision;
    const actions = [
        { op:'module', id:'mod-run', title:'执行', description:'调度执行', interfaces:'run()', nonGoals:'持久化' },
        { op:'goal', id:'REQ-1', text:'运行任务', acceptance:'退出码为零', module:'mod-run' },
        { op:'concept', id:'entry', title:'入口', refs:['group:mod-run'], x:5, y:6 },
    ];
    const accepted = await send({ type:'acceptProposal', revision, actions });
    assert.strictEqual(accepted.model.workbench.requirements.length,1);
    assert.strictEqual(accepted.model.workbench.concepts.length,1);
    assert.strictEqual(last('proposalSaved').pathOnly,false);
    await assert.rejects(send({ type:'acceptProposal', revision, actions }), /刷新/);
    const reverted = await send({ type:'undo' });
    assert.strictEqual(reverted.model.workbench.requirements.length,0);
    assert.strictEqual(reverted.model.workbench.concepts.length,0);
    const restored = await send({ type:'redo' });
    assert.strictEqual(restored.model.workbench.concepts.length,1);
    console.log('ok - workbench proposal is a single undoable edit');

    const round = {
        type: 'acceptProposal', revision: restored.model.workbench.revision,
        scope: { anchor: 'concept:entry', intent: 'basis' },
    };
    await assert.rejects(send({ ...round, actions: [actions[0]] }), /依据/);
    const extended = await send({ ...round, actions: [
        { op: 'concept', id: 'extra', title: '依据', refs: [], x: 10, y: 10 },
        { op: 'reference', from: 'concept:entry', to: 'concept:extra' },
    ] });
    assert.strictEqual(last('proposalSaved').scoped, true);
    assert.deepStrictEqual(extended.model.workbench.concepts[0].refs, ['group:mod-run', 'concept:extra']);
    const previous = await send({ type: 'undo' });
    assert.strictEqual(previous.model.workbench.concepts.length, 1);
    assert.deepStrictEqual(previous.model.workbench.concepts[0].refs, ['group:mod-run']);
    console.log('ok - scoped proposal adds and undoes the basis and reference together');

    const beforeCapture = fs.readFileSync(groupsFile, 'utf8');
    vscodeStub.window.activeTextEditor = {
        document: { uri: { scheme:'file', fsPath:path.join(tmp, 'notes.md') }, getText: () => '公式\r\n结果\r\n' },
        selection: { start:{line:3}, end:{line:5, character:0} },
    };
    panel.captureKnowledge();
    await send({ type:'ready' });
    assert.deepStrictEqual(last('knowledgeSelection').cards, [{title:'公式', reasoning:'公式\n结果', source:'notes.md:4-5'}]);
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'), beforeCapture);
    vscodeStub.window.activeTextEditor.document.uri.fsPath = path.resolve(tmp, '../other.txt');
    assert.throws(() => panel.captureKnowledge(), /当前项目/);
    const { registerObjectProvider } = require('../../src/lang/objects');
    const custom = registerObjectProvider('wiki', () => ({ start:0, end:1, kind:'definition',title:'定义' }));
    const file = path.join(tmp,'notes.txt');
    fs.writeFileSync(file,'A\nB\n');
    vscodeStub.window.activeTextEditor = {
        document: { uri:{scheme:'file',fsPath:file},fileName:file,languageId:'wiki',lineCount:2,
            lineAt:n=>({text:['A','B'][n]}) },
        selection: {isEmpty:true,active:{line:1}},
    };
    await panel.attachFromEditor();
    assert.deepStrictEqual(last('knowledgeSelection').cards,[{title:'定义',kind:'definition',reasoning:'A\nB',source:'notes.txt:1-2'}]);
    assert.strictEqual(fs.readFileSync(groupsFile, 'utf8'),beforeCapture);
    custom.dispose();
    await send({type:'searchSources',requestId:'search',query:'A',reset:true});
    assert.strictEqual(last('sourceResults').requestId,'search');
    vscodeStub.window.visibleTextEditors = [vscodeStub.window.activeTextEditor];
    vscodeStub.window.activeTextEditor.document.getText = selection => selection ? 'B' : 'A\nB\n';
    vscodeStub.window.activeTextEditor.selection = {isEmpty:false,start:{line:1},end:{line:1,character:1}};
    await send({type:'searchSources',requestId:'selected',query:''});
    assert.equal(last('sourceResults').hits[0].source,'notes.txt:2-2');
    assert.equal(last('sourceResults').hits[0].text,'B');
    await send({type:'searchSources',requestId:'search2',query:'A'});
    const [hit] = last('sourceResults').hits;
    assert.equal(hit.source,'notes.txt:1-2');
    const request = {type:'acceptProposal',mapRoot:tmp,citationRequest:'cite',revision:last('canvas').model.workbench.revision,
        scope:{intent:'concept',anchor:'group:mod-run'},actions:[{op:'concept',kind:'source',title:'原文',
            reasoning:'B',source:hit.source,citation:{revision:hit.revision,relation:'related'}}]};
    await assert.rejects(send({...request,mapRoot:'wrong-root'}),/项目已切换/);
    await send(request);
    assert.strictEqual(last('citationSaved').requestId,'cite');
    assert.deepStrictEqual(last('canvas').model.workbench.concepts.at(-1).refs,['group:mod-run']);
    await send({type:'undo'});
    assert.strictEqual(last('canvas').model.workbench.concepts.length,1);
    vscodeStub.window.visibleTextEditors = [];
    console.log('ok - citation respects bound root, selection and undo');
    const {cardLocation} = require('../../src/core/workbench');
    const locate = source => cardLocation(tmp,{ knowledge:{concepts:[{id:'q',title:'Q',refs:[],x:0,y:0,source}]}},'q');
    assert.deepStrictEqual(locate('notes.txt:1-2'),{abs:fs.realpathSync(file),line:1,end:2});
    assert.throws(()=>locate('../notes.txt:1-2'),/路径/);
    assert.throws(()=>locate('notes.txt:2-1'),/行号/);
    const draft = {id:'intro',title:'入口',subtitle:'示例',steps:[{
        title:'打开', level:0, syms:['function:a.cpp:main'],flow:[],note:'进入 main',interval:3,
    }]};
    const scenesFile = path.join(tmp,'.cfiwv','scenes.yaml');
    await send({type:'draftScene',draft});
    const preview = last('scenePreview');
    assert.strictEqual(preview.scene.steps.length,1);
    assert(!fs.existsSync(scenesFile));
    vscodeStub.workspace.textDocuments = [{ uri: vscodeStub.Uri.file(scenesFile), isDirty: true }];
    await assert.rejects(send({type:'draftScene',draft,revision:preview.revision}), /请先保存编辑器/);
    assert(!fs.existsSync(scenesFile));
    vscodeStub.workspace.textDocuments = [];
    const afterScene = await send({type:'draftScene',draft,revision:preview.revision});
    assert.strictEqual(last('sceneSaved').id, 'intro');
    assert.strictEqual(afterScene.model.scenes.scenes[0].id,'intro');
    assert.strictEqual(fs.readFileSync(groupsFile,'utf8'),beforeCapture);
    console.log('canvas-panel-undo: all checks passed');
    process.exit(0);
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
