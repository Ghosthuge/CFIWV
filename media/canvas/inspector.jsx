// media/canvas/inspector.jsx
// Persistent 320px right-hand property / annotation column.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { send } from './bridge.js';
import { pairKey, relationIndex } from './architecture.js';
import { edgeCount } from './cluster.js';
import { accentOf, groupIdOf, normalizeColor } from './model.js';

const PALETTE = ['#4aa3ff', '#3ecf8e', '#b68cff', '#ffb454', '#ff6b6b', '#8b95a7'];

/** L1 构件 = one box on the I layer; 构件 → 模块 build the upper layers (L2 is the top). */
const LEVEL_NAME = { 1: '构件（block）', 2: '模块（module）' };
const LEVEL_WORD = { 1: '构件', 2: '模块' };

/** Authored `status:` (design | impl | verified) -> what the panel prints. Absent = no row. */
const STATUS_TEXT = { design: '设计', impl: '实现', verified: '已核对' };

function statusTextOf(value) {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STATUS_TEXT, value) ? STATUS_TEXT[value] : '';
}

function levelNameOf(level) {
    return LEVEL_NAME[level] || 'L' + level;
}

function levelWordOf(level) {
    return LEVEL_WORD[level] || 'L' + level;
}

function useDraft(value, commit) {
    const [draft, setDraft] = useState(value == null ? '' : String(value));
    const sourceRef = useRef(value);
    useEffect(() => {
        sourceRef.current = value;
        setDraft(value == null ? '' : String(value));
    }, [value]);
    const commitDraft = useCallback(() => {
        const text = draft.trim();
        const next = text === '' ? null : text;
        const current = sourceRef.current == null ? null : String(sourceRef.current);
        if (next === current) {
            return;
        }
        commit(next);
    }, [draft, commit]);
    return { draft, setDraft, commitDraft };
}

function Field({ label, htmlFor, children }) {
    return (
        <label className="cf-field" htmlFor={htmlFor}>
            <span className="cf-field-label">{label}</span>
            {children}
        </label>
    );
}

function Block({ label, children }) {
    return (
        <div className="cf-field cf-field-block">
            <span className="cf-field-label">{label}</span>
            {children}
        </div>
    );
}

function ReadRow({ label, value, mono, wrap }) {
    return (
        <div className="cf-row">
            <span className="cf-row-label">{label}</span>
            <span className={'cf-row-value' + (mono ? ' cf-mono' : '') + (wrap ? ' cf-wrap' : '')} title={value}>
                {value == null || value === '' ? '—' : value}
            </span>
        </div>
    );
}

function ColorRow({ color, id, onChange }) {
    const value = accentOf(color);
    return (
        <div className="cf-color-row">
            <input
                id={id}
                type="color"
                className="cf-color-input"
                value={value}
                aria-label="颜色"
                onChange={(event) => onChange(event.target.value)}
            />
            <span className="cf-color-hex">{color ? normalizeColor(color) || color : '默认'}</span>
            <button type="button" className="cf-btn cf-btn-small" onClick={() => onChange(null)} title="恢复默认颜色">
                清除
            </button>
        </div>
    );
}

function Swatches({ onPick }) {
    return (
        <div className="cf-swatches">
            {PALETTE.map((color) => (
                <button
                    key={color}
                    type="button"
                    className="cf-swatch"
                    style={{ backgroundColor: color }}
                    title={color}
                    aria-label={'使用颜色 ' + color}
                    onClick={() => onPick(color)}
                />
            ))}
        </div>
    );
}

/** Innermost-first chain 构件「X」 ▸ 模块「Y」 ▸ 整体「Z」; each pill enters that group. */
function AncestorChain({ ancestors, onEnter }) {
    const list = Array.isArray(ancestors) ? ancestors.filter(Boolean) : [];
    if (list.length === 0) {
        return (
            <span className="cf-muted" data-empty="ancestors">
                未归入构件
            </span>
        );
    }
    return (
        <div className="cf-ancestors">
            {list.map((item, index) => (
                <React.Fragment key={item.id || String(item.level) + ':' + index}>
                    {index > 0 ? (
                        <span className="cf-ancestor-sep" aria-hidden="true">
                            ▸
                        </span>
                    ) : null}
                    <button
                        type="button"
                        className="cf-pill"
                        title={'进入' + levelWordOf(item.level) + '「' + (item.title || item.id) + '」'}
                        onClick={() => onEnter(item.id)}
                    >
                        {levelWordOf(item.level)}「{item.title || item.id}」
                    </button>
                </React.Fragment>
            ))}
        </div>
    );
}

