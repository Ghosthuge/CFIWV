// src/core/groups.ts
// The grouping tree: blocks (level 1) group functions, modules (level 2) group
// blocks, the whole (level 3) groups modules. This is the CFIWV I/W layer grown
// by hand on top of a real exploration trail — nothing here is guessed from code.
//
// Layering rule: pure Node, no `vscode` import. The file lives next to the trails
// in `.cfiwv/groups.yaml` and is meant to be committed with the project.
//
// The file is also the canvas' data layer (S1): besides the grouping tree it
// keeps the explicitly attached function anchors (`nodes:`), their annotations
// (`symbols:`) and the edges the user drew by hand (`edges:`). Every writer here
// reads the old file first and only replaces the section it owns, so a save from
// one surface never eats the other sections (or unknown future keys).

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { derivedAnnotationFields, leafQName } from './sym';
import { expandAliases, loadAliases, rootOfCfiwvFile } from './alias';
import { isModuleRole, isRelationFlow, type ModuleRole, type RelationFlow } from './diagramSemantics';
import { applyDerivedLevels } from './levels';
import {
    parseDecisions,
    parseRequirements,
    type Decision,
    type Requirement,
} from './requirements';

/** `<root>/.cfiwv/groups.yaml` — the canvas document (groups, anchors, edges). */
export function groupsPath(root: string): string {
    return path.join(root, '.cfiwv', 'groups.yaml');
}

/**
 * Legacy shape of the document: schema + the two sections the old chain layer
 * wrote. Every section is optional because old files and hand edits may carry
 * any subset; readers sanitise each one separately.
 */
interface GroupsDoc {
    schema?: string;
    symbols?: unknown;
    groups?: unknown;
}

/** 1 = block (functions), 2 = module (blocks), 3 = whole (modules). */
export type GroupLevel = number;

export const GROUP_PREFIX = 'group:';

/** `schema:` of `.cfiwv/groups.yaml`. */
export const GROUPS_SCHEMA = 'cfiwv-groups/1';

/** Which side of a node box an edge leaves from / arrives at. */
export type HandleSide = 't' | 'r' | 'b' | 'l';

export function isHandleSide(value: unknown): value is HandleSide {
    return value === 't' || value === 'r' || value === 'b' || value === 'l';
}

export const ARCH_LAYERS = ['host', 'feature', 'support'] as const;
export type ArchLayer = (typeof ARCH_LAYERS)[number];

export function isArchLayer(value: unknown): value is ArchLayer {
    return typeof value === 'string' && (ARCH_LAYERS as readonly string[]).includes(value);
}

/**
 * How far one module/构件 has landed: `design` = 只画了设计, `impl` = 代码写了,
 * `verified` = 核对过。Optional and per group, because `mode:` is whole-file
 * granularity and cannot say "this module is written, that one is not".
 */
export const GROUP_STATUSES = ['design', 'impl', 'verified'] as const;
export type GroupStatus = (typeof GROUP_STATUSES)[number];

export function isGroupStatus(value: unknown): value is GroupStatus {
    return typeof value === 'string' && (GROUP_STATUSES as readonly string[]).includes(value);
}

/** Chinese titles of the legacy (no `bands:`) three bands. */
export const LEGACY_BAND_TITLES: Record<ArchLayer, string> = {
    host: '宿主层',
    feature: '功能层',
    support: '支撑层',
};

/**
 * One authored L2 band (top-level `bands:` in `.cfiwv/groups.yaml`). Bands are the
 * project's own vertical bands; absent `bands:` keeps the legacy host/feature/support.
 *
 * `order` is a display hint: bands with a numeric order are shown first (ascending),
 * the remaining bands follow in declaration order ({@link sortBands}).
 */
export interface BandDef {
    id: string;
    title: string;
    order?: number;
    /** Optional CSS colour; otherwise the canvas uses its band palette by declaration order. */
    color?: string;
    /** Free-form: what this band is for (docs; never rendered as a card). */
    description?: string;
}

/** True when the document declares its own bands; absent = the legacy three bands. */
export function isCustomBands(doc: { bands?: BandDef[] }): boolean {
    return doc.bands !== undefined;
}

/** The authored bands in display order, or undefined for a legacy (three-band) map. */
export function declaredBands(doc: { bands?: BandDef[] }): BandDef[] | undefined {
    return doc.bands === undefined ? undefined : sortBands(doc.bands);
}

/**
 * Display order: explicit `order` ascending (ties by declaration), then bands without an
 * order in declaration order. A missing/invalid order never reshuffles the rest.
 */
export function sortBands(bands: readonly BandDef[]): BandDef[] {
    return bands
        .map((band, index) => ({ band, index, ordered: typeof band.order === 'number' && Number.isFinite(band.order) }))
        .sort((a, b) => {
            if (a.ordered !== b.ordered) {
                return a.ordered ? -1 : 1;
            }
            if (a.ordered && b.ordered) {
                const delta = (a.band.order as number) - (b.band.order as number);
                if (delta !== 0) {
                    return delta;
                }
            }
            return a.index - b.index;
        })
        .map((entry) => entry.band);
}

/**
 * The band a module belongs to: the new `band:` field, or `layer:` kept as a
 * one-version alias. For a legacy map (no `bands:`) the band is the layer value itself.
 */
export function groupBandId(group: GroupBox): string | undefined {
    return group.band ?? group.layer;
}

export interface GroupBox {
    role?: ModuleRole;
    id: string;
    title: string;
    /**
     * Height above the leaves: 0 for an unmeasurable group, otherwise what the tree gives
     * it. Derived at load time — see {@link applyDerivedLevels}.
     */
    level: GroupLevel;
    /** What the file declared, kept so the checker can report a disagreement. */
    declaredLevel?: GroupLevel;
    /** Symbol ids (level 1) or `group:<id>` references (level 2/3). */
    members: string[];
    color?: string;
    /** Free-form notes: what this box does / why it exists (max 500 chars). */
    description?: string;
    /**
     * Band of an L2 module when the map declares top-level `bands:`. `layer` is kept as a
     * one-version alias; when both are written they must agree (BAND-CONFLICT).
     */
    band?: string;
    /** Legacy whole-view band for L2 modules: host | feature | support. */
    layer?: string;
    /** L1, design mode: what this step promises (input -> output / failure). */
    contract?: string;
    /** L2, design mode: the only ways others may use this module. */
    interfaces?: string;
    /** L2, design mode: what this module deliberately does not do. */
    nonGoals?: string;
    /** Optional per-group landing state: design | impl | verified (absent = 未标注). */
    status?: GroupStatus;
    /**
     * L2 (design mode): the requirement ids this module is responsible for. This is the
     * only requirement -> architecture edge the checker can verify, so it is checked
     * against `requirements:` (REQ-UNKNOWN) and drives REQ-UNMAPPED.
     */
    satisfies?: string[];
}

/**
 * Human-authored overrides for one symbol node. Empty means "use the default".
 * `className` / `file` / `line` / `kind` are filled when the user attaches the
 * function in the canvas; they are optional so older files stay readable.
 */
export interface SymbolAnnotation {
    label?: string;
    note?: string;
    color?: string;
    /** Owning class, e.g. `ns::Cls` (filled when the function was attached). */
    className?: string;
    /** Workspace-relative file of the anchor. */
    file?: string;
    /** 1-based line of the function definition. */
    line?: number;
    /** `function` or `method`. */
    kind?: string;
    /** Semantic kind for non-code objects rendered on the same canvas. */
    evidenceKind?: EvidenceKind;
}

/** Evidence kinds share the normal node/edge/scene machinery without becoming functions. */
export const EVIDENCE_KINDS = ['data', 'report', 'ref', 'claim', 'evidence'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export type AnnotationMap = Record<string, SymbolAnnotation>;

/** One hand-drawn edge between two symbols (or, at the model level, groups). */
export interface StoredEdge {
    flow?: RelationFlow;
    from: string;
    to: string;
    label?: string;
    kind?: 'manual' | 'confirmed';
    color?: string;
    /** Port the edge leaves from; absent means the renderer default (`r`). */
    fromHandle?: HandleSide;
    /** Port the edge arrives at; absent means the renderer default (`l`). */
    toHandle?: HandleSide;
    /** Why this relationship exists (design mode; max 300 chars). */
    rationale?: string;
    /**
     * The `file:line` that proves this relationship, e.g.
     * `drivers/pci/controller/dwc/pcie-dw-rockchip.c:812`.
     *
     * `kind: confirmed` is a claim a checker can verify, so it requires this field
     * (EDGE-CONFIRMED-NO-EVIDENCE). A machine having seen a call site is not a human
     * having verified it, so `map scaffold` fills this and leaves `kind` alone: flipping
     * to `confirmed` stays a deliberate act.
     */
    evidence?: string;
}

/**
 * A write refused because it would cross the include ownership boundary (editing
 * fragment-owned content from the canvas) or because the include composition is
 * currently broken. The canvas turns it into a toast instead of silently writing.
 */
export class MapWriteError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'MapWriteError';
    }
}

/** Everything `.cfiwv/groups.yaml` can carry, in one read. */
export interface CanvasDoc {
    /** Workspace-only concepts and source walkthroughs. Parsed at the workbench boundary. */
    knowledge?: unknown;
    schema: string;
    /** The one-sentence L3 answer shown above the architecture view. */
    summary?: string;
    /**
     * `design`: the map exists before the code (L0 may be empty, no file:line yet).
     * `evidence`: the map is backed by code (the default when absent).
     */
    mode?: 'design' | 'evidence';
    /**
     * Authored architecture profile (`plugin` / `service` / `library` / `pipeline` /
     * `monolith`). The checker already reads this key; keeping it on the document lets
     * the MCP node context say how the map is meant to be read without re-parsing the file.
     */
    profile?: string;
    /**
     * Declared L2 bands (`.cfiwv/groups.yaml` top-level `bands:`). Absent = the legacy
     * three bands host/feature/support; present = this project's own bands, and every
     * L2 module must name one (`band:`, or `layer:` as a one-version alias).
     */
    bands?: BandDef[];
    /**
     * Scope: limit budget checks to specific paths (for subsystem diagrams).
     */
    scope?: { paths: string[]; reason?: string };
    /**
     * Budget override: suppress budget warnings when actual count equals declared value.
     */
    budget_override?: { reason?: string; roots?: number; leafGroups?: number; l0?: number; edge?: number };
    /**
     * The git commit(s) the map was last verified against.
     *
     * A plain string is the root repo's commit (backward compatible); the object form maps a
     * repo path relative to `--code` (`'.'` for the root repo) to its commit, for multi-repo
     * trees. Values are only *shaped* here — every consumer must still run them through
     * `isValidCommit()` before handing them to git.
     */
    verified_at?: string | Record<string, string>;
    /** Set when the file exists but cannot be parsed: the canvas shows it instead of "empty". */
    parseError?: string;
    /** Explicitly attached function anchors — the L0 node source. */
    nodes: string[];
    symbols: AnnotationMap;
    groups: GroupBox[];
    edges: StoredEdge[];
    /**
     * Project requirements (top-level `requirements:`; main file only). Absent = the map
     * does not track requirements, which is still a legal map.
     */
    requirements?: Requirement[];
    /**
     * Architecture decision records (top-level `decisions:`; main file only).
     */
    decisions?: Decision[];
    /**
     * Load-time provenance from {@link loadMapDoc} (never serialized to YAML): which
     * file declared each id. Writers use it to decide what `groups.yaml` owns, so a
     * save can never copy fragment content into the main file.
     */
    mapSources?: MapSources;
}

/** Marker for a member that references another group instead of a symbol. */
export function isGroupRef(member: string): boolean {
    return member.startsWith(GROUP_PREFIX);
}

export function groupRefId(member: string): string {
    return member.startsWith(GROUP_PREFIX) ? member.slice(GROUP_PREFIX.length) : member;
}

export function makeGroupRef(id: string): string {
    return `${GROUP_PREFIX}${id}`;
}

/** The alias table of the workspace that owns `file`, or an empty one. */
function aliasTableFor(file: string): Map<string, string> {
    const root = rootOfCfiwvFile(file);
    return root ? loadAliases(root).table : new Map<string, string>();
}

function readDoc(file: string): GroupsDoc | undefined {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
    try {
        const parsed = yaml.load(text);
        return parsed && typeof parsed === 'object' ? (expandAliases(parsed, aliasTableFor(file)) as GroupsDoc) : undefined;
    } catch {
        return undefined;
    }
}

/** The raw parsed YAML object, so writers can preserve keys they do not touch. */
function readRawDoc(file: string): Record<string, unknown> | undefined {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
    try {
        const parsed = yaml.load(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return undefined;
        }
        return expandAliases(parsed, aliasTableFor(file)) as Record<string, unknown>;
    } catch {
        return undefined;
    }
}

function sanitizeMember(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

/** `satisfies:` on a group: requirement ids, deduped, declaration order kept. */
function parseSatisfies(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        const id = sanitizeMember(item);
        if (id && !seen.has(id)) {
            seen.add(id);
            out.push(id);
        }
    }
    return out;
}

function textField(record: Record<string, unknown>, key: string, cap: number): string | undefined {
    const value = record[key];
    if (typeof value !== 'string') {
        return undefined;
    }
    const text = value.trim().slice(0, cap);
    return text.length > 0 ? text : undefined;
}

