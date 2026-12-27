# review：codetrail-cfiwv 架构图（S4 独立审核）

> **后续说明（2026-12-19，lead 追加，不属于第三轮审核结论）**：建图之后按 `docs/32-tooling-fixes.md` 做了工具修复（`groups.yaml` sha256 变为 `b2f44c4a…`，`--verify-lines` 精确化、单 checker、`map facts`/`map overview`/`doctor` 预检等）。图结构/节点/边未变，仅行号/计数/文档同步；本文件第三轮 verdict 只覆盖 2026-12-18 建图快照（sha256 `3e800c17…`、当时 12 warn / 13 layout keys）。修复后未再做独立复审，自查记录见 `docs/32`。

- 审核者：architecture-reviewer（独立子 agent；不参与制图）
- 审核时间：2026-12-18 23:17–23:30 CST
- 审核快照：
  - `.cfiwv/groups.yaml` sha256 `dc266d89a220913fe98a3778c2386ecdc78a2a8cc168d71f53d7099d59ea48e6`（mtime 23:05，审核期间未变）
  - `.cfiwv/aliases.yaml` mtime 23:05
  - `.cfiwv/investigation.md` mtime 23:24（审核过程中 23:16→23:24 有更新；本 review 按 23:24 版 facts 段核对）
  - `.cfiwv/local/`：23:28:45 仍存在 `layout.json`（10 个坐标键）与 `ai-selection.json`（详见 must-fix #2）
- 范围：`groups.yaml`、`aliases.yaml`、`investigation.md` 的 `<!-- facts:start -->`–`<!-- facts:end -->`（19–102 行）+ 代码现场取证；未读作者交付结论段（S0/回改/运行记录仅作范围与快照上下文），未采用作者回执作判据，未修改任何图数据或源码。

## verdict

**当前 verdict（第三轮复核，2026-12-18 23:45 CST）：pass** — 首轮 4 条 must-fix（MF1–MF4）与第二轮 2 条 must-fix（MF-R1/MF-R2）已全部关闭；本轮未发现新的 must-fix。图数据、facts、回执与工作树一致（`groups.yaml` sha256 `3e800c17…`），可进 S5/S6 交付；已知 warn（`ALIAS-HINT×11`、`DRIFT-UNSTAMPED`）已在正文与 unknowns 解释。详见文末「复核（第三轮）」。

> **第二轮 verdict（2026-12-18 23:40）：fail** — 首轮 4 条已关闭，仍剩 MF-R1/MF-R2 两条文案/引用级 must-fix；均已在第三轮关闭。
>
> **首轮 verdict（2026-12-18 23:30）：fail** — 4 条 must-fix（MF1–MF4）；均已关闭。下文 MF1–MF4 表格及「复核（第二轮）」为历史记录。

## 我跑的命令（自己跑，非作者回执）

工作目录 `<repo>`，`node v24.18.0`。

| 命令 | exit | 末行 / 关键输出 |
|---|---:|---|
| `sha256sum .cfiwv/groups.yaml` | 0 | `dc266d89a220913fe98a3778c2386ecdc78a2a8cc168d71f53d7099d59ea48e6` |
| `node out/cli/cfiwv.js map doctor --root .` | 0 | 末行 `ok: 跨文件引用一致`；首行 `23 groups, 59 edges, 10 layout keys, 0 visible refs, 0 scene refs`；`status: design 0 · impl 0 · verified 0 · 未标注 23` |
| `node out/cli/cfiwv.js map schema --root .` | 0 | 末行 `ok: .cfiwv/*.yaml 都符合 schema` |
| `node out/cli/cfiwv.js map check --root . --code .` | 0 | 末行 `canvas map OK`；`ok nodes 59 · groups 23 · edges 59`；`ok levels L0 59 · L1 16 · L2 7 · depth 2`；`ok framework bands host:2 · feature:4 · support:1`；`ok size 中（medium，218 源文件）`；12 warning = `ALIAS-HINT`×11 + `DRIFT-UNSTAMPED`×1 |
| `node out/cli/cfiwv.js map check --root . --code . --verify-lines` | 0 | 末行 `canvas map OK`；`ok verify-lines 59/59 通过（0 行号偏，0 找不到，0 文件缺）`；其余同上 |
| `node scripts/canvas-line-check.cjs --root . --code .` | 0 | `canvas-line-check: checked 59 file:line · 0 mismatch`；`all file:line mention their symbol (heuristic — still sample-check by hand)` |
| `node scripts/canvas-metrics.cjs --root . --level 2` | 0 | `nodes 7 · edges 10 · bands 3`；`crossings 1   label overlaps 0   band hits 0` |
| `node scripts/canvas-metrics.cjs --root . --level 1` | 0 | `nodes 16 · edges 24 · bands 7`；`crossings 12   label overlaps 0   band hits 0` |
| `node out/cli/cfiwv.js map --layer W --format mermaid` | 0 | 10 条聚合边，jump 计数 `7,4,3,3,3,2,1,1,1,1`，合计 **26**（用于核 facts 计数，见 MF1） |
| `node out/cli/cfiwv.js map --layer I --format mermaid` | 0 | 16 节点截断为 15；与 L1 metrics（16 节点 / 24 聚合边）方向一致 |

说明：`--verify-lines` 只作自动筛（±10 容差），不是内容判据；我另外逐个打开 59 个声明行与所有边调用点核对（`read`/`grep`），见下。作者回执（`canvas-receipt-*.txt` 等）只在我独立跑完后做过对照，结果一致。

## 硬约束 / 结构 / 归属总览（全部核对）

| 项 | 实测 | 结论 |
|---|---|---|
| schema / profile | `cfiwv-groups/1`；`profile: plugin`；无自定义 `bands:` | 通过。`package.json:25` `main=./out/extension.js`，6 个 `onLanguage` 激活事件支持 plugin |
| 数量 | L2 7 · L1 16 · L0/nodes 59 · symbols 59 · edges 59 | 通过；中档预算 4–8 / 8–16 / 25–60 / 25–60 全部在区间 |
| bands | host 2（mod-host、mod-lang）· feature 4（mod-facts、mod-canvas、mod-design、mod-render）· support 1（mod-cli） | 三带均非空；无 `BAND-*` / `EMPTY-BAND` |
| L1 → L2 | 16/16 各属恰好一个 L2；L2 members 全是 `group:<L1>` | 通过 |
| L0 → L1（owner） | 59/59 恰好一个 L1；orphan 0；duplicate 0；无节点不在 symbols；无孤立节点 | 通过（checker 无 `OWNER-*`；独立脚本复核） |
| 构件规模 | L1 成员数：3,5,3,2,2,5,5,4,5,4,2,3,4,4,3,5（2–5） | 通过（中档 2–7） |
| label | 最长 9 字（`校验手写 YAML`）；checker 宽度 `7.0em / 14em` | 通过（≤12 字） |
| summary | 49 字：`把 C/C++ 与 TS/JS 源码接成可提交、可校验、可播放、可交给 AI 协作的分层架构画布。` | 通过（≤80 字；≤200 硬阈值） |
| description / note | 16 L1 + 7 L2 均有 description；59 符号均有 note | 通过；2 处 note 文案问题见 MF4，其余“职责 + 失败/边界”成立 |
| 坐标/颜色/聚合条数 | groups.yaml 无坐标、无 `n`/颜色；`local/` 坐标是画布本机状态 | 通过 |
| aliases | 11 个别名全部在 groups.yaml 使用（raw `$` 引用各 5–6 次）；schema 无 `ALIAS-UNUSED`/`ALIAS-UNKNOWN` | 通过 |
| 边端点 / 重复 / 自环 | 59 条端点均在 nodes；无自环、无重复 | 通过 |
| 范围 | 节点全部位于 `src/`、`cli/`、`media/canvas/`；无 `test/scripts/tools/docs` 节点 | 通过 |
| doctor status | `未标注 23`（23 个 L1/L2 组无 `status`） | 信息性，非 error/warn；证据态不要求 `status`，接受 |

