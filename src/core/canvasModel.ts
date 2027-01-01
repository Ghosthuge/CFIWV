// src/core/canvasModel.ts
// The drawio-style canvas model: layers L0..L3, drilled by group.
//
// Pure data — no disk, no `vscode` import. The panel hands in what it read
// (`groups.yaml` + `layout.json`) and gets back everything the renderer needs:
// the nodes of the current layer, the aggregated edges, the breadcrumbs and the
// saved positions. Same block/module => same colour, because that is what makes
// a hand-built picture readable.

import * as path from 'path';
import type { ViewDef } from './views';
import type { ArchitectureScope, ArchitectureObject, ArchitectureMembership, ArchitectureRelation } from './architectures';
import {
    groupColor,
    groupRefId,
    isGroupRef,
    makeGroupRef,
    sortBands,
    symbolsOf,
    type AnnotationMap,
    type BandDef,
    type GroupBox,
    type GroupLevel,
    type GroupStatus,
    type HandleSide,
    type EvidenceKind,
    type StoredEdge,
} from './groups';
import type { PlayScene } from './playback';
import { splitQName } from './sym';

/** 0 = functions, 1 = blocks, 2 = modules, 3 = whole. */
export type CanvasLevel = number;

export interface CanvasNode {
    role?: GroupBox['role'];
    /** L0: the function anchor; L>=1: `group:<id>`. */
    sym: string;
    /** Display name: symbol label (or short name) / group title. */
    label: string;
    /** The un-renamed short name / group title. */
    baseLabel: string;
    kind: 'function' | 'group';
    /** Optional semantic kind for a non-code object. `kind` stays compatible with the renderer. */
    evidenceKind?: EvidenceKind;
    level: CanvasLevel;
    className?: string;
    file?: string;
    line?: number;
    /** Resolved colour (same block => same colour). */
    color?: string;
    note?: string;
    /** Group nodes: number of symbols inside, recursively. */
    memberCount?: number;
    /** Groups this node lives in, innermost first (block -> module -> whole). */
    ancestors?: Array<{ level: GroupLevel; id: string; title: string }>;
    /** Band this node belongs to (L0: its block, L1+: its module) — owned here, not by the webview. */
    band?: { id: string; title: string };
    /** Group nodes: the free-form description ("what this box does"). */
    description?: string;
    /** Group nodes: the functions inside, flattened (capped for the wire). */
    memberSyms?: Array<{ sym: string; label: string; kind?: string; count?: number; file?: string }>;
    /** How many members the group has in total (memberSyms is capped). */
    memberTotal?: number;
    /** Legacy L2 band (host | feature | support); custom-band maps set `band` instead. */
    layer?: string;
    /** L1 design note: what this step promises (input -> output / failure). */
    contract?: string;
    /** L2 design note: the only ways others may use this module. */
    interfaces?: string;
    /** L2 design note: what this module deliberately does not do. */
    nonGoals?: string;
    /** L2+/L3 module card: its child components (L1 groups) with function counts. */
    components?: Array<{ id: string; title: string; count: number }>;
    /**
     * Group nodes: how far this box has landed (design | impl | verified). Only present when
     * `groups.yaml` authored it — an unlabelled group carries no `status` key at all, so the
     * webview can tell "未标注" from "design" and draw nothing for the former.
     */
    status?: GroupStatus;
    inEdges: number;
    outEdges: number;
}

export interface CanvasEdge {
    flow?: StoredEdge['flow'];
    id: string;
    from: string;
    to: string;
    label?: string;
    kind: 'manual' | 'confirmed' | 'aggregate';
    /** Aggregated edges: how many stored edges were rolled up. */
    n?: number;
    color?: string;
    /** Port the arrow leaves from; the renderer falls back to `r`. */
    fromHandle?: HandleSide;
    /** Port the arrow arrives at; the renderer falls back to `l`. */
    toHandle?: HandleSide;
    /** Design note: why this relationship exists. */
    rationale?: string;
    evidence?: string;
    /** Explicit architecture relation, independent of bottom-up call counts. */
    declared?: boolean;
    supportingCount?: number;
}

