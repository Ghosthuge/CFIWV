import { visit, printParseErrorCode, type JSONPath } from 'jsonc-parser';
import { textMatcher } from './textMatch';

export interface Passage {
    line: number;
    end: number;
    text: string;
    pointer?: string;
    column?: number;
    heading?: string;
    score?: number;
}

// Visitor preserves duplicate keys, including two on the same line. JSON.parse
// alone loses their source positions and silently drops earlier occurrences.
export function jsonKeys(content: string, key?: string, pointer?: string) {
    const json = content.replace(/^\uFEFF/, '');
    const rows: Passage[] = [];
    type Start = {row:Passage; offset:number};
    let pending: Start | undefined;
    const stack: (Start | undefined)[] = [];
    function start(offset:number, line:number, column:number, parts:JSONPath) {
        const path = '/' + parts.map(p => String(p).replaceAll('~','~0').replaceAll('/','~1')).join('/');
        if (pointer !== undefined && path !== pointer) return;
        const row = {line:line+1, end:line+1, text:'', pointer:path, column:column+1};
        rows.push(row);
        return {row,offset};
    }
    function value(offset:number,line:number,column:number,location:()=>JSONPath) {
        const at = pending;
        pending = undefined;
        if (at || pointer === undefined) return at;
        const parts = location();
        if (typeof parts.at(-1) === 'number') return start(offset,line,column,parts);
    }
    function begin(offset:number,_length:number,line:number,column:number,location:()=>JSONPath) {
        stack.push(value(offset,line,column,location));
    }
    function finish(at:Start|undefined,offset:number,length:number,line:number) {
        if (!at) return;
        // Restrict even minified JSON to the requested value, without neighbouring fields.
        at.row.text = json.slice(at.offset,offset+length);
        at.row.end = line+1;
    }
    function end(offset:number,length:number,line:number) {
        finish(stack.pop(),offset,length,line);
    }
    visit(json, {
        onObjectProperty(name, offset, _length, line, column, parent) {
            pending = key === undefined || name === key ? start(offset,line,column,[...parent(),name]) : undefined;
        },
        onObjectBegin:begin, onArrayBegin:begin,
        onObjectEnd:end, onArrayEnd:end,
        onLiteralValue(_value, offset, length, line, column, location) {
            finish(value(offset,line,column,location),offset,length,line);
        },
        onError(code, _, __, line, column) {
            throw new Error('JSON ' + (line+1) + ':' + (column+1) + ' ' + printParseErrorCode(code));
        },
    }, {allowTrailingComma:true});
    return rows;
}

export function keyAnchors(content: string, file: string, key?: string, pointer?: string): Passage[] {
    if (/\.jsonc?$/i.test(file)) return jsonKeys(content, key, pointer);
    if (pointer !== undefined) throw new Error('--pointer 仅适用于 JSON');
    const rows: Passage[] = [];
    content.split(/\r?\n/).forEach((text, i) => {
        const field = text.match(/^\s*(?:-\s+)?(?:['"]([^'"]+)['"]|([^:=]+?))\s*[:=]/);
        const heading = text.match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/)?.[1];
        if ((field?.[1] ?? field?.[2]?.trim()) === key || heading?.toLowerCase() === key?.toLowerCase())
            rows.push({line:i+1, end:i+1, text});
    });
    return rows;
}

export function *paragraphs(content: string, file: string): Generator<Passage> {
    const rows = content.split(/\r?\n/);
    const lineMode = /\.(?:log|csv|tsv|jsonl|jsonc?)$/i.test(file);
    let heading = '';
    for (let i = 0; i < rows.length;) {
        if (!rows[i].trim()) { i++; continue; }
        const start = i;
        const title = rows[i].match(/^\s*#{1,6}\s+(.+)/);
        if (title) heading = title[1].slice(0,120);
        let size = rows[i++].length;
        while (!lineMode && !title && i < rows.length && rows[i].trim() && !/^\s*#{1,6}\s/.test(rows[i]) &&
            size + rows[i].length < 8000) size += 1 + rows[i++].length;
        yield {line:start+1, end:i, text:rows.slice(start,i).join('\n'), heading};
    }
}

export function findPassages(content: string, file: string, query: string, limit = 8): Passage[] {
    if (/\.jsonc?$/i.test(file)) {
        const keys = query.startsWith('/') ? jsonKeys(content, undefined, query) : jsonKeys(content,query);
        if (keys.length || query.startsWith('/')) return keys.slice(0,limit).map(k => ({...k, score:100}));
    }
    const match = textMatcher(query);
    const hits: Passage[] = [];
    for (const block of paragraphs(content, file)) {
        const score = match(block.text);
        if (!score || (hits.length >= limit && score <= hits.at(-1)!.score!)) continue;
        hits.push({...block, score});
        hits.sort((a,b) => b.score! - a.score!);
        if (hits.length > limit) hits.pop();
    }
    return hits;
}
