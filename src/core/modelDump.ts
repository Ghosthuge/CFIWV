// src/core/modelDump.ts
//
// The exact CanvasModel the panel would post for a workspace, as data. It exists so the
// model can be inspected (and rendered headlessly) without a VS Code window: everything
// here is the panel's own assembly path — merged map, layout, lift index, validated scenes,
// authored views — not an approximation of it.
//
// Pure core: no `vscode`, no webview modules. The dump-only extras (`viewSpecs`,
// `projections`) are precomputed here so a reader does not have to re-implement view
// projection to see what a view or a scene step would draw.

import { buildCanvasModel, type CanvasLevel, type CanvasModel } from './canvasModel';
import { loadMapDoc } from './groups';
import { loadLayout } from './layout';
import { buildLiftIndex } from './lift';
import { loadScenes, validateScenes } from './scenes';
import { isScenesV2, loadScenes2, validateScenes2 } from './scenes2';
import { projectStep, projectView, renderMermaid, type ViewSpec } from './viewProject';
import { checkSceneViews, isViewsSchema, loadViews, validateViews, type ViewDef } from './views';
import { loadArchitectures, validateArchitectures } from './architectures';

export interface DumpViewSpec {
    viewId: string;
    level: number;
    kind: string;
    title?: string;
    text: string;
    spec: ViewSpec;
    issues: unknown[];
}

export interface DumpProjection {
    sceneId: string;
    stepIndex: number;
    kind: string;
    viewId?: string;
    title: string;
    text: string;
    spec: ViewSpec;
    issues: unknown[];
}

export interface DumpedModel extends CanvasModel {
    viewSpecs?: DumpViewSpec[];
    projections?: DumpProjection[];
}

export type ModelDumpOutcome = { ok: true; model: DumpedModel } | { ok: false; reason: string };

/** Scenes are authored against L0, so both validation and lifting always use the L0 model. */
function sceneModelOf(build: (level: CanvasLevel, parentGroupId?: string) => CanvasModel): CanvasModel {
    return build(0);
}

/**
 * Build the model for `level` in `root`. Refusals stay path-free: the reason is printed to
 * whoever reads the dump, and a machine layout is not part of the answer.
 */
