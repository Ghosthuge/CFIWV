// src/core/sceneSuggest.ts
//
// Which L0 symbols deserve a scene beat?
//
// The architecture skill hands the map to cfiwv-scene once the map passes, but it never
// says WHICH symbols make good steps — that guess is where the rework at the handoff comes
// from. This module ranks the L0 anchors of an already loaded map by how much structure
// they carry, so a scene starts from a defensible shortlist instead of a grep.
//
// Pure on purpose: no `vscode`, no fs, no canvas model. groups.ts is imported as a TYPE
// only (a runtime import would drag node:fs in), so the caller passes the document it
// already loaded — `loadMapDoc(root).doc` (merged map) or `loadCanvasDoc(root)`.

import type { CanvasDoc, GroupBox } from './groups';
import { splitQName } from './sym';

export interface SceneCandidate {
    sym: string;
    label: string;
    score: number;
    reasons: string[];
}

/** Default shortlist size (`--max`): 3–7 steps read best, so seven candidates is the list. */
export const DEFAULT_SCENE_SUGGEST_MAX = 7;

/** A note that talks about a failure mode marks a boundary that deserves a beat of its own. */
export const FAILURE_MARKERS = /失败|异常|超时|回退|reject|fail|error|timeout|fallback/i;

/** Cross-module in + out at which a symbol counts as a hub. */
export const HUB_MIN_DEGREE = 3;

/**
 * Score weights. The signals a reader cannot see at a glance (entry points, hubs, failure
 * boundaries) outweigh raw degree, and an outgoing cross-module edge is worth more than an
 * incoming one: a beat explains what a symbol DOES to the rest of the system, not what is
 * done to it.
 */
export const SCENE_SUGGEST_WEIGHTS = {
    pathStart: 4,
    hub: 3,
    failure: 2.5,
    bandCross: 1.5,
    crossOut: 1,
    crossIn: 0.5,
} as const;

const GROUP_PREFIX = 'group:';

function isGroupRef(member: string): boolean {
    return member.startsWith(GROUP_PREFIX);
}

function groupRefId(member: string): string {
    return isGroupRef(member) ? member.slice(GROUP_PREFIX.length) : member;
}

/** Every symbol under a group, recursively — same contract as `groups.symbolsOf`. */
function symbolsOf(groups: readonly GroupBox[], id: string, seen: Set<string> = new Set()): string[] {
    if (seen.has(id)) {
        return [];
    }
    seen.add(id);
    const group = groups.find((entry) => entry.id === id);
    if (!group) {
        return [];
    }
    const out: string[] = [];
    for (const member of group.members || []) {
        if (isGroupRef(member)) {
            out.push(...symbolsOf(groups, groupRefId(member), seen));
        } else {
            out.push(member);
        }
    }
    return out;
}

/** First group at `level` whose (recursive) members include the symbol. */
function ownerIndex(groups: readonly GroupBox[], level: number): Map<string, GroupBox> {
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

/**
 * The level that plays "module" in this map: L2 when the tree has modules, otherwise the
 * L1 blocks. A map without any group has no modules at all, and nothing may then be
 * called cross-module (see {@link suggestSceneBeats}).
 */
function moduleLevelOf(groups: readonly GroupBox[]): number {
    const levels = new Set(groups.map((group) => group.level));
    if (levels.has(2)) {
        return 2;
    }
    return levels.has(1) ? 1 : 0;
}

function basename(text: string): string {
    const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
    return cut >= 0 ? text.slice(cut + 1) : text;
}

/** Same short display name the canvas draws: `run` / `main` / `a.cpp`. */
function shortSymbolName(sym: string): string {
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
    return basename(rest) || rest;
}

function cleanText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

interface NodeStats {
    /** edges leaving the symbol (any) */
    out: number;
    /** edges arriving at the symbol (any) */
    in: number;
    /** edges whose other end sits in another module */
    crossOut: number;
    crossIn: number;
    /** edges whose two ends sit in different bands (architecture layers) */
    bandCross: number;
}

function emptyStats(): NodeStats {
    return { out: 0, in: 0, crossOut: 0, crossIn: 0, bandCross: 0 };
}

function normalizeMax(raw: number | undefined): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return DEFAULT_SCENE_SUGGEST_MAX;
    }
    const value = Math.floor(raw);
    return value >= 0 ? value : DEFAULT_SCENE_SUGGEST_MAX;
}

function roundScore(value: number): number {
    return Math.round(value * 100) / 100;
}

/**
 * Rank the L0 anchors of `doc` as scene beats, best first.
 *
 * Signals, all read from the loaded document only:
 * - **cross-module out/in degree** — an edge whose other end is not in the same module.
 *   Ungrouped symbols share one implicit bucket, so an edge between two of them is NOT
 *   cross-module; an edge that leaves (or enters) a group is.
 * - **band crossings** — an edge whose two ends sit in different L2 bands (`band:` /
 *   `layer:`). Both ends must name a band: a module without one has an unknown layer,
 *   and guessing it would invent a boundary.
 * - **starts a maximal path** — nothing outside its own module calls it and it calls
 *   something: the entry point of a chain, which is where a scene should start. A symbol
 *   that belongs to no module cannot start a *cross-module* chain, so it never qualifies.
 * - **hub** — cross-module in + out ≥ {@link HUB_MIN_DEGREE}.
 * - **failure boundary** — its `note` names a failure mode ({@link FAILURE_MARKERS}).
 *
 * The score is the weighted sum of those; `reasons` spells out every signal that fired,
 * so a candidate can be argued with instead of trusted. Ties are broken by symbol id, so
 * the same map always produces the same list.
 */