/** Trim an edge `evidence` value (`file:line`); empty means "no evidence". */
function sanitizeEvidence(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const text = value.trim().slice(0, 300);
    return text.length > 0 ? text : undefined;
}

function parseGroupBoxes(raw: unknown, issues?: MapDocIssue[]): GroupBox[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: GroupBox[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const record = item as Record<string, unknown>;
        const id = sanitizeMember(record.id);
        if (!id) {
            continue;
        }
        // `level` is derived from the tree once the whole document is merged, so an absent
        // or unusable value must not drop the group: that is the silent-loss failure mode
        // the checker is supposed to report, not hide.
        const rawLevel = Number(record.level);
        const declared = Number.isInteger(rawLevel) && rawLevel >= 1 ? rawLevel : undefined;
        const members = Array.isArray(record.members)
            ? record.members.map(sanitizeMember).filter((value): value is string => value !== undefined)
            : [];
        const box: GroupBox = {
            id,
            title: typeof record.title === 'string' && record.title.trim().length > 0 ? record.title.trim() : id,
            level: declared ?? 0,
            members,
        };
        if (declared !== undefined) {
            box.declaredLevel = declared;
        }
        if (typeof record.color === 'string' && record.color.trim().length > 0) {
            box.color = record.color.trim();
        }
        if (typeof record.description === 'string' && record.description.trim().length > 0) {
            box.description = record.description.trim().slice(0, 500);
        }
        if (typeof record.band === 'string' && record.band.trim().length > 0) {
            // Keep the raw value: the checker reports unknown bands instead of dropping them.
            box.band = record.band.trim().slice(0, 32);
        }
        if (typeof record.layer === 'string' && record.layer.trim().length > 0) {
            // Keep the raw value: the checker reports invalid bands instead of silently dropping.
            box.layer = record.layer.trim().slice(0, 32);
        }
        const contract = textField(record, 'contract', 500);
        if (contract) {
            box.contract = contract;
        }
        const interfaces = textField(record, 'interfaces', 500);
        if (interfaces) {
            box.interfaces = interfaces;
        }
        if (isModuleRole(record.role)) box.role = record.role;
        const nonGoals = textField(record, 'nonGoals', 500);
        if (nonGoals) {
            box.nonGoals = nonGoals;
        }
        // `status` is an enum: anything else is a typo, so it is reported (when a caller
        // collects issues) and dropped instead of silently becoming "未标注".
        if (record.status !== undefined && record.status !== null) {
            const rawStatus = typeof record.status === 'string' ? record.status.trim() : record.status;
            if (isGroupStatus(rawStatus)) {
                box.status = rawStatus;
            } else {
                issues?.push({
                    code: 'GROUP-STATUS-UNKNOWN',
                    severity: 'warn',
                    detail: `group:${id} 的 status「${String(rawStatus)}」不是 ${GROUP_STATUSES.join(' / ')}，已忽略`,
                });
            }
        }
        const satisfies = parseSatisfies(record.satisfies);
        if (satisfies.length > 0) {
            box.satisfies = satisfies;
        }
        out.push(box);
    }
    return out;
}

/** Read the grouping tree; broken or partial entries are dropped, never fatal. */
export function loadGroups(root: string): GroupBox[] {
    const doc = readDoc(groupsPath(root));
    return applyDerivedLevels(parseGroupBoxes(doc?.groups));
}

/**
 * Write the grouping tree, preserving `symbols:`, `nodes:`, `edges:` and unknown
 * keys. Atomic: tmp file + rename, so a crashed write never leaves half a YAML file.
 */
export function saveGroups(root: string, groups: GroupBox[], options?: { sources?: MapSources }): void {
    const file = groupsPath(root);
    // The canvas hands in the merged group list. Fragment-owned groups are edited
    // in their own `maps/*.yaml` by the module owner: copying them into groups.yaml
    // would duplicate their ids on the next load, so the main file only keeps its
    // own groups (plus groups the user just created). `sources` is the snapshot the
    // canvas captured when it loaded, so a fragment deleted in the meantime still
    // cannot leak its groups into the main file.
    const sources = writeSources(root, options?.sources, '保存分组');
    const owned = groups.filter((group) => mainOwned(sources, sources.groups[group.id]));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const existing = readDoc(file);
    const doc: Record<string, unknown> = {
        ...((existing ?? {}) as Record<string, unknown>),
        schema: existing?.schema || GROUPS_SCHEMA,
    };
    if (owned.length > 0) {
        doc.groups = cleanGroups(owned);
    } else {
        delete doc.groups;
    }
    const text = yaml.dump(doc, { lineWidth: 200, noRefs: true, sortKeys: false });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
}

function cleanGroups(groups: GroupBox[]): GroupBox[] {
    return groups.map((group) => {
        const clean: GroupBox = {
            id: group.id,
            title: group.title,
            level: group.level,
            members: [...group.members],
        };
        if (group.color) {
            clean.color = group.color;
        }
        if (group.description) {
            clean.description = group.description;
        }
        if (group.band) {
            clean.band = group.band;
        }
        if (group.layer) {
            clean.layer = group.layer;
        }
        if (group.contract) {
            clean.contract = group.contract;
        }
        if (group.interfaces) {
            clean.interfaces = group.interfaces;
        }
        if (group.role) clean.role = group.role;
        if (group.nonGoals) {
            clean.nonGoals = group.nonGoals;
        }
        // Absent status stays absent: an unlabelled group must not gain a value on save.
        if (group.status) {
            clean.status = group.status;
        }
        if (group.satisfies && group.satisfies.length > 0) {
            clean.satisfies = [...group.satisfies];
        }
        return clean;
    });
}

/** Serialise requirements for a canvas write (authored fields only, stable order). */
function cleanRequirements(requirements: Requirement[]): Requirement[] {
    return requirements.map((requirement) => {
        const clean: Requirement = { id: requirement.id, text: requirement.text };
        if (requirement.type) {
            clean.type = requirement.type;
        }
        if (requirement.priority) {
            clean.priority = requirement.priority;
        }
        if (requirement.acceptance) {
            clean.acceptance = requirement.acceptance;
        }
        if (requirement.status) {
            clean.status = requirement.status;
        }
        return clean;
    });
}

/** Serialise decisions for a canvas write. */
function cleanDecisions(decisions: Decision[]): Decision[] {
    return decisions.map((decision) => {
        const clean: Decision = { id: decision.id };
        if (decision.title) {
            clean.title = decision.title;
        }
        if (decision.context) {
            clean.context = decision.context;
        }
        if (decision.decision) {
            clean.decision = decision.decision;
        }
        if (decision.alternatives) {
            clean.alternatives = decision.alternatives;
        }
        if (decision.consequences) {
            clean.consequences = decision.consequences;
        }
        if (decision.status) {
            clean.status = decision.status;
        }
        return clean;
    });
}

// ---------------------------------------------------------------------------
// Canvas data layer: nodes (attached anchors) + edges (hand-drawn) + symbols.
// ---------------------------------------------------------------------------

function cleanSymbols(map: AnnotationMap): AnnotationMap {
    const out: AnnotationMap = {};
    for (const [sym, value] of Object.entries(map)) {
        const key = sym.trim();
        if (!key) {
            continue;
        }
        const clean = sanitizeAnnotation(value);
        if (clean) {
            out[key] = elideDerived(key, clean);
        }
    }
    return out;
}

function cleanEdges(edges: StoredEdge[]): StoredEdge[] {
    return edges.map((edge) => {
        const clean: StoredEdge = { from: edge.from, to: edge.to };
        if (edge.flow) clean.flow = edge.flow;
        if (edge.label) {
            clean.label = edge.label;
        }
        if (edge.kind) {
            clean.kind = edge.kind;
        }
        if (edge.color) {
            clean.color = edge.color;
        }
        if (edge.fromHandle) {
            clean.fromHandle = edge.fromHandle;
        }
        if (edge.toHandle) {
            clean.toHandle = edge.toHandle;
        }
        if (edge.rationale) {
            clean.rationale = edge.rationale;
        }
        // Parser and cleaner must stay in step: a field only one of them knows is
        // silently dropped on the next canvas save.
        if (edge.evidence) {
            clean.evidence = edge.evidence;
        }
        return clean;
    });
}

function parseEdge(value: unknown): StoredEdge | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    const from = sanitizeMember(record.from);
    const to = sanitizeMember(record.to);
    if (!from || !to || from === to) {
        return undefined;
    }
    const edge: StoredEdge = { from, to };
    if (isRelationFlow(record.flow)) edge.flow = record.flow;
    const label = sanitizeMember(record.label);
    if (label) {
        edge.label = label;
    }
    const color = sanitizeMember(record.color);
    if (color) {
        edge.color = color;
    }
    const rationale = textField(record, 'rationale', 300);
    if (rationale) {
        edge.rationale = rationale;
    }
    const evidence = textField(record, 'evidence', 300);
    if (evidence) {
        edge.evidence = evidence;
    }
    if (record.kind === 'manual' || record.kind === 'confirmed') {
        edge.kind = record.kind;
    }
    if (isHandleSide(record.fromHandle)) {
        edge.fromHandle = record.fromHandle;
    }
    if (isHandleSide(record.toHandle)) {
        edge.toHandle = record.toHandle;
    }
    return edge;
}

/** Trailing colons a hand-written `symbols:` key sometimes carries (`fn:a.c:run:`). */
function stripSymbolKeyColons(key: string): string {
    return key.replace(/:+$/, '');
}

/**
 * Read `symbols:` with the node-id spelling normalised.
 *
 * A key written as `function:a.c:run:` is not the same string as the `nodes:` entry
 * `function:a.c:run`, so `doc.symbols[node]` misses it, `SYMBOL-MISSING` fires and
 * `cfiwv context node` says the node is not on the map. Normalising once at load makes
 * both spellings resolve. When the same file already carries the normalised key, both
 * keys are kept as written: silently dropping one would lose author data.
 */
function parseSymbols(raw: unknown, issues?: MapDocIssue[]): AnnotationMap {
    const out: AnnotationMap = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return out;
    }
    const entries = Object.entries(raw as Record<string, unknown>);
    const exactKeys = new Set(entries.map(([key]) => key.trim()).filter((key) => key.length > 0));
    for (const [rawKey, value] of entries) {
        const key = rawKey.trim();
        if (key.length === 0) {
            continue;
        }
        const annotation: SymbolAnnotation = sanitizeAnnotation(value as SymbolAnnotation) ?? {};
        const normalized = stripSymbolKeyColons(key);
        let target = normalized.length > 0 ? normalized : key;
        if (target !== key) {
            if (exactKeys.has(target) || out[target] !== undefined) {
                // Keep both spellings: the author wrote two entries; merging them would
                // silently pick one annotation over the other.
                issues?.push({
                    code: 'SYMBOL-KEY-COLON',
                    severity: 'warn',
                    detail: `symbols 的 key「${key}」带尾冒号，但「${target}」也已存在（两个 key 都保留；建议合并成一个）`,
                });
                target = key;
            } else {
                issues?.push({
                    code: 'SYMBOL-KEY-COLON',
                    severity: 'warn',
                    detail: `symbols 的 key「${key}」带尾冒号，已按「${target}」读取（去掉尾冒号，和 nodes 写法保持一致）`,
                });
            }
        }
        const filled = fillDerivedFields(target, annotation);
        if (Object.keys(filled).length > 0) {
            out[target] = filled;
        }
    }
    return out;
}

function canvasDocFromRaw(raw: Record<string, unknown>, issues?: MapDocIssue[]): CanvasDoc {
    const schema = typeof raw.schema === 'string' && raw.schema.trim().length > 0 ? raw.schema.trim() : GROUPS_SCHEMA;
    const summary =
        typeof raw.summary === 'string' && raw.summary.trim().length > 0 ? raw.summary.trim().slice(0, 200) : undefined;
    const profile =
        typeof raw.profile === 'string' && raw.profile.trim().length > 0 ? raw.profile.trim().slice(0, 32) : undefined;

    const nodes: string[] = [];
    if (Array.isArray(raw.nodes)) {
        const seen = new Set<string>();
        for (const item of raw.nodes) {
            const node = sanitizeMember(item);
            if (node && !seen.has(node)) {
                seen.add(node);
                nodes.push(node);
            }
        }
    }

    const symbols = parseSymbols(raw.symbols, issues);

    const edges: StoredEdge[] = [];
    if (Array.isArray(raw.edges)) {
        const seen = new Set<string>();
        for (const item of raw.edges) {
            const edge = parseEdge(item);
            if (!edge) {
                continue;
            }
            // Same from+to is the same edge: a hand-edited duplicate must not
            // become two drawn edges with the same id.
            const key = `${edge.from}\u0000${edge.to}`;
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            edges.push(edge);
        }
    }

    const bands = parseBands(raw.bands);
    const scope = raw.scope && typeof raw.scope === 'object' && !Array.isArray(raw.scope)
        ? { paths: Array.isArray((raw.scope as any).paths) ? (raw.scope as any).paths : undefined, reason: typeof (raw.scope as any).reason === 'string' ? (raw.scope as any).reason : undefined }
        : undefined;
    const budgetOverride = raw.budget_override && typeof raw.budget_override === 'object' && !Array.isArray(raw.budget_override)
        ? raw.budget_override as Record<string, unknown>
        : undefined;
    const verifiedAt = parseVerifiedAt(raw.verified_at);
    return {
        schema,
        ...(summary ? { summary } : {}),
        ...(raw.mode === 'design' || raw.mode === 'evidence' ? { mode: raw.mode } : {}),
        ...(profile ? { profile } : {}),
        ...(bands !== undefined ? { bands } : {}),
        ...(scope && scope.paths ? { scope } : {}),
        ...(budgetOverride ? { budget_override: budgetOverride } : {}),
        ...(verifiedAt !== undefined ? { verified_at: verifiedAt } : {}),
        nodes,
        symbols,
        groups: parseGroupBoxes(raw.groups, issues),
        edges,
        ...(raw.requirements !== undefined ? { requirements: parseRequirements(raw.requirements) } : {}),
        ...(raw.decisions !== undefined ? { decisions: parseDecisions(raw.decisions) } : {}),
        ...(raw.knowledge !== undefined ? { knowledge: raw.knowledge } : {}),
    };
}

