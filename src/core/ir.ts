// src/core/ir.ts
//
// GraphData -> cfiwv-map/1 fact table. This is the adapter the docs describe:
// the upstream graph is render-shaped (dirs/files/symbols), while the IR is
// symbol-shaped and line-free, with layer tags, module ownership and explicit
// unknowns so nobody mistakes static facts for proof.

import * as path from 'path';

import type { EdgeKind, GraphData, GraphEdge, GraphNode } from '../types';
import { assignModules } from './modules';
import { parentQName } from './sym';
import { isCallable, isClassKind, isContainer } from './vocab';
import type {
    IrConfidence,
    IrContext,
    IrDoc,
    IrEdge,
    IrEdgeKind,
    IrEvidence,
    IrNode,
    IrNodeKind,
    IrStats,
    IrUnknown,
    ModuleAssignment,
} from './types';

/** Segments that mark vendored code; dropped unless IrContext.includeThirdParty. */
const THIRD_PARTY_SEGMENTS = new Set([
    'third_party',
    'third-party',
    'thirdparty',
    'external',
    'vendor',
    'deps',
    '3rdparty',
]);

const IR_KIND: Partial<Record<GraphNode['kind'], IrNodeKind>> = {
    function: 'function',
    method: 'method',
    class: 'class',
    struct: 'struct',
    enum: 'enum',
    typedef: 'typedef',
    field: 'field',
    namespace: 'namespace',
};

const EDGE_KIND: Partial<Record<EdgeKind, IrEdgeKind>> = {
    call: 'call',
    'type-use': 'type-use',
    inherits: 'inherits',
};

interface DroppedCounts {
    generic: number;
    external: number;
    thirdParty: number;
}

function isGenericName(name: string, prefixes: readonly string[]): boolean {
    return prefixes.some((prefix) => name.startsWith(prefix));
}

function isThirdPartyFile(file: string | undefined): boolean {
    if (!file) return false;
    return file
        .replace(/\\/g, '/')
        .split('/')
        .some((segment) => THIRD_PARTY_SEGMENTS.has(segment.toLowerCase()));
}

function layerFor(kind: IrNodeKind): 'W' | 'I' | 'F' | 'C' {
    if (kind === 'module') return 'W';
    if (isCallable(kind)) return 'F';
    return 'C';
}

function classOf(node: GraphNode, byId: Map<string, GraphNode>): string | undefined {
    if (isClassKind(node.kind)) return node.qname ?? node.label;
    if (node.kind !== 'method' && node.kind !== 'field') return undefined;
    if (node.parent !== undefined) {
        const parent = byId.get(node.parent);
        if (parent && isClassKind(parent.kind)) {
            return parent.qname ?? parent.label;
        }
    }
    return node.qname ? parentQName(node.qname) : undefined;
}

function pruneAssignment(full: ModuleAssignment, kept: Set<string>): ModuleAssignment {
    const byNode = new Map<string, string>();
    for (const [id, moduleId] of full.byNode) {
        if (kept.has(id)) byNode.set(id, moduleId);
    }
    const byModule = new Map<string, string[]>();
    for (const [moduleId, ids] of full.byModule) {
        byModule.set(moduleId, ids.filter((id) => kept.has(id)));
    }
    return {
        byNode,
        byModule,
        unassigned: full.unassigned.filter((id) => kept.has(id)),
        conflicts: full.conflicts.filter((conflict) => conflict.where === undefined || kept.has(conflict.where)),
    };
}

/**
 * Build the cfiwv-map/1 document (plus the IR-consistent module assignment).
 * Pure: no filesystem access, so the same graph always yields the same facts
 * except for `generatedAt`.
 */
