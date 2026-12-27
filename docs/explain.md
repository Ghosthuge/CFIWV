# 关系导读（explain）

`cfiwv explain` 从画布图里的一个锚点出发，按真实存在的关系边走出一条有序链路；每一步都能跳回 `file:line`。它用来回答“这个现象在这张图里经过哪些节点、先后关系是什么”，顺序是图的遍历顺序，不是运行时序。

## 命令

```bash
# 从锚点出发生成步骤
cfiwv explain --anchor 'method:src/canvasPanel.ts:CanvasPanel::attachFromEditor' --root .

# 用自然语言找候选锚点（不自动选）
cfiwv explain --search '打开画布是空的' --root .

# 校验已提交的示例链路（节点存在、每跳有真实边、文件存在）
cfiwv explain --verify docs/explain/workflow.json --root .
```

常用选项：`--direction callees|callers|both`、`--depth N`、`--max-steps N`、`--max-fanout N`、`--json`。`--static auto|FILE` 可把静态调用证据接入解释，`--evidence all` 展开静态证据；画布仍是唯一真源，静态证据只读。

## 可复核示例

[docs/explain/workflow.json](explain/workflow.json) 是当前图的 9 步接入链，由 `node test/run.js test/core/explain-workflow.test.js` 持续验证：

`activate` → `attachFromEditor` → `resolveFunctionAt` / `typescript.resolveAt` → `show` → `reload` → `post` → `buildCanvasModel` → `bridge.onMessage`

每一步只在画布模型里存在时才会被接受；`parent` 用来表达分支（例如从 `attachFromEditor` 分到 C++ 与 TS 两个适配器），不伪造不存在的边。

## 阅读规则

- 步骤顺序来自图关系遍历；不要把序号当成实际执行顺序。
- 锚点或节点不在画布里时直接报错并给出原因，不编造节点。
- 合成边（`aggregate:`）与已折叠的带（`band:`）会被拒绝解释并说明原因。
- 报告里的“关系导读”与“运行证据”分开写；来源与 `file:line` 由 `map check --verify-lines` 与 `canvas-line-check` 交叉核对。
