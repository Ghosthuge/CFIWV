// Architecture scopes and cross-cutting abstract objects.
// A scope/object never copies Canvas nodes. Memberships are many-to-many.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import { expandAliases, loadAliases } from './alias';

export const ARCHITECTURES_SCHEMA = 'cfiwv-architectures/1';
export const ARCHITECTURES_FILE = 'architectures.yaml';
export type ArchitectureKind = 'system' | 'subsystem' | 'component' | 'concept';
export type ArchitectureStatus = 'proposed' | 'partial' | 'verified';
export type ArchitectureRelationKind = 'contains' | 'depends_on' | 'runtime_flow' | 'evidence';

export interface ArchitectureScope { id: string; title: string; kind: ArchitectureKind; parent?: string; status?: ArchitectureStatus; description?: string; }
export interface ArchitectureObject { id: string; title: string; kind: ArchitectureKind; scope: string; parent?: string; status?: ArchitectureStatus; description?: string; }
export interface ArchitectureMembership { object: string; ref: string; role?: string; }
export interface ArchitectureRelation { from: string; to: string; kind: ArchitectureRelationKind; label?: string; }
export interface ArchitectureDoc { schema: typeof ARCHITECTURES_SCHEMA; scopes: ArchitectureScope[]; objects: ArchitectureObject[]; memberships: ArchitectureMembership[]; relations: ArchitectureRelation[]; }
export interface ArchitectureIssue { code: string; severity: 'error' | 'warn'; detail: string; }
export interface ArchitectureReport { doc?: ArchitectureDoc; issues: ArchitectureIssue[]; }
export interface LoadedArchitectures { doc?: unknown; error?: { detail: string }; }

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const stringValue = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const kinds: ArchitectureKind[] = ['system', 'subsystem', 'component', 'concept'];
const statuses: ArchitectureStatus[] = ['proposed', 'partial', 'verified'];
const relationKinds: ArchitectureRelationKind[] = ['contains', 'depends_on', 'runtime_flow', 'evidence'];
export function architecturesPath(root: string): string { return path.join(root, '.cfiwv', ARCHITECTURES_FILE); }
export function loadArchitectures(root: string): LoadedArchitectures {
    let text: string;
    try { text = fs.readFileSync(architecturesPath(root), 'utf8'); } catch { return {}; }
    try { return { doc: expandAliases(yaml.load(text), loadAliases(root).table) }; }
    catch (error) { return { error: { detail: ARCHITECTURES_FILE + ': ' + (error instanceof Error ? error.message : String(error)) } }; }
}
function issue(code: string, detail: string, severity: 'error' | 'warn' = 'error'): ArchitectureIssue { return { code, detail, severity }; }

