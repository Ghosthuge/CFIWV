// test/lib/vscode-stub.js
// Minimal `vscode` module for tests that load extension-host code with plain node.
// `installVscodeStub()` must run before the first require of any src/**/*.ts module.

const path = require('path');

const vscodeStub = {
    Uri: {
        file: (p) => ({ fsPath: p, path: p, scheme: 'file', toString: () => 'file://' + p }),
        joinPath: (base, ...parts) => vscodeStub.Uri.file(path.join(base.fsPath, ...parts)),
        from: (value) => ({ ...value }),
    },
    ViewColumn: { One: 1, Beside: -2, Active: -1 },
    Position: class Position {
        constructor(line, character) {
            this.line = line;
            this.character = character;
        }
    },
    Range: class Range {
        constructor(start, end) {
            this.start = start;
            this.end = end;
        }
    },
    CancellationTokenSource: class CancellationTokenSource {
        constructor() {
            this.token = { isCancellationRequested: false };
        }
        cancel() {
            this.token.isCancellationRequested = true;
        }
        dispose() {}
    },
    Disposable: class Disposable {
        constructor(fn) {
            this.dispose = fn || (() => {});
        }
    },
    EventEmitter: class EventEmitter {
        constructor() {
            this.listeners = [];
            this.event = (listener) => {
                this.listeners.push(listener);
                return { dispose: () => {} };
            };
        }
        fire(value) {
            for (const listener of this.listeners) listener(value);
        }
        dispose() {}
    },
    ProgressLocation: { Notification: 15 },
    commands: {
        registerCommand: () => ({ dispose() {} }),
        /** Only `setContext` is recorded: the canvas pushes `cfiwv.nodeSelected` through it. */
        executeCommand: async (id, ...args) => {
            if (id === 'setContext') {
                vscodeStub.__setContext.push([args[0], args[1]]);
            }
            return undefined;
        },
    },
    env: {
        clipboard: {
            writeText: async (text) => {
                vscodeStub.__clipboard.push(String(text));
            },
        },
    },
    lm: { selectChatModels: async () => [] },
    workspace: { workspaceFolders: [], getConfiguration: () => ({ get: () => undefined }) },
    window: {
        activeTextEditor: undefined,
        showErrorMessage: (message) => {
            vscodeStub.__messages.push({ level: 'error', message });
        },
        showInformationMessage: (message) => {
            vscodeStub.__messages.push({ level: 'info', message });
        },
        showWarningMessage: () => {},
        setStatusBarMessage: () => ({ dispose() {} }),
        createWebviewPanel: (id, title) => {
            const messages = [];
            const panel = {
                id,
                title,
                visible: true,
                webview: {
                    html: '',
                    cspSource: 'vscode-resource:',
                    asWebviewUri: (uri) => uri,
                    postMessage: (message) => {
                        messages.push(message);
                        return Promise.resolve(true);
                    },
                    onDidReceiveMessage: () => ({ dispose() {} }),
                },
                onDidDispose: (handler, thisArg, disposables) => {
                    disposables.push({ dispose() {} });
                    return { dispose() {} };
                },
                reveal: () => {},
                dispose: () => {},
            };
            vscodeStub.__panels.push({ panel, messages });
            return panel;
        },
    },
    __panels: [],
    /** `setContext` calls: [[key, value], ...] (the canvas pushes `cfiwv.nodeSelected`). */
    __setContext: [],
    /** Clipboard writes, in order. */
    __clipboard: [],
    /** `window.showInformationMessage`/`showErrorMessage` calls. */
    __messages: [],
};

let installed = false;
function installVscodeStub() {
    if (installed) {
        return vscodeStub;
    }
    installed = true;
    const load = require('module')._load;
    require('module')._load = function (request, parent, isMain) {
        if (request === 'vscode') {
            return vscodeStub;
        }
        return load.call(this, request, parent, isMain);
    };
    return vscodeStub;
}

module.exports = { vscodeStub, installVscodeStub };