export function dumpCanvasModel(root: string, level: CanvasLevel, parentGroupId?: string, options: { compact?: boolean } = {}): ModelDumpOutcome {
    const loaded = loadMapDoc(root);
    const doc = loaded.doc;
    if (doc.parseError) {
        return { ok: false, reason: `.cfiwv/groups.yaml 解析失败: ${doc.parseError}` };
    }
    if (loaded.errors.length > 0) {
        const first = loaded.errors[0];
        return { ok: false, reason: `include 组合有 ${loaded.errors.length} 个 error（如 ${first.code}: ${first.detail}）；先修 maps/*.yaml` };
    }
    if (parentGroupId && !doc.groups.some(group => group.id === parentGroupId && group.level === level + 1)) {
        return { ok: false, reason: `L${level + 1} 找不到父组 ${parentGroupId}，请检查 --level 和 --group` };
    }
    const layout = options.compact ? { positions: {} } : loadLayout(root);
    const build = (atLevel: CanvasLevel, parent?: string): CanvasModel =>
        buildCanvasModel({
            groups: doc.groups,
            nodes: doc.nodes,
            edges: doc.edges,
            symbols: doc.symbols,
            layout: layout.positions,
            level: atLevel,
            parentGroupId: parent,
            bands: doc.bands,
        });

    const model = build(level, parentGroupId) as DumpedModel;
    if (doc.summary) {
        model.summary = doc.summary;
    }
    const architectureInput = loadArchitectures(root);
    if (architectureInput.error) model.architecturesError = architectureInput.error.detail;
    else if (architectureInput.doc !== undefined) {
        const architectureReport = validateArchitectures(architectureInput.doc);
        if (architectureReport.doc) {
            model.architectures = architectureReport.doc.scopes;
            model.architectureObjects = architectureReport.doc.objects;
            model.architectureMemberships = architectureReport.doc.memberships;
            model.architectureRelations = architectureReport.doc.relations;
        }
        const architectureProblems = architectureReport.issues.filter(item => item.severity === 'error');
        if (architectureProblems.length > 0) model.architecturesError = architectureProblems.map(item => item.detail).join('；');
    }

    // A local inspection does not need the full project's scene/view projections.
    if (options.compact) return { ok: true, model };
    const sceneModel = level === 0 && !parentGroupId ? model : sceneModelOf(build);
    model.liftIndex = buildLiftIndex(sceneModel);
    const loadedV2 = loadScenes2(root);
    if (isScenesV2(loadedV2.doc)) {
        const validated = validateScenes2(sceneModel, loadedV2.doc);
        model.scenes = {
            schema: 'cfiwv-scenes/2',
            scenes: validated.scenes,
            issues: validated.issues,
            error: loadedV2.error ? loadedV2.error.detail : undefined,
        };
    } else {
        const loadedScenes = loadScenes(root);
        const validated = validateScenes(sceneModel, loadedScenes.doc);
        model.scenes = {
            schema: 'cfiwv-scenes/1',
            scenes: validated.scenes,
            issues: validated.issues,
            error: loadedScenes.error ? loadedScenes.error.detail : undefined,
        };
    }

    const sceneList = model.scenes?.scenes ?? [];
    const loadedViews = loadViews(root);
    if (loadedViews.error) {
        model.viewsError = loadedViews.error.detail;
    } else if (isViewsSchema(loadedViews.doc)) {
        const models: Partial<Record<0 | 1 | 2, CanvasModel>> = { 0: sceneModel, 1: build(1), 2: build(2) };
        const wanted = new Set(
            ((loadedViews.doc as { views?: Array<{ level?: number }> }).views ?? []).map((item) => item && item.level),
        );
        const levelModels: Partial<Record<0 | 1 | 2, CanvasModel>> = { 0: models[0] };
        for (const lv of [1, 2] as const) {
            if (wanted.has(lv)) {
                levelModels[lv] = models[lv];
            }
        }
        const report = validateViews(levelModels, loadedViews.doc, { scopes: model.architectures?.map(item => item.id) });
        model.views = report.views;
        model.viewsIssues = [
            ...report.issues,
            ...checkSceneViews(sceneList as Parameters<typeof checkSceneViews>[0], report.views),
        ];
    }

    // One flat spec per authored view, so a reader can eyeball layout quality without the
    // webview's renderView round trip.
    model.viewSpecs = [];
    for (const view of model.views ?? []) {
        const at = build(view.level as CanvasLevel);
        const spec = projectView(at, view as ViewDef, undefined);
        model.viewSpecs.push({
            viewId: view.id,
            level: view.level,
            kind: spec.kind,
            title: view.title,
            text: renderMermaid(spec),
            spec,
            issues: spec.issues,
        });
    }

    model.projections = [];
    for (const scene of sceneList) {
        const steps = (scene as { steps?: unknown }).steps;
        if (!Array.isArray(steps)) {
            continue;
        }
        steps.forEach((rawStep, stepIndex) => {
            const step = rawStep as { view?: string; level?: CanvasLevel; title?: string };
            if (!step || !step.view) {
                return;
            }
            const authored = (model.views ?? []).find((view) => view.id === step.view);
            const at = build((step.level ?? 0) as CanvasLevel);
            const spec = authored
                ? projectView(at, authored as ViewDef, undefined)
                : projectStep(at, step as Parameters<typeof projectStep>[1], step.view as Parameters<typeof projectStep>[2]);
            model.projections?.push({
                sceneId: scene.id,
                stepIndex,
                kind: spec.kind,
                viewId: authored ? authored.id : undefined,
                title: authored ? authored.title : `${scene.title} · ${step.title}`,
                text: renderMermaid(spec),
                spec,
                issues: spec.issues,
            });
        });
    }

    return { ok: true, model };
}
