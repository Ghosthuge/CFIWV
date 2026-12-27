// src/core/codeMap.ts
// `.cfiwv/code-map.yaml` — where each module (an L2 group) lives in the tree.
//
// The architecture is discussed and drawn first; the directory layout is a
// *separate* decision, made after the blocks exist, and owned by this file. It is
// committed next to groups.yaml so "which module gets which folder" is reviewable
// like any other design decision. `cfiwv arch scaffold` reads only this file: it
// never guesses a folder from a group title, and it never overwrites hand-written
// code.

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

export const CODEMAP_SCHEMA = 'cfiwv-codemap/1';
export const CODEMAP_FILE = 'code-map.yaml';

/** One directory the layout owns (created if missing). */
export interface CodeMapDir {
    path: string;
    note?: string;
}

/** One architecture module mapped onto the tree. `id` is the group id (without `group:`). */
export interface CodeMapModule {
    id: string;
    /** Directory for this module's source; relative to the repo root. */
    dir: string;
    /** Files to create inside `dir` (stubs), relative to `dir`. */
    files?: string[];
    /** Entry file (must be listed in `files` or already exist). */
    entry?: string;
    /** Language for stubs: cpp | ts | js | py. Defaults to the project guess. */
    lang?: string;
    note?: string;
}

export interface CodeMapDoc {
    schema: string;
    /** Directories the design decided on, even ones no module owns yet. */
    layout: CodeMapDir[];
    modules: CodeMapModule[];
    notes?: string;
}

export interface CodeMapIssue {
    code: string;
    severity: 'error' | 'warn';
    detail: string;
}

export interface CodeMapReport {
    ok: boolean;
    modules: CodeMapModule[];
    dirs: CodeMapDir[];
    issues: CodeMapIssue[];
}

/**
 * Design-mode text for one module, as drawn on the canvas. `cfiwv arch scaffold`
 * copies it into the stub header so the skeleton carries the design: what the
 * module is for, how others may use it, what it must not do, and the contract of
 * every L1 component under it — a checklist to tick off while implementing.
 */
export interface CodeMapModuleDoc {
    /** L2 模块职责（groups.yaml 的 description） */
    description?: string;
    /** L2 对外接口（interfaces） */
    interfaces?: string;
    /** L2 不做的事（nonGoals） */
    nonGoals?: string;
    /** 该模块下 L1 构件的契约清单 */
    components?: Array<{ title: string; contract?: string }>;
}

export function codeMapPath(root: string): string {
    return path.join(root, '.cfiwv', CODEMAP_FILE);
}

const LANGS: Record<string, { ext: string; comment: (line: string) => string }> = {
    cpp: { ext: 'cpp', comment: (line) => `// ${line}` },
    c: { ext: 'c', comment: (line) => `// ${line}` },
    ts: { ext: 'ts', comment: (line) => `// ${line}` },
    js: { ext: 'js', comment: (line) => `// ${line}` },
    py: { ext: 'py', comment: (line) => `# ${line}` },
};

export function isScaffoldLang(value: unknown): value is string {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LANGS, value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function strList(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const out = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim());
    return out;
}

