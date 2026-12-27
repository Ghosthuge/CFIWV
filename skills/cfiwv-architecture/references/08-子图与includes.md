# 08 主图 + includes：可组合子图与多 agent 分工

一张主框架图可能包含很多子模块，而不同 agent 各写各的模块文件。本文件给这条路径的
**数据结构、合并规则、S2.5/S3/S4 分工流程、校验码与常见错误**。它不改变读者看到的
L2→L1→L0 分层：include 只解决**作者协作**，不改变图。

## 1. 什么时候用

用：

- 主图（`groups.yaml`）只定上层：`summary` / `profile` / L2 模块 / 跨模块关系；
- 每个模块（或子系统）一个 fragment 文件，交给一个 agent/人维护；
- 多个 agent 并行写图，最后合并成一张可校验、可分层浏览的图。

单文件图与 includes 图共用同一套校验；多人/多模块并行维护时再拆 include。

## 2. 目录与数据结构

```
<target>/.cfiwv/
  groups.yaml            # 主文件：唯一真源；新增可选 includes:
  maps/
    task.yaml            # fragment：schema: cfiwv-fragment/1
    eval.yaml
```

### 2.1 主文件 `.cfiwv/groups.yaml`

```yaml
schema: cfiwv-groups/1
summary: …                      # 一句话，主文件拥有
profile: service                # profile 只在主文件
includes:                       # 可选；相对 .cfiwv/ 的路径
  - maps/task.yaml
  - maps/eval.yaml
# 主图自己的 symbols / nodes / groups / edges 照旧；可引用 fragment 的全局 id
edges:
  - from: group:mod-task
    to: group:mod-eval
    label: 交接
```

