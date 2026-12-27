// src/core/scenes.ts
// "方案"(scenes) = an authored, playable list of beats over the canvas graph.
//
// The runtime never generates scenes: an authoring skill produces `.cfiwv/scenes.yaml`,
// and this module only loads + validates it against the live L0 CanvasModel.
//
// Validation contract:
//  - total: any malformed input (null / numbers / arrays / strings) yields issues, never throws;
//  - severity: errors exclude a scene from the list, warnings keep it playable (`--strict`
//    upgrades them to a failure);
//  - flow direction is strict, and every flow pair must stay inside its beat's syms
//    (the player dims by syms, so an outside endpoint would light an edge into darkness).

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import type { CanvasModel } from './canvasModel';
import { expandAliases, loadAliases } from './alias';
import { liftBeat } from './lift';
import type { LiftIndex } from './lift';

export const SCENES_SCHEMA = 'cfiwv-scenes/1';

export type SceneIssueCode =
    | 'SCENE-YAML'
    | 'SCENE-SCHEMA'
    | 'SCENE-DUP-ID'
    | 'SCENE-NO-BEATS'
    | 'SCENE-TOO-MANY-BEATS'
    | 'SCENE-UNKNOWN-KEY'
    | 'BEAT-NO-TITLE'
    | 'BEAT-TITLE-LONG'
    | 'BEAT-NO-SYMS'
    | 'BEAT-TOO-MANY-SYMS'
    | 'BEAT-DUP-SYM'
    | 'BEAT-GROUP-SYM'
    | 'BEAT-NO-NOTE'
    | 'BEAT-NO-FLOW-EDGE'
    | 'BEAT-UNKNOWN-SYM'
    | 'BEAT-FLOW-EMPTY'
    | 'BEAT-EDGE-MISSING'
    | 'BEAT-FLOW-ENDPOINT'
    | 'BEAT-FLOW-DUP'
    | 'BEAT-NO-LIFT'
    | 'BEAT-FLOW-UNANIMATED';

export type SceneIssueSeverity = 'error' | 'warn';

export interface SceneIssue {
    code: SceneIssueCode;
    severity: SceneIssueSeverity;
    sceneId: string;
    beatIndex?: number;
    /** 1-based line in scenes.yaml when known (YAML / schema errors). */
    line?: number;
    /** 1-based column. */
    column?: number;
    detail: string;
}

export interface SceneBeat {
    title: string;
    note?: string;
    syms: string[];
    flow?: Array<[string, string]>;
}

export interface Scene {
    id: string;
    title: string;
    subtitle?: string;
    beats: SceneBeat[];
}

export interface ScenesDoc {
    schema: string;
    scenes: Scene[];
}

export interface ScenesValidation {
    /** Scenes free of errors (warnings stay playable). */
    scenes: Scene[];
    issues: SceneIssue[];
}

/** Single source of truth for the authoring contract: CLI text, skill docs and tests. */
export const SCENE_RULES: Array<{ code: SceneIssueCode; severity: SceneIssueSeverity; fix: string }> = [
    { code: 'SCENE-YAML', severity: 'error', fix: '修 YAML 语法（看给出的行/列）' },
    { code: 'SCENE-SCHEMA', severity: 'error', fix: '顶层必须是 {schema: cfiwv-scenes/1, scenes: [...]}' },
    { code: 'SCENE-DUP-ID', severity: 'error', fix: '给每个 scene 一个唯一 id' },
    { code: 'SCENE-NO-BEATS', severity: 'error', fix: '至少写 1 个 beat' },
    { code: 'SCENE-TOO-MANY-BEATS', severity: 'warn', fix: '一条方案推荐 3–7 个 beat；9 个及以上才 warn' },
    { code: 'SCENE-UNKNOWN-KEY', severity: 'warn', fix: '删掉未定义的字段（detail 里有路径）' },
    { code: 'BEAT-NO-TITLE', severity: 'error', fix: '每个 beat 必须有 title' },
    { code: 'BEAT-TITLE-LONG', severity: 'warn', fix: '标题推荐 ≤18 字；超过 28 个字符才 warn' },
    { code: 'BEAT-NO-SYMS', severity: 'error', fix: '每个 beat 至少 1 个 syms' },
    { code: 'BEAT-TOO-MANY-SYMS', severity: 'warn', fix: '一个 beat 建议不超过 6 个符号' },
    { code: 'BEAT-DUP-SYM', severity: 'error', fix: '同一个 beat 里不要重复写符号' },
    { code: 'BEAT-GROUP-SYM', severity: 'error', fix: '方案只允许 L0 符号；group:/band: 不能写' },
    { code: 'BEAT-NO-NOTE', severity: 'warn', fix: 'note 是字幕主体，建议写一句"为什么/失败会怎样"' },
    { code: 'BEAT-NO-FLOW-EDGE', severity: 'warn', fix: '单符号 beat 可以没有 flow，多符号 beat 建议列出动画顺序' },
    { code: 'BEAT-UNKNOWN-SYM', severity: 'error', fix: '符号必须在当前画布中（先接入）' },
    { code: 'BEAT-FLOW-EMPTY', severity: 'error', fix: 'flow 项必须是 [from, to] 字符串对' },
    { code: 'BEAT-EDGE-MISSING', severity: 'error', fix: 'flow 的边必须在画布上真实存在，且方向一致' },
    { code: 'BEAT-FLOW-ENDPOINT', severity: 'error', fix: 'flow 的 from/to 必须都在本 beat 的 syms 里（跨 beat 过渡请把两端都写进本 beat）' },
    { code: 'BEAT-FLOW-DUP', severity: 'error', fix: '同一对 from→to 只写一次' },
    { code: 'BEAT-NO-LIFT', severity: 'error', fix: '该 beat 的符号在本层没有对应组：补建组层级，或换一个 beat' },
    { code: 'BEAT-FLOW-UNANIMATED', severity: 'warn', fix: '本层没有这些跨组聚合边：播放只高亮不流动，属正常降级' },
];

