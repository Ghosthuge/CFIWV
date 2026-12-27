// src/core/mapEditor.ts
// Unified CRUD interface for editing `.cfiwv/groups.yaml` and related files.
//
// Every write method follows the same pattern: when `write` is false it reports
// what would change (dry-run); when true it mutates, validates, and writes back.
// The heavy lifting is delegated to the existing primitives in groups.ts,
// layout.ts, view.ts, and alias.ts; operations that have no existing primitive
// (bands, aliases, includes, member add/remove) are implemented here.
//
// Layering rule: pure Node, no `vscode` import.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';

import {
    groupsPath,
    loadCanvasDoc,
    loadMapDoc,
    updateCanvasDoc,
    addNode as groupsAddNode,
    removeNode as groupsRemoveNode,
    addEdge as groupsAddEdge,
    removeEdge as groupsRemoveEdge,
    updateAnnotation,
    updateEdge,
    deleteGroupInMap,
    updateGroupInMap,
    updateGroup,
    deleteGroup,
    validateBands,
    makeGroupRef,
    isGroupRef,
    groupRefId,
    saveAnnotations,
    updateFragmentDoc,
    resolveFragmentPath,
    mergeAnnotation,
    GROUP_STATUSES,
    isGroupStatus,
} from './groups';
import type {
    CanvasDoc,
    GroupBox,
    GroupStatus,
    StoredEdge,
    AnnotationMap,
    BandDef,
} from './groups';
import { loadLayout, writeLayout, pruneLayout, layoutPath } from './layout';
import { loadView, saveView, viewPath } from './view';
import { loadAliases, aliasesPath, ALIASES_SCHEMA } from './alias';
import { scenesPath } from './mapDoctor';

function escapeForRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Report shape
// ---------------------------------------------------------------------------

export interface MapEditorReport {
    action: string;
    write: boolean;
    changes: Array<{ file: string; kind: string; count: number }>;
    error?: string;
    warnings: string[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relFile(root: string, file: string): string {
    return path.relative(root, file).split(path.sep).join('/');
}

function okReport(action: string, write: boolean): MapEditorReport {
    return { action, write, changes: [], warnings: [] };
}

function errReport(action: string, write: boolean, error: string): MapEditorReport {
    return { action, write, changes: [], error, warnings: [] };
}

/**
 * `status` is an enum (design | impl | verified); an empty value means "clear it".
 * Anything else is a typo and must not reach the file.
 */
function invalidStatus(status: string | undefined): string | undefined {
    if (status === undefined) {
        return undefined;
    }
    const value = status.trim();
    if (value === '' || isGroupStatus(value)) {
        return undefined;
    }
    return `invalid status「${value}」: expected ${GROUP_STATUSES.join(' / ')} (or an empty value to clear it)`;
}

/** Merge `fields` into a StoredEdge in place (plain fields; ownership is the caller's job). */
function applyEdgeFields(
    edge: StoredEdge,
    fields: { kind?: string; label?: string; fromHandle?: string; toHandle?: string; evidence?: string },
): void {
    if (fields.label !== undefined) {
        if (fields.label.trim()) {
            edge.label = fields.label.trim();
        } else {
            delete edge.label;
        }
    }
    if (fields.kind !== undefined) {
        if (fields.kind === 'manual' || fields.kind === 'confirmed') {
            edge.kind = fields.kind;
        } else {
            delete edge.kind;
        }
    }
    for (const side of ['fromHandle', 'toHandle'] as const) {
        const value = fields[side];
        if (value === undefined) {
            continue;
        }
        if (value === 't' || value === 'r' || value === 'b' || value === 'l') {
            edge[side] = value;
        } else {
            delete edge[side];
        }
    }
    if (fields.evidence !== undefined) {
        if (fields.evidence.trim()) {
            edge.evidence = fields.evidence.trim();
        } else {
            delete edge.evidence;
        }
    }
}

function readRawYaml(file: string): Record<string, unknown> | undefined {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
    try {
        const parsed = yaml.load(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return undefined;
        }
        return parsed as Record<string, unknown>;
    } catch {
        return undefined;
    }
}

function writeRawYaml(file: string, doc: Record<string, unknown>): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = yaml.dump(doc, { lineWidth: 200, noRefs: true, sortKeys: false });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
}

/**
 * Validate the document after a mutation. Returns an error string when the
 * mutation would introduce a structural problem; undefined when clean.
 */
function validateDoc(doc: CanvasDoc): string | undefined {
    // Duplicate group ids
    const groupIds = new Set<string>();
    for (const group of doc.groups) {
        if (groupIds.has(group.id)) {
            return `duplicate group id: group:${group.id}`;
        }
        groupIds.add(group.id);
    }
    // Duplicate nodes
    const nodeSet = new Set<string>();
    for (const node of doc.nodes) {
        if (nodeSet.has(node)) {
            return `duplicate node: ${node}`;
        }
        nodeSet.add(node);
    }
    // Edges referencing non-existent endpoints (only when nodes are declared)
    const allRefs = new Set<string>(doc.nodes);
    for (const group of doc.groups) {
        allRefs.add(makeGroupRef(group.id));
    }
    if (doc.nodes.length > 0 || doc.groups.length > 0) {
        for (const edge of doc.edges) {
            for (const end of [edge.from, edge.to]) {
                if (isGroupRef(end)) {
                    const id = groupRefId(end);
                    if (!groupIds.has(id)) {
                        return `edge endpoint ${end} does not exist`;
                    }
                } else if (doc.nodes.length > 0 && !nodeSet.has(end)) {
                    return `edge endpoint ${end} is not in nodes`;
                }
            }
        }
    }
    // Band contract
    const bandIssues = validateBands(doc);
    for (const issue of bandIssues) {
        if (issue.severity === 'error') {
            return issue.detail;
        }
    }
    return undefined;
}

/**
 * Remove `group:<id>` references from layout, view, and scenes files.
 * Returns change descriptions for the report.
 */
function cascadeCleanupGroup(
    root: string,
    id: string,
    write: boolean,
): Array<{ file: string; kind: string; count: number }> {
    const changes: Array<{ file: string; kind: string; count: number }> = [];
    const ref = makeGroupRef(id);

    // Layout: remove position key
    const layout = loadLayout(root);
    if (ref in layout.positions) {
        if (write) {
            const positions = { ...layout.positions };
            delete positions[ref];
            writeLayout(root, positions);
        }
        changes.push({ file: relFile(root, layoutPath(root)), kind: '坐标键', count: 1 });
    }

    // View: remove from visible and folded lists
    const view = loadView(root);
    let viewCount = 0;
    const visible: Record<string, string[]> = {};
    for (const [level, list] of Object.entries(view.visible)) {
        visible[level] = list.filter((entry) => {
            if (entry === ref) {
                viewCount += 1;
                return false;
            }
            return true;
        });
    }
    const folded: Record<string, string[]> = {};
    for (const [level, list] of Object.entries(view.folded ?? {})) {
        folded[level] = list.filter((entry) => {
            if (entry === ref) {
                viewCount += 1;
                return false;
            }
            return true;
        });
    }
    if (viewCount > 0) {
        if (write) {
            saveView(root, { schema: view.schema, visible, folded, compact: view.compact });
        }
        changes.push({ file: relFile(root, viewPath(root)), kind: '折叠/可见引用', count: viewCount });
    }

    // Scenes: text-level removal of group:<id> references
    let sceneCount = 0;
    let sceneFile: string | undefined;
    try {
        sceneFile = scenesPath(root);
        const text = fs.readFileSync(sceneFile, 'utf8');
        const escapedId = escapeForRegExp(id);
        const pattern = new RegExp(`group:${escapedId}\\b`, 'g');
        const matches = text.match(pattern);
        if (matches) {
            sceneCount = matches.length;
            if (write) {
                const cleaned = text.replace(new RegExp(`\\s*group:${escapedId}\\b`, 'g'), '');
                fs.writeFileSync(sceneFile, cleaned, 'utf8');
            }
        }
    } catch {
        // scenes file may not exist
    }
    if (sceneCount > 0 && sceneFile) {
        changes.push({ file: relFile(root, sceneFile), kind: '场景步骤引用', count: sceneCount });
    }

    return changes;
}

// ---------------------------------------------------------------------------
// MapEditor
// ---------------------------------------------------------------------------

export interface MapEditorOptions {
    /** Write target: a `.cfiwv/maps/*.yaml` fragment instead of the main `groups.yaml`. */
    fragment?: string;
}

export class MapEditor {
    private root: string;
    private fragment?: string;

