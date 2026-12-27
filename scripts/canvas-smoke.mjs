// scripts/canvas-smoke.mjs
// Boot the canvas webview bundle in a real headless browser. Build success only proves it
// compiles; a TDZ crash once blanked the panel while every build and test passed.
//
// Two passes:
//   1. explain: inject a model + explain result, assert the ExplainPanel renders;
//   2. scene:   inject a model with an authored scene, click 方案 → scene → assert the
//               playback overlay (框选 rectangle / caption) appears.
// Exit codes: 0 ok, 77 skipped (no browser; CI=1 fails), 1 failed.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, hostPath, startServer } from './lib/canvas-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const browser = findBrowser();
const skip = (reason) => {
    console.log(`canvas-smoke: SKIPPED (${reason})`);
    process.exit(process.env.CI ? 1 : 77);
};
if (!browser) {
    skip('no Chromium-family browser; set CHROME');
}

const l2Fixture = (() => {
    try {
        const parsed = JSON.parse(readFileSync(path.join(repo, 'test', 'fixtures', 'canvas-layout-baseline.json'), 'utf8'));
        return parsed.levels.find((entry) => entry.level === 2) || null;
    } catch {
        return null;
    }
})();
const l2Layout = {};
for (const [sym, point] of Object.entries((l2Fixture && l2Fixture.positions) || {})) {
    l2Layout[sym] = { x: point[0], y: point[1] };
}
const l2Model = l2Fixture
    ? {
        schema: 'cfiwv-canvas/1',
        level: 2,
        nodes: l2Fixture.nodes,
        edges: l2Fixture.edges,
        layout: l2Layout,
        allGroups: [],
        stats: { nodes: l2Fixture.nodes.length, edges: l2Fixture.edges.length, groups: 3, ungrouped: 0 },
        hiddenBands: [],
    }
    : null;
const l2FoldedModel = l2Model ? { ...l2Model, hiddenBands: ['layer:feature'] } : null;
const l2Bands = l2Model
    ? [...new Set(l2Model.nodes.map((node) => (node.band && node.band.id ? node.band.id : 'layer:' + node.layer)))]
    : [];

const work = mkdtempSync(path.join(tmpdir(), 'cfiwv-canvas-'));
writeFileSync(path.join(work, 'canvas.js'), readFileSync(path.join(repo, 'media', 'dist', 'canvas.js')));
writeFileSync(path.join(work, 'canvas.css'), readFileSync(path.join(repo, 'media', 'canvas', 'canvas.css')));

const A = 'function:src/a.ts:a';
const B = 'function:src/a.ts:b';
const fixtureBase = {
    schema: 'cfiwv-canvas/1',
    level: 0,
    nodes: [
        { sym: A, label: 'a', baseLabel: 'a', kind: 'function', level: 0, band: { id: 'g1', title: 'G1' }, ancestors: [{ level: 1, id: 'g1', title: 'G1' }], file: 'src/a.ts', line: 1, inEdges: 0, outEdges: 1 },
        { sym: B, label: 'b', baseLabel: 'b', kind: 'function', level: 0, band: { id: 'g1', title: 'G1' }, ancestors: [{ level: 1, id: 'g1', title: 'G1' }], file: 'src/a.ts', line: 2, inEdges: 1, outEdges: 0 },
    ],
    edges: [{ id: `edge:${A}->${B}`, from: A, to: B, kind: 'manual', label: '调用' }],
    layout: {},
    allGroups: [{ id: 'g1', title: 'G1', level: 1 }],
    stats: { nodes: 2, edges: 1, groups: 1, ungrouped: 0 },
};
const explain = {
    schema: 'cfiwv-explain/1',
    anchor: A,
    steps: [
        { id: `step:${A}`, sym: A, label: 'a', kind: 'function', index: 0, depth: 0, groupChain: [{ id: 'g1', title: 'G1' }], note: 'demo' },
        { id: `step:${B}`, sym: B, label: 'b', kind: 'function', index: 1, depth: 1, parent: `step:${A}`, groupChain: [{ id: 'g1', title: 'G1' }], edge: { from: A, to: B, kind: 'manual' } },
    ],
    levels: { L0: [], L1: [{ groupId: 'g1', title: 'G1', count: 2, evidenceStepIds: [`step:${A}`, `step:${B}`], fromStep: `step:${A}`, toStep: `step:${B}` }], L2: [] },
    unknowns: [],
    meta: { source: { level: 0, nodeCount: 2, edgeCount: 1 }, direction: 'callees', truncated: false },
};

