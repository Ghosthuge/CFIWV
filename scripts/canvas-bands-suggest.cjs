#!/usr/bin/env node
if (Number(process.versions.node.split('.')[0]) < 18) {
    console.error('canvas-bands-suggest: needs Node >= 18 (running ' + process.versions.node + '); e.g. nvm use 20');
    process.exit(2);
}
// scripts/canvas-bands-suggest.cjs
// Suggest L2 bands from the module dependency DAG. This is advice, not an edit:
// it never writes `.cfiwv/groups.yaml`. What it derives is the *rank* (longest
// path over the aggregated L0/L1 → L2 dependency graph, cycles folded into SCCs);
// the names, the number of bands and which modules belong together are project
// semantics and stay human decisions (`--bands N` only forces a granularity for
// the draft).
//
// Pipeline:
//   1. load the merged map (main file + included fragments) and collect the L2
//      modules with their L0 symbols (module → L1 → symbol membership tree);
//   2. aggregate every L0/L1 edge to a module → module edge, dropping intra-module
//      self-loops and reporting edges whose endpoint is not owned by any module;
//   3. find the assembly/composition root: the module owning a source symbol (a
//      symbol with no incoming L0 edge), with at least two distinct outgoing
//      target modules and the largest positive out−in degree. When other modules
//      depend on that root, its outgoing edges are wiring/startup lines
//      (base → access) that would lift the root to the top; they are ignored for
//      ranking. A root with no incoming edges (a plugin's `activate`) is already
//      the outermost entry and keeps its edges. The heuristic *can* mistake an
//      ordinary middle module that merely owns uncalled exported symbols for a
//      root, so an automatic edge drop always emits WARN ASSEMBLY-ROOT-IGNORED,
//      and a non-unique / close candidate score emits WARN
//      AMBIGUOUS-ASSEMBLY-ROOT and drops nothing. `--no-assembly-root` disables
//      detection (every outgoing edge participates in ranking) and
//      `--assembly-root <id>` names the root explicitly;
//   4. detect every cycle on the *original* L2 graph (assembly-root edges
//      included) with Tarjan SCCs and WARN each SCC, so a wiring edge can never
//      hide a real skeleton cycle from the report. Ranking still uses the trimmed
//      graph: fold its cycles into SCCs, build the condensation DAG and assign
//      rank = longest path from a source SCC (one rank per SCC);
//   5. one band per rank by default (≤ 6 rank levels stay one-band-per-rank; more
//      levels auto-merge down to 6 bands at the weakest boundaries, the 2–6 band
//      guardrail from `01-视图与profile.md`); `--bands N` overrides it by merging
//      the weakest rank boundaries or splitting bands at SCC boundaries.
//
// Output:
//   text (default): summary + per-band basis + a `bands:` draft + per-module
//                   `band:` draft + warnings. The generated ids/titles are
//                   placeholders (`band-1`, `层 1`); rename them to project words.
//   --json:         the same facts as JSON (tests/CI): bands, assignments,
//                   assembly roots, sccs, notes and warnings.
//   --write-suggestion <path>: also save the draft as YAML. Only an independent
//                   suggestion file is allowed: a target whose realpath is named
//                   `groups.yaml` (any workspace, including via a relative path or
//                   a symlink), a symlink target or a directory is refused before
//                   anything is written.
//
// Usage:
//   node scripts/canvas-bands-suggest.cjs [--root <target>] [--bands N] [--json]
//                                         [--write-suggestion <path>]
//                                         [--assembly-root <module-id>] [--no-assembly-root]
//   node scripts/canvas-bands-suggest.cjs --help
//
// Exit codes: 0 = suggestion produced; 2 = bad usage or unusable map (missing /
//             unparsable / broken includes / no L2 module); 1 = unexpected failure.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const BAND_ORDER_STEP = 10;
// Default banding contract (frozen; documented in HELP, SKILL and references/00,01,07):
// ≤ 6 rank levels → one band per rank; > 6 → merge the weakest boundaries down to 6
// (the 2–6 band guardrail from `01-视图与profile.md`). `--bands N` overrides it.
const AUTO_MAX_BANDS = 6;
// Two assembly-root candidates whose scores are this close are indistinguishable:
// never drop edges on a guess (WARN AMBIGUOUS-ASSEMBLY-ROOT instead).
const AMBIGUOUS_ROOT_MIN_MARGIN = 1;
const AMBIGUOUS_ROOT_MARGIN_RATIO = 0.2;

