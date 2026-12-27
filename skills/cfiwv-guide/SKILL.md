---
name: cfiwv-guide
description: CFIWV 总入口：先判断用户处在生命周期的哪个阶段（了解项目 / 讲模块 / 讲流程 / 补图 / 设计新系统 / 落地实现），再交棒给对应的 skill。用于用户说「了解这个项目、讲讲这个模块、这个流程怎么跑、描述写细一点、补节点补边、我要做个新系统、understand this project、explain this module、how does this flow work、design a new system」时。只做路由，不自己画图、不重复细则。
whenToUse: 用户想用 CFIWV 但没指定具体 skill，或意图跨阶段时；触发词包括「了解这个项目 / 画架构图 / 读 PDF / 理解论文 / 讲讲这个模块 / 这个构件是什么 / 这个方案怎么跑 / 描述写细 / 补节点补边 / 补子图 / 我要做个新系统 / 图怎么落地成项目」，以及 understand this project / explain this module / how does this flow work / design a new system / turn the map into a project。
---

# CFIWV 路由入口（只判断阶段，然后交棒）

这个 skill **只做一件事**：判断用户在生命周期的哪个阶段，然后交棒给已有的 skill。
**不要重复各 skill 的细则，细则在对应 skill 里**；不要在这里画图、不要在这里读全仓、
不要在这里讲框架。

## 少填字段

人只选择对象、提出诉求并确认候选结果。下游 skill 负责从 README、已有地图、源码和文档中推导 ID、路径、页码、来源和关系候选。缺少证据时记录缺口，不要求用户代替工具填写 YAML。只有根目录歧义、候选对象冲突或需要确认事实时才询问一个具体问题。

设计页和提案页不是默认工作流。已有项目先保留一张事实架构，再由对话按需生成场景和任务视角。只有用户明确要从零设计尚无实现的系统时，才进入设计态。

## 单步优先

收到「CFIWV 单步补图」时，只把问题、对象和指定的操作范围交给相应技能。依据[单步规则](../shared/00-运行环境与命令速查.md)只写请求指定的提案文件，保持原图不变。知识卡或推导依据直接遵循共享参考中的知识卡规则。不要把单步请求扩展为完整交付。

## 运行环境约定（路径不明时再查）

- `<plugin>` = `cfiwv skill path` 的输出（插件根目录）
- `<cfiwv>` = `cfiwv`（已安装）或 `node <plugin>/out/cli/cfiwv.js`
- CLI 不在 PATH 时优先使用上面的 Node 入口。安装命令见共享速查。
- skill 装给当前 agent：`cfiwv skill install --dest ~/.dsh/skills`（`--dest` 必填，不猜目录）
- `<target>` = 被画的目标仓根（所有命令的 `--root`）
- 细节见 `../shared/00-运行环境与命令速查.md`（装好后与各 skill 同级）

直接复用用户指定的目标或当前唯一明确的工作区。只有目标存在歧义时才询问。交接已知范围、对象和证据，避免下游重复读同一批文件。

## 路由表

| 用户意图 | 阶段 | 交棒 |
|---|---|---|
| 读 PDF / 理解论文 / 整理专业文档 | 早期 | 先用 `cfiwv document index --write` 建立结构和来源，再用 `document context --query` 提取局部上下文，关系候选必须人工确认 |
| 了解项目 / 画架构图 | 早期 | `cfiwv-architecture`（已有图先查局部，新项目先读 README 和项目原图，再核对入口。明确要求完整交付才走 S0–S6） |
| 这个模块 / 构件 / 节点是什么 | 中期 | `cfiwv-node-context`（讲解） |
| 这个方案 / 流程怎么跑 | 中期 | `cfiwv-scene`（帧 + 步）→ `cfiwv-diagram`（`view from-frame` 出时序 / 泳道 / 调用流） |
| 描述写细 / 补节点补边 / 补子图 | 中期 | `cfiwv-node-context` 的写路径（dry run → diff → `--write`） |
| 我要做个新系统 | 后期 | `cfiwv-design` D0–D3（设计态图） |
| 有需求/约束，要落成架构 | 后期 | `cfiwv-design` D0.5–D6（需求/约束 → 模块 → 接口/契约 → 依赖 rationale → check → export/arch doc） |
| 已有图，要查需求覆盖 / 出评审件 | 中期 | `cfiwv-architecture` S5–S6 + `cfiwv map export --format json` |
| 逐步完善构件 → 设计方案 | 后期 | `cfiwv-design` D4–D6（code-map / arch doc / scaffold） |
| 图 → 实际项目 | 后期 | design 交棒 architecture（删 `mode: design`，补 L0 证据） |

## 需求 → 架构（完整交付）

用户只提出一个需求时，先定位一条可验收的行为。明确需要整体方案时再按以下流程交棒。

1. **需求/约束** → 需求台账（功能/质量/硬约束 + 验收口径），落 `<target>/.cfiwv/investigation.md`；
2. **模块** → L2 边界（每条需求至少一个模块负责）；
3. **接口/契约** → L2 `interfaces` / L1 `contract`；
4. **依赖 rationale** → 每条边写"为什么需要这条依赖"；
5. **check** → `<cfiwv> map check --root <target> --code <target>`；需要机读时加 `--json`；
6. **导出/文档** → `<cfiwv> map export --format json --out <target>/.cfiwv/exports/arch-model.json`（完整作者模型，只读）
   + 需要看图时 `map --format svg`（Graphviz 可用时走 dot，否则内置渲染）+ `arch doc`。

细则在设计 skill（D0.5–D6）与架构 skill（S1–S6）。当前 core 支持顶层 `requirements:` 与 L2 `satisfies:`
（`map check` 报 `REQ-*` / `MODULE-NO-DRIVER`），直接用它做覆盖检查；老构建不认这些字段时退回
`description` 的需求编号 + `investigation.md` 人工覆盖矩阵。

## 怎么用这张表

1. 从用户这句话里找意图；**只匹配一行**，不要同时开两条线。
2. 命中就交棒：说明「你要的是 X，我交给 `cfiwv-xxx`」，然后按那个 skill 的流程走。
3. **阶段判不准时，只问一个问题确认**（例如「你是想先看懂现有项目，还是想设计一个还没有代码的新系统？」），
   得到回答后立刻交棒；不要自己开始画图、不要自己读全仓。
4. 用户明确点名某个 skill 或某个阶段（例如「就走设计态」）时，直接交棒。

## 红线

- 不重复各 skill 的细则（流程、字段、命令、校验规则都在对应 skill 里）。
- 不猜目标仓根；不替用户决定 profile / 层级 / 规模档。
- 不在这里跑全图级命令（`cfiwv map check`、`cfiwv map drift`、整份读 `groups.yaml`）——
  那是交棒之后由对应 skill 决定的事。
