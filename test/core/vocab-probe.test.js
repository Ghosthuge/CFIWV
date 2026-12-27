// test/core/vocab-probe.test.js
// `src/core/vocabProbe.ts`: the fs-only vocabulary probe that ships with the plugin.
// The four candidate sections must each come back non-empty on a realistic tree, every
// bound must be reported as truncation instead of silently pretending the scan was
// complete, ignored dirs / symlinks must stay out, nothing may be written, and the
// ported logic must still agree with `scripts/canvas-vocab-probe.cjs` section by section.
const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(REPO, 'scripts', 'canvas-vocab-probe.cjs');
const { VOCAB_PROBE_SCHEMA, formatVocabProbe, probeVocab } = require('../../src/core/vocabProbe.ts');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-vocab-probe-'));
const FIXTURE = path.join(TMP, 'tree');
const BULK = path.join(TMP, 'bulk');

function write(root, rel, text) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
}

// --- fixture ---------------------------------------------------------------
write(FIXTURE, 'README.md', '# Demo Kernel\n\n## Power Management\n\n```sh\n# not a heading\n```\n');
write(FIXTURE, 'docs/overview.md', '# Overview\n\n## Subsystems\n');
write(FIXTURE, 'Makefile', 'obj-y += core.o\nlib-y := helper.o\n');
write(FIXTURE, 'CMakeLists.txt', 'project(demo)\nadd_library(core STATIC a.c)\nadd_subdirectory(drivers)\n');
write(FIXTURE, 'package.json', JSON.stringify({ name: 'demo-app', main: 'index.js', scripts: { build: 'tsc' }, workspaces: ['packages/*'] }));
write(FIXTURE, 'go.mod', 'module example.com/demo\n\nrequire (\n\tgithub.com/x/y v1.2.3\n)\n');
write(FIXTURE, 'Cargo.toml', '[package]\nname = "demo-crate"\n\n[dependencies]\nserde = "1"\n');
write(FIXTURE, 'meson.build', "project('demo', 'c')\nsubdir('src')\n");
write(FIXTURE, 'kernel/power/suspend.c', 'module_init(pm_suspend_init);\nEXPORT_SYMBOL(pm_wakeup);\n');
write(FIXTURE, 'kernel/power/Kconfig', 'menu "Power Management"\nsource "drivers/Kconfig"\nconfig PM_SUSPEND\n');
write(FIXTURE, 'drivers/base/core.c', 'subsys_initcall(driver_base_init);\nDEFINE_SPINLOCK(base_lock);\nregister_chrdev_region(1, 2, "x");\n');
write(FIXTURE, 'drivers/Makefile', 'obj-$(CONFIG_X) += base/\n');
write(FIXTURE, 'app/main.ts', 'export const x = 1;\n');
// ignored by name / by dotfile rule — none of these may reach the candidate pool
write(FIXTURE, 'node_modules/pkg/index.js', 'module_init(should_not_show);\n');
write(FIXTURE, 'out/gen.c', 'module_init(should_not_show_either);\n');
write(FIXTURE, 'vendor/lib.c', 'module_init(nope);\n');
write(FIXTURE, '.git/config', 'module_init(nope);\n');

let symlinks = true;
try {
    fs.symlinkSync(path.join(FIXTURE, 'kernel'), path.join(FIXTURE, 'link'), 'dir');
    fs.symlinkSync(path.join(FIXTURE, 'kernel', 'power', 'suspend.c'), path.join(FIXTURE, 'alias.c'), 'file');
} catch (error) {
    symlinks = false;
    console.log(`skip - 本环境建不了软链（${error.code}），软链断言跳过`);
}

function snapshot(dir) {
    const out = [];
    const walk = (current, rel) => {
        const entries = fs.readdirSync(current, { withFileTypes: true })
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of entries) {
            const child = path.join(current, entry.name);
            const childRel = rel ? `${rel}/${entry.name}` : entry.name;
            if (entry.isSymbolicLink()) {
                out.push(`${childRel} -> symlink`);
            } else if (entry.isDirectory()) {
                out.push(`${childRel}/`);
                walk(child, childRel);
            } else {
                const stat = fs.statSync(child);
                out.push(`${childRel} ${stat.size} ${stat.mtimeMs}`);
            }
        }
    };
    walk(dir, '');
    return out.join('\n');
}

