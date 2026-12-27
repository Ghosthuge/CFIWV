// src/core/bandsSuggest.ts
//
// The L2 band suggestion used to live in `scripts/canvas-bands-suggest.cjs`, and
// `.vscodeignore` drops `scripts/**` from the VSIX: a skill telling an agent to run that
// file breaks for everyone who installed the plugin instead of cloning the checkout. The
// CLI is bundled and needs no runtime node_modules, so the logic belongs here and is
// exposed as a command.
//
// What it derives is only the *rank* (longest path over the aggregated L2 dependency DAG,
// cycles folded into SCCs). Band names, band count and which modules belong together are
// project semantics and stay human decisions — the output is a candidate, never an edit,
// and it never writes `.cfiwv/groups.yaml`.
//
// Pure node (fs/path + ./groups), no `vscode`: the CLI and the tests call it directly.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { groupRefId, groupsPath, isGroupRef, loadMapDoc } from './groups';
import type { CanvasDoc, GroupBox } from './groups';

export interface BandsSuggestOptions {
    /** Force N bands; default is one band per rank, merged down to 6 when there are more. */
    bands?: number;
    /** Name the assembly root explicitly (its outgoing edges never rank). Repeatable on the
     *  CLI: `--assembly-root` may be given more than once, so an array is accepted too. */
    assemblyRoot?: string | string[];
    /** Turn assembly-root detection off: every outgoing edge participates in ranking. */
    noAssemblyRoot?: boolean;
    /** Save the draft as an independent YAML file (never a map). */
    writeSuggestion?: string;
}

export interface BandsSuggestWarning {
    code: string;
    detail: string;
}

export interface BandsSuggestModule {
    id: string;
    title: string;
    rank: number;
    inEdges: number;
    outEdges: number;
    pairsIn: number;
    pairsOut: number;
    selfEdges: number;
}

export interface BandsSuggestBand {
    /** Placeholder id (`band-1`…): rename it to a project word before using the draft. */
    id: string;
    title: string;
    order: number;
    rank: number;
    rankEnd: number;
    moduleCount: number;
    internalEdges: number;
    outgoingEdges: number;
    incomingEdges: number;
    modules: BandsSuggestModule[];
}

export interface BandsSuggestAssemblyRoot {
    id: string;
    title: string;
    forced: boolean;
    ignored: boolean;
    score: number | null;
    targetModules: number | null;
    sourceSymbols: number | null;
    inEdges: number;
    outEdges: number;
    ignoredEdges: number;
}

export interface BandsSuggestScc {
    modules: string[];
    edges: number;
    /** True when the cycle only exists because the assembly-root edges were kept. */
    trimmedApart: boolean;
}

export interface BandsSuggestMapSummary {
    files: number;
    fragments: string[];
    modules: number;
    l0Edges: number;
    l2Edges: number;
    l2Pairs: number;
    selfEdges: number;
    unresolvedEdges: number;
}

export interface BandsSuggestReport {
    schema: 'cfiwv-bands-suggest/1';
    root: string;
    map: BandsSuggestMapSummary;
    existingBands: { kind: 'bands' | 'layer'; ids: string[] } | null;
    assemblyRoots: BandsSuggestAssemblyRoot[];
    assemblyRoot: BandsSuggestAssemblyRoot | null;
    ignoredAssemblyRootEdges: number;
    bands: BandsSuggestBand[];
    /** module id → suggested band id (the `band:` draft). */
    assignments: Record<string, string>;
    sccs: BandsSuggestScc[];
    notes: string[];
    warnings: BandsSuggestWarning[];
    /** Present only when `writeSuggestion` was asked for and the write happened. */
    suggestionFile?: string;
}

const BAND_ORDER_STEP = 10;
// Default banding contract (frozen; documented in HELP, SKILL and references/00,01,07):
// ≤ 6 rank levels → one band per rank; > 6 → merge the weakest boundaries down to 6
// (the 2–6 band guardrail from `01-视图与profile.md`).
const AUTO_MAX_BANDS = 6;
// Two assembly-root candidates whose scores are this close are indistinguishable:
// never drop edges on a guess (WARN AMBIGUOUS-ASSEMBLY-ROOT instead).
const AMBIGUOUS_ROOT_MIN_MARGIN = 1;
const AMBIGUOUS_ROOT_MARGIN_RATIO = 0.2;

/** Expected refusals carry a reason that is safe to show; nothing else may leak a path. */
class BandsSuggestFailure extends Error {}

function fail(reason: string): never {
    throw new BandsSuggestFailure(reason);
}

interface AggregatedEdge {
    from: string;
    to: string;
    count: number;
}

interface Ownership {
    moduleOfSymbol: Map<string, string>;
    moduleOfGroup: Map<string, string>;
    ownedSymbols: Set<string>;
}

interface Degrees {
    out: Map<string, number>;
    into: Map<string, number>;
    pairsOut: Map<string, number>;
    pairsIn: Map<string, number>;
}

interface RootCandidate {
    id: string;
    ignored: boolean;
    forced: boolean;
    score: number | null;
    outWeight: number;
    inWeight: number;
    targetModules: number | null;
    sources: number | null;
}

interface Unit {
    modules: string[];
    rank: number;
}

interface DraftBand {
    units: Unit[];
    modules: string[];
    rank: number;
}

// --- graph construction -----------------------------------------------------