const scene = {
    id: 'demo',
    title: 'Demo scene',
    subtitle: 'a -> b',
    beats: [
        { title: 'beat one', syms: [A] },
        { title: 'beat two', syms: [A, B], flow: [[A, B]] },
    ],
};
const fixture = { ...fixtureBase, scenes: { scenes: [scene], issues: [] }, liftIndex: { [A]: { 1: 'g1' }, [B]: { 1: 'g1' } } };

// v2 author contract: a scene is frames (one level each), a frame is steps.
const v2Scene = {
    id: 'demo2',
    title: 'V2 demo',
    subtitle: 'frames and steps',
    intervalMs: 2000,
    frames: [
        { id: 'f0', title: 'L0 frame', level: 0, from: 0, count: 2 },
        { id: 'f1', title: 'L1 frame', level: 1, from: 2, count: 1 },
    ],
    steps: [
        { index: 0, sceneId: 'demo2', frameId: 'f0', frameTitle: 'L0 frame', level: 0, kind: 'internal',
          title: 'single node work', note: 'one node means internal work', syms: [A], flow: [],
          internal: { label: 'does the work' }, intervalMs: 2000 },
        { index: 1, sceneId: 'demo2', frameId: 'f0', frameTitle: 'L0 frame', level: 0, kind: 'flow',
          title: 'two nodes talk', note: 'two nodes mean interaction', syms: [A, B], flow: [[A, B]], intervalMs: 2000 },
        { index: 2, sceneId: 'demo2', frameId: 'f1', frameTitle: 'L1 frame', level: 1, kind: 'internal',
          title: 'group internals', note: 'lifted to L1', syms: ['group:g1'], flow: [],
          internal: { label: 'inside the group' }, intervalMs: 2000 },
    ],
};
const fixtureV2 = { ...fixtureBase, scenes: { schema: 'cfiwv-scenes/2', scenes: [v2Scene], issues: [] }, liftIndex: { [A]: { 1: 'g1' }, [B]: { 1: 'g1' } } };
const l1 = {
    schema: 'cfiwv-canvas/1',
    level: 1,
    nodes: [
        { sym: 'group:g1', label: 'G1', baseLabel: 'G1', kind: 'group', level: 1, memberCount: 2 },
        { sym: 'group:g2', label: 'G2', baseLabel: 'G2', kind: 'group', level: 1, memberCount: 1 },
    ],
    edges: [{ id: 'agg:group:g1->group:g2', from: 'group:g1', to: 'group:g2', kind: 'manual', label: '1 条' }],
    layout: {},
    allGroups: [{ id: 'g1', title: 'G1', level: 1 }],
    stats: { nodes: 1, edges: 0, groups: 1, ungrouped: 0 },
    scenes: { scenes: [scene], issues: [] },
    liftIndex: { [A]: { 1: 'g1' }, [B]: { 1: 'g1' } },
};

