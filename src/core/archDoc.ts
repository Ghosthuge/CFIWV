// src/core/archDoc.ts
// Turn the drawn architecture (groups.yaml) + the directory decision (code-map.yaml)
// into a docs/arch/ tree that a human (or a later codegen step) can read.
//
// Ownership is explicit:
//   * generated files (README, 02-building-blocks, 05-code-map, modules/*) are
//     rewritten wholesale and say so in their header;
//   * hand-written files (01-context, 03-runtime, 04-decisions, index) are only
//     created from a template when missing — never touched again.
// `cfiwv arch doc --check` prints drift instead of writing, so CI can keep docs
// honest without a doc-build pipeline.

import * as fs from 'fs';
import * as path from 'path';

import { isGroupRef, loadMapDoc, type GroupBox, type StoredEdge } from './groups';
import type { CodeMapReport } from './codeMap';
import type { Decision, Requirement } from './requirements';

export interface ArchDocInput {
    summary?: string;
    /** `design` when the map was drawn before the code existed. */
    mode?: 'design' | 'evidence';
    groups: GroupBox[];
    edges: StoredEdge[];
    report: CodeMapReport;
    /**
     * Requirements/decisions of the map. Optional: when both are omitted they are loaded
     * from `root` (`arch doc` then picks up the P0.5 model even before its caller forwards
     * it). When only one is given, the other defaults to empty.
     */
    requirements?: Requirement[];
    decisions?: Decision[];
}

export interface ArchDocFile {
    /** Repo-relative path, posix separators. */
    path: string;
    text: string;
    /** false: create only if missing (hand-written file). */
    generated: boolean;
}

const GENERATED = '> 本文件由 `cfiwv arch doc` 生成；改内容请改 `.cfiwv/groups.yaml`（或 `code-map.yaml`）后重新生成，不要手改。';

const TEMPLATES: Array<{ path: string; text: string }> = [
    {
        path: '01-context.md',
        text: `# 01 上下文

<!-- 手写。回答：这个系统为什么存在、谁用它、外部依赖是什么。
     可以先用一句话，再补 3–6 条约束（语言、平台、性能、合规）。 -->

## 一句话

TODO

## 外部依赖

- TODO
`,
    },
    {
        path: '03-runtime.md',
        text: `# 03 运行时视图

<!-- 手写。选 2–4 条最重要的运行时场景，每条写成一个"方案"：
     用画布右侧「方案」播放它们，再把关键一跳抄到这里。 -->

## 场景 1：TODO

1. TODO
2. TODO
`,
    },
    {
        path: '04-decisions/README.md',
        text: `# 决策记录（ADR）

<!-- 手写。每条决策一个新文件：04-decisions/0001-标题.md，写 背景 / 决定 / 后果。 -->
`,
    },
];

/** The band a module belongs to: custom `band`, legacy `layer`, or unset. */
function bandOfModule(module: GroupBox): string {
    return module.band ?? module.layer ?? '';
}

function isGeneratedFile(rel: string): boolean {
    return rel === 'README.md'
        || rel === '02-building-blocks.md'
        || rel === '05-code-map.md'
        || rel === '06-requirements.md'
        || rel === '07-decisions.md'
        || rel.startsWith('modules/');
}

/**
 * Requirements/decisions for the doc. The caller may pass the already-loaded model; when it
 * does not, load it from `root` so `arch doc` picks the requirement model up without every
 * caller forwarding it. A broken include composition is refused by the CLI before this runs;
 * here a load failure degrades to "no requirements" rather than failing the whole doc build.
 */
function archModel(root: string, input: ArchDocInput): { requirements: Requirement[]; decisions: Decision[] } {
    if (input.requirements !== undefined || input.decisions !== undefined) {
        return { requirements: input.requirements ?? [], decisions: input.decisions ?? [] };
    }
    try {
        const doc = loadMapDoc(root).doc;
        return { requirements: doc.requirements ?? [], decisions: doc.decisions ?? [] };
    } catch {
        return { requirements: [], decisions: [] };
    }
}

/** Multi-line text must not break a markdown bullet list or a table row. */
function oneLine(text: string): string {
    return text.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();
}

