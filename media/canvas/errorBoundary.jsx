// media/canvas/errorBoundary.jsx
// A render crash must never blank the whole panel (a TDZ bug once did). Boundaries catch
// render/lifecycle errors only; event handlers and async errors still need try/catch.

import React from 'react';

export default class ErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { error: null };
        this.reset = this.reset.bind(this);
    }

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error) {
        if (typeof this.props.onError === 'function') {
            try {
                this.props.onError(error);
            } catch {
                /* reporting must not crash the boundary */
            }
        }
    }

    /** Re-mount the subtree. A crash is often one bad model, and the next one may be fine. */
    reset() {
        this.setState({ error: null });
    }

    render() {
        if (this.state.error) {
            const message = this.state.error && this.state.error.message
                ? this.state.error.message
                : String(this.state.error);
            return (
                <div className="cf-crash" role="alert">
                    <b>画布渲染出错了</b>
                    <code>{message}</code>
                    <span>错误已写入 canvas-debug.log。</span>
                    <button type="button" className="cf-btn" onClick={this.reset}>
                        重试
                    </button>
                </div>
            );
        }
        return this.props.children;
    }
}
