// src/core/scenes2.ts
// "方案" v2: scenes are authored as frames (抽象层) + steps (内部/交互). This module is
// the authoring contract for `cfiwv-scenes/2`:
//
//   - total: never throws on malformed input, always returns issues;
//   - schema: v1 files keep working through scenes.ts; this file only accepts v2;
//   - symbols: a step has its own `level`. L0 steps only accept L0 symbols; at L1+ a step
//     may name `group:<id>` / `band:<layer>` directly, and L0 symbols are lifted later by
//     lift.ts when the step is played on that level;
//   - playback intervals are seconds in the YAML, milliseconds in PlayStep.
//
// Only `import type` from canvasModel: this module is bundled into the webview.

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import type { CanvasModel } from './canvasModel';
import { expandAliases, loadAliases } from './alias';
import {
    clampInterval,
    DEFAULT_INTERVAL_MS,
    intervalMsOf,
    type PlayFrame,
    type PlayIssue,
    type PlayIssueSeverity,
    type PlayScene,
    type PlayStep,
    type StepInternal,
    type StepKind,
} from './playback';
import { isViewKind } from './viewProject';

export const SCENES_SCHEMA_V2 = 'cfiwv-scenes/2';

export const SCENES2_RULES: Array<{ code: string; severity: PlayIssueSeverity; fix: string }> = [
    { code: 'SCENE-YAML', severity: 'error', fix: '修 YAML 语法（看给出的行/列）' },
    { code: 'SCENE-SCHEMA', severity: 'error', fix: '顶层必须是 {schema: cfiwv-scenes/2, scenes: [...]}' },
    { code: 'SCENE-DUP-ID', severity: 'error', fix: '给每个 scene 一个唯一 id' },
    { code: 'SCENE-NO-STEPS', severity: 'error', fix: '至少写 1 个 step（没有 step 的方案没法播）' },
    { code: 'SCENE-BAD-INTERVAL', severity: 'error', fix: 'interval 写秒（1–60），可写 3 或 "3s"' },
    { code: 'SCENE-UNKNOWN-KEY', severity: 'warn', fix: '删掉未定义的字段（detail 里有路径）' },
    { code: 'FRAME-SCHEMA', severity: 'error', fix: 'frame 必须是对象 {id, title?, level, steps}' },
    { code: 'FRAME-DUP-ID', severity: 'error', fix: 'frame id 在一个 scene 内唯一' },
    { code: 'FRAME-NO-LEVEL', severity: 'error', fix: '每个 frame 写 level: 0–3（这一步在哪个抽象层播放）' },
    { code: 'FRAME-NO-STEPS', severity: 'error', fix: '每个 frame 至少 1 个 step' },
    { code: 'FRAME-BAD-INTERVAL', severity: 'error', fix: 'frame 的 interval 写秒（1–60）' },
    { code: 'STEP-SCHEMA', severity: 'error', fix: 'step 必须是对象' },
    { code: 'STEP-NO-TITLE', severity: 'error', fix: '每个 step 必须有 title（字幕标题）' },
    { code: 'STEP-TITLE-LONG', severity: 'warn', fix: '标题推荐 ≤18 字；超过 28 个字符才 warn' },
    { code: 'STEP-NO-SYMS', severity: 'error', fix: '每个 step 至少 1 个符号' },
    { code: 'STEP-TOO-MANY-SYMS', severity: 'warn', fix: '一个 step 建议不超过 8 个符号' },
    { code: 'STEP-DUP-SYM', severity: 'error', fix: '同一个 step 里不要重复写符号' },
    { code: 'STEP-UNKNOWN-SYM', severity: 'error', fix: 'L0 符号必须在画布中（先接入）；L1+ 可写 group:<id>' },
    { code: 'STEP-UNKNOWN-GROUP', severity: 'warn', fix: 'group:<id> 在 groups.yaml 里不存在（可能还没建）' },
    { code: 'STEP-KIND', severity: 'error', fix: 'kind 只能是 internal（单节点：构件内部在工作）或 flow（多节点：交互）' },
    { code: 'STEP-KIND-MISMATCH', severity: 'error', fix: 'kind: internal 只能写 1 个符号；多节点交互请用 kind: flow' },
    { code: 'STEP-FLOW-SINGLE', severity: 'warn', fix: '多符号 step 用 kind: flow 才会让箭头流动' },
    { code: 'STEP-BAD-LEVEL', severity: 'error', fix: 'level 写非负整数（0 函数 / 1 构件 / 2 模块 / 3+ 整体）' },
    { code: 'STEP-BAD-INTERVAL', severity: 'error', fix: 'step 的 interval 写秒（1–60）' },
    { code: 'STEP-NO-NOTE', severity: 'warn', fix: 'note 是字幕主体，建议写一句"为什么/失败会怎样"' },
    { code: 'STEP-FLOW-EMPTY', severity: 'error', fix: 'flow 项必须是 [from, to] 字符串对' },
    { code: 'STEP-FLOW-DUP', severity: 'error', fix: '同一对 from→to 只写一次' },
    { code: 'STEP-FLOW-ENDPOINT', severity: 'error', fix: 'flow 的 from/to 必须都在本 step 的 syms 里' },
    { code: 'STEP-FLOW-EDGE', severity: 'error', fix: 'L0 step 的 flow 边必须在画布上真实存在且方向一致（L1+ 由抬升决定，不校验）' },
    { code: 'STEP-INTERNAL-SHAPE', severity: 'error', fix: 'internal 是对象：{label?: string, count?: number, note?: string}' },
    { code: 'STEP-BAD-VIEW', severity: 'warn', fix: 'view 写画法名（swimlane / sequence / callflow）或 .cfiwv/views.yaml 里的图 id' },
    { code: 'FRAME-UNKNOWN-KEY', severity: 'warn', fix: '删掉 frame 上未定义的字段（detail 里有路径）' },
    { code: 'STEP-UNKNOWN-KEY', severity: 'warn', fix: '删掉 step 上未定义的字段（detail 里有路径）' },
    { code: 'STEP-SYM-LEVEL', severity: 'error', fix: 'L0 帧只写函数；构件/模块（group:/band:）要放在 L1+ 的帧里' },
    { code: 'STEP-GROUP-LEVEL', severity: 'error', fix: 'group:<id> 的层级必须和帧的层级一致（L2 帧用 L2 组）' },
    { code: 'STEP-BAND-LEVEL', severity: 'warn', fix: 'band:<layer> 只对 L3 有意义；L1/L2 请写 group:<id>' },
    { code: 'STEP-LEVEL-MISMATCH', severity: 'warn', fix: 'step.level 与 frame.level 不一致时，frame 头显示的层级会和实际播放不符' },
];

