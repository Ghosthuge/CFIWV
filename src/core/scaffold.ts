// src/core/scaffold.ts
// `cfiwv map scaffold`: the mechanical half of `.cfiwv/groups.yaml`, derived from the IR.
//
// A map has two halves. The authored half — groups, bands, labels, notes, colours,
// rationale — only a person (or an AI reading the code) can write. The mechanical half —
// which symbol ids exist, and each one's file / kind / line / className — is already in
// the IR, so nobody should retype it: that is where hand-written YAML rots and where an
// author's tokens go.
//
// plan* is pure (dry run). apply* merges into one file: the **main** `groups.yaml` by
// default, or the `.cfiwv/maps/<x>.yaml` fragment named by `fragment`. Either way it
// never deletes, never overwrites a field that already has a value, and never copies an
// id another file owns into this one (that would make the next merged load report
// INCLUDE-DUPLICATE).
//
// The input is an IrDoc, so this stays code-agnostic: whatever adapter feeds
// `cfiwv index` can be scaffolded.

import { isGroupRef, loadFragmentDoc, loadMapDoc, updateCanvasDoc, updateFragmentDoc } from './groups';
import type { AnnotationMap, CanvasDoc, SymbolAnnotation, StoredEdge } from './groups';
import { derivedAnnotationFields } from './sym';
import type { IrDoc, IrEdge, IrNode } from './types';

/** Symbol kinds a draft is made of; `--kinds` widens it (struct / class / …). */
export const DEFAULT_SCAFFOLD_KINDS: readonly string[] = ['function', 'method'];
/** A draft is for curation, so it is capped; `--max-nodes 0` lifts the cap. */
export const DEFAULT_MAX_NODES = 400;
export const DEFAULT_MAX_EDGES = 400;

export interface ScaffoldIssue {
    code: string;
    severity: 'error' | 'warn';
    detail: string;
}

export interface MapScaffoldOptions {
    /** IR node kinds to draft; empty/undefined = {@link DEFAULT_SCAFFOLD_KINDS}. */
    kinds?: readonly string[];
    /** Only symbols whose file starts with one of these prefixes (module-by-module adoption). */
    paths?: readonly string[];
    /** 0 = unlimited. */
    maxNodes?: number;
    /** Also draft call edges between the nodes the plan keeps. */
    edges?: boolean;
    /** 0 = unlimited. */
    maxEdges?: number;
    /**
     * Draft into this `.cfiwv/maps/<x>.yaml` fragment instead of the main `groups.yaml`
     * (the include-mode S3 workflow: a module agent only ever writes its own fragment).
     * The file must already exist and carry `schema: cfiwv-fragment/1`.
     */
    fragment?: string;
}

export interface MapScaffoldPlan {
    /** Node ids no file declares yet. */
    nodes: string[];
    /** `symbols:` entries for ids that have none. */
    symbols: AnnotationMap;
    /** Mechanical fields missing from an existing, target-file-owned `symbols:` entry. */
    fills: AnnotationMap;
    /** Call edges that are not on the map yet (only with `edges`). */
    edges: StoredEdge[];
    /** Candidates the map already has — the draft is additive, so they are counted, not rewritten. */
    existing: { nodes: number; edges: number };
    /** Candidates left out, and why. */
    dropped: { nodes: number; edges: number; uncertainEdges: number; foreign: number };
    /** Every symbol kind/path the IR offered, before the caps. */
    offered: number;
    /** Root-relative POSIX path of the fragment this plan targets; absent = `groups.yaml`. */
    fragment?: string;
    issues: ScaffoldIssue[];
}

export interface MapScaffoldResult {
    written: boolean;
    added: { nodes: number; symbols: number; fills: number; edges: number };
    issues: ScaffoldIssue[];
}

/**
 * The fields of a `symbols:` entry that the id (plus the IR line) already determines.
 * `line` is deliberately not derivable from the id — ids carry no line number — so it
 * comes from the IR and is written like any other fact.
 */
export function mechanicalAnnotation(id: string, line?: number): SymbolAnnotation {
    const out: SymbolAnnotation = { ...derivedAnnotationFields(id) };
    if (typeof line === 'number' && Number.isFinite(line) && line > 0) {
        out.line = Math.trunc(line);
    }
    return out;
}

function cap(value: number | undefined, fallback: number): number {
    if (value === undefined || !Number.isFinite(value) || value < 0) {
        return fallback;
    }
    return Math.trunc(value);
}

