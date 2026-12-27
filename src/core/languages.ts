// src/core/languages.ts
// Which languages exist, as pure data. Deliberately free of `vscode`: the headless facts
// path (`cfiwv index`, the CLI) reads it, so it must load outside the extension host. The
// adapters in src/lang implement the editor-facing behaviour for these entries and take
// their id / extensions / languageIds from here, so there is exactly one list to edit when
// a language is added.

export interface LanguageMeta {
    /** Stable id: 'cpp' | 'typescript' | ... */
    readonly id: string;
    /** Lower-case extensions including the dot: ['.ts', '.tsx']. */
    readonly extensions: readonly string[];
    /** VS Code languageIds, for selectors and `when` clauses. */
    readonly languageIds: readonly string[];
    /** True when a grammar in `parsers/` can turn the file into static facts (ADR D4). */
    readonly parsed: boolean;
}

export const CPP_META: LanguageMeta = {
    id: 'cpp',
    extensions: [
        '.c', '.cc', '.cpp', '.cxx', '.c++',
        '.h', '.hh', '.hpp', '.hxx', '.h++',
        '.inl', '.ipp', '.tpp',
    ],
    languageIds: ['c', 'cpp'],
    parsed: true,
};

export const TYPESCRIPT_META: LanguageMeta = {
    id: 'typescript',
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    languageIds: ['typescript', 'typescriptreact', 'javascript', 'javascriptreact'],
    parsed: false,
};

export const PYTHON_META: LanguageMeta = {
    id: 'python',
    extensions: ['.py', '.pyi', '.pyw'],
    languageIds: ['python'],
    parsed: false,
};

export const LANGUAGES: readonly LanguageMeta[] = [CPP_META, TYPESCRIPT_META, PYTHON_META];

/**
 * Globs for the static fact table (`cfiwv index`): only the languages a parser exists for.
 * A TypeScript file must never be fed to the C/C++ tree-sitter grammars.
 */
/** The scan glob for one language. */
export function includeGlobsFor(meta: LanguageMeta): string {
    if (meta.extensions.length === 0) {
        // `**/*{}` compiles to a regex that matches every path, which would feed the whole
        // workspace to this adapter's grammar.
        throw new Error(`language ${meta.id} declares no extensions`);
    }
    return `**/*.{${meta.extensions.map((ext) => ext.replace(/^\./, '')).join(',')}}`;
}

export function includeGlobs(): string[] {
    return LANGUAGES.filter((language) => language.parsed).map(includeGlobsFor);
}
