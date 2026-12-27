---
name: cfiwv-scene
description: 为 CFIWV 画布（cpp-code-graph-CFIWV）生成可播放的「现象方案」`.cfiwv/scenes.yaml`（schema `cfiwv-scenes/2`）：按「帧（frame = 同一抽象层）+ 步（step）」编排一条因果链，用 `cfiwv scene verify` 迭代到零 error。用于用户说「给这个插件/项目做几个现象讲解、方案、演示、story、播放列表」时。不要用它改代码或画布数据。
---

# CFIWV 现象方案生成（scenes v2：帧 + 步）

## 运行环境（先读）

见 `../shared/00-运行环境与命令速查.md`。关键三点：
1. `<plugin>` = `cfiwv skill path` 的输出
2. checker 命令固定写 `<cfiwv> map check --root <target> --code <target>`
3. `<cfiwv>` = `cfiwv`（已安装）或 `node <plugin>/out/cli/cfiwv.js`

## 定位

- 方案是事实架构上的任务视角。默认只解释当前问题的一步，用户明确要求编写方案时再给出对应路径。替代条件使用独立方案，保留原方案。不要把静态边自动排成执行顺序，也不要用一条流程重排默认 L2 架构。
- 方案只存**符号 id + 层级 + 顺序/间隔**；标签、位置、边全部来自画布（`groups.yaml` / CanvasModel）。
- 交付前必须用 `cfiwv scene verify` 校验通过（fail-closed：error 0 才算过）。

## 数据模型（v2）

```text
scene（一条现象/演示）
└ frame（一层：level 0|1|2）        ← 同一帧里所有步都在这一层
   └ step（一步：一次高亮/一段流动）  ← kind: internal（单节点内部）| flow（多节点交互）
```

- 一个 scene 可以只有 1 帧；跨层要**多帧**（例如 L0 讲函数链、L1 讲构件接力）。
- `level` 可以是 **0 / 1 / 2**（L0 函数 / L1 构件 / L2 模块）。
- `interval` 单位是**秒（1–60）**，可写 `4` 或 `"4s"`；生效优先级 **步 > 帧 > 场景**。
- L0 步只写函数/方法符号；**L1/L2 帧允许直接写 `group:<id>`**（构件/模块），校验器会检查它属于该帧层级。

## 前置检查（必须做）

```bash
<cfiwv> scene list --root <target>                 # 现有方案 / 帧 / 步
<cfiwv> view list  --root <target>                 # 场景 + 帧 + 步数（写图时用）
<cfiwv> explain --search "<现象>"                   # 找候选锚点（只给候选，不替你选）
<cfiwv> explain --anchor <sym>                     # 有序步骤 + L1/L2 归属
```

- 如果画布为空（提示无可播符号），先让用户把相关函数「接入画布」——**图里没有的符号不能写进方案**。
- 新项目先建立或核对事实架构，再写方案。方案和视图只引用已有节点与真实关系。
- 选层：**推荐 L0 起步**（真实函数链）；要讲“谁把活接过去”时再加 L1 帧，
  要讲“系统由哪几块组成”时加 L2 帧。L1/L2 帧不必先接 L0（直接写 `group:`）。
- 需要图时不要自己画 SVG：写 `.cfiwv/views.yaml` 并在 `scene.views[]` / `step.view` 里引用（见 `cfiwv-diagram`）。
- **只用 `.cfiwv/groups.yaml` 时**：顺序以 `groups.yaml` 的 `edges` 为准（不发明边）；结构检查用
  `<cfiwv> map check --root <target> --code <target>`（同时检查 `scenes lift to L1/L2`）。

## 写文件：`.cfiwv/scenes.yaml`

形态示例（取自本插件仓库；**只学结构，不抄符号/标题**——符号必须来自 `<target>` 的画布）：

