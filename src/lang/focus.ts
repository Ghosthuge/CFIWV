// src/lang/focus.ts
// Helpers over the editor's DocumentSymbol tree: flatten the two shapes a provider may answer
// with, find the chain around a line, and turn that chain into the qualified name / class a
// symbol id is built from. Both adapters build on this module.
//
// The name cleaning is C++-shaped on purpose (`bareName` keeps `operator…` whole and drops a
// parameter list, `qualifiedName` skips `(anonymous…)` scopes): those are the only spellings a
// DocumentSymbol tree produces them for, and a provider that never emits them is unaffected.

import * as vscode from 'vscode';

import { QNAME_SEP } from '../core/sym';
import type { FocusKind } from './types';

export interface FlatSymbol {
    name: string;
    kind: number;
    start: number;
    end: number;
    parent?: number;
    definition?: number;
}

// vscode.SymbolKind values (raw numbers: the smoke-test mock has no enum).
export const SYMBOL_KIND: Record<number, FocusKind> = {
    0: 'file',
    1: 'namespace',
    2: 'namespace',
    3: 'namespace',
    4: 'class',
    5: 'method',
    6: 'field',
    7: 'field',
    8: 'method',
    9: 'enum',
    10: 'class',
    11: 'function',
    14: 'other',
    21: 'field',
    22: 'struct',
    23: 'other',
    24: 'function',
};

/** Strip a parameter list so the symbol anchor survives signature edits. */
export function bareName(name: string): string {
    const trimmed = name.trim();
    if (trimmed.startsWith('operator')) {
        return trimmed;
    }
    return trimmed.replace(/\s*\(.*$/, '');
}

/** Normalise DocumentSymbol[] (nested) or SymbolInformation[] (flat) into a preorder list. */
export function flattenSymbols(raw: unknown): FlatSymbol[] {
    const out: FlatSymbol[] = [];
    if (!Array.isArray(raw)) {
        return out;
    }
    const visitDocumentSymbol = (node: Record<string, unknown>): void => {
        const range = node.range as { start?: { line?: number }; end?: { line?: number } } | undefined;
        if (!range) {
            return;
        }
        const index = out.length;
        out.push({
            name: typeof node.name === 'string' ? node.name : '',
            kind: typeof node.kind === 'number' ? node.kind : 0,
            start: range.start?.line ?? 0,
            definition: (node.selectionRange as vscode.Range | undefined)?.start?.line,
            end: range.end?.line ?? range.start?.line ?? 0,
        });
        const children = node.children;
        if (Array.isArray(children)) {
            const before = index;
            for (const child of children) {
                if (child && typeof child === 'object') {
                    visitDocumentSymbol(child as Record<string, unknown>);
                }
            }
            for (let i = before + 1; i < out.length; i += 1) {
                if (out[i].parent === undefined) {
                    out[i].parent = index;
                }
            }
        }
    };
    const first = raw[0] as Record<string, unknown> | undefined;
    // DocumentSymbol carries `range`; SymbolInformation carries `location`.
    // A flat list of top-level functions has no `children`, so `children`
    // alone cannot tell the two shapes apart.
    const hierarchical = Boolean(
        first && typeof first === 'object' && 'range' in first && !('location' in first),
    );
    if (hierarchical) {
        for (const node of raw) {
            if (node && typeof node === 'object') {
                visitDocumentSymbol(node as Record<string, unknown>);
            }
        }
        return out;
    }
    // SymbolInformation: preorder-ish; rebuild nesting from ranges.
    for (const item of raw) {
        const record = item as Record<string, unknown>;
        const location = record.location as { range?: { start?: { line?: number }; end?: { line?: number } } } | undefined;
        const direct = record.range as { start?: { line?: number }; end?: { line?: number } } | undefined;
        const range = location?.range ?? direct;
        out.push({
            name: typeof record.name === 'string' ? record.name : '',
            kind: typeof record.kind === 'number' ? record.kind : 0,
            start: range?.start?.line ?? 0,
            end: range?.end?.line ?? range?.start?.line ?? 0,
        });
    }
    const stack: number[] = [];
    for (let i = 0; i < out.length; i += 1) {
        while (stack.length > 0 && out[stack[stack.length - 1]].end < out[i].start) {
            stack.pop();
        }
        if (stack.length > 0) {
            out[i].parent = stack[stack.length - 1];
        }
        stack.push(i);
    }
    return out;
}

export function chainOf(symbols: FlatSymbol[], index: number): FlatSymbol[] {
    const chain: FlatSymbol[] = [];
    let cursor: number | undefined = index;
    const guard = new Set<number>();
    while (cursor !== undefined && !guard.has(cursor)) {
        guard.add(cursor);
        chain.unshift(symbols[cursor]);
        cursor = symbols[cursor].parent;
    }
    return chain;
}

export function focusChain(symbols: FlatSymbol[], line: number): FlatSymbol[] {
    let best: number | undefined;
    let nearest: number | undefined;
    for (let i = 0; i < symbols.length; i += 1) {
        const symbol = symbols[i];
        if (symbol.start <= line && symbol.end >= line) {
            if (best === undefined || symbol.end - symbol.start < symbols[best].end - symbols[best].start) {
                best = i;
            }
        } else if (symbol.start <= line) {
            if (nearest === undefined || symbol.start > symbols[nearest].start) {
                nearest = i;
            }
        }
    }
    const index = best ?? nearest;
    return index === undefined ? [] : chainOf(symbols, index);
}

export function qualifiedName(chain: FlatSymbol[]): string {
    return chain
        .map((symbol) => bareName(symbol.name))
        .filter((name) => name.length > 0 && !/^\(anonymous/i.test(name))
        .join(QNAME_SEP);
}

export function classOf(chain: FlatSymbol[]): string | undefined {
    let index = -1;
    for (let i = 0; i < chain.length; i += 1) {
        const kind = SYMBOL_KIND[chain[i].kind];
        if (kind === 'class' || kind === 'struct' || kind === 'enum') {
            index = i;
        }
    }
    if (index < 0) {
        return undefined;
    }
    const name = chain
        .slice(0, index + 1)
        .map((symbol) => bareName(symbol.name))
        .filter((part) => part.length > 0)
        .join(QNAME_SEP);
    return name || undefined;
}

export interface DefinitionTarget {
    file: string;
    line: number;
}

/**
 * Where the symbol under the caret is defined, according to the language provider. Attaching
 * from inside a call (`src->init()`) must land on the callee, not on the enclosing function, so
 * the panel asks the provider first and only falls back to the enclosing function.
 */
export async function definitionAt(
    document: vscode.TextDocument,
    position: vscode.Position,
): Promise<DefinitionTarget | undefined> {
    let result: unknown;
    try {
        result = await vscode.commands.executeCommand(
            'vscode.executeDefinitionProvider',
            document.uri,
            position,
        );
    } catch {
        return undefined;
    }
    if (!Array.isArray(result) || result.length === 0) {
        return undefined;
    }
    for (const entry of result) {
        const record = entry as {
            targetUri?: vscode.Uri;
            targetRange?: vscode.Range;
            uri?: vscode.Uri;
            range?: vscode.Range;
        };
        const uri = record.targetUri ?? record.uri;
        const range = record.targetRange ?? record.range;
        if (uri && range) {
            return { file: uri.fsPath, line: range.start.line };
        }
    }
    return undefined;
}
