// src/core/vocab.ts
// The kind vocabulary every layer shares. The IR kind union lives in core/types.ts; these
// sets are the one place that says which of those kinds are callable, which can own members
// and which name a type — so a new language maps its symbols onto these kinds instead of
// teaching the core new words.

import type { IrNodeKind } from './types';

/** Kinds a call edge can point at; they own the F layer. */
export const CALLABLE_KINDS: readonly IrNodeKind[] = ['function', 'method'];

/** Kinds that can own members (a `contains` edge starts here). */
export const CONTAINER_KINDS: readonly IrNodeKind[] = ['class', 'struct', 'namespace'];

/** Kinds that name a user type. */
export const TYPE_KINDS: readonly IrNodeKind[] = ['class', 'struct', 'enum', 'typedef'];

/** Kinds that can be the class of a method or field. */
export const CLASS_KINDS: readonly IrNodeKind[] = ['class', 'struct'];

/**
 * The helpers take a plain string: callers hold `IrNodeKind`, `GraphNode['kind']` or a
 * `FocusKind`, and an unknown word must answer false rather than fail to compile.
 */
export function isCallable(kind: string | undefined): boolean {
    return kind !== undefined && (CALLABLE_KINDS as readonly string[]).includes(kind);
}

export function isContainer(kind: string | undefined): boolean {
    return kind !== undefined && (CONTAINER_KINDS as readonly string[]).includes(kind);
}

export function isTypeKind(kind: string | undefined): boolean {
    return kind !== undefined && (TYPE_KINDS as readonly string[]).includes(kind);
}

export function isClassKind(kind: string | undefined): boolean {
    return kind !== undefined && (CLASS_KINDS as readonly string[]).includes(kind);
}
