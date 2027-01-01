<p align="center">
  <img src="docs/assets/cfiwv-logo.png" alt="CFIWV" width="374">
</p>

# CFIWV

**CFIWV** 把代码、需求和架构决策整理成一份可提交、可校验、可播放的 `.cfiwv/groups.yaml`，并在 VS Code 画布、协作台、无头 CLI 与 agent skills 中复用同一份真源。

- **从代码还原架构**：接入函数 → 拉边/分组 → 核对 `file:line` → 生成全景、架构图与场景。
- **从需求设计架构**：写目标与验收 → 拆分模块、接口、契约和依赖 → 门禁检查 → 生成 `docs/arch` 与代码骨架。
- **和 AI 协作**：选中对象按 `Ctrl+Alt+U` 直接提问；改动先在右侧预览，逐项采纳。
- **可验证**：`map check`、`map facts`、`map schema`、`--verify-lines` 可进 CI，也可用 `--json` 接入自动化。

[离线交互原型](docs/prototypes/architecture.html) · [工作台](docs/workbench.md) · [画布](docs/canvas.md) · [使用手册](docs/usage.md) · [演进计划](docs/roadmap.md)

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

## 介绍视频

[![CFIWV 介绍视频](docs/assets/cfiwv-cover.png)](docs/media/CFIWV.mp4)

▶ [观看 CFIWV 介绍视频（56 秒，MP4）](docs/media/CFIWV.mp4)

56 秒了解 CFIWV：从架构全景追到源码，用 Scene 回放调用链，再把选区交给 AI。

## 主要能力

### 架构全景

打开「工作台」里的「看架构」，按项目分区查看 L2 模块与跨模块关系。模块卡片优先显示已有的职责说明。点模块看接口和直接依赖，点箭头或标签看聚合前的关系，再追到两端模块。图例区分调用、数据、事件和依赖。超过 14 对关系时默认看相邻连线，也可点「显示全部连线」。

- **按项目布局**：默认按地图分区自动排列；需要保留原生架构图的左右位置时，在 `.cfiwv/views.yaml` 写 `layout.grid`（每行从左到右，同一模块可在同一列连续跨行）。没有合法网格时自动排布，非法定义报 `VIEW-BAD-GRID`。
- **追代码**：双击模块，或选中后 `Ctrl` 下滚展开构件与函数；选函数可跳转源码或进入「读代码」；`Ctrl` 上滚或「返回全景」回到原位置。
- **追过程**：选场景后播放、暂停、逐步查看或跳转步骤；只有步骤写明的流向与地图有向关系一致时才点亮跨模块箭头，内部动作只点亮模块。跳转函数后返回，演示停在原步骤。
- **看边界**：虚线框只包围完整占据一个矩形的同分区模块，分散的模块保留自己的分区名。
- **先体验**：[离线原型](docs/prototypes/architecture.html) 带示例数据，下载后用浏览器打开；扩展从当前项目读取真实地图并支持源码跳转。

### 方案与场景

「方案」里从节点或有向边逐步编排动作与交互，支持帧/步、分支、试播和从当前步创建分支；同一对象可重复访问。方案的时序图、步骤跳转与画布预览联动。详见[场景](docs/scenes.md)。

### 知识库与推导

