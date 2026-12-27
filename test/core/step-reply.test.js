// test/core/step-reply.test.js
// The single-step hand-off no longer asks the reader to paste the assistant's JSON
// back. The host watches `.cfiwv/local/proposals/<replyId>.json` and forwards its
// contents to the webview as a `stepReply`; reading the file removes the transient file.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installVscodeStub, vscodeStub } = require('../lib/vscode-stub');

installVscodeStub();
const { CanvasPanel } = require('../../src/canvasPanel.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-step-reply-'));
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
fs.writeFileSync(path.join(tmp, '.cfiwv', 'groups.yaml'), 'schema: cfiwv-groups/1\nsummary: 测试\n', 'utf8');
vscodeStub.workspace.workspaceFolders = [{ uri: vscodeStub.Uri.file(tmp), name: 'w', index: 0 }];
const context = { extensionUri: vscodeStub.Uri.file(path.join(tmp, 'ext')), subscriptions: [] };

const last = (type) => {
    const entry = vscodeStub.__panels[vscodeStub.__panels.length - 1];
    for (let i = entry.messages.length - 1; i >= 0; i -= 1) {
        if (entry.messages[i].type === type) return entry.messages[i];
    }
    return undefined;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForReply(timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const reply = last('stepReply');
        if (reply) return reply;
        await sleep(50);
    }
    return undefined;
}

(async () => {
    const panel = new CanvasPanel(context);
    panel.show();
    try {
        await assert.rejects(
            panel.onMessage({ type: 'propose', prompt: 'x', replyId: '../escape' }),
            /请求号/,
        );
        const replyId = 'step-test-1';
        await panel.onMessage({ type: 'propose', prompt: '只补一张卡', replyId });
        const queued = last('stepQueued');
        assert.strictEqual(queued?.replyId, replyId, 'host acknowledges the reply request with its id');
        assert.strictEqual(queued?.delivery, 'clipboard', 'stub has no DSH command; prompt falls back to clipboard');

        const file = path.join(tmp, '.cfiwv', 'local', 'proposals', `${replyId}.json`);
        assert.ok(fs.existsSync(path.dirname(file)), 'host creates the gitignored proposal directory');
        fs.writeFileSync(file, JSON.stringify([{ op: 'concept', id: 'x', title: 'X', description: '说明', refs: [] }]), 'utf8');
        const reply = await waitForReply();
        assert.ok(reply, 'watcher forwards the proposal file to the webview');
        assert.strictEqual(reply.replyId, replyId);
        assert.ok(reply.text.includes('"op":"concept"'), 'raw JSON is forwarded for webview preview/checkStep');
        assert.strictEqual(fs.existsSync(file), false, 'the transient proposal file is removed after reading');
        console.log('ok - single-step host watches the proposal file and forwards it without paste');
    } finally {
        panel.dispose();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