/** Membership of every L2 module: its subtree symbols and every descendant L1 group. */
function collectModuleMembers(doc: CanvasDoc, modules: GroupBox[], warnings: BandsSuggestWarning[]): Ownership {
    const moduleOfSymbol = new Map<string, string>();
    const moduleOfGroup = new Map<string, string>();
    const groupById = new Map(doc.groups.map((group) => [group.id, group]));
    let overlap = 0;
    const claim = (map: Map<string, string>, key: string, moduleId: string): void => {
        if (!map.has(key)) {
            map.set(key, moduleId);
        } else if (map.get(key) !== moduleId) {
            overlap += 1;
        }
    };
    for (const module of modules) {
        moduleOfGroup.set(module.id, module.id);
        const seen = new Set<string>();
        const walk = (member: string): void => {
            if (!isGroupRef(member)) {
                claim(moduleOfSymbol, member, module.id);
                return;
            }
            const id = groupRefId(member);
            if (id === module.id || seen.has(id)) {
                return;
            }
            const group = groupById.get(id);
            if (!group) {
                return; // a dangling member is a canvas-check error; stay tolerant here
            }
            if (group.level === 2) {
                // Nested modules are not a supported shape; keep the outer module as owner.
                claim(moduleOfGroup, id, module.id);
                return;
            }
            seen.add(id);
            claim(moduleOfGroup, id, module.id);
            for (const child of group.members || []) {
                walk(child);
            }
        };
        for (const member of module.members || []) {
            walk(member);
        }
    }
    if (overlap > 0) {
        warnings.push({ code: 'OVERLAP-OWNERSHIP', detail: `${overlap} 个符号/构件同时属于多个 L2 模块；聚合时取声明顺序里的第一个` });
    }
    return { moduleOfSymbol, moduleOfGroup, ownedSymbols: new Set(moduleOfSymbol.keys()) };
}

/** Resolve one edge endpoint (`group:<id>` or a symbol) to its owning L2 module. */
function ownerOf(endpoint: string, ownership: Ownership): string | undefined {
    if (isGroupRef(endpoint)) {
        return ownership.moduleOfGroup.get(groupRefId(endpoint));
    }
    return ownership.moduleOfSymbol.get(endpoint);
}

/** Aggregate L0/L1 edges to weighted module → module edges; self-loops stay out. */
function aggregateL2Edges(
    doc: CanvasDoc,
    ownership: Ownership,
    warnings: BandsSuggestWarning[],
): { edges: AggregatedEdge[]; selfEdges: number; selfPerModule: Map<string, number>; unresolvedEdges: number } {
    const aggregates = new Map<string, AggregatedEdge>();
    let selfEdges = 0;
    let unresolvedEdges = 0;
    const unresolvedSamples: string[] = [];
    const selfPerModule = new Map<string, number>();
    for (const edge of doc.edges) {
        const from = ownerOf(edge.from, ownership);
        const to = ownerOf(edge.to, ownership);
        if (!from || !to) {
            unresolvedEdges += 1;
            if (unresolvedSamples.length < 3) {
                unresolvedSamples.push(`${edge.from} -> ${edge.to}`);
            }
            continue;
        }
        if (from === to) {
            selfEdges += 1;
            selfPerModule.set(from, (selfPerModule.get(from) || 0) + 1);
            continue;
        }
        const key = `${from}\u0000${to}`;
        const existing = aggregates.get(key);
        if (existing) {
            existing.count += 1;
        } else {
            aggregates.set(key, { from, to, count: 1 });
        }
    }
    if (unresolvedEdges > 0) {
        warnings.push({
            code: 'UNRESOLVED-EDGE',
            detail: `${unresolvedEdges} 条边的端点不属于任何 L2 模块（如 ${unresolvedSamples.join('；')}），未参与聚合`,
        });
    }
    const unmappedNodes = doc.nodes.filter((node) => !ownership.ownedSymbols.has(node));
    if (unmappedNodes.length > 0) {
        warnings.push({
            code: 'UNMAPPED-NODE',
            detail: `${unmappedNodes.length} 个 L0 节点不属于任何 L2 模块（如 ${unmappedNodes.slice(0, 3).join('；')}），相关边未参与聚合`,
        });
    }
    return { edges: [...aggregates.values()], selfEdges, selfPerModule, unresolvedEdges };
}

/** Weighted module in/out degrees of the aggregated graph (self-loops excluded). */
function moduleDegrees(modules: GroupBox[], aggregated: AggregatedEdge[]): Degrees {
    const out = new Map(modules.map((module) => [module.id, 0]));
    const into = new Map(modules.map((module) => [module.id, 0]));
    const pairsOut = new Map(modules.map((module) => [module.id, 0]));
    const pairsIn = new Map(modules.map((module) => [module.id, 0]));
    for (const edge of aggregated) {
        out.set(edge.from, (out.get(edge.from) || 0) + edge.count);
        into.set(edge.to, (into.get(edge.to) || 0) + edge.count);
        pairsOut.set(edge.from, (pairsOut.get(edge.from) || 0) + 1);
        pairsIn.set(edge.to, (pairsIn.get(edge.to) || 0) + 1);
    }
    return { out, into, pairsOut, pairsIn };
}

/**
 * Assembly/composition root: a module that owns a *source symbol* (no incoming L0 edge,
 * at least one outgoing), writes to at least two distinct modules and has the largest
 * positive (out − in) module degree.
 *
 * `ignored` means its outgoing edges are dropped for ranking. Automatic detection only
 * drops them when other modules depend on the root (in > 0): that is the base → access
 * wiring line that would otherwise lift an infrastructure module to the entry band. An
 * explicit root always drops its outgoing edges.
 *
 * The heuristic is deliberately loud: an automatic drop always emits WARN
 * ASSEMBLY-ROOT-IGNORED (a plain middle module owning uncalled exported symbols can look
 * identical), and two candidates with equal / close scores emit WARN
 * AMBIGUOUS-ASSEMBLY-ROOT with nothing dropped, instead of silently guessing.
 */
