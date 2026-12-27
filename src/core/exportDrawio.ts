// Draw.io (mxGraph) export of the canvas map.
//
// One-way export: the canvas stays the source of truth, `.drawio` is something you hand to
// someone who lives in diagrams.net. The layout is deliberately boring — modules stacked as
// swimlanes, blocks side by side, functions stacked inside — because draw.io users re-layout
// by hand anyway; what matters is that the hierarchy and the labels are right.
import type { CanvasEdge, CanvasModel, CanvasNode } from './canvasModel';

type GroupLike = { id: string; title: string };

export interface DrawioOptions {
    /** Diagram name shown in diagrams.net. */
    name?: string;
}

export interface DrawioResult {
    xml: string;
    nodes: number;
    edges: number;
    modules: number;
    blocks: number;
    /** The model edges that actually made it into the document (order = model order). */
    drawnEdges: CanvasEdge[];
}

const NODE_W = 220;
const NODE_H = 36;
const NODE_GAP = 10;
const BLOCK_PAD = 12;
const BLOCK_HEAD = 30;
const MODULE_PAD = 16;
const MODULE_HEAD = 34;
const MODULE_GAP = 32;
const MODULE_COLS = 3;

function escapeXml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function shortName(label: string): string {
    return label.length > 34 ? `${label.slice(0, 33)}…` : label;
}

function ancestorOf(node: CanvasNode, level: 1 | 2): GroupLike | undefined {
    const hit = (node.ancestors ?? []).find((entry) => entry.level === level);
    return hit ? { id: hit.id, title: hit.title } : undefined;
}

interface PlacedNode {
    node: CanvasNode;
    x: number;
    y: number;
    cellId: string;
}

/**
 * Turn a canvas model (L0 is the useful one: functions in their blocks in their modules)
 * into mxGraph XML.
 */