选中节点或连线，点画布搜索框的「查原文」。可以直接选用编辑器选区，或查找文本、JSON 字段和已索引 PDF 的段落。核对后点「确认引用」，从对象属性就能返回资料。折叠时点「定位原线」追到两端，展开「底层来源」可继续下钻。[查找与引用原文](docs/workbench.md#查找与引用原文)。

从项目文本选区建立知识卡，记录数值、公式、适用条件、步骤和来源；同一张卡、函数或组可被多个概念引用。支持逐条查看推导、在「多处引用」里查直接/间接使用者，以及按当前步骤追问依据。详见[工作台](docs/workbench.md)。

### 协作台与单步补图

选中节点、连线、知识卡或步骤，按 `Ctrl+Alt+U`，在 DSH 里直接说需求。工具准备选区上下文：DSH 扩展支持时直接填入，否则复制到剪贴板并打开聊天。需要落图时，AI 的改动先出现在右侧，点「采纳这一步」才写入；一次采纳对应一次撤销。详见[单步补图](docs/workbench.md#单步补图)。

### 需求 → 架构 → 代码（设计态）

在空画布说目标与验收，或写 `mode: design` 的 `groups.yaml`：L2 模块写职责、接口、非目标、`satisfies`，L1 写契约，模块间写依赖与 `rationale`；需求与决策分别落在 `requirements:` 和 `decisions:`。`map check` 会检查需求覆盖（`REQ-UNMAPPED`、`REQ-NOT-L2`）、未覆盖模块与设计质量（环/孤岛/扇出），`arch doc` 生成含需求矩阵和决策记录的 `docs/arch/`。确定模块目录后可生成代码骨架：

```bash
cfiwv codemap scaffold --root <项目> --write
cfiwv arch doc --root <项目> --out docs/arch
cfiwv document index --root <项目> --file docs/paper.pdf --write
```

### 代码 → 架构（证据态）

在函数里按 `Ctrl+Alt+J`（或状态栏「⊕ 接入画布」/ CodeLens / 右键）接入，支持 C/C++、TypeScript/JavaScript、Python；其他语言可注册[适配器](docs/adapters.md)或手写 YAML。画布上拉边、框选建构件/模块、按带分区，属性栏可改职责、契约、备注与边理由。

```bash
cfiwv map check --root <项目> --code <项目> --verify-lines --json
cfiwv explain --root <项目> --search "缓存未命中"
cfiwv map overview --root <项目> --format mermaid
```

## 快捷键

| 键位 | 作用 |
|---|---|
| `Ctrl+Alt+L` | 打开或聚焦画布。顶栏「工作台」可进入「看架构」和「知识库」 |
| `Ctrl+Alt+U` | 带当前选区向 AI 提问（DSH 预填或剪贴板回退） |
| `Ctrl+Alt+J` / `Ctrl+Alt+A` | 把光标所在函数或文本片段接入画布 |
| `Ctrl` + 滚轮 | 单选节点后切层；当前层居中到选区 |
| `Esc` | 退出当前演示/返回画布 |

## 快速开始

### 安装扩展

**已有 VSIX**（WSL VS Code Server，安装后执行 `Developer: Reload Window`）：

```bash
bash scripts/install-remote.sh <path>/cpp-code-graph-cfiwv-<version>.vsix
```

**从源码构建并 sideload**（需要 Node 18+）：

```bash
bash scripts/install-local.sh
```

### 安装 CLI 与 skills

```bash
bash scripts/install-cli.sh                 # 默认 /usr/local/bin/cfiwv；可用 --dest 改目录
cfiwv --version

# skills 安装路径必须显式指定（例如 DSH 的 ~/.dsh/skills）
cfiwv skill install --dest ~/.dsh/skills
```

`cfiwv doctor --root <项目>` 会检查 Node、Graphviz、浏览器、git、地图与本地状态。

### 常用 CLI

```bash
cfiwv doctor --root <项目>
cfiwv map check --root <项目> --code <项目> [--verify-lines] [--json]
cfiwv map doctor --root <项目>
cfiwv map schema --root <项目>
cfiwv map facts --root <项目> [--out FILE] [--check FILE]
cfiwv map overview --root <项目> [--format mermaid|json]
cfiwv map model-dump --root <项目> --level 0 --group <构件ID> --compact
cfiwv map export --format json --root <项目> --out /tmp/map.json
cfiwv context --selected | node <sym> | edge <edgeId>
cfiwv map check --root <项目> --json   # cfiwv-check/1，可被门控/脚本消费
```

完整命令表见 [skills/shared/00-运行环境与命令速查.md](skills/shared/00-运行环境与命令速查.md)；`cfiwv --help` 和 `cfiwv map --help` 列出全部子命令。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/workbench.md](docs/workbench.md) | 架构全景、读写路径、单步补图、知识库与推导、从空项目搭模块 |
| [docs/canvas.md](docs/canvas.md) | 接入函数、端口拉线、分组与层级、分带、场景图栏、缩放与快捷键 |
| [docs/scenes.md](docs/scenes.md) | 场景 v2（帧/步）、视图 `views.yaml`、`view from-frame`、播放设置 |
| [docs/explain.md](docs/explain.md) | 关系导读（`cfiwv explain`）与可复核的示例链路 |
| [docs/usage.md](docs/usage.md) | 安装、设计态→骨架/文档、证据态校验、CLI、数据文件、配置、排错 |
| [docs/architecture.md](docs/architecture.md) | 本仓库的模块边界、运行链、不变量与验证状态 |
| [docs/documents.md](docs/documents.md) | PDF 结构索引、来源定位和候选引用关系 |
| [docs/implementation.md](docs/implementation.md) | 实现方案：设计辅助、提案与原子采纳、门禁、目录/骨架/架构文档、证据链 |
| [docs/adapters.md](docs/adapters.md) | 语言适配器接口与示例 |
| [skills/README.md](skills/README.md) | 随插件发布的 agent skills：架构、设计、场景、图解、guide、node-context |

## Skills

`cfiwv-architecture`、`cfiwv-design`、`cfiwv-scene`、`cfiwv-diagram`，以及 DSH 侧的 `cfiwv-guide`、`cfiwv-node-context`。`cfiwv skill list` 列出来源与哈希，`cfiwv skill install --dest <DIR>` 安装到指定目录（不会猜默认路径）。

## 开发

```bash
npm ci
npm run build          # tsc --noEmit + extension/canvas/CLI/schema
npm run typecheck
node test/run.js       # 全量；浏览器检查需要 Edge/Chrome
npm run package        # 生成 VSIX
```

版本号唯一来源是 `package.json` 的 `version`：构建会注入扩展与 CLI，打包用其命名 VSIX。发版用 `node scripts/release.cjs patch|minor|major`（先看计划可加 `--dry-run`）。

## 许可

CFIWV 新增部分采用 **[MIT + No Capture License 1.1（MITNC-1.1）](https://github.com/the-shop/mitnc)**，这是 source-available 许可（不是 OSI 开源许可）。MITNC-1.1 的 "NC" 是 **No Capture**，不是 Non-Commercial：非排除方可以商业使用，条款按行为排除满足 §2 条件的 AI 实验室。完整条款见 [LICENSE](LICENSE)。

其中源自 [kx1100/Dubhacks-26](https://github.com/kx1100/Dubhacks-26) 中 `cpp-code-graph` 的部分继续适用其原始 MIT 许可；版权和许可声明保留在 LICENSE 的 Upstream MIT notice 中，MITNC-1.1 不限制这些上游部分在 MIT 下已授予的权利。
