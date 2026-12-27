// media/canvas/viewDock.jsx
// The bottom diagram dock: one authored diagram embedded in an in-flow bar under the board.
//
// UX3 replaced the floating window with a dock; UX4 moved that dock from the left column to
// the bottom edge, because a diagram wants width — a left column took it from the picture and
// from the board at the same time. The dock is a flex sibling of `.cf-body`: the board gets
// shorter instead of being overlapped. The diagram itself is still a reading of the SAME
// canvas model: nodes are real syms, so clicking one selects it on the board, and switching
// the dressing (sequence / swimlane / call-flow / framework) never changes the node set.
//
// Collapse (▾) gives the board its height back while keeping the tab; × — or the next
// 「打开图」 — unmounts the dock. The splitter drags the height inside [MIN_DOCK_H, 60vh]
// while the shell reserves the top bar and a CANVAS_MIN_H canvas floor: when the viewport
// cannot host both, the dock folds itself into the thin rail instead of squeezing the canvas.
// The chosen height is remembered in the webview state.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Framework from './framework.jsx';
import ViewSvg from './viewRender.jsx';
import { readViewState, writeViewState } from './bridge.js';
import { DEFAULT_DOCK_H, MIN_DOCK_H, clampDockHeight, dockMaxHeight, dockPlan, dragDockHeight } from './dockLayout.js';

const KIND_LABEL = {
    sequence: '时序图',
    swimlane: '泳道图',
    callflow: '调用流',
    framework: '框架图',
};

