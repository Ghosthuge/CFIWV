// src/lang/typescript.ts
// TypeScript / JavaScript adapter — provider-only, deliberately.
//
// The C++ adapter (../cppTarget.ts) has to read definition text as a fallback, because
// cpptools answers `symbols=1` for some headers long after the file is open. That reason
// does not exist here: the TS Server is an in-process, always-warm provider, so this
// adapter trusts the editor's Document Symbol tree completely and never guesses a symbol
// from text — the failure reasons of the contract (`no-provider`, `provider-error`,
// `not-a-function`) are reported as-is (ADR D3: no text fallback in the provider path).
//
// One TS-specific quirk is handled: an arrow function assigned to a binding is reported as
// `Variable` (12) or `Constant` (13), not `Function` (11). Those two kinds are accepted
// *inside this adapter only* and treated as functions; the shared `SYMBOL_KIND` table
// stays language-neutral.

import * as path from 'path';
import * as vscode from 'vscode';
import { TYPESCRIPT_META } from '../core/languages';
import { shortQName, splitQName } from '../core/sym';
import { classOf, flattenSymbols, focusChain, qualifiedName, SYMBOL_KIND } from './focus';
import { symbolId } from './symbols';
import type { FlatSymbol } from './focus';
import type { FunctionEntry, LanguageSupport, ResolveResult } from './types';

/** `vscode.SymbolKind.Variable` / `.Constant` — where TS reports arrow functions. */
const TS_VARIABLE = 12;
const TS_CONSTANT = 13;

/** How many lines of a binding's initializer we look at to tell an arrow function from data. */
const ARROW_SCAN_LINES = 40;

/** `const f = () => …` / `const f = function () { … }` but not `const x = 42`. */
const CALLABLE_BINDING = /=>|\bfunction\b/;

/** The callable kind this adapter sees for a raw `vscode.SymbolKind`, if any. */
function callableKind(rawKind: number): 'function' | 'method' | undefined {
    const mapped = SYMBOL_KIND[rawKind];
    if (mapped === 'function' || mapped === 'method') {
        return mapped;
    }
    if (rawKind === TS_VARIABLE || rawKind === TS_CONSTANT) {
        return 'function';
    }
    return undefined;
}

/** Only a function/method/arrow binding may become a focus; everything else is refused. */
function isCallableSymbol(symbol: FlatSymbol): boolean {
    return callableKind(symbol.kind) !== undefined;
}

type SymbolRead = { status: 'ok'; raw: unknown } | { status: 'provider-error' };

async function readSymbols(document: vscode.TextDocument): Promise<SymbolRead> {
    try {
        const raw = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', document.uri);
        return { status: 'ok', raw };
    } catch {
        return { status: 'provider-error' };
    }
}

function clampLine(document: vscode.TextDocument, line: number): number {
    const last = Math.max(0, document.lineCount - 1);
    const value = Number.isFinite(line) ? Math.trunc(line) : 0;
    return Math.max(0, Math.min(value, last));
}

/** `Cls::method` with a class in the chain — otherwise a plain function (contract, step 6). */
function focusKindOf(qname: string, className: string | undefined): 'function' | 'method' {
    return splitQName(qname).length > 1 && className !== undefined ? 'method' : 'function';
}

/**
 * A `Variable`/`Constant` symbol is a callable only when its initializer is one:
 * `const handler = (e) => …` and `const handler = function () { … }` qualify, while
 * `const count = 0` or an object literal full of data do not. Without this check every
 * module-level constant would show up as a function in the CodeLens list. The window is
 * bounded so a huge object literal cannot make listing a document expensive; a `=>` in a
 * trailing comment can still slip through, which only costs a spurious lens entry.
 */
function isCallableBinding(document: vscode.TextDocument, symbol: FlatSymbol): boolean {
    const last = Math.min(symbol.end, symbol.start + ARROW_SCAN_LINES, document.lineCount - 1);
    for (let i = Math.max(0, symbol.start); i <= last; i += 1) {
        if (CALLABLE_BINDING.test(document.lineAt(i).text)) {
            return true;
        }
    }
    return false;
}

export const typescriptSupport: LanguageSupport = {
    id: TYPESCRIPT_META.id,
    extensions: TYPESCRIPT_META.extensions,
    languageIds: TYPESCRIPT_META.languageIds,

    async resolveAt(
        document: vscode.TextDocument,
        rel: string,
        line: number,
        column?: number,
    ): Promise<ResolveResult> {
        // Document symbols are line-granular: a column only matters to a text fallback,
        // and this adapter has none (ADR D3).
        void column;

        const read = await readSymbols(document);
        if (read.status === 'provider-error') {
            return { reason: 'provider-error' };
        }
        const raw = read.raw;
        if (!Array.isArray(raw)) {
            return { reason: 'no-provider' };
        }
        if (raw.length === 0) {
            return { reason: 'not-a-function' };
        }

        const flat = flattenSymbols(raw);
        const chain = focusChain(flat, clampLine(document, line));
        const innermost = chain[chain.length - 1];
        if (!innermost || !isCallableSymbol(innermost)) {
            return { reason: 'not-a-function' };
        }
        // `const count = 42` is reported as a Variable too: only accept it when the initializer
        // is actually a function. Provider-first still holds — no symbol is invented from text.
        if (
            (innermost.kind === TS_VARIABLE || innermost.kind === TS_CONSTANT) &&
            !isCallableBinding(document, innermost)
        ) {
            return { reason: 'not-a-function' };
        }

        const qname = qualifiedName(chain);
        const className = classOf(chain);
        const kind = focusKindOf(qname, className);
        return {
            source: 'symbols',
            focus: {
                sym: symbolId(kind, rel, qname ? splitQName(qname) : undefined),
                label: qname ? shortQName(qname) : path.basename(rel),
                qname: qname || undefined,
                kind,
                className,
                file: rel,
                line: innermost.start + 1,
            },
        };
    },

    async listFunctions(document: vscode.TextDocument): Promise<FunctionEntry[]> {
        const read = await readSymbols(document);
        if (read.status !== 'ok' || !Array.isArray(read.raw)) {
            return [];
        }
        const flat = flattenSymbols(read.raw);
        const entries: FunctionEntry[] = [];
        const seen = new Set<number>();
        for (const symbol of flat) {
            if (!isCallableSymbol(symbol)) {
                continue;
            }
            // A plain `Variable`/`Constant` is data, not a function: a lens for it would be
            // noise, and the binding check is what keeps arrow functions out of that group.
            if (
                (symbol.kind === TS_VARIABLE || symbol.kind === TS_CONSTANT) &&
                !isCallableBinding(document, symbol)
            ) {
                continue;
            }
            if (seen.has(symbol.start)) {
                continue;
            }
            // Walk the ancestors from the symbol's own line, so a method is listed as
            // `Cls::method` rather than by its bare name.
            const chain = focusChain(flat, symbol.start);
            const qname = qualifiedName(chain);
            if (!qname) {
                // An anonymous function expression has no stable qname to anchor a lens on.
                continue;
            }
            seen.add(symbol.start);
            entries.push({
                label: shortQName(qname),
                line: symbol.start,
                kind: focusKindOf(qname, classOf(chain)),
                qname,
            });
        }
        return entries.sort((a, b) => a.line - b.line);
    },
};