/**
 * Parse top-level `verified_at:`. Only the *shape* is normalised here (string stays a
 * string, an object keeps its string-valued entries); whether a value is a usable commit
 * hash is decided by `isValidCommit()` in `src/core/git.ts`, right before it would ever
 * reach a git command line. Drift detection treats an unusable value exactly like an absent
 * one (`unstamped`), so a typo degrades to "never verified" rather than to a wrong baseline —
 * `cfiwv map schema` is what rejects the malformed value outright.
 */
function parseVerifiedAt(raw: unknown): string | Record<string, string> | undefined {
    if (typeof raw === 'string') {
        const text = raw.trim();
        return text.length > 0 ? text : undefined;
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const out: Record<string, string> = {};
        for (const [repo, value] of Object.entries(raw as Record<string, unknown>)) {
            if (typeof value === 'string') {
                const text = value.trim();
                if (text.length > 0) out[repo] = text;
            }
        }
        return Object.keys(out).length > 0 ? out : undefined;
    }
    return undefined;
}

/**
 * Parse top-level `bands:`. `undefined` means "key absent" (legacy three bands); an
 * explicitly empty/invalid list stays `[]` so validation can report it instead of
 * silently falling back to the legacy bands.
 */
function parseBands(raw: unknown): BandDef[] | undefined {
    if (raw === undefined) {
        return undefined;
    }
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: BandDef[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const record = item as Record<string, unknown>;
        const id = sanitizeMember(record.id);
        if (!id) {
            continue;
        }
        const band: BandDef = { id: id.slice(0, 32), title: textField(record, 'title', 80) ?? id.slice(0, 32) };
        if (record.order !== undefined) {
            const rawOrder = record.order;
            const order =
                typeof rawOrder === 'number'
                    ? rawOrder
                    : typeof rawOrder === 'string' && rawOrder.trim().length > 0
                        ? Number(rawOrder)
                        : Number.NaN;
            // NaN is the in-memory marker for "present but not a finite number": sorting
            // treats it as unordered and validateBands() reports BAND-ORDER.
            band.order = Number.isFinite(order) ? order : Number.NaN;
        }
        const color = textField(record, 'color', 32);
        if (color) {
            band.color = color;
        }
        const description = textField(record, 'description', 500);
        if (description) {
            band.description = description;
        }
        out.push(band);
    }
    return out;
}

/**
 * Validate the band contract. Shared by `canvas-check` (errors) and `cfiwv map doctor`.
 *
 * Rules:
 * - no `bands:`: the legacy contract applies, so a lone `band:` is BAND-NO-DECL;
 * - `bands:` declared: every L2 module needs a band (BAND-MISSING), the value must be a
 *   declared id (BAND-UNKNOWN), ids are unique (BAND-DUP), `band`+`layer` must agree
 *   (BAND-CONFLICT), and a non-numeric order is BAND-ORDER.
 *
 * Legacy `layer` validity is kept out of this function: canvas-check still reports the
 * old LAYER-MISSING / LAYER-INVALID codes when no bands are declared.
 */
export function validateBands(doc: { bands?: BandDef[]; groups: GroupBox[] }): MapDocIssue[] {
    const issues: MapDocIssue[] = [];
    const push = (code: string, detail: string) => issues.push({ code, severity: 'error', detail });
    const declared = doc.bands;
    if (declared === undefined) {
        for (const group of doc.groups) {
            if (group.level !== 2) {
                if (group.band) {
                    push('BAND-LEVEL', `group:${group.id} 是 L${group.level}，band 只能写在 L2 模块上（L1 不写带）`);
                }
                continue;
            }
            if (group.band) {
                push(
                    'BAND-NO-DECL',
                    `group:${group.id} 写了 band=${group.band}，但顶层没有声明 bands（要么声明 bands，要么用 layer: host/feature/support）`,
                );
            }
        }
        return issues;
    }
    if (declared.length === 0) {
        push('BAND-EMPTY', '顶层 bands 是空的：要么删掉 bands（= 旧的三带 host/feature/support），要么至少声明一个 band');
    }
    const ids = new Set<string>();
    for (const band of declared) {
        if (ids.has(band.id)) {
            push('BAND-DUP', `bands 里重复的 id「${band.id}」（同一 id 只能声明一次）`);
        }
        ids.add(band.id);
        if (band.order !== undefined && !Number.isFinite(band.order)) {
            push('BAND-ORDER', `band「${band.id}」的 order 不是有限数字（${String(band.order)}）`);
        }
    }
    for (const group of doc.groups) {
        if (group.level !== 2) {
            if (group.band) {
                push('BAND-LEVEL', `group:${group.id} 是 L${group.level}，band 只能写在 L2 模块上`);
            }
            continue;
        }
        if (group.band && group.layer && group.band !== group.layer) {
            push(
                'BAND-CONFLICT',
                `group:${group.id} 同时写了 band=${group.band} 与 layer=${group.layer}（两者不一致；layer 只是 band 的别名）`,
            );
        }
        const band = groupBandId(group);
        if (!band) {
            const names = declared.map((band) => band.id).join(' / ') || '（空）';
            push('BAND-MISSING', `group:${group.id} 缺少 band（已声明 bands: ${names}；每个 L2 必须属于一个 band）`);
        } else if (!ids.has(band)) {
            push('BAND-UNKNOWN', `group:${group.id} 的 band=${band} 不在顶层 bands 里（已声明 ${[...ids].join(' / ')}）`);
        }
    }
    return issues;
}

/** True when any member symbol of the group carries file/line evidence. */
function groupHasEvidence(doc: CanvasDoc, group: GroupBox): boolean {
    return symbolsOf(doc.groups, group.id).some((sym) => {
        const annotation = doc.symbols[sym];
        return !!annotation && (!!annotation.file || typeof annotation.line === 'number');
    });
}

/**
 * Cross-check `status` against the evidence the group actually carries. **Warnings only**:
 * a map written before the field existed (or one mid-migration) must not start failing.
 *
 * - design map + `status: impl|verified` but no member has file/line → the label claims
 *   more than the map shows;
 * - evidence map + `status: design` but members carry file/line → the label lags the code.
 */
export function groupStatusIssues(doc: CanvasDoc): MapDocIssue[] {
    const issues: MapDocIssue[] = [];
    const design = doc.mode === 'design';
    for (const group of doc.groups) {
        if (!group.status || (group.level !== 1 && group.level !== 2)) {
            continue;
        }
        const evidence = groupHasEvidence(doc, group);
        if (design && (group.status === 'impl' || group.status === 'verified') && !evidence) {
            issues.push({
                code: 'STATUS-NO-EVIDENCE',
                severity: 'warn',
                detail: `group:${group.id} 标了 status=${group.status}，但成员没有任何 file/line 证据`
                    + '（设计态先落设计；实现后再补证据，或把 status 改回 design）',
            });
        }
        if (!design && group.status === 'design' && evidence) {
            issues.push({
                code: 'STATUS-DESIGN-WITH-EVIDENCE',
                severity: 'warn',
                detail: `group:${group.id} 标了 status=design，但成员已带 file/line 证据`
                    + '（证据态图里它已经落地；把 status 改成 impl / verified）',
            });
        }
    }
    return issues;
}

/** How many L1/L2 groups carry each status (`unset` = no `status:` at all). */
export function groupStatusCounts(doc: CanvasDoc): { design: number; impl: number; verified: number; unset: number } {
    const counts = { design: 0, impl: 0, verified: 0, unset: 0 };
    for (const group of doc.groups) {
        if (group.level !== 1 && group.level !== 2) {
            continue;
        }
        if (group.status) {
            counts[group.status] += 1;
        } else {
            counts.unset += 1;
        }
    }
    return counts;
}

/** True when an id came from the main file (or is new): the only ids a writer owns. */
function mainOwned(sources: MapSources, file: string | undefined): boolean {
    return file === undefined || file === sources.main;
}

/**
 * Read the whole canvas document (nodes, symbols, groups, edges) in one pass.
 * A missing or broken file yields empty sections — never a crash.
 *
 * This reads **only** `.cfiwv/groups.yaml`; {@link loadMapDoc} adds the included
 * fragments. Writers use this one on purpose: a save must touch the main file,
 * not the module-owned `maps/*.yaml` fragments.
 */
export function loadCanvasDoc(root: string): CanvasDoc {
    const { raw, error } = readRawDocResult(groupsPath(root));
    const doc = canvasDocFromRaw(raw ?? {});
    if (error) {
        doc.parseError = error;
    }
    return doc;
}

/**
 * Like readRawDoc, but a YAML syntax error is reported instead of collapsing to an empty
 * document: a broken file must look broken in the canvas, not like "nothing attached".
 */
function readRawDocResult(file: string): { raw?: Record<string, unknown>; error?: string } {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return {};
    }
    try {
        const parsed = yaml.load(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return parsed === undefined || parsed === null ? {} : { error: 'groups.yaml 的顶层必须是对象' };
        }
        return { raw: expandAliases(parsed, aliasTableFor(file)) as Record<string, unknown> };
    } catch (error) {
        return { error: (error as Error).message };
    }
}

// ---------------------------------------------------------------------------
// Includes: `.cfiwv/groups.yaml` may compose one map from fragment files under
// `.cfiwv/maps/`. Fragments are authored by module owners (one file per module),
// carry the same sections as the main file plus `id` / `title` / `layer` /
// `owner`, and are merged depth-first. Every id is global: a duplicate is an
// error, never a silent override. Scenes stay in the main file; `views` may be
// authored in a fragment and are merged by id.
//
// The loader never writes: it returns the merged document plus provenance (which
// file declared each id), so the checker/doctor can report the source file and
// the writers below can keep their edits in `groups.yaml` instead of copying
// fragment content into it.
// ---------------------------------------------------------------------------

/** `schema:` of a `.cfiwv/maps/*.yaml` fragment. */
export const FRAGMENT_SCHEMA = 'cfiwv-fragment/1';
/** Fragments live here, relative to `.cfiwv/`; include paths must stay inside it. */
export const MAPS_DIR = 'maps';
/** How many `includes:` levels below the main file are accepted. */
export const MAX_INCLUDE_DEPTH = 8;

/** One problem found while resolving includes / validating a fragment. */
export interface MapDocIssue {
    code: string;
    severity: 'error' | 'warn';
    detail: string;
    /** Root-relative POSIX path of the file the issue points at, when known. */
    file?: string;
}

/** What one fragment contributes (shown by canvas-check and `cfiwv map doctor`). */
export interface FragmentInfo {
    /** Root-relative POSIX path, e.g. `.cfiwv/maps/task.yaml`. */
    file: string;
    /** Fragment namespace: `id:` or, when absent, the file stem. */
    id: string;
    title?: string;
    layer?: string;
    /** Fragment-level default band (only meaningful when the main file declares bands). */
    band?: string;
    owner?: string;
    nodes: number;
    symbols: number;
    groups: number;
    edges: number;
    views: number;
}

/** Where each merged id came from (root-relative POSIX paths). */
export interface MapSources {
    /** The main document, `.cfiwv/groups.yaml`. */
    main: string;
    /** Included files in depth-first order (the main file is not listed). */
    includes: string[];
    /** sym -> file that declared its `nodes:` entry. */
    nodes: Record<string, string>;
    /** sym -> file that declared its `symbols:` annotation. */
    symbols: Record<string, string>;
    /** group id -> file that declared it. */
    groups: Record<string, string>;
    /** `from\u0000to` -> file that declared the edge first. */
    edges: Record<string, string>;
    /** view id -> file. */
    views: Record<string, string>;
}

export interface MapDocResult {
    /** The merged document the canvas/model should use. */
    doc: CanvasDoc;
    sources: MapSources;
    /** Included fragments in load order (empty for a single-file map). */
    fragments: FragmentInfo[];
    /** Fragment `views` entries (already deduped among fragments), raw shape. */
    fragmentViews: Array<{ view: Record<string, unknown>; file: string }>;
    /** Include / fragment problems; empty means the composition is structurally sound. */
    errors: MapDocIssue[];
    /** Non-fatal observations (e.g. a cross-file duplicate edge was merged into one). */
    warnings: MapDocIssue[];
}

function emptyCanvasDoc(): CanvasDoc {
    return { schema: GROUPS_SCHEMA, nodes: [], symbols: {}, groups: [], edges: [] };
}