- `includes` 只能是**字符串数组**；每项相对 `.cfiwv/`，**必须指向 `.cfiwv/maps/` 下的文件**。
- 禁止：绝对路径（`/x`、`C:\x`）、`~`、`..`（含 `maps/../x.yaml`）、反斜杠 `\`。
- 路径不合法 → `INCLUDE-PATH` error；文件不存在 → `INCLUDE-MISSING`。
- 环（A include B，B 又 include A）→ `INCLUDE-CYCLE`；同一条 include 链超过 8 层 →
  `INCLUDE-DEPTH`；同一 fragment 被 include 两次 → `INCLUDE-DUPLICATE`。
- 没有 `includes:` = 老的单文件图，checker/画布行为不变。

### 2.2 fragment `.cfiwv/maps/<module>.yaml`

```yaml
schema: cfiwv-fragment/1
id: task                 # 片段命名空间；缺省用文件名（这里即 task）
title: 任务生成
layer: feature           # 未声明 bands 时的默认带（三带）；声明了 bands 就写 band: <id>
# band: domain           # 自定义 bands 的主图里用这个：本模块 L2 的默认 band
owner: agent-task        # 可选，纯元数据：多 agent 分工标记（谁负责这个文件）
symbols: …               # 与主文件同构
nodes: …
groups: …
edges: …
views: …                 # 可选：模块自带的视图（同层节点子集），合并时按 id 去重
# scenes 不允许写在这里：跨模块场景放主文件（.cfiwv/scenes.yaml）
```

- `id` / `title` / `layer`（或 `band`）/ `owner` 是 fragment 元数据；`id` 缺省 = 文件名去掉扩展名。
  文件名里带 `.` 的（如 `maps/task.v2.yaml`）必须显式写 `id:`，否则文件名推断出的 id 过不了
  `[A-Za-z0-9_-]+`，报 `FRAGMENT-SCHEMA`。
- `layer` 是三带模式的默认带（只能是 `host` / `feature` / `support`）；主文件声明了 `bands:` 时，
  改用顶层 `band: <id>`（必须是主文件声明的 id），组内也可以直接写 `band:`。
  fragment **不能声明 `bands:`**（`BAND-IN-FRAGMENT`）；它只给**没写带字段的 L2 组**兜底，L1 不写带。
- fragment 里 `includes` 属于 include 链的防御能力（深度/环校验）；**正常模块 fragment 不要写**。
- `scenes` 出现在 fragment → `FRAGMENT-SCENES` error，删掉、放主文件。
- 一个 `maps/*.yaml` 的 `schema` 不是 `cfiwv-fragment/1` → `FRAGMENT-SCHEMA` error。

### 2.3 id 规则（多 agent 协作的纪律）

**所有 id 全局唯一**，合并时重复直接 error（不做静默覆盖）：

| id | 说明 | 重复时 |
|---|---|---|
| `group:<id>`（L1/L2 组） | 全图一份 | `INCLUDE-DUPLICATE` |
| `nodes:` 符号 id / `symbols:` 键 | 全图一份 | `INCLUDE-DUPLICATE` |
| `views[].id` | 全图一份 | 同 id 同定义 → 去重；定义不同 → `INCLUDE-DUPLICATE` |
| fragment `id` | 命名空间 | `INCLUDE-DUPLICATE` |
| 同一 fragment 文件 | 只能 include 一次 | `INCLUDE-DUPLICATE` |
| 边 `from→to` | 关系唯一 | 跨文件重复：合并成一条并给 `INCLUDE-DUP-EDGE` **warn**（先声明者获胜） |

同文件内的重复：`nodes` / `groups` / `views` 的重复 id 会报 `INCLUDE-DUPLICATE`（fragment 内也是）；
同一个 YAML 映射里的重复 `symbols:` 键按 YAML 规范 last-wins（解析器看不到重复，**不要写重复键**），
跨文件重复 symbol id 一定会报 error。

跨文件的边、跨文件的分组成员都**用全局 id**：fragment 可以写一条指向另一个 fragment
节点的边，只要那个 id 在合并后的图里存在；悬空端点由 checker 的 `EDGE-ENDPOINT` 抓。

## 3. 合并与校验（与单文件同一套规则）

合并顺序：**主文件 → includes 深度优先**（按 `includes` 数组顺序）。合并后：

- 图的节点/组/边 = 主文件 + 所有 fragment 的并集（同 `from→to` 的两条边只留一条，并给
  `INCLUDE-DUP-EDGE` warn；先声明者获胜）；
- **按合并后的图**重新跑全部规则：边端点存在、每函数恰好一个 L1、L2 的 `band` 合法、
  预算（`BUDGET-*`）按合并后的数量统计；
- 主文件的 `summary` / `profile` / `mode` 是唯一的；fragment 的同名字段不覆盖主图；
- `scenes.yaml` 与 `views.yaml` 照旧；fragment 的 `views` 在读取时合并进 views 文档。

回执里会**列出 fragment 来源**（这是区分“合并没有”的唯一证据）：

```
ok   nodes 4 · groups 4 · edges 3
ok   includes 2 fragment(s)
ok   fragment .cfiwv/maps/task.yaml  id=task · layer feature · owner agent-task  (nodes 2 · groups 2 · edges 1 · views 1)
# 自定义 bands 的 fragment 回执把 "layer feature" 换成 "band domain"（有哪个写哪个）
ok   fragment .cfiwv/maps/eval.yaml  id=eval · layer support · owner agent-eval  (nodes 2 · groups 2 · edges 1 · views 1)
```

`cfiwv map doctor` 同样按合并后的图工作，并直接列出 include 错误（缺失/环/重复/非法路径/
schema/scenes/layer），所以 S5 的硬前置仍是：**doctor 无 error，checker 末行 `canvas map OK`**。

S5/S6 的其余工具也读合并图：`canvas-metrics.cjs`、`map model-dump`（`canvas-shot` 吃后者）
对 include 工作区统计的是合并后的 nodes/groups/edges；include 组合坏了这两个脚本会 exit 1，
不会拿“只有主文件”的图当验收数字。`cfiwv map --layer W|I`、`map export`、`view check`、`arch doc`
遇到坏 include 同样拒绝出图（nonzero + 指向 `map doctor`）。

## 4. 多 agent 分工流程（在 S2/S3/S4 之间插一步 S2.5）

```
主 map owner（人 / lead agent）
  S2     定 summary/profile/L2 模块与 bands（缺省三带或自定义）
  S2.5   建 .cfiwv/maps/、fragment 清单与 owner 表；写主图 includes；给每个模块 agent
         分配一个 fragment 文件（写作用域 = 该文件）；先跑骨架校验
  S5     合并后跑双根 canvas-check + map doctor + metrics，冻结
模块 agent（每个只写自己的 maps/<module>.yaml）
  S3     写本模块的 L1/L0/边/证据 file:line；跑 <cfiwv> map check --root <target> 确认不破坏全局
  S4     独立审核按 fragment 进行（审核者只读该 fragment + 代码 + 合并回执）
主 owner
  S6     按 fragment 汇总 verdict，再交 cfiwv-scene / cfiwv-diagram
```

### S2.5 建 fragment 清单与 owner 表（主 owner 做）

先写清分工，再让 agent 动笔。产物写进 `investigation.md`（或单独 `fragments.md`）：

```markdown
## fragments（S2.5）

| fragment | id | owner | 负责 L2/L1 | 依赖（引用哪些全局 id） | 写作用域 |
|---|---|---|---|---|---|
| .cfiwv/maps/task.yaml | task | agent-task | mod-task / g-task | group:mod-eval（只读） | 仅本文件 |
| .cfiwv/maps/eval.yaml | eval | agent-eval | mod-eval / g-eval | 无 | 仅本文件 |

- 主文件写：summary / profile / includes / 跨模块边；**主文件不复制 fragment 的节点/组**。
- 全局 id 命名约定：`mod-<module>`（L2）、`g-<module>`（L1）；先到先得，重名即 error。
```

主 owner 这一轮只做三件事：

1. 建 `.cfiwv/maps/` 和每个 fragment 的**骨架**（`schema/id/title/layer/owner` + 空 `groups`）；
2. 主文件写 `includes:` + L2 模块（`layer` + `description`）；
3. 跑一次骨架校验：<cfiwv> map check --root <target>`，把 include/schema 类 error 清零（预算类允许挂起）。

### S3 按 fragment 展开（模块 agent 做）

- **只改自己的 `maps/<module>.yaml`**；不改别人的 fragment、不改主文件（跨模块边先报给主 owner）。
- 本模块 L1 → L0 → 边 → 注解（`label/note/file/line/kind`）按 `00` 与 `03` 正常写；
- 引用别的模块只用全局 id（`group:mod-x` / 函数 id），**不要复制**对方的节点；
- 每轮跑 <cfiwv> map check --root <target>`（合并后校验）：自己新增的 error 必须清零，
  **不许把别人的碎片搞红**；fixture 见 `examples/includes/`。
- 发现上层切法错 → 回主 owner 改 S2，不要在自己的 fragment 里“绕过”。

### S4 按 fragment 审核（独立 agent 做）

- 审核范围 = **一个 fragment + 它引用的代码 + 合并后回执**；不读作者结论；
- 抽验与本模块有关的 file:line、边、归属（`00` 的 S4 checklist 同样适用）；
- verdict 写到 `review.md`，按 fragment 一节；must-fix 注明回哪个 fragment/S3；
- 跨模块边与 L2 引用由主 owner 统一复核（fragment 审核者只确认本端证据）。

## 5. 校验码 → 改法

| 规则码 | 级别 | 对象 | 怎么改 |
|---|---|---|---|
| `INCLUDE-MISSING` | error | `includes` 条目 | 创建该 fragment，或从 `includes` 删掉它 |
| `INCLUDE-CYCLE` | error | include 链 | 断开环（A include B、B 又 include A） |
| `INCLUDE-PARSE` | error | fragment 文件 | 修 YAML：顶层必须是可解析对象 |
| `INCLUDE-DUPLICATE` | error | id / 文件 | 改掉重复 id；同一 fragment 只 include 一次；同 id 的 view 改成不同定义或删掉 |
| `INCLUDE-PATH` | error | `includes` 条目 | 相对 `.cfiwv/` 写、放在 `maps/` 下、用 `/`、不要 `..`/绝对路径 |
| `INCLUDE-DEPTH` | error | include 链 | 链深超过 8：合并中间层，正常用法只有一层 |
| `FRAGMENT-SCHEMA` | error | fragment 文件 | 顶层写 `schema: cfiwv-fragment/1`；`id` 只能字母/数字/`-`/`_`；`views` 必须是数组 |
| `FRAGMENT-SCENES` | error | fragment 文件 | 删掉 fragment 里的 `scenes`，场景放主文件 |
| `FRAGMENT-LAYER` | error | fragment 顶层 | 未声明 bands 时 `layer` 只能是 `host`/`feature`/`support` |
| `BAND-IN-FRAGMENT` | error | fragment 顶层 | `bands:` 只能写在主文件；fragment 用 `band:` 作为默认带 |
| `BAND-UNKNOWN` / `BAND-NO-DECL` | error | fragment 的 `band`/`layer` | 自定义主图里 fragment 的带必须 ∈ 主文件 `bands`；没声明 bands 就不要写 `band` |
| `INCLUDE-DUP-EDGE` | warn | 跨文件的边 | 同一 `from→to` 在多处声明：合并成一条，先声明者获胜；把重复的那条删掉 |

修 include 错误只动**相关文件**：不要因为一个重复 id 重写整张合并图。

## 6. 画布与 fragment 的边界（P2 已知限制）

**读**：画布读合并后的图，L0/L1/L2 都能看到 fragment 的节点与组。

**写**：只落 `groups.yaml`（主文件），并且**一切跨边界动作都被拒绝并弹 toast**（`MapWriteError`，
不会静默无操作、更不会破坏图）：

| 画布动作 | 对 fragment 拥有的对象 |
|---|---|
| 把主图节点拖进 fragment 的 L1 组 / 把 fragment 节点拖进主图组 | 拒绝（会删主文件 L1 或造双重归属） |
| 用 fragment 符号新建组 | 拒绝（双重 L1 归属） |
| 删除 / 改名 / 改标题、description 等 fragment 组 | 拒绝，提示“fragment 由 owner 维护，改 maps/xxx.yaml” |
| 改 fragment 符号的注解、接入/删除 fragment 节点 | 拒绝（同一 symbol id 不能出现在两个文件） |
| 添加/修改/删除 fragment 里已声明的边 | 拒绝（边归声明它的文件） |
| 撤销/重做（`replaceCanvasDoc`） | 只恢复主文件拥有的节点/组/注解/边；fragment 内容永远不写回主文件 |

- **保存时 include 组合已坏**（fragment 被删/改坏）：画布保存会**拒绝写入**并提示先修 include；
  即使使用加载时快照，也只写主文件自己的部分（不会把 fragment 内容复制进 `groups.yaml`）。
- fragment 里的组/符号/视图由它的 owner 直接改文件；改完重开画布（或触发 reload）即可看到。
- 视图：fragment 自带 `views` 会被合并（按 id）；`views.yaml` 仍是主视图文件，同 id 冲突以
  `views.yaml` 为准并报 `VIEW-DUP-ID` error。
- 场景：只放主文件（`scenes.yaml`），用全局 id 引用 fragment 的节点/组。

## 7. 一个最小可跑的例子

`../examples/includes/`（相对本目录）是一套 2-fragment 示例（只教形态、不教事实）：

```
../examples/includes/groups.yaml        # includes: maps/task.yaml, maps/eval.yaml + 一条跨模块边
../examples/includes/maps/task.yaml     # mod-task(L2) + g-task(L1) + 2 函数 + 自带 view
../examples/includes/maps/eval.yaml     # mod-eval(L2) + g-eval(L1) + 2 函数 + 自带 view
```

把它整体复制到某个临时 `<target>/.cfiwv/` 下即可验证形态：

```bash
<cfiwv> map check --root <target>
# 应看到：ok includes 2 fragment(s) + 两行 fragment 回执，末行 canvas map OK
```

## 8. 常见错误

| 症状 | 原因 | 改法 |
|---|---|---|
| `INCLUDE-DUPLICATE`：节点/组 id 重复 | 主文件或另一个 fragment 也声明了同一个 id | 一个 id 只在一个文件声明；引用方只写 `group:<id>`，不复制内容 |
| `EDGE-ENDPOINT`：fragment 的边端点不在 nodes | 端点符号没写进任何 fragment 的 `nodes`/`symbols`，或拼错 | 在拥有该符号的 fragment 里接 `nodes` + `symbols`，或改边端点 |
| `LAYER-MISSING` / `BAND-MISSING`：fragment 的 L2 没带 | fragment 顶层没写 `layer`/`band`，且组上也没写 | fragment 顶层补 `layer` 或 `band`，或该 L2 组显式写 `band`/`layer` |
| 改了 fragment 但画布没变 | 画布缓存了模型 | 关掉/重开画布面板，或触发一次 reload |
| `INCLUDE-DUPLICATE`：view id 冲突 | 两个 fragment 用同一个 view id 但定义不同 | 改 id；同一定义可保留（自动去重） |
