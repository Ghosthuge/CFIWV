// media/canvas/bandPanel.jsx
// The right-hand "内容" panel: one eye per band, so the user can fold a block without
// drilling into it (folding keeps a stub node, so cross-band edges stay visible).
//
// It is collapsible on purpose: during a scene the picture is the point, and a list of
// bands is not. Collapsed it shrinks to a small chip, so it never covers the canvas
// controls; the collapsed state is remembered in the webview state (per panel lifetime).

import React from 'react';

export default function BandPanel({ bands, hidden, onToggle, onExpandAll, collapsed, onToggleCollapsed }) {
    if (!Array.isArray(bands) || bands.length === 0) {
        return null;
    }
    const hiddenSet = new Set(hidden || []);
    const isCollapsed = collapsed === true;
    return (
        <div
            className={'cf-bands' + (isCollapsed ? ' cf-bands-collapsed' : '')}
            role="group"
            aria-label="可见内容"
            data-collapsed={isCollapsed ? 'true' : 'false'}
        >
            <div className="cf-bands-head">
                <button
                    type="button"
                    className="cf-bands-toggle"
                    onClick={onToggleCollapsed}
                    aria-expanded={!isCollapsed}
                    title={isCollapsed ? '展开「内容」面板' : '收起「内容」面板（播放方案时自动收起）'}
                >
                    <span className="cf-bands-caret">{isCollapsed ? '▸' : '▾'}</span>
                    <span>内容</span>
                    {isCollapsed ? <span className="cf-bands-count">{bands.length}</span> : null}
                </button>
                {!isCollapsed ? (
                    <button
                        type="button"
                        className="cf-btn cf-btn-mini"
                        onClick={onExpandAll}
                        title="展开所有分区（只改变折叠，不切换「分区/全展开边」视图；后者用顶栏按钮）"
                    >
                        展开分区
                    </button>
                ) : null}
            </div>
            {!isCollapsed
                ? bands.map((band) => (
                    <label key={band.id} className="cf-band-item" title={band.title}>
                        <input
                            type="checkbox"
                            checked={!hiddenSet.has(band.id)}
                            onChange={() => onToggle(band.id)}
                        />
                        <span className="cf-band-name">{band.title}</span>
                        <span className="cf-band-count">{band.count}</span>
                    </label>
                ))
                : null}
        </div>
    );
}