/** Load and normalise the file. Never throws: a broken file is an issue the caller prints. */
export function loadCodeMap(root: string): { doc?: CodeMapDoc; error?: CodeMapIssue } {
    const file = codeMapPath(root);
    if (!fs.existsSync(file)) {
        return { error: { code: 'CODEMAP-MISSING', severity: 'warn', detail: `没有 .cfiwv/${CODEMAP_FILE}（设计态可选；cfiwv arch scaffold 需要它）` } };
    }
    let raw: unknown;
    try {
        raw = yaml.load(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        return { error: { code: 'CODEMAP-YAML', severity: 'error', detail: `解析失败：${err instanceof Error ? err.message : String(err)}` } };
    }
    if (!isRecord(raw)) {
        return { error: { code: 'CODEMAP-SCHEMA', severity: 'error', detail: '根节点必须是对象' } };
    }
    const schema = str(raw.schema) ?? CODEMAP_SCHEMA;
    if (schema !== CODEMAP_SCHEMA) {
        return { error: { code: 'CODEMAP-SCHEMA', severity: 'error', detail: `schema 必须是 ${CODEMAP_SCHEMA}（got ${schema}）` } };
    }
    const invalid = (detail: string) => ({ error: { code: 'CODEMAP-SCHEMA', severity: 'error' as const, detail } });
    if (raw.layout !== undefined && !Array.isArray(raw.layout)) return invalid('layout 必须是数组');
    if (raw.modules !== undefined && !Array.isArray(raw.modules)) return invalid('modules 必须是数组');
    const layout: CodeMapDir[] = [];
    for (const item of Array.isArray(raw.layout) ? raw.layout : []) {
        if (!isRecord(item)) return invalid(`layout[${layout.length}] 必须是对象`);
        const dirPath = str(item.path);
        if (!dirPath) return invalid(`layout[${layout.length}] 缺少 path`);
        layout.push({ path: dirPath, note: str(item.note) });
    }
    const modules: CodeMapModule[] = [];
    for (const item of Array.isArray(raw.modules) ? raw.modules : []) {
        if (!isRecord(item)) return invalid(`modules[${modules.length}] 必须是对象`);
        const id = str(item.id);
        const dir = str(item.dir);
        if (!id || !dir) return invalid(`modules[${modules.length}] 缺少 id 或 dir`);
        if (item.files !== undefined && (!Array.isArray(item.files) || item.files.some((file) => !str(file)))) {
            return invalid(`模块 ${id} 的 files 必须是非空路径组成的数组`);
        }
        modules.push({
            id,
            dir,
            files: strList(item.files),
            entry: str(item.entry),
            lang: str(item.lang),
            note: str(item.note),
        });
    }
    return { doc: { schema, layout, modules, notes: str(raw.notes) } };
}

function safeRelative(value: string): boolean {
    if (!value || value.includes('\0') || path.isAbsolute(value) || path.win32.parse(value).root) return false;
    const normal = path.posix.normalize(value.replace(/\\/g, '/'));
    return normal !== '..' && !normal.startsWith('../') && normal !== '.';
}

/**
 * Validate the map against the drawn architecture. `groupIds` are the L2 group
 * ids from groups.yaml (without the `group:` prefix): a code-map entry for a
 * module that was never drawn is a warning, because the map is allowed to lead
 * the drawing by a step — it just must be visible.
 */
export function validateCodeMap(root: string, doc: CodeMapDoc | undefined, groupIds: string[]): CodeMapReport {
    const issues: CodeMapIssue[] = [];
    if (!doc) {
        return { ok: false, modules: [], dirs: [], issues: [{ code: 'CODEMAP-MISSING', severity: 'warn', detail: '没有 code-map.yaml' }] };
    }
    // Check every destination before any mkdir. A later file/dir conflict would
    // otherwise leave the valid prefix of the plan in the project.
    const expected = new Map<string, ScaffoldKind>();
    const reserve = (rel: string, kind: ScaffoldKind): void => {
        const parts = path.normalize(rel).split(path.sep).filter(Boolean);
        let key = '';
        for (const [index, part] of parts.entries()) {
            key = path.join(key, part);
            const wanted = index === parts.length - 1 ? kind : 'dir';
            const previous = expected.get(key);
            if (previous && previous !== wanted) {
                issues.push({ code: 'SCAFFOLD-CONFLICT', severity: 'error', detail: `${key} 同时被声明为文件和目录` });
                return;
            }
            if (previous) continue;
            expected.set(key, wanted);
            const abs = path.join(root, key);
            const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
            if (stat && !(wanted === 'dir' ? stat.isDirectory() : stat.isFile())) {
                issues.push({ code: 'SCAFFOLD-CONFLICT', severity: 'error', detail: `${key} 已存在，路径类型冲突或包含符号链接` });
                return;
            }
        }
    };
    const dirs = doc.layout.filter((entry) => {
        if (!safeRelative(entry.path)) {
            issues.push({ code: 'DIR-UNSAFE', severity: 'error', detail: `layout path 必须是仓内相对路径：${entry.path}` });
            return false;
        }
        reserve(entry.path, 'dir');
        return true;
    });
    const seenDir = new Map<string, string>();
    for (const entry of dirs) {
        const owner = seenDir.get(entry.path);
        if (owner) {
            issues.push({ code: 'DIR-DUP', severity: 'warn', detail: `${entry.path} 被 layout 与 ${owner} 都声明了` });
        } else {
            seenDir.set(entry.path, 'layout');
        }
    }

    const modules: CodeMapModule[] = [];
    const seenId = new Set<string>();
    for (const mod of doc.modules) {
        if (seenId.has(mod.id)) {
            issues.push({ code: 'MODULE-DUP-ID', severity: 'error', detail: `模块 ${mod.id} 重复` });
            continue;
        }
        seenId.add(mod.id);
        if (!safeRelative(mod.dir)) {
            issues.push({ code: 'DIR-UNSAFE', severity: 'error', detail: `模块 ${mod.id} 的 dir 必须是仓内相对路径：${mod.dir}` });
            continue;
        }
        reserve(mod.dir, 'dir');
        if (mod.lang && !isScaffoldLang(mod.lang)) {
            issues.push({ code: 'MODULE-BAD-LANG', severity: 'warn', detail: `模块 ${mod.id} 的 lang=${mod.lang} 未知（支持 ${Object.keys(LANGS).join('/')}）` });
        }
        if (groupIds.length > 0 && !groupIds.includes(mod.id)) {
            issues.push({ code: 'MODULE-UNKNOWN-GROUP', severity: 'warn', detail: `模块 ${mod.id} 在 groups.yaml 里没有同名 L2 组（图还欠这一步？）` });
        }
        const files = mod.files ?? [];
        for (const file of files) {
            if (!safeRelative(file)) {
                issues.push({ code: 'FILE-UNSAFE', severity: 'error', detail: `模块 ${mod.id} 的 files 必须是 dir 内的相对路径：${file}` });
            } else {
                reserve(path.posix.join(mod.dir, file), 'file');
            }
        }
        if (mod.entry && !safeRelative(mod.entry)) {
            issues.push({ code: 'ENTRY-UNSAFE', severity: 'error', detail: `模块 ${mod.id} 的 entry 必须是 dir 内的相对路径` });
        } else if (mod.entry && !files.includes(mod.entry)) {
            // Not fatal: the entry may be an existing file that the design did not list.
            const exists = fs.existsSync(path.join(root, mod.dir, mod.entry));
            if (!exists) {
                issues.push({ code: 'ENTRY-NOT-LISTED', severity: 'warn', detail: `模块 ${mod.id} 的 entry=${mod.entry} 既不在 files 里也不存在` });
            }
        }
        const owner = seenDir.get(mod.dir);
        if (owner) {
            issues.push({ code: 'DIR-SHARED', severity: 'warn', detail: `${mod.dir} 同时被 ${owner} 和模块 ${mod.id} 使用` });
        } else {
            seenDir.set(mod.dir, `模块 ${mod.id}`);
        }
        modules.push({ ...mod, files });
    }

    const ok = issues.every((issue) => issue.severity !== 'error');
    return { ok, modules, dirs, issues };
}

export type ScaffoldKind = 'dir' | 'file';

export interface ScaffoldEntry {
    path: string;
    kind: ScaffoldKind;
    /** File body for stubs; undefined for dirs and for files that already exist. */
    content?: string;
    module: string;
}

export interface ScaffoldPlan {
    entries: ScaffoldEntry[];
    issues: CodeMapIssue[];
}

/** Design text is a prompt, not a spec dump: keep every field short enough for a stub header. */
const DOC_FIELD_MAX = 300;

function clipDocText(value: string): string {
    const text = value.trim();
    return text.length > DOC_FIELD_MAX ? `${text.slice(0, DOC_FIELD_MAX)}…` : text;
}

/**
 * One comment prefix per source line. Design text may contain newlines; a raw
 * newline would end the comment and leak prose into the file as code.
 */
function commentDocText(spec: { comment: (line: string) => string }, text: string): string[] {
    return text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => spec.comment(line).trimEnd());
}