function toPosix(value: string): string {
    return value.split(path.sep).join('/');
}

function relFile(root: string, file: string): string {
    return toPosix(path.relative(root, file));
}

/** Stable JSON (sorted keys) so two identical view definitions compare equal. */
function stableJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(stableJson).join(',')}]`;
    }
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

interface ResolvedInclude {
    abs: string;
    /** Root-relative POSIX path (`.cfiwv/maps/task.yaml`). */
    rel: string;
}

/**
 * Resolve one `includes:` entry. Paths are relative to `.cfiwv/`, must use `/`,
 * must stay under `.cfiwv/maps/` and must not escape it (`..`, absolute paths,
 * `~`, Windows drive letters are rejected).
 */
function resolveIncludePath(root: string, value: unknown): ResolvedInclude | { error: string } {
    if (typeof value !== 'string' || value.trim().length === 0) {
        return { error: 'include 路径必须是非空字符串' };
    }
    const text = value.trim();
    if (/^[A-Za-z]:/.test(text) || text.startsWith('/') || text.startsWith('\\') || text.startsWith('~')) {
        return { error: `include 路径「${text}」不能是绝对路径/家目录路径（相对 .cfiwv/ 写）` };
    }
    if (text.includes('\\')) {
        return { error: `include 路径「${text}」请用 / 分隔（跨平台）` };
    }
    const segments = text.split('/');
    if (segments.some((segment) => segment === '..')) {
        return { error: `include 路径「${text}」不能含 ..（会逃出 .cfiwv/）` };
    }
    const normalized = path.posix.normalize(text);
    if (normalized === '..' || normalized.startsWith('../')) {
        return { error: `include 路径「${text}」会逃出 .cfiwv/` };
    }
    const cfwvDir = path.join(root, '.cfiwv');
    const abs = path.resolve(cfwvDir, ...normalized.split('/'));
    const cfwvPrefix = cfwvDir.endsWith(path.sep) ? cfwvDir : `${cfwvDir}${path.sep}`;
    if (abs !== cfwvDir && !abs.startsWith(cfwvPrefix)) {
        return { error: `include 路径「${text}」会逃出 .cfiwv/` };
    }
    const relFromCfwv = toPosix(path.relative(cfwvDir, abs));
    if (relFromCfwv === MAPS_DIR || !relFromCfwv.startsWith(`${MAPS_DIR}/`)) {
        return { error: `include 路径「${text}」必须指向 .cfiwv/${MAPS_DIR}/ 下的 fragment 文件` };
    }
    // Spelling is not enough: a symlink inside maps/ could point outside .cfiwv/.
    // Resolve the real path and require it to stay under the real `.cfiwv/` directory.
    const realCfwv = realPathOf(cfwvDir);
    const realTarget = realPathForContainment(abs);
    const realPrefix = realCfwv.endsWith(path.sep) ? realCfwv : `${realCfwv}${path.sep}`;
    if (realTarget !== realCfwv && !realTarget.startsWith(realPrefix)) {
        return { error: `include 路径「${text}」是符号链接，真实路径 ${realTarget} 逃出了 .cfiwv/（不允许）` };
    }
    return { abs, rel: `.cfiwv/${relFromCfwv}` };
}

function realPathOf(file: string): string {
    try {
        return fs.realpathSync(file);
    } catch {
        return path.resolve(file);
    }
}

/**
 * Real path even when the file does not exist yet (INCLUDE-MISSING still has to be
 * judged): resolve its parent, then append the base name.
 */
function realPathForContainment(file: string): string {
    try {
        return fs.realpathSync(file);
    } catch {
        try {
            return path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
        } catch {
            return path.resolve(file);
        }
    }
}

function stringField(raw: Record<string, unknown>, key: string): string | undefined {
    const value = raw[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Load `.cfiwv/groups.yaml` plus its included fragments and return one merged
 * {@link CanvasDoc}. Without an `includes:` key this is exactly the old
 * single-file read (plus empty provenance) — every consumer keeps its behaviour.
 */
export function loadMapDoc(root: string): MapDocResult {
    const mainFile = groupsPath(root);
    const mainRel = relFile(root, mainFile);
    const doc = emptyCanvasDoc();
    const sources: MapSources = {
        main: mainRel,
        includes: [],
        nodes: {},
        symbols: {},
        groups: {},
        edges: {},
        views: {},
    };
    const result: MapDocResult = { doc, sources, fragments: [], fragmentViews: [], errors: [], warnings: [] };

    const main = readRawDocResult(mainFile);
    if (main.error) {
        doc.parseError = main.error;
        doc.mapSources = sources;
        return result;
    }
    const mainIssues: MapDocIssue[] = [];
    const mainDoc = canvasDocFromRaw(main.raw ?? {}, mainIssues);
    for (const issue of mainIssues) {
        result.warnings.push({ ...issue, file: mainRel });
    }
    doc.schema = mainDoc.schema;
    if (mainDoc.knowledge !== undefined) doc.knowledge = mainDoc.knowledge;
    if (mainDoc.summary) {
        doc.summary = mainDoc.summary;
    }
    if (mainDoc.mode) {
        doc.mode = mainDoc.mode;
    }
    if (mainDoc.profile) {
        doc.profile = mainDoc.profile;
    }
    if (mainDoc.bands !== undefined) {
        doc.bands = mainDoc.bands;
    }
    if (mainDoc.scope) {
        doc.scope = mainDoc.scope;
    }
    if (mainDoc.budget_override) {
        doc.budget_override = mainDoc.budget_override;
    }
    if (mainDoc.verified_at !== undefined) {
        doc.verified_at = mainDoc.verified_at;
    }
    // Requirements / decisions are project-level and main-file only (a fragment may not
    // override the project's requirement baseline); the loader reports one in a fragment.
    if (mainDoc.requirements !== undefined) {
        doc.requirements = mainDoc.requirements;
    }
    if (mainDoc.decisions !== undefined) {
        doc.decisions = mainDoc.decisions;
    }
    const mainBands = mainDoc.bands;
    doc.nodes = mainDoc.nodes;
    doc.symbols = mainDoc.symbols;
    doc.groups = mainDoc.groups;
    doc.edges = mainDoc.edges;
    for (const node of doc.nodes) {
        sources.nodes[node] = mainRel;
    }
    for (const sym of Object.keys(doc.symbols)) {
        sources.symbols[sym] = mainRel;
    }
    for (const group of doc.groups) {
        sources.groups[group.id] = mainRel;
    }
    for (const edge of doc.edges) {
        sources.edges[`${edge.from}\u0000${edge.to}`] = mainRel;
    }

    const nodeIds = new Set(doc.nodes);
    const symbolIds = new Set(Object.keys(doc.symbols));
    const groupIds = new Set(doc.groups.map((group) => group.id));
    const edgeKeys = new Set(doc.edges.map((edge) => `${edge.from}\u0000${edge.to}`));
    const viewIds = new Map<string, { json: string; file: string }>();
    const fragmentIds = new Set<string>();
    const loadedFiles = new Set<string>([realPathOf(mainFile)]);
    const chain = [mainRel]; // display chain (root-relative paths)
    const chainReals = [realPathOf(mainFile)]; // identity chain (real paths, symlink-safe)

    const pushIssue = (code: string, detail: string, file?: string) => {
        result.errors.push({ code, severity: 'error', detail, ...(file ? { file } : {}) });
    };
    const pushWarning = (code: string, detail: string, file?: string) => {
        result.warnings.push({ code, severity: 'warn', detail, ...(file ? { file } : {}) });
    };

    const mergeViews = (raw: unknown, file: string, label: string): number => {
        if (raw === undefined || raw === null) {
            return 0;
        }
        if (!Array.isArray(raw)) {
            pushIssue('FRAGMENT-SCHEMA', `${label} 的 views 必须是数组`, file);
            return 0;
        }
        let count = 0;
        for (const [index, item] of raw.entries()) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                pushIssue('FRAGMENT-SCHEMA', `${label} 的 views[${index}] 必须是对象`, file);
                continue;
            }
            const view = item as Record<string, unknown>;
            const viewId = stringField(view, 'id');
            if (!viewId) {
                pushIssue('FRAGMENT-SCHEMA', `${label} 的 views[${index}] 缺少 id`, file);
                continue;
            }
            const json = stableJson(view);
            const existing = viewIds.get(viewId);
            if (!existing) {
                viewIds.set(viewId, { json, file });
                sources.views[viewId] = file;
                result.fragmentViews.push({ view, file });
                count += 1;
            } else if (existing.json !== json) {
                pushIssue(
                    'INCLUDE-DUPLICATE',
                    `view id「${viewId}」在 ${existing.file} 与 ${file} 的定义不同（同一 id 只能有一种定义）`,
                    file,
                );
            }
            // identical definition: merged once, no error
        }
        return count;
    };

    const walkIncludes = (rawIncludes: unknown, depth: number, parentLabel: string): void => {
        if (rawIncludes === undefined || rawIncludes === null) {
            return;
        }
        if (!Array.isArray(rawIncludes)) {
            pushIssue('INCLUDE-PATH', `${parentLabel} 的 includes 必须是数组（每项一个相对 .cfiwv/ 的路径）`);
            return;
        }
        for (const item of rawIncludes) {
            const resolved = resolveIncludePath(root, item);
            if ('error' in resolved) {
                pushIssue('INCLUDE-PATH', `${parentLabel}: ${resolved.error}`);
                continue;
            }
            const { abs, rel } = resolved;
            if (depth > MAX_INCLUDE_DEPTH) {
                pushIssue(
                    'INCLUDE-DEPTH',
                    `${parentLabel} 的 include 深度 ${depth} 超过上限 ${MAX_INCLUDE_DEPTH}（${rel}）`,
                    rel,
                );
                continue;
            }
            const real = realPathOf(abs);
            if (chainReals.includes(real)) {
                pushIssue('INCLUDE-CYCLE', `include 链成环：${[...chain, rel].join(' -> ')}`, rel);
                continue;
            }
            if (loadedFiles.has(real)) {
                pushIssue('INCLUDE-DUPLICATE', `${rel} 被重复 include（同一 fragment 只能出现一次）`, rel);
                continue;
            }
            loadedFiles.add(real);
            if (!fs.existsSync(abs)) {
                pushIssue('INCLUDE-MISSING', `${parentLabel} 引用的 ${rel} 不存在`, rel);
                continue;
            }
            const parsed = readRawDocResult(abs);
            if (parsed.error) {
                pushIssue('INCLUDE-PARSE', `${rel} 解析失败：${parsed.error}`, rel);
                continue;
            }
            const fragRaw = parsed.raw;
            if (!fragRaw) {
                pushIssue('INCLUDE-PARSE', `${rel} 是空文件或顶层不是对象`, rel);
                continue;
            }
            if (fragRaw.schema !== FRAGMENT_SCHEMA) {
                pushIssue(
                    'FRAGMENT-SCHEMA',
                    `${rel} 的 schema 必须是 ${FRAGMENT_SCHEMA}（拿到 ${JSON.stringify(fragRaw.schema)}）`,
                    rel,
                );
                continue;
            }
            if (fragRaw.scenes !== undefined) {
                pushIssue('FRAGMENT-SCENES', `${rel} 不允许写 scenes（场景放主 .cfiwv/scenes.yaml）`, rel);
            }
            const stem = path.basename(rel).replace(/\.ya?ml$/i, '');
            const fragmentId = stringField(fragRaw, 'id') ?? stem;
            if (!/^[A-Za-z0-9_-]+$/.test(fragmentId)) {
                pushIssue('FRAGMENT-SCHEMA', `${rel} 的 id「${fragmentId}」只能包含字母、数字、- 和 _`, rel);
            } else if (fragmentIds.has(fragmentId)) {
                pushIssue('INCLUDE-DUPLICATE', `fragment id「${fragmentId}」重复（${rel}）`, rel);
            } else {
                fragmentIds.add(fragmentId);
            }
            const layer = stringField(fragRaw, 'layer');
            const fragBand = stringField(fragRaw, 'band');
            const declaredIds = mainBands === undefined ? undefined : new Set(mainBands.map((band) => band.id));
            if (fragRaw.bands !== undefined) {
                pushIssue('BAND-IN-FRAGMENT', `${rel} 不允许声明 bands（bands 只能在主 .cfiwv/groups.yaml 里定义）`, rel);
            }
            if (fragRaw.requirements !== undefined) {
                pushIssue('REQ-IN-FRAGMENT', `${rel} 不允许写 requirements（需求是项目级模型，只能写在主 .cfiwv/groups.yaml）`, rel);
            }
            if (fragRaw.decisions !== undefined) {
                pushIssue('ADR-IN-FRAGMENT', `${rel} 不允许写 decisions（ADR 是项目级模型，只能写在主 .cfiwv/groups.yaml）`, rel);
            }
            if (layer !== undefined) {
                if (declaredIds) {
                    // `layer` is a one-version alias for `band`: with custom bands it must
                    // name a declared band id.
                    if (!declaredIds.has(layer)) {
                        pushIssue('BAND-UNKNOWN', `${rel} 的 layer=${layer} 不是主文件 bands 里的 id（已声明 ${[...declaredIds].join(' / ')}）`, rel);
                    }
                } else if (!isArchLayer(layer)) {
                    pushIssue('FRAGMENT-LAYER', `${rel} 的 layer=${layer} 非法（只能是 host/feature/support）`, rel);
                }
            }
            if (fragBand !== undefined) {
                if (!declaredIds) {
                    pushIssue('BAND-NO-DECL', `${rel} 写了 band=${fragBand}，但主文件没有声明 bands`, rel);
                } else if (!declaredIds.has(fragBand)) {
                    pushIssue('BAND-UNKNOWN', `${rel} 的 band=${fragBand} 不在主文件 bands 里（已声明 ${[...declaredIds].join(' / ')}）`, rel);
                }
            }

            // `canvasDocFromRaw` dedupes nodes silently (the old single-file behaviour).
            // In a fragment a repeated node id is an authoring mistake, so report it:
            const rawFragmentNodes = fragRaw.nodes;
            if (Array.isArray(rawFragmentNodes)) {
                const seenNodes = new Set<string>();
                for (const item of rawFragmentNodes) {
                    const node = typeof item === 'string' ? item.trim() : '';
                    if (!node) {
                        continue;
                    }
                    if (seenNodes.has(node)) {
                        pushIssue('INCLUDE-DUPLICATE', `${rel} 的 nodes 重复声明「${node}」（同一文件内 id 只能出现一次）`, rel);
                    }
                    seenNodes.add(node);
                }
            }
            const fragIssues: MapDocIssue[] = [];
            const fragDoc = canvasDocFromRaw(fragRaw, fragIssues);
            for (const issue of fragIssues) {
                pushWarning(issue.code, issue.detail, rel);
            }
            // The fragment's own `band` (or `layer` alias) is the default band of its L2
            // modules: it spares every module from repeating the same value.
            let defaultBand: string | undefined;
            let defaultBandField: 'band' | 'layer' = 'layer';
            if (fragBand !== undefined && declaredIds && declaredIds.has(fragBand)) {
                defaultBand = fragBand;
                defaultBandField = 'band';
            } else if (layer !== undefined && (declaredIds ? declaredIds.has(layer) : isArchLayer(layer))) {
                defaultBand = layer;
            }
            if (defaultBand !== undefined) {
                for (const group of fragDoc.groups) {
                    if (group.level === 2 && !group.band && !group.layer) {
                        group[defaultBandField] = defaultBand;
                    }
                }
            }

            const counts = { nodes: 0, symbols: 0, groups: 0, edges: 0, views: 0 };
            for (const node of fragDoc.nodes) {
                if (nodeIds.has(node)) {
                    pushIssue('INCLUDE-DUPLICATE', `节点 id「${node}」重复（已在其他文件声明，${rel} 又声明一次）`, rel);
                    continue;
                }
                nodeIds.add(node);
                sources.nodes[node] = rel;
                doc.nodes.push(node);
                counts.nodes += 1;
            }
            for (const [sym, annotation] of Object.entries(fragDoc.symbols)) {
                if (symbolIds.has(sym)) {
                    pushIssue('INCLUDE-DUPLICATE', `符号 id「${sym}」重复（已在其他文件声明，${rel} 又声明一次）`, rel);
                    continue;
                }
                symbolIds.add(sym);
                sources.symbols[sym] = rel;
                doc.symbols[sym] = annotation;
                counts.symbols += 1;
            }
            for (const group of fragDoc.groups) {
                if (groupIds.has(group.id)) {
                    pushIssue('INCLUDE-DUPLICATE', `组 id「group:${group.id}」重复（已在其他文件声明，${rel} 又声明一次）`, rel);
                    continue;
                }
                groupIds.add(group.id);
                sources.groups[group.id] = rel;
                doc.groups.push(group);
                counts.groups += 1;
            }
            for (const edge of fragDoc.edges) {
                const key = `${edge.from}\u0000${edge.to}`;
                if (edgeKeys.has(key)) {
                    // Same from->to is the same edge; merging keeps the first declaration
                    // but says so, so a duplicated relationship is visible in the receipt.
                    pushWarning(
                        'INCLUDE-DUP-EDGE',
                        `边 ${edge.from} → ${edge.to} 在 ${sources.edges[key] ?? '其他文件'} 与 ${rel} 都声明了，合并后只保留一条`,
                        rel,
                    );
                    continue;
                }
                edgeKeys.add(key);
                sources.edges[key] = rel;
                doc.edges.push(edge);
                counts.edges += 1;
            }
            counts.views = mergeViews(fragRaw.views, rel, rel);
            result.fragments.push({
                file: rel,
                id: fragmentId,
                ...(stringField(fragRaw, 'title') ? { title: stringField(fragRaw, 'title') as string } : {}),
                ...(layer !== undefined ? { layer } : {}),
                ...(fragBand !== undefined ? { band: fragBand } : {}),
                ...(stringField(fragRaw, 'owner') ? { owner: stringField(fragRaw, 'owner') as string } : {}),
                ...counts,
            });
            sources.includes.push(rel);
            chain.push(rel);
            chainReals.push(real);
            walkIncludes(fragRaw.includes, depth + 1, rel);
            chain.pop();
            chainReals.pop();
        }
    };

    walkIncludes(main.raw?.includes, 1, mainRel);
    // Levels are a property of the merged tree, so they can only be derived once every
    // fragment has landed: a group's height depends on groups other fragments contributed.
    doc.groups = applyDerivedLevels(doc.groups);
    doc.mapSources = sources;
    return result;
}

/**
 * Ownership source for a write. When the caller captured `sources` at load time
 * (the canvas does), that snapshot decides what `groups.yaml` owns even if a
 * fragment was deleted meanwhile — the writer still cannot copy fragment content.
 * Without a snapshot the current files are read; a broken include composition is
 * then refused instead of guessing.
 */
function writeSources(root: string, captured: MapSources | undefined, action: string): MapSources {
    if (captured) {
        return captured;
    }
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        throw new MapWriteError(
            `${action}：include 组合已坏（${loaded.errors.length} 个 error，例如 ${loaded.errors[0].code}），`
                + '拒绝写 groups.yaml（否则可能把 fragment 内容复制进主文件）。先修好 maps/*.yaml 再保存。',
        );
    }
    return loaded.sources;
}

/** Refuse editing an edge that belongs to a fragment (or while includes are broken). */
function guardEdgeWrite(root: string, from: string, to: string, action: string): void {
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        throw new MapWriteError(`${action}：include 组合已坏（${loaded.errors.length} 个 error），先修 maps/*.yaml 再改图。`);
    }
    const owner = loaded.sources.edges[`${from}\u0000${to}`];
    if (owner !== undefined && !mainOwned(loaded.sources, owner)) {
        throw new MapWriteError(
            `边 ${from} → ${to} 已在 fragment ${owner} 中声明，由模块 owner 维护；画布不能重复添加/修改/删除它（请改那个 maps/*.yaml）。`,
        );
    }
}

function writeCanvasDocFile(file: string, doc: CanvasDoc, raw: Record<string, unknown>): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const out: Record<string, unknown> = { ...raw, schema: doc.schema || GROUPS_SCHEMA };
    if (doc.mode) {
        out.mode = doc.mode;
    }
    if (doc.knowledge !== undefined) out.knowledge = doc.knowledge;
    if (doc.nodes.length > 0) {
        out.nodes = [...doc.nodes];
    } else {
        delete out.nodes;
    }
    const symbols = cleanSymbols(doc.symbols);
    if (Object.keys(symbols).length > 0) {
        out.symbols = symbols;
    } else {
        delete out.symbols;
    }
    if (doc.groups.length > 0) {
        out.groups = cleanGroups(doc.groups);
    } else {
        delete out.groups;
    }
    if (doc.edges.length > 0) {
        out.edges = cleanEdges(doc.edges);
    } else {
        delete out.edges;
    }
    // `undefined` means the section was never loaded: leave whatever the raw file had (a
    // malformed value stays visible instead of being deleted by an unrelated canvas save).
    if (doc.requirements !== undefined) {
        if (doc.requirements.length > 0) {
            out.requirements = cleanRequirements(doc.requirements);
        } else {
            delete out.requirements;
        }
    }
    if (doc.decisions !== undefined) {
        if (doc.decisions.length > 0) {
            out.decisions = cleanDecisions(doc.decisions);
        } else {
            delete out.decisions;
        }
    }
    const text = yaml.dump(out, { lineWidth: 200, noRefs: true, sortKeys: false });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
}

/** Write the main document only — every canvas writer goes through here. */
function writeCanvasDoc(root: string, doc: CanvasDoc, raw: Record<string, unknown>): void {
    writeCanvasDocFile(groupsPath(root), doc, raw);
}

