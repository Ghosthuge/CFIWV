// media/canvas/scenePanel.jsx
// Saved scenes and the transient preview share one step player.
//
// The player is deliberately small: transport, one 「打开图」 button, the step list. The
// diagram is not opened automatically — stepping through a scene must never pop a panel
// over the canvas the reader is looking at; one click opens the current step's picture in
// the bottom dock, where 时序/泳道/调用流/框架 switch the dressing.

import React, { useEffect, useRef, useState } from 'react';
import { LEVEL_LABEL } from '../../src/core/lift';

const elapsed = (ms) => {
    const sec = Math.round((Number(ms) || 0) / 1000);
    return `${sec < 1 ? 1 : sec}s`;
};

function StepRow({ step, active, onStep }) {
    return (
        <li>
            <button
                type="button"
                className={'cf-scene-beat' + (active ? ' cf-scene-beat-active' : '')}
                aria-current={active ? 'step' : undefined}
                onClick={() => onStep(step.index)}
                title={step.note || step.title}
            >
                <span className="cf-scene-beat-index">{step.index + 1}</span>
                <span className={'cf-scene-kind cf-scene-kind-' + step.kind}>
                    {step.kind === 'internal' ? '内部' : '交互'}
                </span>
                <span className="cf-scene-beat-title">{step.title}</span>
                <span className="cf-scene-beat-meta">{elapsed(step.intervalMs)}</span>
            </button>
        </li>
    );
}

function BeatQuestion({ scene, step, data, askStep, sceneFocus, selected, selection }) {
    const [pick, setPick] = useState('');
    const names = new Map([
        ...data.functions.map(f => [f.sym, f.label]),
        ...data.groups.map(g => ['group:'+g.id,g.title]),
    ]);
    const choices = step.syms.filter(id => names.has(id));
    const hasSelection = !!selection && (selection.nodeIds.length + selection.edgeIds.length > 0);
    const selectedNode = selection?.nodeIds?.[0] ?? selected;
    const selectedInChoices = !!selectedNode && choices.includes(selectedNode);
    const sym = [pick,selectedNode,...choices].find(id => choices.includes(id));
    useEffect(() => {
        if (!sym) return;
        // A canvas selection outside this step owns the next question; clearing
        // sceneFocus lets the shortcut use that node/edge instead of the step.
        if (hasSelection && !selectedInChoices) {
            sceneFocus.current = null;
            return;
        }
        const context = [
            '方案「'+scene.title+'」第 '+(step.index+1)+' 步「'+step.title+'」。',
            scene.subtitle, step.note,
            ...(step.flow || []).map(([a,b]) => a+' → '+b),
        ].filter(Boolean).join('\n');
        sceneFocus.current = {
            anchor:sym,
            context,
            selectionKey: JSON.stringify(selection || {nodeIds:[],edgeIds:[]}),
        };
        return () => { sceneFocus.current = null; };
    }, [sym,scene,step,sceneFocus,hasSelection,selectedInChoices,selection]);
    if (!sym) return null;
    return <div className="cf-beat-ask">
        <select aria-label="追问对象" value={sym} onChange={e=>setPick(e.target.value)}>
            {choices.map(id=><option key={id} value={id}>{names.get(id)} · {id}</option>)}
        </select>
        <button className="cf-btn cf-btn-mini" onClick={askStep}>追问本步</button>
    </div>;
}