const SEVERITY = new Map(SCENES2_RULES.map((rule) => [rule.code, rule.severity]));

function issue(code: string, sceneId: string, detail: string, extra: Partial<PlayIssue> = {}): PlayIssue {
    return { code, severity: SEVERITY.get(code) ?? 'error', sceneId, detail, ...extra };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isString = (value: unknown): value is string => typeof value === 'string';

/** Playable levels: any non-negative integer (unbounded hierarchy). */
function isLevel(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** Raw seconds in YAML (no clamping); undefined when the value is not a positive number. */
function parseIntervalSeconds(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string') {
        const parsed = Number(value.trim().replace(/s(ec(onds)?)?$/i, ''));
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}

/** Validity of an authored interval: absent is fine, otherwise it must be 1-60 seconds. */
function validateInterval(raw: Record<string, unknown>, key: string, code: string, sceneId: string, extra: Partial<PlayIssue>): boolean {
    void code;
    void sceneId;
    void extra;
    if (raw[key] === undefined) {
        return true;
    }
    const seconds = parseIntervalSeconds(raw[key]);
    return seconds !== undefined && seconds >= 1 && seconds <= 60;
}

export interface Scenes2LoadResult {
    doc: unknown;
    error?: PlayIssue;
}

export function loadScenes2(root: string): Scenes2LoadResult {
    const file = path.join(root, '.cfiwv', 'scenes.yaml');
    if (!fs.existsSync(file)) {
        return { doc: { schema: SCENES_SCHEMA_V2, scenes: [] } };
    }
    try {
        return { doc: expandAliases(yaml.load(fs.readFileSync(file, 'utf8')), loadAliases(root).table) };
    } catch (err) {
        return {
            doc: { schema: SCENES_SCHEMA_V2, scenes: [] },
            error: issue('SCENE-YAML', '(file)', `无法解析 scenes.yaml: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`),
        };
    }
}

/** True when the file declares the v2 schema (the host then uses this module's parser). */
export function isScenesV2(raw: unknown): boolean {
    return isPlainObject(raw) && raw.schema === SCENES_SCHEMA_V2;
}

// ---------------------------------------------------------------------------
// Parsing helpers.
// ---------------------------------------------------------------------------

interface RawStep {
    level: number;
    kind: StepKind;
    title: string;
    note?: string;
    syms: string[];
    flow: Array<[string, string]>;
    internal?: StepInternal;
    intervalMs: number;
    view?: string;
}

function parseStepInternal(value: unknown, sceneId: string, here: Partial<PlayIssue>): StepInternal | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }
    const out: StepInternal = {};
    if (isString(value.label) && value.label.trim()) {
        out.label = value.label.trim().slice(0, 40);
    }
    if (typeof value.count === 'number' && Number.isFinite(value.count) && value.count >= 0) {
        out.count = Math.trunc(value.count);
    }
    if (isString(value.note) && value.note.trim()) {
        out.note = value.note.trim().slice(0, 200);
    }
    void sceneId;
    void here;
    return Object.keys(out).length > 0 ? out : {};
}

