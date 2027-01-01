// Structured, source-backed documents used by the CFIWV understanding workflow.
//
// The first adapter is deliberately small. It reads the text layer of a PDF, preserves
// page/block locators, builds a conservative outline, and emits reference candidates. It
// never marks an inferred relationship as confirmed and never writes groups.yaml.

import { rankText } from './textMatch';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const DOCUMENT_SCHEMA = 'cfiwv-document/1' as const;
export type DocumentNodeKind = 'document' | 'section' | 'paragraph' | 'definition' | 'theorem' | 'lemma' | 'proposition' | 'corollary' | 'proof' | 'equation' | 'reference';
export type DocumentEdgeKind = 'contains' | 'references' | 'uses';
export type EvidenceConfidence = 'extracted' | 'candidate' | 'confirmed' | 'rejected';

export interface DocumentLocator {
    path: string;
    page: number;
    block?: number;
    headingPath?: string[];
}

export interface DocumentSource {
    id: string;
    path: string;
    format: 'pdf';
    title?: string;
    pages: number;
    bytes?: number;
    modifiedAt?: string;
    revision?: string;
}

export interface DocumentNode {
    id: string;
    kind: DocumentNodeKind;
    title: string;
    parent?: string;
    locator?: DocumentLocator;
    text?: string;
    label?: string;
    level?: number;
}

export interface DocumentEdge {
    id: string;
    from: string;
    to: string;
    kind: DocumentEdgeKind;
    label?: string;
    locator?: DocumentLocator;
    confidence: EvidenceConfidence;
}

export interface DocumentIndex {
    schema: typeof DOCUMENT_SCHEMA;
    source: DocumentSource;
    nodes: DocumentNode[];
    edges: DocumentEdge[];
    stats: {
        sections: number;
        blocks: number;
        references: number;
        pagesWithText: number;
    };
}

export interface PdfBuildOptions {
    title?: string;
    maxPages?: number;
    root?: string;
}

const OBJECT_PATTERN = /(Theorem|Lemma|Proposition|Corollary|Definition|Proof|Claim|Conjecture|定理|引理|命题|推论|定义|证明|断言)\s*([0-9]+(?:\.[0-9]+)*)?/gi;
const NUMBERED_HEADING = /^(\d+(?:\.\d+)*)[.)]?\s+(.{3,180})$/;
const SPECIAL_HEADING = /^(abstract|introduction|background|preliminaries|notation|conclusion|appendix|references|摘要|引言|背景|预备知识|记号|结论|附录|参考文献)$/i;

function compact(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
}

