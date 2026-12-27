#!/usr/bin/env node
if (Number(process.versions.node.split('.')[0]) < 18) {
    console.error('canvas-metrics: needs Node >= 18 (running ' + process.versions.node + '); e.g. nvm use 20');
    process.exit(2);
}
// scripts/canvas-metrics.cjs
// Objective layout quality of one canvas level, measured on the polylines the webview draws:
//   crossings      = edge pairs that cross away from a card they share
//   labelOverlaps  = edge captions printed on top of each other
//   bandHits       = (edge, band) pairs where an edge cuts through a band it does not own
//
// Geometry comes from media/canvas/edgeGeometry.js — the renderer's own route functions —
// through media/canvas/frameMetrics.js. `scripts/canvas-geometry-check.mjs` proves the DOM
// path and the measured path are the same; these numbers describe the picture.
//
// Usage:
//   node scripts/canvas-metrics.cjs [--root <workspace>] [--level 0|1|2] [--saved] [--json]
//                                   [--pairs] [--max-crossings N] [--max-label-overlaps N]
//                                   [--max-band-hits N]
//   node scripts/canvas-metrics.cjs --help
//
// Layout modes:
//   default      deterministic auto-layout (fullLayout): THE acceptance baseline. It does not
//                read .cfiwv/local/layout.json, so every checkout/machine measures the same.
//   --saved      saved coordinates from `.cfiwv/local/layout.json` + fallback spots. This is
//                what one user sees on one machine; it is a reference, never a regression gate
//                (another checkout has different coordinates).
//
// Viewpoint: 1x zoom, no folded band (hiddenBands = []); label boxes use the renderer's own
// estimateLabelBox (11px font estimate), not a DOM text measurement.
//
// Exit codes: 0 = measured (and inside every budget), 1 = over budget or runtime failure,
//             2 = bad usage / missing workspace.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);

const HELP = `cfiwv canvas metrics — 量化一张画布"乱不乱"（交叉 / 标签重叠 / 穿带）

用法:
  node scripts/canvas-metrics.cjs [选项]

画布与布局:
  --root <dir>              要测量的工作区（读其 .cfiwv/groups.yaml；默认本仓库）
  --level 0|1|2             画布层级：0 函数 / 1 构件 / 2 模块（默认 0；也接受 --level=1）
  --saved                   用 .cfiwv/local/layout.json 的已保存坐标（+兜底位置）
                            默认用确定性自动布局 fullLayout()：这就是验收基线（acceptance baseline），
                            不读本机 .cfiwv/local/layout.json；
                            --saved 只作参考，换机器/拖过节点就会变，不参与回归。

输出:
  --json                    JSON 输出（测试/回归脚本使用）
  --pairs                   在 JSON 里附上 crossings / labelOverlaps / bandHits 的具体 pair
  --max-crossings <n>       门限：交叉数 > n 时以退出码 1 结束
  --max-label-overlaps <n>  门限：标签重叠 > n 时以退出码 1 结束
  --max-band-hits <n>       门限：穿带 > n 时以退出码 1 结束
  --help, -h                显示本帮助

指标定义:
  crossings      两条边的绘制折线"远离共享卡片"后相交/相重的边对数。
                 共享卡片的边对只计卡片外的严格内部交叉（同一端口出发的重叠/分枝 = fan-out，
                 不是交叉）；自身无公共端点的边对，交叉、T 形接入、共线重叠都算。
  labelOverlaps  两个标签矩形正面积重叠的对数（仅贴边不算）。
  bandHits       折线穿过的"无关 band"的 (edge, band) 对数：每条边每个 band 只计一次；
                 自己的源/目标 band 不计。

视角: 1x 缩放、不折叠 band（不看 .cfiwv 里的折叠状态）；标签盒按渲染器同一套字宽估算。
复杂度: 交叉是 O(E^2 * S^2) 两两比较，超过 400 条边会拒绝测量（先缩到一层/一个下钻）。

退出码: 0 通过（且在门限内）；1 超出门限或运行失败；2 参数/工作区错误
`;

function usageError(message) {
    console.error(`canvas-metrics: ${message}（--help 看用法）`);
    process.exit(2);
}

