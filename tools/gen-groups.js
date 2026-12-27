#!/usr/bin/env node
// Builds .cfiwv/groups.yaml (the canvas document) from the extracted TS call graph.
// Facts come from /tmp/ts-callgraph.json (tsc API); dispatch edges are added explicitly.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(process.argv[2] || process.cwd());
const GRAPH = process.argv[3] || '/tmp/ts-callgraph.json';
const g = JSON.parse(fs.readFileSync(GRAPH, 'utf8'));

const nodesByFile = new Map();
for (const n of g.nodes) {
  const arr = nodesByFile.get(n.file) || [];
  arr.push(n);
  nodesByFile.set(n.file, arr);
}

function find(file, name) {
  const arr = nodesByFile.get(file) || [];
  const hit = arr.find(n => n.qname === name || n.name === name);
  return hit;
}

// (file, qname, fallback line, block, label)
const SPEC = [
  ['src/extension.ts', 'activate', 49, 'entry', 'activate', '注册 15 个命令 / CodeLens / 状态栏；只注册不解析'],
  ['src/codeLens.ts', 'AttachCodeLensProvider::provideCodeLenses', 37, 'entry', 'provideCodeLenses', '取适配器列出文档函数，供每个函数上的「⊕ 接入画布」'],
  ['src/canvasPanel.ts', 'CanvasPanel::attachFromEditor', 240, 'attach', 'attachFromEditor', '接入光标所在函数；无根目录/无编辑器时提示并返回'],
  ['src/canvasPanel.ts', 'CanvasPanel::resolveFromCursor', 276, 'attach', 'resolveFromCursor', '先跳到定义再解析；定义不在工作区则回退光标所在函数'],
  ['src/canvasPanel.ts', 'CanvasPanel::resolveAt', 440, 'attach', 'resolveAt', '选适配器并解析光标处符号；无适配器写日志并返回 undefined'],
  ['src/canvasPanel.ts', 'CanvasPanel::attachFocus', 465, 'attach', 'attachFocus', '把节点与注解写进 groups.yaml（nodes + symbols）'],
  ['src/canvasPanel.ts', 'CanvasPanel::attachAt', 323, 'attach', 'attachAt', '按 CodeLens/右键指定的文件:行接入；解析失败用 label 兜底'],
  ['src/canvasPanel.ts', 'CanvasPanel::pickFunction', 1512, 'attach', 'pickFunction', '画布「⊕ 新建节点」：搜索工作区符号并逐个接入'],
  ['src/canvasPanel.ts', 'CanvasPanel::reload', 352, 'render', 'reload', '重读 groups.yaml + layout + view 并重绘'],
  ['src/canvasPanel.ts', 'CanvasPanel::model', 480, 'render', 'model', '组装四层视图模型，并附加当前层的折叠带'],
  ['src/canvasPanel.ts', 'CanvasPanel::post', 660, 'render', 'post', '向 webview 发 model、状态行与下钻 highlight'],
  ['src/lang/focus.ts', 'definitionAt', 195, 'attach', 'definitionAt', '光标处调用 → 定义位置（纯 DefinitionProvider，无语言假设）'],
  ['src/cppTarget.ts', 'resolveFunctionAt', 282, 'attach', 'resolveFunctionAt', '符号树优先、文本兜底，产出 FocusInfo（含失败原因）'],
  ['src/cppTarget.ts', 'documentFunctions', 406, 'attach', 'documentFunctions', '列出文档内可接入函数（CodeLens / 自动补全用）'],
  ['src/cppTarget.ts', 'textFocus', 222, 'attach', 'textFocus', '文本签名解析兜底：定义行 + 花括号/圆括号配平判函数体'],
  ['src/lang/focus.ts', 'flattenSymbols', 54, 'lang', 'flattenSymbols', '把 DocumentSymbol / SymbolInformation 两种形态拍平成祖先指针'],
  ['src/lang/focus.ts', 'focusChain', 140, 'lang', 'focusChain', '光标行 → 最内层符号及其祖先链'],
  ['src/lang/focus.ts', 'qualifiedName', 159, 'lang', 'qualifiedName', '祖先链 → Class::method 形式的限定名'],
  ['src/lang/registry.ts', 'detectByFile', 28, 'lang', 'detectByFile', '扩展名 → 适配器；未知扩展名返回 undefined（不做内容嗅探）'],
  ['src/lang/registry.ts', 'forDocument', 55, 'lang', 'forDocument', 'languageId 优先、文件扩展名兜底，选适配器'],
  ['src/lang/registry.ts', 'byLanguageId', 42, 'lang', 'byLanguageId', 'VS Code languageId → 适配器'],
  ['src/lang/registry.ts', 'documentSelectors', 64, 'lang', 'documentSelectors', '生成 CodeLens 选择器：语言项 + pattern 兜底项'],
  ['src/lang/symbols.ts', 'symbolId', 9, 'lang', 'symbolId', '唯一 id 工厂：kind:file:qname（ADR D8）'],
  ['src/lang/typescript.ts', 'resolveAt', 96, 'lang', 'ts.resolveAt', 'TS/JS provider-only 解析；无 provider / 非函数返回 reason'],
  ['src/lang/typescript.ts', 'listFunctions', 150, 'lang', 'ts.listFunctions', '列出可调用符号（含箭头函数绑定，过滤纯数据）'],
  ['src/lang/typescript.ts', 'readSymbols', 53, 'lang', 'readSymbols', '调 executeDocumentSymbolProvider 并捕获 provider 错误'],
  ['src/lang/cpp.ts', 'resolveAt', 22, 'lang', 'cpp.resolveAt', 'C++ 适配器：符号树 + 文本兜底'],
  ['src/lang/cpp.ts', 'listFunctions', 33, 'lang', 'cpp.listFunctions', 'C++ 文档函数列表'],
  ['src/core/groups.ts', 'loadCanvasDoc', 363, 'core', 'loadCanvasDoc', '读 groups.yaml 并按 schema 清洗各段'],
  ['src/core/groups.ts', 'addNode', 421, 'core', 'addNode', '追加接入锚点到 nodes'],
  ['src/core/groups.ts', 'updateAnnotation', 660, 'core', 'updateAnnotation', '写 label/class/file/line/kind 注解（保留未知键）'],
  ['src/core/groups.ts', 'updateCanvasDoc', 404, 'core', 'updateCanvasDoc', '读-改-写单段，绝不覆盖其他段'],
  ['src/core/canvasModel.ts', 'buildCanvasModel', 498, 'core', 'buildCanvasModel', '按层生成节点/边/面包屑/统计'],
  ['src/core/canvasModel.ts', 'buildFunctionLayer', 277, 'core', 'buildFunctionLayer', 'L0：函数节点 + 边 + 所属块颜色与 band'],
  ['src/core/canvasModel.ts', 'buildGroupLayer', 373, 'core', 'buildGroupLayer', 'L1+：组框 + 跨组聚合边（组内边不出现）'],
  ['cli/cfiwv.ts', 'main', 1, 'cli', 'cli.main', '解析 argv 并分派子命令；用法错误 exit 2'],
  ['cli/cfiwv.ts', 'cmdIndex', 1, 'cli', 'cmdIndex', 'index：建事实表并打印统计（0 文件要能看见）'],
  ['cli/cfiwv.ts', 'loadFacts', 175, 'cli', 'loadFacts', '缓存判定 + 增量 buildFacts + 写 graph/parse 缓存'],
];

