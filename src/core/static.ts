// src/core/static.ts
// The static-analysis adapter contract: how a language turns source text into facts.
//
// src/lang/types.ts answers the editor question ("what is under the cursor"); this file
// answers the batch question ("what is in this file") and is the seam that keeps core free of
// any language: `buildFacts` only ever talks to a StaticSupport, so a new language is one
// adapter file and no core change.

import type { LanguageMeta } from './languages';
import type { GraphData, SourceFile } from './types';

/**
 * What core needs to know about one parsed file to cache and reuse it. An adapter's own
 * parse result is richer than this and must satisfy it structurally.
 */
export interface ParsedSource {
    /** repo-relative path, forward slashes */
    filePath: string;
    /** hashString of the whole text */
    hash: string;
    /** the grammar / unit it was parsed with */
    language: string;
    /** the parse hit syntax it could not read; results may be partial */
    hasErrors: boolean;
}

/**
 * The language-specific words the IR needs from an adapter. Every one of these ends up in
 * `cfiwv-map/1` (evidence, unknowns, confidence_why), so core writes none of them itself: an
 * IR produced for another language must not claim macros, STL or translation units.
 */
export interface StaticVocab {
    /** Name prefixes that are noise in this language (STL helpers, runtime shims): folded, not drawn. */
    noisePrefixes: readonly string[];
    /** What the IR calls the evidence of a fact this adapter produced. */
    evidenceTag: string;
    /** The compile-time machinery a static parse cannot see (`unknowns[0].what`). */
    blindSpot: string;
    /** Why that blind spot matters (`unknowns[0].why`, after the file counts). */
    blindSpotWhy: string;
    /** What one name-resolution scope is called (`translation units`, `modules`, ...). */
    unitNoun: string;
    /** What the folded noise names are, e.g. `STL/runtime-like`. */
    noiseLabel: string;
    /** What a symbol with no body in the workspace is called, e.g. `external/prototype-only`. */
    externalLabel: string;
    /** The file-level edge kinds this adapter emits that the IR does not carry. */
    fileEdgeKinds: string;
    /** Graph node kinds that are declarations with no body in the workspace: counted, not drawn. */
    externalKinds: readonly string[];
}

export interface StaticSupport<Parsed extends ParsedSource = ParsedSource> {
    readonly meta: LanguageMeta;
    readonly vocab: StaticVocab;
    /** Load grammars / warm caches. Must be idempotent: callers may init on every build. */
    init(paths: { asAbsolutePath(relativePath: string): string }): Promise<void>;
    /**
     * How to name the parse unit of each file. Resolved once per file set because the answer
     * may depend on the whole set (a `.h` in a C++ tree is C++), and core calls it per file.
     */
    unitResolver(allPaths: readonly string[]): (path: string) => string;
    parse(filePath: string, text: string, unit: string): Parsed;
    buildGraph(sources: readonly SourceFile[], parsed: Map<string, Parsed>): GraphData;
    /**
     * Shape guard for a persisted parse result. Core only stores and hands entries back, so
     * only the adapter can tell a real result from a foreign or truncated one.
     */
    isParsed(value: unknown): value is Parsed;
}
