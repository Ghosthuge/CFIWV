// src/core/levels.ts
// Derive a group's level from the tree instead of trusting the declared `level`.
//
// The map is a tree: a group holds symbols and/or other groups, and "a set of child nodes
// is one node of the parent picture" is the whole rule. A symbol sits at the bottom, so its
// height is 0 and every group is one above its deepest child. That makes the level a
// property of the subtree rather than a label the author has to keep in sync, and it holds
// for any depth — a group of L2 modules is simply an L3.
//
// `level` stays in the file as an override for the one case the tree cannot answer: a group
// with no members has no children to measure, so it keeps whatever the author declared.
//
// Only `import type` is allowed here: this module is bundled into the webview, and a
// runtime import of groups.ts would drag node:fs into the canvas bundle.

import type { GroupBox } from './groups';

const GROUP_PREFIX = 'group:';

function isGroupRef(member: string): boolean {
    return member.startsWith(GROUP_PREFIX);
}

function groupRefId(member: string): string {
    return member.slice(GROUP_PREFIX.length);
}

/**
 * Height of every group above the leaves, keyed by group id.
 *
 * `undefined` means "the tree cannot answer": the group has no members at all, or it sits
 * on a membership cycle. Both cases need the declared `level` (or a fix to the map).
 *
 * A group that is a member of two parents still has one height — height is measured down
 * its own subtree, not up through its parents.
 */
export function groupHeights(groups: readonly GroupBox[]): Map<string, number | undefined> {
    const byId = new Map(groups.map((group) => [group.id, group]));
    const heights = new Map<string, number | undefined>();
    const visiting = new Set<string>();

    const heightOf = (id: string): number | undefined => {
        if (heights.has(id)) {
            return heights.get(id);
        }
        // A cycle has no bottom, so nothing in it can be measured. mapDoctor reports
        // GROUP-CYCLE; here we only have to refuse to loop forever.
        if (visiting.has(id)) {
            return undefined;
        }
        const group = byId.get(id);
        if (!group) {
            return undefined;
        }
        visiting.add(id);
        let deepest = -1;
        for (const member of group.members ?? []) {
            if (!isGroupRef(member)) {
                deepest = Math.max(deepest, 0);
                continue;
            }
            const child = heightOf(groupRefId(member));
            if (child === undefined) {
                continue;
            }
            deepest = Math.max(deepest, child);
        }
        visiting.delete(id);
        // An empty group is the only thing the tree cannot measure: no members, no bottom.
        const height = deepest < 0 ? undefined : deepest + 1;
        heights.set(id, height);
        return height;
    };

    for (const group of groups) {
        heightOf(group.id);
    }
    return heights;
}

/**
 * The level to use for a group: the derived height when the tree can measure it, otherwise
 * the declared `level`.
 */
export function effectiveLevel(group: GroupBox, heights: Map<string, number | undefined>): number {
    return heights.get(group.id) ?? group.level;
}

/**
 * Overwrite every group's `level` with the height the tree gives it, keeping the authored
 * value in `declaredLevel`. Groups the tree cannot measure (empty, or on a cycle) keep
 * whatever they declared.
 *
 * This runs once on the merged document, so a group's height already accounts for groups
 * that arrived from fragments.
 */
export function applyDerivedLevels<T extends GroupBox>(groups: readonly T[]): T[] {
    const heights = groupHeights(groups);
    return groups.map((group) => {
        const derived = heights.get(group.id);
        if (derived === undefined || derived === group.level) {
            return group;
        }
        // 0 is "the file declared nothing", not a claim about the level, so it must not be
        // recorded as a declaration the tree can disagree with.
        const declared = group.declaredLevel ?? (group.level >= 1 ? group.level : undefined);
        return { ...group, ...(declared === undefined ? {} : { declaredLevel: declared }), level: derived };
    });
}

/**
 * Groups whose declared `level` disagrees with the height the tree gives them. An empty
 * group is never reported: there is nothing to measure it against.
 */
export function levelMismatches(groups: readonly GroupBox[]): Array<{ id: string; declared: number; derived: number }> {
    const heights = groupHeights(groups);
    const out: Array<{ id: string; declared: number; derived: number }> = [];
    for (const group of groups) {
        const derived = heights.get(group.id);
        if (derived !== undefined && derived !== group.level) {
            out.push({ id: group.id, declared: group.level, derived });
        }
    }
    return out;
}
