// src/cppTarget.ts
// Turning "the cursor is here" into a stable symbol id.
//
// Two sources, in this order:
//   1. the editor's own Document Symbols (cpptools / clangd) — exact, but on a cold
//      IntelliSense database a file may only report its namespaces and classes;
//   2. the definition text at the cursor line — the fallback that keeps a jump from
//      being dropped when (1) cannot see members (cpptools answers `symbols=1` for
//      some headers even minutes after the file is open).
//
// Nothing here parses the project: it only reads the document it was handed.

import * as path from 'path';
import * as vscode from 'vscode';
import { CPP_META } from './core/languages';
import { leafQName, makeTrailSym, QNAME_SEP, shortQName, splitQName } from './core/sym';
import { isCallable } from './core/vocab';

import {
    bareName,
    classOf,
    flattenSymbols,
    focusChain,
    qualifiedName,
    SYMBOL_KIND,
    type FlatSymbol,
} from './lang/focus';
import type { FocusKind, FocusInfo } from './lang/types';

interface SymbolCacheEntry {
    version: number;
    symbols: FlatSymbol[];
}

const COMMAND_SELECTION_KIND = 3;
const RESOLVE_DELAY_MS = 120;

const SAVE_DELAY_MS = 600;
const SYMBOL_RETRY_MS = 250;
/** How often a jump target is re-resolved while cpptools is still filling in members. */
const SYMBOL_ATTEMPTS = 3;

/** Every file this adapter reads; the extension list itself lives in core/languages.ts. */
const CPP_FILE = new RegExp(`\\.(${CPP_META.extensions.map((ext) => ext.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`, 'i');

function clamp(value: number, max: number): number {
    return Math.max(0, Math.min(value, max));
}

/** Read one cfiwv.* boolean setting, tolerating hosts without a configuration API. */
function cfgFlag(key: string, fallback: boolean): boolean {
    try {
        const value = vscode.workspace.getConfiguration('cfiwv').get<boolean>(key);
        return typeof value === 'boolean' ? value : fallback;
    } catch {
        return fallback;
    }
}

/** Last name segment of a focus, with C++ parameters stripped: `setBufferCount`. */
function childShortName(focus: FocusInfo): string | undefined {
    const raw = focus.qname && focus.qname.length > 0 ? focus.qname : focus.label ?? '';
    return cppCallName(raw);
}

/**
 * The identifier an actual C++ call site uses. `FFMedia::ModuleMedia::setBufferCount`
 * is called as `obj->setBufferCount(10)` and `std::make_shared<_Tp, ..._Args>` as
 * `std::make_shared<Thing>(1)`, so the qualification and the template arguments
 * must be removed before searching the parent body.
 */
function cppCallName(raw: string): string | undefined {
    let text = bareName(raw).trim();
    if (text.length === 0) {
        return undefined;
    }
    if (text.startsWith('operator')) {
        return text;
    }
    // Peel template arguments from the inside out: `A<B<int>>` -> `A`.
    for (let pass = 0; pass < 5; pass += 1) {
        const next = text.replace(/<[^<>]*>/g, '');
        if (next === text) {
            break;
        }
        text = next;
    }
    const segments = splitQName(text).filter((part) => part.trim().length > 0);
    const name = segments.length > 0 ? segments[segments.length - 1].trim() : '';
    return name.length > 0 ? name : undefined;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}


/** Identifiers that are followed by `(` but are not the function being defined. */
const NON_FUNCTION_NAMES: ReadonlySet<string> = new Set([
    'if',
    'for',
    'while',
    'switch',
    'catch',
    'return',
    'sizeof',
    'do',
    'else',
    'new',
    'delete',
    'decltype',
    'static_cast',
    'reinterpret_cast',
    'const_cast',
    'dynamic_cast',
    'throw',
    'alignof',
    'noexcept',
    'typeid',
    'assert',
]);

