# 架构范围与逐步扩展

CFIWV 现在把三种东西分开。

- **事实地图**来自 `.cfiwv/groups.yaml`，描述代码节点、组和真实关系。
- **架构范围**来自 `.cfiwv/architectures.yaml`，描述系统、子系统或研究对象的语义边界。
- **视图**来自 `.cfiwv/views.yaml`，描述某个范围内的架构全景或任务投影。

## 为什么需要范围

分析 Linux 驱动启动时，生成的图可能只覆盖 SDK 构建、U-Boot、内核初始化和驱动入口。这张图可以是很好的启动流程视图，但不能自动称为完整 Linux 架构。视图通过 `scope` 指向范围，通过 `role: architecture` 或 `role: perspective` 说明它是结构全景还是任务投影。

建议先建立一个范围，再按需求扩展。

```yaml
schema: cfiwv-architectures/1
scopes:
  - id: sdk
    title: Linux SDK
    kind: system
    status: partial
  - id: linux-kernel
    title: Linux Kernel
    kind: subsystem
    parent: sdk
    status: proposed
objects:
  - id: kernel.vfs
    title: Virtual File System
    kind: subsystem
    scope: linux-kernel
memberships:
  - object: kernel.vfs
    ref: group:vfs
    role: implementation
  - object: kernel.vfs
    ref: function:fs/open.c:do_sys_open
    role: evidence
relations:
  - from: kernel.vfs
    to: kernel.driver-model
    kind: depends_on
```

同一个 `ref` 可以出现在多个 membership 中。这样“驱动视图”和“Linux 真实架构”可以复用相同的代码事实，而不用复制节点或强行改变唯一归属。

## 逐步扩展规则

1. 先保留已有启动视图，并给它设置 `scope: sdk`、`role: perspective`、`status: partial`。
2. 只在用户提出具体扩展目标时补充对象和 membership，例如“补 VFS 到驱动模型的边界”。
3. 生成新图时优先复用已有节点和边。只有事实地图中没有的对象才进入待核实状态。
4. 建立 Linux 的结构全景后，使用 `role: architecture`，它才可以作为默认“看架构”全景。
5. 任务视图必须通过 `basis` 指向结构全景，不能覆盖结构全景。

## 界面行为

存在 `.cfiwv/architectures.yaml` 时，画布顶栏会显示“范围”选择器。它只切换当前语义范围下可见的已保存图，并在“看架构”工作台显示该范围的抽象对象、membership 和关系。不改变代码事实地图，也不会重新生成全部图。点击 membership 可以跳回代码节点，范围选择会保存在当前画布状态中。项目切换仍然是项目切换，范围切换是同一项目内的架构上下文切换。

没有范围文件的旧项目继续按原有方式运行。 