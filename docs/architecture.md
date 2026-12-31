# 架构总览：两个入口，一份核心

<!-- cfiwv-facts:start -->
> 本段由 `cfiwv map facts --root <target>` 自动生成；改图后重跑，`map facts --check <file>` 会对比本段。不要手改数字。
- schema: `cfiwv-groups/1` · profile: `plugin`
- 总量: nodes 59 · edges 59 · symbols 59 · L1 16 · L2 7
- 分带: entry 3 · core 2 · analysis 2
- 模块: mod-host（entry，L1 2 / L0 8） · mod-lang（analysis，L1 2 / L0 5） · mod-facts（analysis，L1 2 / L0 7） · mod-canvas（core，L1 2 / L0 9） · mod-design（core，L1 3 / L0 11） · mod-render（entry，L1 2 / L0 7） · mod-cli（entry，L1 3 / L0 12）
- 跨模块: 10 对 / 26 条（mod-host→mod-lang 3 · mod-host→mod-canvas 4 · mod-host→mod-design 1 · mod-host→mod-render 1 · mod-host→mod-cli 1 · mod-canvas→mod-render 1 · mod-design→mod-canvas 3 · mod-cli→mod-facts 3 · mod-cli→mod-canvas 2 · mod-cli→mod-design 7）
- 模块内: 33 条（同 L1 23 · 同 L2 跨 L1 10）
<!-- cfiwv-facts:end -->

> 真源：[`.cfiwv/groups.yaml`](../.cfiwv/groups.yaml)（7 个 L2 模块 / 16 个 L1 构件 / 59 个代表 L0 / 59 条边）。
> [项目全景排布](../.cfiwv/views.yaml)将两个入口放在共享核心两侧。可在[离线原型](prototypes/architecture.html)体验交互，或用「看架构」读取当前项目。Mermaid 总览用 `cfiwv map overview --format mermaid`。

## 一句话

CFIWV 不是一个程序，而是**两个入口共用一套 core**：

- **VS Code 扩展**（`src/` + `media/canvas/`）：命令/CodeLens/状态栏接入、画布面板、协作台、场景播放与视图渲染；
- **无头 CLI**（`cli/cfiwv.ts` + `src/core/`）：同一套真源、校验、投影、导出、导读与设计工具，在终端、CI 和 agent 侧运行；
- 两者通过纯 Node 的 core 共享逻辑；`src/core`、`cli`、`src/parser`、`src/graph` 不 import `vscode`；webview 只接收 `postMessage` 模型，不直接读盘。

## 七个模块

| L2 模块 | band | 职责 | L1 构件 | 代表 L0 |
|---|---|---|---|---:|
| `mod-host` | entry | 激活扩展，注册命令/CodeLens/诊断，托管画布面板与接入、读盘、建模、报文 | 入口与命令注册；画布面板与接入 | 8 |
| `mod-lang` | analysis | 光标/文档符号 → 规范符号 id；语言适配与解析兜底 | 语言注册与规范符号 id；光标解析与兜底 | 5 |
| `mod-facts` | analysis | 扫描 C/C++ 源文件 → 解析 → 建图 → IR → 静态投影与离线证据 | 源文件扫描与事实汇编；解析、建图、IR、静态投影 | 7 |
| `mod-canvas` | core | 合并读写真源与片段；分层模型、lift、分组投影、场景/视图校验与导读 | 真源与模型；场景、视图与解释 | 9 |
| `mod-design` | core | 设计态、骨架/架构文档、结构门禁、doctor、schema、设计规则、迁移与别名 | 设计态与骨架；门禁与一致性校验；演进 | 11 |
| `mod-render` | entry | 模型 → React Flow 节点/边、折叠与分带、跨带布线；底部图栏与 SVG 图 | 模型与布线；画布根组件与图栏 | 7 |
| `mod-cli` | entry | CLI 入口与 `map` 子命令分派、设计编写命令、skill 分发；选区/节点/边上下文 | CLI 查询；CLI 编写；Agent 上下文 | 12 |

职责、每个 L1/L2 的 `description`、59 个 L0 的 `label/note/file/line` 以 `.cfiwv/groups.yaml` 为准。

## 能力范围与架构对象

`.cfiwv/architectures.yaml` 在 `cfiwv` 范围内声明 5 个能力对象。它们不复制 L0，只通过 membership 复用现有构件、函数和分组；规则见 [architectures.md](architectures.md)。

