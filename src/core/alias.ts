// src/core/alias.ts
// `.cfiwv/aliases.yaml` — short names for symbol ids.
//
// A symbol id is `<kind>:<rel file>[:<qname>]` — a few dozen characters in a small tree
// (36 here), ~96 in a real kernel tree — and the authored map files repeat it everywhere:
// nodes, symbols keys, group members, edge endpoints, scene syms, view nodes. Measured on
// this repository's own map, ids are 45% of the characters an author has to write — and
// every repetition is a chance to mistype a path.
//
// So a map may write `$ext.activate` instead. The table is the single place the long id
// lives; expansion happens at the raw-YAML boundary of every loader (groups, fragments,
// scenes v1/v2, views), which is why no field can be forgotten: the whole document is
// walked, keys included.
//
// How much it saves is arithmetic, not a rule of thumb. One table entry costs
// `len(name) + len(id) + 3` characters (the key, the value, and the `: ` + newline around
// them) and every use saves `len(id) - len(name) - 1` (the id minus the `$name` that replaces
// it), so an alias pays for itself as soon as
//
//     uses >= (len(name) + len(id) + 3) / (len(id) - len(name) - 1)
//
// For a 96-character kernel id and a 14-character name that is 113 / 81 = 1.4 — the *second*
// use already wins. So the rule is: **any id you will write twice gets an alias**, and the
// default threshold of `cfiwv map alias suggest` is 2. (The old "quote it 3+ times" advice
// was calibrated to 36-character ids, where the same arithmetic gives 53 / 21 = 2.5; it is
// simply wrong for the long ids a real kernel map carries.) `alias suggest` computes the
// threshold from the ids it actually finds instead of trusting either number.
//
// Deliberate limits:
//   - read-side only. The writers still emit full ids, so an alias can never be baked into
//     a file the tool rewrites, and deleting the table can never orphan an id the tool
//     wrote. groups.yaml is already rewritten wholesale by the canvas (comments included),
//     so an alias there survives until the next canvas save and then becomes a full id —
//     a graceful, lossless change of style. That invariant is load-bearing, so it is *not*
//     inverted: getting `$name` back into the files is the explicit, idempotent
//     `cfiwv map alias apply` (a text-level reverse rewrite, dry run unless `--write`),
//     never something a save does behind the author's back.
//   - `local/layout.json` and `local/view.json` are never rewritten by `alias apply`:
//     `layout.ts` / `view.ts` parse them with `JSON.parse` and resolve nothing, so a `$name`
//     written there would not expand and the canvas would silently lose the coordinate.
//     They key by the raw id and stay that way.
//   - no chaining: an alias may not name another alias.
//   - the sigil is reserved. Expansion is total on purpose (a field nobody remembered to
//     list would otherwise be the one that breaks), so a note or label that happens to be
//     exactly `$name` is expanded too. Nothing in the map vocabulary starts with `$`, so
//     this costs nothing in practice.
//   - an unknown `$name` is left exactly as it is, so it stays visible as a broken id
//     instead of silently disappearing; `validateMapFiles` reports it as ALIAS-UNKNOWN.

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

export const ALIASES_SCHEMA = 'cfiwv-aliases/1';
export const ALIASES_FILE = 'aliases.yaml';

/**
 * A name in the table: letters, digits, `_`, `-` and `.`, never starting with a digit.
 * `$100` is therefore not a token, and a YAML plain scalar starting with `$` needs no
 * quoting.
 */
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const TOKEN = /^\$([A-Za-z_][A-Za-z0-9_.-]*)$/;

export interface AliasIssue {
    code: string;
    severity: 'error' | 'warn';
    detail: string;
    /** Root-relative POSIX path, when the issue points at a file. */
    file?: string;
}

export interface AliasDoc {
    /** alias name (without the `$`) -> symbol id. */
    table: Map<string, string>;
    issues: AliasIssue[];
}

export function aliasesPath(root: string): string {
    return path.join(root, '.cfiwv', ALIASES_FILE);
}

/** The name of a `$token` string, or undefined when the string is not one. */
export function aliasName(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const match = TOKEN.exec(value.trim());
    return match ? match[1] : undefined;
}

export function isAliasToken(value: unknown): boolean {
    return aliasName(value) !== undefined;
}

