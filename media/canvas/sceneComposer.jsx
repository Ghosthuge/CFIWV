import React, { useEffect, useState, useRef } from 'react';
import { onMessage, send } from './bridge.js';

// Kept at App level so inspecting nodes, switching layers or trying the player
// never discards the work in progress. Only the host can validate a preview.
export function useSceneComposer(preview) {
    const [draft, setDraft] = useState(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState('');
    useEffect(
        () =>
            onMessage((msg) => {
                if (msg.type === 'workError' && msg.action === 'draftScene') {
                    setBusy(false);
                    setNotice(msg.text);
                }
                if (msg.type === 'scenePreview') {
                    setBusy(false);
                    setDraft((d) => d && { ...d, revision: msg.revision });
                    setNotice(msg.warnings.join(' · ') || '已校验。修改后需重新试播。');
                    preview(msg.scene);
                }
                if (msg.type === 'sceneSaved') {
                    setDraft(null);
                    setBusy(false);
                    setNotice('已保存方案 ' + msg.id);
                }
            }),
        [preview],
    );
    function start(scenes, source, index) {
        let i = 1;
        while (scenes.some((s) => s.id === 'scene-' + i)) i++;
        const steps = source
            ? source.steps.slice(0, index + 1).map((s) => ({
                  level: s.level,
                  syms: s.syms,
                  flow: s.flow,
                  title: s.title,
                  note: s.note || '',
                  interval: s.intervalMs / 1000,
              }))
            : [];
        setDraft({ id: 'scene-' + i, title: source ? source.title + ' · 分支' : '', subtitle: '', steps });
        setNotice(source ? '已复制至第 ' + (index + 1) + ' 步。写明新条件，再补后续步骤。' : '');
    }
    function update(patch) {
        setNotice('');
        setDraft((d) => patch && { ...d, ...patch, revision: undefined });
    }
    function submit(save) {
        const { revision, ...fields } = draft;
        setBusy(true);
        setNotice('');
        send({ type: 'draftScene', draft: fields, ...(save ? { revision } : {}) });
    }
    return { draft, busy, notice, start, update, submit };
}

export default function SceneComposer({ composer, model, selection }) {
    const { draft, busy, notice, update, submit } = composer;
    const [editing, edit] = useState(-1);
    const [discarding, confirmDiscard] = useState(false);
    useEffect(() => confirmDiscard(false), [draft]);
    const current = useRef(null);
    useEffect(() => {
        current.current?.scrollIntoView({ block: 'nearest' });
    }, [editing]);
    const { steps } = draft;
    const labels = new Map([
        ...(model.workbench?.functions || []).map((f) => [f.sym, f.label]),
        ...(model.workbench?.groups || []).map((g) => ['group:' + g.id, g.title]),
        ...model.nodes.map((n) => [n.sym, n.label]),
    ]);
    const name = (id) => labels.get(id) || id;
    const nodes = selection.nodeIds;
    const edge = model.edges.find((e) => selection.edgeIds.includes(e.id));
    const selected = nodes.length === 1 && model.nodes.some((n) => n.sym === nodes[0]) ? nodes[0] : null;
    const outgoing = selected ? model.edges.filter((e) => e.from === selected && e.to !== selected) : [];
    const ready = !!draft.title.trim() && !!draft.id.trim() && steps.length > 0 && steps.every((s) => s.title.trim());
    function add(from, to, label) {
        const step = {
            level: model.level,
            title: label || (to ? name(from) + ' → ' + name(to) : name(from)),
            note: '',
            interval: model.playback?.intervalSec || 3,
            syms: to ? [from, to] : [from],
            flow: to ? [[from, to]] : [],
        };
        update({ steps: [...steps, step] });
        edit(steps.length);
    }
    function move(index, delta) {
        const next = steps.slice();
        const [item] = next.splice(index, 1);
        if (delta) next.splice(index + delta, 0, item);
        update({ steps: next });
        edit(delta ? index + delta : -1);
    }
    function field(key, label, placeholder) {
        return (
            <label>
                {label}
                <input value={draft[key]} placeholder={placeholder} onChange={(e) => update({ [key]: e.target.value })} />
            </label>
        );
    }
    return (
        <aside className="cf-scenes cf-compose" aria-label="编排方案">
            <div className="cf-inspector-head">
                <h2>编排方案</h2>
                <span>{steps.length} 步 · 未保存</span>
            </div>
            <fieldset disabled={busy}>
                {field('title', '方案名称', '例如，缓存未命中')}
                {field('subtitle', '条件或说明', '例如，缓存中找不到键')}
                {field('id', '方案 ID', 'scene-1')}
                <section className="cf-compose-pick">
                    <b>从 L{model.level} 画布加入一步</b>
                    {edge && edge.from !== edge.to ? (
                        <button className="cf-btn" onClick={() => add(edge.from, edge.to, edge.label)}>
                            ＋ {name(edge.from)} → {name(edge.to)}
                        </button>
                    ) : selected ? (
                        <>
                            <button className="cf-btn" onClick={() => add(selected)}>
                                ＋ 内部动作 · {name(selected)}
                            </button>
                            {outgoing.map((e) => (
                                <button className="cf-btn" key={e.id} onClick={() => add(e.from, e.to, e.label)}>
                                    ＋ {name(e.from)} → {name(e.to)}
                                </button>
                            ))}
                        </>
                    ) : (
                        <span>在画布点一个节点或一条有向边。切换层级会自动分帧。</span>
                    )}
                </section>
                {steps.map((s, i) => {
                    const change = (patch) => update({ steps: steps.map((v, j) => (i === j ? { ...v, ...patch } : v)) });
                    return (
                        <section key={i} className="cf-compose-step" ref={editing === i ? current : null}>
                            <button
                                className="cf-compose-title"
                                aria-expanded={editing === i}
                                onClick={() => edit(editing === i ? -1 : i)}
                            >
                                <span>
                                    {i + 1} · L{s.level}
                                </span>
                                <b>{s.title || '待补充'}</b>
                            </button>
                            {editing === i && (
                                <>
                                    <small>{s.syms.map(name).join(s.flow.length === 1 ? ' → ' : ' · ')}</small>
                                    <label>
                                        步骤标题
                                        <input value={s.title} onChange={(e) => change({ title: e.target.value })} />
                                    </label>
                                    <label>
                                        讲解
                                        <textarea
                                            rows={2}
                                            value={s.note}
                                            placeholder="为什么发生？结果是什么？"
                                            onChange={(e) => change({ note: e.target.value })}
                                        />
                                    </label>
                                    <label>
                                        停留秒数
                                        <input
                                            type="number"
                                            min={1}
                                            max={60}
                                            step="any"
                                            value={s.interval || ''}
                                            onChange={(e) => change({ interval: Number(e.target.value) })}
                                        />
                                    </label>
                                    <div className="wk-row">
                                        <button className="cf-btn" disabled={!i} onClick={() => move(i, -1)}>
                                            上移
                                        </button>
                                        <button
                                            className="cf-btn"
                                            disabled={i === steps.length - 1}
                                            onClick={() => move(i, 1)}
                                        >
                                            下移
                                        </button>
                                        <button className="cf-btn" onClick={() => move(i, 0)}>
                                            移除
                                        </button>
                                    </div>
                                </>
                            )}
                        </section>
                    );
                })}
            </fieldset>
            <footer>
                {notice && <div role="status">{notice}</div>}
                <div className="wk-row">
                    {!discarding && (
                        <>
                            <button className="cf-btn" disabled={busy || !ready} onClick={() => submit(false)}>
                                试播
                            </button>
                            <button
                                className="cf-btn cf-btn-on"
                                disabled={busy || !draft.revision}
                                onClick={() => submit(true)}
                            >
                                保存为新方案
                            </button>
                        </>
                    )}
                    {discarding ? (
                        <>
                            <button className="cf-btn" onClick={() => confirmDiscard(false)}>
                                取消
                            </button>
                            <button className="cf-btn" onClick={() => update(null)}>
                                确认放弃
                            </button>
                        </>
                    ) : (
                        <button className="cf-btn" disabled={busy} onClick={() => confirmDiscard(true)}>
                            放弃
                        </button>
                    )}
                </div>
                <small>
                    {discarding
                        ? '草稿尚未保存，放弃后无法找回。'
                        : '试播后返回这里保存。只追加到 scenes.yaml，画布撤销不影响方案。'}
                </small>
            </footer>
        </aside>
    );
}
