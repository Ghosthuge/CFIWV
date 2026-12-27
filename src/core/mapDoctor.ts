/**
 * Cross-file consistency for the hand-authored canvas.
 *
 * `groups.yaml` is the source of truth, but three other files quote its ids:
 * `local/layout.json` (box positions), `local/view.json` (fold state) and
 * `scenes.yaml` (steps that name `group:<id>`). Renaming a block by hand leaves
 * those stale, and stale keys fail *silently*: the canvas prunes the coordinate,
 * and a step quietly stops lifting. `doctorMap` reports the drift;
 * `renameGroupAcrossFiles` rewrites all four files in one command.
 *
 * Symbol ids get the same treatment: `SCENE-STALE-SYM` / `VIEW-STALE-SYM` /
 * `ALIAS-STALE-ID` report a symbol quoted by scenes.yaml, views.yaml or an alias
 * value that is not in `nodes`. `relocate.ts` rewrites those files in one command.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import { knowledgeIssues } from './workbench';

import { ARCH_BAND_KEY_PREFIX, ARCH_MODULE_KEY_PREFIX, isArchLayoutKey } from './archKeys';
import { aliasesPath, expandAliasesInText, loadAliases } from './alias';
import {
    GROUP_PREFIX,
    groupsPath,
    isArchLayer,
    isCustomBands,
    isGroupRef,
    loadCanvasDoc,
    loadMapDoc,
    renameGroup,
    validateBands,
} from './groups';
import type { FragmentInfo } from './groups';
import { layoutPath, loadLayout, writeLayout } from './layout';
import { loadView, saveView, viewPath } from './view';
import { viewsPath } from './views';
import type { Point } from './layout';

export interface MapIssue {
    code: string;
    severity: 'error' | 'warn';
    detail: string;
    fix?: string;
}

export interface MapDoctorReport {
    groups: number;
    edges: number;
    layoutKeys: number;
    visibleRefs: number;
    sceneRefs: number;
    /** Included fragments (empty for a single-file map); shown by `cfiwv map doctor`. */
    fragments: FragmentInfo[];
    issues: MapIssue[];
}

export function scenesPath(root: string): string {
    return path.join(root, '.cfiwv', 'scenes.yaml');
}

function relative(root: string, file: string): string {
    return path.relative(root, file) || file;
}

/** Collect every `group:<id>` token referenced by the scenes file. */
function sceneGroupRefs(root: string): Set<string> {
    const refs = new Set<string>();
    let text: string;
    try {
        text = fs.readFileSync(scenesPath(root), 'utf8');
    } catch {
        return refs;
    }
    // A scene may name a group through an alias; the scan has to see through it.
    const expanded = expandAliasesInText(text, loadAliases(root).table);
    const pattern = /group:([A-Za-z0-9_-]+)/g;
    let match = pattern.exec(expanded);
    while (match) {
        refs.add(match[1]);
        match = pattern.exec(expanded);
    }
    return refs;
}

/**
 * Parse a YAML file after expanding aliases, so a `$name` token is judged by the id it
 * stands for. A missing or broken file yields `undefined` — a map without scenes/views
 * is a normal map, and a broken one is somebody else's issue code.
 */
function readExpandedYaml(root: string, file: string): unknown {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
    try {
        return yaml.load(expandAliasesInText(text, loadAliases(root).table));
    } catch {
        return undefined;
    }
}

/** Every string item of every `key:` array anywhere in the document (keys included). */
function collectListStrings(value: unknown, key: string, out: Set<string>): void {
    if (Array.isArray(value)) {
        for (const item of value) {
            collectListStrings(item, key, out);
        }
        return;
    }
    if (!value || typeof value !== 'object') {
        return;
    }
    for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
        if (name === key && Array.isArray(item)) {
            for (const entry of item) {
                if (typeof entry === 'string' && entry.trim().length > 0) {
                    out.add(entry.trim());
                }
            }
        }
        collectListStrings(item, key, out);
    }
}