const HELP = `cfiwv canvas bands suggest — 从模块依赖 DAG 建议 L2 分层带（只打印草稿，不改图）

用法:
  node scripts/canvas-bands-suggest.cjs [选项]

输入:
  --root <dir>              要建议的工作区（读 .cfiwv/groups.yaml + includes；默认当前目录）
  --bands N                 强制 N 个带（默认口径见下；N 小于 rank 层数时合并最弱边界，
                            多于 rank 数时只在 SCC 边界内拆分）
  --assembly-root <id>      指定装配根模块（可重复；默认自动识别）
  --no-assembly-root        关闭装配根识别（装配根出边也参与 rank；自动识别拿不准时用）
  --json                    JSON 输出（测试/CI 用；含 bands/assignments/sccs/notes/warnings）
  --write-suggestion <path> 把建议另存为独立 YAML 文件（拒绝任何解析后名为 groups.yaml 的
                            目标，含 symlink/相对路径/其他工作区；只允许写独立建议文件）
  --help, -h                显示本帮助

输出:
  两种草稿：顶层 bands:（id 为占位 band-1..N，title 为“层 1..N”，order 10/20/…）
  和每个 L2 模块的建议 band:；另有“建议依据”（rank / 模块数 / 边数）与警告。
  草稿里的 id/title 一律做 YAML 字符串转义，可直接被 YAML 解析（含 : # 空格 中文 单引号）。

判据（自动只给 rank，语义靠人）:
  - 边从 L0/L1 聚合到 L2：模块 A 里任一符号 → 模块 B 里的符号，就是 A → B；
    模块内自环不计；端点不属于任何 L2 模块的边单独报告；
  - 装配根是启发式：含“零入边源符号”、出边 ≥2 且指向 ≥2 个不同模块、out−in 最大的
    模块；若别的模块依赖它，它的出边是装配/启动线（base → access 这类），不参与 rank
    （否则基座会被抬到入口层）。普通中间模块只要含未调用的导出符号就可能被误判：自动
    忽略出边时一定给 WARN ASSEMBLY-ROOT-IGNORED；候选不唯一/分数接近时给 WARN
    AMBIGUOUS-ASSEMBLY-ROOT 且不忽略任何出边。拿不准时用 --no-assembly-root 让所有
    出边参与 rank，或用 --assembly-root <id> 明确指定真正的装配根；
  - 环在**原始 L2 图**（含装配根出边）上做 SCC 检测并逐个 WARN；rank 计算仍用裁剪图
    （去掉被忽略的装配根出边），所以 WARN 列出的环可能比 rank 图多：装配根出边会掩盖
    base ↔ access 这类真实骨架环，WARN 不会因裁剪而漏报；rank 图上的 SCC 内同 rank（原始图的环只告警）、不能自动分层；
  - 默认分带口径（固定）：rank 层数 ≤6 时一个 rank 一个带；rank 层数 >6 时按“跨带依赖
    最弱”的边界自动合并到 6 个带；--bands N 覆盖该默认。
  自动建议不能命名（“层 N”只是占位），也不能替人决定一个环里谁在上谁在下；
  与手写 bands 冲突时以人审为准，不要直接把输出贴回 groups.yaml。

退出码: 0 成功；2 参数错或图不可用（缺文件/解析失败/include 组合坏/没有 L2 模块）；
        1 其它运行失败
`;

function usageError(message) {
    console.error(`canvas-bands-suggest: ${message}（--help 看用法）`);
    process.exit(2);
}

/** `--opt value` / `--opt=value` / boolean flags, with strict unknown/missing handling. */
function parseArgs(list) {
    const flags = new Set(['help', 'h', 'json', 'no-assembly-root']);
    const values = new Set(['root', 'bands', 'write-suggestion', 'assembly-root']);
    const out = { 'assembly-root': [] };
    for (let i = 0; i < list.length; i += 1) {
        const token = list[i];
        if (token === '-h') {
            out.h = true;
            continue;
        }
        if (!token.startsWith('--')) {
            usageError(`无法识别的参数 ${JSON.stringify(token)}`);
        }
        const body = token.slice(2);
        const eq = body.indexOf('=');
        const name = eq >= 0 ? body.slice(0, eq) : body;
        if (flags.has(name)) {
            if (eq >= 0) usageError(`--${name} 不接受取值`);
            out[name] = true;
            continue;
        }
        if (!values.has(name)) {
            usageError(`未知选项 --${name}`);
        }
        let value = eq >= 0 ? body.slice(eq + 1) : list[i + 1];
        if (eq < 0) {
            i += 1;
        }
        if (value === undefined || value === '' || (value.startsWith('--') && eq < 0)) {
            usageError(`--${name} 需要一个值`);
        }
        if (name === 'assembly-root') out['assembly-root'].push(value);
        else out[name] = value;
    }
    return out;
}

const args = parseArgs(argv);
if (args.help || args.h) {
    process.stdout.write(HELP);
    process.exit(0);
}
if (args['no-assembly-root'] && args['assembly-root'].length > 0) {
    usageError('--assembly-root 与 --no-assembly-root 不能同时使用');
}

const root = path.resolve(args.root === undefined ? process.cwd() : args.root);
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    usageError(`--root ${root} 不存在或不是目录`);
}
const groupsFile = path.join(root, '.cfiwv', 'groups.yaml');
if (!fs.existsSync(groupsFile)) {
    usageError(`${groupsFile} 不存在（--root 指对了目标仓吗？这不是一个 CFIWV 工作区）`);
}
let wantedBands;
if (args.bands !== undefined) {
    const text = String(args.bands).trim();
    if (!/^\d+$/.test(text)) {
        usageError(`--bands 需要正整数（收到 ${JSON.stringify(args.bands)}）`);
    }
    wantedBands = Number(text);
    if (wantedBands < 1 || wantedBands > 64) {
        usageError(`--bands 只能是 1–64（收到 ${wantedBands}）`);
    }
}
/**
 * Resolve a path to its real target, following symlinks even when the leaf does not
 * exist yet: resolve the nearest existing ancestor with realpath and re-join the rest.
 */
function resolveRealTarget(target) {
    let current = path.resolve(target);
    const tail = [];
    for (;;) {
        try {
            const real = fs.realpathSync(current);
            return tail.length === 0 ? real : path.join(real, ...tail.slice().reverse());
        } catch {
            const parent = path.dirname(current);
            if (parent === current) return path.resolve(target);
            tail.push(path.basename(current));
            current = parent;
        }
    }
}

/**
 * `--write-suggestion` may only write an independent suggestion file. Reject any
 * target whose realpath is named `groups.yaml` — in this workspace or any other,
 * however it is spelled — and refuse symlinks/directories instead of writing
 * through them. Realpath closes the symlink and relative-path bypasses.
 */
function validateSuggestionTarget(target, mapFile) {
    const resolved = resolveRealTarget(target);
    if (path.basename(resolved) === 'groups.yaml' || resolved === resolveRealTarget(mapFile)) {
        usageError(`--write-suggestion 不能指向任何 groups.yaml（${target} 解析为 ${resolved}）：只允许写独立建议文件，人审后再合并`);
    }
    let stat = null;
    try {
        stat = fs.lstatSync(target);
    } catch {
        stat = null;
    }
    if (stat && stat.isSymbolicLink()) {
        usageError(`--write-suggestion 不能写 symlink（${target} → ${fs.readlinkSync(target)}）：只允许写独立建议文件的真实路径`);
    }
    if (stat && stat.isDirectory()) {
        usageError(`--write-suggestion 目标是目录（${target}）：请给一个独立的建议文件名`);
    }
    return target;
}

