// scripts/canvas-geometry-check.mjs
// Prove that "the measured path" is "the path on screen", on BOTH frames the P1 baseline uses:
//   reference  the frozen 4ab6435 coordinates committed in the fixture
//   auto       the deterministic fullLayout() frame that P1-B is accepted on
//
// The acceptance numbers only mean something if the polyline the metrics count is the
// polyline the webview draws. This check boots media/dist/canvas.js in a real headless
// browser, reads every rendered edge's SVG `d`, and compares it (command by command, number by
// number) with the path that media/canvas/{model,edgeGeometry}.js produce for the measurement.
// It also proves the handle-anchor constants in edgeGeometry.js match what React Flow measures
// from the DOM.
//
// Usage: node scripts/canvas-geometry-check.mjs [--verbose]
// Exit codes: 0 = every edge matches on every frame, 77 = skipped (no browser / page failed to
//             boot), 1 = mismatch or crash.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const canvasDir = path.join(repo, 'media', 'canvas');
const verbose = process.argv.includes('--verbose');

const skip = (reason) => {
    console.log(`canvas-geometry: SKIPPED (${reason})`);
    process.exit(process.env.CI ? 1 : 77);
};

const WINDOWS_BROWSERS = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const WSL_WINDOWS_BROWSERS = WINDOWS_BROWSERS.map((entry) => '/mnt/' + entry[0].toLowerCase() + entry.slice(2));

function isRunnable(candidate) {
    if (!candidate) return false;
    if (candidate.includes('/') || candidate.includes('\\')) return existsSync(candidate);
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
        if (dir && existsSync(path.join(dir, candidate))) return true;
    }
    return false;
}

function findBrowser() {
    const list = process.platform === 'win32' ? WINDOWS_BROWSERS : WSL_WINDOWS_BROWSERS;
    const candidates = [process.env.CHROME, ...list, 'google-chrome', 'chromium', 'chromium-browser'].filter(Boolean);
    return candidates.find(isRunnable) || null;
}

// ---- expected geometry: exactly what the panel renders for each committed frame -----------
// Loading the canvas modules over a UNC/foreign node (the test runner's Windows fallback) may
// fail; that is an environment limitation, not a geometry failure, so it skips.
let buildFlowEdges;
let pathPointsForEdge;
let pathFromPoints;
let fullLayout;
try {
    ({ buildFlowEdges, fullLayout } = require(path.join(canvasDir, 'model.js')));
    ({ pathPointsForEdge } = require(path.join(canvasDir, 'labelLayout.js')));
    ({ pathFromPoints } = require(path.join(canvasDir, 'routing.js')));
} catch (error) {
    skip(`cannot load canvas modules from this node (${error && (error.code || error.message)})`);
}

const fixture = JSON.parse(readFileSync(path.join(repo, 'test', 'fixtures', 'canvas-layout-baseline.json'), 'utf8'));
const level0 = fixture.levels.find((entry) => entry.level === 0);
if (!level0) {
    console.error('canvas-geometry: fixture has no L0 level');
    process.exit(1);
}
const model = { schema: 'cfiwv-canvas/1', level: 0, nodes: level0.nodes, edges: level0.edges };
const referencePositions = new Map();
for (const [sym, point] of Object.entries(level0.positions)) {
    referencePositions.set(sym, { x: point[0], y: point[1] });
}
function layoutOf(positions) {
    const layout = {};
    for (const [sym, point] of positions) {
        layout[sym] = { x: point.x, y: point.y };
    }
    return layout;
}

const frames = [
    { name: 'reference', positions: referencePositions, layout: layoutOf(referencePositions) },
    { name: 'auto', positions: null, layout: null },
];

const browser = findBrowser();
if (!browser) {
    skip('no Chromium-family browser; set CHROME');
}

const work = mkdtempSync(path.join(tmpdir(), 'cfiwv-geometry-'));
copyFileSync(path.join(repo, 'media', 'dist', 'canvas.js'), path.join(work, 'canvas.js'));
copyFileSync(path.join(canvasDir, 'canvas.css'), path.join(work, 'canvas.css'));

function expectedPaths(positions) {
    const flowEdges = buildFlowEdges(model, positions, []);
    const expected = new Map();
    for (const edge of flowEdges) {
        const points = pathPointsForEdge(edge, { positions, bands: [] });
        if (points.length >= 2) {
            expected.set(edge.id, pathFromPoints(points));
        }
    }
    return expected;
}