function digest(value: string): string {
    return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function stableId(prefix: string, value: string): string {
    return `${prefix}:${digest(value).slice(0, 16)}`;
}

function classifyBlock(text: string): DocumentNodeKind {
    const match = OBJECT_PATTERN.exec(text);
    OBJECT_PATTERN.lastIndex = 0;
    if (!match) return /[=∑∫∞≤≥]/.test(text) ? 'equation' : 'paragraph';
    const word = match[1].toLowerCase();
    if (word === 'theorem' || word === '定理') return 'theorem';
    if (word === 'lemma' || word === '引理') return 'lemma';
    if (word === 'proposition' || word === '命题') return 'proposition';
    if (word === 'corollary' || word === '推论') return 'corollary';
    if (word === 'definition' || word === '定义') return 'definition';
    if (word === 'proof' || word === '证明') return 'proof';
    return 'paragraph';
}

function headingInfo(line: string): { level: number; title: string } | undefined {
    const text = compact(line);
    if (text.length < 3 || text.length > 180) return undefined;
    const numbered = NUMBERED_HEADING.exec(text);
    if (numbered) return { level: numbered[1].split('.').length, title: text };
    if (SPECIAL_HEADING.test(text) || (/^[A-Z][A-Z\s:,-]{4,}$/.test(text) && text.length <= 100)) {
        return { level: 1, title: text };
    }
    return undefined;
}

function nodeLabel(text: string): string | undefined {
    const match = OBJECT_PATTERN.exec(text);
    OBJECT_PATTERN.lastIndex = 0;
    if (!match) return undefined;
    return `${match[1]}${match[2] ? ` ${match[2]}` : ''}`;
}

function addEdge(edges: DocumentEdge[], from: string, to: string, kind: DocumentEdgeKind, locator?: DocumentLocator, label?: string): void {
    if (from === to || edges.some((edge) => edge.from === from && edge.to === to && edge.kind === kind)) return;
    edges.push({
        id: stableId('edge', `${from}|${to}|${kind}`),
        from,
        to,
        kind,
        ...(label ? { label } : {}),
        ...(locator ? { locator } : {}),
        confidence: kind === 'contains' ? 'extracted' : 'candidate',
    });
}

export function documentId(sourcePath:string) {
    return stableId('doc', path.resolve(sourcePath));
}

/** Build an index from already extracted pages. This is also the parser test seam. */
export function buildPdfIndexFromPages(sourcePath: string, pages: string[], options: PdfBuildOptions = {}): DocumentIndex {
    const sourceId = documentId(sourcePath);
    const source: DocumentSource = {
        id: sourceId,
        path: options.root ? path.relative(options.root, path.resolve(sourcePath)).replaceAll(path.sep, '/') : path.resolve(sourcePath),
        format: 'pdf',
        ...(options.title ? { title: options.title } : {}),
        pages: pages.length,
    };
    const nodes: DocumentNode[] = [{ id: sourceId, kind: 'document', title: options.title ?? path.basename(sourcePath), level: 0 }];
    const edges: DocumentEdge[] = [];
    const sectionStack: Array<{ level: number; id: string; title: string }> = [];
    const objectLabels = new Map<string, string>();
    let sections = 0;
    let blocks = 0;
    let pagesWithText = 0;

    for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
        const page = pages[pageIndex] ?? '';
        const lines = page.split(/\r?\n/);
        const pageNumber = pageIndex + 1;
        let currentSection = sectionStack.at(-1)?.id ?? sourceId;
        let paragraph: string[] = [];
        let blockIndex = 0;
        const headingPath = (): string[] => sectionStack.map((item) => item.title);
        const flush = (): void => {
            const text = compact(paragraph.join(' '));
            paragraph = [];
            if (!text) return;
            blocks += 1;
            blockIndex += 1;
            const locator: DocumentLocator = { path: source.path, page: pageNumber, block: blockIndex, headingPath: headingPath() };
            const kind = classifyBlock(text);
            const id = stableId('block', `${source.path}|${pageNumber}|${blockIndex}|${text.slice(0, 180)}`);
            const node: DocumentNode = { id, kind, title: nodeLabel(text) ?? text.slice(0, 100), parent: currentSection, locator, text, ...(nodeLabel(text) ? { label: nodeLabel(text) } : {}) };
            nodes.push(node);
            addEdge(edges, currentSection, id, 'contains', locator);
            const label = node.label;
            if (label && /^(Theorem|Lemma|Proposition|Corollary|Definition|定理|引理|命题|推论|定义)/i.test(label)) {
                objectLabels.set(label.toLowerCase(), id);
                const number = label.match(/(\d+(?:\.\d+)*)$/)?.[1];
                if (number) objectLabels.set(number, id);
            }
        };
        for (const line of lines) {
            const trimmed = compact(line);
            if (!trimmed) {
                flush();
                continue;
            }
            const heading = headingInfo(trimmed);
            if (heading) {
                flush();
                while (sectionStack.length > 0 && sectionStack.at(-1)!.level >= heading.level) sectionStack.pop();
                const parent = sectionStack.at(-1)?.id ?? sourceId;
                const id = stableId('section', `${source.path}|${[...sectionStack.map((item) => item.title), heading.title].join(' > ')}`);
                if (!nodes.some((node) => node.id === id)) {
                    const locator: DocumentLocator = { path: source.path, page: pageNumber, headingPath: [...sectionStack.map((item) => item.title), heading.title] };
                    nodes.push({ id, kind: 'section', title: heading.title, parent, locator, level: heading.level });
                    addEdge(edges, parent, id, 'contains', locator);
                    sections += 1;
                }
                sectionStack.push({ level: heading.level, id, title: heading.title });
                currentSection = id;
                continue;
            }
            // PDF text extraction often drops blank lines between a theorem label and
            // the next object. Split at a new labelled object while keeping ordinary
            // wrapped prose in one block.
            if (/^(Theorem|Lemma|Proposition|Corollary|Definition|Proof|Claim|Conjecture|定理|引理|命题|推论|定义|证明|断言)(?:\s|$)/i.test(trimmed) && paragraph.length > 0) {
                flush();
            }
            paragraph.push(trimmed);
            if (paragraph.join(' ').length > 12000) flush();
        }
        flush();
        if (page.trim()) pagesWithText += 1;
    }

    // Resolve only references whose target was explicitly extracted. Unknown citations
    // remain in the source text and can be proposed later by an AI review step.
    for (const node of nodes) {
        if (!node.text || node.kind === 'section' || node.kind === 'document') continue;
        const refs = [...node.text.matchAll(/\b(?:Theorem|Lemma|Proposition|Corollary|Definition|定理|引理|命题|推论|定义)\s*(\d+(?:\.\d+)*)/gi)];
        for (const ref of refs) {
            const target = objectLabels.get(ref[0].toLowerCase()) ?? objectLabels.get(ref[1]);
            if (!target || target === node.id) continue;
            const kind: DocumentEdgeKind = node.kind === 'proof' ? 'uses' : 'references';
            addEdge(edges, node.id, target, kind, node.locator, ref[0]);
        }
    }
    return { schema: DOCUMENT_SCHEMA, source, nodes, edges, stats: { sections, blocks, references: edges.filter((edge) => edge.kind !== 'contains').length, pagesWithText } };
}

