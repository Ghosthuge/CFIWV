import React from 'react';
import { COLORS } from './viewLayout.js';

export function moduleEdges(facts) {
    return facts.crossPairs.map(p => ({
        from: 'group:' + p.from,
        to: 'group:' + p.to,
        label: p.count + ' 条跨模块关系',
    }));
}

// Group ownership is computed by the host. An authored diagram can narrow the
// visible module set, but its edges must never leak in from the full project.
export default function Framework({ data, spec, focus, select, open }) {
    const groups = new Map((data?.groups || []).map((g) => ['group:' + g.id, g]));
    const {nodes, lanes, edges} = spec;
    const names = new Map(nodes.map((n) => [n.sym, n.label]));
    const active = focus?.find((id) => names.has(id));
    const detail = groups.get(active);
    const related = edges.filter(e => e.from === active || e.to === active);
    const near = new Set(related.flatMap((e) => [e.from, e.to]));
    return (
        <div className="cf-framework" aria-label="模块分区与依赖">
            {lanes.map((lane, i) => (
                <section className="cf-tier" key={lane.id} style={{ '--tone': COLORS[i % COLORS.length] }}>
                    <h3>
                        <small>{String(i + 1).padStart(2, '0')}</small>
                        {lane.title === '(none)' ? '未分区' : lane.title}
                    </h3>
                    <div className="cf-modules">
                        {nodes
                            .filter((n) => n.lane === lane.id)
                            .map((n) => {
                                const group = groups.get(n.sym);
                                const children = (group?.members || []).map((id) => groups.get(id)?.title).filter(Boolean);
                                const lit = n.sym === active || focus?.includes(n.sym);
                                return (
                                    <button
                                        key={n.sym}
                                        aria-pressed={!!lit}
                                        data-near={near.has(n.sym)}
                                        onClick={() => select(n.sym)}
                                        onDoubleClick={() => open(n.sym)}
                                        title={[n.label, group?.description, ...children].filter(Boolean).join('\n')}
                                    >
                                        <strong>{n.label}</strong>
                                        {group?.description && <span>{group.description}</span>}
                                        {!!children.length && (
                                            <small>
                                                {children.slice(0, 3).join(' · ')}
                                                {children.length > 3 && ' ＋' + (children.length - 3)}
                                            </small>
                                        )}
                                    </button>
                                );
                            })}
                    </div>
                </section>
            ))}
            {active && (
                <section className="cf-tier-info">
                    <div className="wk-row">
                        <b>{names.get(active)}</b>
                        {detail && <button onClick={() => open(active)}>展开子图</button>}
                    </div>
                    <div className="wk-row">
                        {related.map((e, i) => {
                            const id = e.from === active ? e.to : e.from;
                            return (
                                <button key={i} title={e.label} onClick={() => select(id)}>
                                    {names.get(e.from)} → {names.get(e.to)}
                                    {e.label && ' · ' + e.label}
                                </button>
                            );
                        })}
                        {!related.length && <small>当前图未记录与它相关的跨模块关系</small>}
                    </div>
                </section>
            )}
        </div>
    );
}
