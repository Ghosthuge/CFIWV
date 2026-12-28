// src/core/views.ts
// "图" 的定义与校验：一张图是**同一层模型上的一个节点子集**，不是另存一份节点。
//
//   - 节点引用就是 CanvasNode.sym（L0 function:<file>:<name>，L1/L2 group:<id>）；
//   - 不存坐标、不存节点副本；布局由渲染器算；
//   - 一个 view 只属于一层（level 0|1|2），跨层要拆成两张图；
//   - scene 单向引用 view（scenes.yaml 的 step.view / scene.views），view 不反向声明 scene。
//
// Only `import type` from canvasModel/playback: this module is bundled into the webview.

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import type { CanvasModel } from './canvasModel';
import { expandAliases, loadAliases } from './alias';
import { loadMapDoc } from './groups';
import type { PlayScene } from './playback';
import { isViewKind, type ViewKind } from './viewProject';

export const VIEWS_SCHEMA = 'cfiwv-views/1';
export const VIEWS_FILE = 'views.yaml';
/** 一张图最多讲 24 个节点：再多就看不清，应该拆图。 */
export const VIEW_MAX_NODES = 24;
export const VIEW_TITLE_MAX = 80;
export const VIEW_NOTE_MAX = 200;

/** 图的语义类型。framework 只用于 level 2（框架图 = L3 的替代）。 */
export type ViewDefKind = ViewKind | 'framework';
export const VIEW_DEF_KINDS: ViewDefKind[] = ['sequence', 'swimlane', 'callflow', 'framework'];
export const FRAMEWORK_LEVEL = 2;
/** Whether a view describes the project's structure or one task's projection. */
export type ViewRole = 'architecture' | 'perspective';
export type ViewStatus = 'proposed' | 'partial' | 'verified';

export interface ViewLayoutHint {
    direction?: 'LR' | 'TB';
    lanes?: string[];
    /** Optional L2 overview. Consecutive copies in one column span rows. */
    grid?: string[][];
}

export interface ViewDef {
    id: string;
    title: string;
    level: 0 | 1 | 2;
    kind: ViewDefKind;
    /** The canonical overview is architecture. Task-specific projections are perspective. */
    role?: ViewRole;
    /** Architecture scope this view belongs to. */
    scope?: string;
    /** Confidence/coverage state. partial is expected during incremental expansion. */
    status?: ViewStatus;
    /** Optional canonical view this perspective was derived from. */
    basis?: string;
    /** 生成来源，doctor 用；不影响渲染。 */
    source?: 'hand' | 'ai';
    /** 该层的节点 sym（必填、非空、≤24、不重复）。 */
    nodes: string[];
    /** 可选边（两端都在 nodes 内，且必须是该层真实存在的边）；缺省由渲染器按层内边补齐。 */
    edges: Array<[string, string]>;
    layout?: ViewLayoutHint;
    note?: string;
}

export interface ViewDoc {
    schema: typeof VIEWS_SCHEMA;
    views: ViewDef[];
}

export type ViewIssueSeverity = 'error' | 'warn';

export interface ViewIssue {
    code: string;
    severity: ViewIssueSeverity;
    viewId?: string;
    detail: string;
}

export interface ViewsReport {
    /** Only the views that passed validation (error views are dropped). */
    views: ViewDef[];
    issues: ViewIssue[];
    /** Views that were dropped because of at least one error. */
    rejected: ViewDef[];
}

