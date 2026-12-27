// src/core/types.ts
//
// CFIWV core contract. Everything under src/core/ (and cli/) is plain Node
// logic: NO `import ... from 'vscode'` is allowed here. The extension host and
// the headless CLI both consume these types and the sibling implementations.
//
// Layers (CFIWV): V = the code itself, W = modules, I = module-to-module flow,
// F = functions inside modules, C = code (jump target).
//
// Expected API implemented by the sibling files in this directory:
//   scan.ts     collectFiles(root: string, opts?: CollectOptions): Promise<SourceFile[]>
//   facts.ts    buildFacts(opts: BuildFactsOptions): Promise<FactBundle>
//   modules.ts  loadModulesDoc(root): ModulesDoc | undefined
//               suggestModules(graph, opts): ModulesDoc
//               assignModules(graph, doc): ModuleAssignment
//   ir.ts       buildIR(graph, ctx: IrContext): { ir: IrDoc; assignment: ModuleAssignment }
//   store.ts    workspacePaths(root): WorkspacePaths
//               readConfig(root): CfiwvConfig
//               readJsonFile / writeJsonAtomic / graphCacheIsFresh / saveGraphCache / loadGraphCache
//   project.ts  projectIR(ir: IrDoc, req: ProjectRequest): Projection
//   export.ts   toDot / toMermaid / toJson  (static renderers, no vscode)
//   trail.ts    loadTrail / saveTrail / appendHop / listTrails / validateTrail  (P2)
//
// Wire-format notes (do not change casually; both runtimes and the docs depend):
//   .cfiwv/modules.yaml            schema cfiwv-modules/1   (human, committed)
//   .cfiwv/trails/<name>.trail.yaml schema cfiwv-trail/1    (human, committed)
//   .cfiwv/graph.json              schema cfiwv-map/1       (generated, gitignored)
//   webview message               type 'projection'        (see src/types.ts)

import type { GraphData, GraphNode, GraphEdge, NodeKind, EdgeKind } from '../types';
import { includeGlobs } from './languages';
import type { ParsedSource, StaticSupport, StaticVocab } from './static';

export type { GraphData, GraphNode, GraphEdge, NodeKind, EdgeKind };
export type { ParsedSource, StaticSupport, StaticVocab };

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

export type Layer = 'W' | 'I' | 'F' | 'C';

/** Layers a Projection can describe. C is a single-symbol detail view. */
export const LAYERS: readonly Layer[] = ['W', 'I', 'F', 'C'] as const;

// ---------------------------------------------------------------------------
// Module overlay (.cfiwv/modules.yaml) — the ONLY source of truth for W layer
// ---------------------------------------------------------------------------

/**
 * One module = a responsibility boundary, e.g. "runtime: worker lifecycles".
 * Matching priority when assigning a graph node: symbols > classes > files.
 * `files` accepts `*` and `**` globs; `classes` are qualified names
 * (`geo::Circle`); `symbols` may be graph node ids or qnames.
 */
export interface ModuleDef {
    id: string;
    title: string;
    responsibility?: string;
    files?: string[];
    classes?: string[];
    symbols?: string[];
    evidence?: string;
}

export interface ModulesDoc {
    schema: 'cfiwv-modules/1';
    /** What to do with nodes no rule matched: refuse to draw W, or show them grey. */
    unassigned: 'forbid' | 'allow';
    modules: ModuleDef[];
    /** Absolute path this doc was loaded from; never serialized. */
    sourceFile?: string;
}

export interface ModuleAssignment {
    /** graph node id -> module id */
    byNode: Map<string, string>;
    /** module id -> graph node ids */
    byModule: Map<string, string[]>;
    /** node ids that matched no rule (empty unless unassigned === 'forbid'). */
    unassigned: string[];
    /** One entry per node claimed by several modules / one rule hitting several ids. */
    conflicts: Diagnostic[];
}

/** A module as drawn by the W/F layer (counts, not node lists). */
export interface ModuleBox {
    id: string;
    title: string;
    responsibility?: string;
    /** number of source files whose symbols landed in this module */
    files: number;
    /** number of symbol nodes in this module */
    symbols: number;
    /** number of classes/structs in this module */
    classes: number;
}

