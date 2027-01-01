import React, { useEffect, useMemo, useState } from 'react';
import { knowledgeKinds, knowledgeFields, referenceIndex, referenceReport } from '../../src/core/knowledgeGraph';
import { rankText } from '../../src/core/textMatch';
import { send } from './bridge.js';
import sample from '../../examples/knowledge.json';

export function newCard(data, fields) {
    const y = Math.max(20, ...data.concepts.map(c => c.y + c.height + 65));
    return editableCard({ op:'concept', refs:[], x:20, y:Math.min(20000, y), width:210, height:90, ...fields });
}

export function editableCard(card) {
    return {
        op: 'reviseConcept', id: card.id, title: card.title, kind: 'concept', domain: '', description: '',
        expression: '', unit: '', conditions: '', reasoning: '', source: '', ...card,
    };
}

export function SharedImpact({ data, action }) {
    const index = useMemo(() => referenceIndex(data), [data]);
    const key = 'concept:' + action.id;
    if (!index.names.has(key)) return <div className="wk-warning">原卡不存在，请检查 ID。</div>;
    const { direct, indirect, names } = referenceReport(data, key, index);
    if (!direct.length) return null;
    return (
        <div className="wk-note wk-impact">
            <b>现有引用影响 · 直接 {direct.length}，间接 {indirect.length}</b>
            <div>{direct.map(id => names[id]).join('、')}</div>
            {!!indirect.length && <div>间接使用　{indirect.map(r => names[r.ref]).join('、')}</div>}
            <small>采纳后请核对相关解释。其他卡片的公式和结论不会自动改写。</small>
        </div>
    );
}

export function ReferencePicker({ choices, value, change, self }) {
    const [query, search] = useState('');
    const selected = new Set(value);
    const names = new Map(choices);
    const available = rankText(choices.filter(([id]) => id !== self && !selected.has(id)),
        query, ([id, label, content]) => [id, label, content]);
    return (
        <div className="wk-stack">
            <b>引用对象 · {value.length} 个</b>
            <div className="wk-row">
                {value.map(id => <button key={id} title={'解除引用 ' + id} onClick={() => change(value.filter(x => x !== id))}>
                    {names.get(id) || id} ×
                </button>)}
            </div>
            <input aria-label="搜索可引用对象" value={query} placeholder="按名称或 ID 搜索知识卡、组、函数"
                onChange={e => search(e.target.value)} />
            <div className="wk-choices">
                {available.slice(0, 60).map(([id, label]) =>
                    <button key={id} onClick={() => change([...value, id])}>＋ {label}</button>)}
                {available.length > 60 && <small>仅显示前 60 项，请缩小搜索范围。</small>}
                {!available.length && <small>没有其他匹配项。可先保存知识卡，再添加映射。</small>}
            </div>
        </div>
    );
}

// The only ordering is the author's reasoning. References belong to the
// whole card; a citation at a particular step cannot be inferred from it.
function Derivation({card, active, ask, jump, cards, cardFocus}) {
    const lines = card.reasoning.split('\n').map(s=>s.trim()).filter(Boolean);
    const [index,setIndex] = useState(0);
    const current = Math.min(index,lines.length-1);
    const context = '第 '+(current+1)+' 步「'+lines[current]+'」'+(card.conditions?' · 适用条件为'+card.conditions:'');
    useEffect(() => {
        cardFocus.current = {anchor:active,context};
        return () => { cardFocus.current = {anchor:active}; };
    }, [active,context,cardFocus]);
    return <section className="wk-derive wk-stack" aria-label="推导视图">
        <div className="wk-row"><b>推导视图</b><small>按作者记录的顺序阅读</small></div>
        {card.conditions && <div className="wk-premise"><b>适用条件</b><p>{card.conditions}</p></div>}
        {!!card.refs?.length && <div className="wk-stack">
            <small>整张卡的引用 · 未指定对应步骤</small>
            {card.refs.map(id=><div className="wk-row" key={id}>{jump(id)}
                {cards.get(id)?.expression && <code>{cards.get(id).expression}</code>}
            </div>)}
        </div>}
        <ol>
            {lines.map((line,i)=><li key={i}>
                <button aria-current={i===current?'step':undefined} onClick={()=>setIndex(i)}>
                    <span>{i+1}</span>{line}
                </button>
            </li>)}
        </ol>
        <div className="wk-row">
            <button disabled={!current} onClick={()=>setIndex(current-1)}>上一步</button>
            <button disabled={current===lines.length-1} onClick={()=>setIndex(current+1)}>下一步</button>
            <button className="wk-primary" onClick={()=>ask(active,'basis',
                '第 '+(current+1)+' 步「'+lines[current]+'」为什么成立？'+(card.conditions?' 适用条件为'+card.conditions:''))}>
                补第 {current+1} 步依据
            </button>
        </div>
        {card.expression && <pre className="wk-formula">{card.expression} {card.unit}</pre>}
    </section>;
}