const picked = new Map();
const missing = [];
for (const [file, qname, line, block, label, note] of SPEC) {
  let hit = find(file, qname);
  if (!hit) {
    missing.push(`${file}:${qname}`);
    const kind = qname.includes('::') ? 'method' : 'function';
    const short = qname.split('::').pop();
    let realLine = line;
    try {
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
      const idx = text.findIndex(l => new RegExp(`\\b${short}\\s*[(<]`).test(l));
      if (idx >= 0) realLine = idx + 1;
    } catch { /* keep the fallback */ }
    hit = { id: `${kind}:${file}:${qname}`, kind, name: short, qname, file, line: realLine, className: qname.includes('::') ? qname.split('::')[0] : undefined, synthetic: true };
  }
  picked.set(hit.id, { ...hit, block, label, note });
}

// Keep only edges whose both ends are picked; then add explicit dispatch edges.
const ids = new Set(picked.keys());
const edges = [];
const push = (from, to, kind, note) => {
  if (!ids.has(from) || !ids.has(to) || from === to) return;
  if (edges.some(e => e.from === from && e.to === to)) return;
  edges.push({ from, to, kind, note });
};
for (const e of g.edges) {
  if (ids.has(e.from) && ids.has(e.to)) push(e.from, e.to, 'call');
}
// The interface-dispatch edges the type checker cannot see through (LanguageSupport).
push('method:src/canvasPanel.ts:CanvasPanel::resolveAt', 'function:src/lang/typescript.ts:resolveAt', 'call', 'dispatch via LanguageSupport');
push('method:src/canvasPanel.ts:CanvasPanel::resolveAt', 'function:src/lang/cpp.ts:resolveAt', 'call', 'dispatch via LanguageSupport');
push('method:src/codeLens.ts:AttachCodeLensProvider::provideCodeLenses', 'function:src/lang/typescript.ts:listFunctions', 'call', 'dispatch via LanguageSupport');
push('method:src/codeLens.ts:AttachCodeLensProvider::provideCodeLenses', 'function:src/lang/cpp.ts:listFunctions', 'call', 'dispatch via LanguageSupport');
push('function:src/extension.ts:activate', 'method:src/canvasPanel.ts:CanvasPanel::attachFromEditor', 'call', 'command registration');
push('function:src/extension.ts:activate', 'method:src/codeLens.ts:AttachCodeLensProvider::provideCodeLenses', 'call', 'CodeLens provider registration');
push('method:src/canvasPanel.ts:CanvasPanel::attachFromEditor', 'method:src/canvasPanel.ts:CanvasPanel::show', 'call', 'open the canvas');

