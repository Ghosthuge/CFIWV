// src/core/requirements.ts
//
// The "requirements -> architecture" half of the authored model.
//
// A map can carry three things the canvas itself does not draw:
//   * `requirements:` — what the system must do / must be, with how it is accepted. They
//     live on the main document (like bands) because they are project-wide, not per module.
//   * `satisfies:` on an L2 module — which requirements that module is responsible for.
//     This is the only traceability edge the checker can actually verify.
//   * `decisions:` — ADRs (context / decision / alternatives / consequences / status).
//
// This file owns the shapes, the lenient parsers (groups.ts needs the data, never an
// exception), the shape/coverage rules (canvasCheck.ts renders them), and the rule table
// (one place for codes + fixes, shared by the text receipt and `map check --json`).
//
// Pure data: no fs, no vscode, no other core imports, so it is safe to bundle anywhere.

export const REQUIREMENT_TYPES = ['functional', 'quality', 'constraint'] as const;
export type RequirementType = (typeof REQUIREMENT_TYPES)[number];

export const REQUIREMENT_PRIORITIES = ['must', 'should', 'could'] as const;
export type RequirementPriority = (typeof REQUIREMENT_PRIORITIES)[number];

export const REQUIREMENT_STATUSES = ['proposed', 'accepted', 'done'] as const;
export type RequirementStatus = (typeof REQUIREMENT_STATUSES)[number];

export const DECISION_STATUSES = ['proposed', 'accepted', 'superseded'] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

export const REQUIREMENT_TEXT_MAX = 500;
export const DECISION_TEXT_MAX = 1000;
/** Ids are referenced from `satisfies:` and from the ADR text, so they must be terse. */
export const REQUIREMENT_ID_MAX = 32;
/** A typo'd id is the failure mode the checker exists for: one spelling, one id. */
export const REQUIREMENT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/;

/** One authored requirement (`.cfiwv/groups.yaml` top-level `requirements:`). */
export interface Requirement {
    /** Stable reference from `satisfies:` (`REQ-001`). */
    id: string;
    /** One sentence: what the system must do. Empty string = the author omitted it (REQ-SHAPE). */
    text: string;
    type?: RequirementType;
    priority?: RequirementPriority;
    /** How "done" is proven. Optional, but a requirement nobody can accept is a wish. */
    acceptance?: string;
    status?: RequirementStatus;
}

/** One architecture decision record (top-level `decisions:`). */
export interface Decision {
    id: string;
    title?: string;
    context?: string;
    decision?: string;
    alternatives?: string;
    consequences?: string;
    status?: DecisionStatus;
}

export type ModelSeverity = 'error' | 'warn';

/** One requirements/ADR finding. `where` points at the id/entry the fix belongs to. */
export interface ModelIssue {
    code: string;
    severity: ModelSeverity;
    detail: string;
    /** Stable locator: a requirement id, a `group:<id>`, or `requirements[3]`. */
    where?: string;
    /** One-line remediation, also emitted as `fix` by `map check --json`. */
    fix?: string;
    /** Ids this finding shares a root cause with (REQ-UNKNOWN -> its requirement). */
    related?: string[];
}

const RULE_SEVERITY: Record<string, ModelSeverity> = {
    'REQ-SHAPE': 'error',
    'REQ-DUP': 'error',
    'REQ-UNKNOWN': 'error',
    'REQ-NO-ACCEPTANCE': 'warn',
    'REQ-UNMAPPED': 'error',
    'REQ-NOT-L2': 'error',
    'MODULE-NO-DRIVER': 'warn',
    'ADR-SHAPE': 'error',
    'ADR-DUP': 'error',
};

const RULE_FIX: Record<string, string> = {
    'REQ-SHAPE': '按 requirements 模型写：{id, text, type, priority, acceptance?}',
    'REQ-DUP': '同一个 REQ id 只保留一条（satisfies 只认一个定义）',
    'REQ-UNKNOWN': '先在 requirements: 里定义这个 id，或从 satisfies 里删掉它',
    'REQ-NO-ACCEPTANCE': '给需求写 acceptance：怎么验收算做完',
    'REQ-UNMAPPED': '在负责它的 L2 模块写 satisfies: [REQ-…]，让需求落到模块',
    'REQ-NOT-L2': 'satisfies 只能写在 L2 模块；把这条需求挂到负责它的 L2 组',
    'MODULE-NO-DRIVER': '给模块写 satisfies: [REQ-…]；确实无需求依据就在报告里说明',
    'ADR-SHAPE': '按 decisions 模型写：{id, title, context, decision, status}',
    'ADR-DUP': '同一个 ADR id 只保留一条',
};

