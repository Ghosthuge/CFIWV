// src/core/mapDiff.ts
//
// Structural diff of two `groups.yaml` files: how the L2/L1/L0/edge counts moved, and which
// symbols / groups / nodes / edges were added, removed or changed. It only reports — it
// never judges, and `groups.yaml` stays the single source of truth.
//
// Why it expands `$name` aliases before parsing: a map hand-written with aliases and the
// same map rewritten by a tool (which always emits full ids) would otherwise diff as "every
// id changed", which is pure noise. Each side is expanded with the alias table of the
// workspace that owns that file.
//
// Pure node + the YAML parser core already uses: the CLI bundle must stay free of `vscode`.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import { expandAliasesInText, loadAliases, rootOfCfiwvFile } from './alias';

/**
 * Every authored field, not just the ones the first version of the script knew: a diff that
 * cannot see `contract` / `status` / `evidence` change is useless for the "回改留档" flow it
 * exists for. `id` / `from` / `to` are the keys, so they are not compared as fields.
 */
const SYMBOL_FIELDS = ['label', 'note', 'color', 'className', 'file', 'kind', 'line'];
const GROUP_FIELDS = ['title', 'level', 'layer', 'band', 'color', 'description', 'contract', 'interfaces', 'nonGoals', 'status', 'members'];
const EDGE_FIELDS = ['label', 'kind', 'color', 'fromHandle', 'toHandle', 'rationale', 'evidence'];

export interface MapDiffEntry {
    added: string[];
    removed: string[];
    changed: Array<{ key: string; fields: string[] }>;
}

export interface MapDiffSet {
    added: string[];
    removed: string[];
}

export interface MapDiffCount {
    key: 'L2' | 'L1' | 'L0' | 'EDGE';
    before: number;
    after: number;
    delta: number;
}

export interface MapDiffResult {
    oldFile: string;
    newFile: string;
    counts: MapDiffCount[];
    /** Sum of |delta| over the counts — how much the map grew or shrank in total. */
    grew: number;
    summary: { changed: boolean; before: string; after: string };
    symbols: MapDiffEntry;
    groups: MapDiffEntry;
    nodes: MapDiffSet;
    edges: MapDiffEntry;
    totals: { added: number; removed: number; changed: number; total: number };
    /** Files whose text was alias-expanded, with how many names the table held. */
    aliasExpanded: Array<{ file: string; names: number }>;
    /** Alias-table errors met while expanding; the diff is still produced without them. */
    warnings: string[];
}

export type MapDiffOutcome = { ok: true; result: MapDiffResult } | { ok: false; reason: string };

interface NormalizedDoc {
    summary: string;
    groups: Array<Record<string, unknown> & { id: string }>;
    nodes: unknown[];
    edges: Array<Record<string, unknown>>;
    symbols: Record<string, Record<string, unknown>>;
    counts: Record<'L2' | 'L1' | 'L0' | 'EDGE', number>;
}

function normalizeValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => String(item));
    }
    if (value === undefined) {
        return null;
    }
    return value;
}

function normalize(doc: Record<string, unknown>): NormalizedDoc {
    const groups = (Array.isArray(doc.groups) ? doc.groups : [])
        .filter((group): group is Record<string, unknown> & { id: string } => Boolean(group) && typeof group === 'object' && Boolean((group as { id?: unknown }).id));
    const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
    const edges = (Array.isArray(doc.edges) ? doc.edges : []).filter(
        (edge): edge is Record<string, unknown> => Boolean(edge) && typeof edge === 'object',
    );
    const symbols = doc.symbols && typeof doc.symbols === 'object' && !Array.isArray(doc.symbols)
        ? (doc.symbols as Record<string, Record<string, unknown>>)
        : {};
    return {
        summary: typeof doc.summary === 'string' ? doc.summary.trim() : '',
        groups,
        nodes,
        edges,
        symbols,
        counts: {
            L2: groups.filter((group) => group.level === 2).length,
            L1: groups.filter((group) => group.level === 1).length,
            L0: nodes.length,
            EDGE: edges.length,
        },
    };
}

function diffFields(before: Record<string, unknown>, after: Record<string, unknown>, fields: string[]): string[] {
    const changed: string[] = [];
    for (const field of fields) {
        const same = JSON.stringify(normalizeValue(before[field])) === JSON.stringify(normalizeValue(after[field]));
        if (!same) {
            changed.push(field);
        }
    }
    return changed;
}