/** Move one function into (or out of) a level-1 构件. */
function MoveToGroup({ node, model }) {
    const groups = (model && Array.isArray(model.allGroups) ? model.allGroups : []).filter(
        (group) => group && group.level === 1,
    );
    const inner = (Array.isArray(node.ancestors) ? node.ancestors : []).find((item) => item && item.level === 1);
    const [value, setValue] = useState(inner ? inner.id : '');
    const apply = useCallback(() => {
        send({ type: 'moveNode', sym: node.sym, groupId: value || null });
    }, [node.sym, value]);
    return (
        <Field label="归入构件" htmlFor="inspector-group">
            <div className="cf-inline">
                <select
                    id="inspector-group"
                    className="cf-select"
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                >
                    <option value="">（未归入）</option>
                    {groups.map((group) => (
                        <option key={group.id} value={group.id}>
                            {group.title || group.id}
                        </option>
                    ))}
                </select>
                <button type="button" className="cf-btn cf-btn-small" id="inspector-group-apply" onClick={apply}>
                    应用
                </button>
            </div>
        </Field>
    );
}

function ManualEdit({ title, onCard, children }) {
    return <details className="cf-manual">
        <summary>{title}</summary>
        {onCard && <button type="button" className="cf-btn cf-btn-mini" data-action="selection-card"
            onClick={() => onCard(true)}>手写知识卡</button>}
        {children}
    </details>;
}

function FunctionForm({ node, model, onCard, onEnter }) {
    const sym = node.sym;
    const commitLabel = useCallback(
        (value) => send({ type: 'updateAnnotation', sym, patch: { label: value } }),
        [sym],
    );
    const commitNote = useCallback(
        (value) => send({ type: 'updateAnnotation', sym, patch: { note: value } }),
        [sym],
    );
    const commitColor = useCallback(
        (value) => send({ type: 'updateAnnotation', sym, patch: { color: value } }),
        [sym],
    );
    const label = useDraft(node.label, commitLabel);
    const note = useDraft(node.note, commitNote);

    return (
        <div className="cf-form" data-form="function">
            <strong>{node.label}</strong>
            {node.note && <p className="cf-description">{node.note}</p>}
            <button type="button" className="cf-btn cf-btn-primary" onClick={() => send({type:'openLocation',sym})}>
                跳转代码　{node.file}{node.line && ':' + node.line} →
            </button>
            <Block label="所属上层"><AncestorChain onEnter={onEnter} ancestors={node.ancestors} /></Block>
            <ManualEdit title="编辑属性与分组" onCard={onCard}>
            <Field label="显示名" htmlFor="inspector-label">
                <input
                    id="inspector-label"
                    className="cf-input"
                    value={label.draft}
                    placeholder={node.baseLabel || '函数名'}
                    onChange={(event) => label.setDraft(event.target.value)}
                    onBlur={label.commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                            event.currentTarget.blur();
                        }
                    }}
                />
            </Field>
            <Field label="备注" htmlFor="inspector-note">
                <textarea
                    id="inspector-note"
                    className="cf-textarea"
                    rows={3}
                    value={note.draft}
                    placeholder="这条连接是做什么的？为什么存在？"
                    onChange={(event) => note.setDraft(event.target.value)}
                    onBlur={note.commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault();
                            event.currentTarget.blur();
                        }
                    }}
                />
            </Field>
            <Field label="颜色" htmlFor="inspector-color">
                <ColorRow id="inspector-color" color={node.color} onChange={commitColor} />
                <Swatches onPick={commitColor} />
            </Field>

            <MoveToGroup node={node} model={model} />

            <div className="cf-readonly">
                <ReadRow label="类" value={node.className || '(自由函数)'} />
                <ReadRow label="文件" value={node.file} mono />
                <ReadRow label="行" value={node.line != null ? String(node.line) : null} />
                <ReadRow label="入边" value={String(node.inEdges != null ? node.inEdges : 0)} />
                <ReadRow label="出边" value={String(node.outEdges != null ? node.outEdges : 0)} />
                <ReadRow label="来源" value={node.sym} mono wrap />
            </div>

            <div className="cf-buttons">
                <button
                    type="button"
                    className="cf-btn cf-btn-danger"
                    onClick={() => send({ type: 'deleteSelection', nodes: [sym], edges: [] })}
                >
                    移出画布
                </button>
            </div>
            </ManualEdit>
        </div>
    );
}

