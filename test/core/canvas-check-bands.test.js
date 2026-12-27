// test/core/canvas-check-bands.test.js
// canvas-check must gate the data-driven band contract: BAND-* errors when `bands:` is
// declared, the exact legacy receipt when it is not, and a clear bands list in the receipt.
const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const CHECKER = path.join(REPO, 'scripts', 'canvas-check.cjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-check-bands-'));

const NODES = ['function:src/a.ts:a', 'function:src/b.ts:b', 'function:src/c.ts:c'];
const BLOCKS = ['g-a', 'g-b', 'g-c'];

function groupLines(group) {
    const lines = [`  - id: ${group.id}`, `    title: ${group.title}`, `    level: ${group.level}`];
    if (group.band) lines.push(`    band: ${group.band}`);
    if (group.layer) lines.push(`    layer: ${group.layer}`);
    lines.push(`    description: ${group.description}`);
    if (group.members.length > 0) {
        lines.push('    members:');
        for (const member of group.members) lines.push(`      - ${member}`);
    }
    return lines;
}

/** A structurally valid map: 3 L1 blocks, 3 L2 modules, every symbol owned+annotated. */
function render(options = {}) {
    const bands = options.bands;
    const bandsRaw = options.bandsRaw;
    const modules = options.modules || [
        { id: 'mod-access', title: '接入', band: 'access' },
        { id: 'mod-domain', title: '领域', band: 'domain' },
        { id: 'mod-base', title: '基座', band: 'base' },
    ];
    const lines = ['schema: cfiwv-groups/1', 'summary: 测试：自定义带'];
    if (bandsRaw !== undefined) {
        lines.push(...bandsRaw.split('\n'));
    } else if (bands !== undefined) {
        lines.push('bands:');
        if (bands.length === 0) {
            // An explicitly empty list needs a value that YAML keeps as [].
            lines[lines.length - 1] = 'bands: []';
        } else {
            for (const band of bands) {
                lines.push(`  - id: ${band.id}`);
                lines.push(`    title: ${band.title || band.id}`);
                if (band.order !== undefined) lines.push(`    order: ${band.order}`);
            }
        }
    }
    lines.push('symbols:');
    for (const sym of NODES) {
        lines.push(`  ${sym}:`);
        lines.push(`    label: ${sym.split(':').pop()}`);
        lines.push('    note: 负责一件事；失败返回空结果');
        lines.push('    file: src/a.ts');
        lines.push('    line: 1');
    }
    lines.push('nodes:');
    for (const sym of NODES) lines.push(`  - ${sym}`);
    lines.push('groups:');
    BLOCKS.forEach((id, index) => {
        lines.push(...groupLines({
            id,
            title: `构件${index + 1}`,
            level: 1,
            band: index === 0 ? options.l1Band : undefined,
            members: [NODES[index]],
            description: '职责',
        }));
    });
    for (const module of modules) {
        lines.push(...groupLines({
            id: module.id,
            title: module.title,
            level: 2,
            band: module.band,
            layer: module.layer,
            members: [`group:${BLOCKS[modules.indexOf(module)]}`],
            description: '职责',
        }));
    }
    return lines.join('\n') + '\n';
}

