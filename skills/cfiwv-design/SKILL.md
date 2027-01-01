---
name: cfiwv-design
description: 先设计、后实现：在 CFIWV 画布上用「设计态」画一张还没有代码的架构图（L2 模块 / L1 构件 / 接口与边），用 `.cfiwv/code-map.yaml` 把模块分配到目录，再让 `cfiwv arch doc` 生成架构文档、`cfiwv arch scaffold` 生成代码骨架。用于用户说「先画架构再写代码、设计一个系统、生成架构文档、生成代码框架/骨架、模块怎么分目录」时。它不写业务实现；可以阅读 README、现有代码与目录做分析，但不去做代码级的 L0 取证图（那是 cfiwv-architecture 的事）。
---

# CFIWV 设计态（先画架构 → 文档 → 代码骨架）

一句话定位：**架构是自顶向下抽象出来的**。这张图先存在，代码后长出来；`groups.yaml` 描述"有哪些模块与构件"，`code-map.yaml` 描述"每个模块落在哪个目录"，文档与骨架都从这两份文件生成。

方向别搞反：项目自带的框架文档是顶层的**输入**（D1），`cfiwv arch doc` 生成的 `docs/arch` 是**输出**（D5）。

## 先做满足当前需求的最小设计

默认遵循 [按问题逐步补图](../shared/00-运行环境与命令速查.md)。先复用现有模块，必要时只提议一个负责模块和它的验收目标。用户选择继续后再补该模块的一个契约或一条依赖。单步提案只写本轮提案文件，不创建项目代码或地图文件，不自动搭建其他模块或生成骨架。以下 D0–D6 按需使用。

## 运行环境（先读）

见 `../shared/00-运行环境与命令速查.md`。关键点：
1. `<plugin>` = `cfiwv skill path` 的输出
2. checker 命令固定写 `<cfiwv> map check --root <target> --code <target>`
3. `<cfiwv>` = `cfiwv`（已安装）或 `node <plugin>/out/cli/cfiwv.js`
4. CLI 不在 PATH：`bash <plugin>/scripts/install-cli.sh`（默认 `/usr/local/bin/cfiwv`，`--dest` 可换）
5. skill 装给 agent：`cfiwv skill install --dest ~/.dsh/skills`（`--dest` 必填，命令不猜目录）

## 什么时候用

| 场景 | 走法 |
|---|---|
| 新系统，还没有代码 | 先确定一个可验收目标，明确要求整体设计时再走 D0 → D5 |
| 已有代码，但想重新划分/设计 | 先读项目自带的框架文档 + README、构建清单、入口（D1，含裁决表），再做设计态图；需要代码级证据时回 `cfiwv-architecture` S3 逐模块补 |
| 设计已落地、要证明图和代码一致 | 交 `cfiwv-architecture`：删 `mode: design`、补 L0 的 file:line、走 S3–S5 |
| 只想补文档/目录表 | D3 → D4 |
| 架构稳定，要讲解/演示 | 交 `cfiwv-scene` |

## D0 进入设计态

1. 画布已存在就打开它；没有就先建空图：

   ```bash
   # 最小设计态图：只写 L2，模块标题就是职责名
   cat > .cfiwv/groups.yaml <<'YAML'
   schema: cfiwv-groups/1
   mode: design
   summary: 一句话说清这个系统替谁解决什么问题
   nodes: []
   groups:
     - id: mod-entry
       title: 接入入口
       level: 2
       layer: host
       members: []
     - id: mod-core
       title: 编排核心
       level: 2
       layer: feature
       members: []
   edges: []
   YAML
   ```

2. `mode: design` 表示**设计态**：允许 L2/L1 没有 L0 成员、允许没有 `file:line`；
   反过来，设计态里写 `file:line` 是 error（`DESIGN-HAS-EVIDENCE`）。
   同一份 `groups.yaml` 在实现之后把 `mode` 删掉（或改成 `evidence`），补 L0 的 `file`/`line`/`note`，
   再走 `cfiwv-architecture` 的演进模式/S3–S5——**交付前别留 `mode: design`**。

## D0.5 需求 → 架构（先把需求/约束落成台账，再进 D1）

架构的输入是需求，不是目录。**需求台账是 D1 的输入**，放 `investigation.md`，不另造一份架构文档：