function normalizePrefix(value: string): string {
    return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/** Deterministic order: by file, then line, then id — so two runs plan the same draft. */
function compareNodes(a: IrNode, b: IrNode): number {
    const file = (a.file ?? '').localeCompare(b.file ?? '');
    if (file !== 0) {
        return file;
    }
    const line = (a.line ?? 0) - (b.line ?? 0);
    return line !== 0 ? line : a.id.localeCompare(b.id);
}

function emptyPlan(issues: ScaffoldIssue[], fragment?: string): MapScaffoldPlan {
    return {
        nodes: [],
        symbols: {},
        fills: {},
        edges: [],
        existing: { nodes: 0, edges: 0 },
        dropped: { nodes: 0, edges: 0, uncertainEdges: 0, foreign: 0 },
        offered: 0,
        ...(fragment ? { fragment } : {}),
        issues,
    };
}

export function planMapScaffold(root: string, ir: IrDoc, options: MapScaffoldOptions = {}): MapScaffoldPlan {
    const issues: ScaffoldIssue[] = [];
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        issues.push({
            code: 'SCAFFOLD-INCLUDES-BROKEN',
            severity: 'error',
            detail: `include 组合已坏（${loaded.errors.length} 个 error，例如 ${loaded.errors[0].code}）：先跑 cfiwv map doctor`,
        });
    }
    if (loaded.doc.parseError) {
        issues.push({ code: 'SCAFFOLD-PARSE-ERROR', severity: 'error', detail: `groups.yaml 解析失败：${loaded.doc.parseError}` });
    }

    const doc = loaded.doc;
    const mainFile = loaded.sources.main;

    // `--fragment`: draft into one `.cfiwv/maps/<x>.yaml` instead of the main file. It is
    // resolved first, so an unusable target refuses with one clear issue instead of a
    // half-planned draft.
    let fragmentRel: string | undefined;
    let fragmentDoc: CanvasDoc | undefined;
    if (options.fragment !== undefined) {
        const target = loadFragmentDoc(root, options.fragment);
        if (target.error || !target.doc) {
            issues.push({
                code: 'SCAFFOLD-FRAGMENT',
                severity: 'error',
                detail: target.error ?? `fragment ${options.fragment} 不可用`,
            });
            return emptyPlan(issues);
        }
        fragmentRel = target.rel;
        fragmentDoc = target.doc;
        if (!loaded.sources.includes.includes(fragmentRel)) {
            issues.push({
                code: 'SCAFFOLD-FRAGMENT-NOT-INCLUDED',
                severity: 'warn',
                detail: `${fragmentRel} 没有被主图 includes：写进去的 id 不会出现在合并后的图里（请主 map owner 把它加进 groups.yaml 的 includes:）`,
            });
        }
    }
    /** The one file this plan may write. */
    const targetFile = fragmentRel ?? mainFile;

    const kinds = new Set(options.kinds && options.kinds.length > 0 ? options.kinds : DEFAULT_SCAFFOLD_KINDS);
    const prefixes = (options.paths ?? []).map(normalizePrefix).filter((prefix) => prefix.length > 0);
    const nodeCap = cap(options.maxNodes, DEFAULT_MAX_NODES);
    const edgeCap = cap(options.maxEdges, DEFAULT_MAX_EDGES);

    const candidates = ir.nodes
        .filter((node) => kinds.has(node.kind) && typeof node.file === 'string' && node.file.length > 0 && !isGroupRef(node.id))
        .filter((node) => prefixes.length === 0 || prefixes.some((prefix) => (node.file as string).startsWith(prefix)))
        .sort(compareNodes);

    // A fragment the main map does not include is invisible to the merged doc, so its own
    // ids have to come from the file itself — otherwise the plan would re-draft (and
    // overwrite) annotations the fragment already has.
    const ownNodes = new Set(fragmentDoc ? fragmentDoc.nodes : []);
    const ownSymbols: AnnotationMap | undefined = fragmentDoc ? fragmentDoc.symbols : undefined;

    const declared = new Set(doc.nodes);
    /** Every id that will be on the map once the plan is applied. */
    const onMap = new Set(doc.nodes);
    for (const id of ownNodes) {
        declared.add(id);
        onMap.add(id);
    }

    const nodeOwner = (id: string): string | undefined =>
        loaded.sources.nodes[id] ?? (ownNodes.has(id) ? (fragmentRel as string) : undefined);
    const symbolOwner = (id: string): string | undefined =>
        loaded.sources.symbols[id] ?? (ownSymbols && Object.prototype.hasOwnProperty.call(ownSymbols, id) ? (fragmentRel as string) : undefined);
    const annotationOf = (id: string): SymbolAnnotation | undefined => doc.symbols[id] ?? ownSymbols?.[id];

    const nodes: string[] = [];
    const symbols: AnnotationMap = {};
    const fills: AnnotationMap = {};
    let existingNodes = 0;
    let droppedNodes = 0;
    let foreignNodes = 0;

    for (const node of candidates) {
        if (fragmentRel !== undefined) {
            // An id another file declares must never be written into this fragment: the
            // merged load would report INCLUDE-DUPLICATE (or cross the ownership boundary).
            const nodeFile = nodeOwner(node.id);
            const symbolFile = symbolOwner(node.id);
            const foreign =
                (nodeFile !== undefined && nodeFile !== targetFile) || (symbolFile !== undefined && symbolFile !== targetFile);
            if (foreign) {
                if (declared.has(node.id)) {
                    existingNodes += 1;
                } else {
                    foreignNodes += 1;
                }
                continue;
            }
        }
        if (declared.has(node.id)) {
            existingNodes += 1;
        } else if (nodeCap === 0 || nodes.length < nodeCap) {
            nodes.push(node.id);
            onMap.add(node.id);
        } else {
            droppedNodes += 1;
            continue;
        }
        const mechanical = mechanicalAnnotation(node.id, node.line);
        const current = annotationOf(node.id);
        if (!current) {
            symbols[node.id] = mechanical;
            continue;
        }
        // Another file owns this annotation: writing it here would duplicate the id.
        const owner = symbolOwner(node.id);
        if (owner !== undefined && owner !== targetFile) {
            continue;
        }
        const missing: SymbolAnnotation = {};
        for (const [key, value] of Object.entries(mechanical)) {
            if (current[key as keyof SymbolAnnotation] === undefined) {
                (missing as Record<string, unknown>)[key] = value;
            }
        }
        if (Object.keys(missing).length > 0) {
            fills[node.id] = missing;
        }
    }

    const edges: StoredEdge[] = [];
    let existingEdges = 0;
    let droppedEdges = 0;
    let uncertainEdges = 0;
    if (options.edges) {
        const seen = new Set(doc.edges.map((edge) => `${edge.from}\u0000${edge.to}`));
        const calls = ir.edges
            .filter((edge) => edge.kind === 'call' && edge.from !== edge.to)
            .sort((a, b) => (a.from === b.from ? a.to.localeCompare(b.to) : a.from.localeCompare(b.from)));
        for (const edge of calls) {
            if (!onMap.has(edge.from) || !onMap.has(edge.to)) {
                continue;
            }
            const key = `${edge.from}\u0000${edge.to}`;
            if (seen.has(key)) {
                existingEdges += 1;
                continue;
            }
            // The map records relationships a person stands behind; a needs-review call is
            // reported, never drafted.
            if (edge.confidence !== 'high') {
                uncertainEdges += 1;
                continue;
            }
            if (edgeCap > 0 && edges.length >= edgeCap) {
                droppedEdges += 1;
                continue;
            }
            seen.add(key);
            const drafted: StoredEdge = { from: edge.from, to: edge.to };
            // A machine having seen a call site is not a human having verified it: record
            // where the call was seen (`evidence`) and leave `kind` unset, so flipping the
            // edge to `confirmed` stays a deliberate act by the checker.
            const site = Array.isArray(edge.sites) ? edge.sites[0] : undefined;
            if (
                site
                && typeof site.file === 'string'
                && site.file.trim().length > 0
                && typeof site.line === 'number'
                && Number.isFinite(site.line)
                && site.line > 0
            ) {
                drafted.evidence = `${site.file.trim()}:${Math.trunc(site.line)}`;
            }
            edges.push(drafted);
        }
    }

    return {
        nodes,
        symbols,
        fills,
        edges,
        existing: { nodes: existingNodes, edges: existingEdges },
        dropped: { nodes: droppedNodes, edges: droppedEdges, uncertainEdges, foreign: foreignNodes },
        offered: candidates.length,
        ...(fragmentRel ? { fragment: fragmentRel } : {}),
        issues,
    };
}

