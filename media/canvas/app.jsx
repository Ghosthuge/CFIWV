// media/canvas/app.jsx
// Root component: host message loop, React Flow wiring, selection + layout sync.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ReactFlow,
    Background,
    BackgroundVariant,
    ViewportPortal,
    applyNodeChanges,
    applyEdgeChanges,
    useReactFlow,
    useStore,
    getViewportForBounds,
} from '@xyflow/react';

import { onMessage, readViewState, send, writeViewState } from './bridge.js';
import { bandInfoOf, clusterIdOf } from './cluster.js';
import { levelFocus, ownerAt } from './levelNavigation.js';

// Must match src/core/view.ts ALL_HIDDEN: empty allow-list means "all expanded",
// so the webview sends this sentinel when the user folds every band.
const ALL_HIDDEN = '__all-hidden__';
import {
    NODE_H,
    NODE_W,
    applyModelLayout,
    buildFlowEdges,
    buildFlowGraph,
    resolveSelection,
    clusterAreaNodes,
    fullLayout,
    groupIdOf,
    panelBandsOf,
    portPoint,
} from './model.js';
import CanvasNode, { BandAreaNode } from './nodes.jsx';
import TopBar from './topbar.jsx';
import Workbench from './workbench.jsx';
import Inspector from './inspector.jsx';
import BandPanel from './bandPanel.jsx';
import ExplainPanel from './explainPanel.jsx';
import SceneComposer, { useSceneComposer } from './sceneComposer.jsx';
import ScenePanel from './scenePanel.jsx';
import ViewDock from './viewDock.jsx';
import { buildSceneOverview, overviewKindFor, stepIndexOfSym } from '../../src/core/sceneOverview';
import { EDGE_TYPES } from './edgeTypes.jsx';
import { edgePoints } from './edgeGeometry.js';
import SearchBox from './searchBox.jsx';
import { liftBeat, LEVEL_LABEL } from '../../src/core/lift';
import {
    DEFAULT_INTERVAL_MS,
    clampIndex,
    clampInterval,
    frameOfStep,
    fromV1,
    intervalForStep,
    effectiveIntervalMs,
    nextIndex,
    stepAt,
} from '../../src/core/playback';
import { buildLabelLayout } from './labelLayout.js';
import {
    animatedKeysOf,
    decorateRelatedEdges,
    decorateSceneEdges,
    matchesNode,
    matchesLink,
    refreshStepViewRequest,
    selectionScope,
    sceneFlowKeysOf,
    stepViewRequest,
    viewKindsFor,
} from './sceneHighlight.js';

const nodeTypes = { cfNode: CanvasNode, cfBandArea: BandAreaNode };

// React only rerenders when the amount of detail changes, not on every zoom tick.
function detailAt({ transform: [, , zoom] }) {
    return zoom < 0.5 ? 'overview' : zoom < 0.8 ? 'compact' : 'full';
}

function LabelLayer({ labels }) {
    if (!labels.length) {
        return null;
    }
    return labels.map((label) => (
        <div
            key={label.id}
            className={
                'cf-edge-label'
                + (label.dimmed ? ' cf-edge-label-dim' : '')
                + (label.related ? ' cf-edge-label-related' : '')
                + (label.id.startsWith('aggregate:') ? ' cf-edge-label-bundle' : '')
            }
            style={{ left: label.x + label.width / 2, top: label.y + label.height / 2 }}
        >
            {label.text}
        </div>
    ));
}

function pointFromEvent(event) {
    if (!event) {
        return null;
    }
    if (typeof event.clientX === 'number') {
        return { x: event.clientX, y: event.clientY };
    }
    const touch = event.changedTouches && event.changedTouches[0];
    if (touch && typeof touch.clientX === 'number') {
        return { x: touch.clientX, y: touch.clientY };
    }
    return null;
}

// Bottom caption while a scene plays: level, frame, step, kind, note, progress + transport.
function SceneCaption({ step, frame, scene, index, playing, notice, onToggle, onExit }) {
    if (!step) {
        return null;
    }
    const levelText = LEVEL_LABEL[step.level] || `L${step.level}`;
    return (
        <div className="cf-scene-caption" role="status">
            <b className="cf-scene-level">{levelText}</b>
            {frame && frame.title ? <b className="cf-scene-frame">{frame.title}</b> : null}
            <b className="cf-scene-step-title">{step.title}</b>
            <span className={'cf-scene-kind cf-scene-kind-' + step.kind}>
                {step.kind === 'internal' ? '内部工作' : '交互'}
            </span>
            {step.internal ? (
                <em>
                    {step.internal.label || '内部'}
                    {step.internal.count != null ? ` · ${step.internal.count}` : ''}
                </em>
            ) : null}
            {step.note ? (
                <span className="cf-scene-note" title={step.note}>
                    {step.note}
                </span>
            ) : null}
            {notice ? <b className="cf-scene-warn">{notice}</b> : null}
            <em className="cf-scene-progress">
                {index + 1}/{scene ? scene.steps.length : 0}
            </em>
            <button type="button" className="cf-btn cf-btn-mini" onClick={onToggle}>
                {playing ? '⏸' : '▶'}
            </button>
            <button type="button" className="cf-btn cf-btn-mini" onClick={onExit}>
                退出
            </button>
        </div>
    );
}

// No model within this window means the host is not talking to this webview.
const CONNECT_GUARD_MS = 6000;

function motionDuration(ms) {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms;
}

