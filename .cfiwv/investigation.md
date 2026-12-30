# investigation：codetrail-cfiwv 架构图（面向维护者）

> 2026-12-30 自举更新：按当前源码重核 59 个 L0 的 `file:line`，并补充架构范围对象与视图/场景关联。下文为建图时的调查记录；正文中的旧行号和数量描述仅作历史线索，当前以 `.cfiwv/groups.yaml` 和 `cfiwv map check --verify-lines` 为准。

## 图数据事实（自动生成）

<!-- cfiwv-facts:start -->
> 本段由 `cfiwv map facts --root <target>` 自动生成；改图后重跑，`map facts --check <file>` 会对比本段。不要手改数字。
- schema: `cfiwv-groups/1` · profile: `plugin`
- 总量: nodes 59 · edges 59 · symbols 59 · L1 16 · L2 7
- 分带: entry 3 · core 2 · analysis 2
- 模块: mod-host（entry，L1 2 / L0 8） · mod-lang（analysis，L1 2 / L0 5） · mod-facts（analysis，L1 2 / L0 7） · mod-canvas（core，L1 2 / L0 9） · mod-design（core，L1 3 / L0 11） · mod-render（entry，L1 2 / L0 7） · mod-cli（entry，L1 3 / L0 12）
- 跨模块: 10 对 / 26 条（mod-host→mod-lang 3 · mod-host→mod-canvas 4 · mod-host→mod-design 1 · mod-host→mod-render 1 · mod-host→mod-cli 1 · mod-canvas→mod-render 1 · mod-design→mod-canvas 3 · mod-cli→mod-facts 3 · mod-cli→mod-canvas 2 · mod-cli→mod-design 7）
- 模块内: 33 条（同 L1 22 · 同 L2 跨 L1 11）
<!-- cfiwv-facts:end -->


> 这张图回答：**这个工具由哪些运行时/子系统构成、谁依赖谁、代码/事实/画布真源/渲染/Agent 协作如何分层协作。**
> 产出：`.cfiwv/groups.yaml`（唯一真源，L2 ×7、L1 ×16、代表 L0 ×59、边 ×59）；`aliases.yaml`；渲染图 `docs/img/cfiwv-architecture.png|svg`（由 `docs/img/cfiwv-architecture.dot` 经 Graphviz 渲染，**只是阅读视图**）。

## 目标（S0）

- **问题**：这个插件仓（VS Code 扩展 + 无头 CLI + Agent 协作面）真实的分层与依赖是什么？给新加入者/改架构的人一张能对照代码的图。
- **受众 / 用途**：维护者、评审 `design/architecture-workbench` 分支的人；用来判断“改动落在哪个 L2/L1、会碰谁、哪些是数据真源、哪些只是投影/渲染”。不是给终端用户的操作手册。
- **视图**：L2（7 个模块）+ L1（16 个构件）+ 代表 L0（59 个入口/契约/关键实现/失败边界）；不是函数全量清单。L3 已退役，不画。
- **profile**：`plugin`。理由：它被 VS Code 宿主加载（`package.json` 的 `main` 指向 `./out/extension.js`，激活事件是 `onLanguage`），另有同仓 CLI；不监听端口（不是 service），不作为库被外部 import（不是 library），不是“读批输入→产批输出”的 pipeline。
- **bands**：缺省三带 host / feature / support（未声明 `bands:`）。理由见下「bands」；三带都有模块（host 2 / feature 4 / support 1），没有自定义带。
- **规模档**：**中（medium）**。`map size-probe --root .` 与 `map check --code .` 现在都报 **228 源文件**（两者共用 `sizeProbe` 的计数口径；修工具前 checker 因不计 `scripts/*.sh` 报 218、size-probe 报 220，已统一；228 含本轮新增的 2 个 core 模块、5 个测试与 helper）。落在 50–500 的中档，预算按档取 4–8 L2 / 8–16 L1 / 25–60 L0 / 25–60 边。
- **语言档**：本仓是 TS/JS（+ JSX）源码，属于**适配器档**：编辑器侧 C/C++、TS/JS 可用；静态事实表只覆盖 C/C++（`cfiwv index` / `explain --static` 不覆盖本仓 TS 源码）。本图用 YAML 手工取证 + `--verify-lines` / `canvas-line-check` + schema/结构门禁，**不**用 `cfiwv index`/`explain --static` 反证本仓。
- **选根 / 范围**：`--root = --code = <repo>`。范围裁剪：**只画产品运行时与 Agent 协作面**（`src/`、`cli/`、`media/canvas/`；`skills/` 的安装/分发经 `mod-cli` 的 `g-agent` 表达）；`test/`、`scripts/`、`tools/`、`docs/` 是验证/构建/文档设施，不进入 L2/L1 映射。规模预算仍按全仓（含这些设施）计数，属中档。
- **环境**：WSL Ubuntu 22.04，`node v24.18.0`，`npm 11.16.0`；`<plugin>` = `<repo>`，`out/cli/cfiwv.js` 已存在；无 WSL 浏览器/Graphviz（`dot` 不在 PATH）；出图用 Windows Graphviz `dot 12.2.0`（`dot.exe`，fontname `Microsoft YaHei`）；**画布真实截图未做**（见 unknowns）。
- **既有工作树状态 / 本轮改动**：开始前工作树已有未提交改动（`design/architecture-workbench` 分支上 `cli/cfiwv.ts`、`src/core/codeMap.ts`、`media/canvas/viewRender.jsx` 等已修改，原 `.cfiwv/{groups,code-map,scenes,views}.yaml` 已在工作树删除、未提交）。首轮建图未改源码；**2026-12-19 工具修复**改了 `src/core/{lineVerify,canvasCheck,sizeProbe}.ts`、`cli/cfiwv.ts`、`scripts/{canvas-check,canvas-line-check}.cjs`、新增 `scripts/lib/load-ts.cjs` / `src/core/{mapFacts,mapOverview}.ts`、`skills/*`、tests 与 `docs/16,31,32`（详见 `docs/32-tooling-fixes.md`）；**图结构/节点/边未变**，相应 `file:line` 已同步并通过 59/59 verify-lines。未恢复旧 scenes/views/code-map。