function detectAssemblyRoots(
    doc: CanvasDoc,
    modules: GroupBox[],
    degrees: Degrees,
    aggregated: AggregatedEdge[],
    warnings: BandsSuggestWarning[],
    explicitIds: string[] | null,
    ownership: Ownership,
): RootCandidate[] {
    const byId = new Map(modules.map((module) => [module.id, module]));
    if (explicitIds === null) {
        return []; // noAssemblyRoot: every outgoing edge participates in ranking
    }
    if (explicitIds.length > 0) {
        return [...new Set(explicitIds)].map((id) => {
            if (!byId.has(id)) {
                fail(`--assembly-root ${id} 不是 L2 模块（模块：${modules.map((module) => module.id).join(' / ')}）`);
            }
            return {
                id,
                ignored: true,
                forced: true,
                score: null,
                outWeight: degrees.out.get(id) || 0,
                inWeight: degrees.into.get(id) || 0,
                targetModules: null,
                sources: null,
            };
        });
    }
    // Source endpoints: no incoming edge but at least one outgoing one. Both plain symbol
    // endpoints and `group:<id>` endpoints are legal in the map, so both are considered
    // (the owning module is what matters for the root).
    const endpointOut = new Map<string, number>();
    const endpointIn = new Map<string, number>();
    for (const edge of doc.edges) {
        endpointOut.set(edge.from, (endpointOut.get(edge.from) || 0) + 1);
        endpointIn.set(edge.to, (endpointIn.get(edge.to) || 0) + 1);
    }
    const sourcesByModule = new Map<string, number>();
    for (const [endpoint, count] of endpointOut) {
        if ((endpointIn.get(endpoint) || 0) > 0) {
            continue;
        }
        const moduleId = ownerOf(endpoint, ownership);
        if (!moduleId) {
            continue;
        }
        sourcesByModule.set(moduleId, (sourcesByModule.get(moduleId) || 0) + count);
    }
    const targetsByModule = new Map<string, Set<string>>();
    for (const edge of aggregated) {
        if (!targetsByModule.has(edge.from)) {
            targetsByModule.set(edge.from, new Set());
        }
        targetsByModule.get(edge.from)!.add(edge.to);
    }
    const candidates: Array<{ id: string; score: number; outWeight: number; inWeight: number; targetModules: number; sources: number }> = [];
    for (const module of modules) {
        if (!sourcesByModule.has(module.id)) {
            continue;
        }
        const outWeight = degrees.out.get(module.id) || 0;
        const inWeight = degrees.into.get(module.id) || 0;
        const targetModules = targetsByModule.get(module.id) || new Set<string>();
        // A module wiring into a single target is a plain call chain, not a root. This is
        // the guard against "ordinary middle module with uncalled exports".
        if (outWeight < 2 || outWeight <= inWeight || targetModules.size < 2) {
            continue;
        }
        candidates.push({
            id: module.id,
            score: outWeight - inWeight,
            outWeight,
            inWeight,
            targetModules: targetModules.size,
            sources: sourcesByModule.get(module.id) || 0,
        });
    }
    if (candidates.length === 0) {
        return [];
    }
    const moduleOrder = new Map(modules.map((module, index) => [module.id, index]));
    candidates.sort((a, b) => b.score - a.score || (moduleOrder.get(a.id) || 0) - (moduleOrder.get(b.id) || 0));
    const best = candidates[0];
    // Ties and near ties are not evidence: keep every edge instead of guessing.
    const margin = Math.max(AMBIGUOUS_ROOT_MIN_MARGIN, Math.ceil(best.score * AMBIGUOUS_ROOT_MARGIN_RATIO));
    const close = candidates.filter((candidate) => best.score - candidate.score <= margin);
    if (close.length > 1) {
        warnings.push({
            code: 'AMBIGUOUS-ASSEMBLY-ROOT',
            detail: `多个模块都像装配根（${close.map((candidate) => `${candidate.id} score ${candidate.score}`).join(' / ')}，分数接近），未自动忽略任何出边；`
                + '可用 --assembly-root <id> 指定真正的装配根，或 --no-assembly-root 关闭识别',
        });
        return [];
    }
    const ignored = (degrees.into.get(best.id) || 0) > 0;
    if (ignored) {
        const ignoredEdges = aggregated
            .filter((edge) => edge.from === best.id)
            .reduce((sum, edge) => sum + edge.count, 0);
        warnings.push({
            code: 'ASSEMBLY-ROOT-IGNORED',
            detail: `启发式把 ${best.id} 当装配根并忽略它的 ${ignoredEdges} 条出边参与 rank（依据：${best.sources} 个零入边源符号、出 ${best.outWeight} / 入 ${best.inWeight}、指向 ${best.targetModules} 个模块）；`
                + '普通中间模块含未调用导出符号时也会这样被误判：可用 --no-assembly-root 让全部出边参与 rank，或用 --assembly-root <id> 指定真正的装配根',
        });
    }
    return [{ ...best, ignored, forced: false }];
}

// --- SCC + rank -------------------------------------------------------------

/** Tarjan SCC over the given adjacency (deterministic by declaration order). */
function stronglyConnected(moduleIds: string[], edges: AggregatedEdge[]): string[][] {
    const adjacency = new Map<string, string[]>(moduleIds.map((id) => [id, []]));
    for (const edge of edges) {
        if (edge.from === edge.to) {
            continue;
        }
        if (!adjacency.has(edge.from) || !adjacency.has(edge.to)) {
            continue;
        }
        adjacency.get(edge.from)!.push(edge.to);
    }
    let counter = 0;
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const components: string[][] = [];
    const visit = (node: string): void => {
        index.set(node, counter);
        low.set(node, counter);
        counter += 1;
        stack.push(node);
        onStack.add(node);
        for (const next of adjacency.get(node) || []) {
            if (!index.has(next)) {
                visit(next);
                low.set(node, Math.min(low.get(node)!, low.get(next)!));
            } else if (onStack.has(next)) {
                low.set(node, Math.min(low.get(node)!, index.get(next)!));
            }
        }
        if (low.get(node) === index.get(node)) {
            const component: string[] = [];
            let member: string;
            do {
                member = stack.pop()!;
                onStack.delete(member);
                component.push(member);
            } while (member !== node);
            component.sort();
            components.push(component);
        }
    };
    for (const id of moduleIds) {
        if (!index.has(id)) {
            visit(id);
        }
    }
    return components;
}