/**
 * Read the current doc, let `mutate` change the in-memory copy, and write it back
 * only when something actually changed. Everything `mutate` does not touch is
 * preserved (`schema`, unknown keys, the other canvas sections).
 */
export function updateCanvasDoc(root: string, mutate: (doc: CanvasDoc) => boolean): CanvasDoc {
    const file = groupsPath(root);
    const raw = readRawDoc(file) ?? {};
    const doc = canvasDocFromRaw(raw);
    if (!mutate(doc)) {
        return doc;
    }
    writeCanvasDoc(root, doc, raw);
    return doc;
}

// ---------------------------------------------------------------------------
// Fragment-aware writer: the module-owner side of the include boundary.
//
// The canvas never writes a fragment (that is the point of `MapWriteError`), but a
// module agent has to be able to fill in its own `.cfiwv/maps/<x>.yaml`. These two
// functions are that side of the boundary: they resolve the path with the include
// rules (relative to `.cfiwv/`, must stay under `.cfiwv/maps/`), refuse anything that
// is not an existing `cfiwv-fragment/1` file, and write only that file — never the
// main document, never another fragment.
// ---------------------------------------------------------------------------

/** A `.cfiwv/maps/*.yaml` fragment resolved for a writer that targets it. */
export interface FragmentTarget {
    /** Root-relative POSIX path, e.g. `.cfiwv/maps/task.yaml`. */
    rel: string;
    abs: string;
}

/**
 * Resolve a `--fragment` argument. Accepted spellings: `maps/task.yaml` (the include
 * spelling, relative to `.cfiwv/`), `.cfiwv/maps/task.yaml` (relative to the root) and
 * an absolute path that lands inside `<root>/.cfiwv/maps/`. Everything else — `..`,
 * `~`, a Windows drive, a path outside `maps/`, a symlink escaping `.cfiwv/` — is
 * rejected by the same rules `includes:` uses.
 */
