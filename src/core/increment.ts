// The same small, side-effect-free scope check runs before preview and before
// the normal proposal transaction. No second graph or saved session format.
import { referenceIndex, knowledgeKinds, type ReferenceModel } from './knowledgeGraph';

type Model = ReferenceModel & {
    bands?: { id: string }[];
    requirements?: { id: string }[];
    decisions?: { id: string }[];
    paths?: { id: string }[];
};
export const intents = {
    module: '设计一个模块',
    goal: '补一个验收目标',
    component: '细化一个构件',
    path: '解释一条条件路径',
    concept: '补一张知识卡',
    basis: '补一个推导依据',
    link: '连接两个已有对象',
};
export type Scope = { intent: keyof typeof intents; anchor: string; to?: string };

/** Machine-local, gitignored directory the agent writes one round's proposal into. */
export const STEP_REPLY_DIR = '.cfiwv/local/proposals';
const STEP_REPLY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** True for the request ids the host is willing to watch under {@link STEP_REPLY_DIR}. */
export function isStepReplyId(value: unknown): value is string {
    return typeof value === 'string' && STEP_REPLY_ID.test(value);
}

/** Workspace-relative file the agent writes this round's JSON array into. */
export function stepReplyPath(replyId: string): string {
    if (!isStepReplyId(replyId)) {
        throw new Error('无效的提案请求号');
    }
    return `${STEP_REPLY_DIR}/${replyId}.json`;
}

export function availableIntents(data: Model, anchor: string): Scope['intent'][] {
    if (anchor === '') return ['concept', 'module'];
    const group = data.groups.find((g) => 'group:' + g.id === anchor);
    if (group?.level === 2) return ['component', 'goal', 'link', 'concept'];
    if (group) return ['concept', 'link'];
    if (data.functions.some((f) => f.sym === anchor)) return ['path', 'concept', 'link'];
    if (data.concepts.some((c) => 'concept:' + c.id === anchor)) return ['basis', 'concept', 'link'];
    return [];
}

const cardSpec =
    'concept 只需提供 title 和 description。id、refs、坐标由宿主按当前选区自动补齐。可选 kind（' +
    Object.keys(knowledgeKinds).join('/') +
    '）、domain、expression、unit、conditions、reasoning（每行一步）、source。数值与公式用字符串。';

export type Selection = { anchor: string; to?: string; intent?: Scope['intent'] };


function nextGeneratedId(prefix: string, used: Set<string>): string {
    for (let n = 1; n < 10000; n += 1) {
        const id = `${prefix}${n}`;
        if (!used.has(id)) {
            used.add(id);
            return id;
        }
    }
    throw new Error('无法为提案生成唯一 ID');
}

