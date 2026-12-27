#!/usr/bin/env node
if (Number(process.versions.node.split('.')[0]) < 18) {
    console.error('canvas-model-dump: needs Node >= 18 (running ' + process.versions.node + '); e.g. nvm use 20');
    process.exit(2);
}
// scripts/canvas-model-dump.cjs
// Build the exact CanvasModel the panel would post for a workspace and write it as JSON.
// Used by canvas-shot.mjs to render real maps headlessly.
//
//   node scripts/canvas-model-dump.cjs --root <workspace> [--level 0|1|2] [--out model.json]
const fs = require('fs');
const path = require('path');
const REPO = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const option = (name) => {
    const index = argv.indexOf(name);
    if (index < 0) return undefined;
    const value = argv[index + 1];
    return value && !value.startsWith('--') ? value : undefined;
};
const root = path.resolve(option('--root') || REPO);
const level = Number(option('--level') || 0);
const out = option('--out') || path.join(require('os').tmpdir(), `cfiwv-model-l${level}.json`);
if (!fs.existsSync(root)) {
    console.error(`canvas-model-dump: --root ${root} 不存在`);
    process.exit(2);
}
const esbuild = require(path.join(REPO, 'node_modules/esbuild'));
require.extensions['.ts'] = (m, f) => {
    const { code } = esbuild.transformSync(fs.readFileSync(f, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: f });
    m._compile(code, f);
};
const { loadMapDoc } = require(path.join(REPO, 'src/core/groups.ts'));
const { loadLayout } = require(path.join(REPO, 'src/core/layout.ts'));
const { buildCanvasModel } = require(path.join(REPO, 'src/core/canvasModel.ts'));
const { buildLiftIndex } = require(path.join(REPO, 'src/core/lift.ts'));
const { isArchLayoutKey } = require(path.join(REPO, 'src/core/archKeys.ts'));
const { loadView, foldedModulesFor } = require(path.join(REPO, 'src/core/view.ts'));
const { loadScenes, validateScenes } = require(path.join(REPO, 'src/core/scenes.ts'));
const { isScenesV2, loadScenes2, validateScenes2 } = require(path.join(REPO, 'src/core/scenes2.ts'));
const { projectStep, projectView, renderMermaid } = require(path.join(REPO, 'src/core/viewProject.ts'));
const { checkSceneViews, isViewsSchema, loadViews, validateViews } = require(path.join(REPO, 'src/core/views.ts'));

// Include mode: dump the merged map (main file + maps/*.yaml fragments), the same
// document the panel builds its model from.
const loadedMap = loadMapDoc(root);
const doc = loadedMap.doc;
if (doc.parseError) {
    console.error(`canvas-model-dump: .cfiwv/groups.yaml 解析失败: ${doc.parseError}`);
    process.exit(1);
}
if (loadedMap.errors.length > 0) {
    const first = loadedMap.errors[0];
    console.error(`canvas-model-dump: include 组合有 ${loadedMap.errors.length} 个 error（如 ${first.code}: ${first.detail}）；先修 maps/*.yaml`);
    process.exit(1);
}
const layout = loadLayout(root);
const build = (atLevel, parentGroupId) => buildCanvasModel({
    groups: doc.groups,
    nodes: doc.nodes,
    edges: doc.edges,
    symbols: doc.symbols,
    layout: layout.positions,
    level: atLevel,
    parentGroupId,
    bands: doc.bands,
});
const model = build(level);
if (doc.summary) model.summary = doc.summary;
model.liftIndex = buildLiftIndex(build(0));
// The panel validates scenes against the L0 model and posts them with the canvas model;
// attach the same thing here so canvas-shot can open a scene.
{
    const sceneModel = build(0);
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
        const loaded = loadScenes(root);
        const validated = validateScenes(sceneModel, loaded.doc);
        model.scenes = {
            schema: 'cfiwv-scenes/1',
            scenes: validated.scenes,
            issues: validated.issues,
            error: loaded.error ? loaded.error.detail : undefined,
        };
    }
}
// Authored diagrams (`.cfiwv/views.yaml`) — the webview reads these as `model.views`.
const sceneList = (model.scenes && model.scenes.scenes) || [];
{
    const loadedViews = loadViews(root);
    if (loadedViews.error) {
        model.viewsError = loadedViews.error.detail;
    } else if (isViewsSchema(loadedViews.doc)) {
        const models = { 0: model, 1: build(1), 2: build(2) };
        const rawViews = (loadedViews.doc.views || []).map((item) => item && item.level);
        const wanted = new Set(rawViews);
        const levelModels = { 0: models[0] };
        for (const lv of [1, 2]) {
            if (wanted.has(lv)) levelModels[lv] = models[lv];
        }
        const report = validateViews(levelModels, loadedViews.doc);
        model.views = report.views;
        model.viewsIssues = [...report.issues, ...checkSceneViews(sceneList, report.views)];
    }
}
// One flat spec per authored view (used by SHOT_VIEW when eyeballing layout quality).
{
    model.viewSpecs = [];
    for (const view of model.views || []) {
        const at = build(view.level);
        const spec = projectView(at, view, undefined);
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
}
// Precomputed projections so a headless shot can answer the webview's renderView request.
{
    model.projections = [];
    for (const scene of sceneList) {
        if (!Array.isArray(scene.steps)) continue;
        scene.steps.forEach((step, stepIndex) => {
            if (!step || !step.view) return;
            const authored = (model.views || []).find((view) => view.id === step.view);
            const at = build(step.level);
            const spec = authored ? projectView(at, authored, undefined) : projectStep(at, step, step.view);
            model.projections.push({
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
}
fs.writeFileSync(out, JSON.stringify(model));
console.log(`model L${level}: nodes ${model.nodes.length}, edges ${model.edges.length} -> ${out}`);
