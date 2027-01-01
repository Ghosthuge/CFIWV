import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { loadMapDoc, replaceCanvasDoc, isGroupStatus, symbolsOf, type CanvasDoc } from './groups';
import { parseTrailSym } from './sym';
import { planScaffold, loadCodeMap, validateCodeMap } from './codeMap';
import { decisionShapeIssues, requirementShapeIssues } from './requirements';

import { buildCanvasModel } from './canvasModel';
import { mapFactsForDoc } from './mapFacts';
import { checkStep, normalizeProposal, type Scope } from './increment';
import { isModuleRole, isRelationFlow } from './diagramSemantics';
import { projectFile, verifyCitation, type Citation } from './evidence';
import { knowledgeKinds, knowledgeFields } from './knowledgeGraph';

interface Concept extends Partial<Record<keyof typeof knowledgeFields, string>> {
    kind?: keyof typeof knowledgeKinds;
    citation?: Citation;
    id: string;
    title: string;
    description: string;
    refs: string[];
    x: number;
    y: number;
    width: number;
    height: number;
}
interface Link {
    from: string;
    to: string;
    label: string;
    rationale: string;
}
interface Stage {
    title: string;
    line: number;
    end: number;
    state: string;
    guard: string;
}
interface Walk {
    id: string;
    sym: string;
    title: string;
    condition: string;
    steps: Stage[];
    trace: string;
    revision: string;
    reviewed: boolean;
}
interface Knowledge {
    concepts: Concept[];
    links: Link[];
    paths: Walk[];
}
type Row = Record<string, unknown>;

