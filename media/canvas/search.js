// media/canvas/search.js
// Deterministic node search for the canvas header. Pure: the UI only renders what it gets.

export const SEARCH_LIMIT = 12;

function textOf(value) {
    return typeof value === 'string' ? value.toLowerCase() : '';
}

/**
 * Rank nodes by how well they match `query`.
 * exact label > label prefix > label substring > note/file/id substring.
 */
export function searchNodes(nodes, query, limit = SEARCH_LIMIT) {
    const needle = (query || '').trim().toLowerCase();
    if (!needle) {
        return [];
    }
    const scored = [];
    for (const node of nodes || []) {
        const id = node.sym || node.id;
        if (!id) {
            continue;
        }
        const label = textOf(node.label);
        const base = textOf(node.baseLabel);
        const note = textOf(node.note);
        const file = textOf(node.file);
        const sym = textOf(id);
        let score = 0;
        let why = '';
        if (label === needle || base === needle) {
            score = 100;
            why = '名称完全匹配';
        } else if (label.startsWith(needle) || base.startsWith(needle)) {
            score = 80;
            why = '名称前缀匹配';
        } else if (label.includes(needle) || base.includes(needle)) {
            score = 60;
            why = '名称包含';
        } else if (note.includes(needle)) {
            score = 40;
            why = '备注包含';
        } else if (file.includes(needle)) {
            score = 30;
            why = '文件匹配';
        } else if (sym.includes(needle)) {
            score = 20;
            why = '符号 id 匹配';
        }
        if (score === 0) {
            continue;
        }
        scored.push({
            id,
            label: node.label || node.baseLabel || id,
            secondary: [node.file, node.line ? `:${node.line}` : ''].join(''),
            kind: node.kind === 'group' ? 'group' : 'function',
            score,
            why,
        });
    }
    scored.sort(
        (a, b) =>
            b.score - a.score ||
            (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) ||
            (a.id < b.id ? -1 : 1),
    );
    return scored.slice(0, Math.max(1, limit));
}