```yaml
schema: cfiwv-scenes/2
scenes:
  - id: command-to-canvas              # 稳定 kebab-case，唯一
    title: 命令到画布                   # 列表里显示
    subtitle: 命令注册 → 宿主重读 → 建模 → 投递   # 一句话背景（可选）
    interval: 4                        # 秒，本场景默认步长
    views: [open-command-l1]           # 可选：推荐 1–2 张 views.yaml 的图（>2 只有 warn）
    frames:
      - id: l0-chain                   # 帧 id，scene 内唯一
        title: L0：一次打开画布命令      # 帧头（可选）
        level: 0
        steps:
          - kind: internal             # 单节点：讲它内部在做什么
            title: 命令只是注册
            note: activate 只挂命令与状态栏；不解析、不落盘
            syms: [function:src/extension.ts:activate]
            internal: { label: 注册命令、状态栏 }   # 可选：卡片上的“内部工作”说明
          - kind: flow                 # 多节点：讲它们之间的交互
            title: 点开画布命令
            note: 真正的动作在命令回调里；没有工作区根目录就提示并放弃
            interval: 6                # 可选：只覆盖这一步
            syms:
              - function:src/extension.ts:activate
              - method:src/canvasPanel.ts:CanvasPanel::show
            flow:                      # 可选：本步流动哪几条边（只写真实边）
              - [function:src/extension.ts:activate, method:src/canvasPanel.ts:CanvasPanel::show]
      - id: l1-view
        title: L1：谁把活接过去
        level: 1
        steps:
          - kind: flow
            title: 入口把活交给宿主管线
            note: 构件层不看函数：入口只做挂接，重读与建模都在宿主管线里
            view: open-command-l1      # 可选：本步挂一张 views.yaml 的图（或裸画法名）
            syms: [group:g-entry, group:g-host]
            flow:
              - [group:g-entry, group:g-host]
```

### 字段表

| 层级 | 字段 | 规则 |
|---|---|---|
| 文件 | `schema` | 固定 `cfiwv-scenes/2` |
| scene | `id` | 必填、唯一、kebab-case |
| scene | `title` / `subtitle` | 推荐 title ≤18 字；subtitle 一句话背景 |
| scene | `interval` | 可选，1–60 秒；缺省用播放器默认间隔 |
| scene | `frames` | 必填、非空数组 |
| scene | `views` | 可选，图 id 数组（推荐 ≤2）；引用不存在的图是 `SCENE-VIEW-UNKNOWN` error |
| frame | `id` / `title?` / `level` / `steps` | `level` 必填 0/1/2；`id` scene 内唯一；`steps` 非空 |
| frame | `interval?` | 可选，1–60 秒，覆盖 scene 的值 |
| step | `kind` | `internal`（只能 1 个符号）或 `flow`（≥2 个符号）；不写按符号数推断 |
| step | `title` | 必填；推荐 ≤18 字（>28 才 warn） |
| step | `note` | 字幕主体；建议写“为什么/失败会怎样”（缺了 warn） |
| step | `syms` | 必填、≥1；L0 写函数/方法，L1/L2 可写 `group:<id>` |
| step | `flow` | 可选；`[from, to]` 对，两端必须在本步 `syms` 里 |
| step | `internal` | 仅 `kind: internal`；对象 `{label?, count?, note?}` |
| step | `interval?` | 可选，1–60 秒，覆盖帧/场景 |
| step | `level?` | 可选；应与所在帧一致（不一致只有 `STEP-LEVEL-MISMATCH` warn，别依赖它） |
| step | `view?` | 可选：画法名（swimlane/sequence/callflow，L2 可 framework）或 `views.yaml` 的图 id |

## 编写规则（照着做就不会返工）

1. **一条方案只讲一条因果链**；3–7 步读起来最稳；一个 step 超过 8 个符号会 warn（`STEP-TOO-MANY-SYMS`）。
2. **顺序来自图，不是目录**：L0 用 `explain` 的 DFS 顺序或 `groups.yaml` 的 `edges`；
   L1/L2 的顺序来自构件/模块之间的真实关系。分支用 `flow` 显式指定（只写真实存在的边）。
3. **帧按层拆**：一帧只放同一层的步；要换层就新开一帧，不要靠 `step.level` 硬切。
4. **L0 的 `flow` 必须真实存在且方向一致**（`STEP-FLOW-EDGE` error）；
   **L1+ 的 `flow` 不做边校验**，播放时看抬升后的聚合边——抬不起来就是 checker 的 `SCENE-LIFT` error。
5. **`group:` 只能出现在 L1+ 帧**：L0 帧写 `group:` 是 `STEP-SYM-LEVEL` error；
   `group:<id>` 的层级必须与帧一致（`STEP-GROUP-LEVEL` error）；组不存在是 warn，
   但真播到那一步会抬不动，等于没讲。
