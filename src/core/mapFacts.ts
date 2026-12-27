// src/core/mapFacts.ts
// Machine-checks the numbers a hand-written investigation/report quotes from the map:
// counts, bands, module/L1/L0 sizes and the cross-module vs internal edge split.
//
// Why: an architecture report repeats "L2 7 / L1 16 / L0 59 / edges 59 · 10 pairs / 26 cross"
// in prose. When the map changes, one copy drifts and the independent review spends a round
// on arithmetic. `cfiwv map facts` renders one canonical block; `--check FILE` compares the
// block in a markdown file (between the markers below) against the current map.
//
// Pure Node (fs/path + ./groups): no vscode, safe for the CLI bundle.

import * as fs from 'fs';
import * as path from 'path';

import { ARCH_LAYERS, LEGACY_BAND_TITLES, groupBandId, isGroupRef, loadMapDoc, sortBands } from './groups';
import type { CanvasDoc, GroupBox } from './groups';

export const FACTS_START = '<!-- cfiwv-facts:start -->';
export const FACTS_END = '<!-- cfiwv-facts:end -->';

export interface MapFactsModule {
    id: string;
    title: string;
    band: string;
    /** L1 component titles, in authored order (used by map overview). */
    components: string[];
    l1: number;
    l0: number;
}

export interface MapFactsPair {
    from: string;
    to: string;
    count: number;
}

export interface MapFacts {
    schema: string;
    profile: string;
    summary: string;
    nodes: number;
    edges: number;
    symbols: number;
    l1: number;
    l2: number;
    modules: MapFactsModule[];
    bands: Array<{ id: string; title: string; modules: number }>;
    crossPairs: MapFactsPair[];
    /** Pairs whose count contains declared `group:` -> `group:` relations. */
    declaredPairs: MapFactsPair[];
    /** Edges with a `group:` endpoint on both ends (authored module relations). */
    declaredEdges: number;
    /** Edges whose endpoints are both symbols (L0 call edges). */
    l0Edges: number;
    crossTotal: number;
    internalTotal: number;
    sameL1: number;
    crossL1: number;
    unowned: number;
}

export type MapFactsOutcome = { ok: true; facts: MapFacts } | { ok: false; reason: string };

/** Compute the fact sheet from the merged map at `root`. Read-only. */
export function buildMapFacts(root: string): MapFactsOutcome {
    const loaded = loadMapDoc(root);
    const doc: CanvasDoc = loaded.doc;
    if (loaded.errors.length > 0) {
        return { ok: false, reason: loaded.errors.map((e) => `${e.code}: ${e.detail}`).join('; ') };
    }
    if (doc.parseError) return { ok: false, reason: `groups.yaml 解析失败：${doc.parseError}` };

    return { ok:true, facts: mapFactsForDoc(doc) };
}