    constructor(root: string, options?: MapEditorOptions) {
        this.root = root;
        this.fragment = options?.fragment?.trim() || undefined;
    }

    // --- Document-level -------------------------------------------------------

    /** Returns the merged document (main file + included fragments). */
    getDoc(): CanvasDoc {
        return loadMapDoc(this.root).doc;
    }

    /** `--fragment` resolved to a path, or the reason it is not usable. */
    private fragmentTarget(): { rel: string; abs: string } | { error: string } | undefined {
        if (!this.fragment) {
            return undefined;
        }
        const target = resolveFragmentPath(this.root, this.fragment);
        if ('error' in target) {
            return { error: target.error };
        }
        return target;
    }

    /** File that owns `key` in `kind`; undefined when the main file owns it. */
    private fragmentOwner(kind: 'symbols' | 'nodes' | 'groups' | 'edges', key: string): string | undefined {
        const loaded = loadMapDoc(this.root);
        const owner = kind === 'edges' ? loaded.sources.edges[key] : loaded.sources[kind][key];
        if (owner === undefined || owner === loaded.sources.main) {
            return undefined;
        }
        return owner;
    }

    /**
     * Why an item cannot be written right now; undefined when it can.
     * `key` is the provenance-map key (`from\u0000to` for edges), `label` the text shown in errors.
     */
    private ownerBlock(kind: 'symbols' | 'nodes' | 'groups' | 'edges', key: string, label: string, verb: string): string | undefined {
        const owner = this.fragmentOwner(kind, key);
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return target.error;
        }
        if (!owner) {
            if (target) {
                return `${verb} ${label} 在主文件 groups.yaml 中，不能写进 --fragment ${target.rel}（请去掉 --fragment）`;
            }
            return undefined;
        }
        if (target && target.rel === owner) {
            return undefined;
        }
        const hint = target ? `当前 --fragment 是 ${target.rel}` : '当前写入目标是主文件 .cfiwv/groups.yaml';
        return `${verb} ${label} 属于 fragment ${owner}（${hint}）；请加 --fragment ${owner} 或直接编辑该文件。`;
    }

    /** Where a write would land: the `--fragment` file, or the main file. */
    private writeFile(): string {
        const target = this.fragmentTarget();
        if (target && !('error' in target)) {
            return target.rel;
        }
        return relFile(this.root, groupsPath(this.root));
    }