7. **不许编符号、编边**：`syms` / `flow` 必须能在当前画布的 `nodes` / `edges` 里找到。
8. **hub 符号可以跨步重复**：`activate`、`dispatch`、`main` 这类主干节点在相邻步各出现一次是
   **推荐做法**（`flow` 的两端必须都在本步 `syms` 里）。
9. **画布外的阶段**（BootROM/硬件、构建产物、未接入的渲染细节）：写进 scene 的 `subtitle` 或相邻步的
   `note`，**不要为它编符号**；一条链从图里第一个真实符号讲起。
10. **多个方案共享同一批符号没问题**，但别把同一现象拆成两条（列表会很吵）。

## 播放行为（现在是什么样）

- 每步：镜头先确保画布在该步的层（不同就自动切层）→ 本步节点高亮、其余变暗（不画框）→
  本步的边按 `flow` 顺序流动 → 底部字幕 `标题 + note + i/N`；
- 一步一个节点时没有箭头可流（`kind: internal`），字幕用 `internal.label` 说明它在做什么；
- 跨层抬升：L1/L2 帧可以直接写组；写的是 L0 符号时按“所属构件/模块”自动映射。
  映射不到的步会暂停并提示“该层尚未建立”，**不会假装播放**；
- 组内流转（两端映射到同一组）只高亮、不流动，字幕会写“N 条在本层组内”；
- 播放/暂停、上一步/下一步、速度、退出；步/帧/场景的 interval 按上面的优先级取秒数。

## 校验循环

```bash
<cfiwv> scene verify --root <target>            # error 0 = ok；exit 0
<cfiwv> scene verify --root <target> --json     # 机器可读：{ok, errors, warnings, issues}
<cfiwv> scene verify --root <target> --strict   # warn 也当失败（只用于 CI）
<cfiwv> scene list   --root <target>            # 有效/无效列表 + 帧/步数
```

- 跨层检查看 `canvas-check` 的 `scenes lift to L1/L2`。
- 结构检查用 checker（见「前置检查」）；它把 error 打成 FAIL，warn 明细在 CLI 里看。

### 诊断码（v2）

| 级别 | 诊断码 | 修法 |
|---|---|---|
| error | `SCENE-YAML` | 按给出的行/列修 YAML 语法 |
| error | `SCENE-SCHEMA` / `SCENE-DUP-ID` / `SCENE-NO-STEPS` | 顶层 `{schema: cfiwv-scenes/2, scenes: [...]}`；id 唯一；至少 1 个可播 step |
| error | `SCENE-BAD-INTERVAL` / `FRAME-BAD-INTERVAL` / `STEP-BAD-INTERVAL` | interval 写成 1–60 秒（`4` 或 `"4s"`） |
| error | `FRAME-SCHEMA` / `FRAME-DUP-ID` / `FRAME-NO-LEVEL` / `FRAME-NO-STEPS` | frame 是对象；id 唯一；level 必填 0–2；steps 非空 |
| error | `STEP-SCHEMA` / `STEP-NO-TITLE` / `STEP-NO-SYMS` / `STEP-DUP-SYM` | 补字段 / 去重 |
| error | `STEP-UNKNOWN-SYM` | 删除，或让用户先在画布接入该函数 |
| error | `STEP-SYM-LEVEL` / `STEP-GROUP-LEVEL` | L0 帧只写函数；`group:` 放到同层的 L1/L2 帧 |
| error | `STEP-KIND` / `STEP-KIND-MISMATCH` / `STEP-FLOW-SINGLE` | kind 只能是 internal/flow；internal 只带 1 个符号；flow 至少 2 个 |
| error | `STEP-FLOW-EMPTY` / `STEP-FLOW-DUP` / `STEP-FLOW-ENDPOINT` / `STEP-FLOW-EDGE` | flow 写 `[from, to]`；不重复；两端都在本步；L0 的边必须真实且同向 |
| error | `STEP-INTERNAL-SHAPE` | `internal` 是对象 `{label?, count?, note?}` |
| error | `STEP-BAD-LEVEL` | level 只能 ≥ 0（由树结构推导，无硬上限） |
| warn | `STEP-TITLE-LONG` / `STEP-TOO-MANY-SYMS` / `STEP-NO-NOTE` | 标题推荐 ≤18 字；一步 ≤8 符号；补一句 note |
| warn | `STEP-UNKNOWN-GROUP` | `group:<id>` 在 groups.yaml 里不存在（先建组） |
| warn | `STEP-BAND-LEVEL` / `STEP-LEVEL-MISMATCH` | 不写 `band:`；`step.level` 与帧保持一致 |
| warn | `STEP-BAD-VIEW` / `STEP-FLOW-SINGLE` | 画法名/图 id 写错；单符号建议 internal |
| warn | `SCENE-UNKNOWN-KEY` / `FRAME-UNKNOWN-KEY` / `STEP-UNKNOWN-KEY` | 删掉未定义字段（detail 带路径） |
| error（checker） | `SCENE-LIFT` | 某个 L1/L2 步在那一层抬不动（符号全没映射）→ 换组或补 L1/L2 |