/** Longest-path rank on the condensation DAG (all members of an SCC share a rank). */
function rankModules(moduleIds: string[], components: string[][], edges: AggregatedEdge[]): Map<string, number> {
    const componentOf = new Map<string, number>();
    components.forEach((component, index) => {
        for (const id of component) {
            componentOf.set(id, index);
        }
    });
    const successors = new Map<number, Set<number>>(components.map((_, index) => [index, new Set<number>()]));
    const incoming = new Map<number, Set<number>>(components.map((_, index) => [index, new Set<number>()]));
    for (const edge of edges) {
        const from = componentOf.get(edge.from);
        const to = componentOf.get(edge.to);
        if (from === undefined || to === undefined || from === to) {
            continue;
        }
        successors.get(from)!.add(to);
        incoming.get(to)!.add(from);
    }
    const rank = new Map<number, number>(components.map((_, index) => [index, 0]));
    const pending = components.map((_, index) => incoming.get(index)!.size);
    const queue: number[] = [];
    components.forEach((_, index) => {
        if (pending[index] === 0) {
            queue.push(index);
        }
    });
    const order: number[] = [];
    while (queue.length > 0) {
        const current = queue.shift()!;
        order.push(current);
        for (const next of successors.get(current)!) {
            rank.set(next, Math.max(rank.get(next) || 0, (rank.get(current) || 0) + 1));
            pending[next] -= 1;
            if (pending[next] === 0) {
                queue.push(next);
            }
        }
    }
    if (order.length !== components.length) {
        throw new Error('condensation 里仍有环（内部错误）');
    }
    const moduleRank = new Map<string, number>();
    for (const moduleId of moduleIds) {
        moduleRank.set(moduleId, rank.get(componentOf.get(moduleId)!) || 0);
    }
    return moduleRank;
}

// --- band assembly ----------------------------------------------------------

function buildUnits(modules: GroupBox[], components: string[][], moduleRank: Map<string, number>): Unit[] {
    const order = new Map(modules.map((module, index) => [module.id, index]));
    return components
        .map((component) => ({
            modules: [...component].sort((a, b) => (order.get(a) || 0) - (order.get(b) || 0)),
            rank: Math.min(...component.map((id) => moduleRank.get(id) || 0)),
        }))
        .sort((a, b) => a.rank - b.rank || (order.get(a.modules[0]) || 0) - (order.get(b.modules[0]) || 0));
}

/**
 * Choose `target` consecutive bands out of the current rank bands, keeping the strongest
 * rank boundaries as new band edges (equivalently: merging away the weakest boundaries,
 * where few dependencies cross). Among partitions with the same boundary score the one
 * with the most balanced band sizes wins, so a long chain does not grow one huge band
 * plus singletons.
 */
function partitionBands(bands: DraftBand[], target: number, aggregated: AggregatedEdge[], notes: string[]): DraftBand[] {
    const count = bands.length;
    const sizeOf = bands.map((band) => band.modules.length);
    const moduleSets = bands.map((band) => new Set(band.modules));
    // crossing[i] = aggregated edges that cross the boundary between band i and i+1.
    const crossing: number[] = [];
    const left = new Set<string>();
    for (let index = 0; index < count - 1; index += 1) {
        for (const module of moduleSets[index]) {
            left.add(module);
        }
        let weight = 0;
        for (const edge of aggregated) {
            if (left.has(edge.from) && !left.has(edge.to)) {
                weight += edge.count;
            }
        }
        crossing.push(weight);
    }
    const totalModules = sizeOf.reduce((sum, value) => sum + value, 0);
    const targetSize = totalModules / target;
    const LEX = 1e9; // crossing score dominates; balance only breaks ties
    // dp[groups][units] = { score, cuts } for the first `units` bands split into `groups`.
    const dp: Array<Array<{ score: number; cuts: number[] } | null>> = Array.from(
        { length: target + 1 },
        () => Array<{ score: number; cuts: number[] } | null>(count + 1).fill(null),
    );
    dp[0][0] = { score: 0, cuts: [] };
    for (let groups = 1; groups <= target; groups += 1) {
        for (let units = groups; units <= count; units += 1) {
            let best: { score: number; cuts: number[] } | null = null;
            for (let previous = groups - 1; previous < units; previous += 1) {
                const before = dp[groups - 1][previous];
                if (!before) {
                    continue;
                }
                const groupSize = sizeOf.slice(previous, units).reduce((sum, value) => sum + value, 0);
                const balance = (groupSize - targetSize) ** 2;
                // Cutting after `previous` keeps boundary crossing[previous - 1].
                const kept = previous === 0 ? 0 : crossing[previous - 1];
                const score = before.score + kept * LEX - balance;
                if (best === null || score > best.score) {
                    best = { score, cuts: [...before.cuts, previous] };
                }
            }
            dp[groups][units] = best;
        }
    }
    const result = dp[target][count];
    if (!result) {
        return bands.slice();
    }
    const cuts = result.cuts.filter((cut) => cut > 0 && cut < count);
    const merged: DraftBand[] = [];
    let from = 0;
    for (const cut of [...cuts, count]) {
        const slice = bands.slice(from, cut);
        const units = slice.flatMap((band) => band.units);
        const modules = slice.flatMap((band) => band.modules);
        merged.push({ units, modules, rank: Math.min(...units.map((unit) => unit.rank)) });
        notes.push(`合并 rank ${slice[0].rank}–${slice[slice.length - 1].rank}（${modules.length} 个模块）`);
        from = cut;
    }
    return merged;
}

