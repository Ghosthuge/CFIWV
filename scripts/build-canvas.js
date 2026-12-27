#!/usr/bin/env node
// scripts/build-canvas.js
//
// Bundles the relation-canvas webview entry (media/canvas/main.jsx) into a
// single IIFE script for the webview panel: media/dist/canvas.js (+ source map).
// The stylesheet is NOT bundled: the host loads media/canvas/canvas.css with a
// <link> tag, so the JS stays pure script.
//
// Usage:
//   node scripts/build-canvas.js            # one-off build
//   node scripts/build-canvas.js --watch    # rebuild on change
//   node scripts/build-canvas.js --minify   # minified one-off build
//
// Same shape as scripts/build-chain.js so every panel builds the same way.

'use strict';

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const outfile = path.join(root, 'media', 'dist', 'canvas.js');

const argv = process.argv.slice(2);
const watch = argv.includes('--watch');
const minify = argv.includes('--minify');

/** @type {import('esbuild').BuildOptions} */
const options = {
    entryPoints: [path.join(root, 'media', 'canvas', 'main.jsx')],
    outfile,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    jsx: 'automatic',
    loader: { '.jsx': 'jsx' },
    define: { 'process.env.NODE_ENV': '"production"' },
    sourcemap: true,
    minify,
    logLevel: 'info'
};

function report() {
    try {
        const bytes = fs.statSync(outfile).size;
        console.log(`[build-canvas] wrote ${path.relative(root, outfile)} (${bytes} bytes)`);
    } catch (err) {
        console.error(`[build-canvas] output missing: ${outfile}`);
        throw err;
    }
}

// Packaging copies the bundle immediately after this call returns.
function build(extra = {}) {
    const result = esbuild.buildSync({ ...options, ...extra });
    report();
    return result;
}

async function main() {
    if (watch) {
        const context = await esbuild.context(options);
        await context.watch();
        report();
        console.log('[build-canvas] watching media/canvas/ ...');
        return;
    }
    await build();
}

if (require.main === module) {
    main().catch((err) => {
        console.error('[build-canvas] build failed');
        console.error(err && err.message ? err.message : err);
        process.exit(1);
    });
}

module.exports = { build, options };