export default function ScenePanel({
    query, setQuery, selected, selection, preview, onCompose, notice, data, askStep, sceneFocus,
    onCreateFrameView,
    scenes,
    issues,
    error,
    level,
    activeId,
    index,
    playing,
    intervalSec,
    onPlay,
    onToggle,
    onPrev,
    onNext,
    onStep,
    onExit,
    onBack,
    onInterval,
    singleStep,
    onSingleStep,
    onOpenView,
}) {
    const list = scenes || [];
    const beats = useRef(null);
    useEffect(() => {
        const current = beats.current?.querySelector('[aria-current=step]');
        current?.scrollIntoView({ block:'nearest', inline:'nearest' });
    }, [activeId,index]);
    const needle = query.trim().toLowerCase();
    const matches = list.flatMap(scene => {
        const steps = needle ? scene.steps.filter(s => [s.frameTitle,s.title,s.note,...s.syms]
            .some(value => value?.toLowerCase().includes(needle))) : [];
        if (needle && !steps.length && ![scene.title,scene.subtitle,scene.id].some(v => v?.toLowerCase().includes(needle))) return [];
        return [{ scene, steps }];
    });
    const active = list.find((scene) => scene.id === activeId);
    const override = intervalSec != null ? String(intervalSec) : '';
    return (
        <aside className="cf-scenes" aria-label="方案">
            <div className="cf-inspector-head">
                <h2>方案</h2>
                {!active && onCompose ? <button className="cf-btn" onClick={onCompose}>＋ 编排方案</button> :
                    <span className="cf-inspector-kind">{preview ? '试播 · 未保存' : list.length+' 个'}</span>}
            </div>
            <div className="cf-scene-hint">
                作者编排的讲解，非运行记录。空格 播放/暂停 · ←→ 单步 · Esc 退出。
            </div>
            {!active && notice && <div className="cf-scene-hint" role="status">{notice}</div>}
            {error ? <div className="cf-scene-error">{error}</div> : null}
            {active ? (
                <div className="cf-scene-player">
                    <div className="cf-scene-player-title">
                        <button type="button" className="cf-btn cf-btn-mini" onClick={onBack}>{preview ? '← 返回编排' : '← 列表'}</button>
                        <span>{active.title}</span>
                    </div>
                    {active.subtitle ? <div className="cf-scene-player-sub">{active.subtitle}</div> : null}
                    <div className="cf-scene-player-controls">
                        <button type="button" className="cf-btn cf-btn-mini" onClick={onPrev} title="上一步">⏮</button>
                        <button type="button" className="cf-btn cf-btn-mini" onClick={onToggle} title={playing ? '暂停（不会退出场景）' : '播放'}>
                            {playing ? '⏸ 暂停' : '▶ 播放'}
                        </button>
                        <button type="button" className="cf-btn cf-btn-mini" onClick={onNext} title="下一步">⏭</button>
                        <button
                            type="button"
                            className={'cf-btn cf-btn-mini' + (singleStep ? ' cf-btn-on' : '')}
                            onClick={onSingleStep}
                            title="单步：自动播放一次也只走一格"
                        >
                            单步
                        </button>
                        <button type="button" className="cf-btn cf-btn-mini" onClick={onExit}>退出</button>
                    </div>
                    <div className="cf-scene-player-speed">
                        <span className="cf-scene-speed-label">间隔</span>
                        <input
                            type="number"
                            className="cf-scene-speed-input"
                            min="1"
                            max="60"
                            step="1"
                            value={override}
                            placeholder={elapsed(active.intervalMs)}
                            onChange={(event) => {
                                const raw = event.target.value;
                                if (raw === '') {
                                    onInterval(null);
                                    return;
                                }
                                const sec = Number(raw);
                                if (!Number.isFinite(sec)) {
                                    return;
                                }
                                onInterval(Math.min(60, Math.max(1, Math.round(sec))));
                            }}
                        />
                        <span className="cf-scene-speed-unit">秒</span>
                        <button
                            type="button"
                            className={'cf-btn cf-btn-mini' + (intervalSec == null ? ' cf-btn-on' : '')}
                            onClick={() => onInterval(null)}
                            title="使用场景自己写的间隔"
                        >
                            跟随
                        </button>
                        <span className="cf-scene-speed-note">当前 L{level}</span>
                    </div>
                    <div className="cf-scene-project">
                        <button
                            type="button"
                            className="cf-btn cf-scene-open"
                            onClick={() => onOpenView && onOpenView()}
                            title="打开本场景在当前层的完整调用链到底部图栏：播放/步进只高亮当前步，暂停后点图中节点跳到对应步；图栏里切换 时序 / 泳道 / 调用流 / 框架"
                        >
                            打开图
                        </button>
                        {!preview && <button
                            type="button"
                            className="cf-btn cf-btn-mini"
                            onClick={() => onCreateFrameView && onCreateFrameView()}
                            title="把这一帧讲到的节点收成一张图，写进 .cfiwv/views.yaml 并打开"
                        >
                            本帧生成图
                        </button>}
                        {onCompose && <button className="cf-btn cf-btn-mini" onClick={onCompose}
                            title="复制开头到当前步，另写一个条件下的路径，保留原方案">从此处分支</button>}
                    </div>
                    {data && active.steps[index] && <BeatQuestion key={active.id+':'+index} scene={active}
                        step={active.steps[index]} {...{data,askStep,sceneFocus,selected,selection}}/>}
                    <progress className="cf-scene-meter" aria-label="方案进度" value={index+1} max={active.steps.length} />
                    <ol className="cf-scene-beats" ref={beats}>
                        {(active.frames || []).map((frame) => {
                            const steps = (active.steps || []).slice(frame.from, frame.from + frame.count);
                            return (
                                <li key={frame.id} className="cf-scene-frame">
                                    <div className="cf-scene-frame-head">
                                        <button className="cf-frame-jump" title="定位到本帧第一步" onClick={() => onStep(frame.from)}>{frame.title || frame.id}</button>
                                        <span className="cf-scene-frame-level">{LEVEL_LABEL[frame.level] || `L${frame.level}`}</span>
                                        <span className="cf-scene-frame-count">{frame.count} 步</span>
                                    </div>
                                    <ol className="cf-scene-frame-steps">
                                        {steps.map((step) => (
                                            <StepRow
                                                key={step.index}
                                                step={step}
                                                active={index === step.index}
                                                onStep={onStep}
                                            />
                                        ))}
                                    </ol>
                                </li>
                            );
                        })}
                    </ol>
                    {list.filter((scene) => scene.id !== activeId).length > 0 ? (
                        <div className="cf-scene-others">
                            <div className="cf-scene-others-title">切换方案</div>
                            {list
                                .filter((scene) => scene.id !== activeId)
                                .map((scene) => (
                                    <button
                                        key={scene.id}
                                        type="button"
                                        className="cf-scene-item cf-scene-item-mini"
                                        onClick={() => onPlay(scene.id)}
                                    >
                                        <span className="cf-scene-item-title">{scene.title}</span>
                                        <span className="cf-scene-item-count">{scene.steps.length} 步</span>
                                    </button>
                                ))}
                        </div>
                    ) : null}
                </div>
            ) : (
                <>
                <div className="cf-scene-find">
                    <input type="search" aria-label="搜索方案" placeholder="方案、帧、步骤、节点…" value={query}
                        onChange={e => setQuery(e.target.value)} />
                    {selected && <button className="cf-btn cf-btn-mini" title={selected} onClick={() => setQuery(selected)}>当前节点</button>}
                    {query && <button className="cf-btn cf-btn-mini" onClick={() => setQuery('')}>清除</button>}
                </div>
                <ul className="cf-scene-list">
                    {!matches.length && <li className="cf-scene-hint">{list.length ? '没有匹配的方案或步骤' : '先点「编排方案」，再从画布选择一个节点或一条边。'}</li>}
                    {matches.map(({scene,steps}) => (
                        <li key={scene.id}>
                            <button type="button" className="cf-scene-item" onClick={() => onPlay(scene.id)}>
                                <span className="cf-scene-item-title">{scene.title}</span>
                                {scene.subtitle ? <span className="cf-scene-item-sub">{scene.subtitle}</span> : null}
                                <span className="cf-scene-item-count">
                                    {scene.frames ? scene.frames.length : 0} 帧 · {(scene.steps || []).length} 步 · {elapsed(scene.intervalMs)}
                                </span>
                            </button>
                            <div className="cf-scene-preview">
                                {steps.length ? steps.map(s =>
                                    <button key={s.index} onClick={() => onPlay(scene.id,s.index)}>
                                        定位第 {s.index+1} 步 · {s.title}
                                    </button>) :
                                    <button disabled={!scene.steps.length} onClick={() => onPlay(scene.id,0)}>从头预览</button>}
                            </div>
                        </li>
                    ))}
                </ul>
                </>
            )}
            {(issues || []).length > 0 ? (
                <div className="cf-scene-issues">
                    {issues.map((issue, issueIndex) => (
                        <div key={issueIndex} className={`cf-scene-issue cf-scene-issue-${issue.severity || 'error'}`}>
                            {issue.sceneId}
                            {issue.frameIndex != null ? `[帧${issue.frameIndex + 1}]` : ''}
                            {issue.stepIndex != null ? `#${issue.stepIndex + 1}` : ''} {issue.code || issue.rule}: {issue.detail}
                        </div>
                    ))}
                </div>
            ) : null}
        </aside>
    );
}
