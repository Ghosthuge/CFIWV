# 01 视图与 bands（C4 ↔ CFIWV、带怎么定、读图）

## C4 与 CFIWV 的层对应

同一张图在不同粒度上回答不同问题。选视图 = 选停在 C4 的哪一层：

| C4 视图 | CFIWV 层 | 图上是什么 | 回答的问题 | 边是什么 |
|---|---|---|---|---|
| Context | **顶层一句话** | 标题 + `summary` | 这个系统对外提供什么能力 | 与外部世界的交互（通常写进 `summary`，不画节点） |
| Container | **L2 模块** | 每个模块一列，带 `band` | 系统由哪几个可独立描述的运行时/子系统构成 | 模块间依赖（聚合边，画布自动聚合） |
| Component | **L1 构件** | 模块内的能力块 | 每个模块靠哪些能力块完成职责 | 构件间调用/数据流 |
| Code | **L0 函数** | 代表函数卡 | 具体落到哪个函数、失败边界在哪 | 真实调用/注册/回调 |

规则：**上层的边由下层聚合而来**，不要跨层重复表达同一件事；L0 只画代码符号之间的边，L1/L2 的聚合边由画布生成。确需表达模块/构件之间的装配、依赖时，可以写 `group:<id>` 边（见 `08`）：它只在 L1/L2 出现，不会在 L0 变成节点。
只交付到 L2（容器视图）也可以验收；要讲“怎么做到”再下钻 L1/L0。

## L2 的带（bands）：两种模式

带 = L2 模块在画布上的纵向分区。**它由项目的真实依赖/构建 DAG 决定，不是固定 taxonomy**。
数据里只有两种合法写法：

### 模式 A（缺省，向后兼容）：三带 host / feature / support

不写顶层 `bands:` 时使用默认三带 host / feature / support：

```yaml
groups:
  - id: mod-host
    level: 2
    layer: host          # host / feature / support
```

适用：项目确实就是“宿主入口 / 核心功能 / 支撑设施”三块（很多插件与中型服务）。
读法见「profile：解释框架」——三带是默认映射，不是所有系统的答案。

### 模式 B（推荐新图）：项目自己声明 `bands:`

```yaml
schema: cfiwv-groups/1
bands:                   # 顶层声明；顺序/标题/颜色全部数据驱动
  - id: access
    title: 接入与协议
    order: 10
  - id: domain
    title: 领域引擎
    order: 20
  - id: base
    title: 运行基座
    order: 30
    color: '#9aa7b8'     # 可选；不写就按声明序取画布色板（改 order 不改颜色）
groups:
  - id: mod-gateway
    level: 2
    band: access         # 新字段；每个 L2 必须落在某个 band
```

**规则（checker 是硬门禁，fail-closed）**

- 声明 `bands:` 后：每个 L2 必须有 `band`，且值 ∈ 声明的 id；否则 `BAND-MISSING` / `BAND-UNKNOWN`；
- `layer:` 保留为一版**别名**：可以只写 `layer: access`；`band` 与 `layer` 同时写且不同 → `BAND-CONFLICT`；
- `bands:` 的 id 不能重复（`BAND-DUP`）；显式空列表 → `BAND-EMPTY`；`order` 不是有限数字 → `BAND-ORDER`；
- 不声明 `bands:` 却写 `band:` → `BAND-NO-DECL`（要么声明 bands，要么回到 `layer`）；非 L2 组写 `band` → `BAND-LEVEL`；
- **顺序**：`order` 升序；没写 `order` 的带排在有 order 的带之后，按声明顺序；
- **空带允许**（`EMPTY-BAND` warn，在 investigation/review 说明原因，不许硬造模块）；
  图里还没有 L2 模块时（骨架阶段）checker 不逐个报 `EMPTY-BAND`，等有 L2 后再检查；
- `bands:` 只能写在主文件；fragment 可以写顶层 `band:` / 组内 `band:` 作为默认值（见 `08`）；
- 带的数量是护栏不是配额：常见 2–6 个；**一个模块一个带 = 没分带**（见 `06-反模式`）；
- 显示：L2 每个 band 一个可折叠面板，面板顺序 = bands 的 order 顺序，模块色按带的声明序取色
  （band 自己写 `color` 则以它为准）；
- 折叠：**画布上的折叠 stub、场景/泳道符号**用 `band:<id>`；
  `.cfiwv/local/view.json` 的 `visible` 允许列表存的是**裸 id**（如 `access`），两者不要混用。

### 怎么选/定制 bands（S1 观察 → S2 写 investigation）

**带必须来自现场证据，不从模板名字硬套。** S1 先回答“这个系统沿哪条轴分层”，S2 再落 YAML：

