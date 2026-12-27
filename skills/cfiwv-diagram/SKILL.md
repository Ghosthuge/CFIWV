---
name: cfiwv-diagram
description: 为 CFIWV 画布（cpp-code-graph-CFIWV）的某个方案/步骤画「同一层节点的另一种排布」图：写 `.cfiwv/views.yaml`（只引用该层已有节点，不复制节点、不写坐标），把图挂到 scenes.yaml 的步骤或方案上，用 `cfiwv view check` 校验，并在画布窗口里预览。用于用户说「这一步/这个方案画成时序图、泳道图、调用流、框架图」「给这个演示配一张图」时。不要用它画架构图（那是 cfiwv-architecture）或编方案（那是 cfiwv-scene）。
---

# CFIWV 图（views.yaml）

## 运行环境（先读）

见 `../shared/00-运行环境与命令速查.md`。关键三点：
1. `<plugin>` = `cfiwv skill path` 的输出
2. checker 命令固定写 `<cfiwv> map check --root <target> --code <target>`
3. `<cfiwv>` = `cfiwv`（已安装）或 `node <plugin>/out/cli/cfiwv.js`

## 核心原则（一句话）

> **图不是新的数据，是同一层已有节点的一种排布。** 图上每个节点都必须已经是画布里的节点
> （`groups.yaml` 里的函数/构件/模块），图里只写**引用**：`nodes: [<sym>, …]` 与
> `edges: [[from, to], …]`。所以「点时序图上的节点 = 选中画布上同一层级的对应节点」永远成立，
> 图随项目提交，节点身份与画布共用 `groups.yaml`。

图的用途要和架构总览区分开。项目总览的 L2 `framework` 图使用 `role: architecture`。某个启动流程、请求链或故障路径产生的是任务视角，使用 `role: perspective`，必要时用 `basis` 指向总览图。任务视角只选择真实节点和真实边，不改变默认架构图。

三条红线：

1. 不写坐标、节点标签或颜色。场景图用 `layout.direction` / `layout.lanes` 提示布局。项目全景另支持 L2 `framework` 的 `layout.grid`，维护方案时保留它，规则见 `cfiwv-architecture`。
2. 不复制节点、不发明边：`edges` 里每一对端点都必须在该层的真实关系里（`cfiwv view check` 会报 error）。
3. 一个方案最多挂 **2 张图**（推荐 1 张）；先有方案，用户需要图时再加。

## 什么时候画哪种（选 1 张就够）

| 用户想问 | kind | 层级 |
| --- | --- | --- |
| 谁在哪条泳道里动手、模块边界 | `swimlane` | L0/L1/L2 |
| 先后顺序、消息往返 | `sequence` | L0/L1/L2 |
| 从入口出发第几跳 | `callflow` | L0/L1/L2 |
| 模块按 band 分带（缺省 host/feature/support，或项目声明的 `bands:`） | `framework` | 仅 L2 |

## 写文件：`.cfiwv/views.yaml`

```yaml
schema: cfiwv-views/1
views:
  - id: play-pipeline-l1          # 稳定 kebab-case
    title: 一次播放：模型 → 渲染
    level: 1                      # 0/1/2；节点必须都属于这一层
    kind: sequence                # swimlane | sequence | callflow | framework
    source: ai                    # hand=人画；ai=AI 生成
    role: perspective             # 任务视角；项目总览用 architecture
    # basis: architecture-default # 可选：指向已存在的事实架构视图 id
    note: 帧级并集的顺序来自场景，不是目录
    nodes:                        # 3–8 个最合适；上限 24
      - group:g-host
      - group:g-webview-entry
      - group:g-canvas-data
    edges:                        # 可选；缺省=两个节点在本层已有的关系
      - [group:g-host, group:g-webview-entry]
```

挂到方案上（二选一或都用）：

```yaml
# .cfiwv/scenes.yaml
scenes:
  - id: scene-playback
    views: [play-pipeline-l1]     # 方案级：面板上出现「图」按钮，1–2 张
    frames:
      - id: l1
        level: 1
        steps:
          - title: 渲染构件负责播放
            view: play-pipeline-l1   # 步级：播放到这一步自动弹出这张图
            syms: [group:g-webview-entry, group:g-canvas-data]
```

## 流程（照着做）

