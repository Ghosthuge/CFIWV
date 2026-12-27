// src/parser/support.ts
// The C/C++ static adapter: the one place that wires the tree-sitter parser and the graph
// builder into core's language-neutral facts pipeline (src/core/static.ts). Core never names
// a grammar; everything language-shaped about the fact table is declared here.

import type { GraphData, SourceFile } from '../core/types';
import type { StaticSupport } from '../core/static';
import { CPP_META } from '../core/languages';
import { buildGraph } from '../graph/builder';
import { hasCppFiles, initParsers, languageFor, parseSource } from './index';
import type { Language, ParsedFile } from './types';

/**
 * Noise names: STL/compiler-internal helpers and
 * C-runtime-ish prefixes. These are folded (counted, not drawn) on F.
 */
const CPP_NOISE_PREFIXES = [
    'operator',
    'std::',
    '__gnu_cxx',
    '__cxx',
    'memcpy',
    'memset',
    'memmove',
    'vector',
    'string',
    'map',
    'shared_ptr',
];

/**
 * A persisted entry is only reusable when every collection the builder reads is present and
 * holds objects: an entry from an older element shape must be re-parsed, never handed over.
 */
function looksLikeParsedFile(value: unknown): value is ParsedFile {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const parsed = value as Partial<ParsedFile>;
    const collections = [parsed.includes, parsed.functions, parsed.calls, parsed.types, parsed.typeRefs];
    return (
        typeof parsed.filePath === 'string' &&
        typeof parsed.hash === 'string' &&
        collections.every(
            (collection) =>
                Array.isArray(collection) && collection.every((item) => item !== null && typeof item === 'object'),
        )
    );
}

/** Only `languageFor` ever produces these two, so narrowing here cannot invent a grammar. */
function asUnit(unit: string): Language {
    return unit === 'c' ? 'c' : 'cpp';
}

export const cppStatic: StaticSupport<ParsedFile> = {
    meta: CPP_META,
    vocab: {
        noisePrefixes: CPP_NOISE_PREFIXES,
        evidenceTag: 'tree-sitter',
        blindSpot: 'macro-expanded code and preprocessor branches',
        blindSpotWhy: 'macro-generated calls and aliases are invisible to a static parse',
        unitNoun: 'translation units',
        noiseLabel: 'STL/runtime-like',
        externalLabel: 'external/prototype-only',
        fileEdgeKinds: 'include/pair/proto-def',
        externalKinds: ['prototype'],
    },

    init: (paths) => initParsers(paths),

    unitResolver: (allPaths) => {
        const hasCpp = hasCppFiles(allPaths);
        return (path: string) => languageFor(path, hasCpp);
    },

    parse: (filePath, text, unit) => parseSource(filePath, text, asUnit(unit)),

    buildGraph: (sources: readonly SourceFile[], parsed: Map<string, ParsedFile>): GraphData =>
        buildGraph([...sources], parsed),

    isParsed: looksLikeParsedFile,
};