const harness = (mode) => `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="canvas.css"></head><body>
<div id="err"></div><div id="root"></div>
<script>
window.addEventListener('error', function (e) {
  if (String(e.message).indexOf('ResizeObserver loop') === 0) return;
  document.getElementById('err').textContent += 'ERR: ' + e.message + '\\n';
});
window.addEventListener('unhandledrejection', function (e) { document.getElementById('err').textContent += 'REJ: ' + String(e.reason) + '\\n'; });
window.acquireVsCodeApi = function () { return { postMessage: function (msg) {
  if (msg && msg.type === 'setVisibleBands') {
    (window.__L2MSGS = window.__L2MSGS || []).push(msg);
    return;
  }
  // The host computes step projections; reply the way the real panel does.
  if (msg && msg.type === 'renderView') {
    window.__renderViews = (window.__renderViews || 0) + 1;
    setTimeout(function () {
      window.postMessage({ type: 'viewText', sceneId: msg.sceneId, stepIndex: msg.stepIndex, kind: msg.kind,
        title: 'fixture step', text: 'flowchart LR n0 A --> n1 B',
        spec: { schema: 'cfiwv-view-spec/1', kind: msg.kind || 'swimlane', title: 'fixture step',
          lanes: [{ id: 'lane:unassigned', title: '未归属' }],
          nodes: [{ id: 'A', sym: 'A', label: 'Alpha', kind: 'function', level: 0, lane: 'lane:unassigned' },
                  { id: 'B', sym: 'B', label: 'Beta', kind: 'function', level: 0, lane: 'lane:unassigned' }],
          edges: [{ from: 'A', to: 'B', label: 'go' }], issues: [] }, issues: [] }, '*');
    }, 40);
  }
}, getState: function () {}, setState: function () {} }; };
</script>
<script src="canvas.js"></script>
<script>
function clickTab(text) {
  var tab = Array.prototype.find.call(document.querySelectorAll('.cf-right-tabs .cf-tab'), function (b) { return b.textContent.trim() === text; });
  if (tab) tab.click();
}
setTimeout(function () {
  var MODEL = ${JSON.stringify(mode === 'v2' ? fixtureV2 : mode === 'l2' ? l2Model : fixture)};
  window.__L2MODEL = ${JSON.stringify(l2Model)};\n  window.__L2FOLD = ${JSON.stringify(l2FoldedModel)};\n  window.__L2EXPANDED = ${JSON.stringify(l2Model)};
  window.__L2BANDS = ${JSON.stringify(l2Bands)};
  // 'conn' never sends a model (the host-connection card must appear);
  // 'latemodel' sends it late (the card must be disarmed by the first model).
  if ('${mode}' !== 'conn') {
    if ('${mode}' === 'latemodel') {
      setTimeout(function () { window.postMessage({ type: 'canvas', model: MODEL }, '*'); }, 2500);
    } else {
      window.postMessage({ type: 'canvas', model: MODEL }, '*');
    }
  }
  window.postMessage({ type: 'explainResult', result: ${JSON.stringify(explain)} }, '*');
  setTimeout(function () {
    if ('${mode}' === 'v2') {
      clickTab('方案');
      setTimeout(function () {
        var item = document.querySelector('.cf-scene-item');
        if (item) item.click();
        // One beat of the player: frame grouping, kinds, interval, caption, then keys.
        setTimeout(function () {
          var html = document.body.innerHTML;
          var btn = document.querySelector('.cf-scene-caption .cf-btn');
          var before = btn ? btn.textContent.trim() : '';
          var frames = document.querySelectorAll('.cf-scene-frame-head').length;
          var kinds = (html.indexOf('cf-scene-kind-internal') >= 0 ? 'i' : '-')
              + (html.indexOf('cf-scene-kind-flow') >= 0 ? 'f' : '-');
          var interval = document.querySelector('.cf-scene-speed-input') ? 1 : 0;
          var level = document.querySelector('.cf-scene-level') ? 1 : 0;
          window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
          setTimeout(function () {
            var btn2 = document.querySelector('.cf-scene-caption .cf-btn');
            var after = btn2 ? btn2.textContent.trim() : '';
            var toggled = before && after && before !== after ? 1 : 0;
            var single = !!Array.prototype.find.call(
              document.querySelectorAll('.cf-scene-player-controls .cf-btn'),
              function (b) { return b.textContent.trim() === '单步'; },
            );
            // Open the picture through the one 「打开图」 button; the stub host answers with
            // viewText 40ms later and the dock's kind tabs can switch the dressing. UX4: the
            // picture is an in-flow bottom dock, never a floating window.
            var project = Array.prototype.find.call(
              document.querySelectorAll('.cf-scene-project .cf-btn'),
              function (b) { return b.textContent.trim() === '打开图'; },
            );
            var view = 0;
            var svgView = 0;
            var dockOpen = 0;
            var noFloat = 0;
            var dockHeight = 0;
            var dockBelow = 0;
            var kindTabs = 0;
            var dockClosedWhileScene = 0;
            // Arrow keys are the transport's other half: an undefined identifier in that handler
            // (clampIndex once was) throws inside the listener, so pressing them must both move
            // the step and leave the page's error box empty.
            var arrowed = 0;
            var progress0 = (document.querySelector('.cf-scene-progress') || {}).textContent || '';
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
            setTimeout(function () {
              var progress1 = (document.querySelector('.cf-scene-progress') || {}).textContent || '';
              arrowed = progress0 && progress1 && progress0 !== progress1 ? 1 : 0;
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
            }, 80);
            // One click from a frame to an authored diagram (stage 1 of the view plan).
            var frameBtn = Array.prototype.find.call(
              document.querySelectorAll('.cf-scene-project .cf-btn'),
              function (b) { return b.textContent.trim() === '本帧生成图'; },
            );
            var frame = frameBtn ? 1 : 0;
            if (project) project.click();
            setTimeout(function () {
              var dock = document.querySelector('.cf-bottom-dock');
              var canvas = document.querySelector('.cf-canvas');
              var drawn = dock && dock.querySelector('.cf-view-svg');
              // The scene dock now builds the WHOLE scene at this layer locally: the two
              // L0 steps union to A + B, so the stub host is never asked for a step picture.
              var drawnNodes = drawn ? drawn.querySelectorAll('.cf-view-node').length : 0;
              view = drawnNodes >= 2 ? 1 : 0;
              svgView = view;
              dockOpen = dock ? 1 : 0;
              noFloat = document.querySelectorAll('.cf-view-window').length === 0 ? 1 : 0;
              if (dock && canvas) {
                var d = dock.getBoundingClientRect();
                var c = canvas.getBoundingClientRect();
                dockHeight = Math.round(d.height);
                dockBelow = Math.abs(Math.round(d.top - c.bottom)) <= 1 ? 1 : 0;
              }
              kindTabs = dock ? dock.querySelectorAll('.cf-dock-kind').length : 0;
              // Esc closes the dock first; a second Esc leaves the scene.
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
              setTimeout(function () {
                dockClosedWhileScene = !document.querySelector('.cf-bottom-dock') && document.querySelector('.cf-scene-caption')
                  ? 1 : 0;
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
              }, 120);
              setTimeout(function () {
                var closed = !document.querySelector('.cf-scene-caption') ? 1 : 0;
                var marker = document.createElement('div');
                marker.id = 'kbd';
                marker.textContent = 'kbd:frames' + frames + ':kinds' + kinds + ':interval' + interval
                    + ':view' + view + ':svg' + svgView + ':frame' + frame
                    + ':level' + level + ':toggled' + toggled + ':single' + (single ? 1 : 0) + ':closed' + closed
                    + ':dock' + dockOpen + ':nofloat' + noFloat + ':dockh' + dockHeight
                    + ':dockbelow' + dockBelow + ':kindtabs' + kindTabs
                    + ':dockclosed' + dockClosedWhileScene
                    + ':arrowed' + arrowed
                    + ':drawn' + drawnNodes + ':rv' + (window.__renderViews || 0);
                document.body.appendChild(marker);
              }, 250);
            }, 120);
          }, 200);
        }, 300);
      }, 200);
    }
    if ('${mode}' === 'l2') {
      var measure = function () {
        return {
          nodes: document.querySelectorAll('.react-flow__node-cfNode').length,
          panels: document.querySelectorAll('.react-flow__node-cfBandArea').length,
          // C2: a folded partition keeps its (title-bar) panel, marked data-folded="true".
          foldedPanels: document.querySelectorAll('.cf-band-area[data-folded="true"]').length,
          edges: document.querySelectorAll('.react-flow__edge').length,
          hasFeatureStub: !!document.querySelector('[data-sym="band:layer:feature"]'),
        };
      };
      setTimeout(function () {
        var first = measure();
        var beforeText = (document.querySelector('[data-action="l2-view"]') || {}).textContent || '';
        // A folded model exactly as the (now fixed) host posts it: hiddenBands carry the
        // layer:* partition ids.
        window.postMessage({ type: 'canvas', model: window.__L2FOLD }, '*');
        setTimeout(function () {
          var folded = measure();
          // Reopen: re-post the same folded model; it must stay folded (this bounced before).
          window.postMessage({ type: 'canvas', model: window.__L2FOLD }, '*');
          setTimeout(function () {
            var reopened = measure();
            var feature = Array.prototype.slice.call(document.querySelectorAll('.cf-band-item'))
              .filter(function (el) { return el.textContent.indexOf('功能层') >= 0; })[0];
            if (feature) feature.querySelector('input').click();
            setTimeout(function () {
              if (feature) feature.querySelector('input').click();
              setTimeout(function () {
              var sends = (window.__L2MSGS || []).filter(function (msg) { return msg.type === 'setVisibleBands'; });
              var sent = sends.length > 0 ? sends[sends.length - 1].visible : null;
              window.postMessage({ type: 'canvas', model: window.__L2EXPANDED }, '*');
              setTimeout(function () {
                var expanded = measure();
                var btn = document.querySelector('[data-action="l2-view"]');
                if (btn) btn.click();
                setTimeout(function () {
                  var full = measure();
                  var midText = (document.querySelector('[data-action="l2-view"]') || {}).textContent || '';
                  if (btn) btn.click();
                  setTimeout(function () {
                    var back = measure();
                    var marker = document.createElement('div');
                    marker.id = 'l2check';
                    marker.textContent = JSON.stringify({
                      first: first, folded: folded, reopened: reopened, expanded: expanded,
                      full: full, back: back, beforeText: beforeText, midText: midText, sent: sent,
                    });
                    document.body.appendChild(marker);
                  }, 900);
                }, 900);
              }, 900);
              }, 900);
            }, 900);
          }, 900);
        }, 900);
      }, 900);
    }
    if ('${mode}' === 'scene' || '${mode}' === 'level') {
      clickTab('方案');
      setTimeout(function () {
        var item = document.querySelector('.cf-scene-item');
        if (item) item.click();
        if ('${mode}' === 'level') {
          setTimeout(function () {
            window.postMessage({ type: 'canvas', model: ${JSON.stringify(l1)} }, '*');
          }, 350);
        }
      }, 200);
    }
  }, 200);
}, 200);
</script></body></html>`;