export function validateArchitectures(raw: unknown): ArchitectureReport {
    if (raw === undefined) return { issues: [] };
    if (!isObject(raw) || raw.schema !== ARCHITECTURES_SCHEMA) return { issues: [issue('ARCH-SCHEMA', '顶层 schema 必须是 ' + ARCHITECTURES_SCHEMA)] };
    const issues: ArchitectureIssue[] = [];
    for (const key of Object.keys(raw)) if (!['schema', 'scopes', 'objects', 'memberships', 'relations'].includes(key)) issues.push(issue('ARCH-UNKNOWN-KEY', key + ' 不是 architectures.yaml 已定义的字段', 'warn'));
    const readList = (key: string): unknown[] => { const value = raw[key]; if (value === undefined) return []; if (!Array.isArray(value)) { issues.push(issue('ARCH-LIST', key + ' 必须是数组')); return []; } return value; };
    const scopes: ArchitectureScope[] = [], scopeIds = new Set<string>();
    for (const [index, value] of readList('scopes').entries()) {
        if (!isObject(value)) { issues.push(issue('ARCH-SCOPE', 'scopes[' + index + '] 必须是对象')); continue; }
        const id = stringValue(value.id), title = stringValue(value.title), kind = stringValue(value.kind) as ArchitectureKind | undefined;
        if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) issues.push(issue('ARCH-ID', 'scopes[' + index + '].id 必须是安全 id'));
        if (!title) issues.push(issue('ARCH-TITLE', 'scopes[' + index + '].title 必填'));
        if (!kind || !kinds.includes(kind)) issues.push(issue('ARCH-KIND', 'scopes[' + index + '].kind 无效'));
        if (id && scopeIds.has(id)) issues.push(issue('ARCH-DUP-ID', 'scope id「' + id + '」重复'));
        if (id) scopeIds.add(id);
        if (value.status !== undefined && !statuses.includes(value.status as ArchitectureStatus)) issues.push(issue('ARCH-STATUS', 'scope「' + (id || index) + '」status 无效'));
        if (id && title && kind && kinds.includes(kind)) scopes.push({ id, title, kind, ...(stringValue(value.parent) ? { parent: stringValue(value.parent) } : {}), ...(statuses.includes(value.status as ArchitectureStatus) ? { status: value.status as ArchitectureStatus } : {}), ...(stringValue(value.description) ? { description: stringValue(value.description) } : {}) });
    }
    for (const scope of scopes) if (scope.parent && !scopeIds.has(scope.parent)) issues.push(issue('ARCH-PARENT', 'scope「' + scope.id + '」的 parent「' + scope.parent + '」不存在'));
    const objects: ArchitectureObject[] = [], objectIds = new Set<string>();
    for (const [index, value] of readList('objects').entries()) {
        if (!isObject(value)) { issues.push(issue('ARCH-OBJECT', 'objects[' + index + '] 必须是对象')); continue; }
        const id = stringValue(value.id), title = stringValue(value.title), scope = stringValue(value.scope), kind = stringValue(value.kind) as ArchitectureKind | undefined;
        if (!id || !/^[A-Za-z0-9_.:-]+$/.test(id)) issues.push(issue('ARCH-ID', 'objects[' + index + '].id 必须是安全 id'));
        if (!title) issues.push(issue('ARCH-TITLE', 'objects[' + index + '].title 必填'));
        if (!scope || !scopeIds.has(scope)) issues.push(issue('ARCH-OBJECT-SCOPE', 'object「' + (id || index) + '」引用了不存在的 scope'));
        if (!kind || !kinds.includes(kind)) issues.push(issue('ARCH-KIND', 'objects[' + index + '].kind 无效'));
        if (id && objectIds.has(id)) issues.push(issue('ARCH-DUP-ID', 'object id「' + id + '」重复'));
        if (id) objectIds.add(id);
        if (value.status !== undefined && !statuses.includes(value.status as ArchitectureStatus)) issues.push(issue('ARCH-STATUS', 'object「' + (id || index) + '」status 无效'));
        if (id && title && scope && scopeIds.has(scope) && kind && kinds.includes(kind)) objects.push({ id, title, scope, kind, ...(stringValue(value.parent) ? { parent: stringValue(value.parent) } : {}), ...(statuses.includes(value.status as ArchitectureStatus) ? { status: value.status as ArchitectureStatus } : {}), ...(stringValue(value.description) ? { description: stringValue(value.description) } : {}) });
    }
    for (const object of objects) if (object.parent && !objectIds.has(object.parent)) issues.push(issue('ARCH-PARENT', 'object「' + object.id + '」的 parent「' + object.parent + '」不存在'));
    const memberships: ArchitectureMembership[] = [];
    for (const [index, value] of readList('memberships').entries()) {
        if (!isObject(value)) { issues.push(issue('ARCH-MEMBERSHIP', 'memberships[' + index + '] 必须是对象')); continue; }
        const object = stringValue(value.object), ref = stringValue(value.ref);
        if (!object || !objectIds.has(object)) issues.push(issue('ARCH-MEMBERSHIP-OBJECT', 'memberships[' + index + '] object 不存在'));
        if (!ref) issues.push(issue('ARCH-MEMBERSHIP-REF', 'memberships[' + index + '].ref 必填'));
        if (object && ref && objectIds.has(object)) memberships.push({ object, ref, ...(stringValue(value.role) ? { role: stringValue(value.role) } : {}) });
    }
    const relations: ArchitectureRelation[] = [];
    for (const [index, value] of readList('relations').entries()) {
        if (!isObject(value)) { issues.push(issue('ARCH-RELATION', 'relations[' + index + '] 必须是对象')); continue; }
        const from = stringValue(value.from), to = stringValue(value.to), kind = stringValue(value.kind) as ArchitectureRelationKind | undefined;
        if (!from || !to) issues.push(issue('ARCH-RELATION', 'relations[' + index + '] 需要 from/to'));
        if (from && !objectIds.has(from)) issues.push(issue('ARCH-RELATION-END', 'relations[' + index + '] from「' + from + '」不存在'));
        if (to && !objectIds.has(to)) issues.push(issue('ARCH-RELATION-END', 'relations[' + index + '] to「' + to + '」不存在'));
        if (!kind || !relationKinds.includes(kind)) issues.push(issue('ARCH-RELATION-KIND', 'relations[' + index + '].kind 无效'));
        if (from && to && kind && relationKinds.includes(kind)) relations.push({ from, to, kind, ...(stringValue(value.label) ? { label: stringValue(value.label) } : {}) });
    }
    if (issues.some(item => item.severity === 'error')) return { issues };
    return { issues, doc: { schema: ARCHITECTURES_SCHEMA, scopes, objects, memberships, relations } };
}