### L2 归属与 band

| L2 | band | 下属 L1 | L0 数 | 判定 |
|---|---|---|---:|---|
| `mod-host` VS Code 扩展宿主 | host | g-host-entry、g-host-panel | 8 | 合理（extension.ts/codeLens/mapDiagnostics/canvasPanel，均依赖 vscode） |
| `mod-lang` 语言适配 | host | g-lang-registry、g-lang-resolve | 5 | 合理：`src/lang/registry.ts:9`、`typescript.ts:17`、`cppTarget.ts:14` 均 `import vscode`；除 host 外无调用方；放 feature 反而掩盖依赖 |
| `mod-facts` 静态事实与投影 | feature | g-facts-source、g-facts-graph | 7 | 合理（parser/graph/IR/project/staticGraph，纯 Node） |
| `mod-canvas` 画布真源与模型 | feature | g-map-core、g-scene-views | 9 | 合理（groups/canvasModel/lift/groupProjection/scenes/views/explain，纯 Node） |
| `mod-design` 架构设计与校验 | feature | g-design-build、g-design-verify、g-design-evolve | 11 | 合理（门禁/设计/演进，纯 Node） |
| `mod-render` 画布前端（webview） | feature | g-render-flow、g-render-panels | 7 | 合理（media/canvas，无 vscode 依赖、不读盘） |
| `mod-cli` 无头 CLI 与 Agent 协作 | support | g-cli-query、g-cli-authoring、g-agent | 12 | 合理：`cli/cfiwv.ts` 与 `src/mcp/*`、`src/core/skills.ts` 不 import vscode；作为组合根调用 feature 的 support→feature 反向边属真实装配关系 |

- `mod-lang` 归 host：prompt 特意问“是否 feature 更合理”。结论：**不改**。它绑定 VS Code API/DocumentSymbolProvider，且只被 host 使用；feature 里只有纯 Node 的 core/render。若把它挪 feature，会破坏 band 的“谁依赖宿主”语义，不是改善。
- `mod-cli` 归 support：符合 `01` 的 plugin 映射（support=CLI/工具链）；它同时是装配根，`cli→design/facts/canvas` 的反向边是本仓真实结构。当前 checker 未实现/未输出 `W-REVERSE-EDGE`/`W-SKIP-LEVEL`（全仓 grep 无这两个规则码），因此没有额外 W-* 可解释；事实表也没有把它们当通过条件。

## 抽样 1：file:line（每 L2 2 个；实际 59/59 全部逐行看过）

| L2 | 符号 | file:line | 我看到的声明行 | 结论 |
|---|---|---|---|---|
| mod-host | `CanvasPanel::reload` | `src/canvasPanel.ts:374` | `reload(): void {`（类方法声明；上一行注释 Re-read…） | 真 |
| mod-host | `registerMapDiagnostics` | `src/mapDiagnostics.ts:15` | `export function registerMapDiagnostics(context: vscode.ExtensionContext): void {` | 真 |
| mod-lang | `forDocument` | `src/lang/registry.ts:56` | `export function forDocument(document: { languageId?: string; fileName: string }): LanguageSupport \| undefined {` | 真 |
| mod-lang | `typescript.resolveAt` | `src/lang/typescript.ts:97` | `async resolveAt(`（`typescriptSupport` 对象方法，line 97） | 真 |
| mod-facts | `buildFacts` | `src/core/facts.ts:42` | `export async function buildFacts<Parsed extends ParsedSource>(` | 真 |
| mod-facts | `projectIR` | `src/core/project.ts:788` | `export function projectIR(ir: IrDoc, req: ProjectRequest): Projection {` | 真 |
| mod-canvas | `loadMapDoc` | `src/core/groups.ts:1108` | `export function loadMapDoc(root: string): MapDocResult {` | 真 |
| mod-canvas | `validateScenes2` | `src/core/scenes2.ts:188` | `export function validateScenes2(` | 真 |
| mod-design | `runCanvasCheck` | `src/core/canvasCheck.ts:185` | `export async function runCanvasCheck(argv: string[]): Promise<number> {` | 真 |
| mod-design | `planScaffold` | `src/core/codeMap.ts:346` | `export function planScaffold(root: string, report: CodeMapReport, options: … = {}): ScaffoldPlan {` | 真 |
| mod-render | `buildFlowEdges` | `media/canvas/model.js:454` | `export function buildFlowEdges(model, posMap, hiddenBands, options = {}) {` | 真 |
| mod-render | `ViewDock` | `media/canvas/viewDock.jsx:28` | `export default function ViewDock({` | 真 |
| mod-cli | `cmdMap` | `cli/cfiwv.ts:2081` | `async function cmdMap(root: string, args: ParsedArgs): Promise<number> {` | 真 |
| mod-cli | `cmdContext` | `cli/cfiwv.ts:3484` | `async function cmdContext(args: ParsedArgs): Promise<number> {` | 真 |

其余 45 个也全部打开核对（含 `method:` 的 show:218、post:870、onMessage:900、attachFromEditor:262、provideCodeLenses:37；`cppTarget.resolveFunctionAt:282`；`App:150`；`ViewSvg:81`；`main:3553` 等），均为对应声明起始行，无同名重载/相邻函数错位。`--verify-lines` 59/59 与 `canvas-line-check` 59/59 与我的逐行判断三者一致；不把 ±10 容差当内容证明。

## 抽样 2：边（26 条跨模块 + 33 条模块内，59/59 全部核对）

### 2.1 跨模块 26 条（全部）