/**
 * Merge a plan into its target file — `.cfiwv/groups.yaml`, or the fragment the plan
 * names. `write: false` is the dry run the CLI uses by default; with `write: true` an
 * error issue (broken includes, unusable fragment) refuses instead of writing.
 */
export function applyMapScaffold(root: string, plan: MapScaffoldPlan, write: boolean): MapScaffoldResult {
    const added = {
        nodes: plan.nodes.length,
        symbols: Object.keys(plan.symbols).length,
        fills: Object.keys(plan.fills).length,
        edges: plan.edges.length,
    };
    if (!write || plan.issues.some((issue) => issue.severity === 'error')) {
        return { written: false, added, issues: plan.issues };
    }
    let changed = false;
    const mutate = (doc: CanvasDoc): boolean => {
        for (const id of plan.nodes) {
            if (!doc.nodes.includes(id)) {
                doc.nodes.push(id);
                changed = true;
            }
        }
        for (const [sym, value] of Object.entries(plan.symbols)) {
            doc.symbols[sym] = { ...(doc.symbols[sym] ?? {}), ...value };
            changed = true;
        }
        for (const [sym, patch] of Object.entries(plan.fills)) {
            const current = doc.symbols[sym];
            if (!current) {
                continue;
            }
            doc.symbols[sym] = { ...current, ...patch };
            changed = true;
        }
        for (const edge of plan.edges) {
            if (doc.edges.some((existing) => existing.from === edge.from && existing.to === edge.to)) {
                continue;
            }
            // Copy the whole drafted edge, not just from/to: dropping `evidence` here would
            // throw away the call site the plan just recorded.
            doc.edges.push({ ...edge });
            changed = true;
        }
        return changed;
    };
    if (plan.fragment) {
        updateFragmentDoc(root, plan.fragment, mutate);
    } else {
        updateCanvasDoc(root, mutate);
    }
    return { written: changed, added, issues: plan.issues };
}

