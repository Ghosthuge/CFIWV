---
name: cfiwv-architecture
description: 从已有项目的文档和代码建立或核对 CFIWV 分层架构图，按问题补模块、构件、代码节点和依赖。适用于读项目、画架构、排查未分组节点和审计现有地图。尚无实现的系统设计交给 cfiwv-design。
---

# 从项目自己的结构开始

先用一句话界定范围。用户问某条调用或某个对象时，沿选区和直接证据回答。收到「CFIWV 单步补图」时按[单步规则](../shared/00-运行环境与命令速查.md)执行，只能写指定的本轮提案文件，禁止直接改图。用户只要总览时先给框架和证据缺口。只有明确要求完整交付才展开所有约定模块。沿用已知工作区和上下文，不重复询问。

## 事实架构优先，任务视角分开

第一次分析一个已有项目时，先建立或核对基于代码、构建清单和项目原生文档的事实架构。它是 `groups.yaml` 与默认 L2 `framework` 图的依据，回答项目实际有哪些模块、构件、代码归属和真实依赖。

用户随后问「驱动启动流程」「一次请求如何经过系统」或其他具体过程时，不要用这条过程重排 L2 模块，也不要把场景中的先后顺序写成模块依赖。沿事实架构选取已有节点，写 `scenes.yaml` 和同层 `views.yaml` 的任务视角。任务视角可标记 `role: perspective`，并用 `basis` 指向 `role: architecture` 的总览图。没有充分证据时把解释写进场景 `note`，不要编造新节点或新边。

默认交互是选择对象后直接提问。只有用户明确说要设计一个尚无实现的系统时，才交给 `cfiwv-design`。不要要求用户先打开设计页或填写提案字段。

## 从对象进入深入说明

需要展开某个函数、组或连线时，直接选中对象，在右侧属性栏点击「深入说明」，或在画布对象上右键选择同名动作。两种入口都复用当前协作台，只把当前对象作为 AI 的范围，不会自动扩大成整张图，也不会直接写入正式地图。已有知识卡会在属性栏的「相关知识卡」中出现，点击卡片即可跳到知识区。连线说明同时携带起点、终点和方向。只有用户明确要求沉淀为知识卡或补图时，才进入现有的提案确认流程。

## 先读什么

- **已有地图**　先查相关对象。只查引用用 `cfiwv map refs --ref <id> --root <target>`，查顶层用 `cfiwv map overview --root <target> --format mermaid`。看某构件内部用 `cfiwv map model-dump --root <target> --level 0 --group <L1-id> --compact`。看模块内部换成 `--level 1 --group <L2-id>`。L0 结果也含直接邻居，按 band 区分归属。根据变化核对局部源码，保留稳定 id。不要加载全量视图、所有方案或整份 YAML 来回答一个局部问题。
- **新项目**　先看根 README 的目录、项目用途、架构章节和它链接的原生架构图。优先复用项目的边界、名称和依赖方向。只追相关 ADR、构建清单、入口、注册表或协议。没有 README 或内容不足时从构建目标与入口反查。不要把由本地图生成的文档当成独立证据。
- **文档和实现有差异**　分别标出设计意图、当前实现和待确认项。核对真实定义以及调用、注册或数据交接点。目录同名、导入、注释和文本命中只能提供线索。原图有运行时边界、状态、数据流或部署拓扑时，保留原图作为参照，说明此次能映射的部分。
- **增量原则**　先定位再读小段上下文。同一轮复用文件、符号、归属和边的证据，变更后只重读受影响部分。已有核对基线时可用 `map drift` 缩小范围。不要为单次提问重建索引、复制整份回执、创建方案或重新生成文档。
- **架构增量**　先运行 `cfiwv architecture check --root <target> --json` 读取已有范围。需要补充时只写一个临时的 `cfiwv-architecture-delta/1` 文件，包含本轮 `scope` 和 `add`。先运行 `cfiwv architecture expand --delta <file> --root <target> --json` 做干运行，确认结果后才加 `--write`。不得用整份新文件覆盖 `architectures.yaml`，不得复用已有 id 表示修改，也不得删除已有对象。已有代码节点优先复用 membership，关系两端必须是已存在或本轮新增的抽象对象。
- **AI 进度**　每次开始一个持续任务时，用 `cfiwv ai session start --goal ... --scope ... --write` 建立本地会话。步骤、草稿、增量提案和证据路径用 `ai session update` 逐步记录，阶段性停下用 `ai session pause`。恢复前先 `ai session show --json`，从未完成步骤和 artifacts 继续，不要重新生成已确认的范围。会话文件在 `.cfiwv/local/ai-session.json`，属于本地进度，不是事实图。

`<target>` 是项目根，`<code>` 是记录的相对源码路径所基于的目录，通常相同。使用已装 CLI 或仓库的 `node <plugin>/out/cli/cfiwv.js`。首次用局部导出时确认 `cfiwv map --help` 列有 `--compact`。旧版改查 `map group get` 和 `map symbol get`，避免旧 CLI 忽略参数后返回整图。安装或语言能力不清时再查[共享速查](../shared/00-运行环境与命令速查.md)。

## 怎样补图