function run(text, extra = {}) {
    const root = fs.mkdtempSync(path.join(TMP, 'map-'));
    fs.mkdirSync(path.join(root, '.cfiwv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cfiwv', 'groups.yaml'), text, 'utf8');
    for (const [file, content] of Object.entries(extra.files || {})) {
        const full = path.join(root, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
    }
    const result = spawnSync(process.execPath, [CHECKER, '--root', root], { cwd: REPO, encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, all: `${result.stdout}${result.stderr}` };
}

const CUSTOM_BANDS = [
    { id: 'domain', title: '领域引擎', order: 20 },
    { id: 'access', title: '接入与协议', order: 10 },
    { id: 'base', title: '运行基座', order: 30 },
];

// ---- 1. a custom-bands map passes and the receipt lists the bands in display order ----
{
    const result = run(render({ bands: CUSTOM_BANDS }));
    assert.strictEqual(result.status, 0, result.all);
    assert.ok(/ok\s+framework bands access:1 · domain:1 · base:1/.test(result.stdout), result.stdout);
    // BAND-AS-MODULE is a valid warning for this fixture (each band has 1 module); allow it.
    const bandIssues = result.all.split('\n').filter((line) => /BAND-/i.test(line) && !line.includes('BAND-AS-MODULE'));
    assert.strictEqual(bandIssues.length, 0, `no BAND issues expected (except BAND-AS-MODULE):\n${bandIssues.join('\n')}`);
    assert.ok(result.stdout.includes('canvas map OK'));
    console.log('ok - custom-bands map passes and the receipt lists bands in authored order');
}

// ---- 2. empty band still allowed (warn) but listed with :0 -------------------------
{
    const bands = [...CUSTOM_BANDS, { id: 'telemetry', title: '可观测', order: 40 }];
    const result = run(render({ bands }));
    assert.strictEqual(result.status, 0, result.all);
    assert.ok(result.stdout.includes('telemetry:0'), 'empty band is listed as <id>:0');
    assert.ok(/WARN EMPTY-BAND\s+telemetry/.test(result.stdout), result.stdout);
    console.log('ok - empty custom band is allowed and shown as <id>:0');
}

// ---- 3. BAND-UNKNOWN / BAND-MISSING / BAND-DUP / BAND-CONFLICT / BAND-EMPTY -------
{
    const unknown = run(render({ bands: CUSTOM_BANDS, modules: [{ id: 'mod-x', title: 'X', band: 'nope' }] }));
    assert.strictEqual(unknown.status, 1);
    assert.ok(unknown.all.includes('BAND-UNKNOWN'), unknown.all);

    const missing = run(render({ bands: CUSTOM_BANDS, modules: [{ id: 'mod-x', title: 'X' }] }));
    assert.strictEqual(missing.status, 1);
    assert.ok(missing.all.includes('BAND-MISSING'), missing.all);

    const dup = run(render({ bands: [...CUSTOM_BANDS, { id: 'access', title: '重复', order: 50 }] }));
    assert.strictEqual(dup.status, 1);
    assert.ok(dup.all.includes('BAND-DUP'), dup.all);

    const conflict = run(render({ bands: CUSTOM_BANDS, modules: [{ id: 'mod-x', title: 'X', band: 'access', layer: 'domain' }] }));
    assert.strictEqual(conflict.status, 1);
    assert.ok(conflict.all.includes('BAND-CONFLICT'), conflict.all);

    const empty = run(render({ bands: [] }));
    assert.strictEqual(empty.status, 1);
    assert.ok(empty.all.includes('BAND-EMPTY'), empty.all);
    console.log('ok - BAND-UNKNOWN/MISSING/DUP/CONFLICT/EMPTY are hard failures');
}

// ---- 4. legacy map keeps LAYER-* and the exact old receipt ------------------------
{
    const legacy = render({
        modules: [
            { id: 'mod-host', title: '宿主', layer: 'host' },
            { id: 'mod-feature', title: '功能', layer: 'feature' },
            { id: 'mod-support', title: '支撑', layer: 'support' },
        ],
    });
    const old = run(legacy);
    assert.strictEqual(old.status, 0, old.all);
    assert.ok(old.stdout.includes('framework bands host:1 · feature:1 · support:1'), old.stdout);
    assert.ok(!/BAND-/i.test(old.all), `legacy receipt must gain no BAND wording:\n${old.all}`);

    // A legacy map that writes `band:` without declaring bands fails closed.
    const noDecl = run(render({
        modules: [{ id: 'mod-host', title: '宿主', band: 'host' }],
    }));
    assert.strictEqual(noDecl.status, 1);
    assert.ok(noDecl.all.includes('BAND-NO-DECL'), noDecl.all);
    assert.ok(noDecl.all.includes('LAYER-MISSING'), noDecl.all);
    console.log('ok - legacy receipt is byte-identical in shape and BAND-NO-DECL is rejected');
}

// ---- 4b. BAND-SHAPE and legacy BAND-LEVEL are hard failures ----------------------
{
    const notArray = run(render({ bandsRaw: 'bands: nope' }));
    assert.strictEqual(notArray.status, 1, notArray.all);
    assert.ok(notArray.all.includes('BAND-SHAPE'), notArray.all);

    const noId = run(render({ bandsRaw: 'bands:\n  - title: 缺 id' }));
    assert.strictEqual(noId.status, 1, noId.all);
    assert.ok(noId.all.includes('BAND-SHAPE'), noId.all);

    // A legacy map must not silently ignore `band:` on an L1 block.
    const legacyL1 = run(render({
        modules: [
            { id: 'mod-host', title: '宿主', layer: 'host' },
            { id: 'mod-feature', title: '功能', layer: 'feature' },
            { id: 'mod-support', title: '支撑', layer: 'support' },
        ],
        l1Band: 'access',
    }));
    assert.strictEqual(legacyL1.status, 1, legacyL1.all);
    assert.ok(legacyL1.all.includes('BAND-LEVEL'), legacyL1.all);
    console.log('ok - BAND-SHAPE / BAND-LEVEL (legacy L1) fail closed');
}

// ---- 5. fragment-level default band (include mode) --------------------------------
{
    const main = [
        'schema: cfiwv-groups/1',
        'summary: include + bands',
        'bands:',
        '  - id: access',
        '    title: 接入',
        '    order: 10',
        '  - id: base',
        '    title: 基座',
        '    order: 20',
        'includes:',
        '  - maps/mod.yaml',
        '',
    ].join('\n');
    const fragment = [
        'schema: cfiwv-fragment/1',
        'id: mod',
        'title: 模块',
        'band: access',
        'symbols:',
        '  function:src/f.ts:run:',
        '    label: 运行',
        '    note: 运行一次；失败返回空',
        '    file: src/f.ts',
        '    line: 1',
        'nodes:',
        '  - function:src/f.ts:run',
        'groups:',
        '  - id: mod-access',
        '    title: 接入模块',
        '    level: 2',
        '    description: 职责',
        '    members: []',
        '  - id: g-run',
        '    title: 运行构件',
        '    level: 1',
        '    description: 职责',
        '    members:',
        '      - function:src/f.ts:run',
        '',
    ].join('\n');
    const result = run(main, { files: { '.cfiwv/maps/mod.yaml': fragment } });
    assert.strictEqual(result.status, 0, result.all);
    assert.ok(/fragment .*band access/.test(result.stdout), result.stdout);
    assert.ok(result.stdout.includes('framework bands access:1 · base:0'), result.stdout);

    // A fragment may not declare bands: the main file owns the band list.
    const fragWithBands = fragment.replace('symbols:', 'bands:\n  - id: access\n    title: 接入\nsymbols:');
    const declared = run(main, { files: { '.cfiwv/maps/mod.yaml': fragWithBands } });
    assert.strictEqual(declared.status, 1, declared.all);
    assert.ok(declared.all.includes('BAND-IN-FRAGMENT'), declared.all);
    console.log('ok - fragment band: is the default band of its L2 modules; fragment bands: is rejected');
}

// ---- 6. the shipped custom-bands example passes --------------------------------
{
    const example = fs.readFileSync(
        path.join(REPO, 'skills', 'cfiwv-architecture', 'examples', 'kernel-bands.groups.yaml'),
        'utf8',
    );
    const result = run(example);
    assert.strictEqual(result.status, 0, result.all);
    assert.ok(result.stdout.includes('entry:1 · sched:1 · object:1 · telemetry:0 · platform:1'), result.stdout);
    assert.ok(!/FAIL\s+BAND-/.test(result.all), result.all);
    console.log('ok - examples/kernel-bands.groups.yaml passes canvas-check with the band receipt');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('all canvas-check bands checks passed');
