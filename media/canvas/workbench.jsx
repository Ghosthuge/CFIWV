import React, { useEffect, useRef, useState } from 'react';
import { onMessage, send } from './bridge.js';
import { names, parseDraft, ReviewRow } from './review.jsx';
import StepEditor, {newReplyId} from './stepEditor.jsx';
import Library, { editableCard, newCard } from './library.jsx';
import { knowledgeKinds } from '../../src/core/knowledgeGraph';
import { selectionRequest, proposalScope } from '../../src/core/increment';
import Blueprint from './blueprint.jsx';
import { GraphNav } from './topbar.jsx';

const statusNames = { design: '设计中', impl: '已实现', verified: '人工核对' };
const nextId = (items, prefix) => {
    let n = 1;
    while (items.some((item) => item.id === prefix + n)) n++;
    return prefix + n;
};

function Reading({ data, sym, choose, stage, evidence, scenes, play, ask, pick, setPick, cardFocus }) {
    const [index, setIndex] = useState(0);
    const paths = data.paths.filter((p) => p.sym === sym);
    const path = paths.find((p) => p.id === pick) || paths[0];
    useEffect(() => {
        setIndex(0);
        if (path) send({ type: 'walkEvidence', id: path.id });
    }, [path?.id, data.revision]);
    const info = path && evidence?.id === path.id ? evidence.info : null;
    const current = path?.steps[index] || path?.steps[0];
    useEffect(() => {
        cardFocus.current = {anchor:sym, context:current ? [path.title, current.title, current.guard || path.condition].filter(Boolean).join(' · ') : ''};
    }, [sym,path,current,cardFocus]);
    const fn = data.functions.find((f) => f.sym === sym);
    const line = fn?.line || 1;
    const newWalk = () =>
        stage([
            {
                op: 'path',
                id: nextId(data.paths, 'path-'),
                sym,
                title: '',
                condition: '',
                trace: '',
                steps: [{ title: '', guard: '', state: '', line, end: line }],
            },
        ]);
    const sceneMatches = scenes.filter((s) => s.steps.some((t) => t.syms.includes(sym)));
    if (!fn) return <div className="wk-box">先从编辑器接入函数（Ctrl+Alt+J），再展开条件和内部状态。</div>;
    return (
        <div className="wk-stack">
            <div className="wk-row">
                <h2>函数内部路径</h2>
                <button onClick={() => send({ type: 'openLocation', sym })}>跳转源码</button>
                <button onClick={newWalk}>＋ 新路径</button>
                <button onClick={() => ask(sym, 'path', '只补当前函数的一条分支。')}>补一条分支</button>
            </div>
            <select aria-label="选择函数" value={sym} onChange={(e) => choose(e.target.value)}>
                {data.functions.map((f) => (
                    <option key={f.sym} value={f.sym}>
                        {f.label} · {f.sym}
                    </option>
                ))}
            </select>
            {sceneMatches.length > 0 && (
                <div className="wk-row">
                    <small>关联讲解</small>
                    {sceneMatches.map((s) => (
                        <button key={s.id} onClick={() => play(s.id)}>
                            {s.title} ▷
                        </button>
                    ))}
                </div>
            )}
            {!path ? (
                <section className="wk-box">
                    尚未讲解这个函数。可以手工标记条件和代码范围，或指定一个条件让 AI 补一条分支。
                </section>
            ) : (
                <>
                    <div className="wk-row">
                        {paths.map((p) => (
                            <button key={p.id} aria-pressed={p.id === path.id} onClick={() => setPick(p.id)}>
                                {p.title}
                            </button>
                        ))}
                    </div>
                    <div className="wk-row">
                        <b>当 {path.condition}</b>
                        <span className={info?.stale ? 'wk-warning' : 'wk-badge'}>
                            {!info
                                ? '证据待检查'
                                : info.stale
                                  ? '证据已过期'
                                  : path.reviewed && path.revision
                                    ? '人工核对 · 版本一致'
                                    : '源码推演 · 待核对'}
                        </span>
                    </div>
                    <div className="wk-steps">
                        {path.steps.map((step, i) => (
                            <React.Fragment key={i}>
                                {i > 0 && <span>→</span>}
                                <button aria-pressed={current === step} onClick={() => setIndex(i)}>
                                    {i + 1}. {step.title}
                                </button>
                            </React.Fragment>
                        ))}
                    </div>
                    <div className="wk-grid">
                        <section className="wk-box wk-stack">
                            <h3>{current.title}</h3>
                            <button onClick={() => ask(sym, 'path', '在「' + path.title + '」的「' + current.title + '」阶段，若条件不成立会发生什么？')}>追问这一处</button>
                            <small>进入条件</small>
                            <div>{current.guard || path.condition}</div>
                            <small>状态变化与结果</small>
                            <div>{current.state}</div>
                            <div className="wk-row">
                                <button disabled={!index} onClick={() => setIndex(index - 1)}>
                                    上一步
                                </button>
                                <button disabled={index >= path.steps.length - 1} onClick={() => setIndex(index + 1)}>
                                    下一步
                                </button>
                            </div>
                            <div className="wk-note">
                                {path.trace
                                    ? '作者提供的运行记录（未自动验证） · ' + path.trace
                                    : '没有运行记录。此处描述给定条件下的推演。'}
                            </div>
                        </section>
                        <section className="wk-box wk-stack">
                            <small>
                                {info?.file} · L{current.line}–{current.end} · 磁盘版本
                            </small>
                            {info && <pre>{info.steps[index]?.code}</pre>}
                            <div className="wk-row">
                                <button onClick={() => send({ type: 'walkEvidence', id: path.id, step: index })}>
                                    打开代码段
                                </button>
                                <button onClick={() => send({ type: 'walkEvidence', id: path.id })}>重新读取</button>
                            </div>
                        </section>
                    </div>
                    <div className="wk-row">
                        <button
                            onClick={() => {
                                const { reviewed, revision, ...rest } = path;
                                stage([{ op: 'revisePath', ...rest }]);
                            }}
                        >
                            修订路径
                        </button>
                        <button onClick={() => stage([{ op: 'removePath', id: path.id }])}>移除路径</button>
                        <button
                            disabled={!info || (path.reviewed && !info.stale && !!path.revision)}
                            onClick={() =>
                                send({
                                    type: 'acceptProposal',
                                    revision: data.revision,
                                    actions: [{ op: 'review', id: path.id, revision: info.revision }],
                                })
                            }
                        >
                            我已核对整条路径
                        </button>
                    </div>
                </>
            )}
        </div>
    );
}