1. **框架**　用项目自己的话写对外能力、关键链路和边界。L2 模块写职责、接口和依赖理由，L1 构件写具体能力。分区沿用项目的真实分层，有自定义 `bands` 时各模块写对应 `band`。只需预览时可以先在对话中给出草图，空仓无法直接从 `map overview` 生成新架构。
2. **证据**　为当前问题选必要的入口、关键实现或失败边界。找不到定义就记录缺口，不能拿 TODO、文档标题、外部库名或组 id 填 L0。未实现的设计另走 `cfiwv-design`，禁止为绕过校验把已有证据图切成设计态。
3. **归属**　L0 代码节点同时出现在 `nodes`、`symbols` 和恰好一个 L1 的 `members` 中。注解包含真实相对路径、从 1 开始的定义行、简明职责和失败行为。L2 用 `group:<L1-id>` 引用构件，不能把函数和子组混放。多个抽象对象复用同一实现时，用知识卡引用或依赖边表达，避免复制节点或重复所有权。
4. **关系**　区分调用、注册、数据传递和模块依赖。组端点用 `group:<id>`。只有核对过调用现场的关系才写 `confirmed` 和对应 `evidence: file:line`。缺少证据的推测单列。静态边不能证明执行顺序。
5. **写入**　已有图只改目标范围。小改动用 CLI 预演，核对后按用户授权写入。新增符号可用下方复合命令，已有符号用 `map symbol set` 和 `map group add-member`。批量新增按模块一次编辑所属 YAML，保留无关内容与注释。C/C++ 已有静态索引时可用 `map scaffold --path <目录> --max-nodes <上限>` 看候选，先核对再挑选，禁止直接批量接入未分组候选。

```bash
cfiwv map node add <id> --root <target> --write
# 需要一次性绑定构件或补证据时，再追加 --group/--file/--line/--note
```

上述命令默认预演，确认内容后加 `--write`。分片使用 `--fragment maps/<文件>.yaml`。写入成功只说明完成修改，仍需验收。

## 架构全景

画布和全景直接显示已有的组说明。在 `description` 开头用一句短话写清职责，细节后置。跨模块边的 `label` 优先写具体动作、传递对象或条件，如「提交编译任务」。多条线汇总时可在「属性」核对方向和原始端点，勿将折叠卡或汇总线的临时 ID 写回地图。

在能帮助区分系统边界时，按证据为当前涉及的模块补 `role`（actor、client、service、library、storage、device、external）。边的 `flow` 可用 call、data、event、depends。未确定的字段留空，沿用 `kind` 表示核对状态。用 `map group set --role`、`map edge set --flow` 时先预演，禁止为凑图例批量补标签。原文查找和版本化引用见[知识卡与映射](../shared/00-运行环境与命令速查.md#知识卡与映射)。

分区足够表达结构时沿用自动排布。需要保留原生架构图的空间关系时，在 `.cfiwv/views.yaml` 使用 `role: architecture` 的 L2 `framework` 图并保留 `layout.grid`。优先保留已确认的位置。按行写现有模块引用，每个 `nodes` 成员都要出现，同列连续重复表示跨行。其他模块自动追加。连线来自地图，时序来自场景，不为布局新增节点或边。驱动启动等任务图使用 `role: perspective`，不能成为默认架构全景。示例见[工作台](../../docs/workbench.md#架构全景)（独立安装的技能可从插件根查文档）。修改后跑 `cfiwv view check --root <target>` 和 `cfiwv map schema --root <target>`，再查看「看架构」的实际效果。

## 验收与停止条件

对同一版本的地图做一次完整检查。只读解释无需写图或全仓校验。局部修改先核受影响对象，完成一批后合并验证；出现错误按定位修复再验。

```bash
cfiwv map check --root <target> --code <code> --verify-lines --json
cfiwv root --root <target> --json
cfiwv map model-dump --root <target> --level 0 --compact
```

- 读取退出码、`summary`、`counts.l0` 和相关 `issues`。证据态交付应无错误，`ungrouped` 和 `missingLocation` 都为零。旧版无这两项时逐一核对所有实际 L0 节点的 L1、文件和正整数行号，不得用已核条目的通过率代替覆盖率。遇到问题先看 `where` 与 `fix`。只摘录异常及受影响对象。
- 同时读取 `counts.canvas.level0`、`cfiwv root` 的 `root/groupsFile/mapHash` 和 `model-dump` 的 `stats`。`knowledgeCards` 数量不等于画布节点数量。若 L0 为零，必须说明当前内容只在知识区，或说明将通过现有 `scene`、`swimlane`、`views.yaml` 组织证据视图。除非用户明确要求新页面，不创建新的页面入口。
- 行号验证只查该行是否含符号短名。实际打开新增或变更的定义，排除注释、调用点、重载混淆。复核跨模块边、关键方向和边界。手编 YAML 后用 `map schema` 排查拼写和结构。涉及分片、改名、删除或联动方案时再用 `map doctor` 查跨文件引用。已有问题和新增问题分开报告。
- **完整交付**按[全流程](references/00-流程与产物.md)的 S0–S6 做范围、调查、分层、证据、独立复核、程序校验和交付。复核从源码反查，覆盖主链、跨层和高风险样本，不复述作者结论。没有独立审阅者就标明仅自检。结构、布局指标、实际渲染、视觉和播放分开说明。保留未确认项和未验证项。停止于本次请求的深度。

## 按需参考

| 遇到的问题 | 读取对应章节 |
|---|---|
| 分层、命名与分区，规模裁剪 | [视图与 profile](references/01-视图与profile.md)、[规模与预算](references/02-规模与预算.md) |
| 节点格式、边类别与证据，错误码和复核 | [数据与边](references/03-数据与边.md)、[取证与校验](references/04-取证与校验.md) |
| 用户要求可播放流程，或评审时排查误导 | [场景交接](references/05-场景交接.md)、[反模式](references/06-反模式.md) |
| 无 README、选根、非 C/C++，或要最小骨架 | [环境与仓适配](references/07-环境与仓适配.md) |
| 主图包含分片，或使用 scaffold、schema、aliases | [分片规则](references/08-子图与includes.md)、[附加工具](references/09-新特性指南.md) |
