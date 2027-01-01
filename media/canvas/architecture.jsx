import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { architectureIndex, architectureLayout, stepFocus } from './architecture.js';
import { pathFromPoints } from './routing.js';
import { COLORS } from './viewLayout.js';
import { moduleRoles, relationFlows } from '../../src/core/diagramSemantics';
import { send } from './bridge.js';

const brief = (text) => ([...text].length > 7 ? [...text].slice(0, 6).join('') + '…' : text);

const icons = {
    actor: 'M8 8a3 3 0 1 1 0-6 3 3 0 1 1 0 6M2 15a6 5 0 0 1 12 0',
    client: 'M1 2h14v9H1z M8 11v3 M5 14h6',
    service: 'M1 2h14v5H1z M1 9h14v5H1z M4 4.5h1 M4 11.5h1',
    storage: 'M2 4a6 2.5 0 1 0 12 0 6 2.5 0 1 0-12 0 M2 4v8a6 2.5 0 0 0 12 0V4 M2 8a6 2.5 0 0 0 12 0',
    device: 'M3 3h10v10H3z M6 6h4v4H6z M1 6h2 M1 10h2 M13 6h2 M13 10h2 M6 1v2 M10 1v2 M6 13v2 M10 13v2',
    library: 'M2 2h3v12H2z M6 2h3v12H6z M10 3l3-1 2 11-3 1z',
    external: 'M8 3H2v11h11V8 M8 8l6-6 M9 2h5v5',
};
function Role({role}) {
    return role && <b className="arch-role"><svg viewBox="0 0 16 16" aria-hidden="true"><path d={icons[role]}/></svg>{moduleRoles[role]}</b>;
}

