// scripts/release.cjs — v6 release ritual.
//
// Rule: every package gets a fresh version; the same version is never packaged twice.
// Skills ship inside the VSIX, so the version is also the skills identity — but the skills
// mirror is checked so "the version" cannot silently claim content that was never synced.
//
// Usage:
//   node scripts/release.cjs [patch|minor|major] [--dry-run] [--allow-dirty] [--tag] [--skip-tests]
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const pkgPath = path.join(root, 'package.json');
const lockPath = path.join(root, 'package-lock.json');
const artifacts = path.join(root, 'artifacts');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const allowDirty = args.includes('--allow-dirty');
const withTag = args.includes('--tag');
const skipTests = args.includes('--skip-tests');
const bump = args.find((a) => ['patch', 'minor', 'major'].includes(a)) || 'patch';
const mirror = process.env.CFIWV_SKILL_MIRROR || path.join(os.homedir(), '.dsh', 'skills');
const node = process.execPath;
const nodeDir = path.dirname(node);
const childEnv = { ...process.env, PATH: `${nodeDir}${path.delimiter}${process.env.PATH || ''}` };

function run(cmd, argv, opts = {}) {
    execFileSync(cmd, argv, { cwd: root, stdio: 'inherit', env: childEnv, ...opts });
}

function gitStatus() {
    return execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
}

