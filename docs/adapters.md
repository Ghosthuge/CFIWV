# 从 VS Code 扩展接入新对象

选择最贴近数据的入口。函数和方法沿用符号 ID、文件位置和代码画布。文档、领域对象和项目内的本地知识库条目使用知识卡，保留来源、文本和引用。两类对象都能参与多对多映射。

| 入口 | 能力 |
|---|---|
| C/C++ | 光标接入、CodeLens、静态索引 |
| TypeScript / JavaScript / Python | 文档符号、光标接入、CodeLens。Python 需要能提供文档符号的语言扩展 |
| TXT / Markdown / 其他普通文本 | 在项目文件按 Ctrl+Alt+J，提取选区或光标所在段落，先进入待审草稿 |
| 代码文件中的任意对象 | 右键选择「将选区或当前段落制成知识卡」，可捕获类、配置、公式、注释等 |

## 最小示例

在自己的 VS Code 扩展中声明 `extensionDependencies` 为 `["cpp-code-graph.cpp-code-graph-CFIWV"]`，并按所需语言设置自己的激活事件。下面的 JS 同时展示两个独立注册点，按需保留即可。

```js
const vscode = require('vscode');

exports.activate = async function (context) {
    const extension = vscode.extensions.getExtension('cpp-code-graph.cpp-code-graph-CFIWV');
    const api = await extension.activate();

    // 已有语言服务提供 DocumentSymbol 的语言
    context.subscriptions.push(api.registerLanguage(api.symbolSupport({
        id: 'go', languageIds: ['go'], extensions: ['.go']
    })));

    // 本地知识库每行一条定义，格式为「名称 = 定义」
    context.subscriptions.push(api.registerObjectProvider('my-wiki', (document, line) => {
        const text = document.lineAt(line).text;
        const cut = text.indexOf('=');
        if (cut <= 0) return;
        return {start: line, end: line, title: text.slice(0, cut).trim(), kind: 'definition'};
    }));
};
```

## 接口边界

- `registerLanguage(adapter)` 接受 `src/lang/types.ts` 中的 `LanguageSupport`。标准符号服务用 `symbolSupport(meta)` 创建适配器。特殊语言自定义 `resolveAt(document, rel, line, column)` 与 `listFunctions(document)`。输入位置及 CodeLens 行从 0 开始，返回的 `focus.line` 从 1 开始。使用 `function:相对路径:限定名` 或 `method:相对路径:类型::方法名`，不把行号当成 ID。重名语言和扩展名会被拒绝。
- `registerObjectProvider(languageId, callback)` 接受同步或异步回调。行范围从 0 开始，包含首尾行和光标行。标题最多 80 字符，类型可选 `source`、`definition`、`formula`、`concept` 等。宿主从当前缓冲区读取至多 8000 字符并附加出处。选区优先，等待期间文档变化则拒绝旧结果。代码和文档适配器并存时，用右键知识卡命令调用文档适配器。
- 注册返回可释放的句柄，请交给 `context.subscriptions` 管理。注册仅在同一扩展宿主内生效。使用已安装扩展的 API，项目 YAML 不加载可执行脚本。
- 这些接口只处理当前编辑器对象，不会启用 CLI 静态索引、远端知识库同步或全库导入。来源按相对路径与行号跳转，内容变更后需要人工复核。