const RULE = new Map(SCENE_RULES.map((rule) => [rule.code, rule]));

export function issueSeverity(code: SceneIssueCode): SceneIssueSeverity {
    return RULE.get(code)?.severity ?? 'error';
}

function makeIssue(
    code: SceneIssueCode,
    sceneId: string,
    detail: string,
    extra: { beatIndex?: number; line?: number; column?: number } = {},
): SceneIssue {
    return { code, severity: issueSeverity(code), sceneId, detail, ...extra };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function isString(value: unknown): value is string {
    return typeof value === 'string';
}

export function scenesPath(root: string): string {
    return path.join(root, '.cfiwv', 'scenes.yaml');
}

export interface ScenesLoadResult {
    doc: unknown;
    /** Parse error with 1-based line/column when available. */
    error?: SceneIssue;
}

/** Missing file = empty doc (not an error). Broken file = a SCENE-YAML issue. */
export function loadScenes(root: string): ScenesLoadResult {
    const file = scenesPath(root);
    if (!fs.existsSync(file)) {
        return { doc: { schema: SCENES_SCHEMA, scenes: [] } };
    }
    try {
        return { doc: expandAliases(yaml.load(fs.readFileSync(file, 'utf8')), loadAliases(root).table) };
    } catch (err) {
        const mark = (err as { mark?: { line?: number; column?: number } }).mark;
        const line = typeof mark?.line === 'number' ? mark.line + 1 : undefined;
        const column = typeof mark?.column === 'number' ? mark.column + 1 : undefined;
        return {
            doc: { schema: SCENES_SCHEMA, scenes: [] },
            error: makeIssue(
                'SCENE-YAML',
                '(file)',
                `无法解析 ${path.basename(file)}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`,
                { line, column },
            ),
        };
    }
}

/** Total validation: never throws, returns issues plus the scenes that are safe to play. */
export function validateScenes(model: CanvasModel, raw: unknown): ScenesValidation {
    const issues: SceneIssue[] = [];
    const scenes: Scene[] = [];
    if (!isPlainObject(raw)) {
        issues.push(makeIssue('SCENE-SCHEMA', '(file)', '顶层必须是对象 {schema, scenes}'));
        return { scenes, issues };
    }
    if (raw.schema !== SCENES_SCHEMA) {
        issues.push(makeIssue('SCENE-SCHEMA', '(file)', `schema 必须是 ${SCENES_SCHEMA}`));
    }
    if (!Array.isArray(raw.scenes)) {
        issues.push(makeIssue('SCENE-SCHEMA', '(file)', 'scenes 必须是数组'));
        return { scenes, issues };
    }
    for (const key of Object.keys(raw)) {
        if (key !== 'schema' && key !== 'scenes') {
            issues.push(makeIssue('SCENE-UNKNOWN-KEY', '(file)', `顶层未知字段：${key}`));
        }
    }

    const nodes = new Set<string>();
    for (const node of model.nodes || []) {
        nodes.add(node.sym);
    }
    const edgeKeys = new Set<string>();
    for (const edge of model.edges || []) {
        edgeKeys.add(`${edge.from}->${edge.to}`);
    }

    const seenIds = new Set<string>();
    raw.scenes.forEach((rawScene, sceneIndex) => {
        const sceneId = isPlainObject(rawScene) && isString(rawScene.id) && rawScene.id
            ? rawScene.id
            : `(scene[${sceneIndex}])`;
        if (!isPlainObject(rawScene)) {
            issues.push(makeIssue('SCENE-SCHEMA', sceneId, `第 ${sceneIndex} 个 scene 必须是对象`));
            return;
        }
        for (const key of Object.keys(rawScene)) {
            if (!['id', 'title', 'subtitle', 'beats'].includes(key)) {
                issues.push(makeIssue('SCENE-UNKNOWN-KEY', sceneId, `scenes[${sceneIndex}].${key} 未定义`));
            }
        }
        if (!isString(rawScene.id) || !rawScene.id) {
            issues.push(makeIssue('SCENE-SCHEMA', sceneId, `scenes[${sceneIndex}] 缺少字符串 id`));
            return;
        }
        if (seenIds.has(rawScene.id)) {
            issues.push(makeIssue('SCENE-DUP-ID', sceneId, `scene id 重复：${rawScene.id}`));
            return;
        }
        seenIds.add(rawScene.id);
        if (rawScene.title !== undefined && !isString(rawScene.title)) {
            issues.push(makeIssue('SCENE-SCHEMA', sceneId, `scenes[${sceneIndex}].title 必须是字符串`));
        }
        if (rawScene.subtitle !== undefined && !isString(rawScene.subtitle)) {
            issues.push(makeIssue('SCENE-SCHEMA', sceneId, `scenes[${sceneIndex}].subtitle 必须是字符串`));
        }
        if (!Array.isArray(rawScene.beats)) {
            issues.push(makeIssue('SCENE-SCHEMA', sceneId, `scenes[${sceneIndex}].beats 必须是数组`));
            return;
        }
        if (rawScene.beats.length === 0) {
            issues.push(makeIssue('SCENE-NO-BEATS', sceneId, `${sceneId} 没有 beats`));
        }
        if (rawScene.beats.length > 8) {
            issues.push(makeIssue('SCENE-TOO-MANY-BEATS', sceneId, `${sceneId} 有 ${rawScene.beats.length} 个 beat（推荐 3–7；9 个及以上才 warn）`));
        }

        const beats: SceneBeat[] = [];
        let sceneHasError = issues.some((issue) => issue.sceneId === sceneId && issue.severity === 'error');
        rawScene.beats.forEach((rawBeat, beatIndex) => {
            const here = { beatIndex };
            if (!isPlainObject(rawBeat)) {
                issues.push(makeIssue('SCENE-SCHEMA', sceneId, `beats[${beatIndex}] 必须是对象`, here));
                sceneHasError = true;
                return;
            }
            for (const key of Object.keys(rawBeat)) {
                if (!['title', 'note', 'syms', 'flow'].includes(key)) {
                    issues.push(makeIssue('SCENE-UNKNOWN-KEY', sceneId, `${sceneId}.beats[${beatIndex}].${key} 未定义`, here));
                }
            }
            const title = isString(rawBeat.title) ? rawBeat.title.trim() : '';
            if (!title) {
                issues.push(makeIssue('BEAT-NO-TITLE', sceneId, `beats[${beatIndex}] 缺少 title`, here));
            } else if (Array.from(title).length > 28) {
                issues.push(makeIssue('BEAT-TITLE-LONG', sceneId, `beats[${beatIndex}].title 超过 28 个字符（推荐 ≤18 字）`, here));
            }
            if (rawBeat.note !== undefined && !isString(rawBeat.note)) {
                issues.push(makeIssue('SCENE-SCHEMA', sceneId, `beats[${beatIndex}].note 必须是字符串`, here));
            } else if (!isString(rawBeat.note) || !rawBeat.note.trim()) {
                issues.push(makeIssue('BEAT-NO-NOTE', sceneId, `beats[${beatIndex}] 没有 note（字幕说明为空）`, here));
            }
            const syms: string[] = [];
            if (!Array.isArray(rawBeat.syms)) {
                issues.push(makeIssue('SCENE-SCHEMA', sceneId, `beats[${beatIndex}].syms 必须是数组`, here));
            } else {
                for (const rawSym of rawBeat.syms) {
                    if (!isString(rawSym) || !rawSym) {
                        issues.push(makeIssue('SCENE-SCHEMA', sceneId, `beats[${beatIndex}].syms 含非字符串项`, here));
                        continue;
                    }
                    if (rawSym.startsWith('group:') || rawSym.startsWith('band:')) {
                        issues.push(makeIssue('BEAT-GROUP-SYM', sceneId, `${rawSym} 不是 L0 符号`, here));
                        continue;
                    }
                    if (syms.includes(rawSym)) {
                        issues.push(makeIssue('BEAT-DUP-SYM', sceneId, `${rawSym} 在同一个 beat 里重复`, here));
                        continue;
                    }
                    syms.push(rawSym);
                    if (!nodes.has(rawSym)) {
                        issues.push(makeIssue('BEAT-UNKNOWN-SYM', sceneId, `${rawSym} 不在当前画布中（未接入或已删除）`, here));
                    }
                }
            }
            if (syms.length === 0) {
                issues.push(makeIssue('BEAT-NO-SYMS', sceneId, `beats[${beatIndex}] 没有 syms`, here));
            } else if (syms.length > 6) {
                issues.push(makeIssue('BEAT-TOO-MANY-SYMS', sceneId, `beats[${beatIndex}] 有 ${syms.length} 个符号（建议 ≤6）`, here));
            }
            const flow: Array<[string, string]> = [];
            if (rawBeat.flow !== undefined) {
                if (!Array.isArray(rawBeat.flow)) {
                    issues.push(makeIssue('SCENE-SCHEMA', sceneId, `beats[${beatIndex}].flow 必须是数组`, here));
                } else {
                    const seenFlow = new Set<string>();
                    for (const rawPair of rawBeat.flow) {
                        if (!Array.isArray(rawPair) || rawPair.length !== 2 || !isString(rawPair[0]) || !isString(rawPair[1])) {
                            issues.push(makeIssue('BEAT-FLOW-EMPTY', sceneId, `beats[${beatIndex}].flow 项必须是 [from, to]`, here));
                            continue;
                        }
                        const [from, to] = rawPair;
                        const key = `${from}->${to}`;
                        if (seenFlow.has(key)) {
                            issues.push(makeIssue('BEAT-FLOW-DUP', sceneId, `beats[${beatIndex}].flow 重复：${key}`, here));
                            continue;
                        }
                        seenFlow.add(key);
                        if (!edgeKeys.has(key)) {
                            issues.push(makeIssue('BEAT-EDGE-MISSING', sceneId, `${key} 在画布上没有同方向的边`, here));
                        }
                        if (!syms.includes(from) || !syms.includes(to)) {
                            issues.push(makeIssue('BEAT-FLOW-ENDPOINT', sceneId, `${key} 的端点不在本 beat 的 syms 里`, here));
                        }
                        flow.push([from, to]);
                    }
                }
            } else if (syms.length > 1) {
                issues.push(makeIssue('BEAT-NO-FLOW-EDGE', sceneId, `beats[${beatIndex}] 有多个符号但没有 flow`, here));
            }
            beats.push({ title, note: isString(rawBeat.note) ? rawBeat.note.trim() : undefined, syms, flow: flow.length > 0 ? flow : undefined });
            sceneHasError = sceneHasError || issues.some((issue) => issue.sceneId === sceneId && issue.severity === 'error');
        });

        if (!sceneHasError && beats.length > 0) {
            scenes.push({
                id: sceneId,
                title: isString(rawScene.title) && rawScene.title ? rawScene.title : sceneId,
                subtitle: isString(rawScene.subtitle) ? rawScene.subtitle : undefined,
                beats,
            });
        }
    });
    return { scenes, issues };
}


/**
 * Cross-level check (`scene verify --level N`): can every beat be projected onto this
 * level? A level that does not exist yet is a warning ("层还没建"), not an authoring error.
 */
export function validateSceneLevels(
    scenes: Scene[],
    level: number,
    liftIndex: LiftIndex,
    levelModel: CanvasModel,
): SceneIssue[] {
    const issues: SceneIssue[] = [];
    const emptyLevel = (levelModel.nodes || []).length === 0;
    for (const scene of scenes) {
        scene.beats.forEach((beat, beatIndex) => {
            const lifted = liftBeat(beat, level, liftIndex, levelModel);
            if (lifted.liftable) {
                if (lifted.flow.length > 0 && lifted.animated.length === 0 && lifted.internal === 0) {
                    issues.push({
                        code: 'BEAT-FLOW-UNANIMATED',
                        severity: 'warn',
                        sceneId: scene.id,
                        beatIndex,
                        detail: `L${level} 没有对应的聚合边：${lifted.unanimated} 条 flow 只高亮不流动`,
                    });
                }
                return;
            }
            const warn = level >= 3 || emptyLevel;
            issues.push({
                code: 'BEAT-NO-LIFT',
                severity: warn ? 'warn' : 'error',
                sceneId: scene.id,
                beatIndex,
                detail: warn
                    ? `该层尚未建立（L${level} 没有可映射的组）`
                    : `本层映射后没有节点（${lifted.syms.length} 个组、${lifted.unmapped} 个符号未映射）`,
            });
        });
    }
    return issues;
}
