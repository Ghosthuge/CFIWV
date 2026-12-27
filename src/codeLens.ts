// src/codeLens.ts
// `⊕ 接入画布` above every function, the mouse entry point for the canvas.
//
// Why a CodeLens and not "alt+click": a VS Code extension cannot observe mouse
// gestures — there is no API for it — so the closest thing to "click the function and
// it lands on the canvas" is a clickable lens sitting on the function itself. The
// `Alt+Space` keybinding and the editor context menu attach the function under the
// cursor, the lens attaches the one it is drawn on.

import * as vscode from 'vscode';
import { forDocument } from './lang/registry';

export class AttachCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
    // A plain listener list instead of vscode.EventEmitter: the extension host gets one,
    // the unit-test mock does not, and nothing here needs debouncing or buffering.
    private readonly listeners = new Set<() => void>();
    readonly onDidChangeCodeLenses: vscode.Event<void> = (listener: () => void) => {
        this.listeners.add(listener);
        return {
            dispose: () => {
                this.listeners.delete(listener);
            },
        };
    };

    /** Forget cached lenses (called when the setting or the canvas state changes). */
    refresh(): void {
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch {
                // A broken listener must not break the provider.
            }
        }
    }

    async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
        if (!vscode.workspace.getConfiguration('cfiwv').get<boolean>('codeLens', true)) {
            return [];
        }
        const support = forDocument(document);
        if (!support) {
            return [];
        }
        const functions = await support.listFunctions(document);
        return functions.map((fn) => {
            const line = Math.max(0, Math.min(fn.line, Math.max(0, document.lineCount - 1)));
            return new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
                title: '$(add) 接入画布',
                tooltip: 'CFIWV: put this function on the canvas',
                command: 'cfiwv.attachSymbol',
                arguments: [{ file: document.uri.fsPath, line: fn.line, label: fn.label }],
            });
        });
    }

    dispose(): void {
        this.listeners.clear();
    }
}
