// src/core/mapTsv.ts
// `cfiwv map export --format tsv` / `cfiwv map import --tsv` — batch authoring as a round trip.
//
// The expensive part of authoring a map by hand is not the YAML, it is retyping a
// 96-character symbol id (`function:kernel-6.12/drivers/pci/controller/dwc/
// pcie-dw-rockchip.c:rk_pcie_establish_link`) once per file it appears in. A bare CSV
// does not help: the id still has to be typed.
//
// So the TSV is a *view*: the tool pre-fills every mechanical column (id / file / line /
// kind) plus the current label / note / owning group, and the author (human or AI) only
// fills the semantic columns — `label`, `note`, `group`. Import writes those back into
// `.cfiwv/groups.yaml` (or a `.cfiwv/maps/*.yaml` fragment).
//
// **One-way write-through.** The TSV file is never a second source of truth and is never
// committed: `groups.yaml` (plus its fragments) always wins. Re-importing an unchanged
// file is a no-op, and an import never invents mechanical facts unless `--allow-mechanical`
// is passed explicitly.
//
// Tab is the default delimiter on purpose: notes carry commas and CJK, and CSV quoting is
// a needless failure mode. `--csv` is only an alias for `--delimiter ,`.
//
// Layering rule: pure Node, no `vscode` import (same as groups.ts / scaffold.ts).

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { aliasName, loadAliases } from './alias';
import {
    groupsPath,
    isGroupRef,
    loadFragmentDoc,
    loadMapDoc,
    sanitizeAnnotation,
    updateCanvasDoc,
    updateFragmentDoc,
} from './groups';
import type { AnnotationMap, CanvasDoc, GroupBox, MapSources, SymbolAnnotation } from './groups';
import { mechanicalAnnotation } from './scaffold';
import { derivedAnnotationFields, leafQName, parseTrailSym, shortQName } from './sym';
import { LABEL_MAX_EM, displayWidthEm } from './textWidth';
import { loadGraphCache, workspacePaths } from './store';
import type { IrNode } from './types';

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** The columns of the view, in file order. `group` is dropped when `includeGroups` is false. */
export const TSV_COLUMNS = ['id', 'file', 'line', 'kind', 'label', 'note', 'group'] as const;
export type TsvColumn = (typeof TSV_COLUMNS)[number];

export const DEFAULT_DELIMITER = '\t';

/** One row of the view. `line` is 0 when the map carries no line for the symbol. */
export interface TsvSymbolRow {
    /** full symbol id */
    id: string;
    file: string;
    line: number;
    kind: string;
    label: string;
    note: string;
    /** owning group id, or '' */
    group: string;
}

export interface TsvExportOptions {
    /** Keep only rows whose file (or id) starts with this prefix. */
    pathPrefix?: string;
    /** Emit the `group` column (default true). */
    includeGroups?: boolean;
    /** Single character; default TAB (`--csv` = `,`). */
    delimiter?: string;
}

/** A delimiter must be one character and must not be a quote or a line break. */
export function normalizeDelimiter(value: string | undefined): string {
    if (typeof value !== 'string' || value.length !== 1) {
        return DEFAULT_DELIMITER;
    }
    if (value === '"' || value === '\n' || value === '\r') {
        return DEFAULT_DELIMITER;
    }
    return value;
}

function normalizePrefix(value: string): string {
    return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/** Every group that directly holds `sym` (group refs are not owners). */
function ownerMap(groups: readonly GroupBox[] | undefined): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const group of groups ?? []) {
        for (const member of group.members ?? []) {
            if (isGroupRef(member)) {
                continue;
            }
            const list = out.get(member) ?? [];
            if (!list.includes(group.id)) {
                list.push(group.id);
            }
            out.set(member, list);
        }
    }
    return out;
}

/** Rows in a stable order: `nodes:` first (declaration order), then annotations, then stray members. */
function orderedIds(doc: CanvasDoc): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (id: string): void => {
        if (id && !seen.has(id)) {
            seen.add(id);
            out.push(id);
        }
    };
    for (const id of doc.nodes ?? []) {
        add(id);
    }
    for (const id of Object.keys(doc.symbols ?? {})) {
        add(id);
    }
    for (const group of doc.groups ?? []) {
        for (const member of group.members ?? []) {
            if (!isGroupRef(member)) {
                add(member);
            }
        }
    }
    return out;
}

