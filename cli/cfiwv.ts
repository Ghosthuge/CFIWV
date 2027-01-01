// cli/cfiwv.ts
//
// Headless runner for cpp-code-graph-CFIWV. Everything here is plain Node: no
// `vscode` import, so the same core/ code that powers the extension can run in
// CI, in a terminal, or on a server.
//
//   cfiwv index   收集事实，写 .cfiwv/graph.json
//   cfiwv map     W/I/F/C 投影 -> dot | svg | mermaid | json
//   cfiwv modules suggest   按目录生成 .cfiwv/modules.suggest.yaml
//   cfiwv check   诊断（schema/悬空边/模块缺失/unknowns）
//   cfiwv doctor  环境与缓存自检
//
// Exit codes: 0 ok · 1 check found errors · 2 usage or refused projection.

declare const CLI_VERSION: string;

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import yaml from 'js-yaml';

import { buildFacts } from '../src/core/facts';
import { includeGlobsFor } from '../src/core/languages';
import { cppStatic } from '../src/parser/support';
import { describeGit, gitChangedSince, gitExecRaw, gitStatus } from '../src/core/git';
import { loadModulesDoc, suggestModules } from '../src/core/modules';
import { projectGroupsForRoot } from '../src/core/groupProjection';
import { buildCanvasModel } from '../src/core/canvasModel';
import { buildMapSnapshot, MAP_EXPORT_SCHEMA } from '../src/core/mapSnapshot';
import { mapReferenceReport } from '../src/core/knowledgeGraph';
import { textRevision } from '../src/core/evidence';
import { keyAnchors, findPassages } from '../src/core/anchors';
import { workbenchModel } from '../src/core/workbench';
import { loadCanvasDoc, loadMapDoc, groupsPath, groupStatusCounts, groupStatusIssues, isGroupRef, groupRefId } from '../src/core/groups';
import type { GroupBox } from '../src/core/groups';
import { MapEditor } from '../src/core/mapEditor';
import type { MapEditorReport } from '../src/core/mapEditor';
import { doctorMap, renameGroupAcrossFiles } from '../src/core/mapDoctor';
import { relocateSymbol } from '../src/core/relocate';
import { designIssues, isDesignMode } from '../src/core/designRules';
import { probeSize, formatSizeProbe } from '../src/core/sizeProbe';
import { diffMapFiles, formatMapDiff } from '../src/core/mapDiff';
import { buildMapFacts, checkMapFactsFile, renderMapFactsMarkdown, writeMapFactsFile } from '../src/core/mapFacts';
import { buildMapOverview, renderMapOverviewMermaid } from '../src/core/mapOverview';
import { dumpCanvasModel } from '../src/core/modelDump';
import { suggestBands, formatBandsSuggest } from '../src/core/bandsSuggest';
import { probeVocab, formatVocabProbe, VOCAB_PROBE_DEFAULTS } from '../src/core/vocabProbe';
import { drawioFromModel } from '../src/core/exportDrawio';
import { applyScaffold, isScaffoldLang, loadCodeMap, planScaffold, validateCodeMap } from '../src/core/codeMap';
import type { CodeMapModuleDoc } from '../src/core/codeMap';
import { applyMapScaffold, backfillEdgeEvidence, DEFAULT_SCAFFOLD_KINDS, planMapScaffold } from '../src/core/scaffold';
import { applyTsvImport, exportTsv, planTsvImport } from '../src/core/mapTsv';
import type { TsvImportPlan } from '../src/core/mapTsv';
import { validateMapFiles } from '../src/core/schemaCheck';
import { writeDerivedLevels } from '../src/core/levelWrite';
import { applyAliasesToMap, loadAliases, suggestAliases } from '../src/core/alias';
import { buildArchDoc, writeArchDoc } from '../src/core/archDoc';
import { explain, searchAnchors, verifyExplain } from '../src/core/explain';
import { buildNodeContext, computeMapHash, DEFAULT_MAX_CONTEXT_CHARS } from '../src/mcp/nodeContext';
import { buildEdgeContext, resolveEdge } from '../src/mcp/edgeContext';
import { readSelectionForRoot, resolveSelectionRoot } from '../src/mcp/selection';
import { loadStaticGraph, normalizeStaticEvidence } from '../src/core/staticGraph';
import { loadLayout } from '../src/core/layout';
import { loadView } from '../src/core/view';
import { loadScenes, validateSceneLevels, validateScenes } from '../src/core/scenes';
import { isScenesV2, loadScenes2, validateScenes2 } from '../src/core/scenes2';
import { DEFAULT_SCENE_SUGGEST_MAX, suggestSceneBeats } from '../src/core/sceneSuggest';
import {
    findLegacyViews,
    planMigrations,
    replaceStepView,
    writeScenesYaml,
} from '../src/core/viewMigrate';
import {
    appendView,
    nextFrameViewId,
    VIEWS_SCHEMA,
    buildFrameView,
    checkSceneViews,
    loadViews,
    sanitizeViewId,
    viewsPath,
    uniqueViewId,
    validateViews,
    viewYaml,
    VIEW_DEF_KINDS,
} from '../src/core/views';
import { DEFAULT_INTERVAL_MS, fromV1 } from '../src/core/playback';
import type { PlayScene } from '../src/core/playback';
import { isViewKind, projectStep, renderMermaid } from '../src/core/viewProject';
import { checkSkills, installSkills, listSkills, skillRoots, skillsDir } from '../src/core/skills';
import { buildLiftIndex } from '../src/core/lift';
import { loadArchitectures, validateArchitectures, mergeArchitectureDelta, writeArchitectures } from '../src/core/architectures';
import { createAiSession, loadAiSession, updateAiSession, validateAiSession, writeAiSession, type AiSessionStep, type AiSessionArtifact } from '../src/core/aiSession';
import { runCanvasCheck, computeDrift } from '../src/core/canvasCheck';
import type { DriftResult } from '../src/core/git';
import { projectIR } from '../src/core/project';
import { DEFAULT_MAX_FILE_BYTES, scanPaths } from '../src/core/scan';
import { toDot, toJson, toMermaid } from '../src/core/export';
import {
    computeStamps,
    graphCacheIsFresh,
    loadGraphCache,
    loadParsedCache,
    readConfig,
    saveGraphCache,
    saveParsedCache,
    stampsFingerprint,
    workspacePaths,
} from '../src/core/store';
import type { CfiwvConfig, CollectOptions, FactBuildStats, IrDoc, Layer, PNode, ProjectBudgets, Projection } from '../src/core/types';
import { DEFAULT_BUDGETS } from '../src/core/types';
import { resolveCfiwvRoot } from '../src/core/workspaceRoot';
import { buildPdfIndex, documentContext, documentNodesForQuery, documentPreviewHtml, readDocumentIndex, writeDocumentIndex, writeDocumentPreview, type DocumentIndex } from '../src/core/documentGraph';

// ---------------------------------------------------------------------------
// argv
// ---------------------------------------------------------------------------

type Flags = Map<string, string[]>;

interface ParsedArgs {
    cmd: string;
    sub: string | undefined;
    flags: Flags;
    rest: string[];
}

function parseArgs(argv: string[]): ParsedArgs {
    const flags: Flags = new Map();
    const positional: string[] = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('--')) {
            const key = a.slice(2);
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) {
                push(flags, key, 'true');
            } else {
                push(flags, key, next);
                i++;
            }
        } else {
            positional.push(a);
        }
    }
    const cmd = positional.shift() ?? 'help';
    const sub = positional.shift();
    return { cmd, sub, flags, rest: positional };
}

function push(flags: Flags, key: string, value: string): void {
    const list = flags.get(key);
    if (list) {
        list.push(value);
    } else {
        flags.set(key, [value]);
    }
}

function flag(args: ParsedArgs, key: string): string | undefined {
    return args.flags.get(key)?.[0];
}

function allFlags(args: ParsedArgs, key: string): string[] | undefined {
    return args.flags.get(key);
}

function has(args: ParsedArgs, key: string): boolean {
    return args.flags.has(key);
}

