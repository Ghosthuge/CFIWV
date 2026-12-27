import type * as vscode from 'vscode';
import { knowledgeKinds } from '../core/knowledgeGraph';

interface ObjectSpan {
    /** Inclusive, zero-based lines in the active buffer. */
    start: number;
    end: number;
    title?: string;
    kind?: keyof typeof knowledgeKinds;
}
type ObjectProvider = (document: vscode.TextDocument, line: number) => vscode.ProviderResult<ObjectSpan>;
const providers = new Map<string, ObjectProvider>();

export function registerObjectProvider(languageId: string, provider: ObjectProvider): vscode.Disposable {
    if (!languageId || typeof provider !== 'function' || providers.has(languageId))
        throw new Error('无效或重复的文档适配器');
    providers.set(languageId, provider);
    return {
        dispose() {
            if (providers.get(languageId) === provider) providers.delete(languageId);
        },
    };
}

export function hasObjectProvider(languageId: string) {
    return providers.has(languageId) || ['plaintext', 'markdown'].includes(languageId);
}

// Without a selection, take only the paragraph at the caret. Markdown ATX
// headings start a new block. Neither a parser nor a workspace scan is needed.
function paragraph(document: vscode.TextDocument, line: number): ObjectSpan | undefined {
    const read = (n: number) => document.lineAt(n).text.trim();
    const heading = (n: number) => document.languageId === 'markdown' && /^#{1,6}\s/.test(read(n));
    if (!read(line)) return;
    let start = line,
        end = line;
    let size = read(line).length;
    while (start > 0 && !heading(start) && read(start - 1) && size <= 8000) size += 1 + read(--start).length;
    while (end + 1 < document.lineCount && !heading(end + 1) && read(end + 1) && size <= 8000)
        size += 1 + read(++end).length;
    if (size > 8000) throw new Error('当前段落过长，请选中需要的部分');
    return {
        start,
        end,
        title: heading(start)
            ? read(start)
                  .replace(/^#+\s+/, '')
                  .slice(0, 60)
            : undefined,
    };
}

export async function objectAt(document: vscode.TextDocument, line: number) {
    const version = document.version;
    const provider = providers.get(document.languageId) ?? paragraph;
    const span = await provider(document, line);
    if (version !== document.version || document.isClosed) throw new Error('文档已变化，请重新提取');
    if (!span) throw new Error('当前位置没有可提取的对象，请选中一段文本');
    const { start, end, title, kind } = span;
    if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end >= document.lineCount ||
        start > line ||
        end < line ||
        end - start >= 8000 ||
        (title !== undefined && (typeof title !== 'string' || title.length > 80)) ||
        (kind !== undefined && (typeof kind !== 'string' || !Object.hasOwn(knowledgeKinds, kind)))
    )
        throw new Error('文档适配器返回了无效的对象范围、标题或类型');
    const lines: string[] = [];
    let size = 0;
    for (let i = start; i <= end; i++) {
        const text = document.lineAt(i).text;
        size += text.length + (i > start ? 1 : 0);
        if (size > 8000) throw new Error('对象过长，请选中需要的部分');
        lines.push(text);
    }
    return { text: lines.join('\n'), start: start + 1, end: end + 1, title, kind };
}