// --- 四段各自非空 -----------------------------------------------------------
const before = snapshot(FIXTURE);
const probed = probeVocab(FIXTURE);
assert.ok(probed.ok, `probeVocab 失败：${probed.reason}`);
const report = probed.report;

assert.strictEqual(report.schema, VOCAB_PROBE_SCHEMA);
assert.strictEqual(report.root, path.resolve(FIXTURE));
assert.ok(report.disclaimer.includes('候选，不是答案'), report.disclaimer);

assert.ok(report.dirs.length > 0, '目录段为空');
assert.ok(report.buildTargets.length > 0, '构建目标段为空');
assert.ok(report.headings.length > 0, 'README/docs 标题段为空');
assert.ok(report.symbols.length > 0, '注册符号段为空');

const dirPaths = report.dirs.map((dir) => dir.path);
for (const expected of ['kernel', 'kernel/power', 'drivers', 'drivers/base', 'app']) {
    assert.ok(dirPaths.includes(expected), `目录段缺 ${expected}：${dirPaths.join(', ')}`);
}
const kernelPower = report.dirs.find((dir) => dir.path === 'kernel/power');
assert.deepStrictEqual(kernelPower.manifests, ['Kconfig']);
assert.strictEqual(kernelPower.files, 1);

const targetTexts = report.buildTargets.map((target) => target.text);
for (const expected of [
    'obj-y += core.o',
    'menu "Power Management"',
    'project demo',
    'package name: demo-app',
    'module example.com/demo',
    'package name = demo-crate',
    // meson's project('demo') normalises to the same text as CMake's project(demo): both
    // producers drop the quotes, so only the unquoted form comes back.
]) {
    assert.ok(targetTexts.includes(expected), `构建目标段缺 ${expected}：${targetTexts.join(' | ')}`);
}
const targetFiles = new Set(report.buildTargets.map((target) => target.file));
assert.ok(targetFiles.has('Makefile') && targetFiles.has('package.json'), [...targetFiles].join(','));

const headingTexts = report.headings.map((heading) => `${'#'.repeat(heading.level)} ${heading.text}`);
for (const expected of ['# Demo Kernel', '## Power Management', '# Overview', '## Subsystems']) {
    assert.ok(headingTexts.includes(expected), `标题段缺 ${expected}：${headingTexts.join(' | ')}`);
}
assert.ok(!headingTexts.some((text) => text.includes('not a heading')), '代码围栏里的 # 注释被当成了标题');

const symbolGroups = new Map(report.symbols.map((group) => [group.dir, group]));
assert.ok(symbolGroups.has('kernel/power'), [...symbolGroups.keys()].join(', '));
assert.deepStrictEqual(symbolGroups.get('kernel/power').names, ['pm_suspend_init', 'pm_wakeup']);
assert.ok(symbolGroups.get('drivers/base').names.includes('driver_base_init'));
assert.ok(symbolGroups.get('drivers/base').names.includes('base_lock'));
assert.ok(symbolGroups.get('drivers/base').names.includes('register_chrdev_region'));

// --- 忽略目录与软链不被跟随 -------------------------------------------------
const allNames = JSON.stringify(report);
for (const forbidden of ['node_modules', 'out/', 'vendor', '.git', 'should_not_show', 'nope', 'link', 'alias.c']) {
    assert.ok(!allNames.includes(forbidden), `被忽略/软链的内容泄漏进了报告：${forbidden}`);
}
assert.strictEqual(report.stats.sourceFiles, 3, `源文件数应为 3，实际 ${report.stats.sourceFiles}`);
if (symlinks) {
    assert.ok(!dirPaths.includes('link'), '目录软链被跟随了');
}

// --- 纯只读 ---------------------------------------------------------------
assert.strictEqual(snapshot(FIXTURE), before, '探针写了文件或改了 mtime');

