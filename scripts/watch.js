// Rebuilds the extension host and the canvas bundle on every change.
// Usage: node scripts/watch.js
const esbuild = require('esbuild');
const extension = require('./build-extension');
const canvas = require('./build-canvas');

extension.copyParsers();
for (const options of [extension.options, canvas.options]) esbuild.context(options).then(ctx => ctx.watch());