export const VIEW_RULES: Array<{ code: string; severity: ViewIssueSeverity; fix: string }> = [
    { code: 'VIEWS-YAML', severity: 'error', fix: '修 YAML 语法（看给出的行/列）' },
    { code: 'VIEWS-SCHEMA', severity: 'error', fix: '顶层必须是 {schema: cfiwv-views/1, views: [...]}' },
    { code: 'VIEW-UNKNOWN-KEY', severity: 'warn', fix: '删掉未定义的字段（detail 里有路径）' },
    { code: 'VIEW-DUP-ID', severity: 'error', fix: '给每张图一个唯一 id' },
    { code: 'VIEW-BAD-ID', severity: 'error', fix: 'id 只能包含字母、数字、下划线、短横线' },
    { code: 'VIEW-NO-TITLE', severity: 'error', fix: '写一句 title（面板上要显示）' },
    { code: 'VIEW-BAD-LEVEL', severity: 'error', fix: 'level 只能是 0（函数）/1（构件）/2（模块）；L3 已退役' },
    { code: 'VIEW-BAD-KIND', severity: 'error', fix: 'kind 只能是 sequence / swimlane / callflow / framework' },
    { code: 'VIEW-FRAMEWORK-LEVEL', severity: 'error', fix: 'framework 只用于 level 2（模块框架图）' },
    { code: 'VIEW-NO-NODES', severity: 'error', fix: 'nodes 必填且不能为空（图=同层节点的子集）' },
    { code: 'VIEW-TOO-MANY-NODES', severity: 'error', fix: `一张图最多 ${VIEW_MAX_NODES} 个节点，超过就拆图` },
    { code: 'VIEW-DUP-NODE', severity: 'error', fix: 'nodes 里删掉重复的 sym' },
    { code: 'VIEW-UNKNOWN-NODE', severity: 'error', fix: '节点必须存在于该层模型（组必须是该层的组）' },
    { code: 'VIEW-NO-MODEL', severity: 'warn', fix: '这一层还没有模型，先把 groups.yaml 补到该层' },
    { code: 'VIEW-EDGE-SHAPE', severity: 'error', fix: 'edges 每一项写 [from, to] 两个 sym' },
    { code: 'VIEW-EDGE-UNKNOWN', severity: 'error', fix: '边必须两端都在 nodes 内，且是该层真实存在的边' },
    { code: 'VIEW-ABS-COORD', severity: 'error', fix: '不要写坐标（x/y）：布局由渲染器算' },
    { code: 'VIEW-NO-EDGES', severity: 'warn', fix: '图上没有任何边，可能讲不清关系' },
    { code: 'VIEW-BAD-SOURCE', severity: 'warn', fix: 'source 只能是 hand / ai' },
    { code: 'VIEW-BAD-ROLE', severity: 'error', fix: 'role 只能是 architecture / perspective' },
    { code: 'VIEW-BAD-SCOPE', severity: 'error', fix: 'scope 必须引用 architectures.yaml 中已声明的范围' },
    { code: 'VIEW-BAD-STATUS', severity: 'error', fix: 'status 只能是 proposed / partial / verified' },
    { code: 'VIEW-BAD-BASIS', severity: 'error', fix: 'basis 必须引用同一 views.yaml 中已有的事实架构图 id' },
    { code: 'VIEW-BAD-GRID', severity: 'error', fix: '框架图 grid 按行引用 nodes 中的每个模块，跨行模块须在同一列连续出现' },
    { code: 'VIEW-BAD-LAYOUT', severity: 'warn', fix: 'layout 只支持 direction(LR|TB) 与 lanes[]' },
    { code: 'VIEW-NOTE-LONG', severity: 'warn', fix: `note 控制在 ${VIEW_NOTE_MAX} 字内` },
    { code: 'SCENE-VIEWS-LIMIT', severity: 'warn', fix: '一个方案最多推荐 2 张图' },
    { code: 'SCENE-VIEWS-DUP', severity: 'warn', fix: 'scene.views 里删掉重复的 view id' },
    { code: 'SCENE-VIEW-UNKNOWN', severity: 'error', fix: 'scene 引用了不存在的 view id（先写 views.yaml，或用 cfiwv view migrate）' },
    { code: 'SCENE-VIEW-LEVEL', severity: 'error', fix: 'step.view 的图必须和 step.level 同层' },
    { code: 'SCENE-VIEW-FOCUS', severity: 'warn', fix: '这一步的符号不在图上（图上会看不到焦点）' },
    { code: 'SCENE-VIEW-LEGACY', severity: 'warn', fix: 'step.view 写裸 kind 只是兼容；建议跑 cfiwv view migrate 落成显式图' },
    { code: 'VIEW-ORPHAN', severity: 'warn', fix: '这张图没有被任何场景引用：在 scene.views 里推荐它，或删掉' },
    { code: 'VIEW-FRAME-EMPTY', severity: 'error', fix: '这一帧没有任何可画的节点：给帧里的步骤补 syms，或换一帧' },
    { code: 'VIEW-FRAME-TOO-MANY', severity: 'error', fix: `一帧超过 ${VIEW_MAX_NODES} 个节点：拆成两张图，或缩小帧的范围` },
    { code: 'VIEW-FRAME-MISSING', severity: 'warn', fix: '帧里有符号不在该层模型上：检查帧的 level，或先把节点接入画布' },
    { code: 'VIEW-FRAME-BAD-KIND', severity: 'error', fix: 'kind 只能是 sequence|swimlane|callflow|framework（framework 仅 L2）' },
    { code: 'VIEW-WRITE', severity: 'warn', fix: '按 detail 修 views.yaml 的格式后再写' },
    { code: 'VIEW-MIGRATE-SCHEMA', severity: 'error', fix: 'scenes.yaml 不是可读的 v2 文档：先跑 cfiwv scene verify' },
    { code: 'VIEW-MIGRATE-MISSING', severity: 'error', fix: '内联画法所在的场景/步骤不存在：先修 scenes.yaml，或跑 cfiwv scene verify' },
];

const RULE = new Map(VIEW_RULES.map((rule) => [rule.code, rule]));

function issue(code: string, detail: string, viewId?: string): ViewIssue {
    const rule = RULE.get(code);
    return { code, severity: rule ? rule.severity : 'error', detail, viewId };
}

export function viewsPath(root: string): string {
    return path.join(root, '.cfiwv', VIEWS_FILE);
}

/** Stable JSON (sorted keys) so identical view definitions compare equal. */
function stableViewJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(stableViewJson).join(',')}]`;
    }
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableViewJson(record[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

/** Result of {@link loadViews}; `issues` only covers fragment merge conflicts. */
export interface LoadedViews {
    doc: unknown;
    error?: { detail: string };
    /** Problems found while merging `views:` from `.cfiwv/maps/*.yaml` fragments. */
    issues?: ViewIssue[];
}

/**
 * Read `.cfiwv/views.yaml` and merge in the `views:` fragments declared by
 * included `maps/*.yaml` files. Fragment views are merged by id: an identical
 * definition is deduped, two different definitions of the same id are an error
 * issue (the main file wins), so a module owner can ship its own framework view
 * without editing the main views file.
 */