export function drawioFromModel(model: CanvasModel, options: DrawioOptions = {}): DrawioResult {
    const cellIds = new Map<string, string>();
    let nextId = 2;
    const mkId = (): string => `c${nextId++}`;

    const modules = new Map<string, { id: string; title: string; blocks: Map<string, { id: string; title: string; nodes: CanvasNode[] }>; loose: CanvasNode[] }>();
    const moduleOrder: string[] = [];

    for (const node of model.nodes) {
        const module = ancestorOf(node, 2);
        const key = module ? module.id : '__unassigned__';
        if (!modules.has(key)) {
            modules.set(key, {
                id: key,
                title: module ? module.title : '未归入模块',
                blocks: new Map(),
                loose: [],
            });
            moduleOrder.push(key);
        }
        const entry = modules.get(key)!;
        const block = ancestorOf(node, 1);
        if (!block) {
            entry.loose.push(node);
            continue;
        }
        if (!entry.blocks.has(block.id)) {
            entry.blocks.set(block.id, { id: block.id, title: block.title, nodes: [] });
        }
        entry.blocks.get(block.id)!.nodes.push(node);
    }

    const placed: PlacedNode[] = [];
    const cells: string[] = [];
    let moduleX = 0;
    let moduleY = 0;
    let rowHeight = 0;
    let column = 0;

    for (const key of moduleOrder) {
        const entry = modules.get(key)!;
        const blockList = Array.from(entry.blocks.values());
        // Block geometry first: width is fixed, height follows the function count.
        const blockSizes = blockList.map((block) => ({
            block,
            w: NODE_W + BLOCK_PAD * 2,
            h: BLOCK_HEAD + block.nodes.length * (NODE_H + NODE_GAP) + BLOCK_PAD,
        }));
        const looseSize = entry.loose.length > 0
            ? { w: NODE_W + BLOCK_PAD * 2, h: BLOCK_HEAD + entry.loose.length * (NODE_H + NODE_GAP) + BLOCK_PAD }
            : undefined;
        const contentW =
            (blockSizes.reduce((sum, size) => sum + size.w, 0) +
                Math.max(0, blockSizes.length - 1) * NODE_GAP +
                (looseSize ? looseSize.w + NODE_GAP : 0)) || NODE_W + BLOCK_PAD * 2;
        const contentH = Math.max(
            blockSizes.reduce((max, size) => Math.max(max, size.h), 0),
            looseSize ? looseSize.h : 0,
            NODE_H,
        );
        const moduleW = Math.max(contentW + MODULE_PAD * 2, 260);
        const moduleH = MODULE_HEAD + contentH + MODULE_PAD;

        const moduleId = mkId();
        const moduleStyle = 'swimlane;html=1;startSize=30;rounded=1;arcSize=4;collapsible=0;fontSize=14;fontStyle=1;fillColor=#f3f6fb;strokeColor=#94a3b8;';
        cells.push(
            `<mxCell id="${moduleId}" value="${escapeXml(entry.title)}" style="${moduleStyle}" vertex="1" parent="1">` +
                `<mxGeometry x="${moduleX}" y="${moduleY}" width="${moduleW}" height="${moduleH}" as="geometry"/></mxCell>`,
        );

        let cursorX = moduleX + MODULE_PAD;
        for (const { block, w, h } of blockSizes) {
            const blockId = mkId();
            cells.push(
                `<mxCell id="${blockId}" value="${escapeXml(block.title)}" style="swimlane;html=1;startSize=26;rounded=1;arcSize=6;collapsible=0;fontSize=12;fillColor=#ffffff;strokeColor=#cbd5e1;" vertex="1" parent="${moduleId}">` +
                    `<mxGeometry x="${cursorX - moduleX}" y="${MODULE_HEAD}" width="${w}" height="${h}" as="geometry"/></mxCell>`,
            );
            block.nodes.forEach((node, index) => {
                const cellId = mkId();
                cellIds.set(node.sym, cellId);
                cells.push(
                    `<mxCell id="${cellId}" value="${escapeXml(shortName(node.label))}" style="rounded=1;arcSize=8;html=1;fontSize=11;fillColor=${
                        node.level > 0 ? '#eef5fd' : '#ffffff'
                    };strokeColor=#94a3b8;align=left;spacingLeft=8;" vertex="1" parent="${blockId}">` +
                        `<mxGeometry x="${BLOCK_PAD}" y="${BLOCK_HEAD + index * (NODE_H + NODE_GAP)}" width="${NODE_W}" height="${NODE_H}" as="geometry"/></mxCell>`,
                );
                placed.push({ node, x: cursorX, y: moduleY + MODULE_HEAD, cellId });
            });
            cursorX += w + NODE_GAP;
        }
        if (looseSize) {
            const blockId = mkId();
            cells.push(
                `<mxCell id="${blockId}" value="未归入构件" style="swimlane;html=1;startSize=26;rounded=1;arcSize=6;collapsible=0;fontSize=12;fillColor=#ffffff;strokeColor=#cbd5e1;" vertex="1" parent="${moduleId}">` +
                    `<mxGeometry x="${cursorX - moduleX}" y="${MODULE_HEAD}" width="${looseSize.w}" height="${looseSize.h}" as="geometry"/></mxCell>`,
            );
            entry.loose.forEach((node, index) => {
                const cellId = mkId();
                cellIds.set(node.sym, cellId);
                cells.push(
                    `<mxCell id="${cellId}" value="${escapeXml(shortName(node.label))}" style="rounded=1;arcSize=8;html=1;fontSize=11;fillColor=#ffffff;strokeColor=#94a3b8;align=left;spacingLeft=8;" vertex="1" parent="${blockId}">` +
                        `<mxGeometry x="${BLOCK_PAD}" y="${BLOCK_HEAD + index * (NODE_H + NODE_GAP)}" width="${NODE_W}" height="${NODE_H}" as="geometry"/></mxCell>`,
                );
            });
        }

        moduleX += moduleW + MODULE_GAP;
        rowHeight = Math.max(rowHeight, moduleH);
        column += 1;
        if (column >= MODULE_COLS) {
            column = 0;
            moduleX = 0;
            moduleY += rowHeight + MODULE_GAP;
            rowHeight = 0;
        }
    }

    let edgeCount = 0;
    const drawnEdges: CanvasEdge[] = [];
    for (const edge of model.edges) {
        const from = cellIds.get(edge.from);
        const to = cellIds.get(edge.to);
        if (!from || !to) {
            continue;
        }
        const label = edge.label ? ` value="${escapeXml(edge.label)}"` : ' value=""';
        const style = 'edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;endArrow=block;endFill=1;strokeColor=#64748b;fontSize=10;';
        cells.push(
            `<mxCell id="${mkId()}"${label} style="${style}" edge="1" parent="1" source="${from}" target="${to}">` +
                `<mxGeometry relative="1" as="geometry"/></mxCell>`,
        );
        edgeCount += 1;
        drawnEdges.push(edge);
    }

    const name = options.name && options.name.trim() ? options.name.trim() : 'CFIWV map';
    const xml =
        `<mxfile host="cfiwv" version="1.0"><diagram id="cfiwv-map" name="${escapeXml(name)}">` +
        `<mxGraphModel dx="1440" dy="900" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1654" pageHeight="1169" math="0" shadow="0">` +
        '<root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
        cells.join('') +
        '</root></mxGraphModel></diagram></mxfile>\n';

    return {
        xml,
        nodes: cellIds.size,
        edges: edgeCount,
        modules: moduleOrder.length,
        // Loose nodes inside a module still get an「未归入构件」swimlane, so count it.
        blocks:
            Array.from(modules.values()).reduce((sum, entry) => sum + entry.blocks.size, 0) +
            Array.from(modules.values()).filter((entry) => entry.loose.length > 0).length,
        drawnEdges,
    };
}

/** Edges the exporter could not draw (endpoints outside the model) — for CLI warnings. */
export function droppedEdges(model: CanvasModel, result: DrawioResult): CanvasEdge[] {
    const drawn = new Set(result.drawnEdges ?? []);
    return model.edges.filter((edge) => !drawn.has(edge));
}