function Design({ data, moduleId, setModule, stage, navigate, ask, stub, setStub, file, setFile, goal, setGoal }) {
    const modules = data.groups.filter((g) => g.level === 2);
    const mod = modules.find((g) => g.id === moduleId) || modules[0];
    const children = mod ? data.groups.filter((g) => mod.members.includes('group:' + g.id)) : [];
    const create = () => {
        const id = nextId(data.groups, 'mod-');
        const items = [
            {
                op: 'module',
                id,
                title: '',
                description: '',
                interfaces: '',
                nonGoals: '',
                band: data.bands?.[0]?.id || 'feature',
            },
        ];
        if (goal.trim())
            items.push({ op: 'goal', id: nextId(data.requirements, 'REQ-'), text: goal, acceptance: '', module: id });
        stage(items);
    };
    const progress = (g) => (
        <div key={g.id} className="wk-note wk-stack">
            <div className="wk-row">
                <b>{g.title}</b>
                <small>{g.id}</small>
                <select
                    aria-label={g.title + ' 进度'}
                    value={g.status || ''}
                    onChange={(e) => stage([{ op: 'status', id: g.id, status: e.target.value }])}
                >
                    <option disabled value="">
                        未标注
                    </option>
                    {Object.entries(statusNames).map(([v, label]) => (
                        <option key={v} value={v}>
                            {label}
                        </option>
                    ))}
                </select>
                <button onClick={() => navigate('group:' + g.id)}>展开子图 →</button>
            </div>
            <div>{g.contract || g.description || '职责待补'}</div>
            {g.level === 2 && (
                <small>
                    接口 · {g.interfaces || '待定'}　边界 · {g.nonGoals || '待定'}
                </small>
            )}
        </div>
    );
    const stubRequest = (preview) => send({ type: 'stub', module: mod.id, file, revision: data.revision, preview });
    return (
        <div className="wk-stack">
            <h2>从目标到可验收的子图</h2>
            <details>
            <summary>手工填写目标（可选）</summary>
            <label className="wk-field">
                谁在什么条件下，需要得到什么结果？
                <textarea
                    rows="2"
                    placeholder="例如，解析项目外定义时，让用户在写入前确认候选函数。"
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                />
            </label>
            </details>
            <div className="wk-row">
                <button className="wk-primary" onClick={() => ask('', 'module', goal)}>向 AI 说目标</button>
            </div>
            <details>
                <summary>高级手动编辑</summary>
                <div className="wk-row">
                <button onClick={create}>新建模块草稿</button>
                {mod && (
                    <button
                        onClick={() =>
                            stage([
                                {
                                    op: 'goal',
                                    id: nextId(data.requirements, 'REQ-'),
                                    text: goal,
                                    module: mod.id,
                                    acceptance: '',
                                },
                            ])
                        }
                    >
                        分配给已有模块
                    </button>
                )}
                </div>
            </details>
            {mod && (
                <>
                    <div className="wk-row">
                        <h3>当前模块</h3>
                        <select
                            aria-label="当前模块"
                            value={mod.id}
                            onChange={(e) => {
                                setModule(e.target.value);
                                setStub(null);
                                setFile('');
                            }}
                        >
                            {modules.map((g) => (
                                <option key={g.id} value={g.id}>
                                    {g.title}
                                </option>
                            ))}
                        </select>
                    </div>
                    {progress(mod)}
                    <button onClick={() => ask('group:' + mod.id, 'component', goal)}>只补当前模块</button>
                    {data.requirements
                        .filter((r) => mod.satisfies?.includes(r.id))
                        .map((r) => (
                            <div key={r.id} className="wk-box">
                                <b>
                                    {r.id} · {r.text}
                                </b>
                                <p>验收 · {r.acceptance || '待补充'}</p>
                            </div>
                        ))}
                    {children.map(progress)}
                    <details>
                    <summary>高级手动编辑</summary>
                    <div className="wk-row">
                        <button
                            onClick={() =>
                                stage([
                                    {
                                        op: 'component',
                                        id: nextId(data.groups, 'g-'),
                                        module: mod.id,
                                        title: '',
                                        contract: '',
                                    },
                                ])
                            }
                        >
                            ＋ 构件与契约
                        </button>
                        <button
                            onClick={() =>
                                stage([{ op: 'link', from: 'group:' + mod.id, to: '', label: '调用', rationale: '' }])
                            }
                        >
                            ＋ 依赖
                        </button>
                        <button
                            onClick={() =>
                                stage([
                                    {
                                        op: 'decision',
                                        id: nextId(data.decisions, 'ADR-'),
                                        title: '',
                                        context: goal,
                                        decision: '',
                                        alternatives: '',
                                        consequences: '',
                                    },
                                ])
                            }
                        >
                            ＋ 设计决策
                        </button>
                    </div>
                    </details>
                    <section className="wk-box wk-stack">
                        <h3>生成模块骨架</h3>
                        <small>生成含契约的单个占位文件。支持 ts、js、cpp、py。新文件独立于画布撤销记录。</small>
                        <div className="wk-row">
                            <input
                                placeholder="src/cache/index.ts"
                                aria-label="骨架相对路径"
                                value={file}
                                onChange={(e) => {
                                    setFile(e.target.value);
                                    setStub(null);
                                }}
                            />
                            <button disabled={!file} onClick={() => stubRequest()}>
                                预览骨架
                            </button>
                        </div>
                        {stub?.file === file &&
                            (stub.created ? (
                                <b>已创建 {file}</b>
                            ) : (
                                <>
                                    <pre>{stub.content}</pre>
                                    <button onClick={() => stubRequest(stub.content)}>创建 {file}</button>
                                </>
                            ))}
                    </section>
                </>
            )}
            {data.decisions.map((d) => (
                <details key={d.id}>
                    <summary>
                        {d.id} · {d.title}
                    </summary>
                    <p>{d.context}</p>
                    <b>{d.decision}</b>
                    <p>
                        {d.alternatives} {d.consequences}
                    </p>
                </details>
            ))}
        </div>
    );
}