/** Same ownership and aggregation rules for the editor and the CLI. */
export function mapFactsForDoc(doc: CanvasDoc): MapFacts {
    const l1Groups = doc.groups.filter((g) => g.level === 1);
    const l2Groups = doc.groups.filter((g) => g.level === 2);
    const l1ToL2 = new Map<string, string>();
    const nodeToL1 = new Map<string, string>();
    for (const l2 of l2Groups) {
        for (const member of l2.members || []) {
            if (member.startsWith('group:')) l1ToL2.set(member.slice('group:'.length), l2.id);
        }
    }
    for (const l1 of l1Groups) {
        for (const member of l1.members || []) {
            if (!member.startsWith('group:')) nodeToL1.set(member, l1.id);
        }
    }
    const groupById = new Map<string, GroupBox>(doc.groups.map((g) => [g.id, g]));
    const nodeSet = new Set(doc.nodes || []);
    const declaredBands = Array.isArray(doc.bands) ? sortBands(doc.bands) : [];
    const bandTitle = (id: string): string =>
        declaredBands.find((b) => b.id === id)?.title
        ?? (LEGACY_BAND_TITLES as Record<string, string>)[id]
        ?? id;

    const modules: MapFactsModule[] = l2Groups.map((l2) => {
        const l1s = (l2.members || [])
            .filter((m) => m.startsWith('group:'))
            .map((m) => m.slice('group:'.length))
            .filter((id) => groupById.get(id)?.level === 1);
        let l0 = 0;
        for (const l1Id of l1s) {
            for (const member of groupById.get(l1Id)?.members || []) {
                if (nodeSet.has(member)) l0 += 1;
            }
        }
        return {
            id: l2.id,
            title: l2.title,
            band: groupBandId(l2) ?? '(none)',
            components: l1s.map((id) => groupById.get(id)?.title ?? id),
            l1: l1s.length,
            l0,
        };
    });
    const bandCounts = new Map<string, number>();
    for (const m of modules) bandCounts.set(m.band, (bandCounts.get(m.band) || 0) + 1);
    const bandOrder = declaredBands.length > 0
        ? declaredBands.map((b) => b.id)
        : [...ARCH_LAYERS];
    const orderedBandIds = [
        ...bandOrder.filter((id) => bandCounts.has(id)),
        ...[...bandCounts.keys()].filter((id) => !bandOrder.includes(id)),
    ];
    const bands = orderedBandIds.map((id) => ({ id, title: bandTitle(id), modules: bandCounts.get(id) || 0 }));

    // Endpoint -> (L1, L2). `group:<id>` is a legal endpoint in the checker; resolve it to
    // its own group (L1) or owning L2 (L2 endpoints have no L1).
    const endpoint = (ref: string): { l1?: string; l2?: string; known: boolean } => {
        if (ref.startsWith('group:')) {
            const id = ref.slice('group:'.length);
            const g = groupById.get(id);
            if (!g) return { known: false };
            if (g.level === 2) return { l2: g.id, known: true };
            return { l1: g.id, l2: l1ToL2.get(g.id), known: true };
        }
        const l1 = nodeToL1.get(ref);
        return { l1, l2: l1 ? l1ToL2.get(l1) : undefined, known: nodeSet.has(ref) };
    };

    const pairCounts = new Map<string, number>();
    const declaredCounts = new Map<string, number>();
    let sameL1 = 0;
    let crossL1 = 0;
    let unowned = 0;
    let declaredEdges = 0;
    let l0Edges = 0;
    for (const edge of doc.edges || []) {
        // A declared relation (group -> group) is not an L0 call edge; keep the two
        // apart so `map facts` / `map overview` never call every arrow "N 条 L0 边".
        const declared = isGroupRef(edge.from) && isGroupRef(edge.to);
        if (declared) {
            declaredEdges += 1;
        } else {
            l0Edges += 1;
        }
        const a = endpoint(edge.from);
        const b = endpoint(edge.to);
        if (!a.known || !b.known || !a.l2 || !b.l2) {
            unowned += 1;
            continue;
        }
        if (a.l2 !== b.l2) {
            const key = a.l2 + '\u0000' + b.l2;
            pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
            if (declared) {
                declaredCounts.set(key, (declaredCounts.get(key) || 0) + 1);
            }
        } else if (a.l1 && b.l1 && a.l1 !== b.l1) {
            crossL1 += 1;
        } else if (a.l1 && a.l1 === b.l1) {
            sameL1 += 1;
        } else {
            // e.g. an L2 group endpoint to a node in the same module: internal but no L1 pair.
            crossL1 += 1;
        }
    }
    const moduleOrder = new Map(modules.map((m, i) => [m.id, i]));
    const sortPair = (a: MapFactsPair, b: MapFactsPair): number =>
        (moduleOrder.get(a.from) ?? 1e9) - (moduleOrder.get(b.from) ?? 1e9)
        || (moduleOrder.get(a.to) ?? 1e9) - (moduleOrder.get(b.to) ?? 1e9)
        || a.from.localeCompare(b.from)
        || a.to.localeCompare(b.to);
    const crossPairs: MapFactsPair[] = [...pairCounts.entries()]
        .map(([key, count]) => {
            const [from, to] = key.split('\u0000');
            return { from, to, count };
        })
        .sort(sortPair);
    const declaredPairs: MapFactsPair[] = [...declaredCounts.entries()]
        .map(([key, count]) => {
            const [from, to] = key.split('\u0000');
            return { from, to, count };
        })
        .sort(sortPair);

    return {
        schema: doc.schema || 'cfiwv-groups/1',
        profile: doc.profile || 'plugin',
        summary: doc.summary || '',
        nodes: (doc.nodes || []).length,
        edges: (doc.edges || []).length,
        symbols: Object.keys(doc.symbols || {}).length,
        l1: l1Groups.length,
        l2: l2Groups.length,
        modules,
        bands,
        crossPairs,
        declaredPairs,
        declaredEdges,
        l0Edges,
        crossTotal: crossPairs.reduce((sum, pair) => sum + pair.count, 0),
        internalTotal: sameL1 + crossL1,
        sameL1,
        crossL1,
        unowned,
    };
}