/** Rule table (code -> severity + one-line fix) for docs and the shared fix lookup. */
export const REQUIREMENT_RULES: ReadonlyArray<{ code: string; severity: ModelSeverity; fix: string }> =
    Object.entries(RULE_FIX).map(([code, fix]) => ({
        code,
        severity: RULE_SEVERITY[code] ?? 'error',
        fix,
    }));

/** The fix line for a requirements/ADR code, when one is known. */
export function requirementFix(code: string): string | undefined {
    return RULE_FIX[code];
}

export function isRequirementType(value: unknown): value is RequirementType {
    return typeof value === 'string' && (REQUIREMENT_TYPES as readonly string[]).includes(value);
}

export function isRequirementPriority(value: unknown): value is RequirementPriority {
    return typeof value === 'string' && (REQUIREMENT_PRIORITIES as readonly string[]).includes(value);
}

export function isRequirementStatus(value: unknown): value is RequirementStatus {
    return typeof value === 'string' && (REQUIREMENT_STATUSES as readonly string[]).includes(value);
}

export function isDecisionStatus(value: unknown): value is DecisionStatus {
    return typeof value === 'string' && (DECISION_STATUSES as readonly string[]).includes(value);
}

function rawText(value: unknown, cap: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const text = value.trim();
    return text.length > 0 ? text.slice(0, cap) : undefined;
}

