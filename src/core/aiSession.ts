import * as fs from 'node:fs';
import * as path from 'node:path';

export const AI_SESSION_SCHEMA = 'cfiwv-ai-session/1';
export const AI_SESSION_FILE = 'ai-session.json';
export type AiSessionStatus = 'active' | 'paused' | 'completed' | 'abandoned';
export type AiStepStatus = 'pending' | 'in_progress' | 'done' | 'blocked';

export interface AiSessionStep {
    id: string;
    title: string;
    status: AiStepStatus;
    note?: string;
    refs?: string[];
}
export interface AiSessionArtifact {
    path: string;
    kind: 'draft' | 'delta' | 'evidence' | 'document';
    status?: 'pending' | 'accepted' | 'rejected';
}
export interface AiSession {
    schema: typeof AI_SESSION_SCHEMA;
    id: string;
    goal: string;
    status: AiSessionStatus;
    scope?: string;
    createdAt: string;
    updatedAt: string;
    currentStep?: string;
    steps: AiSessionStep[];
    artifacts: AiSessionArtifact[];
    lastMessage?: string;
}
export interface AiSessionReport { session?: AiSession; issues: string[]; }

const statuses: AiSessionStatus[] = ['active', 'paused', 'completed', 'abandoned'];
const stepStatuses: AiStepStatus[] = ['pending', 'in_progress', 'done', 'blocked'];
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;

export function aiSessionPath(root: string): string { return path.join(root, '.cfiwv', 'local', AI_SESSION_FILE); }

export function validateAiSession(raw: unknown): AiSessionReport {
    const issues: string[] = [];
    if (!isObject(raw) || raw.schema !== AI_SESSION_SCHEMA) return { issues: ['session schema 必须是 ' + AI_SESSION_SCHEMA] };
    const id = text(raw.id), goal = text(raw.goal), status = text(raw.status) as AiSessionStatus | undefined;
    if (!id) issues.push('session.id 必填');
    if (!goal) issues.push('session.goal 必填');
    if (!status || !statuses.includes(status)) issues.push('session.status 无效');
    const stepsRaw = raw.steps === undefined ? [] : raw.steps;
    const artifactsRaw = raw.artifacts === undefined ? [] : raw.artifacts;
    if (!Array.isArray(stepsRaw)) issues.push('session.steps 必须是数组');
    if (!Array.isArray(artifactsRaw)) issues.push('session.artifacts 必须是数组');
    const steps: AiSessionStep[] = [];
    const ids = new Set<string>();
    if (Array.isArray(stepsRaw)) for (const [index, item] of stepsRaw.entries()) {
        if (!isObject(item)) { issues.push('steps[' + index + '] 必须是对象'); continue; }
        const stepId = text(item.id), title = text(item.title), stepStatus = text(item.status) as AiStepStatus | undefined;
        if (!stepId || ids.has(stepId)) issues.push('steps[' + index + '].id 无效或重复');
        if (stepId) ids.add(stepId);
        if (!title) issues.push('steps[' + index + '].title 必填');
        if (!stepStatus || !stepStatuses.includes(stepStatus)) issues.push('steps[' + index + '].status 无效');
        if (stepId && title && stepStatus && stepStatuses.includes(stepStatus)) steps.push({ id: stepId, title, status: stepStatus, ...(text(item.note) ? { note: text(item.note) } : {}), ...(Array.isArray(item.refs) ? { refs: item.refs.filter((ref): ref is string => typeof ref === 'string') } : {}) });
    }
    const artifacts: AiSessionArtifact[] = [];
    if (Array.isArray(artifactsRaw)) for (const [index, item] of artifactsRaw.entries()) {
        if (!isObject(item)) { issues.push('artifacts[' + index + '] 必须是对象'); continue; }
        const artifactPath = text(item.path), kind = text(item.kind) as AiSessionArtifact['kind'] | undefined;
        if (!artifactPath) issues.push('artifacts[' + index + '].path 必填');
        if (!kind || !['draft', 'delta', 'evidence', 'document'].includes(kind)) issues.push('artifacts[' + index + '].kind 无效');
        const artifactStatus = text(item.status) as AiSessionArtifact['status'] | undefined;
        if (artifactStatus && !['pending', 'accepted', 'rejected'].includes(artifactStatus)) issues.push('artifacts[' + index + '].status 无效');
        if (artifactPath && kind && ['draft', 'delta', 'evidence', 'document'].includes(kind) && (!artifactStatus || ['pending', 'accepted', 'rejected'].includes(artifactStatus))) artifacts.push({ path: artifactPath, kind, ...(artifactStatus ? { status: artifactStatus } : {}) });
    }
    if (text(raw.currentStep) && !ids.has(text(raw.currentStep)!)) issues.push('session.currentStep 必须引用已有步骤');
    if (issues.length) return { issues };
    return { issues, session: { schema: AI_SESSION_SCHEMA, id: id!, goal: goal!, status: status!, ...(text(raw.scope) ? { scope: text(raw.scope) } : {}), createdAt: text(raw.createdAt) || new Date(0).toISOString(), updatedAt: text(raw.updatedAt) || new Date(0).toISOString(), ...(text(raw.currentStep) ? { currentStep: text(raw.currentStep) } : {}), steps, artifacts, ...(text(raw.lastMessage) ? { lastMessage: text(raw.lastMessage) } : {}) } };
}

