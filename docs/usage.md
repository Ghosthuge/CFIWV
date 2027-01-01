# 使用手册

## 安装

需要 Node 18+。在仓库根目录：

```bash
# 扩展：构建并装进 WSL 的 VS Code Server；之后在 VS Code 执行 Developer: Reload Window
bash scripts/install-local.sh

# CLI：把 cfiwv 放进 PATH（默认 /usr/local/bin；--dest 可换目录）
bash scripts/install-cli.sh
cfiwv --version

# skills：装到 agent 实际读取的目录（--dest 必填）
cfiwv skill install --dest ~/.dsh/skills
```

也可以 `npm run package` 生成当前版本的 `cpp-code-graph-cfiwv-<version>.vsix`，再执行 `bash scripts/install-remote.sh <生成的 vsix>`。`cfiwv doctor --root <项目>` 会显示 node、Graphviz、浏览器、git、图与本地状态，先跑一次可快速定位环境问题。

## 按需补图

选中节点或连线，按 `Ctrl+Alt+U`，直接在 DSH 说需求。普通提问在对话里解决。明确要求补图时，在原图右侧查看改动并确认。详见[画布操作](canvas.md)与[单步补图](workbench.md)。

## 结构化知识

[知识库](workbench.md) 支持从项目文本选区建立知识卡，记录数值、公式、适用条件、步骤与来源。可独立使用，也可复用代码节点。用 `cfiwv map refs --ref concept:weighted --json` 查询加权平均示例的使用者。

## 两个方向的工作流

### 需求 → 架构 → 代码（设计态，可选）

1. 只有在明确要设计一个尚未实现的系统时才走设计态。打开项目目录，按 `Ctrl+Alt+L` 打开画布，直接按 `Ctrl+Alt+U` 告诉 AI 目标和约束。
2. AI 会在对话中追问目标、验收条件与模块边界，并把模块、构件、契约和依赖整理成待确认变更。模块和构件可以暂时没有实现，图处于 `mode: design`。
3. 需要目录分配或骨架时，让 AI 继续对话，或使用 `.cfiwv/code-map.yaml` 与 `cfiwv codemap scaffold --root <项目> [--lang cpp|ts|js|py] [--write]`。先预览，再写入，不覆盖已有文件。
4. 生成架构文档：`cfiwv arch doc --root <项目> --out docs/arch`（`--check` 检查是否与图同步）。
5. 按骨架实现代码后，把函数接入画布、补 `file:line` 与证据、删 `mode: design`，转入证据态并跑完整门禁。也可先交 `cfiwv-design` skill，由它按 D0–D6 引导。

### 代码 → 架构（证据态）

1. 在函数内按 `Ctrl+Alt+J`（或状态栏「⊕ 接入画布」/ CodeLens / 右键菜单）把函数接入画布。C/C++、TypeScript、JavaScript 和 Python 支持编辑器接入。其他语言可注册[适配器](adapters.md)或手写 `groups.yaml`。
2. 在画布上拉边、框选建构件/模块、按带分区；属性栏可改标签、备注、颜色、契约与边理由。
3. 用 `cfiwv map check --root <项目> --code <源码根> --verify-lines --json` 检查整个证据图。查看 `counts.l0` 中的 `ungrouped` 和 `missingLocation`。前者是实际无 L1 的节点数，后者统计位置字段缺失，文件不存在和错行另看 `issues`。短名命中仍需核对是否是定义。
4. 需要讲解时写 `scenes.yaml` / `views.yaml`（见 [scenes.md](scenes.md)），或用 `cfiwv explain` 生成关系导读。

新建 L0 节点只需要唯一 ID。可先用 map node add <id> --root <项目> --write 接入，或在画布点击“添加节点”后输入 ID。label、file、line、note、kind 都是可补充属性，后续由属性栏或 AI 填写。需要一次性绑定已有构件时，再额外使用 --group 和属性参数。组关系写在 edges，多个概念可引用同一节点。

只看一处可用 `cfiwv map model-dump --root <项目> --level 0 --group <构件ID> --compact`。返回构件和直接相邻的函数，按 `band` 区分归属。看模块内部则用 `--level 1 --group <模块ID>`。省略 `--group` 可看指定层全图。紧凑输出省略布局、场景与视图，截图使用完整导出。

## `.cfiwv/` 数据文件

| 路径 | 写入方 | 入库 | 说明 |
|---|---|---|---|
| `.cfiwv/groups.yaml` | 画布 / 协作台 / CLI / 手写 | 建议 | 唯一真源：`nodes`、`symbols`、`groups`、`edges`、`requirements`、`decisions`、`knowledge`、`bands` 等 |
| `.cfiwv/aliases.yaml` | 作者 | 可选 | 高频长 id 的 `$短名` |
| `.cfiwv/code-map.yaml` | 作者 / 设计态 | 可选 | 模块 → 目录/文件的映射，供 `arch doc` 与骨架生成 |
| `.cfiwv/scenes.yaml` | 作者 / AI / 工具 | 可选 | 场景（帧 + 步），见 [scenes.md](scenes.md) |
| `.cfiwv/views.yaml` | 作者 / 工具 | 可选 | 同层节点子集的图定义 |
| `.cfiwv/local/` | 宿主画布 | 不入库（gitignore） | 本机布局、折叠/紧凑视图、选区状态 |
| `.cfiwv/static/`、`.cfiwv/exports/` | CLI | 不入库 | 静态调用证据缓存与导出产物 |

`groups.yaml` 可用 `includes:` 合并 `.cfiwv/maps/*.yaml` 片段，适合多个 agent/人并行维护不同模块。

## CLI 常用命令

完整命令表见 [skills/shared/00-运行环境与命令速查.md](../skills/shared/00-运行环境与命令速查.md)。常用：