/** Symbol ids quoted by `syms:` in scenes.yaml (v1 beats and v2 steps alike). */
function sceneSymRefs(root: string): Set<string> {
    const refs = new Set<string>();
    collectListStrings(readExpandedYaml(root, scenesPath(root)), 'syms', refs);
    return refs;
}

/** Symbol ids quoted by `nodes:` in views.yaml (and in the fragments' own `views:`). */
function viewSymRefs(root: string, fragmentViews: Array<{ view: Record<string, unknown>; file: string }>): Set<string> {
    const refs = new Set<string>();
    collectListStrings(readExpandedYaml(root, viewsPath(root)), 'nodes', refs);
    for (const entry of fragmentViews) {
        collectListStrings(entry.view, 'nodes', refs);
    }
    return refs;
}

/** Fix hint for the include/fragment rule codes (reported as errors by the doctor). */
const INCLUDE_FIX: Record<string, string> = {
    'INCLUDE-MISSING': '创建这个 fragment，或从 includes 里删掉它',
    'INCLUDE-CYCLE': '断开 include 链里的环（A include B，B 又 include A）',
    'INCLUDE-PARSE': '修好 fragment 的 YAML：它必须是可解析的对象',
    'INCLUDE-DUPLICATE': '改掉重复的 id，或让同一 fragment 只出现一次',
    'INCLUDE-PATH': '路径相对 .cfiwv/ 写、放在 maps/ 下、不要 .. 或绝对路径',
    'INCLUDE-DEPTH': `include 链最多 ${8} 层，把中间层合并掉`,
    'FRAGMENT-SCHEMA': 'fragment 顶层写 schema: cfiwv-fragment/1',
    'FRAGMENT-SCENES': '把 scenes 移到主文件（groups.yaml / scenes.yaml）',
    'FRAGMENT-LAYER': 'fragment 的 layer 只能是 host/feature/support',
};

