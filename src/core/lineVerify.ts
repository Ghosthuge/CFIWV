// src/core/lineVerify.ts
// Three-tier line verification for file:line annotations in groups.yaml.
// Tier 1: pure Node fs scan — reads the file and requires the symbol name on the annotated line.
//         Catches both "name not in file" (missing) and "line points at another place" (wrong-line);
//         works for any language.
// Tier 2: IR-authoritative — uses the static fact table (cfiwv index) if available.
//         More precise (knows overloads, mangled names) but requires a prior `cfiwv index`.
// Tier 3: tree-sitter — parses the file with tree-sitter for exact AST matching.
//         Async init, C/C++ only, marginal gain over Tier 2. Deferred (not implemented here).
//
// The verifier returns a report per symbol: ok, missing, wrong-line, no-evidence or file-not-found.
// `wrong-line` carries the nearest matching occurrence as `suggestion`; a nearby hit is **not**
// accepted as `ok` (the old ±window search let an off-by-one line pass as 59/59).

import * as fs from 'fs';
import * as path from 'path';

export interface LineVerifyResult {
    sym: string;
    file: string;
    line: number;
    status: 'ok' | 'missing' | 'wrong-line' | 'file-not-found' | 'no-evidence';
    suggestion?: { line: number; context: string };
    detail?: string;
}

export interface LineVerifyOptions {
    tier?: 1 | 2;
    /**
     * Kept for callers that previously passed a search window. It only affects which
     * occurrence is suggested first (nearer to the annotated line); it never upgrades a
     * miss on the annotated line to `ok`.
     */
    contextLines?: number;
}

/**
 * Verify that each symbol's file:line points to real code.
 * Tier 1 (default): the annotated line itself must contain the symbol name.
 * Tier 2: use the IR (static fact table) if available; currently reports no-evidence.
 */
export function verifyLines(
    root: string,
    symbols: Array<{ sym: string; file?: string; line?: number }>,
    options: LineVerifyOptions = {},
): LineVerifyResult[] {
    const tier = options.tier ?? 1;
    const contextLines = options.contextLines ?? 10;
    const results: LineVerifyResult[] = [];
    // Keep one file in memory at a time while checking every symbol in it.
    const byFile = new Map<string, number[]>();

    for (const [index, sym] of symbols.entries()) {
        if (!sym.file || !sym.line || !Number.isSafeInteger(sym.line) || sym.line < 1) {
            results[index] = { sym: sym.sym, file: sym.file ?? '', line: 0, status: 'no-evidence' };
            continue;
        }
        const absFile = path.join(root, sym.file);
        const indexes = byFile.get(absFile) ?? [];
        indexes.push(index);
        byFile.set(absFile, indexes);
    }
    for (const [file, indexes] of byFile) {
        let lines: string[] | undefined;
        try {
            lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
        } catch {
            // Report every affected symbol below.
        }
        for (const index of indexes) {
            const { sym, file: rel, line } = symbols[index];
            const point = { sym, file: rel!, line: line! };
            if (!lines) results[index] = { ...point, status: 'file-not-found' };
            else if (tier === 2) results[index] = { ...point, status: 'no-evidence', detail: 'tier 2 (IR lookup) not yet implemented' };
            else results[index] = verifyTier1(lines, point, contextLines);
        }
    }
    return results;
}

function verifyTier1(lines: string[], sym: { sym: string; file: string; line: number }, contextLines: number): LineVerifyResult {
    const annotatedLine = sym.line;
    if (annotatedLine < 1 || annotatedLine > lines.length) {
        return { sym: sym.sym, file: sym.file, line: annotatedLine, status: 'wrong-line', detail: 'line out of range' };
    }
    // Extract the symbol name from the id (e.g., "function:src/foo.c:bar" → "bar").
    const name = extractSymbolName(sym.sym);
    if (!name) {
        return { sym: sym.sym, file: sym.file, line: annotatedLine, status: 'no-evidence', detail: 'cannot extract name from id' };
    }
    // Exact line first: only the annotated line counts as evidence.
    if (lineHasName(lines[annotatedLine - 1], name)) {
        return { sym: sym.sym, file: sym.file, line: annotatedLine, status: 'ok' };
    }
    // Not on the annotated line. Find the nearest occurrence as a suggestion, preferring
    // one inside the old search window so a nearby declaration wins over a distant call site.
    const near = nearestOccurrence(lines, name, annotatedLine, contextLines);
    const suggestion = near ?? nearestOccurrence(lines, name, annotatedLine, Infinity);
    if (suggestion) {
        return {
            sym: sym.sym,
            file: sym.file,
            line: annotatedLine,
            status: 'wrong-line',
            suggestion,
            detail: `annotated line ${annotatedLine} does not mention "${name}" (nearest: ${suggestion.line})`,
        };
    }
    return { sym: sym.sym, file: sym.file, line: annotatedLine, status: 'missing', detail: `name "${name}" not found in file` };
}

function lineHasName(lineText: string, name: string): boolean {
    return lineText.includes(name);
}

function nearestOccurrence(
    lines: string[],
    name: string,
    annotatedLine: number,
    window: number,
): { line: number; context: string } | undefined {
    let best: { line: number; context: string } | undefined;
    for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        if (Number.isFinite(window) && Math.abs(lineNo - annotatedLine) > window) continue;
        if (!lineHasName(lines[i], name)) continue;
        if (!best || Math.abs(lineNo - annotatedLine) < Math.abs(best.line - annotatedLine)) {
            best = { line: lineNo, context: lines[i].trim().slice(0, 80) };
        }
    }
    return best;
}

function extractSymbolName(sym: string): string | null {
    // Symbol ids are typically "kind:path:name" or "kind:file:name". Extract the last segment.
    const parts = sym.split(':');
    if (parts.length < 2) return null;
    const name = parts[parts.length - 1] || null;
    return name ? name.replace(/\(.*$/, '').trim() : null;
}

/**
 * Suggest corrections for wrong-line results. Returns a map of sym → suggested line.
 * Used by canvas-check --fix-lines to print a patch or apply it.
 */
export function suggestFixes(results: LineVerifyResult[]): Map<string, { line: number; context: string }> {
    const fixes = new Map<string, { line: number; context: string }>();
    for (const r of results) {
        if (r.status === 'wrong-line' && r.suggestion) {
            fixes.set(r.sym, r.suggestion);
        }
    }
    return fixes;
}
