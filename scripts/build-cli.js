#!/usr/bin/env node
// scripts/build-cli.js
//
// Bundles cli/cfiwv.ts (plus everything it imports from src/core) into
// out/cli/cfiwv.js, then installs a thin shell shim at out/cli/cfiwv so the
// command can be run directly from a checkout:
//
//     node out/cli/cfiwv.js index --root /path/to/project
//     ./out/cli/cfiwv map --layer W --root /path/to/project --format svg --out w.svg
//
// The bundle is CJS on purpose: core/ must stay free of `vscode`, and the CLI
// is the proof of that (it runs under plain node, no extension host).

const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'out', 'cli');
const entry = path.join(root, 'cli', 'cfiwv.ts');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

async function main() {
    // 1. the parser wasm files live in out/parsers and are loaded at runtime.
    try {
        const { copyParsers } = require('./build-extension.js');
        if (typeof copyParsers === 'function') {
            copyParsers();
        }
    } catch (error) {
        console.warn('[build-cli] could not copy parsers:', error && error.message ? error.message : error);
    }

    // 2. bundle
    fs.mkdirSync(outDir, { recursive: true });
    await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        platform: 'node',
        // Bundle static imports instead of jsonc-parser's UMD factory and dynamic require.
        alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
        format: 'cjs',
        target: 'node18',
        outfile: path.join(outDir, 'cfiwv.js'),
        sourcemap: false,
        logLevel: 'info',
        // Two issues at once: the shebang the bundle needs, and web-tree-sitter's
        // ESM build reading import.meta.url (absent in a CommonJS bundle) — same
        // shim scripts/build-extension.js uses for the extension host.
        banner: {
            js: [
                '#!/usr/bin/env node',
                "const importMetaUrl = require('url').pathToFileURL(__filename).href;",
            ].join('\n'),
        },
        define: { 'import.meta.url': 'importMetaUrl', CLI_VERSION: JSON.stringify(pkg.version) },
    });

    // 3. shim so `out/cli/cfiwv` works from a shell
    const shim = path.join(outDir, 'cfiwv');
    fs.writeFileSync(
        shim,
        ['#!/bin/sh', 'exec node "$(dirname "$0")/cfiwv.js" "$@"', ''].join('\n'),
        { encoding: 'utf8' }
    );
    fs.chmodSync(shim, 0o755);
    console.log('[build-cli] wrote', path.relative(root, path.join(outDir, 'cfiwv.js')), 'and out/cli/cfiwv');
}

main().catch((error) => {
    console.error('[build-cli] failed:', error);
    process.exit(1);
});