export default function ViewDock({
    view,
    authoredViews,
    kinds,
    level,
    focus,
    onClose,
    onOpenAuthoredView,
    onKind,
    onOpenNode,
    onNodeFocus,
    current, onStep, data, selected,
}) {
    const [tab, setTab] = useState('diagram');
    // Framework and swimlane share the same projection but render differently.
    const [activeKind, setActiveKind] = useState(null);
    const [copied, setCopied] = useState(false);
    const [zoom, setZoom] = useState(1);
    // The height the reader chose. The shell clamps it to what the viewport can host and
    // falls back to the rail when even MIN_DOCK_H would eat into the canvas floor.
    const [desiredHeight, setDesiredHeight] = useState(() => {
        const stored = Number(readViewState().dockHeight);
        return Number.isFinite(stored) ? Math.max(MIN_DOCK_H, Math.round(stored)) : DEFAULT_DOCK_H;
    });
    const [collapsedByUser, setCollapsedByUser] = useState(false);
    // Derived, never cached: CDP / VS Code webview can change innerHeight without a usable
    // resize event, and a stale cached viewport made aria-valuemax disagree with the clamp
    // the splitter actually applied. The resize listener only forces a re-render.
    const [, setViewportTick] = useState(0);
    const viewportHeight = window.innerHeight;
    const plan = dockPlan(desiredHeight, viewportHeight);
    const forcedRail = plan.forcedRail;
    const collapsed = collapsedByUser || forcedRail;
    const height = plan.dockHeight;
    const bodyRef = useRef(null);
    const heightRef = useRef(height);
    const dragRef = useRef(null);
    heightRef.current = height;

    // A different picture resets the transient controls; switching the dressing of the
    // same picture keeps the reader's zoom.
    useEffect(() => {
        setTab('diagram');
        setCopied(false);
        setZoom(1);
        setActiveKind(null);
    }, [view && view.title, view && view.viewId]);

    // The host is authoritative for the dressing: once its answer carries a kind, drop the
    // local "requested" marker (the 框架 exception stays visible through `shownKind`).
    useEffect(() => {
        setActiveKind(null);
    }, [view && view.kind]);

    const storeHeight = useCallback((next) => {
        setDesiredHeight(next);
        writeViewState({ ...readViewState(), dockHeight: next });
    }, []);

    const resetHeight = () => {
        storeHeight(clampDockHeight(DEFAULT_DOCK_H, window.innerHeight));
    };

    const startResize = (event) => {
        if (event.button !== 0) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        dragRef.current = { startY: event.clientY, startHeight: heightRef.current };
        document.body.classList.add('cf-dock-dragging');
    };

    // The splitter drag is a window-level gesture (the pointer leaves the 7px handle right
    // away). The height is only persisted on release, so a drag is one state write.
    useEffect(() => {
        const move = (event) => {
            const drag = dragRef.current;
            if (!drag) {
                return;
            }
            const next = dragDockHeight(drag.startHeight, event.clientY - drag.startY, window.innerHeight);
            // Keep the ref in step with the drag: the release handler persists it before
            // the next render would have assigned the state value.
            heightRef.current = next;
            setDesiredHeight(next);
        };
        const finish = () => {
            if (!dragRef.current) {
                return;
            }
            dragRef.current = null;
            document.body.classList.remove('cf-dock-dragging');
            writeViewState({ ...readViewState(), dockHeight: heightRef.current });
        };
        // The viewport is the other input of dockPlan(): shortening the window can force
        // the rail (and growing it brings the dock back) without losing the stored height.
        const onViewportResize = () => setViewportTick((tick) => tick + 1);
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', finish);
        window.addEventListener('resize', onViewportResize);
        return () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', finish);
            window.removeEventListener('pointercancel', finish);
            window.removeEventListener('resize', onViewportResize);
            document.body.classList.remove('cf-dock-dragging');
        };
    }, []);

    const zoomRef = useRef(1);
    zoomRef.current = zoom;
    // Keep normal scrolling for long diagrams. Ctrl/Cmd + wheel zooms at the cursor.
    useEffect(() => {
        const body = bodyRef.current;
        if (!body || !view || !view.spec || tab !== 'diagram') {
            return undefined;
        }
        const handler = (event) => {
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            const previous = zoomRef.current;
            const step = event.deltaY > 0 ? -0.1 : 0.1;
            const next = Math.max(0.3, Math.min(3, Math.round((previous + step) * 100) / 100));
            if (next === previous) {
                return;
            }
            const rect = body.getBoundingClientRect();
            const anchorX = body.scrollLeft + (event.clientX - rect.left);
            const anchorY = body.scrollTop + (event.clientY - rect.top);
            zoomRef.current = next;
            setZoom(next);
            requestAnimationFrame(() => {
                const ratio = next / previous;
                body.scrollLeft = anchorX * ratio - (event.clientX - rect.left);
                body.scrollTop = anchorY * ratio - (event.clientY - rect.top);
            });
        };
        body.addEventListener('wheel', handler, { passive: false });
        return () => body.removeEventListener('wheel', handler);
    }, [view && view.title, view && view.kind, view && view.spec && view.spec.nodes && view.spec.nodes.length, tab, collapsed]);

    if (!view) {
        return null;
    }

    const zoomBy = (delta) => setZoom((z) => Math.max(0.3, Math.min(3, Math.round((z + delta) * 10) / 10)));
    const fitWidth = () => {
        const body = bodyRef.current;
        const svg = body && body.querySelector('svg');
        const natural = svg?.viewBox?.baseVal?.width || body?.querySelector('.cf-framework')?.offsetWidth;
        if (!body || !natural) {
            return;
        }
        setZoom(Math.max(0.3, Math.min(1.5, Math.round(((body.clientWidth - 16) / natural) * 10) / 10)));
    };

    const copy = async () => {
        const text = view.text || '';
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
        } catch {
            setCopied(false);
        }
    };

    // Collapsed: one thin rail keeps the way back (and the way out) visible. A forced
    // rail (viewport too short) cannot be expanded: that would squeeze the canvas again.
    if (collapsed) {
        return (
            <aside
                className="cf-bottom-dock cf-bottom-dock-collapsed"
                data-collapsed="true"
                data-forced={forcedRail ? 'true' : 'false'}
                aria-label={forcedRail ? '底部图栏（窗口太矮，已自动折叠）' : '底部图栏（已折叠）'}
            >
                <button
                    type="button"
                    className="cf-btn cf-dock-expand"
                    onClick={() => setCollapsedByUser(false)}
                    disabled={forcedRail}
                    title={forcedRail ? '窗口太矮：展开会挤压画布，请先放大窗口' : '展开底部图栏'}
                >
                    图
                </button>
                <button type="button" className="cf-btn cf-dock-close" onClick={onClose} title="关闭底部图栏">×</button>
            </aside>
        );
    }

    // The caller decides which dressings make sense for this level (/ step).
    const available = kinds && kinds.length > 0 ? kinds : ['sequence', 'swimlane', 'callflow'];
    const shownKind = activeKind || view.kind;
    const shownLevel = level != null ? level : view.level;
    const nodeCount = view.nodes != null ? view.nodes : view.spec && view.spec.nodes ? view.spec.nodes.length : null;
    const edgeCount = view.edges != null
        ? view.edges
        : view.spec && view.spec.edges ? view.spec.edges.length : null;

    return (
        <aside
            className="cf-bottom-dock"
            style={{ height }}
            aria-label={view.title ? `底部图栏：${view.title}` : '底部图栏'}
        >
            <div className="cf-view-head cf-dock-head">
                <span className="cf-view-title" title={view.title}>{view.title}</span>
                {shownLevel != null ? <span className="cf-view-level">L{shownLevel}</span> : null}
                <span className="cf-view-kind-badge">{KIND_LABEL[shownKind] || shownKind}</span>
                {Array.isArray(authoredViews) && authoredViews.length > 0 && onOpenAuthoredView ? (
                    <select
                        className="cf-view-select"
                        aria-label="选择已保存图"
                        value={view.viewId || ''}
                        onChange={(event) => {
                            onOpenAuthoredView(event.target.value);
                        }}
                    >
                        <option value="">当前场景图</option>
                        {authoredViews.map((item) => (
                            <option key={item.id} value={item.id}>
                                {item.title} · L{item.level} · {item.role === 'architecture' ? '架构' : '视图'}
                            </option>
                        ))}
                    </select>
                ) : null}
                <span className="cf-view-head-gap" />
                {available.map((kind) => (
                    <button
                        key={kind}
                        type="button"
                        data-kind={kind}
                        className={'cf-btn cf-btn-mini cf-dock-kind' + (shownKind === kind ? ' cf-btn-on' : '')}
                        aria-pressed={shownKind === kind}
                        onClick={() => {
                            setActiveKind(kind);
                            if (onKind) {
                                onKind(kind);
                            }
                        }}
                        disabled={!onKind}
                    >
                        {KIND_LABEL[kind] || kind}
                    </button>
                ))}
                <button type="button" className="cf-btn cf-btn-mini" onClick={copy} title="复制 Mermaid 源码">
                    {copied ? '已复制' : '复制'}
                </button>
                <button
                    type="button"
                    className="cf-btn cf-btn-mini cf-dock-collapse"
                    onClick={() => setCollapsedByUser(true)}
                    title="折叠底部图栏（保留标签，把高度还给画布）"
                >
                    ▾
                </button>
                <button type="button" className="cf-btn cf-btn-mini cf-dock-close" onClick={onClose} title="关闭底部图栏">×</button>
            </div>
            <div className="cf-view-tabs">
                <button type="button" className={'cf-tab' + (tab === 'diagram' ? ' cf-tab-active' : '')} onClick={() => setTab('diagram')}>
                    图
                </button>
                <button type="button" className={'cf-tab' + (tab === 'source' ? ' cf-tab-active' : '')} onClick={() => setTab('source')}>
                    Mermaid
                </button>
                <span className="cf-view-zoom" title="滚轮滚动，Ctrl / ⌘ ＋ 滚轮缩放">
                    <button type="button" className="cf-btn cf-btn-mini" onClick={() => zoomBy(-0.2)} title="缩小">−</button>
                    <button type="button" className="cf-btn cf-btn-mini" onClick={() => setZoom(1)} title="原始大小">{Math.round(zoom * 100)}%</button>
                    <button type="button" className="cf-btn cf-btn-mini" onClick={() => zoomBy(0.2)} title="放大">＋</button>
                    <button type="button" className="cf-btn cf-btn-mini" onClick={fitWidth} title="缩放到栏宽">适应</button>
                </span>
                <span className="cf-view-hint">
                    {nodeCount != null ? `${nodeCount} 个节点` : ''}
                    {edgeCount != null ? ` · ${edgeCount} 条边` : ''}
                </span>
            </div>
            <div className="cf-view-body" ref={bodyRef}>
                {tab === 'diagram' && view.spec ? (
                    <div className="cf-view-canvas" style={{ zoom }}>
                        {shownKind === 'framework' ?
                            <Framework data={data} spec={view.spec} select={onNodeFocus} open={onOpenNode}
                                focus={focus ? [...(selected || []).filter(id => focus.includes(id)), ...focus] : selected} /> :
                            <ViewSvg spec={view.spec} onOpenNode={onOpenNode} onNodeFocus={onNodeFocus} focus={focus}
                                current={current} onStep={onStep} />}
                    </div>
                ) : view.spec === undefined && tab === 'diagram' ? (
                    <div className="cf-view-empty">这张图还没有可绘制的节点。</div>
                ) : (
                    <pre className="cf-scene-view-text">{view.text}</pre>
                )}
            </div>
            {(view.issues || []).length > 0 ? (
                <div className="cf-view-issues">
                    {(view.issues || []).slice(0, 4).map((issue, index) => (
                        <div key={index} className={'cf-view-issue ' + (issue.severity === 'error' ? 'cf-view-issue-error' : '')}>
                            {issue.code} {issue.detail}
                        </div>
                    ))}
                </div>
            ) : null}
            <div
                className="cf-dock-resizer"
                role="separator"
                aria-orientation="horizontal"
                aria-label="拖动调整底部图栏高度"
                aria-valuemin={MIN_DOCK_H}
                aria-valuemax={Math.round(dockMaxHeight(viewportHeight))}
                aria-valuenow={Math.round(height)}
                tabIndex={0}
                title="拖动调整高度（双击复位；↑/↓ 微调）"
                onPointerDown={startResize}
                onDoubleClick={resetHeight}
                onKeyDown={(event) => {
                    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
                        return;
                    }
                    event.preventDefault();
                    // The splitter is the dock's top edge: ↑ grows the dock, ↓ shrinks it.
                    storeHeight(clampDockHeight(height + (event.key === 'ArrowUp' ? 20 : -20), viewportHeight));
                }}
            />
        </aside>
    );
}