let suggestionFile;
if (args['write-suggestion'] !== undefined) {
    suggestionFile = validateSuggestionTarget(path.resolve(args['write-suggestion']), groupsFile);
}

// The shared code is TypeScript; load it through esbuild exactly like the other
// checkout scripts and test/run.js, so the suggestion reads the same merged map.
const esbuild = require(path.join(REPO, 'node_modules/esbuild'));
require.extensions['.ts'] = (m, f) => {
    const { code } = esbuild.transformSync(fs.readFileSync(f, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: f });
    m._compile(code, f);
};
const { loadMapDoc, isGroupRef, groupRefId } = require(path.join(REPO, 'src/core/groups.ts'));

// --- graph construction -----------------------------------------------------

/** Membership of every L2 module: its subtree symbols and every descendant L1 group. */
function collectModuleMembers(doc, modules, warnings) {
    const moduleOfSymbol = new Map();
    const moduleOfGroup = new Map();
    const groupById = new Map(doc.groups.map((group) => [group.id, group]));
    let overlap = 0;
    const claim = (map, key, moduleId) => {
        if (!map.has(key)) {
            map.set(key, moduleId);
        } else if (map.get(key) !== moduleId) {
            overlap += 1;
        }
    };
    for (const module of modules) {
        moduleOfGroup.set(module.id, module.id);
        const seen = new Set();
        const walk = (member) => {
            if (!isGroupRef(member)) {
                claim(moduleOfSymbol, member, module.id);
                return;
            }
            const id = groupRefId(member);
            if (id === module.id || seen.has(id)) return;
            const group = groupById.get(id);
            if (!group) return; // a dangling member is a canvas-check error; stay tolerant here
            if (group.level === 2) {
                // Nested modules are not a supported shape; keep the outer module as owner.
                claim(moduleOfGroup, id, module.id);
                return;
            }
            seen.add(id);
            claim(moduleOfGroup, id, module.id);
            for (const child of group.members || []) walk(child);
        };
        for (const member of module.members || []) walk(member);
    }
    if (overlap > 0) {
        warnings.push({ code: 'OVERLAP-OWNERSHIP', detail: `${overlap} 个符号/构件同时属于多个 L2 模块；聚合时取声明顺序里的第一个` });
    }
    const ownedSymbols = new Set(moduleOfSymbol.keys());
    return { moduleOfSymbol, moduleOfGroup, ownedSymbols };
}

/** Resolve one edge endpoint (`group:<id>` or a symbol) to its owning L2 module. */
function ownerOf(endpoint, moduleOfSymbol, moduleOfGroup) {
    if (isGroupRef(endpoint)) {
        return moduleOfGroup.get(groupRefId(endpoint));
    }
    return moduleOfSymbol.get(endpoint);
}

/** Aggregate L0/L1 edges to weighted module → module edges; self-loops stay out. */
function aggregateL2Edges(doc, ownership, warnings) {
    const aggregates = new Map();
    let selfEdges = 0;
    let unresolvedEdges = 0;
    const unresolvedSamples = [];
    const selfPerModule = new Map();
    for (const edge of doc.edges) {
        const from = ownerOf(edge.from, ownership.moduleOfSymbol, ownership.moduleOfGroup);
        const to = ownerOf(edge.to, ownership.moduleOfSymbol, ownership.moduleOfGroup);
        if (!from || !to) {
            unresolvedEdges += 1;
            if (unresolvedSamples.length < 3) unresolvedSamples.push(`${edge.from} -> ${edge.to}`);
            continue;
        }
        if (from === to) {
            selfEdges += 1;
            selfPerModule.set(from, (selfPerModule.get(from) || 0) + 1);
            continue;
        }
        const key = `${from}\u0000${to}`;
        const existing = aggregates.get(key);
        if (existing) {
            existing.count += 1;
        } else {
            aggregates.set(key, { from, to, count: 1 });
        }
    }
    if (unresolvedEdges > 0) {
        warnings.push({
            code: 'UNRESOLVED-EDGE',
            detail: `${unresolvedEdges} 条边的端点不属于任何 L2 模块（如 ${unresolvedSamples.join('；')}），未参与聚合`,
        });
    }
    const unmappedNodes = doc.nodes.filter((node) => !ownership.ownedSymbols.has(node));
    if (unmappedNodes.length > 0) {
        warnings.push({
            code: 'UNMAPPED-NODE',
            detail: `${unmappedNodes.length} 个 L0 节点不属于任何 L2 模块（如 ${unmappedNodes.slice(0, 3).join('；')}），相关边未参与聚合`,
        });
    }
    return { edges: [...aggregates.values()], selfEdges, selfPerModule, unresolvedEdges };
}

/** Weighted module in/out degrees of the aggregated graph (self-loops excluded). */
function moduleDegrees(modules, aggregated) {
    const out = new Map(modules.map((module) => [module.id, 0]));
    const into = new Map(modules.map((module) => [module.id, 0]));
    const pairsOut = new Map(modules.map((module) => [module.id, 0]));
    const pairsIn = new Map(modules.map((module) => [module.id, 0]));
    for (const edge of aggregated) {
        out.set(edge.from, (out.get(edge.from) || 0) + edge.count);
        into.set(edge.to, (into.get(edge.to) || 0) + edge.count);
        pairsOut.set(edge.from, (pairsOut.get(edge.from) || 0) + 1);
        pairsIn.set(edge.to, (pairsIn.get(edge.to) || 0) + 1);
    }
    return { out, into, pairsOut, pairsIn };
}

