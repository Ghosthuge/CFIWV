// media/canvas/bridge.js
// Thin wrapper around the VS Code webview message channel.
//
// The host page either exposes `acquireVsCodeApi()` (real webview) or a mock
// harness may provide its own `window.acquireVsCodeApi`; in a plain browser
// (offline self-test) messages are collected into `window.__msgs` instead.

let api = null;
try {
    if (typeof window.acquireVsCodeApi === 'function') {
        api = window.acquireVsCodeApi();
    }
} catch (err) {
    api = null;
}

/** Post one message to the host (webview -> extension). */
export function send(payload) {
    if (api && typeof api.postMessage === 'function') {
        api.postMessage(payload);
        return;
    }
    if (!window.__msgs) {
        window.__msgs = [];
    }
    window.__msgs.push(payload);
}

/** Webview-local UI state (VS Code keeps it across panel visibility changes). */
export function readViewState() {
    try {
        return api && typeof api.getState === 'function' ? api.getState() || {} : {};
    } catch (err) {
        return {};
    }
}

/** Persist webview-local UI state (best effort: missing API is not an error). */
export function writeViewState(state) {
    try {
        if (api && typeof api.setState === 'function') {
            api.setState(state);
        }
    } catch (err) {
        // A canvas must keep working even when the host refuses to remember a preference.
    }
}

const handlers = new Set();

window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data.type !== 'string') {
        return;
    }
    handlers.forEach((handler) => {
        try {
            handler(data);
        } catch (err) {
            // A broken handler must not take the whole canvas down.
            console.error('[canvas] message handler failed', err);
        }
    });
});

/** Subscribe to host -> webview messages. Returns an unsubscribe function. */
export function onMessage(handler) {
    handlers.add(handler);
    return () => handlers.delete(handler);
}
