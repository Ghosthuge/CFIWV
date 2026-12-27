// media/canvas/main.jsx
// Entry point for the CFIWV relation canvas webview.

import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';

import App from './app.jsx';
import ErrorBoundary from './errorBoundary.jsx';
import { send } from './bridge.js';

const container = document.getElementById('root');
if (!container) {
    throw new Error('canvas webview: #root element missing');
}

const report = (error) => {
    try {
        send({ type: 'error', message: error && error.message ? error.message : String(error) });
    } catch {
        /* the host may be gone; the boundary still renders the fallback */
    }
};

createRoot(container, {
    // React 19: uncaught render errors land here (and are also caught by the boundary below).
    onUncaughtError: (error) => report(error),
}).render(
    <ReactFlowProvider>
        <ErrorBoundary onError={report}>
            <App />
        </ErrorBoundary>
    </ReactFlowProvider>,
);