/**
 * Assembly/composition root: a module that owns a *source symbol* (no incoming L0
 * edge, at least one outgoing), writes to at least two distinct modules and has the
 * largest positive (out − in) module degree. Returns
 * `{ id, ignored, forced, score, outWeight, inWeight, targetModules, sources }[]`.
 *
 * `ignored` means its outgoing edges are dropped for ranking. Automatic detection
 * only drops them when other modules depend on the root (in > 0): that is the
 * base → access wiring line that would otherwise lift an infrastructure module to
 * the entry band. An explicit --assembly-root always drops its outgoing edges.
 *
 * The heuristic is deliberately loud: an automatic drop always emits WARN
 * ASSEMBLY-ROOT-IGNORED (a plain middle module owning uncalled exported symbols can
 * look identical), and two candidates with equal / close scores emit WARN
 * AMBIGUOUS-ASSEMBLY-ROOT with nothing dropped, instead of silently guessing.
 * --no-assembly-root and --assembly-root <id> are the escape hatches.
 */
function detectAssemblyRoots(doc, modules, degrees, aggregated, warnings, explicitIds, ownership) {
    const byId = new Map(modules.map((module) => [module.id, module]));
    if (explicitIds === null) {
        return []; // --no-assembly-root: every outgoing edge participates in ranking
    }
    if (explicitIds.length > 0) {
        return [...new Set(explicitIds)].map((id) => {
            if (!byId.has(id)) {
                usageError(`--assembly-root ${id} 不是 L2 模块（模块：${modules.map((module) => module.id).join(' / ')}）`);
            }
            return {
                id,
                ignored: true,
                forced: true,
                score: null,
                outWeight: degrees.out.get(id) || 0,
                inWeight: degrees.into.get(id) || 0,
                targetModules: null,
                sources: null,
            };
        });
    }
    // Source endpoints: no incoming edge but at least one outgoing one. Both plain
    // symbol endpoints and `group:<id>` endpoints are legal in the map, so both are
    // considered (the owning module is what matters for the root).
    const endpointOut = new Map();
    const endpointIn = new Map();
    for (const edge of doc.edges) {
        endpointOut.set(edge.from, (endpointOut.get(edge.from) || 0) + 1);
        endpointIn.set(edge.to, (endpointIn.get(edge.to) || 0) + 1);
    }
    const sourcesByModule = new Map();
    for (const [endpoint, count] of endpointOut) {
        if ((endpointIn.get(endpoint) || 0) > 0) continue;
        const moduleId = ownerOf(endpoint, ownership.moduleOfSymbol, ownership.moduleOfGroup);
        if (!moduleId) continue;
        sourcesByModule.set(moduleId, (sourcesByModule.get(moduleId) || 0) + count);
    }
    const targetsByModule = new Map();
    for (const edge of aggregated) {
        if (!targetsByModule.has(edge.from)) targetsByModule.set(edge.from, new Set());
        targetsByModule.get(edge.from).add(edge.to);
    }
    const candidates = [];
    for (const module of modules) {
        if (!sourcesByModule.has(module.id)) continue;
        const outWeight = degrees.out.get(module.id) || 0;
        const inWeight = degrees.into.get(module.id) || 0;
        const targetModules = targetsByModule.get(module.id) || new Set();
        // A module wiring into a single target is a plain call chain, not a root.
        // This is the guard against "ordinary middle module with uncalled exports".
        if (outWeight < 2 || outWeight <= inWeight || targetModules.size < 2) continue;
        candidates.push({
            id: module.id,
            score: outWeight - inWeight,
            outWeight,
            inWeight,
            targetModules: targetModules.size,
            sources: sourcesByModule.get(module.id),
        });
    }
    if (candidates.length === 0) return [];
    const moduleOrder = new Map(modules.map((module, index) => [module.id, index]));
    candidates.sort((a, b) => b.score - a.score || moduleOrder.get(a.id) - moduleOrder.get(b.id));
    const best = candidates[0];
    // Ties and near ties are not evidence: keep every edge instead of guessing.
    const margin = Math.max(AMBIGUOUS_ROOT_MIN_MARGIN, Math.ceil(best.score * AMBIGUOUS_ROOT_MARGIN_RATIO));
    const close = candidates.filter((candidate) => best.score - candidate.score <= margin);
    if (close.length > 1) {
        warnings.push({
            code: 'AMBIGUOUS-ASSEMBLY-ROOT',
            detail: `多个模块都像装配根（${close.map((candidate) => `${candidate.id} score ${candidate.score}`).join(' / ')}，分数接近），未自动忽略任何出边；`
                + '可用 --assembly-root <id> 指定真正的装配根，或 --no-assembly-root 关闭识别',
        });
        return [];
    }
    const ignored = (degrees.into.get(best.id) || 0) > 0;
    if (ignored) {
        const ignoredEdges = aggregated
            .filter((edge) => edge.from === best.id)
            .reduce((sum, edge) => sum + edge.count, 0);
        warnings.push({
            code: 'ASSEMBLY-ROOT-IGNORED',
            detail: `启发式把 ${best.id} 当装配根并忽略它的 ${ignoredEdges} 条出边参与 rank（依据：${best.sources} 个零入边源符号、出 ${best.outWeight} / 入 ${best.inWeight}、指向 ${best.targetModules} 个模块）；`
                + '普通中间模块含未调用导出符号时也会这样被误判：可用 --no-assembly-root 让全部出边参与 rank，或用 --assembly-root <id> 指定真正的装配根',
        });
    }
    return [{ ...best, ignored, forced: false }];
}

// --- SCC + rank -------------------------------------------------------------

