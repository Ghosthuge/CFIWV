# 场景与视图

场景（`scenes.yaml`）是按帧/步组织的讲解方案；视图（`views.yaml`）把某一层的一组节点画成图。两者由画布、图栏和 CLI 使用，节点身份始终来自 `groups.yaml`。项目总览和任务讲解是两种用途，任务视角只做投影，不替代真实架构。

## 从画布编排一条讲解

以“缓存未命中后为什么读数据库”为例。先接入请求处理、缓存查询和数据库读取三个节点，并核对两条有向边。只需要这段关系就能开始。

1. 打开右栏「方案」→「＋ 编排方案」，填写名称和条件。默认 ID 可以改，限 64 位，以字母开头，可包含数字、短横线和下划线。
2. 点请求处理节点，在右栏加一次内部动作，或直接选它到缓存查询的交互。接着点缓存查询到数据库读取的边，在右栏加入这一步。重试就再加一次。选择本身不会创建步骤。
3. 展开步骤，写标题、讲解和停留秒数（1–60）。用「上移」「下移」「移除」调整。相邻同层步骤合为一帧，切层时自动分帧。切换侧栏保留当前草稿。
4. 点「试播」检查方向和节奏。播放器停在第一步，可逐步查看或打开时序图。「返回编排」后点「保存为新方案」。修改任一字段后需要再试播。保存后可在列表重新打开。
5. 要讲缓存命中的情况，播放已保存的方案，停在查询缓存这一步，点「从此处分支」。草稿复制开头至当前步的对象、方向、标题、讲解和时长。改条件，补返回缓存值的动作，再独立保存。两条方案各自播放，条件只供阅读，不触发自动选路。原有帧标题、自定义视图和内部动作的附加字段不会复制。

试播不写文件。保存只追加到 `.cfiwv/scenes.yaml`，也能新建此文件。已有文件需为 v2，且 `scenes` 为末尾的普通列表。旧版、损坏文件、重复 ID 和不存在的交互会阻止保存。先保存编辑器里改动过的方案文件。试播后发生冲突时，核对最新地图和步骤，再试播。不会替你更新原方案。

关闭整个画布会丢失未保存的编排。已保存的方案不随画布撤销，需要回退时请在文件或版本控制中处理。可用 `cfiwv scene verify --root . --strict` 检查，包括缺少讲解等警告。

## 场景 v2：帧与步

```yaml
schema: cfiwv-scenes/2
scenes:
  - id: command-to-canvas
    title: 命令到画布
    interval: 4                 # 秒，本场景每步默认间隔（1–60）
    frames:
      - id: l0-chain
        level: 0                # 0 / 1 / 2
        title: L0：一次打开画布命令
        steps:
          - kind: internal
            title: 命令只是注册
            note: activate 只挂命令、CodeLens、状态栏
            syms: [function:src/extension.ts:activate]
            internal: { label: 注册命令、CodeLens、状态栏 }
          - kind: flow
            title: 组装并投递模型
            interval: 6
            syms: [method:src/canvasPanel.ts:CanvasPanel::reload,
                   method:src/canvasPanel.ts:CanvasPanel::post]
            flow: [[method:src/canvasPanel.ts:CanvasPanel::reload,
                    method:src/canvasPanel.ts:CanvasPanel::post]]
      - id: l1-view
        level: 1
        title: L1：谁把活接过去
        steps:
          - kind: flow
            title: 入口把活交给宿主管线
            syms: [group:g-entry, group:g-host]
            flow: [[group:g-entry, group:g-host]]
```

| 概念 | 规则 |
|---|---|
| scene | `id`/`title` 必填；`subtitle`/`interval`/`frames` 可选；有 error 的场景整条丢弃 |
| frame | `id` + `level`（0/1/2）+ `steps`；一帧内步序即播放序 |
| step | `kind: internal` 恰好 1 个符号；`kind: flow` 至少 2 个符号；不写时按符号数推断 |
| 符号域 | L0 用函数/方法符号（必须在画布 `nodes` 里）；L1/L2 用 `group:<id>`，普通符号按 `liftIndex` 抬升 |
| 间隔 | 秒，1–60；优先级：步 > 帧 > 场景；播放器输入框可覆盖整场 |
| 过渡 | 步间切帧，不做插值动画；高亮与流动由播放器负责 |