/** Fill mechanical fields when the selection makes them unambiguous. */
export function normalizeProposal(data: Model, target: Selection, changes: unknown[]): Record<string, unknown>[] {
    const used = new Set<string>([
        ...data.groups.map((group) => group.id),
        ...data.concepts.map((concept) => concept.id),
        ...(data.bands?.map((band) => band.id) ?? []),
        ...(data.requirements?.map((item) => item.id) ?? []),
        ...(data.decisions?.map((item) => item.id) ?? []),
        ...(data.paths?.map((item) => item.id) ?? []),
    ]);
    const positioned = data.concepts as Array<{ y?: number; height?: number }>;
    const nextY = Math.max(20, ...positioned.map((concept) => (concept.y ?? 20) + (concept.height ?? 90) + 60));
    let conceptOffset = 0;
    const hasReferenceOperation = changes.some((raw) => raw && typeof raw === 'object' && !Array.isArray(raw) && (raw as Record<string, unknown>).op === 'reference');
    return changes.map((raw) => {
        const item = raw && typeof raw === 'object' && !Array.isArray(raw)
            ? { ...(raw as Record<string, unknown>) }
            : raw as Record<string, unknown>;
        if (!item || typeof item !== 'object') return item;
        const op = item.op;
        if (['concept', 'reviseConcept'].includes(String(op))) {
            if (op === 'concept' && typeof item.id !== 'string') item.id = nextGeneratedId('note-', used);
            if (typeof item.title !== 'string' || !item.title.trim()) {
                const source = typeof item.description === 'string' ? item.description : '';
                const title = source.split(/\r?\n/)[0]?.trim();
                if (title) item.title = title.slice(0, 80);
            }
            const refs = Array.isArray(item.refs) ? item.refs.filter((ref): ref is string => typeof ref === 'string') : [];
            const attachRefs = !hasReferenceOperation && (target.intent === undefined || target.intent === 'concept');
            if (attachRefs && target.anchor && !refs.includes(target.anchor)) refs.push(target.anchor);
            if (attachRefs && target.to && !refs.includes(target.to)) refs.push(target.to);
            item.refs = refs;
            if (item.kind === undefined) item.kind = 'concept';
            if (item.x === undefined) item.x = 20;
            if (item.y === undefined) item.y = Math.min(20000, nextY + conceptOffset++ * 150);
            if (item.width === undefined) item.width = 210;
            if (item.height === undefined) item.height = 90;
        } else if (op === 'module') {
            if (typeof item.id !== 'string') item.id = nextGeneratedId('mod-', used);
            if (item.band === undefined) item.band = data.bands?.[0]?.id ?? 'feature';
        } else if (op === 'component') {
            if (typeof item.id !== 'string') item.id = nextGeneratedId('component-', used);
            if (item.module === undefined && target.anchor.startsWith('group:')) item.module = target.anchor.slice('group:'.length);
        } else if (op === 'goal') {
            if (typeof item.id !== 'string') item.id = nextGeneratedId('REQ-', used);
            if (item.module === undefined && target.anchor.startsWith('group:')) item.module = target.anchor.slice('group:'.length);
        } else if (op === 'decision') {
            if (typeof item.id !== 'string') item.id = nextGeneratedId('ADR-', used);
        } else if (op === 'path' || op === 'revisePath') {
            if (op === 'path' && typeof item.id !== 'string') item.id = nextGeneratedId('path-', used);
            if (item.sym === undefined && target.anchor && !target.anchor.startsWith('group:')) item.sym = target.anchor;
        }
        return item;
    });
}

function choices(data: Model, target: Selection) {
    const available = availableIntents(data, target.anchor);
    if (!available.length) throw new Error('目标不存在或不适用于本轮任务');
    if (target.to !== undefined && (!target.anchor || !referenceIndex(data).names.has(target.to)))
        throw new Error('所选连线已失效');
    const allowed = target.to ? available.filter(k => k === 'concept') : available;
    if (target.intent && !allowed.includes(target.intent)) throw new Error('当前对象不支持这项操作');
    return target.intent ? [target.intent] : allowed;
}

export function stepGuidePath(replyId: string): string {
    if (!isStepReplyId(replyId)) throw new Error('无效的提案请求号');
    return STEP_REPLY_DIR + '/' + replyId + '.md';
}

// Only the short context goes into the chat box. Implementation details are
// available locally if and only if the user requests a change.
export function selectionRequest(data: Model, scope: Selection, context: string, replyId: string) {
    const { anchor } = scope;
    const allowed = choices(data, scope);
    const replyFile = stepReplyPath(replyId);
    const names = referenceIndex(data).names;
    const moduleId = anchor.slice(6);
    const goalSpec = 'goal 提供 text 和 acceptance。id、module 由宿主按当前模块自动补齐。';
    const specs: Record<Scope['intent'], string> = {
        module:
            '只创建一个模块，可附一个属于它的验收目标。module 提供 title、description、interfaces、nonGoals。id 和 band 由宿主自动补齐（' +
            (data.bands?.map((b) => b.id).join('/') || 'host/feature/support') +
            '）。' +
            goalSpec,
        component:
            '只补一个构件。component 提供 title、contract。id 和 module 固定由宿主补齐（' + moduleId + '）。',
        goal: goalSpec + 'module 固定为 ' + moduleId + '。',
        path: '只解释指定函数的一条分支。path 提供 title,condition,steps:[{title,guard,state,line,end}]。id 和 sym 由宿主按当前对象补齐。核对实际源码行，行号从 1 开始，每步最多 40 行。不得编造执行记录。',
        concept: cardSpec + (scope.to ? '新卡的 refs 必须包含连线两端的对象 ID，在说明中写清方向。' : anchor ? '新卡的 refs 必须包含当前对象 ID。' : '从问题中提取一个核心概念。'),
        basis:
            '只补一个依据。优先复用已有对象。返回一项 reference，from 为当前卡片 ID，to 为依据 ID。若缺少依据，在 reference 前先增加一张独立的 concept 卡，不要反向引用当前卡。' +
            cardSpec,
        link: '只返回一项 link，提供 to、label、rationale。起点和方向由当前选区确定，两端使用已有 ID。',
    };
    const label = (id: string) => names.get(id) + ' (' + id + ')';
    const target = anchor ? label(anchor) + (scope.to ? ' → ' + label(scope.to) : '') : '从当前项目的目标开始';
    const prompt = [
        'CFIWV · ' + target,
        context.trim(),
        '提问请直接回答。仅当我明确要求补图时，先读 ' + stepGuidePath(replyId) + '，只提一步，不直接改图。',
        '我的需求：',
    ].filter(Boolean).join('\n');
    const guide = [
        '# CFIWV 单步补图',
        '只处理当前请求。仅按需核对项目地图和源材料。不展开整张图，不虚构来源。资料不足时只指出缺口。',
        '当前对象：' + target,
        '只创建或覆盖这一个文件 ' + replyFile + '，内容为 JSON 数组。不要改动其他文件。',
        '以下操作只能选择一项。每个对象用 op 表示操作，字段与 op 同级。机械字段可以省略，宿主会自动补齐。引用格式为 concept:<id>、group:<id> 或真实函数符号。',
        ...allowed.map(k => '- ' + (k === 'basis' ? 'reference（可先加一张 concept）' : k) + ' · ' + intents[k] + '。' + specs[k]),
    ].join('\n');
    return { prompt, guide, replyId };
}

