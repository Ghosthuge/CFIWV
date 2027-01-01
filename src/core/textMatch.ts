// Shared by the CLI, VS Code and the webview. Ranking is discovery only.
// Keep signs, decimal points, mathematical operators and the original quote intact.
export function normalizeText(value: string): string {
    return value.normalize('NFC').replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/(\p{L})-\r?\n\s*(?=\p{L})/gu, '$1')
        .toLowerCase().replace(/[\s，、,。；;：:“”"'’（）()【】]/g, '');
}

function tokens(s: string) {
    const out = new Set<string>();
    for (const [word] of s.toLowerCase().matchAll(/[\p{Script=Han}]+|[a-z]+|[+-]?\d+(?:\.\d+)?/gu)) {
        if (!/^\p{Script=Han}/u.test(word) || word.length === 1) out.add(word);
        else for (let i = 1; i < word.length; i++) out.add(word.slice(i-1, i+1));
    }
    return out;
}

export function textMatcher(query: string) {
    const raw = query.trim().toLowerCase();
    const needle = normalizeText(raw);
    const words = tokens(raw);
    const numbers = [...words].filter(w => /\d/.test(w));
    return (text?: string): number => {
        if (typeof text !== 'string' || !text || !raw) return 0;
        const literal = text.toLowerCase();
        if (literal === raw) return 100;
        if (numbers.length) {
            const present = new Set(literal.replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
                .match(/[+-]?\d+(?:\.\d+)?/g));
            if (numbers.some(n => !present.has(n))) return 0;
        }
        if (literal.includes(raw)) return 92;
        if (!needle) return 0;
        const normalized = normalizeText(text);
        if (normalized === needle) return 88;
        if (normalized.includes(needle)) return 82;
        if (words.size < 2 || /[=<>≠±≤≥^]/.test(raw)) return 0;
        const parts = tokens(text);
        let hits = 0;
        for (const word of words) if (parts.has(word)) hits++;
        const ratio = hits / words.size;
        return hits >= 2 && ratio >= 0.5 ? Math.round(60 * ratio + 15 * hits / parts.size) : 0;
    };
}

export function rankText<T>(items: T[], query: string, fields: (item: T) => (string | undefined)[]): T[] {
    if (!query.trim()) return items;
    const match = textMatcher(query);
    return items.map(item => ({item, score: Math.max(0, ...fields(item).map(match))}))
        .filter(row => row.score).sort((a,b) => b.score - a.score).map(row => row.item);
}