function functionsOf(group: GroupBox): string[] {
    return group.members.filter((member) => !isGroupRef(member));
}

function childGroups(group: GroupBox): string[] {
    return group.members.filter((member) => isGroupRef(member)).map((member) => member.slice('group:'.length));
}

function moduleOfGroup(group: GroupBox, groups: GroupBox[]): string | undefined {
    if (group.level === 2) return group.id;
    let current = group;
    for (let depth = 0; depth < 4; depth++) {
        const parent = groups.find((entry) => childGroups(entry).includes(current.id));
        if (!parent) return undefined;
        if (parent.level === 2) return parent.id;
        current = parent;
    }
    return undefined;
}

function edgesFor(moduleId: string, groups: GroupBox[], edges: StoredEdge[]): { outgoing: number; incoming: number } {
    const ids = new Set<string>([`group:${moduleId}`]);
    for (const group of groups) {
        if (group.level === 1 && moduleOfGroup(group, groups) === moduleId) ids.add(`group:${group.id}`);
    }
    let outgoing = 0;
    let incoming = 0;
    for (const edge of edges) {
        if (ids.has(edge.from) && !ids.has(edge.to)) outgoing += 1;
        if (ids.has(edge.to) && !ids.has(edge.from)) incoming += 1;
    }
    return { outgoing, incoming };
}

/**
 * Build every docs/arch file in memory. Pure: no disk writes. `docs/arch` lives
 * next to `docs/`, so the caller decides the root.
 */