/** The design block of a stub header. Empty when the module has no doc, so stubs stay byte-identical. */
function docCommentLines(spec: { comment: (line: string) => string }, doc: CodeMapModuleDoc | undefined): string[] {
    if (!doc) return [];
    const out: string[] = [];
    const field = (label: string, value: unknown): void => {
        if (typeof value !== 'string') return;
        const text = clipDocText(value);
        if (text === '') return;
        out.push(...commentDocText(spec, `${label}：${text}`));
    };
    field('职责', doc.description);
    field('对外接口', doc.interfaces);
    field('不做', doc.nonGoals);
    for (const item of Array.isArray(doc.components) ? doc.components : []) {
        if (!item || typeof item !== 'object') continue;
        const title = typeof item.title === 'string' ? item.title.trim() : '';
        if (title === '') continue;
        const contract = typeof item.contract === 'string' ? clipDocText(item.contract) : '';
        out.push(...commentDocText(spec, `TODO: ${title} — ${contract === '' ? '（契约待补）' : contract}`));
    }
    return out;
}

function stubBody(module: CodeMapModule, file: string, lang: string, groupTitle?: string, doc?: CodeMapModuleDoc): string {
    const spec = LANGS[lang] ?? LANGS.cpp;
    const lines = [
        spec.comment(`${path.posix.join(module.dir, file)}`),
        spec.comment(`模块：${module.id}${groupTitle ? `（${groupTitle}）` : ''}${module.note ? ` — ${module.note}` : ''}`),
        spec.comment('由 `cfiwv arch scaffold` 生成；写真正的实现时保留头两行或整段替换。'),
        ...docCommentLines(spec, doc),
        '',
    ];
    const base = path.posix.basename(file, path.posix.extname(file));
    if (lang === 'ts' || lang === 'js') {
        lines.push(`export {}; // TODO: ${base}`, '');
    } else if (lang === 'py') {
        lines.push('', `# TODO: ${base}`, '');
    } else {
        lines.push(`// TODO: ${base}`, '');
    }
    return lines.join('\n');
}