const server = await startServer(work);
const port = server.port;

async function runOnce(mode) {
    // A private profile per run: a shared profile makes Edge hand the URL to an already
    // running instance and exit with an empty dump (flaky in CI).
    const profile = mkdtempSync(path.join(tmpdir(), 'cfiwv-smoke-'));
    writeFileSync(path.join(work, 'harness.html'), harness(mode));
    const args = ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
        `--user-data-dir=${hostPath(profile, browser)}`, '--window-size=1600,1000',
        `--virtual-time-budget=${mode === 'conn' || mode === 'latemodel' ? 8000 : mode === 'l2' ? 20000 : 5000}`, '--dump-dom', `http://127.0.0.1:${port}/harness.html?${mode}`];
    const child = spawn(browser, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (chunk) => {
        out += chunk.toString();
    });
    const code = await new Promise((resolve) => {
        child.on('error', (error) => {
            server.close();
            console.log(`canvas-smoke: SKIPPED (cannot launch browser: ${error.message})`);
            process.exit(process.env.CI ? 1 : 77);
        });
        child.on('close', resolve);
    });
    try {
        rmSync(profile, { recursive: true, force: true });
    } catch {
        // Windows keeps the profile dir locked for a moment; the temp dir can stay.
    }
    const errorText = (out.match(/<div id="err"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '';
    return { code, out, errorText: errorText.trim() };
}

async function run(mode) {
    let result = await runOnce(mode);
    if (result.out.length === 0) {
        result = await runOnce(mode);
    }
    return result;
}

const explainRun = await run('explain');
const sceneRun = await run('scene');
const levelRun = await run('level');
const v2Run = await run('v2');
const l2Run = await run('l2');
const connRun = await run('conn');
const lateRun = await run('latemodel');
if (process.env.DEBUG_OUT) { try { writeFileSync(path.join(tmpdir(), 'v2out.html'), v2Run.out); } catch { /* debug only */ } }
server.close();

const checks = {
    app: explainRun.out.includes('class="cf-app"') && sceneRun.out.includes('class="cf-app"'),
    // A model arrived, so the host-connection card must not cover the board.
    noConnectCard: !explainRun.out.includes('cf-conn-lost') && !sceneRun.out.includes('cf-conn-lost'),
    // ...and the guard must fire only when nothing arrived, then disarm on the first model.
    connCard: connRun.out.includes('cf-conn-lost') && connRun.out.includes('画布未连接'),
    connCardDisarmed: !lateRun.out.includes('cf-conn-lost'),
    flow: explainRun.out.includes('react-flow'),
    nodes: explainRun.out.includes(A),
    explain: explainRun.out.includes('cf-explain'),
    scenePlayback: sceneRun.out.includes('cf-scene-caption'),
    // Labels are one overlay layer now: the text must render, and no built-in RF label box
    // may come back (that would mean two label mechanisms again).
    // UX2: every level draws band panels (L0 block / L1 module) and the floating band label
    // is gone; the 内容 panel has a collapse header.
    bandPanels:
        explainRun.out.includes('cf-band-area') &&
        levelRun.out.includes('cf-band-area') &&
        !explainRun.out.includes('cf-cluster-label') &&
        !levelRun.out.includes('cf-cluster-label'),
    contentPanelCollapse: explainRun.out.includes('cf-bands-toggle'),
    edgeLabels:
        (explainRun.out.match(/class="cf-edge-label"/g) || []).length === 1 &&
        explainRun.out.includes('调用') &&
        !explainRun.out.includes('react-flow__edge-text'),
    labelLayerOnly:
        !sceneRun.out.includes('react-flow__edge-textbg') &&
        !levelRun.out.includes('react-flow__edge-textbg'),
    noNan: !explainRun.out.includes('NaN') && !sceneRun.out.includes('NaN'),
    // v2 author contract: frames group steps, kind badges, per-step interval in the transport,
    // and the caption names the level the step lives on.
    v2Frames: /kbd:frames([2-9]|[1-9]\d):/.test(v2Run.out),
    v2Kind: /kbd:frames\d+:kindsif:/.test(v2Run.out),
    v2Interval: /:interval1:/.test(v2Run.out),
    // Transport keys and the single-step switch are part of the player: space must start
    // playback (pause glyph), Esc must close the scene, and the switch must be on screen.
    v2Keyboard: v2Run.out.indexOf('toggled1:single1:closed1') >= 0,
    v2Caption: /:level1:/.test(v2Run.out) && !v2Run.out.includes('cf-crash'),
    v2Projection: /:view1:/.test(v2Run.out),
    // The overview is built in the webview: opening it must not ask the host for a step
    // picture, and it must carry both nodes of the multi-step union.
    v2OverviewLocal: /drawn2:rv0/.test(v2Run.out),
    // The drawer draws the spec as SVG (not just Mermaid text) and the picture is clickable.
    v2ViewSvg: /:svg1:/.test(v2Run.out),
    v2FrameButton: /:frame1:/.test(v2Run.out),
    // UX4: 「打开图」 mounts a bottom dock (not the old floating window); it sits flush under
    // the board it shortened, offers the kind tabs, and Esc closes it before the scene.
    v2Dock: v2Run.out.includes(':dock1:nofloat1:'),
    v2DockHeight: (() => {
        const match = v2Run.out.match(/:dockh(\d+):/);
        // 200px floor .. 60vh of the 1000px harness window.
        return Boolean(match) && Number(match[1]) >= 200 && Number(match[1]) <= 600;
    })(),
    v2DockBelow: v2Run.out.includes(':dockbelow1:'),
    v2DockKindTabs: v2Run.out.includes(':kindtabs3:'),
    // The marker's last field has no trailing ':'; the check still fails if the dock stayed.
    v2DockEsc: v2Run.out.includes(':dockclosed1'),
    // Arrow transport: the step must actually move (and the run must stay error-free, which the
    // top-level `errors` gate already enforces).
    v2Arrow: v2Run.out.includes(':arrowed1'),
    // No run may render the retired floating window again. The dump also serialises the
    // harness's own inline <script>, so look at the DOM only (a rendered window would carry
    // class="cf-view-window"; a selector inside a script must not count).
    noFloatingWindow: ![explainRun, sceneRun, levelRun, v2Run, l2Run].some((run) =>
        run.out.replace(/<script[\s\S]*?<\/script>/g, '').includes('cf-view-window'),
    ),
    // P1-C MF1: L2 partitions fold through the host allow-list, survive a reopen, expand
    // back, and the top-bar button switches the compact/<->full wiring view.
    ...(() => {
        const match = l2Run.out.match(/<div id="l2check">([\s\S]*?)<\/div>/);
        if (!match) {
            return { l2Fold: false };
        }
        const text = match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
        let l2 = null;
        try {
            l2 = JSON.parse(text);
        } catch {
            return { l2Fold: false };
        }
        const shape = (state) =>
            JSON.stringify({ nodes: state.nodes, panels: state.panels, foldedPanels: state.foldedPanels, stub: state.hasFeatureStub });
        return {
            l2Default:
                l2.first.nodes === 5 &&
                l2.first.panels === 3 &&
                l2.first.foldedPanels === 0 &&
                l2.beforeText.indexOf('展开全部边') >= 0,
            // Folded: the feature cards are gone (3 nodes = 2 remaining panels' cards + the stub)
            // while the folded partition keeps its own title panel for the double click (C2).
            l2Fold: l2.folded.nodes === 3 && l2.folded.panels === 3 && l2.folded.foldedPanels === 1 && l2.folded.hasFeatureStub,
            // Re-posting the same folded model must not bounce the fold (the MF1 regression).
            l2Reopen: shape(l2.reopened) === shape(l2.folded),
            // The webview must send the host a fold allow-list that excludes the folded layer.
            l2Message: JSON.stringify(l2.sent) === JSON.stringify(['layer:host', 'layer:support']),
            l2ExpandBack: shape(l2.expanded) === shape(l2.first),
            // The top-bar button switches the compact/full wiring view (the label is the state
            // React sets synchronously; edge DOM counts are not reliable in virtual-time dumps).
            l2Topbar:
                l2.midText.indexOf('收起为分区') >= 0 &&
                l2.back.nodes === 5 &&
                l2.back.panels === 3 &&
                l2.back.foldedPanels === 0,
        };
    })(),
    levelLift:
        levelRun.out.includes('L1 构件') &&
        levelRun.out.includes('cf-scene-caption') &&
        levelRun.out.includes('group:g1') &&
        !levelRun.out.includes('未映射') &&
        !levelRun.out.includes('cf-crash'),
};
const errors = [explainRun, sceneRun, levelRun, v2Run, l2Run].map((r) => r.errorText).filter(Boolean);
const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
if (explainRun.code !== 0 || sceneRun.code !== 0 || levelRun.code !== 0 || v2Run.code !== 0 || l2Run.code !== 0 || errors.length > 0 || failed.length > 0) {
    console.error(`canvas-smoke: FAILED (explain ${explainRun.code}, scene ${sceneRun.code}, level ${levelRun.code}, v2 ${v2Run.code}, l2 ${l2Run.code})`);
    for (const error of errors) console.error(error);
    if (failed.length > 0) console.error(`missing: ${failed.join(', ')}`);
    if (process.env.DEBUG_OUT) {
        for (const [name, value] of Object.entries({ explainRun, sceneRun, levelRun, v2Run })) {
            console.error(`--- ${name} (${value.out.length} bytes, code ${value.code}) ---`);
            console.error(value.out.slice(0, 400));
        }
    }
    if (process.env.DEBUG_OUT) {
        for (const [name, value] of Object.entries({ explainRun, sceneRun, levelRun, v2Run })) {
            console.error(`--- ${name} (${value.out.length} bytes, code ${value.code}) ---`);
            console.error(value.out.slice(0, 400));
        }
    }
    process.exit(1);
}
console.log('canvas-smoke: ok (mounts, explain opens, v1 scene plays, v2 frames/steps render, interval transport, keyboard transport, L1 switch shows hint, labels overlay-only, picture docks left without covering the canvas)');