export function resolveFragmentPath(root: string, value: string): FragmentTarget | { error: string } {
    if (typeof value !== 'string' || value.trim().length === 0) {
        return { error: 'fragment 路径必须是非空字符串' };
    }
    let text = value.trim();
    if (path.isAbsolute(text)) {
        const cfwvDir = path.join(root, '.cfiwv');
        const rel = toPosix(path.relative(cfwvDir, path.resolve(text)));
        if (rel.length === 0 || rel.startsWith('..') || path.isAbsolute(rel)) {
            return { error: `fragment 路径「${value}」必须落在 ${root}/.cfiwv/${MAPS_DIR}/ 之下` };
        }
        text = rel;
    } else {
        text = text.replace(/^\.\//, '');
        if (text.startsWith('.cfiwv/')) {
            text = text.slice('.cfiwv/'.length);
        }
    }
    const resolved = resolveIncludePath(root, text);
    if ('error' in resolved) {
        return { error: `fragment 路径「${value}」不合法：${resolved.error}` };
    }
    return { abs: resolved.abs, rel: resolved.rel };
}

interface FragmentFile {
    rel: string;
    abs: string;
    raw?: Record<string, unknown>;
    error?: string;
}

/** Resolve + read + validate one fragment for a writer. Never throws. */
function readFragmentFile(root: string, value: string): FragmentFile {
    const resolved = resolveFragmentPath(root, value);
    if ('error' in resolved) {
        return { rel: '', abs: '', error: resolved.error };
    }
    const { abs, rel } = resolved;
    if (!fs.existsSync(abs)) {
        return { rel, abs, error: `${rel} 不存在（fragment 骨架要由主 map owner 先建好）` };
    }
    const parsed = readRawDocResult(abs);
    if (parsed.error) {
        return { rel, abs, error: `${rel} 解析失败：${parsed.error}` };
    }
    if (!parsed.raw) {
        return { rel, abs, error: `${rel} 是空文件或顶层不是对象` };
    }
    if (parsed.raw.schema !== FRAGMENT_SCHEMA) {
        return {
            rel,
            abs,
            error: `${rel} 的 schema 必须是 ${FRAGMENT_SCHEMA}（拿到 ${JSON.stringify(parsed.raw.schema)}）`,
        };
    }
    return { rel, abs, raw: parsed.raw };
}

/** The fragment's own document (not merged), or the reason it cannot be used. */
export function loadFragmentDoc(root: string, value: string): FragmentTarget & { doc?: CanvasDoc; error?: string } {
    const file = readFragmentFile(root, value);
    if (file.error || !file.raw) {
        return { rel: file.rel, abs: file.abs, ...(file.error ? { error: file.error } : {}) };
    }
    return { rel: file.rel, abs: file.abs, doc: canvasDocFromRaw(file.raw) };
}

/**
 * Read one fragment, let `mutate` change the in-memory copy, and write **that file**
 * back only when something actually changed. `id` / `title` / `layer` / `owner` /
 * `views` and any unknown key survive untouched; the main document is never opened.
 *
 * Throws {@link MapWriteError} when the fragment is missing, unparsable or not a
 * `cfiwv-fragment/1` file — the same refusal style the canvas writers use.
 */
export function updateFragmentDoc(root: string, value: string, mutate: (doc: CanvasDoc) => boolean): CanvasDoc {
    const file = readFragmentFile(root, value);
    if (file.error || !file.raw) {
        throw new MapWriteError(`写 fragment：${file.error ?? `「${value}」不可用`}`);
    }
    const doc = canvasDocFromRaw(file.raw);
    if (!mutate(doc)) {
        return doc;
    }
    writeCanvasDocFile(file.abs, doc, file.raw);
    return doc;
}

/**
 * Replace the whole canvas document (undo/redo restores a previous snapshot).
 *
 * The snapshot comes from the merged doc, but only main-file-owned entries are
 * written back: fragments are owned by their module authors and are never
 * rewritten (or copied) by the canvas.
 */
export function replaceCanvasDoc(root: string, doc: CanvasDoc): CanvasDoc {
    const raw = readRawDoc(groupsPath(root)) ?? {};
    const next = canvasDocFromRaw(raw);
    // The undo snapshot carries the provenance captured when it was taken; a fragment
    // deleted since then must still not have its content copied into groups.yaml.
    const sources = writeSources(root, doc.mapSources, '恢复画布快照');
    next.mode = doc.mode;
    // Undo also restores project-level fields added by an accepted proposal.
    if (!doc.mode) delete raw.mode;
    next.requirements = doc.requirements ?? [];
    next.decisions = doc.decisions ?? [];
    next.knowledge = doc.knowledge;
    if (doc.knowledge === undefined) delete raw.knowledge;
    next.nodes = doc.nodes.filter((node) => mainOwned(sources, sources.nodes[node]));
    next.symbols = {};
    for (const [sym, value] of Object.entries(doc.symbols)) {
        if (mainOwned(sources, sources.symbols[sym])) {
            next.symbols[sym] = value;
        }
    }
    next.groups = doc.groups
        .filter((group) => mainOwned(sources, sources.groups[group.id]))
        .map((group) => ({ ...group, members: [...group.members] }));
    next.edges = doc.edges
        .filter((edge) => mainOwned(sources, sources.edges[`${edge.from}\u0000${edge.to}`]))
        .map((edge) => ({ ...edge }));
    next.mapSources = sources;
    writeCanvasDoc(root, next, raw);
    return next;
}

/** Explicitly attached function anchors (canvas L0 nodes), in file order. */
export function loadNodes(root: string): string[] {
    return loadCanvasDoc(root).nodes;
}

/** Attach one function anchor; adding the same symbol twice is a no-op. */
export function addNode(root: string, sym: string): string[] {
    const clean = sanitizeMember(sym);
    if (!clean) {
        return loadNodes(root);
    }
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        throw new MapWriteError(`接入节点：include 组合已坏（${loaded.errors.length} 个 error），先修 maps/*.yaml 再改图。`);
    }
    const owner = loaded.sources.nodes[clean] ?? loaded.sources.symbols[clean];
    if (owner !== undefined && !mainOwned(loaded.sources, owner)) {
        // A fragment already declares this node: adding it to groups.yaml as well
        // would duplicate its id on the next merged load.
        throw new MapWriteError(`节点 ${clean} 已在 fragment ${owner} 中声明（已接入），由模块 owner 维护；不需要也不能写进 groups.yaml。`);
    }
    if (loaded.doc.nodes.includes(clean)) {
        return loaded.doc.nodes;
    }
    return updateCanvasDoc(root, (doc) => {
        if (doc.nodes.includes(clean)) {
            return false;
        }
        doc.nodes.push(clean);
        return true;
    }).nodes;
}

/** Keep authored walkthroughs and concept mappings intact when detaching code. */
function knowledgeUse(doc: CanvasDoc, ref: string): string | undefined {
    const k = doc.knowledge as { concepts?: unknown; links?: unknown; paths?: unknown } | undefined;
    const walk = Array.isArray(k?.paths) && k.paths.find(p => p?.sym === ref);
    const concept = Array.isArray(k?.concepts) && k.concepts.find(c => Array.isArray(c?.refs) && c.refs.includes(ref));
    const link = Array.isArray(k?.links) && k.links.find(l => l?.from === ref || l?.to === ref);
    const use = walk ? '路径「' + walk.title + '」' : concept ? '概念「' + concept.title + '」' :
        link ? '概念关系「' + link.label + '」' : undefined;
    return use && `${use}仍在引用 ${ref}，请先在协作台调整引用再删除。`;
}

/**
 * Detach one function anchor: it leaves `nodes:`, every group's members, the
 * `symbols:` map and every edge that had it on one end.
 */
export function removeNode(root: string, sym: string): string[] {
    const clean = sanitizeMember(sym);
    if (!clean) {
        return loadNodes(root);
    }
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        throw new MapWriteError(`删除节点：include 组合已坏（${loaded.errors.length} 个 error），先修 maps/*.yaml 再改图。`);
    }
    const usage = knowledgeUse(loaded.doc, clean);
    if (usage) throw new MapWriteError(usage);
    const owner = loaded.sources.nodes[clean] ?? loaded.sources.symbols[clean];
    if (owner !== undefined && !mainOwned(loaded.sources, owner)) {
        throw new MapWriteError(`节点 ${clean} 属于 fragment ${owner}，由模块 owner 维护；画布不能删除它（请改那个 maps/*.yaml）。`);
    }
    return updateCanvasDoc(root, (doc) => {
        let changed = false;
        if (doc.nodes.includes(clean)) {
            doc.nodes = doc.nodes.filter((node) => node !== clean);
            changed = true;
        }
        doc.groups = doc.groups.map((group) => {
            if (!group.members.includes(clean)) {
                return group;
            }
            changed = true;
            return { ...group, members: group.members.filter((member) => member !== clean) };
        });
        if (clean in doc.symbols) {
            delete doc.symbols[clean];
            changed = true;
        }
        const kept = doc.edges.filter((edge) => edge.from !== clean && edge.to !== clean);
        if (kept.length !== doc.edges.length) {
            doc.edges = kept;
            changed = true;
        }
        return changed;
    }).nodes;
}

/** Hand-drawn edges, in file order. */
export function loadEdges(root: string): StoredEdge[] {
    return loadCanvasDoc(root).edges;
}

/**
 * Add a hand-drawn edge. `from` + `to` identify the edge: adding an existing
 * pair updates the fields that were passed instead of duplicating it.
 */
export function addEdge(root: string, edge: StoredEdge): StoredEdge[] {
    const from = sanitizeMember(edge?.from);
    const to = sanitizeMember(edge?.to);
    if (!from || !to || from === to) {
        return loadEdges(root);
    }
    guardEdgeWrite(root, from, to, '添加边');
    const patch = {
        label: edge.label === undefined ? undefined : sanitizeMember(edge.label),
        kind: edge.kind === 'manual' || edge.kind === 'confirmed' ? edge.kind : undefined,
        color: edge.color === undefined ? undefined : sanitizeMember(edge.color),
        fromHandle: edge.fromHandle === undefined ? undefined : isHandleSide(edge.fromHandle) ? edge.fromHandle : undefined,
        toHandle: edge.toHandle === undefined ? undefined : isHandleSide(edge.toHandle) ? edge.toHandle : undefined,
        evidence: edge.evidence === undefined ? undefined : sanitizeEvidence(edge.evidence),
    };
    return updateCanvasDoc(root, (doc) => {
        const existing = doc.edges.find((item) => item.from === from && item.to === to);
        if (!existing) {
            const created: StoredEdge = { from, to };
            if (edge.flow) created.flow = edge.flow;
            if (patch.label) {
                created.label = patch.label;
            }
            if (patch.kind) {
                created.kind = patch.kind;
            }
            if (patch.color) {
                created.color = patch.color;
            }
            if (patch.fromHandle) {
                created.fromHandle = patch.fromHandle;
            }
            if (patch.toHandle) {
                created.toHandle = patch.toHandle;
            }
            if (patch.evidence) {
                created.evidence = patch.evidence;
            }
            doc.edges.push(created);
            return true;
        }
        let changed = false;
        if (edge.flow && edge.flow !== existing.flow) {
            existing.flow = edge.flow;
            changed = true;
        }
        if (edge.label !== undefined) {
            if (existing.label !== patch.label) {
                changed = true;
            }
            if (patch.label) {
                existing.label = patch.label;
            } else {
                delete existing.label;
            }
        }
        if (edge.kind !== undefined) {
            if (existing.kind !== patch.kind) {
                changed = true;
            }
            if (patch.kind) {
                existing.kind = patch.kind;
            } else {
                delete existing.kind;
            }
        }
        if (edge.color !== undefined) {
            if (existing.color !== patch.color) {
                changed = true;
            }
            if (patch.color) {
                existing.color = patch.color;
            } else {
                delete existing.color;
            }
        }
        if (edge.fromHandle !== undefined) {
            if (existing.fromHandle !== patch.fromHandle) {
                changed = true;
            }
            if (patch.fromHandle) {
                existing.fromHandle = patch.fromHandle;
            } else {
                delete existing.fromHandle;
            }
        }
        if (edge.toHandle !== undefined) {
            if (existing.toHandle !== patch.toHandle) {
                changed = true;
            }
            if (patch.toHandle) {
                existing.toHandle = patch.toHandle;
            } else {
                delete existing.toHandle;
            }
        }
        if (edge.evidence !== undefined) {
            if (existing.evidence !== patch.evidence) {
                changed = true;
            }
            if (patch.evidence) {
                existing.evidence = patch.evidence;
            } else {
                delete existing.evidence;
            }
        }
        return changed;
    }).edges;
}

/**
 * Patch one existing edge in place (label / colour / kind). A missing edge is a
 * no-op rather than an error: the webview may race a delete.
 */
export function updateEdge(
    root: string,
    from: string,
    to: string,
    patch: {
        label?: string | null;
        color?: string | null;
        kind?: 'manual' | 'confirmed' | null;
        rationale?: string | null;
        evidence?: string | null;
    },
): StoredEdge[] {
    const cleanFrom = sanitizeMember(from);
    const cleanTo = sanitizeMember(to);
    if (!cleanFrom || !cleanTo) {
        return loadEdges(root);
    }
    guardEdgeWrite(root, cleanFrom, cleanTo, '修改边');
    return updateCanvasDoc(root, (doc) => {
        const edge = doc.edges.find((item) => item.from === cleanFrom && item.to === cleanTo);
        if (!edge) {
            return false;
        }
        let changed = false;
        if ('label' in patch) {
            const label = typeof patch.label === 'string' ? patch.label.trim() : '';
            if ((edge.label ?? '') !== label) {
                changed = true;
            }
            if (label) {
                edge.label = label;
            } else {
                delete edge.label;
            }
        }
        if ('color' in patch) {
            const color = typeof patch.color === 'string' ? patch.color.trim() : '';
            if ((edge.color ?? '') !== color) {
                changed = true;
            }
            if (color) {
                edge.color = color;
            } else {
                delete edge.color;
            }
        }
        if ('rationale' in patch) {
            const rationale =
                typeof patch.rationale === 'string' ? patch.rationale.trim().slice(0, 300) : '';
            if ((edge.rationale ?? '') !== rationale) {
                changed = true;
            }
            if (rationale) {
                edge.rationale = rationale;
            } else {
                delete edge.rationale;
            }
        }
        if ('kind' in patch) {
            const kind = patch.kind === 'manual' || patch.kind === 'confirmed' ? patch.kind : undefined;
            if ((edge.kind ?? '') !== (kind ?? '')) {
                changed = true;
            }
            if (kind) {
                edge.kind = kind;
            } else {
                delete edge.kind;
            }
        }
        if ('evidence' in patch) {
            const evidence = sanitizeEvidence(patch.evidence) ?? '';
            if ((edge.evidence ?? '') !== evidence) {
                changed = true;
            }
            if (evidence) {
                edge.evidence = evidence;
            } else {
                delete edge.evidence;
            }
        }
        return changed;
    }).edges;
}

/** Remove the edge with this exact from -> to pair. */
export function removeEdge(root: string, from: string, to: string): StoredEdge[] {
    const cleanFrom = sanitizeMember(from);
    const cleanTo = sanitizeMember(to);
    if (!cleanFrom || !cleanTo) {
        return loadEdges(root);
    }
    guardEdgeWrite(root, cleanFrom, cleanTo, '删除边');
    return updateCanvasDoc(root, (doc) => {
        const kept = doc.edges.filter((edge) => !(edge.from === cleanFrom && edge.to === cleanTo));
        if (kept.length === doc.edges.length) {
            return false;
        }
        doc.edges = kept;
        return true;
    }).edges;
}

/**
 * Write the `symbols:` block only (label / note / color / className / file /
 * line / kind), preserving nodes, groups, edges and unknown keys. Atomic, like
 * every other writer here.
 */
