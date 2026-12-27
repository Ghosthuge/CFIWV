# 文档理解原型

CFIWV 的文档索引把 PDF 当作带证据来源的对象图。首版只读取 PDF 文本层，不修改 `.cfiwv/groups.yaml`。CLI 需要系统提供 `pdftotext`，通常来自 Poppler。扫描件和没有文本层的页面会保留页数，但不会虚构正文。索引写在 `.cfiwv/local/documents/`，适合本机缓存，不应当当作规范文档提交。

## 最小流程

```bash
# 预览结构和候选对象
cfiwv document index --root <项目> --file docs/paper.pdf

# 保存本机索引
cfiwv document index --root <项目> --file docs/paper.pdf --write

# 查看树，不展开所有正文
cfiwv document outline --root <项目> --index .cfiwv/local/documents/<索引>.json

# 生成可点击页码的本地预览
cfiwv document preview --root <项目> \
  --index .cfiwv/local/documents/<索引>.json \
  --out .cfiwv/local/documents/preview.html

# 给 AI 当前节点的局部上下文，query 能自动解析节点，不需要手填 ID
cfiwv document context --root <项目> \
  --index .cfiwv/local/documents/<索引>.json \
  --query "Theorem 1.2"
```

`document index --write` 会同时生成索引和同目录的 HTML 预览，不需要另外填写预览路径。`document context --query` 会按标题或对象名称解析节点，只有命中多个对象时才需要缩小问题。`document index` 读取目录式标题、页码、段落块和常见数学对象名称。`Theorem 1.2`、`Lemma 1.3` 等能在索引中找到明确目标时，会生成 `references` 或 `uses` 候选边。关系保留 `page`、`block` 和 `headingPath`，方便回到原文。

## 证据和审核

- `contains` 是从页面结构抽出的关系，标记为 `extracted`。
- `references` 和 `uses` 是文本命中的候选，标记为 `candidate`。
- 候选关系需要人工确认后才能进入长期知识模型。
- 文本层缺失、扫描件、公式识别错误和引用目标未出现时，会保留为缺口，不编造节点。

当前原型的 HTML 预览提供 PDF 页码链接，上下文命令返回当前节点、直接相邻节点、关系类型和来源定位。下一步接入画布时，可以沿用选择节点、快捷键提问和点击来源的交互，不需要为 PDF 另建一套图模型。
