// src/core/project.ts
//
// L3 projection: turn the IR fact table into a renderable Projection for one
// CFIWV layer:
//
//   W  module map          one box per module, deliberately no arrows
//   I  module interfaces   cross-module call edges aggregated per module pair
//   F  focus neighbourhood undirected BFS over call edges around one symbol
//   C  symbol card         focus +-1 hop, feeds the code-card view
//
// Semantics: W/I/F/C layer definitions, budgets,
// refusal rules). Pure module: no I/O, no vscode. Layers never throw on
// refusal - they return an empty projection with `refusedReason` set and the
// matching `meta.no*` flag, so callers can render a diagnostic instead of
// crashing (W-NO-MODULE-MAP, I-NO-CROSSMOD, F-NO-FOCUS-CALLS).

import type {
    IrDoc,
    IrEdge,
    IrNode,
    Layer,
    ModuleBox,
    PEdge,
    PNode,
    ProjectBudgets,
    Projection,
    ProjectionMeta,
    ProjectRequest,
    TrailDoc,
    TrailHop,
} from './types';
import { DEFAULT_BUDGETS } from './types';
import { isClassKind } from './vocab';

/** Schema tag of Projection, mirrored in src/core/types.ts. */
const PROJECTION_SCHEMA = 'cfiwv-projection/1';

/** Default BFS radius of the F layer. */
const DEFAULT_FOCUS_RADIUS = 2;