export function loadViews(root: string): LoadedViews {
    const file = viewsPath(root);
    let text: string | undefined;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        text = undefined; // no views.yaml: fragment views alone are still readable
    }
    let doc: unknown;
    let error: { detail: string } | undefined;
    if (text !== undefined) {
        try {
            doc = expandAliases(yaml.load(text), loadAliases(root).table);
        } catch (parseError) {
            const message = parseError instanceof Error ? parseError.message : String(parseError);
            error = { detail: `${VIEWS_FILE}: ${message}` };
        }
    }
    if (error) {
        return { doc: undefined, error };
    }
    // `views:` in a fragment is authored next to the module it documents; the
    // merged map is the source of ids the views reference.
    const fragmentViews = loadMapDoc(root).fragmentViews;
    if (fragmentViews.length === 0) {
        return { doc };
    }
    const issues: ViewIssue[] = [];
    if (doc === undefined) {
        return { doc: { schema: VIEWS_SCHEMA, views: fragmentViews.map((entry) => entry.view) }, issues };
    }
    if (!isObject(doc) || (doc as { schema?: unknown }).schema !== VIEWS_SCHEMA) {
        // A malformed/foreign views.yaml is validateViews' problem: do not merge into it.
        return { doc, issues };
    }
    const rawViews = (doc as { views?: unknown }).views;
    if (!Array.isArray(rawViews)) {
        return { doc, issues };
    }
    const merged: unknown[] = [...rawViews];
    const byId = new Map<string, { json: string; file: string }>();
    for (const item of rawViews) {
        if (isObject(item)) {
            const id = asString(item.id);
            if (id) {
                byId.set(id, { json: stableViewJson(item), file: VIEWS_FILE });
            }
        }
    }
    for (const entry of fragmentViews) {
        const id = asString(entry.view.id);
        if (!id) {
            continue; // loadMapDoc already reported the malformed view
        }
        const json = stableViewJson(entry.view);
        const existing = byId.get(id);
        if (!existing) {
            byId.set(id, { json, file: entry.file });
            merged.push(entry.view);
            continue;
        }
        if (existing.json !== json) {
            issues.push({
                code: 'VIEW-DUP-ID',
                severity: 'error',
                viewId: id,
                detail: `view id「${id}」在 ${existing.file} 与 ${entry.file} 定义不同（fragment 视图合并冲突）`,
            });
        }
    }
    return { doc: { ...(doc as Record<string, unknown>), views: merged }, issues };
}

