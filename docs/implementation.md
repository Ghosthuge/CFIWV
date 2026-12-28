# 实现方案：设计辅助 与 从代码到架构

> 面向维护者与协作者：讲**当前实现如何跑起来**，不替代 [使用手册](usage.md) 与 [协作台](workbench.md)。流程规则的真源在 [cfiwv-design](../skills/cfiwv-design/SKILL.md) 与 [cfiwv-architecture](../skills/cfiwv-architecture/SKILL.md)。

## 一句话

两条路共用一份 `.cfiwv/groups.yaml` 和同一套纯 Node core（`src/core/`，不依赖 `vscode`）：

- **设计辅助**：先有目标/需求，把 L2 模块、L1 构件、契约、依赖与验收目标写成**设计态**图（`mode: design`），经提案与门禁后产出目录分配、代码骨架和架构文档；代码实现后再补 L0 证据。
- **从代码到理解架构**：把真实函数**显式接入**画布，配上手工/Agent 绘制的分组、边与理由，落入**证据态** `groups.yaml`；再由模型投影、校验与导读/场景把图变成能核对的解释。

```text
设计辅助：
目标/需求 ──提案+单步范围校验──▶ groups.yaml(mode: design)
                                      │
                     code-map.yaml ──▶ 门禁/文档/骨架 ──▶ 实现后补 L0 证据
                                                              │
                                                              ▼
从代码到架构：                                       groups.yaml(证据态)
光标/选区 ─适配器─▶ 代码函数接入(node+symbol)；手动 ID ─▶ 空节点锚点 ─▶ 画布编辑/分组/拉边 ─▶ 真源合并读取
                                （可选：C/C++ 静态事实 IR 只读佐证）    │
                                                                      ▼
                                      canvasModel/投影/校验/explain/场景播放
```

两条路的边界是**同一个文件上的 `mode`**，不是两套数据：设计态只允许描述意图，不写 `file:line`；实现后删掉 `mode`、补 L0 证据，即转证据态。

---

## 一、设计辅助如何实现

### 1.1 设计数据直接长在真源上

没有单独的“设计数据库”。设计辅助就是把结构化字段写进 `.cfiwv/groups.yaml`（以及可选的 `.cfiwv/code-map.yaml`），由同一套 loader 读回：

| 关注点 | 落在哪 | 关键字段 / 校验 |
|---|---|---|
| 整张图是什么状态 | `groups.yaml` 顶层 `mode` | `mode: design` 时启用设计规则、放宽 L0 完整性与预算 |
| 需求与验收 | 顶层 `requirements:` | `id/text/type/priority/acceptance/status`；`--check` 报 `REQ-SHAPE` / `REQ-DUP` / `REQ-UNMAPPED` 等 |
| 决策记录 | 顶层 `decisions:` | `id/title/context/decision/alternatives/consequences/status`；`ADR-*` |
| 模块边界 | L2 组 | `description`（职责）、`interfaces`（对外接口）、`nonGoals`（不做的事）、`band`/`layer`、`satisfies`（负责的需求）、`status` |
| 构件契约 | L1 组 | `contract`（输入→输出/失败行为）、`status` |
| 关系 | `edges:` | `label`、`rationale`（为什么需要这条依赖）；证据态另有 `kind`/`evidence` |
| 进度声明 | L1/L2 `status` | `design` / `impl` / `verified`；与是否有 `file:line` 交叉提示 |
| 目录分配 | `.cfiwv/code-map.yaml` | `schema: cfiwv-codemap/1`、`layout`、`modules[{id,dir,files,entry,lang}]` |
| 知识卡与路径（可选） | `knowledge:` | `concepts` / `links` / `paths`，与模块/构件共用同一份模型 |

注意：**设计态不写 L0 证据**。带 `file`/`line` 的设计态节点会被 `DESIGN-HAS-EVIDENCE` 报 error；设计依据（如项目自带文档的出处）写在 L2 `description` 里（见 cfiwv-design D1）。

### 1.2 人在环的提案模型（单步补图与审提案）

协作台的“向 AI 说目标 / 单步补图”不是自动改图，而是**对话 → 摘要核对 → 一次原子写入**。设计和审核仍作为内部状态保留，不再要求用户切换页面：

