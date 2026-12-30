// media/canvas/topbar.jsx
// 40px header: breadcrumbs | level tabs | actions | status + counts.

import React from 'react';

const LEVELS = [
    { level: 0, label: 'L0 函数' },
    { level: 1, label: 'L1 构件' },
    { level: 2, label: 'L2 模块' },
];

export function GraphNav({ current, change }) {
    return <nav className="cf-views" aria-label="工作视图">
        {Object.entries({canvas:'画布', map:'看架构', library:'知识库'}).map(([id,title]) =>
            <button type="button" className={'cf-tab'+(current===id?' cf-tab-active':'')} key={id}
                data-action={id==='map'?'workbench':id} aria-pressed={current===id}
                onClick={() => change(id)}>{title}</button>)}
    </nav>;
}

export default function TopBar({ onWork, model, architectures, activeScope, onScope, selection, status, search, onLevel, onCrumb, onNewNode, onAutoLayout, focusOn, onToggleFocus, flowing, onToggleFlow, history, onUndo, onRedo, onExportDrawio, l2Compact, onToggleL2Compact, authoredViews, activeViewId, onOpenAuthoredView }) {
    const level = model ? model.level : 0;
    // The level tabs already name the layer. Only show the path inside a group.
    const crumbs = model?.parentGroupId ? (model.crumbs || []).filter(c => c.groupId && c.level > level) : [];
    const levels = level > 2 ? [...LEVELS, {level,label:'L' + level}] : LEVELS;
    const stats = (model && model.stats) || { nodes: 0, edges: 0, groups: 0, ungrouped: 0 };
    const selectedCount = selection.nodeIds.length + selection.edgeIds.length;

    return (
        <header className="cf-topbar">
            {onWork && (
                <button
                    type="button"
                    className="cf-tab cf-topbar-workbench"
                    data-action="workbench"
                    title="打开工作台。架构、知识库和函数路径在工作台内部切换"
                    onClick={() => onWork('map')}
                >
                    工作台
                </button>
            )}
            {Array.isArray(architectures) && architectures.length > 0 && onScope ? (
                <label className="cf-authored-view-picker" title="切换架构范围，范围决定可见的架构图与任务视图">
                    <span>架构</span>
                    <select aria-label="切换架构范围" value={activeScope || ''} onChange={event => onScope(event.target.value)}>
                        {architectures.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
                    </select>
                </label>
            ) : null}

            {!!crumbs.length && <nav className="cf-crumbs" aria-label="层级位置">
                <button type="button" className="cf-crumb" title="返回上层并定位当前分组"
                    aria-label="返回上层" onClick={() => onLevel(level + 1)}>↑</button>
                {crumbs.map((crumb, index) => {
                    const isLast = index === crumbs.length - 1;
                    return (
                        <React.Fragment key={index}>
                            {index > 0 ? <span className="cf-crumb-sep">/</span> : null}
                            {isLast ? (
                                <span className="cf-crumb cf-crumb-current" title={crumb.title}>
                                    {crumb.title}
                                </span>
                            ) : (
                                <button
                                    type="button"
                                    className="cf-crumb"
                                    title={'回到 ' + crumb.title}
                                    onClick={() => onCrumb(crumb)}
                                >
                                    {crumb.title}
                                </button>
                            )}
                        </React.Fragment>
                    );
                })}
            </nav>}

            <div className="cf-levels" role="tablist" aria-label="层级">
                {levels.map((item) => (
                    <button
                        key={item.level}
                        type="button"
                        role="tab"
                        aria-selected={item.level === level}
                        className={'cf-tab' + (item.level === level ? ' cf-tab-active' : '')}
                        title="选中节点后，Ctrl + 滚轮向上看所属分组，向下进入内容"
                        onClick={() => onLevel(item.level)}
                    >
                        {item.label}
                    </button>
                ))}
            </div>

            {Array.isArray(authoredViews) && authoredViews.length > 0 && onOpenAuthoredView ? (
                <label className="cf-authored-view-picker" title="切换已保存的架构图或任务视图">
                    <span>视图</span>
                    <select aria-label="切换架构图或任务视图" value={activeViewId || ''}
                        onChange={(event) => onOpenAuthoredView(event.target.value)}>
                        <option value="" disabled>选择图</option>
                        {authoredViews.map((item) => (
                            <option key={item.id} value={item.id}>
                                {item.title} · L{item.level} · {item.role === 'architecture' ? '架构' : '视图'}
                            </option>
                        ))}
                    </select>
                </label>
            ) : null}

            {search}

            <div className="cf-actions">
                <button
                    type="button"
                    className="cf-btn"
                    data-action="undo"
                    disabled={!history || !history.undo}
                    onClick={onUndo}
                    title="撤销上一个改动（Ctrl+Z）"
                >
                    ↶
                </button>
                <button
                    type="button"
                    className="cf-btn"
                    data-action="redo"
                    disabled={!history || !history.redo}
                    onClick={onRedo}
                    title="重做（Ctrl+Shift+Z / Ctrl+Y）"
                >
                    ↷
                </button>
                <button type="button" className="cf-btn cf-btn-primary" onClick={onNewNode} title="只输入 ID 添加一个节点，属性可以后补">
                    ⊕ 添加节点
                </button>
                <button
                    type="button"
                    className={'cf-btn' + (focusOn ? ' cf-btn-on' : '')}
                    onClick={onToggleFocus}
                    aria-pressed={focusOn}
                    title="突出直接上下游或所选连线，淡化其余内容"
                >
                    聚焦
                </button>
                <details className="cf-tools" onBlur={e => {
                    if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
                }} onKeyDown={e => { if (e.key === 'Escape') e.currentTarget.open = false; }}>
                    <summary className="cf-btn">更多</summary>
                    <div onClick={e => { e.currentTarget.parentElement.open = false; }}>
                    <button type="button" className="cf-btn" onClick={onAutoLayout} title="按层级重新排布当前画布">
                        自动布局
                    </button>
                <button
                    type="button"
                    className={'cf-btn' + (flowing ? ' cf-btn-on' : '')}
                    onClick={onToggleFlow}
                    title="沿调用边播放流动虚线（默认关闭）"
                >
                    流动
                </button>
                <button type="button" className="cf-btn" data-action="export-drawio" onClick={onExportDrawio} title="把当前画布导出成可编辑的 .drawio 文件">
                    导出 .drawio
                </button>
                    </div>
                </details>
                {level === 2 ? (
                    <button
                        type="button"
                        className={'cf-btn' + (l2Compact ? ' cf-btn-on' : '')}
                        data-action="l2-view"
                        onClick={onToggleL2Compact}
                        title={
                            l2Compact
                                ? '展开全部模块连线，并展开所有带分区（恢复旧的全展开视图）'
                                : '收起为带分区：每个带一条聚合连线（不改动已手拖的坐标）'
                        }
                    >
                        {l2Compact ? '展开全部边' : '收起为分区'}
                    </button>
                ) : null}
            </div>

            <div className="cf-topbar-meta">
                {status ? <span className="cf-status" id="cf-status">{status}</span> : null}
                <span className="cf-count" id="cf-count">
                    {selectedCount > 0
                        ? '已选 ' + selectedCount
                        : stats.nodes + ' 节点 · ' + stats.edges + ' 边'}
                </span>
            </div>
        </header>
    );
}