/** Radius of the C layer: focus +-1 hop. */
const CARD_RADIUS = 1;

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function compareStrings(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function countOf(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : 0;
}

function shareOf(part: number, total: number): number {
    if (total <= 0) return 0;
    return Math.round((part / total) * 1000) / 1000;
}

function floorFor(value: number | undefined, fallback: number, minimum: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(minimum, Math.floor(value));
}

function clampRadius(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_FOCUS_RADIUS;
    return Math.max(0, Math.floor(value));
}

interface ResolvedBudgets {
    maxModules: number;
    maxEdges: number;
    maxNodes: number;
}

function resolveBudgets(req: ProjectRequest): ResolvedBudgets {
    const budgets: Partial<ProjectBudgets> = req.budgets ?? {};
    return {
        maxModules: floorFor(budgets.maxModules, DEFAULT_BUDGETS.maxModules, 1),
        maxEdges: floorFor(budgets.maxEdges, DEFAULT_BUDGETS.maxEdges, 0),
        maxNodes: floorFor(budgets.maxNodes, DEFAULT_BUDGETS.maxNodes, 1),
    };
}

// ---------------------------------------------------------------------------
// module index (the only place where W/I get their module map from)
// ---------------------------------------------------------------------------

interface ModuleInfo {
    id: string;
    title: string;
    responsibility?: string;
    files: Set<string>;
    symbols: string[];
    classes: string[];
}

interface ModuleIndex {
    /** module id -> ModuleBox (counts over the whole IR) */
    boxes: Map<string, ModuleBox>;
    /** symbol node id -> owning module id (only assigned symbols appear) */
    bySymbol: Map<string, string>;
    /** module ids, sorted for deterministic output */
    ids: string[];
    /** whether the IR carries any module information at all */
    hasMap: boolean;
}

/** Fields a contract-compatible module node may carry on top of IrNode. */
interface ModuleNodeExtras {
    title?: string;
    responsibility?: string;
    files?: string[];
}

function stripModulePrefix(id: string): string {
    const prefix = 'module:';
    return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

function moduleIdOfModuleNode(node: IrNode): string {
    if (node.module) return node.module;
    const stripped = stripModulePrefix(node.id);
    if (stripped) return stripped;
    return node.name || node.id;
}

/**
 * Reconstruct the module map from (highest priority last):
 *   1. `kind: "module"` IR nodes,
 *   2. `contains` edges from a module node to a member symbol,
 *   3. a symbol's own `module` field.
 * The IR does not promise a canonical shape here; the projection layer bridges
 * whatever facts module scanning produced.
 */
function buildModuleIndex(ir: IrDoc): ModuleIndex {
    const infos = new Map<string, ModuleInfo>();
    const byId = new Map<string, IrNode>();
    for (const node of ir.nodes) byId.set(node.id, node);

    const ensure = (id: string): ModuleInfo => {
        let info = infos.get(id);
        if (!info) {
            info = { id, title: id, files: new Set<string>(), symbols: [], classes: [] };
            infos.set(id, info);
        }
        return info;
    };

    // 1) explicit module nodes (id "module:<id>" or the id itself)
    const moduleNodeToId = new Map<string, string>();
    for (const node of ir.nodes) {
        if (node.kind !== 'module') continue;
        const id = moduleIdOfModuleNode(node);
        if (!id) continue;
        moduleNodeToId.set(node.id, id);
        const info = ensure(id);
        const extras = node as IrNode & ModuleNodeExtras;
        if (extras.title) {
            info.title = extras.title;
        } else if (node.name && node.name !== id) {
            info.title = node.name;
        }
        const responsibility = extras.responsibility ?? node.signature;
        if (responsibility) info.responsibility = responsibility;
        if (Array.isArray(extras.files)) {
            for (const file of extras.files) {
                if (typeof file === 'string' && file) info.files.add(file);
            }
        }
    }

    // 2) module -> symbol membership recorded as `contains` edges
    const attribution = new Map<string, string>();
    for (const edge of ir.edges) {
        if (edge.kind !== 'contains') continue;
        const moduleId = moduleNodeToId.get(edge.from);
        if (!moduleId) continue;
        const member = byId.get(edge.to);
        if (!member || member.kind === 'module') continue;
        attribution.set(edge.to, moduleId);
    }

    // 3) a symbol's own `module` field wins over `contains` edges
    for (const node of ir.nodes) {
        if (node.kind === 'module' || !node.module) continue;
        attribution.set(node.id, node.module);
    }

    const bySymbol = new Map<string, string>();
    for (const [symbolId, moduleId] of attribution) {
        const node = byId.get(symbolId);
        if (!node || node.kind === 'module') continue;
        const info = ensure(moduleId);
        bySymbol.set(symbolId, moduleId);
        info.symbols.push(symbolId);
        if (node.file) info.files.add(node.file);
        if (isClassKind(node.kind)) info.classes.push(symbolId);
    }

    const boxes = new Map<string, ModuleBox>();
    for (const info of infos.values()) {
        const box: ModuleBox = {
            id: info.id,
            title: info.title,
            files: info.files.size,
            symbols: info.symbols.length,
            classes: info.classes.length,
        };
        if (info.responsibility) box.responsibility = info.responsibility;
        boxes.set(info.id, box);
    }
    return { boxes, bySymbol, ids: [...infos.keys()].sort(compareStrings), hasMap: infos.size > 0 };
}

function boxesOf(index: ModuleIndex, ids: string[]): ModuleBox[] {
    const boxes: ModuleBox[] = [];
    for (const id of ids) {
        const box = index.boxes.get(id);
        if (box) boxes.push(box);
    }
    return boxes;
}

/** W order: most symbol-rich modules first, id as tie-breaker. */
function compareModulesForMap(a: ModuleBox, b: ModuleBox): number {
    if (b.symbols !== a.symbols) return b.symbols - a.symbols;
    if (b.classes !== a.classes) return b.classes - a.classes;
    return compareStrings(a.id, b.id);
}

function modulePNode(box: ModuleBox): PNode {
    return { id: box.id, kind: 'module', label: box.title };
}

function symbolPNode(node: IrNode, moduleId: string | undefined): PNode {
    const projected: PNode = { id: node.id, kind: node.kind, label: node.name };
    if (moduleId) projected.module = moduleId;
    if (node.file !== undefined) projected.file = node.file;
    if (node.line !== undefined) projected.line = node.line;
    if (node.endLine !== undefined) projected.endLine = node.endLine;
    if (node.qname !== undefined) projected.qname = node.qname;
    if (node.signature !== undefined) projected.signature = node.signature;
    return projected;
}

// ---------------------------------------------------------------------------
// shared projection metadata / refusal shape
// ---------------------------------------------------------------------------

interface MetaInput {
    layer: Layer;
    ir: IrDoc;
    radius?: number;
    totalNodes?: number;
    drawnNodes?: number;
    totalEdges?: number;
    drawnEdges?: number;
    truncated?: boolean;
    uncertainShare?: number;
}

type RefusalFlag = 'noModuleMap' | 'noCrossModule' | 'noFocusCalls';

/** `meta.dropped` is populated by the facts layer but is not part of IrStats. */
function droppedOf(ir: IrDoc): ProjectionMeta['dropped'] {
    const stats: unknown = ir.stats;
    const dropped: Partial<ProjectionMeta['dropped']> =
        stats && typeof stats === 'object'
            ? (stats as { dropped?: Partial<ProjectionMeta['dropped']> }).dropped ?? {}
            : {};
    return {
        generic: countOf(dropped.generic),
        external: countOf(dropped.external),
        thirdParty: countOf(dropped.thirdParty),
    };
}

function baseMeta(input: MetaInput): ProjectionMeta {
    const meta: ProjectionMeta = {
        schema: PROJECTION_SCHEMA,
        layer: input.layer,
        totalNodes: input.totalNodes ?? 0,
        drawnNodes: input.drawnNodes ?? 0,
        totalEdges: input.totalEdges ?? 0,
        drawnEdges: input.drawnEdges ?? 0,
        truncated: input.truncated ?? false,
        dropped: droppedOf(input.ir),
        uncertainShare: input.uncertainShare ?? 0,
        generatedAt: new Date().toISOString(),
    };
    if (input.radius !== undefined) meta.radius = input.radius;
    return meta;
}

/**
 * A layer that cannot be drawn returns an *empty* projection plus a reason and
 * the matching `meta.no*` flag. Never throw: the CLI and the webview treat a
 * refusal as a normal, explanatory outcome.
 */
function refusedProjection(
    layer: Layer,
    ir: IrDoc,
    flag: RefusalFlag,
    reason: string,
    radius?: number,
): Projection {
    const meta = baseMeta({ layer, ir, radius });
    meta[flag] = true;
    return {
        type: 'projection',
        layer,
        modules: [],
        nodes: [],
        edges: [],
        meta,
        refusedReason: reason,
    };
}

// ---------------------------------------------------------------------------
// trail overlay
// ---------------------------------------------------------------------------

/** Resolve a trail symbol reference to an IR node (id, qname, name, tail). */
function resolveSymbol(
    nodes: IrNode[],
    byId: Map<string, IrNode>,
    sym: string | undefined,
): IrNode | undefined {
    if (!sym) return undefined;
    const direct = byId.get(sym);
    if (direct) return direct;
    const byQname = nodes.find((node) => node.qname === sym);
    if (byQname) return byQname;
    const byName = nodes.find((node) => node.name === sym);
    if (byName) return byName;
    const bare = sym.replace(/\(\)$/, '');
    return nodes.find((node) => node.id.endsWith(':' + bare));
}

/**
 * Overlay a trail on a finished projection: `path` keeps the observed route,
 * `hopIndex` maps drawn node id -> hop number. Hops that are not part of this
 * projection are ignored by design (the projection cannot invent nodes), so a
 * trail always degrades gracefully instead of failing the render.
 */
function applyTrail(projection: Projection, ir: IrDoc, trail: TrailDoc | undefined): void {
    if (!trail) return;
    const byId = new Map<string, IrNode>();
    for (const node of ir.nodes) byId.set(node.id, node);
    const drawn = new Map<string, PNode>();
    for (const node of projection.nodes) drawn.set(node.id, node);

    const hops: TrailHop[] = [...trail.hops].sort((a, b) => (a.i ?? 0) - (b.i ?? 0));
    const path: string[] = [];
    const hopIndex: Record<string, number> = {};
    for (let index = 0; index < hops.length; index++) {
        const hop = hops[index];
        const node = resolveSymbol(ir.nodes, byId, hop.sym);
        if (!node) continue;
        const target = drawn.get(node.id);
        if (!target) continue;
        const hopNumber = typeof hop.i === 'number' && hop.i > 0 ? hop.i : index + 1;
        path.push(node.id);
        if (hopIndex[node.id] === undefined) {
            hopIndex[node.id] = hopNumber;
            target.hop = hopNumber;
        }
    }
    projection.path = path;
    projection.hopIndex = hopIndex;
}

// ---------------------------------------------------------------------------
// W - module map (boxes only)
// ---------------------------------------------------------------------------

function projectW(ir: IrDoc, req: ProjectRequest, budgets: ResolvedBudgets): Projection {
    const index = buildModuleIndex(ir);
    if (index.hasMap && index.ids.length > 0) {
        // keep going: the module map exists, draw it below
    } else {
        return refusedProjection(
            'W',
            ir,
            'noModuleMap',
            'W layer refused: the IR carries no module attribution (no module nodes, ' +
                'no module -> symbol contains edges, no symbol `module` fields). ' +
                'Build the module map first (W-NO-MODULE-MAP).',
        );
    }

    const ordered: ModuleBox[] = [];
    for (const id of index.ids) {
        const box = index.boxes.get(id);
        if (box) ordered.push(box);
    }
    ordered.sort(compareModulesForMap);

    const kept = ordered.slice(0, budgets.maxModules);
    const nodes = kept.map(modulePNode);
    const meta = baseMeta({
        layer: 'W',
        ir,
        totalNodes: ordered.length,
        drawnNodes: nodes.length,
        totalEdges: 0,
        drawnEdges: 0,
        truncated: kept.length < ordered.length,
        uncertainShare: 0,
    });
    const projection: Projection = {
        type: 'projection',
        layer: 'W',
        modules: kept,
        nodes,
        edges: [],
        meta,
    };
    applyTrail(projection, ir, req.trail);
    return projection;
}

// ---------------------------------------------------------------------------
// I - module interfaces (aggregated cross-module call edges)
// ---------------------------------------------------------------------------

interface ModuleCallAggregate {
    from: string;
    to: string;
    raw: IrEdge[];
    /** sum of `n` (call sites) over the merged raw edges */
    count: number;
    /** number of raw edges whose confidence is needs-review */
    uncertain: number;
    why?: string;
}

function projectI(ir: IrDoc, req: ProjectRequest, budgets: ResolvedBudgets): Projection {
    const index = buildModuleIndex(ir);
    if (!index.hasMap || index.ids.length === 0) {
        return refusedProjection(
            'I',
            ir,
            'noCrossModule',
            'I layer refused: the IR carries no module attribution, so call edges cannot be ' +
                'aggregated into module pairs (I-NO-CROSSMOD).',
        );
    }

    const aggregates = new Map<string, ModuleCallAggregate>();
    for (const edge of ir.edges) {
        if (edge.kind !== 'call') continue;
        const fromModule = index.bySymbol.get(edge.from);
        const toModule = index.bySymbol.get(edge.to);
        if (!fromModule || !toModule) continue; // endpoint outside the module map
        if (fromModule === toModule) continue; // intra-module calls are not I arrows

        const key = fromModule + '\u0000' + toModule;
        let aggregate = aggregates.get(key);
        if (!aggregate) {
            aggregate = { from: fromModule, to: toModule, raw: [], count: 0, uncertain: 0 };
            aggregates.set(key, aggregate);
        }
        aggregate.raw.push(edge);
        aggregate.count += typeof edge.n === 'number' && edge.n > 0 ? edge.n : 1;
        if (edge.confidence === 'needs-review') {
            aggregate.uncertain += 1;
            if (aggregate.why === undefined && edge.confidence_why) {
                aggregate.why = edge.confidence_why;
            }
        }
    }

    if (aggregates.size === 0) {
        return refusedProjection(
            'I',
            ir,
            'noCrossModule',
            'I layer refused: every recorded call edge stays inside a single module - ' +
                'there is no cross-module call to draw (I-NO-CROSSMOD).',
        );
    }

    // modules involved in at least one aggregate edge
    const involved = new Set<string>();
    const degree = new Map<string, number>();
    for (const aggregate of aggregates.values()) {
        involved.add(aggregate.from);
        involved.add(aggregate.to);
        degree.set(aggregate.from, (degree.get(aggregate.from) ?? 0) + 1);
        degree.set(aggregate.to, (degree.get(aggregate.to) ?? 0) + 1);
    }

    const byDegree = [...involved].sort((a, b) => {
        const byWeight = (degree.get(b) ?? 0) - (degree.get(a) ?? 0);
        return byWeight !== 0 ? byWeight : compareStrings(a, b);
    });
    const keptModuleIds = byDegree.slice(0, budgets.maxModules).sort(compareStrings);
    const keptSet = new Set(keptModuleIds);

    const edgeOrder = [...aggregates.values()]
        .filter((aggregate) => keptSet.has(aggregate.from) && keptSet.has(aggregate.to))
        .sort(
            (a, b) =>
                b.count - a.count ||
                compareStrings(a.from, b.from) ||
                compareStrings(a.to, b.to),
        );
    const drawnAggregates = edgeOrder.slice(0, budgets.maxEdges);

    const edges: PEdge[] = drawnAggregates.map((aggregate) => {
        const share = shareOf(aggregate.uncertain, aggregate.raw.length);
        // A module pair is drawn dashed only when MOST of its calls are unverified:
        // one shaky call among twenty must not paint the whole interface orange.
        const confidence = share >= 0.5 ? 'needs-review' : 'high';
        const edge: PEdge = {
            id: `agg:${aggregate.from}->${aggregate.to}`,
            from: aggregate.from,
            to: aggregate.to,
            kind: 'aggregate',
            label: `${aggregate.count} calls`,
            n: aggregate.count,
            confidence,
            uncertainShare: share,
        };
        if (confidence === 'needs-review') edge.dashed = true;
        if (aggregate.why) edge.confidence_why = aggregate.why;
        return edge;
    });

    const uncertainDrawn = edges.filter((edge) => edge.confidence === 'needs-review').length;
    const modules = boxesOf(index, keptModuleIds);
    const meta = baseMeta({
        layer: 'I',
        ir,
        totalNodes: involved.size,
        drawnNodes: keptModuleIds.length,
        totalEdges: aggregates.size,
        drawnEdges: edges.length,
        truncated: keptModuleIds.length < involved.size || edges.length < edgeOrder.length,
        uncertainShare: shareOf(uncertainDrawn, edges.length),
    });
    const projection: Projection = {
        type: 'projection',
        layer: 'I',
        modules,
        nodes: keptModuleIds.map((id) => {
            const box = index.boxes.get(id);
            return box ? modulePNode(box) : { id, kind: 'module', label: id };
        }),
        edges,
        meta,
    };
    applyTrail(projection, ir, req.trail);
    return projection;
}

// ---------------------------------------------------------------------------
// F / C - focus neighbourhood
// ---------------------------------------------------------------------------

interface CallEdgeAggregate {
    from: string;
    to: string;
    raw: IrEdge[];
    /** sum of `n` (call sites) over the merged raw edges */
    n: number;
    /** number of raw edges whose confidence is needs-review */
    uncertain: number;
    why?: string;
}

function addNeighbour(adjacency: Map<string, Set<string>>, from: string, to: string): void {
    let neighbours = adjacency.get(from);
    if (!neighbours) {
        neighbours = new Set<string>();
        adjacency.set(from, neighbours);
    }
    neighbours.add(to);
}

function projectNeighbourhood(
    layer: 'F' | 'C',
    ir: IrDoc,
    req: ProjectRequest,
    budgets: ResolvedBudgets,
): Projection {
    const radius = layer === 'C' ? CARD_RADIUS : clampRadius(req.radius);
    const label = layer === 'C' ? 'C' : 'F';

    if (!req.focus) {
        return refusedProjection(
            layer,
            ir,
            'noFocusCalls',
            `${label} layer refused: no focus symbol was requested - pass req.focus / --focus ` +
                'to draw a neighbourhood (F-NO-FOCUS-CALLS).',
            radius,
        );
    }

    const byId = new Map<string, IrNode>();
    for (const node of ir.nodes) byId.set(node.id, node);
    const focusNode = resolveSymbol(ir.nodes, byId, req.focus);
    if (!focusNode || focusNode.kind === 'module') {
        return refusedProjection(
            layer,
            ir,
            'noFocusCalls',
            `${label} layer refused: focus symbol "${req.focus}" was not found in the IR ` +
                '(F-NO-FOCUS-CALLS).',
            radius,
        );
    }

    // merge same-direction call edges between two symbols
    const callEdges = new Map<string, CallEdgeAggregate>();
    for (const edge of ir.edges) {
        if (edge.kind !== 'call') continue;
        const from = byId.get(edge.from);
        const to = byId.get(edge.to);
        if (!from || !to || from.kind === 'module' || to.kind === 'module') continue;

        const key = edge.from + '\u0000' + edge.to;
        let aggregate = callEdges.get(key);
        if (!aggregate) {
            aggregate = { from: edge.from, to: edge.to, raw: [], n: 0, uncertain: 0 };
            callEdges.set(key, aggregate);
        }
        aggregate.raw.push(edge);
        aggregate.n += typeof edge.n === 'number' && edge.n > 0 ? edge.n : 1;
        if (edge.confidence === 'needs-review') {
            aggregate.uncertain += 1;
            if (aggregate.why === undefined && edge.confidence_why) {
                aggregate.why = edge.confidence_why;
            }
        }
    }

    const adjacency = new Map<string, Set<string>>();
    const weight = new Map<string, number>();
    for (const aggregate of callEdges.values()) {
        addNeighbour(adjacency, aggregate.from, aggregate.to);
        addNeighbour(adjacency, aggregate.to, aggregate.from);
        weight.set(aggregate.from, (weight.get(aggregate.from) ?? 0) + aggregate.n);
        weight.set(aggregate.to, (weight.get(aggregate.to) ?? 0) + aggregate.n);
    }

    const focusNeighbours = adjacency.get(focusNode.id);
    if (!focusNeighbours || focusNeighbours.size === 0) {
        return refusedProjection(
            layer,
            ir,
            'noFocusCalls',
            `${label} layer refused: "${focusNode.name}" has no call edge recorded in the IR, ` +
                'so there is no neighbourhood to draw (F-NO-FOCUS-CALLS).',
            radius,
        );
    }

    // undirected BFS over call edges, capped at `radius` hops
    const distance = new Map<string, number>();
    distance.set(focusNode.id, 0);
    let frontier: string[] = [focusNode.id];
    for (let hop = 1; hop <= radius && frontier.length > 0; hop++) {
        const next: string[] = [];
        for (const id of frontier) {
            for (const other of adjacency.get(id) ?? []) {
                if (distance.has(other)) continue;
                distance.set(other, hop);
                next.push(other);
            }
        }
        frontier = next;
    }

    // nodes: focus first, then nearest, then heaviest (edge weight n), then id
    const nodeOrder = [...distance.keys()].sort((a, b) => {
        if (a === focusNode.id) return -1;
        if (b === focusNode.id) return 1;
        const byDistance = (distance.get(a) ?? 0) - (distance.get(b) ?? 0);
        if (byDistance !== 0) return byDistance;
        const byWeight = (weight.get(b) ?? 0) - (weight.get(a) ?? 0);
        return byWeight !== 0 ? byWeight : compareStrings(a, b);
    });
    const keptSymbolIds = nodeOrder.slice(0, budgets.maxNodes);
    const keptSet = new Set(keptSymbolIds);

    // edges: only call edges with both endpoints kept, nearest/hheaviest first
    const edgeOrder = [...callEdges.values()]
        .filter((aggregate) => keptSet.has(aggregate.from) && keptSet.has(aggregate.to))
        .sort((a, b) => {
            const byDistance =
                Math.min(distance.get(a.from) ?? 0, distance.get(a.to) ?? 0) -
                Math.min(distance.get(b.from) ?? 0, distance.get(b.to) ?? 0);
            if (byDistance !== 0) return byDistance;
            if (b.n !== a.n) return b.n - a.n;
            return compareStrings(a.from, b.from) || compareStrings(a.to, b.to);
        });
    const drawnAggregates = edgeOrder.slice(0, budgets.maxEdges);

    const edges: PEdge[] = drawnAggregates.map((aggregate) => {
        const confidence = aggregate.uncertain > 0 ? 'needs-review' : 'high';
        const edge: PEdge = {
            id: `call:${aggregate.from}->${aggregate.to}`,
            from: aggregate.from,
            to: aggregate.to,
            kind: 'call',
            n: aggregate.n,
            confidence,
            uncertainShare: shareOf(aggregate.uncertain, aggregate.raw.length),
        };
        if (confidence === 'needs-review') edge.dashed = true;
        if (aggregate.why) edge.confidence_why = aggregate.why;
        return edge;
    });

    const index = buildModuleIndex(ir);
    const symbolNodes: PNode[] = [];
    for (const id of keptSymbolIds) {
        const node = byId.get(id);
        if (!node) continue;
        const moduleId = index.bySymbol.get(id);
        const projected = symbolPNode(node, moduleId);
        if (layer === 'F' && moduleId) projected.parent = moduleId;
        if (id === focusNode.id) projected.focus = true;
        symbolNodes.push(projected);
    }

    let nodes: PNode[] = symbolNodes;
    let modules: ModuleBox[] = [];
    if (layer === 'F') {
        const moduleIds: string[] = [];
        for (const projected of symbolNodes) {
            const moduleId = projected.module;
            if (moduleId && !moduleIds.includes(moduleId)) moduleIds.push(moduleId);
        }
        moduleIds.sort(compareStrings);
        modules = boxesOf(index, moduleIds);
        nodes = [...modules.map(modulePNode), ...symbolNodes];
    }

    const totalEdgeCount = [...callEdges.values()].filter(
        (aggregate) => distance.has(aggregate.from) && distance.has(aggregate.to),
    ).length;
    const uncertainDrawn = edges.filter((edge) => edge.confidence === 'needs-review').length;
    const meta = baseMeta({
        layer,
        ir,
        radius,
        totalNodes: distance.size,
        drawnNodes: symbolNodes.length,
        totalEdges: totalEdgeCount,
        drawnEdges: edges.length,
        truncated: symbolNodes.length < distance.size || edges.length < edgeOrder.length,
        uncertainShare: shareOf(uncertainDrawn, edges.length),
    });
    const projection: Projection = {
        type: 'projection',
        layer,
        modules,
        nodes,
        edges,
        focus: focusNode.id,
        meta,
    };
    applyTrail(projection, ir, req.trail);
    return projection;
}

// ---------------------------------------------------------------------------
// entry point
// ---------------------------------------------------------------------------

/**
 * Project the IR for one CFIWV layer.
 *
 * `W` needs a module map, `I` needs at least one cross-module call edge, `F`
 * and `C` need a resolvable `focus` with at least one call edge. When a layer
 * cannot be drawn the result is an empty projection with `refusedReason` and
 * the corresponding `meta.no*` flag set - never an exception.
 */
export function projectIR(ir: IrDoc, req: ProjectRequest): Projection {
    const budgets = resolveBudgets(req);
    const layer: Layer = req.layer;
    switch (layer) {
        case 'W':
            return projectW(ir, req, budgets);
        case 'I':
            return projectI(ir, req, budgets);
        case 'F':
            return projectNeighbourhood('F', ir, req, budgets);
        case 'C':
            return projectNeighbourhood('C', ir, req, budgets);
        default:
            return refusedProjection(
                'W',
                ir,
                'noModuleMap',
                `unknown projection layer "${String(layer)}"`,
            );
    }
}

/**
 * Innermost IR symbol covering `line` in `relFile`. The panel uses this when it
 * has fact data but no upstream file graph (cache-first open), so F/C layers can
 * still focus on the symbol under the cursor without scanning the workspace.
 */
export function nodeAtIr(ir: IrDoc, relFile: string, line: number): IrNode | undefined {
    const rel = relFile.replace(/\\/g, '/');
    let best: IrNode | undefined;
    let bestSpan = Number.POSITIVE_INFINITY;
    for (const node of ir.nodes) {
        if (!node.file || node.file.replace(/\\/g, '/') !== rel) continue;
        if (typeof node.line !== 'number') continue;
        const end = typeof node.endLine === 'number' ? node.endLine : node.line;
        if (line < node.line || line > end) continue;
        if (node.kind === 'module' || node.kind === 'field') continue;
        const span = end - node.line;
        if (span < bestSpan) {
            best = node;
            bestSpan = span;
        }
    }
    return best;
}
