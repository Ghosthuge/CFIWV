// media/canvas/nodes.jsx
// One 228x84 card with a port on each of its four sides.

import React from 'react';
import { Handle, Position } from '@xyflow/react';
import { accentOf, groupIdOf, tintOf } from './model.js';

/**
 * Landing state of a group box (authored `status:` in groups.yaml) -> its corner badge.
 * Three hues that cannot be confused at a glance: blue = still a design, amber = code
 * exists, green = checked against the code. A group without `status` (or with a value this
 * table does not know) gets no badge at all — nothing is drawn and nothing shifts.
 */
const STATUS_BADGE = {
    design: { text: '设计', cls: 'cf-card-status-design' },
    impl: { text: '实现', cls: 'cf-card-status-impl' },
    verified: { text: '已核对', cls: 'cf-card-status-verified' },
};

function statusBadgeOf(node) {
    if (!node || node.kind !== 'group' || typeof node.status !== 'string') {
        return null;
    }
    return Object.prototype.hasOwnProperty.call(STATUS_BADGE, node.status) ? STATUS_BADGE[node.status] : null;
}

const RELATION = { upstream: '上游', downstream: '下游', source: '起点', target: '终点', both: '上下游' };
const EVIDENCE_LABEL = { data: '数据', report: '报告', ref: '参考', claim: '论断', evidence: '证据' };

export function CanvasNode({ data, selected }) {
    const node = data.node || {};
    const dimmed = data.dimmed === true;
    const accent = accentOf(node.color);
    const tint = tintOf(node.color, 0.13);
    const isGroup = node.kind === 'group';
    const evidenceKind = !isGroup && typeof node.evidenceKind === 'string' ? node.evidenceKind : '';
    const badge = statusBadgeOf(node);
    const second = isGroup
        ? '成员 ' + (node.memberCount != null ? node.memberCount : 0)
        : evidenceKind ? (EVIDENCE_LABEL[evidenceKind] || '证据对象') : node.className || '(自由函数)';
    const third = isGroup
        ? '组'
        : node.file
          ? node.line != null
              ? node.file + ':' + node.line
              : node.file
          : '';
    const title = isGroup && groupIdOf(node.sym) ? 'group:' + groupIdOf(node.sym) : node.sym || '';
    return (
        <div
            className={'cf-card' + (isGroup ? ' cf-card-group' : '') + (evidenceKind ? ' cf-card-evidence cf-card-evidence-' + evidenceKind : '') + (selected ? ' cf-card-selected' : '') + (dimmed ? ' cf-card-dim' : '')}
            style={{ '--cf-accent': accent, backgroundColor: tint }}
            data-sym={node.sym}
            data-kind={isGroup ? 'group' : evidenceKind || 'function'}
            data-relation={data.role}
            title={title}
        >
            <div className="cf-card-label" title={node.label || node.baseLabel || ''}>
                {node.label || node.baseLabel || node.sym || ''}
            </div>
            <div className="cf-card-sub" title={second}>
                {RELATION[data.role] && <span className="cf-relation">{RELATION[data.role]}</span>}
                {second}
            </div>
            <div className="cf-card-meta" title={third}>
                {third}
            </div>
            {badge ? (
                <span
                    className={'cf-card-status ' + badge.cls}
                    data-status={node.status}
                    title={'落地状态：' + badge.text}
                >
                    {badge.text}
                </span>
            ) : null}

            <Handle type="source" id="t" position={Position.Top} className="cf-port" style={PORT_STYLE} />
            <Handle type="source" id="r" position={Position.Right} className="cf-port" style={PORT_STYLE} />
            <Handle type="source" id="b" position={Position.Bottom} className="cf-port" style={PORT_STYLE} />
            <Handle type="source" id="l" position={Position.Left} className="cf-port" style={PORT_STYLE} />
        </div>
    );
}

/**
 * Legacy whole-view card, kept for the `module` node type only: nothing produces
 * nodes of this type in the current renderer.
 */
export function ModuleNode({ data, selected }) {
    const node = data.node || {};
    const dimmed = data.dimmed === true;
    const accent = accentOf(node.color);
    const components = Array.isArray(node.components) ? node.components : [];
    const total = components.reduce((sum, component) => sum + (component.count || 0), 0);
    return (
        <div
            className={'cf-module' + (selected ? ' cf-module-selected' : '') + (dimmed ? ' cf-module-dim' : '')}
            style={{ '--cf-accent': accent }}
            title={node.sym || ''}
        >
            <div className="cf-module-head">
                <span className="cf-module-title">{node.label || node.baseLabel || node.sym}</span>
                <span className="cf-module-total">{node.memberCount != null ? node.memberCount : total} 函数</span>
            </div>
            {node.description ? <div className="cf-module-desc">{node.description}</div> : null}
            <div className="cf-module-components">
                {components.length === 0 ? (
                    <div className="cf-module-empty">（未定义构件）</div>
                ) : (
                    components.map((component) => (
                        <div className="cf-module-component" key={component.id}>
                            <span className="cf-module-component-title">{component.title}</span>
                            <span className="cf-module-component-count">{component.count}</span>
                        </div>
                    ))
                )}
            </div>
            <div className="cf-module-foot">模块 · {components.length} 个构件</div>
            <Handle type="source" id="t" position={Position.Top} className="cf-port" style={PORT_STYLE} />
            <Handle type="source" id="r" position={Position.Right} className="cf-port" style={PORT_STYLE} />
            <Handle type="source" id="b" position={Position.Bottom} className="cf-port" style={PORT_STYLE} />
            <Handle type="source" id="l" position={Position.Left} className="cf-port" style={PORT_STYLE} />
        </div>
    );
}

const PORT_STYLE = { pointerEvents: 'all', zIndex: 20 };

/**
 * Band panel: a translucent, titled surface behind the band's cards (L0 block, L1 module or
 * L2 architecture partition — same component at every level). The surface itself stays
 * pointer-events: none (a pan/box-select/card click must never be stolen); only the title
 * strip takes the pointer, so a double click there can fold the band. A folded band keeps
 * its panel (sized around the stub card) so the same gesture expands it again.
 */
export function BandAreaNode({ data }) {
    const band = data.band || {};
    const folded = data.folded === true;
    const title = band.title || band.id || '';
    const accent = typeof band.color === 'string' && band.color.length > 0 ? band.color : '';
    const unit = data.unit || '个模块';
    const count = data.count != null ? data.count : 0;
    const toggle = () => {
        if (typeof data.onToggleBand === 'function' && band.id) {
            data.onToggleBand(band.id);
        }
    };
    return (
        <div
            className={'cf-band-area' + (folded ? ' cf-band-area-folded' : '')}
            data-band={band.id}
            data-folded={folded ? 'true' : 'false'}
            style={accent ? { borderColor: accent } : undefined}
        >
            <div
                className="cf-band-area-head"
                title={'拖动整体移动，双击' + (folded ? '展开' : '折叠') + '「' + title + '」分区（也可用右侧「内容」面板）'}
                onDoubleClick={(event) => {
                    if (event && typeof event.stopPropagation === 'function') {
                        event.stopPropagation();
                    }
                    toggle();
                }}
            >
                <span className="cf-band-area-title" style={accent ? { color: accent } : undefined}>{title}</span>
                <span className="cf-band-area-count">
                    {folded ? '已折叠 · 双击展开' : count + ' ' + unit}
                </span>
            </div>
        </div>
    );
}

export default CanvasNode;
