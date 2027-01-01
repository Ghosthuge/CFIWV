// scripts/interaction-smoke.mjs
// Real-browser interaction checks over the Chrome DevTools Protocol: single click selects,
// double click opens/enters, pan does not swallow clicks, labels follow zoom and disappear
// below 0.5x. Run through `node test/run.js` (on WSL it is launched with the Windows node,
// because headless Edge lives on the Windows side).
//
// Exit codes: 0 ok, 77 skipped (no browser), 1 failed.

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispose, findBrowser, freePort, spawn, startServer } from './lib/canvas-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skip = (reason) => {
    console.log(`interaction-smoke: SKIPPED (${reason})`);
    process.exit(process.env.CI ? 1 : 77);
};
const browserPath = findBrowser();
if (!browserPath) {
    skip('no Chromium-family browser on this platform; set CHROME');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------------------ fixtures
const A = 'function:src/a.ts:a';
const B = 'function:src/a.ts:b';
const fixture = {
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
    stats: { nodes: 2, edges: 1, groups: 2, ungrouped: 0 },
};
const HARNESS = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="canvas.css"></head><body>
<div id="err"></div><div id="root"></div>
<script>
window.__msgs = [];
window.acquireVsCodeApi = function () {
  return { postMessage: function (m) { window.__msgs.push(m); }, getState: function () { return {}; }, setState: function () {} };
};
window.addEventListener('error', function (e) {
  if (String(e.message).indexOf('ResizeObserver loop') === 0) return;
  document.getElementById('err').textContent += 'ERR: ' + e.message + '\\n';
});
window.addEventListener('unhandledrejection', function (e) { document.getElementById('err').textContent += 'REJ: ' + String(e.reason) + '\\n'; });
</script>
<script src="canvas.js"></script></body></html>`;

// ------------------------------------------------------------------- browser
const work = mkdtempSync(path.join(os.tmpdir(), 'cfiwv-interaction-'));
mkdirSync(work, { recursive: true });
copyFileSync(path.join(repo, 'media', 'dist', 'canvas.js'), path.join(work, 'canvas.js'));
copyFileSync(path.join(repo, 'media', 'canvas', 'canvas.css'), path.join(work, 'canvas.css'));
writeFileSync(path.join(work, 'harness.html'), HARNESS);
const server = await startServer(work);
const port = await freePort();
const profile = mkdtempSync(path.join(os.tmpdir(), 'cfiwv-edge-'));
const browser = spawn(browserPath, [
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${port}`, '--window-size=1600,1000', `--user-data-dir=${profile}`,
    server.url,
], { stdio: 'ignore' });

let target = null;
for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        const list = await response.json();
        target = list.find((entry) => entry.type === 'page') || null;
    } catch {
        // CDP endpoint not up yet
    }
    if (!target) await sleep(250);
}
if (!target) {
    await dispose({ browser, profile });
    server.close();
    console.error('interaction-smoke: FAILED (devtools endpoint never came up)');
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
await send('Runtime.enable');
await send('Page.enable');

async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.result && response.result.exceptionDetails) {
        const detail = response.result.exceptionDetails;
        throw new Error(detail.exception?.description || detail.text || 'evaluate failed');
    }
    return response.result && response.result.result ? response.result.result.value : undefined;
}

async function waitFor(label, expression, timeout = 8000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        try {
            const value = await evaluate(expression);
            if (value) return value;
        } catch {
            // page still booting
        }
        await sleep(100);
    }
    throw new Error(`timeout waiting for ${label}`);
}

// Independent scenarios should not inherit a previous model's viewport,
// keyboard focus or pending scene transition. Check errors before every reset.
async function freshCanvas(name) {
    const errors = await evaluate("document.getElementById('err').textContent");
    check(name+'无运行时错误',!errors.trim(),errors.slice(0,200));
    await evaluate('window.__previousPage = true');
    await send('Page.reload');
    await waitFor('fresh canvas', "!window.__previousPage && !!document.querySelector('.cf-app') && window.__msgs?.some(m=>m.type==='ready')");
}

async function post(model) {
    await evaluate(`window.postMessage({ type: 'canvas', model: ${JSON.stringify(model)} }, '*')`);
    // Let React Flow finish the first layout pass: clicking during it makes the two clicks
    // of a double click land on different DOM nodes.
    await sleep(400);
}

async function rectOf(selector, index = 0) {
    const rect = await evaluate(`(function () {
        var el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
        if (!el) return null;
        var r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height,
                 inViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
    })()`);
    if (!rect) throw new Error(`missing element: ${selector}[${index}]`);
    if (!rect.inViewport) throw new Error(`element ${selector}[${index}] outside the 1600x1000 viewport`);
    return rect;
}

async function mouse(type, x, y, extra = {}) {
    await send('Input.dispatchMouseEvent', {
        type, x, y, button: 'left', clickCount: 1, ...extra,
        ...(type === 'mousePressed' ? { buttons: 1 } : type === 'mouseReleased' ? { buttons: 0 } : {}),
    });
}

async function clickAt(x, y, clickCount = 1) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount });
    await sleep(60);
}

async function doubleClickAt(x, y) {
    await clickAt(x, y, 1);
    await clickAt(x, y, 2);
    await sleep(120);
}

async function messages(type) {
    const all = (await evaluate('window.__msgs')) || [];
    return all.filter((message) => message && message.type === type);
}

async function wheel(x, y, deltaY) {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, buttons: 0 });
    await sleep(150);
}