// ---------------------------------------------------------------------------
// Facts: IR (cfiwv-map/1)
// ---------------------------------------------------------------------------

/** The kinds core knows; an adapter maps its symbols onto these words. */
export type KnownIrNodeKind =
    | 'function'
    | 'method'
    | 'class'
    | 'struct'
    | 'enum'
    | 'typedef'
    | 'field'
    | 'namespace'
    | 'module'
    | 'other';

/**
 * What an IR node may carry. Open on purpose: `kind` also arrives from human-written yaml
 * (groups.yaml annotations) and from adapters, so a word core has not heard of must not be a
 * type error — consumers treat an unknown kind as context. `buildIR` itself draws only the
 * known kinds (see `IR_KIND` in ir.ts) and drops anything else.
 */
export type IrNodeKind = KnownIrNodeKind | (string & {});

export interface IrNode {
    /** Canonical, line-free, kebab-stable: `<kind>:<relFile>[:<qname>]`, same as GraphNode.id. */
    id: string;
    kind: IrNodeKind;
    /** Which projection(s) show it. Facts are layer-tagged for downstream filters. */
    layer?: Layer;
    /** Short name (`run`). */
    name: string;
    /** Qualified name (`msd::ApplicationRuntime::Impl::run`) when known. */
    qname?: string;
    /** Repo-relative path with forward slashes; absent for module nodes. */
    file?: string;
    /** 1-based hint only — re-resolve through documentSymbol/IR before trusting it. */
    line?: number;
    endLine?: number;
    /** Module id from modules.yaml (absent when unassigned and allowed). */
    module?: string;
    /** Owning class/struct qname for methods, when derivable from the parent chain. */
    class?: string;
    signature?: string;
    /** Parent node id in the containment hierarchy (class for methods, file for top-level). */
    container?: string;
}

/**
 * call     — a call relation (the only edge the F layer draws as an arrow)
 * contains — containment/module membership (never drawn in F as a call)
 * inherits — class inheritance
 * type-use — uses a type
 * include  — file includes a header
 */
export type IrEdgeKind = 'call' | 'contains' | 'inherits' | 'type-use' | 'include';

export type IrConfidence = 'high' | 'needs-review';

export interface IrEdge {
    from: string;
    to: string;
    kind: IrEdgeKind;
    /** Where the fact came from: `tree-sitter` (static parse) | `lsp-call` | `human` | `lexical`. */
    evidence: string;
    confidence: IrConfidence;
    /** Why it is needs-review, e.g. `name matched uniquely across TUs`. */
    confidence_why?: string;
    /** Number of sites (call sites / include lines). */
    n?: number;
    sites?: Array<{ file: string; line: number }>;
}

/** A thing the analysis cannot prove. Never a TODO list; empty means "everything proved". */
export interface IrUnknown {
    what: string;
    why: string;
    layer: 'V' | 'W' | 'I' | 'F' | 'C';
}

export interface IrEvidence {
    cmd: string;
    cwd: string;
    exit: number;
    summary: string;
    out_sha256?: string;
}

export interface IrStats {
    files: number;
    nodes: number;
    edges: number;
    calls: number;
    uncertain: number;
    /** Files tree-sitter could not fully parse (macro-heavy headers etc.). */
    errors: number;
}

/** The machine-readable fact table (`cfiwv-map/1`). Renders/checks read only this. */
export interface IrDoc {
    schema: 'cfiwv-map/1';
    subject: { what: string; root: string };
    nodes: IrNode[];
    edges: IrEdge[];
    unknowns: IrUnknown[];
    evidence: IrEvidence[];
    stats: IrStats;
    generatedAt?: string;
}

/** Everything buildIR needs that is not the graph itself. */
export interface IrContext {
    /** absolute workspace root */
    root: string;
    /** human subject, e.g. repository/folder name */
    subject: string;
    /** modules.yaml, when the workspace has one; W / I no longer need it (groups.yaml drives them). */
    modules?: ModulesDoc;
    /** Include third_party/vendor symbols as nodes (default false: drop them). */
    includeThirdParty?: boolean;
    /** The adapter's words: which names are noise, what its evidence is called. */
    vocab: StaticVocab;
}