0. **可选：先跑建议器拿 rank 参考**（`<cfiwv> map bands-suggest --root <target> [--bands N]`）：
   它从合并图的 L2 依赖 DAG 给出最长路径 rank、`bands:` 草稿和每模块建议 `band:`（自环忽略，环折叠并 warn），
   并打印 rank / 模块数 / 边数依据。**它只给 rank 和边界，不给语义**——`层 N` 只是占位名，rank 图上的 SCC 内同 rank（原始图的环只告警）、
   自动分不开；把建议当候选，按项目语义重命名/合并/拆分并与用户确认；与手写 bands 冲突时以人审为准，
   不要直接把草稿贴回 `groups.yaml`。
   - **默认分带口径固定**：rank 层数 ≤6 时一个 rank 一个带；>6 时按“跨带依赖最弱”的边界合并到 6 个带；
     `--bands N` 覆盖（N 小于层数合并最弱边界、大于时只在 SCC 边界内拆）。
   - **装配根是启发式**：自动忽略出边会给 `WARN ASSEMBLY-ROOT-IGNORED`，候选不唯一/分数接近给
     `WARN AMBIGUOUS-ASSEMBLY-ROOT` 且不忽略；普通中间模块含未调用导出符号可能被误判，拿不准用
     `--no-assembly-root` 或 `--assembly-root <id>`。环在原始 L2 图（含装配根出边）上全量 warn，
     rank 用裁剪图，warn 里的环比 rank 图多属正常（如 `base ↔ access`）。
   - `--write-suggestion <path>` 只写独立建议文件：拒绝任何解析后名为 `groups.yaml` 的目标（含 symlink）。

1. **观察目标**：构建清单（`CMakeLists.txt` / `package.json` / `Cargo.toml` / workspace）、入口、
   依赖方向（谁 import 谁、谁起谁、数据往哪流）、运行角色（进程/线程/回调/驱动）。
2. **列候选项**：把“能命名、能一句话说清职责”的依赖层/阶段列出来；目录名只是线索。
   共同点：**同一带内的模块彼此可以横向依赖，跨带的依赖有稳定方向**。
3. **定制**：给每个带写 `id`（稳定 kebab-case，后续别改）、`title`（领域词，不是“层1/层2”）、
   `order`（默认按依赖方向：入口/生产在上，基座/消费在下）。拿不准的带先不建，别为对称凑带。
4. **拿不准就问用户**：带边界会改变图怎么读、而现场证据还不足时，按 `SKILL.md`「开工前怎么问」
   问用户（一次最多 3 问、每问带默认值，例如「先按缺省三带画 L2，还是按 access/domain/base 试一版？」）；
   用户答不了再落缺省三带，把假设写进 `investigation.md` 的 `deviation`，不要凭模板猜。
5. **写 investigation**：加一张 `bands` 表（见 `00` 的模板）：`id` / `title` / `order` / 依据（file:line 或构建目标）。
   S2 写 `groups.yaml` 时照这张表写，**先骨架校验再展开 L1/L0**。
6. **回改**：S3 发现带边界错了（模块跨带、空带说不清、依赖方向反了）→ 回 S1 补证据、回 S2 改 bands，
   留 diff（`map diff`）并记录为什么改。

#### 模板 1：service / C4（HTTP、RPC、设备网关）

| id | title 示例 | 装什么 | 依据 |
|---|---|---|---|
| `access` | 接入与协议 | 监听、鉴权、协议解帧、对外 API/Controller | 第一个接请求的代码 |
| `domain` | 领域引擎 | 用例编排、状态机、业务规则、领域模型 | 请求进入业务判定的位置 |
| `runtime` | 运行时设施 | 存储访问、消息/缓存、检索、提示词资产 | 领域层依赖的进程内设施 |
| `base` | 装配与基座 | main/装配根、配置、日志、指标、启动顺序 | 进程级基础设施 |

#### 模板 2：kernel / OS（或任何“入口 → 执行 → 对象 → 平台”的分层）

| id | title 示例 | 装什么 | 依据 |
|---|---|---|---|
| `entry` | 系统调用入口 | syscall/ioctl/中断向量等用户态边界 | 用户态到内核的唯一入口 |
| `sched` | 调度与执行 | 运行队列、上下文切换、任务生命周期 | 谁决定“下一个跑谁” |
| `object` | 对象与内存 | 对象生命周期、slab/页分配、引用计数 | 谁拥有/释放内核对象 |
| `platform` | 平台与驱动 | 总线、驱动、IRQ 控制器、平台适配 | 硬件相关、可替换的平台层 |

（构建目标/DTS/Kconfig 是证据来源；不要让“目录叫 mm/”单独决定带。）