注意：**warn 不阻止播放**，但 `scene verify --strict` 会返回 1；交付前建议 `--strict` 清零，
或者至少保证 error 为 0，并把保留的 warn 写进报告。

## 交付前自检（照着勾）

- [ ] `scene verify --root <target>` 退出码 0（error 为 0）
- [ ] `scene verify --json` 里 `issues` 只剩可接受的 warn
- [ ] 每个 step：`title` 有、`note` 有、`syms` 非空且全部已接入/是已存在的组
- [ ] 每条 `flow`：两端都在本步 `syms` 里；L0 的方向与画布一致
- [ ] 帧的 `level` 与 `syms` 写法匹配（L0 只有函数，L1/L2 才用 `group:`）
- [ ] interval 都在 1–60 秒；没有 `band:`、没有 `level: 3`
- [ ] `scene list` 里能看到方案；播放时字幕与高亮节点一致

## 完成判据

- `scene verify` 退出码 0，且 `scene list` 里能看到你写的方案；
- 每个 step 能在画布上框住节点（syms 非空）、有标题；
- 用户点「方案」→ 播放，能看到：**关联节点亮起、其余变暗 + 边按顺序流动 + 底部字幕**；
- 切层播放继续（L1/L2 字幕带层级前缀）；未建立的层会暂停并提示，不会假装播放。

## 证据边界（写场景时要接受）

- 场景只能引用**画布上已有**的节点/组：没有接入的模块或阶段不要为它编符号，写进 note。
- 画布里的行号只是 hint；跳转时会重新向语言 provider 解析，场景本身不需要行号。
- “流程可播放”是**独立证据**：没跑 `scene verify`、没在画布里播过，就写“未验证”，
  不要拿 `canvas-check` 的 `scenes 0 valid`（= 没有场景）冒充“播放通过”。

## 不要做

- 不要改 `groups.yaml`、不要改代码、不要写坐标/颜色；
- 不要把 Archify 那种独立 JSON 图搬进来（我们不生成独立图，只编排现有画布）；
- 不要为“好看”编造不存在的调用关系；

## 把某一步导出成一张图（可选）

想把这步贴进文档/PR 时，不用截图：

```bash
<cfiwv> view list   --root <target>                          # 场景 + 帧 + 步数
<cfiwv> view render --root <target> --scene <id> --step 3 --view swimlane
<cfiwv> view render --root <target> --scene <id> --step 3 --view sequence --format json
```

`swimlane` 按模块泳道、`sequence` 按时序、`callflow` 按跳数分层；输出可直接放进
` ```mermaid ` 代码块。**`render` 要的是 `--scene` + `--step`**；`--view` 是画法名，
不是 `views.yaml` 里的图 id（图 id 用 `cfiwv view check` 校验）。

## 每步绑定一种画法（可选）

给 step 写 `view:`，播到这一步时右侧会**自动**画成对应图形（点击图里的节点可跳回代码）；
不写也可以，读者手动点「投影」按钮。

- `view` 推荐写 `.cfiwv/views.yaml` 里的图 id；也可写内置画法名（`swimlane` / `sequence` / `callflow`，L2 可用 `framework`）；
- 非法画法或引用不存在的图 id → `SCENE-VIEW-UNKNOWN` error（由 `cfiwv view check` 报出）；**交付前跑 `view check`**。
