// scripts/lib/canvas-harness.mjs
// Shared plumbing for the headless canvas checks (dump-dom smoke + CDP interaction):
// browser discovery, a tiny static server for the temp harness dir, and process cleanup.
// No process.exit here: callers own the exit-code policy (0 ok, 77 skipped, 1 failed).

import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { accessSync, constants, existsSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const WINDOWS_EDGE = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const LINUX_BROWSERS = ['google-chrome', 'chromium', 'chromium-browser'];

/** A bare command name is only usable if it is really on PATH (spawning it would EACCES). */
function isRunnable(candidate) {
    if (candidate.includes('/') || candidate.includes('\\')) {
        return existsSync(candidate);
    }
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
        if (!dir) continue;
        try {
            accessSync(path.join(dir, candidate), constants.X_OK);
            return true;
        } catch {
            // not here
        }
    }
    return false;
}

export function findBrowser({ platform = process.platform, env = process.env } = {}) {
    const candidates = [env.CHROME, ...(platform === 'win32' ? WINDOWS_EDGE : []), ...LINUX_BROWSERS].filter(Boolean);
    return candidates.find((candidate) => isRunnable(candidate)) || null;
}

/** Serve `work` over loopback; resolves to `{ url, port, close }`. */
export async function startServer(work) {
    const server = createServer((req, res) => {
        const name = (req.url || '/').split('?')[0].replace(/^\//, '') || 'harness.html';
        const file = path.join(work, name);
        if (!file.startsWith(work) || !existsSync(file)) {
            res.writeHead(404);
            res.end('not found');
            return;
        }
        res.writeHead(200, {
            'content-type': name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'text/javascript' : 'text/html',
        });
        res.end(readFileSync(file));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    return { url: `http://127.0.0.1:${port}/harness.html`, port, close: () => server.close() };
}

/** An unused loopback port (used for the CDP endpoint). */
export function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const port = server.address().port;
            server.close(() => resolve(port));
        });
    });
}

/** Convert a WSL path to a Windows path when the browser binary is a Windows .exe. */
export function hostPath(local, browser) {
    if (browser && browser.toLowerCase().endsWith('.exe') && process.platform !== 'win32') {
        return execFileSync('wslpath', ['-w', local]).toString().trim();
    }
    return local;
}

/**
 * Best-effort cleanup: kill, wait briefly for exit, then retry the profile directory.
 * Windows Edge keeps its user-data-dir locked for a moment after exit, so EPERM is normal
 * and must not fail the test.
 */
export async function dispose({ browser, profile, waitMs = 4000 } = {}) {
    if (browser && !browser.killed) {
        browser.kill();
        await Promise.race([
            new Promise((resolve) => browser.once('exit', resolve)),
            new Promise((resolve) => setTimeout(resolve, waitMs)),
        ]);
    }
    if (profile) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                rmSync(profile, { recursive: true, force: true });
                break;
            } catch {
                await new Promise((resolve) => setTimeout(resolve, 250));
            }
        }
    }
}

export { spawn };