function Diagram({ index, bands, grid, active, pair, highlight, pick, open, choose, position }) {
    const viewport = useRef(null);
    const [width, resize] = useState(0);
    useLayoutEffect(() => {
        const observer = new ResizeObserver(([e]) => resize(Math.floor(e.contentRect.width)));
        observer.observe(viewport.current);
        return () => observer.disconnect();
    }, []);
    const layout = useMemo(() => architectureLayout(index, grid, width), [index, grid, width]);
    const { boxes, routes } = layout;
    const focus = highlight ? [...highlight.focus].at(-1) : active;
    useLayoutEffect(() => {
        if (!width) return;
        const el = viewport.current;
        if (position.current) {
            el.scrollTo(position.current);
            position.current = null;
        } else if (boxes.has(focus)) {
            const b = boxes.get(focus);
            if (b.minX < el.scrollLeft || b.maxX > el.scrollLeft + el.clientWidth)
                el.scrollLeft = (b.minX + b.maxX - el.clientWidth) / 2;
            if (b.minY < el.scrollTop || b.maxY > el.scrollTop + el.clientHeight)
                el.scrollTop = (b.minY + b.maxY - el.clientHeight) / 2;
        }
    }, [boxes, focus, width, position]);
    const selected = highlight?.focus ?? new Set(pair ? [pair.from, pair.to] : active ? [active] : []);
    const neighbors = new Set(selected);
    const [all, showAll] = useState(false);
    const dense = routes.length > 14;
    const lines = [];
    for (const route of routes) {
        const { edge } = route;
        const lit = highlight ? highlight.flows.has(edge.key) : pair ? pair === edge : active === edge.from || active === edge.to;
        if (lit) {
            neighbors.add(edge.from);
            neighbors.add(edge.to);
        }
        // Dense maps start with the selected neighborhood. All pairs remain
        // inspectable from their endpoints without moving any module.
        if (!dense || all || lit) lines.push({ ...route, lit });
    }
    const name = (ref) => index.groups.get(ref)?.title || ref;
    const connect = (e) => name(e.from) + ' → ' + name(e.to);
    return (
        <>
        <div className="arch-key">
            <span>{boxes.size} 模块 · {dense && !all ? lines.length + ' / ' : ''}{routes.length} 对关系</span>
            {[...new Set(routes.map(r => r.edge.flow))].map(flow =>
                <span key={flow || 'neutral'} data-flow={flow}><i/>{relationFlows[flow] || '其他关系'}</span>)}
            {dense && <button aria-pressed={all} onClick={() => showAll(!all)}>{all ? '只看相邻' : '显示全部连线'}</button>}
        </div>
        <div className="arch-scroll" ref={viewport}>
            <div
                className="arch-board"
                style={{ width: layout.width, height: layout.height }}
                onClick={(e) => {
                    if (e.target === e.currentTarget) pick('');
                }}
            >
                {layout.regions.map(({ band, ...bounds }) => (
                    <div
                        key={band}
                        className="arch-region"
                        style={{ ...bounds, '--tone': COLORS[bands.findIndex((b) => b.id === band) % COLORS.length] }}
                    ><span>{bands.find(b => b.id === band)?.title || band}</span></div>
                ))}
                <svg width={layout.width} height={layout.height} className="arch-wires">
                    {lines
                        .sort((a, b) => Number(a.lit) - Number(b.lit))
                        .map(({ edge, points, lit }) => {
                            const end = points.at(-1),
                                start = points.at(-2);
                            const angle = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
                            const path = pathFromPoints(points, 7);
                            return (
                                <g key={edge.key} data-flow={edge.flow} data-lit={lit} data-muted={!!selected.size && !lit} onClick={() => choose(edge)}>
                                    <path d={path} className="arch-hit" />
                                    <path className="arch-line" d={path} />
                                    <path
                                        d="M-8 -4L-1 0L-8 4"
                                        transform={'translate(' + end.x + ' ' + end.y + ') rotate(' + angle + ')'}
                                    />
                                    <title>{[connect(edge),relationFlows[edge.flow],edge.caption,edge.count + ' 条关系'].filter(Boolean).join(' · ')}</title>
                                </g>
                            );
                        })}
                </svg>
                {index.modules.map((m) => {
                    const box = boxes.get(m.sym),
                        b = bands.findIndex((item) => item.id === m.band);
                    const {description,role} = index.groups.get(m.sym) || {};
                    const grouped = layout.regions.some(region => region.band === m.band);
                    const purpose = description?.trim().split(/[。；\n]/, 1)[0];
                    const children =
                        index.groups
                            .get(m.sym)
                            ?.members.map((id) => index.groups.get(id)?.title)
                            .filter(Boolean) || [];
                    const tall = box.maxY - box.minY > 130;
                    return (
                        <button
                            className="arch-module"
                            key={m.sym}
                            data-module={m.sym} data-role={role}
                            style={{
                                left: box.minX,
                                top: box.minY,
                                width: box.maxX - box.minX,
                                height: box.maxY - box.minY,
                                '--tone': COLORS[(b + COLORS.length) % COLORS.length],
                            }}
                            aria-pressed={selected.has(m.sym)}
                            data-muted={!!selected.size && !neighbors.has(m.sym)}
                            onClick={() => pick(m.sym)}
                            onDoubleClick={() => open(m.sym)}
                            title={[m.title, description, ...children].filter(Boolean).join('\n')}
                        >
                            {(!grouped || role) && <small><Role role={role}/>{!grouped && (bands[b]?.title || '未分区')}</small>}
                            <strong>{m.title}</strong>
                            {tall ? (
                                children.slice(0, 3).map((c, i) => <span key={i}>{c}</span>)
                            ) : purpose ? (
                                <span className="arch-purpose">{purpose}</span>
                            ) : (
                                <span>
                                    {children.length ? children.length + ' 个构件' : '待展开'}
                                    {m.l0 ? ' · ' + m.l0 + ' 个对象' : ''}
                                </span>
                            )}
                        </button>
                    );
                })}
                {lines.map(({ edge, label, lit }) => {
                    if (!label) return null;
                    const caption = edge.caption || relationFlows[edge.flow];
                    return (
                        <button
                            className="arch-edge" data-flow={edge.flow}
                            key={edge.key}
                            style={{ left: label.x, top: label.y }}
                            data-muted={!!selected.size && !lit}
                            data-lit={lit}
                            aria-pressed={pair === edge}
                            title={[connect(edge), caption, edge.authored?.rationale].filter(Boolean).join(' · ')}
                            aria-label={connect(edge) + ' · ' + edge.count + ' 条关系'}
                            onClick={() => choose(edge)}
                        >
                            {caption ? brief(caption) : edge.count + ' 条关系'}
                            {caption && edge.count > 1 && <sup>×{edge.count}</sup>}
                        </button>
                    );
                })}
            </div>
        </div>
        </>
    );
}

