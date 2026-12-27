// Design-mode rules (`mode: design` in `.cfiwv/groups.yaml`).
//
// The point of a design map is that it exists before the code: duties, interfaces,
// non-goals and contracts must be written down, and there must be no file:line evidence
// pretending the code is already there. These rules are shared by `cfiwv map doctor`
// and `scripts/canvas-check.cjs` so both tools say the same thing.
import { groupRefId, isGroupRef, symbolsOf, type CanvasDoc, type GroupBox } from './groups';

export type DesignSeverity = 'error' | 'warn';

export interface DesignIssue {
    code: string;
    severity: DesignSeverity;
    detail: string;
    /** Stable locator for `map check --json` (`group:<id>`); optional for old rules. */
    where?: string;
}

/** True when the map says it was drawn before the code. */
export function isDesignMode(doc: Pick<CanvasDoc, 'mode'>): boolean {
    return doc.mode === 'design';
}

function labelOf(group: GroupBox): string {
    return `${group.title}（${group.id}）`;
}

/** A module with more distinct neighbours than this is a review finding, not a hard cap. */
export const DESIGN_FAN_LIMIT = 8;
/** Never flood a receipt with every rotation of the same cycle. */
export const DESIGN_CYCLE_MAX = 10;

/** The L2 dependency graph as authored (an L1 endpoint rolls up to its module). */
interface ModuleGraph {
    modules: GroupBox[];
    outgoing: Map<string, Set<string>>;
    incoming: Map<string, Set<string>>;
    /** Modules any edge points at or from, even when the other end is unknown. */
    touched: Set<string>;
}

/** The L2 module a group belongs to (itself when it is one), walking up the tree. */
function moduleOfGroup(groups: GroupBox[], groupId: string): string | undefined {
    let current = groups.find((group) => group.id === groupId);
    for (let depth = 0; depth < 8 && current; depth += 1) {
        if (current.level === 2) {
            return current.id;
        }
        const childId = current.id;
        current = groups.find((group) =>
            group.members.some((member) => isGroupRef(member) && groupRefId(member) === childId));
    }
    return undefined;
}

/** The L2 module an edge endpoint belongs to: `group:<id>` or a symbol's owning group. */
function moduleOfEndpoint(groups: GroupBox[], ref: string): string | undefined {
    if (isGroupRef(ref)) {
        return moduleOfGroup(groups, groupRefId(ref));
    }
    const holder = groups.find((group) => group.members.includes(ref));
    return holder ? moduleOfGroup(groups, holder.id) : undefined;
}

function buildModuleGraph(doc: CanvasDoc): ModuleGraph {
    const modules = doc.groups.filter((group) => group.level === 2);
    const moduleIds = new Set(modules.map((module) => module.id));
    const outgoing = new Map<string, Set<string>>();
    const incoming = new Map<string, Set<string>>();
    const touched = new Set<string>();
    for (const module of modules) {
        outgoing.set(module.id, new Set());
        incoming.set(module.id, new Set());
    }
    for (const edge of doc.edges) {
        const from = moduleOfEndpoint(doc.groups, edge.from);
        const to = moduleOfEndpoint(doc.groups, edge.to);
        if (from && moduleIds.has(from)) {
            touched.add(from);
        }
        if (to && moduleIds.has(to)) {
            touched.add(to);
        }
        if (!from || !to || from === to || !moduleIds.has(from) || !moduleIds.has(to)) {
            continue;
        }
        outgoing.get(from)!.add(to);
        incoming.get(to)!.add(from);
    }
    return { modules, outgoing, incoming, touched };
}

/** Rotation-invariant key, so `a>b>a` and `b>a>b` are the same cycle. */
function cycleKey(cycle: string[]): string {
    let best = cycle;
    for (let index = 1; index < cycle.length; index += 1) {
        const rotated = [...cycle.slice(index), ...cycle.slice(0, index)];
        if (rotated.join('>') < best.join('>')) {
            best = rotated;
        }
    }
    return best.join('>');
}

