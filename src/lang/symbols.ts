// src/lang/symbols.ts
// The single place that turns (kind, file, scope chain) into a canonical symbol id.
// Hosts and adapters must call this instead of building ids by hand (ADR D8).

import { makeTrailSym, QNAME_SEP } from '../core/sym';
import type { FocusKind } from './types';

/** `<kind>:<relative path>[:<qname>]`; qname is a `::`-joined scope chain. */
export function symbolId(kind: FocusKind, file: string, scopeChain?: readonly string[]): string {
    const qname = scopeChain && scopeChain.length > 0 ? scopeChain.join(QNAME_SEP) : undefined;
    return makeTrailSym(kind, file, qname);
}
