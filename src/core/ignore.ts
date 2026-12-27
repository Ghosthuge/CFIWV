// src/core/ignore.ts
//
// .gitignore support for the headless scanner. A large workspace is dominated by
// files git would never show you (build output, tmp/, generated code); indexing
// them is pure waste and is what made the first "open the whole SDK" attempt
// crawl. The scanner therefore honours the ignore rules itself instead of
// shelling out to `git check-ignore` (the workspace root is often not a git
// work tree, e.g. ~/project).
//
// Semantics implemented (the useful subset of gitignore(5)):
//   * a rules file applies to its own directory and below
//   * when several rules match one path the LAST one wins; `!pattern` re-includes
//   * a pattern without a slash matches the basename at any depth
//   * a pattern with a slash is anchored at the rules file's directory
//   * a trailing `/` matches directories only
//   * `*`, `?`, `**` and `[...]` behave like git
//
// Directories are pruned, so a `!` re-include inside an ignored directory is not
// honoured — git has the same limitation unless the parent itself is re-included.

export type IgnoreKind = 'ignore' | 'reinclude';

export interface IgnoreRule {
    kind: IgnoreKind;
    /** matches the repo-relative path (posix separators) */
    regex: RegExp;
    dirOnly: boolean;
    /** directory the rules file lives in (repo-relative, '' for the root) */
    base: string;
    /** the original line, for diagnostics */
    line: string;
}

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

function escapeChar(ch: string): string {
    return REGEX_SPECIAL.test(ch) ? `\\${ch}` : ch;
}

/**
 * Translate the body of a gitignore pattern into a regex fragment. `**\/` may
 * match nothing, a trailing `/**` matches everything below, `*` and `?` never
 * cross a `/`.
 */
export function translateGitignorePattern(pattern: string): string {
    let out = '';
    let brace = 0;
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === '\\' && i + 1 < pattern.length) {
            out += escapeChar(pattern[++i]);
            continue;
        }
        if (ch === '*') {
            if (pattern[i + 1] === '*') {
                i++;
                if (pattern[i + 1] === '/') {
                    i++;
                    out += '(?:.*/)?';
                } else if (i === pattern.length - 1) {
                    // trailing `/**`
                    out += '.*';
                } else {
                    out += '.*';
                }
            } else {
                out += '[^/]*';
            }
            continue;
        }
        if (ch === '?') {
            out += '[^/]';
            continue;
        }
        if (ch === '[') {
            // pass a character class through, converting a leading `!` to `^`
            let cls = '[';
            let j = i + 1;
            if (pattern[j] === '!' || pattern[j] === '^') {
                cls += '^';
                j++;
            }
            if (pattern[j] === ']') {
                cls += '\\]';
                j++;
            }
            for (; j < pattern.length; j++) {
                const c = pattern[j];
                if (c === ']') break;
                cls += c === '\\' ? '\\\\' : c;
            }
            out += `${cls}]`;
            i = j;
            continue;
        }
        if (ch === '{') {
            brace++;
            out += '(?:';
            continue;
        }
        if (ch === '}' && brace > 0) {
            brace--;
            out += ')';
            continue;
        }
        if (ch === ',' && brace > 0) {
            out += '|';
            continue;
        }
        out += escapeChar(ch);
    }
    return out;
}

/** Build the matcher for one rules line. Returns undefined for blank/comment lines. */
export function parseIgnoreRule(base: string, rawLine: string): IgnoreRule | undefined {
    let line = rawLine;
    if (line.length === 0 || line.startsWith('#')) return undefined;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    // trailing spaces are insignificant unless escaped with a backslash
    line = line.replace(/(?<!\\)\s+$/, '');
    if (line === '') return undefined;

    let kind: IgnoreKind = 'ignore';
    if (line.startsWith('!')) {
        kind = 'reinclude';
        line = line.slice(1);
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
        line = line.slice(1);
    }
    if (line === '') return undefined;

    let dirOnly = false;
    if (line.endsWith('/')) {
        dirOnly = true;
        line = line.slice(0, -1);
    }
    if (line === '') return undefined;

    const anchored = line.startsWith('/');
    const body = anchored ? line.slice(1) : line;
    const hasSlash = body.includes('/');
    const prefix = base === '' ? '' : `${body_escape(base)}/`;
    const regex = hasSlash || anchored
        ? new RegExp(`^${prefix}${translateGitignorePattern(body)}$`)
        : new RegExp(`^${prefix}(?:.*/)?${translateGitignorePattern(body)}$`);
    return { kind, regex, dirOnly, base, line: rawLine };
}

function body_escape(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Ordered rule set. `addFile` is called as the scanner enters each directory, so
 * deeper rules are appended after the parent ones — which is exactly the
 * precedence git gives them (last match wins).
 */
export class IgnoreMatcher {
    private rules: IgnoreRule[] = [];
    /** files already read, so a directory visited twice is not parsed twice */
    private seen = new Set<string>();

    /** Read `<dirAbs>/.gitignore`, tagging rules with `baseRel`. Missing file is fine. */
    addFile(dirAbs: string, baseRel: string, read: (file: string) => string | undefined): void {
        const file = `${dirAbs.replace(/\\/g, '/')}/.gitignore`;
        this.addRulesFile(file, baseRel, read);
    }

    /** Read one rules file at an arbitrary path (used for `.git/info/exclude`). */
    addRulesFile(fileAbs: string, baseRel: string, read: (file: string) => string | undefined): void {
        const file = fileAbs.replace(/\\/g, '/');
        if (this.seen.has(file)) return;
        this.seen.add(file);
        const text = read(file);
        if (text !== undefined) this.addLines(baseRel, text);
    }

    addLines(base: string, text: string): void {
        for (const rawLine of text.split('\n')) {
            const rule = parseIgnoreRule(base.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''), rawLine);
            if (rule) this.rules.push(rule);
        }
    }

    /** True when the rules mark `relPath` as ignored (directory pruning happens in scan.ts). */
    isIgnored(relPath: string, isDir: boolean): boolean {
        const rel = relPath.replace(/\\/g, '/');
        let ignored = false;
        for (const rule of this.rules) {
            if (rule.base !== '' && rel !== rule.base && !rel.startsWith(`${rule.base}/`)) continue;
            if (rule.dirOnly && !isDir) continue;
            if (rule.regex.test(rel)) ignored = rule.kind === 'ignore';
        }
        return ignored;
    }

    get size(): number {
        return this.rules.length;
    }

    /** Rule count per rules file, for `cfiwv doctor`. */
    sources(): string[] {
        return [...this.seen].sort();
    }
}
