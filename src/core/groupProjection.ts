// W / I projections built from the groups the user drew in the canvas
// (`.cfiwv/groups.yaml`) plus the edges the user drew by hand (`edges:`).
//
// This replaces the old "modules.yaml or directory auto-suggestion" path: a module
// is something the user labelled, not something the scanner guessed from folder
// names. No groups yet -> the layer refuses with an actionable hint instead of
// rendering a fake structure.
import type { CanvasDoc, GroupBox } from './groups';
import { groupRefId, isGroupRef, loadMapDoc, symbolsOf } from './groups';
import { parseTrailSym, QNAME_SEP, splitQName } from './sym';
import type { Layer, ModuleBox, PEdge, PNode, ProjectBudgets, Projection, ProjectionMeta } from './types';
import { DEFAULT_BUDGETS } from './types';

export interface GroupJump {
    /** Parent function of the jump, when the trail recorded one. */
    from?: string;
    /** Function that was jumped to (trail symbol id). */
    to: string;
}

export interface GroupProjectionOptions {
    layer: 'W' | 'I';
    groups: GroupBox[];
    jumps: GroupJump[];
    budgets?: Partial<ProjectBudgets>;
    generatedAt?: string;
}

const LEVEL_NAME: Record<number, string> = {
    1: 'block',
    2: 'module',
    3: 'whole',
};

function levelName(level: number): string {
    return LEVEL_NAME[level] ?? `level ${level}`;
}

/** Distinct group levels present, ascending (1 block, 2 module, 3 whole). */
export function groupLevels(groups: GroupBox[]): number[] {
    const seen = new Set<number>();
    for (const group of groups) {
        seen.add(group.level);
    }
    return Array.from(seen).sort((a, b) => a - b);
}

/**
 * Which level a layer shows:
 *  - W (whole): the deepest level the user built.
 *  - I (interfaces): one level below that; with only blocks it falls back to blocks.
 * Building block -> module -> whole therefore turns W at 2 into W at 3 while I
 * keeps showing the modules.
 */
export function targetGroupLevel(layer: 'W' | 'I', groups: GroupBox[]): number | undefined {
    const levels = groupLevels(groups);
    if (levels.length === 0) {
        return undefined;
    }
    if (layer === 'W') {
        return levels[levels.length - 1];
    }
    return levels.length >= 2 ? levels[levels.length - 2] : levels[0];
}

function emptyMeta(layer: Layer, generatedAt: string): ProjectionMeta {
    return {
        schema: 'cfiwv-projection/1',
        layer,
        totalNodes: 0,
        drawnNodes: 0,
        totalEdges: 0,
        drawnEdges: 0,
        truncated: false,
        dropped: { generic: 0, external: 0, thirdParty: 0 },
        uncertainShare: 0,
        generatedAt,
    };
}

function refused(layer: 'W' | 'I', generatedAt: string, reason: string): Projection {
    const meta = emptyMeta(layer, generatedAt);
    meta.noGroupMap = true;
    return { type: 'projection', layer, modules: [], nodes: [], edges: [], meta, refusedReason: reason };
}

function classesOfSyms(syms: string[]): number {
    const classes = new Set<string>();
    for (const sym of syms) {
        const parsed = parseTrailSym(sym);
        if (!parsed.qname) continue;
        const parts = splitQName(parsed.qname);
        if (parts.length >= 2) {
            classes.add(parts.slice(0, -1).join(QNAME_SEP));
        }
    }
    return classes.size;
}

function filesOfSyms(syms: string[]): number {
    const files = new Set<string>();
    for (const sym of syms) {
        const parsed = parseTrailSym(sym);
        if (parsed.file) files.add(parsed.file);
    }
    return files.size;
}

/** Symbol -> group id for every (nested) member of the groups at `level`. */
function membership(groups: GroupBox[], level: number): {
    boxes: GroupBox[];
    owner: Map<string, string>;
} {
    const boxes = groups.filter((group) => group.level === level);
    const owner = new Map<string, string>();
    for (const box of boxes) {
        for (const sym of symbolsOf(groups, box.id)) {
            owner.set(sym, box.id);
        }
    }
    return { boxes, owner };
}