/** `--opt value` / `--opt=value` / boolean flags, with strict unknown/missing handling. */
function parseArgs(list) {
    const flags = new Set(['help', 'h', 'json', 'pairs', 'saved']);
    const values = new Set(['root', 'level', 'max-crossings', 'max-label-overlaps', 'max-band-hits', 'emit-fixture']);
    const out = {};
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
            if (name.length === 1 && flags.has(name)) {
                out[name] = true;
                continue;
            }
            usageError(`未知选项 --${name}`);
        }
        let value = eq >= 0 ? body.slice(eq + 1) : list[i + 1];
        if (eq < 0) {
            i += 1;
        }
        if (value === undefined || value === '' || (value.startsWith('--') && eq < 0)) {
            usageError(`--${name} 需要一个值`);
        }
        out[name] = value;
    }
    return out;
}

const args = parseArgs(argv);
if (args.help || args.h) {
    process.stdout.write(HELP);
    process.exit(0);
}

const root = path.resolve(args.root === undefined ? REPO : args.root);
const level = args.level === undefined ? 0 : Number(args.level);
if (![0, 1, 2].includes(level)) {
    usageError(`--level 只能是 0 / 1 / 2（收到 ${JSON.stringify(args.level)}）`);
}
for (const key of ['max-crossings', 'max-label-overlaps', 'max-band-hits']) {
    if (args[key] !== undefined && !Number.isFinite(Number(args[key]))) {
        usageError(`--${key} 需要一个数字（收到 ${JSON.stringify(args[key])}）`);
    }
}
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    usageError(`--root ${root} 不存在或不是目录`);
}
const groupsFile = path.join(root, '.cfiwv', 'groups.yaml');
if (!fs.existsSync(groupsFile)) {
    usageError(`${groupsFile} 不存在（这不是一个 CFIWV 工作区）`);
}

// The shared code is TypeScript + ESM; load it the same way the other scripts and
// `test/run.js` do so the CLI measures the exact modules the panel runs.
const esbuild = require(path.join(REPO, 'node_modules/esbuild'));
require.extensions['.ts'] = (m, f) => {
    const { code } = esbuild.transformSync(fs.readFileSync(f, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: f });
    m._compile(code, f);
};

const { loadMapDoc } = require(path.join(REPO, 'src/core/groups.ts'));
const { loadLayout } = require(path.join(REPO, 'src/core/layout.ts'));
const { buildCanvasModel } = require(path.join(REPO, 'src/core/canvasModel.ts'));
const canvas = path.join(REPO, 'media', 'canvas');
const { applyModelLayout, fullLayout } = require(path.join(canvas, 'model.js'));
const { measureFrame } = require(path.join(canvas, 'frameMetrics.js'));
const { bandHitPairs, edgeCrossingPairs, labelOverlapPairs } = require(path.join(canvas, 'layoutMetrics.js'));

const useSaved = Boolean(args.saved);

function positionsFor(model, saved) {
    const positions = new Map();
    if (saved) {
        applyModelLayout(model, positions);
        return positions;
    }
    for (const [sym, point] of fullLayout(model)) {
        positions.set(sym, point);
    }
    return positions;
}

/** Build the frame the panel draws for `level` and measure it. */
function measureLevel(levelToMeasure, saved = useSaved) {
    // Include mode: measure the merged map (main file + maps/*.yaml fragments), the
    // same document the canvas and canvas-check use.
    const loaded = loadMapDoc(root);
    const doc = loaded.doc;
    if (doc.parseError) {
        throw new Error(`.cfiwv/groups.yaml 解析失败: ${doc.parseError.detail || doc.parseError.message || doc.parseError}`);
    }
    if (loaded.errors.length > 0) {
        const first = loaded.errors[0];
        throw new Error(`include 组合有 ${loaded.errors.length} 个 error（如 ${first.code}: ${first.detail}）；先修 maps/*.yaml 再测布局`);
    }
    const layout = loadLayout(root);
    const model = buildCanvasModel({
        groups: doc.groups,
        nodes: doc.nodes,
        edges: doc.edges,
        symbols: doc.symbols,
        layout: layout.positions,
        level: levelToMeasure,
        // Custom `bands:` maps: L2 layout/band rectangles must use the authored order.
        bands: doc.bands,
    });
    const positions = positionsFor(model, saved);
    const frame = measureFrame({ model, positions });
    return { model, positions, frame };
}