/** Tarjan SCC over the given adjacency (deterministic by declaration order). */
function stronglyConnected(moduleIds, edges) {
    const adjacency = new Map(moduleIds.map((id) => [id, []]));
    for (const edge of edges) {
        if (edge.from === edge.to) continue;
        if (!adjacency.has(edge.from) || !adjacency.has(edge.to)) continue;
        adjacency.get(edge.from).push(edge.to);
    }
    let counter = 0;
    const index = new Map();
    const low = new Map();
    const onStack = new Set();
    const stack = [];
    const components = [];
    const visit = (node) => {
        index.set(node, counter);
        low.set(node, counter);
        counter += 1;
        stack.push(node);
        onStack.add(node);
        for (const next of adjacency.get(node) || []) {
            if (!index.has(next)) {
                visit(next);
                low.set(node, Math.min(low.get(node), low.get(next)));
            } else if (onStack.has(next)) {
                low.set(node, Math.min(low.get(node), index.get(next)));
            }
        }
        if (low.get(node) === index.get(node)) {
            const component = [];
            let member;
            do {
                member = stack.pop();
                onStack.delete(member);
                component.push(member);
            } while (member !== node);
            component.sort();
            components.push(component);
        }
    };
    for (const id of moduleIds) {
        if (!index.has(id)) visit(id);
    }
    return components;
}

/** Longest-path rank on the condensation DAG (all members of an SCC share a rank). */
function rankModules(moduleIds, components, edges) {
    const componentOf = new Map();
    components.forEach((component, index) => {
        for (const id of component) componentOf.set(id, index);
    });
    const successors = new Map(components.map((_, index) => [index, new Set()]));
    const incoming = new Map(components.map((_, index) => [index, new Set()]));
    for (const edge of edges) {
        const from = componentOf.get(edge.from);
        const to = componentOf.get(edge.to);
        if (from === undefined || to === undefined || from === to) continue;
        successors.get(from).add(to);
        incoming.get(to).add(from);
    }
    const rank = new Map(components.map((_, index) => [index, 0]));
    const pending = components.map((_, index) => incoming.get(index).size);
    const queue = [];
    components.forEach((_, index) => {
        if (pending[index] === 0) queue.push(index);
    });
    const order = [];
    while (queue.length > 0) {
        const current = queue.shift();
        order.push(current);
        for (const next of successors.get(current)) {
            rank.set(next, Math.max(rank.get(next) || 0, (rank.get(current) || 0) + 1));
            pending[next] -= 1;
            if (pending[next] === 0) queue.push(next);
        }
    }
    if (order.length !== components.length) {
        throw new Error('condensation 里仍有环（内部错误）');
    }
    const moduleRank = new Map();
    for (const moduleId of moduleIds) moduleRank.set(moduleId, rank.get(componentOf.get(moduleId)) || 0);
    return moduleRank;
}

// --- band assembly ----------------------------------------------------------

function buildUnits(modules, components, moduleRank) {
    const order = new Map(modules.map((module, index) => [module.id, index]));
    return components
        .map((component) => ({
            modules: [...component].sort((a, b) => order.get(a) - order.get(b)),
            rank: Math.min(...component.map((id) => moduleRank.get(id) || 0)),
        }))
        .sort((a, b) => a.rank - b.rank || order.get(a.modules[0]) - order.get(b.modules[0]));
}

const bandModuleSet = (band) => new Set(band.modules);

/**
 * Choose `target` consecutive bands out of the current rank bands, keeping the
 * strongest rank boundaries as new band edges (equivalently: merging away the
 * weakest boundaries, where few dependencies cross). Among partitions with the
 * same boundary score the one with the most balanced band sizes wins, so a long
 * chain does not grow one huge band plus singletons.
 */
function partitionBands(bands, target, aggregated, notes) {
    const count = bands.length;
    const sizeOf = bands.map((band) => band.modules.length);
    const moduleSets = bands.map((band) => new Set(band.modules));
    // crossing[i] = aggregated edges that cross the boundary between band i and i+1.
    const crossing = [];
    const left = new Set();
    for (let index = 0; index < count - 1; index += 1) {
        for (const module of moduleSets[index]) left.add(module);
        let weight = 0;
        for (const edge of aggregated) {
            if (left.has(edge.from) && !left.has(edge.to)) weight += edge.count;
        }
        crossing.push(weight);
    }
    const totalModules = sizeOf.reduce((sum, value) => sum + value, 0);
    const targetSize = totalModules / target;
    const LEX = 1e9; // crossing score dominates; balance only breaks ties
    // dp[groups][units] = { score, cuts } for the first `units` bands split into `groups`.
    const dp = Array.from({ length: target + 1 }, () => Array(count + 1).fill(null));
    dp[0][0] = { score: 0, cuts: [] };
    for (let groups = 1; groups <= target; groups += 1) {
        for (let units = groups; units <= count; units += 1) {
            let best = null;
            for (let previous = groups - 1; previous < units; previous += 1) {
                const before = dp[groups - 1][previous];
                if (!before) continue;
                const groupSize = sizeOf.slice(previous, units).reduce((sum, value) => sum + value, 0);
                const balance = (groupSize - targetSize) ** 2;
                // Cutting after `previous` keeps boundary crossing[previous - 1].
                const kept = previous === 0 ? 0 : crossing[previous - 1];
                const score = before.score + kept * LEX - balance;
                if (best === null || score > best.score) {
                    best = { score, cuts: [...before.cuts, previous] };
                }
            }
            dp[groups][units] = best;
        }
    }
    const result = dp[target][count];
    if (!result) {
        return bands.slice();
    }
    const cuts = result.cuts.filter((cut) => cut > 0 && cut < count);
    const merged = [];
    let from = 0;
    for (const cut of [...cuts, count]) {
        const slice = bands.slice(from, cut);
        const units = slice.flatMap((band) => band.units);
        const modules = slice.flatMap((band) => band.modules);
        merged.push({ units, modules, rank: Math.min(...units.map((unit) => unit.rank)) });
        notes.push(`合并 rank ${slice[0].rank}–${slice[slice.length - 1].rank}（${modules.length} 个模块）`);
        from = cut;
    }
    return merged;
}