/**
 * Group id -> target-level box id. A group belongs to itself when its level matches,
 * otherwise to the nearest ancestor box that contains it (so an edge between two L2
 * groups still lands on the L3 box when W shows whole).
 */
function groupOwnerMap(groups: GroupBox[], level: number): Map<string, string> {
    const boxes = groups.filter((g) => g.level === level);
    const owner = new Map<string, string>();
    const contains = (boxId: string, refId: string, seen: Set<string>): boolean => {
        if (seen.has(boxId)) {
            return false;
        }
        seen.add(boxId);
        const box = groups.find((g) => g.id === boxId);
        if (!box) {
            return false;
        }
        for (const member of box.members) {
            if (member === `group:${refId}`) {
                return true;
            }
            if (isGroupRef(member) && contains(groupRefId(member), refId, seen)) {
                return true;
            }
        }
        return false;
    };
    for (const box of boxes) {
        owner.set(box.id, box.id);
        for (const g of groups) {
            if (g.id !== box.id && contains(box.id, g.id, new Set())) {
                owner.set(g.id, box.id);
            }
        }
    }
    return owner;
}

function pairLabel(pair: { jumps: number; declared: number }): string {
    const parts: string[] = [];
    if (pair.declared > 0) {
        parts.push(`${pair.declared} declared edge${pair.declared === 1 ? '' : 's'}`);
    }
    if (pair.jumps > 0) {
        parts.push(`${pair.jumps} jump${pair.jumps === 1 ? '' : 's'}`);
    }
    return parts.join(' + ');
}

/**
 * Project the drawn edges onto the user's groups.
 *
 * Nodes are groups at the target level; edges are hand-drawn `from -> to` pairs
 * that crossed a group boundary (edges inside one group stay inside its box).
 * Edges whose endpoint has not been grouped yet are counted in
 * `meta.ungroupedJumps` and shown as a legend line instead of being silently
 * dropped.
 */