const budgets = {
    crossings: args['max-crossings'] === undefined ? undefined : Number(args['max-crossings']),
    labelOverlaps: args['max-label-overlaps'] === undefined ? undefined : Number(args['max-label-overlaps']),
    bandHits: args['max-band-hits'] === undefined ? undefined : Number(args['max-band-hits']),
};

function pairsOf(measured) {
    const { frame } = measured;
    return {
        crossingPairs: edgeCrossingPairs(frame.flowEdges, frame.paths, { nodeRects: frame.nodeRects }),
        labelOverlapPairs: labelOverlapPairs(frame.labels),
        bandHitPairs: bandHitPairs(frame.paths, frame.bands, frame.ignoreBands),
    };
}

/**
 * Positions already committed in the baseline fixture, per level. The generator prefers them so
 * that regenerating on a clean clone (no .cfiwv/local/layout.json) reproduces the committed
 * reference frame byte for byte instead of silently switching to fallback coordinates. The
 * canonical source is the committed fixture itself, not the output path, so `--emit-fixture
 * /tmp/x.json` is reproducible too.
 */
function committedPositions(file) {
    const candidates = [path.join(REPO, 'test', 'fixtures', 'canvas-layout-baseline.json'), path.resolve(file)];
    for (const candidate of candidates) {
        try {
            const prior = JSON.parse(fs.readFileSync(candidate, 'utf8'));
            const byLevel = new Map();
            for (const entry of prior.levels || []) {
                const positions = new Map();
                for (const [sym, point] of Object.entries(entry.positions || {})) {
                    positions.set(sym, { x: point[0], y: point[1] });
                }
                if (positions.size > 0) {
                    byLevel.set(entry.level, positions);
                }
            }
            if (byLevel.size > 0) {
                return byLevel;
            }
        } catch {
            // try the next candidate
        }
    }
    return new Map();
}