export function isViewsSchema(raw: unknown): boolean {
    return Boolean(raw && typeof raw === 'object' && (raw as { schema?: unknown }).schema === VIEWS_SCHEMA);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asString = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** 该层模型的节点 sym 集合（组只认该层的组；L0 认函数）。 */
function nodeIndex(model: CanvasModel | undefined): Set<string> {
    const set = new Set<string>();
    if (!model) return set;
    for (const node of model.nodes) set.add(node.sym);
    return set;
}

function edgeIndex(model: CanvasModel | undefined): Set<string> {
    const set = new Set<string>();
    if (!model) return set;
    for (const edge of model.edges) set.add(`${edge.from}->${edge.to}`);
    return set;
}

/** 找 layout 里是否存在 x/y 坐标字段（只检查一层嵌套，足够挡住 AI 手搓坐标）。 */
function hasCoordinates(value: unknown, depth = 0): boolean {
    if (depth > 3 || !value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some((item) => hasCoordinates(item, depth + 1));
    const record = value as Record<string, unknown>;
    if ('x' in record || 'y' in record) return true;
    return Object.values(record).some((item) => hasCoordinates(item, depth + 1));
}

/**
 * 校验 views.yaml。`models` 按层给模型（缺哪层就跳过该层节点/边校验，只给 warn）。
 * 有 error 的图会被丢进 rejected，不参与渲染。
 */
export function validateViews(
    models: Partial<Record<0 | 1 | 2, CanvasModel>>,
    raw: unknown,
    options: { scopes?: Iterable<string> } = {},
): ViewsReport {
    const views: ViewDef[] = [];
    const rejected: ViewDef[] = [];
    const issues: ViewIssue[] = [];

    if (raw === undefined) return { views, rejected, issues };
    if (!isObject(raw)) {
        issues.push(issue('VIEWS-SCHEMA', 'views.yaml 顶层必须是对象'));
        return { views, rejected, issues };
    }
    if ((raw as { schema?: unknown }).schema !== VIEWS_SCHEMA) {
        issues.push(issue('VIEWS-SCHEMA', `schema 必须是 ${VIEWS_SCHEMA}`));
        return { views, rejected, issues };
    }
    const rawViews = (raw as { views?: unknown }).views;
    if (!Array.isArray(rawViews)) {
        issues.push(issue('VIEWS-SCHEMA', 'views 必须是数组'));
        return { views, rejected, issues };
    }

    const seen = new Set<string>();
    for (const [index, rawView] of rawViews.entries()) {
        const before = issues.length;
        if (!isObject(rawView)) {
            issues.push(issue('VIEWS-SCHEMA', `views[${index}] 必须是对象`));
            continue;
        }
        const local: ViewIssue[] = [];
        const push = (code: string, detail: string) => {
            const item = issue(code, detail);
            local.push(item);
            issues.push(item);
        };

        for (const key of Object.keys(rawView)) {
            if (!['id', 'title', 'level', 'kind', 'source', 'role', 'scope', 'status', 'basis', 'nodes', 'edges', 'layout', 'note'].includes(key)) {
                push('VIEW-UNKNOWN-KEY', `views[${index}].${key} 不是已定义的字段`);
            }
        }
        if ('x' in rawView || 'y' in rawView || hasCoordinates(rawView.layout)) {
            push('VIEW-ABS-COORD', `views[${index}] 写了坐标（x/y）；布局由渲染器算`);
        }

        const id = asString(rawView.id);
        if (!id) {
            push('VIEW-BAD-ID', `views[${index}].id 必填`);
        } else if (!/^[A-Za-z0-9_-]+$/.test(id)) {
            push('VIEW-BAD-ID', `views[${index}].id「${id}」只能包含字母、数字、下划线、短横线`);
        } else if (seen.has(id)) {
            push('VIEW-DUP-ID', `views[${index}].id「${id}」重复`);
        } else {
            seen.add(id);
        }
        const title = asString(rawView.title);
        if (!title) push('VIEW-NO-TITLE', `views[${index}].title 必填`);
        else if (title.length > VIEW_TITLE_MAX) push('VIEW-NO-TITLE', `views[${index}].title 太长（>${VIEW_TITLE_MAX}）`);

        const level = rawView.level;
        if (level !== 0 && level !== 1 && level !== 2) {
            push('VIEW-BAD-LEVEL', `views[${index}].level 必须是 0/1/2（拿到 ${String(level)}）`);
        }
        const kind = asString(rawView.kind) as ViewDefKind | undefined;
        if (!kind || !VIEW_DEF_KINDS.includes(kind)) {
            push('VIEW-BAD-KIND', `views[${index}].kind 不认识（拿到 ${String(rawView.kind)}）`);
        } else if (kind === 'framework' && level !== FRAMEWORK_LEVEL) {
            push('VIEW-FRAMEWORK-LEVEL', `views[${index}] framework 只能用于 level 2`);
        }

        let source: 'hand' | 'ai' | undefined;
        if (rawView.source !== undefined) {
            if (rawView.source === 'hand' || rawView.source === 'ai') source = rawView.source;
            else push('VIEW-BAD-SOURCE', `views[${index}].source 只能是 hand / ai`);
        }
        let role: ViewRole | undefined;
        if (rawView.role !== undefined) {
            if (rawView.role === 'architecture' || rawView.role === 'perspective') role = rawView.role;
            else push('VIEW-BAD-ROLE', `views[${index}].role 只能是 architecture / perspective`);
        }
        const scope = rawView.scope === undefined ? undefined : asString(rawView.scope);
        if (scope && options.scopes && !new Set(options.scopes).has(scope)) {
            push('VIEW-BAD-SCOPE', 'views[' + index + '].scope「' + scope + '」不在 architectures.yaml 的 scopes 中');
        }
        if (rawView.scope !== undefined && !scope) {
            push('VIEW-BAD-SCOPE', 'views[' + index + '].scope 必须是非空 id');
        }
        let status: ViewStatus | undefined;
        if (rawView.status !== undefined) {
            if (rawView.status === 'proposed' || rawView.status === 'partial' || rawView.status === 'verified') status = rawView.status;
            else push('VIEW-BAD-STATUS', 'views[' + index + '].status 只能是 proposed / partial / verified');
        }
        const basis = rawView.basis === undefined ? undefined : asString(rawView.basis);
        if (rawView.basis !== undefined && !basis) {
            push('VIEW-BAD-BASIS', `views[${index}].basis 必须是已有图 id`);
        }

        const rawNodes = rawView.nodes;
        const nodes: string[] = [];
        if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
            push('VIEW-NO-NODES', `views[${index}].nodes 必填且不能为空`);
        } else if (rawNodes.length > VIEW_MAX_NODES) {
            push('VIEW-TOO-MANY-NODES', `views[${index}].nodes 有 ${rawNodes.length} 个，超过 ${VIEW_MAX_NODES}`);
        } else {
            const nodeSeen = new Set<string>();
            for (const [nodeIndexValue, rawNode] of rawNodes.entries()) {
                const sym = asString(rawNode);
                if (!sym) {
                    push('VIEW-UNKNOWN-NODE', `views[${index}].nodes[${nodeIndexValue}] 不是字符串`);
                    continue;
                }
                if (nodeSeen.has(sym)) {
                    push('VIEW-DUP-NODE', `views[${index}].nodes 里「${sym}」重复`);
                    continue;
                }
                nodeSeen.add(sym);
                nodes.push(sym);
            }
            if (level === 0 || level === 1 || level === 2) {
                const model = models[level as 0 | 1 | 2];
                if (!model) {
                    push('VIEW-NO-MODEL', `views[${index}] 的 level ${String(level)} 还没有模型，跳过节点校验`);
                } else {
                    const known = nodeIndex(model);
                    for (const sym of nodes) {
                        if (!known.has(sym)) {
                            push('VIEW-UNKNOWN-NODE', `views[${index}] 的「${sym}」不在 level ${String(level)} 模型里`);
                        }
                    }
                }
            }
        }

        const edges: Array<[string, string]> = [];
        if (rawView.edges !== undefined) {
            if (!Array.isArray(rawView.edges)) {
                push('VIEW-EDGE-SHAPE', `views[${index}].edges 必须是数组`);
            } else {
                const nodeSet = new Set(nodes);
                for (const [edgeIndexValue, rawEdge] of rawView.edges.entries()) {
                    if (!Array.isArray(rawEdge) || rawEdge.length !== 2) {
                        push('VIEW-EDGE-SHAPE', `views[${index}].edges[${edgeIndexValue}] 必须是 [from, to]`);
                        continue;
                    }
                    const from = asString(rawEdge[0]);
                    const to = asString(rawEdge[1]);
                    if (!from || !to) {
                        push('VIEW-EDGE-SHAPE', `views[${index}].edges[${edgeIndexValue}] 两端都要是字符串 sym`);
                        continue;
                    }
                    if (!nodeSet.has(from) || !nodeSet.has(to)) {
                        push('VIEW-EDGE-UNKNOWN', `views[${index}] 的边 ${from} -> ${to} 端点不在 nodes 里`);
                        continue;
                    }
                    if (level === 0 || level === 1 || level === 2) {
                        const model = models[level as 0 | 1 | 2];
                        if (model && !edgeIndex(model).has(`${from}->${to}`)) {
                            push('VIEW-EDGE-UNKNOWN', `views[${index}] 的边 ${from} -> ${to} 在该层模型里不存在`);
                            continue;
                        }
                    }
                    edges.push([from, to]);
                }
            }
        }

        let layout: ViewLayoutHint | undefined;
        if (rawView.layout !== undefined) {
            const rawLayout = rawView.layout;
            if (!isObject(rawLayout)) {
                push('VIEW-BAD-LAYOUT', `views[${index}].layout 必须是对象`);
            } else {
                layout = {};
                if (rawLayout.direction === 'LR' || rawLayout.direction === 'TB') layout.direction = rawLayout.direction;
                else if (rawLayout.direction !== undefined) push('VIEW-BAD-LAYOUT', `views[${index}].layout.direction 只能是 LR/TB`);
                if (rawLayout.grid !== undefined) {
                    const grid = rawLayout.grid;
                    const path = `views[${index}].layout.grid`;
                    if (kind !== 'framework' || level !== 2) {
                        push('VIEW-BAD-GRID', `${path} 只用于 L2 框架图`);
                    } else if (!Array.isArray(grid) || !grid.length || grid.length > VIEW_MAX_NODES ||
                        !grid.every(row => Array.isArray(row) && row.length && row.length <= VIEW_MAX_NODES)) {
                        push('VIEW-BAD-GRID', `${path} 需要非空行，每个维度最多 ${VIEW_MAX_NODES} 项`);
                    } else {
                        const seen = new Set<string>();
                        for (const [r, row] of grid.entries()) {
                            for (const [c, ref] of row.entries()) {
                                if (!nodes.includes(ref) || (seen.has(ref) && grid[r - 1]?.[c] !== ref)) {
                                    push('VIEW-BAD-GRID', `${path}[${r}][${c}] 存在未知或不连续的模块 ${String(ref)}`);
                                }
                                seen.add(ref);
                            }
                        }
                        const missing = nodes.filter(sym => !seen.has(sym));
                        if (missing.length) push('VIEW-BAD-GRID', `${path} 缺少 ${missing.join(', ')}`);
                        layout.grid = grid;
                    }
                }
                if (rawLayout.lanes !== undefined) {
                    if (Array.isArray(rawLayout.lanes) && rawLayout.lanes.every((item) => typeof item === 'string')) {
                        layout.lanes = rawLayout.lanes as string[];
                    } else {
                        push('VIEW-BAD-LAYOUT', `views[${index}].layout.lanes 必须是字符串数组`);
                    }
                }
            }
        }

        // A grid is used directly by the architecture overview. It always reads
        // the current map's cross-module edges, even without a scene.
        if (nodes.length > 1 && rawView.edges === undefined && !layout?.grid) {
            push('VIEW-NO-EDGES', `views[${index}] 没有写 edges；渲染器会按该层真实边补齐`);
        }
        const note = asString(rawView.note);
        if (note && note.length > VIEW_NOTE_MAX) push('VIEW-NOTE-LONG', `views[${index}].note 超过 ${VIEW_NOTE_MAX} 字`);

        const hasError = local.some((item) => item.severity === 'error');
        if (!hasError && id && title && (level === 0 || level === 1 || level === 2) && kind) {
            const view: ViewDef = {
                id,
                title,
                level: level as 0 | 1 | 2,
                kind,
                ...(source ? { source } : {}),
                ...(role ? { role } : {}),
                ...(scope ? { scope } : {}),
                ...(status ? { status } : {}),
                ...(basis ? { basis } : {}),
                nodes,
                edges,
                ...(layout ? { layout } : {}),
                ...(note ? { note } : {}),
            };
            views.push(view);
        } else if (id) {
            rejected.push({
                id,
                title: title || id,
                level: (level === 0 || level === 1 || level === 2 ? level : 1) as 0 | 1 | 2,
                kind: kind && VIEW_DEF_KINDS.includes(kind) ? kind : 'sequence',
                nodes,
                edges,
            });
        }
        void before;
    }

    const ids = new Set(views.map((view) => view.id));
    for (const view of views) {
        if (view.basis) {
            const basis = views.find((candidate) => candidate.id === view.basis);
            if (!ids.has(view.basis)) {
                issues.push(issue('VIEW-BAD-BASIS', `视图「${view.id}」的 basis「${view.basis}」不存在`, view.id));
            } else if (basis?.role === 'perspective') {
                issues.push(issue('VIEW-BAD-BASIS', `视图「${view.id}」的 basis「${view.basis}」不能再指向任务视角`, view.id));
            }
        }
    }
    return { views, issues, rejected };
}

/** 帧内所有 step 的符号并集（去重、按首次出现排序）——"一条链路涉及的 N 个节点"。 */
export function frameUnionSyms(scene: PlayScene, stepIndex: number): string[] {
    const frame =
        scene.frames.find((item) => stepIndex >= item.from && stepIndex < item.from + item.count) ||
        scene.frames[0];
    if (!frame) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const step of scene.steps.slice(frame.from, frame.from + frame.count)) {
        for (const sym of step.syms) {
            if (seen.has(sym)) continue;
            seen.add(sym);
            out.push(sym);
        }
    }
    return out;
}