export default function Library({ data, stage, target, focus, navigate, showMap, addCard, ask, cardFocus }) {
    const index = useMemo(() => referenceIndex(data), [data]);
    const [query, search] = useState('');
    const [filter, setFilter] = useState('all');
    const { names, incoming } = index;
    const cards = new Map(data.concepts.map(c => ['concept:' + c.id, c]));
    const candidates = [...names.keys()].filter(id => {
        if (filter === 'shared' && (incoming.get(id)?.length || 0) < 2) return false;
        if (filter === 'code' && cards.has(id)) return false;
        if (filter === 'cards' && !cards.has(id)) return false;
        return true;
    });
    const matches = rankText(candidates, query, id => {
        const card = cards.get(id);
        const fields = card ? [knowledgeKinds[card.kind || 'concept'], card.description,
            ...Object.keys(knowledgeFields).map(key => card[key])] : [];
        return [id, names.get(id), ...fields];
    });
    const [derive,setDerive] = useState('');
    const active = matches.includes(target) ? target : matches[0];
    // Following a reference is explicit navigation, even outside the current filter.
    useEffect(() => {
        if (target && names.has(target) && !matches.includes(target)) { search(''); setFilter('all'); }
    }, [target]);
    useEffect(() => { if (derive !== active) cardFocus.current = {anchor:active}; }, [active,derive,cardFocus]);
    const report = active && referenceReport(data, active, index);
    const card = cards.get(active);
    const canDerive = card?.kind !== 'source' && !!card?.reasoning?.trim();
    const jump = id => <button key={id} title={id} onClick={() => { search(''); setFilter('all'); focus(id); }}>{names.get(id) || id} →</button>;
    return (
        <div className="wk-stack">
            <div className="wk-row">
                <h2>知识与引用</h2>
                <button className="wk-primary" onClick={() => ask(active,undefined,cardFocus.current?.context)}>问 AI　Ctrl+Alt+U</button>
                {active && <button onClick={() => addCard(active)}>引用它补卡</button>}
                {!cards.size && <button onClick={() => stage(sample)}>试用加权平均示例</button>}
                <button onClick={() => addCard('')}>空白卡</button>
            </div>
            <p>同一个对象可以被多次引用。修改原卡会影响所有使用它的解释，引用不会改变代码归属。</p>
            <div className="wk-library">
                <section className="wk-stack">
                    <input aria-label="搜索知识库" placeholder="搜索名称、公式、领域、ID…" value={query}
                        onChange={e => search(e.target.value)} />
                    <div className="wk-row">
                        {Object.entries({ all:'全部', cards:'知识卡', code:'代码', shared:'多处引用' }).map(([key, label]) =>
                            <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
                    </div>
                    <div className="wk-choices wk-index">
                        {matches.slice(0, 200).map(id =>
                            <button key={id} title={id} aria-pressed={active === id} onClick={() => focus(id)}>
                                {names.get(id)}
                                <small>{cards.has(id) ? knowledgeKinds[cards.get(id).kind || 'concept'] :
                                    id.startsWith('group:') ? '组' : '函数'} · 被引用 {incoming.get(id)?.length || 0} 次</small>
                            </button>)}
                        {matches.length > 200 && <small>显示前 200 项，可用名称或 ID 搜索。</small>}
                        {!matches.length && <small>没有匹配项</small>}
                    </div>
                </section>
                {!report ? <section className="wk-box">从一条定义、一个数值或一个问题开始。也可以加载示例并逐项审核。</section> :
                    <section className="wk-stack wk-box">
                        <small>{card && (knowledgeKinds[card.kind || 'concept'] + ' · ')}{card?.domain && card.domain + ' · '}{active}</small>
                        <h2>{names.get(active)}</h2>
                        {card?.description && <div>{card.description}</div>}
                        {canDerive && <div className="wk-row">
                            <button aria-pressed={derive===active} onClick={()=>setDerive(derive===active?'':active)}>
                                {derive===active?'返回卡片':'查看推导'}
                            </button>
                        </div>}
                        {derive===active && canDerive ?
                            <Derivation key={active} {...{card,active,ask,jump,cards,cardFocus}} /> : <>
                        {(card?.expression || card?.unit) && <pre className="wk-formula">{card.expression} {card.unit}</pre>}
                        {card?.conditions && <div className="wk-note"><b>适用条件</b><div>{card.conditions}</div></div>}
                        {card?.reasoning && card.kind === 'source' && <pre>{card.reasoning}</pre>}
                        {card?.reasoning && card.kind !== 'source' && <div><b>推导与说明</b><ol>{card.reasoning.split('\n').filter(Boolean).map((s,i) =>
                            <li key={i}>{s} <button onClick={() => ask(active, 'basis', '第 ' + (i + 1) + ' 步「' + s + '」为什么成立？')}>补这步依据</button></li>)}</ol></div>}
                        </>}
                        {card?.source && <div><b>资料来源</b>　{card.source}
                            {card.citation && <small> · {{related:'相关',supports:'支持',refutes:'反驳'}[card.citation.relation]}
                                {card.citation.pointer && ' · ' + card.citation.pointer}
                                {card.citation.from && ' · ' + names.get(card.citation.from) + ' → ' + names.get(card.citation.to)}
                                {' · 版本 ' + card.citation.revision.slice(0,10)}</small>}
                            {(/:\d+-\d+$/.test(card.source) || card.citation) && <button onClick={() => send({type:'cardSource',id:card.id})}>打开来源</button>}
                        </div>}
                        <div className="wk-row">
                            <button onClick={() => showMap(active)}>图中查看</button>
                            {card ? <>
                                <button onClick={() => stage([editableCard(card)])}>编辑知识卡</button>

                                <button disabled={!!report.direct.length} title="移除前请先解除其他卡片对它的引用"
                                    onClick={() => stage([{op:'removeConcept', id:card.id}])}>移除卡及关联线</button>
                            </> : <button onClick={() => navigate(active)}>查看代码地图 →</button>}
                        </div>
                        {derive!==active && !!report.refs.length && <div className="wk-row"><b>引用了</b>{report.refs.map(jump)}</div>}
                        <div className="wk-row"><b>直接使用 · {report.direct.length}</b>{report.direct.map(jump)}</div>
                        {!!report.indirect.length && <details open><summary>间接使用 · {report.indirect.length}</summary>
                            {report.indirect.map(r => <div className="wk-row" key={r.ref}>
                                {jump(r.ref)}<small>经 {names.get(r.via)} · {r.depth} 层</small>
                            </div>)}
                        </details>}
                        {report.links.map((l,i) => <div key={i} className="wk-note">
                            {jump(l.from)} {l.label} {jump(l.to)}<div>{l.rationale}</div>
                        </div>)}
                    </section>}
            </div>
        </div>
    );
}