```bash
cfiwv doctor --root <项目>                                   # 环境/图/local/git 预检
cfiwv map doctor --root <项目>                               # 跨文件引用一致性
cfiwv map schema --root <项目>                               # .cfiwv/*.yaml 对照 JSON Schema
cfiwv map check --root <项目> --code <项目> [--verify-lines]  # 结构门禁（可 --json / --baseline / --stamp）
cfiwv map facts --root <项目> [--out FILE] [--check FILE]     # 计数/分带/模块对/边拆分事实块（声明边与 L0 边分列）
cfiwv map refs --ref <group:id|function:…|concept:…> [--json]   # 谁引用了它（组成员 + 图边）
cfiwv map anchor --file <文件> --key <字段或标题> [--json]      # 列出重名键及各自的路径
cfiwv map anchor --file data.json --pointer /frames/1/LEN --json
cfiwv map anchor --file board.md --text 上电使能延迟 --similar --json  # 近似段落，省略 --similar 则按行查原文
cfiwv map group set mod-store --role storage                   # 预演，核对后加 --write
cfiwv map edge set group:api group:store --flow data           # 保留原标签和证据
cfiwv modules suggest --root <项目> [--write]                 # 模块建议（默认 dry-run，--write 才落盘）
cfiwv map overview --root <项目> [--format mermaid|json]      # 零依赖架构总览
cfiwv map export --format json --root <项目> --out /tmp/map.json
cfiwv map --layer W|I|F|C --root <项目> [--focus SYM] [--format dot|svg|mermaid|json]
cfiwv map size-probe --root <项目> [--json]
cfiwv map drift --root <项目> [--code <项目>]                 # 图与代码 HEAD/工作树的漂移
cfiwv explain --anchor <sym> --root <项目>                    # 关系导读（见 explain.md）
cfiwv scene verify --root <项目>                              # 场景校验
cfiwv view check --root <项目>                                # 视图校验
cfiwv view from-frame --root <项目> --scene ID --step N [--write]
cfiwv context --selected --root <项目>                        # agent 读取当前选区上下文
cfiwv skill list|install|check ...                            # skill 分发
cfiwv codemap check --root <项目>                             # code-map 与模块归属校验
cfiwv codemap scaffold --root <项目> [--lang cpp|ts|js|py] [--write]  # 预览/生成代码骨架
cfiwv arch doc --root <项目> [--out docs/arch] [--check]      # 生成/校验架构文档
```

CLI 静态扫描默认跳过超过 8 MiB 的文件并报告原因。可用 `--max-file-bytes` 或 `.cfiwv/config.yaml` 的 `maxFileBytes` 调整字节上限。单文件解析超时会记录错误并继续处理其他文件。

`cfiwv index`/`cfiwv ir` 为 C/C++ 静态事实层提供扫描与 IR 导出；`map --layer F|C` 与 `explain --static` 依赖它。

`map symbol|node|group|edge|alias …` 支持 `--fragment maps/<模块>.yaml` 写 include 片段；不加 `--fragment` 时只写主文件，跨 owner 写入会被拒绝并提示该加哪个 fragment。`map --layer W|I` 会把 `groups.yaml` 里的声明边投影到对应层：超出当前层的边被跳过、不计入 ungrouped。

## VS Code 设置

| 设置 | 默认 | 作用 |
|---|---|---|
| `cfiwv.include` / `cfiwv.exclude` | C/C++ glob / 常见构建与依赖目录 | 静态扫描范围 |
| `cfiwv.maxFiles` | `3000` | 单次扫描文件上限 |
| `cfiwv.codeLens` | `true` | 函数上方显示「⊕ 接入画布」 |
| `cfiwv.respectGitignore` | `true` | 扫描时参考 `.gitignore` |
| `cfiwv.unassigned` | `allow` | `forbid` 时有未归属符号即报错 |
| `cfiwv.includeThirdParty` | `false` | 扫描是否纳入第三方目录 |
| `cfiwv.ai.contextLines` | `0` | 复制节点提示词时附带的源码行数（0–40） |
| `cfiwv.playback.intervalSec` | `3` | 场景/帧/步都没写 `interval` 时的默认间隔（1–60） |
| `cfiwv.playback.singleStep` | `false` | 打开方案时默认单步模式 |

项目级设置可写在 `.cfiwv/config.yaml`；画布坐标与视图偏好保存在 `.cfiwv/local/`。

## 排错

- 先跑 `cfiwv doctor --root <项目>`；图结构用 `cfiwv map doctor` + `cfiwv map schema`。
- 校验命令必须写全双根：`--root <项目> --code <项目>`；缺 `--code` 会提示 `FILE-CHECK-SKIPPED`。
- `--format svg`：Graphviz 可用时走 `dot`，否则使用内置分层 SVG；`cfiwv doctor` 会显示 `graphviz` 检测结果。
- 截图/浏览器冒烟需要 Edge 或 Chrome；`cfiwv doctor` 会报告可用浏览器路径。
- 校验失败时看回执里的规则码与修复提示；`--strict` 把 warning 当失败，用于 CI。

## 多项目工作区与项目根

CFIWV 不再默认把第一个工作区目录当成项目根。扩展会优先使用当前编辑器文件向上最近的 `.cfiwv/groups.yaml`，只有一个候选项目时才自动选择。存在多个候选时，打开画布会让你选择，也可以执行「CFIWV: 选择 CFIWV 项目根目录」。CLI 在子目录中运行时同样向上寻找最近的地图；多个项目时请明确传入 `--root`。

```bash
cfiwv map overview --root /path/to/project
```

同一项目的 `.cfiwv/maps/*.yaml` 通过 `includes` 合并。子目录中的另一份 `.cfiwv/groups.yaml` 是独立项目，不会被自动合并。