1. **看现有图与层级**（不要凭空想）：
   ```bash
   <cfiwv> view check --root <repo>                    # 现有图是否一致（0 error 才是门禁）
   <cfiwv> view list  --root <repo>                    # 场景 / 帧 / 步数（render 要 --scene + --step）
   <cfiwv> map --root <repo> --layer I --format json   # L1 构件（--layer W = L2 模块）
   <cfiwv> scene list --root <repo>                    # 方案与步 id（v2 帧+步）
   ```

   选层用 `--layer W|I|F|C`；视图相关命令用 `cfiwv view` / `cfiwv scene`。
   投影对应：`W` = 最上层模块（通常 L2）、`I` = 低一层（有 L1 时是构件），这两个只读 groups.yaml、任意语言可用；
   `F` / `C` 要先 `cfiwv index` 建静态事实表（只覆盖 C/C++）并给 `--focus`。
2. **选节点**：从这一步涉及的符号里挑 3–8 个；L1/L2 用 `group:<id>`，L0 用 `function:`/`method:`；
   只选同层节点（`view check` 会报 `VIEW-UNKNOWN-NODE` / `SCENE-VIEW-LEVEL`）。
3. **选 kind**：按上表；跨层/顺序不清时用 `swimlane` 最稳。
4. **写 views.yaml** + 挂到 `scenes.yaml`。
5. **校验到零 error**：
   ```bash
   <cfiwv> view check --root <repo>                       # 唯一门禁：0 error 才交付
   <cfiwv> view render --root <repo> --scene <id> --step <n> --view sequence
   <cfiwv> view render --root <repo> --scene <id> --step <n> --view swimlane --format json
   ```

   `render` 要的是 **`--scene` + `--step`**（把一个 step 投影成图）；`--view` 是**画法名**
   （`swimlane|sequence|callflow`），**不是 views.yaml 里的图 id**——图 id 是否有效用 `view check`。
6. **预览**：VS Code 里打开画布 → 方案面板 → 点图按钮；或让用户用 `canvas-shot` 截图。
7. 交付时说明：这张图引用了哪些节点、对应哪个步骤、kind 为什么选它。

## 常见错误（view check 会打）

- `VIEW-UNKNOWN-NODE`：节点不属于该层（或不存在）→ 换层或换节点。
- `VIEW-EDGE-UNKNOWN` / `VIEW-EDGE-SHAPE`：边两端不在 nodes 里，或这一层没有这条关系 → 删边或补节点。
- `VIEW-TOO-MANY-NODES`（>24）/ `SCENE-VIEWS-LIMIT`（方案挂 >2 张图，仅 warn）。
- `VIEW-ORPHAN`（warn）：图存在但没有被任何方案引用 → 要么挂上，要么删掉。
- `SCENE-VIEW-UNKNOWN` / `SCENE-VIEW-LEVEL`：场景引用了不存在的图 / 图的层级与 step 不一致（都是 error）。
- 写坐标/标签 → 字段被忽略（图只认 nodes/edges/layout 提示）。

## 不做的事

- 不画跨层大图（跨层是「方案 + 逐层帧」，不是一张图）。
- 图的数据源是画布节点：YAML-only 降级的仓（如无适配器的 Java 项目）也能写 views.yaml，但节点必须先出现在 `groups.yaml`。
- `framework` 只用于 L2；泳道顺序与标题来自模块的 `band`（项目声明了顶层 `bands:` 时就是它自己的带，定义见 `cfiwv-architecture/references/01`）；交付判据是 `cfiwv view check` 0 error。
- 不把 Mermaid 文本当数据（Mermaid 只是导出格式，真源是 views.yaml）。
- 不改 groups.yaml/scenes.yaml 的语义：图只引用。

## 从一帧直接生成图（可选，最省事的路径）

如果用户是在播放一个方案时说"这一步能不能有张图"，不要从零挑节点：直接拿这一帧的并集。

```bash
# 1. dry run，看看这一帧收成什么样（不写文件）
<cfiwv> view from-frame --root <repo> --scene <scene-id> --step <n>

# 2. 确认后写进 .cfiwv/views.yaml
<cfiwv> view from-frame --root <repo> --scene <scene-id> --step <n> --write

# 3. 图默认不挂到场景上：需要的话在 scenes.yaml 里加 scene.views: [<id>]，
#    或用 step.view: <id> 只在这一步打开；没挂的图会得 VIEW-ORPHAN (warn)
```

画布里等价入口：方案面板 → 图 → **本帧生成图**。

生成后的常见收尾（AI 该做的判断）：

- 节点太散（>10 个）→ 换一张更小的帧，或把这张图拆成两张；
- `VIEW-FRAME-MISSING` 说明帧里有符号不在该层 → 这张图可能应该画在另一层；
- `kind` 不合适（比如 L1 用了 `callflow`）→ 改 `kind` 或改图；
- 最后统一跑 `<cfiwv> view check --root <repo>` 到 0 error（唯一门禁）；
- 生成的图 id 形如 `frame-<scene>-<frame>-<n>`，重复生成会追加新图；不用的图及时删掉，避免留下孤儿图。
