// src/lang/registry.ts
// The one place that knows which languages exist. Everything else (extension host,
// canvas, CodeLens) asks this module instead of hard-coding C/C++ (ADR D1/D8/D9).
//
// Built-ins also declare activation events. Extensions may register at runtime.

import * as path from 'path';
import * as vscode from 'vscode';
import { symbolSupport } from './provider';
import { PYTHON_META, includeGlobs as coreIncludeGlobs } from '../core/languages';
import { cppSupport } from './cpp';
import { typescriptSupport } from './typescript';
import type { LanguageSupport } from './types';

const SUPPORTS: LanguageSupport[] = [cppSupport, typescriptSupport, symbolSupport(PYTHON_META)];

/** Third-party extensions register in memory. Never load code from a project file. */
export function registerLanguage(adapter: LanguageSupport): vscode.Disposable {
    if (
        !adapter.id ||
        !adapter.languageIds.length ||
        !adapter.languageIds.every(Boolean) ||
        typeof adapter.resolveAt !== 'function' ||
        typeof adapter.listFunctions !== 'function' ||
        !adapter.extensions.every((ext) => /^\.[a-z0-9_+-]+$/.test(ext))
    )
        throw new Error('语言适配器缺少 ID、扩展名或解析方法');
    if (
        SUPPORTS.some(
            (s) =>
                s.id === adapter.id ||
                s.languageIds.some((id) => adapter.languageIds.includes(id)) ||
                s.extensions.some((ext) => adapter.extensions.includes(ext)),
        )
    )
        throw new Error('语言或扩展名已注册');
    SUPPORTS.push(adapter);
    let live = true;
    return {
        dispose() {
            if (!live) return;
            live = false;
            SUPPORTS.splice(SUPPORTS.indexOf(adapter), 1);
        },
    };
}

/** Every language id any adapter knows about, for selectors and `when` clauses. */
export function allLanguageIds(): string[] {
    const ids = new Set<string>();
    for (const support of SUPPORTS) {
        for (const id of support.languageIds) {
            ids.add(id);
        }
    }
    return [...ids];
}

/** File extension (lower-case, with dot) -> adapter. No content sniffing (ADR D1). */
export function detectByFile(fileName: string): LanguageSupport | undefined {
    const ext = path.extname(fileName).toLowerCase();
    if (!ext) {
        return undefined;
    }
    for (const support of SUPPORTS) {
        if (support.extensions.includes(ext)) {
            return support;
        }
    }
    return undefined;
}

/** Editor language id -> adapter (used before the file extension, for untitled buffers). */
export function byLanguageId(languageId: string): LanguageSupport | undefined {
    if (!languageId) {
        return undefined;
    }
    for (const support of SUPPORTS) {
        if (support.languageIds.includes(languageId)) {
            return support;
        }
    }
    return undefined;
}

/** Adapter for a document: language id first, file extension as the fallback. */
export function forDocument(document: { languageId?: string; fileName: string }): LanguageSupport | undefined {
    return byLanguageId(document.languageId ?? '') ?? detectByFile(document.fileName);
}

/**
 * Selector for the CodeLens provider. The `pattern` entry is deliberate: when a language
 * extension is missing VS Code reports `plaintext`, and only the pattern can still match
 * (see extension.ts:22 before the refactor).
 */
export function documentSelectors(): vscode.DocumentSelector {
    const selectors: vscode.DocumentFilter[] = [];
    for (const id of allLanguageIds()) {
        selectors.push({ language: id });
    }
    const extensions = new Set<string>();
    for (const support of SUPPORTS) {
        for (const ext of support.extensions) {
            extensions.add(ext.replace(/^\./, ''));
        }
    }
    if (extensions.size > 0) {
        selectors.push({ pattern: `**/*.{${[...extensions].join(',')}}` });
    }
    return selectors as vscode.DocumentSelector;
}

/**
 * Globs for the static fact table (`cfiwv index`). The list lives in core/languages.ts, next
 * to the adapter metadata: the fact table is still C/C++ only because the tree-sitter parsers
 * are (ADR D4), and a TS file must never be fed to them.
 */
export function includeGlobs(): string[] {
    return coreIncludeGlobs();
}

export function allSupports(): readonly LanguageSupport[] {
    return SUPPORTS;
}

export { symbolId } from './symbols';
