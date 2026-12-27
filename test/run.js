// Runs the tests with TypeScript sources loadable and the tree-sitter parsers
// ready, so test files can require src/**/*.ts and call buildGraph directly.
//   node test/run.js                 every test, each in its own process
//   node test/run.js test/x.test.js  one test (or any script, e.g. test/dump.js)
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const suite = dir => {
  const abs = path.join(root, dir);
  return fs.existsSync(abs)
    ? fs.readdirSync(abs).filter(f => f.endsWith('.test.js')).sort().map(f => `${dir}/${f}`)
    : [];
};
const TESTS = suite('test/core').concat(suite('test/lang'));

const script = process.argv[2];
if (!script) {
  let failed = 0;
  const check = (name, args) => {
    const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
    if (r.status !== 0) {
      failed++;
      console.error(`FAILED: ${name}`);
    }
  };
  for (const t of TESTS) check(t, [__filename, t]);
  // The bundle VS Code loads, with plain node: catches what only breaks after bundling.
  require('../scripts/build-extension').build();
  // The canvas webview is a second bundle; without this a syntax error there only shows
  // up in the editor, never in `npm test`.
  const canvasBuild = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-canvas.js')], {
    cwd: root,
    stdio: 'inherit',
  });
  if (canvasBuild.status !== 0) {
    console.error('FAILED: canvas build');
    process.exit(1);
  }
  // The canvas bundle is loaded by the webview: any node builtin means a core module with
  // fs slipped in through a *runtime* import (this once blanked the panel).
  const canvasBundle = fs.readFileSync(path.join(root, 'media', 'dist', 'canvas.js'), 'utf8');
  const leaked = ['node:fs', 'node:path', 'require("fs")', "require('fs')"].filter((marker) => canvasBundle.includes(marker));
  if (leaked.length > 0) {
    console.error(`FAILED: canvas bundle contains node builtins: ${leaked.join(', ')}`);
    process.exit(1);
  }
  // Build success only proves the bundle compiles; boot it in a real browser when one is
  // available (a TDZ crash once made the panel blank while every build and test passed).
  let skipped = 0;
  // Headless-browser checks: 0 ok, 77 skipped, else failed. In WSL the only Chromium-family
  // browser lives on the Windows side, so a skipped local run is retried with the Windows
  // node (headless Edge + CDP over 127.0.0.1).
  const windowsNode = '/mnt/c/Program Files/nodejs/node.exe';
  const runScript = (script, viaWindowsNode) => {
    const file = path.join(root, script);
    if (!viaWindowsNode) {
      return spawnSync(process.execPath, [file], { cwd: root, stdio: 'inherit' });
    }
    const winPath = require('child_process').execFileSync('wslpath', ['-w', file]).toString().trim();
    return spawnSync(windowsNode, [winPath], { stdio: 'inherit' });
  };
  const runBrowserCheck = (name, script) => {
    // The first (local) attempt is piped: in WSL it typically skips without a browser, and
    // printing that SKIPPED next to the successful Windows run reads like the check did not
    // happen. Its output is replayed only when the fallback is unavailable or also skipped.
    let result = spawnSync(process.execPath, [path.join(root, script)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    const canFallback = result.status === 77 && process.platform === 'linux' && fs.existsSync(windowsNode);
    if (canFallback) {
      result = runScript(script, true);
    } else {
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }
    if (result.status === 77) {
      skipped += 1;
      console.log(`SKIPPED: ${name} (no Chromium-family browser)`);
    } else if (result.status !== 0) {
      failed += 1;
      console.error(`FAILED: ${name}`);
    }
  };
  runBrowserCheck('canvas smoke', 'scripts/canvas-smoke.mjs');
  runBrowserCheck('interaction smoke', 'scripts/interaction-smoke.mjs');
  // The acceptance metrics only describe the picture if the measured polyline is the drawn
  // one; this renders the committed fixture in a real browser and diffs every edge path.
  runBrowserCheck('canvas geometry', 'scripts/canvas-geometry-check.mjs');
  check('scripts/canvas-check.cjs', [path.join(root, 'scripts', 'canvas-check.cjs')]);
  const total = TESTS.length + 4;
  console.log(
    failed
      ? `${failed} of ${total} checks failed`
      : `all ${total - skipped} checks passed${skipped ? ` (${skipped} skipped)` : ''}`,
  );
  process.exit(failed ? 1 : 0);
}

// Compile .ts on require (type checking is `npm run typecheck`).
const esbuild = require('esbuild');
require.extensions['.ts'] = (module, filename) => {
  const { code } = esbuild.transformSync(fs.readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: filename });
  module._compile(code, filename);
};

// The script sees its own arguments at process.argv[2...], as if run with node directly.
process.argv.splice(1, 1);
require('../scripts/build-extension').copyParsers();
require('../src/parser')
  .initParsers({ asAbsolutePath: p => path.join(root, p) })
  .then(() => require(path.resolve(root, script)))
  .catch(err => {
    console.error(err);
    process.exit(1);
  });
