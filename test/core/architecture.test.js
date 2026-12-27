// Architecture guards (the seams the refactor established). These are cheap text/registry
// checks that fail the moment a layer grows a dependency it promised not to have.
//
//   node test/run.js test/core/architecture.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
        return {};
    }
    return originalLoad.call(this, request, parent, isMain);
};

const repoRoot = path.resolve(__dirname, '../..');
// Recursive: a future src/core/adapters/x.ts must not escape the guards.
const sourcesIn = (dir) => {
    const out = [];
    const walk = (rel) => {
        for (const entry of fs.readdirSync(path.join(repoRoot, rel), { withFileTypes: true })) {
            const child = `${rel}/${entry.name}`;
            if (entry.isDirectory()) {
                walk(child);
            } else if (entry.name.endsWith('.ts')) {
                out.push({ rel: child, text: fs.readFileSync(path.join(repoRoot, child), 'utf8') });
            }
        }
    };
    walk(dir);
    return out;
};

// The headers talk about these imports, so comments are stripped before matching. The patterns
// cover every form that can pull a module in: `import x from`, `import type`, `export ... from`,
// a side-effect `import '...'`, a dynamic `import('...')`, `require()` and `require.resolve()`,
// with any number of `../` and any subpath.
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
const imports = (text, pattern) => {
    const code = stripComments(text);
    const spec = `['"](?:\\.\\./)*${pattern}(?:/[^'"]*)?['"]`;
    return (
        new RegExp(`(?:^|[\\s;}])(?:import|export)[^;]*?from\\s*${spec}`, 'm').test(code) ||
        new RegExp(`(?:^|[\\s;}])import\\s*${spec}`, 'm').test(code) ||
        new RegExp(`import\\s*\\(\\s*${spec}`, 'm').test(code) ||
        new RegExp(`require(?:\\.resolve)?\\s*\\(\\s*${spec}`, 'm').test(code)
    );
};

// --- R1: the headless half never imports vscode -----------------------------
const headless = [...sourcesIn('src/core'), ...sourcesIn('src/parser'), ...sourcesIn('src/graph'), ...sourcesIn('cli')];
for (const file of headless) {
    assert.ok(!imports(file.text, 'vscode'), `${file.rel} must not import vscode`);
}
console.log(`ok - ${headless.length} files under core/parser/graph/cli import no vscode`);

// --- R2: core holds no language: no parser, no builder, no editor adapter ----
const coreFiles = sourcesIn('src/core');
for (const file of coreFiles) {
    assert.ok(!imports(file.text, '(?:parser|graph)'), `${file.rel} must not import the C/C++ parser or graph builder`);
    assert.ok(!imports(file.text, 'lang'), `${file.rel} must not import an editor-side language adapter`);
}
console.log(`ok - ${coreFiles.length} core files import neither the parser, the builder nor the adapters`);

// --- an adapter must not claim to parse what its parser does not read --------
const { cppStatic } = require('../../src/parser/support.ts');
const { SOURCE_FILE } = require('../../src/parser');
const declared = cppStatic.meta.extensions;
assert.ok(declared.length > 0, 'the C/C++ adapter declares extensions');
for (const ext of declared) {
    assert.ok(SOURCE_FILE.test(`probe${ext}`), `${ext} is declared parsed but the C/C++ parser never reads it`);
}
console.log(`ok - every extension the C/C++ adapter declares (${declared.length}) is really read by the parser`);

// --- package.json language ids must match the registry -----------------------
const { allLanguageIds } = require('../../src/lang/registry.ts');
const ids = [...allLanguageIds()].sort();
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const { includeGlobsFor } = require('../../src/core/languages.ts');

const activated = pkg.activationEvents
    .filter((event) => event.startsWith('onLanguage:'))
    .map((event) => event.slice('onLanguage:'.length))
    .sort();
assert.deepStrictEqual(activated, ids, 'activationEvents must activate on exactly the registered language ids');

const whenIds = new Set();
JSON.stringify(pkg.contributes).replace(/editorLangId == ([A-Za-z0-9_-]+)/g, (_match, id) => {
    whenIds.add(id);
    return _match;
});
assert.deepStrictEqual([...whenIds].sort(), ids, 'every `when` clause must list exactly the registered language ids');
console.log(`ok - package.json activates on and gates on exactly the ${ids.length} registered language ids`);

// --- the documented default must be the real default -------------------------
const documented = pkg.contributes.configuration.properties['cfiwv.include'].default;
assert.deepStrictEqual(documented, [includeGlobsFor(cppStatic.meta)], 'the cfiwv.include default must be the adapter\'s own file set');
console.log(`ok - the documented cfiwv.include default is the real one (${documented[0]})`);