function Components({ index, unit, current, choose, navigate }) {
    return (
        <div className="arch-components">
            {unit.members
                .map((id) => index.groups.get(id))
                .filter(Boolean)
                .map((g) => (
                    <section className="wk-stack" key={g.id}>
                        <h3>{g.title}</h3>
                        {g.description && <p>{g.description}</p>}
                        {g.members
                            .map((sym) => index.functions.get(sym))
                            .filter(Boolean)
                            .map((f) => (
                                <button key={f.sym} aria-pressed={current === f.sym} onClick={() => choose(f.sym)}>
                                    {f.label}
                                    <small>{f.sym.split(':').at(-1)}</small>
                                </button>
                            ))}
                        <button onClick={() => navigate('group:' + g.id)}>进入子图 ↗</button>
                    </section>
                ))}
        </div>
    );
}

function AbstractObjects({ objects, memberships, relations, navigate, name }) {
    const [activeId, setActiveId] = useState(objects[0]?.id || '');
    useEffect(() => {
        if (!objects.some(item => item.id === activeId)) setActiveId(objects[0]?.id || '');
    }, [objects, activeId]);
    if (!objects.length) return null;
    const active = objects.find(item => item.id === activeId) || objects[0];
    const members = memberships.filter(item => item.object === active.id);
    const related = relations.filter(item => item.from === active.id || item.to === active.id);
    const names = new Map(objects.map(item => [item.id, item.title]));
    return (
        <details className="cf-abstract-objects">
            <summary>抽象对象与映射 · {objects.length}</summary>
            <div className="wk-row">
                {objects.map(item => (
                    <button key={item.id} aria-pressed={item.id === active.id} onClick={() => setActiveId(item.id)}>
                        {item.title}
                    </button>
                ))}
            </div>
            <div className="wk-row">
                <strong title={active.id}>{active.title}</strong>
                {active.status && <span className="wk-badge">{{proposed:'提议', partial:'部分核对', verified:'已核对'}[active.status]}</span>}
            </div>
            {active.description && <p>{active.description}</p>}
            <div className="wk-row">
                <small>映射节点 · {members.length}</small>
                {members.length ? members.map((item, index) => (
                    <button key={item.object + ':' + item.ref + ':' + index} title={item.ref} onClick={() => navigate(item.ref)}>
                        {name(item.ref)}{item.role ? ' · ' + item.role : ''} ↗
                    </button>
                )) : <small>尚未映射节点</small>}
            </div>
            {related.length > 0 && (
                <div className="wk-row">
                    <small>抽象关系</small>
                    {related.map((item, index) => {
                        const other = item.from === active.id ? item.to : item.from;
                        return <button key={item.from + ':' + item.to + ':' + index} onClick={() => setActiveId(other)}>
                            {names.get(item.from) || item.from} → {names.get(item.to) || item.to} · {item.label || item.kind}
                        </button>;
                    })}
                </div>
            )}
        </details>
    );
}

