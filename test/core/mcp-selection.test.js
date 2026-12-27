// test/core/mcp-selection.test.js
// The selection file is the hand-off between the VS Code canvas and the MCP server, so the
// format, the atomic write and the root validation are pinned here. The trust boundary is:
// a root without `.cfiwv/groups.yaml` is refused, a record that belongs to another workspace
// is never used, and the file is written 0600 inside a 0700 directory via tmp + rename.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    SELECTION_VERSION,
    WORKSPACE_SELECTION_REL,
    buildSelectionRecord,
    clearSelection,
    defaultHome,
    globalSelectionPath,
    isSelectionRecord,
    readGlobalSelection,
    readSelectionFile,
    readSelectionForRoot,
    readWorkspaceSelection,
    resolveSelectionRoot,
    validateRoot,
    workspaceSelectionPath,
    writeSelection,
    writeSelectionFile,
} = require('../../src/mcp/selection.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-mcp-selection-'));
const home = path.join(tmp, 'home');
fs.mkdirSync(home, { recursive: true });
const root = path.join(tmp, 'workspace');
fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), 'schema: cfiwv-groups/1\nnodes: []\n', 'utf8');
// --- 0) the home directory must not be the WSL-inherited `/` --------------
// `wsl.exe` hands the Linux process the Windows HOME (often `/`), and libuv would then
// report os.homedir() === '/'. The extension writes /root/.cfiwv, so the server must
// resolve the passwd home instead. Tests can still point HOME at a temp dir.
const passwdHome = os.userInfo().homedir;
const savedHome = process.env.HOME;
process.env.HOME = '/';
assert.strictEqual(defaultHome(), passwdHome, 'HOME=/ falls back to the passwd home');
process.env.HOME = '';
assert.strictEqual(defaultHome(), passwdHome, 'an empty HOME falls back to the passwd home');
process.env.HOME = path.join(tmp, 'custom-home');
assert.strictEqual(defaultHome(), path.join(tmp, 'custom-home'), 'a real HOME is honoured');
process.env.HOME = savedHome;
console.log('ok - HOME=/ (the wsl.exe hand-off) does not move the global selection to /.cfiwv');

const record = {
    v: SELECTION_VERSION,
    root,
    sym: 'function:src/a.cpp:main',
    mapHash: 'a'.repeat(64),
    level: 1,
    updatedAt: new Date().toISOString(),
};

// --- 1) root validation -----------------------------------------------------
assert.deepStrictEqual(validateRoot(root), { ok: true, root: fs.realpathSync(root) });
assert.strictEqual(validateRoot(path.join(tmp, 'missing')).ok, false, 'a missing root is refused');
const noGroups = path.join(tmp, 'no-groups');
fs.mkdirSync(noGroups, { recursive: true });
const noGroupsResult = validateRoot(noGroups);
assert.strictEqual(noGroupsResult.ok, false);
assert.ok(noGroupsResult.reason.includes('groups.yaml'), noGroupsResult.reason);
assert.strictEqual(validateRoot(path.join(root, '.cfiwv', 'groups.yaml')).ok, false, 'a file is not a root');
assert.strictEqual(validateRoot('').ok, false);
assert.strictEqual(validateRoot(123).ok, false);
assert.strictEqual(validateRoot(root).reason, undefined, 'a refusal carries no absolute path');
console.log('ok - validateRoot accepts only a directory with .cfiwv/groups.yaml');

// --- 2) record shape --------------------------------------------------------
assert.strictEqual(isSelectionRecord(record), true);
assert.strictEqual(isSelectionRecord({ ...record, v: 2 }), false, 'wrong version is refused');
assert.strictEqual(isSelectionRecord({ ...record, root: 'relative/root' }), false, 'relative root is refused');
assert.strictEqual(isSelectionRecord({ ...record, sym: 'x\ny' }), false, 'newline in sym is refused');
assert.strictEqual(isSelectionRecord({ ...record, level: '1' }), false);
assert.strictEqual(isSelectionRecord(null), false);
assert.strictEqual(isSelectionRecord('{}'), false);
assert.strictEqual(buildSelectionRecord(root, { sym: '  function:x:y  ', mapHash: 'b'.repeat(64), level: 4 }).sym, 'function:x:y');
assert.strictEqual(buildSelectionRecord(root, { level: 99 }).level, 10, 'level is clamped');
assert.strictEqual(buildSelectionRecord(root, {}).sym, '', 'no sym means "nothing selected"');
assert.ok(isSelectionRecord(buildSelectionRecord(root, { sym: 'function:x:y' })));
console.log('ok - selection records are validated field by field (unknown fields are ignored)');

// --- 3) atomic write + read + permissions ----------------------------------
const workspaceFile = workspaceSelectionPath(root);
assert.strictEqual(workspaceFile, path.join(root, ...WORKSPACE_SELECTION_REL.split('/')));
writeSelectionFile(workspaceFile, record, root);
const read = readSelectionFile(workspaceFile);
assert.strictEqual(read.ok, true);
assert.deepStrictEqual(read.record, record);
assert.strictEqual(fs.statSync(workspaceFile).mode & 0o777, 0o600, 'the file is private');
assert.strictEqual(fs.statSync(path.dirname(workspaceFile)).mode & 0o777, 0o700, 'the local dir is private');
const leftovers = fs.readdirSync(path.dirname(workspaceFile)).filter((name) => name.endsWith('.tmp'));
assert.deepStrictEqual(leftovers, [], 'the atomic rename leaves no temp file');
// Backdating the file and re-writing proves the tmp file is renamed, not appended in place.
fs.writeFileSync(workspaceFile, 'garbage', 'utf8');
writeSelectionFile(workspaceFile, record, root);
assert.deepStrictEqual(readSelectionFile(workspaceFile).record, record);
console.log('ok - writes are atomic (0600 file in a 0700 dir) and round-trip exactly');

