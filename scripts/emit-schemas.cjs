// Writes media/schemas/*.json from src/core/schemas.ts, so the editor contribution and the
// in-extension validator can never drift apart: one source (the TS objects), two consumers.
//
//   node scripts/emit-schemas.cjs            write the files
//   node scripts/emit-schemas.cjs --check    fail when a committed file is stale
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const OUT_DIR = path.join(REPO, 'media', 'schemas');
const CHECK = process.argv.includes('--check');

const esbuild = require(path.join(REPO, 'node_modules/esbuild'));
require.extensions['.ts'] = (module, filename) => {
    const { code } = esbuild.transformSync(fs.readFileSync(filename, 'utf8'), {
        loader: 'ts',
        format: 'cjs',
        target: 'node18',
        sourcefile: filename,
    });
    module._compile(code, filename);
};

const { MAP_SCHEMAS } = require(path.join(REPO, 'src/core/schemas.ts'));

const wanted = new Map();
for (const entry of MAP_SCHEMAS) {
    const file = path.join(OUT_DIR, `${entry.name}.json`);
    wanted.set(file, `${JSON.stringify(entry.schema, null, 2)}\n`);
}

let stale = 0;
for (const [file, text] of wanted) {
    const rel = path.relative(REPO, file);
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    if (current === text) {
        console.log(`ok      ${rel}`);
        continue;
    }
    if (CHECK) {
        console.error(`STALE   ${rel}`);
        stale += 1;
        continue;
    }
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
    console.log(`write   ${rel}`);
}

// A schema file that no entry asks for would keep lying to the editor after a rename.
for (const name of fs.existsSync(OUT_DIR) ? fs.readdirSync(OUT_DIR) : []) {
    if (!name.endsWith('.json')) {
        continue;
    }
    if (![...wanted.keys()].some((file) => path.basename(file) === name)) {
        console.error(`ORPHAN  media/schemas/${name}`);
        stale += 1;
    }
}

if (CHECK && stale > 0) {
    console.error(`\n${stale} schema file(s) out of date — run: node scripts/emit-schemas.cjs`);
    process.exit(1);
}