function rawId(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const id = value.trim();
    return id.length > 0 && id.length <= REQUIREMENT_ID_MAX && !/\s/.test(id) ? id : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parse `requirements:` leniently: a malformed entry is dropped (the checker reports it
 * from the raw YAML), duplicates keep the first definition, and every surviving entry is
 * copied field by field so unknown keys never leak into the merged document.
 */
export function parseRequirements(raw: unknown): Requirement[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: Requirement[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (!isRecord(item)) {
            continue;
        }
        const id = rawId(item.id);
        if (!id || seen.has(id)) {
            continue;
        }
        seen.add(id);
        const requirement: Requirement = { id, text: rawText(item.text, REQUIREMENT_TEXT_MAX) ?? '' };
        if (isRequirementType(item.type)) {
            requirement.type = item.type;
        }
        if (isRequirementPriority(item.priority)) {
            requirement.priority = item.priority;
        }
        const acceptance = rawText(item.acceptance, REQUIREMENT_TEXT_MAX);
        if (acceptance) {
            requirement.acceptance = acceptance;
        }
        if (isRequirementStatus(item.status)) {
            requirement.status = item.status;
        }
        out.push(requirement);
    }
    return out;
}

/** Parse `decisions:` with the same leniency as {@link parseRequirements}. */
export function parseDecisions(raw: unknown): Decision[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: Decision[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (!isRecord(item)) {
            continue;
        }
        const id = rawId(item.id);
        if (!id || seen.has(id)) {
            continue;
        }
        seen.add(id);
        const decision: Decision = { id };
        const title = rawText(item.title, 80);
        if (title) {
            decision.title = title;
        }
        for (const key of ['context', 'decision', 'alternatives', 'consequences'] as const) {
            const text = rawText(item[key], DECISION_TEXT_MAX);
            if (text) {
                decision[key] = text;
            }
        }
        if (isDecisionStatus(item.status)) {
            decision.status = item.status;
        }
        out.push(decision);
    }
    return out;
}

function describeValue(value: unknown): string {
    if (value === undefined || value === null) {
        return '缺失';
    }
    if (typeof value === 'string') {
        return `「${value.length > 40 ? `${value.slice(0, 40)}…` : value}」`;
    }
    if (Array.isArray(value)) {
        return '数组';
    }
    return typeof value;
}

function issue(
    code: string,
    detail: string,
    where: string | undefined,
    related?: string[],
): ModelIssue {
    return {
        code,
        severity: RULE_SEVERITY[code] ?? 'error',
        detail,
        ...(where ? { where } : {}),
        ...(RULE_FIX[code] ? { fix: RULE_FIX[code] } : {}),
        ...(related && related.length > 0 ? { related } : {}),
    };
}

/** Structural rules for the raw `requirements:` value (`REQ-SHAPE` / `REQ-DUP`). */
export function requirementShapeIssues(raw: unknown): ModelIssue[] {
    const issues: ModelIssue[] = [];
    if (raw === undefined) {
        return issues;
    }
    if (!Array.isArray(raw)) {
        issues.push(issue('REQ-SHAPE', `顶层 requirements 必须是数组（收到 ${describeValue(raw)}）`, 'requirements'));
        return issues;
    }
    const seen = new Set<string>();
    raw.forEach((item, index) => {
        const where = `requirements[${index}]`;
        if (!isRecord(item)) {
            issues.push(issue('REQ-SHAPE', `${where} 必须是对象（收到的不是键值表）`, where));
            return;
        }
        const id = rawId(item.id);
        if (!id) {
            issues.push(issue('REQ-SHAPE', `${where} 缺少可用的 id（例：REQ-001；不能含空格、不超过 ${REQUIREMENT_ID_MAX} 字符）`, where));
        } else if (seen.has(id)) {
            issues.push(issue('REQ-DUP', `requirement id「${id}」重复（同一 id 只能定义一次，${where}）`, id, [id]));
        } else {
            seen.add(id);
        }
        const label = id ? `${id}（${where}）` : where;
        if (!rawText(item.text, REQUIREMENT_TEXT_MAX)) {
            issues.push(issue('REQ-SHAPE', `${label} 缺少 text（一句话说清必须满足什么）`, id ?? where));
        }
        if (!isRequirementType(item.type)) {
            issues.push(issue(
                'REQ-SHAPE',
                `${label} 的 type=${describeValue(item.type)} 不在 ${REQUIREMENT_TYPES.join(' / ')} 之内`,
                id ?? where,
            ));
        }
        if (!isRequirementPriority(item.priority)) {
            issues.push(issue(
                'REQ-SHAPE',
                `${label} 的 priority=${describeValue(item.priority)} 不在 ${REQUIREMENT_PRIORITIES.join(' / ')} 之内`,
                id ?? where,
            ));
        }
        if (item.acceptance !== undefined && rawText(item.acceptance, REQUIREMENT_TEXT_MAX) === undefined) {
            issues.push(issue('REQ-SHAPE', `${label} 的 acceptance 必须是非空字符串`, id ?? where));
        }
        if (item.status !== undefined && !isRequirementStatus(item.status)) {
            issues.push(issue(
                'REQ-SHAPE',
                `${label} 的 status=${describeValue(item.status)} 不在 ${REQUIREMENT_STATUSES.join(' / ')} 之内`,
                id ?? where,
            ));
        }
    });
    return issues;
}

/** Structural rules for the raw `decisions:` value (`ADR-SHAPE` / `ADR-DUP`). */
export function decisionShapeIssues(raw: unknown): ModelIssue[] {
    const issues: ModelIssue[] = [];
    if (raw === undefined) {
        return issues;
    }
    if (!Array.isArray(raw)) {
        issues.push(issue('ADR-SHAPE', `顶层 decisions 必须是数组（收到 ${describeValue(raw)}）`, 'decisions'));
        return issues;
    }
    const seen = new Set<string>();
    raw.forEach((item, index) => {
        const where = `decisions[${index}]`;
        if (!isRecord(item)) {
            issues.push(issue('ADR-SHAPE', `${where} 必须是对象（收到的不是键值表）`, where));
            return;
        }
        const id = rawId(item.id);
        if (!id) {
            issues.push(issue('ADR-SHAPE', `${where} 缺少可用的 id（例：ADR-001；不能含空格、不超过 ${REQUIREMENT_ID_MAX} 字符）`, where));
        } else if (seen.has(id)) {
            issues.push(issue('ADR-DUP', `decision id「${id}」重复（同一 id 只能定义一次，${where}）`, id, [id]));
        } else {
            seen.add(id);
        }
        const label = id ? `${id}（${where}）` : where;
        for (const key of ['title', 'context', 'decision'] as const) {
            if (!rawText(item[key], key === 'title' ? 80 : DECISION_TEXT_MAX)) {
                issues.push(issue('ADR-SHAPE', `${label} 缺少 ${key}（决策记录必须有${key === 'title' ? '标题' : key === 'context' ? '背景' : '决定'}）`, id ?? where));
            }
        }
        for (const key of ['alternatives', 'consequences'] as const) {
            if (item[key] !== undefined && rawText(item[key], DECISION_TEXT_MAX) === undefined) {
                issues.push(issue('ADR-SHAPE', `${label} 的 ${key} 必须是非空字符串`, id ?? where));
            }
        }
        if (!isDecisionStatus(item.status)) {
            issues.push(issue(
                'ADR-SHAPE',
                `${label} 的 status=${describeValue(item.status)} 不在 ${DECISION_STATUSES.join(' / ')} 之内`,
                id ?? where,
            ));
        }
    });
    return issues;
}

/** The part of a group the traceability rules read (keeps this module import-free). */
export interface RequirementGroupRef {
    id: string;
    /** 2 = L2 module: the only level a requirement can be satisfied by. */
    level: number;
    satisfies?: string[];
}

/** The part of the canvas document traceability reads. */
export interface RequirementTraceDoc {
    requirements?: Requirement[];
    groups: RequirementGroupRef[];
}

export interface RequirementCoverageRow {
    requirement: Requirement;
    /** L2 module ids that claim it, in declaration order. */
    modules: string[];
}

export interface RequirementCoverage {
    /** One row per requirement, `modules` empty when nothing claims it. */
    rows: RequirementCoverageRow[];
    /** `satisfies` references that name no requirement (typo / deleted requirement). */
    unknown: Array<{ group: string; requirement: string }>;
    /** L2 modules with no `satisfies` while the map tracks requirements. */
    modulesWithoutDriver: string[];
}

/** Cross-file requirements -> module traceability (no issues, just the facts). */
export function requirementCoverage(doc: RequirementTraceDoc): RequirementCoverage {
    const requirements = doc.requirements ?? [];
    const known = new Set(requirements.map((requirement) => requirement.id));
    const modules = doc.groups.filter((group) => group.level === 2);
    const claimed = new Map<string, string[]>();
    const unknown: Array<{ group: string; requirement: string }> = [];
    for (const group of doc.groups) {
        for (const requirement of group.satisfies ?? []) {
            if (!known.has(requirement)) {
                unknown.push({ group: group.id, requirement });
                continue;
            }
            if (group.level !== 2) {
                continue;
            }
            const list = claimed.get(requirement) ?? [];
            if (!list.includes(group.id)) {
                list.push(group.id);
            }
            claimed.set(requirement, list);
        }
    }
    return {
        rows: requirements.map((requirement) => ({ requirement, modules: claimed.get(requirement.id) ?? [] })),
        unknown,
        modulesWithoutDriver: modules.filter((group) => (group.satisfies ?? []).length === 0).map((group) => group.id),
    };
}

/**
 * Semantic requirements rules: `REQ-UNKNOWN` / `REQ-NO-ACCEPTANCE` / `REQ-UNMAPPED`
 * (warn) and `MODULE-NO-DRIVER` (warn). Shape rules stay in
 * {@link requirementShapeIssues} so the receipt names the YAML entry, not just the id.
 */
export function requirementTraceIssues(doc: RequirementTraceDoc): ModelIssue[] {
    const issues: ModelIssue[] = [];
    // `satisfies` on an L1 block is silently ignored by coverage, so it must be an error:
    // otherwise the author thinks the requirement is mapped when nothing claims it.
    for (const group of doc.groups) {
        if (group.level !== 2 && (group.satisfies ?? []).length > 0) {
            issues.push(issue(
                'REQ-NOT-L2',
                `group:${group.id} 是 L${group.level}，satisfies 只能写在 L2 模块上`,
                `group:${group.id}`,
                group.satisfies ?? [],
            ));
        }
    }
    const requirements = doc.requirements ?? [];
    if (requirements.length === 0) {
        // `satisfies` pointing at nothing is still an error even with no requirements list:
        // the module claims traceability the map cannot back up.
        const coverage = requirementCoverage(doc);
        for (const entry of coverage.unknown) {
            issues.push(issue(
                'REQ-UNKNOWN',
                `group:${entry.group} 的 satisfies 引用了不存在的需求「${entry.requirement}」`,
                `group:${entry.group}`,
                [entry.requirement],
            ));
        }
        return issues;
    }
    const coverage = requirementCoverage(doc);
    for (const entry of coverage.unknown) {
        issues.push(issue(
            'REQ-UNKNOWN',
            `group:${entry.group} 的 satisfies 引用了不存在的需求「${entry.requirement}」（requirements 里没有这个 id）`,
            `group:${entry.group}`,
            [entry.requirement],
        ));
    }
    for (const row of coverage.rows) {
        const requirement = row.requirement;
        if (!requirement.acceptance) {
            issues.push(issue(
                'REQ-NO-ACCEPTANCE',
                `${requirement.id} 缺少 acceptance（没有验收标准的"需求"无法判定做完）`,
                requirement.id,
            ));
        }
        if (row.modules.length === 0) {
            issues.push(issue(
                'REQ-UNMAPPED',
                `${requirement.id} 没有被任何 L2 模块 satisfies（需求没落到模块上）`,
                requirement.id,
            ));
        }
    }
    for (const moduleId of coverage.modulesWithoutDriver) {
        issues.push(issue(
            'MODULE-NO-DRIVER',
            `group:${moduleId} 没有 satisfies（模块没有需求依据；设计态建议每个模块至少对应一条）`,
            `group:${moduleId}`,
        ));
    }
    return issues;
}