<!-- facts:start -->
## 模块与入口证据

| 模块（L2） | band | 职责一句话 | 入口证据（file:line） | 对外接口 / 边界 |
|---|---|---|---|---|
| `mod-host` VS Code 扩展宿主 | host | 激活扩展、注册命令/CodeLens/诊断，托管画布面板并分发接入、读盘、建模、报文 | `src/extension.ts:37` `activate`；`src/canvasPanel.ts:218` `show`、`:374` `reload`、`:900` `onMessage`、`:262` `attachFromEditor` | VS Code 命令/CodeLens；webview `postMessage`；只经 core/lang 写 `.cfiwv` |
| `mod-lang` 语言适配 | host | 把编辑器光标/文档符号解析成规范符号 id；C++ 允许文本闭包兜底，TS 只信 provider | `src/lang/registry.ts:29` `detectByFile`、`:56` `forDocument`；`src/cppTarget.ts:282`；`src/lang/typescript.ts:97`；`src/lang/symbols.ts:9` | `LanguageSupport` 契约；解析失败返回 reason，不编造符号 |
| `mod-facts` 静态事实与投影 | feature | 扫描 C/C++ 源文件 → tree-sitter 解析 → 建图 → IR → W/I/F/C 静态投影与离线证据 | `src/core/facts.ts:42`；`src/core/scan.ts:120`；`src/parser/index.ts:51`；`src/graph/builder.ts:89`；`src/core/ir.ts:114`；`src/core/project.ts:788`；`src/core/staticGraph.ts:39` | `cfiwv index` / `ir` / `map --layer F\|C` / `explain --static`；只产事实，不写 `groups.yaml` |
| `mod-canvas` 画布真源与模型 | feature | 合并读写 `groups.yaml` + `maps/*.yaml`，构建分层模型、跨层索引、分组投影、场景/视图投影与现象解释 | `src/core/groups.ts:1108` `loadMapDoc`、`:446` `saveGroups`；`src/core/canvasModel.ts:791`；`src/core/lift.ts:46`；`src/core/groupProjection.ts:255`；`src/core/scenes2.ts:188`；`src/core/views.ts:260`；`src/core/viewProject.ts:165`；`src/core/explain.ts:141` | 读/写 `.cfiwv/*` 与 `CanvasModel`；**唯一真源**；无 `vscode` 依赖 |
| `mod-design` 架构设计与校验 | feature | 目录分配/骨架/架构文档；结构门禁、doctor、schema、设计态规则；符号迁移与别名回写 | `src/core/codeMap.ts:168/346/402`；`src/core/scaffold.ts:129`；`src/core/archDoc.ts:129`；`src/core/canvasCheck.ts:187`；`src/core/mapDoctor.ts:156`；`src/core/schemaCheck.ts:247`；`src/core/designRules.ts:30`；`src/core/relocate.ts:205`；`src/core/alias.ts:566` | `cfiwv map check/doctor/scaffold`、`codemap`、`arch`、`relocate`、`alias apply`；写操作默认 dry-run |
| `mod-render` 画布前端（webview） | feature | 把模型折成 React Flow 节点/边，折叠聚合、跨带布线；底部图栏绘制 ViewSpec；数据只来自消息模型（复用纯投影 helper） | `media/canvas/app.jsx:150`；`media/canvas/model.js:235/454`；`media/canvas/routing.js:318`；`media/canvas/viewDock.jsx:28`；`media/canvas/viewRender.jsx:81`；`media/canvas/bridge.js:67` | webview 消息契约；不读磁盘、不解析源码 |
| `mod-cli` 无头 CLI 与 Agent 协作 | support | 同仓无头运行时：CLI 入口/map 子命令分派/设计编写命令；skill 安装校验；选区/节点/边上下文 JSON | `cli/cfiwv.ts:3678` `main`、`:2154` `cmdMap`、`:2015` `cmdMapCheck`、`:3370` `cmdExplain`、`:1933` `cmdMapScaffold`、`:3126` `cmdCodeMap`、`:3170` `cmdArch`、`:3515` `cmdSkill`、`:3609` `cmdContext`；`src/core/skills.ts:233`；`src/mcp/nodeContext.ts:600`；`src/mcp/selection.ts:273` | CLI 子命令；`cfiwv context --selected/node/edge` 只读 JSON；`~/.dsh/skills` 分发；不 import `vscode` |

