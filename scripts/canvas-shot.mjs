if (Number(process.versions.node.split('.')[0]) < 18) {
    console.error('canvas-shot: needs Node >= 18 (running ' + process.versions.node + '); e.g. nvm use 20');
    process.exit(2);
}
// scripts/canvas-shot.mjs
// Render one real CanvasModel in headless Edge and save a screenshot.
// Usage (Windows node on WSL):
//   node scripts/canvas-shot.mjs <model.json> <out.png> [width] [height] [zoom]
//   SHOT_VIEW=<view id>   open one authored diagram from views.yaml and shoot it
//   SHOT_SCENE=<scene id>  open the 方案 tab and start that scene before shooting
//   SHOT_STEP=<1-based>   jump to that step of the running scene
//   SHOT_SELECT=<sym>     click that node first (shoot its inspector / member table)
// `zoom` is optional: when given, the shot zooms in/out with Ctrl+wheel until the
// React Flow viewport is close to that factor (useful to see edge labels).
// The model JSON is what the panel receives as `{type:'canvas', model}`.
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispose, findBrowser, freePort, spawn, startServer } from './lib/canvas-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [modelArg, outArg, widthArg, heightArg, zoomArg] = process.argv.slice(2);
if (!modelArg || !outArg) {
    console.error('usage: canvas-shot.mjs <model.json> <out.png> [width] [height]');
    process.exit(2);
}
const width = Number(widthArg || 1600);
const height = Number(heightArg || 1000);
const targetZoom = zoomArg ? Number(zoomArg) : 0;
const browserPath = findBrowser();
if (!browserPath) {
    console.error('canvas-shot: no Chromium-family browser; set CHROME');
    process.exit(77);
}
const model = JSON.parse(readFileSync(modelArg, 'utf8'));