| 步 | 做什么 | 落在哪 | 命令/产物 |
|---|---|---|---|
| 1. 需求/约束 | 功能需求（谁要什么）、质量需求（性能/可用性/安全）、硬约束（语言/平台/协议/交付形态）；每条写验收口径 | `investigation.md` 的 requirements 表；模块可追溯时在 L2 `description` 写"依据：REQ-01" | 人工；`<cfiwv> map size-probe` / `vocab-probe` 只提供规模与术语 |
| 2. 模块 | 每条需求至少一个 L2 负责；每个模块能说出"为哪几条需求存在" | `groups.yaml` 的 L2 `description` / `interfaces` / `nonGoals`（`map group set <id> --desc --interfaces --nonGoals`） | D1 |
| 3. 接口/契约 | 别人只能通过什么用它；L1 写清输入→输出/失败 | L2 `interfaces`、L1 `contract` | D1/D2 |
| 4. 依赖 rationale | 每条 L2↔L2 边写"为什么需要这条依赖"；无理由边不画 | `edges[].label` + `edges[].rationale` | D3 |
| 5. 门禁 | 结构 + 预算 + 场景校验；能机读就留 JSON 回执 | `<cfiwv> map check --root . --code .`（`--json` 就绪时结构化） | D6 |
| 6. 评审件/文档 | 导出完整作者模型给评审或第三方渲染，再生成架构文档 | `map export --format json --out .cfiwv/exports/arch-model.json`、`map --format svg`（内置 SVG 渲染）、`arch doc` | D4.5/D5 |

**`requirements:` / `satisfies:`（当前 core 已支持）**：把功能/质量/硬约束写进顶层 `requirements:`（`id` / `text` /
`type` / `priority` / `acceptance`），L2 用 `satisfies: [REQ-…]` 声明谁负责；`map check` 会跑覆盖检查
（`REQ-SHAPE` / `REQ-DUP` / `REQ-UNKNOWN` / `REQ-UNMAPPED` / `REQ-NO-ACCEPTANCE` / `MODULE-NO-DRIVER`，
`--json` 回执带 `code/severity/where/fix`）。需求只能写在主 `groups.yaml`（fragment 里写是 `REQ-IN-FRAGMENT`）。
如果用的构建还没有这些字段（schema 报未知键），退回 `description` 写需求编号 + `investigation.md` 人工矩阵，
并在交付报告标注"人工核对"。

## D1 定 L2 模块（4–7 个，先别拆细）

**先分析，再划分**：先读 README、构建清单、入口、主要文件，写下这个系统到底有哪几件事；目录树、包名、现有命名都是**线索**，可以看、也可以用——目录恰好就是一个模块时直接用，不必硬拆。判据是职责，不是路径：每个模块都要能答出下面三件事。

**项目自带框架文档时，文档是顶层的第一依据**（README 的架构章节、`docs/`、ADR、架构图、构建目标清单、`CODEOWNERS`）。
每个 L2 候选都要标出**文档出处**：在 `description` 里另起一行写"依据：`docs/arch.md:42`"这种粒度，
粒度与代码取证一致——这样下探补证据时才能逐条核对文档和代码是否还一致。
（L2 组字段由 schema 固定；出处放 `description`/`interfaces`/`nonGoals`。）
例外：`docs/arch/` 下由 `cfiwv arch doc` 生成的那批**不是**输入，它们是本流程的产物，拿来当依据是循环论证。

**文档与代码冲突时怎么裁（按这张表，不要自己发明规则）**：

| 冲突 | 裁决 | 处理 |
|---|---|---|
| 事实：符号是否存在、`file:line`、谁调用谁/谁读谁 | **代码为准** | 改图；差异记进 `investigation.md` |
| 意图与命名：模块叫什么、职责怎么表述、边界怎么划 | **文档为准** | 沿用文档的叫法；代码与文档不符记差异 |
| 文档里有、代码里没有 | **不画** | 记 `unknowns`；图上不出现不存在的东西 |
| 代码里有、文档里没有 | **回 D1** | 补上层，或明确划出范围并写理由 |

裁决只决定"图上画什么"，**不决定"谁对"**——每一条差异都要落进 `investigation.md`，
那是读者判断"该改文档还是该改代码"的唯一依据。