/** Developer tool: write the committed regression fixture (see its `note`). */
function emitFixture(file) {
    const priorPositions = committedPositions(file);
    const levels = [];
    for (const levelToEmit of [0, 1, 2]) {
        const measured = measureLevel(levelToEmit, true);
        const { model } = measured;
        const prior = priorPositions.get(levelToEmit);
        const positions = prior && model.nodes.every((node) => prior.has(node.sym)) ? prior : measured.positions;
        const nodes = model.nodes.map((node) => {
            const entry = { sym: node.sym, label: node.label, kind: node.kind };
            // `level` is part of the model the webview receives; keeping it in the fixture lets
            // cluster.js derive the L2 layer partitions exactly like the real canvas.
            if (node.level != null) entry.level = node.level;
            if (node.band) entry.band = { id: node.band.id, title: node.band.title };
            if (node.layer) entry.layer = node.layer;
            return entry;
        });
        const edges = model.edges.map((edge) => {
            const entry = { id: edge.id, from: edge.from, to: edge.to, kind: edge.kind };
            if (edge.n != null) entry.n = edge.n;
            if (edge.label) entry.label = edge.label;
            return entry;
        });
        const fixtureModel = { level: levelToEmit, nodes, edges };
        const reference = measureFrame({ model: fixtureModel, positions }).summary;
        const auto = measureFrame({ model: fixtureModel, positions: positionsFor(model, false) }).summary;
        const positionMap = {};
        for (const [sym, point] of positions) {
            positionMap[sym] = [point.x, point.y];
        }
        levels.push({
            level: levelToEmit,
            nodes,
            edges,
            positions: positionMap,
            expected: { auto, reference },
        });
    }
    const note = [
        'P1 布局指标基线（v2 度量 + P1-B 布线；度量与绘制同源，见 scripts/canvas-geometry-check.mjs）。',
        'expected.auto 是验收基线：fullLayout() 确定性自动布局，不读本机 .cfiwv/local/layout.json，',
        '任何 checkout/机器得到同一组数字；B 阶段以它为比较基准。',
        'positions 是 4ab6435 上 applyModelLayout 的冻结坐标（用户当时看到的画面），expected.reference',
        '是这组坐标下的指标，只作回归参考帧，不作为 B 的验收基线。',
        '图来源：本仓库自己的 .cfiwv/groups.yaml（L0 38 函数 / 44 边，L1 12 / 18，L2 5 / 6）。',
        'L2 按 groups.yaml 的 layer 字段分成 3 条带（宿主层/功能层/支撑层，cluster.js 的 layer 分区）；',
        'webview 默认把它们画成带标题的分区面板 + 每个分区内的模块摘要卡 + 每个分区间一条聚合边（×N），',
        '首屏元素 ≤12；顶栏「展开全部边」/BandPanel「全部展开」可一键恢复旧的全展开视图。',
        'P1-B 布线：相邻带走唯一空槽（laneStep 18、按 gutter 分道，车道偏移按槽宽 clamp 且同槽不重复）；',
        '非相邻带沿 band 行间空走廊绕行（freeCorridors + routeAround；窄缝也会生成走廊），端口竖 stub',
        '按"同列不共线"分配 0/±14… 的横向 jog；形状按 交叉/共线重叠/穿带/绕行长度 加权贪心择优。',
        'reference 帧 bandHits 不为 0 的原因（P1-B 复审后已核实）：13px 窄缝修复后已有走廊，不再被迫跳外环；',
        '剩余 8 个 bandHits 全部落在唯一互相重叠的 band AABB 对 g-host ↔ g-attach 内（7 个@g-host + 1 个@g-attach），',
        '是穿过 y1887..2038 重叠区的 stub/step 段；auto 布局各带 AABB 不重叠，bandHits=0。',
        'C2 硬绕路上限：around 形状同时超过 "2.5×直线+400" 与整帧对角线才视为整图巡回（lap）；存在非 lap 形状时禁选，',
        '全部形状都是 lap 时取最小 length/direct ratio（media/canvas/model.js 的 isDetourLap / DETOUR_CAP_RATIO）。',
        'auto 帧的全部路由与指标不变（L0 90/0/0 仍是验收线）；reference 帧原本 6068px 的右缘巡回压到 5452px，',
        '该帧 crossings 69→75 —— 少绕 616px 换 6 个交叉的显式取舍，reference 只作参考帧、不作验收基线。',
        'oracle 段钉了 reference 帧上手工核对的必须计/不计 pair：改布线后必须显式更新，不允许只重算 expected 变绿。',
        '重新生成：node scripts/canvas-metrics.cjs --emit-fixture test/fixtures/canvas-layout-baseline.json',
        '（生成器优先复用本文件已提交的 positions，所以干净 clone 上重跑也得到逐字节相同的 fixture）',
    ].join('\n');
    const fixture = { schema: 'cfiwv-canvas-layout-baseline/2', note, oracle: ORACLE, levels };
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(path.resolve(file), JSON.stringify(fixture, null, 2) + '\n');
    console.log(`canvas-metrics: wrote ${path.resolve(file)}`);
}