/** Quote when the value would otherwise break the record; `label` / `note` are always quoted. */
function quoteField(value: string, delimiter: string, force: boolean): string {
    const needs =
        force
        || value.includes(delimiter)
        || value.includes('"')
        || value.includes('\n')
        || value.includes('\r')
        || value !== value.trim();
    if (!needs) {
        return value;
    }
    return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Render the map as a TSV view: one row per symbol, mechanical columns pre-filled.
 * The result is a *view* — importing it back writes into groups.yaml, never into the TSV.
 */
export function exportTsv(doc: CanvasDoc, opts: TsvExportOptions = {}): string {
    const delimiter = normalizeDelimiter(opts.delimiter);
    const includeGroups = opts.includeGroups !== false;
    const columns: string[] = includeGroups ? [...TSV_COLUMNS] : TSV_COLUMNS.filter((column) => column !== 'group');
    const prefix = opts.pathPrefix ? normalizePrefix(opts.pathPrefix) : '';
    const owners = ownerMap(doc.groups);
    const lines: string[] = [columns.join(delimiter)];

    for (const id of orderedIds(doc)) {
        const annotation = doc.symbols?.[id] ?? {};
        const derived = derivedAnnotationFields(id);
        const file = annotation.file ?? derived.file ?? '';
        if (prefix.length > 0 && !file.startsWith(prefix) && !id.startsWith(prefix)) {
            continue;
        }
        const line =
            typeof annotation.line === 'number' && Number.isFinite(annotation.line) ? Math.trunc(annotation.line) : 0;
        const values: Record<string, string> = {
            id,
            file,
            line: line > 0 ? String(line) : '',
            kind: annotation.kind ?? derived.kind ?? '',
            label: annotation.label ?? '',
            note: annotation.note ?? '',
            group: owners.get(id)?.[0] ?? '',
        };
        lines.push(
            columns
                .map((column) => quoteField(values[column] ?? '', delimiter, column === 'label' || column === 'note'))
                .join(delimiter),
        );
    }
    return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

interface RawRecord {
    /** 1-based line the record starts on. */
    line: number;
    fields: string[];
}

/**
 * Split `text` into records of fields. Quoted fields may contain the delimiter, doubled
 * quotes and newlines; `\r\n` and `\n` both end a record.
 */
function tokenize(text: string, delimiter: string, errors: string[]): RawRecord[] {
    const records: RawRecord[] = [];
    let fields: string[] = [];
    let current = '';
    let fieldStarted = false;
    let inQuotes = false;
    let line = 1;
    let recordLine = 1;

    const pushField = (): void => {
        fields.push(current);
        current = '';
        fieldStarted = false;
    };
    const pushRecord = (): void => {
        pushField();
        records.push({ line: recordLine, fields });
        fields = [];
    };

    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (inQuotes) {
            if (char === '"') {
                if (text[i + 1] === '"') {
                    current += '"';
                    i += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                if (char === '\n') {
                    line += 1;
                }
                current += char;
            }
            continue;
        }
        if (char === '"' && !fieldStarted && current === '') {
            inQuotes = true;
            fieldStarted = true;
            continue;
        }
        if (char === delimiter) {
            pushField();
            continue;
        }
        if (char === '\r') {
            continue;
        }
        if (char === '\n') {
            pushRecord();
            line += 1;
            recordLine = line;
            continue;
        }
        fieldStarted = true;
        current += char;
    }
    if (inQuotes) {
        errors.push(`TSV-QUOTE 第 ${recordLine} 行：引号没有闭合`);
    }
    if (fields.length > 0 || current !== '' || fieldStarted) {
        pushRecord();
    }
    return records.filter((record) => !(record.fields.length === 1 && record.fields[0].trim() === ''));
}

interface ParsedRow {
    row: TsvSymbolRow;
    /** 1-based physical line of the record in the file. */
    line: number;
}

/**
 * Parse a TSV view. Header names are matched case-insensitively and may come in any order;
 * `id` is required, every other column defaults to empty. Unknown columns and ragged rows
 * are errors (never silently dropped: this file is hand-edited by an AI, and a lost column
 * is a lost edit).
 */
function parseTsvRecords(text: string, opts?: { delimiter?: string }): { rows: ParsedRow[]; errors: string[] } {
    const delimiter = normalizeDelimiter(opts?.delimiter);
    const errors: string[] = [];
    const rows: ParsedRow[] = [];
    const body = typeof text === 'string' ? text.replace(/^\uFEFF/, '') : '';
    const records = tokenize(body, delimiter, errors);
    if (records.length === 0) {
        errors.push('TSV-EMPTY 文件是空的（至少要有一行表头）');
        return { rows, errors };
    }

    const header = records[0];
    const columns = header.fields.map((field) => field.trim().toLowerCase());
    const index = new Map<string, number>();
    for (const [position, name] of columns.entries()) {
        if (!(TSV_COLUMNS as readonly string[]).includes(name)) {
            errors.push(`TSV-BAD-HEADER 第 ${header.line} 行：未知列「${name}」（可用列：${TSV_COLUMNS.join(' / ')}）`);
            continue;
        }
        if (index.has(name)) {
            errors.push(`TSV-BAD-HEADER 第 ${header.line} 行：列「${name}」重复`);
            continue;
        }
        index.set(name, position);
    }
    if (!index.has('id')) {
        errors.push(`TSV-BAD-HEADER 第 ${header.line} 行：表头缺少 id 列`);
        return { rows, errors };
    }

    for (const record of records.slice(1)) {
        if (record.fields.length !== columns.length) {
            errors.push(
                `TSV-BAD-COLUMN 第 ${record.line} 行：表头有 ${columns.length} 列，这一行有 ${record.fields.length} 列`,
            );
            continue;
        }
        const cell = (name: string): string => {
            const position = index.get(name);
            return position === undefined ? '' : (record.fields[position] ?? '').trim();
        };
        const id = cell('id');
        if (!id) {
            errors.push(`TSV-BAD-ID 第 ${record.line} 行：id 为空`);
            continue;
        }
        const rawLine = cell('line');
        let line = 0;
        if (rawLine.length > 0) {
            if (!/^\d+$/.test(rawLine)) {
                errors.push(`TSV-BAD-LINE 第 ${record.line} 行：line「${rawLine}」不是正整数`);
            } else {
                line = Number(rawLine);
            }
        }
        rows.push({
            line: record.line,
            row: {
                id,
                file: cell('file'),
                line,
                kind: cell('kind'),
                label: cell('label'),
                note: cell('note'),
                group: cell('group'),
            },
        });
    }
    return { rows, errors };
}

/** Public shape: the parsed rows plus every problem found while reading the file. */
export function parseTsv(text: string, opts?: { delimiter?: string }): { rows: TsvSymbolRow[]; errors: string[] } {
    const parsed = parseTsvRecords(text, opts);
    return { rows: parsed.rows.map((entry) => entry.row), errors: parsed.errors };
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** Columns an import may never touch unless `--allow-mechanical` is passed. */
export const MECHANICAL_COLUMNS = ['file', 'line', 'kind'] as const;

/** Upper bound of the symbol scan a bare qname is resolved against (no filesystem walk). */
export const MAX_SCAN_SYMBOLS = 100000;

export interface TsvImportOptions {
    delimiter?: string;
    /** Allow the import to override `file` / `line` / `kind` (off by default). */
    allowMechanical?: boolean;
    /** Create a stub L1 group when the `group` column names an unknown id. */
    createGroups?: boolean;
    /** Title of a created stub group (defaults to the group id). */
    groupTitle?: string;
    /** Write into an existing `.cfiwv/maps/<x>.yaml` fragment instead of groups.yaml. */
    fragment?: string;
}

export interface TsvImportIssue {
    code: string;
    severity: 'error' | 'warn';
    detail: string;
    /** 1-based line of the TSV record the issue points at. */
    row?: number;
    sym?: string;
    file?: string;
}

export interface TsvImportChange {
    /** 1-based line of the TSV record. */
    row: number;
    /** What the id column said. */
    raw: string;
    /** The resolved symbol id. */
    sym: string;
    /** How the id column was resolved. */
    via: 'id' | 'alias' | 'qname';
    /** The symbol is not attached to the map yet. */
    attach: boolean;
    label?: { from: string; to: string };
    note?: { from: string; to: string };
    group?: { from: string; to: string };
    mechanical?: {
        file?: { from: string; to: string };
        line?: { from: number; to: number };
        kind?: { from: string; to: string };
    };
}

export interface TsvImportCounts {
    label: number;
    note: number;
    group: number;
    mechanical: number;
    attach: number;
    unchanged: number;
    errors: number;
    warnings: number;
}

/** One minimal write the plan would perform. */
export interface TsvImportOp {
    sym: string;
    attach: boolean;
    /** Only the fields that actually change (plus the mechanical fill of an attach). */
    annotation: SymbolAnnotation;
    group?: { id: string; title: string; create: boolean };
}

export interface TsvImportPlan {
    root: string;
    /** Absolute path an apply would write. */
    file: string;
    /** Root-relative POSIX path of that file. */
    rel: string;
    fragment: boolean;
    rows: number;
    changes: TsvImportChange[];
    counts: TsvImportCounts;
    issues: TsvImportIssue[];
    ops: TsvImportOp[];
}

export interface TsvImportResult {
    written: boolean;
    file: string;
    ops: number;
    counts: TsvImportCounts;
    issues: TsvImportIssue[];
}

/** A group as the applier sees it: only `id` + `members` are ever touched. */
interface MutableGroup {
    id: string;
    members: string[];
    title?: string;
    level?: number;
}

interface OpState {
    nodes: string[];
    symbols: AnnotationMap;
    groups: MutableGroup[];
}

function toPosix(value: string): string {
    return value.split(path.sep).join('/');
}

function cleanGroupId(value: string): string {
    return value.trim().replace(/^group:/, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface Candidate {
    id: string;
    file?: string;
    line?: number;
    names: Set<string>;
}

function namesOfQName(qname: string | undefined): string[] {
    if (!qname) {
        return [];
    }
    const out = [qname];
    const leaf = leafQName(qname);
    if (leaf && !out.includes(leaf)) {
        out.push(leaf);
    }
    const short = shortQName(qname);
    if (short && !out.includes(short)) {
        out.push(short);
    }
    return out;
}

/**
 * Every id / name a bare reference may resolve to: the IR (`.cfiwv/graph.json`) when it is
 * present, plus the map's own symbols. The scan is bounded by these two tables — it never
 * walks the filesystem.
 */
function buildCandidates(
    root: string,
    doc: CanvasDoc,
    warn: (detail: string) => void,
): { knownIds: Set<string>; candidates: Map<string, Candidate>; irById: Map<string, IrNode> } {
    const knownIds = new Set<string>();
    const candidates = new Map<string, Candidate>();
    const irById = new Map<string, IrNode>();

    const addCandidate = (id: string, file: string | undefined, line: number | undefined, names: string[]): void => {
        knownIds.add(id);
        const existing = candidates.get(id);
        if (existing) {
            for (const name of names) {
                existing.names.add(name);
            }
            if (existing.file === undefined) {
                existing.file = file;
            }
            if (existing.line === undefined) {
                existing.line = line;
            }
            return;
        }
        candidates.set(id, { id, file, line, names: new Set(names) });
    };

    const cache = loadGraphCache(workspacePaths(root));
    for (const node of cache?.ir?.nodes ?? []) {
        if (!node || typeof node.id !== 'string' || node.id.length === 0 || isGroupRef(node.id)) {
            continue;
        }
        irById.set(node.id, node);
        const names = new Set<string>();
        if (typeof node.name === 'string' && node.name.length > 0) {
            names.add(node.name);
        }
        for (const name of namesOfQName(node.qname)) {
            names.add(name);
        }
        for (const name of namesOfQName(parseTrailSym(node.id).qname)) {
            names.add(name);
        }
        addCandidate(node.id, node.file, node.line, [...names]);
    }

    // The map's own symbols, so a hand-authored id the IR does not carry still resolves.
    for (const id of orderedIds(doc)) {
        if (isGroupRef(id)) {
            continue;
        }
        const annotation = doc.symbols?.[id];
        const parsed = parseTrailSym(id);
        addCandidate(id, annotation?.file ?? parsed.file, annotation?.line, namesOfQName(parsed.qname));
    }

    if (candidates.size > MAX_SCAN_SYMBOLS) {
        warn(
            `符号表有 ${candidates.size} 个候选，超过扫描上限 ${MAX_SCAN_SYMBOLS}；裸名字解析可能不完整（写完整 id 或 $alias）`,
        );
    }
    return { knownIds, candidates, irById };
}

interface Resolution {
    sym?: string;
    via?: 'id' | 'alias' | 'qname';
    error?: TsvImportIssue;
}

function describeCandidate(candidate: Candidate): string {
    const where = candidate.file ? `${candidate.file}${candidate.line ? `:${candidate.line}` : ''}` : '（未知位置）';
    return `${candidate.id} @ ${where}`;
}

/**
 * Resolve one id cell, in this order: full id (exact) -> `$alias` -> bare qname / short
 * name (unique match, else ambiguity, else unknown).
 */
function resolveRow(
    token: string,
    ctx: { knownIds: Set<string>; candidates: Map<string, Candidate> },
    aliases: Map<string, string>,
    row: number,
): Resolution {
    const trimmed = token.trim();
    if (isGroupRef(trimmed)) {
        return {
            error: {
                code: 'IMPORT-UNKNOWN-SYM',
                severity: 'error',
                detail: `第 ${row} 行：「${trimmed}」是 group 引用，不是符号 id`,
                row,
            },
        };
    }

    const name = aliasName(trimmed);
    if (name !== undefined) {
        const id = aliases.get(name);
        if (id === undefined) {
            return {
                error: {
                    code: 'IMPORT-UNKNOWN-SYM',
                    severity: 'error',
                    detail: `第 ${row} 行：别名 ${trimmed} 不在 .cfiwv/aliases.yaml 里`,
                    row,
                },
            };
        }
        if (!ctx.knownIds.has(id)) {
            return {
                error: {
                    code: 'IMPORT-UNKNOWN-SYM',
                    severity: 'error',
                    detail: `第 ${row} 行：别名 ${trimmed} 指向 ${id}，但图和 IR 里都没有这个符号`,
                    row,
                    sym: id,
                },
            };
        }
        return { sym: id, via: 'alias' };
    }

    if (ctx.knownIds.has(trimmed)) {
        return { sym: trimmed, via: 'id' };
    }

    const matches = [...ctx.candidates.values()]
        .filter((candidate) => candidate.names.has(trimmed))
        .sort((a, b) => a.id.localeCompare(b.id));
    if (matches.length === 1) {
        return { sym: matches[0].id, via: 'qname' };
    }
    if (matches.length > 1) {
        return {
            error: {
                code: 'IMPORT-AMBIGUOUS-SYM',
                severity: 'error',
                detail:
                    `第 ${row} 行：裸名字「${trimmed}」有 ${matches.length} 个候选，写完整 id 或 $alias：`
                    + matches.map(describeCandidate).join(' · '),
                row,
            },
        };
    }
    return {
        error: {
            code: 'IMPORT-UNKNOWN-SYM',
            severity: 'error',
            detail: `第 ${row} 行：图和 IR 里都没有「${trimmed}」（写完整 id、$alias，或先 cfiwv map scaffold / cfiwv index）`,
            row,
        },
    };
}

function readFragmentRaw(file: string): { raw?: Record<string, unknown>; error?: string } {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return { error: '读不到这个文件' };
    }
    try {
        const parsed = yaml.load(text);
        if (!isRecord(parsed)) {
            return { error: '顶层必须是对象' };
        }
        return { raw: parsed };
    } catch (error) {
        return { error: (error as Error).message };
    }
}

/** The writable view of a fragment: only what the file itself declares counts as owned. */
function fragmentState(raw: Record<string, unknown>): OpState {
    const symbols: AnnotationMap = {};
    if (isRecord(raw.symbols)) {
        for (const [sym, value] of Object.entries(raw.symbols)) {
            if (isRecord(value)) {
                symbols[sym] = value as SymbolAnnotation;
            }
        }
    }
    const groups: MutableGroup[] = [];
    if (Array.isArray(raw.groups)) {
        for (const entry of raw.groups) {
            if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.length === 0) {
                continue;
            }
            const group: MutableGroup = { id: entry.id, members: stringList(entry.members) };
            if (typeof entry.title === 'string') {
                group.title = entry.title;
            }
            if (typeof entry.level === 'number') {
                group.level = entry.level;
            }
            groups.push(group);
        }
    }
    return { nodes: stringList(raw.nodes), symbols, groups };
}

function stringList(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const out: string[] = [];
    for (const item of value) {
        if (typeof item === 'string' && item.trim().length > 0) {
            out.push(item.trim());
        }
    }
    return out;
}

/** Where an apply would write: groups.yaml, or an existing `.cfiwv/maps/*.yaml` fragment. */
function resolveTarget(
    root: string,
    fragment: string | undefined,
    push: (code: string, severity: 'error' | 'warn', detail: string) => void,
): { abs: string; rel: string; fragment?: string; doc?: CanvasDoc } | undefined {
    if (fragment === undefined) {
        const abs = groupsPath(root);
        return { abs, rel: toPosix(path.relative(root, abs)) };
    }
    // The fragment writer already exists (`cfiwv map scaffold --fragment`): resolve, read
    // and validate through it, so both commands agree on what a usable fragment is.
    const loaded = loadFragmentDoc(root, fragment);
    if (loaded.error || !loaded.doc) {
        push(
            'IMPORT-FRAGMENT',
            'error',
            `--fragment ${fragment} 不可用：${loaded.error ?? '读不到这个 fragment'}`,
        );
        return undefined;
    }
    return { abs: loaded.abs, rel: loaded.rel, fragment, doc: loaded.doc };
}

/**
 * Plan an import. Pure: nothing is written, so the CLI can print the change table first.
 * Every rule is enforced here, before any write — an apply refuses a plan that carries an
 * error issue.
 */
export function planTsvImport(root: string, text: string, options: TsvImportOptions = {}): TsvImportPlan {
    const issues: TsvImportIssue[] = [];
    const push = (
        code: string,
        severity: 'error' | 'warn',
        detail: string,
        extra: Partial<TsvImportIssue> = {},
    ): void => {
        issues.push({ code, severity, detail, ...extra });
    };
    const counts: TsvImportCounts = {
        label: 0,
        note: 0,
        group: 0,
        mechanical: 0,
        attach: 0,
        unchanged: 0,
        errors: 0,
        warnings: 0,
    };

    const parsed = parseTsvRecords(text, { delimiter: options.delimiter });
    for (const error of parsed.errors) {
        push('IMPORT-PARSE', 'error', error);
    }

    const loaded = loadMapDoc(root);
    const doc = loaded.doc;
    const sources: MapSources = loaded.sources;
    if (doc.parseError) {
        push('GROUPS-PARSE-ERROR', 'error', `groups.yaml 解析失败：${doc.parseError}`);
    }
    for (const issue of loaded.errors) {
        push(issue.code, 'error', issue.detail, issue.file ? { file: issue.file } : {});
    }

    const target = resolveTarget(root, options.fragment, push);
    const finish = (plan: Omit<TsvImportPlan, 'counts' | 'issues'>): TsvImportPlan => {
        counts.errors = issues.filter((issue) => issue.severity === 'error').length;
        counts.warnings = issues.filter((issue) => issue.severity === 'warn').length;
        return { ...plan, counts, issues };
    };
    if (!target) {
        const abs = groupsPath(root);
        return finish({
            root,
            file: abs,
            rel: toPosix(path.relative(root, abs)),
            fragment: false,
            rows: parsed.rows.length,
            changes: [],
            ops: [],
        });
    }

    const targetRel = target.rel;
    const ownedByTarget = (file: string | undefined): boolean => file === undefined || file === targetRel;

    let fragmentRaw: Record<string, unknown> | undefined;
    if (target.fragment !== undefined) {
        const parsedFragment = readFragmentRaw(target.abs);
        if (parsedFragment.error || !parsedFragment.raw) {
            push('IMPORT-FRAGMENT', 'error', `${target.rel} 解析失败：${parsedFragment.error ?? '顶层不是对象'}`);
            return finish({
                root,
                file: target.abs,
                rel: target.rel,
                fragment: true,
                rows: parsed.rows.length,
                changes: [],
                ops: [],
            });
        }
        fragmentRaw = parsedFragment.raw;
    }

    const targetState: OpState = fragmentRaw
        ? fragmentState(fragmentRaw)
        : {
            nodes: doc.nodes.filter((node) => ownedByTarget(sources.nodes[node])),
            symbols: Object.fromEntries(
                Object.entries(doc.symbols).filter(([sym]) => ownedByTarget(sources.symbols[sym])),
            ),
            groups: doc.groups.filter((group) => ownedByTarget(sources.groups[group.id])),
        };
    const otherGroups = doc.groups.filter((group) => !ownedByTarget(sources.groups[group.id]));

    const { knownIds, candidates, irById } = buildCandidates(root, doc, (detail) =>
        push('IMPORT-SCAN-CAPPED', 'warn', detail),
    );
    const aliases = loadAliases(root).table;

    const changes: TsvImportChange[] = [];
    const ops: TsvImportOp[] = [];
    const seenRows = new Map<string, { row: number; group: string }>();
    const ownersOf = (sym: string): Set<string> => {
        const out = new Set<string>();
        for (const group of targetState.groups) {
            if (group.members.includes(sym)) {
                out.add(group.id);
            }
        }
        for (const group of otherGroups) {
            if ((group.members ?? []).includes(sym)) {
                out.add(group.id);
            }
        }
        return out;
    };

    for (const entry of parsed.rows) {
        const row = entry.row;
        const rowLabel = entry.line;
        const resolution = resolveRow(row.id, { knownIds, candidates }, aliases, rowLabel);
        if (resolution.error || !resolution.sym) {
            issues.push(
                resolution.error ?? {
                    code: 'IMPORT-UNKNOWN-SYM',
                    severity: 'error',
                    detail: `第 ${rowLabel} 行：无法解析「${row.id}」`,
                    row: rowLabel,
                },
            );
            continue;
        }
        const sym = resolution.sym;
        const via = resolution.via ?? 'id';

        const previous = seenRows.get(sym);
        if (previous) {
            const wanted = cleanGroupId(row.group);
            const conflicting = wanted.length > 0 && previous.group.length > 0 && wanted !== previous.group;
            push(
                conflicting ? 'IMPORT-DUP-OWNER' : 'IMPORT-DUP-ROW',
                'error',
                conflicting
                    ? `第 ${rowLabel} 行：${sym} 已经在第 ${previous.row} 行出现过，且两行给了不同的 group（一个符号只能有一个 owner）`
                    : `第 ${rowLabel} 行：${sym} 已经在第 ${previous.row} 行出现过（同一符号只能有一行）`,
                { row: rowLabel, sym },
            );
            continue;
        }
        seenRows.set(sym, { row: rowLabel, group: cleanGroupId(row.group) });

        // Ownership: never copy an id another file owns into this one.
        const declaredIn = sources.nodes[sym] ?? sources.symbols[sym];
        if (declaredIn !== undefined && !ownedByTarget(declaredIn)) {
            push(
                'IMPORT-FOREIGN-SYM',
                'error',
                `第 ${rowLabel} 行：${sym} 属于 ${declaredIn}，由那个文件的 owner 维护；这里不能写它（改用 --fragment ${declaredIn}）`,
                { row: rowLabel, sym, file: declaredIn },
            );
            continue;
        }

        const current = targetState.symbols[sym] ?? {};
        const attach = !targetState.nodes.includes(sym);
        const irNode = irById.get(sym);

        const annotation: SymbolAnnotation = {};
        const change: TsvImportChange = { row: rowLabel, raw: row.id, sym, via, attach };

        if (row.label.length > 0 && row.label !== (current.label ?? '')) {
            change.label = { from: current.label ?? '', to: row.label };
            annotation.label = row.label;
            counts.label += 1;
        }
        if (row.note.length > 0 && row.note !== (current.note ?? '')) {
            change.note = { from: current.note ?? '', to: row.note };
            annotation.note = row.note;
            counts.note += 1;
        }

        // Mechanical columns are read-only unless --allow-mechanical — except when attaching
        // a symbol the map has no entry for: there is nothing to override, only a fact to fill.
        const mechanical = mechanicalAnnotation(sym, irNode?.line);
        if (attach) {
            for (const key of ['file', 'kind', 'className'] as const) {
                const value = mechanical[key];
                if (value !== undefined && current[key] === undefined) {
                    (annotation as Record<string, unknown>)[key] = value;
                }
            }
            if (mechanical.line !== undefined && current.line === undefined) {
                annotation.line = mechanical.line;
            }
        }
        const ignored: string[] = [];
        const setMechanical = (key: 'file' | 'kind', incoming: string): void => {
            if (incoming.length === 0) {
                return;
            }
            const now = current[key] ?? derivedAnnotationFields(sym)[key] ?? '';
            if (incoming === now) {
                return;
            }
            if (!options.allowMechanical) {
                ignored.push(`${key} ${now || '（空）'} → ${incoming}`);
                return;
            }
            annotation[key] = incoming;
            change.mechanical = { ...(change.mechanical ?? {}), [key]: { from: now, to: incoming } };
            counts.mechanical += 1;
        };
        setMechanical('file', row.file);
        setMechanical('kind', row.kind);
        if (row.line > 0) {
            const now = typeof current.line === 'number' ? current.line : 0;
            if (row.line !== now) {
                if (options.allowMechanical) {
                    annotation.line = row.line;
                    change.mechanical = { ...(change.mechanical ?? {}), line: { from: now, to: row.line } };
                    counts.mechanical += 1;
                } else {
                    ignored.push(`line ${now || '（空）'} → ${row.line}`);
                }
            }
        }
        if (ignored.length > 0) {
            push(
                'IMPORT-MECHANICAL-IGNORED',
                'warn',
                `第 ${rowLabel} 行：${sym} 的机械列被忽略（${ignored.join('；')}）——加 --allow-mechanical 才会覆盖 file/line/kind`,
                { row: rowLabel, sym },
            );
        }

        // Group column.
        let groupOp: TsvImportOp['group'];
        const groupId = cleanGroupId(row.group);
        if (groupId.length > 0) {
            const known = doc.groups.find((group) => group.id === groupId)
                ?? targetState.groups.find((group) => group.id === groupId);
            if (!known) {
                if (!options.createGroups) {
                    push(
                        'IMPORT-UNKNOWN-GROUP',
                        'error',
                        `第 ${rowLabel} 行：group:${groupId} 不存在（加 --create-groups 建一个 L1 桩，或改成已有的组 id）`,
                        { row: rowLabel, sym },
                    );
                    continue;
                }
                groupOp = { id: groupId, title: (options.groupTitle ?? '').trim() || groupId, create: true };
            } else {
                const groupFile = sources.groups[groupId];
                if (groupFile !== undefined && !ownedByTarget(groupFile)) {
                    push(
                        'IMPORT-FOREIGN-GROUP',
                        'error',
                        `第 ${rowLabel} 行：group:${groupId} 属于 ${groupFile}，由那个文件的 owner 维护；不能在这里改它的成员`,
                        { row: rowLabel, sym, file: groupFile },
                    );
                    continue;
                }
                if ((known.members ?? []).some(isGroupRef)) {
                    push(
                        'IMPORT-GROUP-KIND',
                        'error',
                        `第 ${rowLabel} 行：group:${groupId} 引用了其它组（它是模块/整体），不能直接装符号`,
                        { row: rowLabel, sym },
                    );
                    continue;
                }
                groupOp = {
                    id: groupId,
                    title: (options.groupTitle ?? '').trim() || known.title || groupId,
                    create: false,
                };
            }
        }

        // Ownership after the change: a row that names a group moves the symbol there.
        const before = ownersOf(sym);
        const owners = new Set<string>();
        if (groupOp) {
            owners.add(groupOp.id);
            for (const group of otherGroups) {
                if ((group.members ?? []).includes(sym)) {
                    owners.add(group.id);
                }
            }
            if (!before.has(groupOp.id) || before.size > 1) {
                change.group = { from: [...before].sort().join(' / '), to: groupOp.id };
                counts.group += 1;
            }
        } else {
            for (const owner of before) {
                owners.add(owner);
            }
        }
        if (owners.size > 1) {
            push(
                'IMPORT-DUP-OWNER',
                'error',
                `第 ${rowLabel} 行：${sym} 会同时属于 ${[...owners].sort().map((id) => `group:${id}`).join(' / ')}（一个符号只能有一个 owner）`,
                { row: rowLabel, sym },
            );
            continue;
        }

        // Post-state gates: label width and a note must exist before anything is written.
        const nextLabel = annotation.label ?? current.label ?? '';
        if (nextLabel.length > 0 && displayWidthEm(nextLabel) > LABEL_MAX_EM) {
            push(
                'IMPORT-LABEL-WIDTH',
                'error',
                `第 ${rowLabel} 行：${sym} 的 label「${nextLabel}」宽 ${displayWidthEm(nextLabel).toFixed(2)}em，超过 ${LABEL_MAX_EM}em`,
                { row: rowLabel, sym },
            );
            continue;
        }
        const nextNote = annotation.note ?? current.note ?? '';
        if (nextNote.length === 0) {
            push(
                'IMPORT-NOTE-MISSING',
                'error',
                `第 ${rowLabel} 行：${sym} 没有 note（每个符号要有一句话说明：负责什么 + 失败会怎样）`,
                { row: rowLabel, sym },
            );
            continue;
        }

        if (attach) {
            counts.attach += 1;
        }
        const touched =
            attach
            || annotation.label !== undefined
            || annotation.note !== undefined
            || annotation.file !== undefined
            || annotation.kind !== undefined
            || annotation.line !== undefined
            || change.group !== undefined;
        changes.push(change);
        if (!touched) {
            counts.unchanged += 1;
            continue;
        }
        ops.push({ sym, attach, annotation, ...(groupOp ? { group: groupOp } : {}) });
    }

    return finish({
        root,
        file: target.abs,
        rel: target.rel,
        fragment: target.fragment !== undefined,
        rows: parsed.rows.length,
        changes,
        ops,
    });
}

/** Apply the ops to an in-memory state (main file: the CanvasDoc of `updateCanvasDoc`). */
function applyOps(state: OpState, ops: TsvImportOp[]): boolean {
    let changed = false;
    for (const op of ops) {
        if (op.attach && !state.nodes.includes(op.sym)) {
            state.nodes.push(op.sym);
            changed = true;
        }
        const current = state.symbols[op.sym] ?? {};
        const next: SymbolAnnotation = { ...current };
        let touched = false;
        for (const [key, value] of Object.entries(op.annotation)) {
            if (value === undefined) {
                continue;
            }
            if ((next as Record<string, unknown>)[key] !== value) {
                (next as Record<string, unknown>)[key] = value;
                touched = true;
            }
        }
        if (touched) {
            state.symbols[op.sym] = next;
            changed = true;
        }
        if (op.group) {
            for (const group of state.groups) {
                if (group.id !== op.group.id && group.members.includes(op.sym)) {
                    group.members = group.members.filter((member) => member !== op.sym);
                    changed = true;
                }
            }
            let target = state.groups.find((group) => group.id === op.group?.id);
            if (!target) {
                target = { id: op.group.id, title: op.group.title, level: 1, members: [] };
                state.groups.push(target);
                changed = true;
            }
            if (!target.members.includes(op.sym)) {
                target.members = [...target.members, op.sym];
                changed = true;
            }
        }
    }
    return changed;
}

/** Drop the fields that merely repeat the id, so a fragment stays about what a person decided. */
function elideDerived(id: string, annotation: SymbolAnnotation): SymbolAnnotation {
    const derived = derivedAnnotationFields(id) as Record<string, unknown>;
    const out: Record<string, unknown> = { ...annotation };
    for (const [key, value] of Object.entries(derived)) {
        if (out[key] === value) {
            delete out[key];
        }
    }
    return Object.keys(out).length > 0 ? (out as SymbolAnnotation) : annotation;
}

/**
 * Apply the ops to a fragment's raw YAML. Only the touched entries are rewritten, so
 * unknown keys and untouched symbols/groups survive exactly as the author wrote them.
 */
function applyOpsToFragmentRaw(raw: Record<string, unknown>, ops: TsvImportOp[]): boolean {
    let changed = false;
    const nodes = stringList(raw.nodes);
    const symbols: Record<string, unknown> = isRecord(raw.symbols) ? { ...raw.symbols } : {};
    const groups: Array<Record<string, unknown>> = Array.isArray(raw.groups)
        ? raw.groups.filter(isRecord).map((group) => ({ ...group }))
        : [];

    for (const op of ops) {
        if (op.attach && !nodes.includes(op.sym)) {
            nodes.push(op.sym);
            changed = true;
        }
        if (Object.keys(op.annotation).length > 0) {
            const current = isRecord(symbols[op.sym]) ? (symbols[op.sym] as Record<string, unknown>) : {};
            const merged = { ...current, ...op.annotation };
            const clean = sanitizeAnnotation(merged as SymbolAnnotation);
            if (clean) {
                symbols[op.sym] = elideDerived(op.sym, clean);
                changed = true;
            }
        }
        if (op.group) {
            for (const group of groups) {
                const members = stringList(group.members);
                if (group.id !== op.group.id && members.includes(op.sym)) {
                    group.members = members.filter((member) => member !== op.sym);
                    changed = true;
                }
            }
            let target = groups.find((group) => group.id === op.group?.id);
            if (!target) {
                target = { id: op.group.id, title: op.group.title, level: 1, members: [] };
                groups.push(target);
                changed = true;
            }
            const members = stringList(target.members);
            if (!members.includes(op.sym)) {
                target.members = [...members, op.sym];
                changed = true;
            }
        }
    }

    if (!changed) {
        return false;
    }
    if (nodes.length > 0) {
        raw.nodes = nodes;
    } else {
        delete raw.nodes;
    }
    if (Object.keys(symbols).length > 0) {
        raw.symbols = symbols;
    } else {
        delete raw.symbols;
    }
    if (groups.length > 0) {
        raw.groups = groups;
    } else {
        delete raw.groups;
    }
    return true;
}

function dumpYamlAtomic(file: string, value: unknown): void {
    const text = yaml.dump(value, { lineWidth: 200, noRefs: true, sortKeys: false });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
}

/**
 * Apply a plan. `write: false` is the dry run the CLI uses by default; an error issue
 * refuses the write, and a plan with no ops writes nothing (re-importing the same file is
 * a no-op).
 */
export function applyTsvImport(root: string, plan: TsvImportPlan, write: boolean): TsvImportResult {
    const failed = plan.issues.some((issue) => issue.severity === 'error');
    const base: TsvImportResult = {
        written: false,
        file: plan.file,
        ops: plan.ops.length,
        counts: plan.counts,
        issues: plan.issues,
    };
    if (!write || failed || plan.ops.length === 0) {
        return base;
    }
    if (plan.fragment) {
        const parsed = readFragmentRaw(plan.file);
        if (parsed.error || !parsed.raw) {
            return {
                ...base,
                issues: [
                    ...plan.issues,
                    {
                        code: 'IMPORT-FRAGMENT-PARSE',
                        severity: 'error',
                        detail: `${plan.rel} 解析失败：${parsed.error ?? '顶层不是对象'}`,
                    },
                ],
            };
        }
        if (!applyOpsToFragmentRaw(parsed.raw, plan.ops)) {
            return base;
        }
        dumpYamlAtomic(plan.file, parsed.raw);
        return { ...base, written: true };
    }
    let written = false;
    updateCanvasDoc(root, (doc) => {
        written = applyOps({ nodes: doc.nodes, symbols: doc.symbols, groups: doc.groups }, plan.ops);
        return written;
    });
    return { ...base, written };
}