/** Drop comments so a `// foo(` cannot be mistaken for a signature. */
function stripComments(text: string): string {
    return text.replace(/\/\*.*?\*\//g, ' ').replace(/\/\/.*$/, ' ');
}

/** Name declared by a `class X` / `struct X` / `union X` line (skips export macros). */
function classDeclaredBy(text: string): string | undefined {
    const clean = stripComments(text);
    if (/\btemplate\s*</.test(clean) || /\bfriend\b/.test(clean)) {
        return undefined;
    }
    const match = /\b(?:class|struct|union)\b([^:{]*)/.exec(clean);
    if (!match || match[0].includes(';')) {
        // `class Foo;` is a forward declaration, not the definition we are inside.
        return undefined;
    }
    const names = match[1].match(/[A-Za-z_]\w*/g);
    return names && names.length > 0 ? names[names.length - 1] : undefined;
}

/** Last `class X` / `struct X` / `union X` declared above `line`. */
function enclosingClassText(lines: string[], line: number): string | undefined {
    for (let index = line - 1; index >= 0; index -= 1) {
        const name = classDeclaredBy(lines[index] ?? '');
        if (name) {
            return name;
        }
    }
    return undefined;
}

/** Last `namespace X` above `line`. */
function enclosingNamespaceText(lines: string[], line: number): string | undefined {
    for (let index = line - 1; index >= 0; index -= 1) {
        // `using namespace FFMedia;` is not a namespace we are inside of.
        const match = /^\s*(?:inline\s+)?namespace\s+([A-Za-z_]\w*)/.exec(stripComments(lines[index] ?? ''));
        if (match) {
            return match[1];
        }
    }
    return undefined;
}

/**
 * Read the defined function off the source text.
 *
 * cpptools keeps Document Symbols in its IntelliSense database, and for a header it may answer
 * with only the enclosing namespace (no members) and never fill them in — no amount of re-asking
 * helps. The line under the cursor still spells `void setBufferCount(uint16_t bufferCount);`, so
 * take the last `a::b::name(` on the cursor line (and up to two lines above, for wrapped
 * parameter lists) that is not a control keyword, then rebuild the qualified name from the
 * nearest `namespace` / `class` declaration above it.
 */
function signatureFromText(lines: string[], cursorLine: number): { qname: string; line: number } | undefined {
    const pattern = /(?:^|[^\w:])((?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)\s*(?:<[^<>()]*>)?\s*\(/g;
    const nameOnLine = (index: number): string | undefined => {
        const text = stripComments(lines[index] ?? '');
        if (!text.includes('(')) {
            return undefined;
        }
        let name: string | undefined;
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(text)) !== null) {
            // `obj->name(`, `p.name(`, `= Type(...)` and friends are call sites, not a definition.
            const nameStart = match.index + match[0].lastIndexOf(match[1]);
            if (/[=><!.,(+\-*/%&|^?:]$/.test(text.slice(0, nameStart).trimEnd())) {
                continue;
            }
            const candidate = match[1].replace(/\s+/g, '');
            const short = leafQName(candidate) as string;
            if (NON_FUNCTION_NAMES.has(short)) {
                continue;
            }
            name = candidate;
        }
        return name;
    };
    const own = nameOnLine(cursorLine);
    if (own) {
        return { qname: own, line: cursorLine };
    }
    // A wrapped parameter list: the signature line is one or two lines above and the cursor sits
    // on the continuation. Anything else (a `public:` label, a comment, a body line) is not a
    // definition, so do not guess.
    const cursorText = stripComments(lines[cursorLine] ?? '');
    if (cursorText.includes('(') || !/[),]\s*$/.test(cursorText)) {
        return undefined;
    }
    for (let index = cursorLine - 1; index >= Math.max(0, cursorLine - 2); index -= 1) {
        const name = nameOnLine(index);
        if (name) {
            return { qname: name, line: index };
        }
    }
    return undefined;
}

/** Build a hop target from the text under the cursor (used when symbols cannot see members). */
function textFocus(document: vscode.TextDocument, rel: string, cursorLine: number): FocusInfo | undefined {
    const lines: string[] = [];
    for (let index = 0; index < document.lineCount; index += 1) {
        lines.push(document.lineAt(index).text);
    }
    const signature = signatureFromText(lines, cursorLine);
    if (!signature) {
        return undefined;
    }
    const parts = splitQName(signature.qname);
    const name = parts.pop() as string;
    const explicitClass = parts.join(QNAME_SEP);
    const namespace = enclosingNamespaceText(lines, signature.line);
    const className = explicitClass || enclosingClassText(lines, signature.line);
    const prefix: string[] = [];
    if (namespace && !(className && className.startsWith(namespace))) {
        prefix.push(namespace);
    }
    if (className) {
        prefix.push(className);
    }
    const qname = [...prefix, name].join(QNAME_SEP);
    const kind: FocusKind = splitQName(qname).length > 1 ? 'method' : 'function';
    return {
        sym: makeTrailSym(kind, rel, qname),
        label: shortQName(qname),
        qname,
        kind,
        className: className && className.length > 0 ? className : undefined,
        file: rel,
        line: signature.line + 1,
    };
}

/** Where a resolved target came from — surfaced in the canvas tooltip and the log. */
export type TargetSource = 'symbols' | 'text';

export interface ResolvedTarget {
    focus: FocusInfo;
    source: TargetSource;
}

async function readSymbols(document: vscode.TextDocument): Promise<FlatSymbol[]> {
    let raw: unknown;
    try {
        raw = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', document.uri);
    } catch {
        raw = undefined;
    }
    return flattenSymbols(raw);
}

/**
 * Resolve the function the cursor sits in (or the method whose definition line the
 * cursor is on). Returns undefined when the line is neither: callers must then keep
 * their previous state instead of inventing a symbol.
 *
 * `rel` is the file path relative to the workspace root, so the returned id can be
 * stored and matched later.
 */
export async function resolveFunctionAt(
    document: vscode.TextDocument,
    rel: string,
    zeroBasedLine: number,
    zeroBasedColumn?: number,
): Promise<ResolvedTarget | undefined> {
    const line = clamp(zeroBasedLine, Math.max(0, document.lineCount - 1));
    let chain: FlatSymbol[] = [];
    for (let attempt = 0; attempt < SYMBOL_ATTEMPTS; attempt++) {
        chain = focusChain(await readSymbols(document), line);
        const innermost = chain[chain.length - 1];
        const kind = innermost ? SYMBOL_KIND[innermost.kind] ?? 'other' : 'file';
        if (innermost && isCallable(kind)) {
            const qname = qualifiedName(chain);
            return {
                source: 'symbols',
                focus: {
                    sym: makeTrailSym(kind, rel, qname || undefined),
                    label: qname ? shortQName(qname) : path.basename(rel),
                    qname: qname || undefined,
                    kind,
                    className: classOf(chain),
                    file: rel,
                    line: innermost.start + 1,
                },
            };
        }
        // A container-only answer is what cpptools returns while its database warms up;
        // ask again once the provider has had a moment to fill the members in.
        if (!innermost || attempt + 1 >= SYMBOL_ATTEMPTS) {
            break;
        }
        await new Promise((resolve) => setTimeout(resolve, SYMBOL_RETRY_MS * (attempt + 1)));
    }
    const fromText = textFocus(document, rel, line);
    if (fromText && isCallable(fromText.kind)) {
        return { source: 'text', focus: fromText };
    }
    // The cursor is usually *inside* a function body, not on its definition line. When the
    // symbol tree cannot see members, walk the definition lines in the text and pick the
    // nearest one whose braces still enclose the cursor.
    const enclosing = enclosingFunctionAt(document, rel, line, zeroBasedColumn);
    if (enclosing) {
        return { source: 'text', focus: enclosing };
    }
    return undefined;
}

/** `ns::Cls::run` -> `Cls`; a free function has no class. */
function ownerClass(qname: string): string | undefined {
    const parts = splitQName(qname);
    return parts.length >= 2 ? parts[parts.length - 2] : undefined;
}

/**
 * The function whose body contains `zeroBasedLine`, found from the text alone. Used when the
 * editor's symbol tree is blind (cpptools answers `symbols=1` for some headers) so that
 * putting the cursor anywhere inside a function still attaches that function.
 */
export function enclosingFunctionAt(
    document: vscode.TextDocument,
    rel: string,
    zeroBasedLine: number,
    zeroBasedColumn?: number,
): FocusInfo | undefined {
    const line = clamp(zeroBasedLine, Math.max(0, document.lineCount - 1));
    let best: DocumentFunction | undefined;
    for (const candidate of scanDefinitionLines(document)) {
        if (candidate.line <= line) {
            best = candidate;
        } else {
            break;
        }
    }
    if (!best) {
        return undefined;
    }
    // The cursor counts as "on this function" when it sits inside the body (braces still open)
    // or inside the parameter list of a multi-line declaration (parens still open) — the latter
    // is what happens when the cursor is on the 2nd/3rd line of a header member declaration.
    let braces = 0;
    let parens = 0;
    let opened = false;
    for (let i = best.line; i <= line; i += 1) {
        const raw = document.lineAt(i).text;
        const text =
            i === line && typeof zeroBasedColumn === 'number'
                ? raw.slice(0, Math.max(0, zeroBasedColumn) + 1)
                : raw;
        for (const ch of text) {
            if (ch === '{') {
                braces += 1;
                opened = true;
            } else if (ch === '}') {
                braces -= 1;
            } else if (ch === '(') {
                parens += 1;
            } else if (ch === ')') {
                parens = Math.max(0, parens - 1);
            }
        }
    }
    if (!(opened && braces >= 1) && parens < 1) {
        return undefined;
    }
    const kind = splitQName(best.qname).length > 1 ? 'method' : 'function';
    return {
        sym: makeTrailSym(kind, rel, best.qname),
        label: best.label,
        qname: best.qname,
        kind,
        className: ownerClass(best.qname),
        file: rel,
        line: best.line + 1,
    };
}

/** The functions declared in a document, for CodeLens; empty for non-C/C++ files. */
export interface DocumentFunction {
    label: string;
    qname: string;
    line: number;
}

export async function documentFunctions(document: vscode.TextDocument): Promise<DocumentFunction[]> {
    if (!CPP_FILE.test(document.fileName)) {
        return [];
    }
    const functions: DocumentFunction[] = [];
    const seen = new Set<number>();
    for (const symbol of await readSymbols(document)) {
        const kind = SYMBOL_KIND[symbol.kind] ?? 'other';
        if (!isCallable(kind)) {
            continue;
        }
        const qname = symbol.name.trim();
        if (!qname) {
            continue;
        }
        seen.add(symbol.start);
        functions.push({ label: bareName(qname), qname, line: symbol.start });
    }
    // cpptools answers `symbols=1` (a bare namespace) for some headers, and on a cold
    // database it can return nothing at all. When the symbol tree shows no function,
    // recognise definition lines in the text instead, so the lens is still there.
    if (functions.length === 0) {
        for (const found of scanDefinitionLines(document)) {
            if (seen.has(found.line)) {
                continue;
            }
            seen.add(found.line);
            functions.push(found);
        }
    }
    return functions.sort((a, b) => a.line - b.line);
}

/** A line that ends like a declaration/definition rather than a statement. */
const DEFINITION_TAIL = /(?:\{|;|\)|,)$/;
const STATEMENT_START = /^(?:if|for|while|switch|catch|return|else|do|new|delete|throw|case|typename|using|typedef)\b/;

/**
 * Best-effort scan for function definition/declaration lines, used only when the editor's
 * symbol tree cannot see any function in this document. It reuses the same signature rule
 * as the jump fallback (`signatureFromText`), which is what keeps call sites such as
 * `src->setBufferCount(10);` from being reported as definitions.
 */
function scanDefinitionLines(document: vscode.TextDocument): DocumentFunction[] {
    const lines: string[] = [];
    let inBlockComment = false;
    for (let i = 0; i < document.lineCount; i += 1) {
        let line = document.lineAt(i).text;
        if (inBlockComment) {
            const end = line.indexOf('*/');
            if (end < 0) {
                lines.push('');
                continue;
            }
            line = ' '.repeat(end + 2) + line.slice(end + 2);
            inBlockComment = false;
        }
        const open = line.indexOf('/*');
        if (open >= 0) {
            const close = line.indexOf('*/', open + 2);
            if (close < 0) {
                line = line.slice(0, open);
                inBlockComment = true;
            } else {
                line = line.slice(0, open) + ' ' + line.slice(close + 2);
            }
        }
        const slashes = line.indexOf('//');
        if (slashes >= 0) {
            line = line.slice(0, slashes);
        }
        lines.push(line);
    }

    const found: DocumentFunction[] = [];
    const used = new Set<number>();
    for (let i = 0; i < lines.length; i += 1) {
        const text = lines[i];
        if (!text || text.indexOf('(') < 0) {
            continue;
        }
        const trimmed = text.trim();
        if (!DEFINITION_TAIL.test(trimmed) || STATEMENT_START.test(trimmed)) {
            continue;
        }
        const signature = signatureFromText(lines, i);
        if (!signature || used.has(signature.line)) {
            continue;
        }
        // A bare call statement (`ff_error("...");`) starts with the callee itself and ends
        // with `);`. A declaration/definition puts something in front of the name
        // (`void f(...)`, `static int f(...)`, `Cls::f(...)`), so this rules calls out.
        const first = /^[A-Za-z_]\w*/.exec(trimmed)?.[0];
        if (first && bareName(first) === bareName(shortQName(signature.qname))) {
            continue;
        }
        const label = bareName(shortQName(signature.qname));
        if (!label) {
            continue;
        }
        used.add(signature.line);
        found.push({ label, qname: signature.qname, line: signature.line });
    }
    return found;
}

export { CPP_FILE };