export interface CanvasCrumb {
    level: CanvasLevel;
    groupId?: string;
    title: string;
}

/**
 * One custom L2 band handed to the webview. `id` is the raw id authored in `bands:`
 * (`access`), not the `band:access` scene-symbol form; the webview folds a band by this
 * id (folded stub = `band:access`). Legacy maps never carry this list.
 */
export interface CanvasBand {
    id: string;
    title: string;
    order?: number;
    /** Resolved colour: authored `color`, else the band palette by declaration order. */
    color: string;
}

/** One authoring problem from either scene schema (v1 beats or v2 frames/steps). */
export interface CanvasSceneIssue {
    code: string;
    severity: 'error' | 'warn';
    sceneId: string;
    frameIndex?: number;
    stepIndex?: number;
    beatIndex?: number;
    line?: number;
    column?: number;
    detail: string;
}

/** v1 scene shape: flat beats, always played at L0. Upgraded by `playback.fromV1`. */
export interface LegacyCanvasScene {
    id: string;
    title: string;
    subtitle?: string;
    beats: Array<{ title: string; note?: string; syms: string[]; flow?: Array<[string, string]> }>;
}

/** What the webview gets from `.cfiwv/scenes.yaml`, whichever schema wrote it. */
export interface CanvasScenes {
    schema?: 'cfiwv-scenes/1' | 'cfiwv-scenes/2';
    scenes: Array<PlayScene | LegacyCanvasScene>;
    issues: CanvasSceneIssue[];
    error?: string;
}

export interface CanvasModel {
    schema: 'cfiwv-canvas/1';
    /** One-sentence answer to "what is this system" (L3 header). */
    summary?: string;
    level: CanvasLevel;
    parentGroupId?: string;
    crumbs: CanvasCrumb[];
    nodes: CanvasNode[];
    edges: CanvasEdge[];
    layout: Record<string, { x: number; y: number }>;
    /** Every group in the file, for the "move into block" picker. */
    allGroups: Array<{ id: string; title: string; level: GroupLevel }>;
    /**
     * Custom L2 bands in display order (`bands:` in groups.yaml). Absent on legacy maps:
     * the webview then derives the three `layer:*` partitions exactly as before.
     */
    bands?: CanvasBand[];
    /** Bands the user folded at this level (the webview draws a stub for each). */
    hiddenBands?: string[];
    /**
     * L2 partition view for this level, from `.cfiwv/local/view.json` (a saved preference, not
     * webview state): `true` = one panel per architecture layer, `false` = the full module
     * wiring. Missing/true is the default; the webview mirrors it into its local view mode.
     */
    viewCompact?: boolean;
    /** Modules the user folded inside their band (L3 draws a stub card for each). */
    foldedModules?: string[];
    /** L0 sym -> owning group per level, for lifting scenes onto L1/L2/L3. */
    liftIndex?: { [sym: string]: Partial<Record<1 | 2 | 3, string>> };
    /** Floating diagram window position (persisted in `.cfiwv/local/`, not committed). */
    viewWindow?: { x: number; y: number; width: number; height: number };
    /** Authored diagrams from `.cfiwv/views.yaml` (same-level node subsets). */
    views?: ViewDef[];
    /** Declared architecture scopes and many-to-many abstract memberships. */
    architectures?: ArchitectureScope[];
    architectureObjects?: ArchitectureObject[];
    architectureMemberships?: ArchitectureMembership[];
    architectureRelations?: ArchitectureRelation[];
    architecturesError?: string;
    /** views.yaml problems + scene<->view consistency problems. */
    viewsIssues?: Array<{ code: string; severity: 'error' | 'warn'; viewId?: string; detail: string }>;
    viewsError?: string;
    /** Set when `.cfiwv/groups.yaml` failed to parse: the canvas shows a sticky banner
     *  instead of the "nothing attached yet" hint. */
    loadError?: string;
    /** Authored scenes (validated against the L0 model) and any authoring issues.
     *  `schema` tells the webview which player contract is in use: v1 flat beats or v2
     *  frames + steps. The webview upgrades v1 scenes through `playback.fromV1`. */
    scenes?: CanvasScenes;
    /** Undo/redo availability, owned by the host; the toolbar mirrors it. */
    history?: { undo: boolean; redo: boolean };
    /** Global playback defaults from the `cfiwv.playback.*` settings. */
    playback?: { intervalSec: number; singleStep: boolean };
    stats: { nodes: number; edges: number; groups: number; ungrouped: number };
}

