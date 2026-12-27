// scenes2: authoring contract for `cfiwv-scenes/2` (frames + steps), validated against
// the L0 canvas model. Warnings stay playable; a scene with any error is dropped.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    SCENES_SCHEMA_V2,
    SCENES2_RULES,
    isScenesV2,
    loadScenes2,
    validateScenes2,
} = require('../../src/core/scenes2');

// Minimal L0 canvas model: just the fields the validator reads.
const model = {
    nodes: [{ sym: 'fn:a' }, { sym: 'fn:b' }, { sym: 'fn:c' }],
    edges: [
        { from: 'fn:a', to: 'fn:b' },
        { from: 'fn:b', to: 'fn:c' },
    ],
    allGroups: [{ id: 'g1' }, { id: 'g2' }],
};

const codes = (issues) => issues.map((entry) => entry.code);
const has = (issues, code) => codes(issues).includes(code);

// --- valid document --------------------------------------------------------
const good = {
    schema: SCENES_SCHEMA_V2,
    scenes: [
        {
            id: 'vfs',
            title: 'VFS 路径',
            subtitle: '从入口到文件系统',
            interval: 5,
            frames: [
                {
                    id: 'arch',
                    title: '框架',
                    level: 2,
                    steps: [
                        { kind: 'flow', title: '框架流向', note: '宿主与领域', syms: ['group:g1', 'group:g2'] },
                    ],
                },
                {
                    id: 'mod',
                    title: '模块',
                    level: 2,
                    interval: 2,
                    steps: [
                        { kind: 'internal', title: '挂载内部', note: '挂载点登记', syms: ['group:g1'], internal: { label: 'probe 阶段', count: 3 } },
                        {
                            kind: 'flow',
                            title: '查找',
                            note: 'netfs 回调',
                            syms: ['group:g1', 'group:g2'],
                            flow: [['group:g1', 'group:g2']],
                            interval: '7s',
                        },
                    ],
                },
                {
                    id: 'fn',
                    title: '函数',
                    level: 0,
                    steps: [
                        { kind: 'flow', title: '真实调用', note: 'a→b', syms: ['fn:a', 'fn:b'], flow: [['fn:a', 'fn:b']] },
                    ],
                },
            ],
        },
    ],
};
const ok = validateScenes2(model, good);
assert.deepStrictEqual(ok.issues, [], `unexpected issues: ${JSON.stringify(ok.issues)}`);
assert.strictEqual(ok.scenes.length, 1);
const scene = ok.scenes[0];
assert.strictEqual(scene.id, 'vfs');
assert.strictEqual(scene.intervalMs, 5000);
assert.strictEqual(scene.frames.length, 3);
assert.deepStrictEqual(scene.frames.map((frame) => [frame.id, frame.level, frame.from, frame.count]), [
    ['arch', 2, 0, 1],
    ['mod', 2, 1, 2],
    ['fn', 0, 3, 1],
]);
assert.deepStrictEqual(scene.steps.map((step) => [step.level, step.kind]), [
    [2, 'flow'],
    [2, 'internal'],
    [2, 'flow'],
    [0, 'flow'],
]);
// interval: step > frame > scene
assert.strictEqual(scene.steps[0].intervalMs, 5000, 'frame without interval inherits scene');
assert.strictEqual(scene.steps[1].intervalMs, 2000, 'frame interval overrides scene');
assert.strictEqual(scene.steps[2].intervalMs, 7000, 'step interval overrides frame');
assert.strictEqual(scene.steps[3].intervalMs, 5000);
assert.deepStrictEqual(scene.steps[1].internal, { label: 'probe 阶段', count: 3 });
assert.strictEqual(scene.steps[0].frameId, 'arch');
assert.strictEqual(scene.steps[0].frameTitle, '框架');

// group: shorthand at L1+ is allowed without a flow check; L0 edges are checked.
assert.strictEqual(ok.scenes[0].steps[2].flow.length, 1);

// --- error cases -----------------------------------------------------------
const badSchema = validateScenes2(model, { schema: 'cfiwv-scenes/1', scenes: [] });
assert.ok(has(badSchema.issues, 'SCENE-SCHEMA'));

const notObject = validateScenes2(model, 'nope');
assert.ok(has(notObject.issues, 'SCENE-SCHEMA'));

const dup = validateScenes2(model, {
    schema: SCENES_SCHEMA_V2,
    scenes: [
        { id: 'x', title: 'x', frames: [{ id: 'f', level: 0, steps: [{ title: 't', note: 'n', syms: ['fn:a'] }] }] },
        { id: 'x', title: 'x2', frames: [{ id: 'f', level: 0, steps: [{ title: 't', note: 'n', syms: ['fn:a'] }] }] },
    ],
});
assert.ok(has(dup.issues, 'SCENE-DUP-ID'));
assert.strictEqual(dup.scenes.length, 1, 'only the first scene with id x survives');