function runTextCommand(command: string, args: string[], maxBuffer = 64 * 1024 * 1024): string {
    const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer });
    if (result.error) throw new Error(`${command} 不可用：${result.error.message}`);
    if (result.status !== 0) throw new Error(`${command} 执行失败：${String(result.stderr ?? '').trim() || `exit ${result.status}`}`);
    return String(result.stdout ?? '');
}

function pdfPageCount(file: string): number | undefined {
    try {
        const text = runTextCommand('pdfinfo', [file], 1024 * 1024);
        const match = /^Pages:\s+(\d+)/m.exec(text);
        return match ? Number(match[1]) : undefined;
    } catch {
        return undefined;
    }
}

export function extractPdfPages(file: string, maxPages?: number): string[] {
    const text = runTextCommand('pdftotext', ['-layout', file, '-']);
    const pages = text.split('\f');
    if (pages.at(-1)?.trim() === '') pages.pop();
    const count = maxPages && maxPages > 0 ? Math.min(maxPages, pages.length) : pages.length;
    return pages.slice(0, count);
}

export function pdfRevision(file: string) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
        const buf = Buffer.alloc(128 * 1024);
        for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n));
        return hash.digest('hex');
    } finally { fs.closeSync(fd); }
}

export function buildPdfIndex(file: string, options: PdfBuildOptions = {}): DocumentIndex {
    const absolute = path.resolve(file);
    const stat = fs.statSync(absolute);
    if (!stat.isFile()) throw new Error(`PDF 不是文件：${absolute}`);
    const pages = extractPdfPages(absolute, options.maxPages);
    const index = buildPdfIndexFromPages(absolute, pages, options);
    index.source.pages = pdfPageCount(absolute) ?? pages.length;
    index.source.revision = pdfRevision(absolute);
    index.source.bytes = stat.size;
    index.source.modifiedAt = stat.mtime.toISOString();
    return index;
}