/** Split the largest splittable band at an SCC boundary until `target` bands exist. */
function splitTo(bands, target, notes) {
    let current = bands.slice();
    while (current.length < target) {
        const candidates = current
            .map((band, index) => ({ band, index }))
            .filter(({ band }) => band.units.length > 1)
            .sort((a, b) => b.band.modules.length - a.band.modules.length || a.index - b.index);
        if (candidates.length === 0) {
            notes.push('--bands 要求过多：剩下的带都只有一个 SCC，SCC 内不能再拆，已按上限输出');
            break;
        }
        const { band, index } = candidates[0];
        // Split at the unit boundary that balances the two halves best; an SCC stays whole.
        let cut = 1;
        let bestDiff = Infinity;
        let leftCount = band.units[0].modules.length;
        const total = band.modules.length;
        for (let unit = 1; unit < band.units.length; unit += 1) {
            const diff = Math.abs(leftCount - (total - leftCount));
            if (diff < bestDiff) {
                bestDiff = diff;
                cut = unit;
            }
            leftCount += band.units[unit].modules.length;
        }
        const leftUnits = band.units.slice(0, cut);
        const rightUnits = band.units.slice(cut);
        notes.push(`按 --bands 拆分 rank ${band.rank} 的 SCC 边界（不拆 SCC）`);
        current = [
            ...current.slice(0, index),
            { units: leftUnits, modules: leftUnits.flatMap((unit) => unit.modules), rank: band.rank },
            { units: rightUnits, modules: rightUnits.flatMap((unit) => unit.modules), rank: rightUnits[0].rank },
            ...current.slice(index + 1),
        ];
    }
    return current;
}

function finalizeBands(bands, modulesById, aggregated) {
    return bands.map((band, index) => {
        const id = `band-${index + 1}`;
        const moduleSet = bandModuleSet(band);
        let internalEdges = 0;
        let outgoingEdges = 0;
        let incomingEdges = 0;
        for (const edge of aggregated) {
            const fromIn = moduleSet.has(edge.from);
            const toIn = moduleSet.has(edge.to);
            if (fromIn && toIn) internalEdges += edge.count;
            else if (fromIn) outgoingEdges += edge.count;
            else if (toIn) incomingEdges += edge.count;
        }
        const ranks = [...new Set(band.units.map((unit) => unit.rank))].sort((a, b) => a - b);
        return {
            id,
            title: `层 ${index + 1}`,
            order: (index + 1) * BAND_ORDER_STEP,
            rank: ranks[0],
            rankEnd: ranks[ranks.length - 1],
            modules: band.modules.map((moduleId) => modulesById.get(moduleId)),
            internalEdges,
            outgoingEdges,
            incomingEdges,
        };
    });
}

// --- rendering --------------------------------------------------------------

/** A YAML string scalar: JSON's double-quoted form is valid YAML and always a string. */
function yamlScalar(value) {
    return JSON.stringify(String(value));
}