/**
 * What `cfiwv arch scaffold` would create. Pure: reads the tree to know what
 * already exists, writes nothing. Directories come from the layout and from each
 * module's dir; stub files only from `files`, and only when missing.
 */
export function planScaffold(root: string, report: CodeMapReport, options: { lang?: string; titles?: Map<string, string>; docs?: Map<string, CodeMapModuleDoc> } = {}): ScaffoldPlan {
    // A failed validation may still include a valid subset. Never turn that subset into a plan.
    if (!report.ok) return { entries: [], issues: report.issues };
    const entries: ScaffoldEntry[] = [];
    const issues = [...report.issues];
    const seen = new Set<string>();
    const defaultLang = isScaffoldLang(options.lang) ? options.lang : 'cpp';

    const addDir = (rel: string, module: string): void => {
        if (seen.has(rel)) return;
        seen.add(rel);
        entries.push({ path: rel, kind: 'dir', module });
    };

    for (const dir of report.dirs) addDir(dir.path, 'layout');
    for (const mod of report.modules) {
        addDir(mod.dir, mod.id);
        for (const file of mod.files ?? []) {
            const rel = path.posix.join(mod.dir, file);
            if (seen.has(rel)) {
                issues.push({ code: 'SCAFFOLD-DUP-FILE', severity: 'warn', detail: `${rel} 被重复声明` });
                continue;
            }
            seen.add(rel);
            if (fs.existsSync(path.join(root, rel))) {
                continue; // hand-written code wins; never overwrite
            }
            const lang = isScaffoldLang(mod.lang) ? mod.lang : defaultLang;
            entries.push({
                path: rel,
                kind: 'file',
                module: mod.id,
                content: stubBody(mod, file, lang, options.titles?.get(mod.id), options.docs?.get(mod.id)),
            });
        }
    }
    return { entries, issues };
}

