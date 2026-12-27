// media/canvas/explainPanel.jsx
// "解释这个现象": an ordered, evidence-bound story derived from the canvas model.
// It renders data only — no prose is generated or persisted here.

import React from 'react';

export const STEP_ID_PREFIX = 'step:';

function codeLabel(code) {
    if (!code || !code.file) return '';
    return code.line ? `${code.file}:${code.line}` : code.file;
}

export default function ExplainPanel({ result, index, candidates, query, onPick, onStep, onClose }) {
    if (!result && Array.isArray(candidates)) {
        return (
            <aside className="cf-explain" aria-label="现象候选">
                <div className="cf-explain-head">
                    <span className="cf-explain-title">选择现象</span>
                    <button type="button" className="cf-btn cf-btn-mini" onClick={onClose}>关闭</button>
                </div>
                <div className="cf-explain-meta">{query ? `搜索：${query}` : ''}</div>
                <div className="cf-explain-steps">
                    {candidates.length === 0 ? (
                        <div className="cf-explain-unknown">没有匹配；先把相关函数接入画布（图里没有就不能解释）</div>
                    ) : null}
                    {candidates.map((candidate) => (
                        <button
                            key={candidate.sym}
                            type="button"
                            className="cf-explain-step"
                            onClick={() => onPick(candidate.sym)}
                            title={candidate.sym}
                        >
                            <span className="cf-explain-index">{candidate.score}</span>
                            <span className="cf-explain-label">{candidate.label}</span>
                            <span className="cf-explain-via">{candidate.why}</span>
                        </button>
                    ))}
                </div>
            </aside>
        );
    }
    if (!result) {
        return null;
    }
    const steps = Array.isArray(result.steps) ? result.steps : [];
    const current = steps[index];
    const runs = (label, list) => {
        if (!Array.isArray(list) || list.length === 0) return null;
        return (
            <div className="cf-explain-block">
                <div className="cf-explain-block-title">{label}（{list.length} 段）</div>
                {list.map((run, i) => (
                    <div key={`${run.groupId}-${i}`} className="cf-explain-run" title={run.evidenceStepIds.join('\n')}>
                        <span className="cf-explain-run-title">{run.title}</span>
                        <span className="cf-explain-run-count">×{run.count}</span>
                    </div>
                ))}
            </div>
        );
    };
    return (
        <aside className="cf-explain" aria-label="现象解释">
            <div className="cf-explain-head">
                <span className="cf-explain-title">关系导读</span>
                <button type="button" className="cf-btn cf-btn-mini" onClick={onClose}>关闭</button>
            </div>
            <div className="cf-explain-meta">按依赖关系遍历，序号不代表执行顺序。行号来自地图，可能已偏移。</div>
            <div className="cf-explain-meta" title={result.anchor}>{result.anchor}</div>
            <div className="cf-explain-steps">
                {steps.map((step, i) => (
                    <button
                        key={step.id}
                        type="button"
                        className={'cf-explain-step' + (i === index ? ' cf-explain-step-active' : '')}
                        onClick={() => onStep(step.id)}
                        title={step.note || ''}
                    >
                        <span className="cf-explain-index">{i}</span>
                        <span className="cf-explain-label">{step.label}</span>
                        {step.edge && <span className="cf-explain-via">via {step.edge.kind}</span>}
                        <span className="cf-explain-code">{codeLabel(step.code)}</span>
                    </button>
                ))}
            </div>
            {current && current.note ? <div className="cf-explain-note">{current.note}</div> : null}
            {runs('L1', result.levels && result.levels.L1)}
            {runs('L2', result.levels && result.levels.L2)}
            {Array.isArray(result.unknowns) && result.unknowns.length > 0 ? (
                <div className="cf-explain-unknowns">
                    {result.unknowns.map((unknown, i) => (
                        <div key={i} className="cf-explain-unknown">{unknown.kind}: {unknown.detail}</div>
                    ))}
                </div>
            ) : null}
            <div className="cf-explain-source">
                依据：L0 画布（{result.meta.source.nodeCount} 节点 / {result.meta.source.edgeCount} 边）
                {result.evidence
                    ? ` + 静态图（${result.evidence.attachedEdges}/${result.evidence.staticEdges} 条已接入`
                      + `，${result.evidence.unattachedEdges} 条未接入`
                      + `，${result.evidence.unresolvedCalls} 条未解析` +
                      `，${result.evidence.staticUsed || 0} 步用到静态` +
                      `${result.evidence.stale ? '，已过期' : ''}）`
                    : '；实现层调用未接入（npm run static）'}
            </div>
        </aside>
    );
}
