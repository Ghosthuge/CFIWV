// src/core/canvasCheck.ts
//
// Port of scripts/canvas-check.cjs — all checker logic lives here so it can be
// bundled into out/cli/cfiwv.js by scripts/build-cli.js and ship inside the VSIX
// without needing runtime TypeScript compilation.
//
// Exit codes: 0 = all checks passed; 1 = at least one issue (or a warning under --strict);
//             2 = bad usage (missing --root/--code, invalid flag values).

import * as fs from 'fs';
import { knowledgeIssues } from './workbench';
import * as path from 'path';
import * as crypto from 'crypto';
import * as yaml from 'js-yaml';

import { loadMapDoc, groupsPath, isArchLayer, isCustomBands, sortBands, validateBands } from './groups';
import { buildCanvasModel } from './canvasModel';
import { loadScenes, validateScenes, validateSceneLevels } from './scenes';
import { isScenesV2, loadScenes2, validateScenes2 } from './scenes2';
import { buildLiftIndex, liftBeat } from './lift';
import { DESIGN_RULES, designIssues, isDesignMode } from './designRules';
import {
    REQUIREMENT_RULES,
    decisionShapeIssues,
    requirementShapeIssues,
    requirementTraceIssues,
    type ModelIssue,
} from './requirements';
import { displayWidthEm, LABEL_MAX_EM } from './textWidth';
import { verifyLines } from './lineVerify';
import { loadAliases } from './alias';
import { countSourceFiles } from './sizeProbe';
import { findGitRoot, isValidCommit, repoDrift, repoRelPath } from './git';
import type { DriftResult } from './git';

const HELP = `canvas-check — 校验 .cfiwv/groups.yaml（schema / 归属 / 边 / L0/L2 模型 / 需求 / 场景）

用法:
  cfiwv map check [--root <target>] [--code <target>] [--strict] [--profile <name>] [--verify-lines] [--no-size] [--tier <small|medium|large>] [--json]

  --root <dir>        要校验的工作区（读其 .cfiwv/groups.yaml；默认本插件仓库）
  --code <dir>        源码根：校验每个 file:line 的文件是否存在、行号是否越界（默认不开）
  --strict            把 warning 升成失败（只用于 CI；人工验收用默认模式）
  --profile <name>    临时覆盖 groups.yaml 顶层的 profile（plugin/service/library/pipeline/monolith/evidence/knowledge）
  --verify-lines      证据态 L0 缺定位则失败，逐行核对符号短名（需 --code，仍需人工复核定义和调用）
  --no-size           跳过源文件计数（用中档预算；大仓库加速）
  --tier <name>       显式指定规模档（small/medium/large；不计数）
  --baseline <file>   只报新增 FAIL（对比上次回执；file 是上次 canvas-check 的 stdout 重定向）
  --stamp             检查通过后把当前 git HEAD 写入 verified_at
  --json              输出 cfiwv-check/1 JSON（文本模式与退出码不变；适合 agent/CI/jq）
  --help, -h          显示本帮助

判据:
  - 坏 YAML（解析失败）→ FAIL GROUPS-PARSE-ERROR，exit 1；
  - 没有 .cfiwv/groups.yaml → FAIL GROUPS-MISSING，exit 1；
  - 空文件 / 空图（没有 nodes、groups、edges 或知识卡）→ FAIL GROUPS-EMPTY，exit 1；
  - 顶层 bands: 可选；声明后每个 L2 必须写 band（或 layer 别名）且属于声明的 id，
    否则 FAIL BAND-MISSING / BAND-UNKNOWN / BAND-DUP / BAND-CONFLICT / BAND-ORDER /
    BAND-EMPTY / BAND-NO-DECL / BAND-LEVEL / BAND-IN-FRAGMENT / BAND-SHAPE；
    不写 bands 则保持旧三带（LAYER-MISSING / LAYER-INVALID），L1 写 band 也是 BAND-LEVEL；
  - include 组合（maps/*.yaml fragment）的缺失/环/解析/重复 id/非法路径/超深链 →
    FAIL INCLUDE-MISSING / INCLUDE-CYCLE / INCLUDE-PARSE / INCLUDE-DUPLICATE /
    INCLUDE-PATH / INCLUDE-DEPTH，exit 1；fragment 的 schema/scenes/layer/band 校验失败同理；
  - fragment 允许 views（合并去重），不允许 scenes；预算与归属按合并后的图统计；
  - 边的 evidence 必须是 path:line，否则 FAIL EDGE-EVIDENCE-BAD（不给 --code 也查）；
    kind: confirmed 必须带 evidence，且给了 --code 时该文件必须存在、行号不能越界，
    否则 FAIL EDGE-CONFIRMED-NO-EVIDENCE；
  - 其余规则见 skill 的 references/04-取证与校验.md；末行 canvas map OK 且 exit 0 才算通过。
`;

interface Option {
    argRoot: string | undefined;
    argCode: string | undefined;
    argProfile: string | undefined;
    argTier: string | undefined;
    argBaseline: string | undefined;
    strict: boolean;
    verifyLines: boolean;
    noSize: boolean;
    stamp: boolean;
    json: boolean;
    help: boolean;
}

function parseOptions(argv: string[]): Option {
    const option = (name: string): string | undefined => {
        const index = argv.indexOf(name);
        if (index < 0) return undefined;
        const value = argv[index + 1];
        return value && !value.startsWith('--') ? value : undefined;
    };
    return {
        argRoot: option('--root'),
        argCode: option('--code'),
        argProfile: option('--profile'),
        argTier: option('--tier'),
        argBaseline: option('--baseline'),
        strict: argv.includes('--strict'),
        verifyLines: argv.includes('--verify-lines'),
        noSize: argv.includes('--no-size'),
        stamp: argv.includes('--stamp'),
        json: argv.includes('--json'),
        help: argv.includes('--help') || argv.includes('-h'),
    };
}

/** `schema` of `map check --json`. Stable: agents pin it and parse the issue list. */
export const CHECK_JSON_SCHEMA = 'cfiwv-check/1';

/**
 * One checker finding, structured so the text receipt and `--json` cannot drift apart.
 * `detail` is the exact human sentence printed after the code in text mode; `where` is a
 * stable locator (`group:<id>`, a node id, a requirement id, or the map file).
 */
export interface CanvasCheckIssue {
    code: string;
    severity: 'error' | 'warn';
    detail: string;
    where: string;
    fix?: string;
    related?: string[];
}

/** What the checker reports to the JSON writer; `issues` is filled by `finish()`. */
interface CheckOutcome {
    exitCode: number;
    issues: CanvasCheckIssue[];
    /** Only set for exit-code-2 usage failures (bad --root/--tier/--baseline). */
    usage?: string;
    counts?: Record<string, unknown>;
}

/**
 * `mode: design` budget: a design map is authored before the code, so the evidence size
 * tiers (calibrated on repository size) would hard-cap it. The plan's design tier is fixed:
 * ROOTS 2–8 / LEAFGROUPS 4–16; L0/EDGE do not apply to a design map at all.
 */
export const DESIGN_BUDGET = { ROOTS: [2, 8], LEAFGROUPS: [4, 16] } as const;

/** Optional structured fields a `fail` / `warn` call site can attach. */
interface FindingMeta {
    where?: string;
    fix?: string;
    related?: string[];
}

/**
 * Fix hints, shared by the text receipt (collapsed failure block) and the JSON `fix` field.
 * A code only needs to be here when the sentence itself cannot carry the fix.
 */
const REMEDIATION: Record<string, string> = {
    'EDGE-CONFIRMED-NO-EVIDENCE': 'cfiwv map scaffold --edges --write',
    'EDGE-GROUP-PREFIX': '模块/构件端点写成 group:<id>（函数/方法写 function:… / method:…）',
    'EDGE-ENDPOINT': 'cfiwv map node list 查 id；模块/构件端点写 group:<id>',
    'GROUP-MEMBER-PREFIX': 'members 里写 group:<id>',
    'SYMBOL-KEY-COLON': '去掉 symbols key 末尾的冒号，和 nodes 写法保持一致',
    'REQ-IN-FRAGMENT': 'requirements 只能写在主 .cfiwv/groups.yaml（不能放 maps/*.yaml）',
    'ADR-IN-FRAGMENT': 'decisions 只能写在主 .cfiwv/groups.yaml（不能放 maps/*.yaml）',
    'BUDGET-ROOTS': 'design 图用 mode: design 拿 design 预算档；真实规模用 budget_override 声明',
    'SYMBOL-MISSING': 'cfiwv map scaffold --write',
    'FILE-MISSING': '检查 file 路径是否相对于 --code 正确',
    'OWNER-MISSING': 'cfiwv map group add-member <group-id> <sym> --write',
    'GROUP-MEMBER-MISSING': 'cfiwv map group list-members <group-id> 检查成员',
    'LEVEL-MISMATCH': 'cfiwv map levels --write',
    'SYMBOL-NO-FILE': 'cfiwv map symbol set <sym> --file <path> --line <n> --write',
    'L0-NO-L1': '把符号放入一个 L1 构件，再由上层引用 group:<构件 id>',
    'L0-NO-LINE': '核对定义位置后用 cfiwv map symbol set <sym> --file <path> --line <n> --write 补齐',
    'L0-NON-SYMBOL': 'L0 只画代码符号；group 边只在 L1/L2 出现（不要在 nodes 里写 group:<id>）',
    'L0-NO-FILE': '把该符号写进 nodes 并补 file:line（cfiwv map symbol set <sym> --file <path> --line <n> --write），或不要把它当 L0 边端点',
    'ALIAS-HINT': 'cfiwv map alias suggest --write（定义短名 $xxx 减少重复抄写）',
    'DRIFT-STALE': '核对变更文件后跑 cfiwv map check --stamp',
    'DRIFT-UNSTAMPED': 'cfiwv map check --stamp',
    ...Object.fromEntries(DESIGN_RULES.map((rule) => [rule.code, rule.fix])),
    ...Object.fromEntries(REQUIREMENT_RULES.map((rule) => [rule.code, rule.fix])),
};

