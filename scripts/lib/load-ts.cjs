// scripts/lib/load-ts.cjs
// Register a tiny require hook so checkout scripts can reuse src/core/*.ts directly.
// Only checkout scripts need this; the published extension/CLI use bundled out/.
'use strict';
const fs = require('fs');
const path = require('path');

function registerTs(repoRoot) {
    if (require.extensions['.ts']) return;
    const esbuild = require(path.join(repoRoot, 'node_modules', 'esbuild'));
    require.extensions['.ts'] = (module, filename) => {
        const { code } = esbuild.transformSync(fs.readFileSync(filename, 'utf8'), {
            loader: 'ts',
            format: 'cjs',
            target: 'node18',
            sourcefile: filename,
        });
        module._compile(code, filename);
    };
}

module.exports = { registerTs };