## bands（缺省三带，无自定义）

| band id | 标题 | 成员 | 依据（构建/入口/依赖方向） |
|---|---|---|---|
| `host` | 宿主层 | `mod-host`、`mod-lang` | 被 VS Code 加载的入口：`package.json:25` 的 `main` 指向 `./out/extension.js`，`activationEvents` 六个 `onLanguage`；`src/extension.ts:37` 激活，`src/canvasPanel.ts:218` 创建 webview；语言适配器（`src/lang/*`、`src/cppTarget.ts`）只依赖 `vscode` API 与编辑器 provider，是宿主侧能力。 |
| `feature` | 功能层 | `mod-facts`、`mod-canvas`、`mod-design`、`mod-render` | 产品核心：纯 Node 的 `src/core`（真源/模型/事实/设计校验）+ `media/canvas` 渲染；`src/core/types.ts:1-5` 划出“无 `vscode` 依赖”的契约边界；`media/canvas` 由 `scripts/build-canvas.js` 独立打包，经消息模型与宿主解耦。 |
| `support` | 支撑层 | `mod-cli` | 无头运行时与 Agent 面：`cli/cfiwv.ts:1-13` 声明“无 `vscode`，同 core 跑 CI/终端/服务器”；`src/core/skills.ts:1-13`、`src/mcp/*`、`src/mcp/selection.ts` 为 CLI/agent 提供只读上下文与 skill 分发。它作为组合根调用 `feature` 模块，方向在画布上呈“支撑→功能”的反向依赖，这是体系结构事实，不是绘图错误。 |

## 候选符号（L0 代表；全部 59 个，按 L1 归组）