const frameErrors = validateScenes2(model, {
    schema: SCENES_SCHEMA_V2,
    scenes: [{
        id: 'f',
        frames: [
            { id: 'a', steps: [{ title: 't', note: 'n', syms: ['fn:a'] }] },
            { id: 'a', level: 9, steps: [{ title: 't2', note: 'n', syms: ['fn:a'] }] },
            { id: 'c', level: 1, steps: [] },
            { id: 'd', level: 1, interval: 0.5, steps: [{ title: 't3', note: 'n', syms: ['fn:a'] }] },
        ],
    }],
});
assert.ok(has(frameErrors.issues, 'FRAME-NO-LEVEL'), 'missing level');
assert.ok(has(frameErrors.issues, 'FRAME-DUP-ID'), 'duplicate frame id');
assert.ok(has(frameErrors.issues, 'FRAME-NO-STEPS'), 'frame without steps');
assert.ok(has(frameErrors.issues, 'FRAME-BAD-INTERVAL'), '0.5s below minimum');
assert.strictEqual(frameErrors.scenes.length, 0, 'scene dropped when a frame has errors');

const stepErrors = validateScenes2(model, {
    schema: SCENES_SCHEMA_V2,
    scenes: [{
        id: 's',
        frames: [{
            id: 'f',
            level: 0,
            steps: [
                { title: '', note: 'n', syms: ['fn:a'] },
                { title: 'unknown', note: 'n', syms: ['fn:zzz'] },
                { title: 'no edge', note: 'n', syms: ['fn:a', 'fn:c'], flow: [['fn:a', 'fn:c']] },
                { kind: 'internal', title: 'two', note: 'n', syms: ['fn:a', 'fn:b'] },
                { kind: 'bogus', title: 'kind', note: 'n', syms: ['fn:a'] },
                { title: 'dup', note: 'n', syms: ['fn:a', 'fn:a'] },
                { title: 'endpoint', note: 'n', syms: ['fn:a', 'fn:b'], flow: [['fn:a', 'fn:c']] },
                { title: 'level', level: -1, note: 'n', syms: ['fn:a'] },
                { title: 'interval', interval: 99, note: 'n', syms: ['fn:a'] },
                { title: 'no syms', note: 'n', syms: [] },
            ],
        }],
    }],
});
assert.ok(has(stepErrors.issues, 'STEP-NO-TITLE'));
assert.ok(has(stepErrors.issues, 'STEP-UNKNOWN-SYM'));
assert.ok(has(stepErrors.issues, 'STEP-FLOW-EDGE'), 'L0 flow must exist on the canvas');
assert.ok(has(stepErrors.issues, 'STEP-KIND-MISMATCH'), 'internal with two syms');
assert.ok(has(stepErrors.issues, 'STEP-KIND'));
assert.ok(has(stepErrors.issues, 'STEP-DUP-SYM'));
assert.ok(has(stepErrors.issues, 'STEP-FLOW-ENDPOINT'));
assert.ok(has(stepErrors.issues, 'STEP-BAD-LEVEL'));
assert.ok(has(stepErrors.issues, 'STEP-BAD-INTERVAL'));
assert.ok(has(stepErrors.issues, 'STEP-NO-SYMS'));
assert.strictEqual(stepErrors.scenes.length, 0);

// warnings do not drop the scene
const warned = validateScenes2(model, {
    schema: SCENES_SCHEMA_V2,
    scenes: [{
        id: 'w',
        extra: true,
        interval: 3,
        frames: [{
            id: 'f',
            level: 2,
            steps: [
                { title: '一个很长的标题用来触发标题长度告警超过二十八个字符的限制再加几个字', note: '', syms: ['group:nope'] },
                { kind: 'flow', title: '单点', note: 'n', syms: ['fn:a'], flow: [] },
            ],
        }],
    }],
});
assert.ok(has(warned.issues, 'SCENE-UNKNOWN-KEY'));
assert.ok(has(warned.issues, 'STEP-TITLE-LONG'));
assert.ok(has(warned.issues, 'STEP-NO-NOTE'));
assert.ok(has(warned.issues, 'STEP-UNKNOWN-GROUP'), 'unknown group is a warning at L1+');
assert.ok(has(warned.issues, 'STEP-FLOW-SINGLE'));
assert.strictEqual(warned.scenes.length, 1, 'warnings stay playable');
assert.strictEqual(warned.scenes[0].intervalMs, 3000);

