// src/core/facts.ts
//
// One headless pass from source tree to fact bundle:
//   support.init -> scanFiles (honours .gitignore) -> support.parse (per file, cached)
//   -> support.buildGraph -> loadModulesDoc (when present) -> buildIR
//
// Core owns the order, the caching and the warnings; what a language means is the
// adapter's business (src/core/static.ts), so this file names no grammar and no parser.
//
// The build is incremental: when the caller passes the previous stamps plus the
// persisted parse cache, only files whose size+mtime changed (or that git reports
// as dirty) are parsed again. Everything else is reused verbatim, so editing one
// file does not re-parse the whole workspace.
//
// No vscode here: the extension host and the CLI share this exact path, which is
// why `.cfiwv/graph.json` produced by `cfiwv index` can be trusted by the canvas and the CLI.

import * as path from 'path';

import type { GraphData } from '../types';
import { hashString } from '../util/hash';
import { buildIR } from './ir';
import { loadModulesDoc } from './modules';
import { DEFAULT_MAX_FILES, DEFAULT_MAX_FILE_BYTES, scanFiles } from './scan';
import type { ParsedSource } from './static';
import { computeStamps, diffStamps, readConfig } from './store';
import type {
    BuildFactsOptions,
    BuildWarning,
    CollectOptions,
    FactBundle,
    ModulesDoc,
    SourceFile,
} from './types';
import { includeGlobsFor } from './languages';

