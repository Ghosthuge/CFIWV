// media/canvas/viewRender.jsx
// Draw one projected step (cfiwv-view-spec/1) as inline SVG.
//
// The spec is a pure projection of a scene step (see src/core/viewProject.ts):
// lanes / nodes / edges only, no positions. Positions are computed here so the
// drawer can show a picture instead of Mermaid text without another dependency.
// Clicking a function node jumps back to code via the caller's onOpenNode.

import React, { useMemo, useEffect, useRef } from 'react';
import { callDepths } from '../../src/core/viewProject';
import { pathFromPoints } from './routing.js';
import { NODE_H, PAD, COLORS, labelOf, nodeWidth, layoutDiagram } from './viewLayout.js';

const SEQ_HEAD = 40;
const SEQ_STEP = 42;
const EVENT_W = 216;

/** Fit a label into `width` px, counting CJK glyphs wider than latin ones. */
function clipText(text, width) {
    const source = String(text);
    let used = 0;
    let out = '';
    for (const char of source) {
        const advance = char.codePointAt(0) > 0x2e80 ? 12 : 7;
        if (used + advance > width - 18) {
            return out + '…';
        }
        used += advance;
        out += char;
    }
    return out;
}

function layoutSequence(spec) {
    const nodes = spec.nodes;
    const widthOf = nodes.map((node) => nodeWidth(labelOf(node)));
    const gap = 46;
    const positions = [];
    let left = PAD + EVENT_W;
    nodes.forEach((node, index) => {
        positions.push({ node, x: left, y: PAD, w: widthOf[index], h: NODE_H });
        left += widthOf[index] + gap;
    });
    const width = Math.max(left - gap + PAD, 360);
    const edges = spec.edges || [];
    const height = PAD + SEQ_HEAD + Math.max(1, edges.length) * SEQ_STEP + 28;
    return { width, height, positions: new Map(positions.map((p) => [p.node.id, p])), edges, kind: 'sequence' };
}

function Node({ layout, color, onOpenNode, onNodeFocus, dim }) {
    const { node, x, y, w, h } = layout;
    const openable = typeof onOpenNode === 'function';
    const label = clipText(labelOf(node), w);
    return (
        <g
            className={'cf-view-node' + (openable ? ' cf-view-node-link' : '') + (dim ? ' cf-view-node-dim' : '')}
            transform={`translate(${x},${y})`}
            onClick={() => onNodeFocus && onNodeFocus(node.sym)}
            onDoubleClick={openable ? () => onOpenNode(node.sym) : undefined}
        >
            <title>{node.sym}</title>
            <rect width={w} height={h} rx={8} />
            <rect width={4} height={h} rx={2} style={{ fill: color }} className="cf-view-node-bar" />
            <text x={w / 2 + 2} y={h / 2 + 4} textAnchor="middle">{label}</text>
        </g>
    );
}

function Message({ event, row, drawing, current, onStep }) {
    const from = drawing.positions.get(event.from);
    const to = drawing.positions.get(event.to);
    const active = current != null && current === event.stepIndex;
    const ref = useRef(null);
    useEffect(() => {
        if (active && ref.current) ref.current.scrollIntoView({ block:'nearest', inline:'nearest' });
    }, [active]);
    if (!from || !to) return null;
    const start = from.x + from.w / 2;
    const end = to.x + to.w / 2;
    const path = start === end
        ? `M${start},-8 h26 v16 h-24`
        : `M${start},0 H${end}`;
    const label = event.label || (start === end ? '内部处理' : '交互');
    const number = (event.stepIndex ?? row) + 1;
    const jump = onStep && event.stepIndex != null ? () => onStep(event.stepIndex) : undefined;
    return (
        <g className="cf-view-edge cf-message" aria-current={active ? 'step' : undefined}
            transform={`translate(0,${PAD + SEQ_HEAD + (row + .5) * SEQ_STEP})`}
            role={jump ? 'button' : undefined} tabIndex={jump ? 0 : undefined}
            onClick={jump} onKeyDown={e => {
                if (jump && ['Enter',' '].includes(e.key)) { e.preventDefault(); e.stopPropagation(); jump(); }
            }}>
            <title>{number + ' · ' + label + '  ' + labelOf(from.node) + ' → ' + labelOf(to.node)}</title>
            <rect x={PAD} y={-18} width={drawing.width - 2 * PAD} height={36} rx={6}/>
            <text x={PAD + 12} y={4}>{String(number).padStart(2,'0')}</text>
            <text x={PAD + 46} y={4}>{clipText(label, EVENT_W - 32)}</text>
            <path d={path} markerEnd="url(#cf-view-arrow)" />
            <circle ref={ref} cx={start} cy={start === end ? -8 : 0} r={3} />
        </g>
    );
}

