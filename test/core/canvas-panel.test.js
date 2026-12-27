// test/core/canvas-panel.test.js
// A broken `.cfiwv/groups.yaml` must be visible in the canvas model, not a silent empty map.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installVscodeStub, vscodeStub } = require('../lib/vscode-stub');

installVscodeStub();
const { CanvasPanel } = require('../../src/canvasPanel.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-panel-'));
fs.mkdirSync(path.join(tmp, '.cfiwv'), { recursive: true });
const groupsFile = path.join(tmp, '.cfiwv', 'groups.yaml');

const context = { extensionUri: vscodeStub.Uri.file(path.join(tmp, 'ext')), subscriptions: [] };
const panel = new CanvasPanel(context);
vscodeStub.workspace.workspaceFolders = [{ uri: vscodeStub.Uri.file(tmp), name: 'w', index: 0 }];

const last = (type) => {
    const entry = vscodeStub.__panels[0];
    for (let i = entry.messages.length - 1; i >= 0; i -= 1) {
        if (entry.messages[i].type === type) return entry.messages[i];
    }
    return undefined;
};

// --- 1) broken YAML: loadError rides on the model, status says it failed --------
fs.writeFileSync(groupsFile, 'schema: cfiwv-groups/1\nnodes: [unclosed\n', 'utf8');
panel.show();
{
    const canvasModel = last('canvas').model;
    assert.ok(typeof canvasModel.loadError === 'string' && canvasModel.loadError.length > 0, 'loadError present');
    const status = last('status').text;
    assert.ok(status.includes('画布数据读取失败'), status);
    assert.ok(!status.includes('0 个节点'), status);
}
console.log('ok - broken groups.yaml surfaces loadError and a failure status');

// --- 2) fixed YAML: loadError cleared, status back to counts ---------------------
fs.writeFileSync(
    groupsFile,
    [
        'schema: cfiwv-groups/1',
        'symbols:',
        '  function:a.cpp:main:',
        '    label: main',
        '    file: a.cpp',
        '    line: 1',
        '    kind: function',
        'nodes:',
        '  - function:a.cpp:main',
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
panel.reload();
{
    const canvasModel = last('canvas').model;
    assert.strictEqual(canvasModel.loadError, undefined);
    const status = last('status').text;
    assert.ok(status.includes('1 个节点'), status);
}
console.log('ok - a readable groups.yaml clears loadError');
