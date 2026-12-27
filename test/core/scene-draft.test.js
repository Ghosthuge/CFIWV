const assert = require('assert');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { prepareScene } = require('../../src/core/sceneDraft');
const { loadScenes2, validateScenes2 } = require('../../src/core/scenes2');
const { buildCanvasModel } = require('../../src/core/canvasModel');
const { loadMapDoc } = require('../../src/core/groups');
const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cf-scene-draft-'));
const dir = path.join(root, '.cfiwv');
const file = path.join(dir, 'scenes.yaml');
const map = path.join(dir, 'groups.yaml');
const a = 'function:a.ts:read',
    b = 'function:a.ts:get';
const single = { level: 0, syms: [a], flow: [], interval: 3, title: '检查', note: '验证请求' };
const call = { ...single, syms: [a, b], flow: [[a, b]], title: '查询', note: '按键读取' };
const draft = {
    id: 'test-cache',
    title: '读取缓存',
    subtitle: '键不存在',
    steps: [single, call, call, { ...call, level: 1, syms: ['group:x', 'group:y'], flow: [['group:x', 'group:y']] }, single],
};
try {
    fs.mkdirSync(dir);
    fs.writeFileSync(
        map,
        yaml.dump({
            schema: 'cfiwv-groups/1',
            nodes: [a, b],
            edges: [{ from: a, to: b, kind: 'manual' }],
            groups: [
                { id: 'x', level: 1, title: '读', members: [a] },
                { id: 'y', level: 1, title: '缓存', members: [b] },
            ],
        }),
    );
    const before = fs.readFileSync(map, 'utf8');
    const result = prepareScene(root, draft);
    assert(!fs.existsSync(file));
    assert.deepStrictEqual(
        result.scene.frames.map((f) => f.count),
        [3, 1, 1],
    );
    assert.deepStrictEqual(
        result.scene.steps.map((s) => s.level),
        [0, 0, 0, 1, 0],
    );
    assert.throws(() => prepareScene(root, { ...draft, steps: [{ ...call, flow: [[b, a]] }] }), /同向/);
    assert.throws(() => prepareScene(root, { ...draft, steps: [{ ...single, syms: ['unknown'] }] }), /对象/);
    assert.throws(() => prepareScene(root, { ...draft, title: '修改' }, result.revision), /变化/);
    assert(!fs.existsSync(file));
    prepareScene(root, draft, result.revision);
    const original = fs.readFileSync(file, 'utf8');
    assert.throws(() => prepareScene(root, draft), /已存在/);
    const variant = { ...draft, id: 'miss', subtitle: '重试后未命中', steps: [single, call] };
    const preview = prepareScene(root, variant);
    fs.writeFileSync(map, before + 'summary: 地图刚刚修改\n');
    assert.throws(() => prepareScene(root, variant, preview.revision), /变化/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), original);
    fs.writeFileSync(map, before);
    const edited = '# 团队注释\n' + original;
    fs.writeFileSync(file, edited);
    assert.throws(() => prepareScene(root, variant, preview.revision), /变化/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), edited);
    prepareScene(root, variant, prepareScene(root, variant).revision);
    assert(fs.readFileSync(file, 'utf8').startsWith(edited));
    const model = buildCanvasModel({ ...loadMapDoc(root).doc, layout: {}, level: 0 });
    const saved = validateScenes2(model, loadScenes2(root).doc);
    assert.deepStrictEqual(saved.issues, []);
    assert.deepStrictEqual(
        saved.scenes.map((s) => s.steps.length),
        [5, 2],
    );
    assert.strictEqual(fs.readFileSync(map, 'utf8'), before);
    fs.writeFileSync(file, 'schema: cfiwv-scenes/2\r\nscenes: [] # ok\r\n');
    prepareScene(root, draft, prepareScene(root, draft).revision);
    assert(fs.readFileSync(file, 'utf8').includes('scenes: # ok\r\n'));
    for (const invalid of ['schema: cfiwv-scenes/1\nscenes: []', 'scenes: [']) {
        fs.writeFileSync(file, invalid);
        assert.throws(() => prepareScene(root, draft));
        assert.strictEqual(fs.readFileSync(file, 'utf8'), invalid);
    }
    console.log('ok - scene preview, levels, directed edges, repeats, conflict and append-only writes');
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
