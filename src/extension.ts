// src/extension.ts
// Registers the CFIWV commands and the canvas entry points.
//
// The canvas (canvasPanel.ts) is the CFIWV side: it only shows what the user attached
// explicitly (CodeLens "⊕ 接入画布", the Alt+Space keybinding or the editor context menu)
// plus the edges and groups the user drew. Nothing is inferred from a parser, so the
// picture always matches what was actually looked at.
//
// The legacy graph panel (static W/I/F projections, Ask-AI, upstream file graph) was
// retired: the static projections live in the CLI (`cfiwv map --layer`), and the canvas
// + `.cfiwv/groups.yaml` are the only picture the extension draws.

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { CanvasPanel, type AttachTarget } from './canvasPanel';
import { AttachCodeLensProvider } from './codeLens';
import { hasObjectProvider, registerObjectProvider } from './lang/objects';
import { symbolSupport } from './lang/provider';
import { forDocument, registerLanguage, documentSelectors } from './lang/registry';
import { registerMapDiagnostics } from './mapDiagnostics';
import { version } from './version';

/** Append a line to the CFIWV output channel and to `<root>/.cfiwv/canvas-debug.log`. */
function debugLog(output: vscode.OutputChannel, line: string): void {
    output.appendLine(line);
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) {
        return;
    }
    try {
        fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
        fs.appendFileSync(path.join(root, '.cfiwv', 'canvas-debug.log'), `${new Date().toISOString()} ${line}\n`);
    } catch {
        // Diagnostics must never break the extension.
    }
}

export function activate(context: vscode.ExtensionContext) {
    const output = vscode.window.createOutputChannel('CFIWV');
    output.appendLine(`CFIWV v${version} activated`);
    const canvas = new CanvasPanel(context, output);
    const lens = new AttachCodeLensProvider();

    // The most reliable entry point: a status-bar button. It does not depend on CodeLens
    // being enabled, nor on the symbol tree being complete, nor on a mouse gesture VS Code
    // does not expose.
    const attachItem =
        vscode.window && typeof vscode.window.createStatusBarItem === 'function'
            ? vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
            : undefined;
    if (attachItem) {
        attachItem.text = '$(add) 接入画布';
        attachItem.tooltip = 'CFIWV: 接入函数或提取当前对象（Ctrl+Alt+J）';
        attachItem.command = 'cfiwv.attach';
    }
    const syncAttachItem = () => {
        if (!attachItem) {
            return;
        }
        const doc = vscode.window.activeTextEditor?.document;
        const supported = !!doc && (!!forDocument(doc) || hasObjectProvider(doc.languageId));
        if (supported) {
            attachItem.show();
        } else {
            attachItem.hide();
        }
    };
    let lenses: vscode.Disposable | undefined;
    const refreshAdapters = () => {
        const next = vscode.languages?.registerCodeLensProvider?.(documentSelectors(), lens);
        lenses?.dispose();
        lenses = next;
        syncAttachItem();
    };
    refreshAdapters();

    debugLog(
        output,
        `[cfiwv] activated: root=${vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '(none)'}`,
    );

    const run = (label: string, fn: () => unknown) => () =>
        Promise.resolve()
            .then(fn)
            .catch((err) => {
                const message = err instanceof Error ? err.message : String(err);
                debugLog(output, `[cfiwv] ${label} FAILED: ${message}`);
                output.appendLine(`Error: ${message}`);
                void vscode.window.showErrorMessage(`CFIWV: ${message}`);
            });

    // Authored `.cfiwv/*.yaml` get schema diagnostics even without the YAML extension.
    registerMapDiagnostics(context);

    context.subscriptions.push(
        output,
        canvas,
        lens,
        { dispose: () => lenses?.dispose() },
        vscode.commands.registerCommand('cfiwv.canvasOpen', run('canvasOpen', () => canvas.show())),
        vscode.commands.registerCommand('cfiwv.canvasSelectRoot', run('canvasSelectRoot', () => canvas.selectRoot())),
        vscode.commands.registerCommand('cfiwv.captureKnowledge', run('captureKnowledge', () => canvas.captureKnowledge())),
        vscode.commands.registerCommand(
            'cfiwv.explainSearch',
            run('explainSearch', async () => {
                const query = await vscode.window.showInputBox({
                    title: 'CFIWV: 解释一个现象',
                    placeHolder: '例如「接入」「双击进入下一层」「画布重绘」',
                });
                if (!query) {
                    return;
                }
                canvas.show({ preserveFocus: true });
                canvas.searchPhenomenon(query);
            }),
        ),
        vscode.commands.registerCommand(
            'cfiwv.attach',
            run('attach', () => {
                debugLog(output, '[attach] command fired');
                return canvas.attachFromEditor();
            }),
        ),
        vscode.commands.registerCommand('cfiwv.cardFromSelection', run('cardFromSelection', () => canvas.cardFromSelection())),
        // Node-level copy commands: the MCP-first flow has no in-editor model call, so these
        // only put the read-only node context / explain prompt on the clipboard.
        vscode.commands.registerCommand(
            'cfiwv.addNodeToDsh',
            run('addNodeToDsh', () => canvas.addSelectedNodeToDsh()),
        ),
        vscode.commands.registerCommand('cfiwv.attachSymbol', (target: AttachTarget) =>
            run('attachSymbol', () => canvas.attachAt(target))(),
        ),
        ...(attachItem ? [attachItem] : []),
        ...(vscode.window && typeof vscode.window.onDidChangeActiveTextEditor === 'function'
            ? [vscode.window.onDidChangeActiveTextEditor(() => syncAttachItem())]
            : []),
        ...(typeof vscode.workspace.onDidChangeConfiguration === 'function'
            ? [
                  vscode.workspace.onDidChangeConfiguration((event) => {
                      if (event.affectsConfiguration('cfiwv.codeLens')) {
                          lens.refresh();
                      }
                  }),
              ]
            : []),
    );

    function track(registration: vscode.Disposable, refresh: () => void) {
        try { refresh(); } catch (err) { registration.dispose(); throw err; }
        let live = true;
        return { dispose() {
            if (!live) return;
            live = false;
            registration.dispose();
            refresh();
        } };
    }
    return {
        symbolSupport,
        registerLanguage: (adapter: Parameters<typeof registerLanguage>[0]) => track(registerLanguage(adapter), refreshAdapters),
        registerObjectProvider: (...args: Parameters<typeof registerObjectProvider>) =>
            track(registerObjectProvider(...args), syncAttachItem),
    };
}

export function deactivate(): void {}
