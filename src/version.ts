// src/version.ts
// Build-time injected version. The build script reads package.json and defines
// CFIWV_VERSION at compile time. This file re-exports it for type safety.

declare const CFIWV_VERSION: string;

export const version: string = CFIWV_VERSION;
