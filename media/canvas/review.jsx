import React from 'react';
import { ReferencePicker, SharedImpact } from './library.jsx';

export { SharedImpact } from './library.jsx';

export const names = {
    module: '新增模块',
    component: '细化构件',
    goal: '分配需求',
    decision: '记录决策',
    concept: '新增概念',
    removeLink: '移除概念关系',
    removeConcept: '移除概念及关联线',
    removePath: '移除路径',
    reviseConcept: '修改概念',
    link: '新增关系',
    reference: '追加依据引用',
    move: '调整布局',
    path: '新增路径',
    revisePath: '修订路径',
    status: '更新进度',
    review: '确认源码',
};
export const labels = {
    kind: '知识类型', domain: '领域', expression: '公式或精确数值', unit: '单位',
    conditions: '适用条件与限制', reasoning: '推导或步骤（每行一步）', source: '来源与定位',
    title: '名称',
    description: '职责',
    id: 'ID',
    module: '所属模块 ID',
    text: '用户目标',
    acceptance: '如何验收',
    interfaces: '公开接口',
    nonGoals: '不承担的职责',
    contract: '输入、输出和失败行为',
    band: '分区',
    condition: '触发条件',
    sym: '函数',
    from: '起点',
    to: '终点',
    label: '关系语义',
    rationale: '为什么需要这条关系',
    context: '背景',
    decision: '决定',
    alternatives: '备选方案',
    consequences: '影响',
    trace: '运行记录引用（可选）',
    x: '左边距',
    y: '上边距',
    width: '宽度',
    height: '高度',
    state: '状态变化或结果',
    guard: '进入条件',
    line: '起始行',
    end: '结束行',
    status: '进度',
};
export function parseDraft(raw) {
    const items = JSON.parse(raw.trim());
    if (!Array.isArray(items) || !items.length || items.length > 100) throw new Error('请粘贴 1–100 项 JSON 数组');
    const scalar = (v) => typeof v === 'string' || typeof v === 'number';
    for (const item of items) {
        if (
            !item ||
            typeof item.op !== 'string' ||
            !Object.hasOwn(names, item.op) ||
            item.op.startsWith('remove') ||
            item.op === 'review' ||
            item.op === 'status'
        )
            throw new Error('提案包含不支持的操作');
        for (const [k, v] of Object.entries(item)) {
            if (['expression','reasoning','unit','source','conditions','domain'].includes(k) && typeof v !== 'string')
                throw new Error(k + ' 请使用加引号的文本，以保留精度');
            if (k in Object.prototype) throw new Error('字段名无效 ' + k);
            if (k === 'refs' && Array.isArray(v) && v.every((x) => typeof x === 'string')) continue;
            if (
                k === 'steps' &&
                Array.isArray(v) &&
                v.length <= 40 &&
                v.every((t) => t && typeof t === 'object' && !Array.isArray(t) &&
                    Object.entries(t).every(([key, val]) => ['title', 'guard', 'state', 'line', 'end'].includes(key) && scalar(val)))
            )
                continue;
            if (!scalar(v) || ['steps', 'refs', 'reviewed', 'revision'].includes(k))
                throw new Error('字段格式不正确 ' + k);
        }
    }
    return items;
}

function Field({ name, value, set, choices, hint }) {
    return (
        <label className="wk-field">
            <span>{labels[name] || name}</span>
            {['conditions','reasoning','source','expression','description'].includes(name) ? (
                <textarea rows={name === 'reasoning' ? 4 : 2} value={value} onChange={e => set(e.target.value)} />
            ) : choices ? (
                <select value={value} onChange={(e) => set(e.target.value)}>
                    {!choices.some(([v]) => v === value) && <option value={value}>{value || '请选择'}</option>}
                    {choices.map(([v, label]) => (
                        <option key={v} value={v}>
                            {label}
                        </option>
                    ))}
                </select>
            ) : (
                <input
                    type={typeof value === 'number' ? 'number' : 'text'}
                    value={value}
                    placeholder={hint}
                    onChange={(e) => set(typeof value === 'number' ? Number(e.target.value) : e.target.value)}
                />
            )}
        </label>
    );
}

export function ReviewRow({ data, action, change, checked, toggle, options, remove, compact }) {
    const set = (key, value) => change({ ...action, [key]: value });
    return (
        <section className="wk-box wk-stack">
            {!compact && <div className="wk-row">
                <label>
                    {toggle && <input type="checkbox" checked={checked} onChange={toggle} />} <b>{names[action.op] || '未知操作'}</b>
                </label>
                {remove && <button onClick={remove}>拒绝</button>}
            </div>}
            {['reviseConcept', 'removeConcept'].includes(action.op) && <SharedImpact data={data} action={action} />}
            {action.op.startsWith('remove') ? (
                <div>{action.id || [action.from, action.label, action.to].join(' → ')}</div>
            ) : (
                Object.entries(action).map(([key, value]) => {
                    if (key === 'citation') return null;
                    if (action.citation && ['kind','source','reasoning'].includes(key))
                        return <div key={key} className="wk-note">{labels[key]} · {value}</div>;
                    if (key === 'op' || (compact && ['title','description','width','height','x','y'].includes(key))) return null;
                    if (key === 'refs' && Array.isArray(value))
                        return (
                            <ReferencePicker key={key} choices={options.refs} value={value}
                                self={'concept:' + action.id} change={next => set('refs', next)} />
                        );
                    if (key === 'steps' && Array.isArray(value))
                        return (
                            <div key={key} className="wk-stack">
                                {value.map((step, index) => (
                                    <div className="wk-note wk-stack" key={index}>
                                        <div className="wk-row">
                                            阶段 {index + 1}
                                            <button
                                                onClick={() =>
                                                    set(
                                                        key,
                                                        value.filter((_, i) => i !== index),
                                                    )
                                                }
                                            >
                                                移除
                                            </button>
                                        </div>
                                        {Object.entries(step).map(([field, v]) => (
                                            <Field
                                                key={field}
                                                name={field}
                                                value={v}
                                                set={(next) =>
                                                    set(
                                                        key,
                                                        value.map((old, i) =>
                                                            i === index ? { ...step, [field]: next } : old,
                                                        ),
                                                    )
                                                }
                                            />
                                        ))}
                                    </div>
                                ))}
                                <button
                                    onClick={() =>
                                        set(key, [...value, { title: '', line: 1, end: 1, guard: '', state: '' }])
                                    }
                                >
                                    ＋ 阶段
                                </button>
                            </div>
                        );
                    return <Field key={key} name={key} value={value} choices={options[key]} set={(v) => set(key, v)} />;
                })
            )}
        </section>
    );
}