/** Scrollable member table with a small search box (the panel is only 320px wide). */
function MembersTable({ members, total }) {
    const [query, setQuery] = useState('');
    const needle = query.trim().toLowerCase();
    const rows = needle
        ? members.filter((member) => {
            const label = (member.label || member.sym || '').toLowerCase();
            return label.includes(needle) || String(member.sym).toLowerCase().includes(needle);
        })
        : members;
    const kindText = (member) => (member.kind === 'method' ? '方法' : member.kind === 'function' ? '函数' : '符号');
    const totalCount = total != null ? total : members.length;
    return (
        <div className="cf-members">
            {members.length > 8 && <div className="cf-member-search">
                <input
                    type="search"
                    value={query}
                    placeholder="搜索成员…"
                    aria-label="搜索成员"
                    onChange={(event) => setQuery(event.target.value)}
                />
            </div>}
            <div className="cf-member-head" aria-hidden="true">
                <span>名称</span>
                <span>类型</span>
                <span>连接</span>
            </div>
            <div className="cf-member-body">
                {rows.length === 0 ? (
                    <div className="cf-hint">没有匹配的成员</div>
                ) : (
                    rows.map((member) => (
                        <button
                            key={member.sym}
                            type="button"
                            className="cf-member"
                            title={member.sym}
                            onClick={() => send({ type: 'openLocation', sym: member.sym })}
                        >
                            <span className="cf-member-name">{member.label || member.sym}</span>
                            <span className="cf-member-kind">{kindText(member)}</span>
                            <span className="cf-member-count">{member.count != null ? member.count : ''}</span>
                        </button>
                    ))
                )}
            </div>
            <div className="cf-member-foot">
                {needle ? `匹配 ${rows.length}` : `共 ${totalCount}`}
                {totalCount > members.length ? ` · 显示前 ${members.length}` : ''}
            </div>
        </div>
    );
}

function GroupForm({ node, onCard, onEnter }) {
    const id = groupIdOf(node.sym) || node.sym;
    const commitTitle = useCallback(
        (value) => send({ type: 'updateGroup', id, patch: { title: value } }),
        [id],
    );
    const commitColor = useCallback(
        (value) => send({ type: 'updateGroup', id, patch: { color: value } }),
        [id],
    );
    const commitDescription = useCallback(
        (value) => send({ type: 'updateGroup', id, patch: { description: value } }),
        [id],
    );
    const commitInterfaces = useCallback(
        (value) => send({ type: 'updateGroup', id, patch: { interfaces: value } }),
        [id],
    );
    const commitNonGoals = useCallback(
        (value) => send({ type: 'updateGroup', id, patch: { nonGoals: value } }),
        [id],
    );
    const commitContract = useCallback(
        (value) => send({ type: 'updateGroup', id, patch: { contract: value } }),
        [id],
    );
    const title = useDraft(node.label, commitTitle);
    const description = useDraft(node.description, commitDescription);
    const interfaces = useDraft(node.interfaces, commitInterfaces);
    const nonGoals = useDraft(node.nonGoals, commitNonGoals);
    const contract = useDraft(node.contract, commitContract);
    const members = Array.isArray(node.memberSyms) ? node.memberSyms : [];
    const statusText = statusTextOf(node.status);

    return (
        <div className="cf-form" data-form="group">
            <strong>{node.label}</strong>
            {node.description && <p className="cf-description">{node.description}</p>}
            {node.contract && <ReadRow label="契约" value={node.contract} wrap />}
            {node.interfaces && <ReadRow label="接口" value={node.interfaces} wrap />}
            {node.nonGoals && <ReadRow label="边界" value={node.nonGoals} wrap />}
            <button type="button" className="cf-btn cf-btn-primary" onClick={() => onEnter(id)}>进入子图 →</button>
            {!!node.ancestors?.length && <Block label="所属上层"><AncestorChain onEnter={onEnter} ancestors={node.ancestors} /></Block>}
            {members.length > 0 && <Block label="成员"><MembersTable members={members} total={node.memberTotal} /></Block>}
            <ManualEdit title="编辑分组与契约" onCard={onCard}>
            <Field label="标题" htmlFor="inspector-title">
                <input
                    id="inspector-title"
                    className="cf-input"
                    value={title.draft}
                    placeholder="组名"
                    onChange={(event) => title.setDraft(event.target.value)}
                    onBlur={title.commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                            event.currentTarget.blur();
                        }
                    }}
                />
            </Field>
            <Field label="描述 / 作用" htmlFor="inspector-description">
                <textarea
                    id="inspector-description"
                    className="cf-textarea"
                    rows={3}
                    value={description.draft}
                    placeholder="这个构件负责什么？为什么把它们放在一起？"
                    onChange={(event) => description.setDraft(event.target.value)}
                    onBlur={description.commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault();
                            event.currentTarget.blur();
                        }
                    }}
                />
            </Field>
            {node.level === 2 ? (
                <>
                    <Field label="对外接口（interfaces，一行一个）" htmlFor="inspector-interfaces">
                        <textarea
                            id="inspector-interfaces"
                            className="cf-textarea"
                            rows={3}
                            value={interfaces.draft}
                            placeholder="其他模块可以依赖的入口，一行一个；没有就留空"
                            onChange={(event) => interfaces.setDraft(event.target.value)}
                            onBlur={interfaces.commitDraft}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                }
                            }}
                        />
                    </Field>
                    <Field label="不做的事（nonGoals，一行一个）" htmlFor="inspector-nongoals">
                        <textarea
                            id="inspector-nongoals"
                            className="cf-textarea"
                            rows={3}
                            value={nonGoals.draft}
                            placeholder="明确不在这块做的事，一行一个；没有就留空"
                            onChange={(event) => nonGoals.setDraft(event.target.value)}
                            onBlur={nonGoals.commitDraft}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                }
                            }}
                        />
                    </Field>
                </>
            ) : null}
            {node.level === 1 ? (
                <Field label="契约（contract）" htmlFor="inspector-contract">
                    <input
                        id="inspector-contract"
                        className="cf-input"
                        value={contract.draft}
                        placeholder="对外承诺什么：输入 → 输出；失败时怎样"
                        onChange={(event) => contract.setDraft(event.target.value)}
                        onBlur={contract.commitDraft}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                                event.currentTarget.blur();
                            }
                        }}
                    />
                </Field>
            ) : null}
            <Field label="颜色" htmlFor="inspector-color">
                <ColorRow id="inspector-color" color={node.color} onChange={commitColor} />
                <Swatches onPick={commitColor} />
            </Field>

            <div className="cf-readonly">
                {statusText ? <ReadRow label="落地状态" value={statusText} /> : null}
                <ReadRow label="层级" value={levelNameOf(node.level != null ? node.level : 0)} />
                <ReadRow label="成员数" value={String(node.memberCount != null ? node.memberCount : 0)} />
                <ReadRow label="ID" value={'group:' + id} mono wrap />
            </div>
            <p className="cf-hint">
                {node.level === 1
                    ? '构件是 I 层里的一个方块。把几个构件一起选中，就能合成模块。'
                    : node.level === 2
                      ? '模块是 W 层里的一个方块，也是最高一层，不能再往上合成。'
                      : '整体是最上面一层。'}
            </p>

            <div className="cf-buttons">
                <button
                    type="button"
                    className="cf-btn cf-btn-danger"
                    onClick={() => send({ type: 'deleteSelection', nodes: [node.sym], edges: [] })}
                >
                    删除组
                </button>
            </div>
            </ManualEdit>
        </div>
    );
}