#### 模板 3：pipeline（批处理、ETL、编译/构建流水线）

| id | title 示例 | 装什么 | 依据 |
|---|---|---|---|
| `source` | 采集与解析 | 输入读取、格式解析、校验入口 | 数据进入系统的位置 |
| `transform` | 转换与聚合 | 中间转换、join/聚合、规则计算 | 数据形态发生变化的阶段 |
| `sink` | 落盘与发布 | 写入、上报、发布、索引 | 数据离开系统的位置 |
| `ops` | 运行与观测 | 调度器、重试、指标、配置 | 横切但独立成组的一层 |

（阶段顺序就是 bands 的 `order`；同一阶段内的模块可横向依赖。）

#### 模板 4：library / SDK（被其他项目 import / link）

| id | title 示例 | 装什么 | 依据 |
|---|---|---|---|
| `api` | 对外 API | public headers、导出符号、门面 | 调用方唯一入口 |
| `impl` | 内部实现 | internal 模块、算法、适配层 | 只被 api 层使用 |
| `platform` | 平台适配 | OS/编译器/后端适配、兼容层 | 条件编译与后端选择 |
| `tooling` | 构建与代码生成 | codegen、脚本、打包 | 产物依赖，通常反向边 |

> 以上模板只教**形态**：id/title 用项目自己的领域词；依据必须来自本仓的构建清单/入口/依赖，
> 不许照抄示例。拿不准时先用缺省三带，写出 `deviation`，等证据齐了再声明 bands。

### 从 bands 到画布（渲染与读法）

- **L2 默认是分区视图**：每个 band 一个可折叠面板，面板里是模块 summary 卡
  （标题 + 职责 + 构件数/函数数），每个 band 对之间一条聚合边；同带内的关系留在分区里；
- 顶栏「收起为分区 / 展开全部边」切换两种读法；双击带标题折叠该区；「内容」面板可批量展开，
  空带也会列出来（计数 0）；
- 带内模块横排；带高 = 该带最高卡；面板顺序 = `bands` 顺序（未声明 `bands:` 时为 host/feature/support）；
- 折叠状态存 `.cfiwv/local/view.json`（本机偏好，不入库）；`view.json` 的可见列表存**裸 id**（如 `access`），
  而画布上的折叠 stub / 场景/泳道符号是 `band:<id>`；
- 底部图栏（`cfiwv-diagram` 写的 `views.yaml`）：`framework` 图按模块的 `band` 分泳道，
  泳道顺序与标题同样来自 bands——"一张框架图"主要在**这里**读；`framework` 只能用于 L2，
  且 `cfiwv view check` 必须 0 error。

## profile：解释框架，不是模板

`profile` 是读图视角与默认带映射，不是 schema 限制：

- **未声明 `bands:`**：profile 决定「这个系统的部件怎么映射到 host/feature/support」以及读图先看什么；
- **声明了 `bands:`**：带名与带数由 `bands:` 定义；profile 只作“这类系统通常先看什么”的提示；
  但 `01` 的模板可以当起点，最终以 investigation 的证据为准；
- 无论哪种模式，**模块名、数量、边都由真实结构决定**，profile 不产生模块。

| profile | 适合什么系统 | 缺省三带映射（未写 bands 时） | 常见自定义 bands（写了 bands 时） |
|---|---|---|---|
| `plugin` | 宿主扩展、IDE 插件、webview 插件 | host 宿主集成；feature 核心能力；support CLI/工具链 | access / core / base；或 host / domain / infra |
| `service` | 常驻服务、HTTP/RPC、设备网关 | host 对外入口；feature 运行时/领域；support 基础设施 | access / domain / runtime / base |
| `library` | 被依赖的 SDK / 基础库 / 头文件库 | host 对外 API；feature 内部实现；support 平台适配 | api / impl / platform / tooling |
| `pipeline` | 批处理、数据流、构建流水线 | host 生产/输入；feature 处理；support 消费/存储 | source / transform / sink / ops |
| `monolith` | 多子系统单体 | 入口归 host、核心归 feature、公共设施归 support | 按子系统或按运行时角色，2–6 个 |

说明：

- `service` 的 `entry → access`、`domain/data → domain`、`infra → base` 与 `library` 的
  `api → api`、`internal → impl`、`platform → platform` 是同一种思路：**谁面向外部谁在上**。
- `pipeline` 允许一个模块跨两个阶段语义：按它在链路里的**主要角色**归一带，另一面写进 `description`，
  不要为此拆模块；阶段顺序就是带序。
- `monolith` 的模块 = 子系统；目录可能是它的载体，但不是它的定义。
- **客户端/UI 应用**（Android、桌面 GUI、前端 SPA）不是 `plugin`：入口是 Activity/路由/页面、
  页面状态/数据流、构建与资源基座——按真实运行时角色定 2–4 个带。