/** Every elementary cycle reachable from the graph roots (deduped by rotation). */
function findDependencyCycles(graph: ModuleGraph): string[][] {
    const state = new Map<string, number>(); // 0 = unvisited, 1 = on stack, 2 = done
    const stack: string[] = [];
    const cycles: string[][] = [];
    const seen = new Set<string>();
    const visit = (id: string): void => {
        state.set(id, 1);
        stack.push(id);
        for (const next of [...(graph.outgoing.get(id) ?? [])].sort()) {
            const mark = state.get(next) ?? 0;
            if (mark === 1) {
                const cycle = stack.slice(stack.indexOf(next));
                const key = cycleKey(cycle);
                if (!seen.has(key)) {
                    seen.add(key);
                    cycles.push(cycle);
                }
            } else if (mark === 0) {
                visit(next);
            }
        }
        stack.pop();
        state.set(id, 2);
    };
    for (const id of [...graph.outgoing.keys()].sort()) {
        if ((state.get(id) ?? 0) === 0) {
            visit(id);
        }
    }
    return cycles;
}

function moduleQualityIssues(doc: CanvasDoc): DesignIssue[] {
    const issues: DesignIssue[] = [];
    const graph = buildModuleGraph(doc);
    const cycles = findDependencyCycles(graph);
    for (const cycle of cycles.slice(0, DESIGN_CYCLE_MAX)) {
        const path = [...cycle, cycle[0]].join(' → ');
        issues.push({
            code: 'DESIGN-CYCLE',
            severity: 'warn',
            where: `group:${cycle[0]}`,
            detail: `模块依赖成环：${path}（断一条边，或在 rationale 里说明为何允许循环）`,
        });
    }
    if (cycles.length > DESIGN_CYCLE_MAX) {
        issues.push({
            code: 'DESIGN-CYCLE',
            severity: 'warn',
            detail: `还有 ${cycles.length - DESIGN_CYCLE_MAX} 个未列出的模块依赖环（共 ${cycles.length} 个；先断最大的那个）`,
        });
    }
    const sorted = [...graph.modules].sort((a, b) => a.id.localeCompare(b.id));
    for (const module of sorted) {
        const fanOut = graph.outgoing.get(module.id)?.size ?? 0;
        const fanIn = graph.incoming.get(module.id)?.size ?? 0;
        if (fanIn + fanOut === 0 && !graph.touched.has(module.id)) {
            issues.push({
                code: 'DESIGN-ORPHAN',
                severity: 'warn',
                where: `group:${module.id}`,
                detail: `模块 ${labelOf(module)} 没有任何依赖边（孤岛：写清它和谁交互，或确认它确实独立）`,
            });
        }
        if (fanIn > DESIGN_FAN_LIMIT) {
            issues.push({
                code: 'DESIGN-FAN',
                severity: 'warn',
                where: `group:${module.id}`,
                detail: `模块 ${labelOf(module)} 扇入 ${fanIn}（> ${DESIGN_FAN_LIMIT}）：太多模块依赖它，考虑门面或拆分`,
            });
        }
        if (fanOut > DESIGN_FAN_LIMIT) {
            issues.push({
                code: 'DESIGN-FAN',
                severity: 'warn',
                where: `group:${module.id}`,
                detail: `模块 ${labelOf(module)} 扇出 ${fanOut}（> ${DESIGN_FAN_LIMIT}）：它依赖太多模块，考虑拆职责`,
            });
        }
    }
    return issues;
}

/**
 * Check a design-mode map. Returns [] for evidence maps (the default) and for documents
 * that were never marked as design.
 */
