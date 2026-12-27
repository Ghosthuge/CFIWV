const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  findNearestCfiwvRoot,
  findCfiwvRoots,
  resolveCfiwvRoot,
  isCfiwvRoot,
} = require('../../src/core/workspaceRoot.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-root-'));
const make = (rel) => {
  const root = path.join(tmp, rel);
  fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
  fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), 'schema: cfiwv-groups/1\n');
  fs.mkdirSync(path.join(root, 'src', 'deep'), { recursive: true });
  return root;
};
try {
  const one = make('one');
  const two = make('two');
  const fixture = make(path.join('test', 'fixtures', 'layout-map'));
  assert.strictEqual(isCfiwvRoot(one), true);
  assert.strictEqual(isCfiwvRoot(fixture), true);
  assert.strictEqual(findNearestCfiwvRoot(path.join(one, 'src', 'deep')), fs.realpathSync(one));
  assert.deepStrictEqual(findCfiwvRoots([tmp]).map((x) => x.root).sort(), [fs.realpathSync(one), fs.realpathSync(two)].sort());
  assert.strictEqual(resolveCfiwvRoot({ activePath: path.join(one, 'src', 'deep'), workspaceFolders: [tmp] }).kind, 'nearest');
  assert.strictEqual(resolveCfiwvRoot({ workspaceFolders: [tmp] }).kind, 'ambiguous');
  assert.strictEqual(resolveCfiwvRoot({ explicit: two, workspaceFolders: [tmp] }).root, fs.realpathSync(two));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('OK workspace root resolution');
