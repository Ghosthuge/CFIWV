// One search surface. Lookup never changes the graph. Saving a quote uses
// the host's versioned proposal and undo path, with an explicit target.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { rankText } from '../../src/core/textMatch';
import { send, onMessage } from './bridge.js';
import { searchNodes } from './search.js';

let counter = 0;
const nextRequest = () => 'source-' + ++counter;
const empty = { hits: [], notices: [] };

function targetFor(model, selection) {
    const {nodeIds, edgeIds} = selection;
    const name = id => model.nodes.find(n => n.sym === id)?.label || id;
    if (!nodeIds.length && !edgeIds.length) return {label:'独立资料卡', refs:[]};
    if (nodeIds.length + edgeIds.length !== 1) return null;
    const edge = model.edges.find(e => e.id === edgeIds[0]);
    if (edge) return {label:name(edge.from) + ' → ' + name(edge.to), refs:[edge.from,edge.to]};
    const node = model.nodes.find(n => n.sym === nodeIds[0]);
    return node ? {label:name(node.sym), refs:[node.sym]} : null;
}

function Passage({hit, target, onBack, onSave, saving, error}) {
    const [{quote, start}, setQuote] = useState({quote:'',start:0});
    const [relation, setRelation] = useState('related');
    return <div className="cf-source-preview">
        <button className="cf-btn" onClick={onBack}>‹ 返回匹配段落</button>
        <strong>{hit.source} {hit.pointer}</strong>
        {hit.heading && <small>{hit.heading}</small>}
        <textarea aria-label="原文摘录" readOnly rows={7} value={hit.text} onSelect={e => {
            const {selectionStart,selectionEnd} = e.target;
            const raw = hit.text.slice(selectionStart,selectionEnd);
            const quote = raw.trim();
            setQuote({quote, start:quote ? selectionStart + raw.indexOf(quote) : 0});
        }}/>
        <small>{quote ? '已选 ' + quote.length + ' 字' : '默认引用本段，可拖选部分原文'} · 请核对数值、单位和否定词</small>
        {target ? <>
            <b>引用到　{target.label}</b>
            <div className="cf-source-actions">
                {!!target.refs.length && <select className="cf-select" aria-label="证据关系" value={relation} onChange={e=>setRelation(e.target.value)}>
                    <option value="related">相关</option><option value="supports">支持</option><option value="refutes">反驳</option>
                </select>}
                <button type="button" className="cf-btn cf-btn-primary" disabled={saving}
                    onClick={() => onSave(quote || hit.text.trim(), relation, quote ? start : hit.text.indexOf(hit.text.trim()))}>
                    {saving ? '正在核对…' : '确认引用'}
                </button>
            </div>
        </> : <small>请先选择一个真实节点或一条原始连线，再引用这段资料。</small>}
        {error && <span role="alert">{error}</span>}
    </div>;
}

