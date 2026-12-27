// src/core/viewMigrate.ts
// 把 scenes.yaml 里内联的旧画法（`step.view: swimlane|sequence|callflow`）迁成 views.yaml 里的一张图。
//
// 迁移是"等价替换"：同一帧、同一层级、同一画法，只是把"画法名"换成"图的 id"。
// 图由 buildFrameView 生成（帧内节点并集 ∩ 该层模型），写进 views.yaml 后把 step.view 指向它；
// 之后想改这张图，改的是图，不是场景里的一个字符串。

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import type { CanvasModel } from './canvasModel';
import type { PlayScene } from './playback';
import { scenesPath } from './scenes';
import { isViewKind, type ViewKind } from './viewProject';
import {
    buildFrameView,
    sanitizeViewId,
    uniqueViewId,
    viewYaml,
    type ViewDef,
    type ViewIssue,
} from './views';

export function scenesYamlPath(root: string): string {
    return scenesPath(root);
}

export interface LegacyViewRef {
    sceneId: string;
    sceneTitle: string;
    /** 0-based, flat across frames (matches PlayStep.index). */
    stepIndex: number;
    stepTitle: string;
    kind: ViewKind;
}

export interface MigratePlan {
    targets: LegacyViewRef[];
    issues: ViewIssue[];
}

function problem(code: string, detail: string): ViewIssue {
    return { code, severity: 'error', detail };
}

/**
 * Find every `step.view` that is still a bare kind (the pre-views.yaml authoring style).
 * `step.view` values that are already view ids are left alone.
 */
export function findLegacyViews(raw: unknown): MigratePlan {
    const issues: ViewIssue[] = [];
    const targets: LegacyViewRef[] = [];
    const doc = raw as { schema?: unknown; scenes?: unknown } | undefined;
    if (!doc || !Array.isArray(doc.scenes)) {
        return { targets, issues: [problem('VIEW-MIGRATE-SCHEMA', 'scenes.yaml 里没有 scenes: 列表')] };
    }
    for (const scene of doc.scenes) {
        const entry = scene as { id?: unknown; title?: unknown; frames?: unknown };
        const sceneId = typeof entry.id === 'string' ? entry.id : '';
        const sceneTitle = typeof entry.title === 'string' ? entry.title : sceneId;
        let ordinal = 0;
        for (const frame of Array.isArray(entry.frames) ? entry.frames : []) {
            const frameEntry = frame as { steps?: unknown };
            for (const step of Array.isArray(frameEntry.steps) ? frameEntry.steps : []) {
                const stepEntry = step as { title?: unknown; view?: unknown };
                const authoredKind = typeof stepEntry.view === 'string' ? stepEntry.view.trim() : '';
                if (authoredKind && isViewKind(authoredKind)) {
                    targets.push({
                        sceneId,
                        sceneTitle,
                        stepIndex: ordinal,
                        stepTitle: typeof stepEntry.title === 'string' ? stepEntry.title : `第 ${ordinal + 1} 步`,
                        kind: authoredKind as ViewKind,
                    });
                }
                ordinal += 1;
            }
        }
    }
    return { targets, issues };
}

export interface MigrateItem {
    ref: LegacyViewRef;
    view?: ViewDef;
    yaml?: string;
    /** The `step.view` line the user is replacing, for the dry-run report. */
    from: string;
    /** True when an existing view already has exactly these nodes/edges/kind: only step.view changes. */
    reuse?: boolean;
    issues: ViewIssue[];
}

export interface MigratePlanItems {
    items: MigrateItem[];
    /** Problems found while scanning scenes.yaml itself (nothing to do with a single target). */
    issues: ViewIssue[];
}

function sameView(view: ViewDef, level: number, kind: string, nodes: string[], edges: Array<[string, string]>): boolean {
    if (view.level !== level || view.kind !== kind) return false;
    if (view.nodes.length !== nodes.length) return false;
    if (view.nodes.some((sym, index) => sym !== nodes[index])) return false;
    const key = (pair: [string, string]) => `${pair[0]}\u0000${pair[1]}`;
    const a = view.edges.map(key).sort().join('|');
    const b = edges.map(key).sort().join('|');
    return a === b;
}