export function doctorMap(root: string): MapDoctorReport {
    // Doctor reads the merged map (main file + includes): 缺失/环/重复/path 都是
    // include 层的 error，合并后的 id 冲突由 loadMapDoc 直接给出。
    const loaded = loadMapDoc(root);
    const doc = loaded.doc;
    const layout = loadLayout(root);
    const view = loadView(root);
    const sceneRefs = sceneGroupRefs(root);
    const issues: MapIssue[] = [];
    const push = (code: string, severity: 'error' | 'warn', detail: string, fix?: string) => {
        issues.push({ code, severity, detail, fix });
    };

    if (doc.parseError) {
        push('GROUPS-PARSE-ERROR', 'error', `groups.yaml 解析失败：${doc.parseError}`, '先修好 YAML 再跑其它命令');
    }
    for (const issue of loaded.errors) {
        push(issue.code, 'error', issue.detail, INCLUDE_FIX[issue.code]);
    }
    for (const warning of loaded.warnings) {
        push(warning.code, 'warn', warning.detail);
    }
    const knowledge = knowledgeIssues(doc, root);
    for (const e of knowledge.errors) push('KNOWLEDGE-INVALID', 'error', e, '修复或移除失效映射');
    for (const w of knowledge.warnings) push('KNOWLEDGE-EVIDENCE', 'warn', w, '在协作台重新检查源码');

    const ids = new Set<string>();
    for (const group of doc.groups) {
        if (ids.has(group.id)) {
            push('GROUP-DUP-ID', 'error', `重复的组 id：group:${group.id}`, '删除或改名其中一个');
        }
        ids.add(group.id);
        if (![1, 2, 3].includes(group.level)) {
            push('GROUP-BAD-LEVEL', 'warn', `group:${group.id} 的 level=${String(group.level)} 不是 1/2/3`);
        }
        if (group.level === 2 && !isCustomBands(doc) && !group.layer) {
            push('MODULE-NO-LAYER', 'warn', `模块 group:${group.id} 没有 layer（L3 会落到未分层带）`);
        }
        for (const member of group.members) {
            if (isGroupRef(member)) {
                const id = member.slice(GROUP_PREFIX.length);
                if (id === group.id) {
                    push('GROUP-SELF-MEMBER', 'error', `group:${group.id} 把自己列为成员`);
                } else if (!ids.has(id) && !doc.groups.some((candidate) => candidate.id === id)) {
                    push('GROUP-UNKNOWN-MEMBER', 'warn', `group:${group.id} 的成员 ${member} 不存在`);
                }
            }
        }
    }

    // Band contract (custom `bands:` maps): duplicates / unknown / missing / conflicts.
    // The checker treats these as errors; the doctor reports the same codes so the
    // diagnosis matches the gate.
    for (const issue of validateBands(doc)) {
        push(issue.code, issue.severity, issue.detail);
    }

    // Parent chain cycles: a level-3 box quoting a level-2 box that (transitively) quotes it back.
    const parentOf = new Map<string, string[]>();
    for (const group of doc.groups) {
        parentOf.set(group.id, group.members.filter(isGroupRef).map((member) => member.slice(GROUP_PREFIX.length)));
    }
    for (const group of doc.groups) {
        const stack = [group.id];
        const seen = new Set<string>();
        while (stack.length > 0) {
            const id = stack.pop() as string;
            if (seen.has(id)) {
                continue;
            }
            seen.add(id);
            for (const child of parentOf.get(id) ?? []) {
                if (child === group.id) {
                    push('GROUP-CYCLE', 'error', `group:${group.id} 的成员关系成环`, '断开其中一条 group: 成员引用');
                }
                stack.push(child);
            }
        }
    }

    for (const edge of doc.edges) {
        for (const end of [edge.from, edge.to]) {
            if (isGroupRef(end)) {
                const id = end.slice(GROUP_PREFIX.length);
                if (!doc.groups.some((group) => group.id === id)) {
                    push('EDGE-UNKNOWN-END', 'warn', `边 ${edge.from} → ${edge.to} 的端点 ${end} 不存在`);
                }
            } else if (doc.nodes.length > 0 && !doc.nodes.includes(end)) {
                push('EDGE-UNKNOWN-END', 'warn', `边 ${edge.from} → ${edge.to} 的端点 ${end} 不在 nodes 里`);
            }
        }
    }

    let layoutKeys = 0;
    for (const key of Object.keys(layout.positions)) {
        layoutKeys += 1;
        if (isArchLayoutKey(key)) {
            if (key.startsWith(ARCH_BAND_KEY_PREFIX)) {
                const layer = key.slice(ARCH_BAND_KEY_PREFIX.length);
                if (!isArchLayer(layer)) {
                    push('LAYOUT-STALE-ARCH', 'warn', `layout 里的 ${key} 不是合法层`, 'cfiwv map doctor 后删除该键');
                }
                continue;
            }
            const sym = key.slice(ARCH_MODULE_KEY_PREFIX.length);
            const id = sym.startsWith(GROUP_PREFIX) ? sym.slice(GROUP_PREFIX.length) : '';
            if (!id || !doc.groups.some((group) => group.id === id)) {
                push('LAYOUT-STALE-ARCH', 'warn', `layout 里的 ${key} 指向的模块不存在`, 'cfiwv map rename 或删除该键');
            }
            continue;
        }
        if (isGroupRef(key)) {
            const id = key.slice(GROUP_PREFIX.length);
            if (!doc.groups.some((group) => group.id === id)) {
                push('LAYOUT-STALE-GROUP', 'warn', `layout 里还有已删除的组坐标 ${key}`, '下次保存会自动剪掉，或删 local/layout.json');
            }
            continue;
        }
        if (doc.nodes.length > 0 && !doc.nodes.includes(key)) {
            push('LAYOUT-STALE-SYM', 'warn', `layout 里的 ${key} 不在 nodes 里`);
        }
    }

    let visibleRefs = 0;
    for (const [level, list] of Object.entries(view.visible)) {
        for (const entry of list) {
            visibleRefs += 1;
            if (isGroupRef(entry)) {
                const id = entry.slice(GROUP_PREFIX.length);
                if (!doc.groups.some((group) => group.id === id)) {
                    push('VIEW-STALE-GROUP', 'warn', `view.json 的 L${level} 可见列表里还有已删除的 ${entry}`);
                }
            }
        }
    }
    for (const [level, list] of Object.entries(view.folded ?? {})) {
        for (const entry of list) {
            if (isGroupRef(entry)) {
                const id = entry.slice(GROUP_PREFIX.length);
                if (!doc.groups.some((group) => group.id === id)) {
                    push('VIEW-STALE-GROUP', 'warn', `view.json 的 L${level} 折叠列表里还有已删除的 ${entry}`);
                }
            }
        }
    }

    for (const id of sceneRefs) {
        if (!doc.groups.some((group) => group.id === id)) {
            push('SCENE-STALE-GROUP', 'warn', `scenes.yaml 里的 group:${id} 不存在`, '改这一拍的符号，或先恢复该组');
        }
    }

    // Symbol refs: `group:` refs above are checked against the group tree, but a step's
    // `syms`, a view's `nodes` and an alias value quote symbol ids, and those were never
    // checked at all — a renamed path left them dangling with nothing to notice.
    // Aliases are expanded first, so a `$name` is judged by the id it stands for.
    if (doc.nodes.length > 0) {
        const nodeSet = new Set(doc.nodes);
        const isSymbolRef = (value: string): boolean => !isGroupRef(value) && !value.startsWith('band:');
        for (const sym of sceneSymRefs(root)) {
            if (isSymbolRef(sym) && !nodeSet.has(sym)) {
                push('SCENE-STALE-SYM', 'warn', `scenes.yaml 里的 ${sym} 不在 nodes 里`, '改这一拍的符号，或先把它接进画布');
            }
        }
        for (const sym of viewSymRefs(root, loaded.fragmentViews)) {
            if (isSymbolRef(sym) && !nodeSet.has(sym)) {
                push('VIEW-STALE-SYM', 'warn', `views.yaml 里的 ${sym} 不在 nodes 里`, '把这张图的节点改成图上真实存在的符号');
            }
        }
        for (const [name, id] of loadAliases(root).table) {
            if (isSymbolRef(id) && !nodeSet.has(id)) {
                push('ALIAS-STALE-ID', 'warn', `别名 $${name} 指向的 ${id} 不在 nodes 里`, '改别名指向，或先把该符号接进画布');
            }
        }
    }

    return {
        groups: doc.groups.length,
        edges: doc.edges.length,
        layoutKeys,
        visibleRefs,
        sceneRefs: sceneRefs.size,
        fragments: loaded.fragments,
        issues,
    };
}