/**
 * 把旧的内联 `step.view: <kind>` 解释成一张临时图（节点集 = 帧内并集）。
 * 用于兼容；`cfiwv view migrate` 会把它们落成显式条目。
 */
export function implicitViewForStep(scene: PlayScene, stepIndex: number): ViewDef | undefined {
    const step = scene.steps[stepIndex];
    if (!step || !step.view) return undefined;
    const kind = step.view as ViewDefKind;
    if (!VIEW_DEF_KINDS.includes(kind)) return undefined;
    const level = (step.level === 0 || step.level === 1 || step.level === 2 ? step.level : 1) as 0 | 1 | 2;
    const nodes = frameUnionSyms(scene, stepIndex).slice(0, VIEW_MAX_NODES);
    return {
        id: `implicit-${scene.id}-${stepIndex}`,
        title: `${scene.title} · ${step.title}`,
        level,
        kind,
        source: 'hand',
        role: 'perspective',
        nodes,
        edges: [],
        note: step.note,
    };
}

export interface FrameViewOptions {
    kind?: ViewDefKind;
    id?: string;
    title?: string;
    note?: string;
    source?: 'hand' | 'ai';
    role?: ViewRole;
    basis?: string;
}

export interface FrameViewResult {
    view?: ViewDef;
    issues: ViewIssue[];
}