| 对象 | 职责 | 主要映射 |
|---|---|---|
| `cfiwv.fact-model` | 代码事实与画布模型 | `mod-facts`、`mod-canvas`、`loadMapDoc`、`buildCanvasModel` |
| `cfiwv.design-gates` | 设计态与校验门禁 | `mod-design`、`g-design-build`、`g-design-verify`、`runCanvasCheck` |
| `cfiwv.workbench` | 画布工作台与 AI 深入说明 | `mod-host`、`mod-render`、`g-host-panel`、`g-render-panels`、`g-scene-views` |
| `cfiwv.arch-scope` | 架构范围、增量扩展与会话恢复 | `g-scene-views`、`validateViews`、`g-cli-authoring`、`g-agent` |
| `cfiwv.agent-interface` | 无头 CLI 与 Agent 接口 | `mod-cli`、`g-cli-query`、`g-cli-authoring`、`g-agent`、`main`、`cmdContext` |

关系使用 `depends_on`、`runtime_flow` 和 `evidence`。范围与视图的绑定：`architecture` 是 `role: architecture`、`scope: cfiwv` 的总览图；`frame-open-canvas-l0-chain` 是带 `basis: architecture` 的 L0 视角；`open-canvas` 场景通过 `views` 引用这两张图。

## 四条运行链

1. **接入一个函数**：`activate` 注册命令/CodeLens/诊断 → `attachFromEditor` 解析光标（先经语言适配器解析定义，再退回当前函数）→ `attachFocus` 追加节点/注解 → 画布 `show`/`reload`。
2. **画布与模型**：`show → reload → loadMapDoc → post → buildCanvasModel → webview`；`onMessage` 处理属性/建组/删改/导出，`saveGroups`/`updateAnnotation` 原子写回；`explain` 与 `buildNodeContext` 只读。
3. **协作台**：`workbenchModel` 生成概念/关系/路径与提案视图；`acceptProposal` 以 revision 校验后一次写入（可撤销）；`walkEvidence` 校验路径步骤与源码；`moduleStub` 生成/预览骨架。`canvasCheck`/`mapDoctor` 校验 `knowledge`。
4. **CLI 与 Agent**：`main → cmdMap` 分派 `map` 子命令；`cmdExplain`/`cmdMapCheck`/`cmdDoctor` 等复用 core；`context` 读取选区与图，`buildNodeContext`/`writeSelection` 提供只读上下文；`cmdSkill` 分发 skills；`map export --format json` 导出完整作者模型。

## 不变量

- **真源唯一**：`.cfiwv/groups.yaml`（可带 `includes:` 片段合并）是画布/模型/场景/视图的唯一数据源；`scenes.yaml`、`views.yaml`、`code-map.yaml` 是各自契约；`local/` 只存本机坐标/视图偏好。
- **画布只画接入的内容**：解析/IR 不自动灌进画布；静态证据通过 `explain --static` 只读接入。
- **webview 不读盘**：数据来自宿主推送；读写、解析、校验都在宿主与 core。
- **分区按职责划分**。扩展和 CLI 是两个入口。它们都依赖共享核心。语言适配和静态分析分别提供光标解析与离线证据，Webview 负责展示。
- **设计与证据分离**：`mode: design`、`code-map.yaml`、`scaffold`、`arch doc` 用于先画架构；证据态用 `file:line` + `--verify-lines` 核对。
- **事实架构与任务视角分离**：`groups.yaml` 和 `role: architecture` 的 L2 framework 视图描述项目结构；`scenes.yaml` 与 `role: perspective` 的 views 描述启动、请求或故障等观察路径，后者不能重排或替代前者。

## 范围与验证

- 代码事实图聚焦核心运行时与 CLI 入口/契约；协作台与 requirements 功能（`src/core/workbench.ts`、`workbench.jsx`、`requirements.ts` 等）见 [workbench.md](workbench.md)，不逐个列为 L0；跨模块能力与增量扩展由 [`.cfiwv/architectures.yaml`](../.cfiwv/architectures.yaml) 的 5 个对象表达。
- `cfiwv map check --root . --code . --verify-lines`：`verify-lines 59/59`、`canvas map OK`（仅 `DRIFT-UNSTAMPED`；树干净后按需 `--stamp`）。
- `cfiwv architecture check --root . --json`：5 个对象 / 23 条 membership / 6 条关系，0 issue；`cfiwv view check --root .` 0 warning，`cfiwv scene verify --root .` 7 scene valid。
- `cfiwv map facts --root . --check docs/architecture.md`、`.cfiwv/facts.md`、`.cfiwv/investigation.md`：通过。
- 全量测试：`node test/run.js` 的非浏览器用例通过；浏览器冒烟依赖本机 Edge/Chrome 与 WSL→Windows node 互操作，环境不满足时单独报告。
- `npm run typecheck`：通过。
