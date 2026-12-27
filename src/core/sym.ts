// src/core/sym.ts
// Symbol ids shared by the canvas, the W / I projection and the CLI.
//
// An id is `<kind>:<rel file>[:<qname>]` — deliberately without a line number: the
// path is relative to the analysed root and the qualified name is stable, so an id
// survives edits. A stored line would rot within days, which is why every reader
// re-resolves the location from the file when it needs to jump.

import type { IrNodeKind } from './types';

export type TrailSymKind = IrNodeKind | 'file';

/**
 * Canonical scope separator of a qualified name (`ns::Cls::run`). Core, the language adapters
 * and the host all go through this module; the C/C++ extractor (src/parser/extract.ts,
 * src/graph/builder.ts) still spells the separator itself, because it is the one producer
 * that has to stay in step with the tree-sitter grammars (ADR D1).
 */
export const QNAME_SEP = '::';

/** `ns::Cls::run` → ['ns', 'Cls', 'run']; empty segments are dropped. */
export function splitQName(qname: string): string[] {
    return qname.split(QNAME_SEP).filter(Boolean);
}

/** `ns::Cls::run` → `run`; a name without a scope comes back unchanged. */
export function leafQName(qname: string): string | undefined {
    return splitQName(qname).pop();
}

/** `ns::Cls::run` → `ns::Cls`; undefined when the name carries no scope. */
export function parentQName(qname: string): string | undefined {
    const cut = qname.lastIndexOf(QNAME_SEP);
    return cut > 0 ? qname.slice(0, cut) : undefined;
}

/** `<kind>:<rel file>[:<qname>]` */
export function makeTrailSym(kind: TrailSymKind, file: string, qname?: string): string {
    const rel = file.replace(/\\/g, '/');
    return qname ? `${kind}:${rel}:${qname}` : `${kind}:${rel}`;
}

export function parseTrailSym(sym: string): { kind?: string; file?: string; qname?: string } {
    const first = sym.indexOf(':');
    if (first < 0) {
        return { file: sym };
    }
    const kind = sym.slice(0, first);
    const rest = sym.slice(first + 1);
    const second = rest.indexOf(':');
    if (second < 0) {
        return { kind, file: rest };
    }
    return { kind, file: rest.slice(0, second), qname: rest.slice(second + 1) };
}

/** `ns::Class::method` → `Class::method` (namespaces are noise in a node label). */
export function shortQName(qname: string): string {
    const parts = splitQName(qname);
    return parts.length <= 2 ? parts.join(QNAME_SEP) : parts.slice(-2).join(QNAME_SEP);
}

/**
 * The `symbols:` fields an id already determines, so nobody has to retype them.
 *
 * `line` is deliberately absent: ids carry no line number (see the header), so it stays a
 * fact the IR or the author supplies. An id that is not `<kind>:<file>[:<qname>]` derives
 * nothing — a `group:<id>` ref or a bare word must not grow a bogus `file:`.
 */
export function derivedAnnotationFields(id: string): { kind?: string; file?: string; className?: string } {
    const parsed = parseTrailSym(id);
    const out: { kind?: string; file?: string; className?: string } = {};
    // `group:<id>` / `band:<id>` refs are not symbols: the rest of the token is a name, not a
    // path, so deriving `file:` from them would be a lie.
    if (!parsed.kind || !parsed.file || parsed.kind === 'group' || parsed.kind === 'band') {
        return out;
    }
    out.kind = parsed.kind;
    out.file = parsed.file;
    if (parsed.kind === 'method' && parsed.qname) {
        // The owner class is the second-to-last segment (`ns::Cls::run` -> `Cls`), the same
        // rule the editor attach path uses.
        const parts = splitQName(parsed.qname);
        if (parts.length >= 2) {
            out.className = parts[parts.length - 2];
        }
    }
    return out;
}