function check(ok: unknown, message: string): asserts ok {
    if (!ok) throw new Error(message);
}
function row(value: unknown, keys?: string): Row {
    check(value && typeof value === 'object' && !Array.isArray(value), '需要一个对象');
    if (keys) for (const key of Object.keys(value)) check(keys.split(' ').includes(key), '未支持的字段 ' + key);
    return value as Row;
}
function list(value: unknown, limit = 500): unknown[] {
    check(Array.isArray(value) && value.length <= limit, '需要数组，最多 ' + limit + ' 项');
    return value;
}
function text(value: unknown, field: string, limit = 500): string {
    check(typeof value === 'string' && value.trim() && value.length <= limit, field + ' 不能为空或超过 ' + limit + ' 字');
    return value.trim();
}
function optional(value: unknown) {
    return value == null || value === '' ? '' : text(value, '说明');
}
function idOf(value: unknown) {
    const id = text(value, 'id', 32);
    check(/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(id) && !(id in Object.prototype), '无效 ID ' + id);
    return id;
}
function number(value: unknown, min = 0, max = 20000) {
    check(
        typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
        '数值超出范围 ' + min + '–' + max,
    );
    return value;
}
function concept(raw: unknown): Concept {
    const c = row(raw, 'id title description refs x y width height kind citation ' + Object.keys(knowledgeFields).join(' '));
    const extra: Partial<Concept> = {};
    if (c.citation !== undefined) {
        const binding = row(c.citation,'revision pointer offset relation from to');
        const {revision, relation} = binding;
        check(c.kind === 'source' && typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision), '无效的资料版本');
        check(relation === 'related' || relation === 'supports' || relation === 'refutes', '未知的证据关系');
        check(!!c.source && !!c.reasoning, '缺少来源或引文');
        check(relation === 'related' || (Array.isArray(c.refs) && c.refs.length), '支持或反驳必须有引用对象');
        const citation: Citation = {revision, relation};
        if (binding.offset !== undefined) citation.offset = number(binding.offset,0,32*1024*1024);
        if (binding.pointer !== undefined) citation.pointer = text(binding.pointer,'JSON Pointer',2000);
        if (binding.from !== undefined || binding.to !== undefined) {
            citation.from = text(binding.from,'起点');
            citation.to = text(binding.to,'终点');
            check(Array.isArray(c.refs) && c.refs.includes(citation.from) && c.refs.includes(citation.to), '引用缺少连线端点');
        }
        extra.citation = citation;
    }
    if (c.kind !== undefined) {
        check(typeof c.kind === 'string' && Object.hasOwn(knowledgeKinds, c.kind), '未知知识类型');
        extra.kind = c.kind as Concept['kind'];
    }
    for (const key of Object.keys(knowledgeFields) as (keyof typeof knowledgeFields)[]) {
        const value = c[key];
        if (value === undefined || value === '') continue;
        check(typeof value === 'string', key + ' 请使用文本，数值和公式要加引号');
        extra[key] = text(value, key, knowledgeFields[key]);
    }
    return {
        ...extra,
        id: idOf(c.id),
        title: text(c.title, '概念名称', 80),
        description: optional(c.description),
        refs: list(c.refs, 100).map((ref) => text(ref, '映射')),
        x: number(c.x),
        y: number(c.y),
        width: number(c.width ?? 210, 140, 3000),
        height: number(c.height ?? 90, 70, 3000),
    };
}
function link(raw: unknown): Link {
    const l = row(raw, 'from to label rationale');
    check(l.from !== l.to, '关系不能指向自身');
    return {
        from: text(l.from, '起点'),
        to: text(l.to, '终点'),
        label: text(l.label, '关系', 60),
        rationale: text(l.rationale, '关系理由', 300),
    };
}
function walk(raw: unknown): Walk {
    const p = row(raw, 'id sym title condition steps trace revision reviewed');
    const steps = list(p.steps, 40).map((value) => {
        const step = row(value, 'title line end guard state');
        const line = number(step.line, 1, 10000000);
        return {
            title: text(step.title, '阶段名称', 80),
            line,
            end: number(step.end ?? line, line, line + 39),
            state: text(step.state, '状态变化或结果'),
            guard: optional(step.guard),
        };
    });
    check(steps.length, '路径至少需要一步');
    return {
        id: idOf(p.id),
        sym: text(p.sym, '函数'),
        title: text(p.title, '路径标题', 80),
        condition: text(p.condition, '输入条件'),
        trace: optional(p.trace),
        steps,
        revision: optional(p.revision),
        reviewed: p.reviewed === true,
    };
}
function knowledge(raw: unknown): Knowledge {
    const k = row(raw === undefined ? {} : raw, 'concepts paths links');
    return {
        concepts: list(k.concepts ?? []).map(concept),
        paths: list(k.paths ?? []).map(walk),
        links: list(k.links ?? []).map(link),
    };
}
function references(doc: CanvasDoc, k: Knowledge) {
    const errors: string[] = [];
    const refs = new Set([...doc.nodes, ...doc.groups.map((g) => 'group:' + g.id)]);
    const ids = new Set<string>();
    for (const c of k.concepts) {
        if (refs.has('concept:' + c.id)) errors.push('概念重复 ' + c.id);
        refs.add('concept:' + c.id);
    }
    for (const c of k.concepts)
        for (const ref of c.refs) {
            if (ref === 'concept:' + c.id) errors.push(c.id + ' 不能映射自身');
            if (c.refs.indexOf(ref) !== c.refs.lastIndexOf(ref)) errors.push(c.id + ' 映射重复 ' + ref);
            if (!refs.has(ref)) errors.push(c.id + ' 映射不存在 ' + ref);
        }
    for (const l of k.links) {
        if (!refs.has(l.from) || !refs.has(l.to)) errors.push('关系端点不存在 ' + l.from + ' → ' + l.to);
    }
    for (const p of k.paths) {
        if (ids.has(p.id)) errors.push('路径重复 ' + p.id);
        ids.add(p.id);
        if (!doc.nodes.includes(p.sym)) errors.push(p.id + ' 函数未接入 ' + p.sym);
    }
    return errors;
}
export function revisionOf(doc: CanvasDoc) {
    return createHash('sha256').update(JSON.stringify(doc)).digest('hex');
}