export default function App() {
    const rf = useReactFlow();
    const detail = useStore(detailAt);

    const [model, setModel] = useState(null);
    const [activeScope, setActiveScope] = useState(() => readViewState().architectureScope || '');
    const availableScopes = model?.architectures || [];
    useEffect(() => {
        if (!availableScopes.length) { setActiveScope(''); return; }
        setActiveScope(current => availableScopes.some(item => item.id === current) ? current : availableScopes[0].id);
    }, [model?.architectures]);
    useEffect(() => {
        if (activeScope) writeViewState({ ...readViewState(), architectureScope: activeScope });
    }, [activeScope]);
    const scopedViews = (model?.views || []).filter(view => !view.scope || !activeScope || view.scope === activeScope);
    const [work, setWork] = useState(null);
    const [cardRequest, requestCard] = useState(null);
    const sceneFocus = useRef(null);
    const selectOnly = useCallback((nodeId, edgeId) => {
        const nodeIds = nodeId ? [nodeId] : [];
        selectedRef.current = new Set(nodeIds);
        setSelection({ nodeIds, edgeIds: edgeId ? [edgeId] : [] });
        setNodes(current => current.map(node => ({ ...node, selected: node.id === nodeId })));
        setEdges(current => current.map(edge => ({ ...edge, selected: edge.id === edgeId })));
    }, []);

    const startCard = useCallback((target = false) => {
        setScenePlayer(current => current && ({ ...current, playing:false }));
        const options = typeof target === 'object' && target ? { ...target } : { manual: target === true };
        if (options.deep && !options.context) {
            options.context = '请围绕当前对象做详细说明，覆盖职责、边界、关键路径、证据和未知项。只回答当前对象，不扩展整张图，也不要直接修改地图。';
        }
        requestCard(options);
    }, []);
    const [nodes, setNodes] = useState([]);
    const [edges, setEdges] = useState([]);
    const [selection, setSelection] = useState({ nodeIds: [], edgeIds: [] });
    const [focusOn, setFocusOn] = useState(true);
    // The host owns undo/redo. It arrives either inside a model or, after an edit it already
    // posted a model for, as a standalone `history` message — so an edit never costs a second
    // full model rebuild just to flip two buttons.
    const [history, setHistory] = useState({ undo: false, redo: false });
    const [highlight, setHighlight] = useState({ syms: [] });
    const [hiddenBands, setHiddenBands] = useState([]);
    // L2 opens as band partitions (legacy host / feature / support, or the authored `bands:`):
    // one panel per band with its module summary cards and one aggregated link per band pair.
    // 展开全部边 restores the full module wiring. The choice is a saved preference owned by the host
    // (model.viewCompact <-> .cfiwv/local/view.json), so a canvas/VS Code restart keeps it.
    const [l2Compact, setL2Compact] = useState(true);
    const l2CompactRef = useRef(l2Compact);
    l2CompactRef.current = l2Compact;
    const [flowing, setFlowing] = useState(false);
    const [explainState, setExplainState] = useState(null);
    const [explainHighlight, setExplainHighlight] = useState(null);
    const [rightTab, setRightTab] = useState('inspector');
    const [sceneQuery, setSceneQuery] = useState('');
    const [rightClosed, setRightClosed] = useState(false);
    const [scenePlayer, setScenePlayer] = useState(null);
    // The 内容 panel is collapsible, remembered in the webview state, and folds itself away
    // while a scene plays so the picture is not covered by a band list.
    const [bandPanelCollapsed, setBandPanelCollapsed] = useState(() => readViewState().bandPanelCollapsed === true);
    const bandPanelCollapsedRef = useRef(bandPanelCollapsed);
    bandPanelCollapsedRef.current = bandPanelCollapsed;
    const bandPanelPreSceneRef = useRef(false);
    const rightTabRef = useRef(rightTab);
    rightTabRef.current = rightTab;
    const hiddenBandsRef = useRef(hiddenBands);
    hiddenBandsRef.current = hiddenBands;
    const focusOnRef = useRef(focusOn);
    focusOnRef.current = focusOn;
    // What the reader had before a scene started: leaving a scene puts the canvas back
    // instead of rebuilding a fresh view (level, selection, folded bands, camera, tab).
    const sceneSnapshotRef = useRef(null);
    // A camera restore that is waiting for the pre-scene level's model to arrive.
    const sceneRestoreRef = useRef(null);
    const [sceneRestore, setSceneRestore] = useState(null);
    // Layer the scene last asked the host for (a step on another layer); used by exitScene to
    // notice a request that is still in flight when the reader leaves.
    const levelAskedRef = useRef(null);
    const manualRequest = useRef(null);
    const inScene = Boolean(scenePlayer);
    const browsing = Boolean(scenePlayer?.browsing);
    const pauseForBrowsing = useCallback(() => {
        setScenePlayer(current => current && { ...current, playing: false, browsing: true });
    }, []);
    const manualNavigation = useCallback((message) => {
        if (sceneSnapshotRef.current) {
            pauseForBrowsing();
            // Exit must also undo a click whose model hasn't arrived yet.
            manualRequest.current = modelRef.current;
        }
        send(message);
    }, [pauseForBrowsing]);
    const enterGroup = useCallback(id => manualNavigation({ type: 'enterGroup', id }), [manualNavigation]);
    // null = follow the scene file's own interval; a number overrides it for this session.
    const [sceneIntervalSec, setSceneIntervalSec] = useState(null);
    /** Mermaid text for the current step's projection (host computes it). */
    const [viewText, setViewText] = useState(null);
    // While a scene plays, the dock shows the WHOLE scene at the current layer and only
    // moves the focus when the player steps (sceneOverview.ts builds that projection in
    // the webview, so the picture and its layout survive a step change). `viewText` stays
    // reserved for pictures the host pushes (本帧生成图 / an authored view opened by id).
    const [sceneViewOpen, setSceneViewOpen] = useState(false);
    const [sceneViewKind, setSceneViewKind] = useState(null);
    const sceneViewOpenRef = useRef(sceneViewOpen);
    sceneViewOpenRef.current = sceneViewOpen;
    const [sceneSingleStep, setSceneSingleStep] = useState(false);
    /** No model yet / host went away: show a reconnect card instead of an empty board. */
    const [connectLost, setConnectLost] = useState(false);
    const connectGuardRef = useRef(null);
    const [sceneNotice, setSceneNotice] = useState(null);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    /** 右键菜单：{ kind: 'pane' | 'node' | 'edge', x, y, node?, edge? }（x/y 相对 .cf-canvas） */
    const [ctxMenu, setCtxMenu] = useState(null);

    const modelRef = useRef(null);
    const nodesRef = useRef(nodes);
    const edgesRef = useRef(edges);
    const selectionRef = useRef(selection);
    const effectiveHiddenRef = useRef([]);
    const positionsRef = useRef(new Map());

    const savedRef = useRef({});
    const selectedRef = useRef(new Set());
    const canvasRef = useRef(null);
    const ctxMenuRef = useRef(null);

    /** Frame a set of symbols from stored coordinates (no dependency on node measurement). */
    const frameSyms = useCallback((syms, duration = 300, minZoom = 0.55, origin) => {
        const element = canvasRef.current;
        const visible = new Map();
        for (const node of nodesRef.current) {
            for (const id of node.data.node?.foldedSyms || []) visible.set(id,node.position);
        }
        const points = (syms || [])
            .map((sym) => visible.get(sym) || positionsRef.current.get(sym))
            .filter((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y));
        if (!element || points.length === 0) {
            return;
        }
        const width = element.clientWidth || 800;
        const height = element.clientHeight || 600;
        const minX = Math.min(...points.map((point) => point.x));
        const minY = Math.min(...points.map((point) => point.y));
        const maxX = Math.max(...points.map((point) => point.x)) + NODE_W;
        const maxY = Math.max(...points.map((point) => point.y)) + NODE_H;
        const boxW = Math.max(maxX - minX, 240);
        const boxH = Math.max(maxY - minY, 140);
        // Clamp the lower bound: a beat whose nodes are spread across the canvas must not
        // zoom out into unreadable dots (that reads as "nothing changed").
        const zoom = Math.min(1.25, Math.max(minZoom, Math.min((width - 200) / boxW, (height - 160) / boxH)));
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        try {
            const ms = motionDuration(duration);
            if (ms && origin) {
                // Layers have independent coordinates. Start at the old card's
                // screen position rather than panning across unrelated layouts.
                const z = Math.max(0.2, zoom * origin.scale);
                void rf.setViewport({ x: origin.x - cx * z, y: origin.y - cy * z, zoom: z });
            }
            void rf.setViewport({ x: width / 2 - cx * zoom, y: height / 2 - cy * zoom, zoom },
                { duration: ms, interpolate: origin ? 'linear' : 'smooth' });
        } catch {
            /* viewport not ready yet; the next beat will retry */
        }
    }, [rf]);
    const didFitRef = useRef(false);
    const bandDrag = useRef(null);
    const connectStartRef = useRef(null);
    const dragFromRef = useRef(null);

    nodesRef.current = nodes;
    edgesRef.current = edges;
    selectionRef.current = selection;

    // ---------------------------------------------------------------- host I/O

    useEffect(() => {
        send({ type: 'ready' });
        connectGuardRef.current = setTimeout(() => setConnectLost(true), CONNECT_GUARD_MS);
        return () => {
            if (connectGuardRef.current) {
                clearTimeout(connectGuardRef.current);
                connectGuardRef.current = null;
            }
        };
    }, []);

    const resolved = useMemo(() => resolveSelection(nodes, edges, selection), [nodes, edges, selection]);

    // The host owns the MCP hand-off: it writes `.cfiwv/local/ai-selection.json` and
    // `~/.cfiwv/ai-selection.json` (throttled 150 ms) so the DSH MCP server knows which node
    // the reader is pointing at. Every selection change is forwarded; the host coalesces.
    useEffect(() => {
        send({ type: 'selectionChanged', ...resolved.source });
    }, [selection]);

    useEffect(
        () =>
            onMessage((message) => {
                if (message.type === 'selectionCard') {
                    startCard();
                    return;
                }
                if (message.type === 'knowledgeSelection' && message.cards?.length) {
                    setScenePlayer(current => current && ({ ...current, playing:false }));
                    // Imported cards enter the same inline AI confirmation surface.
                    setWork({ tab:'map', cards:message.cards });
                    return;
                }
                if (message.type === 'canvas') {
                    if (connectGuardRef.current) {
                        clearTimeout(connectGuardRef.current);
                        connectGuardRef.current = null;
                    }
                    setConnectLost(false);
                    if (message.model && message.model.schema === 'cfiwv-canvas/1') {
                        const previous = modelRef.current;
                        if (previous && (previous.level !== message.model.level || previous.parentGroupId !== message.model.parentGroupId)) {
                            // Explain steps and scenes are L0 symbols: on another level they
                            // would dim the whole canvas and describe a hidden graph.
                            setExplainState(null);
                            setExplainHighlight(null);
                            // The scene player survives a level change: the next model
                            // carries a fresh liftIndex and the beat is re-projected.
                        }
                        setHiddenBands(message.model.hiddenBands || []);
                        setModel(message.model);
                        setHistory(
                            message.model.history
                                ? { undo: message.model.history.undo === true, redo: message.model.history.redo === true }
                                : { undo: false, redo: false },
                        );
                    }
                    return;
                }
                if (message.type === 'history') {
                    setHistory({ undo: message.undo === true, redo: message.redo === true });
                    return;
                }
                if (message.type === 'selection') {
                    const syms = Array.isArray(message.syms) ? message.syms : [];
                    const wanted = new Set(syms);
                    selectedRef.current = wanted;
                    setNodes((current) => current.map((node) => ({ ...node, selected: wanted.has(node.id) })));
                    setSelection({ nodeIds: syms.slice(), edgeIds: [] });
                    return;
                }
                if (message.type === 'viewText') {
                    // A host-pushed picture (an authored view / 本帧生成图) takes the dock over
                    // from the scene overview; closing it brings the overview back. Only a
                    // picture the reader asked for can arrive here, so the takeover is safe.
                    setSceneViewOpen(false);
                    setViewText(message);
                    return;
                }
                if (message.type === 'explainResult') {
                    setExplainState(message.result ? { result: message.result, index: 0 } : null);
                    return;
                }
                if (message.type === 'explainCandidates') {
                    setExplainState({
                        candidates: Array.isArray(message.candidates) ? message.candidates : [],
                        query: typeof message.query === 'string' ? message.query : '',
                    });
                    return;
                }
                if (message.type === 'explainHighlight') {
                    setExplainHighlight({
                        syms: Array.isArray(message.syms) ? message.syms : [],
                        bands: Array.isArray(message.bands) ? message.bands : [],
                    });
                    return;
                }
                if (message.type === 'highlight') {
                    setHighlight({ syms: Array.isArray(message.syms) ? message.syms : [] });
                    return;
                }
                if (message.type === 'status') {
                    setStatus(typeof message.text === 'string' ? message.text : '');
                    return;
                }
                if (message.type === 'error') {
                    setError(typeof message.message === 'string' ? message.message : '出错了');
                }
            }),
        [],
    );

    // Explain highlights one step; if that step lives in a folded band, expand it for the
    // moment (derived value, so leaving explain restores the user's fold state for free).
    const effectiveHidden = useMemo(() => {
        const expand = explainHighlight ? explainHighlight.bands : [];
        return hiddenBands.filter((id) => !expand.includes(id));
    }, [hiddenBands, explainHighlight]);
    effectiveHiddenRef.current = effectiveHidden;

    const branchRef = useRef(new Map());
    const frameRequest = useRef(0);

    // Apply the full model: rebuild nodes/edges but never move coordinates that
    // are already known locally.
    useEffect(() => {
        if (!model) {
            return;
        }
        const previous = modelRef.current;
        if (previous !== model) manualRequest.current = null;
        const switching = previous && (previous.level !== model.level || previous.parentGroupId !== model.parentGroupId);
        const navigate = switching && (!inScene || browsing) && !sceneRestoreRef.current;
        let focus = [];
        let origin;
        let hidden = effectiveHidden;
        if (navigate) {
            const ids = selectionRef.current.nodeIds;
            focus = levelFocus(previous, model, ids.length === 1 ? ids[0] : null, branchRef.current);
            if (browsing && !focus.length && sceneSyms) focus = [...sceneSyms];
            const card = ids.length === 1 && positionsRef.current.get(ids[0]);
            if (card && focus.length) {
                const { x, y, zoom } = rf.getViewport();
                origin = {
                    x: x + (card.x + NODE_W / 2) * zoom,
                    y: y + (card.y + NODE_H / 2) * zoom,
                    scale: model.level < previous.level ? 0.86 : 1.12,
                };
            }
            selectedRef.current = new Set(focus.length === 1 ? focus : []);
            const focused = new Set(focus);
            const reveal = new Set(model.nodes.filter(n => focused.has(n.sym)).map(n => bandInfoOf(n)?.id));
            hidden = effectiveHidden.filter(id => !reveal.has(id));
            if (hidden.length !== effectiveHidden.length) {
                setHiddenBands(hidden);
                const visible = panelBandsOf(model).map(b => b.id).filter(id => !hidden.includes(id));
                send({ type:'setVisibleBands', visible });
            }
        }
        modelRef.current = model;
        for (const node of nodesRef.current) {
            positionsRef.current.set(node.id, node.position);
        }
        // A local fold must not replay stale host positions after a drag.
        if (previous !== model) {
            // Undo may remove a member's first saved coordinate altogether.
            for (const sym of Object.keys(savedRef.current)) {
                if (!model.layout?.[sym]) positionsRef.current.delete(sym);
            }
            applyModelLayout(model, positionsRef.current);
            savedRef.current = { ...model.layout };
        }
        const { nodes: nextNodes, edges: nextEdges } = buildFlowGraph(
            model, positionsRef.current, selectedRef.current, hidden, { compactL2: l2Compact },
        );
        if (previous && !switching && model.mapRoot === previous.mapRoot && selectionRef.current.edgeIds.length) {
            for (const edge of nextEdges) edge.selected = selectionRef.current.edgeIds.includes(edge.id);
        }
        setNodes(nextNodes);
        setEdges(nextEdges);
        const keepSelected = new Set(nextNodes.filter((node) => node.selected).map((node) => node.id));
        selectedRef.current = keepSelected;
        setSelection({
            nodeIds: Array.from(keepSelected),
            edgeIds: nextEdges.filter((edge) => edge.selected).map((edge) => edge.id),
        });
        if (navigate) {
            cancelAnimationFrame(frameRequest.current);
            const syms = focus.length ? focus : nextNodes.map(node => node.id);
            frameRequest.current = requestAnimationFrame(() => {
                if (!sceneRestoreRef.current && (!sceneSnapshotRef.current || browsing)) frameSyms(syms, origin ? 190 : 0, 0.2, origin);
            });
        }
    }, [model, effectiveHidden.join('|'), rf, l2Compact]);

    useEffect(() => () => cancelAnimationFrame(frameRequest.current), []);

    // The host also owns the persisted L2 view mode (view.json); mirror it the same way.
    useEffect(() => {
        if (!model) {
            return;
        }
        setL2Compact(model.viewCompact !== false);
    }, [model]);

    /**
     * Bands at the current level. `panelBandsOf` seeds the host-sent L2 bands only at L2
     * (display order + colours + empty bands) and always adds the bands the nodes draw;
     * L0/L1 therefore list only their own block/module bands (MF1).
     */
    const bands = useMemo(() => panelBandsOf(model), [model]);

    const toggleBand = useCallback(
        (bandId) => {
            const next = hiddenBands.includes(bandId)
                ? hiddenBands.filter((id) => id !== bandId)
                : hiddenBands.concat([bandId]);
            setHiddenBands(next);
            const visible = bands.filter((band) => !next.includes(band.id)).map((band) => band.id);
            // Folding the last band has no empty-list encoding (empty means expanded),
            // so send the all-hidden sentinel the host understands.
            send({ type: 'setVisibleBands', visible: visible.length > 0 ? visible : [ALL_HIDDEN] });
        },
        [bands, hiddenBands],
    );

    const expandAll = useCallback(() => {
        setHiddenBands([]);
        send({ type: 'setVisibleBands', visible: [] });
    }, []);

    useEffect(() => {
        writeViewState({ ...readViewState(), bandPanelCollapsed });
    }, [bandPanelCollapsed]);

    const wasInSceneRef = useRef(false);
    useEffect(() => {
        if (wasInSceneRef.current === inScene) {
            return;
        }
        wasInSceneRef.current = inScene;
        if (inScene) {
            // Remember what the reader had, then get the band list out of the way.
            bandPanelPreSceneRef.current = bandPanelCollapsedRef.current;
            setBandPanelCollapsed(true);
        } else {
            setBandPanelCollapsed(bandPanelPreSceneRef.current);
        }
    }, [inScene]);

    /** One click restores the old full-expand L2 view (all modules + all module edges). */
    const toggleL2View = useCallback(() => {
        const next = !l2CompactRef.current;
        setL2Compact(next);
        // Persist the choice through the host: it writes view.json and re-posts model.viewCompact,
        // so the next open (or a restarted VS Code) shows the same picture.
        send({ type: 'setCompactView', compact: next });
        expandAll();
    }, [expandAll]);

    useEffect(() => {
        if (!error) {
            return undefined;
        }
        const timer = setTimeout(() => setError(''), 5000);
        return () => clearTimeout(timer);
    }, [error]);

    // Fit exactly once, on the first non-empty model.
    useEffect(() => {
        if (didFitRef.current || nodes.length === 0) {
            return undefined;
        }
        didFitRef.current = true;
        const timer = setTimeout(() => {
            try {
                rf.fitView({ padding: 0.18 });
            } catch (err) {
                /* canvas not measured yet; harmless */
            }
        }, 80);
        return () => clearTimeout(timer);
    }, [nodes.length, rf]);

    // Opening the editor or narrowing the window can put an endpoint behind
    // the sidebar. Only move the camera if the selected objects are clipped.
    const keepVisible = useCallback(({anchor,to}) => {
        const canvas = canvasRef.current;
        if (!canvas || !anchor) return;
        const ids = [...new Set([anchor,to].filter(Boolean))];
        const observer = new ResizeObserver(() => {
            const visible = ids.map(id => rf.getNode(id));
            if (!canvas.clientWidth || !canvas.clientHeight || visible.some(n => !n || n.hidden)) return;
            const box = rf.getNodesBounds(ids);
            const {x,y,zoom} = rf.getViewport();
            if (x + zoom * box.x < 0 || y + zoom * box.y < 0 ||
                x + zoom * (box.x+box.width) > canvas.clientWidth || y + zoom * (box.y+box.height) > canvas.clientHeight) {
                void rf.fitView({nodes:visible, padding:0.18, maxZoom:zoom});
            }
        });
        observer.observe(canvas);
        return () => observer.disconnect();
    }, [rf]);

    // ------------------------------------------------------------- flow events

    const onNodesChange = useCallback((changes) => {
        // A panel is derived from its cards. Translate visible cards or the stub.
        const drag = bandDrag.current;
        const change = drag && changes.find(c => c.id === drag.id && c.type === 'position' && c.position);
        if (change) {
            const dx = change.position.x - drag.origin.x;
            const dy = change.position.y - drag.origin.y;
            const moves = drag.cards.map(({ id, position }) => ({
                ...change, id, position: { x: position.x + dx, y: position.y + dy },
            }));
            changes = changes.filter(c => c !== change).concat(moves);
        }
        setNodes((current) => applyNodeChanges(changes, current));
    }, []);

    const onEdgesChange = useCallback((changes) => {
        setEdges((current) => applyEdgeChanges(changes, current));
    }, []);

    const onSelectionChange = useCallback(({ nodes: selectedNodes, edges: selectedEdges }) => {
        selectedRef.current = new Set(selectedNodes.map((node) => node.id));
        setSelection({
            nodeIds: selectedNodes.map((node) => node.id),
            edgeIds: selectedEdges.map((edge) => edge.id),
        });
    }, []);

    // Use the same navigation for a search hit and the original endpoints of a
    // folded link. Wait for the actual projection, not a guessed render delay.
    const [destination, locate] = useState(null);
    const pendingLine = useRef(null);
    function reveal(syms, edge, level = model.level) {
        if (level !== model.level) {
            pendingLine.current = {syms, edge, level, root:model.mapRoot};
            manualNavigation({type:'setLevel', level});
            return;
        }
        const owners = new Set(model.nodes.filter(n => syms.includes(n.sym)).map(clusterIdOf));
        const next = hiddenBands.filter(id => !owners.has(id));
        const expandLinks = edge && !edge.declared && owners.size > 1 && model.level === 2 && l2Compact;
        if (expandLinks) setL2Compact(false);
        if (next.length !== hiddenBands.length) {
            setHiddenBands(next);
            // Persist both changes at once. An intermediate compact model would
            // replace the newly selected edge with the old partition summary.
            send({type:'setVisibleBands',visible:bands.map(b => b.id).filter(id => !next.includes(id)),
                ...(expandLinks && {compact:false})});
        } else if (expandLinks) send({type:'setCompactView', compact:false});
        locate({syms,edge:edge?.id,level:model.level,root:model.mapRoot});
    }
    useEffect(() => {
        const line = pendingLine.current;
        if (!line || !model) return;
        pendingLine.current = null;
        if (model.level !== line.level || model.mapRoot !== line.root) return;
        cancelAnimationFrame(frameRequest.current);
        reveal(line.syms, line.edge);
    },[model]);
    const pickSearchResult = id => reveal([id]);
    useEffect(() => {
        if (!destination) return;
        const {syms,edge,level,root} = destination;
        if (model.level !== level || root !== model.mapRoot || (edge && !model.edges.some(e => e.id === edge)) || !syms.every(id => model.nodes.some(n => n.sym === id))) {
            locate(null);
            return;
        }
        if (!syms.every(id => nodes.some(n => n.id === id)) || (edge && !edges.some(e => e.id === edge))) return;
        locate(null);
        selectOnly(edge ? null : syms[0], edge);
        frameSyms(syms, 260, edge ? 0.2 : 0.9);
    }, [destination, model, nodes, edges, frameSyms, selectOnly]);

    const searchBox = (
        <SearchBox key={model?.mapRoot} model={model} selection={selection} setStatus={setStatus}
            onPick={pickSearchResult} onCard={id => openWork('library',id)} />
    );

    const onConnect = useCallback((connection) => {
        if (!connection || !connection.source || !connection.target) {
            return;
        }
        if (connection.source === connection.target) {
            return;
        }
        // Both ends of a card are source handles (loose mode), so React Flow may report the
        // handle the drag ENDED on as `source`. The arrow must follow the drag direction,
        // which means the two port ids swap along with the endpoints.
        const startedAt = dragFromRef.current;
        const sourceHandle = connection.sourceHandle || null;
        const targetHandle = connection.targetHandle || null;
        let from = connection.source;
        let to = connection.target;
        let fromHandle = sourceHandle;
        let toHandle = targetHandle;
        if (startedAt && startedAt === to && startedAt !== from) {
            from = connection.target;
            to = connection.source;
            fromHandle = targetHandle;
            toHandle = sourceHandle;
        }
        // Always forward: the host owns the edge list and is idempotent per (from,to).
        // A client-side "duplicate" check used to swallow legitimate attempts (stale edge
        // refs, bundles, or a pair whose edge had just been deleted).
        send({ type: 'connect', from, to, fromHandle, toHandle });
    }, []);

    // React Flow only makes endpoints draggable when onReconnect is provided; without it the
    // drag silently snaps back (= "删线重连没反应").
    const reconnectRef = useRef(null);
    const onReconnectStart = useCallback((event, edge, handleType) => {
        reconnectRef.current = { edge, handleType: handleType || 'source' };
    }, []);
    const onReconnect = useCallback((oldEdge, connection) => {
        const info = reconnectRef.current;
        reconnectRef.current = null;
        if (!oldEdge || !connection || !connection.source || !connection.target) {
            return;
        }
        // Loose mode may report the dragged end as `source` or `target`; keep the undragged
        // end fixed and orient the new edge from it.
        const handleType = info ? info.handleType : 'source';
        const fixed = handleType === 'source' ? oldEdge.target : oldEdge.source;
        const dragged = connection.source === fixed ? connection.target : connection.source;
        if (!dragged || dragged === fixed) {
            return;
        }
        const draggedHandle = connection.source === dragged ? connection.sourceHandle : connection.targetHandle;
        const fixedHandle = handleType === 'source' ? oldEdge.targetHandle : oldEdge.sourceHandle;
        const from = handleType === 'source' ? dragged : fixed;
        const to = handleType === 'source' ? fixed : dragged;
        const fromHandle = handleType === 'source' ? draggedHandle : fixedHandle;
        const toHandle = handleType === 'source' ? fixedHandle : draggedHandle;
        const conflict = edgesRef.current.some(
            (edge) =>
                edge.id !== oldEdge.id &&
                !(edge.data && edge.data.summary) &&
                edge.source === from &&
                edge.target === to,
        );
        if (conflict) {
            return; // host would patch the existing edge, not create a second one
        }
        send({
            type: 'reconnect',
            from,
            to,
            fromHandle: fromHandle || undefined,
            toHandle: toHandle || undefined,
            oldFrom: oldEdge.source,
            oldTo: oldEdge.target,
        });
    }, []);

    const onConnectStart = useCallback((event, params) => {
        dragFromRef.current = params && params.nodeId ? params.nodeId : null;
        const point = pointFromEvent(event);
        connectStartRef.current = {
            x: point ? point.x : 0,
            y: point ? point.y : 0,
            nodeId: params && params.nodeId ? params.nodeId : null,
            handle: params && params.handleId ? params.handleId : null,
        };
    }, []);

    const onConnectEnd = useCallback(
        (event, connectionState) => {
            const start = connectStartRef.current;
            connectStartRef.current = null;
            const fromNode =
                (connectionState && connectionState.fromNode && connectionState.fromNode.id) ||
                (start && start.nodeId) ||
                null;
            if (!fromNode) {
                return;
            }
            const fromHandle =
                (connectionState && connectionState.fromHandle && connectionState.fromHandle.id) ||
                (start && start.handle) ||
                null;
            const point = pointFromEvent(event);
            if (!point) {
                return;
            }
            if (start && Math.hypot(point.x - start.x, point.y - start.y) < 8) {
                // A plain click on a port is not a connection attempt.
                return;
            }
            const flowPoint = rf.screenToFlowPosition(point);
            const landedOnNode = nodesRef.current.some(
                (node) =>
                    flowPoint.x >= node.position.x &&
                    flowPoint.x <= node.position.x + NODE_W &&
                    flowPoint.y >= node.position.y &&
                    flowPoint.y <= node.position.y + NODE_H,
            );
            if (landedOnNode) {
                return;
            }
            send({ type: 'pickFunction', at: flowPoint, from: fromNode, fromHandle });
        },
        [rf],
    );

    const explainAnchor = useCallback((anchor) => {
        send({ type: 'explain', anchor });
    }, []);

    const closeCtxMenu = useCallback(() => {
        setCtxMenu(null);
    }, []);

    const openCtxMenu = useCallback((event, menu) => {
        if (!event) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const element = canvasRef.current;
        const rect = element ? element.getBoundingClientRect() : { left: 0, top: 0, width: 800, height: 600 };
        // The menu lives inside the canvas pane, so translate viewport coordinates and keep it on screen.
        const left = Math.max(6, Math.min(event.clientX - rect.left, Math.max(6, rect.width - 200)));
        const top = Math.max(6, Math.min(event.clientY - rect.top, Math.max(6, rect.height - 240)));
        setCtxMenu({ ...menu, x: left, y: top });
    }, []);

    const onPaneContextMenu = useCallback(
        (event) => {
            openCtxMenu(event, { kind: 'pane' });
        },
        [openCtxMenu],
    );

    const onNodeContextMenu = useCallback(
        (event, node) => {
            const canvasNode = node && node.data ? node.data.node : null;
            if (!canvasNode) {
                return;
            }
            selectOnly(canvasNode.sym);
            openCtxMenu(event, { kind: 'node', node: canvasNode });
        },
        [openCtxMenu, selectOnly],
    );

    // Fit a clipped route only on an explicit click. A long detour can leave
    // the screen even when both endpoint cards are fully visible.
    const showEdge = useCallback((event, edge) => {
        if (inScene || !focusOn || !edge.selectable || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const canvas = canvasRef.current;
        const positions = new Map(nodesRef.current.map(n => [n.id, n.position]));
        const path = edgePoints(edge, { positions });
        if (!canvas || !path?.length) return;
        const box = rf.getNodesBounds([edge.source, edge.target]);
        const left = Math.min(box.x, ...path.map(p => p.x));
        const right = Math.max(box.x + box.width, ...path.map(p => p.x));
        const top = Math.min(box.y, ...path.map(p => p.y));
        const bottom = Math.max(box.y + box.height, ...path.map(p => p.y));
        const { x, y, zoom } = rf.getViewport();
        const { clientWidth: width, clientHeight: height } = canvas;
        if (x + left * zoom >= 0 && x + right * zoom <= width &&
            y + top * zoom >= 0 && y + bottom * zoom <= height) return;
        const bounds = { x: left, y: top, width: right - left, height: bottom - top };
        void rf.setViewport(getViewportForBounds(bounds, width, height, 0.2, zoom, 0.15),
            { duration: motionDuration(180), interpolate: 'linear' });
    }, [rf, inScene, focusOn]);

    const onEdgeContextMenu = useCallback(
        (event, edge) => {
            if (!edge) {
                return;
            }
            selectOnly(null, edge.id);
            const link = edge.data.edge;
            // A summary is read-only. Right-click shows its source relationships.
            if (edge.data.summary || link?.kind === 'aggregate' || edge.id.startsWith('agg:')) {
                event.preventDefault();
                event.stopPropagation();
                setRightClosed(false);
                setRightTab('inspector');
                return;
            }
            openCtxMenu(event, { kind: 'edge', edge: link?.members?.[0] || link });
        },
        [openCtxMenu, selectOnly],
    );

    const onExplainStep = useCallback((id) => {
        send({ type: 'explainStep', id });
        setExplainState((current) => {
            if (!current) return current;
            const index = current.result && Array.isArray(current.result.steps)
                ? current.result.steps.findIndex((step) => step.id === id)
                : -1;
            return index >= 0 ? { ...current, index } : current;
        });
    }, []);

    const closeExplain = useCallback(() => {
        setExplainState(null);
        setExplainHighlight(null);
    }, []);

    const onNodeDoubleClick = useCallback((event, node) => {
        const canvasNode = node.data && node.data.node;
        if (!canvasNode) {
            return;
        }
        // Handles (ports) are tiny: a double click there must not drill.
        if (event.target && event.target.closest && event.target.closest('.react-flow__handle')) {
            return;
        }
        if (canvasNode.stub && canvasNode.band) {
            toggleBand(canvasNode.band.id);
            return;
        }
        if (canvasNode.kind === 'group') {
            const id = groupIdOf(canvasNode.sym);
            if (id) {
                enterGroup(id);
            }
            return;
        }
        send({ type: 'openLocation', sym: canvasNode.sym });
    }, [toggleBand, enterGroup]);

    // Single click only selects. Drilling into a container, folding a band and opening a code
    // location all live on the double click, so a stray click never moves the reader away from
    // the level they are looking at.
    const onNodeClick = useCallback((event, node) => {
        const canvasNode = node.data && node.data.node;
        if (!canvasNode) {
            return;
        }
        // Ctrl/Cmd click is for multi-select: leave it to React Flow.
        if (event.ctrlKey || event.metaKey) {
            return;
        }
        setSelection({ nodeIds: [node.id], edgeIds: [] });
    }, []);

    const onNodeDragStart = useCallback((event, node) => {
        bandDrag.current = node?.type === 'cfBandArea' ? {
            id: node.id,
            origin: node.position,
            cards: nodesRef.current.filter(card => clusterIdOf(card.data.node) === node.data.band.id),
        } : null;
        if (sceneSnapshotRef.current) pauseForBrowsing();
        sceneRestoreRef.current = null;
        setSceneRestore(null);
    }, [pauseForBrowsing]);

    const savePositions = useCallback((layout, rebuild) => {
        const current = modelRef.current;
        const patch = {};
        for (const [sym, point] of layout) {
            positionsRef.current.set(sym, point);
            const previous = savedRef.current[sym];
            if (!previous || Math.abs(previous.x - point.x) > 0.5 || Math.abs(previous.y - point.y) > 0.5) {
                patch[sym] = { x: Math.round(point.x), y: Math.round(point.y) };
            }
        }
        const options = { compactL2: l2CompactRef.current };
        if (rebuild) {
            const graph = buildFlowGraph(current, positionsRef.current, selectedRef.current, effectiveHiddenRef.current, options);
            setNodes(graph.nodes);
            setEdges(graph.edges);
        } else {
            setEdges(buildFlowEdges(current, positionsRef.current, effectiveHiddenRef.current, options));
        }
        // The host already debounces disk writes. Send before a fold or level change.
        if (Object.keys(patch).length > 0) {
            savedRef.current = { ...savedRef.current, ...patch };
            send({ type: 'saveLayout', positions: patch });
        }
    }, []);

    const onNodeDragStop = useCallback((event, node, draggedNodes) => {
        const moved = Array.isArray(draggedNodes) && draggedNodes.length > 0 ? draggedNodes : [node];
        const current = modelRef.current;
        const header = bandDrag.current;
        bandDrag.current = null;
        if (!current) return;

        // Persist the members in a single undo step, never a synthetic band id.
        const layout = new Map();
        for (const item of moved) {
            const stub = item.data.node?.stub ? item.data.node : null;
            const origin = stub || (item.id === header?.id ? header.origin : null);
            if (!origin) {
                if (item.type === 'cfNode') layout.set(item.id, item.position);
                continue;
            }
            const band = (stub || item.data).band.id;
            const dx = Math.round(item.position.x - origin.x);
            const dy = Math.round(item.position.y - origin.y);
            for (const member of current.nodes) {
                const p = positionsRef.current.get(member.sym);
                if (p && clusterIdOf(member) === band) layout.set(member.sym, { x: p.x + dx, y: p.y + dy });
            }
        }
        savePositions(layout, Boolean(header || moved.some(item => item.data.node?.stub)));
    }, [savePositions]);

    // ------------------------------------------------------------ toolbar ops

    const requestNewNode = useCallback(() => {
        const element = canvasRef.current;
        const rect = element ? element.getBoundingClientRect() : { left: 0, top: 0, width: 800, height: 600 };
        const point = rf.screenToFlowPosition({
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
        });
        send({ type: 'addNodeId', at: point });
    }, [rf]);

    const autoLayout = useCallback(() => {
        const current = modelRef.current;
        if (!current || !Array.isArray(current.nodes) || current.nodes.length === 0) {
            return;
        }
        const layout = fullLayout(current);
        savePositions(layout, true);
        setTimeout(() => {
            try {
                rf.fitView({ padding: 0.18, duration: 200 });
            } catch (err) {
                /* ignore */
            }
        }, 60);
    }, [rf, savePositions]);

    const requestUndo = useCallback(() => {
        send({ type: 'undo' });
    }, []);

    const requestRedo = useCallback(() => {
        send({ type: 'redo' });
    }, []);

    const exportDrawio = useCallback(() => {
        send({ type: 'saveDrawio' });
    }, []);

    /** Same behaviour as double-clicking a node: open code, enter a group, unfold a band stub. */
    const openNodeFromMenu = useCallback(
        (canvasNode) => {
            if (!canvasNode) {
                return;
            }
            if (canvasNode.stub && canvasNode.band) {
                toggleBand(canvasNode.band.id);
                return;
            }
            if (canvasNode.kind === 'group') {
                const groupId = groupIdOf(canvasNode.sym);
                if (groupId) {
                    enterGroup(groupId);
                }
                return;
            }
            send({ type: 'openLocation', sym: canvasNode.sym });
        },
        [toggleBand, enterGroup],
    );

    const changeLevel = useCallback((level) => {
        const current = modelRef.current;
        if (current && current.level === level && !current.parentGroupId) {
            return;
        }
        manualNavigation({ type: 'setLevel', level });
    }, [manualNavigation]);

    // Capture before React Flow handles Ctrl+wheel as pinch zoom. Leave ordinary
    // wheel events and scrollable overlays alone. Consume the tail of a wheel burst
    // even after a new model arrives and the selection changes.
    const wheelUntil = useRef(0);
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || work || viewText || ctxMenu) return;
        function onWheel(event) {
            if (!event.ctrlKey || !event.deltaY || !event.target.closest('.react-flow')) return;
            const now = performance.now();
            const current = modelRef.current;
            const ids = selectionRef.current.nodeIds;
            const node = ids.length === 1 && current?.nodes.find(n => n.sym === ids[0]);
            const up = event.deltaY < 0;
            const cooling = now < wheelUntil.current;
            if (!cooling && !node && !(up && current?.parentGroupId)) return;
            event.preventDefault();
            event.stopPropagation();
            wheelUntil.current = now + 250;
            if (cooling || sceneRestoreRef.current) return;
            if (up) {
                // A breadcrumb may have entered from a lower layer. Ascend by
                // membership, not by history (Esc is the history operation).
                if (ownerAt(current, node, current.level + 1)) changeLevel(current.level + 1);
                else setStatus('当前对象没有上层分组');
            } else if (node.kind === 'group') {
                enterGroup(groupIdOf(node.sym));
            } else {
                setStatus('已到函数层，双击可打开源码');
            }
        }
        canvas.addEventListener('wheel', onWheel, { capture:true, passive:false });
        return () => canvas.removeEventListener('wheel', onWheel, true);
    }, [work, viewText, ctxMenu, changeLevel, enterGroup]);

    const gotoCrumb = useCallback((crumb) => {
        manualNavigation({ type: 'gotoGroup', groupId: crumb?.groupId });
    }, [manualNavigation]);

    // ------------------------------------------------------------- keyboard ops

    /** Remove an explicit set of nodes/edges (keyboard delete, context menu, inspector). */
    const removeFromCanvas = useCallback((nodeIds, edgeIds) => {
        const current = modelRef.current;
        if (!current || nodeIds.some(id => !current.nodes.some(node => node.sym === id)) ||
            edgeIds.some(id => !current.edges.some(edge => edge.id === id) || id.startsWith('agg:'))) return false;
        const dropNodes = new Set(nodeIds);
        const dropEdges = new Set(edgeIds);
        if (dropNodes.size === 0 && dropEdges.size === 0) {
            return false;
        }
        send({
            type: 'deleteSelection',
            nodes: Array.from(dropNodes),
            edges: Array.from(dropEdges),
        });
        // Optimistic removal; the next model is authoritative.
        const remainingNodes = selectionRef.current.nodeIds.filter((id) => !dropNodes.has(id));
        const remainingEdges = selectionRef.current.edgeIds.filter((id) => !dropEdges.has(id));
        selectedRef.current = new Set(remainingNodes);
        setNodes((list) => list.filter((node) => !dropNodes.has(node.id)));
        setEdges((list) => list.filter((edge) => !dropEdges.has(edge.id)));
        setSelection({ nodeIds: remainingNodes, edgeIds: remainingEdges });
        return true;
    }, []);

    const deleteSelection = useCallback(() => {
        const current = selectionRef.current;
        return removeFromCanvas(current.nodeIds.slice(), current.edgeIds.slice());
    }, [removeFromCanvas]);

    const groupSelection = useCallback(() => {
        const members = selectionRef.current.nodeIds.slice();
        if (members.length === 0) {
            return false;
        }
        // L2 modules are typically the top layer; composing there can only come
        // back as a host warning; the composer's button is hidden at L2 for the same reason.
        const current = modelRef.current;
        if (!current || current.level >= 2 || members.some(id => !current.nodes.some(node => node.sym === id))) {
            return false;
        }
        send({ type: 'createGroup', members });
        return true;
    }, []);

    useEffect(() => {
        const onKeyDown = (event) => {
            if (document.querySelector('.cf-work[open]') || event.target?.closest?.('.wk-card-pane')) return;
            const target = event.target;
            const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
            const inEditor =
                tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable);
            if (inEditor) {
                if (event.key === 'Escape' && target && target.blur) {
                    target.blur();
                }
                return;
            }
            if (event.key === 'Escape' && modelRef.current?.parentGroupId && !event.defaultPrevented &&
                !inScene && !viewText && !ctxMenu && !work && !event.repeat && !target?.closest?.('details[open]')) {
                event.preventDefault();
                send({ type:'leaveGroup' });
                return;
            }
            if ((event.ctrlKey || event.metaKey) && !event.altKey) {
                const key = String(event.key || '').toLowerCase();
                // Ctrl+Z undo; Ctrl+Shift+Z / Ctrl+Y redo. The host owns the history, so only ask.
                if (key === 'z') {
                    event.preventDefault();
                    event.stopPropagation();
                    send({ type: event.shiftKey ? 'redo' : 'undo' });
                    return;
                }
                if (key === 'y') {
                    event.preventDefault();
                    event.stopPropagation();
                    send({ type: 'redo' });
                    return;
                }
            }
            if (event.key === 'Delete' || event.key === 'Backspace') {
                if (deleteSelection()) {
                    event.preventDefault();
                    event.stopPropagation();
                }
                return;
            }
            if ((event.ctrlKey || event.metaKey) && (event.key === 'g' || event.key === 'G')) {
                if (groupSelection()) {
                    event.preventDefault();
                    event.stopPropagation();
                }
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [deleteSelection, groupSelection, inScene, viewText, ctxMenu, work]);

    // Right-click menu: click elsewhere, scroll, resize or Esc closes it.
    useEffect(() => {
        if (!ctxMenu) {
            return undefined;
        }
        const onOutside = (event) => {
            if (ctxMenuRef.current && event.target && ctxMenuRef.current.contains(event.target)) {
                return;
            }
            setCtxMenu(null);
        };
        const onKey = (event) => {
            if (event.key === 'Escape') {
                setCtxMenu(null);
            }
        };
        window.addEventListener('mousedown', onOutside, true);
        window.addEventListener('wheel', onOutside, true);
        window.addEventListener('scroll', onOutside, true);
        window.addEventListener('resize', onOutside, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('mousedown', onOutside, true);
            window.removeEventListener('wheel', onOutside, true);
            window.removeEventListener('scroll', onOutside, true);
            window.removeEventListener('resize', onOutside, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [ctxMenu]);

    // ------------------------------------------------------------------- render

    const loadError = model && typeof model.loadError === 'string' ? model.loadError : '';
    const empty = model && Array.isArray(model.nodes) && model.nodes.length === 0 && !loadError;

    // Selected edges expose a dot at each attachment port, drawn in flow space
    // through a viewport portal so the dots sit above the node cards.
    const positionById = new Map(nodes.map((node) => [node.id, node.position]));
    const selectedEdgeIds = new Set(selection.edgeIds);
    const edgeDots = [];
    for (const edge of edges) {
        if (!edge.selected && !selectedEdgeIds.has(edge.id)) {
            continue;
        }
        const from = positionById.get(edge.source);
        const to = positionById.get(edge.target);
        if (!from || !to) {
            continue;
        }
        const color = (edge.style && edge.style.stroke) || '#8b95a7';
        const startPoint = portPoint(from, edge.sourceHandle);
        const endPoint = portPoint(to, edge.targetHandle);
        edgeDots.push({ key: edge.id + ':from', x: startPoint.x, y: startPoint.y, color });
        edgeDots.push({ key: edge.id + ':to', x: endPoint.x, y: endPoint.y, color });
    }

    // ---- scenes (authored frames + steps, validated by the host) ----------
    const sceneRaw = model && model.scenes ? model.scenes : null;
    const sceneIssues = sceneRaw && Array.isArray(sceneRaw.issues) ? sceneRaw.issues : [];
    const sceneError = sceneRaw ? sceneRaw.error : undefined;
    // v1 files (flat beats) are upgraded in memory: one L0 frame, same contract as v2.
    const sceneList = useMemo(() => {
        if (scenePlayer?.preview) return [scenePlayer.preview];
        const raw = sceneRaw && Array.isArray(sceneRaw.scenes) ? sceneRaw.scenes : [];
        return raw.map((scene) => (scene && Array.isArray(scene.steps)
            ? scene
            : fromV1(
                scene || { id: '?', title: '?' },
                model && model.playback ? model.playback.intervalSec * 1000 : DEFAULT_INTERVAL_MS,
            )));
    }, [sceneRaw, scenePlayer?.preview]);

    const activeScene = scenePlayer ? sceneList.find((scene) => scene.id === scenePlayer.sceneId) : null;
    const sceneStep = activeScene && scenePlayer ? stepAt(activeScene, scenePlayer.index) : null;
    const sceneFrame = activeScene && scenePlayer ? frameOfStep(activeScene, scenePlayer.index) : undefined;
    // The host owns the level: a step that lives on another level asks for a switch, and the
    // timer only starts once that model arrives (no "play on the wrong layer" flicker).
    const sceneLevelReady = Boolean(
        sceneStep && model && (browsing || (model.level === sceneStep.level && !model.parentGroupId)),
    );
    // L3 lifts against the canvas model too: its nodes are the `group:` symbols the
    // frame names. (`model.arch` is an ArchLayout and has no nodes.)
    const liftModel = sceneStep && sceneLevelReady ? model : null;
    const lifted = useMemo(
        () => (sceneStep && liftModel
            ? liftBeat(
                { title: sceneStep.title, note: sceneStep.note, syms: sceneStep.syms, flow: sceneStep.flow },
                liftModel.level,
                (model && model.liftIndex) || {},
                liftModel,
            )
            : null),
        [sceneStep, liftModel, model],
    );

    // Manual browsing may have no mapping here. Keep the canvas readable in that case.
    const sceneSyms = useMemo(() => {
        if (!lifted) return null;
        const visible = new Set(model.nodes.map(node => node.sym));
        const syms = lifted.syms.filter(sym => visible.has(sym));
        return syms.length ? new Set(syms) : null;
    }, [lifted, model]);

    // The whole chain of the scene at the layer on screen: every step's symbols, the
    // explicit step flows and the real edges between them. Deliberately independent of
    // `scenePlayer.index` — stepping only changes which of these nodes/edges are lit.
    const scenePlayerId = scenePlayer ? scenePlayer.sceneId : null;
    const sceneOverviewKind = overviewKindFor(model ? model.level : 0, sceneViewKind);
    const sceneOverview = useMemo(
        () => (scenePlayerId && activeScene && model
            ? buildSceneOverview(activeScene, model, sceneOverviewKind)
            : null),
        [scenePlayerId, activeScene, model, sceneOverviewKind],
    );

    // Everything a scene may cover, captured before it starts. The viewport is taken from
    // React Flow (the reader may have panned/zoomed by hand); the tab is the one the reader
    // had before 方案 was opened, so leaving restores their panel too.
    const captureSceneSnapshot = useCallback(() => {
        let viewport = null;
        try {
            viewport = rf.getViewport();
        } catch (error) {
            viewport = null; // the canvas is not measured yet
        }
        return {
            level: modelRef.current ? modelRef.current.level : null,
            parentGroupId: modelRef.current?.parentGroupId,
            selection: {
                nodeIds: selectionRef.current.nodeIds.slice(),
                edgeIds: selectionRef.current.edgeIds.slice(),
            },
            hiddenBands: hiddenBandsRef.current.slice(),
            rightTab: rightTabRef.current,
            viewport,
            focusOn: focusOnRef.current,
        };
    }, [rf]);

    // The only scene entry from the UI: snapshot first (before 方案 replaces the tab the
    // reader came from) and start on 方案, which stays the scene default.
    const beginScene = useCallback(
        (sceneId, start, preview) => {
            // A scene starting now owns the camera: a post-exit restore that is still pending
            // must not fire into the new scene, and the old scene's level request is gone.
            sceneRestoreRef.current = null;
            setSceneRestore(null);
            levelAskedRef.current = null;
            manualRequest.current = null;
            if (!sceneSnapshotRef.current) {
                sceneSnapshotRef.current = captureSceneSnapshot();
            }
            setSceneSingleStep(Boolean(modelRef.current && modelRef.current.playback && modelRef.current.playback.singleStep));
            setSceneViewOpen(false);
            setSceneViewKind(null);
            setRightClosed(false);
            if (preview) setViewText(null);
            setScenePlayer({ sceneId, index: start ?? 0, playing: start == null, preview });
            setRightTab('scenes');
        },
        [captureSceneSnapshot],
    );

    const previewDraft = useCallback(scene => beginScene(scene.id, 0, scene), [beginScene]);
    const composer = useSceneComposer(previewDraft);

    // Compatibility for any other path that creates a player: snapshot before the first
    // scene frame and open on 方案 exactly like the panel's play button does.
    useEffect(() => {
        if (!scenePlayer || sceneSnapshotRef.current) {
            return;
        }
        sceneSnapshotRef.current = captureSceneSnapshot();
        setRightTab('scenes');
    }, [scenePlayer, captureSceneSnapshot]);

    // The diagram dock opens only when the reader asks for it (「打开图」 in the scene
    // panel); stepping through a scene never pops it open. Once open, the dock FOLLOWS
    // the scene (UX3): a step change re-projects the picture instead of closing it, so
    // the picture always describes the step the reader is on.
    const viewTextRef = useRef(viewText);
    viewTextRef.current = viewText;
    const sceneStepKey = scenePlayer ? `${scenePlayer.sceneId}:${scenePlayer.index}` : '';
    const lastSceneStepKeyRef = useRef('');
    useEffect(() => {
        const previous = lastSceneStepKeyRef.current;
        lastSceneStepKeyRef.current = sceneStepKey;
        if (!previous || previous === sceneStepKey || !viewTextRef.current || !sceneStep || !scenePlayer) {
            return;
        }
        const request = refreshStepViewRequest(
            sceneStep,
            model && model.views,
            model ? model.level : sceneStep.level,
            viewTextRef.current,
        );
        if (!request) {
            return;
        }
        send({ type: 'renderView', sceneId: scenePlayer.sceneId, stepIndex: scenePlayer.index, ...request });
    }, [sceneStepKey, sceneStep, scenePlayer, model]);

    /**
     * 「打开图」: open the whole-scene overview (or close it / a host-pushed picture).
     * The picture itself is built locally, so opening it asks the host for nothing and
     * stepping through the scene never replaces it.
     */
    const openStepView = useCallback(() => {
        if (!scenePlayer || !sceneStep) {
            return;
        }
        if (sceneViewOpenRef.current) {
            setSceneViewOpen(false);
            return;
        }
        // A picture the reader already has open closes first (the old toggle behaviour);
        // the next click opens the overview.
        if (viewTextRef.current) {
            setViewText(null);
            return;
        }
        // A step that names a bare dressing (`view: sequence`) seeds the overview's
        // dressing; an authored view id is a per-step picture the overview does not open.
        if (!sceneViewKind) {
            const request = stepViewRequest(sceneStep, model && model.views, model ? model.level : sceneStep.level);
            if (request && request.kind) {
                setSceneViewKind(request.kind);
            }
        }
        setSceneViewOpen(true);
    }, [scenePlayer, sceneStep, sceneViewKind, model]);


    // Leaving a scene (退出 / Esc / back to the list / the scene disappearing from the
    // model) puts the reader's canvas back: tab, selection, folded bands, layer and camera.
    const exitScene = useCallback((options = {}) => {
        const snapshot = sceneSnapshotRef.current;
        sceneSnapshotRef.current = null;
        setViewText(null);
        setSceneViewOpen(false);
        setScenePlayer(null);
        setSceneSingleStep(false);
        if (!snapshot) {
            return;
        }
        const current = modelRef.current;
        const finishedLevel = current ? current.level : null;
        if (!options.keepTab) {
            setRightTab(snapshot.rightTab);
        }
        // Selection has three homes: the ref the next model rebuild reads, the React state
        // the inspector reads, and the cards' own selected flag.
        const selected = new Set(snapshot.selection.nodeIds);
        selectedRef.current = selected;
        setSelection({
            nodeIds: snapshot.selection.nodeIds.slice(),
            edgeIds: snapshot.selection.edgeIds.slice(),
        });
        setNodes((list) => list.map((node) => ({ ...node, selected: selected.has(node.id) })));
        setHiddenBands(snapshot.hiddenBands.slice());
        if (snapshot.focusOn != null) {
            setFocusOn(snapshot.focusOn);
        }
        // A scene step may already have asked the host for another layer and that answer is
        // still in flight. The current model's layer is then not the layer to return to: the
        // late scene-level model would switch the canvas after we left and clear the
        // selection. Ask again for the snapshot layer and wait for that model.
        const askedLevel = levelAskedRef.current;
        levelAskedRef.current = null;
        const pendingLevel = snapshot.level != null && (
            finishedLevel !== snapshot.level || current?.parentGroupId !== snapshot.parentGroupId ||
            manualRequest.current != null || (askedLevel != null && askedLevel !== snapshot.level)
        );
        const pending = {
            // null = same layer, restore right away; a number waits for that layer's model.
            level: pendingLevel ? snapshot.level : null,
            parentGroupId: snapshot.parentGroupId,
            // With a level request in flight, the current model already has the right layer;
            // the returning one is the model that arrives after the exit. Waiting on the
            // object identity keeps a late scene-level model from ending the restore early.
            awaitModel: pendingLevel,
            modelAtExit: current,
            viewport: snapshot.viewport,
            selection: snapshot.selection,
            hiddenBands: snapshot.hiddenBands,
            wroteBands: false,
        };
        sceneRestoreRef.current = pending;
        setSceneRestore(pending);
        if (pendingLevel) {
            send({ type: 'setLevel', level: snapshot.level, parentGroupId: snapshot.parentGroupId });
        }
    }, []);

    // Re-apply the saved camera once the layer we came from is on screen. 140ms lets the
    // model rebuild commit first, so this never fights the scene's own frame animation.
    useEffect(() => {
        if (!sceneRestore) {
            return undefined;
        }
        const levelReady = sceneRestore.level == null
            || (model
                && model.level === sceneRestore.level
                && model.parentGroupId === sceneRestore.parentGroupId
                && (!sceneRestore.awaitModel || model !== sceneRestore.modelAtExit));
        if (!levelReady) {
            // If the host never switches back, stop holding the camera instead of staying
            // stuck in "restoring" forever.
            const giveUp = setTimeout(() => {
                if (sceneRestoreRef.current === sceneRestore) {
                    sceneRestoreRef.current = null;
                    setSceneRestore(null);
                }
            }, 1500);
            return () => clearTimeout(giveUp);
        }
        // Re-assert the saved selection: a scene may have switched layers, and the interim
        // rebuild drops ids the current model cannot show yet. The returning model rebuild
        // reads selectedRef, so this must happen after it has settled.
        if (sceneRestore.selection) {
            const wanted = new Set(sceneRestore.selection.nodeIds);
            selectedRef.current = wanted;
            setSelection({
                nodeIds: sceneRestore.selection.nodeIds.slice(),
                edgeIds: sceneRestore.selection.edgeIds.slice(),
            });
            setNodes((list) => list.map((node) => ({ ...node, selected: wanted.has(node.id) })));
        }
        // The host owns the persisted fold state: put it back there too, otherwise a model
        // echo (or the returning level's own hiddenBands) overwrites the local restore.
        if (sceneRestore.hiddenBands && !sceneRestore.wroteBands) {
            sceneRestore.wroteBands = true;
            const hidden = new Set(sceneRestore.hiddenBands);
            const visible = bands.filter((band) => !hidden.has(band.id)).map((band) => band.id);
            send({ type: 'setVisibleBands', visible: visible.length > 0 ? visible : [ALL_HIDDEN] });
        }
        const timer = setTimeout(() => {
            if (sceneRestoreRef.current !== sceneRestore) {
                return;
            }
            sceneRestoreRef.current = null;
            setSceneRestore(null);
            if (!sceneRestore.viewport) {
                return;
            }
            try {
                rf.setViewport(sceneRestore.viewport);
            } catch (error) {
                /* the canvas went away */
            }
        }, 140);
        return () => clearTimeout(timer);
    }, [sceneRestore, model, rf, bands]);

    // Auto-advance: continuous single steps, one per interval, stopping on the last one.
    useEffect(() => {
        if (!scenePlayer || !scenePlayer.playing || !activeScene || !sceneStep || !sceneLevelReady) {
            return undefined;
        }
        const globalMs = model && model.playback ? model.playback.intervalSec * 1000 : DEFAULT_INTERVAL_MS;
        const ms = effectiveIntervalMs(sceneStep, activeScene, sceneIntervalSec, globalMs);
        if (sceneSingleStep) {
            // Single-step mode: pressing play (or turning the switch on while playing)
            // advances exactly one step and then pauses. Play must never be a dead button.
            const once = setTimeout(() => {
                setScenePlayer((current) => {
                    if (!current || !current.playing) {
                        return current;
                    }
                    const next = nextIndex(activeScene, current.index);
                    return next === null
                        ? { ...current, playing: false }
                        : { ...current, browsing: false, index: next, playing: false };
                });
            }, Math.min(ms, 600));
            return () => clearTimeout(once);
        }
        const timer = setTimeout(() => {
            setScenePlayer((current) => {
                if (!current) {
                    return current;
                }
                const next = nextIndex(activeScene, current.index);
                return next === null ? { ...current, playing: false } : { ...current, index: next };
            });
        }, ms);
        return () => clearTimeout(timer);
    }, [scenePlayer, sceneIntervalSec, sceneStep, activeScene, sceneLevelReady, sceneSingleStep, model]);

    // The caption, panel, dock and keyboard all resume the authored layer.
    const togglePlayback = useCallback(() => {
        setScenePlayer(current => {
            if (!current || !activeScene) return current;
            if (current.playing) return { ...current, playing: false };
            const replay = !current.browsing && current.index >= activeScene.steps.length - 1;
            return { ...current, browsing: false, playing: true, index: replay ? 0 : current.index };
        });
    }, [activeScene]);
    const seekStep = useCallback(index => {
        setScenePlayer(current => current && activeScene
            ? { ...current, browsing: false, playing: false, index: clampIndex(activeScene, index) }
            : current);
    }, [activeScene]);

    // Transport keys while a scene is open: space plays/pauses, arrows step, Esc leaves,
    // +/- tunes the interval. Typing in the interval box must never trigger any of it.
    useEffect(() => {
        if (!scenePlayer || !activeScene) {
            return undefined;
        }
        const onKey = (event) => {
            if (document.querySelector('.cf-work[open]') || event.target?.closest?.('.wk-card-pane')) return;
            const target = event.target;
            const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
            if (tag === 'INPUT' || tag === 'TEXTAREA' || (target && target.isContentEditable)) {
                return;
            }
            if (event.key === ' ' && target?.closest?.('.cf-message')) return;
            const tune = (delta) => setSceneIntervalSec((current) => {
                const globalMs = model && model.playback ? model.playback.intervalSec * 1000 : DEFAULT_INTERVAL_MS;
                const base = current != null
                    ? current
                    : Math.round(effectiveIntervalMs(sceneStep, activeScene, null, globalMs) / 1000);
                return Math.min(60, Math.max(1, base + delta));
            });
            if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                togglePlayback();
            } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
                event.preventDefault();
                seekStep(scenePlayer.index + 1);
            } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
                event.preventDefault();
                seekStep(scenePlayer.index - 1);
            } else if (event.key === 'Escape') {
                event.preventDefault();
                if (viewTextRef.current || sceneViewOpenRef.current) {
                    setViewText(null);
                    setSceneViewOpen(false);
                } else {
                    exitScene();
                }
            } else if (event.key === '+' || event.key === '=') {
                event.preventDefault();
                tune(1);
            } else if (event.key === '-' || event.key === '_') {
                event.preventDefault();
                tune(-1);
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [scenePlayer, activeScene, exitScene, togglePlayback, seekStep]);

    // The dock is a panel, not the scene: while a scene is open the transport handler
    // above closes the picture first; with no scene to leave, Esc still closes the dock.
    useEffect(() => {
        if (!viewText || scenePlayer) {
            return undefined;
        }
        const onKey = (event) => {
            if (event.key !== 'Escape') {
                return;
            }
            const target = event.target;
            const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
            if (tag === 'INPUT' || tag === 'TEXTAREA' || (target && target.isContentEditable)) {
                return;
            }
            event.preventDefault();
            setViewText(null);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [viewText, scenePlayer]);

    // A step on another layer asks the host to switch; asked once per level.
    useEffect(() => {
        if (!sceneStep || !model) {
            return;
        }
        // Clear the in-flight marker only when the layer it asked for actually arrives.
        // Stepping onto a step that lives on the CURRENT layer must not forget a request
        // for another layer that is still on its way back.
        if (levelAskedRef.current != null && model.level === levelAskedRef.current) {
            levelAskedRef.current = null;
        }
        if (browsing) {
            levelAskedRef.current = null;
            return;
        }
        if (sceneLevelReady) {
            return;
        }
        if (levelAskedRef.current === sceneStep.level) {
            return;
        }
        levelAskedRef.current = sceneStep.level;
        send({ type: 'setLevel', level: sceneStep.level });
    }, [sceneStep, model, browsing, sceneLevelReady]);

    // If the model no longer carries the scene (file edited / removed), leave the player
    // cleanly instead of showing an empty "stuck" panel — and restore the canvas like any
    // other exit, because the reader never asked to lose it.
    useEffect(() => {
        if (scenePlayer && !activeScene) {
            exitScene({ keepTab: true });
        }
    }, [scenePlayer, activeScene, exitScene]);

    // A step that cannot be projected onto this level must stop, not dim an empty canvas,
    // and the reason has to be visible: silence reads as "the player is broken".
    useEffect(() => {
        if (!scenePlayer || !scenePlayer.playing || !lifted || !sceneLevelReady) {
            return;
        }
        if (!lifted.liftable) {
            setScenePlayer((current) => (current ? { ...current, playing: false } : current));
            setSceneNotice(`这一步在 L${sceneStep ? sceneStep.level : '?'} 抬升不到画布节点（缺少对应的构件/模块）`);
        }
    }, [lifted, scenePlayer, sceneLevelReady, sceneStep]);

    // Level switch watchdog: a step that lives on another level asks the host once. If the
    // model never arrives (refused, no groups, slow), stop at 1.5s instead of fake-playing.
    useEffect(() => {
        if (!scenePlayer || !scenePlayer.playing || !sceneStep || sceneLevelReady) {
            return undefined;
        }
        const timer = setTimeout(() => {
            setScenePlayer((current) => (current ? { ...current, playing: false } : current));
            setSceneNotice(`这一步需要 L${sceneStep.level}，画布没能切过去（检查该层是否已生成）`);
        }, 1500);
        return () => clearTimeout(timer);
    }, [scenePlayer, sceneStep, sceneLevelReady]);

    // A new step or a new scene clears the last notice.
    useEffect(() => {
        setSceneNotice(null);
    }, [scenePlayer ? scenePlayer.sceneId : null, scenePlayer ? scenePlayer.index : -1]);

    // Frame the step: this is the "框选" — the viewport moves to the step's nodes.
    useEffect(() => {
        if (browsing || !sceneStep || !sceneLevelReady) {
            return undefined;
        }
        const syms = lifted && lifted.syms.length > 0 ? lifted.syms : sceneStep.syms;
        const timer = setTimeout(() => frameSyms(syms, 300), 60);
        return () => clearTimeout(timer);
    }, [sceneStep, lifted, sceneLevelReady, frameSyms, browsing]);

    const scope = useMemo(() => selectionScope(edges, selection), [edges, selection]);
    // A step or an explanation owns its own dimming. Do not intersect it with
    // a selection carried over from the previous step.
    const focus = focusOn && (!sceneStep || (browsing && !sceneSyms)) && !explainHighlight ? scope : null;

    // Drill-down highlight (host says "this group contains these symbols") dims the rest
    // without touching the selection, so it cannot feed the focus mode or the inspector.
    const highlightSet = useMemo(
        () => (highlight.syms.length > 0 ? new Set(highlight.syms) : null),
        [highlight],
    );

    const focusedNodes = useMemo(() => {
        if (!focus && !highlightSet && !sceneSyms && !explainHighlight) return nodes;
        return nodes.map(node => {
            const role = focus?.roles.get(node.id);
            const dimmed = !node.selected && !role && (
                focus || (highlightSet && !matchesNode(node, highlightSet)) ||
                (explainHighlight && !explainHighlight.syms.includes(node.id)) ||
                (sceneSyms && !matchesNode(node, sceneSyms))
            );
            return { ...node, data: { ...node.data, dimmed: Boolean(dimmed), role } };
        });
    }, [nodes, focus, highlightSet, explainHighlight, sceneSyms]);

    const displayEdges = useMemo(() => highlightSet
        ? edges.map(edge => matchesLink(edge, (a, b) => highlightSet.has(a) || highlightSet.has(b)) || scope?.related.has(edge.id)
            ? edge : { ...edge, className:edge.className + ' cf-edge-muted', data:{ ...edge.data, dimmed:true } })
        : edges, [edges, highlightSet, scope]);

    const flowingEdges = useMemo(() => {
        if (!flowing) {
            return displayEdges;
        }
        return displayEdges.map((edge) => {
            const aggregate = typeof edge.className === 'string' && edge.className.includes('aggregate');
            return aggregate ? edge : { ...edge, className: `${edge.className} cf-edge-flow` };
        });
    }, [displayEdges, flowing]);

    // Which edges the current step owns: explicit `flow`, else every edge inside the step.
    const sceneKeys = useMemo(
        () => sceneFlowKeysOf({ sceneStep, lifted, sceneSyms, edges }),
        [sceneStep, lifted, sceneSyms, edges],
    );
    const sceneAnimatedKeys = useMemo(() => animatedKeysOf(lifted), [lifted]);


    // While a step is active the other lines recede and the step's own lines get the bright
    // accent (plus motion when the pair is real and playback is running).
    const sceneEdges = useMemo(() => {
        if (!sceneStep || !sceneSyms) {
            return flowingEdges;
        }
        return decorateSceneEdges(flowingEdges, {
            flowKeys: sceneKeys,
            animatedKeys: sceneAnimatedKeys,
            playing: Boolean(scenePlayer && scenePlayer.playing),
        });
    }, [flowingEdges, sceneStep, sceneSyms, sceneKeys, sceneAnimatedKeys, scenePlayer]);


    // Apply selection highlighting after scene classes so both can coexist.
    const highlightedEdges = useMemo(
        () => decorateRelatedEdges(sceneEdges, scope?.related, Boolean(focus)),
        [sceneEdges, scope, focus],
    );


    // Band panels are derived from the live node positions, so dragging a node or hitting
    // 自动布局 moves the panel with its cards. Every level uses the same titled panel (L0
    // block, L1 module, L2 band); the title strip carries the fold toggle.
    const displayNodes = useMemo(() => {
        if (!model) {
            return focusedNodes;
        }
        const areas = clusterAreaNodes(focusedNodes, model.bands).map((node) => ({
            ...node,
            data: { ...node.data, onToggleBand: toggleBand },
        }));
        return areas.concat(focusedNodes);
    }, [focusedNodes, model, toggleBand]);


    // One overlay layer owns every edge label: placement is a pure function over the
    // rendered nodes/edges, so labels never fight React Flow's built-in label box.
    const labelEntries = useMemo(() => {
        const labels = buildLabelLayout({
            nodes: displayNodes,
            edges: highlightedEdges,
            positions: new Map(displayNodes.map((node) => [node.id, node.position])),
        });
        const dimmed = new Set();
        for (const edge of highlightedEdges) {
            if (edge.data && edge.data.dimmed) {
                dimmed.add(edge.id);
            }
        }
        if (!dimmed.size && !scope) return labels;
        return labels.map(label => ({
            ...label,
            dimmed: dimmed.has(label.id),
            related: scope?.related.has(label.id),
        }));
    }, [displayNodes, highlightedEdges, scope]);

    const closeView = useCallback(() => {
        setSceneViewOpen(false);
        setViewText(null);
    }, []);

    const openAuthoredView = useCallback((viewId) => {
        if (!viewId) {
            setViewText(null);
            setSceneViewOpen(Boolean(scenePlayer));
            return;
        }
        send({
            type: 'renderView',
            sceneId: scenePlayer?.sceneId || '',
            stepIndex: scenePlayer?.index || 0,
            viewId,
        });
    }, [scenePlayer]);

    // While the scene overview is open it is the dock's picture; otherwise the dock shows
    // whatever picture the host pushed (an authored view / 本帧生成图).
    const dockView = sceneViewOpen && sceneOverview ? sceneOverview : viewText;
    // The dock offers framework only on L2; a step projection does not carry a level,
    // so fall back to the step's (then the canvas's) level.
    const viewLevel = dockView
        ? (dockView.level != null ? dockView.level : sceneStep ? sceneStep.level : model ? model.level : 0)
        : 0;
    // Focus = the current step's symbols at the layer on screen (the lifted symbols when
    // the scene is authored on another layer), so only that step stays bright. While a
    // step on another layer is still switching, there is no focus yet (dimming against
    // symbols the picture does not contain would grey out the whole chain).
    const sceneViewFocus = sceneLevelReady && sceneStep
        ? (sceneSyms && sceneSyms.size > 0 ? Array.from(sceneSyms) : sceneStep.syms)
        : null;

    function openWork(tab, sym) {
        if (scenePlayer) setScenePlayer(current => current && ({ ...current, playing: false }));
        setWork({ tab, sym: sym || sceneStep?.syms?.[0] || selection.nodeIds[0] });
    }
    return (
        <div className="cf-app">

            {connectLost ? (
                <div className="cf-conn-lost" role="alert">
                    <b>画布未连接</b>
                    <span>还没有收到宿主发来的模型数据，宿主可能没有响应。</span>
                    <div className="cf-conn-lost-actions">
                        <button type="button" className="cf-btn" onClick={() => send({ type: 'refresh' })}>刷新</button>
                        <button
                            type="button"
                            className="cf-btn"
                            onClick={() => {
                                try {
                                    void rf.fitView({ padding: 0.2, duration: 300 });
                                } catch (error) {
                                    /* nothing laid out yet */
                                }
                            }}
                        >
                            居中
                        </button>
                    </div>
                </div>
            ) : null}
            <TopBar
                onWork={model?.workbench ? id => openWork(id) : null}
                model={model}
                architectures={availableScopes}
                activeScope={activeScope}
                onScope={setActiveScope}
                authoredViews={scopedViews}
                activeViewId={viewText?.viewId || ''}
                onOpenAuthoredView={openAuthoredView}
                selection={selection}
                status={status}
                search={searchBox}
                onLevel={changeLevel}
                onCrumb={gotoCrumb}
                onNewNode={requestNewNode}
                onAutoLayout={autoLayout}
                focusOn={focusOn}
                onToggleFocus={() => setFocusOn((value) => !value)}
                flowing={flowing}
                onToggleFlow={() => setFlowing((value) => !value)}
                history={history}
                onUndo={requestUndo}
                onRedo={requestRedo}
                onExportDrawio={exportDrawio}
                l2Compact={l2Compact}
                onToggleL2Compact={toggleL2View}
            />
            {loadError ? (
                <div className="cf-error cf-error-sticky" role="alert" id="cf-load-error">
                    画布数据读取失败：{loadError}（修复 .cfiwv/groups.yaml 后刷新画布）
                </div>
            ) : null}
            {error && !loadError ? (
                <div className="cf-error" role="alert" id="cf-error">
                    {error}
                </div>
            ) : null}
            <div className="cf-body">
                {(
                <div className="cf-canvas" ref={canvasRef} data-detail={detail}>
                    <BandPanel
                        bands={bands}
                        hidden={hiddenBands}
                        onToggle={toggleBand}
                        onExpandAll={expandAll}
                        collapsed={bandPanelCollapsed}
                        onToggleCollapsed={() => setBandPanelCollapsed((value) => !value)}
                    />
                    <ReactFlow
                        className="cf-flow"
                        nodes={displayNodes}
                        edges={highlightedEdges}
                        nodeTypes={nodeTypes}
                        edgeTypes={EDGE_TYPES}
                        onNodesChange={onNodesChange}
                        onEdgesChange={onEdgesChange}
                        onSelectionChange={onSelectionChange}
                        onConnect={onConnect}
                        onReconnect={onReconnect}
                        onReconnectStart={onReconnectStart}
                        onConnectStart={onConnectStart}
                        onConnectEnd={onConnectEnd}
                        onNodeClick={onNodeClick}
                        onNodeDoubleClick={onNodeDoubleClick}
                        onNodeContextMenu={onNodeContextMenu}
                        onEdgeClick={showEdge}
                        onEdgeContextMenu={onEdgeContextMenu}
                        onPaneContextMenu={onPaneContextMenu}
                        onNodeDragStart={onNodeDragStart}
                        onNodeDragStop={onNodeDragStop}
                        nodesDraggable
                        nodesConnectable
                        connectionMode="loose"
                        connectionLineStyle={{ stroke: '#4aa3ff', strokeWidth: 2, strokeDasharray: '6 4' }}
                        selectionOnDrag
                        panOnDrag={[1, 2]}
                        nodeClickDistance={6}
                        selectionMode="partial"
                        multiSelectionKeyCode={['Control', 'Meta']}
                        deleteKeyCode={null}
                        zoomOnDoubleClick={false}
                        minZoom={0.2}
                        maxZoom={2.5}
                    >
                        <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#2a3444" />
                        {edgeDots.length > 0 || labelEntries.length > 0 ? (
                            <ViewportPortal>
                                {edgeDots.map((dot) => (
                                    <div
                                        key={dot.key}
                                        className="cf-edge-dot"
                                        style={{
                                            left: dot.x - 4,
                                            top: dot.y - 4,
                                            background: dot.color,
                                        }}
                                    />
                                ))}
                                {detail !== 'overview' && <LabelLayer labels={labelEntries} />}
                            </ViewportPortal>
                        ) : null}
                    </ReactFlow>
                    {ctxMenu ? (
                        <div
                            className="cf-ctx-menu"
                            ref={ctxMenuRef}
                            role="menu"
                            style={{ left: ctxMenu.x, top: ctxMenu.y }}
                            onContextMenu={(event) => event.preventDefault()}
                        >
                            {ctxMenu.kind === 'pane' ? (
                                <>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item"
                                        disabled={!history.undo}
                                        onClick={() => {
                                            closeCtxMenu();
                                            requestUndo();
                                        }}
                                    >
                                        撤销
                                    </button>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item"
                                        disabled={!history.redo}
                                        onClick={() => {
                                            closeCtxMenu();
                                            requestRedo();
                                        }}
                                    >
                                        重做
                                    </button>
                                    <div className="cf-ctx-sep" role="separator" />
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item"
                                        onClick={() => {
                                            closeCtxMenu();
                                            autoLayout();
                                        }}
                                    >
                                        自动整理
                                    </button>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item"
                                        onClick={() => {
                                            closeCtxMenu();
                                            exportDrawio();
                                        }}
                                    >
                                        导出 .drawio
                                    </button>
                                </>
                            ) : ctxMenu.node?.stub ? (
                                <button type="button" role="menuitem" className="cf-ctx-item" onClick={() => {
                                    closeCtxMenu();
                                    toggleBand(ctxMenu.node.band.id);
                                }}>展开分区</button>
                            ) : ctxMenu.kind === 'node' ? (
                                <>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item"
                                        onClick={() => {
                                            const picked = ctxMenu.node;
                                            closeCtxMenu();
                                            openNodeFromMenu(picked);
                                        }}
                                    >
                                        {ctxMenu.node && ctxMenu.node.kind === 'group' ? '进入组' : '打开代码'}
                                    </button>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item"
                                        disabled={!model?.workbench || !ctxMenu.node || ctxMenu.node.stub || !ctxMenu.node.sym}
                                        onClick={() => {
                                            const picked = ctxMenu.node;
                                            closeCtxMenu();
                                            if (picked && picked.sym && !picked.stub) {
                                                startCard({ manual:false, deep:true, kind:'node', anchor:picked.sym });
                                            }
                                        }}
                                    >
                                        深入说明
                                    </button>
                                    <div className="cf-ctx-sep" role="separator" />
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item cf-ctx-danger"
                                        onClick={() => {
                                            const sym = ctxMenu.node ? ctxMenu.node.sym : '';
                                            closeCtxMenu();
                                            if (sym) {
                                                removeFromCanvas([sym], []);
                                            }
                                        }}
                                    >
                                        从画布移除
                                    </button>
                                </>
                            ) : (
                                <>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item"
                                        disabled={!model?.workbench || !ctxMenu.edge || !ctxMenu.edge.from || !ctxMenu.edge.to}
                                        onClick={() => {
                                            const picked = ctxMenu.edge;
                                            closeCtxMenu();
                                            if (picked && picked.from && picked.to) {
                                                startCard({
                                                    manual:false,
                                                    deep:true,
                                                    kind:'edge',
                                                    anchor:picked.from,
                                                    to:picked.to,
                                                    edgeId:picked.id,
                                                });
                                            }
                                        }}
                                    >
                                        深入说明
                                    </button>
                                    <div className="cf-ctx-sep" role="separator" />
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="cf-ctx-item cf-ctx-danger"
                                        onClick={() => {
                                            const edgeId = ctxMenu.edge ? ctxMenu.edge.id : '';
                                            closeCtxMenu();
                                            if (edgeId) {
                                                removeFromCanvas([], [edgeId]);
                                            }
                                        }}
                                    >
                                        删除这条边
                                    </button>
                                </>
                            )}
                        </div>
                    ) : null}
                    <SceneCaption
                        step={sceneStep}
                        notice={browsing ? '自由查看 · 播放返回本步' : sceneNotice}
                        frame={sceneFrame}
                        scene={activeScene}
                        index={scenePlayer ? scenePlayer.index : 0}
                        playing={Boolean(scenePlayer && scenePlayer.playing)}
                        onToggle={togglePlayback}
                        onExit={exitScene}
                    />
                    {empty ? (
                        <div className="cf-empty" id="cf-empty">
                            <b>{model.workbench?.concepts.length ? '已有 ' + model.workbench.concepts.length + ' 张知识卡' : '从哪里开始？'}</b>
                            <div>已有代码可在编辑器按 Ctrl+Alt+J 接入函数。</div>
                            {model.workbench && <div className="cf-start">
                                <button className="cf-btn cf-btn-primary" onClick={() => startCard()}>向 AI 说目标　Ctrl+Alt+U</button>
                                <button className="cf-btn" onClick={requestNewNode}>添加节点</button>
                            </div>}
                        </div>
                    ) : null}
                </div>
                )}
                {model?.workbench && <Workbench data={model.workbench} views={scopedViews} architectureObjects={(model.architectureObjects || []).filter(item => !activeScope || item.scope === activeScope)} architectureMemberships={model.architectureMemberships || []} architectureRelations={model.architectureRelations || []} request={work} close={() => setWork(null)}
                    {...{cardRequest, selection:resolved.source, edges:model.edges, setStatus, keepVisible, sceneFocus}}
                    scenes={sceneList} history={history} play={id => beginScene(id, undefined, scenePlayer?.preview)} />}
                <div className="cf-right" data-closed={rightClosed}>
                    <div className="cf-right-tabs">
                        <button className="cf-btn cf-side-switch" aria-expanded={!rightClosed}
                            title={rightClosed ? '展开侧栏' : '收起侧栏'} onClick={() => setRightClosed(!rightClosed)}>
                            {rightClosed ? '‹' : '›'}
                        </button>
                        <button
                            type="button"
                            className={'cf-tab' + (rightTab === 'inspector' ? ' cf-tab-active' : '')}
                            onClick={() => { setRightTab('inspector'); setRightClosed(false); }}
                        >
                            属性
                        </button>
                        <button
                            type="button"
                            className={'cf-tab' + (rightTab === 'scenes' ? ' cf-tab-active' : '')}
                            onClick={() => { setRightTab('scenes'); setRightClosed(false); }}
                        >
                            方案
                        </button>
                    </div>
                    <div className="cf-right-body">
                        {rightTab === 'scenes' && composer.draft && !scenePlayer && model ? (
                            <SceneComposer {...{ composer,model,selection }} />
                        ) : rightTab === 'scenes' ? (
                            <ScenePanel
                                preview={!!scenePlayer?.preview}
                                data={model?.workbench}
                                sceneFocus={sceneFocus}
                                selection={resolved.source}
                                askStep={startCard}
                                notice={composer.notice}
                                onCompose={composer.draft || !model ? null : () => {
                                    setSceneQuery('');
                                    composer.start(sceneList, activeScene, scenePlayer?.index);
                                    if (activeScene) exitScene({keepTab:true});
                                }}
                                query={sceneQuery} setQuery={setSceneQuery}
                                selected={resolved.source.nodeIds[0]}
                                onOpenView={openStepView}
                                onCreateFrameView={(kind) => {
                                    if (!scenePlayer) {
                                        return;
                                    }
                                    send({ type: 'createFrameView', sceneId: scenePlayer.sceneId, stepIndex: scenePlayer.index, kind });
                                }}
                                scenes={sceneList}
                                issues={sceneIssues}
                                error={sceneError}
                                level={model ? model.level : 0}
                                activeId={scenePlayer ? scenePlayer.sceneId : null}
                                index={scenePlayer ? scenePlayer.index : 0}
                                playing={Boolean(scenePlayer && scenePlayer.playing)}
                                intervalSec={sceneIntervalSec}
                                onPlay={beginScene}
                                onToggle={togglePlayback}
                                onPrev={() => seekStep(scenePlayer.index - 1)}
                                onNext={() => seekStep(scenePlayer.index + 1)}
                                onStep={seekStep}
                                onExit={exitScene}
                                onBack={() => exitScene({ keepTab: true })}
                                onInterval={(sec) => setSceneIntervalSec(sec)}
                                singleStep={sceneSingleStep}
                                onSingleStep={() => setSceneSingleStep((value) => !value)}
                            />
                        ) : scenePlayer || !explainState ? (
                            <Inspector
                                onEnter={enterGroup}
                                scenes={sceneList}
                                onScene={!scenePlayer && !composer.draft ? beginScene : null}
                                onCard={startCard}
                                onDeepExplain={startCard}
                                resolved={resolved}
                                onLocate={pickSearchResult}
                                onRevealLink={(edge,level) => reveal([edge.from, edge.to], edge, level)}
                                onToggleBand={toggleBand}
                                onWork={model?.workbench ? openWork : null}
                                model={model}
                                selection={selection}
                                onExplain={scenePlayer ? null : explainAnchor}
                            />
                        ) : (
                            <ExplainPanel
                                result={explainState.result}
                                index={explainState.index}
                                candidates={explainState.candidates}
                                query={explainState.query}
                                onPick={explainAnchor}
                                onStep={onExplainStep}
                                onClose={closeExplain}
                            />
                        )}
                    </div>
                </div>
            </div>
            {dockView ? (
                <ViewDock
                    view={dockView}
                    authoredViews={scopedViews}
                    data={model?.workbench} selected={selection.nodeIds}
                    kinds={viewKindsFor(viewLevel)}
                    level={viewLevel}
                    focus={sceneViewFocus}
                    current={sceneViewOpen ? scenePlayer?.index : null}
                    onStep={sceneViewOpen ? seekStep : null}
                    onClose={closeView}
                    onOpenAuthoredView={openAuthoredView}
                    onKind={(kind) => {
                        // The overview is local: switching the dressing only re-lays the
                        // same node set out locally, it never asks the host for a picture.
                        if (sceneViewOpen) {
                            setSceneViewKind(kind);
                            return;
                        }
                        if (!viewText) {
                            return;
                        }
                        send({
                            type: 'renderView',
                            sceneId: viewText.sceneId || (scenePlayer ? scenePlayer.sceneId : ''),
                            stepIndex: viewText.stepIndex != null ? viewText.stepIndex : scenePlayer ? scenePlayer.index : 0,
                            kind,
                            viewId: viewText.viewId,
                        });
                    }}
                    onNodeFocus={(sym) => {
                        setSelection({ nodeIds: [sym], edgeIds: [] });
                        setNodes((current) => current.map((node) => ({ ...node, selected: node.id === sym })));
                        // Paused: clicking a node in the whole-scene picture walks the
                        // reader to the FIRST step that talks about it. The picture itself
                        // never changes, only the focus/highlight.
                        if (sceneViewOpen && sceneOverview && scenePlayer && !scenePlayer.playing) {
                            const index = stepIndexOfSym(activeScene ? activeScene.steps : [], sym, {
                                level: model ? model.level : 0,
                                liftIndex: model ? model.liftIndex : {},
                                model,
                            });
                            if (index >= 0 && index !== scenePlayer.index) {
                                seekStep(index);
                            }
                        }
                    }}
                    onOpenNode={(sym) => {
                        // Double click: a container drills in, a function/method opens its code.
                        if (sym.startsWith('group:')) {
                            const id = groupIdOf(sym);
                            if (id) {
                                enterGroup(id);
                            }
                            return;
                        }
                        if (sym.startsWith('function:') || sym.startsWith('method:')) {
                            send({ type: 'openLocation', sym });
                        }
                    }}
                />
            ) : null}
        </div>
    );
}