/**
 * Load the table. A missing file is a normal map (no aliases, no issues); a broken one is
 * reported and yields an empty table rather than throwing.
 */
export function loadAliases(root: string): AliasDoc {
    const file = aliasesPath(root);
    const table = new Map<string, string>();
    const issues: AliasIssue[] = [];
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return { table, issues };
    }
    let raw: unknown;
    try {
        raw = yaml.load(text);
    } catch (error) {
        const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
        issues.push({ code: 'ALIAS-YAML', severity: 'error', detail: `解析失败：${message}`, file: `.cfiwv/${ALIASES_FILE}` });
        return { table, issues };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        issues.push({ code: 'ALIAS-SCHEMA', severity: 'error', detail: '顶层必须是对象', file: `.cfiwv/${ALIASES_FILE}` });
        return { table, issues };
    }
    const doc = raw as Record<string, unknown>;
    if (doc.schema !== ALIASES_SCHEMA) {
        issues.push({
            code: 'ALIAS-SCHEMA',
            severity: 'error',
            detail: `schema 必须是 ${ALIASES_SCHEMA}（收到 ${JSON.stringify(doc.schema)}）`,
            file: `.cfiwv/${ALIASES_FILE}`,
        });
        return { table, issues };
    }
    const aliases = doc.aliases;
    if (aliases === undefined || aliases === null) {
        return { table, issues };
    }
    if (typeof aliases !== 'object' || Array.isArray(aliases)) {
        issues.push({ code: 'ALIAS-SCHEMA', severity: 'error', detail: 'aliases 必须是一个映射（名字 → 符号 id）', file: `.cfiwv/${ALIASES_FILE}` });
        return { table, issues };
    }
    for (const [name, value] of Object.entries(aliases as Record<string, unknown>)) {
        if (!NAME.test(name)) {
            issues.push({
                code: 'ALIAS-BAD-NAME',
                severity: 'error',
                detail: `别名「${name}」不合法（只能用字母/数字/_/-/.，且不能以数字开头）`,
                file: `.cfiwv/${ALIASES_FILE}`,
            });
            continue;
        }
        if (typeof value !== 'string' || value.trim().length === 0) {
            issues.push({ code: 'ALIAS-BAD-ID', severity: 'error', detail: `别名 ${name} 的值必须是非空符号 id`, file: `.cfiwv/${ALIASES_FILE}` });
            continue;
        }
        const id = value.trim();
        if (aliasName(id) !== undefined) {
            issues.push({
                code: 'ALIAS-CHAIN',
                severity: 'error',
                detail: `别名 ${name} 指向了另一个别名「${id}」（不支持链式展开）`,
                file: `.cfiwv/${ALIASES_FILE}`,
            });
            continue;
        }
        table.set(name, id);
    }
    return { table, issues };
}

/**
 * Deep-copy `value` with every `$name` replaced by its id — strings *and* object keys, since
 * `symbols:` is keyed by id. `used` (optional) collects the names that were expanded.
 */
export function expandAliases(value: unknown, table: Map<string, string>, used?: Set<string>): unknown {
    if (table.size === 0) {
        return value;
    }
    if (typeof value === 'string') {
        const name = aliasName(value);
        const id = name === undefined ? undefined : table.get(name);
        if (id === undefined) {
            return value;
        }
        used?.add(name as string);
        return id;
    }
    if (Array.isArray(value)) {
        return value.map((item) => expandAliases(item, table, used));
    }
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            const name = aliasName(key);
            const id = name === undefined ? undefined : table.get(name);
            if (id !== undefined) {
                used?.add(name as string);
            }
            out[id ?? key] = expandAliases(item, table, used);
        }
        return out;
    }
    return value;
}

/** Every `$name` used anywhere in `value` (keys included), in first-seen order. */
export function collectAliasTokens(value: unknown, out: Set<string> = new Set()): Set<string> {
    if (typeof value === 'string') {
        const name = aliasName(value);
        if (name !== undefined) {
            out.add(name);
        }
        return out;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            collectAliasTokens(item, out);
        }
        return out;
    }
    if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            const name = aliasName(key);
            if (name !== undefined) {
                out.add(name);
            }
            collectAliasTokens(item, out);
        }
    }
    return out;
}

function escapeForRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The same expansion for a file that is read as text rather than parsed (the doctor's
 * `group:` scan, the cross-file rename). Longest names first and a boundary after the
 * token, so `$core` never eats the start of `$core.run`.
 */
export function expandAliasesInText(text: string, table: Map<string, string>): string {
    if (table.size === 0) {
        return text;
    }
    const names = [...table.keys()].sort((a, b) => b.length - a.length).map(escapeForRegExp);
    const pattern = new RegExp(`\\$(${names.join('|')})(?![A-Za-z0-9_.-])`, 'g');
    return text.replace(pattern, (match, name: string) => table.get(name) ?? match);
}

/** The workspace root that owns a `.cfiwv/**` file, or undefined when the path is not one. */
export function rootOfCfiwvFile(file: string): string | undefined {
    const parts = path.resolve(file).split(path.sep);
    const index = parts.lastIndexOf('.cfiwv');
    if (index <= 0) {
        return undefined;
    }
    return parts.slice(0, index).join(path.sep) || path.sep;
}

// ---------------------------------------------------------------------------
// Durable aliases: `cfiwv map alias apply` / `cfiwv map alias suggest`
//
// Expansion stays read-side (see the header). These two commands are the *explicit*,
// idempotent way to get `$name` back into the authored files, because a save that did it
// silently would have to guess at collisions it cannot see.
// ---------------------------------------------------------------------------

/** The directory (under `.cfiwv/`) an `includes:` entry must point into. */
const MAPS_DIR = 'maps';

/** The default `alias suggest` threshold: see the break-even formula in the header. */
export const DEFAULT_MIN_USES = 2;

/** Suggested names are cut here; the break-even formula only ever rewards a shorter name. */
export const MAX_SUGGESTED_NAME = 24;

/**
 * The authored files that quote symbol ids **and** are read through the alias table, so a
 * `$name` written into them expands again on the next load.
 *
 * `.cfiwv/local/layout.json` and `.cfiwv/local/view.json` are deliberately absent: they key
 * positions / fold state by the raw id, and `layout.ts` / `view.ts` read them with
 * `JSON.parse` — there is no alias expansion anywhere on that path. A `$name` written there
 * would simply not resolve, the canvas would drop the coordinate on the next save, and the
 * loss would be silent. So `alias apply` leaves both files alone; they stay full ids.
 */
export function aliasTargetFiles(root: string): string[] {
    const dir = path.join(root, '.cfiwv');
    const files = [path.join(dir, 'groups.yaml'), path.join(dir, 'scenes.yaml'), path.join(dir, 'views.yaml')];
    let names: string[] = [];
    try {
        names = fs.readdirSync(path.join(dir, MAPS_DIR)).sort();
    } catch {
        names = []; // a single-file map has no fragments
    }
    for (const name of names) {
        if (/\.ya?ml$/i.test(name)) {
            files.push(path.join(dir, MAPS_DIR, name));
        }
    }
    return files.filter((file) => fs.existsSync(file));
}

// --- shared helpers ---------------------------------------------------------------

function deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
            return false;
        }
        return a.every((item, index) => deepEqual(item, b[index]));
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        const left = a as Record<string, unknown>;
        const right = b as Record<string, unknown>;
        const keys = Object.keys(left);
        if (keys.length !== Object.keys(right).length) {
            return false;
        }
        return keys.every(
            (key) => Object.prototype.hasOwnProperty.call(right, key) && deepEqual(left[key], right[key]),
        );
    }
    return false;
}

/** Characters that can continue an id on the left / on the right of a candidate match. */
const ID_CHAR_BEFORE = /[A-Za-z0-9_.\-/+~<>:@$]/;
const ID_CHAR_AFTER = /[A-Za-z0-9_.\-/+~<>@$]/;

/**
 * Is `text[start, end)` a whole id, not a slice of a longer one?
 *
 * The left side is a plain "not an id character" test. The right side has one exception:
 * `symbols:` is keyed by id, so a match may be followed by the YAML key separator `:` —
 * but only when that colon is followed by whitespace or the end of the text (`id:\n`),
 * never by another id character (`::`, `id:x`).
 */