const ID_SAFE = /[^A-Za-z0-9_-]+/g;

/** `frame-command-to-canvas-l0-chain` style: lowercase, only A-Za-z0-9_- . */
export function sanitizeViewId(raw: string): string {
    const cleaned = raw.replace(ID_SAFE, '-').replace(/^-+|-+$/g, '').toLowerCase();
    return cleaned || 'view';
}

export function uniqueViewId(taken: Iterable<string>, base: string): string {
    const set = new Set(taken);
    if (!set.has(base)) return base;
    for (let n = 2; n < 1000; n += 1) {
        const candidate = `${base}-${n}`;
        if (!set.has(candidate)) return candidate;
    }
    return `${base}-${Date.now()}`;
}

/** The dressing a frame gets by default: L0 reads as a call chain, L1 as lanes, L2 as the framework. */
export function defaultFrameKind(level: 0 | 1 | 2): ViewDefKind {
    if (level === 2) return 'framework';
    if (level === 0) return 'callflow';
    return 'swimlane';
}

function clipTitle(text: string): string {
    return text.length > VIEW_TITLE_MAX ? `${text.slice(0, VIEW_TITLE_MAX - 1)}…` : text;
}

/**
 * 把"这一帧讲到的所有节点"收成一张图：节点 = 帧内并集（且必须存在于该层模型），
 * 边 = 该层真实边（两端都在节点集内）+ 帧内步骤写过的 flow。生成的只是一条 ViewDef，
 * 不复制节点、不写坐标；写入 views.yaml 是调用方的事（appendView）。
 */
