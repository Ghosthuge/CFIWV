// src/lang/cpp.ts
// C/C++ adapter: a thin wrapper over src/cppTarget.ts so the registry can treat every
// language the same way. Behaviour is intentionally identical to the pre-refactor code,
// including the text fallback (ADR D3 keeps that fallback C++-only).

import { CPP_META } from '../core/languages';
import { splitQName } from '../core/sym';
import { documentFunctions, resolveFunctionAt } from '../cppTarget';
import type { FunctionEntry, LanguageSupport, ResolveResult } from './types';

export const cppSupport: LanguageSupport = {
    id: CPP_META.id,
    extensions: CPP_META.extensions,
    languageIds: CPP_META.languageIds,

    async resolveAt(document, rel, line, column): Promise<ResolveResult> {
        const resolved = await resolveFunctionAt(document, rel, line, column);
        if (!resolved) {
            return { reason: 'not-a-function' };
        }
        return { focus: resolved.focus, source: resolved.source };
    },

    async listFunctions(document): Promise<FunctionEntry[]> {
        const functions = await documentFunctions(document);
        return functions.map((fn) => ({
            label: fn.label,
            line: fn.line,
            kind: fn.qname && splitQName(fn.qname).length > 1 ? 'method' : 'function',
            qname: fn.qname,
        }));
    },
};
