import { moduleEdges } from './framework.jsx';
import Architecture from './architecture.jsx';
import { referenceIndex } from '../../src/core/knowledgeGraph';
import React, { useEffect, useRef, useState } from 'react';

function point(a, b) {
    const x = a.x + a.width / 2,
        y = a.y + a.height / 2;
    const dx = b.x + b.width / 2 - x,
        dy = b.y + b.height / 2 - y;
    const scale = Math.max(1, (2 * Math.abs(dx)) / a.width, (2 * Math.abs(dy)) / a.height);
    return { x: x + dx / scale, y: y + dy / scale };
}

// Standalone concept positions never change the code canvas or group membership.
export default function Blueprint({ data, views, scenes, stage, navigate, selected, select, openLibrary, ask, local, setLocal, addCard, cardFocus, architectureObjects = [], architectureMemberships = [], architectureRelations = [] }) {
    const [framework, setFramework] = useState(() => !data.concepts.some(c => 'concept:' + c.id === selected));
    const [drag, setDrag] = useState(null);
    const [zoom, setZoom] = useState(null);
    const viewport = useRef(null);
    const origin = useRef(null);
    const modules = data.groups.filter((g) => g.level === 2);
    const { names, incoming } = referenceIndex(data);
    const [showRefs, setShowRefs] = useState(!data.links.length);
    const center = local && names.has(selected) ? selected : '';
    let cards = data.concepts.map((c) => ({ ...c, key: 'concept:' + c.id }));
    let links = data.links.slice();
    if (showRefs || center) for (const c of cards) for (const to of c.refs) {
        links.push({ from:c.key, to, label:'引用', mapping:true });
    }
    const refs = new Set();
    if (center) {
        links = links.concat(data.relations).filter(l => l.from === center || l.to === center);
        if (center.startsWith('group:') && data.framework) {
            const pairs = new Set(links.map(l => l.from + '→' + l.to));
            for (const edge of moduleEdges(data.framework)) {
                if ((edge.from === center || edge.to === center) && !pairs.has(edge.from + '→' + edge.to)) links.push(edge);
            }
        }
        refs.add(center);
    } else {
        if (!cards.length) links.push(...data.relations.filter(l => l.from.startsWith('group:') || l.to.startsWith('group:')));
        if (!cards.length) for (const g of modules) refs.add('group:' + g.id);
    }
    for (const l of links) {
        refs.add(l.from);
        refs.add(l.to);
    }
    const start = cards.length ? Math.max(...cards.map((c) => c.y + c.height)) + 66 : 24;
    let count = 0;
    for (const ref of refs) {
        if (!names.has(ref) || ref.startsWith('concept:')) continue;
        cards.push({
            key: ref,
            title: names.get(ref),
            refs: [ref],
            x: 24 + (count % 3) * 278,
            y: start + Math.floor(count / 3) * 145,
            width: 210,
            height: 90,
            description: data.groups.find((g) => 'group:' + g.id === ref)?.description,
        });
        count++;
    }
    // Compact, temporary layout. Only authored coordinates may create move proposals.
    if (center) {
        const left = new Set(links.filter(l => l.to === center).map(l => l.from));
        const sides = [[], [], []];
        for (const c of cards) {
            if (refs.has(c.key)) sides[c.key === center ? 1 : left.has(c.key) ? 0 : 2].push(c);
        }
        const rows = Math.max(...sides.map(s => s.length));
        cards = sides.flatMap((side, col) => side.map((c, i) => ({
            ...c, width:200, height:90, x:20 + (col - (sides[0].length ? 0 : 1)) * 310,
            y:20 + (i + (rows - side.length) / 2) * 130,
        })));
    }
    const placed = cards.map((c) => (drag?.key === c.key ? { ...c, ...drag } : c));
    const byId = new Map(placed.map((c) => [c.key, c]));
    const active = byId.get(selected) || placed[0];
    const width = Math.max(380, ...placed.map((c) => c.x + c.width + 28));
    const height = Math.max(180, ...placed.map((c) => c.y + c.height + 28));
    const scale =
        zoom ??
        Math.max(0.55, Math.min(1, (window.innerWidth * (Math.min(window.innerWidth, 1280) > 800 ? 0.55 : 0.86)) / width));
    const [picked, pick] = useState(null);
    const edge = picked && links.find(l => l.from === picked.from && l.to === picked.to && l.label === picked.label);
    const tiers = framework && data.framework && !center;
    const object = edge?.from || active?.key;
    useEffect(() => { if (!tiers) cardFocus.current = {anchor:object,edge}; }, [cardFocus,object,edge,tiers]);
    const incident = links.filter((l) => l.from === active?.key || l.to === active?.key);
    const linked = new Set(incident.flatMap((l) => [l.from, l.to]));
    useEffect(() => {
        if (selected) viewport.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest', inline:'nearest'});
    }, [selected, center]);
    function begin(event, c) {
        if (center || !c.id || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        origin.current = { x: event.clientX, y: event.clientY, c };
    }
    function move(event) {
        if (!origin.current) return;
        const { x, y, c } = origin.current;
        const clamp = (n) => Math.round(Math.min(20000, Math.max(0, n)) / 10) * 10;
        if (!drag && Math.hypot(event.clientX - x, event.clientY - y) < 5) return;
        setZoom(scale);
        setDrag({ key: c.key, x: clamp(c.x + (event.clientX - x) / scale), y: clamp(c.y + (event.clientY - y) / scale) });
    }
    function finish() {
        const c = origin.current?.c;
        if (c && drag && (drag.x !== c.x || drag.y !== c.y)) {
            stage([{ op: 'move', id: c.id, x: drag.x, y: drag.y }]);
        }
        origin.current = null;
        setDrag(null);
    }
    if (tiers) return <Architecture {...{ data, views, scenes, selected, select, navigate, ask, cardFocus, abstractObjects: architectureObjects, abstractMemberships: architectureMemberships, abstractRelations: architectureRelations }}
        local={id => { select(id); setLocal(true); }}
        cards={(data.concepts.length > 0 || data.links.length > 0) &&
            <button onClick={() => setFramework(false)}>知识卡与引用</button>} />;
    return (
        <>
            <div className="wk-row">
                {data.framework && !center && <button onClick={() => {pick(null); setFramework(true);}}>架构全景</button>}
                <h2>{center ? '局部关系' : '知识卡与引用'}</h2>
                <button className="wk-primary" onClick={() => ask(object, undefined, '', edge)}>问 AI　Ctrl+Alt+U</button>
                {active && <button aria-pressed={!!center} onClick={() => {
                    pick(null);
                    select(active.key);
                    setLocal(!center);
                    setZoom(null);
                }}>{center ? '返回总览' : '只看相邻'}</button>}
                <button onClick={() => addCard(object, edge)}>手写知识卡</button>
                <button
                    disabled={cards.length < 2}
                    onClick={() =>
                        stage([
                            {
                                op: 'link',
                                from: active.key,
                                to: cards.find((c) => c.key !== active.key).key,
                                label: '依赖',
                                rationale: '',
                            },
                        ])
                    }
                >
                    ＋ 关系
                </button>
                {!center && <button aria-pressed={showRefs} onClick={() => setShowRefs(!showRefs)}>显示引用</button>}
                <button aria-label="缩小" onClick={() => setZoom(Math.max(0.25, scale - 0.15))}>
                    −
                </button>
                <button onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
                <button aria-label="放大" onClick={() => setZoom(Math.min(1.6, scale + 0.15))}>
                    ＋
                </button>
                {active && (
                    <button onClick={() => setZoom(Math.min(1, viewport.current.clientWidth / width))}>适应宽度</button>
                )}
            </div>
            {!active ? (
                <div className="wk-box">先创建架构概念，或直接按 Ctrl+Alt+U 告诉 AI 你想建立的模块。</div>
            ) : (
                <>
                    <p>{edge ? (names.get(edge.from)+' → '+names.get(edge.to)+' · '+(edge.label || '关联')+'。按 Ctrl+Alt+U 提问。') : center ? '只显示与当前对象直接相连的节点。点击相邻节点继续查看，局部布局不写入项目。' : '选中卡片查看职责与关系。拖动可调整布局。'}虚线表示引用，实线表示语义关系。</p>
                    <div className="wk-grid">
                        <div className="wk-scroll" ref={viewport}>
                            <div style={{ width: width * scale, height: height * scale, overflow: 'hidden' }}>
                                <div className="wk-board" style={{ width, height, transform: 'scale(' + scale + ')' }}>
                                    <svg width={width} height={height} aria-label="可选关系">
                                        <defs>
                                            <marker
                                                id="wk-arrow"
                                                markerWidth="8"
                                                markerHeight="8"
                                                refX="7"
                                                refY="4"
                                                orient="auto"
                                            >
                                                <path d="M0 0 L8 4 L0 8 Z" fill="currentColor" />
                                            </marker>
                                        </defs>
                                        {links.map((l, i) => {
                                            const a = byId.get(l.from),
                                                b = byId.get(l.to);
                                            if (!a || !b) return null;
                                            const s = point(a, b),
                                                t = point(b, a);
                                            return (
                                                <g key={i} role="button" tabIndex={0} aria-pressed={edge === l}
                                                    aria-label={a.title + ' → ' + b.title}
                                                    onClick={() => pick(edge === l ? null : l)}
                                                    onKeyDown={e => { if (e.key === 'Enter') pick(edge === l ? null : l); }}
                                                    opacity={edge ? edge === l ? 1 : 0.32 : incident.includes(l) ? 1 : 0.32}>
                                                    <line x1={s.x} y1={s.y} x2={t.x} y2={t.y} stroke="transparent" strokeWidth="16" />
                                                    <line
                                                        x1={s.x}
                                                        y1={s.y}
                                                        x2={t.x}
                                                        y2={t.y}
                                                        stroke="currentColor"
                                                        strokeWidth="1.6"
                                                        strokeDasharray={l.mapping ? '5 4' : undefined}
                                                        markerEnd="url(#wk-arrow)"
                                                    />
                                                    <text x={(s.x + t.x) / 2} y={(s.y + t.y) / 2 - 5} textAnchor="middle">
                                                        {l.label || '关联'}
                                                    </text>
                                                </g>
                                            );
                                        })}
                                    </svg>
                                    {placed.map((c) => (
                                        <button
                                            key={c.key}
                                            className={'wk-node' + (c.id ? '' : ' wk-derived')}
                                            style={{
                                                cursor: center ? 'pointer' : undefined,
                                                left: c.x,
                                                top: c.y,
                                                width: c.width,
                                                height: c.height,
                                                opacity: linked.size && !linked.has(c.key) ? 0.62 : 1,
                                            }}
                                            aria-pressed={active.key === c.key}
                                            onClick={() => {pick(null); select(c.key);}}
                                            onPointerDown={(e) => begin(e, c)}
                                            onPointerMove={move}
                                            onPointerUp={finish}
                                            onPointerCancel={() => {
                                                origin.current = null;
                                                setDrag(null);
                                            }}
                                        >
                                            <b>{c.title}</b>
                                            <small>
                                                {c.id
                                                    ? c.refs.length + ' 个映射'
                                                    : c.key.startsWith('group:')
                                                      ? '组'
                                                      : '函数'}
                                            </small>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                        <section className="wk-box wk-stack">
                            <small>{active.key}</small>
                            <h3>{active.title}</h3>
                            <div>{active.description || active.expression || '说明待补充'}</div>
                            <button onClick={() => openLibrary(active.key)}>
                                知识与引用 · 被引用 {incoming.get(active.key)?.length || 0} 次
                            </button>
                            {active.refs.map((ref) => (
                                <button key={ref} onClick={() => navigate(ref)}>
                                    {names.get(ref) || ref} →
                                </button>
                            ))}
                            {active.id && (
                                <button
                                    onClick={() =>
                                        stage([{ op: 'reviseConcept', ...data.concepts.find((c) => c.id === active.id) }])
                                    }
                                >
                                    编辑概念和映射
                                </button>
                            )}
                            {active.id && (
                                <button disabled={!!incoming.get(active.key)?.length} title="请先解除其他知识卡的引用"
                                    onClick={() => stage([{ op: 'removeConcept', id: active.id }])}>
                                    移除概念及关联线
                                </button>
                            )}
                            {incident.filter(l => !l.mapping).map((l, i) => (
                                <div className="wk-note" key={i}>
                                    <b>
                                        {byId.get(l.from)?.title} → {byId.get(l.to)?.title}
                                    </b>
                                    <div>
                                        {l.label} · {l.rationale || '理由待补'}
                                    </div>
                                    {data.links.includes(l) && (
                                        <button
                                            onClick={() =>
                                                stage([{ op: 'removeLink', from: l.from, to: l.to, label: l.label }])
                                            }
                                        >
                                            移除关系
                                        </button>
                                    )}
                                </div>
                            ))}
                        </section>
                    </div>
                </>
            )}
        </>
    );
}
