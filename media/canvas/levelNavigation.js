// Selection follows real group membership, never the visual L2 bands.
export function ownerAt(model, node, level) {
    if (level === model.level + 1 && model.parentGroupId) return model.parentGroupId;
    return node?.ancestors?.find(parent => parent.level === level)?.id
        || model.liftIndex?.[node?.sym]?.[level]
        || (level === 1 && model.level === 0 ? node?.band?.id : undefined);
}

// Remember the chosen branch, not a snapshot of the diagram. Validate every return
// against the new model: a function can be moved or deleted between two visits.
export function levelFocus(previous, next, selected, trail) {
    const node = previous.nodes.find(n => n.sym === selected);
    if (next.level > previous.level) {
        let child = node?.sym;
        for (let level = previous.level + 1; level <= next.level; level++) {
            const id = ownerAt(previous, node, level);
            if (!id) return [];
            const parent = 'group:' + id;
            if (child) trail.set(parent, child);
            child = parent;
        }
        return next.nodes.some(n => n.sym === child) ? [child] : [];
    }
    if (next.level === previous.level) {
        return next.nodes.some(n => n.sym === selected) ? [selected] : [];
    }
    const parent = next.parentGroupId || (node?.kind === 'group' ? node.sym.slice(6) : null);
    if (!parent) return [];
    const members = next.parentGroupId ? next.nodes :
        next.nodes.filter(n => ownerAt(next, n, previous.level) === parent);
    let child = 'group:' + parent;
    for (let level = previous.level; level > next.level && child; level--) child = trail.get(child);
    if (child && members.some(n => n.sym === child)) return [child];
    // Frame the whole content without silently choosing one of several siblings.
    return members.map(n => n.sym);
}