| 模块对 | L0 边 | 代码依据（我读到的调用/注册/数据流） | 判定 |
|---|---|---|---|
| host→lang | `provideCodeLenses → forDocument` | `src/codeLens.ts:41` 直接调用 | 真（caller→callee） |
| host→lang | `attachFromEditor → resolveFunctionAt` | `canvasPanel.ts:272`→`298-324`→`650-673`（`support.resolveAt`）→`src/lang/cpp.ts:16-17`→`cppTarget.ts:282` | 真（经私有 helper+adapter；label 已写“经 resolveAt”） |
| host→lang | `attachFromEditor → typescript.resolveAt` | `canvasPanel.ts:660,665`；`lang/typescript.ts:97` | 真（同上） |
| host→canvas | `reload → loadMapDoc` | `canvasPanel.ts:383` 直接调用 | 真 |
| host→canvas | `post → buildCanvasModel` | `canvasPanel.ts:874`→`model()` `690`→`buildModelAt` `708` | 真（经私有 `model()`，label 已写“经 model”） |
| host→canvas | `onMessage → saveGroups` | `canvasPanel.ts:993`（createGroup）、`:1024`（deleteGroup）、`:1066`（updateGroup） | 真 |
| host→canvas | `onMessage → explain` | `canvasPanel.ts:1086`（explain case） | 真 |
| host→render | `post → bridge.onMessage` | host `canvasPanel.ts:881` `postMessage({type:'canvas',model})`；webview `bridge.js:51-70` 订阅、`app.jsx:296` 注册 | 真（producer→consumer 消息；方向合理） |
| host→design | `registerMapDiagnostics → validateMapFiles` | `src/mapDiagnostics.ts:29` 直接调用（import 于 :12） | 真 |
| host→cli | `onMessage → writeSelection` | `canvasPanel.ts:1167-1177`→`scheduleSelectionWrite` `536-544`→`flushSelectionWrite` `564`→`src/mcp/selection.ts:273` | 真（防抖+私有 helper；label 写“选区落盘”） |
| canvas→render | `projectView → ViewSvg` | `canvasPanel.ts:1543` 产出 spec→`1155-1157` post `viewText`→`app.jsx:334-341,2091`→`viewDock.jsx:288-290`→`ViewSvg` | 真（producer→consumer；跨 webview 消息） |
| design→canvas | `runCanvasCheck → buildCanvasModel` | `src/core/canvasCheck.ts:671`（逐层建 model） | 真 |
| design→canvas | `runCanvasCheck → validateScenes2` | `canvasCheck.ts:1067-1070`（v2 场景分支；当前无 scenes，调用点真实） | 真 |
| design→canvas | `doctorMap → loadMapDoc` | `src/core/mapDoctor.ts:159` 直接调用 | 真 |
| cli→design | `cmdMap → doctorMap` | `cli/cfiwv.ts:2086-2087`→`cmdMapDoctor:597-598` | 真（label 已写“经 cmdMapDoctor”） |
| cli→design | `cmdMap → relocateSymbol` | `cli:2104-2105`→`cmdMapRelocate:854-861` | 真（label 已写“经 cmdMapRelocate”） |
| cli→design | `cmdMap → applyAliasesToMap` | `cli:2092-2093`→`cmdMapAlias:1665-1670`→`cmdMapAliasApply:1714-1716` | 真（实际多一跳 cmdMapAlias，label 只写“经 cmdMapAliasApply”） |
| cli→design | `cmdMapCheck → runCanvasCheck` | `cli:1942-1959` 直接调用 | 真 |
| cli→design | `cmdMapScaffold → planMapScaffold` | `cli:1860-1864` 直接调用 | 真 |
| cli→design | `cmdCodeMap → validateCodeMap` | `cli:3001-3003`→`codeMapContext:2963-2990` | 真（label 已写“经 codeMapContext”） |
| cli→design | `cmdArch → buildArchDoc` | `cli:3045-3061` 直接调用 | 真 |
| cli→facts | `cmdMap → buildFacts` | `cli:2177`→`loadFacts:465-514`→`facts.ts:497` | 真（label 已写“loadFacts 取 IR”） |
| cli→facts | `cmdMapScaffold → buildFacts` | `cli:1863`→`loadFacts:497` | 真 |
| cli→facts | `cmdExplain → loadStaticGraph` | `cli:3262`（verify --static）、`:3322`（explain --static） | 真 |
| cli→canvas | `cmdMap → projectGroupsForRoot` | `cli:2175`（W/I 分支） | 真 |
| cli→canvas | `cmdExplain → explain` | `cli:3340` 直接调用 | 真 |

**跨模块实测：10 对 / 26 条**（host→lang 3、host→canvas 4、host→render 1、host→design 1、host→cli 1、canvas→render 1、design→canvas 3、cli→design 7、cli→facts 3、cli→canvas 2）。没有发现假边、反向边或凭空边；`W --format mermaid` 的 10 条聚合边及其 jump 计数（7/4/3/3/3/2/1/1/1/1）与上表逐对吻合。

### 2.2 模块内边抽样（每 L2 2 条；实测 33 条全部核对）

实测拆分：**同 L1 22 条 + 同 L2 跨 L1 11 条 = 模块内 33 条**（非 facts 写的 31）。33 条逐条核对均真实，均为直接调用、回调注册或 producer→consumer 数据流。

| L2 | 抽到的边 | 代码依据 | 判定 |
|---|---|---|---|
| mod-host | `activate → show`（命令注册） | `src/extension.ts:94` registerCommand 回调（另 `:105` preserveFocus 调用） | 真（注册/回调，03 允许） |
| mod-host | `show → reload` | `canvasPanel.ts:226,258` | 真 |
| mod-lang | `forDocument → detectByFile` | `src/lang/registry.ts:57` | 真 |
| mod-lang | `typescript.resolveAt → symbolId` | `src/lang/typescript.ts:140` | 真 |
| mod-facts | `buildFacts → scanFiles` | `src/core/facts.ts:65` | 真 |
| mod-facts | `parseSource → buildGraph` | `builder.ts:97`（cache miss 时直接 parse）；`facts.ts:127,137`（parse→buildGraph 流水） | 真（producer→consumer） |
| mod-canvas | `buildCanvasModel → buildLiftIndex` | `canvasPanel.ts:708` 建 model →`:733` `buildLiftIndex(sceneModel)` | 真（producer→consumer，非直接调用） |
| mod-canvas | `validateViews → projectView` | `canvasPanel.ts:807`/`:1507` 校验→`this.views`→`:1543` projectView | 真（producer→consumer；facts 只引 1543，未引校验行） |
| mod-design | `validateCodeMap → planScaffold` | `cli:3003`→`2990` 校验报告→`:3007` planScaffold(report) | 真（producer→consumer） |
| mod-design | `runCanvasCheck → designIssues` | `canvasCheck.ts:1051-1052`（仅 design 模式分支） | 真（条件调用） |
| mod-render | `App → buildFlowNodes` | `media/canvas/app.jsx:396` | 真 |
| mod-render | `buildFlowEdges → routeCrossBand` | `media/canvas/model.js:1095` | 真 |
| mod-cli | `main → cmdMap` | `cli/cfiwv.ts:3570` | 真 |
| mod-cli | `cmdMap → cmdMapCheck` | `cli/cfiwv.ts:2143-2144` | 真 |

其余模块内边也已核对：`activate→attachFromEditor`（extension.ts:113）、`activate→provideCodeLenses`（:93 注册 lens）、`activate→registerMapDiagnostics`（:85）、`show→reload→post`（:226/:258、:437）、`forDocument→detectByFile`、`buildFacts→parseSource`（通过 `src/parser/support.ts:77`）、`buildGraph→buildIR`（builder 产出→facts.ts:137,157）、`buildIR→projectIR`（cli:2178，producer→consumer）、`validateCodeMap→planScaffold→applyScaffold`（cli:3007-3009）、`App→buildFlowEdges/ViewDock`（app.jsx:397/2091）、`ViewDock→ViewSvg`（viewDock.jsx:290）、`cmdMap→cmdMapScaffold`（:2096）、`cmdMapScaffold→planMapScaffold`、`cmdMapCheck→runCanvasCheck`、`cmdCodeMap→validateCodeMap`、`cmdArch→buildArchDoc`、`cmdExplain→explain/loadStaticGraph`、`cmdSkill→installSkills`（:3414）、`cmdContext→buildNodeContext`（:3540）等。
**注意**：其中多条是 producer→consumer / 派发骨架（`buildCanvasModel→buildLiftIndex`、`validateViews→projectView`、`buildIR→projectIR`、`validateCodeMap→planScaffold→applyScaffold`、`parseSource→buildGraph`、`viewProject→ViewSvg`、`post→bridge.onMessage`），不是直接函数调用；03 允许这种“架构/数据流边”，方向与 label 均说得通，接受。但 `cmdMap→applyAliasesToMap` 实际路径还多一跳 `cmdMapAlias`（label 未提），见 warn。

## 归属 / band / owner 唯一性