export interface BuildCanvasInput {
    groups: GroupBox[];
    nodes: string[];
    edges: StoredEdge[];
    symbols: AnnotationMap;
    layout: Record<string, { x: number; y: number }>;
    level: CanvasLevel;
    parentGroupId?: string;
    /**
     * The authored top-level `bands:`, when the map declares them. Absent = legacy map:
     * output stays byte-identical to the old three-band model.
     */
    bands?: BandDef[];
}

const LEVEL_TITLES: Record<CanvasLevel, string> = {
    0: 'L0 函数',
    1: 'L1 构件',
    2: 'L2 模块',
    3: 'L3 整体',
};

/** `L0 函数` / `L1 构件` / `L2 模块` / `L3 整体` / `L<N> ...` for deeper layers. */
export function levelTitle(level: CanvasLevel): string {
    return LEVEL_TITLES[level] ?? `L${level}`;
}

/**
 * Band id the canvas folds this node by: the host-sent `band` when present, otherwise the L2
 * architecture partition (`layer:host|feature|support`) authored in groups.yaml. The webview
 * derives the same id in cluster.js (bandInfoOf); keeping both in sync is what lets the
 * BandPanel fold a partition and the host remember it in view.json.
 */
export function bandIdOf(node: CanvasNode): string | undefined {
    if (node && node.band && node.band.id) {
        return node.band.id;
    }
    if (node && node.kind === 'group' && node.level === 2 && typeof node.layer === 'string' && node.layer.length > 0) {
        return 'layer:' + node.layer;
    }
    return undefined;
}

/**
 * The band ids the current level can fold, in model order: the authored L2 bands first
 * (empty ones included, so checking off an empty band stays checked in view.json), then
 * every band the nodes actually draw. L0/L1 never contribute `model.bands`: their panels
 * are the block/module bands, so the L2 band list must not leak into them (MF1).
 */
export function bandIdsOf(model: CanvasModel): string[] {
    const out: string[] = [];
    if (model.level === 2 && Array.isArray(model.bands)) {
        for (const band of model.bands) {
            if (!out.includes(band.id)) {
                out.push(band.id);
            }
        }
    }
    for (const node of model.nodes) {
        const id = bandIdOf(node);
        if (id && !out.includes(id)) {
            out.push(id);
        }
    }
    return out;
}

/**
 * Short display name for a symbol id:
 *  - `method:src/a.cpp:ns::Cls::run` -> `run`
 *  - `function:src/a.cpp:main`       -> `main`
 *  - `file:src/a.cpp`                -> `a.cpp`
 */
export function shortSymbolName(sym: string): string {
    const text = typeof sym === 'string' ? sym.trim() : '';
    if (text.length === 0) {
        return text;
    }
    const kindSep = text.indexOf(':');
    const rest = kindSep >= 0 ? text.slice(kindSep + 1) : text;
    const qnameSep = rest.indexOf(':');
    if (qnameSep >= 0) {
        const qname = rest.slice(qnameSep + 1);
        const parts = splitQName(qname);
        return parts.length > 0 ? parts[parts.length - 1] : qname || rest;
    }
    return path.basename(rest) || rest;
}

function normalizeLevel(level: number): CanvasLevel {
    // Depth is unbounded: an L3 is a real layer now, not a stale request to be clamped.
    return Number.isInteger(level) && level >= 0 ? level : 0;
}

/**
 * Colour by the module a group belongs to: every top-level group gets its own hue, and
 * depth only changes lightness — so a module and everything inside it share a colour
 * family instead of the old palette hashing 6 blocks onto 8 colours (which collided).
 */