const byId = (id) => [...picked.values()].find(n => n.id === id);
const lines = [];
lines.push('# cfiwv-groups/1 — 本插件的调用关系（确定性抽取 + 显式标注的派发边）');
lines.push('#');
lines.push('# 抽取：node tools/extract-calls.js（TypeScript 编译器 API，tsc 6.0.3）');
lines.push('# 事实：edges[].note 为空 = 编译器解析出的调用；有 note = 类型系统看不到的派发/注册边，人工标注');
lines.push('schema: cfiwv-groups/1');
lines.push('symbols:');
for (const n of picked.values()) {
  lines.push(`  ${JSON.stringify(n.id)}:`);
  lines.push(`    label: ${JSON.stringify(n.label)}`);
  if (n.note) lines.push(`    note: ${JSON.stringify(n.note)}`);
  if (n.className) lines.push(`    className: ${JSON.stringify(n.className)}`);
  lines.push(`    file: ${JSON.stringify(n.file)}`);
  lines.push(`    line: ${n.line}`);
  lines.push(`    kind: ${JSON.stringify(n.className ? 'method' : 'function')}`);
}
lines.push('nodes:');
for (const n of picked.values()) lines.push(`  - ${JSON.stringify(n.id)}`);
lines.push('groups:');

const blockMeta = {
  entry: { title: '命令入口（启动与注册）', desc: 'activate 注册 15 个命令 / CodeLens / 状态栏；只注册，不解析' },
  attach: { title: '接入解析（光标 → 符号）', desc: 'attachFromEditor → resolveFromCursor → resolveAt → attachFocus' },
  render: { title: '落盘渲染（文件 ↔ 画布）', desc: 'reload / post / model：groups.yaml → 视图模型 → postMessage' },
  lang: { title: '语言边界（位置 → 符号）', desc: 'registry 选适配器；适配器只回答「光标处是哪个符号」' },
  core: { title: '数据层（groups / canvasModel）', desc: 'groups.yaml 读写 + 四层视图模型 + 坐标' },
  cli: { title: '静态出图链（CLI）', desc: 'index 建事实表；map W/I 只读 groups.yaml' },
};
const groupTitles = { entry: 'g-entry', attach: 'g-attach', render: 'g-render', lang: 'g-lang', core: 'g-core', cli: 'g-cli' };
for (const [block, meta] of Object.entries(blockMeta)) {
  lines.push(`  - id: ${groupTitles[block]}`);
  lines.push(`    title: ${JSON.stringify(meta.title)}`);
  lines.push(`    level: 1`);
  lines.push(`    description: ${JSON.stringify(meta.desc)}`);
  lines.push('    members:');
  for (const n of picked.values()) {
    if (n.block === block) lines.push(`      - ${JSON.stringify(n.id)}`);
  }
}
lines.push('  - id: g-mod-runtime');
lines.push('    title: "编辑器运行时（交互链）"');
lines.push('    level: 2');
lines.push('    description: "VS Code 里的一条链：命令 → 语言边界 → 核心数据"');
lines.push('    members:');
lines.push('      - "group:g-entry"');
lines.push('      - "group:g-attach"');
lines.push('      - "group:g-render"');
lines.push('      - "group:g-lang"');
lines.push('      - "group:g-core"');
lines.push('  - id: g-mod-cli');
lines.push('    title: "静态运行时（CLI + 旧面板）"');
lines.push('    level: 2');
lines.push('    description: "index / map / check 的另一条运行时，共享 core 与语言契约"');
lines.push('    members:');
lines.push('      - "group:g-cli"');
lines.push('edges:');
for (const e of edges) {
  lines.push(`  - from: ${JSON.stringify(e.from)}`);
  lines.push(`    to: ${JSON.stringify(e.to)}`);
  if (e.note) {
    lines.push('    kind: manual');
    lines.push(`    label: ${JSON.stringify(e.note)}`);
  }
}