播放时：本步之外的节点/边变暗，本步节点高亮、`flow` 边流动；自动 `fitView` 到本步；步所在层与当前层不同会先切层再计时；末步自动停。单步模式按 ▶ 前进一步并停。

从头预览、草稿试播和播放中都可点层级标签、双击分组或选中节点后用 `Ctrl + 滚轮` 自由查看。手动切层会暂停在当前步骤。能对应到新图层时，画布会标出相关对象。点播放或选择步骤即可恢复方案指定的图层。

## 图栏与每步画法

`step.view` 可指向 `.cfiwv/views.yaml` 里的图 id，也可写内置画法名（`swimlane` / `sequence` / `callflow`；推荐图 id）。

- 点「打开图」后底部图栏显示本场景在该层的全览。泳道和调用流包含参与节点之间已有的边。
- **时序图**按方案的步骤及步内 `flow` 顺序绘制，保留内部动作和重复调用。相同编号表示同一步中的多条消息。点消息行即可暂停并定位到该步。顺序来自编排，未经运行追踪验证。
- 独立视图切换到时序图时，按显式 `edges` 的顺序展示。缺少有序边时只显示参与者并提示补充。需要逐步跳转时从方案全览打开。
- 滚轮滚动图栏，按住 Ctrl 或 ⌘ 再滚动可缩放。
- 图内单击节点联动画布选中；暂停时点击跳到第一个包含该符号的步；双击函数节点跳代码；容器可下钻。
- 画法页签：图 / Mermaid；标题栏可切「时序 / 泳道 / 调用流 / 框架」，同一节点集本地重排；框架图只用于 L2。
- 底部图栏的「选择已保存图」可直接切换 `scene.views` 推荐的架构图或任务视图；切换只更换当前投影，不修改 `groups.yaml`、节点归属或布局。
- 宿主推送的「本帧生成图」按原样显示；关闭后回到场景全览。

## 视图与 `from-frame`

`views.yaml` 存同层节点子集与校验规则，不复制节点、不存坐标；节点仍是画布上的同一批节点。`role: architecture` 表示项目总览，`role: perspective` 表示某个问题或流程的观察角度。任务视角可用 `basis` 指向总览视图。`cfiwv view check --root <项目>` 做校验（0 error 通过）。

```bash
# 先把某帧收成一张图（dry run）
cfiwv view from-frame --root . --scene command-to-canvas --step 8
# 确认后写入 views.yaml，并校验
cfiwv view from-frame --root . --scene command-to-canvas --step 8 --write
```

规则：节点 = 该帧讲到符号与当前层模型的交；边 = 当前层真实存在且两端在节点集的边；显式 `flow` 仅当该层存在该边时画入。`kind` 默认：L0 调用流、L1 泳道、L2 框架泳道（`--view` 可覆盖）。空选择报 `VIEW-FRAME-EMPTY`，超过 24 个节点报 `VIEW-FRAME-TOO-MANY`（拆图）。写盘前先校验，失败不写；生成后若是孤儿图会有 `VIEW-ORPHAN` 警告，挂到 `scene.views` 后消失。

画布里的等价入口：方案面板 → 图 →「本帧生成图」。

## 播放设置

| 设置 | 默认 | 作用 |
|---|---|---|
| `cfiwv.playback.intervalSec` | `3` | 场景/帧/步都未写 `interval` 时的默认间隔（1–60 秒） |
| `cfiwv.playback.singleStep` | `false` | 打开方案时默认单步模式 |

优先级：面板输入框 > 步 > 帧 > 场景 > 全局设置。

## 命令

```bash
cfiwv scene verify --root <项目>          # 场景校验（--strict 将 warning 视为失败）
cfiwv scene list --root <项目> [--json]
cfiwv view check --root <项目>
cfiwv view render --scene <id> --step <N> [--view <id|kind>] [--root <项目>]
cfiwv view from-frame --scene <id> --step <N> [--write] [--root <项目>]
```

`map check` 会同时检查场景能否抬升到 L1/L2（`scenes lift to L1/L2`）；每个 L1/L2 步都会做 lift 校验。
