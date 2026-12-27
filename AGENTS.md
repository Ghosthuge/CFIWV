# AGENTS.md — codetrail-cfiwv

> 本文件只写本仓库的定位、入口和具体约定。

## 仓库定位

CFIWV（`cpp-code-graph-CFIWV`）：VS Code 扩展 + 无头 CLI + agent skills + 画布/协作台/场景/视图/关系导读。
- 入口文档：`README.md`（定位、快速开始、文档目录）。
- 核心文档：`docs/usage.md`、`docs/workbench.md`、`docs/canvas.md`、`docs/scenes.md`、`docs/explain.md`、`docs/architecture.md`、`docs/implementation.md`（设计辅助与代码→架构的实现方案）。
- 主要代码：`src/`（扩展与 core）、`media/canvas/`（webview）、`cli/cfiwv.ts`（CLI）、`skills/`（agent skills，六个 skill 统一在此）。
- 架构真源：`.cfiwv/groups.yaml`；数据契约与设计流程见 `docs/` 与 `skills/cfiwv-design`。

## 先读什么

1. `README.md` 的目录与快速开始；按任务读对应 `docs/` 文档。
2. 改 skills 前先读 `skills/README.md`（含编写约定）；改架构/设计流程前读 `skills/cfiwv-architecture/SKILL.md` 或 `skills/cfiwv-design/SKILL.md`。
3. 动手前看 `git branch --show-current` 和 `git status --short`；不要覆盖已有未提交改动。

## 常用命令

```bash
npm ci
npm run typecheck
npm run build
node test/run.js
npm run package                 # 生成 cpp-code-graph-cfiwv-<version>.vsix
bash scripts/install-local.sh
bash scripts/install-cli.sh
cfiwv skill install --dest ~/.dsh/skills
cfiwv doctor --root <项目>
cfiwv map check --root <项目> --code <项目> --verify-lines
cfiwv map facts --root <项目>
cfiwv map overview --root <项目> --format mermaid
```

## 本仓约定

- **真源**：`.cfiwv/groups.yaml` 是架构图唯一真源；`docs/architecture.md` 的 facts 区块由 `cfiwv map facts` 生成，可 `--check` 核验。改图后同步跑 `map check --verify-lines` 与 `map facts --check docs/architecture.md`。
- **版本**：唯一来源是 `package.json` 的 `version`；构建注入扩展/CLI，VSIX/安装文件名由 `scripts/package.js` 读取。发版用 `node scripts/release.cjs patch|minor|major`（支持 `--dry-run`）；不要在文档里写死版本号。
- **文档**：README 作为目录；文档保持精简；仓库不内置静态架构图/图片（需要时用 `cfiwv map overview --format mermaid` 或让 AI 按 `groups.yaml` 生成 SVG/Mermaid）。
- **skills**：本仓 `skills/` 是所有 `cfiwv-*` skill 的唯一 canonical 来源（含 `cfiwv-guide` / `cfiwv-node-context`，不再有 `dsh/skills/`）。改完 skill 要跑 `cfiwv skill install --dest ~/.dsh/skills --force`、`cfiwv skill check --dest ~/.dsh/skills`、`node test/run.js test/core/skills.test.js`；`skills/README.md` 有 Agent Skills 编写约定。
- **构建产物**：`out/`、`media/dist/`、`*.vsix`、`node_modules/` 不入库；本地安装包只作临时产物。
- **架构图模式**：本仓库自己的图是证据态（从代码取证）；需求→架构→代码的设计态流程见 `README.md`、`docs/workbench.md`、`skills/cfiwv-design`。
- **浏览器测试**：浏览器/截图类用例依赖本机 Edge/Chrome 与 WSL/Windows 环境；跑不了时如实写未验证，不把它当通过。
- **提交**：默认只 commit 不 push；提交信息写清动机；不把草稿、临时脚本、实验产物混入提交；改行为同时更新 README/docs/skills。

## 修改后的验证

- 代码：`npm run typecheck` + 相关 `node test/run.js test/...`；必要时 `npm run build`。
- 图/文档：`cfiwv map check --root . --code . --verify-lines`；`cfiwv map facts --root . --check docs/architecture.md`；确认 README 与 docs 链接有效。
- skills：`node test/run.js test/core/skills.test.js test/core/cli-skills-install.test.js`，并按需重新安装到 `~/.dsh/skills`。
