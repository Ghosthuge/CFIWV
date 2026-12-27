const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { installVscodeStub, vscodeStub } = require('../lib/vscode-stub');
installVscodeStub();
const { CanvasPanel } = require('../../src/canvasPanel');
const { selectionRequest, stepGuidePath, stepReplyPath } = require('../../src/core/increment');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-chat-'));
const dir = path.join(root, '.cfiwv');
fs.mkdirSync(dir);
const original = 'schema: cfiwv-groups/1\nnodes: [function:test.cpp:read]\n';
const map = path.join(dir, 'groups.yaml');
fs.writeFileSync(map, original);
vscodeStub.workspace.workspaceFolders = [{ uri:vscodeStub.Uri.file(root), name:'w', index:0 }];
const panel = new CanvasPanel({ extensionUri:vscodeStub.Uri.file(root), subscriptions:[] });
const guide = id => path.join(root, stepGuidePath(id));
const file = id => path.join(root, stepReplyPath(id));
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));

(async () => {
    try {
        panel.show();
        const messages = vscodeStub.__panels[0].messages;
        const last = type => messages.filter(m => m.type === type).at(-1);
        const data = last('canvas').model.workbench;
        const anchor = data.functions[0].sym;
        const ask = id => panel.onMessage({type:'propose', ...selectionRequest(data, {anchor}, '', id)});
        vscodeStub.commands.getCommands = async () => ['dsh.prefillPrompt'];
        const delivered = [];
        const execute = vscodeStub.commands.executeCommand;
        vscodeStub.commands.executeCommand = async (id, text) => {
            if (id !== 'dsh.prefillPrompt') return execute(id,text);
            delivered.push(text);
            return !text.includes('offline.md');
        };
        await ask('first');
        assert(delivered[0].endsWith('我的需求：') && delivered[0].includes(anchor));
        assert(!delivered[0].includes('JSON'));
        assert(fs.readFileSync(guide('first'), 'utf8').includes('first.json'));
        assert.strictEqual(last('stepQueued').delivery, 'dsh');
        await ask('second');
        assert(!fs.existsSync(guide('first')));
        fs.writeFileSync(file('first'), '[]');
        await panel.onMessage({type:'cancelStep',replyId:'first'});
        assert(fs.existsSync(guide('second')));
        const card = { op:'concept', id:'read', title:'读取', refs:[anchor] };
        fs.writeFileSync(file('second'),JSON.stringify([card]));
        for (let i=0; i<40 && !last('stepReply'); i++) await sleep(100);
        assert.strictEqual(last('stepReply')?.replyId,'second');
        assert.deepStrictEqual(JSON.parse(last('stepReply').text), [card]);
        assert(fs.existsSync(file('first')) && !fs.existsSync(file('second')) && !fs.existsSync(guide('second')));
        assert.strictEqual(fs.readFileSync(map,'utf8'),original);
        await ask('offline');
        assert.strictEqual(last('stepQueued').delivery,'clipboard');
        assert.strictEqual(vscodeStub.__clipboard.at(-1),delivered.at(-1));
        await panel.onMessage({type:'cancelStep',replyId:'offline'});
        assert(!fs.existsSync(guide('offline')));
        const info = () => vscodeStub.__messages.filter(m => m.level === 'info').at(-1)?.message || '';
        assert(!info().includes('未就绪'), 'fallback no longer claims DSH is not ready');

        // Current DSH Coding extension has dsh.openSidebar but no dsh.prefillPrompt:
        // copy the prompt, open its chat view, and ask the user to paste.
        const opened = [];
        vscodeStub.commands.getCommands = async () => ['dsh.openSidebar', 'dsh.addSelectionContext'];
        vscodeStub.commands.executeCommand = async (id, ...args) => {
            if (id === 'dsh.openSidebar') { opened.push(id); return undefined; }
            return execute(id, ...args);
        };
        await ask('dsh-extension');
        assert.strictEqual(last('stepQueued').delivery, 'clipboard');
        assert.strictEqual(opened.length, 1);
        assert(vscodeStub.__clipboard.at(-1).includes(anchor));
        assert(info().includes('打开 DSH') && info().includes('粘贴'));
        await panel.onMessage({type:'cancelStep',replyId:'dsh-extension'});
        assert(!fs.existsSync(guide('dsh-extension')));

        // No DSH extension at all: still copy, but say the extension is missing.
        vscodeStub.commands.getCommands = async () => [];
        vscodeStub.commands.executeCommand = execute;
        await ask('no-dsh');
        assert.strictEqual(last('stepQueued').delivery, 'clipboard');
        assert(info().includes('未检测到 DSH 扩展'));
        await panel.onMessage({type:'cancelStep',replyId:'no-dsh'});
        assert(!fs.existsSync(guide('no-dsh')));
        console.log('ok - DSH prefill, DSH extension clipboard/open fallback, scoped guide, late reply isolation and cancellation');
    } finally {
        panel.dispose();
        fs.rmSync(root,{recursive:true,force:true});
    }
})().catch(err => { console.error(err); process.exitCode = 1; });