const work = mkdtempSync(path.join(os.tmpdir(), 'cfiwv-shot-'));
copyFileSync(path.join(repo, 'media', 'dist', 'canvas.js'), path.join(work, 'canvas.js'));
copyFileSync(path.join(repo, 'media', 'canvas', 'canvas.css'), path.join(work, 'canvas.css'));
writeFileSync(
    path.join(work, 'harness.html'),
    `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="canvas.css"></head>
<body style="margin:0;background:#0f141c"><div id="root"></div>
<script>
var MODEL = ${JSON.stringify(model)};
window.acquireVsCodeApi = function () {
  return {
    postMessage: function (msg) {
      if (!msg || msg.type !== 'renderView') return;
      var views = MODEL.projections || [];
      var hit = null;
      for (var i = 0; i < views.length; i += 1) {
        var sameSpot = views[i].sceneId === msg.sceneId && views[i].stepIndex === msg.stepIndex;
        if (!sameSpot) continue;
        if (msg.viewId && views[i].viewId === msg.viewId) { hit = views[i]; break; }
        if (!msg.viewId && (!msg.kind || views[i].kind === msg.kind)) { hit = views[i]; break; }
      }
      if (!hit) return;
      setTimeout(function () {
        window.postMessage({ type: 'viewText', sceneId: hit.sceneId, stepIndex: hit.stepIndex, kind: hit.kind, viewId: hit.viewId, title: hit.title, text: hit.text, spec: hit.spec, level: hit.spec && hit.spec.level, issues: hit.issues || [] }, '*');
      }, 30);
    },
    getState: function () { return {}; },
    setState: function () {}
  };
};
</script>
<script src="canvas.js"></script>
<script>
setTimeout(function () {
  window.postMessage({ type: 'canvas', model: ${JSON.stringify(model)} }, '*');
}, 150);
setTimeout(function () {
  var wanted = ${JSON.stringify(process.env.SHOT_VIEW || '')};
  if (!wanted) return;
  var specs = MODEL.viewSpecs || [];
  var hit = null;
  for (var i = 0; i < specs.length; i += 1) { if (specs[i].viewId === wanted) { hit = specs[i]; break; } }
  if (!hit) { console.log('canvas-shot: SHOT_VIEW found no spec for ' + wanted); return; }
  window.postMessage({ type: 'viewText', sceneId: hit.viewId, stepIndex: 0, kind: hit.kind,
    viewId: hit.viewId, title: hit.title, text: hit.text, spec: hit.spec, level: hit.level,
    issues: hit.issues || [] }, '*');
}, 1100);
</script></body></html>`,
);
const server = await startServer(work);
// CDP endpoint port (the page itself is served from server.url).
const port = await freePort();
const profile = mkdtempSync(path.join(os.tmpdir(), 'cfiwv-shot-edge-'));
const browser = spawn(browserPath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${port}`, `--window-size=${width},${height}`, `--user-data-dir=${profile}`,
    server.url,
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let target = null;
for (let attempt = 0; attempt < 80 && !target; attempt += 1) {
    try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        target = list.find((entry) => entry.type === 'page') || null;
    } catch {
        // not up yet
    }
    if (!target) await sleep(250);
}
if (!target) {
    const failed = findBrowser() ? 'devtools endpoint never came up' : 'no browser';
    await dispose({ browser, profile });
    server.close();
    console.error(`canvas-shot: FAILED (${failed})`);
    process.exit(1);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
});
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
    }
});
const send = (method, params = {}) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return response.result && response.result.result ? response.result.result.value : undefined;
};
await send('Runtime.enable');
await send('Page.enable');
for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await evaluate("!!document.querySelector('.react-flow__node')")) break;
    await sleep(150);
}
await sleep(1200);
// SHOT_SCENE=<scene id>: open the 方案 tab and start that scene before the screenshot, so
// playback states (dimming, captions, frame list) can be inspected from a still image.
const sceneId = process.env.SHOT_SCENE;
if (sceneId) {
    await evaluate(`(() => {
        const tab = Array.prototype.find.call(document.querySelectorAll('.cf-right-tabs .cf-tab'), (b) => b.textContent.trim() === '方案');
        if (tab) tab.click();
        return !!tab;
    })()`);
    await sleep(400);
    await evaluate(`(() => {
        const wanted = ${JSON.stringify(
            ((model.scenes && model.scenes.scenes) || []).filter((s) => s.id === sceneId)[0] || {}
        )};
        const label = wanted.title || ${JSON.stringify(sceneId)};
        const items = Array.prototype.slice.call(document.querySelectorAll('.cf-scene-item'));
        const target = items.find((el) => el.textContent.indexOf(label) >= 0) || items[0];
        if (target) target.click();
        return !!target;
    })()`);
    await sleep(1500);
    // SHOT_STEP=<1-based step>: jump to that step (the panel lists the active scene's steps).
    const stepWanted = Number(process.env.SHOT_STEP || 0);
    if (stepWanted > 0) {
        await evaluate(`(() => {
            const rows = Array.prototype.slice.call(document.querySelectorAll('.cf-scene-beat'));
            const target = rows[${stepWanted} - 1];
            if (target) target.click();
            return !!target;
        })()`);
        await sleep(1200);
    }
}
// SHOT_SELECT=<sym or label>: click that node so the right panel shows its properties
// (used to shoot the annotation form and the member table).
const selectWanted = process.env.SHOT_SELECT;
if (selectWanted) {
    const clicked = await evaluate(`(() => {
        const wanted = ${JSON.stringify(selectWanted)};
        const cards = Array.prototype.slice.call(document.querySelectorAll('.cf-card'));
        const target = cards.find((el) => el.getAttribute('data-sym') === wanted)
            || cards.find((el) => (el.textContent || '').indexOf(wanted) >= 0);
        if (target) target.click();
        return !!target;
    })()`);
    if (!clicked) console.log('canvas-shot: SHOT_SELECT found no node for ' + selectWanted);
    await sleep(700);
}
if (targetZoom > 0) {
    const zoomNow = () => evaluate("new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport') || document.body).transform).a");
    for (let i = 0; i < 24; i += 1) {
        const zoom = await zoomNow();
        if (Math.abs(zoom - targetZoom) <= targetZoom * 0.08) break;
        await send('Input.dispatchMouseEvent', {
            type: 'mouseWheel', x: Math.floor(width / 2), y: Math.floor(height / 2),
            deltaX: 0, deltaY: zoom < targetZoom ? -120 : 120, modifiers: 2, buttons: 0,
        });
        await sleep(120);
    }
    await sleep(300);
}
const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
if (!shot.result || !shot.result.data) {
    console.error('canvas-shot: FAILED (empty screenshot)');
    ws.close();
    await dispose({ browser, profile });
    server.close();
    process.exit(1);
}
writeFileSync(outArg, Buffer.from(shot.result.data, 'base64'));
const labels = await evaluate("document.querySelectorAll('.cf-edge-label').length");
console.log(`canvas-shot: wrote ${outArg} (${width}x${height}, ${labels} labels)`);
ws.close();
await dispose({ browser, profile });
server.close();
