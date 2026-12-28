const assert = require('assert');
const {
  mergeArchitectureDelta,
  ARCHITECTURE_DELTA_SCHEMA,
} = require('../../src/core/architectures');
const {
  createAiSession,
  updateAiSession,
  validateAiSession,
} = require('../../src/core/aiSession');

const base = {
  schema: 'cfiwv-architectures/1',
  scopes: [{ id: 'kernel', title: 'Kernel', kind: 'system' }],
  objects: [],
  memberships: [],
  relations: [],
};

const delta = {
  schema: ARCHITECTURE_DELTA_SCHEMA,
  scope: 'kernel',
  add: {
    objects: [{ id: 'kernel.vfs', title: 'VFS', kind: 'subsystem', scope: 'kernel' }],
  },
};

const merged = mergeArchitectureDelta(base, delta);
assert.equal(merged.issues.length, 0);
assert.equal(merged.changed, true);
assert.equal(merged.doc.objects[0].id, 'kernel.vfs');

const duplicate = mergeArchitectureDelta(merged.doc, delta);
assert.equal(duplicate.changed, false);
assert.ok(duplicate.issues.some(issue => issue.code === 'ARCH-DELTA-DUP'));

const unknownScope = mergeArchitectureDelta(base, { ...delta, scope: 'missing' });
assert.ok(unknownScope.issues.some(issue => issue.code === 'ARCH-DELTA-SCOPE'));

const session = createAiSession('inspect kernel');
const next = updateAiSession(session, {
  step: { id: 'inspect', title: 'Inspect', status: 'in_progress' },
  artifact: { path: '.cfiwv/local/proposals/x.yaml', kind: 'delta' },
});
const checked = validateAiSession(next);
assert.equal(checked.issues.length, 0);
assert.equal(checked.session.currentStep, 'inspect');
assert.equal(checked.session.artifacts[0].kind, 'delta');

console.log('architecture delta and AI session: ok');