export function designIssues(doc: CanvasDoc): DesignIssue[] {
    const issues: DesignIssue[] = [];
    if (!isDesignMode(doc)) {
        return issues;
    }
    for (const group of doc.groups) {
        if (group.level === 2) {
            if (!group.description) {
                issues.push({
                    code: 'DESIGN-NO-DUTY',
                    severity: 'warn',
                    detail: `模块 ${labelOf(group)} 没写职责（description）`,
                });
            }
            if (!group.interfaces) {
                issues.push({
                    code: 'DESIGN-NO-INTERFACE',
                    severity: 'warn',
                    detail: `模块 ${labelOf(group)} 没写对外接口（interfaces）`,
                });
            }
            if (!group.nonGoals) {
                issues.push({
                    code: 'DESIGN-NO-NONGOAL',
                    severity: 'warn',
                    detail: `模块 ${labelOf(group)} 没写不做的事（nonGoals）`,
                });
            }
        }
        if (group.level === 1 && !group.contract) {
            issues.push({
                code: 'DESIGN-NO-CONTRACT',
                severity: 'warn',
                detail: `构件 ${labelOf(group)} 没写契约（contract）`,
            });
        }
    }
    for (const edge of doc.edges) {
        if (isGroupRef(edge.from) && isGroupRef(edge.to) && !edge.rationale) {
            issues.push({
                code: 'DESIGN-NO-RATIONALE',
                severity: 'warn',
                detail: `边 ${edge.from} -> ${edge.to} 没写理由（rationale）`,
            });
        }
    }
    // Architecture quality heuristics: a design map is a proposal, so cycles, islands and
    // overloaded modules are review findings worth naming before the code exists. All
    // three are warnings on purpose: a cycle can be a deliberate transitional state, and
    // the author must be able to explain it rather than be blocked by the checker.
    issues.push(...moduleQualityIssues(doc));
    // Explicitly implemented components can coexist with planned siblings.
    const implemented = new Set(doc.groups
        .filter(g => g.status === 'impl' || g.status === 'verified')
        .flatMap(g => symbolsOf(doc.groups, g.id)));
    for (const sym of doc.nodes) {
        if (implemented.has(sym)) continue;
        const annotation = doc.symbols[sym];
        if (annotation && (annotation.file || annotation.line)) {
            issues.push({
                code: 'DESIGN-HAS-EVIDENCE',
                severity: 'error',
                detail: `设计态节点 ${sym} 带着文件/行号证据（${annotation.file ?? ''}${
                    annotation.line ? `:${annotation.line}` : ''
                }）——设计态先不落证据，实现后再补`,
            });
        }
    }
    return issues;
}

/** Rule table (code -> severity + one-line fix), for CLI text and docs. */
export const DESIGN_RULES: Array<{ code: string; severity: DesignSeverity; fix: string }> = [
    { code: 'DESIGN-NO-DUTY', severity: 'warn', fix: '给每个 L2 写一句动词开头的职责（description）' },
    { code: 'DESIGN-NO-INTERFACE', severity: 'warn', fix: '写清别人只能通过什么使用这个模块（interfaces）' },
    { code: 'DESIGN-NO-NONGOAL', severity: 'warn', fix: '明确排除什么，防止边界漂移（nonGoals）' },
    { code: 'DESIGN-NO-CONTRACT', severity: 'warn', fix: '给每个 L1 写输入/输出/失败行为（contract）' },
    { code: 'DESIGN-NO-RATIONALE', severity: 'warn', fix: '给模块/构件之间的边写一句理由（rationale）' },
    { code: 'DESIGN-CYCLE', severity: 'warn', fix: '断掉环上一条边，或在 rationale 里说明为何允许循环' },
    { code: 'DESIGN-ORPHAN', severity: 'warn', fix: '写清孤岛模块和谁交互（加一条边），或从设计里删掉它' },
    { code: 'DESIGN-FAN', severity: 'warn', fix: '用门面（facade）收窄扇入/扇出，或按职责拆模块' },
    {
        code: 'DESIGN-HAS-EVIDENCE',
        severity: 'error',
        fix: '设计态不要写 file:line；实现后由 cfiwv-architecture 补 L0 证据',
    },
];