| L1（归属 L2） | 代表 L0（file:line；为什么选它） |
|---|---|
| `g-host-entry`（mod-host） | `activate` `src/extension.ts:37`（唯一激活入口）；`provideCodeLenses` `src/codeLens.ts:37`（函数上方入口）；`registerMapDiagnostics` `src/mapDiagnostics.ts:15`（宿主侧手写 YAML 诊断入口） |
| `g-host-panel`（mod-host） | `show` `src/canvasPanel.ts:218`（面板生命周期）；`reload` `:374`（读盘/坐标/模型/重绘链）；`post` `:870`（模型→webview）；`onMessage` `:900`（webview→宿主总入口）；`attachFromEditor` `:262`（接入链入口） |
| `g-lang-registry`（mod-lang） | `forDocument` `src/lang/registry.ts:56`；`detectByFile` `src/lang/registry.ts:29`；`symbolId` `src/lang/symbols.ts:9`（唯一规范 id 生成） |
| `g-lang-resolve`（mod-lang） | `resolveFunctionAt` `src/cppTarget.ts:282`（C++ 解析+文本兜底）；`resolveAt` `src/lang/typescript.ts:97`（TS provider-only） |
| `g-facts-source`（mod-facts） | `buildFacts` `src/core/facts.ts:42`（事实流水线编排）；`scanFiles` `src/core/scan.ts:120`（源文件收集） |
| `g-facts-graph`（mod-facts） | `parseSource` `src/parser/index.ts:51`；`buildGraph` `src/graph/builder.ts:89`；`buildIR` `src/core/ir.ts:114`；`projectIR` `src/core/project.ts:788`；`loadStaticGraph` `src/core/staticGraph.ts:39` |
| `g-map-core`（mod-canvas） | `loadMapDoc` `src/core/groups.ts:1108`（合并真源入口）；`saveGroups` `src/core/groups.ts:446`（原子写）；`buildCanvasModel` `src/core/canvasModel.ts:791`（分层模型唯一构建）；`buildLiftIndex` `src/core/lift.ts:46`；`projectGroupsForRoot` `src/core/groupProjection.ts:255` |
| `g-scene-views`（mod-canvas） | `validateScenes2` `src/core/scenes2.ts:188`；`validateViews` `src/core/views.ts:260`；`projectView` `src/core/viewProject.ts:165`；`explain` `src/core/explain.ts:141` |
| `g-design-build`（mod-design） | `validateCodeMap` `src/core/codeMap.ts:168`；`planScaffold` `src/core/codeMap.ts:346`；`applyScaffold` `src/core/codeMap.ts:402`；`planMapScaffold` `src/core/scaffold.ts:129`；`buildArchDoc` `src/core/archDoc.ts:129` |
| `g-design-verify`（mod-design） | `runCanvasCheck` `src/core/canvasCheck.ts:187`；`doctorMap` `src/core/mapDoctor.ts:156`；`validateMapFiles` `src/core/schemaCheck.ts:247`；`designIssues` `src/core/designRules.ts:30` |
| `g-design-evolve`（mod-design） | `relocateSymbol` `src/core/relocate.ts:205`；`applyAliasesToMap` `src/core/alias.ts:566` |
| `g-render-flow`（mod-render） | `buildFlowNodes` `media/canvas/model.js:235`；`buildFlowEdges` `media/canvas/model.js:454`；`routeCrossBand` `media/canvas/routing.js:318` |
| `g-render-panels`（mod-render） | `App` `media/canvas/app.jsx:150`；`onMessage` `media/canvas/bridge.js:67`；`ViewDock` `media/canvas/viewDock.jsx:28`；`ViewSvg` `media/canvas/viewRender.jsx:81` |
| `g-cli-query`（mod-cli） | `main` `cli/cfiwv.ts:3678`（入口分派）；`cmdMap` `cli/cfiwv.ts:2154`（map 子命令分派：查询/校验/编写/投影）；`cmdMapCheck` `cli/cfiwv.ts:2015`；`cmdExplain` `cli/cfiwv.ts:3370` |
| `g-cli-authoring`（mod-cli） | `cmdMapScaffold` `cli/cfiwv.ts:1933`；`cmdCodeMap` `cli/cfiwv.ts:3126`；`cmdArch` `cli/cfiwv.ts:3170` |
| `g-agent`（mod-cli） | `cmdSkill` `cli/cfiwv.ts:3515`；`cmdContext` `cli/cfiwv.ts:3609`；`installSkills` `src/core/skills.ts:233`；`buildNodeContext` `src/mcp/nodeContext.ts:600`；`writeSelection` `src/mcp/selection.ts:273` |

## 边（59 条；按模块对聚合看结构）

**跨模块 10 对 / 26 条**（由 `.cfiwv/groups.yaml` 的 L0 边聚合；渲染图括号内即此计数，10 行合计 26）：