/** Split the largest splittable band at an SCC boundary until `target` bands exist. */
function splitTo(bands: DraftBand[], target: number, notes: string[]): DraftBand[] {
    let current = bands.slice();
    while (current.length < target) {
        const candidates = current
            .map((band, index) => ({ band, index }))
            .filter(({ band }) => band.units.length > 1)
            .sort((a, b) => b.band.modules.length - a.band.modules.length || a.index - b.index);
        if (candidates.length === 0) {
            notes.push('--bands 要求过多：剩下的带都只有一个 SCC，SCC 内不能再拆，已按上限输出');
            break;
        }
        const { band, index } = candidates[0];
        // Split at the unit boundary that balances the two halves best; an SCC stays whole.
        let cut = 1;
        let bestDiff = Infinity;
        let leftCount = band.units[0].modules.length;
        const total = band.modules.length;
        for (let unit = 1; unit < band.units.length; unit += 1) {
            const diff = Math.abs(leftCount - (total - leftCount));
            if (diff < bestDiff) {
                bestDiff = diff;
                cut = unit;
            }
            leftCount += band.units[unit].modules.length;
        }
        const leftUnits = band.units.slice(0, cut);
        const rightUnits = band.units.slice(cut);
        notes.push(`按 --bands 拆分 rank ${band.rank} 的 SCC 边界（不拆 SCC）`);
        current = [
            ...current.slice(0, index),
            { units: leftUnits, modules: leftUnits.flatMap((unit) => unit.modules), rank: band.rank },
            { units: rightUnits, modules: rightUnits.flatMap((unit) => unit.modules), rank: rightUnits[0].rank },
            ...current.slice(index + 1),
        ];
    }
    return current;
}

function finalizeBands(
    bands: DraftBand[],
    modulesById: Map<string, GroupBox>,
    aggregated: AggregatedEdge[],
): Array<{
    id: string;
    title: string;
    order: number;
    rank: number;
    rankEnd: number;
    modules: GroupBox[];
    internalEdges: number;
    outgoingEdges: number;
    incomingEdges: number;
}> {
    return bands.map((band, index) => {
        const id = `band-${index + 1}`;
        const moduleSet = new Set(band.modules);
        let internalEdges = 0;
        let outgoingEdges = 0;
        let incomingEdges = 0;
        for (const edge of aggregated) {
            const fromIn = moduleSet.has(edge.from);
            const toIn = moduleSet.has(edge.to);
            if (fromIn && toIn) {
                internalEdges += edge.count;
            } else if (fromIn) {
                outgoingEdges += edge.count;
            } else if (toIn) {
                incomingEdges += edge.count;
            }
        }
        const ranks = [...new Set(band.units.map((unit) => unit.rank))].sort((a, b) => a - b);
        return {
            id,
            title: `层 ${index + 1}`,
            order: (index + 1) * BAND_ORDER_STEP,
            rank: ranks[0],
            rankEnd: ranks[ranks.length - 1],
            modules: band.modules.map((moduleId) => modulesById.get(moduleId) as GroupBox),
            internalEdges,
            outgoingEdges,
            incomingEdges,
        };
    });
}

// --- rendering --------------------------------------------------------------

/** A YAML string scalar: JSON's double-quoted form is valid YAML and always a string. */
function yamlScalar(value: string): string {
    return JSON.stringify(String(value));
}