/**
 * Prepare one authored diagram per legacy in-line kind. Nothing is written here:
 * the caller decides whether to apply (append views + rewrite scenes). Targets that already
 * have an identical view (same level/kind/nodes/edges) only get their `step.view` rewritten.
 */
export function planMigrations(
    raw: unknown,
    playScenes: PlayScene[],
    buildModel: (level: number) => CanvasModel,
    existing: { ids: string[]; views: ViewDef[] }
): MigratePlanItems {
    const plan = findLegacyViews(raw);
    const ids = [...existing.ids];
    const items: MigrateItem[] = [];
    for (const ref of plan.targets) {
        const scene = playScenes.find((entry) => entry.id === ref.sceneId);
        const step = scene ? scene.steps[ref.stepIndex] : undefined;
        if (!scene || !step) {
            items.push({
                ref,
                from: ref.kind,
                issues: [problem('VIEW-MIGRATE-MISSING', `找不到场景「${ref.sceneId}」的第 ${ref.stepIndex + 1} 步`)],
            });
            continue;
        }
        const model = buildModel(step.level);
        const baseId = `migrated-${ref.sceneId}-${step.frameId ?? `step-${ref.stepIndex + 1}`}-${ref.kind}`;
        const id = uniqueViewId(ids, sanitizeViewId(baseId));
        const result = buildFrameView(scene, ref.stepIndex, model, { id, kind: ref.kind, source: 'hand' });
        const built = result.view;
        const duplicate = built
            ? existing.views.find((view) => sameView(view, built.level, built.kind, built.nodes, built.edges))
            : undefined;
        if (duplicate) {
            items.push({ ref, view: duplicate, from: ref.kind, reuse: true, issues: result.issues });
            continue;
        }
        if (result.view) {
            ids.push(result.view.id);
        }
        items.push({
            ref,
            view: result.view,
            yaml: result.view ? viewYaml(result.view) : undefined,
            from: ref.kind,
            issues: result.issues,
        });
    }
    return { items, issues: plan.issues };
}

/** Thin compatibility wrapper: the plan without reusing existing views. */
export function buildMigrations(
    raw: unknown,
    playScenes: PlayScene[],
    buildModel: (level: number) => CanvasModel,
    takenIds: string[]
): MigrateItem[] {
    return planMigrations(raw, playScenes, buildModel, { ids: takenIds, views: [] }).items;
}

/** Rewrite `step.view` in a v2 scenes document (returns a new object; the input is untouched). */
export function replaceStepView(raw: unknown, sceneId: string, stepIndex: number, viewId: string): unknown {
    const doc = JSON.parse(JSON.stringify(raw)) as { scenes?: Array<Record<string, unknown>> };
    if (!Array.isArray(doc.scenes)) {
        return doc;
    }
    for (const scene of doc.scenes) {
        if (scene.id !== sceneId) {
            continue;
        }
        let ordinal = 0;
        const frames = Array.isArray(scene.frames) ? (scene.frames as Array<Record<string, unknown>>) : [];
        for (const frame of frames) {
            const steps = Array.isArray(frame.steps) ? (frame.steps as Array<Record<string, unknown>>) : [];
            for (const step of steps) {
                if (ordinal === stepIndex) {
                    step.view = viewId;
                    return doc;
                }
                ordinal += 1;
            }
        }
    }
    return doc;
}

/** scenes.yaml is machine data: dumps the whole document (comments do not survive). */
export function dumpScenesYaml(raw: unknown): string {
    const header = '# 由 cfiwv view migrate 重写：图定义在 views.yaml；这里只留引用。\n';
    return header + yaml.dump(raw, { lineWidth: -1, noRefs: true });
}

export interface ScenesWriteResult {
    written: boolean;
    path: string;
    error?: string;
}

/** Atomic rewrite of scenes.yaml: a half-written file would lose the whole map. */
export function writeScenesYaml(root: string, raw: unknown): ScenesWriteResult {
    const file = scenesYamlPath(root);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, dumpScenesYaml(raw), 'utf8');
        fs.renameSync(tmp, file);
        return { written: true, path: file };
    } catch (error) {
        return { written: false, path: file, error: `写 scenes.yaml 失败：${(error as Error).message}` };
    }
}