- **owner 唯一性**：59 个节点各自恰好出现在 1 个 L1 的 `members`；无 `OWNER-MISSING`/`OWNER-DUPLICATE`；无重复/孤立节点；每个 L2 的成员全部是 `group:<L1>`；16 个 L1 各自只在一个 L2 中；L1 规模 2–5，无单成员构件。
- **L2 归属**：7 个 L2 均有且仅有一个 `layer`，均在缺省三带内；`mod-lang`→host、`mod-cli`→support 有代码依据（见上表）；`mod-render` 放 feature 有依据（webview 运行于浏览器侧、不依赖 vscode；其 `media/canvas` 只 import 纯 core helper，不读盘）。
- **band/profile 一致性**：`profile: plugin` 与 `package.json` 扩展形态一致；三带 host 2 / feature 4 / support 1 全非空；无自定义 bands、无 `LAYER-*`/`BAND-*`；未见为凑带造模块。`doctor` 的 `未标注 23` 只是 status 字段信息，不构成 error/warn。

## 覆盖缺口 / 命名 / unknowns / 过度声称

### 覆盖与归属判断（重点问题逐条）

- **`src/mcp` 是否应独立成 L2**：不应。`src/mcp/` 仅 3 个纯 Node 文件（`edgeContext.ts` 3.4KB、`selection.ts` 14KB、`nodeContext.ts` 31KB），无 MCP server/protocol 实现：`cli/cfiwv.ts` 无 `mcp`/`jsonrpc`/`serve` 分支，仅 import 这三个模块供 `context` 与选区读写；`README.md:164,315` 的 `cfiwv mcp serve` 是过期文档，不是运行时。按 `g-agent`“Agent 上下文与技能分发”归 `mod-cli` 合理；facts:98 的说明属实。`writeSelection` 由 host 调用，故有 host→cli 边，也合理。
- **`src/core/staticGraph` 归属**：归 `mod-facts/g-facts-graph` 合理（离线调用证据的读取/校验，供 `explain --static` 使用）。但注意 `staticGraph.ts:8` 有 `import type { CanvasModel } from './canvasModel'`，`normalizeStaticEvidence`（`:58-61`）消费 `CanvasModel`；因此“mod-facts 与 mod-canvas 没有直接依赖”应精确为“**无运行时直接边/调用**；staticGraph 仅 type-only 引用 CanvasModel，归一化由宿主/CLI 调用”。图中无 facts→canvas 边属实，不要求补边。
- **`src/core/groupProjection` 归属**：归 `mod-canvas/g-map-core` 合理（读取 groups 真源投影 W/I，与 `projectIR` 的 F/C 对偶；由 CLI 调用故有 cli→canvas 边）。
- **`mod-facts` 与 `mod-canvas` 无直接边**：真实（无运行时 import；facts 只写 `.cfiwv/graph.json` 缓存，不写 groups）。facts:88/99 结论方向正确，按上一条补充 type-only 措辞即可。
- **整块遗漏**：未发现整块产品运行时 L2/L1 缺失（host/lang/facts/canvas/design/render/CLI+agent 均有落点）。**但**：`cmdMap` 实际分派 map 的 CRUD/rename/import/evidence 等写命令（`cli/cfiwv.ts:2086-2163`：scaffold:2096、rename:2101、relocate:2105、levels:2107、export:2110、import:2113、doc:2116、summary:2119、profile:2122、symbol:2125、node:2128、group:2131、edge:2134、band:2137、include:2140、evidence:2098；alias apply 经 :2093），而 `g-cli-query` 标题/描述与 `cmdMap` label/note 只讲“只读/投影”，会低估 CLI 的写入面。见 MF3。
- **代表性省略的真实边**（不是假边；03 允许边是骨架，不要求全量调用图）：`activate→detectByFile`（`extension.ts:60`，状态栏支持判断）、`onMessage→loadStaticGraph`（`canvasPanel.ts:1080`，宿主 explain 的静态证据，与 `cmdExplain→loadStaticGraph` 对称）、`canvasPanel→buildNodeContext`（`:585`，addSelectedNodeToDsh）、`cmdArch→cmdCodeMap`（`:3047`）、`cmdArch→validateCodeMap`（`:3054` 经 codeMapContext）、`reload→loadView/loadLayout`、`cmdMap` 的 10+ 个 map 子命令等。可接受；若想补全“静态证据”故事，建议至少补 host→facts（`onMessage→loadStaticGraph`），随后按新总数重算 MF1 的计数。

### 命名

- 模块名均为运行时角色（扩展宿主/语言适配/静态事实与投影/画布真源与模型/架构设计与校验/画布前端/无头 CLI 与 Agent 协作）；L1 基本是能力短语（命令与诊断注册、画布面板托管与接入、真源读写与分层模型等）；无 `lib`/`util`/`misc`；无照抄目录名当模块标题。
- 唯一明显不准：`g-cli-query` 的“**只读**命令”与 `cmdMap` 的“**投影**子命令”（MF3）。
- 其余轻微：`mod-render` 描述“只吃消息模型”是简化——`media/canvas/app.jsx:42,45,56` 与 `viewRender.jsx:10`、`scenePanel.jsx:11` 直接 import 纯 core helper（`sceneOverview`/`liftBeat`/`playback`/`callDepths`）；数据仍全部来自消息模型、不读盘不解析源码，故可接受，建议措辞改“数据只来自消息模型；复用纯投影 helper”。

### unknowns 是否被当结论 / 过度声称

- 逐条看了 facts:90-101：
  - 视觉/截图、`canvas-smoke`/交互冒烟、场景播放：明确“未验证”；`summary` 的“可播放”是产品能力表述（代码有 scenes2/ViewDock/scenePanel），当前图 0 scenes，未声称本次已验证播放，可接受。
  - `docs/30-architecture-workbench/CodeTrail.html` 与两个 prompt 原型：只作为原型披露（facts:97），未进入 L2/L1/L0；`groups.yaml` 无 docs/test/scripts/tools 节点。`docs/img/cfiwv-architecture.*` 是本次 Graphviz 阅读视图（mtime 23:17，untracked），facts:92 明确“不是 CFIWLV 画布渲染”，不冒充视觉验收。
  - `ALIAS-HINT`：见可接受 warn；解释与源码一致。
  - `DRIFT-UNSTAMPED`：未盖章；见可接受 warn。
  - `src/mcp` 命名、`docs/arch` 等：未发现把原型/旧文档写成已接入运行时。
  - 但 facts:101 的本地状态陈述与当前文件系统/`map doctor` 冲突（MF2）；facts:63/78 的计数与实测冲突（MF1）。
- `docs/arch/modules/` 目前仍是旧的 5 模块产物（mod-core/mod-host/mod-lang/mod-render/mod-tooling），与新图 7 模块不一致；它属于生成物/范围外，未当输入依据。建议交付后重跑 `cfiwv arch doc` 刷新，不属于本次图数据 must-fix。

## must-fix