// ---------------------------------------------------------------------------
// Drift: which referenced files may be stale because the code moved on?
//
// Shared by `cfiwv map check` (warnings) and `cfiwv map drift` (a table / JSON for an
// agent), so both always agree on what "stale" means.
// ---------------------------------------------------------------------------

/** The parts of a loaded map doc drift detection reads. */
interface DriftDoc {
    symbols?: Record<string, { file?: string } | undefined>;
    edges: Array<{ evidence?: unknown }>;
    verified_at?: string | Record<string, string>;
}

export interface DriftOverview {
    /** One entry per git repo the diagram references files in. */
    results: DriftResult[];
    /** How many distinct files the diagram references (across all repos). */
    referencedCount: number;
}

/**
 * Group every file the diagram references by the git repo that owns it and measure how far
 * each repo has moved since the recorded baseline. Files outside any repo under `code` are
 * skipped (there is nothing to compare them against).
 */
export function collectDrift(doc: DriftDoc, code: string): DriftOverview {
    const referencedFiles = new Set<string>();
    for (const annotation of Object.values(doc.symbols || {})) {
        if (annotation && annotation.file) referencedFiles.add(annotation.file);
    }
    // Same shape the edge validator enforces: `path:line` with a positive line number. A bare
    // `lastIndexOf(':')` would turn `http://x:80` into a bogus file and inflate the counts.
    const EVIDENCE_SHAPE = /^(.+):([1-9]\d*)$/;
    for (const edge of doc.edges || []) {
        if (typeof edge.evidence !== 'string') continue;
        const match = EVIDENCE_SHAPE.exec(edge.evidence.trim());
        if (match) referencedFiles.add(match[1]);
    }
    // Group by git repo: repoRoot → [repoRelativeFile, ...]
    const byRepo = new Map<string, string[]>();
    for (const relFile of referencedFiles) {
        const abs = path.join(code, relFile);
        const repoRoot = findGitRoot(abs);
        if (!repoRoot) continue;
        // findGitRoot realpaths the directory, so the repo-relative path has to be derived
        // from the realpath'd file too — otherwise a symlink anywhere on the path makes it
        // never match git's output and the file looks unchanged.
        const realAbs = (() => { try { return fs.realpathSync(abs); } catch { return abs; } })();
        const list = byRepo.get(repoRoot) ?? [];
        list.push(path.relative(repoRoot, realAbs).split(path.sep).join('/'));
        byRepo.set(repoRoot, list);
    }
    // Read stored baselines. A plain string is the root repo's commit (backward compat).
    const rawVerifiedAt = doc.verified_at;
    const storedFor = (repoRel: string): string | null => {
        if (!rawVerifiedAt) return null;
        if (typeof rawVerifiedAt === 'string') return repoRel === '.' ? rawVerifiedAt : null;
        return (rawVerifiedAt as Record<string, string>)[repoRel] ?? null;
    };
    const results: DriftResult[] = [];
    for (const [repoRoot, files] of byRepo) {
        const rel = repoRelPath(repoRoot, code);
        results.push(repoDrift(repoRoot, rel, files, storedFor(rel)));
    }
    return { results, referencedCount: referencedFiles.size };
}

export interface DriftReport {
    /** One entry per git repo the diagram references files in. */
    results: DriftResult[];
    /** True when there is no map to measure at all. */
    missingMap: boolean;
    /** Set when groups.yaml cannot be parsed; drift is meaningless then. */
    parseError?: string;
    /** Include/fragment composition problems, as `code detail` strings. */
    loadErrors: string[];
}

/** Drift for a workspace on disk — the entry point `cfiwv map drift` uses. */
export function computeDrift(root: string, code: string | undefined): DriftReport {
    if (!code) return { results: [], missingMap: false, loadErrors: [] };
    const loaded = loadMapDoc(root);
    return {
        results: collectDrift(loaded.doc, code).results,
        missingMap: !fs.existsSync(groupsPath(root)),
        ...(loaded.doc.parseError ? { parseError: loaded.doc.parseError } : {}),
        loadErrors: loaded.errors.map((e) => `${e.code} ${e.detail}`),
    };
}

/**
 * `cfiwv map check` entry point. Text mode is unchanged (same receipt, same exit codes);
 * `--json` replaces the receipt with one `cfiwv-check/1` document on stdout, so an agent or
 * CI can read stable codes/fixes instead of parsing prose.
 */
export async function runCanvasCheck(argv: string[]): Promise<number> {
    const opts = parseOptions(argv);
    if (opts.help) {
        process.stdout.write(HELP);
        return 0;
    }
    // `--json` is owned here, not by the CLI wrapper: text mode and exit codes stay
    // identical, and the structured document (`cfiwv-check/1`) is written once at the end.
    // The literal is also the signal the CLI feature-detects on runCanvasCheck's source.
    const wantsJson = argv.includes('--json');
    const outcome: CheckOutcome = { exitCode: 0, issues: [] };
    if (!wantsJson) {
        return runCheck(opts, outcome);
    }
    // The body prints the human receipt as it goes; in JSON mode that is noise. Mute it for
    // the duration of the run (the JSON list is rebuilt from the structured findings) and
    // restore before writing the machine-readable document.
    const originalLog = console.log;
    const originalError = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
        outcome.exitCode = runCheck(opts, outcome);
    } finally {
        console.log = originalLog;
        console.error = originalError;
    }
    const issues: CanvasCheckIssue[] = outcome.usage !== undefined
        ? [{
            code: 'CANVAS-CHECK-USAGE',
            severity: 'error',
            where: '.cfiwv/groups.yaml',
            detail: outcome.usage,
            fix: '修正参数后重试（cfiwv map check --help）',
        }]
        : outcome.issues;
    const counts = outcome.counts;
    const payload = {
        schema: CHECK_JSON_SCHEMA,
        ok: outcome.exitCode === 0,
        exitCode: outcome.exitCode,
        summary: {
            errors: issues.filter((issue) => issue.severity === 'error').length,
            warnings: issues.filter((issue) => issue.severity === 'warn').length,
        },
        ...(counts ? { counts } : {}),
        issues,
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return outcome.exitCode;
}