// out-of-range intervals are authoring errors, not silent fallbacks
const badIntervals = validateScenes2(model, {
    schema: SCENES_SCHEMA_V2,
    scenes: [{ id: 'i', interval: 0.5, frames: [{ id: 'f', level: 0, steps: [{ title: 't', note: 'n', syms: ['fn:a'] }] }] }],
});
assert.ok(has(badIntervals.issues, 'SCENE-BAD-INTERVAL'));
assert.strictEqual(badIntervals.scenes.length, 0);

// --- schema detection + file loading --------------------------------------
assert.strictEqual(isScenesV2({ schema: SCENES_SCHEMA_V2 }), true);
assert.strictEqual(isScenesV2({ schema: 'cfiwv-scenes/1' }), false);
assert.strictEqual(isScenesV2(null), false);
assert.ok(Array.isArray(SCENES2_RULES) && SCENES2_RULES.length >= 25);
assert.ok(SCENES2_RULES.every((rule) => typeof rule.code === 'string' && rule.fix && rule.severity));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfiwv-scenes2-'));
assert.deepStrictEqual(loadScenes2(tmp).doc, { schema: SCENES_SCHEMA_V2, scenes: [] }, 'missing file = empty doc');
fs.mkdirSync(path.join(tmp, '.cfiwv'));
fs.writeFileSync(path.join(tmp, '.cfiwv', 'scenes.yaml'), 'schema: cfiwv-scenes/2\nscenes:\n  - id: a\n    frames: []\n');
assert.strictEqual(loadScenes2(tmp).doc.scenes[0].id, 'a');
fs.writeFileSync(path.join(tmp, '.cfiwv', 'scenes.yaml'), 'scenes: [oops\n');
const broken = loadScenes2(tmp);
assert.ok(broken.error && broken.error.code === 'SCENE-YAML');
fs.rmSync(tmp, { recursive: true, force: true });

