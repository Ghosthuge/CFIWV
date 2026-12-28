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
        if (!kind || !relationKinds.includes(kind)) issues.push(issue('ARCH-RELATION-KIND', 'relations[' + index + '].kind 无效'));
        if (from && to && kind && relationKinds.includes(kind)) relations.push({ from, to, kind, ...(stringValue(value.label) ? { label: stringValue(value.label) } : {}) });
    }
    if (issues.some(item => item.severity === 'error')) return { issues };
    return { issues, doc: { schema: ARCHITECTURES_SCHEMA, scopes, objects, memberships, relations } };
}
