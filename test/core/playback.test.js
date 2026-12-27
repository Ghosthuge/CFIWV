// playback: pure runtime model for scene playback (intervals, frames, cursor helpers,
// v1 beat compatibility). No DOM, no timers — the caller owns the clock.
const assert = require('assert');

const {
    effectiveIntervalMs,
    DEFAULT_INTERVAL_MS,
    MAX_INTERVAL_MS,
    MIN_INTERVAL_MS,
    advance,
    clampIndex,
    clampInterval,
    frameOfStep,
    fromV1,
    intervalForStep,
    intervalMsOf,
    isLastStep,
    nextIndex,
    prevIndex,
    progressLabel,
    rewind,
    startCursor,
    stepAt,
} = require('../../src/core/playback');

// --- intervals -------------------------------------------------------------
assert.strictEqual(intervalMsOf(3), 3000, 'number is seconds');
assert.strictEqual(intervalMsOf('3s'), 3000, '"3s" parses');
assert.strictEqual(intervalMsOf(' 4 sec '), 4000);
assert.strictEqual(intervalMsOf(0.2), 1000, 'below 1s clamps up');
assert.strictEqual(intervalMsOf(120), 60000, 'above 60s clamps down');
assert.strictEqual(intervalMsOf(undefined), DEFAULT_INTERVAL_MS);
assert.strictEqual(intervalMsOf('abc', 5000), 5000, 'bad string uses fallback');
assert.strictEqual(intervalMsOf(-2, 8000), 8000, 'negative uses fallback');
assert.strictEqual(clampInterval(NaN), DEFAULT_INTERVAL_MS);
assert.strictEqual(clampInterval(0), DEFAULT_INTERVAL_MS);
assert.strictEqual(clampInterval(MIN_INTERVAL_MS - 1), MIN_INTERVAL_MS);
assert.strictEqual(clampInterval(MAX_INTERVAL_MS + 1), MAX_INTERVAL_MS);
assert.ok(Number.isInteger(clampInterval(2345.7)));

// --- v1 compatibility ------------------------------------------------------
const v1 = {
    id: 'old',
    title: '老方案',
    subtitle: 'demo',
    beats: [
        { title: '单点', note: '内部', syms: ['fn:a'] },
        { title: '交互', syms: ['fn:a', 'fn:b'], flow: [['fn:a', 'fn:b']] },
    ],
};
const converted = fromV1(v1, 4500);
assert.strictEqual(converted.id, 'old');
assert.strictEqual(converted.intervalMs, 4500);
assert.strictEqual(converted.steps.length, 2);
assert.strictEqual(converted.steps[0].kind, 'internal');
assert.strictEqual(converted.steps[1].kind, 'flow');
assert.deepStrictEqual(converted.steps[1].flow, [['fn:a', 'fn:b']]);
assert.strictEqual(converted.steps[0].level, 0, 'v1 beats always play at L0');
assert.strictEqual(converted.frames.length, 1);
assert.deepStrictEqual(
    { id: converted.frames[0].id, level: converted.frames[0].level, from: converted.frames[0].from, count: converted.frames[0].count },
    { id: 'main', level: 0, from: 0, count: 2 },
);
assert.strictEqual(fromV1({ id: 'empty', title: 'e', beats: [] }).frames.length, 0);

// --- a hand-built v2 scene -------------------------------------------------
const scene = {
    id: 'vfs',
    title: 'VFS 路径',
    intervalMs: 3000,
    frames: [
        { id: 'arch', title: '整体', level: 3, from: 0, count: 1 },
        { id: 'mod', title: '模块', level: 2, from: 1, count: 2 },
    ],
    steps: [
        { index: 0, sceneId: 'vfs', level: 3, kind: 'flow', title: '入口', syms: ['group:a', 'group:b'], flow: [['group:a', 'group:b']], intervalMs: 3000 },
        { index: 1, sceneId: 'vfs', level: 2, kind: 'internal', title: '挂载', syms: ['group:a'], flow: [], intervalMs: 3000 },
        { index: 2, sceneId: 'vfs', level: 2, kind: 'flow', title: '查找', syms: ['group:a', 'group:c'], flow: [['group:a', 'group:c']], intervalMs: 3000 },
    ],
};

assert.strictEqual(frameOfStep(scene, 0).id, 'arch');
assert.strictEqual(frameOfStep(scene, 1).id, 'mod');
assert.strictEqual(frameOfStep(scene, 2).id, 'mod');
assert.strictEqual(frameOfStep(scene, 99), undefined);
assert.strictEqual(stepAt(scene, 1).title, '挂载');
assert.strictEqual(stepAt(scene, -5).index, 0, 'stepAt clamps below');
assert.strictEqual(stepAt(scene, 99).index, 2, 'stepAt clamps above');
assert.strictEqual(stepAt({ ...scene, steps: [] }, 0), undefined);
assert.strictEqual(clampIndex(scene, 1.9), 1);
assert.strictEqual(clampIndex(scene, NaN), 0);
assert.strictEqual(nextIndex(scene, 0), 1);
assert.strictEqual(nextIndex(scene, 2), null);
assert.strictEqual(prevIndex(scene, 0), 0);
assert.strictEqual(prevIndex(scene, 2), 1);
assert.strictEqual(isLastStep(scene, 2), true);
assert.strictEqual(isLastStep(scene, 1), false);
assert.strictEqual(progressLabel(scene, 1, (level) => `L${level} 模块`), '步 2/3 · L2 模块');
assert.strictEqual(progressLabel({ ...scene, steps: [] }, 0), '步 0/0');

// --- cursor ----------------------------------------------------------------
let cursor = startCursor(scene, true);
assert.deepStrictEqual(cursor, { sceneId: 'vfs', index: 0, playing: true });
cursor = advance(scene, cursor);
assert.strictEqual(cursor.index, 1);
cursor = advance(scene, cursor);
assert.strictEqual(cursor.index, 2);
cursor = advance(scene, cursor);
assert.deepStrictEqual(cursor, { sceneId: 'vfs', index: 2, playing: false }, 'auto-play stops at the last step');
cursor = rewind(scene, cursor);
assert.strictEqual(cursor.index, 1);
assert.strictEqual(cursor.playing, false);

assert.strictEqual(intervalForStep(scene.steps[0], 9999), 3000, 'step interval wins');
assert.strictEqual(intervalForStep(undefined, 4500), 4500, 'fallback when no step');
assert.strictEqual(intervalForStep(undefined, 1), MIN_INTERVAL_MS);

console.log('OK playback: intervals, v1 conversion, frames, cursor, labels');