function diffMap(oldEntries: Array<[string, Record<string, unknown>]>, newEntries: Array<[string, Record<string, unknown>]>, fields: string[]): MapDiffEntry {
    const oldMap = new Map(oldEntries);
    const newMap = new Map(newEntries);
    const added: string[] = [];
    const removed: string[] = [];
    const changed: Array<{ key: string; fields: string[] }> = [];
    for (const key of newMap.keys()) {
        if (!oldMap.has(key)) {
            added.push(key);
        }
    }
    for (const key of oldMap.keys()) {
        if (!newMap.has(key)) {
            removed.push(key);
        }
    }
    for (const key of newMap.keys()) {
        if (!oldMap.has(key)) {
            continue;
        }
        const fieldDiff = diffFields(oldMap.get(key) as Record<string, unknown>, newMap.get(key) as Record<string, unknown>, fields);
        if (fieldDiff.length) {
            changed.push({ key, fields: fieldDiff });
        }
    }
    added.sort((a, b) => a.localeCompare(b));
    removed.sort((a, b) => a.localeCompare(b));
    changed.sort((a, b) => a.key.localeCompare(b.key));
    return { added, removed, changed };
}

function diffSet(oldValues: unknown[], newValues: unknown[]): MapDiffSet {
    const oldSet = new Set(oldValues.map((value) => String(value)));
    const newSet = new Set(newValues.map((value) => String(value)));
    return {
        added: [...newSet].filter((item) => !oldSet.has(item)).sort(),
        removed: [...oldSet].filter((item) => !newSet.has(item)).sort(),
    };
}

function readDoc(file: string, warnings: string[], aliasExpanded: Array<{ file: string; names: number }>): Record<string, unknown> | { error: string } {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return { error: '读不到文件（不存在或不可读）' };
    }
    // Alias expansion is best effort: without it the ids still diff, they just look noisier.
    const root = rootOfCfiwvFile(file);
    if (root) {
        const { table, issues } = loadAliases(root);
        for (const issue of issues || []) {
            if (issue && issue.severity === 'error') {
                warnings.push(`${issue.code}: ${issue.detail}`);
            }
        }
        if (table && table.size > 0) {
            aliasExpanded.push({ file, names: table.size });
            text = expandAliasesInText(text, table);
        }
    }
    let doc: unknown;
    try {
        doc = yaml.load(text);
    } catch {
        return { error: '不是合法 YAML' };
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        return { error: '顶层不是映射（不是 groups.yaml 吗）' };
    }
    return doc as Record<string, unknown>;
}

/** Diff two map files. Refusals stay path-free: this text is printed to the agent's reader. */
export function diffMapFiles(oldFile: string, newFile: string): MapDiffOutcome {
    const warnings: string[] = [];
    const aliasExpanded: Array<{ file: string; names: number }> = [];
    const oldRaw = readDoc(path.resolve(oldFile), warnings, aliasExpanded);
    if ('error' in oldRaw) {
        return { ok: false, reason: `旧文件${oldRaw.error}` };
    }
    const newRaw = readDoc(path.resolve(newFile), warnings, aliasExpanded);
    if ('error' in newRaw) {
        return { ok: false, reason: `新文件${newRaw.error}` };
    }
    const oldDoc = normalize(oldRaw);
    const newDoc = normalize(newRaw);

    const counts: MapDiffCount[] = (['L2', 'L1', 'L0', 'EDGE'] as const).map((key) => {
        const before = oldDoc.counts[key];
        const after = newDoc.counts[key];
        return { key, before, after, delta: after - before };
    });
    const grew = counts.reduce((sum, item) => sum + Math.abs(item.delta), 0);

    const symbols = diffMap(Object.entries(oldDoc.symbols), Object.entries(newDoc.symbols), SYMBOL_FIELDS);
    const groups = diffMap(
        oldDoc.groups.map((group) => [group.id, group] as [string, Record<string, unknown>]),
        newDoc.groups.map((group) => [group.id, group] as [string, Record<string, unknown>]),
        GROUP_FIELDS,
    );
    const nodes = diffSet(oldDoc.nodes, newDoc.nodes);
    const edgeKey = (edge: Record<string, unknown>): string => `${edge.from || '（缺 from）'} -> ${edge.to || '（缺 to）'}`;
    const edges = diffMap(
        oldDoc.edges.map((edge) => [edgeKey(edge), edge] as [string, Record<string, unknown>]),
        newDoc.edges.map((edge) => [edgeKey(edge), edge] as [string, Record<string, unknown>]),
        EDGE_FIELDS,
    );

    const summaryChanged = oldDoc.summary !== newDoc.summary;
    const sectionTotals =
        symbols.added.length + symbols.removed.length + symbols.changed.length +
        groups.added.length + groups.removed.length + groups.changed.length +
        nodes.added.length + nodes.removed.length +
        edges.added.length + edges.removed.length + edges.changed.length;

    return {
        ok: true,
        result: {
            oldFile: path.resolve(oldFile),
            newFile: path.resolve(newFile),
            counts,
            grew,
            summary: { changed: summaryChanged, before: oldDoc.summary, after: newDoc.summary },
            symbols,
            groups,
            nodes,
            edges,
            totals: {
                added: symbols.added.length + groups.added.length + nodes.added.length + edges.added.length,
                removed: symbols.removed.length + groups.removed.length + nodes.removed.length + edges.removed.length,
                changed: symbols.changed.length + groups.changed.length + edges.changed.length + (summaryChanged ? 1 : 0),
                total: sectionTotals + (summaryChanged ? 1 : 0),
            },
            aliasExpanded,
            warnings,
        },
    };
}