// --- review fixes: rule table completeness, level domains, kind inference ----
{
    // Every code the validator can emit must be registered; the severity lookup silently
    // defaults to error otherwise, which turns an author typo into a dropped scene.
    const source = fs.readFileSync(path.join(__dirname, '../../src/core/scenes2.ts'), 'utf8');
    const used = new Set(Array.from(source.matchAll(/issue\('([A-Z][A-Z0-9-]*)'/g)).map((match) => match[1]));
    const registered = new Set(SCENES2_RULES.map((rule) => rule.code));
    const missing = Array.from(used).filter((code) => !registered.has(code));
    assert.deepStrictEqual(missing, [], `unregistered rule codes: ${missing.join(', ')}`);
}

const levelled = {
    nodes: [{ sym: 'fn:a' }],
    edges: [],
    allGroups: [{ id: 'block', level: 1 }, { id: 'mod', level: 2 }],
};
const frameDoc = (level, step) => ({
    schema: SCENES_SCHEMA_V2,
    scenes: [{ id: 's', frames: [{ id: 'f', level, steps: [step] }] }],
});

// A typo in a step must not silently drop the whole scene.
const typo = validateScenes2(model, frameDoc(0, { title: 't', note: 'n', syms: ['fn:a'], colour: 'red' }));
assert.ok(has(typo.issues, 'STEP-UNKNOWN-KEY'));
assert.strictEqual(typo.issues.find((entry) => entry.code === 'STEP-UNKNOWN-KEY').severity, 'warn');
assert.strictEqual(typo.scenes.length, 1, 'unknown keys warn, they do not drop the scene');

// kind is inferred from the symbol count when the author leaves it out.
const inferred = validateScenes2(model, frameDoc(0, { title: 't', note: 'n', syms: ['fn:a'] }));
assert.strictEqual(inferred.scenes[0].steps[0].kind, 'internal');
assert.ok(!has(inferred.issues, 'STEP-FLOW-SINGLE'));
const inferredFlow = validateScenes2(model, frameDoc(0, {
    title: 't', note: 'n', syms: ['fn:a', 'fn:b'], flow: [['fn:a', 'fn:b']],
}));
assert.strictEqual(inferredFlow.scenes[0].steps[0].kind, 'flow');

// L0 frames only name functions.
const l0Group = validateScenes2(levelled, frameDoc(0, { title: 't', note: 'n', syms: ['group:block'] }));
assert.ok(has(l0Group.issues, 'STEP-SYM-LEVEL'));
assert.strictEqual(l0Group.scenes.length, 0, 'group symbols are an L1+ thing');

// A frame cannot name a group that lives on another level.
const wrongLevel = validateScenes2(levelled, frameDoc(1, { title: 't', note: 'n', syms: ['group:mod'] }));
assert.ok(has(wrongLevel.issues, 'STEP-GROUP-LEVEL'));
// level 3 is valid (unbounded hierarchy): a frame that asks for it is accepted.
const l3Valid = validateScenes2(levelled, frameDoc(3, { title: 't', note: 'n', syms: ['group:mod'] }));
assert.ok(!has(l3Valid.issues, 'STEP-LEVEL-RETIRED'), 'L3 frames are accepted');

// band: names a lane at L1/L2; it is a warning elsewhere (never a hard error).
const bandAtL1 = validateScenes2(levelled, frameDoc(1, { title: 't', note: 'n', syms: ['band:host'] }));
assert.ok(has(bandAtL1.issues, 'STEP-BAND-LEVEL'));
assert.strictEqual(bandAtL1.scenes.length, 1, 'band: is a warning, not a hard error');

// step.level disagreeing with frame.level is reported instead of silently playing elsewhere.
const mismatch = validateScenes2(model, frameDoc(0, { title: 't', note: 'n', syms: ['fn:a'], level: 1 }));
assert.ok(has(mismatch.issues, 'STEP-LEVEL-MISMATCH'));

// frame keys are checked like scene/step keys.
const frameKey = validateScenes2(model, {
    schema: SCENES_SCHEMA_V2,
    scenes: [{ id: 's', frames: [{ id: 'f', level: 0, colour: 'red', steps: [{ title: 't', note: 'n', syms: ['fn:a'] }] }] }],
});
assert.ok(has(frameKey.issues, 'FRAME-UNKNOWN-KEY'));

// step.view names the dressing; an unknown one is a warning and gets dropped.
const withView = validateScenes2(model, frameDoc(0, { title: 't', note: 'n', syms: ['fn:a'], view: 'sequence' }));
assert.strictEqual(withView.issues.filter((issue) => issue.code === 'STEP-BAD-VIEW').length, 0);
assert.strictEqual(withView.scenes[0].steps[0].view, 'sequence');
// A view is a dressing name or a views.yaml id; anything with spaces / punctuation is neither.
const badView = validateScenes2(model, frameDoc(0, { title: 't', note: 'n', syms: ['fn:a'], view: 'pie chart!' }));
const viewIdStep = validateScenes2(model, frameDoc(0, { title: 't', note: 'n', syms: ['fn:a'], view: 'open-command-l1' }));
assert.strictEqual(viewIdStep.scenes.length, 1);
assert.strictEqual(viewIdStep.scenes[0].steps[0].view, 'open-command-l1');
assert.strictEqual(viewIdStep.issues.filter((issue) => issue.code === 'STEP-BAD-VIEW').length, 0);
assert.ok(has(badView.issues, 'STEP-BAD-VIEW'));
assert.strictEqual(badView.scenes[0].steps[0].view, undefined, 'unknown view is dropped, scene still plays');


// L3 is valid (unbounded hierarchy): an authored level-3 frame or step is accepted.
const l3Frame = validateScenes2(model, {
    schema: SCENES_SCHEMA_V2,
    scenes: [{ id: 's', frames: [{ id: 'f', level: 3, steps: [{ title: 't', note: 'n', syms: ['fn:a'] }] }] }],
});
assert.ok(!has(l3Frame.issues, 'STEP-LEVEL-RETIRED'), 'a level-3 frame is accepted');
assert.strictEqual(l3Frame.scenes.length, 1, 'a level-3 frame keeps the scene');
const l3Step = validateScenes2(model, frameDoc(0, { title: 't', note: 'n', syms: ['fn:a'], level: 3 }));
assert.ok(!has(l3Step.issues, 'STEP-LEVEL-RETIRED'), 'a level-3 step is accepted');
assert.strictEqual(l3Step.scenes.length, 1, 'a level-3 step keeps the scene');

// ---- the global interval setting reaches scenes that do not write one ----
{
    const silent = { schema: 'cfiwv-scenes/2', scenes: [{ id: 's', title: 's', frames: [
        { id: 'f', level: 0, steps: [{ title: 'a', syms: ['fn:a'] }] },
    ] }] };
    const withDefault = validateScenes2(model, silent, { defaultIntervalMs: 5000 });
    assert.strictEqual(withDefault.scenes[0].intervalMs, 5000);
    assert.strictEqual(withDefault.scenes[0].steps[0].intervalMs, 5000);
    // an explicit step interval still wins
    silent.scenes[0].frames[0].steps[0].interval = 2;
    const explicit = validateScenes2(model, silent, { defaultIntervalMs: 5000 });
    assert.strictEqual(explicit.scenes[0].steps[0].intervalMs, 2000);
}

console.log('OK scenes2: valid v2, error codes, warnings playable, file loading');
