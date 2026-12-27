// src/core/mapSnapshot.ts
//
// One JSON document that is the whole authored map, not a drawing of it: bands, groups,
// anchored nodes, annotations, edges, requirements, decisions, a views summary and the
// current canvas selection. `cfiwv map export --format json` writes this, so a third-party
// renderer, a doc generator or an agent can read the model without graphviz, without the
// webview and without knowing includes/scenes internals.
//
// Read-only by construction: it loads the merged document (`loadMapDoc`), the views file and
// the selection record, and returns plain JSON-serialisable data. It never writes groups.yaml.
//
// Optional authored sections are `null`, never `undefined` and never `[]`: "the map does not
// declare requirements" (null) is different information from "it declares an empty list".
//
// The schema is versioned: adding a field is compatible, renaming/failing to keep the
// documented shapes is not (`cfiwv-map-export/1`).

import * as fs from 'fs';

import {
    groupsPath,
    loadMapDoc,
    type AnnotationMap,
    type BandDef,
    type GroupBox,
    type MapSources,
    type StoredEdge,
} from './groups';
import type { Decision, Requirement } from './requirements';
import { loadViews } from './views';
import { readSelectionForRoot } from '../mcp/selection';

/** `schema` of the exported author model. */
export const MAP_EXPORT_SCHEMA = 'cfiwv-map-export/1';
/** Alias kept for readers that know the document as a "map snapshot". */
export const MAP_SNAPSHOT_SCHEMA = MAP_EXPORT_SCHEMA;

/** A group exactly as authored, plus the level the tree derived for it. */
export interface SnapshotGroup {
    id: string;
    title: string;
    level: number;
    /** What the YAML declared, kept when it disagrees with the derived level. */
    declaredLevel?: number;
    members: string[];
    color?: string;
    description?: string;
    band?: string;
    layer?: string;
    contract?: string;
    interfaces?: string;
    nonGoals?: string;
    status?: string;
    /** L2 design mode: requirement ids this module is responsible for. */
    satisfies?: string[];
}

/** One authored view, summarised (the projection itself is a renderer's job). */
export interface SnapshotView {
    id: string;
    title?: string;
    level: number;
    kind?: string;
    source?: string;
    nodes: number;
    edges: number;
}

/** The "which node did the user point at" record, summarised (never the file paths). */
export interface SnapshotSelection {
    sym: string;
    level: number;
    mapHash: string;
    updatedAt: string;
    source: 'workspace' | 'global';
}

/** The whole authored model, as exported by `map export --format json`. */
export interface MapSnapshot {
    schema: typeof MAP_EXPORT_SCHEMA;
    generatedAt: string;
    summary: string | null;
    mode: 'design' | 'evidence';
    profile: string | null;
    /** `null` = the map does not declare bands (legacy host/feature/support). */
    bands: BandDef[] | null;
    scope: { paths: string[]; reason?: string } | null;
    budget_override: Record<string, unknown> | null;
    verified_at: string | Record<string, string> | null;
    groups: SnapshotGroup[];
    nodes: string[];
    symbols: AnnotationMap;
    edges: StoredEdge[];
    /** `null` = the map does not track requirements. */
    requirements: Requirement[] | null;
    /** `null` = the map does not record decisions. */
    decisions: Decision[] | null;
    knowledge?: unknown;
    /** `null` = no authored views (the views file may still be malformed; see viewsError). */
    views: SnapshotView[] | null;
    /** Set when views.yaml exists but cannot be parsed (views is then null). */
    viewsError?: string;
    selection: SnapshotSelection | null;
    counts: {
        nodes: number;
        symbols: number;
        groups: number;
        edges: number;
        requirements: number;
        decisions: number;
        views: number;
    };
    /** Only on a composed map: which file declared each id (fragment provenance). */
    sources?: MapSources;
}

/** The map cannot be exported (missing/unparsable/broken includes). */
export class MapSnapshotError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'MapSnapshotError';
    }
}