export function buildArchDoc(root: string, input: ArchDocInput): ArchDocFile[] {
    const modules = input.groups.filter((group) => group.level === 2);
    const blocks = input.groups.filter((group) => group.level === 1);
    const byId = new Map(input.groups.map((group) => [group.id, group]));
    const mapById = new Map(input.report.modules.map((module) => [module.id, module]));
    const files: ArchDocFile[] = [];
    const { requirements, decisions } = archModel(root, input);

    // --- README: the index a newcomer reads first -----------------------------------
    const indexLines: string[] = ['# 架构文档', '', GENERATED, ''];
    if (input.summary) indexLines.push(`**${input.summary}**`, '');
    if (input.mode === 'design') {
        indexLines.push('**设计态**：这张图先于代码存在；目录分配见 `code-map.yaml`，实现后补 L0 证据。', '');
    }
    indexLines.push(`- 模块 ${modules.length} 个 · 构件 ${blocks.length} 个 · 边 ${input.edges.length} 条`, '');
    if (requirements.length > 0 || decisions.length > 0) {
        indexLines.push(`- 需求 ${requirements.length} 条 · 决策 ${decisions.length} 条`, '');
    }
    indexLines.push('| 模块 | 层 | 构件 | 函数 | 目录 | 文档 |', '| --- | --- | --- | --- | --- | --- |');
    for (const module of modules) {
        const dir = mapById.get(module.id);
        const children = childGroups(module).map((id) => byId.get(id)).filter((entry): entry is GroupBox => Boolean(entry));
        const fnCount = functionsOf(module).length + children.reduce((sum, child) => sum + functionsOf(child).length, 0);
        indexLines.push(
            `| ${module.description ? `${module.title} — ${oneLine(module.description)}` : module.title} | ${bandOfModule(module) || '—'} | ${children.length} | ${fnCount} | ${dir ? `\`${dir.dir}\`` : '—'} | [modules/${module.id}.md](modules/${module.id}.md) |`,
        );
    }
    const designNotes = modules.filter((module) => module.interfaces || module.nonGoals);
    if (designNotes.length > 0) {
        indexLines.push('', '### 设计要点', '');
        for (const module of designNotes) {
            if (module.interfaces) indexLines.push(`- **${module.title} 对外接口**：${oneLine(module.interfaces)}`);
            if (module.nonGoals) indexLines.push(`- **${module.title} 不做的事**：${oneLine(module.nonGoals)}`);
        }
        indexLines.push('');
    }
    indexLines.push('', '## 手写章节', '', '- [01 上下文](01-context.md)', '- [03 运行时视图](03-runtime.md)', '- [04 决策记录](04-decisions/README.md)', '');
    const generatedLinks: string[] = [];
    if (requirements.length > 0) {
        generatedLinks.push('- [06 需求覆盖](06-requirements.md)');
    }
    if (decisions.length > 0) {
        generatedLinks.push('- [07 决策记录](07-decisions.md)');
    }
    if (generatedLinks.length > 0) {
        indexLines.push('## 生成章节', '', ...generatedLinks, '');
    }
    files.push({ path: 'README.md', text: `${indexLines.join('\n')}\n`, generated: true });

    // --- 02: the block list --------------------------------------------------------
    const blockLines: string[] = ['# 02 构件', '', GENERATED, ''];
    for (const module of modules) {
        const children = childGroups(module).map((id) => byId.get(id)).filter((entry): entry is GroupBox => Boolean(entry));
        blockLines.push(`## ${module.title}`, '');
        if (module.description) blockLines.push(oneLine(module.description), '');
        if (children.length === 0) {
            blockLines.push('_这个模块还没有构件。_', '');
            continue;
        }
        blockLines.push('| 构件 | 职责 | 契约 | 函数 |', '| --- | --- | --- | --- |');
        for (const child of children) {
            blockLines.push(
                `| ${child.title} | ${child.description ? oneLine(child.description) : '—'} | ${child.contract ? oneLine(child.contract) : '—'} | ${functionsOf(child).length} |`,
            );
        }
        blockLines.push('');
    }
    const titled = new Map(input.groups.map((group) => [`group:${group.id}`, group.title]));
    const relation = input.edges.filter((edge) => titled.has(edge.from) && titled.has(edge.to));
    if (relation.length > 0) {
        blockLines.push('## 关系', '');
        for (const edge of relation) {
            const from = titled.get(edge.from) ?? edge.from;
            const to = titled.get(edge.to) ?? edge.to;
            const label = edge.label ? `（${edge.label}）` : '';
            blockLines.push(`- ${from} → ${to}${label}${edge.rationale ? `：${oneLine(edge.rationale)}` : ''}`);
        }
        blockLines.push('');
    }
    files.push({ path: '02-building-blocks.md', text: `${blockLines.join('\n')}\n`, generated: true });

    // --- 05: the directory decision ------------------------------------------------
    files.push({ path: '05-code-map.md', text: renderCodeMapSection(input), generated: true });

    // --- one page per module -------------------------------------------------------
    for (const module of modules) {
        const mapEntry = mapById.get(module.id);
        const children = childGroups(module).map((id) => byId.get(id)).filter((entry): entry is GroupBox => Boolean(entry));
        const counts = edgesFor(module.id, input.groups, input.edges);
        const lines: string[] = [`# 模块：${module.title}`, '', GENERATED, ''];
        lines.push(`- **id**：\`${module.id}\``, `- **层**：${bandOfModule(module) || '未分层'}`, `- **目录**：${mapEntry ? `\`${mapEntry.dir}\`` : '未分配（在 code-map.yaml 里写）'}`);
        lines.push(`- **对外**：出 ${counts.outgoing} 条 / 入 ${counts.incoming} 条边`);
        if (module.satisfies && module.satisfies.length > 0) {
            lines.push(`- **满足需求**：${module.satisfies.join(', ')}`);
        }
        if (mapEntry?.entry) lines.push(`- **入口**：\`${mapEntry.dir}/${mapEntry.entry}\``);
        lines.push('');
        if (module.description) lines.push('## 职责', '', module.description, '');
        if (module.interfaces) lines.push('## 对外接口', '', module.interfaces, '');
        if (module.nonGoals) lines.push('## 不做的事', '', module.nonGoals, '');
        lines.push('## 构件', '');
        if (children.length === 0) {
            lines.push('_还没有构件。_', '');
        } else {
            for (const child of children) {
                lines.push(`### ${child.title}`, '', child.description ?? '_未写职责_', '');
                if (child.contract) lines.push(`**契约**：${child.contract}`, '');
                const fns = functionsOf(child);
                if (fns.length > 0) lines.push('函数：', ...fns.map((sym) => `- \`${sym}\``), '');
            }
        }
        if (mapEntry) {
            lines.push('## 文件', '');
            const files = mapEntry.files ?? [];
            lines.push(files.length > 0 ? files.map((file) => `- \`${file}\``).join('\n') : '_入口文件待定_', '');
        }
        files.push({ path: `modules/${module.id}.md`, text: `${lines.join('\n')}\n`, generated: true });
    }

    // --- 06: requirements -> module coverage (only when the map tracks requirements) ---
    if (requirements.length > 0) {
        files.push({ path: '06-requirements.md', text: renderRequirements(input.groups, requirements), generated: true });
    }
    // --- 07: the ADRs the map records (only when there are any) ---------------------
    if (decisions.length > 0) {
        files.push({ path: '07-decisions.md', text: renderDecisions(decisions), generated: true });
    }

    // --- hand-written files: only if missing --------------------------------------
    for (const template of TEMPLATES) {
        files.push({ path: template.path, text: template.text, generated: false });
    }

    void root;
    return files;
}