// Resolve the single operation from the proposal, never by guessing what the
// person meant from their words. The same check runs again on the host.
export function proposalScope(data: Model, target: Selection, changes: { op: string }[]): Scope {
    const normalized = normalizeProposal(data, target, changes);
    changes.splice(0, changes.length, ...normalized as { op: string }[]);
    const intent = changes.at(-1)?.op === 'reference' ? 'basis' : changes[0]?.op;
    const allowed = choices(data, target);
    const match = allowed.find(k => k === intent);
    if (!match) throw new Error('超出本轮范围，请只提交当前对象的一项变更');
    const scope = { ...target, intent: match };
    checkStep(data, scope, changes);
    return scope;
}

export function checkStep(data: Model, scope: Scope, changes: unknown[]): void {
    if (!scope || !availableIntents(data, scope.anchor).includes(scope.intent))
        throw new Error('本轮目标已失效，请重新选择');
    const { anchor, intent } = scope;
    const ops = changes.map((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('提案项必须是对象');
        return value as Record<string, unknown>;
    });
    const first = ops[0];
    const last = ops.at(-1);
    const { names, outgoing } = referenceIndex(data);
    const exists = (id: unknown) => typeof id === 'string' && names.has(id);
    if (scope.to !== undefined && (!anchor || intent !== 'concept' || !exists(scope.to)
        || !Array.isArray(first?.refs) || !first.refs.includes(scope.to)))
        throw new Error('新知识卡必须引用所选连线的两端');
    if (intent === 'basis') {
        if (last?.op === 'reference' && typeof last.to === 'string' && outgoing.get(anchor)?.includes(last.to))
            throw new Error('这条引用已存在');
        const reuse = ops.length === 1 && last?.to !== anchor && exists(last?.to);
        const added =
            ops.length === 2 &&
            first.op === 'concept' &&
            last?.to === 'concept:' + first.id &&
            Array.isArray(first.refs) &&
            !first.refs.includes(anchor);
        if (!last || last.op !== 'reference' || last.from !== anchor || !(reuse || added))
            throw new Error('本轮只能为当前卡引用一个已有依据，或新增一张依据卡并引用它');
        return;
    }
    if (intent === 'module' && ops.length === 2 && first.op === 'module' && last?.op === 'goal' && last.module === first.id)
        return;
    if (ops.length !== 1 || first.op !== intent) throw new Error('超出本轮范围，请只提交「' + intents[intent] + '」');
    if ((intent === 'component' || intent === 'goal') && 'group:' + first.module !== anchor)
        throw new Error('只能补充当前模块 ' + anchor);
    if (intent === 'path' && first.sym !== anchor) throw new Error('只能解释当前函数 ' + anchor);
    if (intent === 'concept' && anchor && !(Array.isArray(first.refs) && first.refs.includes(anchor)))
        throw new Error('新知识卡必须引用当前对象 ' + anchor);
    if (
        intent === 'link' &&
        (first.from === first.to || ![first.from, first.to].includes(anchor) || !exists(first.from) || !exists(first.to))
    )
        throw new Error('本轮关系必须连接当前对象和另一个已有对象');
}