function edgeKindOf(edge) {
    if (!edge) {
        return 'manual';
    }
    return edge.kind === 'confirmed' || edge.kind === 'aggregate' ? edge.kind : 'manual';
}

function nodeLabelOf(node, fallback) {
    if (!node) {
        return fallback;
    }
    return node.label || node.baseLabel || node.sym || fallback;
}

/** Single edge: endpoints, label, colour, kind, delete. */
function EdgeForm({ model, edge, onCard }) {
    const nodes = (model && Array.isArray(model.nodes) && model.nodes) || [];
    const fromNode = nodes.find((node) => node.sym === edge.from) || null;
    const toNode = nodes.find((node) => node.sym === edge.to) || null;
    const kind = edgeKindOf(edge);
    const commitLabel = useCallback(
        (value) => send({ type: 'updateEdge', from: edge.from, to: edge.to, patch: { label: value } }),
        [edge.from, edge.to],
    );
    const commitColor = useCallback(
        (value) => send({ type: 'updateEdge', from: edge.from, to: edge.to, patch: { color: value } }),
        [edge.from, edge.to],
    );
    const commitKind = useCallback(
        (value) => send({ type: 'updateEdge', from: edge.from, to: edge.to, patch: { kind: value } }),
        [edge.from, edge.to],
    );
    const commitRationale = useCallback(
        (value) => send({ type: 'updateEdge', from: edge.from, to: edge.to, patch: { rationale: value } }),
        [edge.from, edge.to],
    );
    const label = useDraft(edge.label, commitLabel);
    const rationale = useDraft(edge.rationale, commitRationale);
    const evidence = useDraft(edge.evidence, value => send({
        type: 'updateEdge', from: edge.from, to: edge.to,
        patch: { evidence: value, ...(value ? {} : { kind: 'manual' }) },
    }));
    const visit = sym => send(sym.startsWith('group:')
        ? { type:'enterGroup', id:sym.slice(6) }
        : { type:'openLocation', sym });

    return (
        <div className="cf-form" data-form="edge">
            <div className="cf-edge-ends">
                <button
                    type="button"
                    className="cf-edge-end"
                    data-end="from"
                    title={edge.from}
                    onClick={() => visit(edge.from)}
                >
                    <span className="cf-row-label">从</span>
                    <span className="cf-edge-end-name">{nodeLabelOf(fromNode, edge.from)}</span>
                </button>
                <span className="cf-edge-arrow" aria-hidden="true">
                    →
                </span>
                <button
                    type="button"
                    className="cf-edge-end"
                    data-end="to"
                    title={edge.to}
                    onClick={() => visit(edge.to)}
                >
                    <span className="cf-row-label">到</span>
                    <span className="cf-edge-end-name">{nodeLabelOf(toNode, edge.to)}</span>
                </button>
            </div>

            {edge.label && <strong>{edge.label}</strong>}
            {edge.rationale && <p className="cf-description">{edge.rationale}</p>}
            {edge.evidence && <ReadRow label="证据" value={edge.evidence} wrap />}
            <ManualEdit title="编辑连线与证据" onCard={onCard}>
            <Field label="标签" htmlFor="edge-label">
                <input
                    id="edge-label"
                    className="cf-input"
                    value={label.draft}
                    placeholder={kind === 'aggregate' ? '汇总说明（可留空）' : '这条边代表什么？'}
                    onChange={(event) => label.setDraft(event.target.value)}
                    onBlur={label.commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                            event.currentTarget.blur();
                        }
                    }}
                />
            </Field>
            <Field label="理由（rationale）" htmlFor="edge-rationale">
                <textarea
                    id="edge-rationale"
                    className="cf-textarea"
                    rows={2}
                    value={rationale.draft}
                    placeholder="为什么需要这条关系？为什么走这个方向？（可选）"
                    onChange={(event) => rationale.setDraft(event.target.value)}
                    onBlur={rationale.commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                            event.preventDefault();
                            event.currentTarget.blur();
                        }
                    }}
                />
            </Field>
            <Field label="颜色" htmlFor="edge-color">
                <ColorRow id="edge-color" color={edge.color} onChange={commitColor} />
                <Swatches onPick={commitColor} />
            </Field>
            {edge.declared && <ReadRow label="来源" value={'设计声明 · 底层关联 ' + (edge.supportingCount || 0) + ' 条'} />}
            <Field label="源码证据" htmlFor="edge-evidence">
                <input className="cf-input" id="edge-evidence" value={evidence.draft} placeholder="src/example.ts:42"
                    onChange={event=>evidence.setDraft(event.target.value)} onBlur={evidence.commitDraft}/>
            </Field>
            <Field label="类型" htmlFor="edge-kind">
                <select
                    id="edge-kind"
                    className="cf-select"
                    value={kind}
                    onChange={(event) => commitKind(event.target.value)}
                >
                    <option value="manual">manual · 手动</option>
                    <option disabled={!/^.+:[1-9]\d*$/.test(evidence.draft)} value="confirmed">人工确认（需源码证据）</option>
                    {kind === 'aggregate' ? <option value="aggregate">aggregate · 汇总</option> : null}
                </select>
            </Field>

            <div className="cf-readonly">
                <ReadRow label="边 ID" value={edge.id} mono wrap />
            </div>

            <div className="cf-buttons">
                <button
                    type="button"
                    className="cf-btn cf-btn-danger"
                    data-action="delete-edge"
                    onClick={() => send({ type: 'deleteSelection', nodes: [], edges: [edge.id] })}
                >
                    删除这条边
                </button>
            </div>
            </ManualEdit>
        </div>
    );
}