| 模块对 | L0 边数 | 语义摘要 | 代码依据（例） |
|---|---:|---|---|
| host → lang | 3 | 语言适配：CodeLens 选适配器、接入时解析光标 | `src/codeLens.ts:41`；`src/canvasPanel.ts:272,303-322,665`；`src/lang/cpp.ts:16`；`src/lang/typescript.ts:97` |
| host → canvas | 4 | 读合并真源、取当前层模型、建组/属性写盘、解释请求 | `src/canvasPanel.ts:383`（`loadMapDoc`）、`:874`+`:708`（`buildCanvasModel`）、`:993,1024,1066`（`saveGroups`）、`:1086`（`explain`） |
| host → render | 1 | postMessage 投递 CanvasModel | `src/canvasPanel.ts:881`；`media/canvas/app.jsx:296` 订阅 |
| host → design | 1 | 宿主侧 YAML 诊断复用同一 schema | `src/mapDiagnostics.ts:29`（`validateMapFiles`） |
| host → cli（g-agent） | 1 | 选区写 `ai-selection.json`，供 agent `context` 读取 | `src/canvasPanel.ts:564,1167-1177`；`src/mcp/selection.ts:273` |
| canvas → render | 1 | `ViewSpec` 交给 SVG 图栏绘制 | `src/canvasPanel.ts:1543`；`media/canvas/viewDock.jsx:290` |
| design → canvas | 3 | 门禁读模型/场景；doctor 读合并真源 | `src/core/canvasCheck.ts:671,1070`；`src/core/mapDoctor.ts:159` |
| cli → design | 7 | doctor/relocate/alias apply/门禁/节点起草/目录校验/架构文档 | `cli/cfiwv.ts:669,927,1787,2015,1933,3126,3170` 对应调用/分派；`src/core/scaffold.ts:129`、`codeMap.ts:168`、`archDoc.ts:129` |
| cli → facts | 3 | loadFacts 取 IR、map scaffold 取 IR、explain 读静态证据 | `cli/cfiwv.ts:478-527,1934,2256,3387,3447`；`src/core/facts.ts:42`、`staticGraph.ts:39` |
| cli → canvas | 2 | W/I 分组投影；现象解释 | `cli/cfiwv.ts:2254`（`projectGroupsForRoot`）、`:3465`（`explain`） |

**模块内 33 条 = 同 L1 22 条 + 同 L2 跨 L1 11 条**（不改变 L2 间依赖；独立脚本按展开后的图分类）：

- **同 L1（22）**：
  - `mod-host`：`activate→provideCodeLenses`、`activate→registerMapDiagnostics`（`g-host-entry`）；`show→reload→post`（`g-host-panel`）
  - `mod-lang`：`forDocument→detectByFile`（`g-lang-registry`）
  - `mod-facts`：`buildFacts→scanFiles`（`g-facts-source`）；`parseSource→buildGraph`、`buildGraph→buildIR`、`buildIR→projectIR`（`g-facts-graph`）
  - `mod-canvas`：`buildCanvasModel→buildLiftIndex`（`g-map-core`）；`validateViews→projectView`（`g-scene-views`；校验调用点 `src/canvasPanel.ts:807,1507`，投影调用点 `:1543`）
  - `mod-design`：`validateCodeMap→planScaffold→applyScaffold`（`g-design-build`）；`runCanvasCheck→designIssues`（`g-design-verify`，`src/core/canvasCheck.ts:1052`）
  - `mod-render`：`buildFlowEdges→routeCrossBand`（`g-render-flow`）；`App→ViewDock→ViewSvg`（`g-render-panels`）
  - `mod-cli`：`main→cmdMap`、`main→cmdExplain`、`cmdMap→cmdMapCheck`（`g-cli-query`）；`cmdSkill→installSkills`、`cmdContext→buildNodeContext`（`g-agent`）
- **同 L2 跨 L1（11）**：
  - `mod-host` 2：`activate→show`、`activate→attachFromEditor`（entry→panel）
  - `mod-lang` 1：`typescript.resolveAt→symbolId`（resolve→registry）
  - `mod-facts` 1：`buildFacts→parseSource`（source→graph，经 `support.parse`）
  - `mod-render` 2：`App→buildFlowNodes`、`App→buildFlowEdges`（panels→flow）
  - `mod-cli` 5：`main→cmdArch`、`main→cmdCodeMap`、`cmdMap→cmdMapScaffold`（query→authoring）；`main→cmdSkill`、`main→cmdContext`（query→agent）

代码依据举例：`src/core/facts.ts:65,127,137,157`；`src/graph/builder.ts:89,97`；`src/core/project.ts:788`；`cli/cfiwv.ts:2257`；`src/canvasPanel.ts:733,1543`；`cli/cfiwv.ts:3130-3134`；`src/core/canvasCheck.ts:1052`；`media/canvas/app.jsx:396-397,2091`；`media/canvas/model.js:1095`；`media/canvas/viewDock.jsx:290`；`cli/cfiwv.ts:3690-3718,2160-2229,1937,3186,3465,3539,3665`。

