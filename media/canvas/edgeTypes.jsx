// media/canvas/edgeTypes.jsx
// Custom canvas edges. Both kinds take their polyline from edgeGeometry.routeEdge — the same
// module the label layer and the metrics use — so the drawn `d` and the measured path are
// one geometry (scripts/canvas-geometry-check.mjs keeps that honest against the DOM).
//
//   cfChannelEdge  cross-band edge through the gutter between two adjacent bands
//   cfStepEdge     same-band / non-adjacent-band edge (one turn into a middle lane)
//   cfBundleEdge   legacy double-line bundle (never produced by model.js today)
//
// Bundles are drawn as a double line, never dashed: dashed is reserved for motion.

import React from 'react';
import { BaseEdge, getBezierPath } from '@xyflow/react';
import { routeEdge } from './edgeGeometry.js';
import { pathFromPoints } from './routing.js';

const BG = '#0f141c';

/**
 * Points for one edge from React Flow's resolved handle anchors. The anchors come from
 * React Flow's DOM measurement; edgeGeometry.handlePoint reproduces them for the metrics.
 */
function edgePathPoints({ sourceX, sourceY, targetX, targetY, sourceHandleId, targetHandleId, data, kind }) {
    return routeEdge({
        kind,
        anchors: { source: { x: sourceX, y: sourceY }, target: { x: targetX, y: targetY } },
        data: data || {},
        sourceHandle: sourceHandleId || 'r',
        targetHandle: targetHandleId || 'l',
    });
}

/** Shared drawing body: normal edges, double-line summaries, optional motion dash. */
function EdgeBody({ id, path, markerEnd, markerStart, style, selected, summary, flow }) {
    const stroke = (style && style.stroke) || '#8b95a7';
    const width = (style && style.strokeWidth) || 1.4;
    return (
        <>
            {summary ? (
                <>
                    {/* thick coloured line + background core leaves two parallel strokes */}
                    <BaseEdge id={id} path={path} markerEnd={markerEnd} markerStart={markerStart}
                        style={{ ...style, stroke, strokeWidth: 4, fill: 'none' }} />
                    <path d={path} fill="none" stroke={BG} strokeWidth={2} />
                    <path d={path} fill="none" stroke="transparent" strokeWidth={18} />
                </>
            ) : (
                <>
                    <BaseEdge id={id} path={path} markerEnd={markerEnd} markerStart={markerStart}
                        style={{ ...style, stroke, strokeWidth: width, fill: 'none',
                            filter: selected ? 'drop-shadow(0 0 3px rgba(79,156,249,.6))' : undefined }} />
                    <path d={path} fill="none" stroke="transparent" strokeWidth={18} />
                </>
            )}
            {selected && !flow && !summary && (
                <path className="cf-direction" d={path} fill="none" pointerEvents="none" />
            )}
            {flow && !summary ? (
                <path className="cf-flow-dash" d={path} fill="none" stroke={stroke} strokeWidth={width + 0.6}
                    strokeDasharray="8 6" pointerEvents="none" />
            ) : null}
        </>
    );
}

export function ChannelEdge({ id, sourceX, sourceY, targetX, targetY, sourceHandleId, targetHandleId, markerEnd, markerStart, style, data, selected }) {
    const path = pathFromPoints(edgePathPoints({ sourceX, sourceY, targetX, targetY, sourceHandleId, targetHandleId, data, kind: 'channel' }));
    return (
        <EdgeBody id={id} path={path} markerEnd={markerEnd} markerStart={markerStart} style={style} selected={selected}
            summary={Boolean(data && data.summary)} flow={Boolean(data && data.flow)} />
    );
}

export function StepEdge({ id, sourceX, sourceY, targetX, targetY, sourceHandleId, targetHandleId, markerEnd, markerStart, style, data, selected }) {
    const path = pathFromPoints(edgePathPoints({ sourceX, sourceY, targetX, targetY, sourceHandleId, targetHandleId, data, kind: 'step' }));
    return (
        <EdgeBody id={id} path={path} markerEnd={markerEnd} markerStart={markerStart} style={style} selected={selected}
            summary={Boolean(data && data.summary)} flow={Boolean(data && data.flow)} />
    );
}

export function BundleEdge({
    id,
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    markerEnd,
    markerStart,
    style,
    data,
}) {
    const [path] = getBezierPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
        curvature: 0.25,
    });
    const stroke = (style && style.stroke) || '#b68cff';
    return (
        <>
            <BaseEdge id={id} path={path} markerEnd={markerEnd} markerStart={markerStart}
                style={{ ...style, stroke, strokeWidth: 4, fill: 'none' }} />
            <path d={path} fill="none" stroke={BG} strokeWidth={2} />
            <path d={path} fill="none" stroke="transparent" strokeWidth={16} />
        </>
    );
}

export const EDGE_TYPES = { cfChannelEdge: ChannelEdge, cfStepEdge: StepEdge, cfBundleEdge: BundleEdge };