export function buildFrameView(
    scene: PlayScene,
    stepIndex: number,
    model: CanvasModel,
    options: FrameViewOptions = {}
): FrameViewResult {
    const issues: ViewIssue[] = [];
    const index = Math.max(0, Math.min(scene.steps.length - 1, Math.round(stepIndex)));
    const step = scene.steps[index];
    if (!step) {
        return { issues: [issue('VIEW-FRAME-EMPTY', `场景「${scene.id}」没有第 ${index + 1} 步`)] };
    }
    const frame = scene.frames.find((entry) => index >= entry.from && index < entry.from + entry.count);
    const level = step.level;
    if (level !== 0 && level !== 1 && level !== 2) {
        return { issues: [issue('VIEW-FRAME-EMPTY', `这一步的层级是 L${level}，只有 L0/L1/L2 能画图`)] };
    }
    if (!frame) {
        issues.push(issue('VIEW-FRAME-NO-FRAME', `第 ${index + 1} 步不在任何帧里：只按这一步的符号成图`));
    }
    const nodesAtLevel = new Map((Array.isArray(model.nodes) ? model.nodes : []).map((node) => [node.sym, node]));
    const nodes: string[] = [];
    const missing: string[] = [];
    const wantedSyms = frame ? frameUnionSyms(scene, index) : step.syms;
    for (const sym of wantedSyms) {
        const node = nodesAtLevel.get(sym);
        if (!node) {
            missing.push(sym);
            continue;
        }
        if (!nodes.includes(sym)) nodes.push(sym);
    }
    if (nodes.length === 0) {
        issues.push(issue('VIEW-FRAME-EMPTY', `这一帧在 L${level} 上没有可画的节点（帧内符号都不在该层模型上）`));
        return { issues };
    }
    if (missing.length > 0) {
        issues.push(issue('VIEW-FRAME-MISSING', `有 ${missing.length} 个符号不在 L${level} 模型上：${missing.slice(0, 4).join(', ')}`));
    }
    if (nodes.length > VIEW_MAX_NODES) {
        issues.push(issue('VIEW-FRAME-TOO-MANY', `这一帧涉及 ${nodes.length} 个节点（上限 ${VIEW_MAX_NODES}）：拆图或缩小帧的范围`));
        return { issues };
    }
    const kind = options.kind ?? defaultFrameKind(level);
    if (!VIEW_DEF_KINDS.includes(kind)) {
        issues.push(issue('VIEW-FRAME-BAD-KIND', `kind「${kind}」不合法`));
        return { issues };
    }
    if (kind === 'framework' && level !== FRAMEWORK_LEVEL) {
        issues.push(issue('VIEW-FRAME-BAD-KIND', `framework 只能画在 L2（这一帧是 L${level}）`));
        return { issues };
    }
    const nodeSet = new Set(nodes);
    const edges: Array<[string, string]> = [];
    const seen = new Set<string>();
    const addEdge = (from: string, to: string) => {
        if (from === to || !nodeSet.has(from) || !nodeSet.has(to)) return;
        const key = `${from}→${to}`;
        if (seen.has(key)) return;
        seen.add(key);
        edges.push([from, to]);
    };
    const modelEdgeKeys = new Set(
        (Array.isArray(model.edges) ? model.edges : []).map((edge) => `${edge.from}\u0000${edge.to}`)
    );
    for (const edge of Array.isArray(model.edges) ? model.edges : []) addEdge(edge.from, edge.to);
    if (frame) {
        // A flow pair is only paintable when the model really has that edge: validateViews()
        // re-checks every edge against the level model, so adding a conceptual pair would make
        // the generated view invalid (VIEW-EDGE-UNKNOWN) right after it was written.
        for (const frameStep of scene.steps.slice(frame.from, frame.from + frame.count)) {
            for (const [from, to] of frameStep.flow || []) {
                if (!modelEdgeKeys.has(`${from}\u0000${to}`)) continue;
                addEdge(from, to);
            }
        }
    }
    const baseId = sanitizeViewId(options.id ?? `frame-${scene.id}-${frame ? frame.id : `step-${index + 1}`}`);
    const view: ViewDef = {
        id: baseId,
        title: clipTitle(options.title ?? `${scene.title} · ${frame?.title ?? `第 ${index + 1} 步`}`),
        level,
        kind,
        source: options.source ?? 'ai',
        role: options.role ?? 'perspective',
        ...(options.basis ? { basis: options.basis } : {}),
        nodes,
        edges,
        ...((options.note ?? step.note ?? '').trim() ? { note: (options.note ?? step.note ?? '').trim() } : {}),
    };
    return { view, issues };
}

/** A single view rendered as the YAML list item we append under `views:`. */
export function viewYaml(view: ViewDef): string {
    const dumped = yaml.dump([view], { lineWidth: -1, noRefs: true }).replace(/\n$/, '');
    return dumped
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n')
        .concat('\n');
}

export interface ViewWriteResult {
    written: boolean;
    path: string;
    id?: string;
    error?: string;
}