/** A numeric flag; absent or unparsable means "use the caller's default". */
function numberFlag(args: ParsedArgs, key: string): number | undefined {
    const raw = flag(args, key);
    if (raw === undefined) {
        return undefined;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
}

const USAGE = `
cfiwv — CFIWV layered code map for C/C++ (headless)

Usage:
  cfiwv help | -h
                show this help (cfiwv map --help / cfiwv view --help ... list their own)
  cfiwv --version | -v
                show version
  cfiwv index   [--root DIR] [--include GLOB]... [--exclude GLOB]... [--max-files N]
                [--max-file-bytes N] [--include-third-party] [--refresh] [--cold] [--no-gitignore] [--json]
  cfiwv map     --layer W|I|F|C [--focus SYM] [--radius N] [--root DIR]
                [--format dot|svg|mermaid|json] [--out FILE] [--refresh] [--json]
                (层级由 --layer 选；map 没有 --level)
  cfiwv map check [--root DIR] [--code DIR] [--strict] [--profile <name>]
                  [--verify-lines] [--no-size] [--tier <small|medium|large>]
                  [--baseline <file>] [--stamp] [--json]
                validate groups.yaml (schema/ownership/edges/L0-L2 models/scenes);
                --stamp records the current git HEAD in verified_at once the check passes;
                --json emits {schema:"cfiwv-check/1", ok, issues[]} (exit code unchanged)
  cfiwv map drift [--root DIR] [--code DIR] [--json]
                is the diagram still in sync with the code? per-repo baseline vs HEAD,
                the referenced files that changed, and a ready-to-run incremental diff
  cfiwv map export --format drawio [--out FILE] [--name NAME]
  cfiwv map export --format tsv [--root DIR] [--path PREFIX] [--out FILE] [--no-groups]
                TSV view of every symbol (id/file/line/kind/label/note/group) for batch authoring
  cfiwv map export --format json [--root DIR] [--out FILE]
                the whole authored model (schema/bands/groups/nodes/symbols/edges/
                requirements/decisions/views/selection) as JSON; read-only export for a
                third-party renderer or an agent without graphviz
  cfiwv map import --tsv <file> [--root DIR] [--write] [--fragment <path>] [--create-groups]
                [--group-title T] [--allow-mechanical] [--csv | --delimiter ,] [--json]
                write a filled TSV back into groups.yaml / a fragment (dry run unless --write)
  cfiwv map     doctor [--root DIR] [--json]
                cross-file id check (groups.yaml vs layout/view/scenes)
  cfiwv map     facts [--root DIR] [--json] [--out FILE] [--check FILE]
                canonical fact sheet (counts / bands / module pairs / cross vs internal edges);
                --check validates the marked block in a report against the current map
  cfiwv map     overview [--root DIR] [--format mermaid|json] [--out FILE]
                zero-dependency architecture overview: bands -> L2 modules -> L1 components + module edges
  cfiwv map     schema [--root DIR] [--json]
                .cfiwv/*.yaml against the JSON Schemas (same files the editor loads)
  cfiwv map     alias [--root DIR] [--json]
                .cfiwv/aliases.yaml: $name -> symbol id, plus unknown/unused alias checks
  cfiwv map     alias suggest [--root DIR] [--write] [--min-uses N] [--json]
                propose a name for every id the map quotes >= N times (default 2)
  cfiwv map     alias apply [--root DIR] [--write] [--json]
                rewrite the authored files with the reverse table (id -> $name);
                text level, idempotent, dry run unless --write (local/*.json excluded)
  cfiwv map     scaffold [--root DIR] [--write] [--json] [--kinds function,method]
                [--path PREFIX]... [--max-nodes N] [--edges] [--max-edges N]
                [--fragment maps/<x>.yaml]
                draft the mechanical half of groups.yaml from the IR (dry run unless --write);
                --fragment drafts into that .cfiwv/maps/<x>.yaml instead (must already exist)
  cfiwv map     rename OLD_ID NEW_ID [--write] [--json]
                rename a group id everywhere (dry run unless --write)
  cfiwv map     relocate OLD_ID NEW_ID [--prefix] [--write] [--json]
                relocate a symbol id (or a path prefix, OLD must end with /) everywhere
                (dry run unless --write; .bak files are written first)
  cfiwv ir      [--root DIR] [--refresh] [--out FILE]
                dump the collected IR (cfiwv-map/1) as JSON — for map_check/CI
  cfiwv modules suggest [--root DIR]
  cfiwv check   [--root DIR] [--strict]
  cfiwv doctor  [--root DIR]                      # 开工预检：环境/渲染器/git/图与 HEAD/本地状态
  cfiwv root    [--root DIR] [--json]             # 显示当前图根、mapHash、选择状态和画布统计
  cfiwv explain --anchor SYM [--direction callees|callers|both] [--depth N] [--max-steps N]
                [--static auto|FILE] [--evidence priority|all] [--max-fanout N] [--json]
  cfiwv explain --search TEXT [--json]
  cfiwv explain --verify FILE [--json]
  cfiwv static  [--root DIR] [--out FILE]
  cfiwv scene list   [--root DIR] [--json]
  cfiwv scene verify [--root DIR] [--strict] [--json] [--level N]   (--level: cfiwv-scenes/1 only)
  cfiwv scene suggest [--root DIR] [--max N] [--json]
                rank the L0 symbols of groups.yaml as scene beats (entry / hub / failure boundary)
  cfiwv codemap check    [--root DIR] [--json]
                validate .cfiwv/code-map.yaml against the drawn modules
  cfiwv codemap scaffold [--root DIR] [--write] [--lang cpp|ts|js|py] [--json]
                create the directories/stub files the code map asks for (dry run)
  cfiwv architecture check|list [--root DIR] [--json]
  cfiwv architecture expand --delta FILE [--root DIR] [--write] [--json]
  cfiwv ai session start|show|update|pause|complete [--root DIR] [--write] [--json]
  cfiwv arch doc      [--root DIR] [--out docs/arch] [--check] [--json]
                generate docs/arch from groups.yaml + code-map.yaml
  cfiwv arch scaffold  same as codemap scaffold
  cfiwv view list     [--root DIR] [--json]
  cfiwv view check    [--root DIR] [--json]        validate .cfiwv/views.yaml
  cfiwv view render   --scene ID --step N [--view swimlane|sequence|callflow] [--format mermaid|json]
  cfiwv view from-frame --scene ID --step N [--view KIND] [--id ID] [--write]
  cfiwv view migrate  [--scene ID [--step N] | --all] [--write]
                      [--format mermaid|json] [--out FILE] [--root DIR]
                one scene step as a standalone diagram (the map stays the source of truth)
  cfiwv skill list   [--json]
  cfiwv skill path                     print this checkout's root (the <checkout> in the skills)
  cfiwv skill install --dest DIR [--force] [--json]
  cfiwv skill check   --dest DIR [--json]
                --dest is REQUIRED (no implicit ~/.dsh/skills guess). Pick the directory your
                agent runtime actually reads, e.g.:
                --dest ~/.dsh/skills · --dest <repo>/.dsh/skills · --dest ~/.agents/skills
  cfiwv context --selected            [--root DIR]
  cfiwv context node <sym>            [--root DIR]
  cfiwv context edge <edgeId>         [--root DIR]
                read-only JSON context for the canvas selection or an explicit
                node/edge; the agent runs it through its shell tool
  cfiwv document index --file FILE    [--root DIR] [--write] [--max-pages N] [--json]
                extract a PDF outline, page blocks and candidate references; --write caches under .cfiwv/local/documents
  cfiwv document outline --index FILE [--root DIR]
                print the document tree without dumping the full text
  cfiwv document refs --index FILE [--node ID] [--root DIR]
                print extracted and candidate reference edges
  cfiwv document preview --index FILE --out FILE [--root DIR]
                write a local HTML outline with links to PDF pages
  cfiwv document context --index FILE [--node ID | --query TEXT] [--max-chars N] [--json]
                return one node, nearby references and source locators for an AI question

Install the CLI: bash scripts/install-cli.sh [--dest DIR] [--ext DIR] [--node PATH]
                writes a cfiwv wrapper (default /usr/local/bin, else ~/.local/bin) around
                out/cli/cfiwv.js + a node binary and prints its version.

Layers:  W = modules · I = module-to-module flow · F = functions in modules (±radius)
         C = one focus symbol plus 1 hop (detail view)

Files:   .cfiwv/modules.yaml (hand written) · .cfiwv/graph.json (generated cache)
         .cfiwv/exports/ (dot/svg/mermaid output)
`;

const DOCUMENT_USAGE = [
    'cfiwv document — PDF 结构索引（只写 .cfiwv/local/documents，不改 groups.yaml）',
    '',
    '用法:',
    '  cfiwv document index --file FILE [--root DIR] [--write] [--max-pages N] [--json]',
    '  cfiwv document outline --index FILE [--root DIR]',
    '  cfiwv document refs --index FILE [--node ID] [--root DIR]',
    '  cfiwv document preview --index FILE --out FILE [--root DIR]',
    '  cfiwv document context --index FILE [--node ID | --query TEXT] [--max-chars N] [--json]',
    '',
    '首版读取 PDF 文本层，保留 page/block 定位；引用关系是 candidate，必须人工确认。',
].join('\n');

// ---------------------------------------------------------------------------
// environment
// ---------------------------------------------------------------------------

/** The folder holding out/parsers/*.wasm. cli/cfiwv.ts -> <ext>, out/cli/cfiwv.js -> <ext>. */
function extensionRoot(): string {
    return path.resolve(__dirname, '..', '..');
}

const MAP_USAGE = [
    'cfiwv map — 画布的数据投影（只读；不改 groups.yaml）',
    '',
    '用法:',
    '  cfiwv map --layer W|I|F|C [--focus SYM] [--radius N] [--root DIR]',
    '            [--format dot|svg|mermaid|json] [--out FILE] [--refresh] [--json]',
    '  cfiwv map doctor [--root DIR] [--json]      # 跨文件 id 一致性（groups/layout/view/scenes）',
    '  cfiwv map refs --ref ID [--root DIR] [--json]    # 直接映射、反向引用与间接使用',
    '  cfiwv map anchor --file FILE (--key KEY | --pointer /PATH | --text TEXT [--similar]) [--root DIR] [--json]',
    '                     # 在文档/JSON/文本中定位可复用的证据行（只读）',
    '  cfiwv map facts [--root DIR] [--json] [--out FILE] [--check FILE]',
    '                     # 自动生成事实块（计数/分带/模块对/跨模块与模块内边）；--check 对比报告里的 facts 区块',
    '  cfiwv map overview [--root DIR] [--format mermaid|json] [--out FILE]',
    '                     # 零依赖架构总览：band → L2 模块（列 L1）→ 模块间 L0 边计数；mermaid 直接可贴文档',
    '  cfiwv map schema [--root DIR] [--json]      # .cfiwv/*.yaml 对照 JSON Schema',
    '  cfiwv map alias  [--root DIR] [--json]      # .cfiwv/aliases.yaml：$名字 → 符号 id',
    '  cfiwv map alias suggest [--root DIR] [--write] [--min-uses N] [--json]',
    '                     # 给被引用 ≥N 次（默认 2）的 id 起名字；默认 dry run',
    '  cfiwv map alias apply [--root DIR] [--write] [--json]',
    '                     # 把文件里的完整 id 改回 $名字（文本级、可重复执行、默认 dry run；',
    '                     #   不动 local/layout.json 与 local/view.json：那条路径不展开别名）',
    '  cfiwv map scaffold [--root DIR] [--write] [--json] [--kinds function,method]',
    '                     [--path PREFIX]... [--max-nodes N] [--edges] [--max-edges N]',
    '                     [--fragment maps/<x>.yaml]   # 写进那个 fragment（必须已存在）',
    '  cfiwv map rename OLD_ID NEW_ID [--write] [--root DIR] [--json]',
    '  cfiwv map relocate OLD NEW [--prefix] [--write] [--root DIR] [--json]',
    '                     # 符号 id / 路径前缀整体迁移（默认 dry run；写之前先留 .bak）',
    '  cfiwv map levels [--write] [--root DIR] [--json]   # 层级由树推导；--write 写回 level:',
    '  cfiwv map export --format drawio [--out FILE] [--name NAME]',
    '  cfiwv map export --format tsv [--root DIR] [--path PREFIX] [--out FILE] [--no-groups]',
    '  cfiwv map export --format json [--root DIR] [--out FILE]',
    `                     # 完整作者模型 ${MAP_EXPORT_SCHEMA}（含 requirements/decisions/views 摘要），只读；`,
    '                     #   没有 graphviz 也能拿去给第三方渲染器 / agent 当输入',
    '  cfiwv map import --tsv <file> [--root DIR] [--write] [--fragment <path>]',
    '                  [--create-groups] [--group-title T] [--allow-mechanical]',
    '                  [--csv | --delimiter ,] [--json]',
    '                     # 把填好的 TSV 写回 groups.yaml / fragment（默认 dry run）',
    '  cfiwv map check [--root DIR] [--code DIR] [--strict] [--profile <name>]',
    '                  [--verify-lines] [--no-size] [--tier <small|medium|large>]',
    '                  [--baseline <file>] [--stamp] [--json]',
    '                     # 校验 groups.yaml（schema / 归属 / 边 / L0-L2 模型 / 场景）',
    '                     # --stamp：检查通过后把当前 git HEAD 写进 verified_at',
    '                     # --verify-lines 需要 --code，检查证据态 L0 定位与符号短名。--json 在 counts.l0 中汇总缺口',
    '  cfiwv map evidence [--root DIR] [--write] [--json]',
    '                     # 从 IR 给还没有 evidence 的 confirmed 边回填 file:line（默认 dry run）',
    '  cfiwv map drift [--root DIR] [--code DIR] [--json]',
    '                     # 图是否还跟得上代码：每个 git 仓的基线 vs HEAD、变更的引用文件、',
    '                     #   现成的增量 diff 命令；有 stale 时 exit 1（否则 0）',
    '  cfiwv map size-probe --root DIR [--json]',
    '                     # 目标仓源文件数/顶层目录 → 规模档 + L2/L1/L0/边 建议区间（护栏不是配额）',
    '  cfiwv map diff <old.yaml> <new.yaml> [--json]',
    '                     # 两份 groups.yaml 的结构 diff（只报告，不判对错；回改前后留档用）',
    '  cfiwv map model-dump [--root DIR] [--level N] [--group ID] [--compact] [--out FILE]',
    '                     # 默认导出完整画布模型，--group 指定上一层父组，--compact 只输出节点、边和统计',
    '  cfiwv map bands-suggest [--bands N] [--assembly-root ID]... [--no-assembly-root]',
    '                  [--write-suggestion FILE] [--json]',
    '                     # 从 L2 依赖 DAG 建议分层带（只出草稿，不改图；id/title 是占位）',
    '  cfiwv map vocab-probe [--root DIR] [--max N] [--max-files N] [--max-scan N]',
    '                  [--max-scan-bytes N] [--time-budget MS] [--json]',
    `                     # 目标仓自己的词汇（目录/构建目标/文档标题/注册符号）→ 起名候选池；每段默认 ${VOCAB_PROBE_DEFAULTS.max} 条、总预算 ${VOCAB_PROBE_DEFAULTS.timeBudgetMs}ms`,
    '',
    '层级只由 --layer 决定；map 没有 --level（写了会报用法错误）:',
    '  W = 最上层模块（通常 L2）    I = 低一层（有 L1 时是构件，否则退回模块）',
    '  F = 焦点符号周围的函数       C = 一个焦点符号 ±1 跳',
    '',
    'W / I 只读 groups.yaml，任意语言可用；F / C 要先 cfiwv index（静态事实表仅 C/C++）并给 --focus。',
    '',
    'scaffold 只补机械的一半（节点 id + symbols 的 line，file/kind/className 由 id 派生；--edges 再加调用边草稿）：',
    '只增不删、不覆盖已有值、不碰 fragment 拥有的 id；label/note/groups/bands 留给人写。',
    '--fragment maps/<x>.yaml：模块 agent 只写自己的 fragment（include 模式的 S3）；',
    '该文件必须已存在且 schema: cfiwv-fragment/1，别的文件声明的 id 不会被复制进来。',
    '',
    'levels：组的层级由树推导（符号=0，组=最深的子 +1），不要手写 level:。',
    '只对空组（树量不出来）才需要自己写。--write 把推导值写回 groups.yaml 与各 fragment。',
    '',
    'CRUD（写操作默认 dry run，加 --write 才写；YAML 注释在写回时不保留）:',
    '  cfiwv map doc [--format yaml|json]',
    '  cfiwv map summary get|set [<text>] [--write] [--json]',
    '  cfiwv map profile get|set [<name>] [--write] [--json]',
    '  cfiwv map symbol list|get|add|set|rm [<sym>] [--kind K] [--label L] [--note N] [--file F] [--line N] [--write] [--fragment maps/<x>.yaml] [--json]',
    '  cfiwv map node list|add|rm [<id>] [--group <id>] [--label L] [--note N] [--file F] [--line N] [--kind K] [--write] [--fragment maps/<x>.yaml] [--json]',
    '                add 只要求唯一 id；其他字段都是可选属性',
    '  cfiwv map group list|get|add|set|rm [<id>] [--title T] [--level N] [--desc D] [--layer L] [--role ROLE] [--write] [--fragment maps/<x>.yaml] [--json]',
    '      [--contract C] [--interfaces I] [--nonGoals N]   # 设计态字段（L1 写 contract，L2 写 interfaces/nonGoals）',
    '      [--status design|impl|verified]                  # 这个模块/构件落地到哪一步（不写 = 未标注）',
    '  cfiwv map group list-members|add-member|rm-member <id> [<ref>] [--write] [--fragment maps/<x>.yaml] [--json]',
    '  cfiwv map edge list|get|add|set|rm [<from>] [<to>] [--kind K] [--label L] [--flow FLOW] [--evidence file:line] [--from-handle H] [--to-handle H] [--write] [--fragment maps/<x>.yaml] [--json]',
    '  cfiwv map band list|get|add|set|rm [<id>] [--title T] [--order N] [--write] [--json]',
    '      # --fragment 不影响 band：band 只能声明在主文件 groups.yaml 中',
    '  cfiwv map alias list|get|add|set|rm [<name>] [<target>] [--write] [--fragment maps/<x>.yaml] [--json]',
    '      # --fragment maps/<x>.yaml：写操作落进该 fragment（include 模式下由模块 agent 维护自己那份）；读始终是合并后的文档',
    '  cfiwv map alias suggest [--min-uses N] [--write] [--json]   # 给引用 ≥N 次（默认 2）的 id 起名字',
    '  cfiwv map alias apply [--write] [--json]                    # 完整 id → $名字（可重复执行）',
    '  cfiwv map include list|add|rm [<path>] [--write] [--json]',
    '',
].join('\n');

const VIEW_USAGE = [
    'cfiwv view — .cfiwv/views.yaml（图 = 同一层节点的子集）与场景步骤的投影',
    '',
    '用法:',
    '  cfiwv view list     [--root DIR] [--json]                # 场景 / 帧 / 步数',
    '  cfiwv view check    [--root DIR] [--json]                # 校验 views.yaml（0 error 才交付）',
    '  cfiwv view render   --scene ID --step N [--view swimlane|sequence|callflow]',
    '                      [--format mermaid|json] [--out FILE] [--root DIR]',
    '  cfiwv view from-frame --scene ID --step N [--view swimlane|sequence|callflow|framework]',
    '                        [--id ID] [--write] [--root DIR]   # 默认 dry run，加 --write 才写',
    '  cfiwv view migrate  [--scene ID [--step N] | --all] [--write] [--root DIR]',
    '',
    'render 要的是 --scene + --step（一步的投影）；--view 是画法名，不是 views.yaml 里的图 id。',
    '图 id 的校验用 view check；画法名只有 swimlane / sequence / callflow（framework 仅 L2 图）。',
    '',
].join('\n');

const SCENE_USAGE = [
    'cfiwv scene — .cfiwv/scenes.yaml 的校验与列表',
    '',
    '用法:',
    '  cfiwv scene list    [--root DIR] [--json]',
    '  cfiwv scene verify  [--root DIR] [--strict] [--json] [--level N]',
    '  cfiwv scene suggest [--root DIR] [--max N] [--json]',
    '',
    '  cfiwv-scenes/2（frames + steps）按文件自己的 level 逐层校验；--level N 只对旧',
    '  cfiwv-scenes/1（beats）生效，v2 下会被忽略（会打一行 stderr 提示）。',
    '  --strict 把 warning 也当失败。',
    '',
    '  suggest 只读 .cfiwv/groups.yaml：按「跨模块入口 / hub / note 含失败边界 / 跨带」',
    `  给 L0 符号打分排序，告诉你哪些符号值得当节拍（默认 --max ${DEFAULT_SCENE_SUGGEST_MAX}）。`,
    '',
].join('\n');

function projectRoot(args: ParsedArgs): string {
    const explicit = flag(args, 'root');
    const resolution = resolveCfiwvRoot({ explicit, activePath: process.cwd(), workspaceFolders: [process.cwd()] });
    if (!explicit && resolution.kind === 'ambiguous') {
        fail(
            `发现多个 CFIWV 项目，请用 --root 明确选择：\n${resolution.candidates
                .map((candidate) => `  ${candidate.root}`)
                .join('\n')}`,
        );
    }
    if (explicit && resolution.kind !== 'explicit') {
        // Keep an explicitly selected existing directory usable for commands that
        // report a missing map themselves, such as `map drift`. Root discovery is
        // still strict when no --root was supplied, so this does not reintroduce
        // writes into an arbitrary workspace.
        const requested = path.resolve(explicit);
        try {
            if (fs.statSync(requested).isDirectory()) return requested;
        } catch {
            // Fall through to the consistent missing-root diagnostic below.
        }
        fail(`root 不存在或不是目录：${requested}`);
    }
    // A project without a map is still a valid input to index/design commands. Keep the
    // historical cwd fallback when discovery found no map.
    const root = path.resolve(
        resolution.kind === 'explicit' || resolution.kind === 'nearest' || resolution.kind === 'single'
            ? resolution.root
            : process.cwd(),
    );
    if (!fs.existsSync(root)) {
        fail(`root does not exist: ${root}`);
    }
    return root;
}

/** Show the exact root and projection the agent or panel should be using. */
function cmdRoot(root: string, args: ParsedArgs): number {
    const mapFile = groupsPath(root);
    const exists = fs.existsSync(mapFile);
    let mapHash: string | undefined;
    let canvas: { nodes: number; edges: number; groups: number; ungrouped: number } | undefined;
    let parseError: string | undefined;
    if (exists) {
        try {
            mapHash = computeMapHash(root);
            const loaded = loadMapDoc(root);
            parseError = loaded.doc.parseError;
            if (!parseError && loaded.errors.length === 0) {
                const model = buildCanvasModel({
                    groups: loaded.doc.groups,
                    nodes: loaded.doc.nodes,
                    edges: loaded.doc.edges,
                    symbols: loaded.doc.symbols,
                    layout: {},
                    level: 0,
                    bands: loaded.doc.bands,
                });
                canvas = model.stats;
            }
        } catch (error) {
            parseError = error instanceof Error ? error.message : String(error);
        }
    }
    const selection = readSelectionForRoot(root);
    const result = {
        root,
        groupsFile: mapFile,
        exists,
        mapHash: mapHash ?? null,
        canvas: canvas ?? null,
        selection: selection ? { source: selection.source, root: selection.record.root, mapHash: selection.record.mapHash ?? null } : null,
        staleSelection: Boolean(selection?.record.mapHash && mapHash && selection.record.mapHash !== mapHash),
        ...(parseError ? { parseError } : {}),
    };
    if (has(args, 'json')) {
        log(JSON.stringify(result, null, 2));
    } else {
        log(`cfiwv root — ${root}`);
        log(`  groups     ${mapFile} ${exists ? '（存在）' : '（不存在）'}`);
        log(`  mapHash    ${mapHash ?? '—'}`);
        log(`  canvas L0  ${canvas ? `${canvas.nodes} nodes · ${canvas.edges} edges · ${canvas.groups} groups` : '—'}`);
        log(`  selection  ${selection ? `${selection.source} · ${selection.record.mapHash ?? '无 mapHash'}${result.staleSelection ? ' · 已过期' : ''}` : '无'}`);
        if (parseError) log(`  parse      ${parseError}`);
    }
    return exists && !parseError ? 0 : 1;
}

class CliExit extends Error {
    constructor(readonly code: number) {
        super('cli-exit');
    }
}

function fail(message: string, code = 2): never {
    process.stderr.write(`cfiwv: ${message}\n`);
    // Throwing (instead of process.exit) lets the promise chain settle and lets Node
    // drain buffered stdout before exiting, so `cfiwv map doc | head` never gets a
    // 64 KiB-truncated pipe.
    throw new CliExit(code);
}

function log(line = ''): void {
    process.stdout.write(`${line}\n`);
}

/**
 * Commands that present the map must refuse a broken include composition: a partially
 * merged map silently drops fragments, which is exactly the false green the checker was
 * built to prevent. (`map doctor` reports the errors itself instead of refusing.)
 */
function refuseBrokenIncludes(root: string, command: string): void {
    const loaded = loadMapDoc(root);
    const problems: string[] = [];
    if (loaded.doc.parseError) {
        problems.push(`groups.yaml 解析失败：${loaded.doc.parseError}`);
    }
    for (const issue of loaded.errors) {
        problems.push(`${issue.code}: ${issue.detail}`);
    }
    if (problems.length === 0) {
        return;
    }
    for (const line of problems) {
        process.stderr.write(`cfiwv: ${command}: ${line}\n`);
    }
    process.stderr.write(`cfiwv: ${command}: include 组合有 ${problems.length} 个错误；先修 maps/*.yaml（或跑 cfiwv map doctor）\n`);
    throw new CliExit(1);
}

/** Broken include errors shaped as report issues (view check keeps its own exit code). */
function includeIssues(root: string, command: string): Array<{ code: string; severity: 'error'; detail: string }> {
    const loaded = loadMapDoc(root);
    const issues: Array<{ code: string; severity: 'error'; detail: string }> = [];
    if (loaded.doc.parseError) {
        issues.push({ code: 'GROUPS-PARSE-ERROR', severity: 'error', detail: `groups.yaml 解析失败：${loaded.doc.parseError}` });
    }
    for (const issue of loaded.errors) {
        issues.push({ code: issue.code, severity: 'error', detail: `[${command}] ${issue.detail}` });
    }
    return issues;
}

// ---------------------------------------------------------------------------
// facts: index / cache
// ---------------------------------------------------------------------------

interface FactsResult {
    ir: IrDoc;
    elapsedMs: number;
    fromCache: boolean;
    modules: ReturnType<typeof loadModulesDoc>;
    build?: FactBuildStats;
    ignored?: number;
}

function collectOptions(args: ParsedArgs, cfg: CfiwvConfig): CollectOptions {
    const collect: CollectOptions = {};
    const include = allFlags(args, 'include') ?? cfg.include ?? [includeGlobsFor(cppStatic.meta)];
    const exclude = allFlags(args, 'exclude') ?? cfg.exclude;
    if (include !== undefined) collect.include = include;
    if (exclude !== undefined) collect.exclude = exclude;
    const maxFiles = Number(flag(args, 'max-files') ?? cfg.maxFiles ?? 0) || undefined;
    if (maxFiles !== undefined) collect.maxFiles = maxFiles;
    const byteLimit = flag(args, 'max-file-bytes');
    const maxFileBytes = byteLimit === undefined ? cfg.maxFileBytes : Number(byteLimit);
    if (maxFileBytes !== undefined && (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1)) {
        throw new Error('--max-file-bytes 必须是正整数');
    }
    if (maxFileBytes !== undefined) collect.maxFileBytes = maxFileBytes;
    const respect = has(args, 'no-gitignore') ? false : has(args, 'gitignore') ? true : cfg.respectGitignore;
    if (respect !== undefined) collect.respectGitignore = respect;
    return collect;
}

function parserPaths(): { asAbsolutePath: (relative: string) => string } {
    return { asAbsolutePath: (relative) => path.join(extensionRoot(), relative) };
}

async function loadFacts(root: string, args: ParsedArgs, refresh: boolean): Promise<FactsResult> {
    const cfg = readConfig(root);
    const paths = workspacePaths(root);
    const modules = loadModulesDoc(root);
    const started = Date.now();
    const collect = collectOptions(args, cfg);

    // The pre-scan only needs the file set (stamps + gitignore count): reading every file's
    // text here would double the I/O of a build, since buildFacts reads them again.
    const scan = await scanPaths(root, collect);
    const stamps = computeStamps(root, scan.paths);
    // A different size cap changes which matched files can contribute facts.
    const fingerprint = `${stampsFingerprint(stamps)}:${collect.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES}`;
    const cache = refresh ? undefined : loadGraphCache(paths);
    if (cache && graphCacheIsFresh(cache, fingerprint)) {
        return {
            ir: cache.ir,
            elapsedMs: Date.now() - started,
            fromCache: true,
            modules,
            build: cache.build,
            ignored: scan.ignored,
        };
    }

    // Incremental inputs: git knows which files moved since the cached commit,
    // the size+mtime stamps catch everything git cannot see.
    const parsed = loadParsedCache(paths, cppStatic.isParsed);
    const status = gitStatus(root);
    const gitDirty = status?.dirty ?? [];
    const dirty = [...gitDirty];
    if (status?.head && cache?.git?.head && status.head !== cache.git.head) {
        dirty.push(...(gitChangedSince(root, cache.git.head, status.head) ?? []));
    }

    const facts = await buildFacts({
        root,
        support: cppStatic,
        subject: path.basename(root),
        modules,
        includeThirdParty: has(args, 'include-third-party') || cfg.includeThirdParty === true,
        collect,
        paths: parserPaths(),
        incremental: has(args, 'cold')
            ? undefined
            : {
                  previousStamps: cache?.files,
                  parsedCache: parsed && parsed.size > 0 ? parsed : undefined,
                  dirty,
                  git: status ? { head: status.head, dirty: gitDirty } : undefined,
              },
    });
    saveGraphCache(paths, facts.ir, fingerprint, { files: facts.stamps, git: facts.git, build: facts.build });
    try {
        saveParsedCache(paths, facts.parsedCache);
    } catch {
        // The parse cache is derived data: a read-only workspace must not fail the build.
    }
    return {
        ir: facts.ir,
        elapsedMs: Date.now() - started || facts.elapsedMs,
        fromCache: false,
        modules,
        build: facts.build,
        ignored: facts.build.ignored,
    };
}

function summarize(ir: IrDoc, elapsedMs: number, fromCache: boolean, build?: FactBuildStats, ignored?: number): void {
    const stats = ir.stats;
    log(`files      ${stats.files}${ignored ? `  (gitignored ${ignored} skipped)` : ''}`);
    log(`nodes      ${stats.nodes}`);
    log(`edges      ${stats.edges}  (call ${stats.calls})`);
    log(`needs-rev  ${stats.uncertain}${stats.calls ? `  (${Math.round((stats.uncertain / Math.max(1, stats.calls)) * 100)}% of calls)` : ''}`);
    log(`parse errs ${stats.errors}`);
    const dropped = (stats as { dropped?: { generic: number; external: number; thirdParty: number } }).dropped;
    if (dropped) {
        log(`dropped    generic ${dropped.generic} · external ${dropped.external} · third-party ${dropped.thirdParty}`);
    }
    log(`unknowns   ${ir.unknowns.length}`);
    if (build) {
        log(`build      parsed ${build.parsed} · reused ${build.reused}`);
        log(`timing     scan ${build.scanMs}ms · parse ${build.parseMs}ms · graph ${build.graphMs}ms · ir ${build.irMs}ms`);
    }
    log(`elapsed    ${elapsedMs} ms${fromCache ? '  (from .cfiwv/graph.json)' : ''}`);
    for (const warning of build?.warnings ?? []) {
        log(`${warning.severity.padEnd(11)}${warning.code}: ${warning.detail}`);
    }
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

async function cmdIndex(root: string, args: ParsedArgs): Promise<number> {
    const result = await loadFacts(root, args, has(args, 'refresh'));
    const paths = workspacePaths(root);
    if (has(args, 'json')) {
        log(JSON.stringify({ root, cache: paths.graphFile, stats: result.ir.stats, fromCache: result.fromCache, build: result.build }, null, 2));
        return 0;
    }
    log(`root       ${root}`);
    log(`git        ${describeGit(root)}`);
    summarize(result.ir, result.elapsedMs, result.fromCache, result.build, result.ignored);
    if (!result.modules) {
        log('');
        log('note: no .cfiwv/modules.yaml yet — the W layer will be refused until modules are labelled.');
        log('      run `cfiwv modules suggest` to get a draft, then edit titles/responsibilities.');
    }
    return 0;
}

async function cmdIR(root: string, args: ParsedArgs): Promise<number> {
    const result = await loadFacts(root, args, has(args, 'refresh'));
    const text = JSON.stringify(result.ir, null, 2);
    const out = flag(args, 'out');
    if (!out) {
        log(text);
        return 0;
    }
    const outFile = path.resolve(root, out);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, text, 'utf8');
    log(`wrote ${outFile}  (${result.ir.nodes.length} nodes, ${result.ir.edges.length} edges)`);
    return 0;
}

function budgets(cfg: CfiwvConfig): ProjectBudgets {
    return {
        maxModules: cfg.budgets?.maxModules ?? DEFAULT_BUDGETS.maxModules,
        maxEdges: cfg.budgets?.maxEdges ?? DEFAULT_BUDGETS.maxEdges,
        maxNodes: cfg.budgets?.maxNodes ?? DEFAULT_BUDGETS.maxNodes,
    };
}

function cmdMapFacts(root: string, args: ParsedArgs): number {
    const outcome = buildMapFacts(root);
    if (!outcome.ok) {
        fail(`map facts: ${outcome.reason}`);
        return 1;
    }
    const facts = outcome.facts;
    const checkFile = flag(args, 'check');
    if (checkFile) {
        const target = path.resolve(root, checkFile);
        const checked = checkMapFactsFile(target, facts);
        if (!checked.ok) {
            fail(`map facts: ${checked.reason}`);
            return 1;
        }
        log(`ok: map facts in ${checkFile} match (${facts.nodes} nodes · ${facts.edges} edges · ${facts.crossPairs.length} cross pairs)`);
        return 0;
    }
    if (has(args, 'json')) {
        log(JSON.stringify(facts, null, 2));
        return 0;
    }
    const out = flag(args, 'out');
    if (out) {
        writeMapFactsFile(path.resolve(root, out), facts);
        log(`wrote ${out} (${facts.nodes} nodes · ${facts.edges} edges · ${facts.crossPairs.length} cross pairs)`);
    } else {
        log(renderMapFactsMarkdown(facts));
    }
    return 0;
}

function cmdMapOverview(root: string, args: ParsedArgs): number {
    const outcome = buildMapOverview(root);
    if (!outcome.ok) {
        fail(`map overview: ${outcome.reason}`);
        return 1;
    }
    const format = (flag(args, 'format') ?? 'mermaid').toLowerCase();
    if (format !== 'mermaid' && format !== 'json') {
        fail(`--format must be mermaid or json (got ${format})`);
        return 2;
    }
    const text = format === 'json'
        ? JSON.stringify(outcome.overview, null, 2)
        : renderMapOverviewMermaid(outcome.overview);
    const out = flag(args, 'out');
    if (out) {
        const target = path.resolve(root, out);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text.endsWith('\n') ? text : text + '\n', 'utf8');
        const o = outcome.overview;
        log(`wrote ${out} (${o.l2} modules / ${o.bands.length} bands / ${o.edges.length} module pairs)`);
    } else {
        log(text);
    }
    return 0;
}

function cmdMapDoctor(root: string, args: ParsedArgs): number {
    const report = doctorMap(root);
    const doc = loadMapDoc(root).doc;
    // Design-mode rules are about authored content (duties, contracts, rationale), not
    // about cross-file references, so they are appended here instead of inside doctorMap.
    const design = isDesignMode(doc) ? designIssues(doc) : [];
    // `status` cross-checks are advisory (warn only): a map written before the field
    // existed must not start failing the doctor.
    const statusIssues = groupStatusIssues(doc);
    const statusCounts = groupStatusCounts(doc);
    const authored = [...design, ...statusIssues];
    if (has(args, 'json')) {
        log(JSON.stringify({
            ...report,
            mode: doc.mode ?? 'evidence',
            status: statusCounts,
            issues: [...report.issues, ...authored],
        }, null, 2));
        return [...report.issues, ...authored].some((issue) => issue.severity === 'error') ? 1 : 0;
    }
    log(`cfiwv map doctor — ${report.groups} groups, ${report.edges} edges`
        + `${report.fragments.length > 0 ? `, ${report.fragments.length} fragment(s)` : ''}`);
    log(`  local       ${report.layoutKeys} layout keys · ${report.visibleRefs} visible refs · ${report.sceneRefs} scene refs`
        + `（.cfiwv/local/，gitignored；本机画布状态，不参与图一致性）`);
    for (const fragment of report.fragments) {
        const owner = fragment.owner ? ` · owner ${fragment.owner}` : '';
        log(`  fragment ${fragment.file}  id=${fragment.id}${fragment.layer ? ` · layer ${fragment.layer}` : ''}${owner}`
            + `  (nodes ${fragment.nodes} · groups ${fragment.groups} · edges ${fragment.edges} · views ${fragment.views})`);
    }
    if (isDesignMode(doc)) {
        log(`mode: design（设计态${design.length > 0 ? `，${design.length} 条待完善` : '，字段齐全'}）`);
    }
    log(`status: design ${statusCounts.design} · impl ${statusCounts.impl} · verified ${statusCounts.verified}`
        + ` · 未标注 ${statusCounts.unset}（L1/L2 组）`);
    if (report.issues.length === 0 && authored.length === 0) {
        log('ok: 跨文件引用一致');
        return 0;
    }
    const all = [...report.issues, ...authored];
    for (const issue of all) {
        const fix = 'fix' in issue && issue.fix ? `  (${issue.fix})` : '';
        log(`  ${issue.severity === 'error' ? 'ERR ' : 'WARN'} ${issue.code}: ${issue.detail}${fix}`);
    }
    const errors = all.filter((issue) => issue.severity === 'error').length;
    log(`  ${errors} error(s), ${all.length - errors} warning(s)`);
    return errors > 0 ? 1 : 0;
}

/**
 * Delimiter of the TSV view: TAB by default (notes carry commas and CJK — CSV quoting is a
 * needless failure mode). `--csv` is only an alias for `--delimiter ,`.
 */
function tsvDelimiter(args: ParsedArgs): string | undefined {
    if (has(args, 'csv')) {
        return ',';
    }
    const raw = flag(args, 'delimiter');
    if (raw === undefined) {
        return undefined;
    }
    if (raw === '\\t' || raw === 'tab') {
        return '\t';
    }
    return raw;
}