const results = [];
const check = (name, condition, detail) => {
    results.push({ name, ok: Boolean(condition), detail });
    console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}${condition || !detail ? '' : ` (${detail})`}`);
};

async function step(name, run) {
    try {
        await run();
    } catch (error) {
        check(name, false, error.message);
    }
}

try {
    await waitFor('canvas app', "!!document.querySelector('.cf-app')");
    await post(fixture);
    await waitFor('L0 card', `!!document.querySelector('[data-sym="${A}"]')`);

    await step('L0 单击选中且不跳转', async () => {
        const card = await rectOf(`[data-sym="${A}"]`);
        await clickAt(card.x, card.y, 1);
        const selected = await evaluate(`!!document.querySelector('[data-sym="${A}"].cf-card-selected')`);
        const opened = (await messages('openLocation')).length;
        check('L0 单击选中且不跳转', selected && opened === 0, `selected=${selected} openLocation=${opened}`);
    });

    await step('L0 双击恰好打开一次位置', async () => {
        const card = await rectOf(`[data-sym="${A}"]`);
        await doubleClickAt(card.x, card.y);
        await waitFor('openLocation message', "(window.__msgs || []).some(function (m) { return m.type === 'openLocation'; })", 3000);
        const opened = await messages('openLocation');
        check('L0 双击恰好打开一次位置', opened.length === 1 && opened[0].sym === A, JSON.stringify(opened));
    });

    await post(l1);
    await waitFor('L1 group card', "!!document.querySelector('[data-sym=\"group:g1\"]')");
    await step('L1 单击组卡只选中不下钻', async () => {
        const card = await rectOf('[data-sym="group:g1"]');
        await clickAt(card.x, card.y, 1);
        await sleep(200);
        const selected = await evaluate(`!!document.querySelector('[data-sym="group:g1"].cf-card-selected')`);
        const enters = (await messages('enterGroup')).length;
        check('L1 单击组卡只选中不下钻', selected && enters === 0, `selected=${selected} enterGroup=${enters}`);
    });
    await step('L1 双击组卡下钻', async () => {
        const card = await rectOf('[data-sym="group:g1"]');
        await doubleClickAt(card.x, card.y);
        try {
            await waitFor('enterGroup message', "(window.__msgs || []).some(function (m) { return m.type === 'enterGroup'; })", 3000);
        } catch (error) {
            const info = await evaluate(`(function () {
                var els = document.querySelectorAll('[data-sym="group:g1"]');
                var el = els[0];
                var r = el ? el.getBoundingClientRect() : null;
                var hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
                return { count: els.length, cls: el ? el.className : null, tag: el ? el.tagName : null,
                         rect: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null,
                         hit: hit ? hit.className || hit.tagName : null,
                         cards: document.querySelectorAll('.cf-card').length,
                         msgs: (window.__msgs || []).map(function (m) { return m.type; }) };
            })()`);
            throw new Error(`no enterGroup; dom=${JSON.stringify(info)}`);
        }
        const enters = await messages('enterGroup');
        check('L1 双击组卡下钻', enters.length === 1 && enters[0].id === 'g1', JSON.stringify(enters));
    });

    // ---- C2: L2 partition title bars fold / unfold with a double click ------------------
    // Three authored architecture layers, one module each, so the panels are small and every
    // title strip stays inside the viewport.
    const l2 = {
        schema: 'cfiwv-canvas/1',
        level: 2,
        nodes: [
            { sym: 'group:mod-host', label: '宿主模块', baseLabel: '宿主模块', kind: 'group', level: 2, layer: 'host', memberCount: 2 },
            { sym: 'group:mod-feature', label: '功能模块', baseLabel: '功能模块', kind: 'group', level: 2, layer: 'feature', memberCount: 3 },
            { sym: 'group:mod-support', label: '支撑模块', baseLabel: '支撑模块', kind: 'group', level: 2, layer: 'support', memberCount: 1 },
        ],
        edges: [
            { id: 'agg:group:mod-host->group:mod-feature', from: 'group:mod-host', to: 'group:mod-feature', kind: 'manual', label: '2 条', n: 2 },
        ],
        layout: {},
        allGroups: [],
        stats: { nodes: 3, edges: 1, groups: 3, ungrouped: 0 },
    };
    const visibleBands = async () => {
        const list = await messages('setVisibleBands');
        return list.length > 0 ? list[list.length - 1].visible : null;
    };
    const headOf = (band) => `.cf-band-area[data-band="${band}"] .cf-band-area-head`;
    const stubsOf = () => evaluate("document.querySelectorAll('[data-sym^=\"band:layer:\"]').length");

    await post(l2);
    await waitFor('L2 band panels', "document.querySelectorAll('.cf-band-area').length === 3");
    await step('C2 分区标题条可点击，面板其余部分仍穿透（pan/框选/滚轮不受影响）', async () => {
        const style = await evaluate(`(function () {
            var areas = document.querySelectorAll('.cf-band-area');
            var heads = document.querySelectorAll('.cf-band-area-head');
            if (areas.length !== 3 || heads.length !== 3) return { areas: areas.length, heads: heads.length };
            return {
                areas: areas.length,
                heads: heads.length,
                areaEvents: getComputedStyle(areas[0]).pointerEvents,
                headEvents: getComputedStyle(heads[0]).pointerEvents,
                titles: Array.prototype.map.call(areas, function (area) { return area.querySelector('.cf-band-area-title').textContent; }),
            };
        })()`);
        check(
            'C2 分区标题条可点击，面板其余部分仍穿透（pan/框选/滚轮不受影响）',
            style && style.areas === 3 && style.heads === 3 && style.areaEvents === 'none' && style.headEvents === 'auto',
            JSON.stringify(style),
        );
    });

    await step('C2 单击标题条不折叠（只有双击切换）', async () => {
        const before = (await messages('setVisibleBands')).length;
        const head = await rectOf(headOf('layer:host'));
        await clickAt(head.x, head.y, 1);
        await sleep(150);
        const after = (await messages('setVisibleBands')).length;
        check('C2 单击标题条不折叠（只有双击切换）', after === before && (await stubsOf()) === 0, `messages ${before}->${after}`);
    });

    await step('C2 双击标题条折叠，再双击展开', async () => {
        let head = await rectOf(headOf('layer:host'));
        await doubleClickAt(head.x, head.y);
        await waitFor('host stub', "!!document.querySelector('[data-sym=\"band:layer:host\"]')", 3000);
        const folded = await visibleBands();
        const foldedPanel = await evaluate(`(function () {
            var area = document.querySelector('.cf-band-area[data-band="layer:host"]');
            return area ? { folded: area.getAttribute('data-folded'), head: !!area.querySelector('.cf-band-area-head') } : null;
        })()`);
        check(
            'C2 双击标题条折叠',
            JSON.stringify(folded) === JSON.stringify(['layer:feature', 'layer:support']) && foldedPanel && foldedPanel.folded === 'true',
            `visible=${JSON.stringify(folded)} panel=${JSON.stringify(foldedPanel)}`,
        );
        check('C2 折叠后标题条仍在（可再展开）', Boolean(foldedPanel && foldedPanel.head), JSON.stringify(foldedPanel));
        head = await rectOf(headOf('layer:host'));
        await doubleClickAt(head.x, head.y);
        await waitFor('host stub gone', "!document.querySelector('[data-sym=\"band:layer:host\"]')", 3000);
        const expanded = await visibleBands();
        check('C2 双击展开', expanded && expanded.includes('layer:host'), `visible=${JSON.stringify(expanded)}`);
    });

    await step('C2 折叠后每个可见目标都有线，点卡片可核对原始关系', async () => {
        const [host, feature] = l2.nodes;
        const other = { ...feature, sym:'group:other', label:'第二模块' };
        const edges = [...l2.edges, { id:'second', from:host.sym, to:other.sym, kind:'manual', label:'注册' }];
        await post({...l2, nodes:[...l2.nodes, other], hiddenBands:[], edges, viewCompact:true,
            stats:{nodes:4, edges:2, groups:4, ungrouped:0}});
        await waitFor('open compact pair', "document.querySelector('[data-sym=\"group:other\"]') && document.querySelectorAll('.react-flow__edge-path').length === 1");
        const point = await evaluate('(() => { const line = document.querySelector(".react-flow__edge-path");' +
            'const pos = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM()); return [pos.x, pos.y]; })()');
        await clickAt(...point);
        await waitFor('compact relationship details', "document.querySelectorAll('.cf-links > div').length === 2", 3000);
        const original = (await messages('selectionChanged')).at(-1);
        check('C2 选中汇总线传递原始边', original.edgeIds.join() === edges.map(e=>e.id).join(), JSON.stringify(original));
        const head = await rectOf(headOf('layer:host'));
        await doubleClickAt(head.x, head.y);
        const selector = '[data-sym="band:layer:host"]';
        await waitFor('two visible folded wires', 'document.querySelector(' + JSON.stringify(selector) +
            ') && document.querySelectorAll(".react-flow__edge-path").length === 2');
        const stub = await rectOf(selector);
        await clickAt(stub.x, stub.y, 1);
        await waitFor('folded relationship inspector', "document.querySelectorAll('.cf-links > div').length === 2");
        const selection = (await messages('selectionChanged')).at(-1);
        check('C2 折叠卡选区使用真实成员', selection.nodeIds.join() === host.sym && !selection.edgeIds.length, JSON.stringify(selection));
        const info = await evaluate('document.querySelector(".cf-inspector").textContent');
        const paths = await evaluate('Array.from(document.querySelectorAll(".react-flow__edge-path"), p => p.getAttribute("d"))');
        check('C2 共享分区的两个目标均可见', new Set(paths).size === 2 && paths.every(Boolean) &&
            ['功能模块','第二模块','流出','3 条','注册'].every(t => info.includes(t)), JSON.stringify({info, paths}));
        const reveal = await rectOf('.cf-reveal-link',1);
        await clickAt(reveal.x,reveal.y,1);
        await waitFor('reveal original edge', "document.querySelector('[data-sym=\"group:mod-host\"]') && document.querySelectorAll('.react-flow__edge-path').length === 2 && !!document.querySelector('.react-flow__edge.selected')");
        check('C2 定位原线展开两端并只选中该边', (await messages('selectionChanged')).at(-1).edgeIds.join()==='second');
    });

    await step('汇总来源切层',async () => {
        await post({...l2,hiddenBands:['layer:host'],workbench:{revision:'sources',functions:fixture.nodes,
            groups:[{id:'mod-host',level:2,members:[A]},{id:'mod-feature',level:2,members:[B]}],
            relations:fixture.edges, concepts:[], links:[], paths:[], requirements:[],decisions:[],issues:{errors:[]}}});
        const stub = await rectOf('[data-sym="band:layer:host"]');
        await clickAt(stub.x,stub.y);
        await waitFor('folded evidence', "!!document.querySelector('.cf-link-sources summary')");
        const summary = await rectOf('.cf-link-sources summary');
        await clickAt(summary.x,summary.y);
        const target = await rectOf('.cf-link-sources button');
        await clickAt(target.x,target.y);
        check('折叠后底层来源可请求原始层',(await messages('setLevel')).at(-1)?.level===0);
        await post({...fixture,hiddenBands:['g1']});
        await waitFor('original line in L0', "!!document.querySelector('.react-flow__edge.selected')");
        check('来源跳转后展开 L0 折叠并选中原始方向', (await messages('selectionChanged')).at(-1).edgeIds.join()===fixture.edges[0].id);
    });

    // Reset the camera after intentionally centering the revealed endpoints.
    await post(l1);
    await post(l2);
    await step('C2 全部折叠用 __all-hidden__ 哨兵，双击折叠的分区可展开', async () => {
        for (const band of ['layer:host', 'layer:feature', 'layer:support']) {
            const head = await rectOf(headOf(band));
            await doubleClickAt(head.x, head.y);
            await sleep(200);
        }
        const sentinel = await visibleBands();
        const stubs = await stubsOf();
        check(
            'C2 全部折叠用 __all-hidden__ 哨兵',
            JSON.stringify(sentinel) === JSON.stringify(['__all-hidden__']) && stubs === 3,
            `visible=${JSON.stringify(sentinel)} stubs=${stubs}`,
        );
        const head = await rectOf(headOf('layer:feature'));
        await doubleClickAt(head.x, head.y);
        await waitFor('feature stub gone', "!document.querySelector('[data-sym=\"band:layer:feature\"]')", 3000);
        const one = await visibleBands();
        check('C2 双击折叠的分区可展开', JSON.stringify(one) === JSON.stringify(['layer:feature']), `visible=${JSON.stringify(one)}`);
    });

    await step('C2 标题条上滚轮仍缩放画布', async () => {
        const zoomNow = () =>
            evaluate("new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).a");
        const before = await zoomNow();
        const head = await rectOf(headOf('layer:feature'));
        await wheel(head.x, head.y, -120);
        await sleep(250);
        const after = await zoomNow();
        check('C2 标题条上滚轮仍缩放画布', Math.abs(after - before) > 0.01, `zoom ${before.toFixed(3)}->${after.toFixed(3)}`);
    });

    // Labels follow the React Flow viewport, and hide below 0.5x.
    await post(fixture);
    await waitFor('label after refixture', "!!document.querySelector('.cf-edge-label')");
    await step('缩放时标签跟随节点', async () => {
        const read = () => evaluate(`(function () {
            var label = document.querySelector('.cf-edge-label');
            var card = document.querySelector('[data-sym="${A}"]');
            var viewport = document.querySelector('.react-flow__viewport');
            if (!label || !card || !viewport) return null;
            var m = new DOMMatrix(getComputedStyle(viewport).transform);
            var l = label.getBoundingClientRect();
            var c = card.getBoundingClientRect();
            function flow(x, y) { return { x: (x - m.e) / m.a, y: (y - m.f) / m.d }; }
            return { label: flow(l.left + l.width / 2, l.top + l.height / 2), card: flow(c.left + c.width / 2, c.top + c.height / 2), scale: m.a };
        })()`);
        const before = await read();
        if (!before) throw new Error('label or card missing before zoom');
        const canvas = await rectOf('.cf-flow');
        await wheel(canvas.x, canvas.y, -120);
        await sleep(250);
        const after = await read();
        if (!after) throw new Error('label or card missing after zoom');
        const moved = Math.abs(after.scale - before.scale) > 0.01;
        const dx = (label) => label.x - before.card.x;
        const dy = (label) => label.y - before.card.y;
        const beforeGap = { x: before.label.x - before.card.x, y: before.label.y - before.card.y };
        const afterGap = { x: after.label.x - after.card.x, y: after.label.y - after.card.y };
        const drift = Math.hypot(afterGap.x - beforeGap.x, afterGap.y - beforeGap.y);
        check('缩放时标签跟随节点', moved && drift <= 1.5,
            `scale ${before.scale.toFixed(3)}->${after.scale.toFixed(3)} drift ${drift.toFixed(2)}px`);
    });

    await step('缩小到 0.5x 以下隐藏标签', async () => {
        const canvas = await rectOf('.cf-flow');
        const zoomNow = () => evaluate(
            "new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).a",
        );
        for (let i = 0; i < 14 && (await zoomNow()) >= 0.5; i += 1) {
            await wheel(canvas.x, canvas.y, 120);
        }
        const zoom = await zoomNow();
        const visible = await evaluate("document.querySelectorAll('.cf-edge-label').length");
        check('缩小到 0.5x 以下隐藏标签', zoom < 0.5 && visible === 0, `zoom=${zoom.toFixed(3)} labels=${visible}`);
    });

    // ---- UX2: band panels, collapsible 内容, scene pause / wiring / 打开图 ------------
    const S1 = 'function:src/ux.ts:one';
    const S2 = 'function:src/ux.ts:two';
    const S3 = 'function:src/ux.ts:three';
    const uxNode = (sym, label, line, bandId, bandTitle) => ({
        sym, label, baseLabel: label, kind: 'function', level: 0,
        band: { id: bandId, title: bandTitle },
        ancestors: [{ level: 1, id: bandId, title: bandTitle }],
        file: 'src/ux.ts', line, inEdges: 1, outEdges: 1,
    });
    const uxModel = {
        schema: 'cfiwv-canvas/1',
        level: 0,
        nodes: [
            uxNode(S1, 'one', 1, 'g1', 'G1'),
            uxNode(S2, 'two', 2, 'g1', 'G1'),
            uxNode(S3, 'three', 3, 'g2', 'G2'),
        ],
        edges: [
            { id: `edge:${S1}->${S2}`, from: S1, to: S2, kind: 'manual', label: '调用' },
            { id: `edge:${S2}->${S3}`, from: S2, to: S3, kind: 'manual', label: '转交' },
        ],
        layout: {},
        allGroups: [],
        stats: { nodes: 3, edges: 2, groups: 2, ungrouped: 0 },
        scenes: {
            schema: 'cfiwv-scenes/2',
            scenes: [{
                id: 'ux2',
                title: 'UX2 场景',
                subtitle: '暂停 / 打开图 / 分区',
                intervalMs: 60000,
                // Three steps so the whole-scene overview (S1+S2+S3) is strictly larger than
                // every single-step picture (1/2/2 nodes and 0/1/1 edges).
                frames: [{ id: 'f0', title: '单帧', level: 0, from: 0, count: 3 }],
                steps: [
                    { index: 0, sceneId: 'ux2', frameId: 'f0', frameTitle: '单帧', level: 0, kind: 'internal',
                      title: '内部一步', note: 'one node means internal work', syms: [S1], flow: [],
                      internal: { label: '干活' }, intervalMs: 60000 },
                    { index: 1, sceneId: 'ux2', frameId: 'f0', frameTitle: '单帧', level: 0, kind: 'flow',
                      title: '两个节点交互', note: 'two nodes talk', syms: [S1, S2], flow: [[S1, S2]], intervalMs: 60000 },
                    { index: 2, sceneId: 'ux2', frameId: 'f0', frameTitle: '单帧', level: 0, kind: 'flow',
                      title: '转交给三', note: 'two hands over to three', syms: [S2, S3], flow: [[S2, S3]], intervalMs: 60000 },
                ],
            }],
            issues: [],
        },
        liftIndex: {},
    };
    await post(uxModel);
    await waitFor('UX2 cards', `!!document.querySelector('[data-sym="${S1}"]')`);

    await step('L0 用分区矩形，不再有浮动标题', async () => {
        const info = await evaluate(`(function () {
            return {
                areas: document.querySelectorAll('.cf-band-area').length,
                labels: document.querySelectorAll('.cf-cluster-label').length,
                titles: Array.prototype.map.call(document.querySelectorAll('.cf-band-area-title'), function (el) { return el.textContent; }),
                heads: document.querySelectorAll('.cf-band-area-head').length,
            };
        })()`);
        check(
            'L0 用分区矩形，不再有浮动标题',
            info.areas === 2 && info.heads === 2 && info.labels === 0 && info.titles.indexOf('G1') >= 0,
            JSON.stringify(info),
        );
    });

    await step('L0 分区标题条双击折叠、再双击展开', async () => {
        const head = await rectOf('.cf-band-area[data-band="g1"] .cf-band-area-head');
        await doubleClickAt(head.x, head.y);
        await waitFor('g1 stub', "!!document.querySelector('[data-sym=\"band:g1\"]')", 3000);
        const folded = await evaluate(`(function () {
            var area = document.querySelector('.cf-band-area[data-band="g1"]');
            var sends = window.__msgs ? window.__msgs.filter(function (m) { return m.type === 'setVisibleBands'; }) : [];
            return {
                folded: area ? area.getAttribute('data-folded') : null,
                head: !!(area && area.querySelector('.cf-band-area-head')),
                stub: !!document.querySelector('[data-sym="band:g1"]'),
                counts: document.querySelector('[data-sym="band:g1"] .cf-card-sub')?.textContent,
                paths: document.querySelectorAll('.react-flow__edge-path').length,
                visible: sends.length > 0 ? sends[sends.length - 1].visible : null,
            };
        })()`);
        const headAgain = await rectOf('.cf-band-area[data-band="g1"] .cf-band-area-head');
        await doubleClickAt(headAgain.x, headAgain.y);
        await waitFor('g1 stub gone', "!document.querySelector('[data-sym=\"band:g1\"]')", 3000);
        const expanded = await evaluate("!document.querySelector('[data-sym=\"band:g1\"]')");
        check(
            'L0 分区标题条双击折叠、再双击展开',
            folded.folded === 'true' && folded.head && folded.stub &&
                folded.counts.includes('出 1 · 内部 1') && folded.paths === 1 &&
                JSON.stringify(folded.visible) === JSON.stringify(['g2']) && expanded,
            JSON.stringify(folded),
        );
    });

    await step('内容面板可折叠/展开', async () => {
        const before = await evaluate("document.querySelectorAll('.cf-band-item').length");
        await evaluate("document.querySelector('.cf-bands-toggle').click()");
        await sleep(120);
        const collapsed = await evaluate(`(function () {
            var panel = document.querySelector('.cf-bands');
            var toggle = document.querySelector('.cf-bands-toggle');
            return {
                cls: !!panel && panel.classList.contains('cf-bands-collapsed'),
                items: document.querySelectorAll('.cf-band-item').length,
                aria: toggle ? toggle.getAttribute('aria-expanded') : '',
            };
        })()`);
        await evaluate("document.querySelector('.cf-bands-toggle').click()");
        await sleep(120);
        const after = await evaluate("document.querySelectorAll('.cf-band-item').length");
        check(
            '内容面板可折叠/展开',
            before === 2 && collapsed.cls && collapsed.items === 0 && collapsed.aria === 'false' && after === 2,
            `before=${before} collapsed=${JSON.stringify(collapsed)} after=${after}`,
        );
    });

    await evaluate(`(function () {
        var tab = Array.prototype.find.call(document.querySelectorAll('.cf-right-tabs .cf-tab'), function (b) { return b.textContent.trim() === '方案'; });
        if (tab) tab.click();
    })()`);
    const clickText = async (selector, text) => {
        const point = await evaluate(`(function () {
            var el = Array.prototype.find.call(document.querySelectorAll(${JSON.stringify(selector)}), function (b) { return b.textContent.trim() === ${JSON.stringify(text)}; });
            if (!el) return null;
            var r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (!point) throw new Error(`missing clickable ${selector} "${text}"`);
        await clickAt(point.x, point.y, 1);
        return true;
    };
    const clickCss = async (selector) => {
        const rect = await rectOf(selector);
        await clickAt(rect.x, rect.y, 1);
        return true;
    };
    await waitFor('场景列表', "!!document.querySelector('.cf-scene-item')");
    await post({...uxModel,scenes:{...uxModel.scenes,scenes:[]}});
    await waitFor('empty scenes', "!document.querySelector('.cf-scene-item') && !!document.querySelector('.cf-scenes')");
    await clickText('.cf-scenes button','＋ 编排方案');
    await clickCss('.cf-compose input');
    await send('Input.insertText',{text:'读取缓存'});
    await clickCss('[data-sym="'+S1+'"]');
    await waitFor('pick source', "document.querySelectorAll('.cf-compose-pick button').length === 2");
    await clickText('.cf-compose-pick button','＋ 内部动作 · one');
    await clickText('.cf-compose-pick button','＋ one → two');
    await waitFor('steps added', "document.querySelectorAll('.cf-compose-step').length === 2");
    await evaluate("document.querySelector('.cf-compose-step textarea').scrollIntoView({block:'center'})");
    await clickCss('.cf-compose-step textarea');
    await send('Input.insertText',{text:'沿已核对的边读取数据'});
    const moveDraftStep = async label => {
        await evaluate("document.querySelector('.cf-compose-step .wk-row').scrollIntoView({block:'center'})");
        await clickText('.cf-compose-step .wk-row button',label);
        await sleep(150);
    };
    await moveDraftStep('上移');
    check('移动时讲解跟随步骤',await evaluate("document.querySelector('.cf-compose-step textarea')?.value.includes('核对') && document.querySelector('.cf-compose-step .wk-row button').disabled"));
    await moveDraftStep('下移');
    await clickText('.cf-compose footer button','试播');
    const proposal=(await messages('draftScene')).at(-1);
    check('画布编排只提交选中的动作与交互', proposal && !proposal.revision && proposal.draft.steps.length===2 &&
        proposal.draft.steps[1].flow[0][1]===S2 && proposal.draft.steps[1].note.includes('核对'));
    const trial = {...uxModel.scenes.scenes[0],id:proposal.draft.id,title:proposal.draft.title};
    trial.frames=[{...trial.frames[0],count:2}];
    trial.steps=trial.steps.slice(0,2).map(s=>({...s,sceneId:trial.id}));
    await evaluate("window.postMessage("+JSON.stringify({type:'scenePreview',revision:'trial',warnings:[],scene:trial})+",'*')");
    await waitFor('preview only',"document.querySelector('.cf-scenes')?.innerText.includes('返回编排')");
    check('试播禁止写入帧视图', await evaluate("!document.querySelector('.cf-scenes').innerText.includes('本帧生成图')"));
    await clickText('.cf-scene-player-title button','← 返回编排');
    await waitFor('draft restored',"document.querySelectorAll('.cf-compose-step').length === 2");
    await clickText('.cf-compose footer button','保存为新方案');
    check('保存绑定试播版本',(await messages('draftScene')).at(-1).revision==='trial');
    await post(uxModel);
    await evaluate("window.postMessage({type:'sceneSaved',id:'scene-1'},'*')");
    await waitFor('back from composer',"!!document.querySelector('.cf-scene-item')");
    await clickCss('.cf-side-switch');
    await waitFor('folded inspector', "!!document.querySelector('.cf-right[data-closed=true]')");
    await clickText('.cf-right-tabs .cf-tab','方案');
    await clickCss('.cf-scene-find input');
    await send('Input.insertText',{text:'转交给三'});
    await waitFor('step filter', "document.querySelector('.cf-scene-preview')?.innerText.includes('第 3 步')");
    await clickCss('.cf-scene-preview button');
    await waitFor('preview exact step', "document.querySelector('.cf-scene-beat-active')?.innerText.includes('转交给三')");
    check('侧栏收起后可搜索并暂停在匹配步骤', await evaluate("document.querySelector('.cf-scene-player-controls').innerText.includes('播放')"));
    await clickText('.cf-scene-frame-head button','单帧');
    await clickText('.cf-scene-project button','从此处分支');
    await waitFor('scenario variant',"!!document.querySelector('.cf-compose')");
    check('从选中步分支只复制此前步骤',await evaluate("document.querySelectorAll('.cf-compose-step').length===1 && document.querySelector('.cf-compose input').value.includes('分支')"));
    await clickText('.cf-compose footer button','放弃');
    await clickText('.cf-compose footer button','取消');
    check('误点放弃可保留编排',await evaluate("document.querySelectorAll('.cf-compose-step').length===1"));
    await clickText('.cf-compose footer button','放弃');
    await waitFor('discard confirmation', "document.querySelector('.cf-compose footer')?.innerText.includes('确认放弃')");
    await clickText('.cf-compose footer button','确认放弃');
    await sleep(300);
    await evaluate("document.querySelector('.cf-scene-item').click()");
    await waitFor('场景播放条', "!!document.querySelector('.cf-scene-caption')");

    await step('播放场景时内容面板自动收起', async () => {
        await sleep(150);
        const collapsed = await evaluate("!!document.querySelector('.cf-bands-collapsed')");
        check('播放场景时内容面板自动收起', collapsed === true, `collapsed=${collapsed}`);
    });

    await step('点暂停只暂停，不退出场景', async () => {
        const before = await evaluate(`(function () {
            var btn = document.querySelector('.cf-scene-caption .cf-btn');
            return { text: btn ? btn.textContent.trim() : '', player: !!document.querySelector('.cf-scene-player') };
        })()`);
        await evaluate("document.querySelector('.cf-scene-caption .cf-btn').click()");
        await sleep(220);
        const after = await evaluate(`(function () {
            var btn = document.querySelector('.cf-scene-caption .cf-btn');
            return {
                text: btn ? btn.textContent.trim() : '',
                caption: !!document.querySelector('.cf-scene-caption'),
                player: !!document.querySelector('.cf-scene-player'),
                beats: document.querySelectorAll('.cf-scene-beat').length,
            };
        })()`);
        check(
            '点暂停只暂停，不退出场景',
            before.player && after.caption && after.player && after.beats > 0 && after.text !== before.text,
            JSON.stringify({ before, after }),
        );
    });

    await step('点画布空白处不退出场景', async () => {
        const point = await evaluate(`(function () {
            var el = document.querySelector('.cf-flow');
            var r = el.getBoundingClientRect();
            return { x: r.left + 10, y: r.top + r.height / 2 };
        })()`);
        await clickAt(point.x, point.y, 1);
        await sleep(220);
        const alive = await evaluate("!!document.querySelector('.cf-scene-caption') && !!document.querySelector('.cf-scene-player')");
        check('点画布空白处不退出场景', alive === true, JSON.stringify({ point, alive }));
    });

    await step('当前步的边高亮、其余边 dim', async () => {
        const internal = await evaluate(`(function () {
            return {
                hi: document.querySelectorAll('.react-flow__edge.cf-scene-edge').length,
                dim: document.querySelectorAll('.react-flow__edge.cf-scene-dim').length,
            };
        })()`);
        await evaluate("document.querySelectorAll('.cf-scene-beat')[1].click()");
        await sleep(260);
        const info = await evaluate(`(function () {
            function read(edge) {
                var path = edge.querySelector('.react-flow__edge-path');
                var style = path ? getComputedStyle(path) : null;
                return { cls: edge.getAttribute('class'), stroke: style ? style.stroke : '', width: style ? style.strokeWidth : '' };
            }
            var hi = document.querySelectorAll('.react-flow__edge.cf-scene-edge');
            var dim = document.querySelectorAll('.react-flow__edge.cf-scene-dim');
            return { hi: hi.length, dim: dim.length, hiEdge: hi[0] ? read(hi[0]) : null, dimEdge: dim[0] ? read(dim[0]) : null };
        })()`);
        check(
            '当前步的边高亮、其余边 dim',
            internal.hi === 0 && internal.dim === 2 &&
                info.hi === 1 && info.dim === 1 && info.hiEdge &&
                info.hiEdge.stroke === 'rgb(94, 225, 255)' && parseFloat(info.hiEdge.width) >= 3,
            JSON.stringify({ internal, info }),
        );
    });

    await step('选中节点的相关边有 cf-edge-related', async () => {
        const card = await rectOf(`[data-sym="${S1}"]`);
        await clickAt(card.x, card.y, 1);
        await sleep(180);
        const related = await evaluate("document.querySelectorAll('.react-flow__edge.cf-edge-related').length");
        check('选中节点的相关边有 cf-edge-related', related >= 1, `related=${related}`);
    });

    // ---- UX3 helpers: real CDP clicks / keys, viewport emulation ----------------------
    const clickBeat = async (index) => {
        const rect = await rectOf('.cf-scene-beat', index);
        await clickAt(rect.x, rect.y, 1);
        return true;
    };
    const pressEscape = async () => {
        const base = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        await sleep(150);
    };
    const setViewport = async (width, height = 1000) => {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await evaluate("window.dispatchEvent(new Event('resize'))");
        await sleep(260);
    };
    const clearViewport = async () => {
        await send('Emulation.clearDeviceMetricsOverride');
        await evaluate("window.dispatchEvent(new Event('resize'))");
        await sleep(260);
    };
    // Canvas / dock / right-pane geometry: the no-overlap and short-window assertions.
    const layoutInfo = () => evaluate(`(function () {
        var canvas = document.querySelector('.cf-canvas');
        var right = document.querySelector('.cf-right');
        var dock = document.querySelector('.cf-bottom-dock');
        if (!canvas || !right) return null;
        var c = canvas.getBoundingClientRect();
        var r = right.getBoundingClientRect();
        var d = dock ? dock.getBoundingClientRect() : null;
        return {
            innerHeight: window.innerHeight,
            canvasHeight: c.height,
            canvasBottom: c.bottom,
            rightBottom: r.bottom,
            dockHeight: d ? d.height : 0,
            dockTop: d ? d.top : 0,
            dockBottom: d ? d.bottom : 0,
            rail: !!document.querySelector('.cf-bottom-dock-collapsed'),
            forced: (function () { var el = document.querySelector('.cf-bottom-dock'); return !!(el && el.getAttribute('data-forced') === 'true'); })(),
            expandDisabled: (function () { var b = document.querySelector('.cf-dock-expand'); return !!(b && b.disabled); })(),
            floating: document.querySelectorAll('.cf-view-window').length,
        };
    })()`);
    const dragMouse = async (from, to) => {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, buttons: 0 });
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
        for (let step = 1; step <= 6; step += 1) {
            await send('Input.dispatchMouseEvent', {
                type: 'mouseMoved',
                x: from.x + ((to.x - from.x) * step) / 6,
                y: from.y + ((to.y - from.y) * step) / 6,
                button: 'left',
                buttons: 1,
            });
            await sleep(20);
        }
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
        await sleep(200);
    };
    const uxSpec = (kind) => ({
        schema: 'cfiwv-view-spec/1',
        kind,
        title: 'fixture step',
        lanes: [{ id: 'lane:unassigned', title: '未归属' }],
        nodes: [
            { id: S1, sym: S1, label: 'one', kind: 'function', level: 0, lane: 'lane:unassigned' },
            { id: S2, sym: S2, label: 'two', kind: 'function', level: 0, lane: 'lane:unassigned' },
        ],
        edges: [{ from: S1, to: S2, label: 'go' }],
        issues: [],
    });
    const postView = async (overrides = {}) => {
        const message = {
            type: 'viewText',
            sceneId: 'ux2',
            stepIndex: 1,
            kind: 'swimlane',
            title: 'UX2 第二步图',
            text: 'flowchart LR n0 one --> n1 two',
            spec: uxSpec('swimlane'),
            issues: [],
            ...overrides,
        };
        if (overrides.kind && !overrides.spec) {
            message.spec = uxSpec(overrides.kind);
        }
        await evaluate(`window.postMessage(${JSON.stringify(message)}, '*')`);
        await sleep(150);
    };
    const dockInfo = () => evaluate(`(function () {
        var dock = document.querySelector('.cf-bottom-dock');
        var canvas = document.querySelector('.cf-canvas');
        var right = document.querySelector('.cf-right');
        if (!dock || !canvas || !right) return null;
        var d = dock.getBoundingClientRect();
        var c = canvas.getBoundingClientRect();
        return {
            height: d.height, top: d.top, bottom: d.bottom, canvasBottom: c.bottom, canvasHeight: c.height,
            rightHeight: right.getBoundingClientRect().height,
            floating: document.querySelectorAll('.cf-view-window').length,
            kinds: Array.prototype.map.call(dock.querySelectorAll('.cf-dock-kind'), function (b) { return b.textContent.trim(); }),
            badge: (dock.querySelector('.cf-view-kind-badge') || {}).textContent || '',
            title: (dock.querySelector('.cf-view-title') || {}).textContent || '',
            svg: !!dock.querySelector('.cf-view-svg'),
            tabs: Array.prototype.map.call(dock.querySelectorAll('.cf-view-tabs .cf-tab'), function (b) { return b.textContent.trim(); }),
        };
    })()`);
    const dockHeight = () => evaluate("document.querySelector('.cf-bottom-dock').getBoundingClientRect().height");
    // The scene overview: node/edge counts, layout transforms, dimmed (non-focus) syms and
    // the dressing. `transforms` is the proof that a step change did not rebuild the picture.
    const overviewInfo = () => evaluate(`(function () {
        var dock = document.querySelector('.cf-bottom-dock');
        var svg = dock && dock.querySelector('.cf-view-svg');
        var nodeEls = svg ? svg.querySelectorAll('.cf-view-node') : [];
        var dimEls = svg ? svg.querySelectorAll('.cf-view-node-dim') : [];
        var symOf = function (el) { var t = el.querySelector('title'); return t ? t.textContent : ''; };
        return {
            open: !!dock,
            svg: !!svg,
            nodes: nodeEls.length,
            edges: svg ? svg.querySelectorAll('.cf-view-edge').length : 0,
            transforms: Array.prototype.map.call(nodeEls, function (el) { return el.getAttribute('transform'); }),
            syms: Array.prototype.map.call(nodeEls, symOf),
            dim: Array.prototype.map.call(dimEls, symOf),
            badge: dock ? (dock.querySelector('.cf-view-kind-badge') || {}).textContent || '' : '',
            title: dock ? (dock.querySelector('.cf-view-title') || {}).textContent || '' : '',
            kinds: Array.prototype.map.call(dock ? dock.querySelectorAll('.cf-dock-kind') : [], function (b) { return b.textContent.trim(); }),
        };
    })()`);
    // Real mouse click on one node of the overview picture (scrolls it into the dock body
    // first: a wide swimlane chain can exceed the dock's height).
    const clickOverviewNode = async (sym) => {
        const link = `(function () {
            var nodes = document.querySelectorAll('.cf-bottom-dock .cf-view-node');
            for (var i = 0; i < nodes.length; i += 1) {
                var title = nodes[i].querySelector('title');
                if (title && title.textContent === ${JSON.stringify(sym)}) {
                    return nodes[i];
                }
            }
            return null;
        })()`;
        const found = await evaluate(`(function () { var el = ${link}; if (!el) return false; el.scrollIntoView({ block: 'center', inline: 'center' }); return true; })()`);
        if (!found) throw new Error('overview node missing: ' + sym);
        await sleep(160);
        const rect = await evaluate(`(function () {
            var el = ${link};
            if (!el) return null;
            var r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2,
                     inViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
        })()`);
        if (!rect || !rect.inViewport) throw new Error('overview node off-screen: ' + JSON.stringify(rect));
        await clickAt(rect.x, rect.y, 1);
        await sleep(260);
    };
    const sceneProgress = () => evaluate(`(function () {
        var active = document.querySelector('.cf-scene-beat-active');
        var progress = document.querySelector('.cf-scene-progress');
        var toggle = document.querySelector('.cf-scene-caption .cf-btn');
        return {
            index: active ? (active.querySelector('.cf-scene-beat-index') || {}).textContent || '' : '',
            title: active && active.querySelector('.cf-scene-beat-title') ? active.querySelector('.cf-scene-beat-title').textContent : '',
            progress: progress ? progress.textContent.trim() : '',
            caption: !!document.querySelector('.cf-scene-caption'),
            playing: toggle ? toggle.textContent.trim() === '⏸' : false,
        };
    })()`);
    let fullCanvasHeight = 0;

    // MF2: the dock must never open by itself. The overview is built in the webview, so a
    // step change must not even ask the host for a step picture.
    await step('dock 关着时步进不请求宿主 / 不开图栏', async () => {
        const before = (await messages('renderView')).length;
        await clickBeat(0);
        await sleep(340);
        const after = (await messages('renderView')).length;
        const dock = await evaluate("!!document.querySelector('.cf-bottom-dock')");
        check(
            'dock 关着时步进不请求宿主 / 不开图栏',
            after === before && dock === false,
            JSON.stringify({ before, after, dock }),
        );
        await clickBeat(1); // back to the second step for the dock tests below
        await sleep(240);
    });

    await step('「打开图」→ 底部图栏显示本场景全览（不是单步图、不是浮动窗、不遮画布）', async () => {
        // Headless Edge sometimes resizes its browser chrome mid-run. Pin the
        // viewport before comparing dock-open and dock-closed measurements.
        await setViewport(1600, 900);
        await sleep(220);
        fullCanvasHeight = await evaluate("document.querySelector('.cf-canvas').getBoundingClientRect().height");
        const before = (await messages('renderView')).length;
        await clickText('.cf-scene-project .cf-btn', '打开图');
        await waitFor('overview dock', "!!document.querySelector('.cf-bottom-dock')", 3000);
        await waitFor('overview svg', "!!document.querySelector('.cf-bottom-dock .cf-view-svg')", 3000);
        await sleep(220);
        const info = await overviewInfo();
        const dock = await dockInfo();
        const after = await messages('renderView');
        check(
            '「打开图」→ 底部图栏显示本场景全览（不是单步图、不是浮动窗、不遮画布）',
            info.open && info.svg && info.nodes === 3 &&
                info.title.indexOf('UX2 场景') >= 0 &&
                info.kinds.indexOf('时序图') >= 0 && info.kinds.indexOf('泳道图') >= 0 &&
                after.length === before &&
                dock && dock.floating === 0 &&
                Math.abs(dock.height - 340) <= 2 &&
                dock.top >= dock.canvasBottom - 1 &&
                Math.abs(dock.top - dock.canvasBottom) <= 2 &&
                dock.canvasHeight <= fullCanvasHeight - 200 &&
                Math.abs(dock.rightHeight - dock.canvasHeight) <= 1 &&
                dock.tabs.indexOf('Mermaid') >= 0,
            JSON.stringify({ fullCanvasHeight, info: { nodes: info.nodes, title: info.title, kinds: info.kinds }, dock, renders: after.length - before }),
        );
    });

    await step('步进只换高亮：全览 DOM 数量与布局不变（不重建图）', async () => {
        const before = (await messages('renderView')).length;
        await clickBeat(0);
        await sleep(280);
        const at0 = await overviewInfo();
        const step0 = await sceneProgress();
        await clickBeat(2);
        await sleep(280);
        const at2 = await overviewInfo();
        const step2 = await sceneProgress();
        const after = (await messages('renderView')).length;
        console.log('scene-overview DOM evidence: ' + JSON.stringify({
            title: at2.title,
            overview: { nodes: at2.nodes, edges: at2.edges },
            singleStep: [{ nodes: 1, edges: 0 }, { nodes: 2, edges: 1 }, { nodes: 2, edges: 1 }],
            transformsStable: JSON.stringify(at0.transforms) === JSON.stringify(at2.transforms),
            dimAtStep1: at0.dim, dimAtStep3: at2.dim,
            renderViewsWhileStepping: after - before,
        }));
        check(
            '步进只换高亮：全览 DOM 数量与布局不变（不重建图）',
            at0.nodes === 3 && at2.nodes === 3 &&
                JSON.stringify(at0.transforms) === JSON.stringify(at2.transforms) &&
                JSON.stringify(at0.dim) === JSON.stringify([S2, S3]) &&
                JSON.stringify(at2.dim) === JSON.stringify([S1]) &&
                step0.index === '1' && step2.index === '3' &&
                step0.progress === '1/3' && step2.progress === '3/3' &&
                at0.badge === at2.badge && at0.title === at2.title &&
                after === before,
            JSON.stringify({ nodes: [at0.nodes, at2.nodes], dim: [at0.dim, at2.dim], steps: [step0, step2], renders: after - before }),
        );
    });

    await step('暂停时点图内节点：跳到第一个包含它的步（总览不重建）', async () => {
        // The previous check left the player paused on step 3 (index 2).
        const before = await overviewInfo();
        const beforeMessages = (await messages('renderView')).length;
        await clickOverviewNode(S1);
        const at1 = await sceneProgress();
        const focus1 = await overviewInfo();
        await clickOverviewNode(S3);
        const at3 = await sceneProgress();
        const focus3 = await overviewInfo();
        const afterMessages = (await messages('renderView')).length;
        console.log('scene-overview jump evidence: ' + JSON.stringify({
            clicked: [S1, S3],
            steps: [{ index: at1.index, progress: at1.progress, dim: focus1.dim }, { index: at3.index, progress: at3.progress, dim: focus3.dim }],
            nodesStable: focus1.nodes === before.nodes && focus3.nodes === before.nodes,
            transformsStable: JSON.stringify(focus1.transforms) === JSON.stringify(before.transforms),
            renderViewsWhileJumping: afterMessages - beforeMessages,
        }));
        check(
            '暂停时点图内节点：跳到第一个包含它的步（总览不重建）',
            at1.index === '1' && at1.progress === '1/3' && !at1.playing &&
                JSON.stringify(focus1.dim) === JSON.stringify([S2, S3]) &&
                at3.index === '3' && at3.progress === '3/3' &&
                JSON.stringify(focus3.dim) === JSON.stringify([S1]) &&
                focus1.nodes === before.nodes && focus3.nodes === before.nodes &&
                JSON.stringify(focus1.transforms) === JSON.stringify(before.transforms) &&
                JSON.stringify(focus3.transforms) === JSON.stringify(before.transforms) &&
                afterMessages === beforeMessages,
            JSON.stringify({ at1, focus1: { dim: focus1.dim, nodes: focus1.nodes }, at3, focus3: { dim: focus3.dim, nodes: focus3.nodes }, renders: afterMessages - beforeMessages }),
        );
    });

    await step('切 kind 只本地重排全览（节点集不变、不请求宿主）', async () => {
        const before = await overviewInfo();
        const beforeMessages = (await messages('renderView')).length;
        await clickText('.cf-bottom-dock .cf-dock-kind', '时序图');
        await sleep(240);
        const seq = await overviewInfo();
        await evaluate("document.querySelectorAll('.cf-message')[1].dispatchEvent(new MouseEvent('click',{bubbles:true}))");
        await waitFor('jump from timeline', "document.querySelector('.cf-message[aria-current=step]')?.textContent.includes('两个节点交互')");
        check('时序图保留内部动作并精确跳步', (await sceneProgress()).index === '2' &&
            await evaluate("document.querySelectorAll('.cf-message').length === 3"));
        await clickBeat(2);
        await clickText('.cf-bottom-dock .cf-dock-kind', '调用流');
        await sleep(240);
        const flow = await overviewInfo();
        await clickText('.cf-bottom-dock .cf-dock-kind', '泳道图');
        await sleep(240);
        const swim = await overviewInfo();
        const afterMessages = (await messages('renderView')).length;
        check(
            '切 kind 只本地重排全览（节点集不变、不请求宿主）',
            seq.badge === '时序图' && flow.badge === '调用流' && swim.badge === '泳道图' &&
                seq.nodes === before.nodes && flow.nodes === before.nodes && swim.nodes === before.nodes &&
                seq.edges >= 1 && flow.edges >= 1 && swim.edges >= 1 &&
                afterMessages === beforeMessages && swim.title === before.title,
            JSON.stringify({ badges: [seq.badge, flow.badge, swim.badge], nodes: [seq.nodes, flow.nodes, swim.nodes], renders: afterMessages - beforeMessages }),
        );
    });

    await step('× 关闭 / 打开图 重开仍显示全场景总览', async () => {
        await clickCss('.cf-bottom-dock .cf-dock-close');
        await waitFor('overview dock closed', "!document.querySelector('.cf-bottom-dock')", 3000);
        const closedHeight = await evaluate("document.querySelector('.cf-canvas').getBoundingClientRect().height");
        await clickText('.cf-scene-project .cf-btn', '打开图');
        await waitFor('overview dock reopened', "!!document.querySelector('.cf-bottom-dock .cf-view-svg')", 3000);
        await sleep(220);
        const info = await overviewInfo();
        check(
            '× 关闭 / 打开图 重开仍显示全场景总览',
            Math.abs(closedHeight - fullCanvasHeight) <= 1 &&
                info.nodes === 3 && info.dim.length === 1 && info.badge === '泳道图',
            JSON.stringify({ closedHeight, fullCanvasHeight, nodes: info.nodes, dim: info.dim, badge: info.badge }),
        );
    });

    await step('宿主推送的作者图（本帧生成图）仍能显示，关掉后回到全览', async () => {
        await postView({ viewId: 'frame-ux2', title: '本帧生成的图' });
        await waitFor('authored view shown', "(function () { var t = document.querySelector('.cf-bottom-dock .cf-view-title'); return !!t && t.textContent.indexOf('本帧生成的图') >= 0; })()", 3000);
        const authored = await overviewInfo();
        await clickCss('.cf-bottom-dock .cf-dock-close');
        await waitFor('authored view closed', "!document.querySelector('.cf-bottom-dock')", 3000);
        await clickText('.cf-scene-project .cf-btn', '打开图');
        await waitFor('overview back after authored', "!!document.querySelector('.cf-bottom-dock .cf-view-svg')", 3000);
        await sleep(200);
        const back = await overviewInfo();
        check(
            '宿主推送的作者图（本帧生成图）仍能显示，关掉后回到全览',
            authored.title.indexOf('本帧生成的图') >= 0 && authored.nodes === 2 &&
                back.nodes === 3 && back.title.indexOf('UX2 场景') >= 0 && back.dim.length === 1,
            JSON.stringify({ authored: { title: authored.title, nodes: authored.nodes }, back: { title: back.title, nodes: back.nodes, dim: back.dim } }),
        );
    });

    await step('再次点「打开图」关闭图栏、画布回到全高', async () => {
        await clickText('.cf-scene-project .cf-btn', '打开图');
        await waitFor('dock closed by toggle', "!document.querySelector('.cf-bottom-dock')", 3000);
        const height = await evaluate("document.querySelector('.cf-canvas').getBoundingClientRect().height");
        const sceneAlive = await evaluate("!!document.querySelector('.cf-scene-caption')");
        check(
            '再次点「打开图」关闭图栏、画布回到全高',
            Math.abs(height - fullCanvasHeight) <= 1 && sceneAlive,
            JSON.stringify({ height, fullCanvasHeight, sceneAlive }),
        );
    });

    await step('× 关闭图栏、画布回到全高', async () => {
        await clickText('.cf-scene-project .cf-btn', '打开图');
        await waitFor('dock reopened', "!!document.querySelector('.cf-bottom-dock')", 3000);
        await clickCss('.cf-bottom-dock .cf-dock-close');
        await waitFor('dock closed by ×', "!document.querySelector('.cf-bottom-dock')", 3000);
        const height = await evaluate("document.querySelector('.cf-canvas').getBoundingClientRect().height");
        check('× 关闭图栏、画布回到全高', Math.abs(height - fullCanvasHeight) <= 1, JSON.stringify({ height, fullCanvasHeight }));
    });

    await step('Esc 关闭图栏但不同时退出场景', async () => {
        await clickText('.cf-scene-project .cf-btn', '打开图');
        await waitFor('dock for esc', "!!document.querySelector('.cf-bottom-dock')", 3000);
        await pressEscape();
        await waitFor('dock closed by esc', "!document.querySelector('.cf-bottom-dock')", 3000);
        const alive = await evaluate("!!document.querySelector('.cf-scene-caption') && !!document.querySelector('.cf-scene-player')");
        check('Esc 关闭图栏但不同时退出场景', alive === true, JSON.stringify({ alive }));
    });

    // d) leaving the scene must not leave a stale picture behind; re-entering brings the
    // same overview back (and it is the whole chain again, not the step that was on screen).
    await step('退出场景时底部图栏一起关闭；重进场景仍能打开全览', async () => {
        await clickText('.cf-scene-project .cf-btn', '打开图');
        await waitFor('dock before exit', "!!document.querySelector('.cf-bottom-dock .cf-view-svg')", 3000);
        const beforeExit = await overviewInfo();
        await clickText('.cf-scene-caption .cf-btn', '退出');
        await waitFor('scene exited', "!document.querySelector('.cf-scene-caption')", 3000);
        const dockAfter = await evaluate("!!document.querySelector('.cf-bottom-dock')");
        // Let the exit restore finish (camera/selection are re-applied ~140ms after the
        // model settles) before re-entering: a snapshot taken mid-restore would capture the
        // scene's framed camera instead of the reader's.
        await sleep(420);
        await clickText('.cf-scene-item-title', 'UX2 场景');
        await waitFor('scene re-entered', "!!document.querySelector('.cf-scene-caption')", 3000);
        await clickText('.cf-scene-project .cf-btn', '打开图');
        await waitFor('overview after re-entry', "!!document.querySelector('.cf-bottom-dock .cf-view-svg')", 3000);
        await clickBeat(0); // pause on step 1: focus becomes S1 again
        await sleep(260);
        const reopened = await overviewInfo();
        check(
            '退出场景时底部图栏一起关闭；重进场景仍能打开全览',
            beforeExit.nodes === 3 && dockAfter === false &&
                reopened.nodes === 3 && JSON.stringify(reopened.dim) === JSON.stringify([S2, S3]),
            JSON.stringify({ beforeExitNodes: beforeExit.nodes, dockAfter, reopenedNodes: reopened.nodes, reopenedDim: reopened.dim }),
        );
    });

    await step('拖拽分隔条调整图栏高度并夹取在 [200, dockMaxHeight]', async () => {
        if (!(await evaluate("!!document.querySelector('.cf-bottom-dock')"))) {
            await clickText('.cf-scene-project .cf-btn', '打开图');
        }
        await waitFor('dock for resize', "!!document.querySelector('.cf-bottom-dock')", 3000);
        const start = await dockHeight();
        const r1 = await rectOf('.cf-dock-resizer');
        await dragMouse({ x: r1.x, y: r1.y }, { x: r1.x, y: r1.y - 110 });
        const taller = await dockHeight();
        const r2 = await rectOf('.cf-dock-resizer');
        await dragMouse({ x: r2.x, y: r2.y }, { x: r2.x, y: 12 });
        const capped = await dockHeight();
        const r3 = await rectOf('.cf-dock-resizer');
        const bottomEdge = await evaluate('window.innerHeight - 12');
        await dragMouse({ x: r3.x, y: r3.y }, { x: r3.x, y: bottomEdge });
        const floor = await dockHeight();
        const cap = Number(await evaluate("document.querySelector('.cf-dock-resizer').getAttribute('aria-valuemax')"));
        check(
            '拖拽分隔条调整图栏高度并夹取在 [200, dockMaxHeight]',
            taller > start + 100 && taller <= cap + 1 &&
                capped <= cap + 1 && capped >= 200 &&
                Math.abs(floor - 200) <= 1,
            JSON.stringify({ start, taller, capped, floor, cap }),
        );
    });

    await step('分隔条双击复位 340（真实双击）', async () => {
        const resizer = await rectOf('.cf-dock-resizer');
        await doubleClickAt(resizer.x, resizer.y);
        await sleep(260);
        const height = await dockHeight();
        check('分隔条双击复位 340（真实双击）', Math.abs(height - 340) <= 1, `height=${height}`);
    });

    await step('▾ 折叠成 rail / rail 上展开（真实点击）', async () => {
        const before = await evaluate("document.querySelector('.cf-canvas').getBoundingClientRect().height");
        await clickCss('.cf-bottom-dock .cf-dock-collapse');
        await waitFor('dock rail', "!!document.querySelector('.cf-bottom-dock-collapsed')", 3000);
        await sleep(140);
        const rail = await layoutInfo();
        await clickCss('.cf-bottom-dock .cf-dock-expand');
        await waitFor('dock expanded again', "!document.querySelector('.cf-bottom-dock-collapsed')", 3000);
        await sleep(140);
        const expanded = await layoutInfo();
        // The webview can report a different innerHeight between the two reads (the host
        // may resize the panel around the click); assert the geometry invariant instead of
        // comparing against a viewport captured before the interaction.
        const railOk = rail && rail.rail && Math.abs(rail.dockHeight - 36) <= 0.5
            && Math.abs(rail.canvasHeight + 40 + 36 - rail.innerHeight) <= 2;
        const expandOk = expanded && !expanded.rail && Math.abs(expanded.dockHeight - 340) <= 1
            && Math.abs(expanded.canvasHeight + 40 + 340 - expanded.innerHeight) <= 2
            && Math.abs(expanded.canvasBottom - expanded.dockTop) <= 1;
        check(
            '▾ 折叠成 rail / rail 上展开（真实点击）',
            Boolean(railOk && expandOk),
            JSON.stringify({ before, rail, expanded }),
        );
    });

    // MF1: a short viewport must not squeeze the board to 0 nor push the 320px right pane
    // out of the viewport — the dock folds itself into the rail and comes back when the
    // window grows again.
    await step('矮视口 900/479/400：画布≥240、右栏不出视口、dock 自动折 rail', async () => {
        await setViewport(1400, 900);
        await waitFor('900 dock height', "(function () { var d = document.querySelector('.cf-bottom-dock'); return !!d && Math.abs(d.getBoundingClientRect().height - 340) <= 1; })()", 3000);
        const at900 = await layoutInfo();
        await setViewport(1400, 479);
        await waitFor('479 forced rail', "!!document.querySelector('.cf-bottom-dock-collapsed[data-forced=\"true\"]')", 3000);
        const at479 = await layoutInfo();
        await setViewport(1400, 400);
        await waitFor('400 forced rail', "!!document.querySelector('.cf-bottom-dock-collapsed')", 3000);
        const at400 = await layoutInfo();
        await clearViewport();
        await waitFor('dock auto-expanded', "!!document.querySelector('.cf-bottom-dock') && !document.querySelector('.cf-bottom-dock-collapsed')", 3000);
        const restored = await layoutInfo();
        const fits = (info, viewport) => Boolean(info) &&
            info.canvasHeight >= 239.5 && info.dockBottom <= viewport + 0.6 && info.rightBottom <= viewport + 0.6 && info.floating === 0;
        check(
            '矮视口 900/479/400：画布≥240、右栏不出视口、dock 自动折 rail',
            fits(at900, 900) && !at900.rail &&
                fits(at479, 479) && at479.rail && at479.forced && at479.expandDisabled && Math.abs(at479.dockHeight - 36) <= 0.5 &&
                fits(at400, 400) && at400.rail && at400.forced && Math.abs(at400.dockHeight - 36) <= 0.5 &&
                !restored.rail && Math.abs(restored.dockHeight - 340) <= 1,
            JSON.stringify({ at900, at479, at400, restored }),
        );
    });

    await step('图内节点单击联动画布、双击发 openLocation', async () => {
        const before = (await messages('openLocation')).length;
        const node = await evaluate(`(function () {
            var links = document.querySelectorAll('.cf-bottom-dock .cf-view-node-link');
            for (var i = 0; i < links.length; i += 1) {
                var title = links[i].querySelector('title');
                if (title && title.textContent === ${JSON.stringify(S1)}) {
                    var r = links[i].getBoundingClientRect();
                    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
                }
            }
            return null;
        })()`);
        if (!node) throw new Error('diagram node for S1 missing in the dock');
        await doubleClickAt(node.x, node.y);
        await waitFor('openLocation from dock', `(function () {
            var list = (window.__msgs || []).filter(function (m) { return m.type === 'openLocation'; });
            return list.length === ${before} + 1;
        })()`, 3000);
        const opened = (await messages('openLocation')).slice(-1)[0];
        const selected = await evaluate(`!!document.querySelector('[data-sym="${S1}"].cf-card-selected')`);
        check(
            '图内节点单击联动画布、双击发 openLocation',
            opened && opened.sym === S1 && selected,
            JSON.stringify({ opened, selected }),
        );
    });

    // The editor affordances S3 added live in the top bar: undo / redo / export .drawio.
    await step('顶栏有撤销/重做/导出 .drawio', async () => {
        const found = await evaluate(`(function () {
            var pick = function (action) { return document.querySelector('.cf-actions [data-action="' + action + '"]'); };
            var undo = pick('undo'), redo = pick('redo'), drawio = pick('export-drawio');
            return undo && redo && drawio
                ? { all: true, drawio: drawio.textContent.trim(),
                    disabled: undo.disabled && redo.disabled,
                    undoTitle: undo.getAttribute('title') || '' }
                : { all: false };
        })()`);
        check('顶栏有撤销/重做/导出 .drawio',
            Boolean(found.all) && found.disabled && found.drawio.indexOf('drawio') !== -1,
            found.all ? `drawio="${found.drawio}" disabled=${found.disabled} title="${found.undoTitle}"` : 'buttons missing');
    });

    // ---- UX4: 暂停看属性 + 退出场景恢复快照 + 场景切层在途退出 --------------------------
    // Reported bugs: (1) leaving a scene rebuilt the canvas (level / selection / folded bands /
    // camera / right tab) instead of returning to the reader's state; (2) the right pane was
    // nailed to 方案 while a scene player existed, so a paused scene could not show the
    // selected function's properties. Review additions: an exit while the scene's own setLevel
    // is still in flight must also come back, the restored fold state must be written back to
    // the host, and the caption must wrap instead of turning long CJK notes into a column.
    const foldHead = (band) => '.cf-band-area[data-band="' + band + '"] .cf-band-area-head';
    const cardSel = (sym) => '[data-sym="' + sym + '"]';
    const LONG_NOTE = '认证通过后把请求分发到各个下游处理器：先查本地缓存，未命中再走远端鉴权，失败时回退到匿名路径并记录审计日志。这段备注特意写得很长，用来验证窄画布下字幕会换行而不是被压成一字一列的竖排。';
    const exitModelScenes = {
        schema: 'cfiwv-scenes/2',
        scenes: [
            {
                id: 'look', title: '属性场景', subtitle: '暂停看属性', intervalMs: 60000,
                frames: [{ id: 'f0', title: 'L0 单帧', level: 0, from: 0, count: 1 }],
                steps: [{
                    index: 0, sceneId: 'look', frameId: 'f0', frameTitle: 'L0 单帧', level: 0, kind: 'internal',
                    title: '看一步', note: '暂停后选中函数看属性', syms: [S1], flow: [], internal: { label: '看' }, intervalMs: 60000,
                }],
            },
            {
                id: 'levelback', title: '回层场景', subtitle: '切到 L1 再退出', intervalMs: 60000,
                frames: [{ id: 'f1', title: 'L1 单帧', level: 1, from: 0, count: 1 }],
                steps: [{
                    index: 0, sceneId: 'levelback', frameId: 'f1', frameTitle: 'L1 单帧', level: 1, kind: 'internal',
                    title: 'L1 一步', note: '切层再退出，验证层级回切', syms: [S1], flow: [], internal: { label: '看' }, intervalMs: 60000,
                }],
            },
            {
                id: 'longnote', title: '长备注场景', subtitle: '窄画布换行', intervalMs: 60000,
                frames: [{ id: 'f2', title: 'L0 长备注', level: 0, from: 0, count: 1 }],
                steps: [{
                    index: 0, sceneId: 'longnote', frameId: 'f2', frameTitle: 'L0 长备注', level: 0, kind: 'flow',
                    title: '长备注', syms: [S1, S2], flow: [[S1, S2]], intervalMs: 60000, note: LONG_NOTE,
                }],
            },
        ],
        issues: [],
    };
    const exitLiftIndex = { [S1]: { 1: 'g1' }, [S2]: { 1: 'g1' }, [S3]: { 1: 'g2' } };
    const exitModelL0 = {
        schema: 'cfiwv-canvas/1',
        level: 0,
        nodes: [
            uxNode(S1, 'one', 1, 'g1', 'G1'),
            uxNode(S2, 'two', 2, 'g1', 'G1'),
            uxNode(S3, 'three', 3, 'g2', 'G2'),
        ],
        edges: [
            { id: 'edge:' + S1 + '->' + S2, from: S1, to: S2, kind: 'manual', label: '调用' },
            { id: 'edge:' + S2 + '->' + S3, from: S2, to: S3, kind: 'manual', label: '转交' },
        ],
        layout: {},
        allGroups: [],
        stats: { nodes: 3, edges: 2, groups: 2, ungrouped: 0 },
        scenes: exitModelScenes,
        liftIndex: exitLiftIndex,
    };
    const exitModelL1 = {
        schema: 'cfiwv-canvas/1',
        level: 1,
        nodes: [
            { sym: 'group:g1', label: 'G1', baseLabel: 'G1', kind: 'group', level: 1, memberCount: 2 },
            { sym: 'group:g2', label: 'G2', baseLabel: 'G2', kind: 'group', level: 1, memberCount: 1 },
        ],
        edges: [{ id: 'agg:group:g1->group:g2', from: 'group:g1', to: 'group:g2', kind: 'manual', label: '1 条' }],
        layout: {},
        allGroups: [],
        stats: { nodes: 2, edges: 1, groups: 2, ungrouped: 0 },
        scenes: exitModelScenes,
        liftIndex: exitLiftIndex,
    };
    // Everything the reader can lose on exit, read back from the rendered DOM.
    const canvasState = () => evaluate(`(function () {
        var viewport = document.querySelector('.react-flow__viewport');
        var m = viewport ? new DOMMatrix(getComputedStyle(viewport).transform) : null;
        var area = document.querySelector('.cf-band-area[data-band="g1"]');
        var tab = document.querySelector('.cf-levels .cf-tab.cf-tab-active');
        var focus = Array.prototype.find.call(document.querySelectorAll('.cf-actions .cf-btn'), function (el) { return el.textContent.trim() === '聚焦'; });
        return {
            x: m ? m.e : null,
            y: m ? m.f : null,
            zoom: m ? m.a : null,
            level: tab ? tab.textContent.trim() : '',
            tabs: Array.prototype.map.call(document.querySelectorAll('.cf-right-tabs .cf-tab'), function (b) {
                return { text: b.textContent.trim(), active: b.classList.contains('cf-tab-active') };
            }),
            selected: Array.prototype.map.call(document.querySelectorAll('.cf-card-selected'), function (el) { return el.getAttribute('data-sym'); }),
            g1Stub: !!document.querySelector('[data-sym="band:g1"]'),
            g1Folded: area ? area.getAttribute('data-folded') : null,
            focusOn: !!(focus && focus.classList.contains('cf-btn-on')),
            sceneCaption: !!document.querySelector('.cf-scene-caption'),
            sceneEdges: document.querySelectorAll('.react-flow__edge.cf-scene-edge').length,
            sceneDimEdges: document.querySelectorAll('.react-flow__edge.cf-scene-dim').length,
            dimCards: Array.prototype.filter.call(document.querySelectorAll('.cf-card-dim'), function (el) { return (el.getAttribute('data-sym') || '').indexOf('band:') !== 0; }).length,
            dimSyms: Array.prototype.map.call(document.querySelectorAll('.cf-card-dim'), function (el) { return el.getAttribute('data-sym'); }),
        };
    })()`);
    const activeTabText = (state) => (state.tabs || []).filter((tab) => tab.active).map((tab) => tab.text).join(',');
    const setLevels = async () => (await messages('setLevel')).map((message) => message.level);
    const nearVp = (sample, viewport, posTol = 1.5, zoomTol = 0.004) => Boolean(sample && viewport) &&
        Math.abs(sample.x - viewport.x) <= posTol &&
        Math.abs(sample.y - viewport.y) <= posTol &&
        Math.abs(sample.zoom - viewport.zoom) <= zoomTol;
    const setFocus = (wantOn) => evaluate(`(function () {
        var b = Array.prototype.find.call(document.querySelectorAll('.cf-actions .cf-btn'), function (el) { return el.textContent.trim() === '聚焦'; });
        if (b && b.classList.contains('cf-btn-on') !== ${wantOn}) b.click();
        return true;
    })()`);
    // Real mouse click on the caption's pause button.
    const pauseByCdp = async () => {
        const button = await rectOf('.cf-scene-caption .cf-btn', 0);
        await clickAt(button.x, button.y, 1);
        await sleep(220);
        return evaluate("(function () { var b = document.querySelector('.cf-scene-caption .cf-btn'); return b ? b.textContent.trim() : ''; })()");
    };
    const startViewportSampler = () => evaluate(`(function () {
        window.__vpSamples = [];
        if (window.__vpTimer) { clearInterval(window.__vpTimer); window.__vpTimer = null; }
        var start = performance.now();
        window.__vpTimer = setInterval(function () {
            var el = document.querySelector('.react-flow__viewport');
            if (!el) return;
            var m = new DOMMatrix(getComputedStyle(el).transform);
            window.__vpSamples.push({ t: performance.now() - start, x: m.e, y: m.f, zoom: m.a });
            if (performance.now() - start > 1600) { clearInterval(window.__vpTimer); window.__vpTimer = null; }
        }, 8);
        return true;
    })()`);

    // Leave the UX2 player opened by the checks above: the first Esc still closes the dock
    // only (existing semantics), the second one exits the scene — and must not rebuild the canvas.
    await pressEscape();
    await waitFor('dock closed before exit-state checks', "!document.querySelector('.cf-bottom-dock')", 3000);
    const sceneAliveAfterDockEsc = await evaluate("!!document.querySelector('.cf-scene-caption')");
    check('Esc 先关图栏、场景还在（语义不变）', sceneAliveAfterDockEsc === true, 'scene=' + sceneAliveAfterDockEsc);
    await pressEscape();
    await waitFor('UX2 player left', "!document.querySelector('.cf-scene-caption')", 3000);
    await sleep(320);

    await post(exitModelL0);
    await waitFor('exit fixture cards', '!!document.querySelector(' + JSON.stringify(cardSel(S3)) + ')', 3000);

    await step('暂停后点「属性」能看到选中函数的属性，切回「方案」仍停在当前步', async () => {
        await clickText('.cf-scene-item-title', '属性场景');
        await waitFor('look scene caption', "!!document.querySelector('.cf-scene-caption')", 3000);
        const pausedLabel = await pauseByCdp();
        await clickText('.cf-right-tabs .cf-tab', '属性');
        await sleep(160);
        const tabState = await evaluate(`(function () {
            return {
                tabs: Array.prototype.map.call(document.querySelectorAll('.cf-right-tabs .cf-tab'), function (b) {
                    return { text: b.textContent.trim(), active: b.classList.contains('cf-tab-active') };
                }),
                inspector: !!document.querySelector('.cf-right-body #inspector'),
                scenes: !!document.querySelector('.cf-right-body .cf-scenes'),
                caption: !!document.querySelector('.cf-scene-caption'),
            };
        })()`);
        const pick = await rectOf(cardSel(S1));
        await clickAt(pick.x, pick.y, 1);
        await sleep(220);
        const inspected = await evaluate(`(function () {
            var el = document.querySelector('.cf-right-body #inspector');
            if (!el) return null;
            return {
                form: !!el.querySelector('[data-form="function"]'),
                hasSym: el.textContent.indexOf(${JSON.stringify(S1)}) >= 0,
                label: (function () { var input = el.querySelector('#inspector-label'); return input ? input.value : ''; })(),
                selected: !!document.querySelector(${JSON.stringify(cardSel(S1) + '.cf-card-selected')}),
                explainButton: !!el.querySelector('.cf-inspector-head button'),
            };
        })()`);
        await clickText('.cf-right-tabs .cf-tab', '方案');
        await sleep(200);
        const playerBack = await evaluate(`(function () {
            var active = document.querySelector('.cf-scene-beat-active');
            var tab = Array.prototype.find.call(document.querySelectorAll('.cf-right-tabs .cf-tab'), function (b) { return b.textContent.trim() === '方案'; });
            return {
                player: !!document.querySelector('.cf-scene-player'),
                beats: document.querySelectorAll('.cf-scene-beat').length,
                activeTitle: active && active.querySelector('.cf-scene-beat-title') ? active.querySelector('.cf-scene-beat-title').textContent : '',
                scenesActive: !!(tab && tab.classList.contains('cf-tab-active')),
            };
        })()`);
        const tabActive = (text) => (tabState.tabs.filter((tab) => tab.text === text).map((tab) => tab.active)[0] === true);
        check(
            '暂停后点「属性」能看到选中函数的属性，切回「方案」仍停在当前步',
            pausedLabel === '▶' &&
                tabActive('属性') && !tabActive('方案') &&
                tabState.inspector && !tabState.scenes && tabState.caption &&
                inspected && inspected.form && inspected.hasSym && inspected.label === 'one' && inspected.selected &&
                inspected.explainButton === false &&
                playerBack.player && playerBack.beats === 1 && playerBack.activeTitle === '看一步' && playerBack.scenesActive,
            JSON.stringify({ pausedLabel, tabState, inspected, playerBack }),
        );
        await clickText('.cf-scene-caption .cf-btn', '退出');
        await waitFor('look scene left', "!document.querySelector('.cf-scene-caption')", 3000);
        await sleep(280);
    });

    await step('场景切层请求在途时退出：补发回切并恢复层/选择/视口', async () => {
        await post(exitModelL0);
        await waitFor('inflight fixture cards', '!!document.querySelector(' + JSON.stringify(cardSel(S3)) + ')', 3000);
        const pick = await rectOf(cardSel(S3));
        await clickAt(pick.x, pick.y, 1);
        await sleep(200);
        const before = await canvasState();
        const levelCount = (await messages('setLevel')).length;
        await clickText('.cf-scene-item-title', '回层场景');
        await waitFor('inflight scene caption', "!!document.querySelector('.cf-scene-caption')", 3000);
        await waitFor('setLevel(1) in flight', '(function () { var list = (window.__msgs || []).filter(function (m) { return m.type === "setLevel"; }); return list.length > ' + levelCount + ' && list[list.length - 1].level === 1; })()', 3000);
        // Exit BEFORE the scene-level model is posted: the request is still in flight.
        await pressEscape();
        await waitFor('inflight caption left', "!document.querySelector('.cf-scene-caption')", 3000);
        // The current model still is L0, so only the in-flight request can reveal that the
        // canvas must be asked for L0 again.
        await waitFor('setLevel back to 0 after exit', `(function () {
            var list = (window.__msgs || []).filter(function (m) { return m.type === 'setLevel'; });
            return list.length > ${levelCount} && list[list.length - 1].level === 0;
        })()`, 3000);
        const levelsMid = await setLevels();
        // The late answer to the scene's request lands first, then the answer to the return.
        await post(exitModelL1);
        await sleep(140);
        await post(exitModelL0);
        await sleep(700);
        const after = await canvasState();
        const levelsEnd = await setLevels();
        const viewOk = nearVp(after, before);
        console.log('in-flight exit DOM evidence: ' + JSON.stringify({
            before: { level: before.level, selected: before.selected, x: before.x, y: before.y, zoom: before.zoom },
            after: { level: after.level, tab: activeTabText(after), selected: after.selected, x: after.x, y: after.y, zoom: after.zoom },
            levelsMid: levelsMid, levelsEnd: levelsEnd, viewOk: viewOk,
        }));
        check(
            '场景切层请求在途时退出：补发回切并恢复层/选择/视口',
            after.level === 'L0 函数' && activeTabText(after) === '方案' &&
                JSON.stringify(after.selected) === JSON.stringify([S3]) && viewOk &&
                !after.sceneCaption && levelsMid[levelsMid.length - 1] === 0 && levelsEnd[levelsEnd.length - 1] === 0,
            JSON.stringify({
                before: { x: before.x, y: before.y, zoom: before.zoom, level: before.level, selected: before.selected },
                after: { x: after.x, y: after.y, zoom: after.zoom, level: after.level, tab: activeTabText(after), selected: after.selected },
                levelsMid: levelsMid, levelsEnd: levelsEnd, viewOk: viewOk,
            }),
        );
    });

    await step('播放→暂停→退出后恢复 level/选中/折叠/视口/focus/右侧 tab，且不残留场景高亮', async () => {
        // Pre-scene state: fold g1, select S3 (inside g2), focus OFF, zoom in a little.
        await post(exitModelL0);
        await waitFor('restore fixture cards', '!!document.querySelector(' + JSON.stringify(cardSel(S3)) + ')', 3000);
        const head = await rectOf(foldHead('g1'));
        await doubleClickAt(head.x, head.y);
        await waitFor('g1 folded before scene', '!!document.querySelector(' + JSON.stringify(cardSel('band:g1')) + ')', 3000);
        // The stub mounts before the fold's viewport animation finishes. Only sample
        // the click coordinates once the target has stopped moving.
        await waitFor('S3 settled after fold', `(async () => {
            const el = document.querySelector(${JSON.stringify(cardSel(S3))});
            if (!el) return false;
            const a = el.getBoundingClientRect();
            await new Promise(resolve => setTimeout(resolve, 120));
            const b = el.getBoundingClientRect();
            return el.isConnected && a.x === b.x && a.y === b.y && a.width === b.width &&
                el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
        })()`, 3000);
        const pick = await rectOf(cardSel(S3));
        await clickAt(pick.x, pick.y, 1);
        await waitFor('S3 selected before scene', '!!document.querySelector(' + JSON.stringify(cardSel(S3) + '.cf-card-selected') + ')', 3000);
        await setFocus(false);
        await sleep(160);
        const canvasRect = await rectOf('.cf-flow');
        await wheel(canvasRect.x, canvasRect.y, -120);
        await sleep(320);
        const before = await canvasState();
        // Enter the L1 scene; the stub host answers setLevel with the L1 model.
        await clickText('.cf-scene-item-title', '回层场景');
        await waitFor('levelback caption', "!!document.querySelector('.cf-scene-caption')", 3000);
        await waitFor('setLevel(1)', '(window.__msgs || []).filter(function (m) { return m.type === "setLevel" && m.level === 1; }).length > 0', 3000);
        await post(exitModelL1);
        await waitFor('scene on L1', "(function () { var tab = document.querySelector('.cf-levels .cf-tab.cf-tab-active'); return !!tab && tab.textContent.trim() === 'L1 构件'; })()", 3000);
        const pausedLabel = await pauseByCdp();
        // Focus ON inside the scene: the exit must restore the pre-scene OFF.
        await setFocus(true);
        await sleep(160);
        const focusInScene = await evaluate("(function () { var b = Array.prototype.find.call(document.querySelectorAll('.cf-actions .cf-btn'), function (el) { return el.textContent.trim() === '聚焦'; }); return !!(b && b.classList.contains('cf-btn-on')); })()");
        await clickText('.cf-right-tabs .cf-tab', '属性');
        await sleep(160);
        const inScene = await canvasState();
        const foldCount = (await messages('setVisibleBands')).length;
        await clickText('.cf-scene-caption .cf-btn', '退出');
        await waitFor('levelback scene left', "!document.querySelector('.cf-scene-caption')", 3000);
        await waitFor('setLevel back to 0', "(function () { var list = (window.__msgs || []).filter(function (m) { return m.type === 'setLevel'; }); return list.length > 0 && list[list.length - 1].level === 0; })()", 3000);
        const prePost = await canvasState();
        // Watch the viewport while the returning model arrives: the auto frame of the old
        // layer must be skipped, so the camera may only jump once — to the saved viewport.
        await startViewportSampler();
        await post(exitModelL0); // first the host's answer to setLevel(0), without the fold
        const visibleAfterExit = await waitFor('fold state written back to the host', `(function () {
            var list = (window.__msgs || []).filter(function (m) { return m.type === 'setVisibleBands'; });
            return list.length > ${foldCount} ? list[list.length - 1].visible : null;
        })()`, 3000);
        // The host persists that fold state (view.json) and echoes it in the next model.
        const echoModel = Object.assign({}, exitModelL0, {
            hiddenBands: ['g1', 'g2'].filter((band) => (visibleAfterExit || []).indexOf(band) < 0),
        });
        await post(echoModel);
        await sleep(650);
        const after = await canvasState();
        const samples = (await evaluate('window.__vpSamples || []')) || [];
        const savedIndex = samples.findIndex((sample) => nearVp(sample, before));
        const preSaved = savedIndex >= 0 ? samples.slice(0, savedIndex) : samples;
        const frameMoves = preSaved.filter((sample) => !nearVp(sample, prePost));
        const noAutoFrame = samples.length >= 10 && savedIndex >= 0 &&
            !nearVp(prePost, before) && frameMoves.length === 0;
        const viewOk = nearVp(after, before);
        const levels = await setLevels();
        const paint = (state) => ({ x: state.x, y: state.y, zoom: state.zoom, level: state.level, tab: activeTabText(state), selected: state.selected, g1Stub: state.g1Stub, g1Folded: state.g1Folded, focusOn: state.focusOn });
        console.log('scene-exit DOM evidence: ' + JSON.stringify({
            before: paint(before),
            inScene: { level: inScene.level, tab: activeTabText(inScene), caption: inScene.sceneCaption, focusOn: inScene.focusOn },
            after: paint(after), dimSyms: after.dimSyms,
            sceneEdges: after.sceneEdges, sceneDimEdges: after.sceneDimEdges,
            pausedLabel: pausedLabel, focusInScene: focusInScene,
            foldWriteBack: visibleAfterExit, setLevels: levels,
            vpSamples: samples.length, savedIndex: savedIndex, frameMoves: frameMoves.length,
            noAutoFrame: noAutoFrame, viewOk: viewOk,
        }));
        check(
            '播放→暂停→退出后恢复 level/选中/折叠/视口/focus/右侧 tab，且不残留场景高亮',
            pausedLabel === '▶' && inScene.level === 'L1 构件' && activeTabText(inScene) === '属性' && inScene.sceneCaption &&
                focusInScene === true &&
                after.level === 'L0 函数' && activeTabText(after) === '方案' &&
                JSON.stringify(after.selected) === JSON.stringify([S3]) && after.focusOn === false &&
                before.dimCards === 0 && !before.focusOn &&
                after.g1Stub && after.g1Folded === 'true' &&
                JSON.stringify(visibleAfterExit) === JSON.stringify(['g2']) &&
                viewOk && noAutoFrame &&
                !after.sceneCaption && after.sceneEdges === 0 && after.sceneDimEdges === 0 && after.dimCards === 0 &&
                levels.indexOf(1) >= 0 && levels[levels.length - 1] === 0,
            JSON.stringify({ before: paint(before), inScene: { level: inScene.level, tab: activeTabText(inScene), focusOn: inScene.focusOn }, after: paint(after), foldWriteBack: visibleAfterExit, viewOk: viewOk, noAutoFrame: noAutoFrame, savedIndex: savedIndex, frameMoves: frameMoves.length, levels: levels }),
        );
    });

    await step('同一层退出：场景中折叠的带恢复为进入前的展开，并回写宿主', async () => {
        await post(exitModelL0);
        await waitFor('same-level fixture cards', '!!document.querySelector(' + JSON.stringify(cardSel(S3)) + ')', 3000);
        await sleep(300);
        const keepPick = await rectOf(cardSel(S3));
        await clickAt(keepPick.x, keepPick.y, 1);
        await sleep(180);
        await clickText('.cf-scene-item-title', '属性场景');
        await waitFor('fold-in-scene caption', "!!document.querySelector('.cf-scene-caption')", 3000);
        // Let the scene's own frame animation finish: clicking during it makes the double
        // click land on a moving target (and the hit test can miss the band head).
        await sleep(620);
        // Fold a band while the scene is open: this is not the pre-scene fold state.
        const head = await rectOf(foldHead('g1'));
        await doubleClickAt(head.x, head.y);
        await waitFor('g1 folded during scene', '!!document.querySelector(' + JSON.stringify(cardSel('band:g1')) + ')', 3000);
        const foldCount = (await messages('setVisibleBands')).length;
        await clickText('.cf-scene-caption .cf-btn', '退出');
        await waitFor('fold-in-scene caption left', "!document.querySelector('.cf-scene-caption')", 3000);
        const visibleAfterExit = await waitFor('scene-fold restored to the host', `(function () {
            var list = (window.__msgs || []).filter(function (m) { return m.type === 'setVisibleBands'; });
            return list.length > ${foldCount} ? list[list.length - 1].visible : null;
        })()`, 3000);
        await sleep(300);
        const after = await canvasState();
        await post(Object.assign({}, exitModelL0, { hiddenBands: ['g1', 'g2'].filter((band) => (visibleAfterExit || []).indexOf(band) < 0) }));
        await sleep(400);
        const echoed = await canvasState();
        console.log('scene-fold restore evidence: ' + JSON.stringify({
            visibleAfterExit: visibleAfterExit,
            after: { stub: after.g1Stub, folded: after.g1Folded, level: after.level, selected: after.selected },
            echoed: { stub: echoed.g1Stub },
        }));
        check(
            '同一层退出：场景中折叠的带恢复为进入前的展开，并回写宿主',
            JSON.stringify(visibleAfterExit) === JSON.stringify(['g1', 'g2']) &&
                !after.g1Stub && after.g1Folded !== 'true' &&
                !echoed.g1Stub && JSON.stringify(after.selected) === JSON.stringify([S3]),
            JSON.stringify({ visibleAfterExit, after: { stub: after.g1Stub, folded: after.g1Folded, level: after.level }, echoed: { stub: echoed.g1Stub } }),
        );
    });

    await step('Esc / ← 列表 / 场景消失三条退出路径都恢复层、选择与视口', async () => {
        await post(exitModelL0);
        await waitFor('paths fixture cards', '!!document.querySelector(' + JSON.stringify(cardSel(S3)) + ')', 3000);
        const pick = await rectOf(cardSel(S3));
        await clickAt(pick.x, pick.y, 1);
        await sleep(180);
        const before = await canvasState();
        const enter = async () => {
            await clickText('.cf-scene-item-title', '属性场景');
            await waitFor('paths scene caption', "!!document.querySelector('.cf-scene-caption')", 3000);
        };
        const settle = async () => {
            await waitFor('paths caption left', "!document.querySelector('.cf-scene-caption')", 3000);
            await sleep(360);
            return canvasState();
        };
        const report = {};
        await enter();
        await pressEscape();
        report.esc = await settle();
        await enter();
        await clickText('.cf-scene-player-title .cf-btn', '← 列表');
        report.back = await settle();
        await enter();
        await post(Object.assign({}, exitModelL0, { scenes: undefined }));
        report.gone = await settle();
        await post(exitModelL0);
        await sleep(200);
        const ok = (state) => Boolean(state) && state.level === 'L0 函数' && activeTabText(state) === '方案' &&
            JSON.stringify(state.selected) === JSON.stringify([S3]) && nearVp(state, before) && !state.sceneCaption;
        check(
            'Esc / ← 列表 / 场景消失三条退出路径都恢复层、选择与视口',
            ok(report.esc) && ok(report.back) && ok(report.gone),
            JSON.stringify({
                esc: { level: report.esc.level, tab: activeTabText(report.esc), selected: report.esc.selected, x: report.esc.x, y: report.esc.y, zoom: report.esc.zoom },
                back: { level: report.back.level, tab: activeTabText(report.back), selected: report.back.selected, x: report.back.x, y: report.back.y, zoom: report.back.zoom },
                gone: { level: report.gone.level, tab: activeTabText(report.gone), selected: report.gone.selected, x: report.gone.x, y: report.gone.y, zoom: report.gone.zoom },
                before: { x: before.x, y: before.y, zoom: before.zoom },
            }),
        );
    });

    // A long note must wrap inside the caption at narrow widths instead of collapsing into a
    // one-character-per-line column, and the transport buttons must stay clickable.
    const captionState = () => evaluate(`(function () {
        var caption = document.querySelector('.cf-scene-caption');
        var note = document.querySelector('.cf-scene-note');
        var canvas = document.querySelector('.cf-canvas');
        if (!caption || !note || !canvas) return { caption: !!caption, note: !!note };
        var c = caption.getBoundingClientRect();
        var n = note.getBoundingClientRect();
        var k = canvas.getBoundingClientRect();
        var line = parseFloat(getComputedStyle(note).lineHeight) || 18;
        var buttons = Array.prototype.map.call(caption.querySelectorAll('.cf-btn'), function (b) {
            var r = b.getBoundingClientRect();
            return { text: b.textContent.trim(), w: r.width, h: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2,
                     inViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
        });
        return {
            caption: true, note: true,
            noteWidth: n.width, noteHeight: n.height, noteLines: n.height / line,
            noteTitle: note.getAttribute('title') || '',
            noteClipped: note.scrollHeight > n.height + 1,
            captionWidth: c.width, captionHeight: c.height, captionLeft: c.left, captionRight: c.right,
            captionBottom: c.bottom, canvasWidth: k.width, canvasBottom: k.bottom,
            insideCanvas: c.left >= k.left - 1 && c.right <= k.right + 1 && c.bottom <= k.bottom + 1,
            buttons: buttons,
        };
    })()`);
    await step('窄画布下场景字幕换行而非竖排，暂停/退出仍可点', async () => {
        await clickText('.cf-scene-item-title', '长备注场景');
        await waitFor('long-note caption', "!!document.querySelector('.cf-scene-caption') && !!document.querySelector('.cf-scene-note')", 3000);
        const readings = {};
        for (const width of [1200, 900, 730]) {
            await setViewport(width);
            await sleep(220);
            readings[width] = await captionState();
        }
        // Pause and exit with real CDP clicks at the narrowest width: the buttons are in the
        // caption's last row and must still be real targets, not covered/clipped.
        const pauseBtn = await rectOf('.cf-scene-caption .cf-btn', 0);
        await clickAt(pauseBtn.x, pauseBtn.y, 1);
        await sleep(220);
        const pausedText = await evaluate("(function () { var b = document.querySelector('.cf-scene-caption .cf-btn'); return b ? b.textContent.trim() : ''; })()");
        const exitBtn = await rectOf('.cf-scene-caption .cf-btn', 1);
        await clickAt(exitBtn.x, exitBtn.y, 1);
        await waitFor('long-note scene left', "!document.querySelector('.cf-scene-caption')", 3000);
        const alive = await evaluate("!!document.querySelector('.cf-scene-caption')");
        await clearViewport();
        await sleep(260);
        const fits = Object.keys(readings).every((width) => {
            const info = readings[width];
            return info.caption && info.note &&
                info.noteWidth > 120 &&
                info.noteLines <= 3.1 &&
                info.noteClipped &&
                info.noteTitle.length > 40 &&
                info.captionHeight <= 160 &&
                info.insideCanvas &&
                info.buttons.length === 2 &&
                info.buttons.every((button) => button.inViewport && button.w > 10 && button.h > 10);
        });
        console.log('caption DOM evidence: ' + JSON.stringify(readings));
        check(
            '窄画布下场景字幕换行而非竖排，暂停/退出仍可点',
            fits && pausedText === '▶' && alive === false,
            JSON.stringify({ readings, pausedText, alive }),
        );
    });

    await freshCanvas('画布和场景');
    await step('协作台：概念映射、路径、设计提案和键盘隔离', async () => {
        await post({ ...exitModelL0, workbench: {
            revision: 'v1', groups: [], functions: [{sym:S3,label:'three',line:5}],
            concepts:[{id:'entry',title:'入口',refs:[S3],reasoning:'先比较输入\n检查边界',conditions:'输入非空',x:10,y:10,width:180,height:80},
                {id:'check',title:'检查',refs:[S3],x:260,y:10,width:180,height:80},
                {id:'audit',title:'复核',refs:['concept:check'],x:260,y:150,width:180,height:80}],
            paths:[{id:'fallback',sym:S3,title:'回退',condition:'定义不存在',steps:[
                {title:'解析',line:5,end:8,state:'未命中'}, {title:'退出',line:9,end:9,state:'返回空'},
            ]}], relations:[], links:[], requirements:[], decisions:[], issues:{errors:[]},
        }});
        await clickCss('[data-action=workbench]');
        await waitFor('concept card', "!!document.querySelector('dialog[open] .wk-node')", 3000);
        // Earlier fixtures can leave S3 selected, which opens its neighbourhood directly.
        if (await evaluate("!!document.querySelector('.cf-work .wk-row button[aria-pressed=true]') && document.querySelector('.cf-work main').innerText.includes('返回总览')")) {
            await clickText('.cf-work button', '返回总览');
        }
        await clickText('.wk-board b', '入口');
        await clickText('.cf-work button', '只看相邻');
        await waitFor('local projection', "document.querySelectorAll('.wk-node').length === 2", 3000);
        check('局部图只列一跳，不带入其他使用者', await evaluate("!document.querySelector('.wk-board').innerText.includes('复核') && document.querySelector('.wk-board').innerText.includes('three')"));
        await clickCss('.wk-board g[role=button] text');
        await evaluate("window.postMessage({type:'selectionCard'},'*')");
        await waitFor('knowledge edge chat',"!!document.querySelector('.cf-chat-status')");
        const knowledge = (await messages('propose')).at(-1);
        check('局部图选引用线无需填表',knowledge.prompt.includes('concept:entry') && knowledge.prompt.includes(S3)
            && await evaluate("!document.querySelector('.wk-card-pane')"));
        await clickText('.cf-chat-status button','结束');
        await clickText('.wk-board b','three');
        await waitFor('follow link', "document.querySelectorAll('.wk-node').length === 3");
        await clickText('.cf-work header button','← 返回');
        await waitFor('local back', "document.querySelectorAll('.wk-node').length === 2");
        check('回到上一个局部视图', await evaluate("document.querySelector('.wk-node[aria-pressed=true]').innerText.includes('入口')"));
        await clickText('.cf-work button', '返回总览');
        await clickText('.cf-work button', '知识库');
        await clickText('.cf-work button', '多处引用');
        await clickCss('.wk-index button');
        await waitFor('reverse references', "document.querySelector('.wk-library').innerText.includes('直接使用 · 2')", 3000);
        check('一个函数反查两张卡和间接引用', await evaluate("document.querySelectorAll('.wk-index button').length === 1 && document.querySelector('.wk-library').innerText.includes('经 检查')"));
        await clickText('.wk-library button', '检查 →');
        await clickText('.wk-library button', '编辑知识卡');
        await waitFor('shared impact', "!!document.querySelector('.wk-impact')", 3000);
        check('修改前显示现有引用影响', await evaluate("document.querySelector('.wk-impact').innerText.includes('复核')"));
        await clickText('.cf-work button', '放弃');
        await clickText('.cf-work button', '知识库');
        await clickText('.wk-library button', 'three →');
        await clickText('.cf-work button', '引用它补卡');
        await waitFor('prefilled selection', "!!document.querySelector('.cf-work [title^=解除引用]')", 3000);
        check('复用引用时预选原函数', await evaluate("document.querySelector('.cf-work [title^=解除引用]').title.endsWith(" + JSON.stringify(S3) + ")"));
        await clickText('.wk-card-pane button', '放弃');
        await clickText('.cf-work button', '看架构');
        await clickText('.cf-work button', 'three →');
        await clickText('.cf-work button', '下一步');
        const result = await evaluate("document.querySelector('.cf-work main').innerText");
        const inspection = (await messages('walkEvidence')).at(-1);
        check('概念映射进入函数分支', result.includes('返回空') && inspection?.id === 'fallback', result);
        check('读代码时看架构保持高亮', await evaluate("document.querySelector('.cf-work .cf-views [aria-pressed=true]')?.textContent === '看架构'"));
        await clickText('.cf-work button', '追问这一处');
        const prompt = (await messages('propose')).at(-1)?.prompt;
        check('提问只针对当前函数和所选阶段', prompt?.includes(S3) && prompt.includes('退出') && !prompt.includes('module 必填'), prompt);
        await clickText('.cf-chat-status button','结束');
        check('对话界面不暴露设计和提案页', await evaluate("!document.querySelector('.cf-work header').innerText.includes('做设计') && !document.querySelector('.cf-work header').innerText.includes('审提案')"));
        await pressEscape();
        await waitFor('workbench closed', "!document.querySelector('dialog[open]')", 3000);
        const acceptsBeforeSelectionDraft = (await messages('acceptProposal')).length;
        await evaluate("window.postMessage({type:'knowledgeSelection',cards:[{title:'引文',reasoning:'3.14159',source:'notes.md:2-2'}]}, '*')");
        await waitFor('selection draft', "!!document.querySelector('.cf-work[open] .wk-box')", 3000);
        check('选区仅生成草稿并带来源', await evaluate("Array.from(document.querySelectorAll('.wk-round .wk-box')).some(t => t.innerText.includes('notes.md:2-2'))") &&
            (await messages('acceptProposal')).length === acceptsBeforeSelectionDraft);
        await clickText('.wk-card-pane button', '放弃');
        await waitFor('selection draft closed', "!document.querySelector('.wk-card-pane')", 3000);
        await clickText('.cf-work header button', '知识库');
        await clickCss('.wk-index button');
        await clickText('.cf-work button','查看推导');
        await clickText('.wk-derive button','下一步');
        await clickText('.wk-derive button','补第 2 步依据');
        const why = (await messages('propose')).at(-1).prompt;
        check('推导追问限定当前步骤和适用条件',why.includes('检查边界') && why.includes('输入非空') && !why.includes('先比较输入'));
        await evaluate("window.postMessage({type:'selectionCard'},'*')");
        await sleep(120);
        const proposal = (await messages('propose')).at(-1);
        let replyId = proposal?.replyId;
        check('快捷键跟随推导步骤，协议不占聊天框', proposal.prompt.includes('检查边界') && !proposal.prompt.includes('先比较输入')
            && proposal.prompt.endsWith('我的需求：') && proposal.prompt.includes(replyId+'.md')
            && proposal.guide.includes(replyId+'.json') && !proposal.prompt.includes('JSON'));
        const replyFromDsh = async items => {
            await evaluate(`window.postMessage({ type:'stepReply', replyId:${JSON.stringify(replyId)}, text:${JSON.stringify(JSON.stringify(items))} }, '*')`);
            await sleep(100);
        };
        const ref = { op:'reference',from:'concept:entry',to:'concept:check' };
        const acceptsBeforeOutOfScope = (await messages('acceptProposal')).length;
        await replyFromDsh([ref,{op:'module',id:'other'}]);
        await waitFor('out-of-scope rejected', "!!document.querySelector('.cf-chat-status[role=alert]')", 3000);
        check('越界提案未进入保存', (await messages('acceptProposal')).length === acceptsBeforeOutOfScope);
        await clickText('.wk-derive button','补第 2 步依据');
        replyId = (await messages('propose')).at(-1).replyId;
        await replyFromDsh([
            {op:'concept',id:'proof',title:'前提',refs:[]},
            {...ref,to:'concept:proof'},
        ]);
        await waitFor('basis review', "document.querySelectorAll('.wk-round .wk-box').length === 2", 3000);
        check('默认只读预览', await evaluate("!document.querySelector('.wk-round input,.wk-round textarea')"));
        await clickText('.wk-round button','修改');
        check('依据卡由协作台补齐布局', await evaluate("Array.from(document.querySelectorAll('.wk-round input[type=number]')).some(t => Number(t.value) > 230)"));
        await clickText('.wk-round button','放弃');
        await clickText('.wk-derive button','补第 2 步依据');
        replyId = (await messages('propose')).at(-1).replyId;
        await replyFromDsh([ref]);
        await waitFor('scoped review', "!!document.querySelector('.wk-round .wk-box')", 3000);
        await evaluate("document.querySelector('.wk-round button.wk-primary').scrollIntoView({block:'center'})");
        await clickText('.wk-round button','采纳这一步');
        const round = (await messages('acceptProposal')).at(-1);
        check('单步采纳不夹带手工草稿', round.scope?.anchor === ref.from && round.actions.length === 1 &&
            round.actions[0].to === ref.to && round.revision === 'v1', JSON.stringify(round));
        await evaluate("window.postMessage({type:'proposalSaved',scoped:true}, '*')");
        await waitFor('back to library', "!!document.querySelector('.wk-library')", 3000);
        await pressEscape();
    });
    await freshCanvas('工作台');
    await step('source search', async () => {
        await post({...uxModel, mapRoot:'demo', workbench:{revision:'docs',groups:[],concepts:[],paths:[],
            relations:[],links:[],functions:uxModel.nodes,requirements:[],decisions:[],issues:{errors:[]}}});
        await waitFor('source mode', "!!document.querySelector('.cf-search-mode')");
        await waitFor('source node visible', "getComputedStyle(document.querySelector('[data-sym=\""+S2+"\"]')).visibility==='visible'");
        await clickCss('[data-sym="'+S2+'"]');
        await waitFor('source target selected', "!!document.querySelector('[data-sym=\""+S2+"\"].cf-card-selected')");
        await clickCss('.cf-search-mode');
        await send('Input.insertText',{text:'上电使能延迟'});
        await waitFor('query', "window.__msgs.some(m=>m.type==='searchSources'&&m.query==='上电使能延迟')");
        const req=(await messages('searchSources')).at(-1);
        const hit={text:'上电使能后至少延迟 20 ms。',source:'test.md:3-4',score:72,revision:'a'.repeat(64)};
        const reply = msg => evaluate('window.postMessage('+JSON.stringify(msg)+",'*')");
        const count=(await messages('acceptProposal')).length;
        await reply({type:'sourceResults',requestId:req.requestId,notices:[],hits:[hit]});
        await waitFor('approximate source', "document.querySelector('.cf-search-item')?.innerText.includes('近似')");
        await clickCss('.cf-search-item');
        await waitFor('quote preview',"!!document.querySelector('.cf-source-preview textarea')");
        await setViewport(760);
        await waitFor('narrow preview', "(()=>{const r=document.querySelector('.cf-search-results').getBoundingClientRect();return r.left>=0 && r.right<=innerWidth;})()");
        await clearViewport();
        await sleep(240);
        await evaluate("(()=>{const el=document.querySelector('.cf-source-preview textarea');el.focus();el.setSelectionRange(5,15);document.dispatchEvent(new Event('selectionchange'));})()");
        await waitFor('selection',"document.querySelector('.cf-source-preview').innerText.includes('已选 10 字')");
        check('预览和摘选不写入',count===(await messages('acceptProposal')).length);
        await clickCss('.cf-source-preview .cf-btn-primary');
        const saved=(await messages('acceptProposal')).at(-1);
        check('确认引用附原始目标、摘录与版本',saved.revision==='docs' && saved.scope?.anchor===S2 &&
            saved.actions[0].reasoning===hit.text.slice(5,15) && saved.actions[0].citation.revision===hit.revision && saved.actions[0].citation.offset===5, JSON.stringify(saved));
        await reply({type:'citationSaved',requestId:saved.citationRequest});
        await waitFor('saved', "!document.querySelector('.cf-source-preview')");
    });
    await step('framework', async () => {
        await post({ ...fixture,
            architectureObjects:[{id:'config',title:'配置管理',kind:'subsystem',scope:'demo',status:'partial'}],
            architectureMemberships:[{object:'config',ref:'group:store'}],
            views:[{id:'arch',kind:'framework',level:2,title:'接入与存储',layout:{grid:[['group:front','group:store']]}}],
            scenes:{schema:'cfiwv-scenes/2',scenes:[{id:'read',title:'读取',steps:[
                {title:'解析',syms:[A],level:0,flow:[],kind:'internal'},
                {title:'读配置',syms:[A,B],level:0,flow:[[A,B]],kind:'flow'},
            ]}]},
            workbench: {
            revision:'layout', concepts:[], groups:[
                {id:'front',level:2,title:'入口',members:['group:io'],description:'接收请求'},
                {id:'io',level:1,title:'输入验证',members:[A]},
                {id:'store',role:'storage',level:2,title:'存储',members:['group:db'],description:'按需读取数据'},
                {id:'db',level:1,title:'读写',members:[B]},
            ], framework:{
                summary:'接收请求并读取配置',
                bands:[{id:'entry',title:'接入层'},{id:'base',title:'基础层'}],
                modules:[{id:'front',title:'入口',band:'entry'},{id:'store',title:'存储',band:'base'}],
                crossPairs:[{from:'front',to:'store',count:2}],
            }, functions:fixture.nodes, paths:[], relations:[{from:'group:front',to:'group:store',flow:'data',label:'读写配置',rationale:'保存设置'},{from:A,to:B,label:'读取配置文件'}], links:[], requirements:[], decisions:[], issues:{errors:[]},
        }});
        await clickCss('[data-action=workbench]');
        await waitFor('framework modules',"document.querySelectorAll('.arch-module').length === 2");
        check('架构首屏收起对象映射，卡片直接显示职责', await evaluate(
            "!!document.querySelector('.cf-abstract-objects:not([open])') && document.querySelector('.arch-purpose')?.innerText === '接收请求'"));
        check('架构显示已标注角色与关系图例', await evaluate(
            "document.querySelector('.arch-role')?.textContent==='存储' && document.querySelector('.arch-key [data-flow=data]')?.innerText==='数据' && !!document.querySelector('.arch-wires g[data-flow=data]')"));
        await clickCss('.cf-abstract-objects summary');
        check('展开后可按名称找到原始映射', await evaluate(
            "document.querySelector('.cf-abstract-objects button[title=\"group:store\"]')?.innerText.includes('存储')"));
        await clickCss('.cf-abstract-objects summary');
        const start = await rectOf('.arch-module');
        check('按项目布局横排模块', (await rectOf('.arch-module',1)).y===start.y);
        await waitFor('measured architecture link', "!!document.querySelector('.arch-edge')");
        await clickCss('.arch-edge');
        check('聚合边显示真实两端与依赖说明',await evaluate("document.querySelector('.cf-tier-info').innerText.includes('读取配置文件')"));
        await clickText('.cf-tier-info button','返回起点');
        await evaluate("const picker=document.querySelector('[aria-label=全景场景]'); picker.value='read'; picker.dispatchEvent(new Event('change',{bubbles:true}))");
        await waitFor('scene step in overview', "document.querySelector('[aria-label=全景步骤]')?.selectedOptions[0]?.textContent.includes('解析')");
        check('模块内部动作不点亮跨模块边',await evaluate("!document.querySelector('.arch-wires g[data-lit=true]')"));
        await clickText('.cf-tier-info button','下一步');
        check('按真实场景点亮跨模块边，保持位置',await evaluate("!!document.querySelector('.arch-wires g[data-lit=true]')") &&
            JSON.stringify(start) === JSON.stringify(await rectOf('.arch-module')));
        await clickText('.cf-tier-info button','定位函数');
        await clickText('.cf-tier-info button','跳转源码 · src/a.ts:2');
        check('场景钻入保持代码符号', (await messages('openLocation')).at(-1)?.sym===B);
        await clickText('.cf-work button','← 返回全景');
        check('返回全景恢复步骤',await evaluate("document.querySelector('[aria-label=全景步骤]').value === '1'"));
        await evaluate("const jumpTo=document.querySelector('[aria-label=全景步骤]'); jumpTo.value='0'; jumpTo.dispatchEvent(new Event('change',{bubbles:true}))");
        await waitFor('jump back in overview', "!document.querySelector('.arch-wires g[data-lit=true]')");
        check('按步骤跳转更新高亮',await evaluate("document.querySelector('.arch-module[aria-pressed=true]').dataset.module==='group:front'"));
        await clickText('.cf-tier-info button','退出演示');
        await clickCss('.arch-module');
        check('没有知识卡时不显示重复的关系图入口', await evaluate("!document.querySelector('.cf-work').innerText.match(/切换到关系图|知识卡与引用/)"));
        check('总览展示项目说明和依赖理由', await evaluate("document.querySelector('.arch-overview').innerText.includes('接收请求并读取配置') && !!document.querySelector('.cf-tier-info button[title=保存设置]')"));
        await clickText('.cf-tier-info button','入口 → 存储 · 读写配置 · 2 条跨模块关系');
        await waitFor('module selected',"document.querySelector('.cf-tier-info b')?.textContent === '存储'");
        await clickText('.cf-tier-info button','展开构件');
        check('架构全景展示对应构件和跨模块跳转',await evaluate("document.querySelector('.arch-components').innerText.includes('读写')"));
        await clickText('.cf-work button','← 返回全景');
        const roll = async dy => {
            const rect = await rectOf(dy>0 ? '.arch-module[aria-pressed=true]' : '.arch-components button');
            await send('Input.dispatchMouseEvent',{type:'mouseWheel', x:rect.x,y:rect.y,deltaX:0,deltaY:dy,modifiers:2});
            await sleep(320);
        };
        await roll(120);
        check('全景 Ctrl 下滚展开选中模块',await evaluate("document.querySelector('.arch-components')?.innerText.includes('读写')"));
        await roll(-120);
        check('全景 Ctrl 上滚恢复模块选中',await evaluate("document.querySelector('.arch-module[aria-pressed=true]')?.dataset.module==='group:store'"));
        await clickText('.cf-tier-info button','只看相邻');
        await waitFor('aggregate neighbours', "document.querySelectorAll('.wk-node').length === 2");
        await clickText('.cf-work button','返回总览');
        await clickText('.cf-tier-info button','只补当前模块');
        const component = (await messages('propose')).at(-1);
        check('框架跳转后提问限定在所选模块',component.prompt.includes('group:store') && component.guide.includes('component 提供'));
        await clickText('.cf-chat-status button','结束');
        await pressEscape();
    });
    await step('选区补卡', async () => {
        await post({...uxModel,workbench:{revision:'card',groups:[],concepts:[],paths:[],relations:uxModel.edges,links:[],
            functions:uxModel.nodes,requirements:[],decisions:[],issues:{errors:[]}}});
        const shortcut = async () => {
            await evaluate("window.postMessage({type:'selectionCard'},'*')");
            await sleep(150);
        };
        const saved = (await messages('acceptProposal')).length;
        await clickCss('[data-sym="'+S1+'"]');
        await clickText('.cf-right-tabs .cf-tab','属性');
        await shortcut();
        const question = (await messages('propose')).at(-1);
        check('快捷键直接准备对话，原图可继续阅读',question.prompt.includes(S1) && !question.prompt.includes(S2)
            && await evaluate("!document.querySelector('dialog[open], .wk-card-pane') && !document.querySelector('.cf-manual').open"));
        await clickCss('.cf-related-scenes button');
        await waitFor('scene jumped',"!!document.querySelector('.cf-scene-beat-active')");
        check('等待回复时不遮住方案字幕', await evaluate("document.querySelector('.cf-scene-caption').getBoundingClientRect().bottom <= document.querySelector('.cf-chat-status').getBoundingClientRect().top"));
        check('从选中节点直达相关步骤并暂停',await evaluate("document.querySelector('.cf-scene-beat-active').innerText.includes('内部一步') && document.querySelector('.cf-scene-player-controls').innerText.includes('播放')"));
        await pressEscape();
        await waitFor('back to selection', "!!document.querySelector('[data-action=selection-card]')");
        check('手写补卡收在编辑区内',await evaluate("!!document.querySelector('details.cf-manual:not([open]) [data-action=selection-card]')"));
        await clickCss('.cf-manual summary');
        await clickCss('[data-action=selection-card]');
        await clickCss('.wk-card-pane input');
        await send('Input.insertText',{text:'请求入口'});
        await clickText('.wk-card-pane button','收起');
        await clickCss('[data-sym="'+S2+'"]');
        await shortcut();
        check('切换选区不会覆盖原卡', await evaluate("document.querySelector('.wk-card-pane input').value==='请求入口' && !document.querySelector('dialog[open]')"));
        await clickText('.wk-card-pane button','保存知识卡');
        const selected = (await messages('acceptProposal')).at(-1);
        check('只提交手写的当前节点卡', selected?.actions.length===1 && selected.actions[0].refs?.join()===S1 && selected.scope.anchor===S1);
        await evaluate("window.postMessage({type:'proposalSaved',scoped:true}, '*')");
        await waitFor('close card',"!document.querySelector('.wk-card-pane')");
        const point = await evaluate(`(() => {
            const line = document.querySelector('.react-flow__edge-path');
            const pos = line.getPointAtLength(line.getTotalLength()/2).matrixTransform(line.getScreenCTM());
            return [pos.x, pos.y];
        })()`);
        await clickAt(...point);
        await shortcut();
        const proposal = (await messages('propose')).at(-1);
        await evaluate("window.postMessage("+JSON.stringify({type:'stepReply',replyId:question.replyId,text:'[]'})+",'*')");
        await sleep(80);
        check('上次对话的迟到回复不会抢占当前选择',await evaluate("!!document.querySelector('.cf-chat-status[role=status]') && !document.querySelector('.wk-card-pane')"));
        check('边仅带入当前方向和两端',proposal.prompt.includes(S1+') → two ('+S2) && !proposal.prompt.includes(S3));
        const item = {op:'concept',id:'read',title:'查询规则',description:'按键读取',refs:[S1,S2]};
        await evaluate("window.postMessage("+JSON.stringify({type:'stepReply',replyId:proposal.replyId,text:JSON.stringify([item])})+",'*')");
        await waitFor('inline suggestion',"document.querySelector('.wk-card-pane')?.innerText.includes('查询规则')");
        await setViewport(880);
        await sleep(450);
        check('窄窗口补卡时两端仍在画布内',await evaluate(`(() => {
            const canvas = document.querySelector('.cf-canvas').getBoundingClientRect();
            return [${JSON.stringify(S1)},${JSON.stringify(S2)}].every(sym => {
                const box = document.querySelector('[data-sym="'+sym+'"]').getBoundingClientRect();
                return box.left >= canvas.left && box.right <= canvas.right;
            });
        })()`));
        await clearViewport();
        await sleep(200);
        check('回传保留画布并等待确认',(await messages('acceptProposal')).length===saved+1);
        await evaluate("document.querySelector('.wk-card-pane button.wk-primary').scrollIntoView({block:'center'})");
        await clickText('.wk-card-pane button','采纳这一步');
        const commit = (await messages('acceptProposal')).at(-1);
        check('两端引用一起提交',commit.scope.to===S2 && commit.actions[0].refs.join()===[S1,S2].join());
        await evaluate("window.postMessage({type:'proposalSaved',scoped:true}, '*')");
        await sleep(200);
    });
    await step('scene question',async()=>{
        await post({...uxModel,workbench:{revision:'question',groups:[],concepts:[],paths:[],relations:[],links:[],
            functions:uxModel.nodes,requirements:[],decisions:[],issues:{errors:[]}}});
        await clickText('.cf-right-tabs .cf-tab','方案');
        await clickCss('.cf-scene-preview button');
        await clickBeat(1);
        await evaluate("const pick=document.querySelector('.cf-beat-ask select');pick.selectedIndex=1;pick.dispatchEvent(new Event('change',{bubbles:true}))");
        const before = (await messages('propose')).length;
        await clickText('.cf-beat-ask button','追问本步');
        const ask = (await messages('propose')).at(-1).prompt;
        check('方案追问保留所选对象与方向，留在当前步骤',ask.includes('两个节点交互') && ask.includes(S2) && !ask.includes(S3) &&
            (await messages('propose')).length===before+1 && await evaluate("!!document.querySelector('.cf-beat-ask') && !document.querySelector('dialog[open]')"));
        await evaluate("window.postMessage({type:'selectionCard'},'*')");
        await sleep(150);
        check('方案快捷键与点击的上下文一致',(await messages('propose')).at(-1).prompt.includes('two ('+S2+')'));
        await evaluate("document.querySelector("+JSON.stringify('[data-sym="'+S3+'"]')+").click()");
        await waitFor('selected third node', "document.querySelector('.react-flow__node.selected')?.innerText.includes('three')");
        await evaluate("window.postMessage({type:'selectionCard'},'*')");
        await sleep(150);
        const selectedAsk = (await messages('propose')).at(-1).prompt;
        check('方案暂停时改选画布对象以新选区为准',selectedAsk.includes(S3) && !selectedAsk.includes('两个节点交互'), selectedAsk.slice(0,260));
        await pressEscape();
    });
    await step('Ctrl+滚轮切层', async () => {
        await setViewport(1320, 850);
        await post(fixture);
        const ctrlWheel = async (deltaY, count = 1) => {
            const {x,y} = await rectOf('.cf-canvas');
            for (let i = 0; i < count; i++) {
                await send('Input.dispatchMouseEvent', {type:'mouseWheel', x, y, deltaX:0, deltaY, modifiers:2});
            }
            await sleep(160);
        };
        const centered = async (sym) => {
            const center = await rectOf('.cf-canvas');
            const n = await rectOf('[data-sym="'+sym+'"].cf-card-selected');
            return Math.abs(center.x-n.x)<4 && Math.abs(center.y-n.y)<4;
        };
        await clickCss('[data-sym="'+B+'"]');
        const start = (await messages('setLevel')).length;
        const before = await evaluate("document.querySelector('.react-flow__viewport').style.transform");
        await ctrlWheel(-120,3);
        const requests = (await messages('setLevel')).slice(start);
        const after = await evaluate("document.querySelector('.react-flow__viewport').style.transform");
        check('Ctrl 上滚只请求上一层，原图不缩放', requests.length===1 && requests[0].level===1 && before===after,JSON.stringify(requests));
        await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
        await startViewportSampler();
        await post({...l1,layout:{'group:g1':{x:2700,y:900},'group:g2':{x:30,y:30}}});
        check('切层短暂过渡到中心',await evaluate("new Set(window.__vpSamples.map(s=>s.zoom.toFixed(3))).size>3"));
        check('上滚选中并居中所属构件',await centered('group:g1'));
        const enters = (await messages('enterGroup')).length;
        await ctrlWheel(120,2);
        const drills = (await messages('enterGroup')).slice(enters);
        check('Ctrl 下滚进入所选构件',drills.length===1 && drills[0].id==='g1');
        const inside = {...fixture,parentGroupId:'g1',layout:{[A]:{x:0,y:0},[B]:{x:880,y:350}}};
        await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
        await startViewportSampler();
        await post(inside);
        check('减少动态效果时直接切层',await evaluate("new Set(window.__vpSamples.map(s=>s.zoom.toFixed(3))).size<=2"));
        await send('Emulation.setEmulatedMedia',{features:[]});
        check('下钻回到原函数并居中',await centered(B));
        await ctrlWheel(120);
        check('函数层下滚不会误打开源码或切层', (await messages('enterGroup')).length===enters+1 && await centered(B));
        const exits = (await messages('leaveGroup')).length;
        await pressEscape();
        check('Esc 返回下钻前的层级',(await messages('leaveGroup')).length===exits+1);
        await post(l1);
        check('退出后组卡仍在中心',await centered('group:g1'));
        await clickText('.cf-levels button','L0 函数');
        await post({...fixture,hiddenBands:['g1']});
        check('层级标签能找回折叠分区中的原函数',await centered(B));

        // A fresh group with two members must not arbitrarily select either one.
        const module = {...l2, nodes:l2.nodes.slice(0,1), edges:[], hiddenBands:[]};
        const parent = module.nodes[0];
        const local = {...l1, parentGroupId:parent.sym.slice(6),
            layout:{'group:g1':{x:40,y:120}, 'group:g2':{x:640,y:120}}};
        await post(module);
        await clickCss('[data-sym="'+parent.sym+'"]');
        await ctrlWheel(120);
        await post(local);
        const left = await rectOf('[data-sym="group:g1"]');
        const right = await rectOf('[data-sym="group:g2"]');
        const center = await rectOf('.cf-canvas');
        check('第一次下钻居中展示两个成员，不代选', Math.abs((left.x+right.x)/2-center.x)<4 &&
            Math.abs(left.y-center.y)<4 && await evaluate("!document.querySelector('.cf-card-selected')"));
        await ctrlWheel(-120);
        check('子图内未选成员时也能上滚回到所属模块',(await messages('setLevel')).at(-1).level===2);
        await post(module);
        check('回到模块层后恢复选中并居中', await centered(parent.sym));
    });
    await step('方案预览切层', async () => {
        await post(exitModelL0);
        await clickText('.cf-right-tabs .cf-tab', '方案');
        await clickText('.cf-scene-item-title', '属性场景');
        await sleep(450);
        const start = (await setLevels()).length;
        await clickText('.cf-levels .cf-tab', 'L1 构件');
        await post(exitModelL1);
        const state = await canvasState();
        check('预览切层后暂停，保留步骤并高亮对应构件', state.sceneCaption &&
            state.dimSyms.includes('group:g2') && !state.dimSyms.includes('group:g1') &&
            (await setLevels()).slice(start).join() === '1' &&
            await evaluate("document.querySelector('.cf-scene-caption .cf-btn').innerText.includes('▶')"), JSON.stringify(state));
        const group = await rectOf(cardSel('group:g1'));
        const before = (await messages('enterGroup')).length;
        await clickAt(group.x,group.y,1);
        await send('Input.dispatchMouseEvent', {type:'mouseWheel', x:group.x, y:group.y, deltaX:0, deltaY:120, modifiers:2});
        await sleep(180);
        check('自由查看时 Ctrl 下滚可进子图', (await messages('enterGroup')).length === before + 1);
        await post({...exitModelL0, parentGroupId:'g1', nodes:exitModelL0.nodes.slice(0,2),edges:exitModelL0.edges.slice(0,1)});
        check('自由查看子图不会自动跳出', (await setLevels()).length === start+1);
        await clickCss('.cf-scene-caption .cf-btn');
        await sleep(120);
        check('继续播放回到对应步骤的完整图层', (await setLevels()).slice(start).join() === '1,0');
        await post(exitModelL0);
        await sleep(100);
        await clickText('.cf-levels .cf-tab', 'L1 构件');
        await post(exitModelL1);
        await pressEscape();
        await sleep(120);
        check('自由查看后退出还原原层', (await setLevels()).slice(start).join() === '1,0,1,0');
        await post(exitModelL0);
    });
    await freshCanvas('场景和切层');
    await step('折叠卡片和标题整体移动', async () => {
        await post(l1);
        const layout = {[S1]:{x:0,y:0}, [S2]:{x:260,y:40}, [S3]:{x:580,y:0}};
        await post({...exitModelL0, layout});
        const move = async (selector, dy) => {
            const from = await rectOf(selector);
            const count = (await messages('saveLayout')).length;
            await dragMouse(from,{x:from.x+30,y:from.y+dy});
            const saved = (await messages('saveLayout')).slice(count);
            const patch = saved[0]?.positions;
            check(selector+' 整体移动只保存真实成员且保持间距',saved.length===1 &&
                Object.keys(patch).length===2 && patch[S1] && patch[S2] &&
                patch[S2].x-patch[S1].x===260 && patch[S2].y-patch[S1].y===40,
                JSON.stringify(saved));
            return patch;
        };
        const head = await rectOf(foldHead('g1'));
        await doubleClickAt(head.x,head.y);
        const patch = await move(cardSel('band:g1'),60);
        const stub = await rectOf(cardSel('band:g1'));
        await doubleClickAt(stub.x,stub.y);
        const first = await rectOf(cardSel(S1));
        check('移动后展开保持新位置',Math.abs(first.x-stub.x)<2 && Math.abs(first.y-stub.y)<2 && patch?.[S1]?.y>0);
        const next = await move(foldHead('g1'),-40);
        check('标题整体移动基于最新坐标',next?.[S1]?.y < patch?.[S1]?.y && next?.[S1]?.x > patch?.[S1]?.x);
        // Also drag a collapsed module (L1) and an authored partition (L2).
        for (const level of [1, 2]) {
            const band = level === 1 ? 'module' : 'layer:feature';
            const grouped = l1.nodes.map(n => ({ ...n, level, ...(level === 1
                ? { band: { id:band, title:'模块' } } : { layer:'feature' }) }));
            await post({...l1, level, nodes:grouped, edges:[],
                layout:{'group:g1':layout[S1],'group:g2':layout[S2]}});
            const title = await rectOf(foldHead(band));
            await doubleClickAt(title.x,title.y);
            const compact = await rectOf(cardSel('band:'+band));
            const start = (await messages('saveLayout')).length;
            await dragMouse(compact,{x:compact.x+40,y:compact.y+32});
            const writes = (await messages('saveLayout')).slice(start);
            const p = writes[0]?.positions;
            check('L'+level+' 折叠后整体移动构件或模块', writes.length === 1 && Object.keys(p).length === 2 &&
                p['group:g1']?.x > 0 && p['group:g2']?.x - p['group:g1']?.x === 260, JSON.stringify(writes));
        }
    });
    await step('选中后沿直接关系读图', async () => {
        await setFocus(true);
        await post(uxModel);
        const roles = () => evaluate("Array.from(document.querySelectorAll('.cf-card'), n=>n.dataset.relation || (n.classList.contains('cf-card-dim')?'dim':'-')).join(',')");
        const transform = () => evaluate("document.querySelector('.react-flow__viewport').style.transform");
        const onLine = async selector => {
            const point = await evaluate(`(() => {
                const path = document.querySelector(${JSON.stringify(selector)});
                const p = path.getPointAtLength(path.getTotalLength()/2).matrixTransform(path.getScreenCTM());
                return [p.x,p.y];
            })()`);
            await clickAt(...point);
            await sleep(240);
        };
        const before = await transform();
        await clickCss('[data-sym="'+S2+'"]');
        check('同时标明直接上游和下游',await roles()==='upstream,selected,downstream',await roles());
        await clickCss('[data-sym="'+S1+'"]');
        check('只突出一跳，其他边保留可选',await roles()==='selected,downstream,dim' &&
            await evaluate("document.querySelectorAll('.react-flow__edge').length===2 && !!document.querySelector('.cf-edge-muted')"),await roles());
        await onLine('.cf-edge-muted .react-flow__edge-path');
        check('淡化的线可以直接改选，标出起点终点',await roles()==='dim,source,target' &&
            await evaluate("!!document.querySelector('.cf-direction') && document.querySelector('.cf-edge-label-related')?.textContent==='转交'"),await roles());
        check('两端和路径已在屏内时不改变视口',before===await transform());
        await setFocus(false);
        await waitFor('恢复全部线条', "!document.querySelector('.cf-edge-muted, .cf-card-dim, .cf-relation')");
        await setFocus(true);
        const { x, y } = await rectOf('.cf-canvas');
        const setZoom = async value => {
            const z = await evaluate("new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).a");
            await wheel(x, y, Math.round(Math.log2(z/value)*500));
            await sleep(200);
        };
        const details = () => evaluate(`(() => {
            const shows = s => !!document.querySelector(s)?.getClientRects().length;
            return [document.querySelector('.cf-canvas').dataset.detail,shows('.cf-card-sub'),shows('.cf-card-meta'),shows('.cf-edge-label-related')].join(',');
        })()`);
        await setZoom(0.65);
        check('中景保留关系并收起文件位置',await details()==='compact,true,false,true',await details());
        await setZoom(0.4);
        check('远景保留节点标题，隐藏副标题与连线标签',await details()==='overview,false,false,false' &&
            await evaluate("!!document.querySelector('.cf-card-label').getClientRects().length"),await details());
        await setZoom(1.1);
        check('放大后自动恢复细节和选中关系',await details()==='full,true,true,true' && await roles()==='dim,source,target',await details());
        await post({...fixture, layout:{[A]:{x:-500,y:0},[B]:{x:1200,y:0}}});
        await clickAt(18,110,1);
        await waitFor('长连线渲染', "!!document.querySelector('.react-flow__edge-path')");
        await onLine('.react-flow__edge-path');
        const visible = await evaluate(`(() => {
            const box = document.querySelector('.cf-canvas').getBoundingClientRect();
            return ['[data-relation=source]','[data-relation=target]','.cf-direction'].every(selector=>{
                const r = document.querySelector(selector)?.getBoundingClientRect();
                return r && r.left>=box.left && r.right<=box.right && r.top>=box.top && r.bottom<=box.bottom;
            });
        })()`);
        check('选中屏外长线后完整展示路径及两端',visible);
    });
    const pageErrors = await evaluate("(document.getElementById('err') || {}).textContent || ''");
    check('页面无运行时错误', pageErrors.trim() === '', pageErrors.trim().slice(0, 200));
} catch (error) {
    check('交互脚本执行', false, error.message);
} finally {
    const failures = results.filter((result) => !result.ok);
    ws.close();
    await dispose({ browser, profile });
    server.close();
    if (failures.length > 0) {
        console.error(`interaction-smoke: FAILED (${failures.length}/${results.length})`);
        process.exit(1);
    }
    console.log(`interaction-smoke: ok (${results.length} checks)`);
}