const BAND_HUES = [205, 38, 150, 20, 265, 320, 95, 175, 240, 60];

function topGroupOf(groups: GroupBox[], group: GroupBox): GroupBox {
    let current = group;
    const seen = new Set<string>();
    for (;;) {
        const parent = groups.find((candidate) => candidate.members.includes(makeGroupRef(current.id)));
        if (!parent || seen.has(parent.id)) {
            return current;
        }
        seen.add(parent.id);
        current = parent;
    }
}

function hueIndexOf(groups: GroupBox[], top: GroupBox): number {
    const tops = groups
        .filter((candidate) => !groups.some((other) => other.members.includes(makeGroupRef(candidate.id))))
        .map((candidate) => candidate.id)
        .sort();
    const index = tops.indexOf(top.id);
    return index >= 0 ? index : 0;
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
    const s = saturation;
    const l = lightness;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = l - c / 2;
    const [r, g, b] = hue < 60 ? [c, x, 0]
        : hue < 120 ? [x, c, 0]
            : hue < 180 ? [0, c, x]
                : hue < 240 ? [0, x, c]
                    : hue < 300 ? [x, 0, c]
                        : [c, 0, x];
    const hex = (value: number) => Math.round((value + m) * 255).toString(16).padStart(2, '0');
    return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** Colour for a group box (or the block a function belongs to). */
function bandColor(groups: GroupBox[], group: GroupBox | undefined): string | undefined {
    if (!group) {
        return undefined;
    }
    if (group.color) {
        return group.color;
    }
    const top = topGroupOf(groups, group);
    const hue = BAND_HUES[hueIndexOf(groups, top) % BAND_HUES.length];
    const lightness = group.level === 1 ? 0.6 : group.level === 2 ? 0.52 : 0.44;
    return hslToHex(hue, 0.45, lightness);
}

/** Custom-band colour: the authored one, else the palette by declaration order. */
function customBandColor(entry: { band: BandDef; index: number }): string {
    const authored = typeof entry.band.color === 'string' ? entry.band.color.trim() : '';
    return authored.length > 0 ? authored : hslToHex(BAND_HUES[entry.index % BAND_HUES.length], 0.45, 0.52);
}

/** First group at `level` whose (recursive) members include `sym`. */
function ownerIndex(groups: GroupBox[], level: GroupLevel): Map<string, GroupBox> {
    const owner = new Map<string, GroupBox>();
    for (const group of groups) {
        if (group.level !== level) {
            continue;
        }
        for (const sym of symbolsOf(groups, group.id)) {
            if (!owner.has(sym)) {
                owner.set(sym, group);
            }
        }
    }
    return owner;
}

function dedupe(values: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of values) {
        if (seen.has(value)) {
            continue;
        }
        seen.add(value);
        out.push(value);
    }
    return out;
}

/** Parent of every group ref, so a drilled group can list its ancestors. */
function ancestorChain(groups: GroupBox[], id: string): GroupBox[] {
    const parentOf = new Map<string, GroupBox>();
    for (const group of groups) {
        for (const member of group.members) {
            if (!isGroupRef(member)) {
                continue;
            }
            const childId = groupRefId(member);
            if (!parentOf.has(childId)) {
                parentOf.set(childId, group);
            }
        }
    }
    const chain: GroupBox[] = [];
    const seen = new Set<string>([id]);
    let current = parentOf.get(id);
    while (current && !seen.has(current.id)) {
        chain.push(current);
        seen.add(current.id);
        current = parentOf.get(current.id);
    }
    // Outermost first: the breadcrumb reads root -> current.
    return chain.reverse();
}

function sameCrumb(a: CanvasCrumb, b: CanvasCrumb): boolean {
    return a.level === b.level && a.title === b.title && a.groupId === b.groupId;
}