/** Two or more selected edges: batch delete. */
function MultiEdgePanel({ model, selection }) {
    const edges = ((model && Array.isArray(model.edges) && model.edges) || []).filter(
        (edge) => selection.edgeIds.indexOf(edge.id) >= 0,
    );
    const nodes = (model && Array.isArray(model.nodes) && model.nodes) || [];
    const labelOf = (sym) => nodeLabelOf(nodes.find((node) => node.sym === sym) || null, sym);
    return (
        <div className="cf-form" data-form="edges">
            <p className="cf-hint">已选 {edges.length} 条边</p>
            <ul className="cf-edge-list">
                {edges.map((edge) => (
                    <li key={edge.id} className="cf-edge-item">
                        <span className="cf-mono">{labelOf(edge.from)}</span>
                        <span className="cf-edge-arrow" aria-hidden="true">
                            →
                        </span>
                        <span className="cf-mono">{labelOf(edge.to)}</span>
                    </li>
                ))}
            </ul>
            <div className="cf-buttons">
                <button
                    type="button"
                    className="cf-btn cf-btn-danger"
                    data-action="delete-edges"
                    onClick={() => send({ type: 'deleteSelection', nodes: [], edges: edges.map((edge) => edge.id) })}
                >
                    删除选中 {edges.length} 条边
                </button>
            </div>
        </div>
    );
}