/**
 * The whole authored model behind `map export --format json`.
 *
 * Delegates to core's {@link buildMapSnapshot} (`cfiwv-map-export/1`): the snapshot is the
 * single definition of what the author model contains — map meta, bands, groups, anchored
 * nodes, annotations, edges, requirements, decisions, a views summary and the current canvas
 * selection — and core owns the "refuse half a map" rules (missing/unparsable/broken
 * includes). Read-only: it never writes groups.yaml.
 */
function authorModelExport(root: string): unknown {
    try {
        return buildMapSnapshot(root);
    } catch (error) {
        fail(`map export --format json: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function cmdMapExport(root: string, args: ParsedArgs): number {
    const format = (flag(args, 'format') ?? 'drawio').toLowerCase();
    if (format !== 'drawio' && format !== 'tsv' && format !== 'json') {
        fail('--format must be drawio, tsv or json here (use `cfiwv map --layer W|I|F|C --format mermaid|json` for the projections)');
    }
    refuseBrokenIncludes(root, 'map export');
    const doc = loadMapDoc(root).doc;
    if (!doc.nodes.length && !doc.groups.length && !(format === 'json' && workbenchModel(doc).concepts.length)) {
        fail('nothing to export: .cfiwv/groups.yaml has no nodes or groups');
    }
    if (format === 'json') {
        const text = `${JSON.stringify(authorModelExport(root), null, 2)}\n`;
        const out = flag(args, 'out');
        if (!out) {
            process.stdout.write(text);
            return 0;
        }
        const outFile = path.resolve(root, out);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, text, 'utf8');
        log(`wrote ${outFile}  (${doc.nodes.length} nodes, ${doc.edges.length} edges, ${doc.groups.length} groups; ${MAP_EXPORT_SCHEMA}，只读导出)`);
        return 0;
    }
    if (format === 'tsv') {
        // A view, never a second source of truth: import writes back into groups.yaml /
        // fragments, and the file written here is not meant to be committed.
        const text = exportTsv(doc, {
            pathPrefix: flag(args, 'path'),
            includeGroups: !has(args, 'no-groups'),
            delimiter: tsvDelimiter(args),
        });
        const out = flag(args, 'out');
        if (!out) {
            process.stdout.write(text);
            return 0;
        }
        const outFile = path.resolve(root, out);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, text, 'utf8');
        const rows = text.trimEnd().split('\n').length - 1;
        log(`wrote ${outFile}  (${rows} symbol row(s); 视图文件，不要提交——import 写回 groups.yaml/fragment)`);
        return 0;
    }
    const model = buildCanvasModel({
        groups: doc.groups,
        nodes: doc.nodes,
        edges: doc.edges,
        symbols: doc.symbols,
        layout: {},
        level: 0,
    });
    const result = drawioFromModel(model, { name: flag(args, 'name') ?? undefined });
    const out = flag(args, 'out');
    if (!out) {
        log(result.xml);
        return 0;
    }
    const outFile = path.resolve(root, out);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, result.xml, 'utf8');
    log(`wrote ${outFile}  (${result.nodes} nodes, ${result.edges} edges, ${result.modules} modules, ${result.blocks} blocks)`);
    return 0;
}

/** One line per changed row of the import table. */
function describeTsvChange(change: TsvImportPlan['changes'][number]): string {
    const parts: string[] = [];
    if (change.attach) {
        parts.push('接入');
    }
    if (change.label) {
        parts.push(`label「${change.label.from || '（空）'}」→「${change.label.to}」`);
    }
    if (change.note) {
        parts.push(`note「${change.note.from || '（空）'}」→「${change.note.to}」`);
    }
    if (change.group) {
        parts.push(`group「${change.group.from || '（无）'}」→「${change.group.to}」`);
    }
    if (change.mechanical) {
        const mechanical = change.mechanical;
        if (mechanical.file) {
            parts.push(`file ${mechanical.file.from || '（空）'} → ${mechanical.file.to}`);
        }
        if (mechanical.line) {
            parts.push(`line ${mechanical.line.from || '（空）'} → ${mechanical.line.to}`);
        }
        if (mechanical.kind) {
            parts.push(`kind ${mechanical.kind.from || '（空）'} → ${mechanical.kind.to}`);
        }
    }
    return parts.length > 0 ? parts.join(' · ') : '（无变化）';
}

function cmdMapImport(root: string, args: ParsedArgs): number {
    const file = flag(args, 'tsv');
    if (!file) {
        fail(
            'usage: cfiwv map import --tsv <file> [--root DIR] [--write] [--fragment <path>] '
            + '[--create-groups] [--group-title T] [--allow-mechanical] [--csv | --delimiter ,] [--json]',
        );
    }
    const source = path.resolve(root, file);
    let text: string;
    try {
        text = fs.readFileSync(source, 'utf8');
    } catch (error) {
        fail(`cannot read ${source}: ${(error as Error).message}`);
    }
    const write = has(args, 'write');
    const plan = planTsvImport(root, text, {
        delimiter: tsvDelimiter(args),
        allowMechanical: has(args, 'allow-mechanical'),
        createGroups: has(args, 'create-groups'),
        groupTitle: flag(args, 'group-title'),
        fragment: flag(args, 'fragment'),
    });
    const result = applyTsvImport(root, plan, write);
    const counts = plan.counts;
    const errors = result.issues.filter((issue) => issue.severity === 'error');

    if (has(args, 'json')) {
        log(
            JSON.stringify(
                {
                    ok: errors.length === 0,
                    write,
                    written: result.written,
                    file: plan.rel,
                    rows: plan.rows,
                    counts,
                    changes: plan.changes,
                    issues: result.issues,
                },
                null,
                2,
            ),
        );
        return errors.length > 0 ? 1 : 0;
    }

    log(`cfiwv map import — ${plan.rows} 行 → ${plan.rel}${plan.fragment ? '（fragment）' : ''}`);
    log(`label ${counts.label} · note ${counts.note} · group ${counts.group} · unchanged ${counts.unchanged} · errors ${counts.errors}`);
    if (counts.mechanical > 0 || counts.attach > 0) {
        log(`mechanical ${counts.mechanical} · attach ${counts.attach}`);
    }
    for (const issue of result.issues) {
        log(`  ${issue.severity === 'error' ? 'ERR ' : 'WARN'} ${issue.code}: ${issue.detail}`);
    }
    for (const change of plan.changes) {
        const line = describeTsvChange(change);
        if (line === '（无变化）') {
            continue;
        }
        log(`  row ${change.row}  ${change.sym}  ${line}`);
    }
    if (errors.length > 0) {
        log('');
        log('refused: 有 error，一条都不写（先修好 TSV 或 groups.yaml）');
        return 1;
    }
    if (!write) {
        log('');
        log(`dry run: 加 --write 才写 ${plan.rel}（TSV 只是视图，写回永远是 groups.yaml/fragment；TSV 文件不要提交）`);
    } else if (result.written) {
        log('');
        log(`wrote ${plan.rel}（${result.ops} 个符号；TSV 不会被回写，也不会成为第二个真相源）`);
    } else {
        log('');
        log('nothing to do — 图里已经是这些值（重复导入同一个文件是 no-op）');
    }
    return 0;
}

function cmdMapRename(root: string, args: ParsedArgs): number {
    const oldId = args.rest[0] ?? '';
    const newId = args.rest[1] ?? '';
    if (!oldId || !newId) {
        fail('usage: cfiwv map rename OLD_ID NEW_ID [--write] [--json]');
    }
    const write = has(args, 'write');
    const report = renameGroupAcrossFiles(root, oldId, newId, write);
    if (has(args, 'json')) {
        log(JSON.stringify(report, null, 2));
        return report.error ? 1 : 0;
    }
    if (report.error) {
        log(`error: ${report.error}`);
        return 1;
    }
    if (report.changes.length === 0) {
        log('nothing to rename');
        return 0;
    }
    for (const change of report.changes) {
        log(`${write ? 'renamed' : 'would rename'} ${change.count} ${change.kind} in ${change.file}`);
    }
    if (!write) {
        log('dry run: pass --write to apply (groups.yaml + local/ + scenes.yaml)');
    } else {
        log(`ok: group:${report.oldId} -> group:${report.newId}`);
    }
    return 0;
}

function cmdMapRelocate(root: string, args: ParsedArgs): number {
    const oldId = args.rest[0] ?? '';
    const newId = args.rest[1] ?? '';
    if (!oldId || !newId) {
        fail('usage: cfiwv map relocate OLD NEW [--prefix] [--write] [--root DIR] [--json]');
    }
    const write = has(args, 'write');
    const report = relocateSymbol(root, oldId, newId, write, { prefix: has(args, 'prefix') });
    if (has(args, 'json')) {
        log(JSON.stringify(report, null, 2));
        return report.error ? 1 : 0;
    }
    if (report.error) {
        log(`error: ${report.error}`);
        return 1;
    }
    if (report.changes.length === 0) {
        log('nothing to relocate');
        return 0;
    }
    for (const change of report.changes) {
        log(`${write ? 'relocated' : 'would relocate'} ${change.count} ${change.kind} in ${change.file}`);
    }
    if (!write) {
        log('dry run: pass --write to apply (groups.yaml + maps/ + local/ + scenes.yaml + views.yaml + aliases.yaml)');
    } else {
        log(`ok: ${report.oldId} -> ${report.newId}${report.prefix ? '（前缀）' : ''}；原文件已备份为 *.bak`);
    }
    return 0;
}

function cmdMapLevels(root: string, args: ParsedArgs): number {
    const write = has(args, 'write');
    const report = writeDerivedLevels(root, write);
    if (has(args, 'json')) {
        log(JSON.stringify(report, null, 2));
        return report.ok ? 0 : 1;
    }
    if (!report.ok) {
        log(`error: ${report.error}`);
        return 1;
    }
    if (report.changes.length === 0 && report.unchanged > 0) {
        log(`ok: 全部 ${report.unchanged} 个组都已是推导值`);
        return 0;
    }
    const mismatches = report.changes.filter((change) => !change.unmeasurable);
    const unmeasurable = report.changes.filter((change) => change.unmeasurable);
    for (const change of mismatches) {
        const declared = change.declared === undefined ? '（未写）' : String(change.declared);
        const where = change.file ? ` in ${change.file}` : '';
        log(`${write ? 'wrote' : 'would write'} ${change.id} level=${change.declared}${where} → ${change.derived}`);
    }
    for (const change of unmeasurable) {
        log(`keep ${change.id} level=${change.declared ?? '（未写）'}（空组，树无法推导）`);
    }
    if (report.unchanged > 0) {
        log(`${report.unchanged} group(s) already in sync`);
    }
    if (!write && mismatches.length > 0) {
        log('dry run: pass --write to apply (groups.yaml + fragments)');
    } else if (write && report.written) {
        log(`ok: wrote ${mismatches.length} level(s)`);
    }
    return 0;
}

function cmdMapSchema(root: string, args: ParsedArgs): number {
    const issues = validateMapFiles(root);
    if (has(args, 'json')) {
        log(JSON.stringify({ ok: issues.length === 0, issues }, null, 2));
        return issues.length > 0 ? 1 : 0;
    }
    if (issues.length === 0) {
        log('ok: .cfiwv/*.yaml 都符合 schema');
        return 0;
    }
    for (const issue of issues) {
        log(`ERR ${issue.code} ${issue.file} ${issue.path}: ${issue.detail}`);
    }
    log(`${issues.length} issue(s)`);
    return 1;
}

// ---------------------------------------------------------------------------
// CRUD helpers
// ---------------------------------------------------------------------------

function formatReport(report: MapEditorReport): void {
    if (report.error) {
        log(`error: ${report.error}`);
        return;
    }
    if (!report.write) {
        log('dry run:');
    }
    if (report.changes.length === 0) {
        log('nothing to change');
        return;
    }
    for (const change of report.changes) {
        log(`  ${change.file}  ${change.kind}  x${change.count}`);
    }
    if (report.write) {
        log('wrote changes');
    }
    for (const warning of report.warnings) {
        log(`  warn: ${warning}`);
    }
}

function readProfileRaw(root: string): string | undefined {
    const file = groupsPath(root);
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
    try {
        const parsed = yaml.load(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return undefined;
        }
        return (parsed as Record<string, unknown>).profile as string | undefined;
    } catch {
        return undefined;
    }
}

// ---------------------------------------------------------------------------
// CRUD command handlers
// ---------------------------------------------------------------------------

function cmdMapDoc(root: string, args: ParsedArgs): number {
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        const doc = editor.getDoc();
        const format = (flag(args, 'format') ?? 'json').toLowerCase();
        if (format === 'yaml') {
            log(yaml.dump(doc, { lineWidth: 200, noRefs: true, sortKeys: false }));
        } else {
            log(JSON.stringify(doc, null, 2));
        }
        return 0;
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapSummary(root: string, args: ParsedArgs): number {
    // No action means `get`: `cfiwv map summary` is the read, `set` is the write.
    const action = args.rest[0] ?? 'get';
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'get') {
            const doc = editor.getDoc();
            const value = doc.summary ?? '';
            if (has(args, 'json')) {
                log(JSON.stringify({ summary: value }, null, 2));
            } else {
                log(value || '(no summary)');
            }
            return 0;
        }
        if (action === 'set') {
            const text = args.rest[1];
            if (text === undefined) {
                fail('usage: cfiwv map summary set <text> [--write]');
            }
            const write = has(args, 'write');
            const report = editor.setSummary(text, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map summary get|set');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapProfile(root: string, args: ParsedArgs): number {
    // No action means `get`, same as `map summary`.
    const action = args.rest[0] ?? 'get';
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'get') {
            const value = readProfileRaw(root) ?? '';
            if (has(args, 'json')) {
                log(JSON.stringify({ profile: value }, null, 2));
            } else {
                log(value || '(no profile)');
            }
            return 0;
        }
        if (action === 'set') {
            const name = args.rest[1];
            if (name === undefined) {
                fail('usage: cfiwv map profile set <name> [--write]');
            }
            const write = has(args, 'write');
            const report = editor.setProfile(name, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map profile get|set');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapSymbol(root: string, args: ParsedArgs): number {
    const action = args.rest[0];
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'list') {
            const filter = flag(args, 'kind') ? { kind: flag(args, 'kind') } : undefined;
            const items = editor.listSymbols(filter);
            if (has(args, 'json')) {
                log(JSON.stringify(items, null, 2));
            } else {
                if (items.length === 0) {
                    log('no symbols');
                } else {
                    for (const item of items) {
                        const parts = [item.sym];
                        if (item.label) parts.push(`label=${item.label}`);
                        if (item.kind) parts.push(`kind=${item.kind}`);
                        if (item.file) parts.push(`${item.file}:${item.line ?? '?'}`);
                        log(`  ${parts.join('  ')}`);
                    }
                }
            }
            return 0;
        }
        if (action === 'get') {
            const sym = args.rest[1];
            if (!sym) fail('usage: cfiwv map symbol get <sym>');
            const item = editor.getSymbol(sym);
            if (!item) {
                log(`symbol ${sym} not found`);
                return 1;
            }
            if (has(args, 'json')) {
                log(JSON.stringify(item, null, 2));
            } else {
                log(`  sym=${item.sym}`);
                if (item.label) log(`  label=${item.label}`);
                if (item.note) log(`  note=${item.note}`);
                if (item.kind) log(`  kind=${item.kind}`);
                if (item.file) log(`  file=${item.file}:${item.line ?? '?'}`);
            }
            return 0;
        }
        if (action === 'add') {
            const sym = args.rest[1];
            if (!sym) fail('usage: cfiwv map symbol add <sym> [--label L] [--note N] [--file F] [--line N] [--kind K] [--write]');
            const write = has(args, 'write');
            const annotation: { label?: string; note?: string; file?: string; line?: number; kind?: string } = {};
            if (flag(args, 'label') !== undefined) annotation.label = flag(args, 'label');
            if (flag(args, 'note') !== undefined) annotation.note = flag(args, 'note');
            if (flag(args, 'file') !== undefined) annotation.file = flag(args, 'file');
            if (flag(args, 'line') !== undefined) annotation.line = Number(flag(args, 'line'));
            if (flag(args, 'kind') !== undefined) annotation.kind = flag(args, 'kind');
            const report = editor.addSymbol(sym, annotation, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'set') {
            const sym = args.rest[1];
            if (!sym) fail('usage: cfiwv map symbol set <sym> [--label L] [--note N] [--file F] [--line N] [--kind K] [--write]');
            const write = has(args, 'write');
            const fields: { label?: string; note?: string; file?: string; line?: number; kind?: string } = {};
            if (flag(args, 'label') !== undefined) fields.label = flag(args, 'label');
            if (flag(args, 'note') !== undefined) fields.note = flag(args, 'note');
            if (flag(args, 'file') !== undefined) fields.file = flag(args, 'file');
            if (flag(args, 'line') !== undefined) fields.line = Number(flag(args, 'line'));
            if (flag(args, 'kind') !== undefined) fields.kind = flag(args, 'kind');
            const report = editor.setSymbol(sym, fields, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'rm') {
            const sym = args.rest[1];
            if (!sym) fail('usage: cfiwv map symbol rm <sym> [--write]');
            const write = has(args, 'write');
            const report = editor.removeSymbol(sym, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map symbol list|get|add|set|rm');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapNode(root: string, args: ParsedArgs): number {
    const action = args.rest[0];
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'list') {
            const items = editor.listNodes();
            if (has(args, 'json')) {
                log(JSON.stringify(items, null, 2));
            } else {
                if (items.length === 0) {
                    log('no nodes');
                } else {
                    for (const item of items) {
                        log(`  ${item}`);
                    }
                }
            }
            return 0;
        }
        if (action === 'add') {
            const sym = args.rest[1];
            if (!sym) fail('usage: cfiwv map node add <sym> [--group <id>] [--label L] [--note N] [--file F] [--line N] [--kind K] [--write]');
            const write = has(args, 'write');
            const groupId = flag(args, 'group');
            if (groupId) {
                // Compound add: symbol + node + group member in one operation
                const annotation: { label?: string; note?: string; file?: string; line?: number; kind?: string } = {};
                if (flag(args, 'label') !== undefined) annotation.label = flag(args, 'label');
                if (flag(args, 'note') !== undefined) annotation.note = flag(args, 'note');
                if (flag(args, 'file') !== undefined) annotation.file = flag(args, 'file');
                if (flag(args, 'line') !== undefined) annotation.line = Number(flag(args, 'line'));
                if (flag(args, 'kind') !== undefined) annotation.kind = flag(args, 'kind');
                const report = editor.addCompleteNode(sym, annotation, groupId, write);
                if (has(args, 'json')) {
                    log(JSON.stringify(report, null, 2));
                } else {
                    formatReport(report);
                }
                return report.error ? 1 : 0;
            }
            if (['label', 'note', 'file', 'line', 'kind'].some(key => has(args, key))) {
                const report = { error: 'map node add 带注解时需要 --group <L1 id>，已有节点请用 map symbol set' };
                log(has(args, 'json') ? JSON.stringify(report) : report.error);
                return 1;
            }
            // Simple add (backward compatible)
            const report = editor.addNode(sym, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'rm') {
            const sym = args.rest[1];
            if (!sym) fail('usage: cfiwv map node rm <sym> [--write]');
            const write = has(args, 'write');
            const report = editor.removeNode(sym, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map node list|add|rm');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapGroup(root: string, args: ParsedArgs): number {
    const action = args.rest[0];
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'list') {
            const filter = flag(args, 'level') !== undefined ? { level: Number(flag(args, 'level')) } : undefined;
            const items = editor.listGroups(filter);
            if (has(args, 'json')) {
                log(JSON.stringify(items, null, 2));
            } else {
                if (items.length === 0) {
                    log('no groups');
                } else {
                    for (const item of items) {
                        const parts = [`group:${item.id}`, `L${item.level}`, item.title];
                        if (item.layer) parts.push(`layer=${item.layer}`);
                        if (item.status) parts.push(`status=${item.status}`);
                        parts.push(`${item.memberCount} members`);
                        log(`  ${parts.join('  ')}`);
                        if (item.description) log(`      desc=${item.description}`);
                        if (item.contract) log(`      contract=${item.contract}`);
                        if (item.interfaces) log(`      interfaces=${item.interfaces}`);
                        if (item.role) log('  role=' + item.role);
                        if (item.nonGoals) log(`      nonGoals=${item.nonGoals}`);
                    }
                }
            }
            return 0;
        }
        if (action === 'get') {
            const id = args.rest[1];
            if (!id) fail('usage: cfiwv map group get <id>');
            const item = editor.getGroup(id);
            if (!item) {
                log(`group:${id} not found`);
                return 1;
            }
            if (has(args, 'json')) {
                log(JSON.stringify(item, null, 2));
            } else {
                log(`  id=${item.id}`);
                log(`  title=${item.title}`);
                log(`  level=${item.level}`);
                if (item.description) log(`  desc=${item.description}`);
                if (item.layer) log(`  layer=${item.layer}`);
                if (item.contract) log(`  contract=${item.contract}`);
                if (item.interfaces) log(`  interfaces=${item.interfaces}`);
                if (item.role) log('  role=' + item.role);
                if (item.nonGoals) log(`  nonGoals=${item.nonGoals}`);
                if (item.status) log(`  status=${item.status}`);
                log(`  members=${item.members.join(', ') || '(none)'}`);
            }
            return 0;
        }
        if (action === 'add') {
            const id = args.rest[1];
            if (!id) {
                fail('usage: cfiwv map group add <id> --title T [--level N] [--desc D] [--layer L] [--role ROLE]'
                    + ' [--contract C] [--interfaces I] [--nonGoals N] [--status design|impl|verified] [--write]');
            }
            const title = flag(args, 'title');
            if (!title) fail('--title is required for group add');
            const write = has(args, 'write');
            const fields: {
                title: string;
                level?: number;
                description?: string;
                layer?: string;
                contract?: string;
                interfaces?: string;
                nonGoals?: string;
                role?: string;
                status?: string;
            } = { title };
            if (flag(args, 'level') !== undefined) fields.level = Number(flag(args, 'level'));
            if (flag(args, 'desc') !== undefined) fields.description = flag(args, 'desc');
            if (flag(args, 'layer') !== undefined) fields.layer = flag(args, 'layer');
            if (flag(args, 'contract') !== undefined) fields.contract = flag(args, 'contract');
            if (flag(args, 'interfaces') !== undefined) fields.interfaces = flag(args, 'interfaces');
            if (flag(args,'role') !== undefined) fields.role = flag(args,'role');
            if (flag(args, 'nonGoals') !== undefined) fields.nonGoals = flag(args, 'nonGoals');
            if (flag(args, 'status') !== undefined) fields.status = flag(args, 'status');
            const report = editor.addGroup(id, fields, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'set') {
            const id = args.rest[1];
            if (!id) {
                fail('usage: cfiwv map group set <id> [--title T] [--level N] [--desc D] [--layer L] [--role ROLE]'
                    + ' [--contract C] [--interfaces I] [--nonGoals N] [--status design|impl|verified] [--write]');
            }
            const write = has(args, 'write');
            const fields: {
                title?: string;
                level?: number;
                description?: string;
                layer?: string;
                contract?: string;
                interfaces?: string;
                nonGoals?: string;
                role?: string;
                status?: string;
            } = {};
            if (flag(args, 'title') !== undefined) fields.title = flag(args, 'title');
            if (flag(args, 'level') !== undefined) fields.level = Number(flag(args, 'level'));
            if (flag(args, 'desc') !== undefined) fields.description = flag(args, 'desc');
            if (flag(args, 'layer') !== undefined) fields.layer = flag(args, 'layer');
            if (flag(args, 'contract') !== undefined) fields.contract = flag(args, 'contract');
            if (flag(args, 'interfaces') !== undefined) fields.interfaces = flag(args, 'interfaces');
            if (flag(args,'role') !== undefined) fields.role = flag(args,'role');
            if (flag(args, 'nonGoals') !== undefined) fields.nonGoals = flag(args, 'nonGoals');
            if (flag(args, 'status') !== undefined) fields.status = flag(args, 'status');
            const report = editor.setGroup(id, fields, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'rm') {
            const id = args.rest[1];
            if (!id) fail('usage: cfiwv map group rm <id> [--write]');
            const write = has(args, 'write');
            const report = editor.removeGroup(id, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'list-members') {
            const id = args.rest[1];
            if (!id) fail('usage: cfiwv map group list-members <id>');
            const members = editor.listMembers(id);
            if (has(args, 'json')) {
                log(JSON.stringify(members, null, 2));
            } else {
                if (members.length === 0) {
                    log('no members');
                } else {
                    for (const m of members) {
                        log(`  ${m}`);
                    }
                }
            }
            return 0;
        }
        if (action === 'add-member') {
            const id = args.rest[1];
            const ref = args.rest[2];
            if (!id || !ref) fail('usage: cfiwv map group add-member <id> <ref> [--write]');
            const write = has(args, 'write');
            const report = editor.addMember(id, ref, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'rm-member') {
            const id = args.rest[1];
            const ref = args.rest[2];
            if (!id || !ref) fail('usage: cfiwv map group rm-member <id> <ref> [--write]');
            const write = has(args, 'write');
            const report = editor.removeMember(id, ref, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map group list|get|add|set|rm|list-members|add-member|rm-member');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapEdge(root: string, args: ParsedArgs): number {
    const action = args.rest[0];
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'list') {
            const filter: { from?: string; to?: string } = {};
            if (flag(args, 'from') !== undefined) filter.from = flag(args, 'from');
            if (flag(args, 'to') !== undefined) filter.to = flag(args, 'to');
            const items = editor.listEdges(Object.keys(filter).length > 0 ? filter : undefined);
            if (has(args, 'json')) {
                log(JSON.stringify(items, null, 2));
            } else {
                if (items.length === 0) {
                    log('no edges');
                } else {
                    for (const item of items) {
                        const parts = [`${item.from} -> ${item.to}`];
                        if (item.kind) parts.push(`kind=${item.kind}`);
                        if (item.label) parts.push(`label=${item.label}`);
                        if (item.flow) log('  flow=' + item.flow);
                        if (item.evidence) parts.push(`evidence=${item.evidence}`);
                        log(`  ${parts.join('  ')}`);
                    }
                }
            }
            return 0;
        }
        if (action === 'get') {
            const from = args.rest[1];
            const to = args.rest[2];
            if (!from || !to) fail('usage: cfiwv map edge get <from> <to>');
            const item = editor.getEdge(from, to);
            if (!item) {
                log(`edge ${from} -> ${to} not found`);
                return 1;
            }
            if (has(args, 'json')) {
                log(JSON.stringify(item, null, 2));
            } else {
                log(`  from=${item.from}`);
                log(`  to=${item.to}`);
                if (item.kind) log(`  kind=${item.kind}`);
                if (item.label) log(`  label=${item.label}`);
                if (item.flow) log('  flow=' + item.flow);
                if (item.evidence) log(`  evidence=${item.evidence}`);
            }
            return 0;
        }
        if (action === 'add') {
            const from = args.rest[1];
            const to = args.rest[2];
            if (!from || !to) fail('usage: cfiwv map edge add <from> <to> [--kind K] [--label L] [--flow FLOW] [--evidence file:line] [--from-handle H] [--to-handle H] [--write]');
            const write = has(args, 'write');
            const fields: { kind?: string; flow?: string; label?: string; fromHandle?: string; toHandle?: string; evidence?: string } = {};
            if (flag(args, 'kind') !== undefined) fields.kind = flag(args, 'kind');
            if (flag(args, 'label') !== undefined) fields.label = flag(args, 'label');
            if (flag(args, 'evidence') !== undefined) fields.evidence = flag(args, 'evidence');
            if (flag(args,'flow') !== undefined) fields.flow = flag(args,'flow');
            if (flag(args, 'from-handle') !== undefined) fields.fromHandle = flag(args, 'from-handle');
            if (flag(args, 'to-handle') !== undefined) fields.toHandle = flag(args, 'to-handle');
            const report = editor.addEdge(from, to, fields, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'set') {
            const from = args.rest[1];
            const to = args.rest[2];
            if (!from || !to) fail('usage: cfiwv map edge set <from> <to> [--kind K] [--label L] [--flow FLOW] [--evidence file:line] [--from-handle H] [--to-handle H] [--write]');
            const write = has(args, 'write');
            const fields: { kind?: string; flow?: string; label?: string; fromHandle?: string; toHandle?: string; evidence?: string } = {};
            if (flag(args, 'kind') !== undefined) fields.kind = flag(args, 'kind');
            if (flag(args, 'label') !== undefined) fields.label = flag(args, 'label');
            if (flag(args, 'evidence') !== undefined) fields.evidence = flag(args, 'evidence');
            if (flag(args,'flow') !== undefined) fields.flow = flag(args,'flow');
            if (flag(args, 'from-handle') !== undefined) fields.fromHandle = flag(args, 'from-handle');
            if (flag(args, 'to-handle') !== undefined) fields.toHandle = flag(args, 'to-handle');
            const report = editor.setEdge(from, to, fields, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'rm') {
            const from = args.rest[1];
            const to = args.rest[2];
            if (!from || !to) fail('usage: cfiwv map edge rm <from> <to> [--write]');
            const write = has(args, 'write');
            const report = editor.removeEdge(from, to, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map edge list|get|add|set|rm');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapBand(root: string, args: ParsedArgs): number {
    const action = args.rest[0];
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'list') {
            const items = editor.listBands();
            if (has(args, 'json')) {
                log(JSON.stringify(items, null, 2));
            } else {
                if (items.length === 0) {
                    log('no bands');
                } else {
                    for (const item of items) {
                        const parts = [item.id, item.title];
                        if (item.order !== undefined) parts.push(`order=${item.order}`);
                        log(`  ${parts.join('  ')}`);
                    }
                }
            }
            return 0;
        }
        if (action === 'get') {
            const id = args.rest[1];
            if (!id) fail('usage: cfiwv map band get <id>');
            const item = editor.getBand(id);
            if (!item) {
                log(`band ${id} not found`);
                return 1;
            }
            if (has(args, 'json')) {
                log(JSON.stringify(item, null, 2));
            } else {
                log(`  id=${item.id}`);
                log(`  title=${item.title}`);
                if (item.order !== undefined) log(`  order=${item.order}`);
            }
            return 0;
        }
        if (action === 'add') {
            const id = args.rest[1];
            if (!id) fail('usage: cfiwv map band add <id> --title T [--order N] [--write]');
            const title = flag(args, 'title');
            if (!title) fail('--title is required for band add');
            const write = has(args, 'write');
            const fields: { title: string; order?: number } = { title };
            if (flag(args, 'order') !== undefined) fields.order = Number(flag(args, 'order'));
            const report = editor.addBand(id, fields, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'set') {
            const id = args.rest[1];
            if (!id) fail('usage: cfiwv map band set <id> [--title T] [--order N] [--write]');
            const write = has(args, 'write');
            const fields: { title?: string; order?: number } = {};
            if (flag(args, 'title') !== undefined) fields.title = flag(args, 'title');
            if (flag(args, 'order') !== undefined) fields.order = Number(flag(args, 'order'));
            const report = editor.setBand(id, fields, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'rm') {
            const id = args.rest[1];
            if (!id) fail('usage: cfiwv map band rm <id> [--write]');
            const write = has(args, 'write');
            const report = editor.removeBand(id, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map band list|get|add|set|rm');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapInclude(root: string, args: ParsedArgs): number {
    const action = args.rest[0];
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'list') {
            const items = editor.listIncludes();
            if (has(args, 'json')) {
                log(JSON.stringify(items, null, 2));
            } else {
                if (items.length === 0) {
                    log('no includes');
                } else {
                    for (const item of items) {
                        log(`  ${item}`);
                    }
                }
            }
            return 0;
        }
        if (action === 'add') {
            const filePath = args.rest[1];
            if (!filePath) fail('usage: cfiwv map include add <path> [--write]');
            const write = has(args, 'write');
            const report = editor.addInclude(filePath, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'rm') {
            const filePath = args.rest[1];
            if (!filePath) fail('usage: cfiwv map include rm <path> [--write]');
            const write = has(args, 'write');
            const report = editor.removeInclude(filePath, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map include list|add|rm');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

function cmdMapAlias(root: string, args: ParsedArgs): number {
    if (args.rest[0] === 'suggest') {
        return cmdMapAliasSuggest(root, args);
    }
    if (args.rest[0] === 'apply') {
        return cmdMapAliasApply(root, args);
    }
    const crudActions = new Set(['list', 'get', 'add', 'set', 'rm']);
    if (args.rest[0] && crudActions.has(args.rest[0])) {
        return cmdMapAliasCrud(root, args);
    }
    const aliases = loadAliases(root);
    const issues = validateMapFiles(root).filter((issue) => issue.code.startsWith('ALIAS-'));
    const failed = issues.some((issue) => issue.severity === 'error');
    if (has(args, 'json')) {
        log(
            JSON.stringify(
                {
                    ok: !failed,
                    aliases: [...aliases.table.entries()].map(([name, id]) => ({ name, id })),
                    issues,
                },
                null,
                2,
            ),
        );
        return failed ? 1 : 0;
    }
    if (aliases.table.size === 0) {
        log('no aliases — 在 .cfiwv/aliases.yaml 里写 {schema: cfiwv-aliases/1, aliases: {名字: 符号 id}}，然后在 map/scenes/views 里用 $名字');
    } else {
        log(`cfiwv map alias — ${aliases.table.size} 个别名`);
        for (const [name, id] of aliases.table) {
            log(`  $${name}  →  ${id}`);
        }
    }
    for (const issue of issues) {
        log(`${issue.severity === 'error' ? 'ERR ' : 'WARN'} ${issue.code} ${issue.file}: ${issue.detail}`);
    }
    return failed ? 1 : 0;
}

/**
 * `cfiwv map alias apply` — rewrite the authored files with the reverse table (id -> `$name`).
 *
 * The loaders expand aliases on read, so a save bakes the full id back; this is the explicit,
 * idempotent way to get the short form into the files again. Text level on purpose: it never
 * goes through a loader, so YAML comments survive and nothing else in the file moves.
 */
function cmdMapAliasApply(root: string, args: ParsedArgs): number {
    const write = has(args, 'write');
    const report = applyAliasesToMap(root, { write });
    if (has(args, 'json')) {
        log(JSON.stringify({ ok: !report.error, ...report }, null, 2));
        return report.error ? 1 : 0;
    }
    if (report.error) {
        log(`error: ${report.error}`);
        return 1;
    }
    log(`cfiwv map alias apply — ${report.total} 处改写${write ? '' : '（dry run，加 --write 才写）'}`);
    if (report.changes.length === 0) {
        log('nothing to change — 文件里已经没有可改写的完整 id');
    }
    for (const change of report.changes) {
        log(`  ${change.file}  x${change.count}`);
    }
    for (const skip of report.skipped) {
        log(`  skipped  $${skip.name} → ${skip.id}：${skip.reason}`);
    }
    for (const warning of report.warnings) {
        log(`  warn: ${warning}`);
    }
    if (!write && report.changes.length > 0) {
        log('');
        log('dry run: 加 --write 才改写文件（可重复执行，第二次不会再改）');
    }
    log('note: local/layout.json 与 local/view.json 不参与（那条路径不展开别名）');
    return 0;
}

/**
 * `cfiwv map alias suggest` — propose a short name for every id the map quotes at least
 * `--min-uses` times (default 2, the break-even point for a 96-character id).
 */
function cmdMapAliasSuggest(root: string, args: ParsedArgs): number {
    const write = has(args, 'write');
    const report = suggestAliases(root, { minUses: numberFlag(args, 'min-uses'), write });
    if (has(args, 'json')) {
        log(JSON.stringify({ ok: !report.error, ...report }, null, 2));
        return report.error ? 1 : 0;
    }
    if (report.error) {
        log(`error: ${report.error}`);
        return 1;
    }
    log(`cfiwv map alias suggest — 引用 ≥${report.minUses} 次的 id：${report.suggestions.length} 个`);
    for (const suggestion of report.suggestions) {
        log(`  $${suggestion.name}  →  ${suggestion.id}  (x${suggestion.uses})`);
    }
    for (const warning of report.warnings) {
        log(`  warn: ${warning}`);
    }
    if (report.suggestions.length === 0) {
        return 0;
    }
    log('');
    if (write) {
        log(`wrote .cfiwv/aliases.yaml: +${report.written} 个别名`);
        log('接着跑 `cfiwv map alias apply --write` 把这些 id 换回 $名字');
    } else {
        log('dry run: 加 --write 追加进 .cfiwv/aliases.yaml');
    }
    return 0;
}

function cmdMapAliasCrud(root: string, args: ParsedArgs): number {
    const action = args.rest[0];
    try {
        const editor = new MapEditor(root, { fragment: flag(args, 'fragment') });
        if (action === 'list') {
            const items = editor.listAliases();
            if (has(args, 'json')) {
                log(JSON.stringify(items, null, 2));
            } else {
                if (items.length === 0) {
                    log('no aliases');
                } else {
                    for (const item of items) {
                        log(`  $${item.name}  →  ${item.target}`);
                    }
                }
            }
            return 0;
        }
        if (action === 'get') {
            const name = args.rest[1];
            if (!name) fail('usage: cfiwv map alias get <name>');
            const target = editor.getAlias(name);
            if (target === undefined) {
                log(`alias $${name} not found`);
                return 1;
            }
            if (has(args, 'json')) {
                log(JSON.stringify({ name, target }, null, 2));
            } else {
                log(`  $${name}  →  ${target}`);
            }
            return 0;
        }
        if (action === 'add') {
            const name = args.rest[1];
            const target = args.rest[2];
            if (!name || !target) fail('usage: cfiwv map alias add <name> <target> [--write]');
            const write = has(args, 'write');
            const report = editor.addAlias(name, target, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'set') {
            const name = args.rest[1];
            const target = args.rest[2];
            if (!name || !target) fail('usage: cfiwv map alias set <name> <target> [--write]');
            const write = has(args, 'write');
            const report = editor.setAlias(name, target, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        if (action === 'rm') {
            const name = args.rest[1];
            if (!name) fail('usage: cfiwv map alias rm <name> [--write]');
            const write = has(args, 'write');
            const report = editor.removeAlias(name, write);
            if (has(args, 'json')) {
                log(JSON.stringify(report, null, 2));
            } else {
                formatReport(report);
            }
            return report.error ? 1 : 0;
        }
        fail('usage: cfiwv map alias list|get|add|set|rm|suggest|apply');
    } catch (error) {
        log(`error: ${(error as Error).message}`);
        return 1;
    }
}

async function cmdMapScaffold(root: string, args: ParsedArgs): Promise<number> {
    const kindsFlag = flag(args, 'kinds');
    const kinds = kindsFlag ? kindsFlag.split(',').map((kind) => kind.trim()).filter(Boolean) : undefined;
    const result = await loadFacts(root, args, has(args, 'refresh'));
    const plan = planMapScaffold(root, result.ir, {
        kinds,
        paths: allFlags(args, 'path'),
        maxNodes: numberFlag(args, 'max-nodes'),
        maxEdges: numberFlag(args, 'max-edges'),
        edges: has(args, 'edges'),
        fragment: flag(args, 'fragment'),
    });
    const write = has(args, 'write');
    const applied = applyMapScaffold(root, plan, write);
    const failed = plan.issues.some((issue) => issue.severity === 'error');
    if (has(args, 'json')) {
        log(JSON.stringify({ ok: !failed, write, written: applied.written, added: applied.added, plan }, null, 2));
        return failed ? 1 : 0;
    }
    const target = plan.fragment ?? '.cfiwv/groups.yaml';
    const kindsLabel = (kinds ?? DEFAULT_SCAFFOLD_KINDS).join('/');
    log(`cfiwv map scaffold — ${plan.offered} 个候选符号（${kindsLabel}）· 图上已有 ${plan.existing.nodes} 个节点`);
    log(`  target   ${target}`);
    log(`  nodes    +${plan.nodes.length}`);
    log(`  symbols  +${Object.keys(plan.symbols).length}（只写 line；file/kind/className 由 id 派生，label/note/groups 留给人写）`);
    log(`  fills    +${Object.keys(plan.fills).length}（已有条目缺、且 id 推不出来的字段）`);
    log(`  edges    +${plan.edges.length}${has(args, 'edges') ? '' : '（加 --edges 才会起草调用边）'}`);
    if (plan.dropped.nodes > 0) {
        log(`  dropped  ${plan.dropped.nodes} 个符号超过 --max-nodes（用 --path / --kinds 缩小范围，或 --max-nodes 0 放开）`);
    }
    if (plan.dropped.edges > 0) {
        log(`  dropped  ${plan.dropped.edges} 条调用边超过 --max-edges`);
    }
    if (plan.dropped.uncertainEdges > 0) {
        log(`  skipped  ${plan.dropped.uncertainEdges} 条 needs-review 调用（地图只记人愿意背的关系）`);
    }
    if (plan.dropped.foreign > 0) {
        log(`  skipped  ${plan.dropped.foreign} 个符号归别的文件所有（不复制进 ${target}；要接入请找那个文件的 owner）`);
    }
    for (const issue of plan.issues) {
        log(`  ${issue.severity === 'error' ? 'ERR ' : 'WARN'} ${issue.code}: ${issue.detail}`);
    }
    if (failed) {
        return 1;
    }
    if (!write) {
        log('');
        log(`dry run: 加 --write 合并进 ${target}（只增不删，不覆盖已有值）`);
    } else if (applied.written) {
        log('');
        log(`wrote ${target}: +${applied.added.nodes} nodes · +${applied.added.symbols} symbols · +${applied.added.fills} fills · +${applied.added.edges} edges`);
    } else {
        log('nothing to do — 图里已经有这些符号');
    }
    return 0;
}

async function cmdMapEvidence(root: string, args: ParsedArgs): Promise<number> {
    const result = await loadFacts(root, args, has(args, 'refresh'));
    const write = has(args, 'write');
    const backfill = backfillEdgeEvidence(root, result.ir, write);
    if (has(args, 'json')) {
        log(JSON.stringify(backfill, null, 2));
    } else {
        log(`cfiwv map evidence — backfill confirmed edges without evidence`);
        log(`  filled     ${backfill.filled}`);
        log(`  skipped    ${backfill.skipped} (already have evidence)`);
        log(`  not-found  ${backfill.notFound} (no matching high-confidence IR call)`);
        if (!write) {
            log('');
            log('dry run: add --write to persist');
        } else if (backfill.written) {
            log('');
            log(`wrote ${backfill.filled} evidence entries`);
        } else {
            log('');
            log('nothing to backfill');
        }
    }
    return 0;
}

/** Locate reusable textual evidence without guessing between repeated matches. */
function cmdMapAnchor(root: string, args: ParsedArgs): number {
    const fileArg = flag(args, 'file');
    const key = flag(args, 'key');
    const text = flag(args, 'text');
    const pointer = flag(args, 'pointer');
    if (!fileArg || [key, text, pointer].filter(Boolean).length !== 1 || (has(args,'similar') && !text)) {
        fail('usage: cfiwv map anchor --file FILE (--key KEY | --pointer /PATH | --text TEXT [--similar]) [--root DIR] [--json]');
    }
    const file = path.isAbsolute(fileArg) ? fileArg : path.resolve(root, fileArg);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        fail(`map anchor: 文件不存在或不是普通文件：${file}`);
    }
    const content = fs.readFileSync(file, 'utf8');
    const matches = !text ? keyAnchors(content, file, key, pointer)
        : has(args,'similar') ? findPassages(content, file, text)
        : content.split(/\r?\n/).flatMap((line,i) => line.includes(text) ? [{line:i+1, end:i+1, text:line, pointer:undefined}] : []);
    const relative = path.relative(root, file) || path.basename(file);
    if (has(args, 'json')) {
        log(JSON.stringify({
            schema:'cfiwv-anchor/1',
            file:relative,
            revision:textRevision(content),
            query:key ? { key } : pointer ? {pointer} : { text },
            matches,
        }, null, 2));
    } else if (matches.length) {
        log(`cfiwv map anchor · ${relative} · ${matches.length} 个候选`);
        for (const match of matches) log(`${relative}:${match.line}: ${(match.pointer ? match.pointer + ' · ' : '') + match.text.trim()}`);
    } else {
        log(`cfiwv map anchor · ${relative} · 未找到「${key ?? pointer ?? text}」`);
    }
    return matches.length ? 0 : 1;
}

/**
 * Whether the bundled core checker understands `--json`.
 *
 * The CLI forwards the flag (the agreed interface is `runCanvasCheck(['--json', ...])`), but it
 * must never silently drop a machine-readable request: a JSON request against a core that only
 * prints prose would hand a script a parse error far away from the cause. Feature-detect the
 * flag so the wrapper keeps working with either core version, and fail loudly until the core
 * lands structured output.
 */
function coreCheckSupportsJson(): boolean {
    try {
        return runCanvasCheck.toString().includes('--json');
    } catch {
        return false;
    }
}

async function cmdMapCheck(root: string, args: ParsedArgs): Promise<number> {
    // Reconstruct argv for runCanvasCheck from the ParsedArgs.
    const checkArgv: string[] = [];
    checkArgv.push('--root', root);
    const code = flag(args, 'code');
    if (code) checkArgv.push('--code', code);
    if (has(args, 'strict')) checkArgv.push('--strict');
    if (has(args, 'verify-lines')) checkArgv.push('--verify-lines');
    if (has(args, 'no-size')) checkArgv.push('--no-size');
    if (has(args, 'stamp')) checkArgv.push('--stamp');
    const profile = flag(args, 'profile');
    if (profile) checkArgv.push('--profile', profile);
    const tier = flag(args, 'tier');
    if (tier) checkArgv.push('--tier', tier);
    const baseline = flag(args, 'baseline');
    if (baseline) checkArgv.push('--baseline', baseline);
    if (has(args, 'help')) checkArgv.push('--help');
    const wantsJson = has(args, 'json');
    if (wantsJson) checkArgv.push('--json');
    if (wantsJson && !has(args, 'help') && !coreCheckSupportsJson()) {
        fail('map check --json: 当前 core 的 runCanvasCheck 还没有 JSON 输出（不静默忽略 --json）；'
            + '先用文本模式，或装一个支持 cfiwv-check/1 的构建');
    }
    return runCanvasCheck(checkArgv);
}

/** Display width of a table cell: CJK/full-width characters take two columns. */
function cellWidth(text: string): number {
    let width = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        width += code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6)) ? 2 : 1;
    }
    return width;
}

/** Pad a cell to `width` display columns. */
function cell(text: string, width: number): string {
    return text + ' '.repeat(Math.max(0, width - cellWidth(text)));
}

/**
 * `cfiwv map drift` — which parts of the diagram may be stale because the code moved.
 * Advisory: exit 1 only when something is actually stale, so CI can gate on it while
 * an unstamped map (nothing verified yet) stays a warning.
 */
function cmdMapDrift(root: string, args: ParsedArgs): number {
    const rawCode = flag(args, 'code');
    const code = rawCode ? path.resolve(rawCode) : root;
    const report = computeDrift(root, code);
    const results: DriftResult[] = report.results;
    const anyStale = results.some((r) => r.status === 'stale');

    // A missing or unparsable map is not "nothing to check" — it means the drift answer
    // would be meaningless, so say so instead of quietly reporting zero repos.
    if (report.missingMap || report.parseError) {
        const why = report.missingMap
            ? `${path.join(root, '.cfiwv', 'groups.yaml')} 不存在（先跑 cfiwv map scaffold 或手写 groups.yaml）`
            : `groups.yaml 解析失败：${report.parseError}（先修好 YAML）`;
        if (has(args, 'json')) log(JSON.stringify({ results, missingMap: report.missingMap, parseError: report.parseError ?? null, loadErrors: report.loadErrors }, null, 2));
        else log(`cfiwv map drift — 无法检测：${why}`);
        return 1;
    }

    if (has(args, 'json')) {
        log(JSON.stringify(results, null, 2));
        return anyStale ? 1 : 0;
    }

    if (report.loadErrors.length > 0) {
        log('include/fragment 组合有问题（先跑 cfiwv map check）：');
        for (const e of report.loadErrors) log(`  ${e}`);
        log('');
    }

    if (results.length === 0) {
        log(`cfiwv map drift — ${code} 下没有找到引用了文件的 git 仓（漂移检测跳过）`);
        return 0;
    }

    const rows = results.map((r) => {
        const touched = r.changedReferenced.length + r.dirtyReferenced.length;
        const total = touched + r.unchangedReferenced;
        return {
            repo: r.repo === '.' ? '（根仓）' : r.repo,
            range: `${r.baseline ? r.baseline.slice(0, 8) : '—'} → ${r.head ? r.head.slice(0, 8) : '—'}`,
            behind: r.behind === null ? '—' : String(r.behind),
            changed: `${touched}/${total}`,
            status: r.status,
            result: r,
        };
    });
    const widths = {
        repo: Math.max(cellWidth('仓库'), ...rows.map((row) => cellWidth(row.repo))),
        range: Math.max(cellWidth('基线 → 当前'), ...rows.map((row) => cellWidth(row.range))),
        behind: Math.max(cellWidth('落后'), ...rows.map((row) => cellWidth(row.behind))),
        changed: Math.max(cellWidth('变更/引用'), ...rows.map((row) => cellWidth(row.changed))),
    };
    log(`${cell('仓库', widths.repo)}  ${cell('基线 → 当前', widths.range)}  ${cell('落后', widths.behind)}  ${cell('变更/引用', widths.changed)}  状态`);
    for (const row of rows) {
        log(`${cell(row.repo, widths.repo)}  ${cell(row.range, widths.range)}  ${cell(row.behind, widths.behind)}  ${cell(row.changed, widths.changed)}  ${row.status}`);
    }

    const committed = rows.filter((row) => row.result.diffCmd);
    if (committed.length > 0) {
        log('');
        log('需要核对的增量 diff（基线 → HEAD）：');
        for (const row of committed) log(`  ${row.result.diffCmd}`);
    }
    const worktree = rows.filter((row) => row.result.worktreeCmd);
    if (worktree.length > 0) {
        log('');
        log('需要核对的未提交改动：');
        for (const row of worktree) log(`  ${row.result.worktreeCmd}`);
    }

    const clean = rows.filter((row) => row.result.status === 'ok');
    if (clean.length > 0) {
        log('');
        for (const row of clean) {
            const total = row.result.changedReferenced.length + row.result.dirtyReferenced.length + row.result.unchangedReferenced;
            const behindNote = row.result.behind ? `，落后 ${row.result.behind} commit 但引用的文件都没动` : '';
            log(`无需核对：${row.repo}（${total} 个引用文件都没变${behindNote}）`);
        }
    }

    const attention = rows.filter((row) => row.result.status !== 'ok' && row.result.status !== 'stale');
    if (attention.length > 0) {
        log('');
        for (const row of attention) {
            const hint: Record<string, string> = {
                unstamped: '未记录核对基线（核对完跑 cfiwv map check --stamp）',
                'no-git': '不是 git 仓，跳过漂移检测',
                untracked: `这个仓不跟踪图引用的任何文件（${row.result.untrackedReferenced.slice(0, 3).join(', ')}），漂移无从判断`,
                'baseline-gone': `基线 ${row.result.baseline?.slice(0, 8)} 不在历史里（rebase / force push？）；重新核对后跑 cfiwv map check --stamp`,
                shallow: `基线 ${row.result.baseline?.slice(0, 8)} 不在浅克隆历史里；git fetch --unshallow 后重试`,
                'not-ancestor': `基线 ${row.result.baseline?.slice(0, 8)} 不在当前分支历史上（切分支了？）；重新核对后跑 cfiwv map check --stamp`,
            };
            log(`${row.repo}: ${hint[row.result.status] ?? row.result.status}`);
        }
    }

    return anyStale ? 1 : 0;
}
/** map 子命令分派：help/refs 就地处理，其余按 sub 委派；无已知 sub 时落到 --layer 投影。 */
async function cmdMap(root: string, args: ParsedArgs): Promise<number> {
    if (args.sub === 'help' || has(args, 'help')) { // help 优先，不要求 --root
        log(MAP_USAGE.trim());
        return 0;
    }
    if (args.sub === 'doctor') {
        return cmdMapDoctor(root, args);
    }
    if (args.sub === 'refs') { // refs 唯一内联实现：其余子命令都委派给 cmdMap*
        const ref = flag(args, 'ref');
        if (!ref) {
            fail('map refs 需要 --ref concept:<id>、group:<id> 或函数符号');
        }
        refuseBrokenIncludes(root, 'map refs');
        const doc = loadMapDoc(root).doc;
        const model = workbenchModel(doc);
        if (model.issues.errors.length) {
            fail(model.issues.errors.join('\n'), 1);
        }
        try {
            const report = mapReferenceReport(
                model,
                doc.groups.map((g) => ({ id: g.id, title: g.title, members: g.members })),
                doc.edges,
                ref,
            );
            if (has(args, 'json')) log(JSON.stringify(report, null, 2));
            else {
                const name = (id: string) => report.names[id] + ' (' + id + ')';
                log(name(ref));
                log('引用  ' + (report.refs.map(name).join('、') || '无'));
                log('直接使用  ' + (report.direct.map(name).join('、') || '无'));
                for (const r of report.indirect) log('间接使用  ' + name(r.ref) + ' 经 ' + name(r.via));
                for (const l of report.links) log(name(l.from) + ' → ' + name(l.to) + ' · ' + l.label + ' · ' + l.rationale);
            }
            return 0;
        } catch (e) {
            fail((e as Error).message);
        }
    }
    if (args.sub === 'anchor') {
        return cmdMapAnchor(root, args);
    }
    if (args.sub === 'facts') { // 只读查询/概览工具
        return cmdMapFacts(root, args);
    }
    if (args.sub === 'overview') {
        return cmdMapOverview(root, args);
    }
    if (args.sub === 'schema') {
        return cmdMapSchema(root, args);
    }
    if (args.sub === 'alias') {
        return cmdMapAlias(root, args);
    }
    if (args.sub === 'scaffold') { // 以下写命令默认 dry-run，--write 才落盘
        return cmdMapScaffold(root, args);
    }
    if (args.sub === 'evidence') {
        return cmdMapEvidence(root, args);
    }
    if (args.sub === 'rename') {
        return cmdMapRename(root, args);
    }
    if (args.sub === 'relocate') {
        return cmdMapRelocate(root, args);
    }
    if (args.sub === 'levels') {
        return cmdMapLevels(root, args);
    }
    if (args.sub === 'export') { // 导入导出与作者文档
        return cmdMapExport(root, args);
    }
    if (args.sub === 'import') {
        return cmdMapImport(root, args);
    }
    if (args.sub === 'doc') {
        return cmdMapDoc(root, args);
    }
    if (args.sub === 'summary') {
        return cmdMapSummary(root, args);
    }
    if (args.sub === 'profile') {
        return cmdMapProfile(root, args);
    }
    if (args.sub === 'symbol') { // 细粒度 CRUD（symbol/node/group/edge/band/include）
        return cmdMapSymbol(root, args);
    }
    if (args.sub === 'node') {
        return cmdMapNode(root, args);
    }
    if (args.sub === 'group') {
        return cmdMapGroup(root, args);
    }
    if (args.sub === 'edge') {
        return cmdMapEdge(root, args);
    }
    if (args.sub === 'band') {
        return cmdMapBand(root, args);
    }
    if (args.sub === 'include') {
        return cmdMapInclude(root, args);
    }
    if (args.sub === 'check') { // 门禁与诊断
        return cmdMapCheck(root, args);
    }
    if (args.sub === 'drift') {
        return cmdMapDrift(root, args);
    }
    if (args.sub === 'size-probe') {
        return cmdMapSizeProbe(root, args);
    }
    if (args.sub === 'diff') {
        return cmdMapDiff(root, args);
    }
    if (args.sub === 'model-dump') {
        return cmdMapModelDump(root, args);
    }
    if (args.sub === 'bands-suggest') {
        return cmdMapBandsSuggest(root, args);
    }
    if (args.sub === 'vocab-probe') {
        return cmdMapVocabProbe(root, args);
    }
    refuseBrokenIncludes(root, 'map'); // 无匹配 sub：默认投影；先拒绝损坏的 include，避免投影半张图
    const layer = (flag(args, 'layer') ?? '').toUpperCase() as Layer; // --layer 决定投影来源
    if (!['W', 'I', 'F', 'C'].includes(layer)) {
        fail(`--layer must be one of W I F C (got ${flag(args, 'layer') ?? 'nothing'})`);
    }
    const format = (flag(args, 'format') ?? (layer === 'W' || layer === 'I' || layer === 'F' ? 'dot' : 'json')).toLowerCase(); // W/I/F 默认 dot，C 默认 JSON
    const cfg = readConfig(root); // 投影预算来自 .cfiwv/config.yaml
    let projection: Projection;
    if (layer === 'W' || layer === 'I') {
        // W / I project the groups.yaml boxes and the recorded jumps; no parse, no
        // directory-suggested modules (that fallback was removed on purpose).
        projection = projectGroupsForRoot(root, layer, budgets(cfg));
    } else {
        const result = await loadFacts(root, args, has(args, 'refresh'));
        projection = projectIR(result.ir, {
            layer,
            focus: flag(args, 'focus'),
            radius: flag(args, 'radius') ? Number(flag(args, 'radius')) : undefined,
            budgets: budgets(cfg),
        });
    }
    // 拒绝/空投影也走这个出口：--json 靠 meta.no* 标志返回 2，文本模式看 refusedReason。
    if (has(args, 'json')) {
        log(JSON.stringify(projection, null, 2));
        return projection.meta.noGroupMap || projection.meta.noModuleMap || projection.meta.noCrossModule || projection.meta.noFocusCalls ? 2 : 0;
    }
    if (projection.refusedReason) {
        log(`refused: ${projection.refusedReason}`);
        for (const [key, value] of Object.entries(projection.meta)) {
            if (key.startsWith('no') && value) {
                log(`  reason flag: ${key}`);
            }
        }
        return 2;
    }
    // 成功路径：渲染后输出到 stdout 或 --out 文件；预算截断时补一行提示。
    const text = render(projection, format, root);
    const out = flag(args, 'out'); // 未指定 --out 时直接写标准输出
    if (!out) {
        log(text);
        return 0;
    }
    const outFile = path.resolve(root, out); // 相对 root 解析，父目录按需创建
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, text, 'utf8');
    log(`wrote ${outFile}  (${projection.nodes.length} nodes, ${projection.edges.length} edges, layer ${layer})`);
    if (projection.meta.truncated) {
        log(`note: budget applied — ${projection.meta.totalNodes} nodes / ${projection.meta.totalEdges} edges before truncation.`);
    }
    return 0;
}

function render(projection: Projection, format: string, root: string): string {
    switch (format) {
        case 'json':
            return toJson(projection);
        case 'dot':
            return toDot(projection);
        case 'mermaid':
            return toMermaid(projection);
        case 'svg': {
            const dot = toDot(projection);
            const dotBinary = process.env.CFIWV_DOT || 'dot';
            const result = spawnSync(dotBinary, ['-Tsvg'], { input: dot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
            const svg = typeof result.stdout === 'string' ? result.stdout : '';
            if (!result.error && result.status === 0 && svg.includes('<svg')) {
                return svg;
            }
            // No graphviz (or a broken one): a plain layered drawing still beats "no image at
            // all" for docs/CI. It is not graphviz quality and says so in the SVG itself.
            const reason = result.error
                ? result.error.message
                : `exit ${result.status ?? '?'}${result.stderr ? `: ${String(result.stderr).slice(0, 200)}` : ''}`;
            process.stderr.write(`cfiwv: graphviz "${dotBinary}" 不可用（${reason}）；改用内置简化 SVG（节点框 + 直线边，不保证 graphviz 布局质量）。\n`);
            return simpleSvg(projection);
        }
        default:
            fail(`unknown --format ${format} (dot|svg|mermaid|json)`);
    }
    void root;
}

/** XML-escape one text node or attribute value. */
function xmlEscape(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/** Shorten a label so it fits an SVG box (purely cosmetic; the <title> keeps the full text). */
function ellipsize(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Built-in SVG fallback for `map --format svg` when graphviz is unavailable: one column per
 * dependency rank, node boxes + straight arrowed edges. It is deliberately plain — no claim of
 * graphviz layout quality — but it contains every drawn node and every drawn edge, so docs and
 * CI jobs without `dot` still get a file they can open (and a consumer can always read the same
 * projection as JSON).
 */
function simpleSvg(projection: Projection): string {
    const nodes = projection.nodes;
    const nodeIds = new Set(nodes.map((node) => node.id));
    const edges = projection.edges.filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to));

    // Longest-path layering over the drawn edges. A cycle is broken where it is found (the edge
    // is still drawn): rank only decides the column, never what appears in the file.
    const parents = new Map<string, string[]>();
    for (const node of nodes) parents.set(node.id, []);
    for (const edge of edges) {
        if (edge.from !== edge.to) parents.get(edge.to)?.push(edge.from);
    }
    const rank = new Map<string, number>();
    const visiting = new Set<string>();
    const rankOf = (id: string): number => {
        const known = rank.get(id);
        if (known !== undefined) return known;
        if (visiting.has(id)) return 0;
        visiting.add(id);
        let value = 0;
        for (const parent of parents.get(id) ?? []) value = Math.max(value, rankOf(parent) + 1);
        visiting.delete(id);
        rank.set(id, value);
        return value;
    };
    for (const node of nodes) rankOf(node.id);

    const columns = new Map<number, PNode[]>();
    for (const node of nodes) {
        const column = rank.get(node.id) ?? 0;
        const list = columns.get(column);
        if (list) {
            list.push(node);
        } else {
            columns.set(column, [node]);
        }
    }
    const orderedRanks = [...columns.keys()].sort((a, b) => a - b);
    for (const value of orderedRanks) {
        columns.get(value)?.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
    }

    const NODE_W = 180;
    const NODE_H = 48;
    const GAP_X = 68;
    const GAP_Y = 16;
    const MARGIN = 32;
    const TITLE_H = 36;
    const rows = Math.max(1, ...orderedRanks.map((value) => (columns.get(value) ?? []).length));
    const width = MARGIN * 2 + orderedRanks.length * NODE_W + Math.max(0, orderedRanks.length - 1) * GAP_X;
    const height = MARGIN * 2 + TITLE_H + rows * NODE_H + Math.max(0, rows - 1) * GAP_Y;
    const boxOf = new Map<string, { x: number; y: number }>();
    orderedRanks.forEach((value, index) => {
        const column = columns.get(value) ?? [];
        const offset = ((rows - column.length) * (NODE_H + GAP_Y)) / 2;
        column.forEach((node, row) => {
            boxOf.set(node.id, {
                x: MARGIN + index * (NODE_W + GAP_X),
                y: MARGIN + TITLE_H + offset + row * (NODE_H + GAP_Y),
            });
        });
    });

    const parts: string[] = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" data-renderer="cfiwv-simple-svg" role="img">`,
        `<title>CFIWV ${xmlEscape(projection.layer)} · ${nodes.length} node(s) · ${edges.length} edge(s)</title>`,
        '<desc>Built-in fallback renderer: graphviz (dot) was unavailable. Simple layered boxes plus straight edges; no graphviz layout quality.</desc>',
        '<defs><marker id="cfiwv-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#607d8b"/></marker></defs>',
        `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`,
        `<text x="${MARGIN}" y="${MARGIN - 8}" font-family="Helvetica, Arial, sans-serif" font-size="14" fill="#263238">${xmlEscape(`CFIWV ${projection.layer} · ${nodes.length} nodes · ${edges.length} edges（内置 SVG 回退，无 graphviz）`)}</text>`,
    ];
    // Edges first so the node boxes cover their endpoints.
    for (const edge of edges) {
        const from = boxOf.get(edge.from);
        const to = boxOf.get(edge.to);
        if (!from || !to) continue;
        const x1 = from.x + NODE_W;
        const y1 = from.y + NODE_H / 2;
        const x2 = to.x;
        const y2 = to.y + NODE_H / 2;
        const dash = edge.dashed ? ' stroke-dasharray="5 4"' : '';
        parts.push(
            `<line data-edge-id="${xmlEscape(edge.id)}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#607d8b" stroke-width="1.5"${dash} marker-end="url(#cfiwv-arrow)"><title>${xmlEscape(edge.label ?? edge.kind)}</title></line>`,
        );
    }
    for (const node of nodes) {
        const box = boxOf.get(node.id);
        if (!box) continue;
        const location = node.file ? `${node.file}${node.line !== undefined ? `:${node.line}` : ''}` : undefined;
        const fill = node.focus ? '#fff3cd' : '#eef4fb';
        const stroke = node.focus ? '#c8960c' : '#7a9cc6';
        parts.push(`<g data-node-id="${xmlEscape(node.id)}">`);
        parts.push(`<title>${xmlEscape(location ? `${node.id} (${location})` : node.id)}</title>`);
        parts.push(`<rect x="${box.x}" y="${box.y}" width="${NODE_W}" height="${NODE_H}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>`);
        parts.push(`<text x="${box.x + NODE_W / 2}" y="${box.y + (location ? 20 : 28)}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="13" fill="#263238">${xmlEscape(ellipsize(node.label, 24))}</text>`);
        if (location) {
            parts.push(`<text x="${box.x + NODE_W / 2}" y="${box.y + 36}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="10" fill="#607d8b">${xmlEscape(ellipsize(location, 30))}</text>`);
        }
        parts.push('</g>');
    }
    parts.push('</svg>');
    return `${parts.join('\n')}\n`;
}

/** `cfiwv map size-probe` — source-file census → size tier + L2/L1/L0/edge guardrails. */
function cmdMapSizeProbe(root: string, args: ParsedArgs): number {
    const outcome = probeSize(root);
    if (!outcome.ok) {
        log(`map size-probe: ${outcome.reason}`);
        return 2;
    }
    log(has(args, 'json') ? JSON.stringify(outcome.result, null, 2) : formatSizeProbe(outcome.result));
    return 0;
}

/** `cfiwv map diff` — structural diff of two maps. A report, never a verdict: exit 0. */
function cmdMapDiff(root: string, args: ParsedArgs): number {
    const [oldArg, newArg] = args.rest;
    if (!oldArg || !newArg) {
        fail('usage: cfiwv map diff <old.yaml> <new.yaml> [--json]');
    }
    const resolve = (file: string): string => (path.isAbsolute(file) ? file : path.resolve(root, file));
    const outcome = diffMapFiles(resolve(oldArg), resolve(newArg));
    if (!outcome.ok) {
        log(`map diff: ${outcome.reason}`);
        return 2;
    }
    log(has(args, 'json') ? JSON.stringify(outcome.result, null, 2) : formatMapDiff(outcome.result));
    return 0;
}

/** `cfiwv map model-dump` — the exact CanvasModel the panel would post, without VS Code. */
function cmdMapModelDump(root: string, args: ParsedArgs): number {
    const raw = flag(args, 'level');
    const level = raw === undefined ? 0 : Number(raw);
    if (!Number.isInteger(level) || level < 0 || level > 2) {
        fail(`--level must be 0, 1 or 2 (got ${raw})`);
    }
    const compact = has(args, 'compact');
    const group = flag(args, 'group')?.replace(/^group:/, '');
    if (has(args, 'group') && !group) fail('--group 需要父组 id');
    const outcome = dumpCanvasModel(root, level, group, { compact });
    if (!outcome.ok) {
        log(`map model-dump: ${outcome.reason}`);
        return 2;
    }
    const { model } = outcome;
    const text = compact ? JSON.stringify({
        level, parentGroupId: model.parentGroupId, stats: model.stats,
        nodes: model.nodes.map(({ sym, label, band, file, line, note, description, evidenceKind }) =>
            ({ sym, label, band: band?.id, file, line, note, description, evidenceKind })),
        edges: model.edges.map(({ from, to, label, kind, n, evidence, rationale }) =>
            ({ from, to, label, kind, n, evidence, rationale })),
    }) : JSON.stringify(model, null, 2);
    const out = flag(args, 'out');
    if (!out) {
        log(text);
        return 0;
    }
    const file = path.isAbsolute(out) ? out : path.resolve(root, out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
    log(`wrote ${file}  (${outcome.model.nodes.length} nodes, ${outcome.model.edges.length} edges, level ${level})`);
    return 0;
}

/** `cfiwv map bands-suggest` — L2 rank → band draft. Prints a draft; never edits the map. */
function cmdMapBandsSuggest(root: string, args: ParsedArgs): number {
    const options: { bands?: number; assemblyRoot?: string[]; noAssemblyRoot?: boolean; writeSuggestion?: string } = {};
    const bandsRaw = flag(args, 'bands');
    if (bandsRaw !== undefined) {
        const bands = Number(bandsRaw);
        if (!Number.isInteger(bands) || bands < 1) {
            fail(`--bands needs a positive integer (got ${bandsRaw})`);
        }
        options.bands = bands;
    }
    const assemblyRoots = allFlags(args, 'assembly-root') ?? [];
    if (assemblyRoots.length > 0) {
        options.assemblyRoot = assemblyRoots;
    }
    if (has(args, 'no-assembly-root')) {
        options.noAssemblyRoot = true;
    }
    const suggestFile = flag(args, 'write-suggestion');
    if (suggestFile !== undefined) {
        options.writeSuggestion = path.isAbsolute(suggestFile) ? suggestFile : path.resolve(root, suggestFile);
    }
    const outcome = suggestBands(root, options);
    if (!outcome.ok) {
        log(`map bands-suggest: ${outcome.reason}`);
        return 2;
    }
    log(has(args, 'json') ? JSON.stringify(outcome.report, null, 2) : formatBandsSuggest(outcome.report));
    return 0;
}

/** `cfiwv map vocab-probe` — the target repo's own words as a module-name candidate pool. */
function cmdMapVocabProbe(root: string, args: ParsedArgs): number {
    const options: { max?: number; maxFiles?: number; maxScan?: number; maxScanBytes?: number; timeBudgetMs?: number } = {};
    const numerics: Array<[string, 'max' | 'maxFiles' | 'maxScan' | 'maxScanBytes' | 'timeBudgetMs']> = [
        ['max', 'max'],
        ['max-files', 'maxFiles'],
        ['max-scan', 'maxScan'],
        ['max-scan-bytes', 'maxScanBytes'],
        ['time-budget', 'timeBudgetMs'],
    ];
    for (const [name, key] of numerics) {
        const raw = flag(args, name);
        if (raw === undefined) continue;
        const value = Number(raw);
        if (!Number.isFinite(value) || value <= 0) {
            fail(`--${name} needs a positive number (got ${raw})`);
        }
        options[key] = value;
    }
    const outcome = probeVocab(root, options);
    if (!outcome.ok) {
        log(`map vocab-probe: ${outcome.reason}`);
        return 2;
    }
    log(has(args, 'json') ? JSON.stringify(outcome.report, null, 2) : formatVocabProbe(outcome.report));
    return 0;
}

async function cmdModules(root: string, args: ParsedArgs): Promise<number> {
    if (args.sub !== 'suggest') {
        fail('usage: cfiwv modules suggest [--root DIR]');
    }
    const cfg = readConfig(root);
    const paths = workspacePaths(root);
    if (fs.existsSync(paths.modulesFile) && !has(args, 'force')) {
        fail(`${paths.modulesFile} already exists (use --force to overwrite the suggestion draft)`);
    }
    // Suggesting is a read: never leave a half-written draft on disk by accident.
    // Suggesting modules needs the directory graph, not the reduced IR.
    const facts = await buildFacts({
        root,
        support: cppStatic,
        subject: path.basename(root),
        collect: collectOptions(args, cfg),
        paths: parserPaths(),
    });
    const doc = suggestModules(facts.graph, { maxModules: cfg.budgets?.maxModules });
    const target = paths.modulesSuggestFile;
    if (!has(args, 'write')) {
        log(`dry-run: ${doc.modules.length} modules suggested; add --write to create ${target}`);
        for (const module of doc.modules) {
            log(`  - ${module.id}: ${module.title}`);
        }
        return 0;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, yaml.dump(doc, { lineWidth: 120, noRefs: true }), 'utf8');
    log(`wrote ${target}  (${doc.modules.length} modules suggested)`);
    log(`review it, then move it to ${paths.modulesFile} and write each module's responsibility.`);
    return 0;
}

async function cmdCheck(root: string, args: ParsedArgs): Promise<number> {
    const result = await loadFacts(root, args, has(args, 'refresh'));
    const ir = result.ir;
    const diagnostics: Array<{ code: string; severity: 'error' | 'warn' | 'info'; message: string }> = [];

    if (!result.modules) {
        diagnostics.push({
            code: 'W-NO-MODULE-MAP',
            severity: 'warn',
            message: '.cfiwv/modules.yaml is missing — W/I layers cannot be drawn',
        });
    }
    if (ir.unknowns.length === 0) {
        diagnostics.push({ code: 'IR-NO-UNKNOWNS', severity: 'warn', message: 'IR has no unknowns; that usually means the analysis was not honest' });
    }
    const nodeIds = new Set(ir.nodes.map((n) => n.id));
    let dangling = 0;
    let noEvidence = 0;
    for (const edge of ir.edges) {
        if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
            dangling++;
        }
        if (!edge.evidence) {
            noEvidence++;
        }
    }
    if (dangling) {
        diagnostics.push({ code: 'IR-EDGE-DANGLING', severity: 'error', message: `${dangling} edges reference nodes that are not in the IR` });
    }
    if (noEvidence) {
        diagnostics.push({ code: 'IR-EDGE-NO-EVIDENCE', severity: 'error', message: `${noEvidence} edges have no evidence label` });
    }
    const stats = ir.stats;
    const uncertainShare = stats.calls ? stats.uncertain / stats.calls : 0;
    if (uncertainShare > 0.5) {
        diagnostics.push({
            code: 'F-GENERIC-OVERFLOW',
            severity: 'warn',
            message: `${Math.round(uncertainShare * 100)}% of call edges are needs-review — expect a noisy F layer`,
        });
    }
    if (stats.errors > 0) {
        diagnostics.push({ code: 'PARSE-INCOMPLETE', severity: 'info', message: `${stats.errors} files were only partially parsed (macro heavy headers)` });
    }

    for (const warning of result.build?.warnings ?? []) {
        diagnostics.push({ code: warning.code, severity: warning.severity, message: warning.detail });
    }

    const strict = has(args, 'strict');
    let errors = 0;
    if (has(args, 'json')) {
        log(JSON.stringify({ root, diagnostics, stats }, null, 2));
    } else {
        if (!diagnostics.length) {
            log('ok: no diagnostics');
        }
        for (const d of diagnostics) {
            log(`${d.severity.toUpperCase().padEnd(5)} ${d.code.padEnd(22)} ${d.message}`);
        }
        log('');
        summarize(ir, result.elapsedMs, result.fromCache, result.build, result.ignored);
    }
    errors = diagnostics.filter((d) => d.severity === 'error' || (strict && d.severity === 'warn')).length;
    return errors ? 1 : 0;
}

/** Browser used by canvas-shot / smoke; report it during preflight so nobody discovers it late. */
function findBrowserForDoctor(): string | undefined {
    const env = process.env.CHROME || process.env.EDGE_PATH;
    if (env) return env;
    const candidates = [
        '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe',
        '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/google-chrome',
    ];
    return candidates.find((candidate) => fs.existsSync(candidate));
}

async function cmdDoctor(root: string): Promise<number> {
    const paths = workspacePaths(root);
    const cfg = readConfig(root);
    const cache = loadGraphCache(paths);
    const dot = spawnSync(process.env.CFIWV_DOT || 'dot', ['-V'], { encoding: 'utf8' });
    const git = gitStatus(root);
    const browser = findBrowserForDoctor();
    const groupsFile = path.join(root, '.cfiwv', 'groups.yaml');
    const headMap = gitExecRaw(root, ['show', 'HEAD:.cfiwv/groups.yaml']);
    log(`root         ${root}`);
    log(`node         ${process.version}`);
    log(`graphviz     ${dot.status === 0 ? (dot.stderr || dot.stdout).trim() : 'missing (--format svg falls back to the built-in layered renderer)'}`);
    log(`browser      ${browser ?? 'none (canvas-shot / smoke need CHROME or Edge)'}`);
    log(`cache        ${fs.existsSync(paths.graphFile) ? `${fs.statSync(paths.graphFile).size} bytes · ${cache?.generatedAt ?? 'unreadable'}` : 'none (run cfiwv index)'}`);
    log(`parsed cache ${fs.existsSync(paths.parsedFile) ? `${fs.statSync(paths.parsedFile).size} bytes` : 'none (next build is cold)'}`);
    log(`git          ${describeGit(root)}`);
    if (git && git.dirty.length > 0) {
        const shown = git.dirty.slice(0, 8).join(', ');
        log(`dirty        ${git.dirty.length} path(s)${git.dirty.length > 8 ? ' …' : ''}: ${shown}`);
    }
    if (!fs.existsSync(groupsFile)) {
        log(`map          missing in worktree${headMap ? ' — HEAD has .cfiwv/groups.yaml (deleted/renamed? restore or redraw first)' : ''}`);
    } else {
        try {
            const doc = loadMapDoc(root).doc;
            const l1 = doc.groups.filter((g) => g.level === 1).length;
            const l2 = doc.groups.filter((g) => g.level === 2).length;
            const baseline = (doc as { verified_at?: unknown }).verified_at ? 'stamped' : 'unstamped (map check --stamp after review+commit)';
            log(`map          groups.yaml: ${l2} L2 · ${l1} L1 · ${doc.nodes.length} L0 · ${doc.edges.length} edges · ${baseline}${headMap ? '' : ' · not in HEAD yet'}`);
        } catch {
            log('map          groups.yaml unreadable (broken YAML?)');
        }
    }
    try {
        const positions = Object.keys(loadLayout(root).positions).length;
        const hasView = fs.existsSync(path.join(root, '.cfiwv', 'local', 'view.json'));
        const hasSelection = fs.existsSync(path.join(root, '.cfiwv', 'local', 'ai-selection.json'));
        log(`local        layout ${positions} keys · view ${hasView ? 'yes' : 'no'} · ai-selection ${hasSelection ? 'yes' : 'no'}（.cfiwv/local/，gitignored；本机画布状态）`);
    } catch {
        log('local        unreadable (ignored)');
    }
    log(`aliases      ${loadAliases(root).table.size} alias(es)`);
    log(`modules      ${fs.existsSync(paths.modulesFile) ? paths.modulesFile : 'missing (W layer refused)'}`);
    log(`config       ${JSON.stringify(cfg)}`);
    log(`trails dir   ${fs.existsSync(paths.trailsDir) ? paths.trailsDir : 'none yet'}`);
    log(`parsers      ${fs.existsSync(path.join(extensionRoot(), 'out', 'parsers')) ? 'out/parsers/ present' : 'missing — run npm run build'}`);
    try {
        const levels = [1, 2, 3].map((level) => loadModelAt(root, level).nodes.length);
        log(`levels       L1 ${levels[0]} · L2 ${levels[1]}${levels[1] === 0 ? '（L2 即框架层）' : ''}`);
    } catch {
        log('levels       unreadable (groups.yaml broken?)');
    }
    const staticFile = path.join(root, '.cfiwv', 'static', 'callgraph.json');
    if (!fs.existsSync(staticFile)) {
        log('static       none (run `npm run static`; explain then gets implementation evidence)');
    } else {
        try {
            const doc = JSON.parse(fs.readFileSync(staticFile, 'utf8')) as { head?: string };
            const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
            const stale = doc.head && head && doc.head !== head;
            log(`static       ${path.relative(root, staticFile)}${stale ? ' (stale vs HEAD)' : ''}`);
        } catch {
            log('static       unreadable');
        }
    }
    return 0;
}

/** The L0 canvas model (the same one the canvas host builds), for explain/verify. */
function loadL0Model(root: string) {
    const doc = loadMapDoc(root).doc;
    return buildCanvasModel({
        groups: doc.groups,
        nodes: doc.nodes,
        edges: doc.edges,
        symbols: doc.symbols,
        layout: {},
        level: 0,
        parentGroupId: undefined,
    });
}

function cmdStatic(root: string, args: ParsedArgs): number {
    const out = path.resolve(root, flag(args, 'out') ?? path.join('.cfiwv', 'static', 'callgraph.json'));
    const extractor = path.join(extensionRoot(), 'tools', 'extract-calls.js');
    const run = spawnSync(process.execPath, [extractor, root, out], { stdio: 'inherit' });
    if (run.status !== 0) {
        process.stderr.write('cfiwv: static extraction failed (requires a TypeScript compiler API; see tools/extract-calls.js)\n');
        return 1;
    }
    log(`static graph written to ${path.relative(root, out)}`);
    return 0;
}

function loadModelAt(root: string, level: number) {
    const doc = loadMapDoc(root).doc;
    return buildCanvasModel({
        groups: doc.groups,
        nodes: doc.nodes,
        edges: doc.edges,
        symbols: doc.symbols,
        layout: {},
        level,
        parentGroupId: undefined,
    });
}

type SceneIssueLike = {
    code?: string;
    rule?: string;
    severity?: string;
    sceneId?: string;
    detail: string;
    beatIndex?: number;
    frameIndex?: number;
    stepIndex?: number;
    line?: number;
};

type SceneSummary = {
    id: string;
    title: string;
    subtitle?: string;
    steps: number;
    frames: number;
    intervalMs: number;
};

function sceneIssueWhere(issue: SceneIssueLike): string {
    return [
        issue.sceneId,
        issue.beatIndex != null ? `#${issue.beatIndex + 1}` : '',
        issue.frameIndex != null ? `[frame ${issue.frameIndex + 1}]` : '',
        issue.stepIndex != null ? `#${issue.stepIndex + 1}` : '',
        issue.line != null ? `:${issue.line}` : '',
    ]
        .filter((part) => part !== undefined && part !== '')
        .join('');
}

/** Scenes whichever schema wrote them, already upgraded to the v2 player contract. */
function loadPlayScenes(root: string): { schema: string; scenes: PlayScene[]; issues: SceneIssueLike[] } {
    const model = loadL0Model(root);
    const loadedV2 = loadScenes2(root);
    if (isScenesV2(loadedV2.doc)) {
        const validated = validateScenes2(model, loadedV2.doc);
        return { schema: 'cfiwv-scenes/2', scenes: validated.scenes, issues: validated.issues as SceneIssueLike[] };
    }
    const loadedV1 = loadScenes(root);
    const validated = validateScenes(model, loadedV1.doc);
    return {
        schema: 'cfiwv-scenes/1',
        scenes: validated.scenes.map((scene) => fromV1(scene, DEFAULT_INTERVAL_MS)),
        issues: validated.issues as SceneIssueLike[],
    };
}

function cmdViewCheck(root: string, args: ParsedArgs): number {
    const loadedViews = loadViews(root);
    const loadedPlay = loadPlayScenes(root);
    const levelModels: Partial<Record<0 | 1 | 2, ReturnType<typeof loadModelAt>>> = {};
    const first = validateViews(levelModels, loadedViews.doc);
    for (const level of [0, 1, 2] as const) {
        if (!first.views.some((view) => view.level === level)) continue;
        try {
            levelModels[level] = loadModelAt(root, level);
        } catch {
            /* model missing: validateViews already warns VIEW-NO-MODEL */
        }
    }
    const report = validateViews(levelModels, loadedViews.doc);
    const issues = [
        ...(loadedViews.error ? [{ code: 'VIEWS-YAML', severity: 'error' as const, detail: loadedViews.error.detail }] : []),
        ...(loadedViews.issues ?? []),
        // A broken include composition also invalidates the views/models this command reads.
        ...includeIssues(root, 'view check'),
        ...report.issues,
        ...checkSceneViews(loadedPlay.scenes, report.views),
    ];
    const errors = issues.filter((item) => item.severity === 'error');
    if (args.flags.has('json')) {
        log(JSON.stringify({ views: report.views, rejected: report.rejected, issues }, null, 2));
        return errors.length > 0 ? 1 : 0;
    }
    if (report.views.length === 0) {
        log('no views — author .cfiwv/views.yaml (see docs/scenes.md)');
    }
    for (const view of report.views) {
        log(`${view.id.padEnd(28)} L${view.level} ${view.kind.padEnd(10)} ${view.nodes.length} node(s)  ${view.title}`);
    }
    for (const item of issues) {
        log(`${item.severity === 'error' ? 'ERR ' : 'WARN'} ${(item.code || '').padEnd(24)} ${item.detail}`);
    }
    return errors.length > 0 ? 1 : 0;
}

function cmdViewFromFrame(root: string, args: ParsedArgs): number {
    const sceneId = flag(args, 'scene');
    if (!sceneId) {
        fail('view from-frame needs --scene ID (cfiwv view list shows them)');
    }
    const stepArg = flag(args, 'step');
    if (stepArg === undefined) {
        fail('view from-frame needs --step N (1-based; cfiwv view list shows the count)');
    }
    const loaded = loadPlayScenes(root);
    const scene = loaded.scenes.find((entry) => entry.id === sceneId);
    if (!scene) {
        fail(`scene ${sceneId} not found`);
    }
    const stepNumber = Number(stepArg);
    if (!Number.isInteger(stepNumber) || stepNumber < 1 || stepNumber > scene.steps.length) {
        fail(`--step must be 1..${scene.steps.length} (got ${stepArg})`);
    }
    const stepIndex = stepNumber - 1;
    const step = scene.steps[stepIndex];
    const model = loadModelAt(root, step.level);
    const kindArg = flag(args, 'view');
    if (kindArg !== undefined && !(VIEW_DEF_KINDS as readonly string[]).includes(kindArg)) {
        fail(`--view must be swimlane|sequence|callflow|framework (got ${kindArg})`);
    }
    if (kindArg === 'framework' && step.level !== 2) {
        fail('--view framework 只能用在 L2 模块层的步骤上（L0/L1 请用 callflow/sequence/swimlane）');
    }
    const loadedViews = loadViews(root);
    const rawViews = loadedViews.doc && typeof loadedViews.doc === 'object'
        ? ((loadedViews.doc as { views?: Array<{ id?: unknown }> }).views || [])
        : [];
    const takenIds = rawViews.map((entry) => (entry && typeof entry.id === 'string' ? entry.id : '')).filter(Boolean);
    const baseId = flag(args, 'id');
    const viewId = baseId !== undefined
        ? uniqueViewId(takenIds, sanitizeViewId(baseId))
        : nextFrameViewId(scene, step.frameId, kindArg ?? '', takenIds);
    const result = buildFrameView(scene, stepIndex, model, {
        id: viewId,
        ...(kindArg !== undefined ? { kind: kindArg as Parameters<typeof buildFrameView>[3]['kind'] } : {}),
        ...(flag(args, 'title') !== undefined ? { title: flag(args, 'title') as string } : {}),
    });
    for (const issue of result.issues) {
        process.stderr.write(`cfiwv: ${issue.severity} ${issue.code}: ${issue.detail}\n`);
    }
    if (!result.view || result.issues.some((issue) => issue.severity === 'error')) {
        return 1;
    }
    // A view the validator would reject must never reach views.yaml.
    const single = validateViews(
        { [step.level]: model } as Partial<Record<0 | 1 | 2, ReturnType<typeof loadModelAt>>>,
        { schema: VIEWS_SCHEMA, views: [result.view] }
    );
    const singleErrors = single.issues.filter((entry) => entry.severity === 'error');
    if (singleErrors.length > 0) {
        for (const entry of singleErrors) {
            process.stderr.write(`cfiwv: error ${entry.code}: ${entry.detail}\n`);
        }
        process.stderr.write('cfiwv: the view would be rejected by `cfiwv view check`; nothing was written\n');
        return 1;
    }
    const text = viewYaml(result.view);
    if (!has(args, 'write')) {
        log(text);
        process.stderr.write(`cfiwv: dry run — pass --write to append "${result.view.id}" to .cfiwv/views.yaml\n`);
        return 0;
    }
    const written = appendView(root, result.view);
    if (!written.written) {
        process.stderr.write(`cfiwv: ${written.error}\n`);
        return 1;
    }
    process.stderr.write(`cfiwv: appended view ${result.view.id} to ${path.relative(root, written.path)}\n`);
    const allViews = loadViews(root).doc;
    const wanted = new Set(
        ((allViews as { views?: Array<{ level?: unknown }> }).views || []).map((entry) => entry.level)
    );
    const models: Partial<Record<0 | 1 | 2, ReturnType<typeof loadModelAt>>> = {};
    for (const lv of [0, 1, 2] as const) {
        if (wanted.has(lv)) {
            models[lv] = loadModelAt(root, lv);
        }
    }
    const checked = validateViews(models, allViews);
    for (const issue of checked.issues) {
        process.stderr.write(`cfiwv: ${issue.severity} ${issue.code}: ${issue.detail}\n`);
    }
    if (checked.issues.some((issue) => issue.severity === 'error')) {
        process.stderr.write(`cfiwv: view ${result.view.id} is already appended to views.yaml — fix it in place or delete the entry\n`);
        return 1;
    }
    return 0;
}

function cmdViewMigrate(root: string, args: ParsedArgs): number {
    const loaded = loadScenes2(root);
    if (!isScenesV2(loaded.doc)) {
        fail('view migrate 需要 cfiwv-scenes/2 的 scenes.yaml（先跑 cfiwv scene verify）');
    }
    if (loaded.error) {
        process.stderr.write(`cfiwv: ${loaded.error.detail}\n`);
        return 1;
    }
    const sceneId = flag(args, 'scene');
    const stepArg = flag(args, 'step');
    const all = has(args, 'all');
    const write = has(args, 'write');
    if (all && sceneId) {
        fail('view migrate: --all 和 --scene 只能选一个');
    }
    if (!all && !sceneId) {
        fail('view migrate needs --scene ID [--step N] or --all');
    }
    if (stepArg !== undefined && !sceneId) {
        fail('view migrate: --step 需要配合 --scene（先缩小到一个场景）');
    }
    const l0 = loadModelAt(root, 0);
    const validated = validateScenes2(l0, loaded.doc);
    const sceneIssues = validated.issues.filter((issue) => issue.severity === 'error');
    for (const issue of validated.issues) {
        if (issue.severity === 'error') {
            process.stderr.write(`cfiwv: error ${issue.code}: ${issue.detail}\n`);
        }
    }
    if (sceneId && !validated.scenes.some((scene) => scene.id === sceneId)) {
        fail(`scene ${sceneId} not found (cfiwv view list shows the ids)`);
    }
    const models = new Map<number, ReturnType<typeof loadModelAt>>();
    const modelAt = (level: number) => {
        if (!models.has(level)) {
            models.set(level, loadModelAt(root, level));
        }
        return models.get(level) as ReturnType<typeof loadModelAt>;
    };
    const loadedViews = loadViews(root);
    const existingViews = loadedViews.doc && typeof loadedViews.doc === 'object'
        ? (((loadedViews.doc as { views?: unknown }).views) || [])
              .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
              .map((entry) => entry as unknown as { id?: unknown; level?: unknown; kind?: unknown; nodes?: unknown; edges?: unknown })
        : [];
    const existingIds = existingViews
        .map((entry) => (typeof entry.id === 'string' ? entry.id : ''))
        .filter(Boolean);
    const plan = planMigrations(loaded.doc, validated.scenes, modelAt, {
        ids: existingIds,
        views: existingViews as never,
    });
    let items = plan.items;
    if (sceneId) {
        const scene = validated.scenes.find((entry) => entry.id === sceneId);
        const stepCount = scene ? scene.steps.length : 0;
        if (stepArg !== undefined) {
            const stepNumber = Number(stepArg);
            if (!Number.isInteger(stepNumber) || stepNumber < 1 || stepNumber > stepCount) {
                fail(`--step must be 1..${stepCount} (got ${stepArg})`);
            }
            items = items.filter((item) => item.ref.stepIndex === stepNumber - 1);
        }
        items = items.filter((item) => item.ref.sceneId === sceneId);
    }
    for (const issue of plan.issues) {
        process.stderr.write(`cfiwv: ${issue.severity} ${issue.code}: ${issue.detail}\n`);
    }
    if (items.length === 0) {
        log('nothing to migrate: 指定范围里没有内联画法（step.view 已经是图 id，或者场景里还没有 view）');
        return 0;
    }
    const broken = items.filter((item) => item.issues.some((issue) => issue.severity === 'error'));
    if (broken.length > 0) {
        for (const item of broken) {
            for (const issue of item.issues) {
                process.stderr.write(
                    `cfiwv: ${issue.severity} ${issue.code}: ${item.ref.sceneId}[step ${item.ref.stepIndex + 1}] ${issue.detail}\n`
                );
            }
        }
        process.stderr.write(
            `cfiwv: 有 ${broken.length} 个目标还不能成为合法图，一个文件都没有写（先修数据，或去掉 --write 看 dry run）\n`
        );
        return 1;
    }
    if (write && sceneIssues.length > 0) {
        process.stderr.write('cfiwv: scenes.yaml 还有 error，--write 已拒绝（先跑 cfiwv scene verify 修干净）\n');
        return 1;
    }
    for (const item of items) {
        for (const issue of item.issues) {
            process.stderr.write(`cfiwv: ${issue.severity} ${issue.code}: ${issue.detail}\n`);
        }
        if (!item.view) {
            process.stderr.write(`cfiwv: 跳过 ${item.ref.sceneId}[step ${item.ref.stepIndex + 1}]（这一帧还不能成图）\n`);
            continue;
        }
        const note = item.reuse ? '（复用已有图，只改引用）' : '';
        log(`${item.ref.sceneId}[step ${item.ref.stepIndex + 1}]  view: ${item.from} -> ${item.view.id}${note}`);
        if (!write) {
            if (!item.reuse) log(item.yaml ?? '');
            continue;
        }
        if (!item.reuse) {
            const appended = appendView(root, item.view);
            if (!appended.written) {
                process.stderr.write(`cfiwv: ${appended.error}\n`);
                process.stderr.write('cfiwv: 追加失败，已停止（scenes.yaml 没有改动）\n');
                return 1;
            }
            process.stderr.write(`cfiwv: appended view ${item.view.id}, scenes step now references it\n`);
        }
        loaded.doc = replaceStepView(loaded.doc, item.ref.sceneId, item.ref.stepIndex, item.view.id);
    }
    if (!write) {
        process.stderr.write('cfiwv: dry run — pass --write to append the views and rewrite scenes.yaml\n');
        return 0;
    }
    const viewsFile = viewsPath(root);
    const viewsBackup = (() => {
        try {
            return fs.readFileSync(viewsFile, 'utf8');
        } catch {
            return '';
        }
    })();
    const written = writeScenesYaml(root, loaded.doc);
    if (!written.written) {
        process.stderr.write(`cfiwv: ${written.error}\n`);
        if (viewsBackup) {
            try {
                fs.writeFileSync(viewsFile, viewsBackup, 'utf8');
                process.stderr.write('cfiwv: views.yaml 已回滚（scenes.yaml 没有改动）\n');
            } catch {
                process.stderr.write('cfiwv: 回滚 views.yaml 也失败了，请检查文件权限\n');
            }
        }
        return 1;
    }
    process.stderr.write(`cfiwv: rewrote ${path.relative(root, written.path)}\n`);
    const reloadedViews = loadViews(root);
    const report = validateViews(
        { 0: modelAt(0), 1: modelAt(1), 2: modelAt(2) },
        reloadedViews.doc
    );
    let bad = 0;
    for (const issue of report.issues) {
        process.stderr.write(`cfiwv: ${issue.severity} ${issue.code}: ${issue.detail}\n`);
        if (issue.severity === 'error') {
            bad += 1;
        }
    }
    const sceneReport = checkSceneViews(loadPlayScenes(root).scenes, report.views);
    for (const issue of sceneReport) {
        process.stderr.write(`cfiwv: ${issue.severity} ${issue.code}: ${issue.detail}\n`);
        if (issue.severity === 'error') {
            bad += 1;
        }
    }
    return bad > 0 ? 1 : 0;
}

function cmdView(root: string, args: ParsedArgs): number {
    if (args.sub === 'help' || has(args, 'help')) {
        log(VIEW_USAGE.trim());
        return 0;
    }
    const loaded = loadPlayScenes(root);
    if (args.sub === 'check') {
        return cmdViewCheck(root, args);
    }
    if (args.sub === 'from-frame') {
        return cmdViewFromFrame(root, args);
    }
    if (args.sub === 'migrate') {
        return cmdViewMigrate(root, args);
    }
    if (args.sub === 'list') {
        if (has(args, 'json')) {
            log(JSON.stringify({
                schema: loaded.schema,
                scenes: loaded.scenes.map((scene) => ({
                    id: scene.id,
                    title: scene.title,
                    frames: scene.frames,
                    steps: scene.steps.length,
                    intervalMs: scene.intervalMs,
                })),
                issues: loaded.issues,
            }, null, 2));
            return 0;
        }
        if (loaded.scenes.length === 0) {
            log('no scenes — author .cfiwv/scenes.yaml (cfiwv scene list)');
            return 0;
        }
        for (const scene of loaded.scenes) {
            log(`${scene.id.padEnd(24)} ${scene.title}  (${scene.steps.length} steps · ${scene.frames.length} frames)`);
            for (const frame of scene.frames) {
                const title = frame.title ? `  ${frame.title}` : '';
                log(`  ${frame.id.padEnd(20)} L${frame.level}  ${frame.count} step(s)${title}`);
            }
        }
        for (const issue of loaded.issues) {
            log(`${(issue.severity || 'error').toUpperCase().padEnd(5)} ${sceneIssueWhere(issue).padEnd(28)} ${issue.code} ${issue.detail}`);
        }
        return 0;
    }

    if (args.sub !== 'render') {
        process.stderr.write('usage: cfiwv view check | cfiwv view list | cfiwv view render --scene ID --step N [--view KIND] | cfiwv view from-frame --scene ID --step N [--view KIND] [--write] | cfiwv view migrate [--scene ID [--step N] | --all] [--write]\n');
        return 2;
    }
    const sceneId = flag(args, 'scene');
    if (!sceneId) {
        fail('view render needs --scene ID (cfiwv view list shows them)');
    }
    const scene = loaded.scenes.find((entry) => entry.id === sceneId);
    if (!scene) {
        fail(`scene ${sceneId} not found`);
    }
    const stepArg = flag(args, 'step');
    if (stepArg === undefined) {
        fail('view render needs --step N (1-based, cfiwv view list shows the count)');
    }
    const stepNumber = Number(stepArg);
    if (!Number.isInteger(stepNumber) || stepNumber < 1 || stepNumber > scene.steps.length) {
        fail(`--step must be 1..${scene.steps.length} (got ${stepArg})`);
    }
    const kindArg = flag(args, 'view') ?? 'swimlane';
    if (!isViewKind(kindArg)) {
        fail(`--view must be swimlane|sequence|callflow (got ${kindArg})`);
    }
    const format = flag(args, 'format') ?? 'mermaid';
    if (format !== 'mermaid' && format !== 'json') {
        fail(`--format must be mermaid|json (got ${format})`);
    }

    const step = scene.steps[stepNumber - 1];
    const model = loadModelAt(root, step.level);
    const spec = projectStep(model, step, kindArg);
    const text = format === 'json' ? JSON.stringify(spec, null, 2) : renderMermaid(spec);
    const out = flag(args, 'out');
    if (out) {
        const target = path.resolve(root, out);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${text}\n`, 'utf8');
        process.stderr.write(`cfiwv: wrote ${path.relative(root, target)}\n`);
    }
    log(text);
    for (const issue of spec.issues) {
        process.stderr.write(`cfiwv: ${issue.severity} ${issue.code}: ${issue.detail}\n`);
    }
    return 0;
}

function codeMapContext(root: string) {
    const doc = loadMapDoc(root).doc;
    const groupIds = doc.groups.filter((group) => group.level === 2).map((group) => group.id);
    const titles = new Map(doc.groups.map((group) => [group.id, group.title]));
    const byId = new Map(doc.groups.map((group) => [group.id, group]));
    // The drawn design travels into the stub header: an L2 module's duty / interfaces /
    // non-goals, plus the contract of every L1 component under it.
    const docs = new Map<string, CodeMapModuleDoc>();
    for (const group of doc.groups) {
        if (group.level !== 2) {
            continue;
        }
        const components = group.members
            .filter((ref) => isGroupRef(ref))
            .map((ref) => byId.get(groupRefId(ref)))
            .filter((child): child is GroupBox => child !== undefined)
            .map((child) => ({ title: child.title, ...(child.contract ? { contract: child.contract } : {}) }));
        const entry: CodeMapModuleDoc = {};
        if (group.description) entry.description = group.description;
        if (group.interfaces) entry.interfaces = group.interfaces;
        if (group.nonGoals) entry.nonGoals = group.nonGoals;
        if (components.length > 0) entry.components = components;
        if (Object.keys(entry).length > 0) {
            docs.set(group.id, entry);
        }
    }
    const loaded = loadCodeMap(root);
    const report = validateCodeMap(root, loaded.doc, groupIds);
    if (loaded.error) report.issues = [loaded.error];
    return { report, titles, docs, loaded };
}

function printCodeMapIssues(report: ReturnType<typeof validateCodeMap>): void {
    for (const issue of report.issues) {
        log(`${issue.severity === 'error' ? 'ERR ' : 'WARN'} ${issue.code}: ${issue.detail}`);
    }
}

function cmdCodeMap(root: string, args: ParsedArgs): number {
    refuseBrokenIncludes(root, 'code map');
    const { report, titles, docs } = codeMapContext(root);
    if (args.sub === 'scaffold') {
        const langArg = flag(args, 'lang');
        const lang = isScaffoldLang(langArg) ? langArg : undefined;
        const plan = planScaffold(root, report, { lang, titles, docs });
        const write = has(args, 'write');
        const result = applyScaffold(root, plan, write);
        const ok = report.ok && !result.issues.some((issue) => issue.severity === 'error');
        if (has(args, 'json')) {
            log(JSON.stringify({ ok, write, created: result.created, skipped: result.skipped, issues: result.issues }, null, 2));
            return ok ? 0 : 1;
        }
        printCodeMapIssues({ ...report, issues: result.issues });
        if (!ok) return 1;
        if (result.created.length === 0) {
            log('nothing to create — the tree already matches the code map');
            return report.ok ? 0 : 1;
        }
        for (const entry of result.created) {
            log(`${write ? 'create' : 'would create'}  ${entry}`);
        }
        if (result.skipped.length > 0) {
            log(`${result.skipped.length} path(s) already exist (kept)`);
        }
        if (!write) {
            log('');
            log('dry run: pass --write to create these paths (existing files are never overwritten)');
        }
        return report.ok ? 0 : 1;
    }
    if (has(args, 'json')) {
        log(JSON.stringify({ ok: report.ok, modules: report.modules.length, dirs: report.dirs.length, issues: report.issues }, null, 2));
        return report.ok ? 0 : 1;
    }
    printCodeMapIssues(report);
    if (report.ok) {
        const errors = report.issues.filter((issue) => issue.severity === 'error').length;
        log(`ok: ${report.modules.length} module(s) · ${report.dirs.length} layout dir(s)${report.issues.length > errors ? ` · ${report.issues.length - errors} warning` : ''}`);
    }
    return report.ok ? 0 : 1;
}

function cmdAi(root: string, args: ParsedArgs): number {
    if (args.sub !== 'session') {
        process.stderr.write('usage: cfiwv ai session start|show|update|pause|complete [--root DIR] [--write] [--json]\n');
        return 2;
    }
    const action = args.rest[0] || 'show';
    if (!['start', 'show', 'update', 'pause', 'complete'].includes(action)) {
        process.stderr.write('usage: cfiwv ai session start|show|update|pause|complete [--root DIR] [--write] [--json]\n');
        return 2;
    }
    if (action === 'start') {
        const goal = flag(args, 'goal');
        if (!goal || !goal.trim()) fail('ai session start 需要 --goal TEXT');
        const session = createAiSession(goal, flag(args, 'scope'));
        if (has(args, 'write')) writeAiSession(root, session);
        log(JSON.stringify({ session, written: has(args, 'write') }, null, 2));
        return 0;
    }
    const loaded = loadAiSession(root);
    if (loaded.issues.length > 0) {
        if (has(args, 'json')) log(JSON.stringify({ session: null, issues: loaded.issues }, null, 2));
        else process.stderr.write(loaded.issues.join('\n') + '\n');
        return 1;
    }
    if (!loaded.session) {
        if (has(args, 'json')) log(JSON.stringify({ session: null, issues: loaded.issues }, null, 2));
        else log('no active AI session');
        return 0;
    }
    if (action === 'show') {
        log(JSON.stringify(loaded.session, null, 2));
        return 0;
    }
    if (!has(args, 'write')) {
        process.stderr.write('ai session update 默认只预览，写入需要 --write\n');
        return 2;
    }
    const status = action === 'pause' ? 'paused' : action === 'complete' ? 'completed' : flag(args, 'status');
    const stepId = flag(args, 'step-id');
    const stepTitle = flag(args, 'step-title');
    const stepStatus = flag(args, 'step-status') as AiSessionStep['status'] | undefined;
    const step = stepId ? { id: stepId, title: stepTitle || stepId, status: stepStatus || 'in_progress', ...(flag(args, 'step-note') ? { note: flag(args, 'step-note') } : {}), ...(allFlags(args, 'ref') ? { refs: allFlags(args, 'ref') } : {}) } as AiSessionStep : undefined;
    const artifactPath = flag(args, 'artifact');
    const artifact = artifactPath ? { path: artifactPath, kind: (flag(args, 'artifact-kind') || 'draft') as AiSessionArtifact['kind'], ...(flag(args, 'artifact-status') ? { status: flag(args, 'artifact-status') as AiSessionArtifact['status'] } : {}) } : undefined;
    if (!status && !step && !artifact && !flag(args, 'message')) fail('ai session update 需要 --status、--step-id、--artifact 或 --message');
    const next = updateAiSession(loaded.session, { ...(status ? { status: status as 'active' | 'paused' | 'completed' | 'abandoned' } : {}), ...(step ? { step } : {}), ...(artifact ? { artifact } : {}), ...(flag(args, 'message') ? { lastMessage: flag(args, 'message') } : {}) });
    const report = validateAiSession(next);
    if (!report.session) {
        process.stderr.write(report.issues.join('\n') + '\n');
        return 1;
    }
    writeAiSession(root, report.session);
    log(JSON.stringify({ session: report.session, written: true }, null, 2));
    return 0;
}

function cmdArchitecture(root: string, args: ParsedArgs): number {
    if (args.sub === 'expand') {
        const deltaFile = flag(args, 'delta');
        if (!deltaFile) fail('architecture expand 需要 --delta FILE');
        const file = path.resolve(root, expandHomeDir(deltaFile));
        if (!fs.existsSync(file)) fail('delta file does not exist: ' + file);
        let raw: unknown;
        try { raw = yaml.load(fs.readFileSync(file, 'utf8')); } catch (error) { fail('delta YAML 解析失败: ' + (error as Error).message); }
        const loaded = loadArchitectures(root);
        if (loaded.error) fail('现有 architectures.yaml 无法读取: ' + loaded.error.detail);
        const baseReport = loaded.doc === undefined ? { doc: undefined, issues: [] } : validateArchitectures(loaded.doc);
        if (baseReport.issues.some(item => item.severity === 'error')) {
            if (has(args, 'json')) log(JSON.stringify({ ok: false, changed: false, issues: baseReport.issues }, null, 2));
            else for (const item of baseReport.issues) log(item.severity.toUpperCase() + ' ' + item.code + ' ' + item.detail);
            return 1;
        }
        const base = baseReport.doc;
        const report = mergeArchitectureDelta(base, raw);
        const ok = !report.issues.some(item => item.severity === 'error');
        const written = Boolean(report.doc && has(args, 'write') && ok);
        if (written) writeArchitectures(root, report.doc!);
        if (has(args, 'json')) log(JSON.stringify({ ok, changed: report.changed, written, issues: report.issues, doc: report.doc }, null, 2));
        else {
            for (const item of report.issues) log(item.severity.toUpperCase() + ' ' + item.code + ' ' + item.detail);
            if (report.doc) log('delta: +' + (report.doc.objects.length - (base?.objects.length || 0)) + ' object(s) · +' + (report.doc.memberships.length - (base?.memberships.length || 0)) + ' membership(s)' + (written ? ' · written' : ''));
        }
        return ok ? 0 : 1;
    }
    if (args.sub !== 'check' && args.sub !== 'list') {
        process.stderr.write('usage: cfiwv architecture check|list [--root DIR] [--json]\n');
        return 2;
    }
    const loaded = loadArchitectures(root);
    if (loaded.error) {
        if (has(args, 'json')) log(JSON.stringify({ ok: false, error: loaded.error.detail }, null, 2));
        else process.stderr.write('ARCH-ERROR ' + loaded.error.detail + '\n');
        return 1;
    }
    if (loaded.doc === undefined) {
        if (has(args, 'json')) log(JSON.stringify({ ok: true, present: false, scopes: [] }, null, 2));
        else log('no architectures.yaml — legacy project scope mode');
        return 0;
    }
    const report = validateArchitectures(loaded.doc);
    if (has(args, 'json')) {
        log(JSON.stringify({ ok: !report.issues.some(item => item.severity === 'error'), ...report }, null, 2));
    } else {
        for (const item of report.issues) log(item.severity.toUpperCase() + ' ' + item.code + ' ' + item.detail);
        if (report.doc) log('ok: ' + report.doc.scopes.length + ' scope(s) · ' + report.doc.objects.length + ' abstract object(s) · ' + report.doc.memberships.length + ' membership(s)');
    }
    return report.issues.some(item => item.severity === 'error') ? 1 : 0;
}

function cmdArch(root: string, args: ParsedArgs): number {
    if (args.sub === 'scaffold') {
        return cmdCodeMap(root, { ...args, sub: 'scaffold' });
    }
    if (args.sub !== 'doc') {
        process.stderr.write('usage: cfiwv arch doc [--out docs/arch] [--check] | cfiwv arch scaffold [--write]\n');
        return 2;
    }
    refuseBrokenIncludes(root, 'arch doc');
    const { report, titles } = codeMapContext(root);
    const doc = loadMapDoc(root).doc;
    const outDir = flag(args, 'out') ?? path.join('docs', 'arch');
    const checkOnly = has(args, 'check');
    if (!fs.existsSync(path.join(root, '.cfiwv', 'groups.yaml'))) {
        fail('no .cfiwv/groups.yaml — draw the architecture first (see the cfiwv-architecture skill)');
    }
    const files = buildArchDoc(root, {
        summary: doc.summary,
        mode: doc.mode,
        groups: doc.groups,
        edges: doc.edges,
        report,
    });
    const result = writeArchDoc(root, outDir, files, !checkOnly);
    const stale = result.drifted.length > 0 || result.orphaned.length > 0;
    if (has(args, 'json')) {
        log(JSON.stringify({ ok: !stale, out: outDir, ...result, codeMapOk: report.ok }, null, 2));
        return stale ? 1 : 0;
    }
    void titles;
    printCodeMapIssues(report);
    if (checkOnly) {
        for (const entry of result.drifted) log(`DRIFT ${path.join(outDir, entry)}`);
        for (const entry of result.missing) log(`MISSING ${path.join(outDir, entry)} (hand-written template not created yet)`);
        for (const entry of result.orphaned) log(`ORPHAN ${path.join(outDir, entry)} (generated file no longer produced; run without --check)`);
        if (!stale) {
            log(`ok: ${outDir} is up to date (${result.unchanged.length} unchanged)`);
        }
        return stale ? 1 : 0;
    }
    for (const entry of result.written) log(`write ${path.join(outDir, entry)}`);
    for (const entry of result.unchanged) log(`keep  ${path.join(outDir, entry)}`);
    for (const entry of result.orphaned) log(`remove ${path.join(outDir, entry)} (no longer generated)`);
    log(`ok: ${result.written.length} written · ${result.unchanged.length} unchanged · ${result.orphaned.length} removed · ${outDir}`);
    return 0;
}

/**
 * `cfiwv scene suggest` — which L0 symbols deserve a beat?
 *
 * Read-only: it ranks the anchors of the loaded map (cross-module entry / hub / failure
 * boundary / band crossing) so the scene author starts from a shortlist instead of a grep.
 * A broken include composition would silently drop fragments, so it refuses like every
 * other command that presents the map.
 */
function cmdSceneSuggest(root: string, args: ParsedArgs): number {
    refuseBrokenIncludes(root, 'scene suggest');
    const rawMax = flag(args, 'max');
    let max: number | undefined;
    if (rawMax !== undefined) {
        const value = Number(rawMax);
        if (!Number.isInteger(value) || value < 0) {
            fail(`--max must be a non-negative integer (got ${rawMax})`);
        }
        max = value;
    }
    const doc = loadMapDoc(root).doc;
    const candidates = suggestSceneBeats(doc, max === undefined ? undefined : { max });
    if (has(args, 'json')) {
        log(JSON.stringify({
            schema: 'cfiwv-scene-suggest/1',
            max: max ?? DEFAULT_SCENE_SUGGEST_MAX,
            candidates,
        }, null, 2));
        return 0;
    }
    if (candidates.length === 0) {
        log('no L0 nodes — attach functions to the canvas first (there is nothing to suggest)');
        return 0;
    }
    if (doc.groups.length === 0) {
        log('note: this map has no groups, so nothing can be called cross-module; only notes were scored');
    }
    const symWidth = Math.max(4, ...candidates.map((candidate) => candidate.sym.length));
    log(`cfiwv scene suggest — ${candidates.length} candidate(s), best first`);
    log(`${'#'.padEnd(4)}${'score'.padEnd(8)}${'symbol'.padEnd(symWidth + 2)}reasons`);
    candidates.forEach((candidate, index) => {
        const reasons = candidate.reasons.length > 0 ? candidate.reasons.join(' · ') : '—';
        log(`${String(index + 1).padEnd(4)}${String(candidate.score).padEnd(8)}${candidate.sym.padEnd(symWidth + 2)}${reasons}`);
    });
    return 0;
}

function cmdScene(root: string, args: ParsedArgs): number {
    if (args.sub === 'help' || has(args, 'help')) {
        log(SCENE_USAGE.trim());
        return 0;
    }
    if (args.sub === 'suggest') {
        return cmdSceneSuggest(root, args);
    }
    const model = loadL0Model(root);
    // v2 files (frames + steps) validate on their own contract; v1 (flat beats) still works.
    const loadedV2 = loadScenes2(root);
    const v2 = isScenesV2(loadedV2.doc);
    let scenes: SceneSummary[];
    let issues: SceneIssueLike[];
    let loadError: { detail: string } | undefined;
    let v1Scenes: Parameters<typeof validateSceneLevels>[0] | undefined;
    if (v2) {
        const validated = validateScenes2(model, loadedV2.doc);
        loadError = loadedV2.error;
        scenes = validated.scenes.map((scene) => ({
            id: scene.id,
            title: scene.title,
            subtitle: scene.subtitle,
            steps: scene.steps.length,
            frames: scene.frames.length,
            intervalMs: scene.intervalMs,
        }));
        issues = validated.issues as SceneIssueLike[];
    } else {
        const loadedV1 = loadScenes(root);
        const validated = validateScenes(model, loadedV1.doc);
        loadError = loadedV1.error;
        v1Scenes = validated.scenes;
        scenes = validated.scenes.map((scene) => ({
            id: scene.id,
            title: scene.title,
            subtitle: scene.subtitle,
            steps: scene.beats.length,
            frames: 0,
            intervalMs: DEFAULT_INTERVAL_MS,
        }));
        issues = validated.issues as SceneIssueLike[];
    }
    if (args.sub === 'list') {
        if (has(args, 'json')) {
            log(JSON.stringify({
                schema: v2 ? 'cfiwv-scenes/2' : 'cfiwv-scenes/1',
                scenes,
                issues,
                error: loadError ?? null,
            }, null, 2));
            return 0;
        }
        if (loadError) {
            log(`error      ${loadError.detail}`);
            return 1;
        }
        if (scenes.length === 0) {
            log('no scenes — author .cfiwv/scenes.yaml (see docs/scenes.md)');
        }
        for (const scene of scenes) {
            const frames = scene.frames > 0 ? ` · ${scene.frames} frames` : '';
            log(`${scene.id.padEnd(24)} ${scene.title}  (${scene.steps} steps${frames})`);
        }
        for (const issue of issues) {
            log(`${(issue.severity || 'error').toUpperCase().padEnd(5)} ${sceneIssueWhere(issue).padEnd(28)} ${issue.code}: ${issue.detail}`);
        }
        return 0;
    }
    const strict = has(args, 'strict');
    const levelArg = flag(args, 'level');
    const level = levelArg !== undefined ? Number(levelArg) : undefined;
    if (level !== undefined) {
        if (![0, 1, 2, 3].includes(level)) {
            fail(`--level must be 0, 1, 2 or 3 (got ${levelArg})`);
        }
        // v2 steps declare their own level; v1 beats are lifted on demand.
        if (level > 0 && v2) {
            // Silently ignoring --level made a v2 run look like it had verified the level.
            process.stderr.write(
                'cfiwv: --level only applies to cfiwv-scenes/1; cfiwv-scenes/2 declares levels per frame '
                + '(scripts/canvas-check.cjs validates every level the file uses)\n',
            );
        }
        if (level > 0 && !v2 && v1Scenes) {
            const levelModel = loadModelAt(root, level);
            const liftIndex = buildLiftIndex(model);
            issues = issues.concat(validateSceneLevels(v1Scenes, level, liftIndex, levelModel) as SceneIssueLike[]);
        }
    }
    const errors = issues.filter((issue) => issue.severity === 'error').length;
    const warnings = issues.filter((issue) => issue.severity === 'warn').length;
    const ok = errors === 0 && (!strict || warnings === 0);
    if (has(args, 'json')) {
        log(JSON.stringify({ ok, scenes: scenes.length, errors, warnings, issues }, null, 2));
    } else {
        for (const issue of issues) {
            log(`${(issue.severity || 'error').toUpperCase().padEnd(5)} ${sceneIssueWhere(issue).padEnd(28)} ${issue.code} ${issue.detail}`);
        }
        if (ok) {
            log(`ok: ${scenes.length} scene(s) valid against the current canvas${warnings ? ` (${warnings} warning)` : ''}`);
        }
        if (strict && scenes.length === 0 && errors === 0 && warnings === 0) {
            log('WARN   no scenes authored');
            return 1;
        }
    }
    return ok ? 0 : 1;
}

function cmdExplain(root: string, args: ParsedArgs): number {
    const model = loadL0Model(root);
    const verifyFile = flag(args, 'verify');
    if (verifyFile) {
        let doc: unknown;
        try {
            doc = JSON.parse(fs.readFileSync(path.resolve(root, verifyFile), 'utf8'));
        } catch (err) {
            fail(`cannot read ${verifyFile}: ${err instanceof Error ? err.message : String(err)}`);
        }
        const claimed = doc as { anchor?: string; steps?: Array<string | { id?: string; sym?: string }> };
        let staticEdges: Array<{ from: string; to: string }> | undefined;
        const verifyStatic = flag(args, 'static');
        if (verifyStatic) {
            const staticFile = verifyStatic === 'auto'
                ? path.join(root, '.cfiwv', 'static', 'callgraph.json')
                : path.resolve(root, verifyStatic);
            const loaded = loadStaticGraph(staticFile);
            if (!loaded.ok) {
                process.stderr.write(`cfiwv: warning: ${loaded.error} (verifying with canvas edges only)\n`);
            } else {
                staticEdges = normalizeStaticEvidence(loaded.doc, model, { root }).edges;
            }
        }
        const issues = verifyExplain(
            model,
            { anchor: claimed.anchor ?? '', steps: Array.isArray(claimed.steps) ? claimed.steps : [] },
            { fileExists: (file) => fs.existsSync(path.join(root, file)), staticEdges },
        );
        const errors = issues.filter((issue) => issue.level === 'error').length;
        if (has(args, 'json')) {
            log(JSON.stringify({ ok: errors === 0, issues }, null, 2));
        } else {
            if (issues.length === 0) {
                log('ok: every step exists, every hop is a real edge, every file exists');
            }
            for (const issue of issues) {
                log(`${issue.level.toUpperCase().padEnd(5)} ${issue.rule.padEnd(22)} ${issue.detail}`);
            }
        }
        return errors > 0 ? 1 : 0;
    }
    const search = flag(args, 'search');
    if (search) {
        const candidates = searchAnchors(model, search);
        if (has(args, 'json')) {
            log(JSON.stringify({ query: search, candidates }, null, 2));
        } else if (candidates.length === 0) {
            log(`no candidate matches "${search}"; attach the function first (the canvas is the only source of truth)`);
        } else {
            for (const candidate of candidates) {
                log(`${String(candidate.score).padStart(3)} ${candidate.why.padEnd(14)} ${candidate.sym}`);
            }
        }
        return 0;
    }
    const anchor = flag(args, 'anchor');
    if (!anchor) {
        fail('explain needs --anchor <symbol id>, --search <text>, or --verify <file>');
    }
    const direction = (flag(args, 'direction') ?? 'callees') as 'callees' | 'callers' | 'both';
    if (!['callees', 'callers', 'both'].includes(direction)) {
        fail(`--direction must be callees, callers or both (got ${direction})`);
    }
    const depth = Number(flag(args, 'depth') ?? 3);
    const maxSteps = Number(flag(args, 'max-steps') ?? 40);
    const maxFanout = Number(flag(args, 'max-fanout') ?? 6);
    const evidenceMode = (flag(args, 'evidence') ?? 'priority') as 'priority' | 'all';
    if (evidenceMode !== 'priority' && evidenceMode !== 'all') {
        fail(`--evidence must be priority or all (got ${evidenceMode})`);
    }
    let evidence;
    const staticArg = flag(args, 'static');
    if (staticArg) {
        const staticFile = staticArg === 'auto'
            ? path.join(root, '.cfiwv', 'static', 'callgraph.json')
            : path.resolve(root, staticArg);
        const loaded = loadStaticGraph(staticFile);
        if (!loaded.ok) {
            if (staticArg === 'auto') {
                process.stderr.write(`cfiwv: warning: ${loaded.error} (continuing without static evidence)\n`);
            } else {
                fail(loaded.error);
            }
        } else {
            const head = (() => {
                try {
                    return spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
                } catch {
                    return '';
                }
            })();
            evidence = normalizeStaticEvidence(loaded.doc, model, { head, root });
        }
    }
    const result = explain({ model, anchor, direction, depth, maxSteps, maxFanout, evidence, evidenceMode });
    if (has(args, 'json')) {
        log(JSON.stringify(result, null, 2));
    } else {
        log(`anchor     ${result.anchor}`);
        log(`source     L${result.meta.source.level} · ${result.meta.source.nodeCount} nodes · ${result.meta.source.edgeCount} edges (canvas)`);
        if (result.evidence) {
            const e = result.evidence;
            log(`evidence   static: ${e.attachedEdges}/${e.staticEdges} attached to canvas · ${e.unattachedEdges} unattached · ${e.unresolvedCalls} unresolved calls · steps using static: ${e.staticUsed}${e.stale ? ' · STALE' : ''} (${e.mode})`);
        } else {
            log('evidence   canvas only — implementation calls not joined (run `cfiwv static`, then --static auto)');
        }
        log('order      graph traversal · 关系导读，序号不代表执行顺序');
        log(`steps      ${result.steps.length}${result.meta.truncated ? ` (truncated: ${result.meta.reason})` : ''}`);
        for (const step of result.steps) {
            const via = step.edge ? ` via ${step.edge.kind}` : '';
            const code = step.code ? ` ${step.code.file}${step.code.line ? `:${step.code.line}` : ''}` : '';
            log(`  [${String(step.index).padStart(2)}] ${step.label}${via}${code}${step.note ? `  — ${step.note}` : ''}`);
        }
        const runs = (label: string, list: Array<{ title: string; count: number; evidenceStepIds: string[] }>) => {
            if (list.length === 0) {
                return;
            }
            log(`${label}        ${list.length} 段`);
            for (const run of list) {
                log(`  ${run.title} ×${run.count}  [${run.evidenceStepIds.join(', ')}]`);
            }
        };
        runs('L1', result.levels.L1);
        runs('L2', result.levels.L2);
        for (const unknown of result.unknowns) {
            log(`unknown    ${unknown.kind}: ${unknown.detail}`);
        }
    }
    return result.unknowns.some((issue) => issue.kind === 'anchor-not-attached') ? 1 : 0;
}

// ---------------------------------------------------------------------------
// skill: the map-making know-how ships with the plugin (skills/*/SKILL.md)
// ---------------------------------------------------------------------------

function checkoutRoot(): string {
    const candidates = [path.resolve(__dirname, '..', '..'), path.resolve(__dirname, '..'), process.cwd()];
    for (const candidate of candidates) {
        if (fs.existsSync(skillsDir(candidate))) {
            return candidate;
        }
    }
    return fail('skills/ not found - run this from the plugin checkout');
}

/** Expand a leading `~` so `--dest ~/.dsh/skills` works even when a shell quoted it. */
function expandHomeDir(value: string): string {
    const text = value.trim();
    if (text === '~') return os.homedir();
    if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(os.homedir(), text.slice(2));
    return text;
}

/**
 * `--dest DIR` is mandatory for `skill install` / `skill check`: the CLI never guesses an
 * install target. A wrong guess would write into a directory the agent runtime does not read
 * (or, worse, overwrite the user's own skills), so make the caller say it.
 */
function requireSkillDest(args: ParsedArgs, sub: 'install' | 'check'): string {
    const raw = flag(args, 'dest');
    if (raw === undefined || raw.trim().length === 0) {
        return fail(
            [
                `usage: cfiwv skill ${sub} --dest DIR ${sub === 'install' ? '[--force] [--json]' : '[--json]'}`,
                '  --dest 必填：cfiwv 不猜默认 skill 目录（不会自动装到 ~/.dsh/skills）。',
                '  例：--dest ~/.dsh/skills · --dest <repo>/.dsh/skills · --dest ~/.agents/skills',
            ].join('\n'),
        );
    }
    return path.resolve(expandHomeDir(raw));
}

function cmdSkill(args: ParsedArgs): number {
    const root = checkoutRoot();
    const sub = args.sub ?? 'list';
    switch (sub) {
        case 'list': {
            const skills = listSkills(root);
            if (has(args, 'json')) {
                log(JSON.stringify({ skills }, null, 2));
                return 0;
            }
            if (skills.length === 0) {
                log(`no skills under ${skillRoots(root).join(', ')}`);
                return 1;
            }
            for (const skill of skills) {
                log(`${skill.name.padEnd(20)} ${String(skill.bytes).padStart(6)}B  ${skill.sha256.slice(0, 12)}  ${skill.dir}`);
            }
            return 0;
        }
        case 'path':
            log(root);
            return 0;
        case 'install': {
            const dest = requireSkillDest(args, 'install');
            const result = installSkills(root, dest, { force: has(args, 'force') });
            if (has(args, 'json')) {
                log(JSON.stringify(result, null, 2));
            } else {
                log(`dest       ${result.dest}`);
                log('note       --dest must be the directory your agent runtime reads; a copy installed elsewhere is invisible to it');
                for (const name of result.installed) {
                    log(`installed  ${name}`);
                }
                for (const name of result.skipped) {
                    log(`skipped    ${name} (up to date)`);
                }
                for (const name of result.conflicts) {
                    log(`conflict   ${name} (locally edited - re-run with --force to overwrite)`);
                }
                if (result.shared !== 'absent') {
                    const note = result.shared === 'skipped'
                        ? ' (up to date)'
                        : result.shared === 'conflict'
                          ? ' (locally edited - re-run with --force to overwrite)'
                          : '';
                    log(`shared     ${result.shared}${note}`);
                }
                if (result.installed.length === 0 && result.conflicts.length === 0 && result.shared !== 'installed') {
                    log('nothing to do');
                }
            }
            return result.conflicts.length > 0 || result.shared === 'conflict' ? 1 : 0;
        }
        case 'check': {
            const dest = requireSkillDest(args, 'check');
            const result = checkSkills(root, dest);
            if (has(args, 'json')) {
                log(JSON.stringify(result, null, 2));
                return result.ok ? 0 : 1;
            }
            log(`builtin    ${result.builtin.length} skill(s) at ${skillRoots(root).join(' + ')}`);
            log(`installed  ${dest}`);
            if (result.ok) {
                log('skills ok - installed copies match this checkout');
                return 0;
            }
            for (const item of result.drift) {
                const state = item.installed === null ? 'not installed' : `local ${item.installed.slice(0, 12)} != builtin ${item.builtin.slice(0, 12)}`;
                log(`drift      ${item.name}: ${state}`);
            }
            if (!result.shared.ok) {
                const builtin = result.shared.builtin ? result.shared.builtin.slice(0, 12) : '-';
                const state = result.shared.installed === null
                    ? 'not installed'
                    : `local ${result.shared.installed.slice(0, 12)} != builtin ${builtin}`;
                log(`drift      shared: ${state}`);
            }
            return 1;
        }
        default:
            return fail(`unknown skill command "${sub}" (list | path | install | check)`);
    }
}

// ---------------------------------------------------------------------------
// context: read the selected node/edge (or an explicit one) as JSON
// ---------------------------------------------------------------------------

/**
 * `cfiwv context [--selected] [--root DIR]`
 * `cfiwv context node <sym> [--root DIR]`
 * `cfiwv context edge <edgeId> [--root DIR]`
 *
 * The agent uses this through its shell tool; it is the same read-only data the MCP
 * tools exposed, without a protocol server.
 */
async function cmdContext(args: ParsedArgs): Promise<number> {
    const rawRoot = flag(args, 'root');
    const rootResolved = resolveSelectionRoot({
        root: rawRoot === undefined ? undefined : path.resolve(rawRoot),
        home: os.homedir(),
    });
    if (!rootResolved.ok) {
        process.stderr.write(`cfiwv context: ${rootResolved.reason}\n`);
        return 2;
    }
    const root = rootResolved.root;
    const loaded = loadMapDoc(root);
    if (loaded.errors.length > 0) {
        process.stderr.write('cfiwv context: .cfiwv/groups.yaml 有 includes/fragment 错误\n');
        return 2;
    }
    const mode = args.sub === 'node' || args.sub === 'edge' || args.sub === 'selected' ? args.sub : 'selected';
    const target = args.rest[0];
    let level = 0;
    let sym = '';
    let edgeId = '';
    if (mode === 'selected') {
        const selected = readSelectionForRoot(root, os.homedir());
        if (!selected || selected.record.sym.length === 0) {
            process.stderr.write('cfiwv context: 当前没有选中的节点；先在 CFIWV 画布点一个节点，或用 context node <sym>\n');
            return 2;
        }
        sym = selected.record.sym;
        level = selected.record.level;
    } else if (mode === 'node') {
        if (!target) {
            process.stderr.write('usage: cfiwv context node <sym>\n');
            return 2;
        }
        sym = target;
    } else {
        if (!target) {
            process.stderr.write('usage: cfiwv context edge <edgeId>\n');
            return 2;
        }
        edgeId = target;
    }
    const mapHash = computeMapHash(root);
    if (mode === 'edge') {
        if (!resolveEdge(loaded.doc, edgeId)) {
            process.stderr.write('cfiwv context: 边不在当前地图上（edge:<from>-><to>）\n');
            return 2;
        }
        const payload = buildEdgeContext(loaded.doc, edgeId, level, mapHash, DEFAULT_MAX_CONTEXT_CHARS);
        if (!payload) {
            process.stderr.write('cfiwv context: 无法为这条边生成上下文\n');
            return 2;
        }
        log(JSON.stringify(payload, null, 2));
        return 0;
    }
    const payload = buildNodeContext({ root, doc: loaded.doc, sym, level, snippetLines: 0 });
    if (!payload) {
        process.stderr.write('cfiwv context: 节点不在当前地图上（用 cfiwv map node list 查 id）\n');
        return 2;
    }
    log(JSON.stringify(payload, null, 2));
    return 0;
}

// ---------------------------------------------------------------------------
// document: source-backed PDF understanding prototype
// ---------------------------------------------------------------------------

function documentRoot(args: ParsedArgs): string {
    const explicit = flag(args, 'root');
    if (explicit) {
        const root = path.resolve(expandHomeDir(explicit));
        if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail(`root does not exist: ${root}`);
        return root;
    }
    return projectRoot(args);
}

function documentFile(root: string, args: ParsedArgs): string {
    const raw = flag(args, 'file');
    if (!raw) fail('usage: cfiwv document index --file FILE [--root DIR] [--write] [--max-pages N] [--json]');
    const file = path.resolve(root, expandHomeDir(raw));
    if (!fs.existsSync(file)) fail(`document file does not exist: ${file}`);
    return file;
}

function indexFile(root: string, args: ParsedArgs): string {
    const raw = flag(args, 'index');
    if (!raw) fail('usage: cfiwv document outline --index FILE [--root DIR]');
    const file = path.resolve(root, expandHomeDir(raw));
    if (!fs.existsSync(file)) fail(`index file does not exist: ${file}`);
    return file;
}

function documentSummary(index: DocumentIndex): void {
    log(`${index.source.title ?? path.basename(index.source.path)}  ${index.source.path}`);
    log(`pages ${index.source.pages} · sections ${index.stats.sections} · blocks ${index.stats.blocks} · candidate refs ${index.stats.references}`);
    for (const node of index.nodes.filter((item) => item.kind === 'section' || ['theorem', 'lemma', 'proposition', 'corollary', 'definition', 'proof'].includes(item.kind))) {
        const page = node.locator?.page ? ` p.${node.locator.page}` : '';
        log(`${node.kind.padEnd(12)} ${node.id}  ${node.title}${page}`);
    }
}

function printDocumentOutline(index: DocumentIndex): void {
    const children = new Map<string | undefined, DocumentIndex['nodes']>();
    for (const node of index.nodes) {
        const list = children.get(node.parent) ?? [];
        list.push(node);
        children.set(node.parent, list);
    }
    const walk = (parent: string | undefined, depth: number): void => {
        for (const node of children.get(parent) ?? []) {
            if (node.kind === 'paragraph' || node.kind === 'equation') continue;
            const page = node.locator?.page ? ` p.${node.locator.page}` : '';
            log(`${'  '.repeat(depth)}${node.kind}  ${node.id}  ${node.title}${page}`);
            walk(node.id, depth + 1);
        }
    };
    walk(undefined, 0);
}

function cmdDocument(root: string, args: ParsedArgs): number {
    const sub = args.sub ?? 'index';
    if (has(args, 'help')) {
        log(DOCUMENT_USAGE);
        return 0;
    }
    if (sub === 'index') {
        const file = documentFile(root, args);
        const index = buildPdfIndex(file, { root, maxPages: numberFlag(args, 'max-pages'), title: flag(args, 'title') });
        let saved: string | undefined;
        const out = flag(args, 'out');
        if (out) {
            const output = path.resolve(root, expandHomeDir(out));
            fs.mkdirSync(path.dirname(output), { recursive: true });
            fs.writeFileSync(output, `${JSON.stringify(index, null, 2)}\\n`, 'utf8');
            saved = output;
        }
        let preview: string | undefined;
        if (has(args, 'write')) {
            saved = writeDocumentIndex(root, index);
            preview = writeDocumentPreview(root, index);
        }
        if (has(args, 'json')) {
            log(JSON.stringify({ ...index, ...(saved ? { saved } : {}), ...(preview ? { preview } : {}) }, null, 2));
        } else {
            documentSummary(index);
            if (saved) log(`saved ${saved}`);
            if (preview) log(`preview ${preview}`);
        }
        return 0;
    }
    if (sub === 'outline') {
        printDocumentOutline(readDocumentIndex(indexFile(root, args)));
        return 0;
    }
    if (sub === 'preview') {
        const index = readDocumentIndex(indexFile(root, args));
        const out = flag(args, 'out');
        if (!out) fail('usage: cfiwv document preview --index FILE --out FILE [--root DIR]');
        const output = path.resolve(root, expandHomeDir(out));
        const source = path.resolve(root, index.source.path);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.writeFileSync(output, documentPreviewHtml(index, source), 'utf8');
        log(`wrote ${output}`);
        return 0;
    }
    if (sub === 'refs') {
        const index = readDocumentIndex(indexFile(root, args));
        const node = flag(args, 'node');
        const edges = index.edges.filter((edge) => edge.kind !== 'contains' && (!node || edge.from === node || edge.to === node));
        for (const edge of edges) {
            const from = index.nodes.find((item) => item.id === edge.from)?.title ?? edge.from;
            const to = index.nodes.find((item) => item.id === edge.to)?.title ?? edge.to;
            const page = edge.locator?.page ? ` p.${edge.locator.page}` : '';
            log(`${edge.kind.padEnd(10)} ${edge.confidence.padEnd(9)} ${from} -> ${to}${page}`);
        }
        if (edges.length === 0) log('没有找到引用候选');
        return 0;
    }
    if (sub === 'context') {
        const index = readDocumentIndex(indexFile(root, args));
        let node = flag(args, 'node');
        const query = flag(args, 'query');
        if (!node && query) {
            const matches = documentNodesForQuery(index, query);
            if (matches.length === 1) node = matches[0].id;
            else if (matches.length > 1) fail(`查询命中多个文档对象，请缩小 query：\n${matches.slice(0, 12).map((item) => `  ${item.id}  ${item.title}`).join('\n')}`);
            else fail(`没有找到文档对象：${query}`);
        }
        if (!node) fail('usage: cfiwv document context --index FILE [--node ID | --query TEXT] [--max-chars N] [--json]');
        log(JSON.stringify(documentContext(index, node, numberFlag(args, 'max-chars') ?? 16000), null, 2));
        return 0;
    }
    fail(`未知 document 子命令：${sub}\\n${DOCUMENT_USAGE}`);
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main(): Promise<number> {
    const args = parseArgs(process.argv.slice(2));
    if (has(args, 'version') || args.cmd === '-v') {
        log(`cfiwv v${CLI_VERSION}`);
        return 0;
    }
    switch (args.cmd) {
        case 'help':
        case '--help':
        case '-h':
            log(USAGE.trim());
            return 0;
        case 'index':
            return cmdIndex(projectRoot(args), args);
        case 'ir':
            return cmdIR(projectRoot(args), args);
        case 'map':
            return cmdMap(projectRoot(args), args);
        case 'modules':
            return cmdModules(projectRoot(args), args);
        case 'check':
            return cmdCheck(projectRoot(args), args);
        case 'doctor':
            return cmdDoctor(projectRoot(args));
        case 'root':
            return cmdRoot(projectRoot(args), args);
        case 'explain':
            return cmdExplain(projectRoot(args), args);
        case 'static':
            return cmdStatic(projectRoot(args), args);
        case 'codemap':
            return cmdCodeMap(projectRoot(args), args);
        case 'arch':
            return cmdArch(projectRoot(args), args);
        case 'architecture':
            return cmdArchitecture(projectRoot(args), args);
        case 'ai':
            return cmdAi(projectRoot(args), args);
        case 'scene':
            return cmdScene(projectRoot(args), args);
        case 'view':
            return cmdView(projectRoot(args), args);
        case 'document':
            return cmdDocument(documentRoot(args), args);
        case 'skill':
            return cmdSkill(args);
        case 'context':
            return cmdContext(args);
        default:
            process.stderr.write(`cfiwv: unknown command "${args.cmd}"\n${USAGE}`);
            return 2;
    }
}

main()
    .then((code) => {
        // Set exitCode and let the event loop drain stdout/stderr; calling process.exit()
        // here cuts large output at the pipe buffer (64 KiB) when the reader is slow.
        process.exitCode = code;
    })
    .catch((error: unknown) => {
        if (error instanceof CliExit) {
            process.exitCode = error.code;
            return;
        }
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`cfiwv: ${message}\n`);
        if (process.env.CFIWV_DEBUG) {
            process.stderr.write(`${error instanceof Error && error.stack ? error.stack : ''}\n`);
        }
        process.exitCode = 2;
    });