function snapshotGroup(group: GroupBox): SnapshotGroup {
    const out: SnapshotGroup = {
        id: group.id,
        title: group.title,
        level: group.level,
        members: [...group.members],
    };
    if (group.declaredLevel !== undefined) {
        out.declaredLevel = group.declaredLevel;
    }
    if (group.color) {
        out.color = group.color;
    }
    if (group.description) {
        out.description = group.description;
    }
    if (group.band) {
        out.band = group.band;
    }
    if (group.layer) {
        out.layer = group.layer;
    }
    if (group.contract) {
        out.contract = group.contract;
    }
    if (group.interfaces) {
        out.interfaces = group.interfaces;
    }
    if (group.nonGoals) {
        out.nonGoals = group.nonGoals;
    }
    if (group.status) {
        out.status = group.status;
    }
    if (group.satisfies && group.satisfies.length > 0) {
        out.satisfies = [...group.satisfies];
    }
    return out;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function asString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function countArray(value: unknown): number {
    return Array.isArray(value) ? value.length : 0;
}

interface ViewsSummary {
    items: SnapshotView[];
    error?: string;
}

/** Summarise `.cfiwv/views.yaml` (+ fragment views merged by `loadViews`). */
function snapshotViews(root: string): ViewsSummary {
    const loaded = loadViews(root);
    if (loaded.error) {
        return { items: [], error: loaded.error.detail };
    }
    const doc = asRecord(loaded.doc);
    const rawViews = doc && Array.isArray(doc.views) ? doc.views : [];
    const items: SnapshotView[] = [];
    for (const raw of rawViews) {
        const view = asRecord(raw);
        const id = view ? asString(view.id) : undefined;
        if (!view || !id) {
            continue;
        }
        items.push({
            id,
            ...(asString(view.title) ? { title: asString(view.title) as string } : {}),
            level: typeof view.level === 'number' && Number.isFinite(view.level) ? view.level : 0,
            ...(asString(view.kind) ? { kind: asString(view.kind) as string } : {}),
            ...(asString(view.source) ? { source: asString(view.source) as string } : {}),
            nodes: countArray(view.nodes),
            edges: countArray(view.edges),
        });
    }
    return { items };
}

function snapshotSelection(root: string): SnapshotSelection | null {
    const selection = readSelectionForRoot(root);
    if (!selection) {
        return null;
    }
    return {
        sym: selection.record.sym,
        level: selection.record.level,
        mapHash: selection.record.mapHash,
        updatedAt: selection.record.updatedAt,
        source: selection.source,
    };
}

/**
 * Read the whole authored model of `root` as JSON-serialisable data.
 *
 * Refuses (throws {@link MapSnapshotError}) when the map is missing, unparsable or its
 * includes cannot compose: exporting half a map would silently drop fragment-owned content,
 * which is exactly the failure mode the checker exists to prevent.
 */
export function buildMapSnapshot(root: string, options: { now?: Date } = {}): MapSnapshot {
    if (!fs.existsSync(groupsPath(root))) {
        throw new MapSnapshotError('.cfiwv/groups.yaml 不存在（先写地图，再导出作者模型）');
    }
    const loaded = loadMapDoc(root);
    const doc = loaded.doc;
    if (doc.parseError) {
        throw new MapSnapshotError(`groups.yaml 解析失败：${doc.parseError}`);
    }
    if (loaded.errors.length > 0) {
        const first = loaded.errors[0];
        throw new MapSnapshotError(
            `include 组合有 ${loaded.errors.length} 个 error（如 ${first.code}: ${first.detail}）；先修 maps/*.yaml 再导出`,
        );
    }
    const views = snapshotViews(root);
    const requirements = doc.requirements === undefined ? null : doc.requirements;
    const decisions = doc.decisions === undefined ? null : doc.decisions;
    const snapshot: MapSnapshot = {
        schema: MAP_EXPORT_SCHEMA,
        generatedAt: (options.now ?? new Date()).toISOString(),
        summary: doc.summary ?? null,
        mode: doc.mode === 'design' ? 'design' : 'evidence',
        profile: doc.profile ?? null,
        bands: doc.bands ?? null,
        scope: doc.scope ?? null,
        budget_override: doc.budget_override ?? null,
        verified_at: doc.verified_at ?? null,
        groups: doc.groups.map(snapshotGroup),
        nodes: [...doc.nodes],
        symbols: { ...doc.symbols },
        edges: doc.edges.map((edge) => ({ ...edge })),
        requirements,
        decisions,
        ...(doc.knowledge === undefined ? {} : { knowledge: doc.knowledge }),
        views: views.items.length > 0 ? views.items : null,
        ...(views.error ? { viewsError: views.error } : {}),
        selection: snapshotSelection(root),
        counts: {
            nodes: doc.nodes.length,
            symbols: Object.keys(doc.symbols).length,
            groups: doc.groups.length,
            edges: doc.edges.length,
            requirements: requirements?.length ?? 0,
            decisions: decisions?.length ?? 0,
            views: views.items.length,
        },
        ...(loaded.fragments.length > 0 && doc.mapSources ? { sources: doc.mapSources } : {}),
    };
    return snapshot;
}