/**
 * The review artefact the P0.5 loop exists for: every requirement next to the L2 module(s)
 * that claim it, with the gaps called out explicitly (`未覆盖` / dangling satisfies /
 * modules without a driver). Missing coverage is the finding, not an omission.
 */
function renderRequirements(groups: GroupBox[], requirements: Requirement[]): string {
    const modules = groups.filter((group) => group.level === 2);
    const titleById = new Map(modules.map((module) => [module.id, module.title]));
    const coverage = new Map<string, string[]>();
    const unknown: Array<{ group: string; requirement: string }> = [];
    const known = new Set(requirements.map((requirement) => requirement.id));
    for (const group of groups) {
        for (const id of group.satisfies ?? []) {
            if (!known.has(id)) {
                unknown.push({ group: group.id, requirement: id });
                continue;
            }
            if (group.level !== 2) {
                continue;
            }
            const list = coverage.get(id) ?? [];
            if (!list.includes(group.id)) {
                list.push(group.id);
            }
            coverage.set(id, list);
        }
    }
    const lines: string[] = ['# 06 需求覆盖', '', GENERATED, '', '## 需求 → 模块覆盖矩阵', ''];
    lines.push('| 需求 | 内容 | 类型 | 优先级 | 验收 | 覆盖模块 | 状态 |', '| --- | --- | --- | --- | --- | --- | --- |');
    for (const requirement of requirements) {
        const covered = coverage.get(requirement.id) ?? [];
        const coveredText = covered.length > 0
            ? covered.map((id) => `${oneLine(titleById.get(id) ?? id)}（\`${id}\`）`).join('、')
            : '**未覆盖** —— 没有 L2 模块 satisfies 它';
        lines.push(
            `| ${requirement.id} | ${oneLine(requirement.text || '—')} | ${requirement.type ?? '—'} | ${requirement.priority ?? '—'}`
            + ` | ${requirement.acceptance ? oneLine(requirement.acceptance) : '—（缺 acceptance）'} | ${coveredText} | ${requirement.status ?? 'proposed（未写）'} |`,
        );
    }
    lines.push('');
    if (unknown.length > 0) {
        lines.push('## 悬空的 satisfies', '', '这些模块引用了不存在的需求 id（checker 报 REQ-UNKNOWN）：', '');
        for (const entry of unknown) {
            lines.push(`- \`${entry.group}\` → \`${entry.requirement}\``);
        }
        lines.push('');
    }
    const modulesWithoutDriver = modules.filter((module) => (module.satisfies ?? []).length === 0);
    if (modulesWithoutDriver.length > 0) {
        lines.push('## 没有需求依据的模块', '', '这些模块没有写 `satisfies`（checker 报 MODULE-NO-DRIVER）：', '');
        for (const module of modulesWithoutDriver) {
            lines.push(`- ${oneLine(module.title)}（\`${module.id}\`）`);
        }
        lines.push('');
    }
    return `${lines.join('\n')}\n`;
}

