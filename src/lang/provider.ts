import * as vscode from 'vscode';
import { chainOf, classOf, flattenSymbols, qualifiedName, SYMBOL_KIND } from './focus';
import { shortQName, splitQName } from '../core/sym';
import { symbolId } from './symbols';
import type { FunctionEntry, LanguageSupport } from './types';

type Meta = Pick<LanguageSupport, 'id' | 'extensions' | 'languageIds'>;
type Entry = FunctionEntry & { start: number; end: number; qname: string; className?: string };

// For languages with standard VS Code document symbols. Only an actual containing
// function qualifies. Selecting a blank line must not attach the previous function.
async function symbols(document: vscode.TextDocument): Promise<Entry[] | undefined> {
    const raw = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', document.uri);
    if (!Array.isArray(raw)) return;
    const flat = flattenSymbols(raw);
    const entries: Entry[] = [];
    flat.forEach((symbol, i) => {
        const kind = SYMBOL_KIND[symbol.kind];
        if (kind !== 'function' && kind !== 'method') return;
        const chain = chainOf(flat, i);
        const qname = qualifiedName(chain);
        if (!symbol.name.trim() || !qname) return;
        const { start, end } = symbol;
        const line = symbol.definition ?? start;
        if (line < start || line > end || line >= document.lineCount) return;
        const parent = SYMBOL_KIND[chain.at(-2)?.kind ?? -1];
        entries.push({
            start,
            end,
            line,
            qname,
            className: classOf(chain),
            label: shortQName(qname),
            kind: parent === 'class' ? 'method' : kind,
        });
    });
    return entries;
}

export function symbolSupport(meta: Meta): LanguageSupport {
    return {
        ...meta,
        async listFunctions(document) {
            return (await symbols(document).catch(() => undefined)) ?? [];
        },
        async resolveAt(document, rel, line) {
            let entries;
            try {
                entries = await symbols(document);
            } catch {
                return { reason: 'provider-error' };
            }
            if (!entries) return { reason: 'no-provider' };
            const hit = entries
                .filter((e) => e.start <= line && line <= e.end)
                .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
            if (!hit) return { reason: 'not-a-function' };
            const { kind, label, qname, className } = hit;
            return {
                source: 'symbols',
                focus: {
                    sym: symbolId(kind, rel, splitQName(qname)),
                    label,
                    qname,
                    className,
                    kind,
                    file: rel,
                    line: hit.line + 1,
                },
            };
        },
    };
}