// --- 人读文本 + JSON 结构 ---------------------------------------------------
const text = formatVocabProbe(report);
for (const expected of ['候选模块名池', '候选不是答案', '目录（按源文件数）:', '构建目标:', 'README/docs 标题:', '注册符号（按目录）:', '== 统计 ==']) {
    assert.ok(text.includes(expected), `人读文本缺 ${expected}`);
}
assert.ok(text.includes('以上全是候选，不是答案'), '结尾的「候选不是答案」标注丢了');
assert.ok(!text.includes('截断:'), `没超限却打印了截断：\n${text}`);

const roundTrip = JSON.parse(JSON.stringify(report));
assert.deepStrictEqual(Object.keys(roundTrip).sort(), [
    'buildTargets', 'dirs', 'disclaimer', 'headings', 'limits', 'root', 'schema', 'stats', 'symbols', 'truncated',
]);
assert.deepStrictEqual(Object.keys(roundTrip.stats).sort(), [
    'dirsTotal', 'dirsVisited', 'docFilesRead', 'elapsedMs', 'filesScanned', 'filesVisited',
    'manifestBytes', 'manifestsRead', 'scanBytes', 'sourceFiles',
]);
assert.deepStrictEqual(roundTrip.dirs[0], {
    path: report.dirs[0].path,
    depth: report.dirs[0].depth,
    files: report.dirs[0].files,
    manifests: report.dirs[0].manifests,
});
assert.deepStrictEqual(Object.keys(roundTrip.buildTargets[0]).sort(), ['file', 'kind', 'text']);
assert.deepStrictEqual(Object.keys(roundTrip.headings[0]).sort(), ['file', 'level', 'text']);
assert.deepStrictEqual(Object.keys(roundTrip.symbols[0]).sort(), ['count', 'dir', 'names']);
assert.deepStrictEqual(report.truncated, []);
console.log('ok - 四段候选非空、忽略目录/软链不跟随、只读、文本与 JSON 结构');

// --- 上限截断如实报告 -------------------------------------------------------
const byFiles = probeVocab(FIXTURE, { maxFiles: 3 });
assert.ok(byFiles.ok, byFiles.reason);
assert.ok(byFiles.report.truncated.includes('walk:max-files'), byFiles.report.truncated.join(' / '));
assert.ok(byFiles.report.stats.filesVisited <= 3, `filesVisited=${byFiles.report.stats.filesVisited}`);
assert.ok(formatVocabProbe(byFiles.report).includes('截断: walk:max-files'), '人读文本没写截断原因');

const byScan = probeVocab(FIXTURE, { maxScan: 1 });
assert.ok(byScan.ok, byScan.reason);
assert.ok(byScan.report.truncated.includes('scan:max-scan'), byScan.report.truncated.join(' / '));
assert.strictEqual(byScan.report.stats.filesScanned, 1);

const byBytes = probeVocab(FIXTURE, { maxScanBytes: 1 });
assert.ok(byBytes.ok, byBytes.reason);
assert.ok(byBytes.report.truncated.includes('scan:max-scan-bytes'), byBytes.report.truncated.join(' / '));

const byMax = probeVocab(FIXTURE, { max: 2 });
assert.ok(byMax.ok, byMax.reason);
assert.ok(byMax.report.dirs.length <= 2 && byMax.report.buildTargets.length <= 2 && byMax.report.headings.length <= 2,
    'max 没有裁剪候选条数');
assert.strictEqual(byMax.report.limits.max, 2);

// 时间预算要真的能被触发：fixture 足够大，1ms 的预算必然在读取阶段就用完。
const filler = 'x'.repeat(64 * 1024);
for (let i = 0; i < 80; i += 1) {
    write(BULK, `mod${String(i).padStart(3, '0')}/unit.c`, `module_init(unit_${i}_init);\n${filler}\n`);
}
const byTime = probeVocab(BULK, { timeBudgetMs: 1 });
assert.ok(byTime.ok, byTime.reason);
assert.ok(byTime.report.truncated.some((reason) => reason.endsWith('time-budget')),
    `时间预算没被如实报告：${byTime.report.truncated.join(' / ')}`);
assert.ok(byTime.report.stats.elapsedMs >= 1, `elapsedMs=${byTime.report.stats.elapsedMs}`);
assert.ok(byTime.report.stats.filesScanned < 80, `扫描了 ${byTime.report.stats.filesScanned} 个文件，不像被预算截断`);
console.log('ok - maxFiles / maxScan / maxScanBytes / timeBudget 截断都如实写进 truncated');