export interface RenameChange {
    file: string;
    kind: string;
    count: number;
}

export interface RenameGroupReport {
    oldId: string;
    newId: string;
    write: boolean;
    changes: RenameChange[];
    error?: string;
}

function countGroupReferences(root: string, oldId: string): { groups: number; edges: number; members: number } {
    const doc = loadCanvasDoc(root);
    const fromRef = GROUP_PREFIX + oldId;
    let groups = doc.groups.some((group) => group.id === oldId) ? 1 : 0;
    let members = 0;
    for (const group of doc.groups) {
        for (const member of group.members) {
            if (member === fromRef) {
                members += 1;
            }
        }
    }
    let edges = 0;
    for (const edge of doc.edges) {
        if (edge.from === fromRef || edge.to === fromRef) {
            edges += 1;
        }
    }
    return { groups, edges, members };
}

function renameTextFile(file: string, fromRef: string, toRef: string, write: boolean): number {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return 0;
    }
    const count = text.split(fromRef).length - 1;
    if (count === 0) {
        return 0;
    }
    if (write) {
        fs.writeFileSync(file, text.split(fromRef).join(toRef), 'utf8');
    }
    return count;
}

/**
 * Rename `group:<old>` to `group:<new>` in every file that quotes it. Without
 * `write` it only reports what would change (safe default — this touches four files).
 */
