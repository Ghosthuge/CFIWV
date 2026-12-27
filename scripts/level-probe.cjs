// Probe: does the derived height agree with the declared `level` on real maps?
// Run with: node scripts/level-probe.cjs <root> [<root> ...]
const fs = require('fs');
const path = require('path');

function parseGroups(text) {
    // Minimal reader: this probe only needs `groups:` id/title/level/members.
    const lines = text.split(/\r?\n/);
    const groups = [];
    let inGroups = false;
    let current = null;
    let inMembers = false;
    for (const raw of lines) {
        const line = raw.replace(/\s+#.*$/, '');
        if (/^groups:\s*$/.test(line)) { inGroups = true; continue; }
        if (inGroups && /^\S/.test(line) && line.trim() !== '') { inGroups = false; }
        if (!inGroups) { continue; }
        const idMatch = /^\s*-\s*id:\s*(.+)$/.exec(line);
        if (idMatch) {
            current = { id: idMatch[1].trim(), level: undefined, members: [], title: '' };
            groups.push(current);
            inMembers = false;
            continue;
        }
        if (!current) { continue; }
        const levelMatch = /^\s*level:\s*(\d+)\s*$/.exec(line);
        if (levelMatch) { current.level = Number(levelMatch[1]); inMembers = false; continue; }
        const titleMatch = /^\s*title:\s*(.+)$/.exec(line);
        if (titleMatch) { current.title = titleMatch[1].trim(); inMembers = false; continue; }
        if (/^\s*members:\s*\[(.*)\]\s*$/.test(line)) {
            const inner = /^\s*members:\s*\[(.*)\]\s*$/.exec(line)[1];
            current.members = inner.split(',').map((s) => s.trim()).filter(Boolean);
            inMembers = false;
            continue;
        }
        if (/^\s*members:\s*$/.test(line)) { inMembers = true; continue; }
        if (inMembers) {
            const item = /^\s*-\s*(.+)$/.exec(line);
            if (item) { current.members.push(item[1].trim()); continue; }
            inMembers = false;
        }
    }
    return groups;
}

function heights(groups) {
    const byId = new Map(groups.map((g) => [g.id, g]));
    const memo = new Map();
    const visiting = new Set();
    const heightOf = (id) => {
        if (memo.has(id)) { return memo.get(id); }
        if (visiting.has(id)) { return undefined; }
        const group = byId.get(id);
        if (!group) { return undefined; }
        visiting.add(id);
        let deepest = -1;
        for (const member of group.members) {
            if (!member.startsWith('group:')) { deepest = Math.max(deepest, 0); continue; }
            const child = heightOf(member.slice('group:'.length));
            if (child === undefined) { continue; }
            deepest = Math.max(deepest, child);
        }
        visiting.delete(id);
        const height = deepest < 0 ? undefined : deepest + 1;
        memo.set(id, height);
        return height;
    };
    for (const group of groups) { heightOf(group.id); }
    return memo;
}

for (const root of process.argv.slice(2)) {
    const file = path.join(root, '.cfiwv', 'groups.yaml');
    if (!fs.existsSync(file)) { console.log(`${root}: no .cfiwv/groups.yaml`); continue; }
    const groups = parseGroups(fs.readFileSync(file, 'utf8'));
    const h = heights(groups);
    const mismatches = [];
    const underdetermined = [];
    for (const group of groups) {
        const derived = h.get(group.id);
        if (derived === undefined) { underdetermined.push(group.id); continue; }
        if (derived !== group.level) { mismatches.push(`${group.id} declared=${group.level} derived=${derived}`); }
    }
    const depth = Math.max(0, ...[...h.values()].filter((v) => v !== undefined));
    console.log(`${root}`);
    console.log(`  groups ${groups.length} · max height ${depth} · mismatches ${mismatches.length} · underdetermined ${underdetermined.length}`);
    for (const line of mismatches) { console.log(`  MISMATCH ${line}`); }
    for (const id of underdetermined) { console.log(`  EMPTY/UNKNOWN ${id}`); }
}