// ---------------------------------------------------------------------------
// Projections (what the webview and the static exporters consume)
// ---------------------------------------------------------------------------

export interface ProjectBudgets {
    maxModules: number;
    maxEdges: number;
    maxNodes: number;
}

export const DEFAULT_BUDGETS: ProjectBudgets = { maxModules: 24, maxEdges: 80, maxNodes: 80 };

export interface PNode {
    id: string;
    kind: IrNodeKind;
    label: string;
    module?: string;
    /** compound parent (module node -> function node) */
    parent?: string;
    file?: string;
    line?: number;
    endLine?: number;
    qname?: string;
    signature?: string;
    /** true for the projection focus symbol */
    focus?: boolean;
    /** trail overlay: 1-based hop number when this node is on the active trail */
    hop?: number;
}

export interface PEdge {
    id: string;
    from: string;
    to: string;
    /** call = a real call; aggregate = module-to-module rollup; contains = containment. */
    kind: 'call' | 'aggregate' | 'contains';
    label?: string;
    /** calls rolled into an aggregate edge */
    n?: number;
    confidence: IrConfidence;
    confidence_why?: string;
    /** aggregate edges only: share of rolled-up calls that are needs-review (0..1) */
    uncertainShare?: number;
    /** true when the UI must draw it dashed (needs-review or uncertainty) */
    dashed?: boolean;
    /** true when this hop is a sequence hop, not a call (never drawn as a call arrow) */
    sequence?: boolean;
}

export interface ProjectionMeta {
    schema: 'cfiwv-projection/1';
    layer: Layer;
    radius?: number;
    /** facts before budgeting */
    totalNodes: number;
    drawnNodes: number;
    totalEdges: number;
    drawnEdges: number;
    truncated: boolean;
    /** symbols deliberately hidden (noise classes) — surfaced in the legend, never silently dropped */
    dropped: { generic: number; external: number; thirdParty: number };
    /** W: modules.yaml missing -> projection refused */
    noModuleMap?: boolean;
    /** I: no cross-module call edges */
    noCrossModule?: boolean;
    /** F: focus symbol has no call edges in the fact table */
    noFocusCalls?: boolean;
    /** W / I: no groups.yaml (or no groups at all) -> projection refused until the user builds blocks */
    noGroupMap?: boolean;
    /** W / I: the groups level that was drawn (1 block, 2 module, 3 whole) */
    groupLevel?: number;
    /** W / I: recorded jumps whose from/to is not inside any group yet */
    ungroupedJumps?: number;
    /** needs-review share among drawn call/aggregate edges (0..1) */
    uncertainShare: number;
    generatedAt: string;
}

export interface Projection {
    type: 'projection';
    layer: Layer;
    modules: ModuleBox[];
    nodes: PNode[];
    edges: PEdge[];
    focus?: string;
    /** trail overlay: ordered hop node ids */
    path?: string[];
    /** trail overlay: node id -> 1-based hop number */
    hopIndex?: Record<string, number>;
    meta: ProjectionMeta;
    /** human-readable reason when the projection is refused (meta.no* flags set) */
    refusedReason?: string;
}

export interface ProjectRequest {
    layer: Layer;
    /** F/C: the symbol to center on (graph node id or qname). */
    focus?: string;
    /** F: hops in each direction (default 2). */
    radius?: number;
    budgets?: Partial<ProjectBudgets>;
    /** optional trail overlay (P2) */
    trail?: TrailDoc;
}

// ---------------------------------------------------------------------------
// Trails (cfiwv-trail/1) — named, replayable navigation paths
// ---------------------------------------------------------------------------

export type TrailStatus = 'draft' | 'recorded' | 'verified';

/** call/contains/data/config are static relations; sequence is a human "I looked at this next". */
export type HopKind = 'call' | 'sequence' | 'contains' | 'data' | 'config' | 'recursion';

export type HopEvidence = 'tree-sitter' | 'lsp-call' | 'lexical' | 'human' | 'unverified';