const formatBytes = (bytes: number): string =>
    bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB` : `${Math.round(bytes / 1024)} KiB`;

/**
 * Build the whole facts bundle for a workspace. Parser initialization is
 * idempotent, so callers that already ran it (test runner, CLI) pay nothing.
 * Files that fail to parse are skipped and recorded in graph.stats.errors.
 */
export async function buildFacts<Parsed extends ParsedSource>(
    opts: BuildFactsOptions<Parsed>,
): Promise<FactBundle<Parsed>> {
    const started = Date.now();
    const root = path.resolve(opts.root);
    const config = readConfig(root);

    const collect: CollectOptions = {};
    // The default is this adapter's own file set: a second language's files must never be fed
    // to this grammar, and the composition root (CLI) derives the same default for its pre-scan.
    const supportInclude = [includeGlobsFor(opts.support.meta)];
    const include = opts.collect?.include ?? config.include ?? supportInclude;
    if (include !== undefined) collect.include = include;
    const exclude = opts.collect?.exclude ?? config.exclude;
    if (exclude !== undefined) collect.exclude = exclude;
    const maxFiles = opts.collect?.maxFiles ?? config.maxFiles;
    if (maxFiles !== undefined) collect.maxFiles = maxFiles;
    const maxFileBytes = opts.collect?.maxFileBytes ?? config.maxFileBytes;
    if (maxFileBytes !== undefined) collect.maxFileBytes = maxFileBytes;
    const respectGitignore = opts.collect?.respectGitignore ?? config.respectGitignore;
    if (respectGitignore !== undefined) collect.respectGitignore = respectGitignore;

    await opts.support.init(opts.paths);

    const scanStarted = Date.now();
    const scan = await scanFiles(root, collect);
    const stamps = computeStamps(root, scan.files);
    const scanMs = Date.now() - scanStarted;

    // An empty scan is the failure nobody notices: a wrong root, an include glob that matches
    // nothing or a .gitignore that hides the sources all produce a perfectly valid, perfectly
    // empty fact table. Say so instead of reporting "0 files" as a result.
    const warnings: BuildWarning[] = [];
    const tooLarge = scan.skipped.filter((entry) => entry.reason === 'too-large');
    const unreadable = scan.skipped.length - tooLarge.length;
    if (scan.matched === 0) {
        const globs = collect.include ?? supportInclude;
        warnings.push({
            code: 'SCAN-NO-FILES',
            severity: 'warn',
            detail:
                globs.length === 0
                    ? 'include 为空：按约定这会匹配不到任何文件，事实表因此是空的'
                    : `没有匹配到任何源文件（include: ${globs.join(', ')}）；检查 --root、include/exclude 与 .gitignore`,
        });
    } else if (scan.files.length === 0) {
        warnings.push({
            code: 'SCAN-UNREADABLE',
            severity: 'warn',
            detail: `匹配到 ${scan.matched} 个文件，但一个都没进事实表（读不出 ${unreadable} 个，超出大小上限 ${tooLarge.length} 个${
                maxFiles !== undefined ? `，maxFiles=${maxFiles}` : ''
            }）`,
        });
    }
    if (tooLarge.length > 0) {
        const named = tooLarge
            .slice(0, 3)
            .map((entry) => `${entry.path}（${formatBytes(entry.bytes ?? 0)}）`)
            .join('、');
        warnings.push({
            code: 'SCAN-FILE-TOO-LARGE',
            severity: 'warn',
            detail: `${tooLarge.length} 个文件超过 ${formatBytes(maxFileBytes ?? DEFAULT_MAX_FILE_BYTES)} 上限，没有读进事实表：${named}${
                tooLarge.length > 3 ? ' …' : ''
            }`,
        });
    }

    const incremental = opts.incremental;
    // copy: the caller's cache (panel memory, previous bundle) must not be mutated
    // when stale entries are dropped below.
    const parsedCache: Map<string, Parsed> = new Map(incremental?.parsedCache ?? opts.parsedCache ?? []);
    const dirty = new Set<string>(incremental?.dirty ?? []);
    if (incremental?.previousStamps) {
        const diff = diffStamps(incremental.previousStamps, stamps);
        for (const rel of diff.changed) dirty.add(rel);
        for (const rel of diff.added) dirty.add(rel);
        for (const rel of diff.removed) parsedCache.delete(rel);
    }
    // Anything no longer on disk must not be reused either.
    for (const rel of [...parsedCache.keys()]) {
        if (!(rel in stamps)) parsedCache.delete(rel);
    }

    const allPaths = scan.files.map((file) => file.path);
    const unitFor = opts.support.unitResolver(allPaths);

    const sources: SourceFile[] = [];
    const parseFailures: Array<{ file: string; error: string }> = [];
    let parsed = 0;
    let reused = 0;
    const parseStarted = Date.now();
    for (const file of scan.files) {
        const language = unitFor(file.path);
        const cached = parsedCache.get(file.path);
        const fresh = cached !== undefined && cached.language === language && cached.hash === hashString(file.text);
        if (fresh && !dirty.has(file.path)) {
            reused++;
            sources.push(file);
            continue;
        }
        try {
            parsedCache.set(file.path, opts.support.parse(file.path, file.text, language));
            parsed++;
            sources.push(file);
        } catch (err) {
            parseFailures.push({ file: file.path, error: (err as Error).message });
        }
    }
    const parseMs = Date.now() - parseStarted;

    const graphStarted = Date.now();
    const graph: GraphData = opts.support.buildGraph(sources, parsedCache);
    const graphMs = Date.now() - graphStarted;
    const stats = graph.stats;
    if (stats) {
        stats.errors.push(...parseFailures);
        stats.truncated = scan.truncated;
        stats.maxFiles = maxFiles ?? DEFAULT_MAX_FILES;
    }
    graph.title = opts.subject ?? path.basename(root);

    let modules: ModulesDoc | undefined = opts.modules;
    if (!modules) {
        modules = loadModulesDoc(root);
    }
    if (modules && config.unassigned) {
        modules.unassigned = config.unassigned;
    }

    const subject = opts.subject ?? path.basename(root);
    const irStarted = Date.now();
    const { ir, assignment } = buildIR(graph, {
        root,
        subject,
        modules,
        includeThirdParty: opts.includeThirdParty ?? config.includeThirdParty,
        vocab: opts.support.vocab,
    });
    const irMs = Date.now() - irStarted;

    const bundle: FactBundle<Parsed> = {
        graph,
        ir,
        assignment,
        elapsedMs: Date.now() - started,
        stamps,
        parsedCache,
        build: { parsed, reused, ignored: scan.ignored, scanMs, parseMs, graphMs, irMs, warnings },
    };
    if (incremental?.git) bundle.git = incremental.git;
    return bundle;
}