- 装配根（composition root）通常进基座带（`base` / `ops`），它是进程级基础设施，不是对外入口。

### profile 决策树（拿不准就往下走，最后落到 plugin + 假设）

```
这个系统自己起进程、对外监听端口吗？
├─ 是 → HTTP / RPC / 设备协议入口 → service
└─ 否 → 它被别的程序加载（宿主插件 / 扩展）吗？
        ├─ 是 → plugin
        └─ 否 → 它被其他项目 import / link 当依赖吗？
                ├─ 是 → library
                └─ 否 → 它是“读一批输入 → 产出另一批输出”的批处理/构建流水线吗？
                        ├─ 是 → pipeline
                        └─ 否 → 多子系统单体 → monolith
```

- 两种都像时，选**主交付形态**（用户实际怎么用它）。
- 拿不准 → `plugin` 并在 `investigation.md` 写假设与验证方式（“若后续发现它自己监听端口，改 service”）。

### deviation 与空带

- `deviation`：实际结构与 profile/模板的默认映射不一致时（例如 plugin 里没有 tooling 带），
  在 `investigation.md` 写一行 `deviation: <profile> 假定 X，实际 Y，因为 Z`，**不要硬造模块凑带**。
- **空带允许**：自定义带可以暂时/长期没有模块（`EMPTY-BAND` warn）；在 investigation/review 写清原因即可。
- **不要为了“层数对齐”合并两个真实模块**，也不要为了凑带复制模块。

## L2 框架层读法与验收

**L2 模块层就是框架层**。框架感来自三处：

- 画布 L2：默认是**分区视图**（每带一个可折叠面板 + 模块 summary 卡 + 每带对一条聚合边），
  「展开全部边」后才是全展开的模块图；双击模块进入构件；
- 方案播放的 L1/L2 帧：本步之外的节点与边全部变暗；
- 图侧栏的 `framework` 图：泳道来自模块的 `band`，顺序/标题来自 bands。

验收一张图是否“像架构图”：

- L2 一次看全：模块数量与 `02` 的规模档一致；先「展开全部边」确认没有靠聚合边掩盖的缺失关系；
- 每个模块有**职责句**（description）、每个构件有**函数数量**（L0 已接入时）；
- 每个 L2 都落在声明的 band 里（未声明 `bands:` 时为 host/feature/support）；空带在报告里解释；
- 布局质量用 `canvas-metrics.cjs --root <target> --level 0|1|2`（默认确定性 auto 布局是验收基线；
  `--saved` 只参考），数字与基线比不变差；
- 需要拖拽/改属性时用画布 L2；要"一张框架图"时交给 `cfiwv-diagram`。

### 交互语义（写图时必须知道）

单击永远只是**选中**，双击才是**跳转/进入**：

| 层 | 单击 | 双击 |
|---|---|---|
| L0 函数卡 | 选中（右侧详情） | 打开代码位置 |
| L1 构件卡 / L2 模块卡 | 选中 | 下钻到该组内容 |

画布：滚轮平移、Ctrl/⌘+滚轮缩放、拖动空白处平移；缩放 < 0.5 时边标签自动隐藏。

L2 还有两个读图开关：顶栏「收起为分区 / 展开全部边」、带标题双击折叠/展开。它们只改呈现，
状态存 `.cfiwv/local/view.json`（本机偏好，不入库），**不是数据错误**；但验收前要展开。

## L0/L1 排线规则（画布行为，不是你要手写的东西）

- L0/L1 的带序按跨带调用的**拓扑序**（入口在上/左）；L2 的带序按 `bands` 的 `order`（未声明时为 host/feature/support）；
- 带 x 坐标按 **40px 栅格**对齐，跨行 gutter 对齐；
- `ROW_GAP=72`、`CLUSTER_GAP=120`、跨带 lane 步距 18px（`routing.js` 的 `laneStep`）；
- 手动拖过的坐标优先，自动布局只在缺失坐标时生效；
- 跨带边只走“端口朝向目标”的通道，禁止穿卡（`W-SKIP-LEVEL` 只提示）。

这些是画布自动布局的常量：**你只写 groups.yaml 的成员关系与 bands，不写坐标/颜色/聚合条数**
（见 `03-数据与边.md`）。

## 流程与模块的关系

- 要演示的流程（启动/编译/请求…）是**跨模块的横向链**；L2 模块按职责切，不要为了流程拆碎模块；
- 模块声明顺序按链路主干（入口 → 运行时 → 产物），这样带内列序和流程方向一致；
- 流程讲不清，通常是 S1 没读够入口，而不是模块不够多。
