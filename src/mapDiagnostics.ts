// src/mapDiagnostics.ts
// Marks the authored `.cfiwv/*.yaml` files in the Problems panel.
//
// The editor already gets squiggles from `contributes.yamlValidation`, but only when
// redhat.vscode-yaml is installed. This runs the same schemas (src/core/schemas.ts) in the
// extension host on every change, so a typo'd key or a wrong shape is loud with or without
// that extension — and identical to what `cfiwv map schema` reports in CI.

import * as path from 'path';
import * as vscode from 'vscode';

import { validateMapFiles } from './core/schemaCheck';
import { findCfiwvRoots } from './core/workspaceRoot';
import type { SchemaIssue } from './core/schemaCheck';

export function registerMapDiagnostics(context: vscode.ExtensionContext): void {
    // The unit-test mock has no `languages` service; the real host always does.
    if (!vscode.languages || typeof vscode.languages.createDiagnosticCollection !== 'function') {
        return;
    }
    const roots = findCfiwvRoots((vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath));
    if (roots.length === 0) {
        return;
    }
    const collection = vscode.languages.createDiagnosticCollection('cfiwv-map');
    context.subscriptions.push(collection);

    const refresh = (): void => {
        try {
            const byFile = new Map<string, vscode.Diagnostic[]>();
            for (const candidate of roots) {
                const issues: SchemaIssue[] = validateMapFiles(candidate.root);
                for (const issue of issues) {
                    const file = path.join(candidate.root, issue.file);
                    const diagnostic = new vscode.Diagnostic(
                        new vscode.Range(0, 0, 0, 1),
                        `${issue.code}: ${issue.detail}`,
                        issue.severity === 'warn' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error,
                    );
                    diagnostic.source = 'cfiwv';
                    const list = byFile.get(file) ?? [];
                    list.push(diagnostic);
                    byFile.set(file, list);
                }
            }
            collection.clear();
            for (const [file, list] of byFile) {
                collection.set(vscode.Uri.file(file), list);
            }
        } catch {
            // Diagnostics must never break the extension: a half-written file just keeps
            // the previous marks until the next change.
        }
    };

    refresh();
    if (typeof vscode.workspace.createFileSystemWatcher === 'function') {
        for (const candidate of roots) {
            const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(candidate.root, '.cfiwv/**/*.{yaml,yml}'));
            watcher.onDidChange(refresh);
            watcher.onDidCreate(refresh);
            watcher.onDidDelete(refresh);
            context.subscriptions.push(watcher);
        }
    }
}