export default function Architecture({ data, views, scenes, selected, select, navigate, local, ask, cardFocus, cards, abstractObjects = [], abstractMemberships = [], abstractRelations = [] }) {
    const index = useMemo(() => architectureIndex(data), [data]);
    // The top overview is always the canonical architecture. A task-specific
    // framework projection may exist beside it, but it must never replace the
    // project's structural map just because it was authored first.
    const view = views?.find((v) => v.kind === 'framework' && v.level === 2 && v.role === 'architecture')
        || views?.find((v) => v.kind === 'framework' && v.level === 2 && v.role !== 'perspective' && v.layout?.grid);
    const panel = useRef(null);
    const position = useRef(null);
    const [opened, setOpened] = useState('');
    const [current, chooseFn] = useState('');
    const [pairKey, setPair] = useState('');
    const [cursor, setCursor] = useState(null);
    const scene = scenes.find((s) => s.id === cursor?.id);
    const step = scene?.steps[cursor.at];
    const unit = index.groups.get(opened);
    const fn = unit && index.owners.get(current) === opened && index.functions.get(current);
    const pair = index.pairs.get(pairKey);
    const active = index.owners.get(selected) || '';
    const group = index.groups.get(active);
    const highlight = step && stepFocus(index, step);
    const name = (ref) => index.groups.get(ref)?.title || index.functions.get(ref)?.label || ref;
    const target = step?.syms.at(-1);
    const related = [...index.pairs.values()].filter((e) => e.from === active || e.to === active);
    const anchor = fn?.sym || (unit && opened) || pair?.from || target || active;
    useEffect(() => {
        cardFocus.current = {
            anchor,
            edge: !unit && pair && { to: pair.to, label: pair.authored?.label || pair.count + ' 条跨模块关系' },
            pause: cursor?.playing ? () => setCursor((old) => old && { ...old, playing: false }) : undefined,
            context: step && !unit ? [scene.title, step.title, step.note].filter(Boolean).join(' · ') : '',
        };
    }, [anchor, pair, step, scene, unit, cardFocus, cursor?.playing]);
    useEffect(() => {
        if (!step || !cursor.playing || unit) return;
        const timer = setTimeout(
            () => {
                const next = cursor.at + 1;
                setCursor(next < scene.steps.length ? { ...cursor, at: next } : { ...cursor, playing: false });
            },
            step.intervalMs || scene.intervalMs || 3000,
        );
        return () => clearTimeout(timer);
    }, [step, scene, cursor, unit]);
    function pick(id) {
        setCursor(null);
        setPair('');
        select(id);
    }
    function open(sym) {
        const owner = index.owners.get(sym);
        if (!owner) return;
        const scroll = panel.current?.querySelector('.arch-scroll');
        if (scroll) position.current = { left: scroll.scrollLeft, top: scroll.scrollTop };
        if (cursor) setCursor({ ...cursor, playing: false });
        setOpened(owner);
        chooseFn(index.functions.has(sym) ? sym : '');
    }
    function jump(at) {
        setCursor({ ...cursor, at, playing: false });
    }
    // Match the canvas shortcut, including its protection against trackpad inertia.
    const wheelUntil = useRef(0);
    useEffect(() => {
        const el = panel.current;
        function wheel(event) {
            if (!event.ctrlKey || !event.deltaY) return;
            const now = performance.now();
            const cooling = now < wheelUntil.current;
            const id = step ? target : active;
            const enter = !unit && event.deltaY > 0 && index.owners.has(id);
            const back = unit && event.deltaY < 0;
            if (!enter && !back && !cooling) return;
            event.preventDefault();
            wheelUntil.current = now + 250;
            if (cooling) return;
            if (back) setOpened('');
            else open(id);
        }
        el.addEventListener('wheel', wheel, { passive: false });
        return () => el.removeEventListener('wheel', wheel);
    });
    if (unit)
        return (
            <div ref={panel} className="wk-stack">
                <div className="wk-row">
                    <button onClick={() => setOpened('')}>← 返回全景</button>
                    <h2>{unit.title}</h2>
                    <button onClick={() => navigate(opened)}>在画布展开 ↗</button>
                </div>
                {unit.description && <p>{unit.description}</p>}
                <Components {...{ index, unit, current, navigate }} choose={chooseFn} />
                {fn && (
                    <div className="cf-tier-info">
                        <b>{fn.label}</b>
                        {fn.note && <p>{fn.note}</p>}
                        <div className="wk-row">
                            {fn.file && fn.line > 0 ? (
                                <button onClick={() => send({ type: 'openLocation', sym: fn.sym })}>
                                    跳转源码 · {fn.file}:{fn.line}
                                </button>
                            ) : (
                                <small>尚无源码定位</small>
                            )}
                            <button onClick={() => navigate(fn.sym)}>读代码</button>
                        </div>
                    </div>
                )}
            </div>
        );
    return (
        <div ref={panel} className="wk-stack arch-overview">
            <div className="wk-row">
                <h2>{view?.title || '架构全景'}</h2>
                {cards}
                {scenes.some((s) => s.steps.length > 0) && (
                    <select
                        className="wk-end"
                        aria-label="全景场景"
                        value={step ? scene.id : ''}
                        onChange={(e) => {
                            setPair('');
                            setCursor(e.target.value ? { id: e.target.value, at: 0, playing: false } : null);
                        }}
                    >
                        <option value="">场景演示</option>
                        {scenes
                            .filter((s) => s.steps.length)
                            .map((s) => (
                                <option key={s.id} value={s.id}>
                                    {s.title}
                                </option>
                            ))}
                    </select>
                )}
            </div>
            <p>{view?.note || data.framework.summary}</p>
            <AbstractObjects name={name} objects={abstractObjects} memberships={abstractMemberships} relations={abstractRelations} navigate={navigate} />
            <Diagram
                {...{ index, active, pair, highlight, pick, open, position }}
                bands={data.framework.bands}
                grid={view?.layout?.grid}
                choose={(e) => {
                    pick(e.from);
                    setPair(e.key);
                }}
            />
            <div className="cf-tier-info" aria-live="polite">
                {step ? (
                    <>
                        <div className="wk-row">
                            <button disabled={cursor.at === 0} onClick={() => jump(cursor.at - 1)}>
                                上一步
                            </button>
                            <button
                                onClick={() =>
                                    setCursor({
                                        ...cursor,
                                        playing: !cursor.playing,
                                        at: !cursor.playing && cursor.at === scene.steps.length - 1 ? 0 : cursor.at,
                                    })
                                }
                            >
                                {cursor.playing ? '暂停' : '播放'}
                            </button>
                            <button disabled={cursor.at + 1 === scene.steps.length} onClick={() => jump(cursor.at + 1)}>
                                下一步
                            </button>
                            <select aria-label="全景步骤" value={cursor.at} onChange={(e) => jump(Number(e.target.value))}>
                                {scene.steps.map((item, i) => (
                                    <option key={i} value={i}>
                                        {i + 1} / {scene.steps.length} · {item.title}
                                    </option>
                                ))}
                            </select>
                            {target && index.owners.has(target) && (
                                <button onClick={() => open(target)}>{index.functions.has(target) ? '定位函数' : '展开模块'}</button>
                            )}
                            <button className="wk-end" onClick={() => setCursor(null)}>
                                退出演示
                            </button>
                        </div>
                        <p>{[step.frameTitle, step.note || step.internal?.label].filter(Boolean).join(' · ')}</p>
                        {!!highlight.unmapped && <small>{highlight.unmapped} 个对象尚未映射到模块</small>}
                    </>
                ) : pair ? (
                    <>
                        <div className="wk-row">
                            <b>
                                {name(pair.from)} → {name(pair.to)}
                            </b>
                            <small>{pair.count} 条跨模块关系</small>
                            <button onClick={() => pick(pair.to)}>查看目标模块</button>
                            <button onClick={() => setPair('')}>返回起点</button>
                        </div>
                        {pair.links.map((e, i) => (
                            <div key={i} className="wk-row">
                                <button onClick={() => open(e.from)}>{name(e.from)}</button> →{' '}
                                <button onClick={() => open(e.to)}>{name(e.to)}</button>
                                <span>{e.flow && relationFlows[e.flow] + ' · '}{e.label}</span>
                                <small>{e.rationale}</small>
                            </div>
                        ))}
                    </>
                ) : group ? (
                    <>
                        <div className="wk-row">
                            <b>{group.title}</b>
                            <button onClick={() => open(active)}>展开构件</button>
                            <button onClick={() => navigate(active)}>进入子图</button>
                            <button onClick={() => local(active)}>只看相邻</button>
                            <button onClick={() => ask(active, 'component')}>只补当前模块</button>
                        </div>
                        <p>
                            {group.description} {group.interfaces && ' · 接口 ' + group.interfaces}
                        </p>
                        <div className="wk-row">
                            {related.map((e) => (
                                <button
                                    key={e.key}
                                    title={e.authored?.rationale}
                                    onClick={() => pick(e.from === active ? e.to : e.from)}
                                >
                                    {name(e.from)} → {name(e.to)}
                                    {e.authored?.label && ' · ' + e.authored.label} · {e.count} 条跨模块关系
                                </button>
                            ))}
                        </div>
                    </>
                ) : (
                    <small>
                        点模块查看依赖，双击展开构件。点连线查看关联对象。选中后按 Ctrl 滚动切层。
                        {index.pairs.size > 14 && '当前仅显示所选模块的直接关系。'}
                    </small>
                )}
            </div>
        </div>
    );
}