export interface EvidenceBackfillResult {
    written: boolean;
    filled: number;
    skipped: number;
    notFound: number;
}

/**
 * Backfill missing evidence on confirmed edges from the IR.
 * For each edge with kind=confirmed but no evidence, look up the call in the IR
 * and write the call site as evidence. Does not change edges that already have evidence.
 */
export function backfillEdgeEvidence(root: string, ir: IrDoc, write: boolean): EvidenceBackfillResult {
    const loaded = loadMapDoc(root);
    const doc = loaded.doc;

    // Build a lookup from the IR: "from->to" -> edge
    const irLookup = new Map<string, IrEdge>();
    for (const edge of ir.edges) {
        if (edge.kind === 'call' && edge.confidence === 'high') {
            irLookup.set(`${edge.from}\u0000${edge.to}`, edge);
        }
    }

    let filled = 0;
    let skipped = 0;
    let notFound = 0;

    for (const edge of doc.edges) {
        if (edge.kind !== 'confirmed') continue;
        if (typeof edge.evidence === 'string' && edge.evidence.trim().length > 0) {
            skipped++;
            continue;
        }
        const key = `${edge.from}\u0000${edge.to}`;
        const irEdge = irLookup.get(key);
        if (!irEdge) {
            notFound++;
            continue;
        }
        const site = Array.isArray(irEdge.sites) ? irEdge.sites[0] : undefined;
        if (site && typeof site.file === 'string' && site.file.trim().length > 0
            && typeof site.line === 'number' && Number.isFinite(site.line) && site.line > 0) {
            filled++;
            if (write) {
                edge.evidence = `${site.file.trim()}:${Math.trunc(site.line)}`;
            }
        } else {
            notFound++;
        }
    }

    if (write && filled > 0) {
        updateCanvasDoc(root, (d) => {
            // Re-apply the evidence we found (the doc reference may differ)
            for (const edge of d.edges) {
                if (edge.kind !== 'confirmed') continue;
                if (typeof edge.evidence === 'string' && edge.evidence.trim().length > 0) continue;
                const key = `${edge.from}\u0000${edge.to}`;
                const irEdge = irLookup.get(key);
                if (!irEdge) continue;
                const site = Array.isArray(irEdge.sites) ? irEdge.sites[0] : undefined;
                if (site && typeof site.file === 'string' && site.file.trim().length > 0
                    && typeof site.line === 'number' && Number.isFinite(site.line) && site.line > 0) {
                    edge.evidence = `${site.file.trim()}:${Math.trunc(site.line)}`;
                }
            }
            return true;
        });
    }

    return { written: write && filled > 0, filled, skipped, notFound };
}