export function suggestSceneBeats(doc: CanvasDoc, opts?: { max?: number }): SceneCandidate[] {
    const groups: readonly GroupBox[] = Array.isArray(doc?.groups) ? doc.groups : [];
    const nodes: readonly string[] = Array.isArray(doc?.nodes) ? doc.nodes : [];
    const edges = Array.isArray(doc?.edges) ? doc.edges : [];
    const symbols = doc?.symbols && typeof doc.symbols === 'object' ? doc.symbols : {};
    const max = normalizeMax(opts?.max);

    // L0 anchors = the attached nodes plus every edge end the canvas would draw.
    const candidates: string[] = [];
    const seenSym = new Set<string>();
    const addCandidate = (value: unknown): void => {
        const sym = cleanText(value);
        if (!sym || sym.startsWith(GROUP_PREFIX) || seenSym.has(sym)) {
            return;
        }
        seenSym.add(sym);
        candidates.push(sym);
    };
    for (const node of nodes) {
        addCandidate(node);
    }
    for (const edge of edges) {
        addCandidate(edge?.from);
        addCandidate(edge?.to);
    }

    const moduleLevel = moduleLevelOf(groups);
    const modules = moduleLevel > 0 ? ownerIndex(groups, moduleLevel) : new Map<string, GroupBox>();
    const bandOwners = ownerIndex(groups, 2);
    const bandOf = (sym: string): string | undefined => {
        const owner = bandOwners.get(sym);
        if (!owner) {
            return undefined;
        }
        const band = cleanText(owner.band) || cleanText(owner.layer);
        return band.length > 0 ? band : undefined;
    };

    const stats = new Map<string, NodeStats>();
    for (const sym of candidates) {
        stats.set(sym, emptyStats());
    }

    const seenEdge = new Set<string>();
    for (const edge of edges) {
        const from = cleanText(edge?.from);
        const to = cleanText(edge?.to);
        if (!from || !to || from === to) {
            continue;
        }
        const fromStats = stats.get(from);
        const toStats = stats.get(to);
        if (!fromStats || !toStats) {
            continue; // an edge the L0 canvas would not draw
        }
        const key = `${from}\u0000${to}`;
        if (seenEdge.has(key)) {
            continue;
        }
        seenEdge.add(key);

        fromStats.out += 1;
        toStats.in += 1;
        if (modules.get(from)?.id !== modules.get(to)?.id) {
            fromStats.crossOut += 1;
            toStats.crossIn += 1;
        }
        const fromBand = bandOf(from);
        const toBand = bandOf(to);
        if (fromBand !== undefined && toBand !== undefined && fromBand !== toBand) {
            fromStats.bandCross += 1;
            toStats.bandCross += 1;
        }
    }

    const out: SceneCandidate[] = [];
    for (const sym of candidates) {
        const stat = stats.get(sym) as NodeStats;
        const note = cleanText((symbols as Record<string, { note?: unknown }>)[sym]?.note);
        const failure = FAILURE_MARKERS.test(note);
        const inModule = modules.has(sym);
        const startsPath = inModule && stat.crossIn === 0 && stat.out > 0;
        const hub = stat.crossIn + stat.crossOut >= HUB_MIN_DEGREE;

        const reasons: string[] = [];
        if (startsPath) {
            reasons.push('跨模块入口');
        }
        if (hub) {
            reasons.push(`hub（${stat.crossIn}进${stat.crossOut}出）`);
        }
        if (failure) {
            reasons.push('note 含失败边界');
        }
        if (stat.bandCross > 0) {
            reasons.push(`跨带 ${stat.bandCross} 条`);
        }
        if (!hub && stat.crossIn + stat.crossOut > 0) {
            reasons.push(`跨模块（${stat.crossOut}出${stat.crossIn}入）`);
        }

        const score =
            (startsPath ? SCENE_SUGGEST_WEIGHTS.pathStart : 0)
            + (hub ? SCENE_SUGGEST_WEIGHTS.hub : 0)
            + (failure ? SCENE_SUGGEST_WEIGHTS.failure : 0)
            + stat.bandCross * SCENE_SUGGEST_WEIGHTS.bandCross
            + stat.crossOut * SCENE_SUGGEST_WEIGHTS.crossOut
            + stat.crossIn * SCENE_SUGGEST_WEIGHTS.crossIn;

        const label = cleanText((symbols as Record<string, { label?: unknown }>)[sym]?.label) || shortSymbolName(sym);
        out.push({ sym, label, score: roundScore(score), reasons });
    }

    out.sort((a, b) => (b.score - a.score) || a.sym.localeCompare(b.sym));
    return out.slice(0, max);
}