/** Multi-selection is always "these nodes become one group on the next layer". */
function GroupComposer({ model, selection }) {
    const nodes = ((model && model.nodes) || []).filter((node) => selection.nodeIds.indexOf(node.sym) >= 0);
    const members = nodes.map((node) => node.sym);
    const edgeIds = ((model && model.edges) || [])
        .filter((edge) => selection.edgeIds.indexOf(edge.id) >= 0)
        .map((edge) => edge.id);
    const total = members.length + edgeIds.length;
    const level = (model && model.level) || 0;
    // L2 modules are typically the framework layer; at L2 there is usually nothing above
    // to compose into: offering the button anyway only produced a host warning every time.
    const canCompose = level < 2;
    const next = Math.min(2, level + 1);
    const [title, setTitle] = useState('');
    const [color, setColor] = useState(null);
    const mixed = new Set(nodes.map((node) => node.kind)).size > 1;

    const suggestion = (() => {
        const classes = nodes.map((node) => node.className).filter(Boolean);
        if (classes.length === nodes.length && new Set(classes).size === 1) {
            return classes[0];
        }
        const files = nodes.map((node) => node.file).filter(Boolean);
        if (files.length === nodes.length && new Set(files).size === 1) {
            return files[0].split('/').slice(-2).join('/');
        }
        return '';
    })();

    return (
        <div className="cf-form" data-form="grouping">
            <p className="cf-hint">
                已选 {nodes.length} 个{level === 0 && !mixed ? '函数' : '节点'}
                {canCompose ? (
                    <>
                        ，它们会合成一个 <b>{levelNameOf(next)}</b>
                        {next === 1 ? '；构件是 I 层里最小的方块。' : '。'}
                    </>
                ) : (
                    '：模块（L2）已经是最高一层，不能再往上合成。'
                )}
            </p>
            {canCompose ? (
                <>
                    <Field label="组名（可改）" htmlFor="composer-title">
                        <input
                            id="composer-title"
                            className="cf-input"
                            value={title}
                            placeholder={suggestion || '留空则自动建议'}
                            onChange={(event) => setTitle(event.target.value)}
                        />
                    </Field>
                    <Field label="颜色" htmlFor="composer-color">
                        <ColorRow id="composer-color" color={color} onChange={setColor} />
                        <Swatches onPick={setColor} />
                    </Field>
                </>
            ) : null}
            <div className="cf-buttons">
                {canCompose ? (
                    <button
                        type="button"
                        className="cf-btn cf-btn-primary"
                        onClick={() =>
                            send({
                                type: 'createGroup',
                                members,
                                title: title.trim() || null,
                                color: color || null,
                            })
                        }
                    >
                        合成 {levelNameOf(next)}
                    </button>
                ) : null}
                <button
                    type="button"
                    className="cf-btn cf-btn-danger"
                    data-action="delete-selection"
                    onClick={() => send({ type: 'deleteSelection', nodes: members, edges: edgeIds })}
                >
                    删除选中（{total}）
                </button>
            </div>
            {canCompose ? (
                <>
                    <p className="cf-hint cf-hint-small">≥3 项会先确认</p>
                    {next < 2 ? (
                        <p className="cf-hint">
                            合成后再选中同层的其它{levelNameOf(next)}一起合成，就进入 {levelNameOf(next + 1)}（对应更上一层的图）。
                        </p>
                    ) : null}
                </>
            ) : null}
        </div>
    );
}

function Overview({ model, selection }) {
    const stats = (model && model.stats) || { nodes: 0, edges: 0, groups: 0, ungrouped: 0 };
    const selectedNodes = selection.nodeIds.length;
    const selectedEdges = selection.edgeIds.length;
    const canCompose = ((model && model.level) || 0) < 2;
    return (
        <div className="cf-overview">
            <div className="cf-stats">
                <div className="cf-stat">
                    <span>节点</span>
                    <b>{stats.nodes}</b>
                </div>
                <div className="cf-stat">
                    <span>边</span>
                    <b>{stats.edges}</b>
                </div>
                <div className="cf-stat">
                    <span>组</span>
                    <b>{stats.groups}</b>
                </div>
                <div className="cf-stat" title="尚未归入任何构件的函数">
                    <span>未分组</span>
                    <b>{stats.ungrouped}</b>
                </div>
            </div>
            <div className="cf-selection-line">
                {selectedNodes === 0 && selectedEdges === 0
                    ? '未选中任何节点'
                    : '已选 ' + selectedNodes + ' 个节点 · ' + selectedEdges + ' 条边'}
            </div>
            <ul className="cf-hints">
                <li>空白处拖动 = 框选；Ctrl / Cmd + 点击 = 加选</li>
                <li>从方框四边的圆点拖出连线，落在空白处可新建节点</li>
                <li>点击连线选中它，可改标签 / 类型 / 颜色或删除</li>
                <li>双击方框跳回代码；双击组框进入下一层</li>
                <li>Delete 删除选中{canCompose ? '；Ctrl / Cmd + G 合成组' : ''}</li>
                <li>选中节点后 Ctrl + 滚轮切层，Esc 返回子图入口</li>
            </ul>
        </div>
    );
}