// --- 4) malformed files are refused, not trusted ---------------------------
fs.writeFileSync(workspaceFile, '{not json', 'utf8');
assert.deepStrictEqual(readSelectionFile(workspaceFile), { ok: false, reason: 'invalid' });
fs.writeFileSync(workspaceFile, JSON.stringify({ ...record, v: 9 }), 'utf8');
assert.deepStrictEqual(readSelectionFile(workspaceFile), { ok: false, reason: 'invalid' });
fs.writeFileSync(workspaceFile, 'x'.repeat(70 * 1024), 'utf8');
assert.deepStrictEqual(readSelectionFile(workspaceFile), { ok: false, reason: 'invalid' }, 'oversized files are refused');
assert.deepStrictEqual(readSelectionFile(path.join(tmp, 'nope.json')), { ok: false, reason: 'missing' });
assert.throws(() => writeSelectionFile(workspaceFile, { ...record, v: 9 }, root), /invalid selection record/);
assert.strictEqual(
    isSelectionRecord({ ...record, updatedAt: 'x'.repeat(5000) }),
    false,
    'an oversized updatedAt is refused',
);
console.log('ok - malformed/oversized/foreign-version selection files are refused');

// --- 4b) a symlinked .cfiwv/local must not be followed (M1) -----------------
const victim = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-victim-'));
fs.writeFileSync(path.join(victim, 'keep.txt'), 'keep', 'utf8');
const attackRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-attack-'));
fs.mkdirSync(path.join(attackRoot, '.cfiwv'));
fs.symlinkSync(victim, path.join(attackRoot, '.cfiwv', 'local'));
assert.throws(
    () => writeSelectionFile(path.join(attackRoot, '.cfiwv', 'local', 'ai-selection.json'), record, attackRoot),
    /symlink|non-directory/,
    'a symlinked .cfiwv/local is refused',
);
assert.strictEqual(fs.readdirSync(victim).includes('ai-selection.json'), false, 'the victim dir got no file');
assert.strictEqual(fs.statSync(victim).mode & 0o777, 0o700, 'the victim dir mode is untouched');
console.log('ok - a symlinked .cfiwv/local is refused without touching the target');

// --- 5) workspace + global copies, and root isolation ----------------------
assert.strictEqual(writeSelection(root, { sym: record.sym, mapHash: record.mapHash, level: 1 }, home).record.sym, record.sym);
const globalFile = globalSelectionPath(home);
assert.strictEqual(globalFile, path.join(home, '.cfiwv', 'ai-selection.json'));
assert.strictEqual(fs.existsSync(globalFile), true, 'the global copy exists');
const globalRecord = readGlobalSelection(home);
assert.strictEqual(globalRecord.sym, record.sym);
assert.strictEqual(globalRecord.root, fs.realpathSync(root));
const forRoot = readSelectionForRoot(root, home);
assert.ok(forRoot, 'the selection resolves for its own root');
assert.strictEqual(forRoot.source, 'workspace');
assert.strictEqual(readSelectionForRoot(noGroups, home), undefined, 'another root never borrows the selection');
fs.unlinkSync(workspaceFile);
const fromGlobal = readSelectionForRoot(root, home);
assert.ok(fromGlobal, 'the global copy is the fallback when the workspace file is gone');
assert.strictEqual(fromGlobal.source, 'global');
console.log('ok - workspace + global copies are written and never leak across workspaces');

// --- 6) clearing and root resolution --------------------------------------
const cleared = clearSelection(root, { level: 0, home });
assert.strictEqual(cleared.sym, '', 'clearing writes an empty sym, not a stale node');
assert.strictEqual(readSelectionForRoot(root, home).record.sym, '');
fs.unlinkSync(workspaceFile);
assert.strictEqual(readGlobalSelection(home).sym, '', 'the global copy is cleared too');
assert.deepStrictEqual(resolveSelectionRoot({ home }), { ok: true, root: fs.realpathSync(root) });
assert.deepStrictEqual(resolveSelectionRoot({ root, home }), { ok: true, root: fs.realpathSync(root) });
const emptyHome = path.join(tmp, 'empty-home');
fs.mkdirSync(emptyHome, { recursive: true });
const none = resolveSelectionRoot({ home: emptyHome });
assert.strictEqual(none.ok, false);
assert.ok(none.reason.includes('选中'), none.reason);
// An explicit --root wins over the global selection and is validated.
const explicit = resolveSelectionRoot({ root: noGroups, home });
assert.strictEqual(explicit.ok, false);
assert.ok(explicit.reason.includes('groups.yaml'), explicit.reason);
assert.strictEqual(readWorkspaceSelection(root, emptyHome), undefined, 'no workspace file in an empty home');
fs.writeFileSync(workspaceFile, JSON.stringify({ ...record, root: noGroups }), 'utf8');
assert.strictEqual(readWorkspaceSelection(root, home), undefined, 'a workspace copy recorded for another root is ignored');
console.log('ok - clearSelection drops the node; explicit --root wins and is validated');

console.log('mcp-selection: all checks passed');
process.exit(0);