**注意**：`.cfiwv/groups.yaml` 中**没有** `facts → canvas` 的运行时直接边——这是真实的架构边界：静态事实表（`src/parser`、`src/graph`、`src/core/{facts,ir,project}`）与画布真源（`groups.yaml`/`canvasModel`）彼此独立；两者只在 CLI/宿主层由 `loadFacts` 与 `projectIR`/`explain` 组合；`explain` 的离线证据经 `loadStaticGraph` 只读注入，不写回图。`src/core/staticGraph.ts:8` 仅 `import type { CanvasModel }`，`normalizeStaticEvidence` 由宿主/CLI 调用，所以不是运行时依赖。

## unknowns（给不出证据 / 未验证）

- **本图在画布里的真实截图 / 人工视觉未做**：未对这张图跑 `canvas-shot.mjs`；WSL 无直接浏览器，`node test/run.js` 的浏览器检查（`canvas-smoke` / `interaction-smoke` / `canvas-geometry`）经 Windows node + Edge 对**测试夹具**运行，不等于本图的视觉/交互验收。本次 `cfiwv-architecture.png|svg` 仍是 Graphviz 渲染，不是 CFIWV 画布截图。
- **`ALIAS-HINT`**：原 11 条提示来自 checker 未查 `aliases.yaml`；2026-12-19 修复为“已建别名的 id 不再提示”，当前 `map check` 只剩 `DRIFT-UNSTAMPED` 1 条 warn（旧回执保留为历史）。`DRIFT-UNSTAMPED` 见下。
- **未盖 `verified_at` 基线章**：工作树有开始前就存在的未提交源码改动（`cli/cfiwv.ts`、`src/core/codeMap.ts`、`media/canvas/viewRender.jsx` 等），本轮也未提交；`--stamp` 会把当前脏树的核对基线记成 HEAD，容易被误读为“已对某提交核对”。因此只报告 `DRIFT-UNSTAMPED`，不盖假章；提交后如认可，再跑 `cfiwv map check --stamp`。
- **行号对当前工作树**：59 个 `file:line` 已过 `--verify-lines`（59/59，精确行）与 `canvas-line-check.cjs`（59/59 命中），并人工抽验；两者 2026-12-19 起共用 `lineVerify`，偏一行就是 `FAIL LINE-WRONG`（旧 ±10 容差会假通过）。仍是“该行含短名”的启发式（重载/同名/跨行需人工），`line` 以当前工作树为准（代码改动后已同步；若再改代码会漂移）。
- **未纳入映射的设施**：`test/`、`scripts/`、`tools/`、`docs/` 属验证/构建/文档设施，不画成运行时 L2；`scripts/canvas-check.cjs` 现在只是 `src/core/canvasCheck` 的 30 行薄包装并随全量测试执行；`canvas-bands-suggest.cjs` 等其余旧脚本仍独立（简化候选见 `docs/32-tooling-fixes.md`）。`docs/30-architecture-workbench/CodeTrail.html` 与未接入扩展的 `cfiwv-understand` / `cfiwv-realize` 提示词是离线原型/未接入，未作为运行时模块。
- **`src/mcp/` 命名**：MCP server 已退役，但 `src/mcp/{selection,nodeContext,edgeContext}.ts` 仍是 CLI `context` 与选区落盘的纯 Node 实现；图中按“Agent 上下文/技能分发”归 `mod-cli/g-agent`，不代表 MCP 协议仍存在。
- **`mod-facts` 与 `mod-canvas` 没有运行时直接边**：不是漏边，见上「注意」。`src/core/staticGraph.ts:8` 仅 `import type { CanvasModel }`，`normalizeStaticEvidence` 由宿主/CLI 调用；静态图在 `cfiwv index` 建事实表时只写 `.cfiwv/graph.json` 缓存；画布真源只通过手工接入 `groups.yaml` 写入。
- **`canvas-metrics` 尚无历史基线**：L2 `crossings 1 / label overlaps 0 / band hits 0`，L1 `crossings 12 / label overlaps 0 / band hits 0`；这是首次测量，只能作为后续基线，不是“通过/不通过”阈值。
- **代表性省略边（不是假边）**：为保持图可读，真实但未接入的代表边包括 `onMessage→loadStaticGraph`（`src/canvasPanel.ts:1080`，宿主 explain 的离线证据）、`activate→detectByFile`（`src/extension.ts:60`，状态栏支持判断）、`canvasPanel→buildNodeContext`（`src/canvasPanel.ts:585`）、`cmdArch→cmdCodeMap`（`cli/cfiwv.ts:3172`）等；按 skill「边是骨架，不是全量调用图」接受。若补 `host→facts`，需重算跨模块/模块内计数与图。
- **`docs/arch/*` 仍是旧 5 模块生成物**：`cfiwv arch doc` 未在本轮重跑；它在范围外、未作为输入，新图真源是 `.cfiwv/groups.yaml`；验收后可重跑 `cfiwv arch doc` 刷新。`docs/16-phenomenon-workflow.md` 与 `docs/explain/workflow.json` 已同步为新图的 9 步接入链。
- **本地状态 `.cfiwv/local/` 与 `~/.cfiwv/ai-selection.json`（保留，不删；并发画布状态）**：本机并发画布在 23:15–00:31 把 `.cfiwv/local/layout.json` 从 10 键改到 24 键，`ai-selection` 的 sym 从 `validateCodeMap` 变为空（level 1）。按代码写 `local/` 的只有宿主画布/选区与 rename/CRUD（`src/canvasPanel.ts:1287`、`src/core/mapEditor.ts:193`、`src/core/mapDoctor.ts:466`）；本轮写图/校验/测试命令不写 local。`map doctor --root .` 自 2026-12-19 起把图数据与 local 分两行：`cfiwv map doctor — 23 groups, 59 edges` + `  local 24 layout keys · 0 visible refs · 0 scene refs（.cfiwv/local/，gitignored；本机画布状态，不参与图一致性）`；`ok: 跨文件引用一致`。键数随本机画布操作变化，不属图数据；`.gitignore` 忽略 `**/.cfiwv/local/`。
<!-- facts:end -->