/** Comment text must stay on one line: a newline in an id/title would inject raw YAML. */
function commentText(value: string): string {
    return String(value).replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function renderSuggestionYaml(report: BandsSuggestReport, notes: string[], options: { includeWarnings?: boolean } = {}): string {
    const lines: string[] = [];
    // Kept byte-identical with the script's draft so the two producers can be diffed.
    lines.push('# cfiwv bands suggestion（canvas-bands-suggest.cjs 生成，不是 groups.yaml）');
    lines.push('# 自动只用依赖 DAG 给出 rank / 边界；id、title、带数都要按项目语义人工改，');
    lines.push('# 与用户确认后再把接受的部分合并进 .cfiwv/groups.yaml。');
    if (report.map.fragments.length > 0) {
        lines.push('# 输入是合并后的图（含 includes）；不要单独改 fragment 的 band 来“修”建议。');
    }
    if (report.existingBands) {
        const existing = report.existingBands;
        const label = existing.kind === 'bands' ? 'bands' : 'legacy layer';
        lines.push(`# 当前图已有手写 ${label}: ${existing.ids.map(commentText).join(' / ')}；本草稿只是候选，冲突以人审为准。`);
    }
    lines.push('');
    lines.push('bands:');
    for (const band of report.bands) {
        lines.push(`  - id: ${yamlScalar(band.id)}`);
        lines.push(`    title: ${yamlScalar(band.title)}`);
        lines.push(`    order: ${band.order}`);
    }
    lines.push('');
    lines.push('# 建议的模块带：把 band: 行贴到 groups.yaml 对应 L2 模块上');
    lines.push('groups:');
    for (const band of report.bands) {
        for (const module of band.modules) {
            lines.push(`  - id: ${yamlScalar(module.id)}    # ${commentText(module.title)}`);
            lines.push(`    band: ${yamlScalar(band.id)}`);
        }
    }
    lines.push('');
    lines.push('# 建议依据：');
    for (const band of report.bands) {
        const rankText = band.rank === band.rankEnd ? `rank ${band.rank}` : `rank ${band.rank}–${band.rankEnd}`;
        lines.push(`#   ${band.id} · ${rankText} · ${band.moduleCount} 个模块 · 带内 ${band.internalEdges} 条边 · 出 ${band.outgoingEdges} / 入 ${band.incomingEdges}`);
    }
    if (notes.length > 0) {
        lines.push('#');
        for (const note of notes) {
            lines.push(`# 调整：${commentText(note)}`);
        }
    }
    for (const rootInfo of report.assemblyRoots) {
        lines.push(
            `# 装配根：${commentText(rootInfo.id)}（出 ${rootInfo.outEdges} / 入 ${rootInfo.inEdges}；`
            + `${rootInfo.ignored ? `已忽略它的 ${rootInfo.ignoredEdges} 条出边参与 rank` : '无入边，保留出边'}）`,
        );
    }
    if (options.includeWarnings !== false && report.warnings.length > 0) {
        lines.push('#');
        for (const warning of report.warnings) {
            lines.push(`# WARN ${warning.code} ${commentText(warning.detail)}`);
        }
    }
    return lines.join('\n') + '\n';
}

function renderText(report: BandsSuggestReport, notes: string[]): string {
    const map = report.map;
    const lines: string[] = [];
    lines.push(`cfiwv bands suggest — ${report.root}`);
    lines.push(
        `map: ${map.fragments.length > 0 ? `merged（main + ${map.fragments.length} fragment(s)）` : 'single file'}`
        + ` · L2 modules ${map.modules} · L0 edges ${map.l0Edges}`
        + ` → L2 edges ${map.l2Edges} (${map.l2Pairs} pairs) · self ${map.selfEdges} · unresolved ${map.unresolvedEdges}`,
    );
    if (report.existingBands) {
        const existing = report.existingBands;
        const label = existing.kind === 'bands' ? 'bands' : 'legacy layer';
        lines.push(`existing ${label}: ${existing.ids.join(' / ')}（图里已手写；下面的建议只是另一种候选切法，冲突以人审为准）`);
    }
    if (report.assemblyRoots.length === 0) {
        lines.push('assembly root: 未识别（所有出边都参与 rank；可用 --assembly-root 指定）');
    }
    for (const rootInfo of report.assemblyRoots) {
        const behavior = rootInfo.ignored
            ? `忽略它的 ${rootInfo.ignoredEdges} 条出边参与 rank（装配/启动线会把基座抬到入口层）`
            : '无模块依赖它，保留出边（它本身就是最外层入口）';
        lines.push(`assembly root: ${rootInfo.id}「${rootInfo.title}」 out ${rootInfo.outEdges} / in ${rootInfo.inEdges} · ${behavior}`);
    }
    lines.push(`bands: ${report.bands.length} · ${report.bands.map((band) => {
        const rankText = band.rank === band.rankEnd ? `rank ${band.rank}` : `rank ${band.rank}–${band.rankEnd}`;
        return `${rankText}: ${band.moduleCount}`;
    }).join(' · ')}`);
    lines.push('');
    for (const band of report.bands) {
        const rankText = band.rank === band.rankEnd ? `rank ${band.rank}` : `rank ${band.rank}–${band.rankEnd}`;
        lines.push(`${band.id}「${band.title}」 ${rankText} · ${band.moduleCount} modules · internal edges ${band.internalEdges} · out ${band.outgoingEdges} / in ${band.incomingEdges}`);
        for (const module of band.modules) {
            lines.push(
                `  - ${module.id}  ${module.title}  rank ${module.rank}`
                + `  in ${module.inEdges} (${module.pairsIn} pairs) / out ${module.outEdges} (${module.pairsOut} pairs)`
                + `${module.selfEdges > 0 ? ` / self ${module.selfEdges}` : ''}`,
            );
        }
    }
    lines.push('');
    lines.push('suggested draft（自动只给 rank；id/title 是占位，按项目语义改名/重分组后再用）:');
    lines.push(renderSuggestionYaml(report, notes, { includeWarnings: false }).trimEnd());
    if (notes.length > 0) {
        lines.push('');
        for (const note of notes) {
            lines.push(`note: ${note}`);
        }
    }
    if (report.warnings.length > 0) {
        lines.push('');
        for (const warning of report.warnings) {
            lines.push(`WARN ${warning.code}  ${warning.detail}`);
        }
    }
    if (report.suggestionFile) {
        lines.push('');
        lines.push(`wrote suggestion: ${report.suggestionFile}（不是 groups.yaml，人审后再合并）`);
    }
    return lines.join('\n');
}

/** What the map already declares today, so the output can flag that it is advice. */
function existingBandsOf(doc: CanvasDoc): { kind: 'bands' | 'layer'; ids: string[] } | null {
    if (doc.bands !== undefined) {
        return { kind: 'bands', ids: doc.bands.map((band) => band.id) };
    }
    const layers = [...new Set(doc.groups.filter((group) => group.level === 2).map((group) => group.layer).filter(Boolean) as string[])];
    return layers.length > 0 ? { kind: 'layer', ids: layers } : null;
}

// --- write guard ------------------------------------------------------------

/**
 * Resolve a path to its real target, following symlinks even when the leaf does not exist
 * yet: resolve the nearest existing ancestor with realpath and re-join the rest.
 */
function resolveRealTarget(target: string): string {
    let current = path.resolve(target);
    const tail: string[] = [];
    for (;;) {
        try {
            const real = fs.realpathSync(current);
            return tail.length === 0 ? real : path.join(real, ...tail.slice().reverse());
        } catch {
            const parent = path.dirname(current);
            if (parent === current) {
                return path.resolve(target);
            }
            tail.push(path.basename(current));
            current = parent;
        }
    }
}

/**
 * `writeSuggestion` may only write an independent suggestion file. Reject any target whose
 * realpath is named `groups.yaml` — in this workspace or any other, however it is spelled —
 * and refuse symlinks/directories instead of writing through them. Realpath closes the
 * symlink and relative-path bypasses; the reasons stay path-free so a caller-supplied
 * absolute path is never echoed back.
 */
function validateSuggestionTarget(target: string, mapFile: string): string {
    const resolved = resolveRealTarget(target);
    if (path.basename(resolved) === 'groups.yaml' || resolved === resolveRealTarget(mapFile)) {
        fail('--write-suggestion 不能指向任何 groups.yaml（解析后的目标名为 groups.yaml）：只允许写独立建议文件，人审后再合并');
    }
    let stat: fs.Stats | null = null;
    try {
        stat = fs.lstatSync(target);
    } catch {
        stat = null;
    }
    if (stat && stat.isSymbolicLink()) {
        fail('--write-suggestion 不能写 symlink：只允许写独立建议文件的真实路径');
    }
    if (stat && stat.isDirectory()) {
        fail('--write-suggestion 目标是目录：请给一个独立的建议文件名');
    }
    return target;
}

function errorCode(error: unknown): string {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && code.length > 0) {
        return code;
    }
    const name = (error as { name?: unknown } | null)?.name;
    return typeof name === 'string' && name.length > 0 ? name : 'unknown';
}