function Edge({ d, label, labelX, labelY, dim }) {
    return (
        <g className={'cf-view-edge' + (dim ? ' cf-view-edge-dim' : '')}>
            <path d={d} markerEnd="url(#cf-view-arrow)" />
            {label ? <text x={labelX} y={labelY} textAnchor="middle">{label}</text> : null}
        </g>
    );
}

export default function ViewSvg({ spec, onOpenNode, onNodeFocus, focus, current, onStep }) {
    /**
     * Focus = the syms the current step is about. Nodes / edges outside it fade, so a
     * diagram can be a full reading of the level and still highlight one step of a scene.
     */
    const focusSet = useMemo(() => {
        if (!Array.isArray(focus)) {
            return null;
        }
        const set = new Set(focus.filter((sym) => typeof sym === 'string' && sym));
        return set.size > 0 ? set : null;
    }, [focus]);
    const dimEdge = (edge) => {
        if (!focusSet) {
            return false;
        }
        const from = edge.nodeFrom;
        const to = edge.nodeTo;
        return !(from && to && focusSet.has(from) && focusSet.has(to));
    };
    const drawing = useMemo(() => {
        if (!spec || !Array.isArray(spec.nodes) || !spec.nodes.length) {
            return null;
        }
        if (spec.kind === 'sequence') {
            return layoutSequence(spec);
        }
        // The core computes cycle-safe shortest hops. Edge order is reserved for playback.
        return layoutDiagram(spec, spec.kind === 'callflow' ? callDepths(spec) : undefined);
    }, [spec]);

    if (!drawing) {
        return <div className="cf-view-empty">这一步没有可画的内容。</div>;
    }

    const nodeMap = spec.nodes;
    const colorOf = (node) => {
        if (drawing.kind !== 'swimlane') {
            return COLORS[0];
        }
        const index = (spec.lanes || []).findIndex((lane) => lane.id === node.lane);
        return COLORS[(index < 0 ? 0 : index) % COLORS.length];
    };

    const edges = drawing.edges;
    const edgeViews = [];
    if (drawing.kind !== 'sequence') edges.forEach((edge, index) => {
        if (!drawing.position.has(edge.from) || !drawing.position.has(edge.to)) return;
        edgeViews.push({
            key: `e${index}`,
            nodeFrom: edge.from,
            nodeTo: edge.to,
            d: pathFromPoints(edge.points, 4),
            label: edge.label,
            labelX: edge.labelX,
            labelY: edge.labelY,
        });
    });

    return (
        <svg
            className="cf-view-svg"
            width={Math.round(drawing.width)}
            height={Math.round(drawing.height)}
            viewBox={`${drawing.left ?? 0} ${drawing.top ?? 0} ${Math.round(drawing.width)} ${Math.round(drawing.height)}`}
            preserveAspectRatio="xMidYMin meet"
            role={onStep ? 'group' : 'img'}
            aria-label={spec.title || spec.kind}
        >
            <defs>
                <marker id="cf-view-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0,0 L10,5 L0,10 z" className="cf-view-arrow-head" />
                </marker>
            </defs>
            {drawing.kind === 'swimlane'
                ? drawing.bands.map((band, index) => (
                    <g key={`band${index}`} className="cf-view-lane">
                        <rect x={band.x} y={band.y} width={band.w} height={band.h} rx={10} />
                        <rect x={band.x} y={band.y} width={4} height={band.h} rx={2} fill={band.color} />
                        <text x={band.x + 14} y={band.y + 17}>{band.lane.title}</text>
                    </g>
                ))
                : null}
            {drawing.kind === 'sequence'
                ? drawing.positions && [...drawing.positions.values()].map((item, index) => (
                    <line
                        key={`life${index}`}
                        className="cf-view-life"
                        x1={item.x + item.w / 2}
                        y1={item.y + item.h}
                        x2={item.x + item.w / 2}
                        y2={drawing.height - 16}
                    />
                ))
                : null}
            {drawing.kind === 'sequence' && edges.map((event,row) => (
                <Message key={row} {...{ event, row, drawing, current, onStep }} />
            ))}
            {edgeViews.map((edge) => (
                <Edge key={edge.key} d={edge.d} label={edge.label} labelX={edge.labelX} labelY={edge.labelY} dim={dimEdge(edge)} />
            ))}
            {drawing.kind === 'sequence'
                ? [...drawing.positions.values()].map((item, index) => (
                    <Node key={`n${index}`} layout={item} color={COLORS[index % COLORS.length]} onOpenNode={onOpenNode} onNodeFocus={onNodeFocus} dim={Boolean(focusSet && !focusSet.has(item.node.sym))} />
                ))
                : nodeMap.map((node) => {
                    const layout = drawing.position.get(node.id);
                    return layout ? (
                        <Node
                            key={node.id}
                            layout={layout}
                            color={colorOf(node)}
                            onOpenNode={onOpenNode}
                            onNodeFocus={onNodeFocus}
                            dim={Boolean(focusSet && !focusSet.has(node.sym))}
                        />
                    ) : null;
                })}
        </svg>
    );
}