1. **视图模型**：`src/core/workbench.ts` 的 `workbenchModel(doc)` 把真源折成 UI/CLI 需要的纯数据（组、分区、需求、决策、边、函数、知识卡），并附上 `revision = sha256(JSON.stringify(doc))`；`framework` 字段复用 `mapFactsForDoc`。
2. **单步范围**：`src/core/increment.ts` 定义“本轮意图” `intent` 与锚点 `anchor`：
   - `availableIntents(data, anchor)` 规定锚点类型允许哪些意图（空锚点可 `module` / `concept`；L2 模块可 `component` / `goal` / `link` / `concept`；函数可 `path` / `concept` / `link`；知识卡可 `basis` / `concept` / `link` 等）。
   - `selectionRequest` 将对象、方向和当前步骤填入 DSH。详细的操作约束写入 `.cfiwv/local/proposals/<replyId>.md`。用户发送后，普通问题由聊天回答，明确要求修改时才由 agent 按说明写入同名 JSON 文件。
   - `proposalScope` 根据返回的操作和原始选区决定允许的单步范围。连线只允许增加引用两端的卡，保存时再检查方向。

   - `checkStep(data, scope, actions)` 在预览和采纳前都再校验一次：只能提交本轮一个操作（`basis` 允许“新建依据卡 + reference”，`module` 允许附带一个 `goal`），字段里的 `module`/`sym`/`refs` 必须锚定当前对象，不能夹带其他对象。
3. **写入事务**：`acceptProposal(root, expectedRevision, actions, scope)`：
   - 重新读盘；YAML/片段组合有问题直接拒绝；
   - 校验 `expectedRevision === revisionOf(doc)`，防止基于旧图采纳；
   - 有 `scope` 时再跑 `checkStep`；
   - 逐项执行 op（`goal` / `decision` / `module` / `component` / `status` / `concept` / `reviseConcept` / `reference` / `move` / `link` / `path` / `revisePath` / `review` / `remove*`），每项都做字段、id、重名、引用、范围和形状校验；`status: verified` 要求组内已有带 `file` 的符号；路径绑定源文件内容哈希并核对行号；**属于 fragment 的组只能在其源文件改**（`find()` 拒绝跨边界写）；
   - 若图原为空且第一次写入组，自动补 `mode: design`；
   - 写入前执行 `knowledgeIssues` 回归检查，不允许让引用错误变多；最后经 `replaceCanvasDoc` **只写主文件一次**（临时文件 + rename）；
   - UI 把这次采纳视为一步可撤销编辑（宿主 `EDIT_MESSAGES` 包含 `acceptProposal`，撤销走快照恢复）。
4. **UI 与宿主消息**　`propose` 先准备本轮说明和监听，再尝试 `dsh.prefillPrompt`。当前 DSH Coding 扩展没有该命令时，回退为剪贴板 + `dsh.openSidebar`（由用户粘贴发送）；未检测到 DSH 扩展时只写剪贴板。宿主读取稳定的回复文件并发出 `stepReply`，前端只接收当前请求号并展示预览。`cancelStep`、新请求、面板关闭和 15 分钟超时会清理当前监听和说明。迟到的旧回复不参与本轮采纳。

5. **批量审核 / 手动导入**：不限定单步范围的 JSON 数组走同一个 `acceptProposal`，只是不传 `scope`；逐项勾选后一次写入。

> 校验的“防越权”在 `checkStep` 与 `acceptProposal` 里，而不是只靠提示词。解释是否正确、推导是否成立仍需人判断。

### 1.3 设计态门禁

`src/core/designRules.ts` 的 `designIssues(doc)` 只在 `isDesignMode(doc)`（`mode === 'design'`）时返回规则；证据态返回空：

- 缺失类（warn）：L2 缺 `description` / `interfaces` / `nonGoals`；L1 缺 `contract`；组间边缺 `rationale`。对应 `DESIGN-NO-*`。
- 结构质量（warn）：模块依赖环 `DESIGN-CYCLE`、孤立模块 `DESIGN-ORPHAN`、扇入/扇出过大 `DESIGN-FAN`。
- 证据隔离（error）：未被实现状态标记的节点带 `file`/`line` → `DESIGN-HAS-EVIDENCE`。