function buildCrumbs(groups: GroupBox[], level: CanvasLevel, parentGroupId?: string): CanvasCrumb[] {
    const crumbs: CanvasCrumb[] = [{ level: 0, title: levelTitle(0) }];
    const parent = parentGroupId ? groups.find((group) => group.id === parentGroupId) : undefined;
    if (parent) {
        for (const ancestor of ancestorChain(groups, parent.id)) {
            crumbs.push({ level: normalizeLevel(ancestor.level), groupId: ancestor.id, title: ancestor.title });
        }
        crumbs.push({ level: normalizeLevel(parent.level), groupId: parent.id, title: parent.title });
    }
    // L0 is already the first crumb; deeper views end with the layer label so the
    // header reads `L0 函数 / <drilled group> / L1 构件`.
    if (level > 0) {
        if (parent) {
            crumbs.push({ level, groupId: parent.id, title: levelTitle(level) });
        } else {
            crumbs.push({ level, title: levelTitle(level) });
        }
    }
    const out: CanvasCrumb[] = [];
    for (const crumb of crumbs) {
        const previous = out.length > 0 ? out[out.length - 1] : undefined;
        if (previous && sameCrumb(previous, crumb)) {
            continue;
        }
        out.push(crumb);
    }
    return out;
}

function annotationLabel(symbols: AnnotationMap, sym: string): string | undefined {
    const label = symbols[sym]?.label;
    return typeof label === 'string' && label.trim().length > 0 ? label.trim() : undefined;
}

// An edge cannot declare an L0 node. Use the same whitelist for the full
// picture and its one-hop drill context, including mixed symbol/group edges.
function l0Candidates(input: BuildCanvasInput): string[] {
    const all = dedupe(input.nodes.filter(sym => !isGroupRef(sym)));
    if (!input.parentGroupId) return all;
    const members = new Set(symbolsOf(input.groups, input.parentGroupId));
    const base = all.filter(sym => members.has(sym));
    const inside = new Set(base);
    const allowed = new Set(all);
    const visible = new Set(base);
    for (const { from, to } of input.edges) {
        if (inside.has(from) && allowed.has(to)) visible.add(to);
        if (inside.has(to) && allowed.has(from)) visible.add(from);
    }
    return [...visible];
}

const MAX_MEMBER_SYMS = 200;

/** `function:src/a.ts:qname` -> `src/a.ts`; ids carry the file, never the line. */
function memberFileOf(sym: string): string | undefined {
    const parts = sym.split(':');
    return parts.length >= 3 && parts[0] !== 'group' ? parts[1] : undefined;
}

/** The group one level above `groupId`, if the tree has one. */
function parentGroupOf(groups: GroupBox[], groupId: string): GroupBox | undefined {
    const ref = makeGroupRef(groupId);
    return groups.find((group) => group.members.includes(ref));
}

/** Owner chain of a group, innermost first. */
function ancestorsOf(
    groups: GroupBox[],
    ownerId: string | undefined,
): Array<{ level: GroupLevel; id: string; title: string }> {
    const out: Array<{ level: GroupLevel; id: string; title: string }> = [];
    const seen = new Set<string>();
    let current = ownerId ? groups.find((group) => group.id === ownerId) : undefined;
    while (current && !seen.has(current.id)) {
        seen.add(current.id);
        out.push({ level: current.level, id: current.id, title: current.title });
        current = parentGroupOf(groups, current.id);
    }
    return out;
}