export interface ScaffoldResult {
    created: string[];
    skipped: string[];
    manifest: string;
    issues: CodeMapIssue[];
}

export interface ScaffoldManifest {
    schema: 'cfiwv-scaffold/1';
    generatedAt: string;
    entries: Array<{ path: string; kind: ScaffoldKind; module: string }>;
}

/**
 * Apply a plan. Dry run by default at the CLI layer; this function does what it
 * is told and records the manifest so a later `git status` review is obvious.
 */
export function applyScaffold(root: string, plan: ScaffoldPlan, write: boolean): ScaffoldResult {
    const created: string[] = [];
    const skipped: string[] = [];
    const manifestDir = path.join(root, '.cfiwv');
    const manifest = path.join(manifestDir, 'scaffold.json');
    const issues = [...plan.issues];
    const result = { created, skipped, manifest: path.relative(root, manifest), issues };
    if (issues.some((issue) => issue.severity === 'error')) return result;
    for (const entry of plan.entries) {
        const abs = path.join(root, entry.path);
        if (entry.kind === 'dir') {
            if (fs.existsSync(abs)) {
                skipped.push(entry.path);
                continue;
            }
            if (write) fs.mkdirSync(abs, { recursive: true });
            created.push(entry.path);
            continue;
        }
        if (fs.existsSync(abs)) {
            skipped.push(entry.path);
            continue;
        }
        if (write) {
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, entry.content ?? '', { encoding: 'utf8', flag: 'wx' });
        }
        created.push(entry.path);
    }
    if (write && created.length > 0) {
        fs.mkdirSync(manifestDir, { recursive: true });
        const doc: ScaffoldManifest = {
            schema: 'cfiwv-scaffold/1',
            generatedAt: new Date().toISOString(),
            entries: plan.entries.filter((entry) => created.includes(entry.path)).map((entry) => ({ path: entry.path, kind: entry.kind, module: entry.module })),
        };
        fs.writeFileSync(manifest, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    }
    return result;
}

/** Human-readable code-map section for `docs/arch/05-code-map.md`. */
export function renderCodeMapMarkdown(report: CodeMapReport, titles?: Map<string, string>): string {
    const lines: string[] = ['# 05 代码目录分配', '', '> 本文件由 `cfiwv arch doc` 从 `.cfiwv/code-map.yaml` 生成，改分配请改 YAML。', ''];
    lines.push('## 模块 → 目录', '');
    lines.push('| 模块 | 目录 | 入口 | 文件数 |', '| --- | --- | --- | --- |');
    for (const mod of report.modules) {
        const title = titles?.get(mod.id);
        const name = title ? `${title} (\`${mod.id}\`)` : `\`${mod.id}\``;
        lines.push(`| ${name} | \`${mod.dir}\` | ${mod.entry ? `\`${mod.entry}\`` : '—'} | ${(mod.files ?? []).length} |`);
    }
    if (report.dirs.length > 0) {
        lines.push('', '## 布局', '');
        for (const dir of report.dirs) {
            lines.push(`- \`${dir.path}\`${dir.note ? ` — ${dir.note}` : ''}`);
        }
    }
    return `${lines.join('\n')}\n`;
}