// --- entry point ------------------------------------------------------------

function suggestBandsUnsafe(root: string, options: BandsSuggestOptions): BandsSuggestReport {
    const resolvedRoot = path.resolve(root);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
        fail('目标工作区不存在或不是目录（请确认 root 指向一个 CFIWV 工作区）');
    }
    const mapFile = groupsPath(resolvedRoot);
    if (!fs.existsSync(mapFile)) {
        fail('.cfiwv/groups.yaml 不存在（这不是一个 CFIWV 工作区）');
    }
    if (options.assemblyRoot !== undefined && options.noAssemblyRoot) {
        fail('--assembly-root 与 --no-assembly-root 不能同时使用');
    }
    let wantedBands: number | undefined;
    if (options.bands !== undefined) {
        const value = options.bands;
        if (typeof value !== 'number' || !Number.isInteger(value)) {
            fail('--bands 需要正整数');
        }
        if (value < 1 || value > 64) {
            fail(`--bands 只能是 1–64（收到 ${value}）`);
        }
        wantedBands = value;
    }
    let suggestionFile: string | undefined;
    if (options.writeSuggestion !== undefined) {
        suggestionFile = validateSuggestionTarget(path.resolve(options.writeSuggestion), mapFile);
    }

    const loaded = loadMapDoc(resolvedRoot);
    const doc = loaded.doc;
    if (doc.parseError) {
        fail(`.cfiwv/groups.yaml 解析失败: ${doc.parseError}（先修 YAML，建议器不猜坏图）`);
    }
    if (loaded.errors.length > 0) {
        const first = loaded.errors[0];
        fail(`include 组合有 ${loaded.errors.length} 个 error（如 ${first.code}: ${first.detail}）；先修 maps/*.yaml`);
    }
    const modules = doc.groups.filter((group) => group.level === 2);
    if (modules.length === 0) {
        fail('.cfiwv/groups.yaml 没有 L2 模块（groups 里 level: 2），无从建议 bands');
    }
    const modulesById = new Map(modules.map((module) => [module.id, module]));

    const warnings: BandsSuggestWarning[] = loaded.warnings.map((warning) => ({ code: warning.code, detail: warning.detail }));
    const ownership = collectModuleMembers(doc, modules, warnings);
    const aggregatedResult = aggregateL2Edges(doc, ownership, warnings);
    const aggregated = aggregatedResult.edges;
    const degrees = moduleDegrees(modules, aggregated);
    const ownedModuleIds = new Set(ownership.moduleOfSymbol.values());
    const emptyModules = modules.filter((module) => !ownedModuleIds.has(module.id));
    if (emptyModules.length > 0) {
        warnings.push({
            code: 'EMPTY-MODULE',
            detail: `${emptyModules.length} 个 L2 模块没有成员符号（${emptyModules.map((module) => module.id).join(' / ')}）；骨架阶段的建议仅供参考`,
        });
    }

    const explicitIds = options.noAssemblyRoot
        ? null
        : options.assemblyRoot === undefined
            ? []
            : Array.isArray(options.assemblyRoot)
                ? options.assemblyRoot
                : [options.assemblyRoot];
    const roots = detectAssemblyRoots(doc, modules, degrees, aggregated, warnings, explicitIds, ownership);
    const ignoredRootIds = new Set(roots.filter((rootInfo) => rootInfo.ignored).map((rootInfo) => rootInfo.id));
    const rankEdges = ignoredRootIds.size === 0 ? aggregated : aggregated.filter((edge) => !ignoredRootIds.has(edge.from));
    const ignoredPairs = aggregated.filter((edge) => ignoredRootIds.has(edge.from));
    const ignoredEdgeCount = ignoredPairs.reduce((sum, edge) => sum + edge.count, 0);

    const moduleIds = modules.map((module) => module.id);
    // Cycles are detected and reported on the *original* L2 graph: dropping the
    // assembly-root wiring edges for ranking must not hide a real skeleton cycle.
    const graphComponents = stronglyConnected(moduleIds, aggregated);
    const rankComponents = stronglyConnected(moduleIds, rankEdges);
    const rankComponentOf = new Map<string, number>();
    rankComponents.forEach((component, index) => {
        for (const id of component) {
            rankComponentOf.set(id, index);
        }
    });
    const cycleSccs: BandsSuggestScc[] = [];
    for (const component of graphComponents) {
        if (component.length <= 1) {
            continue;
        }
        const internal = aggregated.filter((edge) => component.includes(edge.from) && component.includes(edge.to));
        const edgeCount = internal.reduce((sum, edge) => sum + edge.count, 0);
        const trimmedApart = new Set(component.map((id) => rankComponentOf.get(id))).size > 1;
        cycleSccs.push({ modules: [...component], edges: edgeCount, trimmedApart });
        warnings.push({
            code: 'SCC-CYCLE',
            detail: `环：${component.join(' / ')}（${component.length} 个模块、${edgeCount} 条边；在含装配根出边的原始 L2 图上检测）`
                + (trimmedApart
                    ? '；装配根出边被忽略后本环在 rank 图上已被拆开（rank 仍会分层），但环本身真实存在'
                    : '；已折叠为同一 rank')
                + '；SCC 内不能自动分层，请人工决定这些模块的带',
        });
    }
    const moduleRank = rankModules(moduleIds, rankComponents, rankEdges);
    const units = buildUnits(modules, rankComponents, moduleRank);

    // Default bands: one per rank level. Rank → band is the natural cut; only a graph with
    // more rank levels than the 2–6 guardrail gets merged automatically.
    let bands: DraftBand[] = [];
    for (const unit of units) {
        const last = bands[bands.length - 1];
        if (last && last.rank === unit.rank) {
            last.units.push(unit);
            last.modules.push(...unit.modules);
        } else {
            bands.push({ units: [unit], modules: [...unit.modules], rank: unit.rank });
        }
    }
    const notes: string[] = [];
    if (wantedBands === undefined) {
        if (bands.length > AUTO_MAX_BANDS) {
            notes.push(`rank 层数 ${bands.length} 超过 ${AUTO_MAX_BANDS} 个带的护栏，自动按最弱边界合并`);
            bands = partitionBands(bands, AUTO_MAX_BANDS, aggregated, notes);
        }
    } else if (wantedBands < bands.length) {
        notes.push(`按 --bands ${wantedBands} 合并：${bands.length} 个 rank 层 → ${wantedBands} 个带`);
        bands = partitionBands(bands, wantedBands, aggregated, notes);
    } else if (wantedBands > bands.length) {
        notes.push(`按 --bands ${wantedBands} 拆分：${bands.length} 个 rank 层 → ${wantedBands} 个带`);
        bands = splitTo(bands, wantedBands, notes);
    }
    const finalized = finalizeBands(bands, modulesById, aggregated);

    const assignment: Record<string, string> = {};
    for (const band of finalized) {
        for (const module of band.modules) {
            assignment[module.id] = band.id;
        }
    }
    const assemblyRoots: BandsSuggestAssemblyRoot[] = roots.map((rootInfo) => ({
        id: rootInfo.id,
        title: modulesById.get(rootInfo.id)!.title,
        forced: rootInfo.forced,
        ignored: rootInfo.ignored,
        score: rootInfo.score,
        targetModules: rootInfo.targetModules,
        sourceSymbols: rootInfo.sources,
        inEdges: degrees.into.get(rootInfo.id) || 0,
        outEdges: degrees.out.get(rootInfo.id) || 0,
        ignoredEdges: rootInfo.ignored
            ? ignoredPairs.filter((edge) => edge.from === rootInfo.id).reduce((sum, edge) => sum + edge.count, 0)
            : 0,
    }));

    const report: BandsSuggestReport = {
        schema: 'cfiwv-bands-suggest/1',
        root: resolvedRoot,
        map: {
            files: 1 + loaded.fragments.length,
            fragments: loaded.fragments.map((fragment) => fragment.file),
            modules: modules.length,
            l0Edges: doc.edges.length,
            l2Edges: aggregated.reduce((sum, edge) => sum + edge.count, 0),
            l2Pairs: aggregated.length,
            selfEdges: aggregatedResult.selfEdges,
            unresolvedEdges: aggregatedResult.unresolvedEdges,
        },
        existingBands: existingBandsOf(doc),
        assemblyRoots,
        assemblyRoot: assemblyRoots.length === 1 ? assemblyRoots[0] : null,
        ignoredAssemblyRootEdges: ignoredEdgeCount,
        bands: finalized.map((band) => ({
            id: band.id,
            title: band.title,
            order: band.order,
            rank: band.rank,
            rankEnd: band.rankEnd,
            moduleCount: band.modules.length,
            internalEdges: band.internalEdges,
            outgoingEdges: band.outgoingEdges,
            incomingEdges: band.incomingEdges,
            modules: band.modules.map((module) => ({
                id: module.id,
                title: module.title,
                rank: moduleRank.get(module.id) || 0,
                inEdges: degrees.into.get(module.id) || 0,
                outEdges: degrees.out.get(module.id) || 0,
                pairsIn: degrees.pairsIn.get(module.id) || 0,
                pairsOut: degrees.pairsOut.get(module.id) || 0,
                selfEdges: aggregatedResult.selfPerModule.get(module.id) || 0,
            })),
        })),
        assignments: assignment,
        sccs: cycleSccs,
        notes: notes.slice(),
        warnings,
    };

    if (suggestionFile) {
        const draft = renderSuggestionYaml(report, notes);
        fs.mkdirSync(path.dirname(suggestionFile), { recursive: true });
        fs.writeFileSync(suggestionFile, draft, 'utf8');
        report.suggestionFile = suggestionFile;
    }
    return report;
}

/**
 * Suggest L2 bands for the workspace at `root`. Never writes inside the workspace unless
 * `writeSuggestion` names an independent suggestion file; every refusal comes back as
 * `{ ok: false, reason }` with a path-free message instead of throwing.
 */
export function suggestBands(
    root: string,
    options: BandsSuggestOptions = {},
): { ok: true; report: BandsSuggestReport } | { ok: false; reason: string } {
    try {
        return { ok: true, report: suggestBandsUnsafe(root, options ?? {}) };
    } catch (error) {
        if (error instanceof BandsSuggestFailure) {
            return { ok: false, reason: error.message };
        }
        // Unexpected failures (a broken fs call, an internal invariant) must not leak a
        // caller-supplied path back to the user, so only the error code is reported.
        return { ok: false, reason: `bands 建议生成失败（${errorCode(error)}）` };
    }
}

/** The human-readable report the suggester prints (no trailing newline). */
export function formatBandsSuggest(report: BandsSuggestReport): string {
    return renderText(report, report.notes);
}