export default function SearchBox({model, selection, onPick, onCard, setStatus}) {
    const [query, setQuery] = useState('');
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const [sources, setSources] = useState(false);
    const [found, setFound] = useState(empty);
    const [preview, setPreview] = useState(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const inputRef = useRef(null);
    const boxRef = useRef(null);
    const resultRef = useRef(null);
    const pending = useRef('');
    const saveId = useRef('');
    const q = query.trim();
    const results = useMemo(() => {
        if (sources) return found.hits.map(hit => ({
            id:hit.source, label:hit.text.slice(0,130), secondary:[hit.source, hit.pointer, hit.score < 82 && '近似'].filter(Boolean).join(' · '),
            hit, section:q ? '资料原文' : '编辑器选区',
        }));
        if (!q) return [];
        const nodes = searchNodes(model?.nodes,q).map(n => ({...n, section:'当前层'}));
        const cards = rankText(model?.workbench?.concepts || [], q, c =>
            [c.id,c.title,c.description,c.reasoning,c.expression,c.source]).slice(0,5)
            .map(c => ({id:'concept:'+c.id,label:c.title,secondary:c.source || c.description,section:'知识卡',card:true}));
        return nodes.concat(cards);
    }, [model, q, sources, found]);

    function close() {
        pending.current = '';
        setOpen(false);
        setPreview(null);
        setError('');
    }
    function search(choose = false, reset = false) {
        const requestId = nextRequest();
        pending.current = requestId;
        setFound({...empty,loading:true});
        send({type:'searchSources',query:q,requestId,choose,reset});
    }
    useEffect(() => {
        setActive(0);
        pending.current = '';
        if (!open || !sources) return;
        setFound(empty);
        const timer = setTimeout(search, q ? 220 : 0);
        return () => clearTimeout(timer);
    }, [q, sources, open]);
    useEffect(() => {
        const outside = event => { if (!boxRef.current?.contains(event.target)) close(); };
        document.addEventListener('pointerdown',outside);
        const unsubscribe = onMessage(msg => {
            if (msg.type === 'sourceResults' && msg.requestId === pending.current) {
                setFound(msg);
                setActive(0);
            }
            if (!saveId.current) return;
            if (msg.type === 'citationSaved' && msg.requestId === saveId.current) {
                saveId.current = '';
                setSaving(false);
                close();
                setQuery('');
                setSources(false);
                setStatus('已保存原文引用 · 可撤销');
            } else if (msg.type === 'workError' && msg.citationRequest === saveId.current) {
                saveId.current = '';
                setSaving(false);
                setError(msg.text);
            }
        });
        return () => { document.removeEventListener('pointerdown',outside); unsubscribe(); };
    }, [setStatus]);
    // The toolbar wraps in narrow editors. Keep the entire preview on-screen.
    const showing = open && !!(q || sources);
    useLayoutEffect(() => {
        if (!showing) return;
        const panel = resultRef.current;
        const fit = () => {
            const left = boxRef.current.getBoundingClientRect().left;
            panel.style.left = Math.max(8-left,Math.min(0,window.innerWidth-left-panel.offsetWidth-8))+'px';
        };
        fit();
        window.addEventListener('resize',fit);
        return () => window.removeEventListener('resize',fit);
    }, [showing]);
    useEffect(() => {
        boxRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});
    }, [active,results]);

    function pick(item) {
        if (!item) return;
        if (item.hit) {
            setError('');
            setPreview({hit:item.hit, target:targetFor(model,selection), revision:model.workbench.revision});
            return;
        }
        if (item.card) onCard(item.id);
        else onPick(item.id);
        close();
        setQuery('');
        inputRef.current?.blur();
    }
    function save(quote, relation, start) {
        const {hit,target,revision} = preview;
        if (saving || !target || !quote) return;
        const [from,to] = target.refs;
        const citation = {revision:hit.revision, relation, offset:(hit.offset ?? 0) + start, ...(hit.pointer && {pointer:hit.pointer}), ...(to && {from,to})};
        const action = {op:'concept',kind:'source', title:quote.split('\n')[0].slice(0,60),
            source:hit.source, reasoning:quote, refs:target.refs, citation};
        saveId.current = nextRequest();
        setSaving(true);
        send({type:'acceptProposal', citationRequest:saveId.current, mapRoot:model.mapRoot,
            revision, scope:{intent:'concept',anchor:from || '',to}, actions:[action]});
    }
    function switchMode(value) {
        setSources(value);
        setPreview(null);
        setOpen(true);
        inputRef.current?.focus();
    }
    return <div className="cf-search" ref={boxRef} onKeyDown={event => {
        if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation();
            if (preview) setPreview(null);
            else { close(); setQuery(''); inputRef.current?.blur(); }
        }
    }}>
        <input ref={inputRef} type="search" className="cf-search-input" maxLength={256}
            placeholder={sources ? '搜索资料原文…' : '搜索节点、知识卡…'} value={query}
            onChange={e => {setQuery(e.target.value); setOpen(true); setPreview(null);}}
            onFocus={() => setOpen(true)}
            aria-label="搜索节点、知识卡或原文" onKeyDown={e => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!preview) pick(results[active]);
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActive(i => Math.max(0,Math.min(results.length-1,i+(e.key === 'ArrowDown' ? 1 : -1))));
                }
            }}/>
        {model?.workbench && <button className="cf-search-mode" onClick={() => switchMode(!sources)}
            title={sources ? '返回图中搜索' : '查找原文并引用到当前选区'}>{sources ? '图中' : '查原文'}</button>}
        {showing && <div className="cf-search-results" ref={resultRef}>
            {preview ? <Passage {...preview} onBack={() => setPreview(null)} onSave={save} saving={saving} error={error}/> : <>
                {sources && <div className="cf-source-actions">
                    <small>{found.chosen || '已打开或关联的文本、项目 PDF 索引'}</small>
                    {found.chosen && <button className="cf-btn" onClick={() => search(false,true)}>全部资料</button>}
                    <button className="cf-btn" disabled={found.loading} onClick={() => search(true)}>选择资料</button>
                </div>}
                {!results.length && <small>{found.loading && sources ? '正在查找…' : q ? '没有匹配项' : '输入关键词查找段落'}</small>}
                <div role="listbox">
                    {results.map((item,index) => <React.Fragment key={item.id + ':' + index}>
                        {results[index-1]?.section !== item.section && <small>{item.section}</small>}
                        <button type="button" role="option" aria-selected={index===active}
                            className={'cf-search-item'+(index===active?' cf-search-item-active':'')}
                            onPointerEnter={() => setActive(index)} onClick={() => pick(item)} title={item.id}>
                            <span className="cf-search-label">{item.label}</span>
                            <span className="cf-search-where">{item.secondary || item.why}</span>
                        </button>
                    </React.Fragment>)}
                </div>
                {sources && found.notices.slice(0,3).map((notice,i)=><small key={i}>{notice}</small>)}
                {!sources && model?.workbench && <button className="cf-btn" onClick={() => switchMode(true)}>在资料原文中查找</button>}
            </>}
        </div>}
    </div>;
}