export interface TrailHop {
    /** 1-based, contiguous */
    i: number;
    /** canonical graph node id (`kind:file[:qname]`) */
    sym: string;
    /** short label for the hop badge / list */
    note?: string;
    /** REQUIRED: why this hop is worth remembering (the only non-regenerable bit) */
    why: string;
    kind?: HopKind;
    via?: { from: string; kind: HopKind; confidence: IrConfidence };
    /** True when the hop starts a new branch: the previous function does not call it. */
    root?: boolean;
    evidence?: HopEvidence;
    /** Symbol kind at record time ('file' when only the file is known). */
    symKind?: IrNodeKind | 'file';
    /** Class/struct/enum that owns the symbol, when known. */
    class?: string;
    /** Workspace-relative file of the hop (mirrors `sym`, handy for YAML readers). */
    file?: string;
    /** 1-based line at record time — a hint, never an anchor. */
    line?: number;
}

export interface TrailDoc {
    schema: 'cfiwv-trail/1';
    name: string;
    /** absolute workspace root this trail was recorded against */
    root: string;
    status: TrailStatus;
    start: string;
    hops: TrailHop[];
    unknowns?: IrUnknown[];
}

export interface TrailSummary {
    name: string;
    status: TrailStatus;
    hops: number;
    start: string;
    file: string;
}

// ---------------------------------------------------------------------------
// Diagnostics — shared by `cfiwv check`, the extension, and the docs
// ---------------------------------------------------------------------------

export type DiagnosticCode =
    // facts / modules
    | 'W-NO-MODULE-MAP'
    | 'MOD-CONFLICT'
    | 'MOD-NO-RESPONSIBILITY'
    | 'IR-SCHEMA'
    | 'IR-EDGE-DANGLING'
    | 'IR-EDGE-NO-EVIDENCE'
    | 'IR-EDGE-SUSPECT-GENERIC'
    | 'IR-NODE-FILE-MISSING'
    | 'IR-NO-UNKNOWNS'
    // projections
    | 'I-NO-CROSSMOD'
    | 'F-NO-FOCUS-CALLS'
    | 'F-SEQUENCE-ARROW'
    | 'NODE-BUDGET'
    | 'F-GENERIC-OVERFLOW'
    // trails
    | 'TRAIL-SCHEMA'
    | 'TRAIL-NO-WHY'
    | 'TRAIL-HOP-ORPHAN'
    | 'TRAIL-STALE'
    | 'TRAIL-DUP-NODE'
    | 'TRAIL-SEQUENCE-ARROW'
    | 'TRAIL-UNVERIFIED'
    // build
    | 'PARSE-INCOMPLETE'
    | 'SCAN-TRUNCATED'
    | 'SCAN-NO-FILES'
    | 'SCAN-UNREADABLE'
    | 'SCAN-FILE-TOO-LARGE';

export interface Diagnostic {
    code: DiagnosticCode;
    severity: 'error' | 'warn' | 'info';
    message: string;
    /** where it applies: a repo-relative file, a node id, a trail name, a module id */
    where?: string;
    hint?: string;
}

// ---------------------------------------------------------------------------
// Collection / facts building (headless)
// ---------------------------------------------------------------------------

export interface SourceFile {
    /** repo-relative, forward slashes */
    path: string;
    text: string;
}

export interface CollectOptions {
    /** globs, default DEFAULT_INCLUDE */
    include?: string[];
    /** globs, default DEFAULT_EXCLUDE */
    exclude?: string[];
    maxFiles?: number;
    /**
     * Per-file size cap in bytes (default DEFAULT_MAX_FILE_BYTES). A file above it is not
     * read at all and lands in `ScanResult.skipped` with reason `too-large`; `Infinity`
     * disables the guard.
     */
    maxFileBytes?: number;
    /**
     * Honour `.gitignore` rules found while walking (default true). Ignored files
     * never enter the fact table; `cfiwv include` overrides for a single path.
     */
    respectGitignore?: boolean;
}

export const DEFAULT_INCLUDE: string[] = includeGlobs();