/** Canonical markdown block embedded in investigation/report files and checked by `--check`. */
export function renderMapFactsMarkdown(facts: MapFacts): string {
    const lines: string[] = [];
    lines.push(FACTS_START);
    lines.push('> 本段由 `cfiwv map facts --root <target>` 自动生成；改图后重跑，`map facts --check <file>` 会对比本段。不要手改数字。');
    lines.push(`- schema: \`${facts.schema}\` · profile: \`${facts.profile}\``);
    const edgeBreakdown = facts.declaredEdges > 0 ? ` · 声明边 ${facts.declaredEdges}（L0 边 ${facts.l0Edges}）` : '';
    lines.push(`- 总量: nodes ${facts.nodes} · edges ${facts.edges} · symbols ${facts.symbols} · L1 ${facts.l1} · L2 ${facts.l2}${edgeBreakdown}`);
    lines.push(`- 分带: ${facts.bands.map((b) => `${b.id} ${b.modules}`).join(' · ') || '(none)'}`);
    lines.push(`- 模块: ${facts.modules.map((m) => `${m.id}（${m.band}，L1 ${m.l1} / L0 ${m.l0}）`).join(' · ')}`);
    lines.push(`- 跨模块: ${facts.crossPairs.length} 对 / ${facts.crossTotal} 条（${facts.crossPairs.map((p) => `${p.from}→${p.to} ${p.count}`).join(' · ') || '无'}）`);
    lines.push(`- 模块内: ${facts.internalTotal} 条（同 L1 ${facts.sameL1} · 同 L2 跨 L1 ${facts.crossL1}${facts.unowned > 0 ? ` · 未归属/未解析 ${facts.unowned}` : ''}）`);
    lines.push(FACTS_END);
    return lines.join('\n');
}

/** Compare the marked block in `file` with the current map. Missing/stale are both failures. */
export function checkMapFactsFile(file: string, facts: MapFacts): { ok: boolean; reason?: string } {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        return { ok: false, reason: `读不到 ${file}：${error instanceof Error ? error.message : String(error)}` };
    }
    const start = text.indexOf(FACTS_START);
    const end = text.indexOf(FACTS_END);
    if (start < 0 || end < 0 || end < start) {
        return { ok: false, reason: `${file} 里没有 ${FACTS_START} … ${FACTS_END} 区块（先跑 map facts --out 或手动贴入）` };
    }
    if (text.indexOf(FACTS_START, start + 1) >= 0 || text.indexOf(FACTS_END, end + 1) >= 0) {
        return { ok: false, reason: `${file} 里有多段 facts 区块；只保留一段` };
    }
    const actual = text.slice(start, end + FACTS_END.length).replace(/\r\n/g, '\n').trimEnd();
    const expected = renderMapFactsMarkdown(facts).replace(/\r\n/g, '\n').trimEnd();
    if (actual !== expected) {
        return { ok: false, reason: `${file} 的 facts 区块与当前图不一致；重跑 cfiwv map facts --root <root> 并用新输出替换该段` };
    }
    return { ok: true };
}

/** Convenience: write the canonical block only (no surrounding prose). */
export function writeMapFactsFile(file: string, facts: MapFacts): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, renderMapFactsMarkdown(facts) + '\n', 'utf8');
}