export function saveAnnotations(root: string, map: AnnotationMap, options?: { sources?: MapSources }): void {
    const file = groupsPath(root);
    const raw = readRawDoc(file) ?? {};
    const doc = canvasDocFromRaw(raw);
    // `map` is the merged symbols map; only main-file annotations are written here,
    // judged by the load-time snapshot so a transiently broken include cannot leak
    // fragment annotations into groups.yaml.
    const sources = writeSources(root, options?.sources, '保存注解');
    const cleaned = cleanSymbols(map);
    const kept: AnnotationMap = {};
    for (const [sym, value] of Object.entries(cleaned)) {
        if (mainOwned(sources, sources.symbols[sym])) {
            kept[sym] = value;
        }
    }
    doc.symbols = kept;
    writeCanvasDoc(root, doc, raw);
}

/** Patch one symbol's annotation (label / note / colour + attach-time fields) and
 * write it back. `null` or an empty string clears a field; omitted keys keep
 * their value. Returns the updated map. */
export function updateAnnotation(root: string, sym: string, patch: AnnotationPatch): AnnotationMap {
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        throw new MapWriteError(`更新注解：include 组合已坏（${loaded.errors.length} 个 error），先修 maps/*.yaml 再改图。`);
    }
    const key = (sym ?? '').trim();
    const owner = loaded.sources.symbols[key] ?? loaded.sources.nodes[key];
    if (owner !== undefined && !mainOwned(loaded.sources, owner)) {
        // Fragment-owned annotations live in the fragment file: copying one into
        // groups.yaml would duplicate the symbol id on the next merged load.
        throw new MapWriteError(
            `「${key}」属于 fragment ${owner}，由模块 owner 维护；画布不会把它的注解写进 groups.yaml（请改那个 maps/*.yaml）。`,
        );
    }
    const next = mergeAnnotation(loadCanvasDoc(root).symbols, sym, patch);
    saveAnnotations(root, next, { sources: loaded.sources });
    return next;
}

// ---------------------------------------------------------------------------
// Colours: one colour per block/module so a group reads as one thing.
// ---------------------------------------------------------------------------

/** Dark-theme friendly palette; the index is stable for a given group id. */
export const GROUP_PALETTE: readonly string[] = [
    '#4aa3ff',
    '#e5b567',
    '#7bd88f',
    '#f28779',
    '#b48ead',
    '#6ec6d8',
    '#d4a72c',
    '#9aa7b8',
];

/** Stable colour for a seed (group id / symbol): char-code sum modulo the palette. */
export function paletteColorFor(seed: string): string {
    if (!seed) {
        return GROUP_PALETTE[0];
    }
    let sum = 0;
    for (let i = 0; i < seed.length; i += 1) {
        sum += seed.charCodeAt(i);
    }
    return GROUP_PALETTE[sum % GROUP_PALETTE.length];
}

/** The colour a group is drawn with: its own colour, else the stable palette one. */
export function groupColor(group: GroupBox): string {
    const color = typeof group.color === 'string' ? group.color.trim() : '';
    return color.length > 0 ? color : paletteColorFor(group.id);
}

// ---------------------------------------------------------------------------
// Annotations (extended: label / note / color + attach-time metadata)
// ---------------------------------------------------------------------------