/** A single stub only. Preview and commit run identical checks; never replace a file. */
export function moduleStub(root: string, id: string, file: string, revision: string, preview?: string) {
    const { doc, errors } = loadMapDoc(root);
    check(!doc.parseError && !errors.length && revision === revisionOf(doc), '地图变化，请刷新');
    const group = doc.groups.find((g) => g.id === id && g.level === 2);
    check(group, '请先选择模块');
    check(
        typeof file === 'string' && /^(?:[\w-]+\/)*[\w-]+\.(ts|js|cpp|py)$/.test(file),
        '使用工作区相对路径，支持 ts、js、cpp、py',
    );
    const mapped = loadCodeMap(root);
    check(mapped.error?.severity !== 'error', mapped.error?.detail ?? '');
    const mapping = mapped.doc?.modules.find((m) => m.id === id);
    if (mapping) check(file.startsWith(mapping.dir.replace(/\/$/, '') + '/'), '该模块目录为 ' + mapping.dir);
    const lang = file.split('.').pop()!;
    const parts = file.split('/');
    const name = parts.pop()!;
    check(parts.length, '请指定模块目录，例如 src/cache/index.ts');
    let folder = root;
    for (const part of parts) {
        folder = path.join(folder, part);
        if (!fs.existsSync(folder)) break;
        check(!fs.lstatSync(folder).isSymbolicLink() && fs.statSync(folder).isDirectory(), '目录无效或含符号链接');
    }
    const report = validateCodeMap(
        root,
        { schema: 'cfiwv-codemap/1', layout: [], modules: [{ id, dir: parts.join('/'), files: [name], lang }] },
        [id],
    );
    check(report.ok, report.issues.map((i) => i.detail).join('、'));
    const components = doc.groups.filter((g) => group.members.includes('group:' + g.id));
    const plan = planScaffold(root, report, {
        titles: new Map([[id, group.title.replace(/[\r\n]/g, ' ')]]),
        docs: new Map([[id, { ...group, components }]]),
    });
    const content = plan.entries.find((e) => e.kind === 'file' && e.path === file)?.content;
    check(content, '文件已存在，未覆盖');
    if (preview !== undefined) {
        check(content === preview, '内容已变更，请重新预览');
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), content, { flag: 'wx' });
    }
    return content;
}

// A walkthrough can only point inside a source file already attached to this map.
function source(root: string, doc: CanvasDoc, sym: string) {
    check(doc.nodes.includes(sym), '函数未接入');
    return projectText(root,parseTrailSym(sym).file);
}

export function cardLocation(root:string, doc:CanvasDoc, id:string) {
    const card = knowledge(doc.knowledge).concepts.find(c => c.id === id);
    if (card?.citation) verifyCitation(root,card);
    const match = card?.source?.match(/^(.+):([1-9]\d*)-([1-9]\d*)$/);
    check(match, '知识卡没有项目内来源');
    const abs = projectFile(root,match[1]);
    const line = Number(match[2]), end = Number(match[3]);
    check(Number.isSafeInteger(end) && end >= line, '无效的来源行号');
    return {abs,line,end};
}

function projectText(root:string, file:string | undefined) {
    const abs = projectFile(root,file);
    const content = fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
    const lines = content.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return { file, abs, lines, revision: createHash('sha256').update(content).digest('hex') };
}

export function inspectWalk(root: string, doc: CanvasDoc, id: string) {
    const p = knowledge(doc.knowledge).paths.find((x) => x.id === id);
    check(p, '找不到路径 ' + id);
    const { lines, abs, file, revision } = source(root, doc, p.sym);
    check(
        p.steps.every((step) => step.end <= lines.length),
        '证据行号已越界，请修订路径',
    );
    return {
        abs,
        file,
        revision,
        stale: !!p.revision && revision !== p.revision,
        steps: p.steps.map((step) => ({
            ...step,
            code: lines
                .slice(step.line - 1, step.end)
                .join('\n')
                .slice(0, 6000),
        })),
    };
}