export function renameGroupAcrossFiles(
    root: string,
    oldId: string,
    newId: string,
    write: boolean,
): RenameGroupReport {
    const report: RenameGroupReport = { oldId, newId, write, changes: [] };
    const cleanOld = (oldId ?? '').trim().replace(/^group:/, '');
    const cleanNew = (newId ?? '').trim().replace(/^group:/, '');
    if (!cleanOld || !cleanNew) {
        report.error = 'group id 不能为空';
        return report;
    }
    if (cleanOld === cleanNew) {
        report.error = '新旧 id 相同';
        return report;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(cleanNew)) {
        report.error = `group:${cleanNew} 只能包含字母、数字、- 和 _`;
        return report;
    }

    const doc = loadCanvasDoc(root);
    if (!doc.groups.some((group) => group.id === cleanOld)) {
        report.error = `group:${cleanOld} 不存在`;
        return report;
    }
    if (doc.groups.some((group) => group.id === cleanNew)) {
        report.error = `group:${cleanNew} 已经存在`;
        return report;
    }

    const fromRef = GROUP_PREFIX + cleanOld;
    const toRef = GROUP_PREFIX + cleanNew;

    if (write) {
        try {
            const outcome = renameGroup(root, cleanOld, cleanNew);
            if (outcome.changed) {
                report.changes.push({
                    file: relative(root, groupsPath(root)),
                    kind: '组 id / 成员引用 / 边端点',
                    count: outcome.groups + outcome.members + outcome.edges,
                });
            }
        } catch (error) {
            report.error = (error as Error).message;
            return report;
        }
    } else {
        const counts = countGroupReferences(root, cleanOld);
        report.changes.push({
            file: relative(root, groupsPath(root)),
            kind: '组 id / 成员引用 / 边端点',
            count: counts.groups + counts.members + counts.edges,
        });
    }

    const layout = loadLayout(root);
    const renamed: Record<string, Point> = {};
    let layoutCount = 0;
    for (const [key, point] of Object.entries(layout.positions)) {
        const next = key.split(fromRef).join(toRef);
        if (next !== key) {
            layoutCount += 1;
        }
        renamed[next] = point;
    }
    if (layoutCount > 0) {
        if (write) {
            writeLayout(root, renamed);
        }
        report.changes.push({ file: relative(root, layoutPath(root)), kind: '坐标键', count: layoutCount });
    }

    const view = loadView(root);
    let viewCount = 0;
    const visible: Record<string, string[]> = {};
    for (const [level, list] of Object.entries(view.visible)) {
        visible[level] = list.map((entry) => {
            if (entry === fromRef) {
                viewCount += 1;
                return toRef;
            }
            return entry;
        });
    }
    const folded: Record<string, string[]> = {};
    for (const [level, list] of Object.entries(view.folded ?? {})) {
        folded[level] = list.map((entry) => {
            if (entry === fromRef) {
                viewCount += 1;
                return toRef;
            }
            return entry;
        });
    }
    if (viewCount > 0) {
        if (write) {
            // Keep the fields the rename does not touch (the L2 compact view) alive:
            // saveView writes exactly what it is given.
            saveView(root, { schema: view.schema, visible, folded, compact: view.compact });
        }
        report.changes.push({ file: relative(root, viewPath(root)), kind: '折叠/可见引用', count: viewCount });
    }

    const sceneCount = renameTextFile(scenesPath(root), fromRef, toRef, write);
    if (sceneCount > 0) {
        report.changes.push({ file: relative(root, scenesPath(root)), kind: '场景步骤引用', count: sceneCount });
    }

    // An alias may point at the renamed group: leaving it would dangle.
    const aliasCount = renameTextFile(aliasesPath(root), fromRef, toRef, write);
    if (aliasCount > 0) {
        report.changes.push({ file: relative(root, aliasesPath(root)), kind: '别名指向', count: aliasCount });
    }

    return report;
}