// ---------------------------------------------------------------------------
// Main validation.
// ---------------------------------------------------------------------------

export interface Scenes2Validation {
    scenes: PlayScene[];
    issues: PlayIssue[];
}

/**
 * Validate a `cfiwv-scenes/2` document against the L0 canvas model.
 * Returns the scenes that are error-free (warnings stay playable).
 */
export function validateScenes2(
    model: CanvasModel,
    raw: unknown,
    options?: { defaultIntervalMs?: number }
): Scenes2Validation {
    // The scene/frame/step intervals inherit this when the file is silent, so the
    // `cfiwv.playback.intervalSec` setting actually reaches the player.
    const fallbackMs = clampInterval(options?.defaultIntervalMs ?? DEFAULT_INTERVAL_MS);
    const issues: PlayIssue[] = [];
    const scenes: PlayScene[] = [];
    if (!isPlainObject(raw)) {
        issues.push(issue('SCENE-SCHEMA', '(file)', '顶层必须是对象 {schema, scenes}'));
        return { scenes, issues };
    }
    if (raw.schema !== SCENES_SCHEMA_V2) {
        issues.push(issue('SCENE-SCHEMA', '(file)', `schema 必须是 ${SCENES_SCHEMA_V2}`));
    }
    if (!Array.isArray(raw.scenes)) {
        issues.push(issue('SCENE-SCHEMA', '(file)', 'scenes 必须是数组'));
        return { scenes, issues };
    }
    for (const key of Object.keys(raw)) {
        if (key !== 'schema' && key !== 'scenes') {
            issues.push(issue('SCENE-UNKNOWN-KEY', '(file)', `顶层未知字段：${key}`));
        }
    }

    const nodeSyms = new Set((model.nodes || []).map((node) => node.sym));
    const groupLevels = new Map<string, number>();
    for (const group of model.allGroups || []) {
        groupLevels.set(group.id, group.level);
    }
    const edgeKeys = new Set<string>();
    for (const edge of model.edges || []) {
        edgeKeys.add(`${edge.from}->${edge.to}`);
    }

    const seenSceneIds = new Set<string>();
    raw.scenes.forEach((rawScene, sceneIndex) => {
        const sceneId = isPlainObject(rawScene) && isString(rawScene.id) && rawScene.id
            ? rawScene.id
            : `(scene[${sceneIndex}])`;
        if (!isPlainObject(rawScene)) {
            issues.push(issue('SCENE-SCHEMA', sceneId, `第 ${sceneIndex} 个 scene 必须是对象`));
            return;
        }
        for (const key of Object.keys(rawScene)) {
            if (!['id', 'title', 'subtitle', 'interval', 'frames', 'views'].includes(key)) {
                issues.push(issue('SCENE-UNKNOWN-KEY', sceneId, `scenes[${sceneIndex}].${key} 未定义`));
            }
        }
        if (!isString(rawScene.id) || !rawScene.id) {
            issues.push(issue('SCENE-SCHEMA', sceneId, `scenes[${sceneIndex}] 缺少字符串 id`));
            return;
        }
        if (seenSceneIds.has(rawScene.id)) {
            issues.push(issue('SCENE-DUP-ID', sceneId, `scene id 重复：${rawScene.id}`));
            return;
        }
        seenSceneIds.add(rawScene.id);
        const title = isString(rawScene.title) && rawScene.title.trim() ? rawScene.title.trim() : rawScene.id;
        if (!validateInterval(rawScene, 'interval', 'SCENE-BAD-INTERVAL', sceneId, {})) {
            issues.push(issue('SCENE-BAD-INTERVAL', sceneId, `interval 必须是 1–60 秒`));
        }
        const sceneIntervalMs = clampInterval(intervalMsOf(rawScene.interval, fallbackMs));
        if (!Array.isArray(rawScene.frames)) {
            issues.push(issue('SCENE-SCHEMA', sceneId, `scenes[${sceneIndex}].frames 必须是数组`));
            return;
        }

        const steps: PlayStep[] = [];
        const frames: PlayFrame[] = [];
        const seenFrameIds = new Set<string>();
        let sceneHasError = false;

        rawScene.frames.forEach((rawFrame, frameIndex) => {
            const frameHere: Partial<PlayIssue> = { frameIndex };
            const frameId = isPlainObject(rawFrame) && isString(rawFrame.id) && rawFrame.id
                ? rawFrame.id
                : `frame[${frameIndex}]`;
            if (!isPlainObject(rawFrame)) {
                issues.push(issue('FRAME-SCHEMA', sceneId, `frames[${frameIndex}] 必须是对象`, frameHere));
                sceneHasError = true;
                return;
            }
            for (const key of Object.keys(rawFrame)) {
                if (!['id', 'title', 'level', 'interval', 'steps'].includes(key)) {
                    issues.push(issue('FRAME-UNKNOWN-KEY', sceneId, `frames[${frameIndex}].${key} 未定义`, frameHere));
                }
            }
            if (!isLevel(rawFrame.level)) {
                issues.push(issue('FRAME-NO-LEVEL', sceneId, `frames[${frameIndex}].level 必须是非负整数`, frameHere));
                sceneHasError = true;
            }
            if (seenFrameIds.has(frameId)) {
                issues.push(issue('FRAME-DUP-ID', sceneId, `frame id 重复：${frameId}`, frameHere));
            }
            seenFrameIds.add(frameId);
            if (!validateInterval(rawFrame, 'interval', 'FRAME-BAD-INTERVAL', sceneId, frameHere)) {
                issues.push(issue('FRAME-BAD-INTERVAL', sceneId, `frames[${frameIndex}].interval 必须是 1–60 秒`, frameHere));
                sceneHasError = true;
            }
            const frameLevel = isLevel(rawFrame.level) ? rawFrame.level : 0;
            const frameIntervalMs = rawFrame.interval !== undefined
                ? clampInterval(intervalMsOf(rawFrame.interval, sceneIntervalMs))
                : sceneIntervalMs;
            if (!Array.isArray(rawFrame.steps) || rawFrame.steps.length === 0) {
                issues.push(issue('FRAME-NO-STEPS', sceneId, `frames[${frameIndex}] 没有 steps`, frameHere));
                sceneHasError = true;
                return;
            }

            const frameFrom = steps.length;
            rawFrame.steps.forEach((rawStep, stepIndex) => {
                const stepHere: Partial<PlayIssue> = { frameIndex, stepIndex };
                const parsed = parseStep(rawStep, {
                    sceneId, frameLevel, frameIntervalMs, sceneIntervalMs, stepIndex, here: stepHere,
                    nodeSyms, groupLevels, edgeKeys, issues,
                });
                if (!parsed) {
                    sceneHasError = true;
                    return;
                }
                steps.push({
                    ...parsed,
                    index: steps.length,
                    sceneId,
                    frameId,
                    frameTitle: isString(rawFrame.title) ? rawFrame.title : undefined,
                });
            });
            frames.push({ id: frameId, title: isString(rawFrame.title) ? rawFrame.title : undefined, level: frameLevel, from: frameFrom, count: steps.length - frameFrom });
        });

        if (steps.length === 0) {
            issues.push(issue('SCENE-NO-STEPS', sceneId, `${sceneId} 没有可播放的 step`));
            sceneHasError = true;
        }
        sceneHasError = sceneHasError || issues.some((entry) => entry.sceneId === sceneId && entry.severity === 'error');
        if (!sceneHasError) {
            const recommended = Array.isArray(rawScene.views)
                ? Array.from(new Set(rawScene.views.filter((item): item is string => isString(item) && Boolean(item.trim())).map((item) => item.trim())))
                : undefined;
            scenes.push({
                id: sceneId,
                title,
                subtitle: isString(rawScene.subtitle) ? rawScene.subtitle : undefined,
                intervalMs: sceneIntervalMs,
                frames,
                steps,
                ...(recommended && recommended.length > 0 ? { views: recommended } : {}),
            });
        }
    });

    return { scenes, issues };
}

