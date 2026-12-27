// src/lang/types.ts
// The language adapter contract. Everything a new language has to provide lives here;
// nothing in this file imports `core` implementation code (only its type vocabulary),
// so adapters stay cheap to add and the core stays language-agnostic.

import type * as vscode from 'vscode';
import type { KnownIrNodeKind } from '../core/types';

/** What an adapter may resolve a focus to: the known kinds, or the file itself. */
export type FocusKind = KnownIrNodeKind | 'file';

/** One resolved focus, produced by an adapter. `sym` is the canonical id. */
export interface FocusInfo {
    /** canonical trail symbol id (`<kind>:<rel file>[:<qname>]`) */
    sym: string;
    label: string;
    qname?: string;
    kind: FocusKind;
    className?: string;
    file: string;
    line: number;
}

/** Where a resolved target came from — surfaced in the canvas log. */
export type ResolveSource = 'symbols' | 'text';

/** Failure reasons are part of the contract: the UI must be able to say *why*. */
export type ResolveResult =
    | { focus: FocusInfo; source: ResolveSource }
    | { reason: 'not-a-function' | 'no-provider' | 'provider-error' };

/** One entry of the CodeLens list; only what a lens needs. */
export interface FunctionEntry {
    label: string;
    /** 0-based */
    line: number;
    kind: 'function' | 'method';
    qname?: string;
}

export interface LanguageSupport {
    /** Stable id: 'cpp' | 'typescript' | 'python' | ... */
    readonly id: string;
    /** Lower-case extensions including the dot: ['.ts', '.tsx']. */
    readonly extensions: readonly string[];
    /** VS Code languageIds, for selectors and `when` clauses. */
    readonly languageIds: readonly string[];

    /** Cursor → function. Never invents a symbol. */
    resolveAt(
        document: vscode.TextDocument,
        rel: string,
        line: number,
        column?: number,
    ): Promise<ResolveResult>;

    /** All functions of the document, for the CodeLens list. */
    listFunctions(document: vscode.TextDocument): Promise<FunctionEntry[]>;
}