export default function Workbench({ data, views, architectureObjects, architectureMemberships, architectureRelations, request, close, scenes, history, play, cardRequest, selection, edges, sceneFocus, setStatus, keepVisible }) {
    const dialog = useRef(null);
    const [tab, setTab] = useState('map');
    const [sym, setSym] = useState('');
    const [moduleId, setModule] = useState('');
    const [goal, setGoal] = useState('');
    const [file, setFile] = useState('');
    const [stub, setStub] = useState(null);
    const [evidence, setEvidence] = useState(null);
    const [rows, setRows] = useState([]);
    const [base, setBase] = useState('');
    const [raw, setRaw] = useState('');
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');
    const [selected, select] = useState('');
    const [local, setLocal] = useState(false);
    const [target, focus] = useState('');
    // Keep only object locations. Drafts and playback have their own lifetimes.
    const [trail, setTrail] = useState([]);
    function remember() {
        setTrail(old => [...old.slice(-29), { tab, selected, local, target, sym:activeSym, pick }]);
    }
    function back() {
        const previous = trail.at(-1);
        setTrail(trail.slice(0,-1));
        setTab(previous.tab);
        select(previous.selected);
        setLocal(previous.local);
        focus(previous.target);
        setSym(previous.sym);
        setPick(previous.pick);
    }
    function openLibrary(id) {
        remember();
        focus(id);
        setTab('library');
    }
    const [step, setStep] = useState(null);
    const [pick, setPick] = useState('');
    const [busy, setBusy] = useState(false);
    const modules = data.groups.filter(g => g.level === 2).map(g => [g.id,g.title]);
    const activeSym = data.functions.find(f => f.sym === sym)?.sym || data.paths[0]?.sym || data.functions[0]?.sym;
    const cardFocus = useRef(null);
    const docked = !request && step?.actions && !step.folded ? step.scope : null;
    useEffect(() => docked ? keepVisible(docked) : undefined, [docked, keepVisible]);

    // Reading and navigation stay available while chatting. Only an actual
    // proposal or a hand-written draft needs an explicit decision.
    function resumeDraft() {
        if (!step?.actions) return false;
        setStep({ ...step, folded:false, hint:'已保留上一次的内容，请先采纳或放弃。' });
        return true;
    }
    function dismiss() {
        if (step?.replyId) send({type:'cancelStep', replyId:step.replyId});
        setStep(null);
        setError('');
    }
    function addCard(anchor = '', edge) {
        if (resumeDraft()) return;
        dismiss();
        const refs = [...new Set([anchor, edge?.to].filter(Boolean))];
        const id = nextId([...data.concepts, ...rows.map(r => r.action)], 'note-');
        const scope = { intent:'concept', anchor, ...(edge && {to:edge.to}) };
        setStep({manual:true, editing:true, scope, revision:data.revision, actions:[newCard(data, {id,title:'',refs})]});
    }
    function ask(anchor = '', intent, context = '', edge) {
        if (resumeDraft()) return;
        const scope = { anchor, ...(intent && {intent}), ...(edge && {to:edge.to}) };
        const replyId = newReplyId();
        try {
            const info = [edge?.label, context].filter(Boolean).join(' · ');
            const message = selectionRequest(data, scope, info, replyId);
            setError('');
            setNotice('');
            setStep({scope, revision:data.revision, replyId});
            send({type:'propose', ...message});
        } catch (err) {
            if (request) setError(err.message);
            else setStatus(err.message);
        }
    }
    const seenCard = useRef(cardRequest);
    useEffect(() => {
        if (seenCard.current === cardRequest) return;
        seenCard.current = cardRequest;
        if (resumeDraft()) return;
        // A context-menu or inspector request can carry its own target. Resolve it before
        // the ordinary selection path so a right-click never explains a stale selection.
        if (cardRequest && cardRequest.anchor) {
            const edge = cardRequest.edgeId
                ? edges.find(item => item.id === cardRequest.edgeId)
                : edges.find(item => item.from === cardRequest.anchor && item.to === cardRequest.to);
            if (cardRequest.manual) return addCard(cardRequest.anchor, edge);
            return ask(cardRequest.anchor, undefined, cardRequest.context || '', edge);
        }
        if (request) {
            const focus = ['library','map','read'].includes(tab) ? cardFocus.current : null;
            if (tab === 'plan') {
                const mod = modules.find(([id]) => id === moduleId) || modules[0];
                return ask(mod ? 'group:'+mod[0] : '', undefined, goal);
            }
            if (focus) {
                focus.pause?.();
                return ask(focus.anchor, undefined, focus.context, focus.edge);
            }
            setNotice('请先选择要讨论的对象。');
            return;
        }
        const hasSelection = selection.nodeIds.length + selection.edgeIds.length > 0;
        const selectionKey = JSON.stringify(selection);
        const scene = sceneFocus.current;
        if (scene && !cardRequest.manual && (!hasSelection || scene.selectionKey === selectionKey)) {
            return ask(scene.anchor, undefined, scene.context);
        }
        const edge = edges.find(e => e.id === selection.edgeIds[0]);
        if (selection.nodeIds.length + selection.edgeIds.length > 1 || (selection.edgeIds.length && !edge)) {
            setStatus('请只选一个节点或一条线');
            return;
        }
        const anchor = edge?.from || selection.nodeIds[0] || '';
        if (cardRequest.manual) return addCard(anchor, edge);
        ask(anchor, undefined, '', edge);
    }, [cardRequest]);
    useEffect(() => {
        if (!request) {
            dialog.current?.close();
            return;
        }
        dialog.current.showModal();
        setTrail([]);
        setEvidence(null);
        // Keep old deep links working, while presenting one conversation surface.
        setTab(request.tab === 'plan' || request.tab === 'review' ? 'map' : request.tab);
        if (request.tab === 'library') focus(request.sym || '');
        if (request.tab === 'map') {
            const id = request.sym;
            const valid = data.groups.some(g => 'group:'+g.id === id) || data.functions.some(f => f.sym === id)
                || data.concepts.some(c => 'concept:'+c.id === id);
            select(valid ? id : '');
            // L2 selections have a place in the overview itself.
            setLocal(valid && !modules.some(([moduleId]) => 'group:'+moduleId===id));
        }
        if (request.cards) {
            const used = [...data.concepts, ...rows.map(r => r.action)];
            let y = Math.max(20, ...used.map(c => (c.y ?? -160) + (c.height ?? 90) + 60));
            stage(request.cards.map(card => {
                const draft = { ...card, op:'concept', id:nextId(used, 'note-'), kind:card.kind || 'source', refs:[],
                    x:20, y:Math.min(y,20000), width:210, height:90 };
                used.push(draft);
                y += 150;
                return draft;
            }));
        }
        if (request.sym?.startsWith('group:')) {
            const g = data.groups.find((item) => 'group:' + item.id === request.sym);
            setModule(g?.level === 2 ? g.id : data.groups.find((m) => m.members.includes(request.sym))?.id);
        } else if (request.sym) setSym(request.sym);
    }, [request]);
    useEffect(
        () =>
            onMessage((msg) => {
                if (msg.type === 'workError' && msg.action === 'propose') {
                    setStep(old => old && old.replyId === msg.replyId ? {...old, error:msg.text} : old);
                }
                if (msg.type === 'workError' && !msg.citationRequest && ['acceptProposal', 'cardSource', 'walkEvidence', 'stub'].includes(msg.action)) {
                    setError(msg.text);
                    setBusy(false);
                    if (msg.action === 'walkEvidence') setEvidence(null);
                }
                if (msg.type === 'walkResult') {
                    setEvidence(msg);
                    setError('');
                }
                if (msg.type === 'stubResult') {
                    setStub(msg);
                    setError('');
                }
                if (msg.type === 'proposalSaved') {
                    setBusy(false);
                    setError('');
                    setNotice('已写入项目地图。可撤销本次变更。');
                    // A path review uses the same host transaction. Never discard
                    // unrelated drafts when the user confirms a source walkthrough.
                    if (msg.scoped) {
                        setStep(null);
                        setStatus('已采纳 · 可撤销');
                    } else if (!msg.pathOnly) {
                        setRows(old => old.filter(r => !r.checked));
                    }
                }
                if (msg.type === 'stepQueued') {
                    setStep(old => old && old.replyId === msg.replyId && !old.actions
                        ? {...old,delivery:msg.delivery} : old);
                }
                if (msg.type === 'stepReply') {
                    setStep(old => {
                        if (!old || old.replyId !== msg.replyId || old.actions) return old;
                        if (msg.expired) return null;
                        if (msg.error) return {...old,error:msg.error};
                        try {
                            const items = parseDraft(msg.text);
                            const scope = proposalScope(data, old.scope, items);
                            const actions = items.map(a => a.op === 'concept' ? newCard(data, a) : a);
                            return {...old, scope, actions, error:''};
                        } catch (err) {
                            return {...old,error:'未采纳。'+err.message};
                        }
                    });
                }
            }),
        [data, step],
    );
    if (!request && !step) return null;
    function navigate(ref) {
        if (ref.startsWith('concept:')) return openLibrary(ref);
        if (ref.startsWith('group:')) {
            close();
            send({ type: 'enterGroup', id: ref.slice(6) });
        } else {
            remember();
            setSym(ref);
            setTab('read');
        }
    }
    function stage(items) {
        if (!items.length || resumeDraft()) return;
        setNotice('');
        setError('');
        // Manual fallback actions use the same inline confirmation card as an AI
        // answer. There is no separate design or proposal page to learn.
        setRows([]);
        setStep({ revision: data.revision, actions: items, editing: false });
    }
    function importDraft() {
        try {
            const items = parseDraft(raw);
            stage(items);
            setRaw('');
        } catch (e) {
            setError(e.message);
        }
    }
    const refs = [
        ...data.groups.map((g) => ['group:' + g.id, g.title + ' · ' + g.id, g.description]),
        ...data.functions.map((f) => [f.sym, f.label + ' · ' + f.sym, f.note]),
    ];
    const pending = rows.map(r => r.action);
    const drafts = pending.filter((a) => a.id && ['concept', 'component', 'module'].includes(a.op));
    const projected = drafts.map((a) => [
        (a.op === 'concept' ? 'concept:' : 'group:') + a.id,
        (a.title || a.id) + ' · 待采纳',
    ]);
    const existing = [...data.concepts.map((c) => ['concept:' + c.id, c.title + ' · ' + c.id, [c.description,c.reasoning,c.source].join(' ')]), ...refs];
    const ends = [...existing, ...projected];
    const options = {
        module: [
            ...modules,
            ...pending.filter(a => a.op === 'module').map(a => [a.id, a.title || a.id]),
        ],
        band: data.bands?.map((b) => [b.id, b.title]) || [
            ['host', '宿主层'],
            ['feature', '功能层'],
            ['support', '支撑层'],
        ],
        refs: ends, kind: Object.entries(knowledgeKinds),
        from: ends,
        to: ends,
        status: Object.entries(statusNames),
        sym: data.functions.map((f) => [f.sym, f.label + ' · ' + f.sym]),
    };
    const actions = rows.filter((r) => r.checked).map((r) => r.action);
    const stale = !!rows.length && base !== data.revision;
    const acceptStep = () => {
        setBusy(true);
        setError('');
        send({ type:'acceptProposal', revision:step.revision, scope:step.scope, actions:step.actions });
    };
    const cardPane = step && <StepEditor {...{ step, setStep, data, busy, error }}
        options={{...options, refs:existing, from:existing, to:existing}} accept={acceptStep} cancel={dismiss} />;
    if (!request) return cardPane;
    return (
        <dialog className="cf-work" ref={dialog} onCancel={close} aria-label="CFIWV 协作台">
            <header className="wk-row">
                <GraphNav current={tab === 'read' ? 'map' : tab} change={id => {
                    if (id === 'canvas') return close();
                    if (tab === 'map' && id === 'library' && selected) focus(selected);
                    if (tab === 'library' && id === 'map' && target) { select(target); setLocal(true); }
                    setTab(id);
                }} />
                {!!trail.length && ['map','library','read'].includes(tab) &&
                    <button onClick={back} title="回到上一个对象">← 返回</button>}
                <button className="wk-end" disabled={!history.undo} title="撤销" onClick={() => send({type:'undo'})}>↶</button>
                <button disabled={!history.redo} title="重做" onClick={() => send({type:'redo'})}>↷</button>
                <button title="重新读取地图" onClick={() => {setError(''); setNotice(''); send({type:'refresh'});}}>刷新</button>
            </header>
            <div className="wk-content">
            <main key={tab}>
                {notice && (
                    <div role="status" className="wk-badge">
                        {notice}
                    </div>
                )}
                {(error || data.issues.errors.length > 0) && (
                    <div role="alert" className="wk-warning">
                        {error || data.issues.errors.join('、')}
                    </div>
                )}
                {tab === 'map' && <Blueprint {...{ data, views, scenes, stage, navigate, selected, openLibrary, ask, local, setLocal, addCard, cardFocus, architectureObjects, architectureMemberships, architectureRelations }}
                    select={id => { if (local && selected !== id) remember(); select(id); }} />}
                {tab === 'library' && <Library {...{ data, stage, target, navigate, addCard, ask, cardFocus }}
                    focus={id => { if (id && id !== target) remember(); focus(id); }}
                    showMap={id => { remember(); select(id); setLocal(true); setTab('map'); }} />}
                {request && tab === 'read' && (
                    <Reading
                        {...{ data, scenes, stage, evidence, ask, pick, setPick, cardFocus }}
                        sym={activeSym}
                        choose={setSym}
                        play={(id) => {
                            close();
                            play(id);
                        }}
                    />
                )}
                {tab === 'plan' && (
                    <Design
                        {...{ data, moduleId, setModule, stage, navigate, ask, stub, setStub, file, setFile, goal, setGoal }}
                    />
                )}
                {tab === 'review' && (
                    <div className="wk-stack">
                        <h2>审核设计与讲解</h2>
                        <small>只写入勾选的项目。请先创建被引用的模块和概念，确认后整批保存。</small>
                        {actions.length > 0 && (
                            <div className="wk-note">
                                <b>本次影响 · {actions.length} 项</b>
                                {actions.map((a, i) => (
                                    <div key={i}>
                                        {names[a.op]}　
                                        {a.from
                                            ? a.from + ' → ' + a.to + (a.label ? ' · ' + a.label : '')
                                            : a.op === 'path' || a.op === 'revisePath'
                                              ? a.title + ' · ' + a.steps?.map((s) => s.title).join(' → ')
                                              : a.op === 'status'
                                                ? a.id +
                                                  ' · ' +
                                                  (statusNames[data.groups.find((g) => g.id === a.id)?.status] || '未标注') +
                                                  ' → ' +
                                                  statusNames[a.status]
                                                : (a.title || a.id) + (a.module ? ' → ' + a.module : '')}
                                    </div>
                                ))}
                            </div>
                        )}
                        <details open={!rows.length}>
                            <summary>手动批量导入 · 不限定本轮范围</summary>
                            <textarea
                                rows="4"
                                aria-label="AI 提案 JSON"
                                value={raw}
                                onChange={(e) => setRaw(e.target.value)}
                                placeholder="粘贴 DSH 返回的 JSON 数组"
                            />
                            <button disabled={!raw} onClick={importDraft}>
                                解析为待审变更
                            </button>
                        </details>
                        {rows.map((r, i) => {
                            const update = (patch) =>
                                setRows((old) => old.map((v, j) => (i === j ? { ...v, ...patch } : v)));
                            return (
                                <ReviewRow
                                    key={i}
                                    {...r}
                                    data={data} options={options}
                                    toggle={() => update({ checked: !r.checked })}
                                    remove={() => setRows((old) => old.filter((_, j) => j !== i))}
                                    change={(action) => update({ action })}
                                />
                            );
                        })}
                        {stale && (
                            <div className="wk-warning">
                                地图已变化，请核对变更后再继续。{' '}
                                <button onClick={() => setBase(data.revision)}>已对照当前版本</button>
                            </div>
                        )}
                        {!!rows.length && (
                            <button
                                className="wk-primary"
                                disabled={!actions.length || busy || stale}
                                onClick={() => {
                                    setBusy(true);
                                    send({ type: 'acceptProposal', revision: base, actions });
                                }}
                            >
                                采纳 {actions.length} 项变更
                            </button>
                        )}
                    </div>
                )}
            </main>
            {cardPane}
            </div>
        </dialog>
    );
}