export function loadAiSession(root: string): AiSessionReport {
    try {
        const raw = JSON.parse(fs.readFileSync(aiSessionPath(root), 'utf8'));
        return validateAiSession(raw);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { issues: [] };
        return { issues: ['无法读取 AI session: ' + (error instanceof Error ? error.message : String(error))] };
    }
}

export function createAiSession(goal: string, scope?: string): AiSession {
    const now = new Date().toISOString();
    const id = 'session-' + now.replace(/[^0-9]/g, '').slice(0, 14);
    const normalizedGoal = goal.trim(), normalizedScope = scope?.trim();
    return { schema: AI_SESSION_SCHEMA, id, goal: normalizedGoal, status: 'active', ...(normalizedScope ? { scope: normalizedScope } : {}), createdAt: now, updatedAt: now, steps: [], artifacts: [] };
}

export function updateAiSession(session: AiSession, patch: Partial<Pick<AiSession, 'status' | 'scope' | 'currentStep' | 'lastMessage'>> & { step?: AiSessionStep; artifact?: AiSessionArtifact }): AiSession {
    const next = { ...session, updatedAt: new Date().toISOString() };
    if (patch.status) next.status = patch.status;
    if (patch.scope !== undefined) next.scope = patch.scope;
    if (patch.currentStep !== undefined) next.currentStep = patch.currentStep;
    if (patch.lastMessage !== undefined) next.lastMessage = patch.lastMessage;
    if (patch.step) {
        const index = next.steps.findIndex(item => item.id === patch.step!.id);
        if (index >= 0) next.steps = next.steps.map((item, i) => i === index ? { ...item, ...patch.step } : item);
        else next.steps = [...next.steps, patch.step];
        next.currentStep = patch.step.id;
    }
    if (patch.artifact) {
        const index = next.artifacts.findIndex(item => item.path === patch.artifact!.path);
        if (index >= 0) next.artifacts = next.artifacts.map((item, i) => i === index ? { ...item, ...patch.artifact } : item);
        else next.artifacts = [...next.artifacts, patch.artifact];
    }
    return next;
}

export function writeAiSession(root: string, session: AiSession): void {
    fs.mkdirSync(path.dirname(aiSessionPath(root)), { recursive: true });
    const file = aiSessionPath(root), temp = file + '.tmp-' + process.pid;
    fs.writeFileSync(temp, JSON.stringify(session, null, 2) + '\n', 'utf8');
    fs.renameSync(temp, file);
}