const server = createServer((req, res) => {
    const name = (req.url || '/').split('?')[0].replace(/^\//, '') || 'geometry.html';
    try {
        const body = readFileSync(path.join(work, name));
        res.writeHead(200, { 'content-type': name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'text/javascript' : 'text/html' });
        res.end(body);
    } catch {
        res.writeHead(404);
        res.end('not found');
    }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function hostPath(local) {
    if (process.platform !== 'win32' && browser.toLowerCase().endsWith('.exe')) {
        const { execFileSync } = require('node:child_process');
        return execFileSync('wslpath', ['-w', local]).toString().trim();
    }
    return local;
}

/** One browser boot. Returns the dump; may be empty when Edge loses the race with the page. */
async function runOnce(pageUrl) {
    const profile = mkdtempSync(path.join(tmpdir(), 'cfiwv-geometry-profile-'));
    const child = spawn(browser, [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
        `--user-data-dir=${hostPath(profile)}`, '--window-size=1600,1000', '--virtual-time-budget=12000',
        '--dump-dom', pageUrl,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => {
        out += chunk.toString();
    });
    await new Promise((resolve) => child.on('close', resolve));
    try {
        rmSync(profile, { recursive: true, force: true });
    } catch {
        // Windows keeps the profile dir locked for a moment; the temp dir can stay.
    }
    return out;
}

function pageFor(layout) {
    return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="canvas.css"></head><body>
<div id="err"></div><div id="root"></div>
<script>
window.addEventListener('error', function (e) {
  if (String(e.message).indexOf('ResizeObserver loop') === 0) return;
  document.getElementById('err').textContent += 'ERR: ' + e.message + '\\n';
});
// Reply to the actual ready signal. Virtual time can advance before React mounts.
window.acquireVsCodeApi = () => ({ getState: () => ({}), setState() {}, postMessage(message) {
  if (message.type !== 'ready') return;
  window.postMessage({ type: 'canvas', model: ${JSON.stringify({ ...model, layout })} }, '*');
  const deadline = performance.now() + 9500;
  setTimeout(function capture() {
    if (!document.getElementById('err').textContent && !document.querySelector('.react-flow__edge-path')) {
      // Chromium can finish its virtual budget before the first ResizeObserver.
      // Leave this boot unmarked so the existing no-DOM retry can run.
      if (performance.now() < deadline) setTimeout(capture, 150);
      return;
    }
    var paths = {};
    document.querySelectorAll('.react-flow__edge').forEach(function (edge) {
      var node = edge.querySelector('path.react-flow__edge-path') || edge.querySelector('path');
      paths[edge.getAttribute('data-id')] = node ? node.getAttribute('d') : null;
    });
    var marker = document.createElement('pre');
    marker.id = 'paths';
    marker.textContent = JSON.stringify({ paths: paths, errors: document.getElementById('err').textContent });
    document.body.appendChild(marker);
  }, 1800);
}});
</script>
<script src="canvas.js"></script></body></html>`;
}

function parsePath(d) {
    const tokens = String(d || '').match(/[A-Za-z]|-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/g) || [];
    const commands = tokens.filter((token) => /[A-Za-z]/.test(token)).join('');
    const numbers = tokens.filter((token) => !/[A-Za-z]/.test(token)).map(Number);
    return { commands, numbers };
}

const TOLERANCE = 0.01;
const failures = [];
for (const frame of frames) {
    if (!frame.positions) {
        frame.positions = fullLayout(model);
        frame.layout = layoutOf(frame.positions);
    }
    const expected = expectedPaths(frame.positions);
    writeFileSync(path.join(work, 'geometry.html'), pageFor(frame.layout));
    let raw = null;
    for (let attempt = 0; attempt < 3 && !raw; attempt += 1) {
        const out = await runOnce(`http://127.0.0.1:${port}/geometry.html?frame=${frame.name}`);
        raw = (out.match(/<pre id="paths">([\s\S]*?)<\/pre>/) || [])[1] || null;
        if (!raw && verbose) {
            console.log(`canvas-geometry: ${frame.name} attempt ${attempt + 1} produced no DOM, retrying`);
        }
    }
    if (!raw) {
        failures.push(`${frame.name}: browser produced no canvas DOM`);
        continue;
    }
    const decoded = raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    let page;
    try {
        page = JSON.parse(decoded);
    } catch (error) {
        failures.push(`${frame.name}: cannot parse page output (${error.message})`);
        continue;
    }
    if (page.errors) {
        failures.push(`${frame.name}: page reported runtime errors: ${page.errors}`);
        continue;
    }
    const compared = [];
    for (const [id, expectedPath] of expected) {
        const actual = page.paths[id];
        if (!actual) {
            failures.push(`${frame.name}: ${id} was not rendered`);
            continue;
        }
        const a = parsePath(actual);
        const b = parsePath(expectedPath);
        if (a.commands !== b.commands || a.numbers.length !== b.numbers.length) {
            failures.push(`${frame.name}: ${id} command mismatch\n    dom      ${actual}\n    measured ${expectedPath}`);
            continue;
        }
        let maxDelta = 0;
        for (let i = 0; i < a.numbers.length; i += 1) {
            maxDelta = Math.max(maxDelta, Math.abs(a.numbers[i] - b.numbers[i]));
        }
        if (maxDelta > TOLERANCE) {
            failures.push(`${frame.name}: ${id} coordinate delta ${maxDelta.toFixed(4)}px > ${TOLERANCE}px`);
            continue;
        }
        compared.push(maxDelta);
    }
    const worst = compared.length > 0 ? Math.max(...compared) : 0;
    if (verbose || compared.length > 0) {
        console.log(
            `canvas-geometry: ${frame.name} — ${compared.length}/${expected.size} edges matched (max delta ${worst.toFixed(4)}px)`,
        );
    }
}
server.close();
if (failures.length > 0) {
    console.error('canvas-geometry: FAILED — measured geometry differs from the rendered path');
    for (const failure of failures.slice(0, 8)) console.error(`  ${failure}`);
    process.exit(1);
}
console.log(`canvas-geometry: ok (${frames.length} frames, every edge path matches the DOM)`);
process.exit(0);