## 回改记录

- 初始（S2/S3 合并落盘）即定 7 个 L2、16 个 L1、59 个代表 L0；没有发生 L2 边界回改。
- 写入后 3 处修正：
  1. `activate` 行号 `38 → 37`：`canvas-line-check.cjs` 精确命中检查发现第 38 行是函数体第一句，不是声明行；`--verify-lines` 因 ±10 容差仍报 59/59（不能单独信它）。
  2. 为每个 `symbols` 补显式 `file:`：`canvas-line-check.cjs` 不派生 file，缺省会把 59 条都判成“缺 file/line”；补后 59/59。loader 本来会从 id 派生，所以 `map check --verify-lines` 之前已通过。
  3. 为 11 个高频 id 建 `.cfiwv/aliases.yaml`，并在 nodes/members/edges 中用 `$name`；`symbols` 键保留全 id 以兼容 `canvas-line-check`。`ALIAS-HINT` 仍出现（按展开后引用数统计），已在此说明。
- 首轮未改源码、未恢复旧 `.cfiwv/scenes.yaml`、`views.yaml`、`code-map.yaml`（工作树原有删除状态保持）。**2026-12-19 工具修复**改了工具源码（见上），图结构/节点/边未变，但 `cli/cfiwv.ts` 与 `src/core/canvasCheck.ts` 的声明行发生位移：59 个 `file:line` 已同步重新核对（`map check --verify-lines` 59/59 精确通过）。
- **S4 独立审核后修正（review.md 的 MF1–MF4）**：
  - MF1：跨模块计数 `28→26`、模块内 `31→33`（同 L1 22 + 同 L2 跨 L1 11）；“模块内”清单改为只列模块内边，不再混入跨模块边。
  - MF2：保留并发留下的本机 `.cfiwv/local/` 与 `~/.cfiwv/ai-selection.json`，不改数据；如实记录 `map doctor` 与来源判断，删除“已清理/0 键”的错误陈述。
  - MF3：`g-cli-query` 标题改为“CLI 入口与 map 子命令分派”、描述覆盖查询/校验/编写/投影；`cmdMap` label 改为“map 子命令分派”、note 补 doctor/schema/CRUD/scaffold/check/drift 与写面；同步 facts:30/57。
  - MF4：`buildGraph` note 改为“先标 uncertain，IR 再转 needs-review”；`cmdArch` note 补 `--check` 生成物漂移 exit 1（模板缺失只提示）的失败边界；`mod-render` 描述精确为“数据只来自消息模型（复用纯投影 helper）”；`alias apply` 边 label 改为“经 cmdMapAlias”。
