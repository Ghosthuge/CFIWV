#!/usr/bin/env node
if (Number(process.versions.node.split('.')[0]) < 18) {
    console.error('canvas-check: needs Node >= 18 (running ' + process.versions.node + '); e.g. nvm use 20');
    process.exit(2);
}
// scripts/canvas-check.cjs
// Thin checkout wrapper around the one real checker (`src/core/canvasCheck.ts`, also
// bundled into `cfiwv map check`). Keeping a second copy here drifted in the past and
// made the script and the CLI disagree; this file only registers the TS require hook,
// preserves the old "default root = plugin checkout" behaviour, and forwards argv.
'use strict';
const path = require('path');
const { registerTs } = require('./lib/load-ts.cjs');

const REPO = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const hasRoot = argv.includes('--root');
const wantsHelp = argv.includes('--help') || argv.includes('-h');
if (!hasRoot && !wantsHelp) {
    argv.push('--root', REPO);
}

registerTs(REPO);
const { runCanvasCheck } = require(path.join(REPO, 'src/core/canvasCheck.ts'));
runCanvasCheck(argv)
    .then((code) => process.exit(code))
    .catch((error) => {
        console.error(`canvas-check: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(2);
    });