| # | 问题 | 证据（file:line / 实测） | 回哪一步 |
|---|---|---|---|
| **MF1** | facts 边计数与拆分错误，且“模块内”清单混入跨模块边 | `investigation.md:63` 写“跨模块 10 对 / **28** 条”，但同表 10 行之和是 **26**；`investigation.md:78` 写“模块内 **31** 条”，实测 **33**（22 同 L1 + 11 同 L2 跨 L1）。我的独立统计：59 = 26 跨模块 + 22 同 L1 + 11 同 L2 跨 L1；`map --layer W --format mermaid` 的 10 条聚合边 jump 数 `7+4+3+3+3+2+1+1+1+1=26`。另 `:80-86` 的“模块内”bullet 里 host 列了 host→lang/host→canvas(2)/host→cli、cli 列了 cli→design/facts/canvas（都是跨模块，已在上表；同时漏列 host→render、host→design、host→canvas 的 reload→loadMapDoc/post→buildCanvasModel）。修法：`28→26`、`31→33`（并注明 22+11），把 bullet 改为纯模块内或改标题为“按模块的边摘要（含跨模块对照）”；若补边（如 host→facts）则按新数重算。 | **S1**（事实表计数/分类） |
| **MF2** | facts 收尾陈述与实际工作树不符：`local/` 未清理，`map doctor` 不是 0 引用 | `investigation.md:101` 称“收尾已清理…`map doctor` 0 组引用”；但 23:28:45 实测 `.cfiwv/local/layout.json`（439B，10 个坐标键：7 个 L2 + g-agent + buildFacts + scanFiles）、`.cfiwv/local/ai-selection.json`（252B，sym=`function:src/core/codeMap.ts:validateCodeMap`）仍在；`~/.cfiwv/ai-selection.json` 也在；`map doctor --root .` 首行 `10 layout keys, 0 visible refs, 0 scene refs`（非 0）。且 `:92-93` 说未打开画布/未跑冒烟，`:101` 又说“验证/测试过程中生成”，请写明是哪条命令/测试生成（若是 `canvas-smoke`/交互测试则与 :93 冲突）。修法：交付前删除 `.cfiwv/local/`（及 `~/.cfiwv/ai-selection.json`）后重跑 `map doctor` 确认 `0 layout keys`；或把 :101 改成真实数字（10 layout keys、无 view.json、不影响图数据）。注意 `local/` 被 `.gitignore:**/.cfiwv/local/` 忽略，不随提交，但 facts 陈述必须与当前树一致。 | **S1 / S4**（事实/未验证项；收尾由 S5 复核） |
| **MF3** | `g-cli-query`“只读命令”与 `cmdMap`“投影子命令”以偏概全：`cmdMap` 是 map 全量分派器（含写命令） | `groups.yaml:473-481`（title `CLI 入口与只读命令`、description“只读/投影命令”）；`groups.yaml:245-249`（`cmdMap` label `投影子命令`、note 仅 W/I/F/C 投影）；`investigation.md:30,57` 同样只写“只读投影”。代码：`cli/cfiwv.ts:2081` 的 `cmdMap` 在 `:2086-2163` 分派 doctor/schema/alias/scaffold/evidence/rename/relocate/levels/export/import/doc/summary/profile/symbol/node/group/edge/band/include/check/drift/size-probe/diff/model-dump/bands-suggest/vocab-probe，其中含 `--write` 写路径（scaffold:2096、rename:2101、relocate:2105、import:2113、group/edge/symbol/node/band/include CRUD、alias add/set/rm/apply:2093→1669-1670）；`cli/cfiwv.ts:3004-3009` 的 scaffold 写盘由 `cmdMapScaffold` 承担，但 `rename/relocate/group/edge/import/…` 都在 `cmdMap` 分派链上。修法（S3 文案，无需重切 L1）：`g-cli-query` 改“CLI 入口与 map 分派/查询”（或把写命令单列 L1）；`cmdMap` label 改“map 命令分派”、note 补“写命令默认 dry-run/经 core mapEditor 写盘”；同步 facts:30/57。若认为应把 map 写命令升为独立 L1，则回 S2 并重算 L1/边。 | **S3**（命名/描述；若改 L1 划分则 S2） |
| **MF4** | 2 处 note 与代码/硬约束（职责+失败/边界）不符（低风险，文案级） | ① `groups.yaml:88` `buildGraph` note：“不确定的调用标 needs-review”。代码：`src/graph/builder.ts:119-120` 标的是 `e.uncertain = true`；`needs-review` 是 `src/core/ir.ts:203-204` 才映射出的 `confidence: 'needs-review'`。建议改为“不确定的调用标 `uncertain`（IR 阶段记为 `needs-review`）”，或把后半句挪到 `buildIR` note（`:93`）。② `groups.yaml:273` `cmdArch` note 只有“生成/检查 docs/arch；arch scaffold 转交 codemap 命令”，缺失败/边界；代码 `cmdArch → buildArchDoc`（`:3061`）→`writeArchDoc`（`:3068`）在 `--check` 漂移/缺失时 exit 1（`:3069-3081`），写失败/手写模板不覆盖由 `writeArchDoc` 决定。建议补“漂移/缺失返回非 0；手写模板不覆盖”。其余 note 的“只规划不写盘/不读磁盘/冲突不覆盖/不复制节点”等已构成边界，`cmdMapCheck` 的“结果原样返回”含退出码透传，可接受。 | **S3**（符号 note 文案） |

> 修复范围提醒：MF1/MF2 只改 `investigation.md`；MF3/MF4 改 `groups.yaml` 的 title/label/note 与 `investigation.md:30,57`。若改 `groups.yaml`，`sha256` 会变，必须重跑 `map check`（含 `--verify-lines`）、`canvas-line-check`、`map doctor`、`map schema`；若只改 investigation，则图回执可沿用（sha256 仍为 `dc266d89…`）。

## 可接受的 warn / deviation（逐条）

