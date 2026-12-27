// Pure: shared by the webview and CLI. Ownership, mappings and semantic links
// have different meanings. Only explicit refs contribute to reverse reachability.
export const knowledgeKinds = {
    concept: '概念', quantity: '数值', formula: '公式', definition: '定义',
    theorem: '定理', procedure: '方法', example: '例题', claim: '命题', source: '资料',
} as const;

export const knowledgeFields = {
    domain: 100, expression: 4000, unit: 100, conditions: 2000, reasoning: 8000, source: 1000,
} as const;

export interface ReferenceModel {
    concepts: { id: string; title: string; refs: string[] }[];
    groups: { id: string; title: string; level?: number }[];
    functions: { sym: string; label: string }[];
    links: { from: string; to: string; label: string; rationale: string }[];
}

export function referenceIndex(data: ReferenceModel) {
    const names = new Map<string, string>();
    const incoming = new Map<string, string[]>();
    const outgoing = new Map<string, string[]>();
    for (const card of data.concepts) {
        const id = 'concept:' + card.id;
        names.set(id, card.title);
        outgoing.set(id, card.refs);
        for (const ref of new Set(card.refs)) {
            const users = incoming.get(ref) ?? [];
            users.push(id);
            incoming.set(ref, users);
        }
    }
    for (const group of data.groups) names.set('group:' + group.id, group.title);
    for (const fn of data.functions) names.set(fn.sym, fn.label);
    return { names, incoming, outgoing };
}

/** Keep one shortest route per upstream consumer even for diamonds and cycles. */
export function referenceReport(data: ReferenceModel, target: string, index = referenceIndex(data)) {
    const { names, incoming, outgoing } = index;
    if (!names.has(target)) throw new Error('找不到映射对象 ' + target);
    const seen = new Set([target]);
    const queue = [{ ref: target, depth: 0 }];
    const indirect: { ref: string; via: string; depth: number }[] = [];
    for (const { ref: via, depth } of queue) {
        for (const ref of incoming.get(via) ?? []) {
            if (seen.has(ref)) continue;
            seen.add(ref);
            queue.push({ ref, depth: depth + 1 });
            if (depth) indirect.push({ ref, via, depth: depth + 1 });
        }
    }
    const links = data.links.filter(l => l.from === target || l.to === target);
    const refs = outgoing.get(target) ?? [];
    const ids = new Set([...seen, ...refs, ...links.flatMap(l => [l.from, l.to])]);
    return {
        target, refs, direct: incoming.get(target) ?? [], indirect, links,
        names: Object.fromEntries([...ids].map(id => [id, names.get(id) ?? id])),
    };
}

/**
 * `map refs` over the drawn map: group membership (group -> member) and drawn edges
 * (from -> to, i.e. the target is used by `from`) count as references, not only
 * concept cards. `refs` = what the target points at; `direct` = who points at it.
 */
export function mapReferenceReport(
    base: ReferenceModel,
    groups: { id: string; title: string; members: string[] }[],
    edges: { from: string; to: string; label?: string; rationale?: string }[],
    target: string,
) {
    const names = new Map<string, string>();
    const incoming = new Map<string, string[]>();
    const outgoing = new Map<string, Set<string>>();
    const addIn = (ref: string, user: string): void => {
        if (ref === user) return;
        const list = incoming.get(ref) ?? [];
        if (!list.includes(user)) list.push(user);
        incoming.set(ref, list);
    };
    const addOut = (from: string, to: string): void => {
        if (from === to) return;
        const list = outgoing.get(from) ?? new Set<string>();
        list.add(to);
        outgoing.set(from, list);
    };
    for (const g of groups) {
        const id = 'group:' + g.id;
        names.set(id, g.title);
        for (const m of g.members) {
            addOut(id, m);
            addIn(m, id);
        }
    }
    for (const card of base.concepts) {
        const id = 'concept:' + card.id;
        names.set(id, card.title);
        for (const ref of new Set(card.refs)) {
            addOut(id, ref);
            addIn(ref, id);
        }
    }
    for (const fn of base.functions) names.set(fn.sym, fn.label);
    for (const edge of edges) {
        addOut(edge.from, edge.to);
        addIn(edge.to, edge.from);
    }
    for (const link of base.links) {
        addOut(link.from, link.to);
        addIn(link.to, link.from);
    }
    if (!names.has(target) && !incoming.has(target) && !outgoing.has(target)) {
        throw new Error('找不到映射对象 ' + target + '（可用 group:<id>、函数符号或 concept:<id>）');
    }
    const seen = new Set([target]);
    const queue = [{ ref: target, depth: 0 }];
    const indirect: { ref: string; via: string; depth: number }[] = [];
    for (const { ref: via, depth } of queue) {
        for (const ref of incoming.get(via) ?? []) {
            if (seen.has(ref)) continue;
            seen.add(ref);
            queue.push({ ref, depth: depth + 1 });
            if (depth) indirect.push({ ref, via, depth: depth + 1 });
        }
    }
    const links = [
        ...base.links.filter((l) => l.from === target || l.to === target),
        ...edges
            .filter((e) => e.from === target || e.to === target)
            .map((e) => ({ from: e.from, to: e.to, label: e.label ?? '', rationale: e.rationale ?? '' })),
    ];
    const refs = [...(outgoing.get(target) ?? [])];
    const ids = new Set<string>([...seen, ...refs, ...links.flatMap((l) => [l.from, l.to])]);
    return {
        target,
        refs,
        direct: incoming.get(target) ?? [],
        indirect,
        links,
        names: Object.fromEntries([...ids].map((id) => [id, names.get(id) ?? id])),
    };
}