- 每个 L2 必须回答三件事，写进 `groups.yaml`（字段 `description` / `interfaces` / `nonGoals`；画布右侧属性栏里都能直接编辑，多行文字；也可以用 `cfiwv map group set <id> --desc D --interfaces I --nonGoals N [--write]`，默认 dry run）：
  - **职责**：一句话，动词开头（"把X变成Y"），不写"管理/处理/相关"这类空话。
  - **对外接口**：别人只能通过什么用它（命令、函数、HTTP、消息）；没想清楚就写"TBD: 待定，见 ADR-00x"。
  - **不做的事（non-goals）**：明确排除什么，防止边界漂移。
- 带：缺省时 `layer` 只能是 `host`（接入宿主/UI/协议）、`feature`（业务功能）、`support`（基础设施）；
  设计阶段也可以先按 `cfiwv-architecture/references/01` 声明顶层 `bands:`，每个 L2 写 `band: <id>`
  （设计态与证据态的 band 校验规则相同；拿不准先用缺省三带，实现后按证据改）。
- 层不是目录，也不是技术栈；它是"变更原因相同的一批东西"。

## D2 拆 L1 构件（每个模块 1–4 个）

- L1 是模块内部**可以单独解释、单独替换**的一步；用 `contract` 字段写清它的输入/输出/失败行为（`cfiwv map group set <id> --contract C [--write]`）。
- 实现进度可以按组标注 `--status design|impl|verified`（不写 = 未标注）；`cfiwv map doctor` 会汇总各状态数量，并在标注与证据矛盾时给 warn（例如设计态里标了 `impl` 却没有 `file:line`）。
- 不要在 L1 里出现"utils/helpers/manager"这类命名——它们是缺职责的信号。
- L0（函数）在设计态**可以留空**；实现后再由 `cfiwv-architecture` 的演进模式（`map doctor` → 补 L0 → `canvas-check`）补。
- **上层决定下层的范围**：每个 L1 必须落在所属 L2 的 `description` 里、且不撞它的 `nonGoals`；
  每个 L0 必须落在所属 L1 的 `contract` 里。下探时遇到**不属于任何上层职责**的东西就是缺口，
  两个出口：回 D1/D2 补上层，或明确划出范围并写进上层 `nonGoals`。
  **不要**就地塞进一个"其他/通用/工具"构件——那等于把缺口藏起来。

## D3 画边与写理由