function idBoundaryOk(text: string, start: number, end: number): boolean {
    const before = start > 0 ? text[start - 1] : '';
    if (before && ID_CHAR_BEFORE.test(before)) {
        return false;
    }
    const after = end < text.length ? text[end] : '';
    if (!after) {
        return true;
    }
    if (after === ':') {
        const next = end + 1 < text.length ? text[end + 1] : '';
        return next === '' || /\s/.test(next);
    }
    return !ID_CHAR_AFTER.test(after);
}

// --- ids present in the map (the collision guard) ----------------------------------

/**
 * Keys whose values are ids. Used only to answer "is this string an id of the map?", which
 * is what the collision guard needs; a false positive costs a skipped rewrite, never a
 * corrupt file.
 */
const ID_KEYS = new Set(['nodes', 'members', 'from', 'to', 'syms', 'lanes']);

function collectIdStrings(value: unknown, out: Set<string>, inIdContext: boolean): void {
    if (typeof value === 'string') {
        if (inIdContext && aliasName(value) === undefined) {
            out.add(value);
        }
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            collectIdStrings(item, out, inIdContext);
        }
        return;
    }
    if (!value || typeof value !== 'object') {
        return;
    }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (key === 'symbols') {
            // `symbols:` is keyed by id; the annotation below it is prose, not ids.
            if (item && typeof item === 'object' && !Array.isArray(item)) {
                for (const id of Object.keys(item as Record<string, unknown>)) {
                    if (aliasName(id) === undefined) {
                        out.add(id);
                    }
                }
                for (const annotation of Object.values(item as Record<string, unknown>)) {
                    collectIdStrings(annotation, out, false);
                }
            }
            continue;
        }
        if (key === 'edges' || key === 'flow') {
            // views/scenes write pairs of ids; groups.yaml writes objects with from/to.
            if (Array.isArray(item)) {
                for (const pair of item) {
                    if (Array.isArray(pair)) {
                        for (const entry of pair) {
                            if (typeof entry === 'string' && aliasName(entry) === undefined) {
                                out.add(entry);
                            }
                        }
                    } else {
                        collectIdStrings(pair, out, false);
                    }
                }
            } else {
                collectIdStrings(item, out, false);
            }
            continue;
        }
        collectIdStrings(item, out, inIdContext || ID_KEYS.has(key));
    }
}

/**
 * Every id the map actually carries — literal ones and the ones a `$name` already expands
 * to. Read through `expandAliases` on purpose: this is a *read*, never a write path, and
 * the guard is stronger when an aliased id counts as present.
 */
export function collectMapIds(root: string, table: Map<string, string>): Set<string> {
    const out = new Set<string>();
    for (const file of aliasTargetFiles(root)) {
        let parsed: unknown;
        try {
            parsed = yaml.load(fs.readFileSync(file, 'utf8'));
        } catch {
            continue; // a broken file is reported by `map schema`, not rewritten here
        }
        collectIdStrings(expandAliases(parsed, table), out, false);
    }
    return out;
}

// --- apply -------------------------------------------------------------------------

export interface AliasSkip {
    name: string;
    id: string;
    reason: string;
}

export interface AliasApplyReport {
    /** True when the files were rewritten; false means the run only reported. */
    write: boolean;
    /** Per-file replacement counts (files with no change are omitted). */
    changes: Array<{ file: string; count: number }>;
    /** Total replacements across every file. */
    total: number;
    /** Table entries that were deliberately not applied. */
    skipped: AliasSkip[];
    warnings: string[];
    error?: string;
}

/**
 * id -> name, for the entries that may safely be written back.
 *
 * `table.get(name) === id` is checked explicitly (the reverse direction is only as good as
 * the round trip), an id claimed by two names is dropped rather than guessed at, and a name
 * that is itself an id of the map is refused: writing `$name` next to a literal `name` id is
 * exactly the ambiguity the reader would have to resolve.
 */