// Folded partitions and grouped wires are view objects, never edit targets.
function RelationInspector({ model, resolved, onLocate, onRevealLink, onToggleBand, onWork }) {
    const info = React.useMemo(() => model.workbench && model.level > 0
        ? relationIndex(model.workbench,model.nodes) : null, [model]);
    const sourceName = sym => info.groups.get(sym)?.title || info.functions.get(sym)?.label || sym;
    function sources(edge) {
        if (!info) return null;
        const items = (info.links.get(pairKey(edge.from,edge.to)) || [])
            .filter(e => e.from !== edge.from || e.to !== edge.to);
        if (!items.length) return null;
        return <details className="cf-link-sources">
            <summary>底层来源 · {items.length}</summary>
            {items.map(e => {
                const level = info.groups.get(e.from)?.level ?? 0;
                const same = level === (info.groups.get(e.to)?.level ?? 0);
                const caption = sourceName(e.from) + ' → ' + sourceName(e.to);
                return <div key={pairKey(e.from,e.to)}>
                    {same ? <button title="进入原始连线所在层" onClick={() => onRevealLink({
                        from:e.from, to:e.to, id:'edge:' + e.from + '->' + e.to, declared:true,
                    },level)}>{caption}</button> : caption}
                    <small>{[e.label,e.rationale,e.evidence].filter(Boolean).join(' · ')}</small>
                </div>;
            })}
        </details>;
    }
    const names = new Map(model.nodes.map(n => [n.sym, n.label || n.baseLabel || n.sym]));
    const endpoint = sym => <button type="button" title={'定位 ' + sym} onClick={() => onLocate(sym)}>{names.get(sym) || sym}</button>;
    function list(title, links) {
        if (!links.length) return null;
        const count = edgeCount(links);
        return (
            <details className="cf-links" open>
                <summary>{title} · {count} 条{links.length > 1 && count > links.length && '（' + links.length + ' 对端点）'}</summary>
                {links.map(edge => <div key={edge.id}>
                    {endpoint(edge.from)} → {endpoint(edge.to)}
                    {!resolved.summaries.some(s => s.id === edge.id && !s.folded) &&
                        <button className="cf-reveal-link" type="button" onClick={() => onRevealLink(edge)}>定位原线</button>}
                    <small>{edge.label || edge.rationale}{edge.n > 1 && edge.label !== edge.n + ' 条' ? ' ×' + edge.n : ''}</small>
                    {sources(edge)}
                    {model.workbench?.concepts.filter(c => c.citation?.from === edge.from && c.citation.to === edge.to)
                        .map(c => <button key={c.id} onClick={() => onWork('library','concept:'+c.id)}>资料 · {c.title} →</button>)}
                </div>)}
            </details>
        );
    }
    return <aside className="cf-inspector" id="inspector">
        <div className="cf-inspector-head"><h2>关系明细</h2></div>
        <div className="cf-inspector-body">
            {resolved.stubs.map(stub => <React.Fragment key={stub.sym}>
                <strong>{stub.label} · {stub.memberCount} 个成员</strong>
                <button type="button" className="cf-btn" onClick={() => onToggleBand(stub.band.id)}>展开分区</button>
                {list('流入', stub.incoming)}
                {list('流出', stub.outgoing)}
                {list('内部', stub.internal)}
            </React.Fragment>)}
            {resolved.summaries.map(link => <React.Fragment key={link.id}>{list('汇总关系', link.members)}</React.Fragment>)}
        </div>
    </aside>;
}