需求/决策的规则在 `src/core/requirements.ts`（形状 `REQ-SHAPE`/`ADR-*`，覆盖关系 `REQ-UNKNOWN` / `REQ-NO-ACCEPTANCE` / `REQ-UNMAPPED` / `REQ-NOT-L2` / `MODULE-NO-DRIVER`），由 `canvasCheck.ts` 在 `map check` 中统一输出（`--json` 带 `code/severity/where/fix`）。

`src/core/canvasCheck.ts` 用 `DESIGN = isDesignMode(doc)` 切换严格度：

- 设计态放宽证据态要求：不要求节点有 `file`、不要求 `SYMBOL-NOTE`/`GROUP-DESCRIPTION`、不要求每个接入符号都有唯一 L1 归属、跳过 L0/边的预算检查；但坏 YAML（`GROUPS-PARSE-ERROR`）、缺文件/空图（`GROUPS-MISSING`/`GROUPS-EMPTY`）、组层级/分带/重名等结构问题仍是硬失败。
- `cfiwv map doctor` 另由 `cli/cfiwv.ts` 追加 `designIssues` 与 `groupStatusIssues` 的输出、打印 `mode: design` 和状态计数；`doctor` 本身负责跨文件引用/片段/本机状态一致性，`schemaCheck`（`map schema`）负责 YAML 对 JSON Schema。

### 1.4 从设计到代码与文档

这一段的实现分三件独立工具，**都只读设计真源，不改设计真源**：

1. **目录分配**（`src/core/codeMap.ts`）
   - `loadCodeMap` 容错加载 `.cfiwv/code-map.yaml`；`validateCodeMap` 校验：路径是仓内相对路径、`modules[].id` 不重复、目录/文件类型不冲突且不跟随符号链接、一个目录只声明一次（共享 warn）、`entry` 必须列在 `files` 里或已存在、模块 id 最好对应 `groups.yaml` 的 L2 组（`MODULE-UNKNOWN-GROUP` warn）。所有目标先检查、后写入，避免半成品。
   - 语言表 `LANGS` 固定支持 cpp/c/ts/js/py（注释符 + 扩展名），新增语言只改注册表。
2. **代码骨架**（`codeMap.ts` 的 `planScaffold` / `applyScaffold`；入口 `cfiwv codemap scaffold`，`cfiwv arch scaffold` 是同一命令的别名，也支持协作台 `stub` 的**单文件**操作 `moduleStub`）
   - `planScaffold` 是纯函数：只建 `layout` 和模块目录、只对 `files` 列表生成不存在的桩文件，已有文件永不覆盖。桩文件头注释带上模块职责、对外接口、不做的事，以及每个 L1 的 `TODO: 构件 — 契约`。
   - `applyScaffold` 默认不写（CLI `--write` 才写），用 `wx` 创建文件，并把本次新建条目记到 `.cfiwv/scaffold.json` 清单，方便 `git status` 审核。错误存在时拒绝部分写入。
   - 单文件 `moduleStub`：要求已有 L2 模块与合法相对路径；若该模块已在 code-map 映射目录里，文件必须落在其下；预览与提交使用同一份生成内容比对，`wx` 不覆盖；不改 `code-map.yaml`。
3. **架构文档**（`src/core/archDoc.ts` 的 `buildArchDoc` / `writeArchDoc`；入口 `cfiwv arch doc [--out docs/arch] [--check]`）
   - 生成文件（`README.md`、`02-building-blocks.md`、`05-code-map.md`、`modules/<id>.md`，以及有数据时的 `06-requirements.md`、`07-decisions.md`）整份重写并带生成标注；内容来自 `groups.yaml` + `code-map.yaml` + `requirements`/`decisions`。需求矩阵会明确写出“未覆盖”与悬空 `satisfies`。
   - 手写文件（`01-context.md`、`03-runtime.md`、`04-decisions/README.md`）只在缺失时从模板创建，永不覆盖。
   - `--check` 只比较不写：生成物内容漂移、生成物孤儿文件、手写模板缺失分别报 `DRIFT` / `ORPHAN` / `MISSING`，有漂移时退出码 1；正常写入时会清理不再生成的旧生成物。

### 1.5 设计与证据的切换、以及并行下探

