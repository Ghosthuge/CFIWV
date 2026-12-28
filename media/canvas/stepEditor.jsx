import React from 'react';
import { checkStep } from '../../src/core/increment';
import { referenceIndex, knowledgeKinds } from '../../src/core/knowledgeGraph';
import { ReviewRow, SharedImpact, labels, names } from './review.jsx';

export const newReplyId = () => 'step-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

// Keep the proposed values visible without putting the reader in an editor.
function Summary({ action, objects, data }) {
    return <section className="wk-box wk-stack">
        <small title={action.id}>{action.op === 'concept' ? '新增知识卡 · '+(knowledgeKinds[action.kind] || '概念') : names[action.op]}</small>
        {action.title && <h3>{action.title}</h3>}
        {action.op === 'reviseConcept' && <SharedImpact data={data} action={action} />}
        {Object.entries(action).map(([key,value]) => {
            if (['op','title','x','y','width','height'].includes(key) || (action.op === 'concept' && ['id','kind'].includes(key)) || value === '' || value == null) return null;
            if (key === 'steps' && Array.isArray(value)) return <ol key={key}>
                {value.map((s,i) => <li key={i}>{s.title} · L{s.line}–{s.end}
                    <p>{[s.guard,s.state].filter(Boolean).join(' → ')}</p></li>)}
            </ol>;
            if (key === 'refs' && Array.isArray(value)) return <div key={key}>
                {value.map(id => <div key={id} title={id}>引用 · {objects.get(id) || id}</div>)}
            </div>;
            const label = key === 'description' && action.op === 'concept' ? '说明' : labels[key] || key;
            return <div key={key}><small>{label}</small><div>{String(value)}</div></div>;
        })}
    </section>;
}

export default function StepEditor({ step, setStep, data, options, busy, cancel, accept, error }) {
    const { scope, actions, editing, manual } = step;
    const update = patch => setStep(old => old && ({...old, hint:'', discard:false, ...patch}));
    if (!actions || step.folded) {
        const notice = step.error || (step.delivery === 'clipboard' ? '已复制上下文，粘贴后直接说需求' :
            step.delivery ? '在 DSH 直接说需求' : '正在打开 DSH…');
        return <div className="cf-chat-status" role={step.error ? 'alert' : 'status'}>
            {actions ? <button onClick={() => update({folded:false})}>继续{manual ? '补卡' : '审核'}</button> :
                <>{notice}<button onClick={cancel} title="结束本轮提案接收">结束</button></>}
        </div>;
    }
    const objects = referenceIndex(data).names;
    const title = scope
        ? [scope.anchor, scope.to].filter(Boolean).map(id => objects.get(id) || id).join(' → ')
        : '';
    const stale = data.revision !== step.revision;
    let invalid = '';
    // Direct AI turns carry a scope. Advanced local edits do not need to pretend
    // they came from a scoped question, but they still go through the same
    // preview and atomic accept path.
    try { if (scope) checkStep(data, scope, actions); } catch (e) { invalid = e.message; }
    const card = actions[0];
    const edit = (action, i) => update({actions:actions.map((a,j) => i === j ? action : a), changed:true});
    return <aside className="cf-work wk-card-pane" aria-label={manual ? '补卡' : '审核这一步'}>
        <section className="wk-stack wk-round">
            <div className="wk-row">
                <h3>{manual ? '手写知识卡' : '待确认的改动'}</h3>
                <button className="wk-end" onClick={() => update({folded:true})}>收起</button>
            </div>
            {title && <div className="wk-note">{title}</div>}
            {step.hint && <small role="status">{step.hint}</small>}
            {manual ? <fieldset disabled={busy} className="wk-stack">
                <label>标题<input autoFocus value={card.title} maxLength={80}
                    onChange={e => edit({...card,title:e.target.value},0)} /></label>
                <label>说明<textarea rows={4} value={card.description} maxLength={500}
                    onChange={e => edit({...card,description:e.target.value},0)} /></label>
                <details>
                    <summary>更多字段与引用</summary>
                    <ReviewRow {...{data,options}} action={card} compact change={next => edit(next,0)} />
                </details>
            </fieldset> : actions.map((action,i) => editing ?
                <ReviewRow key={i} {...{data,options,action}} change={next => edit(next,i)} /> :
                <Summary key={i} action={action} objects={objects} data={data} />)}
            {stale && <div className="wk-warning">地图已变化，请重新核对。
                <button disabled={busy || !!invalid} onClick={() => update({revision:data.revision})}>已核对</button>
            </div>}
            {(error || invalid) && <div role="alert" className="wk-warning">{error || invalid}</div>}
            <div className="wk-row wk-decision">
                <button className="wk-primary" disabled={busy || stale || !!invalid || (manual && !card.title.trim())}
                    onClick={accept}>{manual ? '保存知识卡' : '采纳这一步'}</button>
                {!manual && <button disabled={busy} onClick={() => update({editing:!editing})}>{editing ? '预览' : '修改'}</button>}
                <button disabled={busy} onClick={() => {
                    if (!step.changed || step.discard) cancel();
                    else update({discard:true});
                }}>{step.discard ? '确认放弃' : '放弃'}</button>
                {step.discard && <button onClick={() => update({})}>取消</button>}
            </div>
        </section>
    </aside>;
}