/** The recorded ADRs, one section each: context -> decision -> alternatives -> consequences. */
function renderDecisions(decisions: Decision[]): string {
    const lines: string[] = ['# 07 决策记录', '', GENERATED, ''];
    for (const decision of decisions) {
        lines.push(`## ${decision.id}：${oneLine(decision.title ?? '（未写标题）')}`, '');
        lines.push(`- **状态**：${decision.status ?? '未写'}`);
        lines.push('');
        if (decision.context) {
            lines.push('**背景**', '', decision.context, '');
        }
        if (decision.decision) {
            lines.push('**决定**', '', decision.decision, '');
        }
        if (decision.alternatives) {
            lines.push('**备选方案**', '', decision.alternatives, '');
        }
        if (decision.consequences) {
            lines.push('**后果**', '', decision.consequences, '');
        }
    }
    return `${lines.join('\n')}\n`;
}

function renderCodeMapSection(input: ArchDocInput): string {
    const lines: string[] = ['# 05 代码目录分配', '', GENERATED, '', '## 模块 → 目录', ''];
    lines.push('| 模块 | 目录 | 入口 | 文件数 |', '| --- | --- | --- | --- |');
    const modules = input.groups.filter((group) => group.level === 2);
    const mapById = new Map(input.report.modules.map((module) => [module.id, module]));
    for (const module of modules) {
        const entry = mapById.get(module.id);
        lines.push(`| ${module.title} (\`${module.id}\`) | ${entry ? `\`${entry.dir}\`` : '未分配'} | ${entry?.entry ? `\`${entry.entry}\`` : '—'} | ${(entry?.files ?? []).length} |`);
    }
    if (input.report.dirs.length > 0) {
        lines.push('', '## 布局', '');
        for (const dir of input.report.dirs) lines.push(`- \`${dir.path}\`${dir.note ? ` — ${dir.note}` : ''}`);
    }
    return `${lines.join('\n')}\n`;
}

export interface ArchDocResult {
    written: string[];
    unchanged: string[];
    drifted: string[];
    missing: string[];
    /** Generated files on disk that this build no longer produces (stale 06/07, removed module). */
    orphaned: string[];
}

/** Write (or with `write:false`, just compare) the docs. */
function walkGenerated(root: string, outDir: string): string[] {
    const base = path.join(root, outDir);
    if (!fs.existsSync(base)) return [];
    const found: string[] = [];
    const walk = (dir: string, rel: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
            const abs = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(abs, nextRel);
            } else if (entry.isFile() && isGeneratedFile(nextRel)) {
                found.push(nextRel);
            }
        }
    };
    walk(base, '');
    return found;
}

export function writeArchDoc(root: string, outDir: string, files: ArchDocFile[], write: boolean): ArchDocResult {
    const result: ArchDocResult = { written: [], unchanged: [], drifted: [], missing: [], orphaned: [] };
    const expected = new Set(files.map((file) => file.path));
    for (const rel of walkGenerated(root, outDir)) {
        if (!expected.has(rel)) {
            result.orphaned.push(rel);
            if (write) {
                try {
                    fs.unlinkSync(path.join(root, outDir, rel));
                } catch {
                    // A read-only docs tree must not fail the checkpoint; the report still names it.
                }
            }
        }
    }
    for (const file of files) {
        const abs = path.join(root, outDir, file.path);
        const exists = fs.existsSync(abs);
        if (!exists) {
            if (!file.generated) {
                result.missing.push(file.path);
                if (write) {
                    fs.mkdirSync(path.dirname(abs), { recursive: true });
                    fs.writeFileSync(abs, file.text, 'utf8');
                    result.written.push(file.path);
                }
                continue;
            }
            if (write) {
                fs.mkdirSync(path.dirname(abs), { recursive: true });
                fs.writeFileSync(abs, file.text, 'utf8');
            }
            result.written.push(file.path);
            continue;
        }
        const current = fs.readFileSync(abs, 'utf8');
        if (current === file.text) {
            result.unchanged.push(file.path);
            continue;
        }
        if (!file.generated) continue; // hand-written: never overwrite, never report drift
        result.drifted.push(file.path);
        if (write) fs.writeFileSync(abs, file.text, 'utf8');
    }
    return result;
}

export function isArchDocGenerated(rel: string): boolean {
    return isGeneratedFile(rel);
}
