# cfiwv skills（随插件发布）

六个 skill 都放在 `skills/` 下，一起构成「出图 → 讲解 → 问答」的闭环，入口都从同一个 checkout 出发：

- `shared/` —— 共享的运行环境与命令参考。`00-运行环境与命令速查.md` 被各 skill 共同引用，
  包含占位符定义（`<plugin>`/`<cfiwv>`/`<target>`）、环境检查清单、命令速查表、缺省陷阱、语言覆盖三档表、dock UI 说明。
- `cfiwv-architecture/` —— 自顶向下给一个代码库画 CFIWV 架构图（L2→L1→L0，L2 就是框架层）；
  先按「需求/约束 → 模块 → 接口/契约 → 依赖 rationale → check → export/arch doc」建闭环再展开：
  `SKILL.md` 先区分局部查询、架构总览和完整交付。先看目标的 README 与架构资料，按需读 `references/00–09` 的相关章节（`09` 覆盖 scaffold/schema/aliases 三个新特性），`examples/` 只教形态不教事实。
  用 `<cfiwv> map check` 做结构门禁、`canvas-metrics.cjs` 做布局指标。
- `cfiwv-scene/` —— 图稳定后编排可播放的 `.cfiwv/scenes.yaml`（`cfiwv-scenes/2`：帧 + 步）。
- `cfiwv-design/` —— 先设计后实现：`.cfiwv/groups.yaml`（`mode: design`）+ `.cfiwv/code-map.yaml`，
  `cfiwv arch doc` / `codemap scaffold` 生成文档与骨架；实现后交 `cfiwv-architecture` 转证据态。
- `cfiwv-diagram/` —— 给某个方案/帧画「同一层节点的另一种排布」：`.cfiwv/views.yaml`，`cfiwv view check` 门禁。
- `cfiwv-guide/` —— agent 入口路由：先判断用户处在哪个阶段，再交棒给上面的 skill。
- `cfiwv-node-context/` —— 解析画布 token（`/cfiwv:node:`、`/cfiwv:edge:`），跑 `cfiwv context` 读节点/边上下文。

## 使用

```bash
cfiwv skill path                                # 插件仓库根（skill 里 <plugin> 的真值来源）
cfiwv skill install --dest ~/.dsh/skills        # 复制到指定目录（agent 才看得见）；--dest 必填
cfiwv skill check   --dest ~/.dsh/skills        # 校验已装副本与仓库一致
```

`--dest` **必须显式指定**（缺了打印 usage 并 exit 2）。常用目标
`~/.dsh/skills`（本机 agent）、`<repo>/.dsh/skills`（项目内）、`~/.agents/skills`（对应运行时）。
新机器先把 CLI 装进 PATH：`bash <插件目录>/scripts/install-cli.sh`（默认 `/usr/local/bin/cfiwv`，可 `--dest`）。

`cfiwv skill list/install/check` 只扫 `<checkout>/skills`，六个 skill + `shared/` 一起装进 `--dest`；
VSIX 的 `skills/` 目录也包含全部六个 skill。

没装时 `skill check` 报 `not installed` 属正常状态。skill 里出现的占位符只有三个：
`<plugin>`（`cfiwv skill path`）、`<cfiwv>`（`cfiwv` 或 `node <plugin>/out/cli/cfiwv.js`）、
`<target>`（被画的目标仓根）。运行环境、命令速查、语言覆盖等共享内容见 `shared/00-运行环境与命令速查.md`；
新特性（scaffold/schema/aliases）见 `cfiwv-architecture/references/09-新特性指南.md`。
详见仓库根目录的 [README](../README.md) 与 `cfiwv skill --help`。

## 编写约定（参考 Agent Skills）

- **一个目录一个 skill**：`<name>/SKILL.md`；frontmatter 的 `name` 与目录名一致，`description` 写清“做什么 + 什么时候用 + 触发词”，控制在 1024 字符内。
- `SKILL.md` 控制在 500 行内，只放路由、门禁、关键步骤；长命令表、案例、错误码放 `references/`，可执行小工具放 `scripts/`，模板放 `assets/`；引用用相对路径。
- 共享参考目前放在 `shared/`（`cfiwv skill install` 会把它一并装到目标目录）；若把单个 skill 复制到其他工具，需同时带上 `shared/` 或在 skill 内注明依赖。
- 改动 skills 后：`cfiwv skill install --dest ~/.dsh/skills --force`、`cfiwv skill check --dest ~/.dsh/skills`，并跑 `node test/run.js test/core/skills.test.js`；docs/README 与 skills 保持一致，不写死版本号。
- 不把草稿、日志、临时脚本、生成图片/VSIX 放进 skill；经验记录放工作区的 `ai-experience/`，不混入产品 skill。