// Independent oracle: pairs hand-checked in the frozen reference frame (see the fixture note).
// test/core/layout-metrics.test.js asserts them, so a broken router cannot turn the baseline
// green by regenerating it.
const ORACLE = {
    note: 'reference frame (L0, frozen positions): 手工核对的 pair；改布线后必须显式更新，否则测试失败',
    mustCross: [
        // Channel route (activate -> show, g-entry -> g-host) against an around route.
        [
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::show',
            'edge:method:src/canvasPanel.ts:CanvasPanel::post->function:media/canvas/bridge.js:onMessage',
        ],
        // Around route (activate -> attachFromEditor) against a same-band step route.
        [
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::attachFromEditor',
            'edge:method:src/canvasPanel.ts:CanvasPanel::onMessage->method:src/canvasPanel.ts:CanvasPanel::reload',
        ],
        // Two same-band step routes of the host band.
        [
            'edge:method:src/canvasPanel.ts:CanvasPanel::show->method:src/canvasPanel.ts:CanvasPanel::reload',
            'edge:method:src/canvasPanel.ts:CanvasPanel::onMessage->method:src/canvasPanel.ts:CanvasPanel::buildModelAt',
        ],
        // Two around routes leaving the host band in the reference frame. (The M4
        // shared-card rule is covered by the synthetic oracle tests above: after the C jog
        // card check this frozen frame no longer contains a shared-card proper crossing.)
        [
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::attachFromEditor',
            'edge:method:src/canvasPanel.ts:CanvasPanel::reload->function:src/core/groups.ts:loadMapDoc',
        ],
    ],
    mustNotCross: [
        // Fan-out from one card (activate): same port stub, they must NOT be charged.
        [
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::show',
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::attachFromEditor',
        ],
        [
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::show',
            'edge:function:src/extension.ts:activate->method:src/codeLens.ts:AttachCodeLensProvider::provideCodeLenses',
        ],
        [
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::attachFromEditor',
            'edge:function:src/extension.ts:activate->method:src/codeLens.ts:AttachCodeLensProvider::provideCodeLenses',
        ],
    ],
    mustHit: [
        // Non-adjacent routes still meet a neighbour band's AABB in this overlapping freeze.
        [
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::attachFromEditor',
            'g-host',
        ],
        [
            'edge:method:src/canvasPanel.ts:CanvasPanel::onMessage->method:src/canvasPanel.ts:CanvasPanel::buildModelAt',
            'g-attach',
        ],
    ],
    mustNotHit: [
        // An edge is never charged for its own endpoint bands.
        [
            'edge:function:src/extension.ts:activate->method:src/canvasPanel.ts:CanvasPanel::show',
            'g-entry',
        ],
        [
            'edge:method:src/canvasPanel.ts:CanvasPanel::onMessage->method:src/canvasPanel.ts:CanvasPanel::buildModelAt',
            'g-host',
        ],
    ],
};
function main() {
    if (args['emit-fixture']) {
        try {
            emitFixture(args['emit-fixture']);
        } catch (error) {
            console.error(`canvas-metrics: ${error && error.message ? error.message : error}`);
            process.exit(1);
        }
        process.exit(0);
    }
    let measured;
    try {
        measured = measureLevel(level);
    } catch (error) {
        console.error(`canvas-metrics: ${error && error.message ? error.message : error}`);
        process.exit(1);
    }
    const { model, frame } = measured;
    const { summary, labels, bands } = frame;
    const meta = {
        root,
        level: `L${level}`,
        layout: useSaved ? 'saved' : 'auto',
        nodes: model.nodes.length,
        edges: model.edges.length,
        bands: bands.length,
        labels: labels.length,
        crossings: summary.crossings,
        labelOverlaps: summary.labelOverlaps,
        bandHits: summary.bandHits,
    };
    if (args.json) {
        const payload = { ...meta };
        if (args.pairs) {
            Object.assign(payload, pairsOf(measured));
        }
        process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    } else {
        const layoutText = useSaved
            ? 'saved (.cfiwv/local/layout.json + fallback) — reference only, not a regression baseline'
            : 'auto (fullLayout, deterministic) — acceptance baseline';
        const lines = [
            `cfiwv canvas metrics — ${root}`,
            `level ${meta.level} · layout ${layoutText} · nodes ${meta.nodes} · edges ${meta.edges} · bands ${meta.bands} · labels ${meta.labels}`,
            `crossings ${summary.crossings}   label overlaps ${summary.labelOverlaps}   band hits ${summary.bandHits}`,
        ];
        if (args.pairs) {
            const pairs = pairsOf(measured);
            lines.push(`crossing pairs: ${pairs.crossingPairs.map((pair) => pair.join(' × ')).join(' | ') || '(none)'}`);
            lines.push(`band (edge, band) pairs: ${pairs.bandHitPairs.map((pair) => pair.join(' @ ')).join(' | ') || '(none)'}`);
            lines.push(`label overlap pairs: ${pairs.labelOverlapPairs.map((pair) => pair.join(' × ')).join(' | ') || '(none)'}`);
        }
        process.stdout.write(lines.join('\n') + '\n');
    }
    const overBudget = [];
    for (const [key, value] of Object.entries(budgets)) {
        if (value !== undefined && summary[key] > value) {
            overBudget.push(`${key} ${summary[key]} > ${value}`);
        }
    }
    if (overBudget.length > 0) {
        console.error(`canvas-metrics: over budget: ${overBudget.join(', ')}`);
        process.exit(1);
    }
    process.exit(0);
}

main();