export function projectGroupLayer(opts: GroupProjectionOptions): Projection {
    const generatedAt = opts.generatedAt ?? new Date().toISOString();
    if (opts.groups.length === 0) {
        return refused(
            opts.layer,
            generatedAt,
            '还没有分组：先在「CFIWV Chain」画布里框选函数，按 Ctrl+Alt+B 合成 block；' +
                '再把 block 合成 module / whole，然后回到这里看 W / I 层。' +
                '（静态扫描按目录猜出来的模块已经不再使用。）',
        );
    }
    const level = targetGroupLevel(opts.layer, opts.groups);
    if (level === undefined) {
        return refused(opts.layer, generatedAt, 'groups.yaml 里没有可用的分组层级。');
    }

    const budgets: ProjectBudgets = { ...DEFAULT_BUDGETS, ...(opts.budgets ?? {}) };
    const { boxes, owner } = membership(opts.groups, level);
    const groupOwner = groupOwnerMap(opts.groups, level);

    const pairs = new Map<string, { from: string; to: string; jumps: number; declared: number }>();
    let ungrouped = 0;
    // A declared edge whose group sits ABOVE the shown level is a statement about that
    // higher level (e.g. module -> module while I shows blocks): it is skipped here, not
    // counted as an ungrouped jump.
    const mapsAbove = (id: string): boolean => {
        const group = opts.groups.find((g) => g.id === id);
        return !groupOwner.has(id) && !!group && group.level > level;
    };
    for (const jump of opts.jumps) {
        // Edges authored between groups (`group:<id>` endpoints) are declared relations;
        // a group may sit below the shown level, so resolve it to its target-level box.
        const fromDeclared = jump.from !== undefined && isGroupRef(jump.from);
        const toDeclared = isGroupRef(jump.to);
        const to = toDeclared ? groupOwner.get(groupRefId(jump.to)) : owner.get(jump.to);
        const from = jump.from === undefined
            ? undefined
            : fromDeclared
                ? groupOwner.get(groupRefId(jump.from))
                : owner.get(jump.from);
        const above = (toDeclared && mapsAbove(groupRefId(jump.to)))
            || (fromDeclared && jump.from !== undefined && mapsAbove(groupRefId(jump.from)));
        if (!to || !from) {
            if (!above) {
                ungrouped += 1;
            }
            continue;
        }
        if (from === to) {
            continue; // an edge inside one group never leaves the box
        }
        const key = `${from}->${to}`;
        const isDeclared = fromDeclared || toDeclared;
        const existing = pairs.get(key);
        if (existing) {
            if (isDeclared) {
                existing.declared += 1;
            } else {
                existing.jumps += 1;
            }
        } else {
            pairs.set(key, { from, to, jumps: isDeclared ? 0 : 1, declared: isDeclared ? 1 : 0 });
        }
    }

    const meta = emptyMeta(opts.layer, generatedAt);
    meta.groupLevel = level;
    meta.ungroupedJumps = ungrouped;
    meta.totalNodes = boxes.length;
    meta.totalEdges = pairs.size;

    const ranked = boxes
        .map((box) => {
            const syms = symbolsOf(opts.groups, box.id);
            return { box, syms };
        })
        .sort((a, b) => b.syms.length - a.syms.length || a.box.id.localeCompare(b.box.id));

    const kept = ranked.slice(0, Math.max(1, budgets.maxModules));
    if (kept.length < ranked.length) {
        meta.truncated = true;
    }
    const keptIds = new Set(kept.map((entry) => entry.box.id));

    const modules: ModuleBox[] = [];
    const nodes: PNode[] = [];
    for (const { box, syms } of kept) {
        modules.push({
            id: box.id,
            title: box.title,
            files: filesOfSyms(syms),
            symbols: syms.length,
            classes: classesOfSyms(syms),
        });
        const node: PNode = { id: box.id, kind: 'module', label: box.title, module: box.id };
        nodes.push(node);
    }

    const edges: PEdge[] = [];
    const sortedPairs = Array.from(pairs.values())
        .filter((pair) => keptIds.has(pair.from) && keptIds.has(pair.to))
        .sort((a, b) => (b.jumps + b.declared) - (a.jumps + a.declared) || a.from.localeCompare(b.from));
    for (const pair of sortedPairs.slice(0, Math.max(1, budgets.maxEdges))) {
        edges.push({
            id: `group-jump:${pair.from}->${pair.to}`,
            from: pair.from,
            to: pair.to,
            kind: 'call',
            label: pairLabel(pair),
            n: pair.jumps + pair.declared,
            confidence: 'high',
        });
    }
    if (edges.length < sortedPairs.length) {
        meta.truncated = true;
    }
    meta.drawnNodes = nodes.length;
    meta.drawnEdges = edges.length;
    meta.uncertainShare = 0;

    // Never stdout: this line used to be a console.log, which corrupted every
    // `--format mermaid|json|dot|svg` render (the projection is printed to stdout).
    // Opt in with CFIWV_VERBOSE=1 to get it on stderr instead.
    if (process.env.CFIWV_VERBOSE === '1') {
        process.stderr.write(`[group-projection] ${opts.layer}: level ${level} (${levelName(level)})\n`);
    }
    return { type: 'projection', layer: opts.layer, modules, nodes, edges, meta };
}

/** Hand-drawn edges as group jumps (`from` -> `to`, no other semantics). */
function jumpsFromEdges(doc: CanvasDoc): GroupJump[] {
    return doc.edges.map((edge) => ({ from: edge.from, to: edge.to }));
}

/**
 * Jumps for the group projection, read from the `edges:` block of
 * `.cfiwv/groups.yaml`.
 *
 * @deprecated The name is historical: trails are no longer the jump source.
 * Kept so callers written against the old API keep compiling; use
 * `loadMapDoc(root).doc.edges` for new code.
 */
export function jumpsFromTrails(root: string): GroupJump[] {
    return jumpsFromEdges(loadMapDoc(root).doc);
}

/** One workspace: its merged map (main + included fragments) plus drawn edges, projected into W or I. */
export function projectGroupsForRoot(root: string, layer: 'W' | 'I', budgets?: Partial<ProjectBudgets>): Projection {
    const doc = loadMapDoc(root).doc;
    return projectGroupLayer({
        layer,
        groups: doc.groups,
        jumps: jumpsFromEdges(doc),
        budgets,
    });
}