- 设计态 → 证据态：删掉（或改写掉）顶层 `mode: design`（没有 `mode` 即证据态），把接入函数的 L0 `file`/`line`/`note` 补齐；此时 `canvasCheck` 的 `SYMBOL-NO-FILE`/`OWNER-MISSING`/`SYMBOL-NOTE`/`GROUP-DESCRIPTION` 等证据要求全部生效。`cfiwv-design` 的 D0–D6 与 `cfiwv-architecture` 的 S0–S6 共用同一份图，不各画一张。
- `mode` 是**整文件**粒度，不能“上层设计态、下层证据态”混写。多人/多模块并行时用 `includes:`：主 `groups.yaml` 只留顶层字段与 L2 框架，`.cfiwv/maps/<模块>.yaml` 由各 owner 维护（`schema: cfiwv-fragment/1`，无 `scenes`）。
- loader（`groups.ts` 的 `loadMapDoc`）深度优先合并主文件与片段，**所有 id 全局唯一**，重复 id 是 error；返回 `sources` 记录每个 id 来自哪个文件，检查器/doctor 能报来源，写入器据此只写主文件或对应片段，绝不把片段内容复制进主文件。

---

## 二、从代码到理解架构如何实现

### 2.1 进入画布的路径：显式接入 + 显式绘制

画布**不自动**从解析结果灌图；没有接入的函数不会被画出（`canvasPanel.ts` 头部约定）。接入一个函数的链路：

1. 入口：状态栏「⊕ 接入画布」、CodeLens、`Ctrl+Alt+J`、右键菜单，都落到 `CanvasPanel.attachFromEditor()`；CodeLens 的 `AttachTarget` 落到 `attachAt()`。
2. 解析光标：
   - `src/lang/registry.ts` 的 `forDocument(document)` 先按 `languageId`、再按扩展名选适配器（内置 C/C++、TS/JS、Python；扩展可在运行时 `registerLanguage` 注册）。语言适配器只回答“光标下是什么”，不解析整个工程。
   - 光标在调用/标识符上时，`focus.ts` 的 `definitionAt` 尝试跳到定义文件，再解析定义所在函数；否则解析光标所在函数。C++ 适配器（`src/cppTarget.ts`）先信编辑器 DocumentSymbol，再在 provider 未就绪时用定义行/花括号文本兜底；TypeScript（`src/lang/typescript.ts`）只信 provider（含箭头函数绑定），Python 走标准 symbol provider（`symbolSupport`）。失败明确返回 reason，不编造符号；无适配器的文本/Markdown 选区走知识卡提取（`objectAt` / `captureKnowledge`）。
3. 规范符号 id：由 `src/lang/symbols.ts`（`symbolId`）按 `kind:相对路径:限定名` 生成，`src/core/sym.ts` 负责解析/拆分；`FocusInfo` 同时带 `label`、`qname`、`className`、`file`、`line`。
4. 写入真源：`attachFocus()` 调 `addNode` + `updateAnnotation`（`groups.ts` 的原子写函数）把节点和注解写进 `.cfiwv/groups.yaml`，随后 `reload()` 读回、建模、发给 webview。
5. 画布上的分组、连边、改属性全部走宿主消息 → `src/core/mapEditor.ts` / `groups.ts` 的原子变更函数 → `updateCanvasDoc` 写主文件（临时文件 + rename）→ `reload()`。边的 `kind: confirmed` 需要可核对的 `evidence`（`path:line`）；画布写入都进入宿主撤销栈（上限 50 步）。

### 2.2 静态事实层（C/C++，可选输入）

静态事实层是独立于画布的只读证据管线，供 `cfiwv index` / `ir` / `map --layer F|C` / `explain --static` / `map scaffold` 使用：