    /** Set the one-sentence summary shown above the architecture view. */
    setSummary(text: string, write: boolean): MapEditorReport {
        const action = 'setSummary';
        const trimmed = text.trim().slice(0, 200);
        const doc = loadCanvasDoc(this.root);
        if (doc.summary === trimmed) {
            return okReport(action, write);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'summary', count: 1 });
            return report;
        }
        updateCanvasDoc(this.root, (d) => {
            d.summary = trimmed || undefined;
            return true;
        });
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'summary', count: 1 });
        return report;
    }

    /**
     * Set the profile field (plugin/service/library/pipeline/monolith).
     * This is stored as a raw YAML key, not part of CanvasDoc.
     */
    setProfile(name: string, write: boolean): MapEditorReport {
        const action = 'setProfile';
        const trimmed = name.trim();
        const file = groupsPath(this.root);
        const raw = readRawYaml(file) ?? {};
        if ((raw.profile as string | undefined) === trimmed) {
            return okReport(action, write);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, file), kind: 'profile', count: 1 });
            return report;
        }
        if (trimmed) {
            raw.profile = trimmed;
        } else {
            delete raw.profile;
        }
        writeRawYaml(file, raw);
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, file), kind: 'profile', count: 1 });
        return report;
    }

    // --- Symbols (annotations) ------------------------------------------------

    /** List all symbol annotations, optionally filtered by kind. */
    listSymbols(filter?: { kind?: string }): Array<{
        sym: string;
        label?: string;
        note?: string;
        file?: string;
        line?: number;
        kind?: string;
    }> {
        const doc = this.getDoc();
        const out: Array<{
            sym: string;
            label?: string;
            note?: string;
            file?: string;
            line?: number;
            kind?: string;
        }> = [];
        for (const [sym, ann] of Object.entries(doc.symbols)) {
            if (filter?.kind && ann.kind !== filter.kind) {
                continue;
            }
            out.push({ sym, label: ann.label, note: ann.note, file: ann.file, line: ann.line, kind: ann.kind });
        }
        return out;
    }

    /** Get one symbol annotation. */
    getSymbol(sym: string): {
        sym: string;
        label?: string;
        note?: string;
        file?: string;
        line?: number;
        kind?: string;
    } | undefined {
        const doc = this.getDoc();
        const ann = doc.symbols[sym];
        if (!ann) {
            return undefined;
        }
        return { sym, label: ann.label, note: ann.note, file: ann.file, line: ann.line, kind: ann.kind };
    }

    /** Add a new symbol annotation (does not add to nodes). */
    addSymbol(
        sym: string,
        annotation: { label?: string; note?: string; file?: string; line?: number; kind?: string },
        write: boolean,
    ): MapEditorReport {
        const action = 'addSymbol';
        const clean = sym.trim();
        if (!clean) {
            return errReport(action, write, 'symbol id must not be empty');
        }
        const doc = this.getDoc();
        const owner = this.fragmentOwner('symbols', clean) ?? this.fragmentOwner('nodes', clean);
        if (doc.symbols[clean] || owner) {
            return errReport(action, write, `symbol ${clean} already exists` + (owner ? `（属于 fragment ${owner}）` : ''));
        }
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return errReport(action, write, target.error);
        }
        const file = target ? target.rel : relFile(this.root, groupsPath(this.root));
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file, kind: 'symbol', count: 1 });
            return report;
        }
        try {
            if (target) {
                updateFragmentDoc(this.root, target.rel, (d) => {
                    d.symbols = mergeAnnotation(d.symbols, clean, annotation);
                    return true;
                });
            } else {
                // Delegates to updateAnnotation which handles fragment ownership checks
                updateAnnotation(this.root, clean, annotation);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file, kind: 'symbol', count: 1 });
        return report;
    }

    /** Update fields of an existing symbol annotation. */
    setSymbol(
        sym: string,
        fields: { label?: string; note?: string; file?: string; line?: number; kind?: string },
        write: boolean,
    ): MapEditorReport {
        const action = 'setSymbol';
        const clean = sym.trim();
        if (!clean) {
            return errReport(action, write, 'symbol id must not be empty');
        }
        const doc = this.getDoc();
        if (!doc.symbols[clean]) {
            return errReport(action, write, `symbol ${clean} does not exist`);
        }
        const blocked = this.ownerBlock('symbols', clean, clean, 'symbol');
        if (blocked) {
            return errReport(action, write, blocked);
        }
        const target = this.fragmentTarget();
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: this.writeFile(), kind: 'symbol', count: 1 });
            return report;
        }
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, (d) => {
                    d.symbols = mergeAnnotation(d.symbols, clean, fields);
                    return true;
                });
            } else {
                updateAnnotation(this.root, clean, fields);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: this.writeFile(), kind: 'symbol', count: 1 });
        return report;
    }

    /**
     * Remove only the annotation from `symbols:`. The node stays in `nodes:`,
     * stays in group members, edges remain. NOT a cascade.
     */
    removeSymbol(sym: string, write: boolean): MapEditorReport {
        const action = 'removeSymbol';
        const clean = sym.trim();
        if (!clean) {
            return errReport(action, write, 'symbol id must not be empty');
        }
        const doc = this.getDoc();
        if (!doc.symbols[clean]) {
            return errReport(action, write, `symbol ${clean} does not exist`);
        }
        const blocked = this.ownerBlock('symbols', clean, clean, 'symbol');
        if (blocked) {
            return errReport(action, write, blocked);
        }
        const target = this.fragmentTarget();
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: this.writeFile(), kind: 'symbol', count: 1 });
            return report;
        }
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, (d) => {
                    if (!(clean in d.symbols)) {
                        return false;
                    }
                    delete d.symbols[clean];
                    return true;
                });
            } else {
                // Remove from the symbols map only; preserve nodes/members/edges.
                // `doc.symbols` is merged, but saveAnnotations only writes main-owned entries.
                const next: AnnotationMap = { ...doc.symbols };
                delete next[clean];
                saveAnnotations(this.root, next);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: this.writeFile(), kind: 'symbol', count: 1 });
        return report;
    }

    // --- Nodes ----------------------------------------------------------------

    /** List all attached function anchors. */
    listNodes(): string[] {
        return loadCanvasDoc(this.root).nodes;
    }

    /** Attach one function anchor. */
    addNode(sym: string, write: boolean): MapEditorReport {
        const action = 'addNode';
        const clean = sym.trim();
        if (isGroupRef(clean)) return errReport(action, write, '组引用不能作为 L0 节点');
        if (!clean) {
            return errReport(action, write, 'symbol id must not be empty');
        }
        const doc = this.getDoc();
        const owner = this.fragmentOwner('nodes', clean) ?? this.fragmentOwner('symbols', clean);
        if (doc.nodes.includes(clean)) {
            return okReport(action, write);
        }
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return errReport(action, write, target.error);
        }
        if (owner && !(target && !('error' in target) && target.rel === owner)) {
            return errReport(action, write, `节点 ${clean} 已在 fragment ${owner} 中声明（已接入）；请加 --fragment ${owner} 或直接编辑该文件`);
        }
        const file = target ? target.rel : relFile(this.root, groupsPath(this.root));
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file, kind: 'node', count: 1 });
            return report;
        }
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, (d) => {
                    if (d.nodes.includes(clean)) {
                        return false;
                    }
                    d.nodes.push(clean);
                    return true;
                });
            } else {
                groupsAddNode(this.root, clean);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file, kind: 'node', count: 1 });
        return report;
    }

    /**
     * Add a fully-integrated node: symbol annotation + node anchor + group member.
     * One atomic operation instead of three separate calls (addSymbol + addNode + addMember).
     */
    addCompleteNode(
        sym: string,
        annotation: { label?: string; note?: string; file?: string; line?: number; kind?: string },
        groupId: string,
        write: boolean,
    ): MapEditorReport {
        const action = 'addCompleteNode';
        const clean = sym.trim();
        const cleanGroup = groupId.trim();
        if (!clean) return errReport(action, write, 'symbol id must not be empty');
        if (!cleanGroup) return errReport(action, write, 'group id must not be empty');
        const doc = this.getDoc();
        const group = doc.groups.find((g) => g.id === cleanGroup);
        if (!group) return errReport(action, write, `group:${cleanGroup} does not exist`);
        if (group.level !== 1 || group.members.some(member => member.startsWith('group:'))) {
            return errReport(action, write, `group:${cleanGroup} 不是 L1 构件，先选定符号所属的 L1`);
        }
        if (clean.startsWith('group:')) return errReport(action, write, '组引用不能作为 L0 节点');
        if (annotation.line !== undefined && (!Number.isSafeInteger(annotation.line) || annotation.line < 1)) {
            return errReport(action, write, 'line 必须是正整数');
        }
        if (doc.symbols[clean]) return errReport(action, write, `symbol ${clean} already exists`);
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return errReport(action, write, target.error);
        }
        const groupOwner = this.fragmentOwner('groups', cleanGroup);
        if (groupOwner) {
            if (!(target && !('error' in target) && target.rel === groupOwner)) {
                return errReport(action, write, `group:${cleanGroup} 属于 fragment ${groupOwner}，请加 --fragment ${groupOwner}`);
            }
        } else if (target && !('error' in target)) {
            return errReport(action, write, `group:${cleanGroup} 在主文件 groups.yaml 中，不能把节点写进 --fragment ${target.rel}`);
        }
        const file = target ? target.rel : relFile(this.root, groupsPath(this.root));
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file, kind: 'complete-node', count: 1 });
            return report;
        }
        const apply = (d: CanvasDoc): boolean => {
            // 1. Add symbol annotation
            if (!d.symbols[clean]) {
                d.symbols[clean] = { ...annotation };
            }
            // 2. Add to nodes array
            if (!d.nodes.includes(clean)) {
                d.nodes.push(clean);
            }
            // 3. Add to group members
            const g = d.groups.find((item) => item.id === cleanGroup);
            if (g && !g.members.includes(clean)) {
                g.members.push(clean);
            }
            return true;
        };
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, apply);
            } else {
                updateCanvasDoc(this.root, apply);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file, kind: 'complete-node', count: 1 });
        return report;
    }

    /**
     * Detach one function anchor. Cascade: nodes, members, symbols, edges,
     * layout, view, scenes. Delegated to the existing removeNode which already
     * handles the groups.yaml cascade.
     */
    removeNode(sym: string, write: boolean): MapEditorReport {
        const action = 'removeNode';
        const clean = sym.trim();
        if (!clean) {
            return errReport(action, write, 'symbol id must not be empty');
        }
        const doc = this.getDoc();
        if (!doc.nodes.includes(clean)) {
            return errReport(action, write, `node ${clean} does not exist`);
        }
        const owner = this.fragmentOwner('nodes', clean) ?? this.fragmentOwner('symbols', clean);
        if (owner) {
            return errReport(action, write, `节点 ${clean} 属于 fragment ${owner}，由模块 owner 维护；CLI 不级联删除 fragment 内容（请改 ${owner} 并清理引用）`);
        }
        if (!write) {
            const report = okReport(action, false);
            // Count what would change
            let count = 1; // the node itself
            // Members
            for (const group of doc.groups) {
                if (group.members.includes(clean)) {
                    count += 1;
                }
            }
            // Symbols
            if (doc.symbols[clean]) {
                count += 1;
            }
            // Edges
            const edgeCount = doc.edges.filter((e) => e.from === clean || e.to === clean).length;
            if (edgeCount > 0) {
                count += edgeCount;
            }
            report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'node/members/symbols/edges', count });
            // Layout
            const layout = loadLayout(this.root);
            if (clean in layout.positions) {
                report.changes.push({ file: relFile(this.root, layoutPath(this.root)), kind: '坐标键', count: 1 });
            }
            return report;
        }
        try {
            groupsRemoveNode(this.root, clean);
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        // Clean layout
        pruneLayout(this.root, (key) => key !== clean);
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'node cascade', count: 1 });
        return report;
    }

    // --- Groups ---------------------------------------------------------------

    /** List groups, optionally filtered by level. */
    listGroups(filter?: { level?: number }): Array<{
        id: string;
        title: string;
        level: number;
        description?: string;
        layer?: string;
        contract?: string;
        interfaces?: string;
        nonGoals?: string;
        status?: GroupStatus;
        memberCount: number;
    }> {
        const doc = this.getDoc();
        return doc.groups
            .filter((g) => filter?.level === undefined || g.level === filter.level)
            .map((g) => ({
                id: g.id,
                title: g.title,
                level: g.level,
                ...(g.description ? { description: g.description } : {}),
                ...(g.layer ? { layer: g.layer } : {}),
                ...(g.contract ? { contract: g.contract } : {}),
                ...(g.interfaces ? { interfaces: g.interfaces } : {}),
                ...(g.nonGoals ? { nonGoals: g.nonGoals } : {}),
                ...(g.status ? { status: g.status } : {}),
                memberCount: g.members.length,
            }));
    }

    /** Get one group by id. */
    getGroup(id: string): GroupBox | undefined {
        const doc = this.getDoc();
        return doc.groups.find((g) => g.id === id);
    }

    /** Create a new group with the given members. */
    addGroup(
        id: string,
        fields: {
            title: string;
            level?: number;
            description?: string;
            layer?: string;
            members?: string[];
            contract?: string;
            interfaces?: string;
            nonGoals?: string;
            status?: string;
        },
        write: boolean,
    ): MapEditorReport {
        const action = 'addGroup';
        const cleanId = id.trim();
        if (!cleanId) {
            return errReport(action, write, 'group id must not be empty');
        }
        const statusError = invalidStatus(fields.status);
        if (statusError) {
            return errReport(action, write, statusError);
        }
        const doc = this.getDoc();
        if (doc.groups.some((g) => g.id === cleanId)) {
            const owner = this.fragmentOwner('groups', cleanId);
            return errReport(action, write, `group:${cleanId} already exists` + (owner ? `（属于 fragment ${owner}）` : ''));
        }
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return errReport(action, write, target.error);
        }
        const file = target ? target.rel : relFile(this.root, groupsPath(this.root));
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file, kind: 'group', count: 1 });
            return report;
        }
        // Build the group manually and use updateCanvasDoc
        const level = fields.level ?? 1;
        const members = fields.members ?? [];
        const newGroup: GroupBox = {
            id: cleanId,
            title: fields.title.trim() || cleanId,
            level,
            members: [...members],
        };
        if (fields.description) {
            newGroup.description = fields.description.trim().slice(0, 500);
        }
        if (fields.layer) {
            newGroup.layer = fields.layer.trim();
            newGroup.band = fields.layer.trim();
        }
        // Same 500-char cap as the loader (`textField`), so nothing is truncated twice.
        for (const key of ['contract', 'interfaces', 'nonGoals'] as const) {
            const text = fields[key]?.trim().slice(0, 500);
            if (text) {
                newGroup[key] = text;
            }
        }
        if (fields.status !== undefined) {
            const status = fields.status.trim();
            if (isGroupStatus(status)) {
                newGroup.status = status;
            }
        }
        // Validate before write
        const testDoc = { ...doc, groups: [...doc.groups, newGroup] };
        const validationError = validateDoc(testDoc);
        if (validationError) {
            return errReport(action, true, validationError);
        }
        const pushGroup = (d: CanvasDoc): boolean => {
            if (d.groups.some((g) => g.id === cleanId)) {
                return false;
            }
            d.groups.push(newGroup);
            return true;
        };
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, pushGroup);
            } else {
                updateCanvasDoc(this.root, pushGroup);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file, kind: 'group', count: 1 });
        return report;
    }

    /** Update fields of an existing group. */
    setGroup(
        id: string,
        fields: {
            title?: string;
            level?: number;
            description?: string;
            layer?: string;
            contract?: string;
            interfaces?: string;
            nonGoals?: string;
            status?: string;
        },
        write: boolean,
    ): MapEditorReport {
        const action = 'setGroup';
        const cleanId = id.trim();
        if (!cleanId) {
            return errReport(action, write, 'group id must not be empty');
        }
        const statusError = invalidStatus(fields.status);
        if (statusError) {
            return errReport(action, write, statusError);
        }
        const doc = this.getDoc();
        if (!doc.groups.some((g) => g.id === cleanId)) {
            return errReport(action, write, `group:${cleanId} does not exist`);
        }
        const blocked = this.ownerBlock('groups', cleanId, cleanId, 'group');
        if (blocked) {
            return errReport(action, write, blocked);
        }
        const target = this.fragmentTarget();
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: this.writeFile(), kind: 'group', count: 1 });
            return report;
        }
        // Build the patch for updateGroupInMap
        const patch: Parameters<typeof updateGroupInMap>[3] = {};
        if (fields.title !== undefined) {
            patch.title = fields.title;
        }
        if (fields.description !== undefined) {
            patch.description = fields.description;
        }
        // Design fields + status go through the same patch (same 500-char cap as the loader).
        for (const key of ['contract', 'interfaces', 'nonGoals', 'status'] as const) {
            if (fields[key] !== undefined) {
                patch[key] = fields[key];
            }
        }
        const layerValue = fields.layer;
        const levelValue = fields.level;
        // One mutator shared by the main file and a `--fragment` target.
        const apply = (d: CanvasDoc): boolean => {
            if (!d.groups.some((g) => g.id === cleanId)) {
                return false;
            }
            if (Object.keys(patch).length > 0) {
                d.groups = updateGroup(d.groups, cleanId, patch);
            }
            // Handle layer/band separately since updateGroup doesn't cover them
            if (layerValue !== undefined) {
                const group = d.groups.find((g) => g.id === cleanId);
                if (!group) {
                    return false;
                }
                const layer = layerValue.trim();
                if (layer) {
                    group.layer = layer;
                    group.band = layer;
                } else {
                    delete group.layer;
                    delete group.band;
                }
            }
            // Handle level change
            if (levelValue !== undefined) {
                const group = d.groups.find((g) => g.id === cleanId);
                if (!group) {
                    return false;
                }
                group.level = levelValue;
            }
            return true;
        };
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, apply);
            } else {
                // `updateGroupInMap` only guards include ownership and computes the new list;
                // the write itself happens below, on the main document.
                const result = updateGroupInMap(this.root, doc.groups, cleanId, patch);
                if (result.reason) {
                    return errReport(action, true, result.reason);
                }
                updateCanvasDoc(this.root, apply);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: this.writeFile(), kind: 'group', count: 1 });
        return report;
    }

    /**
     * Remove a group. Cascade: parent members, edges with group:<id> endpoints,
     * layout, view, scenes.
     */
    removeGroup(id: string, write: boolean): MapEditorReport {
        const action = 'removeGroup';
        const cleanId = id.trim();
        if (!cleanId) {
            return errReport(action, write, 'group id must not be empty');
        }
        const doc = this.getDoc();
        if (!doc.groups.some((g) => g.id === cleanId)) {
            return errReport(action, write, `group:${cleanId} does not exist`);
        }
        const ref = makeGroupRef(cleanId);
        const blocked = this.ownerBlock('groups', cleanId, cleanId, 'group');
        if (blocked) {
            return errReport(action, write, blocked);
        }
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return errReport(action, write, target.error);
        }
        const file = target ? target.rel : relFile(this.root, groupsPath(this.root));
        const deleteFrom = (d: CanvasDoc): boolean => {
            const groupsBefore = d.groups.length;
            const edgesBefore = d.edges.length;
            d.groups = deleteGroup(d.groups, cleanId);
            // Remove edges referencing this group
            d.edges = d.edges.filter((e) => e.from !== ref && e.to !== ref);
            return d.groups.length !== groupsBefore || d.edges.length !== edgesBefore;
        };
        if (!write) {
            const report = okReport(action, false);
            let count = 1; // the group itself
            // Parent member references (merged doc)
            for (const group of doc.groups) {
                if (group.members.includes(ref)) {
                    count += 1;
                }
            }
            // Edges (merged doc)
            const edgeCount = doc.edges.filter((e) => e.from === ref || e.to === ref).length;
            count += edgeCount;
            report.changes.push({ file, kind: 'group/members/edges', count });
            // Layout/view/scenes
            const cascadeChanges = cascadeCleanupGroup(this.root, cleanId, false);
            report.changes.push(...cascadeChanges);
            return report;
        }
        // Check fragment ownership
        try {
            if (!(target && !('error' in target))) {
                const result = deleteGroupInMap(this.root, doc.groups, cleanId);
                if (result.reason) {
                    return errReport(action, true, result.reason);
                }
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        // Write the groups change: remove the group and clean member references
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, deleteFrom);
            } else {
                updateCanvasDoc(this.root, deleteFrom);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        // Cascade cleanup: layout, view, scenes
        const cascadeChanges = cascadeCleanupGroup(this.root, cleanId, true);
        const report = okReport(action, true);
        report.changes.push({ file, kind: 'group cascade', count: 1 });
        report.changes.push(...cascadeChanges);
        return report;
    }

    // --- Group Members --------------------------------------------------------

    /** List members of a group. */
    listMembers(groupId: string): string[] {
        const doc = this.getDoc();
        const group = doc.groups.find((g) => g.id === groupId);
        return group ? [...group.members] : [];
    }

    /** Add a member to a group. `ref` is a symbol id or `group:<id>`. */
    addMember(groupId: string, ref: string, write: boolean): MapEditorReport {
        const action = 'addMember';
        const cleanGroup = groupId.trim();
        const cleanRef = ref.trim();
        if (!cleanGroup) {
            return errReport(action, write, 'group id must not be empty');
        }
        if (!cleanRef) {
            return errReport(action, write, 'member ref must not be empty');
        }
        const doc = this.getDoc();
        const group = doc.groups.find((g) => g.id === cleanGroup);
        if (!group) {
            return errReport(action, write, `group:${cleanGroup} does not exist`);
        }
        if (group.members.includes(cleanRef)) {
            return okReport(action, write);
        }
        if (!isGroupRef(cleanRef) && (group.level !== 1 || group.members.some(isGroupRef))) {
            return errReport(action, write, `group:${cleanGroup} 不是 L1 构件，不能直接挂符号`);
        }
        if (isGroupRef(cleanRef) && group.members.some(member => !isGroupRef(member))) {
            return errReport(action, write, '构件已有符号成员，不能混入子组导致符号失去 L1 归属');
        }
        // Validate the reference target exists
        if (isGroupRef(cleanRef)) {
            const targetId = groupRefId(cleanRef);
            if (!doc.groups.some((g) => g.id === targetId)) {
                return errReport(action, write, `${cleanRef} does not exist`);
            }
        }
        // A group lives in exactly one file: write membership where the group is declared.
        const owner = this.fragmentOwner('groups', cleanGroup);
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return errReport(action, write, target.error);
        }
        if (target && owner && target.rel !== owner) {
            return errReport(action, write, `group:${cleanGroup} 属于 fragment ${owner}，--fragment 应指向它（当前 ${target.rel}）`);
        }
        if (target && !owner) {
            return errReport(action, write, `group:${cleanGroup} 在主文件 groups.yaml 中，不能把成员写进 --fragment ${target.rel}`);
        }
        const file = owner ?? relFile(this.root, groupsPath(this.root));
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file, kind: 'member', count: 1 });
            return report;
        }
        const apply = (d: CanvasDoc): boolean => {
            const g = d.groups.find((item) => item.id === cleanGroup);
            if (!g || g.members.includes(cleanRef)) {
                return false;
            }
            g.members.push(cleanRef);
            return true;
        };
        try {
            if (owner) {
                updateFragmentDoc(this.root, owner, apply);
            } else {
                updateCanvasDoc(this.root, apply);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file, kind: 'member', count: 1 });
        return report;
    }

    /** Remove a member from a group. */
    removeMember(groupId: string, ref: string, write: boolean): MapEditorReport {
        const action = 'removeMember';
        const cleanGroup = groupId.trim();
        const cleanRef = ref.trim();
        if (!cleanGroup) {
            return errReport(action, write, 'group id must not be empty');
        }
        if (!cleanRef) {
            return errReport(action, write, 'member ref must not be empty');
        }
        const doc = this.getDoc();
        const group = doc.groups.find((g) => g.id === cleanGroup);
        if (!group) {
            return errReport(action, write, `group:${cleanGroup} does not exist`);
        }
        if (!group.members.includes(cleanRef)) {
            return okReport(action, write);
        }
        const owner = this.fragmentOwner('groups', cleanGroup);
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return errReport(action, write, target.error);
        }
        if (target && owner && target.rel !== owner) {
            return errReport(action, write, `group:${cleanGroup} 属于 fragment ${owner}，--fragment 应指向它（当前 ${target.rel}）`);
        }
        if (target && !owner) {
            return errReport(action, write, `group:${cleanGroup} 在主文件 groups.yaml 中，不能把成员写进 --fragment ${target.rel}`);
        }
        const file = owner ?? relFile(this.root, groupsPath(this.root));
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file, kind: 'member', count: 1 });
            return report;
        }
        const apply = (d: CanvasDoc): boolean => {
            const g = d.groups.find((item) => item.id === cleanGroup);
            if (!g || !g.members.includes(cleanRef)) {
                return false;
            }
            g.members = g.members.filter((m) => m !== cleanRef);
            return true;
        };
        try {
            if (owner) {
                updateFragmentDoc(this.root, owner, apply);
            } else {
                updateCanvasDoc(this.root, apply);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file, kind: 'member', count: 1 });
        return report;
    }

    // --- Edges ----------------------------------------------------------------

    /** List edges, optionally filtered by endpoint. */
    listEdges(filter?: { from?: string; to?: string }): Array<{
        from: string;
        to: string;
        kind?: string;
        label?: string;
        evidence?: string;
    }> {
        const doc = this.getDoc();
        return doc.edges
            .filter((e) => {
                if (filter?.from && e.from !== filter.from) return false;
                if (filter?.to && e.to !== filter.to) return false;
                return true;
            })
            .map((e) => ({
                from: e.from,
                to: e.to,
                ...(e.kind ? { kind: e.kind } : {}),
                ...(e.label ? { label: e.label } : {}),
                ...(e.evidence ? { evidence: e.evidence } : {}),
            }));
    }

    /** Get one edge by its from/to pair. */
    getEdge(from: string, to: string): StoredEdge | undefined {
        const doc = this.getDoc();
        return doc.edges.find((e) => e.from === from && e.to === to);
    }

    /** Add a hand-drawn edge. If the pair already exists, updates fields. */
    addEdge(
        from: string,
        to: string,
        fields: { kind?: string; label?: string; fromHandle?: string; toHandle?: string; evidence?: string },
        write: boolean,
    ): MapEditorReport {
        const action = 'addEdge';
        const cleanFrom = from.trim();
        const cleanTo = to.trim();
        if (!cleanFrom || !cleanTo) {
            return errReport(action, write, 'edge endpoints must not be empty');
        }
        if (cleanFrom === cleanTo) {
            return errReport(action, write, 'edge cannot connect a node to itself');
        }
        const doc = this.getDoc();
        const edgeKey = `${cleanFrom}\u0000${cleanTo}`;
        const exists = doc.edges.some((e) => e.from === cleanFrom && e.to === cleanTo);
        const owner = this.fragmentOwner('edges', edgeKey);
        const target = this.fragmentTarget();
        if (target && 'error' in target) {
            return errReport(action, write, target.error);
        }
        if (target && owner && target.rel !== owner) {
            return errReport(action, write, `边 ${cleanFrom} → ${cleanTo} 属于 fragment ${owner}，--fragment 应指向它（或去掉 --fragment）`);
        }
        if (target && !owner && exists) {
            return errReport(action, write, `边 ${cleanFrom} → ${cleanTo} 在主文件 groups.yaml 中，不能把它写进 --fragment ${target.rel}`);
        }
        const file = target ? target.rel : relFile(this.root, groupsPath(this.root));
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file, kind: exists ? 'edge update' : 'edge', count: 1 });
            return report;
        }
        const edge: StoredEdge = {
            from: cleanFrom,
            to: cleanTo,
            ...(fields.kind === 'manual' || fields.kind === 'confirmed' ? { kind: fields.kind } : {}),
            ...(fields.label ? { label: fields.label.trim() } : {}),
            ...(fields.fromHandle === 't' || fields.fromHandle === 'r' || fields.fromHandle === 'b' || fields.fromHandle === 'l'
                ? { fromHandle: fields.fromHandle }
                : {}),
            ...(fields.toHandle === 't' || fields.toHandle === 'r' || fields.toHandle === 'b' || fields.toHandle === 'l'
                ? { toHandle: fields.toHandle }
                : {}),
            ...(fields.evidence !== undefined ? { evidence: fields.evidence.trim() } : {}),
        };
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, (d) => {
                    const existing = d.edges.find((e) => e.from === cleanFrom && e.to === cleanTo);
                    if (existing) {
                        applyEdgeFields(existing, fields);
                        return true;
                    }
                    d.edges.push(edge);
                    return true;
                });
            } else {
                groupsAddEdge(this.root, edge);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file, kind: exists ? 'edge update' : 'edge', count: 1 });
        return report;
    }

    /** Update fields of an existing edge. */
    setEdge(
        from: string,
        to: string,
        fields: { kind?: string; label?: string; fromHandle?: string; toHandle?: string; evidence?: string },
        write: boolean,
    ): MapEditorReport {
        const action = 'setEdge';
        const cleanFrom = from.trim();
        const cleanTo = to.trim();
        if (!cleanFrom || !cleanTo) {
            return errReport(action, write, 'edge endpoints must not be empty');
        }
        const doc = this.getDoc();
        if (!doc.edges.some((e) => e.from === cleanFrom && e.to === cleanTo)) {
            return errReport(action, write, `edge ${cleanFrom} -> ${cleanTo} does not exist`);
        }
        const edgeKey = `${cleanFrom}\u0000${cleanTo}`;
        const blocked = this.ownerBlock('edges', edgeKey, `${cleanFrom} → ${cleanTo}`, '边');
        if (blocked) {
            return errReport(action, write, blocked);
        }
        const target = this.fragmentTarget();
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: this.writeFile(), kind: 'edge', count: 1 });
            return report;
        }
        if (target && !('error' in target)) {
            // Write the whole patch into the fragment that owns the edge.
            try {
                updateFragmentDoc(this.root, target.rel, (d) => {
                    const edge = d.edges.find((e) => e.from === cleanFrom && e.to === cleanTo);
                    if (!edge) {
                        return false;
                    }
                    applyEdgeFields(edge, fields);
                    return true;
                });
            } catch (error) {
                return errReport(action, true, (error as Error).message);
            }
            const fragmentReport = okReport(action, true);
            fragmentReport.changes.push({ file: target.rel, kind: 'edge', count: 1 });
            return fragmentReport;
        }
        // Use updateEdge for label/kind fields, and updateCanvasDoc for handle fields
        try {
            // `evidence` is only patched when the caller passed it: flipping `kind` with a
            // bare `map edge set` must not silently throw away a verified file:line.
            const patch: Parameters<typeof updateEdge>[3] = {
                label: fields.label ?? null,
                kind: fields.kind === 'manual' || fields.kind === 'confirmed' ? fields.kind : null,
            };
            if (fields.evidence !== undefined) {
                patch.evidence = fields.evidence;
            }
            updateEdge(this.root, cleanFrom, cleanTo, patch);
            // Handle fromHandle/toHandle via direct update
            if (fields.fromHandle !== undefined || fields.toHandle !== undefined) {
                updateCanvasDoc(this.root, (d) => {
                    const edge = d.edges.find((e) => e.from === cleanFrom && e.to === cleanTo);
                    if (!edge) return false;
                    let changed = false;
                    if (fields.fromHandle !== undefined) {
                        const fh = fields.fromHandle;
                        if (fh === 't' || fh === 'r' || fh === 'b' || fh === 'l') {
                            edge.fromHandle = fh;
                        } else {
                            delete edge.fromHandle;
                        }
                        changed = true;
                    }
                    if (fields.toHandle !== undefined) {
                        const th = fields.toHandle;
                        if (th === 't' || th === 'r' || th === 'b' || th === 'l') {
                            edge.toHandle = th;
                        } else {
                            delete edge.toHandle;
                        }
                        changed = true;
                    }
                    return changed;
                });
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: this.writeFile(), kind: 'edge', count: 1 });
        return report;
    }

    /** Remove an edge. */
    removeEdge(from: string, to: string, write: boolean): MapEditorReport {
        const action = 'removeEdge';
        const cleanFrom = from.trim();
        const cleanTo = to.trim();
        if (!cleanFrom || !cleanTo) {
            return errReport(action, write, 'edge endpoints must not be empty');
        }
        const doc = this.getDoc();
        if (!doc.edges.some((e) => e.from === cleanFrom && e.to === cleanTo)) {
            return errReport(action, write, `edge ${cleanFrom} -> ${cleanTo} does not exist`);
        }
        const edgeKey = `${cleanFrom}\u0000${cleanTo}`;
        const blocked = this.ownerBlock('edges', edgeKey, `${cleanFrom} → ${cleanTo}`, '边');
        if (blocked) {
            return errReport(action, write, blocked);
        }
        const target = this.fragmentTarget();
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: this.writeFile(), kind: 'edge', count: 1 });
            return report;
        }
        try {
            if (target && !('error' in target)) {
                updateFragmentDoc(this.root, target.rel, (d) => {
                    const before = d.edges.length;
                    d.edges = d.edges.filter((e) => !(e.from === cleanFrom && e.to === cleanTo));
                    return d.edges.length !== before;
                });
            } else {
                groupsRemoveEdge(this.root, cleanFrom, cleanTo);
            }
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: this.writeFile(), kind: 'edge', count: 1 });
        return report;
    }

    // --- Bands ----------------------------------------------------------------

    /** List declared bands (empty array for legacy three-band maps). */
    listBands(): Array<{ id: string; title: string; order?: number }> {
        const doc = this.getDoc();
        if (!doc.bands) {
            return [];
        }
        return doc.bands.map((b) => ({
            id: b.id,
            title: b.title,
            ...(b.order !== undefined && Number.isFinite(b.order) ? { order: b.order } : {}),
        }));
    }

    /** Get one band definition. */
    getBand(id: string): BandDef | undefined {
        const doc = this.getDoc();
        return doc.bands?.find((b) => b.id === id);
    }

    /** Add a band declaration. */
    addBand(id: string, fields: { title: string; order?: number }, write: boolean): MapEditorReport {
        const action = 'addBand';
        if (this.fragment) {
            return errReport(action, write, 'band 只能声明在主文件 groups.yaml 中；不要传 --fragment');
        }
        const cleanId = id.trim();
        if (!cleanId) {
            return errReport(action, write, 'band id must not be empty');
        }
        const doc = this.getDoc();
        if (doc.bands?.some((b) => b.id === cleanId)) {
            return errReport(action, write, `band ${cleanId} already exists`);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'band', count: 1 });
            return report;
        }
        const newBand: BandDef = { id: cleanId.slice(0, 32), title: fields.title.trim() || cleanId.slice(0, 32) };
        if (fields.order !== undefined) {
            newBand.order = fields.order;
        }
        try {
            updateCanvasDoc(this.root, (d) => {
                if (!d.bands) {
                    d.bands = [];
                }
                if (d.bands.some((b) => b.id === cleanId)) {
                    return false;
                }
                d.bands.push(newBand);
                return true;
            });
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'band', count: 1 });
        return report;
    }

    /** Update fields of an existing band. */
    setBand(id: string, fields: { title?: string; order?: number }, write: boolean): MapEditorReport {
        const action = 'setBand';
        if (this.fragment) {
            return errReport(action, write, 'band 只能声明在主文件 groups.yaml 中；不要传 --fragment');
        }
        const cleanId = id.trim();
        if (!cleanId) {
            return errReport(action, write, 'band id must not be empty');
        }
        const doc = this.getDoc();
        if (!doc.bands?.some((b) => b.id === cleanId)) {
            return errReport(action, write, `band ${cleanId} does not exist`);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'band', count: 1 });
            return report;
        }
        try {
            updateCanvasDoc(this.root, (d) => {
                const band = d.bands?.find((b) => b.id === cleanId);
                if (!band) return false;
                let changed = false;
                if (fields.title !== undefined) {
                    band.title = fields.title.trim() || band.id;
                    changed = true;
                }
                if (fields.order !== undefined) {
                    band.order = fields.order;
                    changed = true;
                }
                return changed;
            });
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'band', count: 1 });
        return report;
    }

    /** Remove a band declaration. */
    removeBand(id: string, write: boolean): MapEditorReport {
        const action = 'removeBand';
        if (this.fragment) {
            return errReport(action, write, 'band 只能声明在主文件 groups.yaml 中；不要传 --fragment');
        }
        const cleanId = id.trim();
        if (!cleanId) {
            return errReport(action, write, 'band id must not be empty');
        }
        const doc = this.getDoc();
        if (!doc.bands?.some((b) => b.id === cleanId)) {
            return errReport(action, write, `band ${cleanId} does not exist`);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'band', count: 1 });
            return report;
        }
        try {
            updateCanvasDoc(this.root, (d) => {
                if (!d.bands) return false;
                const before = d.bands.length;
                d.bands = d.bands.filter((b) => b.id !== cleanId);
                return d.bands.length !== before;
            });
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, groupsPath(this.root)), kind: 'band', count: 1 });
        return report;
    }

    // --- Aliases --------------------------------------------------------------

    /** List all aliases. */
    listAliases(): Array<{ name: string; target: string }> {
        const doc = loadAliases(this.root);
        const out: Array<{ name: string; target: string }> = [];
        for (const [name, target] of doc.table) {
            out.push({ name, target });
        }
        return out;
    }

    /** Get the target of one alias. */
    getAlias(name: string): string | undefined {
        const doc = loadAliases(this.root);
        return doc.table.get(name);
    }

    /** Add a new alias. */
    addAlias(name: string, target: string, write: boolean): MapEditorReport {
        const action = 'addAlias';
        const cleanName = name.trim();
        const cleanTarget = target.trim();
        if (!cleanName) {
            return errReport(action, write, 'alias name must not be empty');
        }
        if (!cleanTarget) {
            return errReport(action, write, 'alias target must not be empty');
        }
        const doc = loadAliases(this.root);
        if (doc.table.has(cleanName)) {
            return errReport(action, write, `alias ${cleanName} already exists`);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, aliasesPath(this.root)), kind: 'alias', count: 1 });
            return report;
        }
        try {
            writeAliasTable(this.root, doc.table, cleanName, cleanTarget);
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, aliasesPath(this.root)), kind: 'alias', count: 1 });
        return report;
    }

    /** Update the target of an existing alias. */
    setAlias(name: string, target: string, write: boolean): MapEditorReport {
        const action = 'setAlias';
        const cleanName = name.trim();
        const cleanTarget = target.trim();
        if (!cleanName) {
            return errReport(action, write, 'alias name must not be empty');
        }
        if (!cleanTarget) {
            return errReport(action, write, 'alias target must not be empty');
        }
        const doc = loadAliases(this.root);
        if (!doc.table.has(cleanName)) {
            return errReport(action, write, `alias ${cleanName} does not exist`);
        }
        if (doc.table.get(cleanName) === cleanTarget) {
            return okReport(action, write);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, aliasesPath(this.root)), kind: 'alias', count: 1 });
            return report;
        }
        try {
            writeAliasTable(this.root, doc.table, cleanName, cleanTarget);
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, aliasesPath(this.root)), kind: 'alias', count: 1 });
        return report;
    }

    /** Remove an alias. */
    removeAlias(name: string, write: boolean): MapEditorReport {
        const action = 'removeAlias';
        const cleanName = name.trim();
        if (!cleanName) {
            return errReport(action, write, 'alias name must not be empty');
        }
        const doc = loadAliases(this.root);
        if (!doc.table.has(cleanName)) {
            return errReport(action, write, `alias ${cleanName} does not exist`);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, aliasesPath(this.root)), kind: 'alias', count: 1 });
            return report;
        }
        try {
            writeAliasTable(this.root, doc.table, cleanName, undefined);
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, aliasesPath(this.root)), kind: 'alias', count: 1 });
        return report;
    }

    // --- Includes -------------------------------------------------------------

    /** List included fragment file paths. */
    listIncludes(): string[] {
        const file = groupsPath(this.root);
        const raw = readRawYaml(file);
        if (!raw || !Array.isArray(raw.includes)) {
            return [];
        }
        return raw.includes.filter((item: unknown): item is string => typeof item === 'string');
    }

    /** Add an include path. */
    addInclude(filePath: string, write: boolean): MapEditorReport {
        const action = 'addInclude';
        const clean = filePath.trim();
        if (!clean) {
            return errReport(action, write, 'include path must not be empty');
        }
        const file = groupsPath(this.root);
        const raw = readRawYaml(file) ?? {};
        const includes: string[] = Array.isArray(raw.includes)
            ? raw.includes.filter((item: unknown): item is string => typeof item === 'string')
            : [];
        if (includes.includes(clean)) {
            return okReport(action, write);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, file), kind: 'include', count: 1 });
            return report;
        }
        includes.push(clean);
        raw.includes = includes;
        try {
            writeRawYaml(file, raw);
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, file), kind: 'include', count: 1 });
        return report;
    }

    /** Remove an include path. */
    removeInclude(filePath: string, write: boolean): MapEditorReport {
        const action = 'removeInclude';
        const clean = filePath.trim();
        if (!clean) {
            return errReport(action, write, 'include path must not be empty');
        }
        const file = groupsPath(this.root);
        const raw = readRawYaml(file) ?? {};
        const includes: string[] = Array.isArray(raw.includes)
            ? raw.includes.filter((item: unknown): item is string => typeof item === 'string')
            : [];
        if (!includes.includes(clean)) {
            return errReport(action, write, `include ${clean} does not exist`);
        }
        if (!write) {
            const report = okReport(action, false);
            report.changes.push({ file: relFile(this.root, file), kind: 'include', count: 1 });
            return report;
        }
        raw.includes = includes.filter((item) => item !== clean);
        if ((raw.includes as string[]).length === 0) {
            delete raw.includes;
        }
        try {
            writeRawYaml(file, raw);
        } catch (error) {
            return errReport(action, true, (error as Error).message);
        }
        const report = okReport(action, true);
        report.changes.push({ file: relFile(this.root, file), kind: 'include', count: 1 });
        return report;
    }
}

// ---------------------------------------------------------------------------
// Alias table writer (no existing primitive in alias.ts)
// ---------------------------------------------------------------------------

/**
 * Rewrite `.cfiwv/aliases.yaml` with one entry added, changed, or removed.
 * Passing `target === undefined` removes the entry.
 */
function writeAliasTable(
    root: string,
    existing: Map<string, string>,
    name: string,
    target: string | undefined,
): void {
    const file = aliasesPath(root);
    const table = new Map(existing);
    if (target !== undefined) {
        table.set(name, target);
    } else {
        table.delete(name);
    }
    const aliases: Record<string, string> = {};
    for (const [key, value] of table) {
        aliases[key] = value;
    }
    const doc: Record<string, unknown> = { schema: ALIASES_SCHEMA };
    if (Object.keys(aliases).length > 0) {
        doc.aliases = aliases;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = yaml.dump(doc, { lineWidth: 200, noRefs: true, sortKeys: false });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
}
