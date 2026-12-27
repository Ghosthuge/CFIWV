// Skills: the map-making know-how ships with the plugin. `cfiwv skill` lists,
// installs and verifies the bundled SKILL.md files against an agent skill dir.
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const {
    checkSkills,
    defaultSkillDest,
    hashText,
    installSkills,
    listSkills,
    readFrontmatter,
    skillRoots,
    skillsDir,
} = require('../../src/core/skills.ts');

// --- bundled skills -------------------------------------------------------
const skills = listSkills(REPO);
assert.ok(skills.length >= 4, `expected >= 4 bundled skills, got ${skills.length}`);
const names = skills.map((skill) => skill.name);
assert.ok(names.includes('cfiwv-architecture'), `missing cfiwv-architecture in ${names.join(',')}`);
assert.ok(names.includes('cfiwv-scene'), `missing cfiwv-scene in ${names.join(',')}`);
assert.ok(names.includes('cfiwv-design'), `missing cfiwv-design in ${names.join(',')}`);
assert.ok(names.includes('cfiwv-diagram'), `missing cfiwv-diagram in ${names.join(',')}`);
for (const skill of skills) {
    assert.ok(skill.description.length > 20, `${skill.name}: description too short`);
    assert.strictEqual(skill.sha256, hashText(fs.readFileSync(skill.file, 'utf8')));
    // every skill comes from the single scanned root, and the dir name is unique
    assert.ok(skillRoots(REPO).some((root) => skill.dir.startsWith(root)), `${skill.dir} outside ${skillRoots(REPO).join(',')}`);
}
assert.strictEqual(new Set(skills.map((skill) => path.basename(skill.dir))).size, skills.length);

// every SKILL.md directory under skills/ shows up exactly once
for (const root of skillRoots(REPO)) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !fs.existsSync(path.join(root, entry.name, 'SKILL.md'))) continue;
        const matches = skills.filter((skill) => path.basename(skill.dir) === entry.name);
        assert.strictEqual(matches.length, 1, `${root}/${entry.name}: listed ${matches.length} times`);
        assert.strictEqual(matches[0].dir, path.join(skillsDir(REPO), entry.name), `${entry.name}: wrong source dir`);
    }
}
assert.strictEqual(readFrontmatter('no frontmatter').name, undefined);
assert.strictEqual(readFrontmatter('---\nname: x\ndescription: y z\n---\n# t').name, 'x');

// --- install / check / drift / force --------------------------------------
const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-skills-'));
try {
    let result = installSkills(REPO, dest);
    assert.strictEqual(result.installed.length, skills.length);
    assert.strictEqual(result.skipped.length, 0);
    assert.strictEqual(result.conflicts.length, 0);
    assert.strictEqual(checkSkills(REPO, dest).ok, true);

    result = installSkills(REPO, dest);
    assert.strictEqual(result.installed.length, 0);
    assert.strictEqual(result.skipped.length, skills.length);

    const victim = path.join(dest, path.basename(skills[0].dir), 'SKILL.md');
    fs.appendFileSync(victim, '\n<!-- local tweak -->\n');
    const drift = checkSkills(REPO, dest);
    assert.strictEqual(drift.ok, false);
    assert.strictEqual(drift.drift.length, 1);
    assert.strictEqual(drift.drift[0].installed !== null, true);

    result = installSkills(REPO, dest);
    assert.deepStrictEqual(result.conflicts, [skills[0].name]);
    assert.strictEqual(result.installed.length, 0);

    result = installSkills(REPO, dest, { force: true });
    assert.deepStrictEqual(result.installed, [skills[0].name]);
    assert.strictEqual(checkSkills(REPO, dest).ok, true);

    // skills/shared travels with the skills: four of them point at `../shared/...`, and that
    // path only resolves when the directory sits next to them in the agent's skill dir.
    const sharedFile = path.join(dest, 'shared', '00-运行环境与命令速查.md');
    assert.ok(fs.existsSync(sharedFile), 'skills/shared is installed next to the skills');
    assert.strictEqual(result.shared, 'skipped');

    // A skill is more than its SKILL.md: an edited reference file is drift too.
    const refDir = path.join(skills[0].dir, 'references');
    const refFile = path.join(dest, path.basename(skills[0].dir), 'references', fs.readdirSync(refDir)[0]);
    fs.appendFileSync(refFile, '\n<!-- local tweak -->\n');
    const refDrift = checkSkills(REPO, dest);
    assert.strictEqual(refDrift.ok, false);
    assert.deepStrictEqual(refDrift.drift.map((item) => item.name), [skills[0].name]);
    result = installSkills(REPO, dest);
    assert.deepStrictEqual(result.conflicts, [skills[0].name]);
    result = installSkills(REPO, dest, { force: true });
    assert.deepStrictEqual(result.installed, [skills[0].name]);
    assert.strictEqual(checkSkills(REPO, dest).ok, true);

    // shared follows the same contract: drift, conflict, then --force.
    fs.appendFileSync(sharedFile, '\n<!-- local tweak -->\n');
    assert.strictEqual(checkSkills(REPO, dest).shared.ok, false);
    result = installSkills(REPO, dest);
    assert.strictEqual(result.shared, 'conflict');
    result = installSkills(REPO, dest, { force: true });
    assert.strictEqual(result.shared, 'installed');
    assert.strictEqual(checkSkills(REPO, dest).ok, true);
} finally {
    fs.rmSync(dest, { recursive: true, force: true });
}

// --- default dest + CLI contract ------------------------------------------
assert.strictEqual(defaultSkillDest('/home/x'), path.join('/home/x', '.dsh', 'skills'));

const cli = path.join(REPO, 'out', 'cli', 'cfiwv.js');
if (fs.existsSync(cli)) {
    const root = execFileSync(process.execPath, [cli, 'skill', 'path'], { encoding: 'utf8' }).trim();
    assert.strictEqual(root, REPO);
    const listed = JSON.parse(execFileSync(process.execPath, [cli, 'skill', 'list', '--json'], { encoding: 'utf8' }));
    assert.strictEqual(listed.skills.length, skills.length);
}

console.log(`OK skills: ${skills.length} bundled (${names.join(', ')}), install/check/drift/force verified${fs.existsSync(cli) ? ' + CLI path/list' : ''}`);