export function buildIR(graph: GraphData, ctx: IrContext): { ir: IrDoc; assignment: ModuleAssignment } {
    const root = path.resolve(ctx.root);
    // No directory-based fallback: W / I come from groups.yaml (drawn in the chain
    // canvas), so an IR without modules.yaml is legitimate and simply has no module
    // nodes. Inventing module boxes from folder names is exactly what users rejected.
    const modules = ctx.modules;
    const includeThirdParty = ctx.includeThirdParty === true;
    const {
        noisePrefixes,
        evidenceTag,
        blindSpot,
        blindSpotWhy,
        unitNoun,
        noiseLabel,
        externalLabel,
        fileEdgeKinds,
        externalKinds,
    } = ctx.vocab;
    const byId = new Map<string, GraphNode>(graph.nodes.map((node) => [node.id, node]));

    const dropped: DroppedCounts = { generic: 0, external: 0, thirdParty: 0 };

    const kept = new Map<string, IrNode>();
    for (const node of graph.nodes) {
        const kind = IR_KIND[node.kind];
        if (kind === undefined) continue; // dir/file, and the adapter's external kinds, have no IR node
        if (isGenericName(node.label, noisePrefixes)) {
            dropped.generic++;
            continue;
        }
        if (!includeThirdParty && isThirdPartyFile(node.file)) {
            dropped.thirdParty++;
            continue;
        }
        const parent = node.parent === undefined ? undefined : kept.get(node.parent);
        const irNode: IrNode = {
            id: node.id,
            kind,
            layer: layerFor(kind),
            name: node.label,
            qname: node.qname,
        };
        if (node.file) irNode.file = node.file;
        if (typeof node.line === 'number') irNode.line = node.line;
        if (typeof node.endLine === 'number') irNode.endLine = node.endLine;
        if (node.signature) irNode.signature = node.signature;
        if (parent) irNode.container = parent.id;
        const owner = classOf(node, byId);
        if (owner) irNode.class = owner;
        kept.set(node.id, irNode);
    }

    // A declaration with no in-repo body has its definition outside what static parsing can
    // prove, which is exactly "external" here. Which kinds those are is the adapter's word.
    for (const node of graph.nodes) {
        if (externalKinds.includes(node.kind)) dropped.external++;
    }

    const assignment: ModuleAssignment = modules
        ? pruneAssignment(assignModules(graph, modules), new Set(kept.keys()))
        : { byNode: new Map(), byModule: new Map(), unassigned: Array.from(kept.keys()), conflicts: [] };
    for (const [id, moduleId] of assignment.byNode) {
        const irNode = kept.get(id);
        if (irNode) irNode.module = moduleId;
    }

    // Module nodes give the W projection its boxes without re-reading modules.yaml.
    const moduleNodes: IrNode[] = (modules?.modules ?? []).map((module) => {
        const node: IrNode = {
            id: `module:${module.id}`,
            kind: 'module',
            layer: 'W',
            name: module.title,
            qname: module.id,
            module: module.id,
        };
        if (module.responsibility) node.signature = module.responsibility;
        return node;
    });

    const edges: IrEdge[] = [];
    let nonSymbolEdges = 0;
    for (const edge of graph.edges) {
        const kind = EDGE_KIND[edge.kind];
        if (kind === undefined) {
            nonSymbolEdges++;
            continue;
        }
        if (!kept.has(edge.source) || !kept.has(edge.target)) continue;
        const uncertain = kind === 'call' && edge.uncertain === true;
        const confidence: IrConfidence = uncertain ? 'needs-review' : 'high';
        const irEdge: IrEdge = {
            from: edge.source,
            to: edge.target,
            kind,
            evidence: kind === 'call' ? `${evidenceTag}+name-resolve` : evidenceTag,
            confidence,
        };
        if (uncertain) {
            irEdge.confidence_why = `the name resolved to several candidates across ${unitNoun}; only a unique-name match proves the target`;
        }
        if (typeof edge.n === 'number' && edge.n > 0) irEdge.n = edge.n;
        const sites = copySites(edge);
        if (sites) irEdge.sites = sites;
        edges.push(irEdge);
    }

    // Upstream does not emit containment edges; synthesize the ones the IR needs
    // (class/struct/namespace -> its methods and fields) from the parent chain.
    const containsSeen = new Set<string>();
    for (const [id, irNode] of kept) {
        const graphNode = byId.get(id);
        if (!graphNode || graphNode.parent === undefined) continue;
        const parent = kept.get(graphNode.parent);
        if (!parent) continue;
        if (!isContainer(parent.kind)) continue;
        const key = `${parent.id}->${id}`;
        if (containsSeen.has(key)) continue;
        containsSeen.add(key);
        edges.push({
            from: parent.id,
            to: id,
            kind: 'contains',
            evidence: evidenceTag,
            confidence: 'high',
            n: 1,
        });
    }

    const nodes = [...kept.values(), ...moduleNodes];
    const errorCount = graph.stats?.errors.length ?? 0;
    const fileCount = graph.stats?.files ?? graph.nodes.filter((node) => node.kind === 'file').length;
    const callEdges = edges.filter((edge) => edge.kind === 'call');
    const uncertainEdges = callEdges.filter((edge) => edge.confidence === 'needs-review');
    const missingModules = nodes.filter(
        (node) => node.kind !== 'module' && node.module === undefined,
    ).length;

    const unknowns: IrUnknown[] = [
        {
            what: blindSpot,
            why: `${errorCount} of ${fileCount} file(s) were not fully parsed by ${evidenceTag}; ${blindSpotWhy}`,
            layer: 'F',
        },
        {
            what: 'call targets resolved by name only',
            why: `${uncertainEdges.length} call edge(s) are needs-review: several same-named candidates matched across ${unitNoun}`,
            layer: 'F',
        },
        {
            what: 'folded symbols',
            why: `${dropped.generic} generic (${noiseLabel}), ${dropped.external} ${externalLabel} and ${dropped.thirdParty} third-party symbol(s) are counted but not drawn`,
            layer: 'F',
        },
        {
            what: 'file-level relations',
            why: `${nonSymbolEdges} ${fileEdgeKinds} edge(s) describe files, not symbols, so cfiwv-map/1 does not carry them`,
            layer: 'I',
        },
        modules
            ? {
                  what: 'module overlay is rule-based',
                  why: `${modules.modules.length} module(s) from ${modules.sourceFile ?? '.cfiwv/modules.yaml'}; ${missingModules} symbol node(s) matched no rule`,
                  layer: 'W',
              }
            : {
                  what: 'no modules.yaml',
                  why: 'this workspace has no .cfiwv/modules.yaml, so cfiwv-map/1 carries no module nodes; the W / I layers are drawn from the groups built in the chain canvas instead',
                  layer: 'W',
              },
    ];

    const stats: IrStats & { dropped: DroppedCounts } = {
        files: fileCount,
        nodes: nodes.length,
        edges: edges.length,
        calls: callEdges.length,
        uncertain: uncertainEdges.length,
        errors: errorCount,
        dropped,
    };

    const evidence: IrEvidence[] = [
        {
            cmd: `buildIR: ${evidenceTag} static parse`,
            cwd: root,
            exit: 0,
            summary: `${fileCount} file(s), ${graph.nodes.length} graph node(s) -> ${nodes.length} IR node(s), ${edges.length} IR edge(s)`,
        },
    ];

    const ir: IrDoc = {
        schema: 'cfiwv-map/1',
        subject: { what: ctx.subject, root },
        nodes,
        edges,
        unknowns,
        evidence,
        stats,
        generatedAt: new Date().toISOString(),
    };
    return { ir, assignment };
}

function copySites(edge: GraphEdge): Array<{ file: string; line: number }> | undefined {
    if (!edge.sites || edge.sites.length === 0) return undefined;
    return edge.sites.map((site) => ({ file: site.file, line: site.line }));
}