function tagExists(name) {
    try {
        execFileSync('git', ['rev-parse', '--verify', `refs/tags/${name}`], { cwd: root, stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

function bumpVersion(version, kind) {
    if (version.includes('-')) {
        throw new Error(`release 不支持从预发布版本 ${version} 直接发版；先改成稳定 X.Y.Z`);
    }
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match) throw new Error(`不是合法 semver：${version}`);
    let [, major, minor, patch] = match;
    major = Number(major); minor = Number(minor); patch = Number(patch);
    if (kind === 'major') { major += 1; minor = 0; patch = 0; }
    else if (kind === 'minor') { minor += 1; patch = 0; }
    else { patch += 1; }
    return `${major}.${minor}.${patch}`;
}

function readTree(dir) {
    const files = new Map();
    const walk = (base) => {
        for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
            const full = path.join(base, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile()) {
                const rel = path.relative(dir, full).split(path.sep).join('/');
                files.set(rel, fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n'));
            }
        }
    };
    walk(dir);
    return files;
}

function skillsMirrorCheck() {
    const names = fs.readdirSync(path.join(root, 'skills'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, 'skills', entry.name, 'SKILL.md')))
        .map((entry) => entry.name);
    if (!fs.existsSync(mirror)) {
        console.log(`[skills-mirror] SKIPPED：镜像 ${mirror} 不存在（收据里应写明 skipped）`);
        return;
    }
    let bad = 0;
    for (const name of names) {
        const a = path.join(root, 'skills', name);
        const b = path.join(mirror, name);
        if (!fs.existsSync(a)) continue;
        if (!fs.existsSync(b)) {
            console.error(`[skills-mirror] MISSING：${path.join(mirror, name)} 不存在`);
            bad += 1;
            continue;
        }
        const left = readTree(a);
        const right = readTree(b);
        const diffs = [];
        for (const [rel, text] of left) {
            if (!right.has(rel)) diffs.push(`-${rel}`);
            else if (right.get(rel) !== text) diffs.push(`~${rel}`);
        }
        for (const rel of right.keys()) if (!left.has(rel)) diffs.push(`+${rel}`);
        if (diffs.length > 0) {
            console.error(`[skills-mirror] DIFFER：skills/${name}（${diffs.slice(0, 5).join(', ')}${diffs.length > 5 ? ' …' : ''}）`);
            bad += 1;
        }
    }
    try {
        const status = execFileSync('git', ['status', '--porcelain'], { cwd: mirror, encoding: 'utf8' }).trim();
        if (status) console.warn('[skills-mirror] WARN：镜像工作区未提交；发版前建议提交镜像，否则 diff 通过但不可复现。');
    } catch {
        // mirror is not a git repo: fine.
    }
    if (bad > 0) {
        console.error('[skills-mirror] 先对齐（插件仓 skills/ 为真源），再发版。');
        process.exit(1);
    }
    console.log('[skills-mirror] ok');
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const next = bumpVersion(pkg.version, bump);
const vsixName = `${pkg.name}-${next}.vsix`;
const rootVsix = path.join(root, vsixName);
const artifact = path.join(artifacts, vsixName);
const tagName = `v${next}`;

try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' });
} catch {
    console.error('release: 不在 git 工作区里，无法保证可追溯；请用 `node scripts/package.js` 打本地包。');
    process.exit(1);
}
if (fs.existsSync(artifact) || fs.existsSync(rootVsix)) {
    console.error(`release: ${next} 的 VSIX 已存在；同一版本不允许重复打包。`);
    process.exit(1);
}
if (tagExists(tagName)) {
    console.error(`release: tag ${tagName} 已存在；同一版本不允许重复发布。`);
    process.exit(1);
}
const dirty = gitStatus();
if (dirty && !allowDirty) {
    console.error('release: 工作区不干净；提交后再发版，或 --allow-dirty 只产本地包（不能 --tag）。');
    process.exit(1);
}
if (dirty && withTag) {
    console.error('release: 工作区不干净时不能 --tag。');
    process.exit(1);
}

const installLines = [
    `WSL:      code-server --install-extension artifacts/${vsixName} --force`,
    `Windows:  code --install-extension artifacts/${vsixName} --force`,
    `SSH:      scp artifacts/${vsixName} user@host:/tmp/ && ssh user@host '~/.vscode-server/cli/servers/<server>/server/bin/code-server --install-extension /tmp/${vsixName} --force --extensions-dir ~/.vscode-server/extensions'`,
];

skillsMirrorCheck();

if (dryRun) {
    console.log(`[dry-run] ${pkg.version} -> ${next} (${bump})`);
    console.log(`[dry-run] VSIX: artifacts/${vsixName}`);
    console.log(`[dry-run] tag: ${withTag ? tagName : '不创建'}`);
    if (withTag) {
        console.log(`[dry-run] after package: git add package.json package-lock.json && git commit -m "chore(release): ${tagName}" && git tag -a ${tagName}`);
    }
    console.log('[dry-run] 不写文件、不构建、不提交。');
    process.exit(0);
}

// Gates first: a failed test must never leave a bumped version behind.
if (!skipTests) {
    run(node, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', '.', '--noEmit']);
    run(node, [path.join(root, 'test', 'run.js')]);
}
// Snapshot the version files so a failed build is a no-op.
const originalPkg = fs.readFileSync(pkgPath);
const originalLock = fs.existsSync(lockPath) ? fs.readFileSync(lockPath) : null;

function restore() {
    fs.writeFileSync(pkgPath, originalPkg);
    if (originalLock) fs.writeFileSync(lockPath, originalLock);
    fs.rmSync(rootVsix, { force: true });
    fs.rmSync(artifact, { force: true });
    fs.rmSync(`${artifact}.sha256`, { force: true });
}

try {
    const bumped = JSON.parse(originalPkg.toString('utf8'));
    bumped.version = next;
    fs.writeFileSync(pkgPath, `${JSON.stringify(bumped, null, 2)}\n`);
    if (originalLock) {
        const lock = JSON.parse(originalLock.toString('utf8'));
        lock.version = next;
        if (lock.packages && lock.packages['']) lock.packages[''].version = next;
        fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    }
    console.log(`release: ${next}`);

    run(node, [path.join(root, 'scripts', 'build-cli.js')]);
    if (fs.existsSync(path.join(root, 'scripts', 'emit-schemas.cjs'))) {
        run(node, [path.join(root, 'scripts', 'emit-schemas.cjs')]);
    }
    run(node, [path.join(root, 'scripts', 'package.js')], { env: { ...childEnv, CFIWV_RELEASE: '1' } });
    if (!fs.existsSync(rootVsix)) throw new Error(`package.js 没有生成 ${vsixName}`);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.renameSync(rootVsix, artifact);
} catch (error) {
    restore();
    console.error(`release: 失败，已还原 package.json/lock 并清理半成品。原因：${error.message}`);
    process.exit(1);
}

const sha = crypto.createHash('sha256').update(fs.readFileSync(artifact)).digest('hex');
fs.writeFileSync(`${artifact}.sha256`, `${sha}  ${vsixName}\n`);
console.log(`release: artifacts/${vsixName} (${fs.statSync(artifact).size} B)`);
console.log(`release: sha256 ${sha}`);

if (withTag) {
    try {
        run('git', ['add', 'package.json', 'package-lock.json']);
        run('git', ['commit', '-m', `chore(release): ${tagName}`]);
        run('git', ['tag', '-a', tagName, '-m', `release ${tagName}`]);
    } catch (error) {
        console.error(`release: 包已产出，但提交/tag 失败：${error.message}；请手动提交并打 tag ${tagName}`);
        process.exit(1);
    }
    console.log(`release: committed and tagged ${tagName}（记得 git push && git push --tags）`);
} else {
    console.log('release: package only；提交/打 tag 需显式 --tag');
}
installLines.forEach((line) => console.log(`  ${line}`));