/** Comment text must stay on one line: a newline in an id/title would inject raw YAML. */
function commentText(value) {
    return String(value).replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function renderSuggestionYaml(payload, notes, options = {}) {
    const lines = [];
    lines.push('# cfiwv bands suggestion（canvas-bands-suggest.cjs 生成，不是 groups.yaml）');
    lines.push('# 自动只用依赖 DAG 给出 rank / 边界；id、title、带数都要按项目语义人工改，');
    lines.push('# 与用户确认后再把接受的部分合并进 .cfiwv/groups.yaml。');
    if (payload.map.fragments.length > 0) {
        lines.push('# 输入是合并后的图（含 includes）；不要单独改 fragment 的 band 来“修”建议。');
    }
    if (payload.existingBands) {
        const existing = payload.existingBands;
        const label = existing.kind === 'bands' ? 'bands' : 'legacy layer';
        lines.push(`# 当前图已有手写 ${label}: ${existing.ids.map(commentText).join(' / ')}；本草稿只是候选，冲突以人审为准。`);
    }
    lines.push('');
    lines.push('bands:');
    for (const band of payload.bands) {
        lines.push(`  - id: ${yamlScalar(band.id)}`);
        lines.push(`    title: ${yamlScalar(band.title)}`);
        lines.push(`    order: ${band.order}`);
    }
    lines.push('');
    lines.push('# 建议的模块带：把 band: 行贴到 groups.yaml 对应 L2 模块上');
    lines.push('groups:');
    for (const band of payload.bands) {
        for (const module of band.modules) {
            lines.push(`  - id: ${yamlScalar(module.id)}    # ${commentText(module.title)}`);
            lines.push(`    band: ${yamlScalar(band.id)}`);
        }
    }
    lines.push('');
    lines.push('# 建议依据：');
    for (const band of payload.bands) {
        const rankText = band.rank === band.rankEnd ? `rank ${band.rank}` : `rank ${band.rank}–${band.rankEnd}`;
        lines.push(`#   ${band.id} · ${rankText} · ${band.moduleCount} 个模块 · 带内 ${band.internalEdges} 条边 · 出 ${band.outgoingEdges} / 入 ${band.incomingEdges}`);
    }
    if (notes.length > 0) {
        lines.push('#');
        for (const note of notes) lines.push(`# 调整：${commentText(note)}`);
    }
    for (const rootInfo of payload.assemblyRoots) {
        lines.push(
            `# 装配根：${commentText(rootInfo.id)}（出 ${rootInfo.outEdges} / 入 ${rootInfo.inEdges}；`
            + `${rootInfo.ignored ? `已忽略它的 ${rootInfo.ignoredEdges} 条出边参与 rank` : '无入边，保留出边'}）`,
        );
    }
    if (options.includeWarnings !== false && payload.warnings.length > 0) {
        lines.push('#');
        for (const warning of payload.warnings) lines.push(`# WARN ${warning.code} ${commentText(warning.detail)}`);
    }
    return lines.join('\n') + '\n';
}

function renderText(payload, notes) {
    const map = payload.map;
    const lines = [];
    lines.push(`cfiwv bands suggest — ${payload.root}`);
    lines.push(
        `map: ${map.fragments.length > 0 ? `merged（main + ${map.fragments.length} fragment(s)）` : 'single file'}`
        + ` · L2 modules ${map.modules} · L0 edges ${map.l0Edges}`
        + ` → L2 edges ${map.l2Edges} (${map.l2Pairs} pairs) · self ${map.selfEdges} · unresolved ${map.unresolvedEdges}`,
    );
    if (payload.existingBands) {
        const existing = payload.existingBands;
        const label = existing.kind === 'bands' ? 'bands' : 'legacy layer';
        lines.push(`existing ${label}: ${existing.ids.join(' / ')}（图里已手写；下面的建议只是另一种候选切法，冲突以人审为准）`);
    }
    if (payload.assemblyRoots.length === 0) {
        lines.push('assembly root: 未识别（所有出边都参与 rank；可用 --assembly-root 指定）');
    }
    for (const rootInfo of payload.assemblyRoots) {
        const behavior = rootInfo.ignored
            ? `忽略它的 ${rootInfo.ignoredEdges} 条出边参与 rank（装配/启动线会把基座抬到入口层）`
            : '无模块依赖它，保留出边（它本身就是最外层入口）';
        lines.push(`assembly root: ${rootInfo.id}「${rootInfo.title}」 out ${rootInfo.outEdges} / in ${rootInfo.inEdges} · ${behavior}`);
    }
    lines.push(`bands: ${payload.bands.length} · ${payload.bands.map((band) => {
        const rankText = band.rank === band.rankEnd ? `rank ${band.rank}` : `rank ${band.rank}–${band.rankEnd}`;
        return `${rankText}: ${band.moduleCount}`;
    }).join(' · ')}`);
    lines.push('');
    for (const band of payload.bands) {
        const rankText = band.rank === band.rankEnd ? `rank ${band.rank}` : `rank ${band.rank}–${band.rankEnd}`;
        lines.push(`${band.id}「${band.title}」 ${rankText} · ${band.moduleCount} modules · internal edges ${band.internalEdges} · out ${band.outgoingEdges} / in ${band.incomingEdges}`);
        for (const module of band.modules) {
            lines.push(
                `  - ${module.id}  ${module.title}  rank ${module.rank}`
                + `  in ${module.inEdges} (${module.pairsIn} pairs) / out ${module.outEdges} (${module.pairsOut} pairs)`
                + `${module.selfEdges > 0 ? ` / self ${module.selfEdges}` : ''}`,
            );
        }
    }
    lines.push('');
    lines.push('suggested draft（自动只给 rank；id/title 是占位，按项目语义改名/重分组后再用）:');
    lines.push(renderSuggestionYaml(payload, notes, { includeWarnings: false }).trimEnd());
    if (notes.length > 0) {
        lines.push('');
        for (const note of notes) lines.push(`note: ${note}`);
    }
    if (payload.warnings.length > 0) {
        lines.push('');
        for (const warning of payload.warnings) lines.push(`WARN ${warning.code}  ${warning.detail}`);
    }
    if (payload.suggestionFile) {
        lines.push('');
        lines.push(`wrote suggestion: ${payload.suggestionFile}（不是 groups.yaml，人审后再合并）`);
    }
    return lines.join('\n');
}

// --- main -------------------------------------------------------------------

/** What the map already declares today, so the output can flag that it is advice. */
function existingBandsOf(doc) {
    if (doc.bands !== undefined) {
        return { kind: 'bands', ids: doc.bands.map((band) => band.id) };
    }
    const layers = [...new Set(doc.groups.filter((group) => group.level === 2).map((group) => group.layer).filter(Boolean))];
    return layers.length > 0 ? { kind: 'layer', ids: layers } : null;
}

function main() {
    const loaded = loadMapDoc(root);
    const doc = loaded.doc;
    if (doc.parseError) {
        usageError(`.cfiwv/groups.yaml 解析失败: ${doc.parseError}（先修 YAML，建议器不猜坏图）`);
    }
    if (loaded.errors.length > 0) {
        const first = loaded.errors[0];
        usageError(`include 组合有 ${loaded.errors.length} 个 error（如 ${first.code}: ${first.detail}）；先修 maps/*.yaml`);
    }
    const modules = doc.groups.filter((group) => group.level === 2);
    if (modules.length === 0) {
        usageError('.cfiwv/groups.yaml 没有 L2 模块（groups 里 level: 2），无从建议 bands');
    }
    const modulesById = new Map(modules.map((module) => [module.id, module]));

    const warnings = loaded.warnings.map((warning) => ({ code: warning.code, detail: warning.detail }));
    const ownership = collectModuleMembers(doc, modules, warnings);
    const aggregatedResult = aggregateL2Edges(doc, ownership, warnings);
    const aggregated = aggregatedResult.edges;
    const degrees = moduleDegrees(modules, aggregated);
    const ownedModuleIds = new Set(ownership.moduleOfSymbol.values());
    const emptyModules = modules.filter((module) => !ownedModuleIds.has(module.id));
    if (emptyModules.length > 0) {
        warnings.push({
            code: 'EMPTY-MODULE',
            detail: `${emptyModules.length} 个 L2 模块没有成员符号（${emptyModules.map((module) => module.id).join(' / ')}）；骨架阶段的建议仅供参考`,
        });
    }

    const roots = detectAssemblyRoots(
        doc,
        modules,
        degrees,
        aggregated,
        warnings,
        args['no-assembly-root'] ? null : args['assembly-root'],
        ownership,
    );
    const ignoredRootIds = new Set(roots.filter((rootInfo) => rootInfo.ignored).map((rootInfo) => rootInfo.id));
    const rankEdges = ignoredRootIds.size === 0 ? aggregated : aggregated.filter((edge) => !ignoredRootIds.has(edge.from));
    const ignoredPairs = aggregated.filter((edge) => ignoredRootIds.has(edge.from));
    const ignoredEdgeCount = ignoredPairs.reduce((sum, edge) => sum + edge.count, 0);

    const moduleIds = modules.map((module) => module.id);
    // Cycles are detected and reported on the *original* L2 graph: dropping the
    // assembly-root wiring edges for ranking must not hide a real skeleton cycle
    // (center_std's base ↔ access / base ↔ rag are exactly that shape).
    const graphComponents = stronglyConnected(moduleIds, aggregated);
    const rankComponents = stronglyConnected(moduleIds, rankEdges);
    const rankComponentOf = new Map();
    rankComponents.forEach((component, index) => {
        for (const id of component) rankComponentOf.set(id, index);
    });
    const cycleSccs = [];
    for (const component of graphComponents) {
        if (component.length <= 1) continue;
        const internal = aggregated.filter((edge) => component.includes(edge.from) && component.includes(edge.to));
        const edgeCount = internal.reduce((sum, edge) => sum + edge.count, 0);
        const trimmedApart = new Set(component.map((id) => rankComponentOf.get(id))).size > 1;
        cycleSccs.push({ modules: [...component], edges: edgeCount, trimmedApart });
        warnings.push({
            code: 'SCC-CYCLE',
            detail: `环：${component.join(' / ')}（${component.length} 个模块、${edgeCount} 条边；在含装配根出边的原始 L2 图上检测）`
                + (trimmedApart
                    ? '；装配根出边被忽略后本环在 rank 图上已被拆开（rank 仍会分层），但环本身真实存在'
                    : '；已折叠为同一 rank')
                + '；SCC 内不能自动分层，请人工决定这些模块的带',
        });
    }
    const moduleRank = rankModules(moduleIds, rankComponents, rankEdges);
    const units = buildUnits(modules, rankComponents, moduleRank);

    // Default bands: one per rank level. Rank → band is the natural cut; only a graph
    // with more rank levels than the 2–6 guardrail gets merged automatically.
    let bands = [];
    for (const unit of units) {
        const last = bands[bands.length - 1];
        if (last && last.rank === unit.rank) {
            last.units.push(unit);
            last.modules.push(...unit.modules);
        } else {
            bands.push({ units: [unit], modules: [...unit.modules], rank: unit.rank });
        }
    }
    const notes = [];
    if (wantedBands === undefined) {
        if (bands.length > AUTO_MAX_BANDS) {
            notes.push(`rank 层数 ${bands.length} 超过 ${AUTO_MAX_BANDS} 个带的护栏，自动按最弱边界合并`);
            bands = partitionBands(bands, AUTO_MAX_BANDS, aggregated, notes);
        }
    } else if (wantedBands < bands.length) {
        notes.push(`按 --bands ${wantedBands} 合并：${bands.length} 个 rank 层 → ${wantedBands} 个带`);
        bands = partitionBands(bands, wantedBands, aggregated, notes);
    } else if (wantedBands > bands.length) {
        notes.push(`按 --bands ${wantedBands} 拆分：${bands.length} 个 rank 层 → ${wantedBands} 个带`);
        bands = splitTo(bands, wantedBands, notes);
    }
    const finalized = finalizeBands(bands, modulesById, aggregated);

    const assignment = {};
    for (const band of finalized) {
        for (const module of band.modules) assignment[module.id] = band.id;
    }
    const assemblyRoots = roots.map((rootInfo) => ({
        id: rootInfo.id,
        title: modulesById.get(rootInfo.id).title,
        forced: rootInfo.forced,
        ignored: rootInfo.ignored,
        score: rootInfo.score,
        targetModules: rootInfo.targetModules,
        sourceSymbols: rootInfo.sources,
        inEdges: degrees.into.get(rootInfo.id) || 0,
        outEdges: degrees.out.get(rootInfo.id) || 0,
        ignoredEdges: rootInfo.ignored
            ? (ignoredPairs.filter((edge) => edge.from === rootInfo.id).reduce((sum, edge) => sum + edge.count, 0))
            : 0,
    }));
    const payload = {
        schema: 'cfiwv-bands-suggest/1',
        root,
        map: {
            files: 1 + loaded.fragments.length,
            fragments: loaded.fragments.map((fragment) => fragment.file),
            modules: modules.length,
            l0Edges: doc.edges.length,
            l2Edges: aggregated.reduce((sum, edge) => sum + edge.count, 0),
            l2Pairs: aggregated.length,
            selfEdges: aggregatedResult.selfEdges,
            unresolvedEdges: aggregatedResult.unresolvedEdges,
        },
        existingBands: existingBandsOf(doc),
        assemblyRoots,
        assemblyRoot: assemblyRoots.length === 1 ? assemblyRoots[0] : null,
        ignoredAssemblyRootEdges: ignoredEdgeCount,
        bands: finalized.map((band) => ({
            id: band.id,
            title: band.title,
            order: band.order,
            rank: band.rank,
            rankEnd: band.rankEnd,
            moduleCount: band.modules.length,
            internalEdges: band.internalEdges,
            outgoingEdges: band.outgoingEdges,
            incomingEdges: band.incomingEdges,
            modules: band.modules.map((module) => ({
                id: module.id,
                title: module.title,
                rank: moduleRank.get(module.id) || 0,
                inEdges: degrees.into.get(module.id) || 0,
                outEdges: degrees.out.get(module.id) || 0,
                pairsIn: degrees.pairsIn.get(module.id) || 0,
                pairsOut: degrees.pairsOut.get(module.id) || 0,
                selfEdges: aggregatedResult.selfPerModule.get(module.id) || 0,
            })),
        })),
        assignments: assignment,
        sccs: cycleSccs,
        notes: notes.slice(),
        warnings,
    };
    if (suggestionFile) payload.suggestionFile = suggestionFile;

    if (suggestionFile) {
        const draft = renderSuggestionYaml(payload, notes);
        fs.mkdirSync(path.dirname(suggestionFile), { recursive: true });
        fs.writeFileSync(suggestionFile, draft, 'utf8');
    }

    if (args.json) {
        process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
        process.exitCode = 0;
        return;
    }
    const rendered = renderText(payload, notes);
    process.stdout.write(rendered + '\n');
    process.exitCode = 0;
}

try {
    main();
} catch (error) {
    console.error(`canvas-bands-suggest: ${error && error.message ? error.message : error}`);
    process.exit(1);
}