/** The last top-level key of a YAML mapping, or undefined when it is not a mapping. */
function lastTopLevelKey(text: string): string | undefined {
    try {
        const loaded: unknown = yaml.load(text);
        if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) return undefined;
        const keys = Object.keys(loaded as Record<string, unknown>);
        return keys.length > 0 ? keys[keys.length - 1] : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Append one view to `.cfiwv/views.yaml` (never rewrites what is already there, so hand-written
 * comments survive). The append is only committed when the result re-parses and the new view is
 * the last item of the top-level `views:` list — an indented or nested `views:` is refused instead
 * of silently stranding the view. Writes atomically (temp file + rename) and returns fs errors.
 */
export function appendView(root: string, view: ViewDef): ViewWriteResult {
    const file = viewsPath(root);
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        text = '';
    }
    const loaded = loadViews(root);
    if (loaded.error) return { written: false, path: file, error: loaded.error.detail };
    const raw = loaded.doc as { views?: unknown } | undefined;
    if (raw && !isViewsSchema(raw)) {
        return { written: false, path: file, error: `views.yaml 顶层必须是 {schema: ${VIEWS_SCHEMA}, views: [...]}` };
    }
    const existing = Array.isArray(raw?.views) ? (raw?.views as ViewDef[]) : [];
    if (existing.some((entry) => entry && entry.id === view.id)) {
        return { written: false, path: file, error: `图 id「${view.id}」已存在（换一个 --id）` };
    }
    let next: string;
    if (!text.trim()) {
        next = `schema: ${VIEWS_SCHEMA}\nviews:\n${viewYaml(view)}`;
    } else {
        if (!/^views:[ \t]*$/m.test(text)) {
            return {
                written: false,
                path: file,
                error: 'views.yaml 里没有顶格的 `views:` 列表，无法安全追加（请手工加一行顶格的 views:）',
            };
        }
        if (lastTopLevelKey(text) !== 'views') {
            return {
                written: false,
                path: file,
                error: 'views.yaml 的 `views:` 必须是最后一个顶层字段（在它后面还有别的字段，追加会被挂错层级）',
            };
        }
        const eol = text.includes('\r\n') ? '\r\n' : '\n';
        const item = eol === '\n' ? viewYaml(view) : viewYaml(view).replace(/\n/g, '\r\n');
        next = text.replace(/\r?\n$/, '') + eol + item;
    }
    let parsed: unknown;
    try {
        parsed = yaml.load(next);
    } catch (error) {
        return { written: false, path: file, error: `追加后 YAML 无法解析：${(error as Error).message}` };
    }
    const list = parsed && typeof parsed === 'object' ? (parsed as { views?: unknown }).views : undefined;
    const last = Array.isArray(list) ? list[list.length - 1] : undefined;
    if (!last || (last as ViewDef).id !== view.id) {
        return { written: false, path: file, error: '追加后校验失败：新图没有落在顶格 views: 列表末尾' };
    }
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, next, 'utf8');
        fs.renameSync(tmp, file);
    } catch (error) {
        return { written: false, path: file, error: `写 views.yaml 失败：${(error as Error).message}` };
    }
    return { written: true, path: file, id: view.id };
}

/** Pick an id for a "turn this frame into a picture" view that no existing view already uses. */
export function nextFrameViewId(
    scene: PlayScene,
    frameId: string | undefined,
    kind: string,
    takenIds: Iterable<string>
): string {
    const taken = new Set(takenIds);
    const base = sanitizeViewId(`frame-${scene.id}-${frameId ?? 'step'}-${kind}`);
    let id = base;
    let n = 2;
    while (taken.has(id)) {
        id = `${base}-${n}`;
        n += 1;
    }
    return id;
}

/** scene ↔ view 的一致性：引用能解析、同层、焦点在图上。 */
export function checkSceneViews(scenes: PlayScene[], views: ViewDef[]): ViewIssue[] {
    const issues: ViewIssue[] = [];
    const byId = new Map(views.map((view) => [view.id, view]));
    const kindSet = new Set<string>(VIEW_DEF_KINDS);
    const referenced = new Set<string>();
    const overview = views.find(v => v.kind === 'framework' && v.layout?.grid);
    if (overview) referenced.add(overview.id);
    for (const scene of scenes) {
        const recommended = (scene as PlayScene & { views?: string[] }).views;
        if (recommended) for (const viewId of recommended) referenced.add(viewId);
        for (const step of scene.steps) if (step.view) referenced.add(step.view);
        if (recommended) {
            if (recommended.length > 2) {
                issues.push(issue('SCENE-VIEWS-LIMIT', `scene「${scene.id}」推荐了 ${recommended.length} 张图（最多 2 张）`, scene.id));
            }
            const seen = new Set<string>();
            for (const viewId of recommended) {
                if (seen.has(viewId)) issues.push(issue('SCENE-VIEWS-DUP', `scene「${scene.id}」的 views 里「${viewId}」重复`, scene.id));
                seen.add(viewId);
                if (!byId.has(viewId)) issues.push(issue('SCENE-VIEW-UNKNOWN', `scene「${scene.id}」推荐了不存在的图「${viewId}」`, scene.id));
            }
        }
        for (const step of scene.steps) {
            if (!step.view) continue;
            const view = byId.get(step.view);
            if (!view) {
                if (kindSet.has(step.view)) {
                    issues.push(issue('SCENE-VIEW-LEGACY', `step ${step.index} 用了裸 kind「${step.view}」；建议 cfiwv view migrate`, scene.id));
                } else {
                    issues.push(issue('SCENE-VIEW-UNKNOWN', `step ${step.index} 引用了不存在的图「${step.view}」`, scene.id));
                }
                continue;
            }
            if (view.level !== step.level) {
                issues.push(
                    issue('SCENE-VIEW-LEVEL', `step ${step.index} 在 L${step.level}，但图「${view.id}」是 L${view.level}`, scene.id),
                );
            }
            const nodeSet = new Set(view.nodes);
            const missing = step.syms.filter((sym) => !nodeSet.has(sym));
            if (missing.length > 0) {
                issues.push(issue('SCENE-VIEW-FOCUS', `step ${step.index} 的焦点不在图上：${missing.slice(0, 4).join(', ')}`, scene.id));
            }
        }
    }
    for (const view of views) {
        if (!referenced.has(view.id)) {
            issues.push(issue('VIEW-ORPHAN', `图「${view.id}」没有被任何场景引用`));
        }
    }
    return issues;
}