export const DEFAULT_EXCLUDE: string[] = [
    '**/{node_modules,.git,out,build,build-*,bin,obj,dist,.cache,.cfiwv,.vscode}/**',
    '**/{third_party,thirdparty,external,vendor,deps}/**',
];

export interface FactBuildStats {
    /** files parsed during this build */
    parsed: number;
    /** files whose parse result was reused from the cache */
    reused: number;
    /** files skipped because git (or the exclude globs) ignored them */
    ignored: number;
    scanMs: number;
    parseMs: number;
    graphMs: number;
    irMs: number;
    /** Problems the build itself ran into (an empty scan, ...); empty on a healthy build. */
    warnings?: BuildWarning[];
}

export interface BuildWarning {
    code: DiagnosticCode;
    severity: 'warn';
    detail: string;
}

export interface FactBundle<Parsed extends ParsedSource = ParsedSource> {
    graph: GraphData;
    ir: IrDoc;
    assignment: ModuleAssignment;
    /** wall-clock of collect+parse+build+IR, for reporting */
    elapsedMs: number;
    /** per-file size+mtime stamps, for the next incremental build */
    stamps: Record<string, FileStamp>;
    /** parse results keyed by repo-relative path; the caller persists them */
    parsedCache: Map<string, Parsed>;
    /** how much of this build was reused from the previous cache */
    build: FactBuildStats;
    /** git state the build saw (absent outside a work tree) */
    git?: { head?: string; dirty: string[] };
}

export interface BuildFactsOptions<Parsed extends ParsedSource = ParsedSource> {
    root: string;
    /** the adapter that turns source text into facts; core has no built-in language */
    support: StaticSupport<Parsed>;
    subject?: string;
    /** explicit modules doc; when omitted loadModulesDoc(root) is used, falling back to a directory suggestion */
    modules?: ModulesDoc;
    includeThirdParty?: boolean;
    collect?: CollectOptions;
    /** parser init needs a path mapper; the CLI passes an fs-based one */
    paths: { asAbsolutePath(relativePath: string): string };
    /** parse cache, keyed by repo-relative path */
    parsedCache?: Map<string, Parsed>;
    /**
     * Incremental build: reuse `parsedCache` for every file whose size+mtime is
     * unchanged, and additionally treat `dirty` (git-reported paths) as changed.
     * Omit for a cold build.
     */
    incremental?: {
        previousStamps?: Record<string, FileStamp>;
        parsedCache?: Map<string, Parsed>;
        dirty?: string[];
        /** git state the caller already measured (stored with the cache) */
        git?: { head?: string; dirty: string[] };
    };
}

// ---------------------------------------------------------------------------
// Workspace layout (.cfiwv/) and config
// ---------------------------------------------------------------------------

export interface WorkspacePaths {
    root: string;
    cfiwvDir: string;
    graphFile: string;
    configFile: string;
    modulesFile: string;
    modulesSuggestFile: string;
    trailsDir: string;
    exportsDir: string;
    /** derived-data directory: .cfiwv/cache/ */
    cacheDir: string;
    /** persisted parse results (.cfiwv/cache/parsed.json) */
    parsedFile: string;
}

export interface CfiwvConfig {
    include?: string[];
    exclude?: string[];
    maxFiles?: number;
    /** per-file size cap in bytes; files above it are skipped, not read (default 8 MiB) */
    maxFileBytes?: number;
    unassigned?: 'forbid' | 'allow';
    includeThirdParty?: boolean;
    budgets?: Partial<ProjectBudgets>;
    /** honour .gitignore while scanning (default true) */
    respectGitignore?: boolean;
}

/** Per-file identity used by the incremental rebuild. */
export interface FileStamp {
    size: number;
    mtimeMs: number;
}

export interface GraphCache {
    schema: 'cfiwv-map/1';
    generatedAt: string;
    root: string;
    /** stable fingerprint of the scanned file set (path+size+mtime), for staleness */
    fingerprint: string;
    /** per-file stamps; older caches lack them and simply rebuild */
    files?: Record<string, FileStamp>;
    /** git state captured when the cache was written */
    git?: { head?: string; dirty?: string[] };
    /** accounting of the build that produced this cache */
    build?: FactBuildStats;
    ir: IrDoc;
}