// --- 失败文案不回显调用方的绝对路径 -----------------------------------------
const missing = probeVocab(path.join(TMP, 'no-such-dir'));
assert.strictEqual(missing.ok, false);
assert.ok(!missing.reason.includes(TMP), `reason 回显了路径：${missing.reason}`);
const notDir = probeVocab(path.join(FIXTURE, 'README.md'));
assert.strictEqual(notDir.ok, false);
assert.ok(!notDir.reason.includes('README.md'), `reason 回显了路径：${notDir.reason}`);
const badOption = probeVocab(FIXTURE, { max: 0 });
assert.strictEqual(badOption.ok, false);
assert.ok(badOption.reason.includes('max'), badOption.reason);
assert.strictEqual(probeVocab('').ok, false);
console.log('ok - 失败 reason 是安全文案，不回显绝对路径');

// --- 与原脚本对拍 -----------------------------------------------------------
function runScript(scriptFile, args) {
    return spawnSync(process.execPath, [scriptFile, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

// 仓库里的脚本调用 walkTree 时多传了一个参数，`stats` 收到的是数字时间戳，
// 第一次 `stats.dirsVisited += 1` 就在严格模式下抛 TypeError。对拍只在临时副本里
// 修掉这一处调用，其余（遍历顺序 / 抽取器 / 排序 / 截断）全是原文件。
const CALL_BUG = 'walkTree(root, limits, deadline, walkDeadline, stats)';
const CALL_FIX = 'walkTree(root, limits, walkDeadline, stats)';
let scriptFile = SCRIPT;
const pristine = runScript(SCRIPT, ['--root', FIXTURE, '--json']);
if (pristine.status !== 0) {
    const source = fs.readFileSync(SCRIPT, 'utf8');
    assert.ok(
        source.includes(CALL_BUG) && /Cannot create property 'dirsVisited'/.test(pristine.stderr || ''),
        `原脚本以 ${pristine.status} 退出，但不是已知的 walkTree 参数错位崩溃：\n${pristine.stderr}`,
    );
    scriptFile = path.join(TMP, 'canvas-vocab-probe.repaired.cjs');
    fs.writeFileSync(scriptFile, source.replace(CALL_BUG, CALL_FIX));
    console.log('note - 原脚本 walkTree 调用多传了参数（stats 收到数字），对拍用只修这一处的临时副本');
}

function compare(label, args, options) {
    const ran = runScript(scriptFile, ['--root', FIXTURE, '--json', ...args]);
    assert.strictEqual(ran.status, 0, `${label}: 原脚本退出码 ${ran.status}\n${ran.stderr}`);
    const payload = JSON.parse(ran.stdout);
    const mine = probeVocab(FIXTURE, options);
    assert.ok(mine.ok, `${label}: ${mine.reason}`);
    assert.deepStrictEqual(mine.report.dirs, payload.dirs, `${label}: 目录段不一致`);
    assert.deepStrictEqual(mine.report.buildTargets, payload.buildTargets, `${label}: 构建目标段不一致`);
    assert.deepStrictEqual(mine.report.headings, payload.headings, `${label}: 标题段不一致`);
    assert.deepStrictEqual(mine.report.symbols, payload.symbols, `${label}: 注册符号段不一致`);
    assert.deepStrictEqual(mine.report.truncated, payload.truncated, `${label}: 截断原因不一致`);
    assert.strictEqual(mine.report.schema, payload.schema, `${label}: schema 不一致`);
    assert.strictEqual(mine.report.disclaimer, payload.disclaimer, `${label}: disclaimer 不一致`);
    return payload;
}

const baseline = compare('缺省上限', [], {});
assert.deepStrictEqual(baseline.limits, report.limits);
compare('max=2 / max-scan=1', ['--max', '2', '--max-scan', '1'], { max: 2, maxScan: 1 });
compare('max-files=3', ['--max-files', '3'], { maxFiles: 3 });
console.log('ok - 与 scripts/canvas-vocab-probe.cjs 对拍：四段候选逐条一致（缺省 / max=2+max-scan=1 / max-files=3）');

fs.rmSync(TMP, { recursive: true, force: true });
console.log('all vocab-probe checks passed');