export default function Inspector({ model, selection, resolved, onLocate, onRevealLink, onToggleBand, onEnter, onExplain, onWork, onCard, onDeepExplain, scenes, onScene }) {
    if (resolved?.stubs) return <RelationInspector {...{model, resolved, onLocate, onRevealLink, onToggleBand, onWork}} />;
    const nodes = (model && Array.isArray(model.nodes) && model.nodes) || [];
    const edges = (model && Array.isArray(model.edges) && model.edges) || [];
    const selectedNodes = nodes.filter((node) => selection.nodeIds.indexOf(node.sym) >= 0);
    const selectedEdges = edges.filter((edge) => selection.edgeIds.indexOf(edge.id) >= 0);
    const multiNodes = selectedNodes.length >= 2;
    const singleNode = selectedNodes.length === 1 ? selectedNodes[0] : null;
    const multiEdges = selectedEdges.length >= 2;
    const singleEdge = selectedEdges.length === 1 ? selectedEdges[0] : null;
    const kind = multiNodes
        ? '多选 · ' + selectedNodes.length
        : singleNode
          ? singleNode.kind === 'group'
              ? '组'
              : '函数'
          : multiEdges
            ? '多选 · ' + selectedEdges.length + ' 条边'
            : singleEdge
              ? '边'
              : '未选';
    const anchor = singleNode ? singleNode.sym : singleEdge ? singleEdge.id : null;
    const one = selection.nodeIds.length + selection.edgeIds.length === 1 && anchor;
    const manualCard = onWork && one ? onCard : null;
    const cards = one ? model.workbench?.concepts.filter(c => {
        const refs = Array.isArray(c.refs) ? c.refs : [];
        if (!singleEdge) return refs.includes(anchor);
        if (c.citation?.from) return c.citation.from === singleEdge.from && c.citation.to === singleEdge.to;
        const edgeRef = 'edge:' + singleEdge.from + '->' + singleEdge.to;
        return refs.includes(edgeRef) || (refs.includes(singleEdge.from) && refs.includes(singleEdge.to));
    }) || [] : [];
    const deepTarget = singleEdge
        ? { kind:'edge', deep:true, anchor:singleEdge.from, to:singleEdge.to, edgeId:singleEdge.id }
        : singleNode
          ? { kind:'node', deep:true, anchor:singleNode.sym }
          : null;

    const matches = one && onScene ? scenes.flatMap(scene => {
        const i = scene.steps.findIndex(step => singleEdge
            ? step.flow?.some(([a,b]) => a === singleEdge.from && b === singleEdge.to)
            : step.syms.includes(anchor));
        return i < 0 ? [] : [{scene, index:i}];
    }) : [];
    return (
        <aside className="cf-inspector" id="inspector">
            <div className="cf-inspector-head">
                <h2>属性</h2>
                <span className="cf-inspector-kind">{kind}</span>
                {onWork && singleNode && <button className="cf-btn cf-btn-mini" onClick={() => onWork(singleNode.kind === 'group' ? 'plan' : 'read', anchor)}>
                    {singleNode.kind === 'group' ? '设计子图' : '内部路径'}
                </button>}
                {anchor && singleNode?.kind !== 'group' && typeof onExplain === 'function' ? (
                    <button type="button" className="cf-btn cf-btn-mini" onClick={() => onExplain(anchor)}>
                        关系导读
                    </button>
                ) : null}
            </div>
            <div className="cf-inspector-body">
                {onWork && one && <section className="cf-card-links">
                    <button className="cf-btn" data-action="selection-ask" onClick={() => (onDeepExplain && deepTarget ? onDeepExplain(deepTarget) : onCard())}>深入说明　<kbd>Ctrl / ⌘ + Alt + U</kbd></button>
                    {!!cards.length && <details key={anchor} open={cards.length<=3}>
                        <summary>{singleEdge ? '同时引用两端' : '相关知识卡'} · {cards.length}</summary>
                        {cards.map(c => <button key={c.id} className="cf-btn" onClick={() => onWork('library', 'concept:' + c.id)}>
                            {c.citation ? ({related:"资料",supports:"支持",refutes:"反驳"}[c.citation.relation] + " · ") : ""}{c.title} →
                        </button>)}
                    </details>}
                </section>}
                {multiNodes ? (
                    <GroupComposer model={model} selection={selection} />
                ) : singleNode ? (
                    singleNode.kind === 'group' ? (
                        <GroupForm onEnter={onEnter} onCard={manualCard} key={singleNode.sym} node={singleNode} />
                    ) : (
                        <FunctionForm onEnter={onEnter} onCard={manualCard} key={singleNode.sym} node={singleNode} model={model} />
                    )
                ) : multiEdges ? (
                    <MultiEdgePanel model={model} selection={selection} />
                ) : singleEdge ? (
                    <EdgeForm onCard={manualCard} key={singleEdge.id} model={model} edge={singleEdge} />
                ) : (
                    <Overview model={model} selection={selection} />
                )}
                {!!matches.length && <section className="cf-card-links cf-related-scenes">
                    <details open={matches.length <= 3} key={anchor}>
                        <summary>相关方案 · {matches.length}</summary>
                        {matches.map(({scene,index}) => <button className="cf-btn" key={scene.id}
                            onClick={() => onScene(scene.id,index)}>
                            {scene.title} · 第 {index+1} 步　{scene.steps[index].title} →
                        </button>)}
                    </details>
                </section>}
            </div>
        </aside>
    );
}