1. `src/core/facts.ts` 的 `buildFacts`：读 `.cfiwv/config.yaml` → `src/core/scan.ts` 的 `scanFiles`（include/exclude glob、`.gitignore` 规则、跳过符号链接、确定排序、`maxFiles` 截断与告警）→ `computeStamps`/增量复用（size+mtime + 文件哈希，git dirty 也触发重解析）→ 适配器 `support.parse` → `support.buildGraph` → 可选 `.cfiwv/modules.yaml` → `buildIR`。
2. 解析与建图：`src/parser/` 用 tree-sitter 解析 C/C++（`src/parser/index.ts`、`extract.ts`、`loader.ts`），`src/graph/builder.ts` 建目录/文件/函数/类型/字段节点，并按“同文件→直接/传递 include→全局唯一同名”解析调用/包含/类型使用/继承边；解析不到唯一目标的调用标 `uncertain`。语言相关词汇通过 `StaticVocab` 注入，core 不硬编码语言。
3. IR（`src/core/ir.ts` 的 `buildIR`，`cfiwv-map/1`）：把图折成符号级事实表，带层标记（module→W、callable→F、其他→C）、节点 kind、模块归属、边的 `confidence`、证据标签、`unknowns`（泛型噪声、外部符号、第三方、仅按名解析、未解析文件等）和统计。**没有 `.cfiwv/modules.yaml` 时 IR 不发明模块**；`W/I` 层以 `groups.yaml` 绘制的组为准，不拿目录名猜模块（`src/core/groupProjection.ts` 的 `projectGroupsForRoot` 直接投影绘制组）。
4. 静态层不写画布：`map scaffold`（`src/core/scaffold.ts`）只把 IR 中的候选函数**起草**进 `groups.yaml` 的 `nodes/symbols`（机械的一半：id、file、line、kind），不写 label/note/groups/边，除非显式 `--edges` 且边为高置信；`confidence: needs-review` 的调用边只计数不落图，草拟边只带 `evidence` 站名、不替人写 `kind: confirmed`。它支持 `--fragment` 只写某个 `.cfiwv/maps/*.yaml`，只增不删、不覆盖已有值。
5. 离线静态调用证据：`src/core/staticGraph.ts` 读取 `cfiwv-callgraph/1`（`npm run static` / `tools/extract-calls.js` 产出的 `.cfiwv/static/callgraph.json`），只接受两端都已在画布上的边，其余计入 `unattachedEdges`；`explain --static` 把它作为只读佐证，不写回图。

### 2.3 真源合并、模型与投影

1. **真源读取**：`src/core/groups.ts` 的 `loadMapDoc(root)` 读取 `.cfiwv/groups.yaml`，展开 `aliases.yaml` 的 `$短名`，按 `includes:` 合并 fragment，返回 `doc`、`sources`（每个 id 来自哪个文件）、`fragments`、`errors`/`warnings`。片段里的 `scenes` 被拒绝（`FRAGMENT-SCENES`），同名 id 冲突报 error，重复边只报 warn 且先声明者生效。`mode`、`bands`、`requirements`、`decisions` 等顶层字段来自主文件。
2. **分层模型**：`src/core/canvasModel.ts` 的 `buildCanvasModel` 是纯函数：从 `nodes`/`groups`/`edges`/`symbols`/坐标/层号推导当前层节点（L0 函数、L1 构件、L2 模块）、祖先链、带归属、聚合边计数、颜色、摘要/折叠等；`canvasPanel.ts` 的 `reload()` 每次读盘后调用它并 `post` 给 webview。webview（`media/canvas/*`）只根据消息模型用 React Flow 渲染，不读磁盘、不解析源码。L0 的候选节点只取 `nodes` 与**代码符号**边端点：`group:` 边端点属于 L1/L2 关系，画布在 L0 不生成占位节点（否则会出现无 `file:line`、无归属、点不动的“未分组”方块）；L1/L2 仍显示这些组级边。
3. **抬升与投影**：
   - `src/core/lift.ts` 用 `buildLiftIndex` 把 L0 符号映射到各层祖先组；场景（`scenes.yaml`，v2 = 帧 frame + 步 step）始终按 L0 编写，播放时按当前层 `liftBeat`：符号抬到组、flow 对变成组间转移，只有该层真实存在的边才动画，否则只高亮或报不可抬升。
   - `src/core/views.ts` 校验 `views.yaml`：一张图是**同层节点子集**，只引用 `group:<id>` / 函数 id，不复制节点、不存坐标；`viewProject.ts` 生成 `ViewSpec` 供底部图栏绘制，`view from-frame` 可从场景帧提取图定义。
   - `src/core/groupProjection.ts` 把绘制的组按层级投影为 W/I 层：L0 符号端点按最近 box 祖先分组，组端点（`group:`）按同规则落到目标层 box；`groups.yaml` 的声明边一并投影（W 层直接映射，I 层把 L2 声明边映射到模块对，超出当前层/不存在的边跳过且不计入 ungrouped）；L0 跳转与声明边分列计数，标签形如 `3 declared edges + 2 jumps`。`mapFacts` / `mapOverview` 沿用同一口径（声明边与 L0 边分列）。