/** Trim, drop empty strings, keep only known keys — undefined means "no annotation". */
export function sanitizeAnnotation(value: SymbolAnnotation): SymbolAnnotation | undefined {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    const source = value as Record<string, unknown>;
    const out: SymbolAnnotation = {};
    for (const key of ['label', 'note', 'color', 'className', 'file', 'kind'] as const) {
        const raw = source[key];
        if (typeof raw !== 'string') {
            continue;
        }
        const trimmed = raw.trim();
        if (trimmed.length === 0) {
            continue;
        }
        out[key] = trimmed;
    }
    const evidenceKind = source.evidenceKind;
    if (typeof evidenceKind === 'string' && (EVIDENCE_KINDS as readonly string[]).includes(evidenceKind)) {
        out.evidenceKind = evidenceKind as EvidenceKind;
    }
    const line = source.line;
    if (typeof line === 'number' && Number.isFinite(line)) {
        out.line = Math.trunc(line);
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Add the fields the id already determines. An authored value always wins, so a
 * hand-corrected `className` survives; only a missing field is derived.
 */
export function fillDerivedFields(id: string, annotation: SymbolAnnotation): SymbolAnnotation {
    const out: SymbolAnnotation = { ...derivedAnnotationFields(id) };
    for (const [key, value] of Object.entries(annotation)) {
        if (value !== undefined) {
            (out as Record<string, unknown>)[key] = value;
        }
    }
    return out;
}

/**
 * Drop the fields that merely repeat the id, so `.cfiwv/groups.yaml` stays about what a
 * person decided. An entry that would be left with nothing is kept as it is: dropping it
 * would take the derived data away from the canvas on the next load.
 */
function elideDerived(id: string, annotation: SymbolAnnotation): SymbolAnnotation {
    const derived = derivedAnnotationFields(id) as Record<string, unknown>;
    const out: Record<string, unknown> = { ...annotation };
    for (const [key, value] of Object.entries(derived)) {
        if (out[key] === value) {
            delete out[key];
        }
    }
    return Object.keys(out).length > 0 ? (out as SymbolAnnotation) : annotation;
}

/** Patch shape for {@link mergeAnnotation}: `null` / empty string clears a field. */
export type AnnotationPatch = {
    label?: string | null;
    note?: string | null;
    color?: string | null;
    className?: string | null;
    file?: string | null;
    line?: number | null;
    kind?: string | null;
    evidenceKind?: EvidenceKind | null;
};

/** Merge one patch into the map; `null`/empty clears the field. Returns a new map. */
export function mergeAnnotation(map: AnnotationMap, sym: string, patch: AnnotationPatch): AnnotationMap {
    const next: AnnotationMap = { ...map };
    const current: SymbolAnnotation = { ...(next[sym] ?? {}) };
    for (const key of ['label', 'note', 'color', 'className', 'file', 'kind'] as const) {
        if (!(key in patch)) {
            continue;
        }
        const raw = patch[key];
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (raw === null || raw === undefined || trimmed.length === 0) {
            delete current[key];
        } else {
            current[key] = trimmed;
        }
    }
    if ('evidenceKind' in patch) {
        const value = patch.evidenceKind;
        if (value && (EVIDENCE_KINDS as readonly string[]).includes(value)) current.evidenceKind = value;
        else delete current.evidenceKind;
    }
    if ('line' in patch) {
        const line = patch.line;
        if (typeof line === 'number' && Number.isFinite(line)) {
            current.line = Math.trunc(line);
        } else {
            delete current.line;
        }
    }
    const clean = sanitizeAnnotation(current);
    if (clean) {
        next[sym] = clean;
    } else {
        delete next[sym];
    }
    return next;
}

// ---------------------------------------------------------------------------
// Grouping tree helpers (unchanged API)
// ---------------------------------------------------------------------------

/** Next free id for a level: `block-1`, `module-2`, `whole-3`. */
export function nextGroupId(groups: GroupBox[], level: GroupLevel): string {
    const prefix = level === 1 ? 'block' : level === 2 ? 'module' : `whole${level}`;
    const used = new Set(groups.map((group) => group.id));
    for (let i = 1; i < 10000; i += 1) {
        const id = `${prefix}-${i}`;
        if (!used.has(id)) {
            return id;
        }
    }
    return `${prefix}-${Date.now()}`;
}

/**
 * Level a member list would form: one above its members. All symbols => 1; a set of groups
 * that all sit at the same level => that level + 1. There is no ceiling: a group of
 * modules is a level 3, a group of those is a level 4.
 */
export function levelForMembers(groups: GroupBox[], members: string[]): GroupLevel | undefined {
    if (members.length === 0) {
        return undefined;
    }
    const byId = new Map(groups.map((group) => [group.id, group]));
    const refs = members.filter(isGroupRef);
    if (refs.length === 0) {
        return 1;
    }
    if (refs.length !== members.length) {
        return undefined; // mixing symbols and groups is not a level
    }
    const levels = new Set<number>();
    for (const ref of refs) {
        const group = byId.get(groupRefId(ref));
        if (!group) {
            return undefined;
        }
        levels.add(group.level);
    }
    if (levels.size !== 1) {
        return undefined;
    }
    return [...levels][0] + 1;
}

function commonPrefix(values: string[]): string {
    if (values.length === 0) {
        return '';
    }
    let prefix = values[0];
    for (const value of values.slice(1)) {
        while (prefix.length > 0 && !value.startsWith(prefix)) {
            prefix = prefix.slice(0, -1);
        }
    }
    return prefix;
}

/** Auto title proposal from the members: shared class/file prefix, else a level name. */
export function suggestGroupTitle(
    groups: GroupBox[],
    members: string[],
    labels: Record<string, string> = {},
): string {
    const level = levelForMembers(groups, members);
    if (level === 1) {
        const parts = members.map((member) => labels[member] ?? leafQName(member) ?? member);
        const prefix = commonPrefix(parts).replace(/[::/_-]+$/, '');
        if (prefix.length > 0) {
            return prefix.slice(0, 40);
        }
        const fileParts = members
            .map((member) => {
                const match = /^[a-z]+:([^:]+)/.exec(member);
                return match ? path.dirname(match[1]) : '';
            })
            .filter((value) => value.length > 0 && value !== '.');
        const filePrefix = commonPrefix(fileParts).replace(/\/+$/, '');
        return filePrefix.length > 0 ? path.basename(filePrefix) : 'Block';
    }
    if (level === 2) {
        return 'Module';
    }
    if (level === 3) {
        return 'Whole';
    }
    return 'Group';
}

export interface CreateGroupOptions {
    members: string[];
    title?: string;
    color?: string;
    labels?: Record<string, string>;
}

/** Create a group from a member list; returns the new list and the created group. */
export function createGroup(
    groups: GroupBox[],
    options: CreateGroupOptions,
): { groups: GroupBox[]; group?: GroupBox; reason?: string } {
    const members = [...new Set(options.members.map((member) => member.trim()).filter(Boolean))];
    if (members.length === 0) {
        return { groups, reason: 'nothing selected' };
    }
    const level = levelForMembers(groups, members);
    if (!level) {
        return {
            groups,
            reason: 'selection mixes symbols and groups (or groups of different levels)',
        };
    }
    // A node can live in one group per level only: drop it from its previous group of
    // the same level before adding it here.
    const cleaned = groups.map((group) => {
        if (group.level !== level) {
            return group;
        }
        const kept = group.members.filter((member) => !members.includes(member));
        return kept.length === group.members.length ? group : { ...group, members: kept };
    }).filter((group, i) => group.members.length > 0 || groups[i].members.length === 0 ||
        group.status || group.contract || group.interfaces || groups.some(g => g.members.includes(makeGroupRef(group.id))));
    const group: GroupBox = {
        id: nextGroupId(cleaned, level),
        title: options.title?.trim() || suggestGroupTitle(groups, members, options.labels),
        level,
        members,
    };
    if (options.color) {
        group.color = options.color;
    }
    return { groups: [...cleaned, group], group };
}

/** Patch one group (title / color / design fields / status); returns a new list. */
export function updateGroup(
    groups: GroupBox[],
    id: string,
    patch: {
        title?: string | null;
        color?: string | null;
        description?: string | null;
        contract?: string | null;
        interfaces?: string | null;
        nonGoals?: string | null;
        status?: string | null;
    },
): GroupBox[] {
    return groups.map((group) => {
        if (group.id !== id) {
            return group;
        }
        const next: GroupBox = { ...group };
        if ('title' in patch) {
            const title = typeof patch.title === 'string' ? patch.title.trim() : '';
            next.title = title.length > 0 ? title : group.id;
        }
        if ('color' in patch) {
            const color = typeof patch.color === 'string' ? patch.color.trim() : '';
            if (color.length > 0) {
                next.color = color;
            } else {
                delete next.color;
            }
        }
        if ('description' in patch) {
            const description = typeof patch.description === 'string' ? patch.description.trim().slice(0, 500) : '';
            if (description.length > 0) {
                next.description = description;
            } else {
                delete next.description;
            }
        }
        const setText = (key: 'contract' | 'interfaces' | 'nonGoals'): void => {
            if (!(key in patch)) {
                return;
            }
            const value = patch[key];
            const text = typeof value === 'string' ? value.trim().slice(0, 500) : '';
            if (text.length > 0) {
                next[key] = text;
            } else {
                delete next[key];
            }
        };
        setText('contract');
        setText('interfaces');
        setText('nonGoals');
        if ('status' in patch) {
            // Empty / null clears the label; an unusable value clears it too (the CLI
            // rejects a bad `--status` before it gets here).
            const status = typeof patch.status === 'string' ? patch.status.trim() : '';
            if (isGroupStatus(status)) {
                next.status = status;
            } else {
                delete next.status;
            }
        }
        return next;
    });
}

/** Result of a guarded group edit ({@link createGroupInMap} etc.): `reason` = refused. */
export interface GroupWriteResult {
    groups: GroupBox[];
    group?: GroupBox;
    reason?: string;
}

function brokenIncludeReason(loaded: MapDocResult): string | undefined {
    if (loaded.errors.length === 0) {
        return undefined;
    }
    return `include 组合已坏（${loaded.errors.length} 个 error，例如 ${loaded.errors[0].code}）：先修 maps/*.yaml 再改图`;
}

/**
 * `createGroup` guarded by the include ownership map. A fragment owns its symbols
 * and L1 groups: the canvas must not pull them into a new main-file group (that
 * would create a second L1 owner). A main-file L2 may still reference fragment L1
 * groups — that is the "main framework references global ids" pattern.
 */
export function createGroupInMap(
    root: string,
    groups: GroupBox[],
    options: CreateGroupOptions,
): GroupWriteResult {
    const loaded = loadMapDoc(root);
    const broken = brokenIncludeReason(loaded);
    if (broken) {
        return { groups, reason: broken };
    }
    const sources = loaded.sources;
    const members = [...new Set(options.members.map((member) => member.trim()).filter(Boolean))];
    if (members.length === 0) {
        return { groups, reason: 'nothing selected' };
    }
    for (const member of members) {
        if (isGroupRef(member)) {
            // L2 may group fragment-owned L1s; building an L1 out of them is not a thing
            // (createGroup would derive level 2 for group refs, so only guard symbols).
            continue;
        }
        const owner = sources.nodes[member] ?? sources.symbols[member];
        if (owner !== undefined && !mainOwned(sources, owner)) {
            return {
                groups,
                reason: `符号 ${member} 属于 fragment ${owner}，由模块 owner 维护；画布不能把它建进主图的新组`,
            };
        }
        const fragmentOwner = loaded.doc.groups.find(
            (group) => group.level === 1 && group.members.includes(member) && !mainOwned(sources, sources.groups[group.id]),
        );
        if (fragmentOwner) {
            return {
                groups,
                reason: `符号 ${member} 已属于 fragment ${sources.groups[fragmentOwner.id]} 的 group:${fragmentOwner.id}；不能再建一个主图 L1（会双重归属）`,
            };
        }
    }
    return createGroup(groups, {
        members: options.members,
        title: options.title,
        color: options.color,
        labels: options.labels,
    });
}

/** `deleteGroup` guarded by include ownership: a group the main file must not delete. */
export function deleteGroupInMap(root: string, groups: GroupBox[], id: string): GroupWriteResult {
    const loaded = loadMapDoc(root);
    const broken = brokenIncludeReason(loaded);
    if (broken) {
        return { groups, reason: broken };
    }
    const sources = loaded.sources;
    const owner = sources.groups[id];
    if (owner !== undefined && !mainOwned(sources, owner)) {
        return { groups, reason: `group:${id} 属于 fragment ${owner}，由模块 owner 维护；画布不能删除它（请改那个 maps/*.yaml）` };
    }
    const ref = makeGroupRef(id);
    const usage = knowledgeUse(loaded.doc, ref);
    if (usage) return { groups, reason: usage };
    for (const group of loaded.doc.groups) {
        if (!group.members.includes(ref)) {
            continue;
        }
        const groupOwner = sources.groups[group.id];
        if (groupOwner !== undefined && !mainOwned(sources, groupOwner)) {
            return {
                groups,
                reason: `fragment ${groupOwner} 的 group:${group.id} 还引用 group:${id}；画布不能删除它（会留下悬空引用，请先改 fragment）`,
            };
        }
    }
    for (const edge of loaded.doc.edges) {
        if (edge.from !== ref && edge.to !== ref) {
            continue;
        }
        const edgeOwner = sources.edges[`${edge.from}\u0000${edge.to}`];
        if (edgeOwner !== undefined && !mainOwned(sources, edgeOwner)) {
            return {
                groups,
                reason: `fragment ${edgeOwner} 的边 ${edge.from} → ${edge.to} 还引用 group:${id}；画布不能删除它（请先改 fragment）`,
            };
        }
    }
    return { groups: deleteGroup(groups, id) };
}

/** `updateGroup` guarded by include ownership (title/color/design fields of a fragment group). */
export function updateGroupInMap(
    root: string,
    groups: GroupBox[],
    id: string,
    patch: Parameters<typeof updateGroup>[2],
): GroupWriteResult {
    const loaded = loadMapDoc(root);
    const broken = brokenIncludeReason(loaded);
    if (broken) {
        return { groups, reason: broken };
    }
    const owner = loaded.sources.groups[id];
    if (owner !== undefined && !mainOwned(loaded.sources, owner)) {
        return { groups, reason: `group:${id} 属于 fragment ${owner}，由模块 owner 维护；画布不能改它（请改那个 maps/*.yaml）` };
    }
    return { groups: updateGroup(groups, id, patch) };
}

export interface GroupRenameOutcome {
    changed: boolean;
    /** 1 when the box itself was renamed. */
    groups: number;
    /** `group:<old>` member references rewritten. */
    members: number;
    /** Edges whose endpoint was rewritten. */
    edges: number;
}

/**
 * Rename one group id inside `groups.yaml`: the box, every `group:<old>` member
 * reference and both ends of stored edges. Layout/view/scenes are rewritten by
 * `mapDoctor.renameGroupAcrossFiles`, which calls this first.
 */
export function renameGroup(root: string, oldId: string, newId: string): GroupRenameOutcome {
    const outcome: GroupRenameOutcome = { changed: false, groups: 0, members: 0, edges: 0 };
    const fromId = (oldId ?? '').trim().replace(/^group:/, '');
    const toId = (newId ?? '').trim().replace(/^group:/, '');
    if (!fromId || !toId || fromId === toId) {
        return outcome;
    }
    const fromRef = makeGroupRef(fromId);
    const toRef = makeGroupRef(toId);
    // Include ownership: renaming inside groups.yaml must not leave fragment ids
    // dangling. A fragment-owned id (or a fragment that references it) is refused.
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        throw new MapWriteError(`重命名：include 组合已坏（${loaded.errors.length} 个 error），先修 maps/*.yaml 再改图。`);
    }
    const groupOwner = loaded.sources.groups[fromId];
    if (groupOwner !== undefined && !mainOwned(loaded.sources, groupOwner)) {
        throw new MapWriteError(`group:${fromId} 属于 fragment ${groupOwner}，由模块 owner 维护；画布不能改名（请改那个 maps/*.yaml）。`);
    }
    if (loaded.doc.groups.some((group) => group.id === toId)) {
        throw new Error(`group:${toId} 已经存在`);
    }
    for (const group of loaded.doc.groups) {
        if (!group.members.includes(fromRef)) {
            continue;
        }
        const owner = loaded.sources.groups[group.id];
        if (owner !== undefined && !mainOwned(loaded.sources, owner)) {
            throw new MapWriteError(`fragment ${owner} 的 group:${group.id} 还引用 group:${fromId}；画布不能改名（会留下悬空引用）。`);
        }
    }
    for (const edge of loaded.doc.edges) {
        if (edge.from !== fromRef && edge.to !== fromRef) {
            continue;
        }
        const owner = loaded.sources.edges[`${edge.from}\u0000${edge.to}`];
        if (owner !== undefined && !mainOwned(loaded.sources, owner)) {
            throw new MapWriteError(`fragment ${owner} 的边还引用 group:${fromId}；画布不能改名（会留下悬空引用）。`);
        }
    }
    updateCanvasDoc(root, (doc) => {
        if (doc.groups.some((group) => group.id === toId)) {
            throw new Error(`group:${toId} 已经存在`);
        }
        const box = doc.groups.find((group) => group.id === fromId);
        if (!box) {
            throw new Error(`group:${fromId} 不存在`);
        }
        box.id = toId;
        const knowledge = doc.knowledge as { concepts?: { refs?: string[]; citation?: {from?:string;to?:string} }[]; links?: StoredEdge[] } | undefined;
        for (const concept of knowledge?.concepts ?? []) {
            if (concept.refs) concept.refs = concept.refs.map(ref => ref === fromRef ? toRef : ref);
            if (concept.citation?.from === fromRef) concept.citation.from = toRef;
            if (concept.citation?.to === fromRef) concept.citation.to = toRef;
        }
        for (const link of knowledge?.links ?? []) {
            if (link.from === fromRef) link.from = toRef;
            if (link.to === fromRef) link.to = toRef;
        }
        outcome.groups = 1;
        for (const group of doc.groups) {
            let changed = false;
            group.members = group.members.map((member) => {
                if (member === fromRef) {
                    changed = true;
                    return toRef;
                }
                return member;
            });
            if (changed) {
                outcome.members += 1;
            }
        }
        for (const edge of doc.edges) {
            let changed = false;
            if (edge.from === fromRef) {
                edge.from = toRef;
                changed = true;
            }
            if (edge.to === fromRef) {
                edge.to = toRef;
                changed = true;
            }
            if (changed) {
                outcome.edges += 1;
            }
        }
        outcome.changed = true;
        return true;
    });
    return outcome;
}

/**
 * Move one function anchor into a level-1 block, or out of every block when
 * `groupId` is null. Blocks left empty by the move are dropped; blocks of level
 * 2/3 are untouched (they reference blocks, not symbols).
 */
export function moveNodeToGroup(root: string, sym: string, groupId: string | null): CanvasDoc {
    const cleanSym = sanitizeMember(sym);
    if (!cleanSym) {
        return loadCanvasDoc(root);
    }
    const cleanGroup = groupId === null ? null : sanitizeMember(groupId);
    // Moving a node across the include boundary would either delete a main-file L1
    // (leaving a fragment/module dangling) or write a fragment node into groups.yaml.
    // Both directions are refused with an explicit error; the caller shows a toast.
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        throw new MapWriteError(`移动节点：include 组合已坏（${loaded.errors.length} 个 error），先修 maps/*.yaml 再改图。`);
    }
    const sources = loaded.sources;
    const nodeOwner = sources.nodes[cleanSym] ?? sources.symbols[cleanSym];
    if (nodeOwner !== undefined && !mainOwned(sources, nodeOwner)) {
        throw new MapWriteError(`节点 ${cleanSym} 属于 fragment ${nodeOwner}，由模块 owner 维护；画布不能把它移进/移出主图的组（请改那个 maps/*.yaml）。`);
    }
    if (cleanGroup) {
        const target = loaded.doc.groups.find((group) => group.id === cleanGroup && group.level === 1);
        if (!target) {
            throw new MapWriteError(`目标 group:${cleanGroup} 不存在或不是 L1 构件；节点不能移动。`);
        }
        const targetOwner = sources.groups[cleanGroup];
        if (targetOwner !== undefined && !mainOwned(sources, targetOwner)) {
            throw new MapWriteError(`目标组 group:${cleanGroup} 属于 fragment ${targetOwner}；画布不能把节点移进它（请改那个 maps/*.yaml）。`);
        }
    }
    for (const group of loaded.doc.groups) {
        if (group.level !== 1 || !group.members.includes(cleanSym)) {
            continue;
        }
        const groupOwner = sources.groups[group.id];
        if (groupOwner !== undefined && !mainOwned(sources, groupOwner)) {
            throw new MapWriteError(`节点 ${cleanSym} 当前属于 fragment ${groupOwner} 的 group:${group.id}；画布不能把它移出（会留下 fragment 内的悬空归属）。`);
        }
    }
    updateCanvasDoc(root, (doc) => {
        const before = JSON.stringify(doc.groups);
        doc.groups = doc.groups
            .map((group) => {
                if (group.level !== 1 || !group.members.includes(cleanSym)) {
                    return group;
                }
                const members = group.members.filter((member) => member !== cleanSym);
                return members.length === group.members.length ? group : { ...group, members };
            })
            .filter((group, i) => group.level !== 1 || group.members.length > 0 || group.id === cleanGroup ||
                doc.groups[i].members.length === 0 || group.status || group.contract ||
                knowledgeUse(doc, makeGroupRef(group.id)) ||
                doc.groups.some(g => g.members.includes(makeGroupRef(group.id))) ||
                doc.edges.some(e => e.from === makeGroupRef(group.id) || e.to === makeGroupRef(group.id)));
        if (cleanGroup) {
            const target = doc.groups.find((group) => group.id === cleanGroup && group.level === 1);
            if (target && !target.members.includes(cleanSym)) {
                target.members = [...target.members, cleanSym];
            }
        }
        return before !== JSON.stringify(doc.groups);
    });
    return loadMapDoc(root).doc;
}

/**
 * Delete a group and every reference to it from other groups. Children of a
 * deleted module/whole become free-standing again (never silently orphaned).
 */
export function deleteGroup(groups: GroupBox[], id: string): GroupBox[] {
    const ref = makeGroupRef(id);
    return groups
        .filter((group) => group.id !== id)
        .map((group) => ({ ...group, members: group.members.filter((member) => member !== ref) }));
}

/** All symbols that belong to a group, recursively (level 2/3 expand to symbols). */
export function symbolsOf(groups: GroupBox[], id: string, seen = new Set<string>()): string[] {
    if (seen.has(id)) {
        return [];
    }
    seen.add(id);
    const group = groups.find((entry) => entry.id === id);
    if (!group) {
        return [];
    }
    const out: string[] = [];
    for (const member of group.members) {
        if (isGroupRef(member)) {
            out.push(...symbolsOf(groups, groupRefId(member), seen));
        } else {
            out.push(member);
        }
    }
    return out;
}

/** True when any group claims this symbol (used to keep chain nodes tidy). */
export function groupOfSymbol(groups: GroupBox[], sym: string, level?: GroupLevel): GroupBox | undefined {
    return groups.find((group) => (level === undefined || group.level === level) && group.members.includes(sym));
}
