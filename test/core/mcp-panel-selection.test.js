// test/core/mcp-panel-selection.test.js
// The canvas must hand its selection to the MCP server: selection changes write
// `<workspace>/.cfiwv/local/ai-selection.json` + `~/.cfiwv/ai-selection.json` (throttled,
// atomic), a level change / canvas close writes the "nothing selected" record, and the two
// copy commands put the explain prompt / context JSON on the clipboard without any model.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installVscodeStub, vscodeStub } = require('../lib/vscode-stub');

installVscodeStub();
const { CanvasPanel } = require('../../src/canvasPanel.ts');
const { computeMapHash } = require('../../src/mcp/nodeContext.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-mcp-panel-'));
const home = path.join(tmp, 'home');
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
fs.writeFileSync(
    path.join(tmp, '.cfiwv', 'groups.yaml'),
    [
        'schema: cfiwv-groups/1',
        'summary: panel selection',
        'nodes:',
        '  - function:a.cpp:main',
        'symbols:',
        '  function:a.cpp:main:',
        '    label: main',
        '    note: 入口',
        '    file: a.cpp',
        '    line: 1',
        '    kind: function',
        'groups:',
        '  - id: g-entry',
        '    title: 入口',
        '    level: 1',
        '    members:',
        '      - function:a.cpp:main',
        '',
    ].join('\n'),
    'utf8',
);
fs.writeFileSync(path.join(tmp, 'a.cpp'), 'int main() { return 0; }\n', 'utf8');

vscodeStub.workspace.workspaceFolders = [{ uri: vscodeStub.Uri.file(tmp), name: 'w', index: 0 }];
const context = { extensionUri: vscodeStub.Uri.file(path.join(tmp, 'ext')), subscriptions: [] };
const panel = new CanvasPanel(context);
panel.show();

const workspaceFile = path.join(tmp, '.cfiwv', 'local', 'ai-selection.json');
const globalFile = path.join(home, '.cfiwv', 'ai-selection.json');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readSelection = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

(async () => {
    // 1) the first reload writes an explicit "nothing selected" record ------------------
    await sleep(300);
    assert.ok(fs.existsSync(workspaceFile), 'the workspace selection file is written');
    const initial = readSelection(workspaceFile);
    assert.strictEqual(initial.v, 1);
    assert.strictEqual(initial.sym, '', 'a fresh canvas has nothing selected');
    assert.strictEqual(initial.root, fs.realpathSync(tmp));
    assert.match(initial.mapHash, /^[0-9a-f]{64}$/);
    assert.ok(fs.existsSync(globalFile), 'the global copy is written too');
    assert.strictEqual(fs.statSync(workspaceFile).mode & 0o777, 0o600, 'the selection file is private');
    assert.strictEqual(fs.statSync(path.dirname(workspaceFile)).mode & 0o777, 0o700, 'its directory is private');
    console.log('ok - opening the canvas writes an atomic "nothing selected" record');

    // 2) a webview selection is handed off (throttled) to both files --------------------
    await panel.onMessage({ type: 'selectionChanged', nodeIds: ['function:a.cpp:main'], edgeIds: [] });
    await sleep(300);
    const selected = readSelection(workspaceFile);
    assert.strictEqual(selected.sym, 'function:a.cpp:main');
    assert.strictEqual(selected.level, 0);
    assert.strictEqual(selected.mapHash, computeMapHash(tmp), 'the mapHash matches the server-side hash');
    assert.ok(Date.parse(selected.updatedAt) > 0, 'updatedAt is an ISO timestamp');
    const globalSelected = readSelection(globalFile);
    assert.strictEqual(globalSelected.sym, selected.sym, 'the global copy mirrors the selection');
    assert.strictEqual(globalSelected.root, selected.root);
    assert.ok(
        vscodeStub.__setContext.some(([key, value]) => key === 'cfiwv.nodeSelected' && value === true),
        'cfiwv.nodeSelected is pushed for the keybinding when-clause',
    );
    console.log('ok - selection changes write both files with the real mapHash');

    // 3) the DSH command fills a compact /cfiwv token (clipboard fallback without DSH)
    vscodeStub.__clipboard.length = 0;
    const binding = require('../../package.json').contributes.keybindings.find(b => b.key === 'ctrl+alt+u');
    assert.strictEqual(binding.command, 'cfiwv.cardFromSelection');
    panel.cardFromSelection();
    assert.deepStrictEqual(vscodeStub.__panels[0].messages.at(-1), {type:'selectionCard'});
    assert.strictEqual(vscodeStub.__clipboard.length, 0);
    await panel.addSelectedNodeToDsh();
    assert.strictEqual(vscodeStub.__clipboard.length, 1, 'the token was placed on the clipboard as a fallback');
    assert.strictEqual(
        vscodeStub.__clipboard[0],
        '/cfiwv:node:function:a.cpp:main',
        'only the compact token is inserted; no file or long descriptor',
    );
    console.log('ok - addNodeToDsh inserts only the /cfiwv:node token');

    // 4) changing level clears the selection so MCP says "not selected" ----------------
    await panel.onMessage({ type: 'setLevel', level: 1 });
    await sleep(300);
    assert.strictEqual(readSelection(workspaceFile).sym, '', 'a level change clears the selection');
    assert.strictEqual(readSelection(globalFile).sym, '');
    assert.ok(
        vscodeStub.__setContext.some(([key, value]) => key === 'cfiwv.nodeSelected' && value === false),
        'cfiwv.nodeSelected flips back off',
    );
    console.log('ok - a level change clears the hand-off (MCP reports 未选中)');

    // 5) closing the canvas clears it too ---------------------------------------------
    await panel.onMessage({ type: 'selectionChanged', nodeIds: ['group:g-entry'], edgeIds: [] });
    await sleep(300);
    assert.strictEqual(readSelection(workspaceFile).sym, 'group:g-entry', 'a group can be selected');
    panel.dispose();
    assert.strictEqual(readSelection(workspaceFile).sym, '', 'disposing the canvas clears the selection');
    assert.strictEqual(readSelection(globalFile).sym, '');
    console.log('ok - closing the canvas clears the selection');

    console.log('mcp-panel-selection: all checks passed');
    process.exit(0);
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