- **S4 复核后修正（MF-R1/MF-R2）**：`cmdArch` note 精确为“`--check` 有生成物漂移时 exit 1（模板缺失只提示）”；facts 边依据改为 `planMapScaffold` 调用行（当时 `cli/cfiwv.ts:1937`，旧文写 `1940→1864`）；`mod-render` 表格措辞同步；新增 `.cfiwv/edge-audit.txt`（独立分类脚本输出）便于复现 26/22/11。
- **2026-12-19 工具修复（docs/32）后同步**：`map facts` 自动区块写入本文件与 `docs/31`（`map facts --check` 均通过）；行号引用已按代码位移映射（`cli/cfiwv.ts` 的 9 个 L0 全部重新定位；`canvasCheck.ts:187`）；`canvas-check.cjs`→薄包装、`canvas-line-check.cjs`→共用 `lineVerify` 精确行、`--verify-lines` 精确行并 FAIL `LINE-WRONG`；`cfiwv doctor`/`map doctor` 的 local 分离；`map overview` 零依赖总览。

## 运行记录（最后一次）

- 工作目录 `<repo>`；`node out/cli/cfiwv.js ...`
- `cfiwv doctor --root .` → graphviz `missing`、browser `Edge`（`msedge.exe`）、git `dirty`、`map groups.yaml: 7 L2 · 16 L1 · 59 L0 · 59 edges · unstamped`、`local layout 24 keys`、`aliases 11`；exit 0
- `map doctor --root .` → 首行 `cfiwv map doctor — 23 groups, 59 edges`；第二行 `local 24 layout keys · 0 visible refs · 0 scene refs（... gitignored ...）`；`ok: 跨文件引用一致`，exit 0 → `.cfiwv/map-doctor.txt`
- `map schema --root .` → `ok: .cfiwv/*.yaml 都符合 schema`，exit 0 → `.cfiwv/map-schema.txt`
- `map check --root . --code .` → `canvas map OK`，exit 0；`ok nodes 59 · groups 23 · edges 59`；`ok levels L0 59 · L1 16 · L2 7 · depth 2`；`ok framework bands host:2 · feature:4 · support:1`；`ok size 中（medium，228 源文件）`；warnings 1 = `DRIFT-UNSTAMPED` → `.cfiwv/canvas-receipt-1.txt`
- `map check --root . --code . --verify-lines` → `ok verify-lines 59/59 通过（0 行号偏，0 找不到，0 文件缺）`，exit 0 → `.cfiwv/canvas-receipt-verify-lines.txt`
- `node scripts/canvas-line-check.cjs --root . --code .` → `checked 59 file:line · 0 mismatch`，exit 0 → `.cfiwv/canvas-line-check.txt`
- `map facts --root . --check .cfiwv/investigation.md` 与 `--check docs/31-architecture-map.md` → 均 `ok: map facts … match (59 nodes · 59 edges · 10 cross pairs)`，exit 0
- `map overview --root . --format mermaid` → 3 个 band、7 个模块、10 条模块边；`--format json` 可读
- `node scripts/canvas-metrics.cjs --root . --level 2` → `crossings 1 · label overlaps 0 · band hits 0`（nodes 7 / edges 10 / bands 3）；`--level 1` → `crossings 12 · 0 · 0`（nodes 16 / edges 24 / bands 7）
- `map model-dump --root . --level 2` → 7 nodes / 10 edges；`map --layer W --format mermaid` 10 条聚合边，与上表 10 个模块对一致；`.cfiwv/edge-audit.txt` 为展开后图的独立分类（cross 26 / internal 33 = sameL1 22 + crossL1 11）
- `node test/run.js`：最终 **all 85 checks passed**（含 `canvas-smoke`、`interaction-smoke 47/47`、`canvas-geometry`；中途一轮曾出现 2–3 项 dock 关闭高度时序波动，重跑恢复，未改 canvas 代码）；`npm run typecheck` exit 0
- `sha256sum .cfiwv/groups.yaml .cfiwv/aliases.yaml`：`b2f44c4a4abdd603b5ee8ddcfdbbe00768bd0e83e7258d3277a5daafb127b449` / `58d92d843bd7fbe787e245fd404a10382f516c0ca43670456c1527c4dc32fe65`
- 警告逐条解释：当前仅 `DRIFT-UNSTAMPED`（未盖章，见 unknowns）；`ALIAS-HINT` 已由 2026-12-19 修复消除（旧 11 条为历史）。