4. **讲解与分析**：
   - `src/core/explain.ts` 的 `explain` 从画布模型的一个锚点出发：BFS 建树、DFS 线性化为确定性步骤（`EXPLAIN_SCHEMA = cfiwv-explain/1`），每步带祖先链、边来源、代码位置，L1/L2 聚合引用步骤 id；`verifyExplain` 校验已存链路（节点存在、每跳有真实边、文件存在）。顺序是图遍历顺序，不代表运行时序。
   - `mapFacts.ts` 的 `mapFactsForDoc` 从 `groups.yaml` 计算唯一口径的计数（节点/边/符号、L1/L2、分带、每个模块的 L1/L0、跨模块模块对、模块内同 L1 / 跨 L1 拆分），`renderMapFactsMarkdown` 生成可嵌入文档的 `cfiwv-facts` 区块，`map facts --check` 比对是否漂移；`mapOverview.ts` 在同一份 facts 上零依赖地渲染 Mermaid 或 JSON 总览。它们只回答“图上有什么”，不判断图是否真实。
   - `workbenchModel` 另把知识卡引用图（`knowledgeGraph.ts` 的 `referenceIndex`/`referenceReport`）和 `relations`/`functions` 交给协作台做“多处引用/推导阅读/追问”。`map refs` 用 `knowledgeGraph.ts` 的 `mapReferenceReport`：组成员关系（group→member）与图边（from→to，to 被 from 使用）都算引用，group id 与函数符号都能查。

### 2.4 证据校验与一致性

证据态的门禁都在 `map check`（`canvasCheck.ts`）与 `map doctor`（`mapDoctor.ts`）：

- **行号核对**：`src/core/lineVerify.ts` 的 `verifyLines`（tier 1）读取 `--code` 指向的文件，要求 `file:line` 的**那一行**包含规范符号名中的短名；不在该行就是 `LINE-WRONG`/`LINE-MISSING`，建议最近匹配行但**不**因邻近行而放行。`--verify-lines` 由 `canvasCheck` 调用；`--code` 缺省会报 `FILE-CHECK-SKIPPED`。`verifyLines` 的 tier 2（IR 精确匹配）目前未实现，遇到会明确返回 `no-evidence` 而不是伪装通过。
- **结构与归属**：`canvasCheck` 校验节点与组重名、组成员存在与 `group:` 前缀、组层级推导（空组要写 `level`）、分带/层枚举（自定义 `bands:` 时用 `band`，否则 `layer`）、每个证据态符号恰好一个直接归属 L1（`OWNER-MISSING`/`OWNER-DUPLICATE`）、组描述与符号 note、边端点/自环/重复/`confirmed` 边缺 `evidence`（`EDGE-CONFIRMED-NO-EVIDENCE`）、L0 投影契约（L0 节点必须是带 `file:line` 的代码符号：`L0-NON-SYMBOL`/`L0-NO-FILE`）、L2 预算与标签宽度、需求/决策形状与覆盖，以及 `--strict` 下 warning 也算失败。
- **跨文件一致性**：`mapDoctor.ts` 的 `doctorMap` 检查合并组合（include 缺失/环/重复/路径/深度、fragment schema）、本机状态（`local/layout.json` 的陈旧键、`local/view.json` 与 `scenes.yaml` 的失效引用）、组状态与证据是否矛盾（`STATUS-*`）等；CLI 再追加设计规则和状态汇总。本机状态单列，不混入图一致性结论。
- **记录与漂移**：`--stamp` 可用 git HEAD 盖核对章，`map drift`/`collectDrift` 检查图引用的源码是否在 HEAD/工作树之后变化；脏树或未盖章给出 `DRIFT-UNSTAMPED` 等提示（提示，不等同于重新核对）。
- **格式门禁**：`map schema`（`schemaCheck.ts`）用 `media/schemas/*.json`（`scripts/emit-schemas.cjs` 生成）校验各 YAML 文件的键与形状；`map diff` 输出两版真源的差异；`map export --format json`（`buildMapSnapshot`）导出完整作者模型供评审/第三方。

---

## 三、两条路径的衔接与边界