// Use the same projected edges as the canvas, including group-level aggregates.
function hasDirection(doc: CanvasDoc, from:string, to:string) {
    const level = doc.groups.find(g => 'group:' + g.id === from)?.level ?? 0;
    return buildCanvasModel({...doc,level,layout:{}}).edges.some(e => e.from === from && e.to === to);
}

export function knowledgeIssues(doc: CanvasDoc, root?: string, mapRoot = root) {
    const errors: string[] = [],
        warnings: string[] = [];
    try {
        const k = knowledge(doc.knowledge);
        errors.push(...references(doc, k));
        const pdfDigests = new Map<string,string>();
        if (mapRoot) for (const card of k.concepts) {
            if (!card.citation) continue;
            const {from,to} = card.citation;
            if (from && to && !hasDirection(doc,from,to)) warnings.push(card.id + ' · 原方向的连线已不存在，请核对引用');
            try { verifyCitation(mapRoot,card,pdfDigests); }
            catch (error) { warnings.push(card.id + ' · ' + (error as Error).message); }
        }
        const cached = new Map<string, { revision: string; count: number }>();
        if (root)
            for (const p of k.paths) {
                try {
                    let snapshot = cached.get(p.sym);
                    if (!snapshot) {
                        const src = source(root, doc, p.sym);
                        snapshot = { revision: src.revision, count: src.lines.length };
                        cached.set(p.sym, snapshot);
                    }
                    const { count, revision } = snapshot;
                    if (!p.steps.every((step) => step.end <= count)) errors.push(p.id + ' 证据行号越界');
                    if (p.revision && p.revision !== revision) warnings.push(p.id + ' 源码已变更，请重新核对');
                    else if (!p.revision) warnings.push(p.id + ' 尚未绑定源码版本');
                } catch (e) {
                    warnings.push(p.id + ' ' + (e as Error).message);
                }
            }
    } catch (e) {
        errors.push((e as Error).message);
    }
    return { errors, warnings };
}

export function workbenchModel(doc: CanvasDoc) {
    const issues = knowledgeIssues(doc);
    let k: Knowledge;
    try {
        k = knowledge(doc.knowledge);
    } catch {
        k = { concepts: [], links: [], paths: [] };
    }
    return {
        ...k,
        issues,
        revision: revisionOf(doc),
        groups: doc.groups,
        bands: doc.bands,
        framework: doc.groups.some(g => g.level === 2) ? mapFactsForDoc(doc) : undefined,
        requirements: doc.requirements ?? [],
        decisions: doc.decisions ?? [],
        relations: doc.edges.map(({ from, to, label, rationale, flow, evidence }) => ({ from, to, label, rationale, flow, evidence })),
        functions: doc.nodes.map((sym) => ({ sym, label: doc.symbols[sym]?.label ?? sym, file: doc.symbols[sym]?.file, line: doc.symbols[sym]?.line, note: doc.symbols[sym]?.note })),
    };
}