- **`ALIAS-HINT` ×11（warn）**：不是数据缺陷。源码 `src/core/canvasCheck.ts:760-784` 统计的是 loader **展开后**的 `doc.nodes/edges/members` 引用次数（阈值 ≥5 且 id ≥30 字符），完全不查 `aliases.yaml`，所以建了别名仍会提示；11 条警告的 id/计数与 11 个 `$` 别名及 raw 引用次数（各 5–6 次）一一对应；`map schema` 无 `ALIAS-UNUSED`/`ALIAS-UNKNOWN`。facts:94 的解释准确，**不要为了让这条警告消失去删别名/改图**。
- **`DRIFT-UNSTAMPED`（warn）**：`groups.yaml` 无 `verified_at`，故必然出现；工作树确实脏（`cli/cfiwv.ts`、`src/core/codeMap.ts`、`media/canvas/viewRender.jsx`、`package*.json` 等已修改，`viewLayout.js` 等未跟踪；`.cfiwv` 旧文件已删未提交）。此时 `--stamp` 会把当前 HEAD 记成基线而源码未提交，之后仍未提交的引用文件会以 dirty 形式被报出；作者选择不盖假章、在 facts:95 说明，**可以接受**。建议：验收后 commit 再 `map check --stamp`（或交付说明保留“未盖章”声明）。
- **`mod-lang` 放 host**：见上；有 `vscode` 依赖实据，不是错分；若改成 feature 反而失真，**接受，不建议改**。
- **`mod-cli` 放 support**：plugin 映射的 CLI/工具链位；无 `vscode` 依赖；support→feature 反向边是组合根真实依赖（facts:38 已声明），接受。
- **`src/mcp` 并入 mod-cli/g-agent**：3 个纯 Node 文件、无协议 server/CLI 命令；MCP server 已退役（`README.md:164` 的 `cfiwv mcp serve` 是过期文档）；接受，不是漏模块。
- **`mod-facts` / `mod-canvas` 无直接边**：真实；`staticGraph.ts:8` 仅 type-only 引用 `CanvasModel`，`normalizeStaticEvidence`（`:58-61`）由宿主/CLI 调用；建议把 facts:88/99 的“没有直接依赖”精确为“无运行时直接调用/边；仅 type-only 引用”，不要求改图。
- **`mod-render` “只吃消息模型”**：简化说法；webview 代码 import 纯 core helper（`app.jsx:42,45,56`、`viewRender.jsx:10`、`scenePanel.jsx:11`），但不读盘、不解析源码，数据仍来自消息模型；接受，建议改“数据只来自消息模型；复用纯投影 helper”。
- **数据流边非直接调用**：`buildCanvasModel→buildLiftIndex`（`canvasPanel.ts:733`）、`validateViews→projectView`（`:807/:1507`→`:1543`）、`buildIR→projectIR`（`cli:2178`）、`validateCodeMap→planScaffold→applyScaffold`（`cli:3007-3009`）、`parseSource→buildGraph`（`builder.ts:97`）、`buildGraph→buildIR`（`facts.ts:137,157`）、`viewProject→ViewSvg`（`canvasPanel.ts:1543`→`app.jsx:334-341/2091`→`viewDock.jsx:290`）、`post→bridge.onMessage`（`:881`→`bridge.js:51-70`）。方向均为 producer→consumer，label 可读；03 允许，接受。仅 `validateViews→projectView` 的 facts 依据只引了 1543（projectView 调用），未引 validateViews 的 807/1507，属依据不完整，可补。
- **`summary` 的“可播放”**：是产品能力（scenes2/ViewDock/scenePanel 在场），当前图 0 scenes；facts:92-93 明确未做视觉/冒烟/播放验证，不构成“把未验证当已验证”。接受。
- **`docs/arch` 旧 5 模块产物**：`docs/arch/modules/mod-core.md` 等仍是旧图生成物，与实际 7 模块不一致；属 docs 设施、范围外，未被当成输入；建议验收后重跑 `cfiwv arch doc`，不是图数据 must-fix。
- **代表性省略边**：见上（`extension.ts:60`、`canvasPanel.ts:1080`、`:585`、`cli:3047` 等）；按 03“边是骨架”，接受；建议补 host→facts（`onMessage→loadStaticGraph`）以补齐离线证据在宿主/CLI 的对称叙述（补后重算 MF1 计数）。
- **`doctor` 的 `未标注 23`**：status 字段信息；证据态不要求，非 error/warn；接受。
- **`--verify-lines` 的 ±10 容差**：我未把它当唯一内容证据；59 个声明行与调用点均人工核对，且作者回改记录已把 `activate` 从 38 修到 37（当前 37 确为声明行）；接受作者“行号对当前工作树”的声明，但提交/改源码后需重跑。

## 结论

- **图数据质量**：好。59 个 `file:line` 全部是正确声明起始行；26 条跨模块边与 33 条模块内边全部真实、方向/语义成立；59 个 L0 归属唯一，16 个 L1 各属一个 L2，7 个 L2 的 band 与 plugin 三带一致；无假边、无孤儿、无命名禁区；JSON Schema、双根 `map check`、`--verify-lines`、`canvas-line-check`、`doctor`、`metrics` 全部通过；`ALIAS-HINT×11` 与 `DRIFT-UNSTAMPED` 解释属实。
- **为什么 fail**：不是图结构问题，而是 **facts 的边计数/分类（MF1）与收尾 local 状态（MF2）与实测不符**（S1 证据/未验证项），外加 **g-cli-query/cmdMap 命名以偏概全（MF3）** 与 **2 处 note 文案（MF4）**（S3）。这些都能用文字/清理在很短时间内修完，无需重切 L2/L1、无需改 L0/边。
- **给 lead 的修复顺序**：① 改 `investigation.md:63,78,80-86`（26/33 与拆分、bullet 分类）；② 清理 `.cfiwv/local/` + `~/.cfiwv/ai-selection.json` 并重跑 `map doctor`（或改 :101 为真实 10 keys）；③ 改 `groups.yaml:473-481,245-249` + facts:30/57 的命名/描述；④ 改 `groups.yaml:88,273` 两处 note；⑤ 如改了 groups.yaml，重跑 `map check --root . --code .`、`--verify-lines`、`canvas-line-check`、`map doctor`、`map schema`，再复核。**MF1/MF2 不修则事实表自相矛盾（28 vs 26、31 vs 33、已清理 vs 10 layout keys），不能进 S5/S6 交付。**
- **未完成抽样项**：无（每 L2 2 个 file:line + 2 条边均完成；且 59 个符号与 59 条边全量核对）。

---

# 复核（第二轮，2026-12-18 23:39–23:45 CST）

## 当前 verdict

**fail（仍有 2 条小 must-fix，均为文案/引用级；首轮 MF1–MF4 已全部关闭）** — 另见页首「当前 verdict」。修完 MF-R1/MF-R2 即 pass，图数据与抽样结论不变。

## 复核快照

- `.cfiwv/groups.yaml` sha256 `87184fafddf1b8e80ffbfdc65fbfdf479e6474769ca767b0a6666ba74f0f77f0`（mtime 23:35；首轮为 `dc266d89…`）
- `.cfiwv/aliases.yaml` sha256 `58d92d843bd7fbe787e245fd404a10382f516c0ca43670456c1527c4dc32fe65`（未变）
- `.cfiwv/investigation.md` mtime 23:38，sha256 `75924f1ac63efa584454e0ef0adac67ca207e85e2622d5df91128dd16c645bfd`
- `.cfiwv/local/layout.json`：13 键（7 L2 + g-agent + buildFacts + scanFiles + planScaffold + cmdCodeMap + cmdArch，mtime 23:37:12）；`.cfiwv/local/ai-selection.json`：sym=`function:cli/cfiwv.ts:cmdArch`（mtime 23:37:09）；`~/.cfiwv/ai-selection.json` 同步更新
- 复核期间（23:39–23:42）`map doctor` 报 `13 layout keys, 0 visible refs, 0 scene refs`、`ok: 跨文件引用一致`；截至 23:45 仍为 13 键（若之后随并发画布变化，见 facts:112 的说明）

## 我复跑的命令（全部 exit 0）

| 命令 | exit | 末行 / 关键输出 |
|---|---:|---|
| `node out/cli/cfiwv.js map doctor --root .` | 0 | 首行 `23 groups, 59 edges, 13 layout keys, 0 visible refs, 0 scene refs`；末行 `ok: 跨文件引用一致` |
| `node out/cli/cfiwv.js map schema --root .` | 0 | `ok: .cfiwv/*.yaml 都符合 schema` |
| `node out/cli/cfiwv.js map check --root . --code .` | 0 | 末行 `canvas map OK`；`nodes 59 · groups 23 · edges 59`；`L0 59 · L1 16 · L2 7`；`host:2 · feature:4 · support:1`；`labels 最宽 7.2em / 14em（cmdMap）`；12 warn = ALIAS-HINT×11 + DRIFT-UNSTAMPED×1 |
| `node out/cli/cfiwv.js map check --root . --code . --verify-lines` | 0 | `ok verify-lines 59/59 通过（0 行号偏，0 找不到，0 文件缺）`；末行 `canvas map OK` |
| `node scripts/canvas-line-check.cjs --root . --code .` | 0 | `checked 59 file:line · 0 mismatch` |
| `node scripts/canvas-metrics.cjs --root . --level 2` | 0 | `crossings 1 label overlaps 0 band hits 0`（7 nodes / 10 edges / 3 bands） |
| `node scripts/canvas-metrics.cjs --root . --level 1` | 0 | `crossings 12 label overlaps 0 band hits 0`（16 nodes / 24 edges / 7 bands） |
| `node out/cli/cfiwv.js map --layer W --format mermaid` | 0 | 10 条聚合边，jump 计数 `7+4+3+3+3+2+1+1+1+1 = 26` |
| `node out/cli/cfiwv.js arch doc --check --root /tmp/s4/archtest`（临时最小图，仅缺 docs/arch） | 0 | 3 行 `MISSING …` + `ok: docs/arch is up to date`；用于验证 MF-R1（missing-only 不置失败） |
| 独立脚本 `/tmp/s4/agg.mjs`（展开 aliases 后按 L1/L2 分类） | 0 | `total edges 59 sameL1 22 sameL2-crossL1 11 crossL2 26`；跨模块 10 对 / 26 条；同 L1 22 + 同 L2 跨 L1 11 = 33 |