export function documentCachePath(root: string, sourceId: string): string {
    return path.join(path.resolve(root), '.cfiwv', 'local', 'documents', `${sourceId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

export function writeDocumentIndex(root: string, index: DocumentIndex): string {
    const file = documentCachePath(root, index.source.id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, file);
    return file;
}

export function readDocumentIndex(file: string): DocumentIndex {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as DocumentIndex;
    if (parsed.schema !== DOCUMENT_SCHEMA || !parsed.source || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
        throw new Error('文档索引格式无效');
    }
    return parsed;
}

export function documentNodesForQuery(index: DocumentIndex, query: string): DocumentNode[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const exact = index.nodes.filter((node) => [node.id, node.title, node.label].some((value) => value?.toLowerCase() === q));
    if (exact.length > 0) return exact;
    return rankText(index.nodes, query, node => [node.id, node.title, node.label, node.text, node.locator?.headingPath?.join(' ')]);
}

export function writeDocumentPreview(root: string, index: DocumentIndex): string {
    const json = documentCachePath(root, index.source.id);
    const output = json.replace(/\.json$/i, '.html');
    const source = path.resolve(root, index.source.path);
    fs.writeFileSync(output, documentPreviewHtml(index, source), 'utf8');
    return output;
}

export function documentContext(index: DocumentIndex, nodeId: string, maxChars = 16000): Record<string, unknown> {
    const node = index.nodes.find((item) => item.id === nodeId);
    if (!node) throw new Error(`文档节点不存在：${nodeId}`);
    const relatedIds = new Set<string>();
    for (const edge of index.edges) {
        if (edge.from === nodeId) relatedIds.add(edge.to);
        if (edge.to === nodeId) relatedIds.add(edge.from);
    }
    const related = index.nodes.filter((item) => relatedIds.has(item.id)).map((item) => ({ id: item.id, kind: item.kind, title: item.title, locator: item.locator, text: item.text?.slice(0, 4000) }));
    const edges = index.edges.filter((edge) => edge.from === nodeId || edge.to === nodeId);
    const body = JSON.stringify({ node, related, edges }, null, 2);
    return { schema: 'cfiwv-document-context/1', source: index.source, node, related, edges, truncated: body.length > maxChars, text: body.slice(0, maxChars) };
}


function escapeHtml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A dependency-free local preview with PDF page links. */
export function documentPreviewHtml(index: DocumentIndex, sourceFile: string): string {
    const byParent = new Map<string | undefined, DocumentNode[]>();
    for (const node of index.nodes) {
        const list = byParent.get(node.parent) ?? [];
        list.push(node);
        byParent.set(node.parent, list);
    }
    const pdf = pathToFileURL(path.resolve(sourceFile)).toString();
    const render = (parent: string | undefined): string => (byParent.get(parent) ?? []).map((node) => {
        const page = node.locator?.page;
        const link = page ? `<a class="page" href="${pdf}#page=${page}" target="_blank">p.${page}</a>` : '';
        const text = node.text ? `<p>${escapeHtml(node.text.slice(0, 900))}</p>` : '';
        const children = render(node.id);
        return `<li id="${escapeHtml(node.id)}"><strong>${escapeHtml(node.kind)}</strong> <code>${escapeHtml(node.id)}</code> ${escapeHtml(node.title)} ${link}${text}${children ? `<ul>${children}</ul>` : ''}</li>`;
    }).join('');
    const refs = index.edges.filter((edge) => edge.kind !== 'contains').map((edge) => {
        const from = index.nodes.find((node) => node.id === edge.from)?.title ?? edge.from;
        const to = index.nodes.find((node) => node.id === edge.to)?.title ?? edge.to;
        const page = edge.locator?.page ? ` p.${edge.locator.page}` : '';
        return `<li><b>${escapeHtml(edge.kind)}</b> <span>${escapeHtml(edge.confidence)}</span> ${escapeHtml(from)} → ${escapeHtml(to)}${page}</li>`;
    }).join('');
    return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${escapeHtml(index.source.title ?? index.source.path)}</title><style>body{font:14px system-ui;max-width:1100px;margin:24px auto;padding:0 20px;color:#1f2937}li{margin:8px 0}ul{padding-left:24px}.page{margin-left:8px}code{color:#64748b;font-size:11px}p{white-space:pre-wrap;color:#475569;max-width:900px}span{color:#b45309}</style><h1>${escapeHtml(index.source.title ?? index.source.path)}</h1><p>页数 ${index.source.pages} · sections ${index.stats.sections} · blocks ${index.stats.blocks} · 引用候选 ${index.stats.references}</p><h2>结构</h2><ul>${render(undefined)}</ul><h2>引用与依赖候选</h2><ul>${refs || '<li>没有候选关系</li>'}</ul></html>`;
}