| 问题 | 当前答案（实现） |
|---|---|
| 如何从设计图变成“能验证的图” | 删 `mode: design`，从编辑器 `Ctrl+Alt+J` 接入实现函数，补 `symbols[].file/line/note`，再跑 `map check --verify-lines`；设计态期间不预填 `file:line` |
| 静态分析能不能直接生成/改写架构图 | 不能。只读事实（IR、静态调用边）只在 `map scaffold` 草拟机械字段或 `explain --static` 佐证时被显式调用；画布只显示接入的函数与手绘边 |
| 设计辅助会不会自动改图/自动多轮 | 不会。提示词只预填/复制；`acceptProposal` 只写一次、校验失败整体拒绝；需要用户采纳后才进行下一轮 |
| 为什么设计门禁多为 warn | 设计是提案阶段：缺字段/环/孤岛是评审发现，先让人解释；唯一阻断性设计规则是设计态混入证据（`DESIGN-HAS-EVIDENCE`） |
| 证据态的硬要求 | 行号核对、单归属、描述/备注、边证据、预算、需求覆盖等均可在 `map check` 里硬失败 |
| 校验能证明什么 | `verifyLines` 只能证明“该行含短名”（同名/重载/声明行仍需人工）；`explain` 只证明图上的遍历链路；缺口必须写进 `unknowns`，不伪造 |
| 语言覆盖边界 | 静态事实表只覆盖 C/C++；TS/JS/Python 只有编辑器适配器（接入/跳转/CodeLens），无静态事实表；其他语言可注册适配器或手写 YAML，没有静态事实/跳转承诺 |
| 局部演进与并行 | fragment（`.cfiwv/maps/*.yaml`）让模块 owner 只写自己的文件；画布拒绝改写 fragment；CLI 的 `map symbol/node/group/edge/alias` 读合并视图（`loadMapDoc`）、写按 `--fragment` 落到 owner 文件（跨 owner 报错并提示目标文件，`group add-member` 自动路由到组所属片段）；`map rename`/`map relocate` 等工具负责跨文件改 id 与引用 |

## 关键代码索引

| 关注点 | 文件 / 入口 |
|---|---|
| 真源读写、include 合并、原子写 | `src/core/groups.ts`（`loadMapDoc`/`updateCanvasDoc`/`replaceCanvasDoc`/`updateFragmentDoc`） |
| 设计数据规则与需求覆盖 | `src/core/designRules.ts`、`src/core/requirements.ts`、`src/core/groups.ts`（`groupStatusIssues`） |
| 协作台模型、提案校验与原子采纳 | `src/core/workbench.ts`、`src/core/increment.ts`、`src/canvasPanel.ts`（`onMessage`/`acceptProposal`） |
| 目录分配、骨架、架构文档 | `src/core/codeMap.ts`、`src/core/archDoc.ts` |
| 语言适配与接入 | `src/lang/registry.ts`、`src/lang/typescript.ts`、`src/cppTarget.ts`、`src/lang/provider.ts`、`src/lang/focus.ts`、`src/lang/objects.ts`、`src/lang/symbols.ts` |
| 静态事实层 | `src/core/facts.ts`、`src/core/scan.ts`、`src/parser/*`、`src/graph/builder.ts`、`src/core/ir.ts`、`src/core/project.ts`、`src/core/staticGraph.ts`、`src/core/scaffold.ts` |
| 画布模型、抬升、投影 | `src/core/canvasModel.ts`（`buildCanvasModel`）、`src/core/lift.ts`、`src/core/groupProjection.ts`、`media/canvas/*` |
| 校验、事实、导读、场景/视图 | `src/core/canvasCheck.ts`、`src/core/mapDoctor.ts`、`src/core/schemaCheck.ts`、`src/core/lineVerify.ts`、`src/core/mapFacts.ts`、`src/core/mapOverview.ts`、`src/core/explain.ts`、`src/core/scenes2.ts`、`src/core/views.ts`、`src/core/viewProject.ts` |
| CLI 入口与命令分派 | `cli/cfiwv.ts`（`cmdMap` / `cmdCodeMap` / `cmdArch` / `cmdExplain` / `cmdMap.*` 等） |

常用核对命令：

```bash
cfiwv map check --root <项目> --code <项目> --verify-lines
cfiwv map doctor --root <项目>
cfiwv map schema --root <项目>
cfiwv map facts --root <项目> --check <文档>
cfiwv map overview --root <项目> --format mermaid
cfiwv codemap check --root <项目> && cfiwv arch doc --root <项目> --out docs/arch --check
```
