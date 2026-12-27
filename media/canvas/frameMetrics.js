// media/canvas/frameMetrics.js
// Assemble one rendered canvas frame and measure it.
//
// This is a thin adapter, not a layout rule: model.js and labelLayout.js build exactly the
// nodes/edges/labels the panel draws (edge polylines come from edgeGeometry, the renderer's
// own geometry source), and layoutMetrics.js counts them. Both
// `scripts/canvas-metrics.cjs` and `test/core/layout-metrics.test.js` go through here, so
// "the number the test pins" and "the number the CLI prints" can never drift apart.
//
// Pure data in (model + positions), pure data out. No React, no DOM, no I/O.

import { clusterIdOf } from './cluster.js';
import { buildFlowEdges, buildFlowNodes, clusterAreaNodes } from './model.js';
import { buildLabelLayout, pathPointsForEdge } from './labelLayout.js';
import { rectOf } from './ports.js';
import { bandRectsOf } from './routing.js';
import { summariseLayout } from './layoutMetrics.js';

/**
 * @param {{ model: object, positions: Map<string,{x:number,y:number}>, hiddenBands?: string[] }} input
 * @returns {{ flowNodes, flowEdges, displayNodes, labels, bands, paths, ignoreBands, nodeRects, summary }}
 */
export function measureFrame({ model, positions, hiddenBands = [] } = {}) {
    const posMap = positions || new Map();
    const hidden = Array.isArray(hiddenBands) ? hiddenBands : [];
    const flowNodes = buildFlowNodes(model, posMap, new Set(), hidden);
    // Folded bands become stubs: they are real cards on screen, and buildFlowEdges routes
    // their edges from `{x: stub.x, y: stub.y}`, so the measured frame needs them too.
    const edgePositions = new Map(posMap);
    const nodeRects = new Map();
    for (const node of flowNodes) {
        edgePositions.set(node.id, node.position);
        nodeRects.set(node.id, rectOf(node.position));
    }
    const flowEdges = buildFlowEdges(model, edgePositions, hidden);
    const bands = bandRectsOf((model && model.nodes) || [], posMap);
    const paths = new Map();
    for (const edge of flowEdges) {
        const points = pathPointsForEdge(edge, { positions: edgePositions, bands });
        if (points.length >= 2) {
            paths.set(edge.id, points);
        }
    }
    // An edge may not be charged for cutting through its own endpoint bands: that is how it
    // gets in and out of them. Anything else it crosses is a real "穿带".
    const nodeBySym = new Map(((model && model.nodes) || []).map((node) => [node.sym, node]));
    const ignoreBands = new Map();
    for (const edge of flowEdges) {
        const ids = new Set();
        for (const end of [edge.source, edge.target]) {
            const node = nodeBySym.get(end);
            if (node) {
                ids.add(clusterIdOf(node));
            }
        }
        ignoreBands.set(edge.id, [...ids]);
    }
    // The panel places labels against the rendered cards; band panels are surfaces, not
    // solids (labelLayout.buildObstacles skips cfBandArea), so the measured frame carries
    // the same panels the canvas draws without turning them into obstacles.
    const displayNodes = flowNodes.concat(clusterAreaNodes(flowNodes));
    const labelPositions = new Map(displayNodes.map((node) => [node.id, node.position]));
    const labels = buildLabelLayout({ nodes: displayNodes, edges: flowEdges, positions: labelPositions, bands });
    const summary = summariseLayout({ edges: flowEdges, paths, labels, bands, ignoreBands, nodeRects });
    return { flowNodes, flowEdges, displayNodes, labels, bands, paths, ignoreBands, nodeRects, summary };
}
