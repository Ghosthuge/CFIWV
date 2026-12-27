// Design-mode rules: a design map is allowed to exist before the code, but it must say
// what each module promises (interfaces/non-goals), what each block promises (contract),
// why each relationship exists (rationale), and it must not carry file:line evidence yet.
const assert = require('assert');

const { designIssues, DESIGN_RULES, isDesignMode } = require('../../src/core/designRules.ts');

const group = (patch) => ({ id: 'g', title: 'T', level: 2, members: [], ...patch });

const incomplete = {
    schema: 'cfiwv-groups/1',
    mode: 'design',
    nodes: ['function:src/a.ts:run'],
    symbols: { 'function:src/a.ts:run': { file: 'src/a.ts', line: 12 } },
    groups: [
        group({ id: 'mod-a', title: '模块甲', level: 2, layer: 'host' }),
        group({ id: 'g-run', title: '运行构件', level: 1, members: ['function:src/a.ts:run'] }),
    ],
    edges: [{ from: 'group:mod-a', to: 'group:mod-b' }],
};

try {
    const issues = designIssues(incomplete);
    const codes = issues.map((issue) => issue.code);
    for (const code of [
        'DESIGN-NO-DUTY',
        'DESIGN-NO-INTERFACE',
        'DESIGN-NO-NONGOAL',
        'DESIGN-NO-CONTRACT',
        'DESIGN-NO-RATIONALE',
        'DESIGN-HAS-EVIDENCE',
    ]) {
        assert.ok(codes.includes(code), `missing ${code}`);
    }
    const evidence = issues.find((issue) => issue.code === 'DESIGN-HAS-EVIDENCE');
    assert.strictEqual(evidence.severity, 'error', 'file:line in a design map is an error');
    assert.ok(/src\/a\.ts:12/.test(evidence.detail), evidence.detail);
    for (const issue of issues.filter((item) => item.code !== 'DESIGN-HAS-EVIDENCE')) {
        assert.strictEqual(issue.severity, 'warn', `${issue.code} should warn`);
    }

    // A fully written design map has nothing to say.
    const complete = {
        schema: 'cfiwv-groups/1',
        mode: 'design',
        nodes: [],
        symbols: {},
        groups: [
            group({
                id: 'mod-a',
                title: '模块甲',
                level: 2,
                layer: 'host',
                description: '接收命令并调度',
                interfaces: 'activate(context)',
                nonGoals: '不负责绘制',
            }),
            group({ id: 'g-run', title: '运行构件', level: 1, contract: '输入命令 -> 输出模型' }),
        ],
        edges: [{ from: 'group:mod-a', to: 'group:mod-b', rationale: '甲把模型交给乙' }],
    };
    assert.deepStrictEqual(designIssues(complete), []);

    // Evidence maps (the default) are never judged by design rules.
    const evidenceDoc = { ...incomplete, mode: undefined };
    assert.deepStrictEqual(designIssues(evidenceDoc), []);
    assert.deepStrictEqual(designIssues({ ...incomplete, mode: 'evidence' }), []);

    assert.strictEqual(isDesignMode({ mode: 'design' }), true);
    assert.strictEqual(isDesignMode({ mode: 'evidence' }), false);
    assert.strictEqual(isDesignMode({}), false);

    // Every emitted code must be documented in the shared rule table (CLI + docs read it).
    const table = new Map(DESIGN_RULES.map((rule) => [rule.code, rule]));
    assert.ok(table.size >= 6, `expected >= 6 rules, got ${table.size}`);
    for (const code of codes) {
        assert.ok(table.has(code), `${code} is emitted but missing from DESIGN_RULES`);
    }
    assert.strictEqual(table.get('DESIGN-HAS-EVIDENCE').severity, 'error');
    for (const rule of DESIGN_RULES) {
        assert.ok(rule.fix && rule.fix.length > 4, `${rule.code} needs a fix line`);
    }

    console.log('OK design-rules: 6 rules, warn/error split, complete map is clean, evidence maps exempt');
} finally {
    // no temp files: this test is pure in-memory
}