## 首轮 must-fix 关闭情况

| 项 | 状态 | 复核证据 |
|---|---|---|
| MF1 计数/拆分 | **关闭** | `investigation.md:63` 已为“跨模块 10 对 / 26 条（10 行合计 26）”；`:78` “模块内 33 条 = 同 L1 22 条 + 同 L2 跨 L1 11 条”；`:80-93` 同 L1 / 跨 L1 清单逐条核对，数量分别为 22/11；`:95` 依据列表。我的独立脚本：59 = 22 + 11 + 26，10 个跨模块对的分布与 facts 行一致；W 投影 jump 和 = 26 |
| MF2 local 陈述 | **关闭** | 不再声称“已清理/0 键”。`investigation.md:112` 如实写 23:15 首见 10 键→23:37 13 键、ai-selection 从 validateCodeMap→cmdArch、`map doctor` 13 layout keys/0 issue、键数随本机画布变化、`.gitignore` 忽略；`:132` 运行记录一致。复核时实测 13 keys、`ok: 跨文件引用一致`；`ai-selection` 的 sym 与 `~/.cfiwv` 同步吻合。`layout.ts` 的 `pruneLayout`（`:121-132`，由 `canvasPanel.ts:422` 调用）也是宿主画布写 local 的路径，不改变“并发画布/选区状态、非本次校验命令产物”的结论 |
| MF3 g-cli-query / cmdMap 命名 | **关闭** | `groups.yaml:473-481` title“CLI 入口与 map 子命令分派”、description 含查询/校验/编写/投影；`:245-249` cmdMap label“map 子命令分派”、note 含 doctor/schema/CRUD/scaffold/check/drift 与投影/拒绝 exit 2；`investigation.md:30,57` 同步。`cli/cfiwv.ts:2086-2163` 分派面确实含写命令；L1 划分未变（16 L1、59 边、无计数变化）；label 宽 7.2em ≤14em、字数 9 ≤12 |
| MF4 note 文案 | **部分关闭 / 另见 MF-R1** | 已修：`groups.yaml:88` buildGraph 已改“先标 uncertain，IR 再转 needs-review”（与 `builder.ts:119-120`、`ir.ts:203-204` 一致）；`:548` mod-render 精确为“数据只来自消息模型（复用纯投影 helper）”；`:606` alias apply label 改为“经 cmdMapAlias”；`investigation.md:97,108` staticGraph type-only 措辞准确；`:84` 补 validateViews 的 807/1507。**但** `groups.yaml:273` cmdArch note 新写“缺失时 exit 1”与代码不符（MF-R1） |

## 仍存在的 must-fix（第二轮）

| # | 问题 | 证据 | 回哪一步 |
|---|---|---|---|
| **MF-R1** | `cmdArch` note 的失败边界不准：`--check` 时“缺失”不导致 exit 1 | `groups.yaml:273`：“…`--check` 有漂移或缺失时 exit 1”。代码：`cli/cfiwv.ts:3075-3081` 只按 `result.drifted.length > 0` 返回 1；`result.missing` 仅在 `:3077` 打印 `MISSING …`，不影响退出码。`src/core/archDoc.ts:269-277`（手写模板缺失→`missing`；生成物缺失→`written`，即使 `write:false`）、`:291-293`（仅 `generated` 文件进 `drifted`）。实测：临时最小图只有 `MISSING` 无 `DRIFT` 时 `arch doc --check` 输出 3 行 `MISSING` + `ok: docs/arch is up to date`，**exit 0**；真实仓当前 exit 1 来自 6 个 `DRIFT`。修法：note 改为“生成/检查 docs/arch；arch scaffold 转交 codemap；--check 发现生成物漂移时 exit 1（手写模板缺失只提示）”；同步 `investigation.md:127` 的“漂移/缺失 exit 1”。 | **S3**（note 文案；S1 同步回改记录） |
| **MF-R2** | facts 依据列表引用行号错：`cli/cfiwv.ts:1867` 不是边/调用点 | `investigation.md:95` 末尾：“`cli/cfiwv.ts:3565-3593,2087-2150,1867,3061,3340,3414,3540`”。`1867` 实际是 `cmdMapScaffold` 内的 `maxNodes: numberFlag(args, 'max-nodes')` 参数行；`cmdMapScaffold→planMapScaffold` 的调用在 `:1864`（`loadFacts` 在 `:1863`）。该列表其余引用复核无误。修法：`1867`→`1864`。 | **S1**（事实表依据行号） |

## 非阻断建议（不影响 verdict）

- `investigation.md:29` 的 `mod-render` 职责句仍写“只吃消息模型”，而 `groups.yaml:548` 已精确为“数据只来自消息模型（复用纯投影 helper）”；建议同步（当前表述不算假，只比图里的描述粗）。
- `investigation.md:112` 的 local 写入方括号列表可补 `src/core/layout.ts:121-132` 的 `pruneLayout`（由 `canvasPanel.ts:422` 触发）；“只有宿主画布/选区写入与 rename/CRUD”仍成立。
- `investigation.md:78` 称“独立脚本”，但 `.cfiwv/` 未见落盘的 edge-audit 产物；建议留个脚本/输出便于复现（我的独立脚本结果一致，不影响结论）。
- `investigation.md:110` 的“代表性省略边”与 `:111` 的 docs/arch 旧 5 模块说明已如实披露，接受；若补 `host→facts`（`onMessage→loadStaticGraph`）需按新数重算 26/33。
- `docs/31-architecture-map.md:79` 已写 23:37 快照 13 layout keys/0 issue，与复核一致；`docs/arch/*` 仍是旧 5 模块生成物（`arch doc --check` 当前报 6 个 `DRIFT`，exit 1），属范围外、建议验收后重跑 `cfiwv arch doc`。

## 第二轮结论

- **图数据/证据主体：通过。** 59 file:line（59/59 verify-lines + 0 mismatch）、59 边（26 跨模块 + 33 模块内，26/22/11 计数与独立脚本一致）、归属/band/owner 唯一、schema/doctor/check/metrics 全部通过；首轮 MF1–MF4 的实质问题全部关闭；`ALIAS-HINT×11`、`DRIFT-UNSTAMPED` 仍为已解释的非阻断 warn。
- **当前 verdict：fail（仅剩 2 条文案/引用级 must-fix）**：MF-R1（`groups.yaml:273` 的“缺失 exit 1”应改为“漂移 exit 1；缺失仅提示”）与 MF-R2（`investigation.md:95` 的 `1867`→`1864`）。两处均不改变图结构、边/符号计数或任何 `file:line`；修完重跑 `map check` / `--verify-lines` / `canvas-line-check` / `map doctor`（若只改这两个文本，sha 会变，需按新 sha 留回执）即可判 pass。
- 未再次全量重抽 59 个声明行：因 `groups.yaml` 本轮仅改 title/label/note/description/边 label 文本，节点/边端点/`line` 未变（sha 变化来自文案），且 `--verify-lines` 59/59、`canvas-line-check` 0 mismatch、`nodes/edges` 59/59 复跑通过；首轮逐行/逐边核对记录继续有效。