- 复用现有分区表达边界。按需在模块用 `role` 区分参与者、客户端、服务、库、存储、设备和外部系统，在边用 `flow` 区分 call、data、event、depends。由项目资料推导，有歧义就省略。时序另用场景表达。
- 设计判断需要引用资料时，按[知识卡与映射](../shared/00-运行环境与命令速查.md#知识卡与映射)核对段落。用户可在「查原文」确认引用。简短说明已够用时不专门建卡。
- 边只画"真实的依赖方向"：谁调用谁、谁读谁的数据。
- 每条边都要有 `label`（调用/读取/发布/回调…），以及一句 `rationale`（为什么需要这条依赖；画布右侧边属性栏可编辑）；
  关键边再在 `scenes` 或 ADR 里展开讲。
- 反向依赖、环依赖先当作错误设计看待：要么拆模块，要么加一层接口。

## D4 分配目录（唯一一份目录决策）

目录分配是一次显式决策（不是从模块名自动推出来的）：可以新建，也可以沿用现有目录；写进 `.cfiwv/code-map.yaml`（进 git）：

```bash
cat > .cfiwv/code-map.yaml <<'YAML'
schema: cfiwv-codemap/1
layout:
  - path: src          # 仓库顶层布局（只声明不改）
modules:
  - id: mod-core       # 必须与 groups.yaml 的 L2 id 一致
    dir: src/core      # 这个模块的代码落在这里
    lang: ts           # cpp / c / ts / js / py（骨架语言；可扩展）
    entry: index.ts
    files: [index.ts, pipeline.ts]
  - id: mod-entry
    dir: src/entry
    lang: ts
    entry: main.ts
    files: [main.ts]
YAML

cfiwv codemap check --root .        # 校验：id 对得上、路径安全、不重复
cfiwv codemap scaffold --root .     # 只预览要建哪些目录/文件
cfiwv codemap scaffold --root . --write   # 真正创建（已存在的文件永不覆盖）
```

规则：
- 骨架文件的头注释会带上该模块的 `description` / `interfaces` / `nonGoals`，以及它下面每个 L1 构件的 `contract`（一条一行 `TODO:`）——实现时照着这份清单勾，图上的契约就是代码里的待办。
- **未在 code-map 里声明的模块不会生成任何目录**——宁可少建，也不猜。
- 一个目录只属于一个模块（共享目录会 warn）；路径必须是仓内相对路径。
- 首版骨架语言：C/C++、TypeScript/JavaScript、Python；新增语言在 `src/core/codeMap.ts` 的 `LANGS` 注册表里加一条（注释符/文件扩展名），不要改生成流程。
- 骨架语言 ≠ 画布能静态索引：静态事实表只有 C/C++，TS/JS 和 Python 有编辑器适配器，未注册适配器的语言可手写 YAML
  （见 `cfiwv-architecture/references/07-环境与仓适配.md` §2）；不要对它们承诺 attach/跳转/explain。

## D4.5 让图可评审

- `cfiwv map doctor --root .`：设计态额外检查缺职责/接口/不做的事/契约/理由，并给出 `mode: design` 摘要。
- `cfiwv map export --root . --format drawio --out arch.drawio`：把当前图导成可编辑的 draw.io 文件，
  PR 里贴图或拉会过图时用（悬空边会在提示里报数量）。
- `cfiwv map export --root . --format json --out .cfiwv/exports/arch-model.json`：导出完整作者模型
  （`cfiwv-map-export/1`，只读），给评审工具、第三方渲染器或离线 agent。
- `cfiwv map --root . --layer W --format svg --out arch-w.svg`：安装 Graphviz 时走 dot，否则使用内置分层 SVG（节点框 + 直线边，含全部节点/边；stderr 会说明渲染方式）。
- `<cfiwv> map check --root . --code .`：完整门禁；设计态下
  L0 节点/边预算不适用会自动跳过，但坏 YAML/空图是硬失败（`GROUPS-PARSE-ERROR` / `GROUPS-MISSING` / `GROUPS-EMPTY`）。

## D5 出文档

```bash
cfiwv arch doc --root . --out docs/arch          # 生成/更新
cfiwv arch doc --root . --out docs/arch --check  # CI：只检查不写
```

生成了什么：
- `docs/arch/README.md`：模块总表（层 / 构件数 / 函数数 / 目录 / 链接）——先读这个；
- `docs/arch/02-building-blocks.md`：L1 构件与接口；
- `docs/arch/05-code-map.md`：目录分配表（人读版）；
- `docs/arch/modules/<模块id>.md`：每个模块的职责、边界、构件、文件；
- `01-context.md` / `03-runtime.md` / `04-decisions/README.md`：**手写模板**，只创建不覆盖，由你补内容（ADR 放 `04-decisions/`）。

`> 本文件由 cfiwv arch doc 生成` 的文件不要手改：改 `groups.yaml` / `code-map.yaml` 后重新生成。

**这是"生成"，不是"对齐"**：`arch doc` 的方向永远是 图 → 文档。
- `--out` 只指向本流程自己的产物目录（默认 `docs/arch`），**不要**指到项目已有的手写架构文档上——那批是 D1 的**输入**；
- `--check` 只回答"生成的 `docs/arch` 与当前图是否同步"，**不会**拿项目自己的框架文档来比。
  所以它不能当"文档与代码是否还一致"的机器初筛——那件事只能靠 D1 的裁决表 + `investigation.md`。
- 项目已有的框架文档和 `docs/arch` 并存是正常的：一份讲"为什么这么设计"，一份讲"现在图上有什么"。

## D6 验收与交付

1. `cfiwv codemap check --root .` → `ok: N module(s)`
2. `cfiwv arch doc --check` → `ok: docs/arch is up to date`
3. `cfiwv map doctor --root .` → 0 error（演进期再看 warn）
4. 结构门禁：`<cfiwv> map check --root . --code .`（需要机读回执时加 `--json`，输出 `cfiwv-check/1`）
   设计态允许 L0 为空（`BUDGET-L0` / `BUDGET-EDGE` 在 `mode: design` 下直接跳过、不报 warn），
   但必须末行 `canvas map OK` 且 exit 0；坏 YAML/空图会 FAIL（`GROUPS-*`），不是通过。
5. 实现之后：删 `mode`、补 L0 的 `file:line`，再交 `cfiwv-architecture` 的演进模式补证据。

设计态验收也要确认当前根目录和实际 CanvasModel。优先复用已有 `views.yaml`、scene 和泳道投影来表达流程或证据关系。只有现有工作台无法表达时才提出新增页面，并先征求用户意见。
6. 有框架文档依据时：`.cfiwv/investigation.md` 里列出每一条文档↔代码差异及其裁决（核对通过也写"核对过，一致"）。固定放 `<target>/.cfiwv/`。
7. 交付给用户：模块表 + 关键 ADR + 目录表 + 骨架清单（`git status` 里应是待提交的新文件）。
8. 需求覆盖自检：回到 D0.5 的台账逐条标"负责模块 / 对外接口 / 验收口径"；`map` 真支持 `requirements` /
   `satisfies` 时用 check 的覆盖类结果，否则把人工矩阵写进 `investigation.md`，交付报告标注"人工核对"。

## 回环：下探发现上层漏了（D2/D3 → D1）

自顶向下**不是单向的**。D2 拆构件、D3 画边时会反复发现 D1 漏了一块或切错了——这是流程的正常部分，不是失败。
发现时**回上层改**，不要在错的切法上继续往下加东西：

1. 先备份现有图：`cp .cfiwv/groups.yaml .cfiwv/groups.yaml.bak`（或先 commit 一次）。
2. 回 D1 改 L2 边界（补模块 / 合并模块 / 改 `description` 与 `nonGoals`），再重跑 D2、D3。
3. 留 diff：`<cfiwv> map diff <改前.yaml> <改后.yaml> | tee .cfiwv/diff-<n>.txt`。
4. **只重画受影响的子树**，不要重画整图——已对的模块和场景会被一起覆盖掉。
5. 已有代码的模块改边界时，同步改 `.cfiwv/code-map.yaml`（D4）并重跑 `cfiwv codemap check`。

## 红线

- **不要把目录名当作唯一依据**：目录不必等于模块（一个目录可以放多个模块，一个模块也可以跨目录）。`src/utils`、`src/core` 这类目录只是线索——可以用，但要能说出“这批代码为什么算一个模块”。
- **不要**让 `scaffold` 覆盖已有文件，也不要手改它生成的骨架后再重新 scaffold（新文件才生成，旧的不动）。
- **不要**在设计态里给符号写 `file` / `line` 字段（那时还没有代码，`DESIGN-HAS-EVIDENCE` 会报 error）；实现后再补证据。
  D1 要求的**文档出处**写在 L2 的 `description` 里（组没有 `note` 字段），两者别混。
- **不要**把文档生成物当真源：真源永远是 `.cfiwv/groups.yaml` + `.cfiwv/code-map.yaml`。
- **不要**为了让下层"有东西"而就地新建"其他/通用"构件收纳缺口——那是把缺口藏起来，回 D1/D2 补上层。

## 交棒

顶层定下来之后有两条出口，按"要不要并行"选：

**A. 串行补证据（一个 agent）** — 删掉 `mode: design`，补 L0 的 `file`/`line`/`note`，走
`cfiwv-architecture` 的**演进模式**（`map doctor` → 补 L0 证据 → `canvas-check`）。

**B. 并行下探（多 agent，每 L2 一个）** — 顶层定死后切成 fragment，各自只补自己那块的证据：

1. 主 `groups.yaml` 删掉 `mode: design`、写 `includes:`，每个 L2 对应一个 `.cfiwv/maps/<模块>.yaml` ＋ 一个 `owner`。
2. 每个 agent **只写自己的 fragment**：不改主文件、不改别人的文件。跨模块的边先报给主 owner，由主 owner 定归属。
3. 合并由 loader 在**读取时**完成（主文件 → includes 深度优先），全局 id 唯一；重边只报 `INCLUDE-DUP-EDGE` warn，先声明的赢。
4. 验收只看一处：`canvas-check` 回执里**逐条列出的 fragment 来源**——那是"合并真的发生了"的唯一证据。
5. 细则见 `cfiwv-architecture/references/08-子图与includes.md` §4。

设计态的 `mode: design` 是**整文件**粒度，不能"顶层设计态 + 下层证据态"混写——所以 B 的第一步必须是删 `mode`。

要讲解这套设计怎么跑起来 → `cfiwv-scene`（帧/步播放）。