fs.mkdirSync(path.join(ROOT, '.cfiwv'), { recursive: true });
const yaml = require(path.join(ROOT, 'node_modules', 'js-yaml'));
const generated = yaml.load(lines.join('\n')) || {};
const target = path.join(ROOT, '.cfiwv/groups.yaml');
if (fs.existsSync(target)) {
  // Re-running this tool must never wipe what a human added: notes, colours, labels and
  // hand-drawn edges survive; only the generated skeleton is replaced.
  const previous = yaml.load(fs.readFileSync(target, 'utf8')) || {};
  for (const [sym, annotation] of Object.entries(previous.symbols || {})) {
    if (!generated.symbols || !generated.symbols[sym] || !annotation || typeof annotation !== 'object') continue;
    for (const key of ['note', 'color', 'label']) {
      if (annotation[key] && !generated.symbols[sym][key]) generated.symbols[sym][key] = annotation[key];
    }
  }
  const have = new Set((generated.edges || []).map((edge) => `${edge.from}->${edge.to}`));
  for (const edge of previous.edges || []) {
    const key = `${edge.from}->${edge.to}`;
    if (have.has(key)) continue;
    if (edge.kind === 'manual' || edge.kind === 'confirmed' || edge.label) {
      generated.edges.push(edge);
      have.add(key);
    }
  }
}
fs.writeFileSync(target, yaml.dump(generated, { lineWidth: -1, noRefs: true }));

console.log(JSON.stringify({ nodes: picked.size, edges: edges.length, missing }, null, 1));