function runCheck(opts: Option, outcome: CheckOutcome): number {
    const JSON_MODE = opts.json;
    const REPO = process.cwd();
    const ROOT = opts.argRoot ? path.resolve(opts.argRoot) : REPO;
    const CODE = opts.argCode ? path.resolve(opts.argCode) : undefined;

    const errorFindings: CanvasCheckIssue[] = [];
    const warningFindings: CanvasCheckIssue[] = [];
    // Filled by the drift section below; declared here so finish() (which can run long
    // before it, on an early return) never touches it in its temporal dead zone.
    const driftResults: DriftResult[] = [];
    // Longest-first id list so `inferWhere` names the most specific id that appears.
    let idCandidates: Array<{ id: string; where: string }> = [];
    /** Where a finding applies: the longest known id named in the sentence, else the map file. */
    const inferWhere = (detail: string): string => {
        for (const entry of idCandidates) {
            if (detail.includes(entry.id)) {
                return entry.where;
            }
        }
        return '.cfiwv/groups.yaml';
    };
    const makeFinding = (
        rule: string,
        severity: 'error' | 'warn',
        detail: string,
        meta?: FindingMeta,
    ): CanvasCheckIssue => {
        const fix = meta?.fix ?? REMEDIATION[rule];
        return {
            code: rule,
            severity,
            detail,
            where: meta?.where ?? inferWhere(detail),
            ...(fix ? { fix } : {}),
            ...(meta?.related && meta.related.length > 0 ? { related: meta.related } : {}),
        };
    };
    const fail = (rule: string, detail: string, meta?: FindingMeta): void => {
        errorFindings.push(makeFinding(rule, 'error', detail, meta));
    };
    const warn = (rule: string, detail: string, meta?: FindingMeta): void => {
        warningFindings.push(makeFinding(rule, 'warn', detail, meta));
    };
    const messageOf = (finding: CanvasCheckIssue): string => `${finding.code.padEnd(22)} ${finding.detail}`;
    const usageError = (message: string): number => {
        outcome.usage = message;
        console.error(message);
        return 2;
    };
    const ok = (detail: string) => console.log(`ok   ${detail}`);

    if (opts.argRoot && !fs.existsSync(ROOT)) {
        return usageError(`canvas-check: --root ${ROOT} 不存在`);
    }
    if (CODE !== undefined && !fs.existsSync(CODE)) {
        return usageError(`canvas-check: --code ${CODE} 不存在`);
    }

    const STRICT = opts.strict;
    const VERIFY_LINES = opts.verifyLines;
    const NO_SIZE = opts.noSize;
    const STAMP = opts.stamp;
    const argBaseline = opts.argBaseline;
    const argProfile = opts.argProfile;
    const argTier = opts.argTier;

    // --- YAML source location: id → line number ---------------------------------------
    // Populated after the doc is loaded; used by locate() when printing the receipt.
    // Heuristic: scan the raw YAML for the first line containing each id. Ids are long
    // and unique enough that the first hit is almost always the definition site.
    let idToLine = new Map<string, number>();
    let groupsFileName = 'groups.yaml';

    /** Append `(groups.yaml:LINE)` when the message mentions a known id. */
    function locate(msg: string): string {
        if (idToLine.size === 0) return msg;
        for (const [id, line] of idToLine) {
            if (msg.includes(id)) return `${msg}  (${groupsFileName}:${line})`;
        }
        return msg;
    }

    /** Build the id → line map from the raw YAML text and the loaded doc. */
    function buildLineMap(yamlText: string, doc: { nodes: string[]; groups: { id: string }[]; edges: { from: string; to: string }[]; symbols: Record<string, unknown> }): void {
        const lines = yamlText.split('\n');
        const candidates = new Set<string>([
            ...doc.nodes,
            ...doc.groups.map((g) => g.id),
            ...doc.edges.flatMap((e) => [e.from, e.to]),
            ...Object.keys(doc.symbols || {}),
        ]);
        // Longer ids first so a short id never shadows a longer one that contains it.
        const sorted = [...candidates].filter((id) => id && id.length >= 4 && !id.startsWith('group:')).sort((a, b) => b.length - a.length);
        for (const id of sorted) {
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].includes(id)) { idToLine.set(id, i + 1); break; }
            }
        }
    }

    /**
     * Record the current HEAD of every measurable repo as the verified baseline. Stamping a
     * map that still has issues would claim it was verified when it was not, so this is only
     * reachable once the check itself passed. The receipt lines are buffered (instead of
     * printed) so `--json` stays machine-readable; the stamp side effect is unchanged.
     */
    function stampIfRequested(): string[] {
        const lines: string[] = [];
        if (!STAMP) {
            return lines;
        }
        if (!CODE) {
            lines.push(`WARN ${'STAMP-SKIPPED'.padEnd(22)} 没给 --code，无从知道各仓 HEAD，verified_at 未写`);
            return lines;
        }
        // Only repos whose HEAD means something for the referenced files: `no-git` has no
        // commit and `untracked` does not own them, so stamping either would record a
        // baseline that can never be compared against anything.
        const measurable = driftResults.filter(
            (r) => r.head && isValidCommit(r.head) && r.status !== 'no-git' && r.status !== 'untracked',
        );
        if (measurable.length === 0) {
            lines.push(`WARN ${'STAMP-SKIPPED'.padEnd(22)} 没有可记录的仓（都不是 git 仓，或都不跟踪引用文件），verified_at 未写`);
            return lines;
        }
        const stamp: Record<string, string> = {};
        for (const r of measurable) stamp[r.repo] = r.head as string;
        try {
            const raw = yaml.load(fs.readFileSync(groupsFile, 'utf8')) as Record<string, unknown>;
            raw.verified_at = Object.keys(stamp).length === 1 && stamp['.'] ? stamp['.'] : stamp;
            const tmp = `${groupsFile}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, yaml.dump(raw, { lineWidth: 200, noRefs: true, sortKeys: false }), 'utf8');
            fs.renameSync(tmp, groupsFile);
            lines.push(`ok   stamp verified_at = ${JSON.stringify(stamp)}`);
            // Never let a stale repo be stamped silently: the author is asserting they
            // re-read the diff, so say what is being declared verified.
            for (const r of measurable) {
                if (r.status !== 'stale') continue;
                const touched = [...r.changedReferenced, ...r.dirtyReferenced];
                lines.push(`WARN ${'STAMP-OVER-STALE'.padEnd(22)} ${r.repo}: 已按当前 HEAD 记录，但有 ${touched.length} 个引用文件变过（${touched.slice(0, 3).join(', ')}${touched.length > 3 ? ' …' : ''}）——确认已逐个核对`);
            }
        } catch (e) {
            lines.push(`WARN ${'STAMP-FAILED'.padEnd(22)} 写入 verified_at 失败：${e instanceof Error ? e.message : String(e)}`);
        }
        return lines;
    }

    /** Print the receipt and return the right exit code. */
    function finish(): number {
        // --- effective findings: the text receipt and --json must agree -----------------
        // Drift is a freshness signal, not a structural defect: the diagram is well-formed,
        // the code simply moved. Promoting it would make CI fail on any unrelated commit
        // that touches a referenced file, and would deadlock `--strict --stamp`, since a
        // stale map could never be stamped. Keep it a warning in both modes.
        const promoted = STRICT
            ? warningFindings.filter((finding) => !finding.code.startsWith('DRIFT-') && !finding.code.startsWith('KNOWLEDGE-'))
            : [];
        const allTextErrors = [
            ...errorFindings.map(messageOf),
            ...promoted.map((finding) => `STRICT ${messageOf(finding)}`),
        ];
        let baselineSize = 0;
        let baselineFails: Set<string> | undefined;
        if (argBaseline) {
            let baselineText: string;
            try {
                baselineText = fs.readFileSync(argBaseline, 'utf8');
            } catch (e: unknown) {
                const msg = e instanceof Error ? e.message : String(e);
                return usageError(`canvas-check: --baseline ${argBaseline} 读不到：${msg}`);
            }
            baselineFails = new Set<string>();
            for (const line of baselineText.split('\n')) {
                const m = /^FAIL\s+(\S+)/.exec(line);
                if (m) baselineFails.add(line.trim());
            }
            baselineSize = baselineFails.size;
        }
        const keep = (text: string): boolean => !baselineFails || (!baselineFails.has(`FAIL ${text}`) && !baselineFails.has(`FAIL ${locate(text)}`));
        const reportedTextErrors = allTextErrors.filter(keep);
        const effectiveIssues: CanvasCheckIssue[] = [];
        for (const finding of errorFindings) {
            if (keep(messageOf(finding))) {
                effectiveIssues.push(finding);
            }
        }
        for (const finding of promoted) {
            if (keep(`STRICT ${messageOf(finding)}`)) {
                effectiveIssues.push({ ...finding, severity: 'error' });
            }
        }
        for (const finding of warningFindings) {
            if (!promoted.includes(finding)) {
                effectiveIssues.push(finding);
            }
        }
        outcome.issues = effectiveIssues;
        const failed = effectiveIssues.some((finding) => finding.severity === 'error');
        outcome.exitCode = failed ? 1 : 0;

        if (!JSON_MODE) {
            // --- checker fingerprint ---
            // Hash the bundled CLI file so the receipt shows a consistent identifier.
            let selfHash: string;
            try {
                const cliFile = path.resolve(__dirname, '..', '..', 'out', 'cli', 'cfiwv.js');
                if (fs.existsSync(cliFile)) {
                    selfHash = crypto.createHash('sha256').update(fs.readFileSync(cliFile)).digest('hex').slice(0, 12);
                } else {
                    // Fallback: hash a fixed version string when running from source
                    const pkgPath = path.resolve(__dirname, '..', '..', 'package.json');
                    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
                    selfHash = crypto.createHash('sha256').update(`cfiwv-check-${pkg.version}`).digest('hex').slice(0, 12);
                }
            } catch {
                selfHash = 'unknown';
            }
            const rootReal = (() => { try { return fs.realpathSync(ROOT); } catch { return ROOT; } })();
            const codeReal = CODE ? (() => { try { return fs.realpathSync(CODE); } catch { return CODE; } })() : '（未指定）';
            console.log(`ok   checker ${selfHash} · root ${rootReal} · code ${codeReal}`);

            if (warningFindings.length > 0) {
                console.log(`\n${warningFindings.length} warning(s):`);
                for (const finding of warningFindings) console.log(`WARN ${locate(messageOf(finding))}`);
            }
        }

        /** Print issues with collapsing when a rule has many occurrences. */
        function printCollapsed(issueList: string[]) {
            const byRule = new Map<string, string[]>();
            for (const issue of issueList) {
                const rule = issue.trim().split(/\s+/)[0];
                if (!byRule.has(rule)) byRule.set(rule, []);
                byRule.get(rule)!.push(issue);
            }
            const COLLAPSE_THRESHOLD = 5;
            for (const [rule, group] of byRule) {
                if (group.length <= COLLAPSE_THRESHOLD) {
                    for (const issue of group) console.error(`FAIL ${locate(issue)}`);
                } else {
                    for (let i = 0; i < 3; i++) console.error(`FAIL ${locate(group[i])}`);
                    console.error(`  …and ${group.length - 3} more ${rule} (共 ${group.length} 条)`);
                }
            }
            // --- remediation hints ---
            const seenRules = new Set<string>();
            for (const issue of issueList) {
                const rule = issue.trim().split(/\s+/)[0];
                seenRules.add(rule);
            }
            const hints: string[] = [];
            for (const rule of seenRules) {
                if (REMEDIATION[rule]) hints.push(`  ${rule} → ${REMEDIATION[rule]}`);
            }
            if (hints.length > 0) {
                console.error('\n修复提示:');
                for (const hint of hints) console.error(hint);
            }
        }

        if (failed) {
            if (!JSON_MODE) {
                if (argBaseline) {
                    console.error(`\n${reportedTextErrors.length} new issue(s)（基线 ${baselineSize} 条，新增 ${reportedTextErrors.length} 条）:`);
                } else {
                    console.error(`\n${allTextErrors.length} issue(s):`);
                }
                printCollapsed(reportedTextErrors);
            }
            return 1;
        }
        if (argBaseline && allTextErrors.length > 0 && !JSON_MODE) {
            console.log(`\nbaseline OK（基线 ${baselineSize} 条，无新增 FAIL）`);
        }
        const stampLines = stampIfRequested();
        if (!JSON_MODE) {
            for (const line of stampLines) console.log(line);
            console.log('\ncanvas map OK');
        }
        return 0;
    }

    // --- the map itself must exist and parse before any rule can mean anything ---
    const groupsFile = path.join(ROOT, '.cfiwv', 'groups.yaml');
    if (!fs.existsSync(groupsFile)) {
        fail('GROUPS-MISSING', `${groupsFile} 不存在（--root 指对了目标仓吗？先写 .cfiwv/groups.yaml）`);
        return finish();
    }
    // Includes are resolved before any rule runs: the merged graph is what the canvas shows,
    // so ownership/edges/budgets must be judged on it (single-file maps keep the old path).
    const loaded = loadMapDoc(ROOT);
    const doc = loaded.doc;
    if (doc.parseError) {
        fail('GROUPS-PARSE-ERROR', `groups.yaml 解析失败：${doc.parseError}（先修好 YAML，别拿空图当通过）`);
        return finish();
    }
    // Locators for `where` in text/JSON: longest ids first, so a short id cannot shadow a
    // longer one that contains it. Group entries use the `group:<id>` spelling. Filled
    // before the load warnings below so e.g. SYMBOL-KEY-COLON already names its symbol.
    idCandidates = [
        ...doc.groups.flatMap((group) => [
            { id: `group:${group.id}`, where: `group:${group.id}` },
            { id: group.id, where: `group:${group.id}` },
        ]),
        ...doc.nodes.map((node) => ({ id: node, where: node })),
        ...Object.keys(doc.symbols).map((sym) => ({ id: sym, where: sym })),
        ...(doc.requirements ?? []).map((requirement) => ({ id: requirement.id, where: requirement.id })),
        ...(doc.decisions ?? []).map((decision) => ({ id: decision.id, where: decision.id })),
    ].filter((entry) => entry.id.length > 0).sort((a, b) => b.id.length - a.id.length);
    // Composition problems (missing/cycle/parse/duplicate/path/depth, fragment schema) are
    // hard errors: a map that cannot compose must never print "canvas map OK".
    for (const issue of loaded.errors) {
        fail(issue.code, issue.detail);
    }
    for (const warning of loaded.warnings) {
        warn(warning.code, warning.detail);
    }
    const concepts = (doc.knowledge as { concepts?: unknown } | undefined)?.concepts;
    const knowledgeOnly = !doc.nodes.length && !doc.groups.length && !doc.edges.length;
    if (knowledgeOnly && !(Array.isArray(concepts) && concepts.length)) {
        fail('GROUPS-EMPTY', 'groups.yaml 里没有 nodes / groups / edges / 知识卡（空文件或空图不能算校验通过）');
        return finish();
    }
    // The authored knowledge model and the drawable CanvasModel are separate projections.
    // Report both so a green knowledge check cannot be mistaken for visible L0 cards.
    const canvasCounts: Record<string, { nodes: number; edges: number; groups: number; ungrouped: number }> = {};
    try {
        for (const level of [0, 1, 2]) {
            const model = buildCanvasModel({
                groups: doc.groups,
                nodes: doc.nodes,
                edges: doc.edges,
                symbols: doc.symbols,
                layout: {},
                level,
                bands: doc.bands,
            });
            canvasCounts[`level${level}`] = model.stats;
        }
    } catch (error) {
        warn('CANVAS-MODEL-UNAVAILABLE', `无法构造 CanvasModel 统计：${error instanceof Error ? error.message : String(error)}`);
    }
    const canvasL0 = canvasCounts.level0;
    if (knowledgeOnly && Array.isArray(concepts) && concepts.length > 0 && canvasL0 && canvasL0.nodes === 0) {
        warn('KNOWLEDGE-CANVAS-EMPTY', '当前地图只有知识卡，CanvasModel L0 为 0 个节点；知识卡可在知识区查看，中央画布不会显示 L0 节点', {
            fix: '使用现有 scene/views 组织证据视图，或显式加入 evidence/data/report/ref 节点；检查结果中的 counts.canvas 代表实际画布投影',
        });
    }
    // Build the id → line map now that the doc is known to be non-empty.
    try {
        buildLineMap(fs.readFileSync(groupsFile, 'utf8'), doc);
    } catch { /* location hints are best-effort; never block the receipt */ }
    // Raw YAML, so the shape rules (bands / requirements / decisions) can name the entry a
    // lenient loader dropped. A YAML parse error already returned above; this is belt and bra.
    const rawDoc = (() => {
        try {
            const parsed = yaml.load(fs.readFileSync(groupsFile, 'utf8'));
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
        } catch {
            return undefined;
        }
    })();
    const profileHint = (argProfile ?? (typeof rawDoc?.profile === 'string' ? rawDoc.profile : '')).trim();
    const nonCodeProfile = profileHint === 'knowledge' || profileHint === 'evidence';
    // A design map is authored before the code: L0 evidence and one-owner completeness are
    // expected to be missing, and DESIGN-* rules take over the completeness checks.
    const DESIGN = isDesignMode(doc);
    const knowledge = knowledgeIssues(doc, CODE || undefined);
    for (const error of knowledge.errors) fail('KNOWLEDGE-INVALID', error);
    for (const warning of knowledge.warnings) warn('KNOWLEDGE-EVIDENCE', warning);
    if (opts.json) {
        const groupLevels: Record<string, number> = {};
        for (const group of doc.groups) {
            groupLevels[group.level] = (groupLevels[group.level] ?? 0) + 1;
        }
        outcome.counts = {
            nodes: doc.nodes.length, groups: doc.groups.length, groupLevels, edges: doc.edges.length,
            bands: doc.bands?.length ?? 0, symbols: Object.keys(doc.symbols).length, includes: loaded.fragments.length,
            knowledgeCards: Array.isArray(concepts) ? concepts.length : 0,
            canvas: canvasCounts,
        };
    }
    for (const node of doc.nodes) {
        if (node.startsWith('group:')) {
            fail('L0-NON-SYMBOL', `${node} 是组引用，不应写入 nodes`, { where: node });
            continue;
        }
        const symbol = doc.symbols[node];
        if (!symbol) fail('SYMBOL-MISSING', `${node} 在 symbols 段没有注解`);
        // A design map describes intent before the code exists: file/line/note are evidence
        // and DESIGN-HAS-EVIDENCE forbids carrying them yet, so they cannot be required.
        else if (!symbol.file && !DESIGN) fail('SYMBOL-NO-FILE', `${node} 缺少 file`);
    }
    const seen = new Set<string>();
    for (const node of doc.nodes) {
        if (seen.has(node)) fail('NODE-DUP', node);
        seen.add(node);
    }
    const nodeSet = new Set(doc.nodes);

    const declaredGroupIds = new Set(doc.groups.map((group) => group.id));
    const groupIds = new Set<string>();
    const childGroupIds = new Set<string>();
    for (const group of doc.groups) {
        for (const member of group.members || []) {
            if (member.startsWith('group:')) childGroupIds.add(member.slice('group:'.length));
        }
    }
    // Roots are the groups nothing else contains: the framework layer, whatever depth it sits at.
    const rootGroups = doc.groups.filter((group) => !childGroupIds.has(group.id));
    const maxDepth = Math.max(0, ...doc.groups.map((group) => group.level));
    for (const group of doc.groups) {
        if (groupIds.has(group.id)) fail('GROUP-DUP', group.id);
        groupIds.add(group.id);
        // The level is derived from the tree; 0 means the tree could not measure it (an empty
        // group) and nothing was declared either.
        if (group.level < 1) {
            fail('GROUP-LEVEL', `${group.id} 的层级无法从成员推导（空组必须自己写 level）`);
        }
        if (group.declaredLevel !== undefined && group.declaredLevel !== group.level) {
            warn('LEVEL-MISMATCH', `${group.id} 声明 level=${group.declaredLevel}，但树推导为 ${group.level}（以推导为准；跑 cfiwv map levels --write 写回）`);
        }
        for (const member of group.members || []) {
            if (member.startsWith('group:')) {
                if (!groupIds.has(member.slice('group:'.length)) && !doc.groups.some((item) => item.id === member.slice('group:'.length))) {
                    fail('GROUP-MEMBER-MISSING', `${group.id} -> ${member}`);
                }
                continue;
            }
            if (!nodeSet.has(member)) {
                // A member that names a declared group is a missing prefix, not a typo: say
                // `group:<id>` so the author fixes the spelling instead of hunting ids.
                if (declaredGroupIds.has(member)) {
                    fail('GROUP-MEMBER-PREFIX', `${group.id} -> ${member} 是组 id；成员引用请写 group:${member}`, {
                        where: `group:${member}`,
                        fix: `group:${member}`,
                        related: [member],
                    });
                } else {
                    fail('GROUP-MEMBER-MISSING', `${group.id} -> ${member}`);
                }
            }
        }
        if (!group.title) fail('GROUP-NO-TITLE', group.id);
    }
    // Band contract: with top-level `bands:` every L2 names one (BAND-*); without it the
    // legacy layer enum still applies (LAYER-*), so an old map keeps its exact receipt.
    const BANDS_DECLARED = isCustomBands(doc);
    for (const issue of validateBands(doc)) {
        fail(issue.code, issue.detail);
    }
    if (!BANDS_DECLARED) {
        for (const group of rootGroups) {
            // Layer is a module-level (L2) concept; L1 components and L3+ whole views don't need one.
            if (group.level !== 2) continue;
            if (!group.layer) {
                fail('LAYER-MISSING', `${group.id} 缺少 layer（host/feature/support）`);
            } else if (!isArchLayer(group.layer)) {
                fail('LAYER-INVALID', `${group.id} 的 layer=${group.layer} 非法`);
            }
        }
    }

    // --- requirements -> architecture traceability (the P0.5 core loop) -------------
    // Shape rules read the raw YAML (the loader drops malformed entries, so the receipt must
    // name the list position); semantic rules read the merged document, where includes and
    // aliases are already resolved. Every finding carries its own code + fix.
    const reportRequirementIssue = (finding: ModelIssue): void => {
        (finding.severity === 'error' ? fail : warn)(finding.code, finding.detail, {
            where: finding.where,
            fix: finding.fix,
            related: finding.related,
        });
    };
    for (const finding of requirementShapeIssues(rawDoc?.requirements)) {
        reportRequirementIssue(finding);
    }
    for (const finding of decisionShapeIssues(rawDoc?.decisions)) {
        reportRequirementIssue(finding);
    }
    for (const finding of requirementTraceIssues(doc)) {
        reportRequirementIssue(finding);
    }
    // `satisfies:` shape: the lenient group parser keeps only string entries, so a scalar
    // would be dropped here without a word; name it instead.
    if (rawDoc && Array.isArray(rawDoc.groups)) {
        (rawDoc.groups as unknown[]).forEach((item, index) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                return;
            }
            const record = item as Record<string, unknown>;
            if (record.satisfies === undefined) {
                return;
            }
            const groupId = typeof record.id === 'string' && record.id.trim().length > 0 ? record.id.trim() : `groups[${index}]`;
            if (!Array.isArray(record.satisfies)) {
                fail('REQ-SHAPE', `group:${groupId} 的 satisfies 必须是数组（例：satisfies: [REQ-001]；收到 ${typeof record.satisfies}）`, {
                    where: `group:${groupId}`,
                });
                return;
            }
            for (const value of record.satisfies) {
                if (typeof value !== 'string' || value.trim().length === 0) {
                    fail('REQ-SHAPE', `group:${groupId} 的 satisfies 里有非字符串/空值（收到 ${JSON.stringify(value)}）`, {
                        where: `group:${groupId}`,
                    });
                }
            }
        });
    }

    // --- completion criteria the skill promises (G2): ownership, descriptions, notes ---
    const owner = new Map<string, string[]>();
    for (const group of doc.groups) {
        if (!group.description && !DESIGN) {
            fail('GROUP-DESCRIPTION', `${group.id} 是模块/构件但没有 description`);
        }
        // Direct references alone do not imply a visible L1 owner. Check the projection below.
        for (const member of group.members || []) {
            if (member.startsWith('group:')) continue;
            const list = owner.get(member) || [];
            if (!list.includes(group.id)) list.push(group.id);
            owner.set(member, list);
        }
    }
    if (!DESIGN) {
        for (const [symbol, groups] of owner) {
            if (groups.length > 1) fail('OWNER-DUPLICATE', `${symbol} 同时属于 ${groups.join(' / ')}（一个函数只能属于一个构件）`);
        }
        for (const node of doc.nodes) {
            if (!owner.has(node)) fail('OWNER-MISSING', `${node} 不属于任何构件（每个接入函数必须恰好属于一个）`);
        }
    }
    // Repeated edges and symbols often share a source file.
    const lengths = new Map<string, number>();
    const lineCountOf = (file: string) => {
        if (!lengths.has(file)) {
            try {
                lengths.set(file, fs.readFileSync(file, 'utf8').split('\n').length);
            } catch {
                lengths.set(file, 0);
            }
        }
        return lengths.get(file)!;
    };
    // Widest label seen, so the receipt can show the headroom instead of only the overflows.
    const widestLabel = { width: 0, node: '', label: '' };
    for (const node of doc.nodes) {
        const annotation = doc.symbols[node];
        if (!annotation) continue; // SYMBOL-MISSING already reported
        if (!annotation.note && !DESIGN) fail('SYMBOL-NOTE', `${node} 缺少 note（一句话说明负责什么 + 失败会怎样）`);
        if (annotation.label) {
            const width = displayWidthEm(annotation.label);
            if (width > LABEL_MAX_EM) {
                warn('LABEL-LENGTH', `${node} label="${annotation.label}" 宽 ${width.toFixed(1)}em / 上限 ${LABEL_MAX_EM}em（显示宽度：CJK=1em，ASCII=0.55em）`);
            } else if (width > widestLabel.width) {
                widestLabel.width = width;
                widestLabel.node = node;
                widestLabel.label = annotation.label;
            }
        }
        if (CODE && annotation.file && !DESIGN) {
            const file = path.join(CODE, annotation.file);
            if (!fs.existsSync(file)) {
                fail('FILE-MISSING', `${node} -> ${annotation.file} 在 --code 下不存在`);
            } else if (!VERIFY_LINES && annotation.line) {
                const lines = lineCountOf(file);
                if (!lines) fail('FILE-MISSING', `${node} -> ${annotation.file} 不是可读文件`);
                if (annotation.line > lines) {
                    warn('LINE-OUT-OF-RANGE', `${node} -> ${annotation.file}:${annotation.line} 超出文件行数 ${lines}`);
                }
            }
        }
    }

    if (!CODE && !knowledgeOnly) {
        // Staying silent would let "canvas map OK" look like file/line were verified.
        warn('FILE-CHECK-SKIPPED', '未给 --code：file/line 存在性未校验（回执里必须看到这条）');
    }

    // --verify-lines: check that each file:line actually points to code containing the symbol name.
    if (VERIFY_LINES) {
        if (!CODE) {
            fail('VERIFY-REQUIRES-CODE', '--verify-lines 需要 --code（否则不知道从哪里读源码）');
        } else {
            const symbolsToVerify: Array<{ sym: string; file?: string; line?: number }> = [];
            for (const [node, annotation] of Object.entries(doc.symbols || {})) {
                if ((!DESIGN && nodeSet.has(node)) || (annotation.file && annotation.line)) {
                    symbolsToVerify.push({ sym: node, file: annotation.file, line: annotation.line });
                }
            }
            if (symbolsToVerify.length > 0) {
                const results = verifyLines(CODE, symbolsToVerify, { tier: 1, contextLines: 10 });
                const okCount = results.filter((r) => r.status === 'ok').length;
                const wrong = results.filter((r) => r.status === 'wrong-line');
                const missing = results.filter((r) => r.status === 'missing');
                const unverifiable = results.filter(r => r.status === 'no-evidence');
                for (const r of unverifiable) {
                    fail('L0-NO-LINE', `${r.sym} 缺少可核对的 file:line 或符号名`, { where: r.sym });
                }
                const notFound = results.filter((r) => r.status === 'file-not-found');
                for (const r of wrong) {
                    const suggestion = r.suggestion ? `（最近匹配 ${r.suggestion.line}：${r.suggestion.context}）` : '';
                    fail('LINE-WRONG', `${r.sym} -> ${r.file}:${r.line} 不是该符号所在行${suggestion}`);
                }
                if (missing.length > 0) {
                    for (const r of missing) {
                        fail('LINE-MISSING', `${r.sym} -> ${r.file}:${r.line} ${r.detail || '符号名不在文件里'}`);
                    }
                }
                if (notFound.length > 0) {
                    for (const r of notFound) {
                        fail('FILE-NOT-FOUND', `${r.sym} -> ${r.file} 不存在`);
                    }
                }
                const counts = `${okCount}/${results.length} 通过（${wrong.length} 行号偏，${missing.length} 找不到，${notFound.length} 文件缺${unverifiable.length ? `，${unverifiable.length} 缺定位` : ''}）`;
                if (okCount === results.length) {
                    console.log(`ok   verify-lines ${counts}`);
                } else {
                    console.log(`verify-lines ${counts}`);
                }
            } else {
                console.log('ok   verify-lines 没有 file:line 可校验');
            }
        }
    }

    // Edges may join modules/blocks instead of functions: `group:<id>` is a legal endpoint
    // as long as the group exists. Only plain symbols must be attached L0 anchors.
    const isEndpoint = (ref: string): boolean => {
        if (nodeSet.has(ref)) return true;
        if (ref.startsWith('group:')) {
            return groupIds.has(ref.slice('group:'.length));
        }
        return false;
    };

    // Split the endpoint diagnosis so each case ships a fix: a bare group id is the classic
    // trap (the canvas accepts `group:<id>`, never the bare id), while a really unknown id
    // must name both legal spellings instead of only saying "not in nodes".
    const invalidEnds = new Set<string>();
    const endpointFinding = (ref: string, role: 'from' | 'to'): void => {
        if (isEndpoint(ref)) {
            return;
        }
        if (!ref.startsWith('group:') && !doc.symbols[ref]?.file && !invalidEnds.has(ref) && !DESIGN && !declaredGroupIds.has(ref)) {
            invalidEnds.add(ref);
            fail('L0-NO-FILE', `${ref} 未声明且没有源码定位，L0 已忽略该端点`, { where: ref });
        }
        if (declaredGroupIds.has(ref)) {
            fail('EDGE-GROUP-PREFIX', `边的 ${role}=${ref} 是模块/构件的裸 id；端点请写 group:${ref}（函数/方法写 function:… / method:…）`, {
                where: `group:${ref}`,
                fix: `group:${ref}`,
                related: [ref],
            });
            return;
        }
        const hint = ref.startsWith('group:')
            ? '（这个 group id 不存在；先用 cfiwv map group list 查 id）'
            : '（构件/模块端点请写 group:<id>；函数/方法写 function:… / method:…）';
        fail('EDGE-ENDPOINT', `边的 ${role}=${ref} 不在 nodes${hint}`, {
            fix: 'cfiwv map node list 查 id；模块/构件端点写 group:<id>',
        });
    };

    for (const edge of doc.edges) {
        endpointFinding(edge.from, 'from');
        endpointFinding(edge.to, 'to');
        if (edge.from === edge.to) fail('EDGE-SELF', edge.from);
    }
    const edgePairs = new Set<string>();
    for (const edge of doc.edges) {
        const key = `${edge.from}->${edge.to}`;
        if (edgePairs.has(key)) fail('EDGE-DUP', key);
        edgePairs.add(key);
    }

    // `kind: confirmed` is a claim a checker can verify, so it must name a real file:line.
    const EVIDENCE_SHAPE = /^(.+):([1-9]\d*)$/;
    for (const edge of doc.edges) {
        const label = `${edge.from} -> ${edge.to}`;
        const evidence = typeof edge.evidence === 'string' ? edge.evidence.trim() : '';
        if (evidence.length === 0) {
            if (edge.kind === 'confirmed') {
                fail('EDGE-CONFIRMED-NO-EVIDENCE', `${label} 是 confirmed 但没写 evidence（写上 file:line，checker 才复核得了）`);
            }
            continue;
        }
        const match = EVIDENCE_SHAPE.exec(evidence);
        if (!match) {
            fail('EDGE-EVIDENCE-BAD', `${label} 的 evidence=${evidence} 不是 file:line（例：drivers/pci/controller/dwc/pcie-dw-rockchip.c:812）`);
            continue;
        }
        // Only a confirmed edge is a promise to verify; a manual edge may record where the
        // machine saw the call without claiming anyone checked it.
        if (edge.kind !== 'confirmed') continue;
        if (!CODE) continue; // FILE-CHECK-SKIPPED already says nothing was verified
        const [, relFile, lineText] = match;
        const line = Number(lineText);
        const file = path.join(CODE, relFile);
        if (!fs.existsSync(file)) {
            fail('EDGE-CONFIRMED-NO-EVIDENCE', `${label} 的 evidence=${evidence} 在 --code 下找不到文件 ${relFile}`);
            continue;
        }
        const lineCount = lineCountOf(file);
        if (line > lineCount) {
            fail('EDGE-CONFIRMED-NO-EVIDENCE', `${label} 的 evidence=${evidence} 超出文件行数 ${lineCount}`);
        }
    }

    const models: Record<number, ReturnType<typeof buildCanvasModel>> = {};
    for (let level = 0; level <= Math.max(2, maxDepth); level += 1) {
        models[level] = buildCanvasModel({
            groups: doc.groups,
            nodes: doc.nodes,
            edges: doc.edges,
            symbols: doc.symbols,
            layout: {},
            level,
            parentGroupId: undefined,
            bands: doc.bands,
        });
    }
    // Use the exact projection seen in the editor. A symbol placed directly
    // beside a child group has an owner on paper but no L1 band on screen.
    const l0 = models[0];
    const hasLocation = (node: { file?: string; line?: number }) =>
        Boolean(node.file && node.line && node.line > 0 && Number.isSafeInteger(node.line));
    const missingLocation = l0.nodes.filter(node => !hasLocation(node)).length;
    if (outcome.counts) outcome.counts.l0 = { nodes: l0.nodes.length, ungrouped: l0.stats.ungrouped, missingLocation };
    if (!DESIGN && !knowledgeOnly && !nonCodeProfile) {
        ok(`L0 ${l0.nodes.length} · 未分组 ${l0.stats.ungrouped} · 缺少源码定位 ${missingLocation}`);
        for (const node of l0.nodes) {
            if (!node.band && owner.has(node.sym)) {
                fail('L0-NO-L1', `${node.sym} 直接挂在 ${owner.get(node.sym)?.join(' / ')}，没有 L1 构件`, { where: node.sym });
            }
            if (!node.file) fail('L0-NO-FILE', `L0 节点 ${node.sym} 缺少 file`);
            else if (!hasLocation(node) && !VERIFY_LINES) warn('L0-NO-LINE', `${node.sym} 缺少定义行号`, { where: node.sym });
        }
    }
    ok(`nodes ${doc.nodes.length} · groups ${doc.groups.length} · edges ${doc.edges.length}`);
    if (widestLabel.width > 0) {
        ok(`labels 最宽 ${widestLabel.width.toFixed(1)}em / ${LABEL_MAX_EM}em（${widestLabel.node}）`);
    }
    // The receipt must name the fragment inputs: a merged total hides which file a node
    // (or a duplicate) came from.
    if (loaded.fragments.length > 0) {
        ok(`includes ${loaded.fragments.length} fragment(s)`);
        for (const fragment of loaded.fragments) {
            const ownerText = fragment.owner ? ` · owner ${fragment.owner}` : '';
            const layer = fragment.layer ? ` · layer ${fragment.layer}` : '';
            const band = fragment.band ? ` · band ${fragment.band}` : '';
            ok(
                `fragment ${fragment.file}  id=${fragment.id}${band}${layer}${ownerText}`
                + `  (nodes ${fragment.nodes} · groups ${fragment.groups} · edges ${fragment.edges} · views ${fragment.views})`,
            );
        }
    }
    const levelCounts = new Map<number, number>();
    for (const group of doc.groups) {
        levelCounts.set(group.level, (levelCounts.get(group.level) || 0) + 1);
    }
    ok(
        `levels L0 ${doc.nodes.length} · ${[...levelCounts.entries()].sort((a, b) => a[0] - b[0]).map(([level, count]) => `L${level} ${count}`).join(' · ')}`
        + ` · depth ${maxDepth}`,
    );
    // Bands group the roots — the framework layer — whatever depth it sits at. With authored
    // bands the receipt lists every band in display order (empty bands included, as `<id>:0`);
    // a legacy map keeps the exact old line (only non-empty layers, host/feature/support).
    if (BANDS_DECLARED) {
        const declared = sortBands(doc.bands || []);
        const bandCounts = new Map<string, number>(declared.map((band) => [band.id, 0]));
        for (const group of rootGroups) {
            const band = (group.band != null ? group.band : group.layer);
            if (band && bandCounts.has(band)) bandCounts.set(band, (bandCounts.get(band) || 0) + 1);
        }
        ok(`framework bands ${declared.map((band) => `${band.id}:${bandCounts.get(band.id) || 0}`).join(' · ') || '（无）'}`);
    } else {
        const layerCounts = new Map<string, number>();
        for (const group of rootGroups) {
            const layer = group.layer;
            if (layer === undefined) continue;
            layerCounts.set(layer, (layerCounts.get(layer) || 0) + 1);
        }
        if (layerCounts.size > 0) {
            ok(`framework bands ${[...layerCounts.entries()].map(([layer, count]) => `${layer}:${count}`).join(' · ')}`);
        }
    }

    // --- generic-name gate: warn when module/group names are too generic ---
    const GENERIC_PATTERNS = [
        /^(宿主层|功能层|支撑层|通用层|基础层|核心层|应用层|系统层)$/,
        /^(domain|infra|utils|common|core|base|app|system|generic|misc|other)$/i,
        /^(层|模块|组件|框架|平台|服务|工具|其他|通用)$/,
    ];
    for (const group of doc.groups) {
        const label = group.title || group.id;
        if (GENERIC_PATTERNS.some((pattern) => pattern.test(label))) {
            warn('GENERIC-NAME', `group "${group.id}" title="${label}" 过于通用（应反映项目自身的架构术语，不是"宿主层/功能层"）`);
        }
    }

    // --- band-as-module gate: warn when a band contains only 1 module ---
    if (BANDS_DECLARED) {
        const bandModuleCounts = new Map<string, number>();
        for (const group of rootGroups) {
            const band = (group.band != null ? group.band : group.layer);
            if (band) {
                bandModuleCounts.set(band, (bandModuleCounts.get(band) || 0) + 1);
            }
        }
        for (const [band, count] of bandModuleCounts) {
            if (count === 1 && !nonCodeProfile) {
                warn('BAND-AS-MODULE', `band "${band}" 只含 1 个模块（带是多模块的聚合；单模块带 = 没分层，回 S1 看依赖轴）`);
            }
        }
    }

    // --- alias dedup guard: warn when the same long id is repeated many times ---
    {
        const idOccurrences = new Map<string, number>();
        for (const node of doc.nodes) {
            idOccurrences.set(node, (idOccurrences.get(node) || 0) + 1);
        }
        for (const edge of doc.edges) {
            idOccurrences.set(edge.from, (idOccurrences.get(edge.from) || 0) + 1);
            idOccurrences.set(edge.to, (idOccurrences.get(edge.to) || 0) + 1);
        }
        for (const group of doc.groups) {
            for (const member of group.members || []) {
                if (!member.startsWith('group:')) {
                    idOccurrences.set(member, (idOccurrences.get(member) || 0) + 1);
                }
            }
        }
        const ALIAS_HINT_THRESHOLD = 5;
        const ALIAS_HINT_MIN_LENGTH = 30;
        // A hint is advice, not a demand: an id that already has an alias needs no hint.
        const aliased = new Set(loadAliases(ROOT).table.values());
        for (const [id, count] of idOccurrences) {
            if (!nonCodeProfile && count >= ALIAS_HINT_THRESHOLD && id.length >= ALIAS_HINT_MIN_LENGTH && !aliased.has(id)) {
                warn('ALIAS-HINT', `${id.slice(0, 40)}… 出现 ${count} 次（≥${ALIAS_HINT_THRESHOLD}）且 id 较长（≥${ALIAS_HINT_MIN_LENGTH} 字符）；考虑用 aliases.yaml 定义短名 $xxx，跑 cfiwv map alias suggest --write`);
            }
        }
    }

    // --- drift detection: is the diagram still in sync with the code? ---------------
    // Only meaningful with --code (need a source tree to inspect). Advisory only: a stale
    // baseline is a warning, never a FAIL — unless --strict promotes warnings.
    if (CODE && !knowledgeOnly && !nonCodeProfile) {
        const overview = collectDrift(doc, CODE);
        driftResults.push(...overview.results);
        const list = (files: string[]) => files.slice(0, 5).join(', ') + (files.length > 5 ? ` …and ${files.length - 5} more` : '');
        for (const r of driftResults) {
            const where = r.repo === '.' ? '（根仓）' : r.repo;
            const total = r.changedReferenced.length + r.dirtyReferenced.length + r.unchangedReferenced;
            switch (r.status) {
                case 'ok':
                    ok(`drift ${where}: ${r.baseline?.slice(0, 8)} 与 HEAD 一致${r.behind ? `（落后 ${r.behind} commit，但引用的文件都没动）` : ''}`);
                    break;
                case 'stale': {
                    const parts: string[] = [];
                    if (r.changedReferenced.length > 0) parts.push(`已提交的变更 ${r.changedReferenced.length} 个：${list(r.changedReferenced)}`);
                    if (r.dirtyReferenced.length > 0) parts.push(`未提交的改动 ${r.dirtyReferenced.length} 个：${list(r.dirtyReferenced)}`);
                    warn('DRIFT-STALE', `${where}: 基线 ${r.baseline?.slice(0, 8)} → HEAD ${r.head?.slice(0, 8)}（落后 ${r.behind ?? '?'} commit）；${total} 个引用文件里 ${parts.join('；')}；跑 cfiwv map drift 拿增量 diff，核对后 cfiwv map check --stamp`);
                    break;
                }
                case 'unstamped':
                    warn('DRIFT-UNSTAMPED', `${where}: 未记录核对基线（核对完跑 cfiwv map check --stamp）`);
                    break;
                case 'no-git':
                    warn('DRIFT-NO-GIT', `${where}: 不是 git 仓，跳过漂移检测`);
                    break;
                case 'untracked':
                    warn('DRIFT-UNTRACKED', `${where}: 这个仓不跟踪图引用的任何文件（${list(r.untrackedReferenced)}），漂移无从判断；确认 file 路径或换 --code 根`);
                    break;
                case 'baseline-gone':
                    warn('DRIFT-BASELINE-GONE', `${where}: 基线 ${r.baseline?.slice(0, 8)} 不在历史里（rebase / force push？）；重新核对后跑 cfiwv map check --stamp`);
                    break;
                case 'shallow':
                    warn('DRIFT-SHALLOW', `${where}: 基线 ${r.baseline?.slice(0, 8)} 不在浅克隆历史里；git fetch --unshallow 后重试`);
                    break;
                case 'not-ancestor':
                    warn('DRIFT-NOT-ANCESTOR', `${where}: 基线 ${r.baseline?.slice(0, 8)} 不在当前分支历史上（切分支了？）；重新核对后跑 cfiwv map check --stamp`);
                    break;
                default:
                    break;
            }
        }
        if (driftResults.length === 0 && overview.referencedCount > 0) {
            warn('DRIFT-NO-GIT', `${CODE} 下没有找到 git 仓，漂移检测跳过`);
        }
    }

    // --- profile + source-size tier: budgets are adaptive (Stage 8) ---
    // `bands:` shape: an array of objects with an id (semantic rules are validateBands()).
    if (rawDoc && rawDoc.bands !== undefined) {
        if (!Array.isArray(rawDoc.bands)) {
            fail('BAND-SHAPE', `顶层 bands 必须是数组（收到 ${typeof rawDoc.bands}）`);
        } else {
            (rawDoc.bands as unknown[]).forEach((item, index) => {
                if (!item || typeof item !== 'object' || Array.isArray(item)) {
                    fail('BAND-SHAPE', `bands[${index}] 必须是对象`);
                } else if (typeof (item as Record<string, unknown>).id !== 'string' || ((item as Record<string, unknown>).id as string).trim().length === 0) {
                    fail('BAND-SHAPE', `bands[${index}] 缺少 id`);
                }
            });
        }
    }

    const PROFILES = ['plugin', 'service', 'library', 'pipeline', 'monolith', 'evidence', 'knowledge'];
    let profile = 'plugin';
    {
        // Profile only changes how the picture is read; --profile is an experiment override.
        let source: string | undefined;
        let value: unknown;
        if (argProfile !== undefined) {
            source = '--profile';
            value = argProfile;
        } else if (rawDoc && rawDoc.profile !== undefined && rawDoc.profile !== null && rawDoc.profile !== '') {
            source = 'groups.yaml 顶层 profile';
            value = rawDoc.profile;
        }
        if (source) {
            const text = typeof value === 'string' ? value.trim() : '';
            if (PROFILES.includes(text)) {
                profile = text;
            } else {
                const shown = typeof value === 'string' ? value : JSON.stringify(value);
                warn('PROFILE-UNKNOWN', `${source} ${shown} 不在 ${PROFILES.join('/')} 之内，回退 plugin`);
            }
        }
    }

    interface TierDef {
        id: string;
        label: string;
        ranges: { ROOTS: [number, number]; LEAFGROUPS: [number, number]; L0: [number, number]; EDGE: [number, number] };
        component: [number, number];
        view: number;
        depth: number;
    }

    const TIERS: TierDef[] = [
        { id: 'small', label: '小', ranges: { ROOTS: [2, 4], LEAFGROUPS: [4, 8], L0: [15, 30], EDGE: [15, 40] }, component: [2, 5], view: 12, depth: 3 },
        { id: 'medium', label: '中', ranges: { ROOTS: [4, 8], LEAFGROUPS: [8, 16], L0: [25, 60], EDGE: [25, 60] }, component: [2, 7], view: 16, depth: 4 },
        { id: 'large', label: '大', ranges: { ROOTS: [8, 15], LEAFGROUPS: [16, 30], L0: [60, 120], EDGE: [60, 150] }, component: [2, 10], view: 24, depth: 5 },
    ];

    const scopePaths = doc.scope && Array.isArray(doc.scope.paths) ? doc.scope.paths : null;
    let sourceFiles: number | null;
    let tier: TierDef;
    if (argTier) {
        const tierMap: Record<string, TierDef> = { small: TIERS[0], medium: TIERS[1], large: TIERS[2] };
        tier = tierMap[argTier];
        if (!tier) {
            return usageError(`canvas-check: --tier must be small, medium, or large (got "${argTier}")`);
        }
        sourceFiles = null; // unknown
    } else if (NO_SIZE || knowledgeOnly || nonCodeProfile) {
        tier = TIERS[1]; // medium as default
        sourceFiles = null; // unknown
    } else if (scopePaths) {
        sourceFiles = 0;
        for (const scopePath of scopePaths) {
            const absPath = path.join(CODE || ROOT, scopePath);
            if (fs.existsSync(absPath)) {
                sourceFiles += countSourceFiles(absPath);
            }
        }
        tier = sourceFiles < 50 ? TIERS[0] : sourceFiles <= 500 ? TIERS[1] : TIERS[2];
    } else {
        sourceFiles = countSourceFiles(CODE || ROOT);
        tier = sourceFiles < 50 ? TIERS[0] : sourceFiles <= 500 ? TIERS[1] : TIERS[2];
    }
    // A design map is judged by the design tier (ROOTS 2–8 / LEAFGROUPS 4–16): the
    // source-size tier describes the code base, not the design being proposed. L0/EDGE keep
    // the evidence tier's range but are not budgeted for a design map at all (below).
    const knownRange = (key: 'ROOTS' | 'LEAFGROUPS' | 'L0' | 'EDGE'): readonly [number, number] =>
        DESIGN && (key === 'ROOTS' || key === 'LEAFGROUPS')
            ? [DESIGN_BUDGET[key][0], DESIGN_BUDGET[key][1]]
            : tier.ranges[key];
    const rangeText = (key: 'ROOTS' | 'LEAFGROUPS' | 'L0' | 'EDGE') => `${knownRange(key)[0]}–${knownRange(key)[1]}`;
    const scopeText = scopePaths ? ` · scope ${scopePaths.join(', ')}` : '';
    const sizeText = sourceFiles !== null
        ? `size ${tier.label}（${tier.id}，${sourceFiles} 源文件）`
        : `size ${tier.label}（${tier.id}，未计数）`;
    if (knowledgeOnly) ok('纯知识图 · 已检查知识卡、映射与关系，跳过代码预算');
    else if (nonCodeProfile) ok(`profile ${profile} · 已检查对象、关系与视图，跳过代码图预算`);
    else ok(
        `${sizeText} · profile ${profile} · 预算 顶层组 ${rangeText('ROOTS')} / 构件 ${rangeText('LEAFGROUPS')} / 符号 ${rangeText('L0')} / 边 ${rangeText('EDGE')}`
        + ` · 每屏 ≤${tier.view} · 深度 ≤${tier.depth}${scopeText}`,
    );

    // --- skill budgets / band completeness (warn unless --strict) ---
    const leafGroups = doc.groups.filter((group) => (group.members || []).some((member) => !member.startsWith('group:')));
    const budgetOverride = doc.budget_override ?? {};
    const OVERRIDE_KEYS = { ROOTS: 'roots', LEAFGROUPS: 'leafGroups', L0: 'l0', EDGE: 'edge' } as const;
    const budget = (rule: string, label: string, value: number, key: 'ROOTS' | 'LEAFGROUPS' | 'L0' | 'EDGE') => {
        if (knowledgeOnly || nonCodeProfile) return;
        const [min, max] = knownRange(key);
        if (value < min || value > max) {
            // Check if budget_override suppresses this warning (actual equals declared).
            const overrideValue = budgetOverride[OVERRIDE_KEYS[key]];
            if (typeof overrideValue === 'number' && value === overrideValue) {
                return; // suppressed by budget_override (semantics unchanged for design too)
            }
            const tierLabel = DESIGN && (key === 'ROOTS' || key === 'LEAFGROUPS') ? 'design档' : `${tier.label}档`;
            warn(rule, `${label} ${value}（${tierLabel} ${min}–${max}）`);
        }
    };
    // In design mode the components are the L1 groups: L0 symbols do not exist yet, so
    // measuring leafGroups (direct symbol holders) would warn on every honest design map.
    const designBlocks = doc.groups.filter((group) => group.level === 1);
    budget('BUDGET-ROOTS', '顶层组数', rootGroups.length, 'ROOTS');
    budget(
        'BUDGET-LEAFGROUPS',
        DESIGN ? '构件数（L1 组）' : '构件数（直接持有符号的组）',
        DESIGN ? designBlocks.length : leafGroups.length,
        'LEAFGROUPS',
    );
    if (DESIGN) {
        // A design map existed before the code does: L0 anchors and function-level edges are
        // expected to be missing, so judging them against the evidence budget would be noise.
        ok('设计态：L0 节点/边预算不适用（证据层尚未接入）');
    } else if (nonCodeProfile) {
        ok('非代码 Profile：L0 节点/边使用证据策略，不套用代码规模预算');
    } else {
        budget('BUDGET-L0', '符号数', doc.nodes.length, 'L0');
        budget('BUDGET-EDGE', '边数', doc.edges.length, 'EDGE');
    }
    // Depth is a readability guardrail, not a hard cap.
    if (maxDepth > tier.depth) {
        warn('BUDGET-DEPTH', `树深 ${maxDepth}（${tier.label}档建议 ≤${tier.depth}）；超过就在报告里说明为什么需要这一层`);
    }
    // The honest readability limit is how many cards share one screen.
    {
        const views = [rootGroups.length, ...doc.groups.map((group) => (group.members || []).length)];
        const busiest = Math.max(0, ...views);
        if (busiest > tier.view) {
            const where = rootGroups.length === busiest ? '顶层视图' : '某个组内';
            warn('BUDGET-VIEW', `最挤的一屏有 ${busiest} 张卡（${where}；${tier.label}档建议 ≤${tier.view}）`);
        }
    }
    if (rootGroups.length > 0) {
        const bandsToCheck = BANDS_DECLARED
            ? sortBands(doc.bands || []).map((band) => band.id)
            : ['host', 'feature', 'support'];
        for (const band of bandsToCheck) {
            const count = rootGroups.filter((group) => ((group.band != null ? group.band : group.layer)) === band).length;
            if (count === 0) warn('EMPTY-BAND', `${band} 带没有模块（空带允许，但要在报告里说明）`);
        }
    }
    const summary = typeof doc.summary === 'string' ? doc.summary.trim() : '';
    if (!summary && !knowledgeOnly) warn('W-MISSING-SUMMARY', '缺少 summary 一句话（groups.yaml 顶层 summary）');
    // loadCanvasDoc truncates summary to 200 UTF-16 units, so measure the raw file instead.
    {
        const rawSummary = rawDoc && typeof rawDoc.summary === 'string' ? (rawDoc.summary as string).trim() : '';
        if (rawSummary.length > 200) {
            warn('SUMMARY-LENGTH', `summary ${rawSummary.length} 字符（UTF-16），超过 200 会被截断`);
        }
    }
    if (DESIGN) {
        const design = designIssues(doc);
        for (const issue of design) (issue.severity === 'error' ? fail : warn)(issue.code, issue.detail, { where: issue.where });
        if (design.length === 0) ok('mode: design · 职责/接口/non-goals/契约/理由 齐全');
        else ok(`mode: design · ${design.length} 条待完善（警告不阻断）`);
    }

    // A one-function component is usually a sign the split is too fine.
    for (const group of leafGroups) {
        const members = (group.members || []).filter((member) => !member.startsWith('group:'));
        if (!nonCodeProfile && (members.length < tier.component[0] || members.length > tier.component[1])) {
            warn('COMPONENT-SIZE', `${group.id} 有 ${members.length} 个函数（${tier.label}档推荐 ${tier.component[0]}–${tier.component[1]}；单成员请写明理由）`);
        }
    }

    // Scenes v2 (frames + steps) own their contract; v1 (flat beats) keeps the old one.
    const loadedV2 = loadScenes2(ROOT);
    if (isScenesV2(loadedV2.doc)) {
        if (loadedV2.error) fail('SCENE-YAML', loadedV2.error.detail);
        const validated = validateScenes2(models[0], loadedV2.doc);
        for (const issue of validated.issues) {
            if (issue.severity !== 'error') {
                continue;
            }
            const where = `${issue.sceneId}${issue.frameIndex != null ? `[frame ${issue.frameIndex + 1}]` : ''}${issue.stepIndex != null ? `#${issue.stepIndex + 1}` : ''}`;
            fail(issue.code, `${where} ${issue.detail}`);
        }
        ok(`scenes ${validated.scenes.length} valid · ${validated.issues.filter((i) => i.severity === 'warn').length} warning (cfiwv-scenes/2)`);
        const liftIndex = buildLiftIndex(models[0]);
        const liftLevels: number[] = [];
        for (let level = 1; level <= Math.max(2, maxDepth); level += 1) liftLevels.push(level);
        for (const level of liftLevels) {
            for (const scene of validated.scenes) {
                for (const step of scene.steps) {
                    if (step.level !== level) {
                        continue;
                    }
                    const lifted = liftBeat({ title: step.title, syms: step.syms, flow: step.flow }, level, liftIndex, models[level]);
                    if (!lifted.liftable) {
                        fail('SCENE-LIFT', `${scene.id}#${step.index + 1} 在 L${level} 抬不动（${lifted.unmapped} 个符号未映射）`);
                    }
                }
            }
        }
        ok(`scenes lift to ${liftLevels.map((level) => `L${level}`).join('/')}`);
    } else {
        const loadedV1 = loadScenes(ROOT);
        const validated = validateScenes(models[0], loadedV1.doc);
        if (loadedV1.error) fail('SCENE-YAML', loadedV1.error.detail);
        for (const issue of validated.issues) {
            if (issue.severity === 'error') fail(issue.code, `${issue.sceneId}${issue.beatIndex != null ? `#${issue.beatIndex + 1}` : ''} ${issue.detail}`);
        }
        ok(`scenes ${validated.scenes.length} valid · ${validated.issues.filter((i) => i.severity === 'warn').length} warning`);
        const liftIndex = buildLiftIndex(models[0]);
        const liftLevels: number[] = [];
        for (let level = 1; level <= Math.max(2, maxDepth); level += 1) liftLevels.push(level);
        for (const level of liftLevels) {
            const levelIssues = validateSceneLevels(validated.scenes, level, liftIndex, models[level]).filter((issue) => issue.severity === 'error');
            for (const issue of levelIssues) fail(issue.code, `L${level} ${issue.sceneId}: ${issue.detail}`);
        }
        ok(`scenes lift to ${liftLevels.map((level) => `L${level}`).join('/')}`);
    }

    return finish();
}