export function reverseAliasTable(
    table: Map<string, string>,
    idsInMap: Set<string>,
): { reverse: Map<string, string>; skipped: AliasSkip[] } {
    const byId = new Map<string, string[]>();
    const skipped: AliasSkip[] = [];
    for (const [name, id] of table) {
        if (!NAME.test(name)) {
            skipped.push({ name, id, reason: '名字不合法，写不成 $名字' });
            continue;
        }
        if (typeof id !== 'string' || id.length === 0) {
            skipped.push({ name, id, reason: '值不是非空 id（反向改写无从谈起）' });
            continue;
        }
        if (table.get(name) !== id) {
            skipped.push({ name, id, reason: '表里同名条目指向别处（反向不可靠）' });
            continue;
        }
        if (idsInMap.has(name)) {
            skipped.push({ name, id, reason: '名字本身就是 map 里的一个 id（写进去会和真 id 撞车）' });
            continue;
        }
        const names = byId.get(id);
        if (names) {
            names.push(name);
        } else {
            byId.set(id, [name]);
        }
    }
    const reverse = new Map<string, string>();
    for (const [id, names] of byId) {
        if (names.length > 1) {
            skipped.push({ name: names.join(' / '), id, reason: '同一个 id 有多个别名，无法确定写哪一个' });
            continue;
        }
        reverse.set(id, names[0]);
    }
    return { reverse, skipped };
}

/**
 * Rewrite every whole occurrence of an aliased id back to `$name`, in one pass over the
 * original text (so a rewritten token is never scanned again) and only where the match is
 * not a slice of a longer id.
 */
export function applyAliasesInText(text: string, reverse: Map<string, string>): { text: string; count: number } {
    if (reverse.size === 0) {
        return { text, count: 0 };
    }
    const ids = [...reverse.keys()].sort((a, b) => b.length - a.length).map(escapeForRegExp);
    const pattern = new RegExp(ids.join('|'), 'g');
    let count = 0;
    const out = text.replace(pattern, (match: string, offset: number, whole: string) => {
        if (!idBoundaryOk(whole, offset, offset + match.length)) {
            return match;
        }
        const name = reverse.get(match);
        if (name === undefined) {
            return match;
        }
        count += 1;
        return `$${name}`;
    });
    return { text: out, count };
}

/**
 * The safety net: the rewritten file must load to exactly the document the original loaded
 * to, once the table is applied. Anything the boundary rules get wrong — a slice of a longer
 * id, a key that would collide after expansion, an id inside a block scalar — fails here and
 * the file is left untouched.
 */
function rewriteIsLossless(before: string, after: string, table: Map<string, string>): boolean {
    let rawBefore: unknown;
    let rawAfter: unknown;
    try {
        rawBefore = yaml.load(before);
        rawAfter = yaml.load(after);
    } catch {
        return false;
    }
    return deepEqual(rawBefore, expandAliases(rawAfter, table));
}

export interface AliasApplyOptions {
    /** Rewrite the files. False (the default) only reports what would change. */
    write?: boolean;
    /** Overrides the on-disk table; used by tests and by callers that already loaded it. */
    table?: Map<string, string>;
}

/**
 * `cfiwv map alias apply` — the explicit reverse rewrite.
 *
 * Dry run unless `write` is set. Idempotent: once an id has become `$name` it no longer
 * matches, so a second run reports zero changes.
 */