function buildFunctionLayer(input: BuildCanvasInput): {
    nodes: CanvasNode[];
    edges: CanvasEdge[];
    groups: number;
    ungrouped: number;
} {
    const candidates = l0Candidates(input);
    const owners = ownerIndex(input.groups, 1);
    const bySym = new Map<string, CanvasNode>();
    const nodes: CanvasNode[] = [];
    for (const sym of candidates) {
        const annotation = input.symbols[sym];
        const baseLabel = shortSymbolName(sym);
        const label = annotationLabel(input.symbols, sym) ?? baseLabel;
        const node: CanvasNode = {
            sym,
            label,
            baseLabel,
            kind: 'function',
            level: 0,
            inEdges: 0,
            outEdges: 0,
        };
        if (annotation?.evidenceKind) {
            node.evidenceKind = annotation.evidenceKind;
        }
        if (annotation?.className) {
            node.className = annotation.className;
        }
        if (annotation?.file) {
            node.file = annotation.file;
        }
        if (annotation?.line !== undefined) {
            node.line = annotation.line;
        }
        if (annotation?.note) {
            node.note = annotation.note;
        }
        // Same block => same colour; an explicit symbol colour wins.
        const explicit = typeof annotation?.color === 'string' ? annotation.color.trim() : '';
        const owner = owners.get(sym);
        const color = explicit.length > 0 ? explicit : bandColor(input.groups, owner);
        if (color) {
            node.color = color;
        }
        const chain = ancestorsOf(input.groups, owner ? owner.id : undefined);
        if (chain.length > 0) {
            node.ancestors = chain;
            node.band = { id: chain[0].id, title: chain[0].title };
        }
        bySym.set(sym, node);
        nodes.push(node);
    }

    const edges: CanvasEdge[] = [];
    const seen = new Set<string>();
    for (const edge of input.edges) {
        if (!bySym.has(edge.from) || !bySym.has(edge.to)) {
            continue;
        }
        const id = `edge:${edge.from}->${edge.to}`;
        if (seen.has(id)) {
            continue;
        }
        seen.add(id);
        const drawn: CanvasEdge = {
            id,
            from: edge.from,
            to: edge.to,
            kind: edge.kind === 'confirmed' ? 'confirmed' : 'manual',
        };
        if (edge.label) {
            drawn.label = edge.label;
        }
        if (edge.color) {
            drawn.color = edge.color;
        }
        if (edge.fromHandle) {
            drawn.fromHandle = edge.fromHandle;
        }
        if (edge.toHandle) {
            drawn.toHandle = edge.toHandle;
        }
        if (edge.rationale) {
            drawn.rationale = edge.rationale;
        }
        if (edge.flow) drawn.flow = edge.flow;
        if (edge.evidence) drawn.evidence = edge.evidence;
        edges.push(drawn);
        const from = bySym.get(edge.from);
        const to = bySym.get(edge.to);
        if (from) from.outEdges += 1;
        if (to) to.inEdges += 1;
    }

    const groupIds = new Set<string>();
    for (const node of nodes) {
        const owner = owners.get(node.sym);
        if (owner) {
            groupIds.add(owner.id);
        }
    }
    return { nodes, edges, groups: groupIds.size, ungrouped: nodes.filter(node => !node.band).length };
}

