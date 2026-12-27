// test/core/design-quality.test.js
//
// Design-mode architecture quality heuristics: a design map is a proposal, so the checker
// names cycles, islands and overloaded modules before the code exists. All three are
// warnings (a deliberate transitional cycle must not block the author), and the existing
// design completeness rules keep working unchanged.
const assert = require('assert');

const {
    DESIGN_CYCLE_MAX,
    DESIGN_FAN_LIMIT,
    DESIGN_RULES,
    designIssues,
    isDesignMode,
} = require('../../src/core/designRules.ts');

function module(id, patch = {}) {
    return {
        id,
        title: `模块-${id}`,
        level: 2,
        members: [],
        description: `${id} 的职责`,
        interfaces: `${id}()`,
        nonGoals: '不做别的',
        ...patch,
    };
}

function doc(groups, edges) {
    return { schema: 'cfiwv-groups/1', mode: 'design', nodes: [], symbols: {}, groups, edges };
}

function edge(from, to) {
    return { from: `group:${from}`, to: `group:${to}`, rationale: `${from} 调用 ${to}` };
}

const codes = (document) => designIssues(document).map((issue) => issue.code);
const byCode = (document, code) => designIssues(document).filter((issue) => issue.code === code);

try {
    // --- 1. dependency cycle: reported once, rotation-deduped, as a warning ----------
    const cycle = doc(
        [module('mod-a'), module('mod-b'), module('mod-c')],
        [edge('mod-a', 'mod-b'), edge('mod-b', 'mod-c'), edge('mod-c', 'mod-a')],
    );
    const cycleIssues = byCode(cycle, 'DESIGN-CYCLE');
    assert.strictEqual(cycleIssues.length, 1, `one rotation per cycle, got ${cycleIssues.length}`);
    assert.strictEqual(cycleIssues[0].severity, 'warn', 'a cycle is a warning in design mode');
    assert.strictEqual(cycleIssues[0].where, 'group:mod-a', 'the cycle points at its first module');
    assert.ok(cycleIssues[0].detail.includes('mod-a → mod-b → mod-c → mod-a'), cycleIssues[0].detail);
    // The rest of the completeness rules stay quiet for a fully written map.
    assert.deepStrictEqual(codes(cycle), ['DESIGN-CYCLE'], `unexpected extra findings: ${codes(cycle).join(',')}`);
    console.log('ok - DESIGN-CYCLE fires once per cycle, as a warning with the path');

    // --- 2. orphan modules (and one that only points at an unknown group) -----------
    const islands = doc(
        [module('mod-a'), module('mod-b'), module('mod-c'), module('mod-d')],
        [edge('mod-a', 'mod-b'), edge('mod-d', 'ghost')],
    );
    const orphans = byCode(islands, 'DESIGN-ORPHAN');
    assert.deepStrictEqual(orphans.map((issue) => issue.where), ['group:mod-c'], 'only the really isolated module is an orphan');
    assert.strictEqual(orphans[0].severity, 'warn');
    assert.ok(orphans[0].detail.includes('mod-c'), orphans[0].detail);
    console.log('ok - DESIGN-ORPHAN flags isolated modules (an edge to an unknown id counts as touched)');

    // --- 3. fan-in / fan-out over the limit -----------------------------------------
    assert.strictEqual(DESIGN_FAN_LIMIT, 8);
    const fanOutGroups = [module('hub')];
    const fanOutEdges = [];
    for (let index = 1; index <= DESIGN_FAN_LIMIT + 1; index += 1) {
        fanOutGroups.push(module(`leaf-${index}`));
        fanOutEdges.push(edge('hub', `leaf-${index}`));
    }
    const fanOutIssues = byCode(doc(fanOutGroups, fanOutEdges), 'DESIGN-FAN');
    assert.strictEqual(fanOutIssues.length, 1, `one fan warning, got ${fanOutIssues.length}: ${fanOutIssues.map((i) => i.detail).join('; ')}`);
    assert.strictEqual(fanOutIssues[0].severity, 'warn');
    assert.strictEqual(fanOutIssues[0].where, 'group:hub');
    assert.ok(fanOutIssues[0].detail.includes('扇出 9'), fanOutIssues[0].detail);
    // At exactly the limit there is nothing to report.
    assert.deepStrictEqual(byCode(doc(fanOutGroups.slice(0, DESIGN_FAN_LIMIT), fanOutEdges.slice(0, DESIGN_FAN_LIMIT)), 'DESIGN-FAN'), []);
    const fanInGroups = [module('hub')];
    const fanInEdges = [];
    for (let index = 1; index <= DESIGN_FAN_LIMIT + 1; index += 1) {
        fanInGroups.push(module(`leaf-${index}`));
        fanInEdges.push(edge(`leaf-${index}`, 'hub'));
    }
    const fanInIssues = byCode(doc(fanInGroups, fanInEdges), 'DESIGN-FAN');
    assert.strictEqual(fanInIssues.length, 1, `one fan-in warning, got ${fanInIssues.length}`);
    assert.ok(fanInIssues[0].detail.includes('扇入 9'), fanInIssues[0].detail);
    console.log('ok - DESIGN-FAN warns above 8 distinct neighbours, both directions');

    // --- 4. completeness rules still work, and evidence maps are untouched ----------
    const incomplete = doc([module('mod-a', { description: undefined, interfaces: undefined, nonGoals: undefined })], []);
    const incompleteCodes = codes(incomplete);
    for (const code of ['DESIGN-NO-DUTY', 'DESIGN-NO-INTERFACE', 'DESIGN-NO-NONGOAL']) {
        assert.ok(incompleteCodes.includes(code), `expected ${code}`);
    }
    assert.ok(incompleteCodes.includes('DESIGN-ORPHAN'), 'an alone module is also an island');
    assert.deepStrictEqual(codes({ ...cycle, mode: undefined }), [], 'evidence maps (mode absent) are never judged by design rules');
    assert.deepStrictEqual(codes({ ...cycle, mode: 'evidence' }), []);
    assert.strictEqual(isDesignMode({ mode: 'design' }), true);
    assert.strictEqual(isDesignMode({ mode: 'evidence' }), false);

    // --- 5. the shared rule table documents every code -------------------------------
    const table = new Map(DESIGN_RULES.map((rule) => [rule.code, rule]));
    assert.strictEqual(DESIGN_CYCLE_MAX, 10);
    for (const code of ['DESIGN-CYCLE', 'DESIGN-ORPHAN', 'DESIGN-FAN']) {
        const rule = table.get(code);
        assert.ok(rule, `${code} is missing from DESIGN_RULES`);
        assert.strictEqual(rule.severity, 'warn', `${code} is documented as a warning`);
        assert.ok(rule.fix && rule.fix.length > 4, `${code} carries a fix line`);
    }
    // Every code the heuristic can emit is documented.
    for (const code of codes(cycle).concat(codes(islands), codes(doc(fanOutGroups, fanOutEdges)))) {
        assert.ok(table.has(code), `${code} is emitted but missing from DESIGN_RULES`);
    }
    console.log('ok - DESIGN_RULES documents the new codes and evidence maps stay exempt');

    console.log('OK design-quality: cycle/orphan/fan heuristics');
} finally {
    // no temp files: pure in-memory
}