---

# 复核（第三轮，2026-12-18 23:45–23:48 CST）

## 当前 verdict

**pass** — 首轮 MF1–MF4、第二轮 MF-R1/MF-R2 全部关闭；本轮未发现新的 must-fix。图数据、facts、回执与工作树一致，可进 S5/S6 交付。

## 复核快照

- `.cfiwv/groups.yaml` sha256 `3e800c17bbb20c78ac3dabca1215598b4d5042e904e77718779004ae7a965e82`（mtime 23:44；第二轮为 `87184faf…`）
- `.cfiwv/aliases.yaml` sha256 `58d92d843bd7fbe787e245fd404a10382f516c0ca43670456c1527c4dc32fe65`（未变）
- `.cfiwv/investigation.md` mtime 23:44，sha256 `b838be68fecf320dc7fea75a86650def8dccce754d6ccc4309eadc62e037096b`
- `.cfiwv/edge-audit.txt`（新增，23:44，67 行）：独立分类输出 `cross total 26` / `internal total 33`（sameL1 22 + crossL1 11）
- `.cfiwv/local/layout.json`：13 键（mtime 23:37；并发画布状态，未删）；`ai-selection.json` sym=`function:cli/cfiwv.ts:cmdArch`
- 复核时（23:45–23:46）`map doctor`：`23 groups, 59 edges, 13 layout keys, 0 visible refs, 0 scene refs`、`ok: 跨文件引用一致`

## 我复跑的命令（全部 exit 0）

| 命令 | exit | 末行 / 关键输出 |
|---|---:|---|
| `node out/cli/cfiwv.js map doctor --root .` | 0 | 首行 `23 groups, 59 edges, 13 layout keys, 0 visible refs, 0 scene refs`；末行 `ok: 跨文件引用一致` |
| `node out/cli/cfiwv.js map schema --root .` | 0 | `ok: .cfiwv/*.yaml 都符合 schema` |
| `node out/cli/cfiwv.js map check --root . --code .` | 0 | 末行 `canvas map OK`；`nodes 59 · groups 23 · edges 59`；12 warn = `ALIAS-HINT×11` + `DRIFT-UNSTAMPED×1` |
| `node out/cli/cfiwv.js map check --root . --code . --verify-lines` | 0 | `ok verify-lines 59/59 通过（0 行号偏，0 找不到，0 文件缺）`；`nodes 59 · groups 23 · edges 59`；`L0 59 · L1 16 · L2 7`；`host:2 · feature:4 · support:1`；末行 `canvas map OK` |
| `node scripts/canvas-line-check.cjs --root . --code .` | 0 | `checked 59 file:line · 0 mismatch` |
| `node scripts/canvas-metrics.cjs --root . --level 2` | 0 | `crossings 1   label overlaps 0   band hits 0` |
| `node scripts/canvas-metrics.cjs --root . --level 1` | 0 | `crossings 12   label overlaps 0   band hits 0` |
| 独立脚本 `/tmp/s4/agg.mjs` | 0 | `total edges 59 sameL1 22 sameL2-crossL1 11 crossL2 26`；与 `.cfiwv/edge-audit.txt` 的 `cross total 26` / `internal total 33` 一致 |

## 本轮修复验证

- **MF-R1（关闭）**：`groups.yaml:273` 已改为“生成/检查 docs/arch；arch scaffold 转交 codemap；`--check` 有生成物漂移时 exit 1（模板缺失只提示）”。与 `cli/cfiwv.ts:3075-3081`（仅按 `drifted.length > 0` 返回 1）、`src/core/archDoc.ts:269-277,291-293` 一致；第二轮临时最小图实测“只有 MISSING、无 DRIFT → exit 0”即此语义。`investigation.md:127-128` 已同步（“缺失只提示，不影响退出码”）。
- **MF-R2（关闭）**：`investigation.md:95` 已改 `cli/cfiwv.ts:1864`；实测 `cli/cfiwv.ts:1864` 为 `const plan = planMapScaffold(...)` 调用行，`:1867` 为 `maxNodes` 参数行，引用正确。
- **非阻断项已处理**：`investigation.md:29` 的 mod-render 已同步为“数据只来自消息模型（复用纯投影 helper）”；`.cfiwv/edge-audit.txt` 已落盘，分类计数（cross 26 / internal 33 = sameL1 22 + crossL1 11）与我的独立脚本逐项一致；`docs/arch` 旧物在 `:111` 明确记为范围外未刷新；`:112` 补记 `map doctor` 23:37 与 23:44 两次 13 layout keys 快照；`:139` 引用 edge-audit。
- **无结构变化**：本轮仅改 `groups.yaml` 的 `cmdArch` note 一条文本（L0 端点/line/归属未变）；`nodes 59 · groups 23 · edges 59`、L0/L1/L2、band、owner 唯一性、`--verify-lines`、`canvas-line-check`、`map check`、`map doctor`、`map schema`、metrics 均复跑通过。

## 仍可接受 / 交付说明（非 must-fix）

- `ALIAS-HINT×11`：如首轮所述，checker 按展开后引用计数且不查 aliases；11 个别名均已使用，非缺陷，不要为消警告改图。
- `DRIFT-UNSTAMPED`：无 `verified_at`；工作树仍有未提交源码改动，作者选择不盖假章并在 facts:104 说明，接受；建议验收后 commit 再 `map check --stamp`（或交付说明保留“未盖章”）。
- `.cfiwv/local/` 13 layout keys 与 `~/.cfiwv/ai-selection.json`：并发本机画布/选区状态，facts:112 已如实记录并说明键数会随本机操作变化；`.gitignore` 忽略、不入库；`map doctor` 复核 `ok: 跨文件引用一致`。不属图数据。
- 代表性省略边（`onMessage→loadStaticGraph`、`activate→detectByFile`、`canvasPanel→buildNodeContext`、`cmdArch→cmdCodeMap` 等）与 `docs/arch` 旧 5 模块生成物：facts:110-111 已如实披露，按“边是骨架”、范围外处理，接受。
- `summary` “可播放”为产品能力表述（当前图 0 scenes；facts:101-102 明确视觉/冒烟/播放未验证）；`doctor` 的 `未标注 23` 为信息性 status 字段；均不构成阻断。

## 第三轮结论

- **当前 verdict：pass。** 首轮 MF1–MF4 与第二轮 MF-R1/MF-R2 全部关闭；无新增 must-fix。
- 抽样与证据：首轮逐行/逐边核对记录继续有效（本轮只改 `cmdArch` note 一条文本，端点/`line`/归属未变）；`--verify-lines` 59/59、`canvas-line-check` 0 mismatch、`map check` `canvas map OK`（59/23/59，12 warn）、`map doctor` 13 keys/`ok: 跨文件引用一致`、`map schema` ok、metrics L2 `1/0/0` & L1 `12/0/0`；边计数 cross 26 / internal 33（22+11）与 `.cfiwv/edge-audit.txt` 及独立脚本三方一致。
- 可交付 S5/S6。交付报告需带上：结构/指标/渲染/视觉/可播放五类证据分开（视觉与播放仍为“未验证”）；`ALIAS-HINT×11` 与 `DRIFT-UNSTAMPED` 逐条解释；`docs/arch` 旧物与 `local/` 并发状态说明；如需盖章，提交后 `map check --stamp`。