function sign(value: number): string {
    return value > 0 ? `+${value}` : value < 0 ? `${value}` : '0';
}

function entrySection(title: string, diff: MapDiffEntry, lines: string[]): void {
    lines.push(`== ${title} ==`);
    let total = 0;
    for (const key of diff.added) {
        lines.push(`  + ${key}`);
        total += 1;
    }
    for (const key of diff.removed) {
        lines.push(`  - ${key}`);
        total += 1;
    }
    for (const item of diff.changed) {
        lines.push(`  ~ ${item.key}（${item.fields.join(',')}）`);
        total += 1;
    }
    if (total === 0) {
        lines.push('  （无增删改）');
    }
    lines.push('');
}

function setSection(title: string, diff: MapDiffSet, lines: string[]): void {
    lines.push(`== ${title} ==`);
    for (const key of diff.added) {
        lines.push(`  + ${key}`);
    }
    for (const key of diff.removed) {
        lines.push(`  - ${key}`);
    }
    if (diff.added.length + diff.removed.length === 0) {
        lines.push('  （无增删改）');
    }
    lines.push('');
}

export function formatMapDiff(result: MapDiffResult): string {
    const lines: string[] = [];
    lines.push(`map-diff: ${result.oldFile}`);
    lines.push(`       -> ${result.newFile}`);
    lines.push('（只报告增删改，不判对错；groups.yaml 仍是唯一真源）');
    lines.push('');
    lines.push('== 计数 ==');
    for (const item of result.counts) {
        const label = item.key === 'L2' ? 'L2 模块' : item.key === 'L1' ? 'L1 构件' : item.key === 'L0' ? 'L0 节点' : 'L0 边  ';
        lines.push(`${label}   ${item.before} → ${item.after}   (${sign(item.delta)})`);
    }
    lines.push('');
    if (result.summary.changed) {
        lines.push('== summary（L3 一句话）==');
        lines.push('  ~ 内容变化');
        lines.push(`    旧: ${result.summary.before || '（空）'}`);
        lines.push(`    新: ${result.summary.after || '（空）'}`);
        lines.push('');
    }
    entrySection('symbols（L0 符号注解，按 id）', result.symbols, lines);
    entrySection('groups（L1 构件 / L2 模块，按 id）', result.groups, lines);
    setSection('nodes（接入节点）', result.nodes, lines);
    entrySection('edges（按 from -> to）', result.edges, lines);
    lines.push('== 合计 ==');
    if (result.totals.total === 0) {
        lines.push('增 0 / 删 0 / 改 0（0 变化）');
    } else {
        lines.push(`增 ${result.totals.added} / 删 ${result.totals.removed} / 改 ${result.totals.changed}（共 ${result.totals.total} 处变化）`);
    }
    if (result.grew > 0) {
        lines.push(`数量净变化合计 ${result.grew}（绝对值之和，见上「计数」）`);
    }
    return lines.join('\n');
}