/** Validate an entire selection before the one atomic main-file write. No arbitrary patches. */
export function acceptProposal(root: string, expected: string, actions: unknown, scope?: Scope) {
    const { doc, sources, errors } = loadMapDoc(root);
    check(!doc.parseError && !errors.length, doc.parseError || errors[0]?.detail || '地图无法读取');
    check(expected === revisionOf(doc), '地图已变化，请刷新并重新审核提案');
    const k = knowledge(doc.knowledge);
    const rawChanges = list(actions, 100);
    check(rawChanges.length, '没有选中任何变更');
    const changes = normalizeProposal(workbenchModel(doc), scope ?? { anchor: '' }, rawChanges);
    if (scope !== undefined) {
        checkStep(workbenchModel(doc), scope, changes);
        if (scope.to) {
            const matches = (e: { from:string; to:string }) => e.from === scope.anchor && e.to === scope.to;
            const card = k.concepts.find(c => 'concept:' + c.id === scope.anchor);
            if (!card?.refs.includes(scope.to) && !k.links.some(matches)) {
                check(hasDirection(doc,scope.anchor,scope.to), '所选方向没有对应的连线，请重新选择');
            }
        }
    }
    const find = (id: string) => {
        const group = doc.groups.find((g) => g.id === id);
        check(group, '找不到组 ' + id);
        check(!sources.groups[id] || sources.groups[id] === sources.main, '请在所属 fragment 内修改 ' + id);
        return group;
    };
    const wasEmpty = !doc.nodes.length && !doc.groups.length;
    const priorErrors = new Set(references(doc, k));
    for (const change of changes) {
        const { op, ...a } = row(change);
        switch (op) {
            case 'goal': {
                row(a, 'id text acceptance module');
                const id = idOf(a.id);
                const group = find(text(a.module, '负责模块'));
                check(group.level === 2, '需求必须分配给模块');
                const req = {
                    id,
                    text: text(a.text, '目的'),
                    acceptance: text(a.acceptance, '验收条件'),
                    type: 'functional',
                    priority: 'must',
                    status: 'accepted',
                } as const;
                check(
                    !doc.requirements?.some((r) => r.id === id) && !requirementShapeIssues([req]).length,
                    '需求无效或重复',
                );
                (doc.requirements ??= []).push(req);
                (group.satisfies ??= []).push(id);
                break;
            }
            case 'decision': {
                row(a, 'id title context decision alternatives consequences');
                const item = {
                    id: idOf(a.id),
                    title: text(a.title, '决策标题', 80),
                    context: text(a.context, '背景'),
                    decision: text(a.decision, '决定'),
                    alternatives: optional(a.alternatives) || undefined,
                    consequences: optional(a.consequences) || undefined,
                    status: 'accepted' as const,
                };
                check(
                    !doc.decisions?.some((d) => d.id === item.id) && !decisionShapeIssues([item]).length,
                    '决策无效或重复',
                );
                (doc.decisions ??= []).push(item);
                break;
            }
            case 'module':
            case 'component': {
                const id = idOf(a.id),
                    title = text(a.title, '名称', 80);
                check(!doc.groups.some((g) => g.id === id), '组已存在 ' + id);
                const base = { id, title, status: 'design' as const, members: [] as string[] };
                if (op === 'module') {
                    row(a, 'id title description interfaces nonGoals band role');
                    check(a.role === undefined || isModuleRole(a.role), '未知模块角色');
                    const band = optional(a.band) || doc.bands?.[0]?.id || 'feature';
                    check(
                        (doc.bands?.map((b) => b.id) ?? ['host', 'feature', 'support']).includes(band),
                        '未知分区 ' + band,
                    );
                    doc.groups.push({
                        ...base,
                        level: 2,
                        description: text(a.description, '职责'),
                        ...(a.role && {role:a.role}),
                        interfaces: text(a.interfaces, '接口'),
                        nonGoals: text(a.nonGoals, '不做的事'),
                        ...(doc.bands ? { band } : { layer: band }),
                    });
                } else {
                    row(a, 'id title module contract');
                    const group = find(text(a.module, '所属模块'));
                    check(group.level === 2, '所属模块必须位于 L2');
                    group.members.push('group:' + id);
                    doc.groups.push({ ...base, level: 1, contract: text(a.contract, '契约') });
                }
                break;
            }
            case 'status': {
                row(a, 'id status');
                const group = find(text(a.id, '组'));
                check(isGroupStatus(a.status), '状态无效');
                if (a.status === 'verified')
                    check(
                        symbolsOf(doc.groups, group.id).some((s) => doc.symbols[s]?.file),
                        '核对前请先接入实现',
                    );
                group.status = a.status;
                break;
            }
            case 'concept':
            case 'reviseConcept': {
                const c = concept(a);
                if (c.citation) {
                    verifyCitation(root,c);
                    if (c.citation.from && c.citation.to) {
                        const {from, to} = c.citation;
                        check(hasDirection(doc,from,to), '找不到原方向的连线');
                    }
                }
                const index = k.concepts.findIndex((x) => x.id === c.id);
                check(op === 'concept' ? index < 0 : index >= 0, '概念 ID 已存在或需要新建');
                if (index < 0) k.concepts.push(c);
                else k.concepts[index] = c;
                break;
            }
            case 'reference': {
                row(a, 'from to');
                const card = k.concepts.find(c => 'concept:' + c.id === a.from);
                check(card, '找不到引用方');
                const target = text(a.to, '依据');
                check(!card.refs.includes(target), '这条引用已存在');
                card.refs.push(target);
                break;
            }
            case 'move': {
                row(a, 'id x y');
                const c = k.concepts.find((x) => x.id === a.id);
                check(c, '找不到概念');
                c.x = number(a.x);
                c.y = number(a.y);
                break;
            }
            case 'removeConcept': {
                row(a, 'id');
                const id = text(a.id, '概念');
                const ref = 'concept:' + id;
                check(
                    k.concepts.some((c) => c.id === id),
                    '找不到概念',
                );
                k.concepts = k.concepts.filter((c) => c.id !== id);
                k.links = k.links.filter((l) => l.from !== ref && l.to !== ref);
                break;
            }
            case 'removePath': {
                row(a, 'id');
                check(
                    k.paths.some((p) => p.id === a.id),
                    '找不到路径',
                );
                k.paths = k.paths.filter((p) => p.id !== a.id);
                break;
            }
            case 'removeLink': {
                row(a, 'from to label');
                const i = k.links.findIndex((l) => l.from === a.from && l.to === a.to && l.label === a.label);
                check(i >= 0, '找不到概念关系');
                k.links.splice(i, 1);
                break;
            }
            case 'link': {
                const {flow, ...fields} = a;
                check(flow === undefined || isRelationFlow(flow), '未知架构关系');
                const l = link(fields);
                for (const ref of [l.from, l.to]) {
                    check(
                        ref.startsWith('concept:') ||
                            doc.groups.some((g) => 'group:' + g.id === ref) ||
                            doc.nodes.includes(ref),
                        '端点不存在 ' + ref,
                    );
                }
                if (l.from.startsWith('concept:') || l.to.startsWith('concept:')) {
                    check(!flow, '知识关系使用原有标签');
                    check(!k.links.some((x) => x.from === l.from && x.to === l.to && x.label === l.label), '概念关系重复');
                    k.links.push(l);
                } else {
                    check(!doc.edges.some((e) => e.from === l.from && e.to === l.to), '边已存在');
                    doc.edges.push({ ...l, kind: 'manual', ...(flow && {flow}) });
                }
                break;
            }
            case 'path':
            case 'revisePath': {
                const p = walk(a);
                const index = k.paths.findIndex((x) => x.id === p.id);
                check(op === 'path' ? index < 0 : index >= 0, '路径 ID 已存在或需要新建');
                const src = source(root, doc, p.sym);
                check(
                    p.steps.every((t) => t.end <= src.lines.length),
                    '证据行号越界',
                );
                p.revision = src.revision;
                p.reviewed = false;
                if (index < 0) k.paths.push(p);
                else k.paths[index] = p;
                break;
            }
            case 'review': {
                row(a, 'id revision');
                const p = k.paths.find((x) => x.id === a.id);
                check(p, '找不到路径');
                const src = source(root, doc, p.sym);
                check(
                    src.revision === a.revision && p.steps.every((t) => t.end <= src.lines.length),
                    '源码已变化，请重新读取',
                );
                p.reviewed = true;
                p.revision = src.revision;
                break;
            }
            default:
                throw new Error('未知操作 ' + String(op));
        }
    }
    if (wasEmpty && doc.groups.length && !doc.mode) doc.mode = 'design';
    list(doc.requirements ?? [], 200);
    list(doc.decisions ?? [], 100);
    if (doc.knowledge !== undefined || k.concepts.length || k.paths.length || k.links.length) doc.knowledge = k;
    const issues = knowledgeIssues(doc);
    check(!issues.errors.some((e) => !priorErrors.has(e)), issues.errors.join('、'));
    replaceCanvasDoc(root, doc);
    return doc;
}