function buildGroupLayer(input: BuildCanvasInput, level: GroupLevel): {
    nodes: CanvasNode[];
    edges: CanvasEdge[];
    groups: number;
    ungrouped: number;
} {
    // Custom bands only partition L2 modules; L1 views keep their module band as before.
    // The palette index is the DECLARATION index (not the sorted/display one), so editing
    // an `order` never changes a band's colour; authored `color` still wins.
    const bandIndex = input.bands === undefined || level !== 2
        ? undefined
        : new Map(input.bands.map((band, index) => [band.id, { band, index }]));
    const customBandOf = (group: GroupBox): { band: BandDef; index: number } | undefined => {
        if (!bandIndex) {
            return undefined;
        }
        const id = group.band ?? group.layer;
        return id ? bandIndex.get(id) : undefined;
    };
    const parent = input.parentGroupId ? input.groups.find((group) => group.id === input.parentGroupId) : undefined;
    let visible: GroupBox[];
    if (parent && parent.level === level + 1) {
        const seen = new Set<string>();
        visible = [];
        for (const member of parent.members) {
            if (!isGroupRef(member)) {
                continue;
            }
            const id = groupRefId(member);
            const group = input.groups.find((entry) => entry.id === id && entry.level === level);
            if (group && !seen.has(group.id)) {
                seen.add(group.id);
                visible.push(group);
            }
        }
    } else {
        visible = input.groups.filter((group) => group.level === level);
    }

    const parentOf = new Map<string, string>();
    for (const group of input.groups) {
        for (const member of group.members || []) {
            if (isGroupRef(member)) {
                parentOf.set(groupRefId(member), group.id);
            }
        }
    }
    const owners = ownerIndex(input.groups, level);
    // Incident edge count per function: the members table sorts nothing but shows
    // how busy a member is, and the number is cheap to compute once here.
    const degree = new Map<string, number>();
    for (const edge of input.edges) {
        degree.set(edge.from, (degree.get(edge.from) || 0) + 1);
        degree.set(edge.to, (degree.get(edge.to) || 0) + 1);
    }
    const bySym = new Map<string, CanvasNode>();
    const nodes: CanvasNode[] = [];
    for (const group of visible) {
        const sym = `group:${group.id}`;
        const customBand = customBandOf(group);
        const node: CanvasNode = {
            sym,
            label: group.title,
            baseLabel: group.title,
            kind: 'group',
            level: normalizeLevel(level),
            memberCount: symbolsOf(input.groups, group.id).length,
            color: customBand ? customBandColor(customBand) : bandColor(input.groups, group),
            inEdges: 0,
            outEdges: 0,
        };
        if (group.description) {
            node.description = group.description;
        }
        if (group.layer) {
            node.layer = group.layer;
        }
        if (group.contract) {
            node.contract = group.contract;
        }
        if (group.interfaces) {
            node.interfaces = group.interfaces;
        }
        if (group.role) node.role = group.role;
        if (group.nonGoals) {
            node.nonGoals = group.nonGoals;
        }
        // Absent stays absent: an unlabelled group must not reach the canvas as `design`.
        if (group.status) {
            node.status = group.status;
        }
        const members = symbolsOf(input.groups, group.id);
        if (members.length > 0) {
            node.memberTotal = members.length;
            node.memberSyms = members.slice(0, MAX_MEMBER_SYMS).map((member) => ({
                sym: member,
                label: annotationLabel(input.symbols, member) ?? shortSymbolName(member),
                kind: member.split(':')[0],
                count: degree.get(member) || 0,
                file: memberFileOf(member),
            }));
        }
        const children = input.groups.filter(
            (child) => child.level === group.level - 1 && parentOf.get(child.id) === group.id,
        );
        if (children.length > 0) {
            node.components = children.map((child) => ({
                id: child.id,
                title: child.title,
                count: symbolsOf(input.groups, child.id).length,
            }));
        }
        const above = ancestorsOf(input.groups, group.id).slice(1);
        if (above.length > 0) {
            node.ancestors = above;
            node.band = { id: above[0].id, title: above[0].title };
        }
        if (customBand) {
            // Custom L2 band wins over any ancestor convention: the webview groups these
            // cards into `bands:` panels by this id.
            node.band = { id: customBand.band.id, title: customBand.band.title };
        }
        bySym.set(sym, node);
        nodes.push(node);
    }

    // An authored group edge exists even with zero function anchors. Resolve
    // descendant group ids as well as leaves for lifting a block link to L2.
    const groupsById = new Map(input.groups.map(g => [g.id, g]));
    for (const child of input.groups) {
        let owner: GroupBox | undefined = child;
        const seen = new Set<string>();
        while (owner && owner.level < level && !seen.has(owner.id)) {
            seen.add(owner.id);
            owner = groupsById.get(parentOf.get(owner.id) ?? '');
        }
        if (owner?.level === level) owners.set('group:' + child.id, owner);
    }
    const declared = new Map<string, CanvasEdge>();
    const aggregates = new Map<string, { from: string; to: string; count: number; confirmed: boolean; flow?: StoredEdge['flow']; label?: string }>();
    let ungrouped = 0;
    for (const edge of input.edges) {
        const fromGroup = owners.get(edge.from);
        const toGroup = owners.get(edge.to);
        if (!fromGroup || !toGroup) {
            ungrouped += 1;
            continue;
        }
        if (fromGroup.id === toGroup.id) {
            continue; // an edge inside one box never leaves it
        }
        const fromSym = `group:${fromGroup.id}`;
        const toSym = `group:${toGroup.id}`;
        if (!bySym.has(fromSym) || !bySym.has(toSym)) {
            continue; // drilled view: the connection leaves the visible box set
        }
        const key = `${fromGroup.id}->${toGroup.id}`;
        if (edge.from === fromSym && edge.to === toSym) {
            declared.set(key, { ...edge, id: 'edge:' + fromSym + '->' + toSym, kind: edge.kind ?? 'manual', declared: true });
            continue;
        }
        const existing = aggregates.get(key);
        if (existing) {
            existing.count += 1;
            if (existing.flow !== edge.flow) existing.flow = undefined;
            existing.confirmed = existing.confirmed && edge.kind === 'confirmed';
            if (!existing.label && edge.label) {
                existing.label = edge.label;
            }
        } else {
            aggregates.set(key, {
                from: fromSym,
                to: toSym,
                count: 1,
                flow: edge.flow,
                confirmed: edge.kind === 'confirmed',
                label: edge.label,
            });
        }
    }

    const edges: CanvasEdge[] = [...declared.values()];
    for (const edge of edges) {
        bySym.get(edge.from)!.outEdges++;
        bySym.get(edge.to)!.inEdges++;
    }
    for (const [key, entry] of aggregates) {
        const explicit = declared.get(key);
        if (explicit) {
            // Keep the authored label, identity and review status on the only visible edge.
            explicit.supportingCount = entry.count;
            continue;
        }
        const drawn: CanvasEdge = {
            id: `agg:${entry.from}->${entry.to}`,
            from: entry.from,
            to: entry.to,
            // Every stored edge of the aggregate must be confirmed to keep the mark.
            kind: entry.confirmed ? 'confirmed' : 'manual',
            n: entry.count,
        };
        if (entry.flow) drawn.flow = entry.flow;
        if (entry.count > 1) {
            drawn.label = `${entry.count} 条`;
        } else if (entry.label) {
            drawn.label = entry.label;
        }
        edges.push(drawn);
        const from = bySym.get(entry.from);
        const to = bySym.get(entry.to);
        if (from) from.outEdges += entry.count;
        if (to) to.inEdges += entry.count;
    }

    return { nodes, edges, groups: nodes.length, ungrouped };
}