export const ARCHITECTURE_DELTA_SCHEMA = 'cfiwv-architecture-delta/1';

export interface ArchitectureDelta {
    schema: typeof ARCHITECTURE_DELTA_SCHEMA;
    scope: string;
    add?: {
        scopes?: ArchitectureScope[];
        objects?: ArchitectureObject[];
        memberships?: ArchitectureMembership[];
        relations?: ArchitectureRelation[];
    };
    note?: string;
}

export interface ArchitectureDeltaReport {
    doc?: ArchitectureDoc;
    delta?: ArchitectureDelta;
    issues: ArchitectureIssue[];
    changed: boolean;
}

function deltaList(raw: Record<string, unknown>, key: string, issues: ArchitectureIssue[]): unknown[] {
    const value = raw[key];
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
        issues.push(issue('ARCH-DELTA-LIST', 'add.' + key + ' 必须是数组'));
        return [];
    }
    return value;
}

/**
 * Merge an additive architecture delta. Existing ids cannot be replaced or deleted.
 * This is intentionally a pure operation so the CLI and future AI proposal host use
 * the same fail-closed validation before anything is written.
 */
export function mergeArchitectureDelta(base: ArchitectureDoc | undefined, raw: unknown): ArchitectureDeltaReport {
    const current: ArchitectureDoc = base ?? { schema: ARCHITECTURES_SCHEMA, scopes: [], objects: [], memberships: [], relations: [] };
    const issues: ArchitectureIssue[] = [];
    if (!isObject(raw) || raw.schema !== ARCHITECTURE_DELTA_SCHEMA) {
        return { issues: [issue('ARCH-DELTA-SCHEMA', 'delta 的 schema 必须是 ' + ARCHITECTURE_DELTA_SCHEMA)], changed: false };
    }
    for (const key of Object.keys(raw)) if (!['schema', 'scope', 'add', 'note'].includes(key)) issues.push(issue('ARCH-DELTA-UNKNOWN-KEY', key + ' 不是 architecture delta 已定义的字段'));
    const scope = stringValue(raw.scope);
    if (!scope) issues.push(issue('ARCH-DELTA-SCOPE', 'delta.scope 必填'));
    const rawAdd = isObject(raw.add) ? raw.add : {};
    if (raw.add !== undefined && !isObject(raw.add)) issues.push(issue('ARCH-DELTA-ADD', 'delta.add 必须是对象'));
    for (const key of Object.keys(rawAdd)) if (!['scopes', 'objects', 'memberships', 'relations'].includes(key)) issues.push(issue('ARCH-DELTA-UNKNOWN-KEY', 'add.' + key + ' 不是 architecture delta 已定义的字段'));
    const addScopes = deltaList(rawAdd, 'scopes', issues);
    const addObjects = deltaList(rawAdd, 'objects', issues);
    const addMemberships = deltaList(rawAdd, 'memberships', issues);
    const addRelations = deltaList(rawAdd, 'relations', issues);
    for (const [index, item] of [...addScopes, ...addObjects, ...addMemberships, ...addRelations].entries()) {
        if (!isObject(item)) issues.push(issue('ARCH-DELTA-ITEM', 'add 中第 ' + index + ' 项必须是对象'));
    }
    const asScopes = addScopes.filter(isObject) as unknown as ArchitectureScope[];
    const asObjects = addObjects.filter(isObject) as unknown as ArchitectureObject[];
    const asMemberships = addMemberships.filter(isObject) as unknown as ArchitectureMembership[];
    const asRelations = addRelations.filter(isObject) as unknown as ArchitectureRelation[];
    const scopeIds = new Set(current.scopes.map(item => item.id));
    const objectIds = new Set(current.objects.map(item => item.id));
    for (const item of asScopes) {
        if (scopeIds.has(item.id)) issues.push(issue('ARCH-DELTA-DUP', 'scope「' + item.id + '」已存在，增量不能覆盖'));
        scopeIds.add(item.id);
    }
    if (scope && !scopeIds.has(scope)) issues.push(issue('ARCH-DELTA-SCOPE', 'delta.scope「' + scope + '」不存在，需先声明 scope'));
    for (const item of asObjects) {
        if (objectIds.has(item.id)) issues.push(issue('ARCH-DELTA-DUP', 'object「' + item.id + '」已存在，增量不能覆盖'));
        objectIds.add(item.id);
    }
    for (const item of asObjects) if (item.scope && !scopeIds.has(item.scope)) issues.push(issue('ARCH-DELTA-OBJECT-SCOPE', 'object「' + item.id + '」的 scope 不存在'));
    for (const item of asObjects) if (item.parent && !objectIds.has(item.parent)) issues.push(issue('ARCH-DELTA-PARENT', 'object「' + item.id + '」的 parent 不存在'));
    for (const item of asMemberships) if (!item.object || !objectIds.has(item.object)) issues.push(issue('ARCH-DELTA-MEMBERSHIP', 'membership 引用了不存在的 object'));
    const membershipKeys = new Set(current.memberships.map(item => item.object + '\u0000' + item.ref + '\u0000' + (item.role || '')));
    for (const item of asMemberships) {
        const key = item.object + '\u0000' + item.ref + '\u0000' + (item.role || '');
        if (membershipKeys.has(key)) issues.push(issue('ARCH-DELTA-DUP', 'membership「' + item.object + ' → ' + item.ref + '」已存在，增量不能重复')); else membershipKeys.add(key);
    }
    for (const item of asRelations) {
        if (!item.from || !item.to || !objectIds.has(item.from) || !objectIds.has(item.to)) issues.push(issue('ARCH-DELTA-RELATION', 'relation 两端必须是已有或本轮新增的 object'));
    }
    const relationKeys = new Set(current.relations.map(item => item.from + '\u0000' + item.to + '\u0000' + item.kind + '\u0000' + (item.label || '')));
    for (const item of asRelations) {
        const key = item.from + '\u0000' + item.to + '\u0000' + item.kind + '\u0000' + (item.label || '');
        if (relationKeys.has(key)) issues.push(issue('ARCH-DELTA-DUP', 'relation「' + item.from + ' → ' + item.to + '」已存在，增量不能重复')); else relationKeys.add(key);
    }
    const delta: ArchitectureDelta = {
        schema: ARCHITECTURE_DELTA_SCHEMA,
        scope: scope || '',
        ...(asScopes.length || asObjects.length || asMemberships.length || asRelations.length ? { add: { ...(asScopes.length ? { scopes: asScopes } : {}), ...(asObjects.length ? { objects: asObjects } : {}), ...(asMemberships.length ? { memberships: asMemberships } : {}), ...(asRelations.length ? { relations: asRelations } : {}) } } : {}),
        ...(stringValue(raw.note) ? { note: stringValue(raw.note) } : {}),
    };
    if (issues.length > 0) return { issues, delta, changed: false };
    const merged: ArchitectureDoc = {
        schema: ARCHITECTURES_SCHEMA,
        scopes: [...current.scopes, ...asScopes],
        objects: [...current.objects, ...asObjects],
        memberships: [...current.memberships, ...asMemberships],
        relations: [...current.relations, ...asRelations],
    };
    const checked = validateArchitectures(merged);
    if (!checked.doc) return { issues: [...issues, ...checked.issues], delta, changed: false };
    return { issues: [...issues, ...checked.issues], delta, doc: checked.doc, changed: asScopes.length + asObjects.length + asMemberships.length + asRelations.length > 0 };
}

export function writeArchitectures(root: string, doc: ArchitectureDoc): void {
    const file = architecturesPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, yaml.dump(doc, { lineWidth: 200, noRefs: true }), 'utf8');
    fs.renameSync(tmp, file);
}
