// Local evidence is read only from explicitly associated project files and PDF
// indexes. A search hit never authorizes a write or confirms a claim.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { findPassages, jsonKeys } from './anchors';
import { documentId, documentCachePath, pdfRevision, readDocumentIndex, type DocumentIndex } from './documentGraph';
import { textMatcher } from './textMatch';

export interface Citation {
    revision: string;
    relation: 'related' | 'supports' | 'refutes';
    pointer?: string;
    /** UTF-16 position within the cited line range or PDF block, after newline normalization. */
    offset?: number;
    from?: string;
    to?: string;
}
type QuotedCard = { source?: string; reasoning?: string; citation?: Citation };
export interface EvidenceHit {
    file: string;
    source: string;
    text: string;
    revision: string;
    heading?: string;
    pointer?: string;
    /** UTF-16 position within the cited line range or PDF block, after newline normalization. */
    offset?: number;
    score: number;
}

export function projectFile(root: string, file?: string, max = 8 * 1024 * 1024) {
    if (!file || path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw new Error('无效源码路径');
    const abs = fs.realpathSync(path.resolve(root,file));
    const rel = path.relative(fs.realpathSync(root),abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('源码在工作区外');
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > max) throw new Error('文件不存在或超过 ' + max / 1048576 + ' MiB');
    return abs;
}

export function sourceLocation(source?: string) {
    const pdf = source?.match(/^(.+\.pdf)#page=([1-9]\d*)&block=([1-9]\d*)$/i);
    if (pdf) return {file:pdf[1], page:Number(pdf[2]), block:Number(pdf[3])};
    const text = source?.match(/^(.+):([1-9]\d*)-([1-9]\d*)$/);
    if (text && Number(text[2]) <= Number(text[3]) && Number.isSafeInteger(Number(text[3])))
        return {file:text[1], line:Number(text[2]), end:Number(text[3])};
    return undefined;
}

export function textRevision(content:string) {
    return createHash('sha256').update(content.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n')).digest('hex');
}

function snapshot(root:string, file:string) {
    const abs = projectFile(root,file);
    const text = fs.readFileSync(abs,'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
    if (text.includes('\0')) throw new Error('不支持二进制文本');
    return {text, revision:textRevision(text)};
}

function pdfIndexes(root: string, only?:string) {
    const dir = '.cfiwv/local/documents';
    const folder = path.join(root,dir);
    if (!fs.existsSync(folder)) return [];
    const real = path.relative(fs.realpathSync(root),fs.realpathSync(folder));
    if (!real || real.startsWith('..') || path.isAbsolute(real)) throw new Error('无效的文档索引目录');
    if (only) {
        const id = documentId(path.resolve(root,only));
        const index = documentCachePath(root,id);
        if (fs.existsSync(index)) return [path.relative(root,index)];
    }
    return fs.readdirSync(folder).filter(file => file.endsWith('.json')).sort().map(file => dir + '/' + file);
}

function pdfFile(root:string, index:DocumentIndex) {
    const {source} = index;
    const file = source.path;
    const stat = fs.statSync(projectFile(root,file, Infinity));
    if (!file.toLowerCase().endsWith('.pdf') || !source.modifiedAt ||
        stat.mtime.toISOString() !== source.modifiedAt || stat.size !== source.bytes)
        throw new Error(file + ' 已变更，请重建 PDF 索引');
    // Old indexes only recorded mtime + size. Bind new citations to the actual bytes.
    const revision = source.revision ?? pdfRevision(projectFile(root,file,Infinity));
    return {file, revision};
}

const indexLimit = 32 * 1024 * 1024;
export async function searchSources(root:string, files:string[], query:string, only?:string, cancelled = () => false) {
    const hits: EvidenceHit[] = [], notices: string[] = [];
    const match = textMatcher(query);
    const keep = (hit: EvidenceHit) => {
        if (hit.text.length > 8000) {
            const at = Math.max(0, hit.text.toLowerCase().indexOf(query.toLowerCase()) - 200);
            hit.offset = (hit.offset ?? 0) + at;
            hit.text = hit.text.slice(at,at+8000);
        }
        hits.push(hit);
        hits.sort((a,b) => b.score - a.score);
        if (hits.length > 8) hits.pop();
    };
    if (!query.trim() || query.length > 256) return {hits, notices};
    if (only) files = [only];
    const paths = [...new Set(files)].filter(f => !/\.pdf$/i.test(f));
    const indexes = only && !/\.pdf$/i.test(only) ? [] : pdfIndexes(root,only);
    // Bound total I/O and yield between sources so a superseding query can cancel this one.
    let remaining = 16 * 1024 * 1024;
    const pause = () => new Promise<void>(resolve => setImmediate(resolve));
    if (paths.length > 24 || indexes.length > 12) notices.push('仅查前 24 份关联文本和 12 份 PDF 索引，请缩小范围');
    for (const file of paths.slice(0,24)) {
        try {
            await pause();
            if (cancelled()) return {hits:[],notices:[]};
            remaining -= fs.statSync(projectFile(root,file)).size;
            if (remaining < 0) { notices.push('文本合计超出 16 MiB，请选择资料单独查找'); break; }
            const {text,revision} = snapshot(root,file);
            for (const p of findPassages(text,file,query)) {
                keep({file, revision, source:file + ':' + p.line + '-' + p.end,
                    text:p.text, heading:p.heading, pointer:p.pointer, offset:(p.column ?? 1)-1, score:p.score!});
            }
        } catch (e) { notices.push(file + ' · ' + (e as Error).message); }
    }
    remaining = indexLimit;
    for (const cache of indexes.slice(0,12)) {
        try {
            await pause();
            if (cancelled()) return {hits:[],notices:[]};
            const abs = projectFile(root,cache,indexLimit);
            remaining -= fs.statSync(abs).size;
            if (remaining < 0) { notices.push('索引合计超出 32 MiB，请选择 PDF 单独查找'); break; }
            const index = readDocumentIndex(abs);
            if (only && index.source.path !== only) continue;
            const {file, revision} = pdfFile(root,index);
            for (const node of index.nodes) {
                const loc = node.locator;
                if (!loc?.block || !node.text) continue;
                const score = match(node.text);
                if (score) keep({file,revision,source:file + '#page=' + loc.page + '&block=' + loc.block,
                    text:node.text,heading:loc.headingPath?.join(' › '),score});
            }
        } catch (e) { notices.push((e as Error).message); }
    }
    return {hits, notices};
}

// Never trust a location, excerpt or revision supplied by the webview. Re-read
// the bound file before saving and when returning to the cited passage.
export function verifyCitation(root:string, card:QuotedCard, pdfDigests = new Map<string,string>()) {
    const loc = sourceLocation(card.source);
    const binding = card.citation;
    if (!loc || !binding || !card.reasoning?.trim()) throw new Error('缺少可核对的来源或原文');
    const quote = card.reasoning;
    const matches = (excerpt:string) => binding.offset === undefined
        ? excerpt.includes(quote) : excerpt.startsWith(quote,binding.offset);
    if (loc.page !== undefined) {
        for (const cache of pdfIndexes(root,loc.file)) {
            let index: DocumentIndex;
            try { index = readDocumentIndex(projectFile(root,cache,indexLimit)); } catch { continue; }
            if (index.source.path !== loc.file) continue;
            const {revision} = pdfFile(root,index);
            const block = index.nodes.find(n => n.locator?.page === loc.page && n.locator.block === loc.block);
            if (binding.revision !== revision || !block?.text || !matches(block.text) || binding.pointer) continue;
            if (!index.source.revision) return;
            const actual = pdfDigests.get(loc.file) ?? pdfRevision(projectFile(root,loc.file,Infinity));
            pdfDigests.set(loc.file,actual);
            if (actual === revision) return;
        }
        throw new Error('PDF 索引缺失或引文变化，请重新索引并核对');
    }
    const {text,revision} = snapshot(root,loc.file);
    if (binding.revision !== revision) throw new Error('来源已变化，请重新选择原文');
    const lines = text.split('\n');
    if (loc.end > lines.length || !matches(lines.slice(loc.line-1,loc.end).join('\n')))
        throw new Error('摘录与来源行范围不一致');
    if (binding.pointer) {
        const found = jsonKeys(text,undefined,binding.pointer).some(k => {
            if (k.line !== loc.line || k.end !== loc.end) return false;
            if (binding.offset === undefined) return k.text.includes(quote);
            const offset = binding.offset - ((k.column ?? 1)-1);
            return offset >= 0 && k.text.startsWith(quote,offset);
        });
        if (!found) throw new Error('字段路径与来源不一致');
    }
}