/**
 * Build the canvas model for one layer (and one drilled group, when given).
 * Pure: everything comes from `input`, nothing is read or written.
 */
export function buildCanvasModel(input: BuildCanvasInput): CanvasModel {
    const level = normalizeLevel(input.level);
    const bands = input.bands === undefined ? undefined : sortBands(input.bands);
    const builtLevel = level === 0 ? 0 : level;
    const built = level === 0 ? buildFunctionLayer(input) : buildGroupLayer(input, builtLevel as GroupLevel);
    const model: CanvasModel = {
        schema: 'cfiwv-canvas/1',
        level,
        crumbs: buildCrumbs(input.groups, level, input.parentGroupId),
        nodes: built.nodes,
        edges: built.edges,
        layout: input.layout,
        allGroups: input.groups.map((group) => ({ id: group.id, title: group.title, level: group.level })),
        stats: {
            nodes: built.nodes.length,
            edges: built.edges.length,
            groups: built.groups,
            ungrouped: built.ungrouped,
        },
    };
    if (input.parentGroupId) {
        model.parentGroupId = input.parentGroupId;
    }
    // MF1: the authored bands are an L2 partition contract. Handing them to the webview on
    // L0/L1 would create ghost 「内容」 entries (0-count custom bands) and, when a band id
    // collides with a block/module id, overwrite that panel's title/colour. Gate the output
    // by level; L0/L1 keep deriving their block/module panels from the nodes.
    if (level === 2 && bands !== undefined && bands.length > 0) {
        const declaredIndex = new Map(input.bands?.map((band, index) => [band.id, index]) ?? []);
        model.bands = bands.map((band) => ({
            id: band.id,
            title: band.title,
            ...(band.order !== undefined && Number.isFinite(band.order) ? { order: band.order } : {}),
            color: customBandColor({ band, index: declaredIndex.get(band.id) ?? 0 }),
        }));
    }
    return model;
}