export function applyAliasesToMap(root: string, options: AliasApplyOptions = {}): AliasApplyReport {
    const write = options.write === true;
    const loaded = loadAliases(root);
    const report: AliasApplyReport = { write, changes: [], total: 0, skipped: [], warnings: [] };
    const table = options.table ?? loaded.table;
    if (options.table === undefined) {
        const broken = loaded.issues.filter((issue) => issue.severity === 'error');
        if (broken.length > 0) {
            report.error = `.cfiwv/${ALIASES_FILE} 有错误，先修好再 apply：${broken
                .map((issue) => `${issue.code} ${issue.detail}`)
                .join('；')}`;
            return report;
        }
    }
    if (table.size === 0) {
        report.warnings.push('表是空的，没有可写的别名');
        return report;
    }
    const { reverse, skipped } = reverseAliasTable(table, collectMapIds(root, table));
    report.skipped = skipped;
    if (reverse.size === 0) {
        report.warnings.push('表里的条目全部被跳过，没有可写的别名');
        return report;
    }
    for (const file of aliasTargetFiles(root)) {
        const rel = path.relative(root, file).replace(/\\/g, '/');
        let text: string;
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch {
            continue;
        }
        const next = applyAliasesInText(text, reverse);
        if (next.count === 0) {
            continue;
        }
        if (!rewriteIsLossless(text, next.text, table)) {
            report.warnings.push(`${rel}: 改写结果无法证明与原文件等价，已跳过（文件保持原样）`);
            continue;
        }
        report.changes.push({ file: rel, count: next.count });
        report.total += next.count;
        if (write) {
            const tmp = `${file}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, next.text, 'utf8');
            fs.renameSync(tmp, file);
        }
    }
    return report;
}

// --- suggest -----------------------------------------------------------------------

/** A token that may be an id: `<kind>:<rest>` with no whitespace and no YAML punctuation. */
const ID_TOKEN = /[A-Za-z_][A-Za-z0-9_.-]*:[^\s,[\]{}'"#]+/g;

/** Kinds that are an id with a single colon (`group:g-entry`, `file:src/a.c`). */
const ONE_COLON_KINDS = new Set(['group', 'band', 'file', 'module']);

/**
 * Does this token look like a symbol id? YAML keys never match — they are followed by a
 * space or a newline, and the token pattern requires a character right after the colon.
 */
function looksLikeId(token: string): boolean {
    const first = token.indexOf(':');
    if (first <= 0) {
        return false;
    }
    const kind = token.slice(0, first);
    if (!NAME.test(kind)) {
        return false;
    }
    const rest = token.slice(first + 1);
    // `http://…` and friends: a URL scheme is not a kind.
    if (rest.length === 0 || rest.startsWith('//')) {
        return false;
    }
    if (token.split(':').length - 1 >= 2) {
        return true; // <kind>:<file>:<qname>
    }
    if (ONE_COLON_KINDS.has(kind)) {
        return true;
    }
    // <kind>:<file> without a qname: the file part has to look like a path.
    return /^[A-Za-z0-9_]/.test(rest) && /[/.]/.test(rest);
}

/** Count the whole occurrences of every id-shaped token in one file's raw text. */
export function countIdsInText(text: string): Map<string, number> {
    const counts = new Map<string, number>();
    const pattern = new RegExp(ID_TOKEN.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
        let token = match[0];
        let end = match.index + token.length;
        // `symbols:` keys end with the YAML key separator, which is not part of the id.
        while (token.endsWith(':')) {
            token = token.slice(0, -1);
            end -= 1;
        }
        if (token.length === 0 || !idBoundaryOk(text, match.index, end) || !looksLikeId(token)) {
            continue;
        }
        counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    return counts;
}

function sanitizeAliasName(raw: string): string {
    let name = raw.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, MAX_SUGGESTED_NAME).replace(/[.-]+$/, '');
    if (name.length === 0) {
        name = 'sym';
    }
    return /^[A-Za-z_]/.test(name) ? name : `_${name}`;
}

/** The last `::` segment, or the segment after the last `:` when the id has no scope. */
export function shortNameFor(id: string): string {
    const scope = id.lastIndexOf('::');
    const base = scope >= 0 ? id.slice(scope + 2) : id.slice(id.lastIndexOf(':') + 1);
    return sanitizeAliasName(base);
}

function uniqueName(base: string, taken: Set<string>): string {
    if (!taken.has(base)) {
        return base;
    }
    for (let n = 2; n <= 999; n++) {
        const candidate = `${base}${n}`;
        if (!taken.has(candidate)) {
            return candidate;
        }
    }
    return `${base}_x`;
}

export interface AliasSuggestion {
    id: string;
    name: string;
    uses: number;
}

export interface AliasSuggestReport {
    minUses: number;
    write: boolean;
    suggestions: AliasSuggestion[];
    /** How many entries were appended to `.cfiwv/aliases.yaml` (0 unless `write`). */
    written: number;
    warnings: string[];
    error?: string;
}

export interface AliasSuggestOptions {
    /** Minimum number of occurrences; defaults to {@link DEFAULT_MIN_USES}. */
    minUses?: number;
    /** Append the suggestions to `.cfiwv/aliases.yaml`. False (the default) only reports. */
    write?: boolean;
    /** Overrides the on-disk table; used by tests and by callers that already loaded it. */
    table?: Map<string, string>;
}

/**
 * `cfiwv map alias suggest` — count the ids the authored files really quote and propose a
 * name for each one that is worth a table entry.
 *
 * Dry run unless `write` is set. An id that already has an alias is never proposed twice.
 */
export function suggestAliases(root: string, options: AliasSuggestOptions = {}): AliasSuggestReport {
    const minUses = Math.max(1, Math.floor(options.minUses ?? DEFAULT_MIN_USES));
    const write = options.write === true;
    const loaded = loadAliases(root);
    const table = options.table ?? loaded.table;
    const report: AliasSuggestReport = { minUses, write, suggestions: [], written: 0, warnings: [] };
    if (options.table === undefined) {
        const broken = loaded.issues.filter((issue) => issue.severity === 'error');
        if (broken.length > 0) {
            report.error = `.cfiwv/${ALIASES_FILE} 有错误，先修好再 suggest：${broken
                .map((issue) => `${issue.code} ${issue.detail}`)
                .join('；')}`;
            return report;
        }
    }

    const counts = new Map<string, number>();
    for (const file of aliasTargetFiles(root)) {
        let text: string;
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch {
            continue;
        }
        for (const [id, n] of countIdsInText(text)) {
            counts.set(id, (counts.get(id) ?? 0) + n);
        }
    }

    const aliased = new Set(table.values());
    const taken = new Set<string>([...table.keys(), ...collectMapIds(root, table)]);
    const candidates = [...counts.entries()]
        .filter(([id, n]) => n >= minUses && !aliased.has(id))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [id, uses] of candidates) {
        const name = uniqueName(shortNameFor(id), taken);
        taken.add(name);
        report.suggestions.push({ id, name, uses });
    }
    if (report.suggestions.length === 0) {
        report.warnings.push(`没有 id 被引用 ≥${minUses} 次（或都已有别名）`);
        return report;
    }
    if (write) {
        report.written = appendAliasEntries(
            root,
            report.suggestions.map((item) => ({ name: item.name, id: item.id })),
        );
    }
    return report;
}

/**
 * Append entries to `.cfiwv/aliases.yaml` without dropping what is already there.
 *
 * The text is appended (so comments, key order and any `notes:` survive) and then re-parsed:
 * if the result is not exactly the merged table — an `aliases:` block that is not the last
 * key, a stray document, a quoting problem — the file is rewritten from the parsed document
 * instead. Either way the file on disk is a table that loads to `existing + entries`.
 */
export function appendAliasEntries(root: string, entries: Array<{ name: string; id: string }>): number {
    if (entries.length === 0) {
        return 0;
    }
    const file = aliasesPath(root);
    const merged = new Map(loadAliases(root).table);
    for (const entry of entries) {
        merged.set(entry.name, entry.id);
    }

    let current = '';
    try {
        current = fs.readFileSync(file, 'utf8');
    } catch {
        current = '';
    }
    const block = entries
        .map((entry) =>
            yaml
                .dump({ [entry.name]: entry.id }, { lineWidth: 200, noRefs: true, sortKeys: false })
                .split('\n')
                .map((line) => (line.length > 0 ? `  ${line}` : line))
                .join('\n'),
        )
        .join('');
    const prefix = current.length > 0 && !current.endsWith('\n') ? `${current}\n` : current;
    let next = `${prefix}${block}`;

    const loadsToMerged = (text: string): boolean => {
        try {
            const parsed = yaml.load(text) as Record<string, unknown> | undefined;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return false;
            }
            const aliases = parsed.aliases;
            if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) {
                return false;
            }
            const record = aliases as Record<string, unknown>;
            return (
                Object.keys(record).length === merged.size &&
                [...merged].every(([name, id]) => record[name] === id)
            );
        } catch {
            return false;
        }
    };

    if (!loadsToMerged(next)) {
        let doc: Record<string, unknown> = { schema: ALIASES_SCHEMA };
        try {
            const parsed = yaml.load(current) as Record<string, unknown> | undefined;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                doc = { ...parsed, schema: ALIASES_SCHEMA };
            }
        } catch {
            // a broken file is replaced by a clean one: the caller refused to run on errors
        }
        const aliases: Record<string, string> = {};
        for (const [name, id] of merged) {
            aliases[name] = id;
        }
        doc.aliases = aliases;
        next = yaml.dump(doc, { lineWidth: 200, noRefs: true, sortKeys: false });
    }

    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, next, 'utf8');
    fs.renameSync(tmp, file);
    return entries.length;
}