interface StepContext {
    sceneId: string;
    frameLevel: number;
    frameIntervalMs: number;
    sceneIntervalMs: number;
    stepIndex: number;
    here: Partial<PlayIssue>;
    nodeSyms: Set<string>;
    groupLevels: Map<string, number>;
    edgeKeys: Set<string>;
    issues: PlayIssue[];
}

/** Parse + validate one step; returns undefined when it cannot be played. */
function parseStep(rawStep: unknown, ctx: StepContext): Omit<PlayStep, 'index' | 'sceneId' | 'frameId' | 'frameTitle'> | undefined {
    const { sceneId, here, issues } = ctx;
    if (!isPlainObject(rawStep)) {
        issues.push(issue('STEP-SCHEMA', sceneId, `steps[${ctx.stepIndex}] 必须是对象`, here));
        return undefined;
    }
    const before = issues.length;
    for (const key of Object.keys(rawStep)) {
        if (!['kind', 'title', 'note', 'syms', 'flow', 'level', 'interval', 'internal', 'view'].includes(key)) {
            issues.push(issue('STEP-UNKNOWN-KEY', sceneId, `steps[${ctx.stepIndex}].${key} 未定义`, here));
        }
    }

    const level = rawStep.level === undefined ? ctx.frameLevel : rawStep.level;
    if (!isLevel(level)) {
        issues.push(issue('STEP-BAD-LEVEL', sceneId, `steps[${ctx.stepIndex}].level 必须是非负整数`, here));
    }
    const resolvedLevel = isLevel(level) ? level : ctx.frameLevel;
    if (isLevel(level) && level !== ctx.frameLevel) {
        issues.push(issue('STEP-LEVEL-MISMATCH', sceneId, `steps[${ctx.stepIndex}].level=${level} 与 frame.level=${ctx.frameLevel} 不一致`, here));
    }

    const rawSyms = Array.isArray(rawStep.syms) ? rawStep.syms : [];
    const kind: StepKind = rawStep.kind === 'internal' ? 'internal' : rawStep.kind === 'flow' ? 'flow' : (rawSyms.length > 1 ? 'flow' : 'internal');
    if (rawStep.kind !== undefined && rawStep.kind !== 'internal' && rawStep.kind !== 'flow') {
        issues.push(issue('STEP-KIND', sceneId, `steps[${ctx.stepIndex}].kind 只能是 internal / flow`, here));
    }

    const title = isString(rawStep.title) ? rawStep.title.trim() : '';
    if (!title) {
        issues.push(issue('STEP-NO-TITLE', sceneId, `steps[${ctx.stepIndex}] 缺少 title`, here));
    } else if (Array.from(title).length > 28) {
        issues.push(issue('STEP-TITLE-LONG', sceneId, `steps[${ctx.stepIndex}].title 超过 28 个字符（推荐 ≤18 字）`, here));
    }
    const note = isString(rawStep.note) && rawStep.note.trim() ? rawStep.note.trim() : undefined;
    if (!note) {
        issues.push(issue('STEP-NO-NOTE', sceneId, `steps[${ctx.stepIndex}] 没有 note（字幕说明为空）`, here));
    }

    const syms: string[] = [];
    if (!Array.isArray(rawStep.syms)) {
        issues.push(issue('STEP-SCHEMA', sceneId, `steps[${ctx.stepIndex}].syms 必须是数组`, here));
    } else {
        for (const rawSym of rawStep.syms) {
            if (!isString(rawSym) || !rawSym) {
                issues.push(issue('STEP-SCHEMA', sceneId, `steps[${ctx.stepIndex}].syms 含非字符串项`, here));
                continue;
            }
            if (syms.includes(rawSym)) {
                issues.push(issue('STEP-DUP-SYM', sceneId, `${rawSym} 在同一个 step 里重复`, here));
                continue;
            }
            if (rawSym.startsWith('group:')) {
                const groupId = rawSym.slice('group:'.length);
                if (resolvedLevel === 0) {
                    issues.push(issue('STEP-SYM-LEVEL', sceneId, `${rawSym} 不能用在 L0 帧里（L0 只写函数）`, here));
                } else if (ctx.groupLevels.size > 0 && !ctx.groupLevels.has(groupId)) {
                    issues.push(issue('STEP-UNKNOWN-GROUP', sceneId, `${rawSym} 在 groups.yaml 里不存在`, here));
                } else {
                    const wantLevel = resolvedLevel === 3 ? 2 : resolvedLevel;
                    const groupLevel = ctx.groupLevels.get(groupId);
                    if (groupLevel !== undefined && groupLevel !== wantLevel) {
                        issues.push(issue('STEP-GROUP-LEVEL', sceneId,
                            `${rawSym} 属于 L${groupLevel}，不能在 L${resolvedLevel} 帧里播放`, here));
                    }
                }
            } else if (rawSym.startsWith('band:')) {
                if (resolvedLevel === 0) {
                    issues.push(issue('STEP-SYM-LEVEL', sceneId, `${rawSym} 不能用在 L0 帧里（L0 只写函数）`, here));
                } else if (resolvedLevel < 3) {
                    issues.push(issue('STEP-BAND-LEVEL', sceneId, `${rawSym} 只对 L3 有意义（L${resolvedLevel} 请写 group:<id>）`, here));
                }
            } else if (!ctx.nodeSyms.has(rawSym)) {
                issues.push(issue('STEP-UNKNOWN-SYM', sceneId, `${rawSym} 不在当前画布中（未接入或已删除）`, here));
            }
            syms.push(rawSym);
        }
    }
    if (syms.length === 0) {
        issues.push(issue('STEP-NO-SYMS', sceneId, `steps[${ctx.stepIndex}] 没有 syms`, here));
    } else if (syms.length > 8) {
        issues.push(issue('STEP-TOO-MANY-SYMS', sceneId, `steps[${ctx.stepIndex}] 有 ${syms.length} 个符号（建议 ≤8）`, here));
    }

    if (kind === 'internal' && syms.length > 1) {
        issues.push(issue('STEP-KIND-MISMATCH', sceneId, `kind: internal 只能写 1 个符号（现在 ${syms.length} 个）`, here));
    }
    if (kind === 'internal' && syms.length === 0) {
        issues.push(issue('STEP-KIND-MISMATCH', sceneId, 'kind: internal 需要一个符号', here));
    }
    if (kind === 'flow' && syms.length === 1) {
        issues.push(issue('STEP-FLOW-SINGLE', sceneId, '单符号 step 建议用 kind: internal（flow 需要至少两个节点）', here));
    }

    const flow: Array<[string, string]> = [];
    if (rawStep.flow !== undefined) {
        if (!Array.isArray(rawStep.flow)) {
            issues.push(issue('STEP-FLOW-EMPTY', sceneId, `steps[${ctx.stepIndex}].flow 必须是数组`, here));
        } else {
            const seen = new Set<string>();
            for (const rawPair of rawStep.flow) {
                if (!Array.isArray(rawPair) || rawPair.length !== 2 || !isString(rawPair[0]) || !isString(rawPair[1])) {
                    issues.push(issue('STEP-FLOW-EMPTY', sceneId, `steps[${ctx.stepIndex}].flow 项必须是 [from, to]`, here));
                    continue;
                }
                const [from, to] = rawPair as [string, string];
                const key = `${from}->${to}`;
                if (seen.has(key)) {
                    issues.push(issue('STEP-FLOW-DUP', sceneId, `flow 重复：${key}`, here));
                    continue;
                }
                seen.add(key);
                if (!syms.includes(from) || !syms.includes(to)) {
                    issues.push(issue('STEP-FLOW-ENDPOINT', sceneId, `${key} 的端点不在本 step 的 syms 里`, here));
                }
                if (resolvedLevel === 0 && !ctx.edgeKeys.has(key)) {
                    issues.push(issue('STEP-FLOW-EDGE', sceneId, `${key} 在画布上没有同方向的边`, here));
                }
                flow.push([from, to]);
            }
        }
    }

    let internal: StepInternal | undefined;
    if (rawStep.internal !== undefined) {
        if (!isPlainObject(rawStep.internal)) {
            issues.push(issue('STEP-INTERNAL-SHAPE', sceneId, 'internal 必须是对象', here));
        } else {
            internal = parseStepInternal(rawStep.internal, sceneId, here);
        }
    }

    if (!validateInterval(rawStep, 'interval', 'STEP-BAD-INTERVAL', sceneId, here)) {
        issues.push(issue('STEP-BAD-INTERVAL', sceneId, `steps[${ctx.stepIndex}].interval 必须是 1–60 秒`, here));
    }
    const intervalMs = rawStep.interval !== undefined
        ? clampInterval(intervalMsOf(rawStep.interval, ctx.sceneIntervalMs))
        : ctx.frameIntervalMs;

    let view = isString(rawStep.view) && rawStep.view.trim() ? rawStep.view.trim() : undefined;
    // A view is either a dressing name (legacy) or an id from `.cfiwv/views.yaml`;
    // whether that id exists is a cross-file question, checked by `checkSceneViews`.
    if (view && !isViewKind(view) && !/^[A-Za-z0-9_-]+$/.test(view)) {
        issues.push(issue('STEP-BAD-VIEW', sceneId, `steps[${ctx.stepIndex}].view「${view}」不是画法名，也不是合法的图 id`, here));
        view = undefined;
    }

    if (issues.length > before && issues.slice(before).some((entry) => entry.severity === 'error')) {
        return undefined;
    }
    return { level: resolvedLevel, kind, title, note, syms, flow, internal, intervalMs, view };
}
