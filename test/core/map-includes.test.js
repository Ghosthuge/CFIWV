// test/core/map-includes.test.js
// Main map + includable fragments: `.cfiwv/groups.yaml` may list `includes:` and pull
// `.cfiwv/maps/*.yaml` fragments into one merged canvas document. The merge is what the
// canvas and the checker see; every id is global (duplicates are errors), scenes stay in
// the main file, fragment `views` are merged by id, and a single-file map behaves exactly
// as before.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
    loadMapDoc,
    loadCanvasDoc,
    saveGroups,
    saveAnnotations,
    replaceCanvasDoc,
    updateAnnotation,
    addNode,
    removeNode,
    addEdge,
    updateEdge,
    removeEdge,
    renameGroup,
    moveNodeToGroup,
    createGroupInMap,
    deleteGroupInMap,
    updateGroupInMap,
    MapWriteError,
    FRAGMENT_SCHEMA,
} = require('../../src/core/groups.ts');
const yaml = require('js-yaml');
const { loadViews } = require('../../src/core/views.ts');
const { doctorMap } = require('../../src/core/mapDoctor.ts');

const REPO = path.resolve(__dirname, '..', '..');
const CHECKER = path.join(REPO, 'scripts', 'canvas-check.cjs');
const METRICS = path.join(REPO, 'scripts', 'canvas-metrics.cjs');
const MODEL_DUMP = path.join(REPO, 'scripts', 'canvas-model-dump.cjs');

// --- fixture helpers -------------------------------------------------------
const roots = [];
function makeRoot(prefix, files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    roots.push(root);
    fs.mkdirSync(path.join(root, '.cfiwv', 'maps'), { recursive: true });
    for (const [rel, text] of Object.entries(files)) {
        writeFile(root, rel, text);
    }
    return root;
}

function writeFile(root, rel, text) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
}

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/** Assert a write was refused as a MapWriteError (include boundary / broken includes). */
function expectWriteError(fn, pattern) {
    let thrown;
    try {
        fn();
    } catch (error) {
        thrown = error;
    }
    assert.ok(thrown instanceof MapWriteError, `expected MapWriteError, got ${thrown}`);
    if (pattern) {
        assert.match(thrown.message, pattern);
    }
    return thrown;
}

function runChecker(root) {
    try {
        const stdout = execFileSync(process.execPath, [CHECKER, '--root', root], {
            cwd: REPO,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { status: 0, output: stdout };
    } catch (error) {
        return { status: error.status || 1, output: `${error.stdout || ''}${error.stderr || ''}` };
    }
}

function codes(issues) {
    return issues.map((issue) => issue.code);
}

function checkerFailsWith(root, code) {
    const result = runChecker(root);
    assert.strictEqual(result.status, 1, `expected exit 1, got ${result.status}\n${result.output}`);
    assert.ok(result.output.includes(code), `expected ${code} in:\n${result.output}`);
    assert.ok(!result.output.includes('canvas map OK'), `a broken include must not print OK:\n${result.output}`);
}

function fragment(opts) {
    const lines = [`schema: ${FRAGMENT_SCHEMA}`];
    if (opts.id !== undefined) lines.push(`id: ${opts.id}`);
    if (opts.title) lines.push(`title: ${opts.title}`);
    if (opts.layer) lines.push(`layer: ${opts.layer}`);
    if (opts.owner) lines.push(`owner: ${opts.owner}`);
    if (opts.raw && opts.raw.length > 0) lines.push(...opts.raw);
    if (opts.nodes) {
        lines.push('nodes:');
        for (const node of opts.nodes) lines.push(`  - ${node}`);
    }
    if (opts.symbols) {
        lines.push('symbols:');
        for (const sym of opts.symbols) {
            lines.push(`  ${sym}:`);
            lines.push(`    label: ${sym.split(':').pop()}`);
            lines.push('    note: 负责一件事；失败返回空结果');
            lines.push('    file: src/mod.ts');
            lines.push('    line: 1');
            lines.push('    kind: function');
        }
    }
    if (opts.groups) {
        lines.push('groups:');
        for (const group of opts.groups) {
            lines.push(`  - id: ${group.id}`);
            lines.push(`    title: ${group.title}`);
            lines.push(`    level: ${group.level}`);
            if (group.layer) lines.push(`    layer: ${group.layer}`);
            if (group.description !== null) lines.push(`    description: ${group.description || '职责说明'}`);
            if (group.members && group.members.length > 0) {
                lines.push('    members:');
                for (const member of group.members) lines.push(`      - ${member}`);
            }
        }
    }
    if (opts.edges) {
        lines.push('edges:');
        for (const edge of opts.edges) {
            lines.push(`  - from: ${edge.from}`);
            lines.push(`    to: ${edge.to}`);
            if (edge.label) lines.push(`    label: ${edge.label}`);
        }
    }
    if (opts.views) {
        lines.push('views:');
        for (const view of opts.views) {
            lines.push(`  - id: ${view.id}`);
            lines.push(`    title: ${view.title}`);
            lines.push(`    level: ${view.level}`);
            lines.push(`    kind: ${view.kind}`);
            lines.push('    nodes:');
            for (const node of view.nodes) lines.push(`      - ${node}`);
        }
    }
    return `${lines.join('\n')}\n`;
}

const TASK_FILE = fragment({
    id: 'task',
    title: '任务生成',
    layer: 'feature',
    owner: 'agent-task',
    nodes: ['function:src/task.ts:create', 'function:src/task.ts:enqueue'],
    symbols: ['function:src/task.ts:create', 'function:src/task.ts:enqueue'],
    groups: [{
        id: 'g-task',
        title: '任务生成',
        level: 1,
        description: '把请求变成任务并排队',
        members: ['function:src/task.ts:create', 'function:src/task.ts:enqueue'],
    }],
    edges: [{ from: 'function:src/task.ts:create', to: 'function:src/task.ts:enqueue', label: '入队' }],
    views: [{ id: 'framework-task', title: '任务生成框架图', level: 2, kind: 'framework', nodes: ['group:g-core'] }],
});

const EVAL_FILE = fragment({
    id: 'eval',
    title: '结果评估',
    layer: 'feature',
    owner: 'agent-eval',
    nodes: ['function:src/eval.ts:score', 'function:src/eval.ts:report'],
    symbols: ['function:src/eval.ts:score', 'function:src/eval.ts:report'],
    groups: [{
        id: 'g-eval',
        title: '结果评估',
        level: 1,
        description: '打分并汇报',
        members: ['function:src/eval.ts:score', 'function:src/eval.ts:report'],
    }],
    edges: [{ from: 'function:src/eval.ts:score', to: 'function:src/eval.ts:report', label: '汇报' }],
    views: [{ id: 'framework-eval', title: '结果评估框架图', level: 2, kind: 'framework', nodes: ['group:g-core'] }],
});

// The main file only owns the L2 framework layer; the two module agents own a fragment
// each. This is the intended multi-agent shape: L2 references the fragments' global ids.
const MAIN_WITH_TWO = `schema: cfiwv-groups/1
summary: 主框架图加两个可 include 的子模块
includes:
  - maps/task.yaml
  - maps/eval.yaml
groups:
  - id: g-core
    title: 主框架
    level: 2
    layer: host
    description: 组合任务生成与结果评估
    members:
      - group:g-task
      - group:g-eval
edges:
  - from: group:g-task
    to: group:g-eval
    label: 交接
`;

// Write-boundary fixture: the main file owns g-main/mod-main and one node; the
// fragment owns g-task and another node. Every cross-boundary canvas edit in the
// sections below must be refused without touching either file.
const WRITE_MAIN = `schema: cfiwv-groups/1
summary: 写边界 fixture
includes:
  - maps/task.yaml
nodes:
  - function:src/main.ts:run
symbols:
  function:src/main.ts:run:
    label: 主入口
    note: 跑主流程；失败返回非零
    file: src/main.ts
    line: 1
    kind: function
groups:
  - id: g-main
    title: 主构件
    level: 1
    description: 主图自己的构件
    members:
      - function:src/main.ts:run
  - id: mod-main
    title: 主模块
    level: 2
    layer: host
    description: 主模块
    members:
      - group:g-main
edges:
  - from: function:src/main.ts:run
    to: group:g-task
    label: 触发
    rationale: 主入口触发任务生成
`;

const WRITE_TASK = fragment({
    id: 'task',
    title: '任务生成',
    layer: 'feature',
    owner: 'agent-task',
    nodes: ['function:src/task.ts:create'],
    symbols: ['function:src/task.ts:create'],
    groups: [{
        id: 'g-task',
        title: '任务生成',
        level: 1,
        description: '生成任务',
        members: ['function:src/task.ts:create'],
    }],
    edges: [{ from: 'function:src/task.ts:create', to: 'group:g-task', label: '属于' }],
});

function writeBoundaryRoot(prefix = 'cfiwv-writes-') {
    return makeRoot(prefix, {
        '.cfiwv/groups.yaml': WRITE_MAIN,
        '.cfiwv/maps/task.yaml': WRITE_TASK,
    });
}

try {
    // --- 1. merge: 2 fragments into one document (nodes/groups/edges/views counted) ----
    {
        const root = makeRoot('cfiwv-includes-merge-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
            '.cfiwv/maps/eval.yaml': EVAL_FILE,
        });
        const loaded = loadMapDoc(root);
        assert.deepStrictEqual(loaded.errors, [], JSON.stringify(loaded.errors));
        assert.strictEqual(loaded.doc.nodes.length, 4, '2 nodes per fragment');
        assert.strictEqual(loaded.doc.groups.length, 3, '2 fragment L1 + 1 main L2');
        assert.strictEqual(loaded.doc.edges.length, 3, '2 intra-fragment edges + 1 cross edge');
        assert.strictEqual(loaded.fragments.length, 2);
        assert.deepStrictEqual(loaded.fragments.map((entry) => entry.id), ['task', 'eval']);
        assert.deepStrictEqual(loaded.fragments.map((entry) => entry.owner), ['agent-task', 'agent-eval']);
        assert.deepStrictEqual(loaded.sources.includes, ['.cfiwv/maps/task.yaml', '.cfiwv/maps/eval.yaml']);
        // Provenance: every symbol can be traced back to the file that declared it.
        assert.strictEqual(loaded.sources.nodes['function:src/task.ts:create'], '.cfiwv/maps/task.yaml');
        assert.strictEqual(loaded.sources.symbols['function:src/eval.ts:score'], '.cfiwv/maps/eval.yaml');
        assert.strictEqual(loaded.sources.groups['g-task'], '.cfiwv/maps/task.yaml');
        assert.strictEqual(loaded.sources.groups['g-core'], '.cfiwv/groups.yaml');
        assert.strictEqual(loaded.sources.edges['function:src/task.ts:create\u0000function:src/task.ts:enqueue'], '.cfiwv/maps/task.yaml');
        // The merged document is what the checker validates.
        const result = runChecker(root);
        assert.strictEqual(result.status, 0, result.output);
        assert.ok(result.output.includes('canvas map OK'), result.output);
        assert.ok(result.output.includes('includes 2 fragment(s)'), result.output);
        assert.ok(result.output.includes('.cfiwv/maps/task.yaml'), result.output);
        assert.ok(result.output.includes('owner agent-eval'), result.output);
        console.log('ok - 2 fragments merge into one validated map with source provenance');
    }

    // --- 2. fragment views are merged by id (dedupe + conflict) -----------------------
    {
        const root = makeRoot('cfiwv-includes-views-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
            '.cfiwv/maps/eval.yaml': EVAL_FILE,
        });
        const loadedViews = loadViews(root);
        const doc = loadedViews.doc;
        assert.ok(doc && Array.isArray(doc.views), JSON.stringify(doc));
        assert.strictEqual(doc.views.length, 2, 'one view per fragment, no views.yaml needed');
        assert.deepStrictEqual(loadedViews.issues || [], []);

        // The same id/definition twice is deduped (not an error)...
        const dup = makeRoot('cfiwv-includes-views-dedupe-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
            '.cfiwv/maps/eval.yaml': EVAL_FILE
                .replace('id: framework-eval', 'id: framework-task')
                .replace('title: 结果评估框架图', 'title: 任务生成框架图'),
        });
        // ...but changing the nodes of the same id is a conflict.
        const conflictText = EVAL_FILE.replace('id: framework-eval', 'id: framework-task').replace(
            '      - group:g-core',
            '      - group:g-eval',
        );
        const conflict = makeRoot('cfiwv-includes-views-conflict-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
            '.cfiwv/maps/eval.yaml': conflictText,
        });
        const dupLoaded = loadMapDoc(dup);
        assert.deepStrictEqual(dupLoaded.errors, [], JSON.stringify(dupLoaded.errors));
        assert.strictEqual(dupLoaded.fragmentViews.length, 1, 'identical view id deduped');
        assert.strictEqual(loadViews(dup).doc.views.length, 1, 'only one unique id survives');
        const conflictLoaded = loadMapDoc(conflict);
        assert.ok(codes(conflictLoaded.errors).includes('INCLUDE-DUPLICATE'), JSON.stringify(conflictLoaded.errors));
        checkerFailsWith(conflict, 'INCLUDE-DUPLICATE');

        // views.yaml owns the same id: identical definition dedupes, a different one
        // is reported as a VIEW-DUP-ID error issue (the views file wins).
        writeFile(dup, '.cfiwv/views.yaml', `schema: cfiwv-views/1
views:
  - id: framework-task
    title: 任务生成框架图
    level: 2
    kind: framework
    nodes:
      - group:g-core
`);
        const sameAsFile = loadViews(dup);
        assert.deepStrictEqual(sameAsFile.issues || [], []);
        assert.strictEqual(sameAsFile.doc.views.length, 1, 'the fragment copy is deduped into views.yaml');
        writeFile(dup, '.cfiwv/views.yaml', `schema: cfiwv-views/1
views:
  - id: framework-task
    title: 任务生成框架图
    level: 2
    kind: framework
    nodes:
      - group:g-task
`);
        const fileConflict = loadViews(dup);
        assert.ok(
            (fileConflict.issues || []).some((issue) => issue.code === 'VIEW-DUP-ID' && issue.severity === 'error'),
            JSON.stringify(fileConflict.issues),
        );
        console.log('ok - fragment views merge by id, identical defs dedupe, conflicts error');
    }

    // --- 3. missing include -----------------------------------------------------------
    {
        const root = makeRoot('cfiwv-includes-missing-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE, // eval.yaml intentionally absent
        });
        const loaded = loadMapDoc(root);
        assert.ok(codes(loaded.errors).includes('INCLUDE-MISSING'), JSON.stringify(loaded.errors));
        checkerFailsWith(root, 'INCLUDE-MISSING');
        const report = doctorMap(root);
        assert.ok(report.issues.some((issue) => issue.code === 'INCLUDE-MISSING' && issue.severity === 'error'));
        console.log('ok - missing fragment fails INCLUDE-MISSING (checker + doctor)');
    }

    // --- 4. include cycle -------------------------------------------------------------
    {
        const root = makeRoot('cfiwv-includes-cycle-', {
            '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: 环
includes:
  - maps/a.yaml
groups:
  - id: g-core
    title: 主框架
    level: 2
    layer: host
    description: 主框架模块
`,
            '.cfiwv/maps/a.yaml': fragment({ id: 'a', raw: ['includes:', '  - maps/b.yaml'] }),
            '.cfiwv/maps/b.yaml': fragment({ id: 'b', raw: ['includes:', '  - maps/a.yaml'] }),
        });
        const loaded = loadMapDoc(root);
        assert.ok(codes(loaded.errors).includes('INCLUDE-CYCLE'), JSON.stringify(loaded.errors));
        checkerFailsWith(root, 'INCLUDE-CYCLE');
        const report = doctorMap(root);
        assert.ok(report.issues.some((issue) => issue.code === 'INCLUDE-CYCLE' && issue.severity === 'error'));
        console.log('ok - include cycle fails INCLUDE-CYCLE (checker + doctor)');
    }

    // --- 5. duplicate ids across the merge -------------------------------------------
    {
        // Same group id in two fragments.
        const groupDup = makeRoot('cfiwv-includes-dup-group-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
            '.cfiwv/maps/eval.yaml': EVAL_FILE.replace('id: g-eval', 'id: g-task'),
        });
        assert.ok(codes(loadMapDoc(groupDup).errors).includes('INCLUDE-DUPLICATE'));
        checkerFailsWith(groupDup, 'INCLUDE-DUPLICATE');
        assert.ok(
            doctorMap(groupDup).issues.some((issue) => issue.code === 'INCLUDE-DUPLICATE' && issue.severity === 'error'),
        );

        // Same node/symbol id in two fragments.
        const nodeDup = makeRoot('cfiwv-includes-dup-node-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
            '.cfiwv/maps/eval.yaml': EVAL_FILE.replace('function:src/eval.ts:score', 'function:src/task.ts:create'),
        });
        assert.ok(codes(loadMapDoc(nodeDup).errors).includes('INCLUDE-DUPLICATE'));
        console.log('ok - duplicate group/node ids across fragments fail INCLUDE-DUPLICATE');
    }

    // --- 6. dangling edge endpoint after the merge ------------------------------------
    {
        const root = makeRoot('cfiwv-includes-dangling-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
            '.cfiwv/maps/eval.yaml': EVAL_FILE.replace(
                'from: function:src/eval.ts:score',
                'from: function:src/gone.ts:missing',
            ),
        });
        const loaded = loadMapDoc(root);
        assert.deepStrictEqual(loaded.errors, [], JSON.stringify(loaded.errors));
        assert.ok(
            loaded.doc.edges.some((edge) => edge.from === 'function:src/gone.ts:missing'),
            'the merged doc keeps the drawn edge so the checker can report it',
        );
        checkerFailsWith(root, 'EDGE-ENDPOINT');
        const report = doctorMap(root);
        assert.ok(report.issues.some((issue) => issue.code === 'EDGE-UNKNOWN-END'));
        console.log('ok - dangling merged edge fails EDGE-ENDPOINT in the checker');
    }

    // --- 7. include depth limit (8) ---------------------------------------------------
    {
        const files = {
            '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: 深链
includes:
  - maps/a1.yaml
groups:
  - id: g-core
    title: 主框架
    level: 2
    layer: host
    description: 主框架模块
`,
        };
        for (let i = 1; i <= 9; i += 1) {
            files[`.cfiwv/maps/a${i}.yaml`] = fragment({
                id: `a${i}`,
                raw: i < 9 ? ['includes:', `  - maps/a${i + 1}.yaml`] : [],
            });
        }
        const root = makeRoot('cfiwv-includes-depth-', files);
        const loaded = loadMapDoc(root);
        assert.ok(codes(loaded.errors).includes('INCLUDE-DEPTH'), JSON.stringify(loaded.errors));
        assert.strictEqual(loaded.fragments.length, 8, 'depth 1..8 load; depth 9 is refused');
        checkerFailsWith(root, 'INCLUDE-DEPTH');
        console.log('ok - include depth above 8 fails INCLUDE-DEPTH');
    }

    // --- 8. illegal include paths -----------------------------------------------------
    {
        for (const bad of ['../outside.yaml', '/abs/maps/x.yaml', 'x.yaml', 'maps/../../x.yaml', 'maps\\task.yaml']) {
            const root = makeRoot('cfiwv-includes-path-', {
                '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: 非法路径
includes:
  - ${bad}
groups:
  - id: g-core
    title: 主框架
    level: 2
    layer: host
    description: 主框架模块
`,
            });
            const loaded = loadMapDoc(root);
            assert.ok(codes(loaded.errors).includes('INCLUDE-PATH'), `${bad}: ${JSON.stringify(loaded.errors)}`);
        }
        console.log('ok - absolute / .. / outside-maps / backslash include paths fail INCLUDE-PATH');
    }

    // --- 9. fragment schema: scenes are not allowed in a fragment --------------------
    {
        const withScenes = `${TASK_FILE}scenes:
  - id: cross
    title: 跨模块场景
`;
        const root = makeRoot('cfiwv-includes-scenes-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': withScenes,
            '.cfiwv/maps/eval.yaml': EVAL_FILE,
        });
        assert.ok(codes(loadMapDoc(root).errors).includes('FRAGMENT-SCENES'));
        checkerFailsWith(root, 'FRAGMENT-SCENES');
        console.log('ok - scenes in a fragment fail FRAGMENT-SCENES');
    }

    // --- 9b. unparsable fragment -------------------------------------------------------
    {
        const root = makeRoot('cfiwv-includes-parse-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': 'schema: cfiwv-fragment/1\nid: task\nnodes: [broken\n',
            '.cfiwv/maps/eval.yaml': EVAL_FILE,
        });
        assert.ok(codes(loadMapDoc(root).errors).includes('INCLUDE-PARSE'));
        checkerFailsWith(root, 'INCLUDE-PARSE');
        console.log('ok - an unparsable fragment fails INCLUDE-PARSE');
    }

    // --- 10. non-fragment maps/*.yaml (wrong schema) is an error ---------------------
    {
        const root = makeRoot('cfiwv-includes-schema-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE.replace(`schema: ${FRAGMENT_SCHEMA}`, 'schema: cfiwv-groups/1'),
            '.cfiwv/maps/eval.yaml': EVAL_FILE,
        });
        assert.ok(codes(loadMapDoc(root).errors).includes('FRAGMENT-SCHEMA'));
        checkerFailsWith(root, 'FRAGMENT-SCHEMA');
        console.log('ok - a maps/*.yaml without cfiwv-fragment/1 fails FRAGMENT-SCHEMA');
    }

    // --- 11. fragment `layer` is the default band of its L2 modules ------------------
    {
        const withModule = fragment({
            id: 'task',
            layer: 'feature',
            nodes: ['function:src/task.ts:create'],
            symbols: ['function:src/task.ts:create'],
            groups: [
                { id: 'g-task', title: '任务生成', level: 1, description: '生成任务', members: ['function:src/task.ts:create'] },
                { id: 'mod-task', title: '任务模块', level: 2, description: '任务子系统', members: ['group:g-task'] },
            ],
        });
        const root = makeRoot('cfiwv-includes-layer-', {
            '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: layer 继承
includes:
  - maps/task.yaml
`,
            '.cfiwv/maps/task.yaml': withModule,
        });
        const loaded = loadMapDoc(root);
        assert.deepStrictEqual(loaded.errors, [], JSON.stringify(loaded.errors));
        const module = loaded.doc.groups.find((group) => group.id === 'mod-task');
        assert.strictEqual(module.layer, 'feature', 'fragment layer fills an L2 group without layer');
        const result = runChecker(root);
        assert.strictEqual(result.status, 0, result.output);
        assert.ok(!result.output.includes('LAYER-MISSING'), result.output);
        console.log('ok - fragment layer is inherited by its L2 groups (no LAYER-MISSING)');
    }

    // --- 12. single-file map stays byte-for-byte the old behaviour -------------------
    {
        const root = makeRoot('cfiwv-includes-single-', {
            '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: 单文件老图
nodes:
  - function:src/a.ts:run
symbols:
  function:src/a.ts:run:
    label: 运行
    note: 跑起来；失败返回非零
    file: src/a.ts
    line: 1
    kind: function
groups:
  - id: g-run
    title: 运行
    level: 1
    description: 运行入口
    members:
      - function:src/a.ts:run
  - id: g-core
    title: 核心
    level: 2
    layer: host
    description: 核心模块
    members:
      - group:g-run
`,
        });
        const loaded = loadMapDoc(root);
        assert.deepStrictEqual(loaded.errors, [], JSON.stringify(loaded.errors));
        assert.strictEqual(loaded.fragments.length, 0);
        assert.deepStrictEqual(loaded.sources.includes, []);
        assert.strictEqual(loaded.sources.main, '.cfiwv/groups.yaml');
        assert.strictEqual(loaded.doc.nodes.length, 1);
        assert.strictEqual(loaded.doc.groups.length, 2);
        const result = runChecker(root);
        assert.strictEqual(result.status, 0, result.output);
        assert.ok(!result.output.includes('includes '), 'a single-file map must not print an includes receipt');
        console.log('ok - no includes: merged doc equals the single-file doc and the old receipt');
    }

    // --- 13. doctor reports fragments and the include error codes -------------------
    {
        const root = makeRoot('cfiwv-includes-doctor-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
            '.cfiwv/maps/eval.yaml': EVAL_FILE,
        });
        const report = doctorMap(root);
        assert.strictEqual(report.groups, 3);
        assert.strictEqual(report.edges, 3);
        assert.strictEqual(report.fragments.length, 2);
        assert.strictEqual(report.fragments[0].file, '.cfiwv/maps/task.yaml');
        assert.deepStrictEqual(report.issues.filter((issue) => issue.severity === 'error'), []);
        console.log('ok - doctor reports merged counts and fragment sources');
    }

    // --- 14. MF1: canvas writes cannot cross the include boundary --------------------
    {
        const root = writeBoundaryRoot('cfiwv-writes-boundary-');
        const mainBefore = read(root, '.cfiwv/groups.yaml');
        const fragmentBefore = read(root, '.cfiwv/maps/task.yaml');
        const loaded = loadMapDoc(root);
        assert.deepStrictEqual(loaded.errors, [], JSON.stringify(loaded.errors));

        // Moving a main-file node into a fragment group must be refused before any write.
        expectWriteError(() => moveNodeToGroup(root, 'function:src/main.ts:run', 'g-task'), /fragment/);
        // Moving a fragment node into a main group must be refused too.
        expectWriteError(() => moveNodeToGroup(root, 'function:src/task.ts:create', 'g-main'), /fragment/);
        // A group built from fragment symbols would create a second L1 owner: refused.
        const created = createGroupInMap(root, loaded.doc.groups, { members: ['function:src/task.ts:create'] });
        assert.strictEqual(created.group, undefined);
        assert.match(created.reason || '', /fragment/);
        // Deleting / editing a fragment-owned group is refused with a reason (not a silent no-op).
        assert.match(deleteGroupInMap(root, loaded.doc.groups, 'g-task').reason || '', /fragment/);
        assert.match(updateGroupInMap(root, loaded.doc.groups, 'g-task', { title: 'x' }).reason || '', /fragment/);
        // Annotations / attach / detach of a fragment-owned symbol are refused.
        expectWriteError(() => updateAnnotation(root, 'function:src/task.ts:create', { label: 'x' }), /fragment/);
        expectWriteError(() => addNode(root, 'function:src/task.ts:create'), /fragment/);
        expectWriteError(() => removeNode(root, 'function:src/task.ts:create'), /fragment/);
        // An edge declared by the fragment is refused for add/update/remove.
        expectWriteError(() => addEdge(root, { from: 'function:src/task.ts:create', to: 'group:g-task' }), /fragment/);
        expectWriteError(() => updateEdge(root, 'function:src/task.ts:create', 'group:g-task', { label: 'x' }), /fragment/);
        expectWriteError(() => removeEdge(root, 'function:src/task.ts:create', 'group:g-task'), /fragment/);
        // Renaming a fragment-owned group is refused (fragment references would dangle).
        expectWriteError(() => renameGroup(root, 'g-task', 'g-task2'), /fragment/);

        // No refused write may have touched either file: the old bugs deleted g-main and
        // left a dangling group: reference in the main file.
        assert.strictEqual(read(root, '.cfiwv/groups.yaml'), mainBefore, 'groups.yaml must be untouched after refused writes');
        assert.strictEqual(read(root, '.cfiwv/maps/task.yaml'), fragmentBefore, 'fragment file must be untouched');
        assert.deepStrictEqual(loadMapDoc(root).errors, [], 'refused writes must not corrupt the composition');
        assert.strictEqual(loadMapDoc(root).doc.groups.length, 3);
        console.log('ok - MF1: cross-boundary canvas writes are refused and files stay untouched');
    }

    // --- 15. normal save: main-only edits land in groups.yaml, fragment untouched ----
    {
        const root = writeBoundaryRoot('cfiwv-writes-normal-');
        const loaded = loadMapDoc(root);
        const fragmentBefore = read(root, '.cfiwv/maps/task.yaml');

        const edited = updateGroupInMap(root, loaded.doc.groups, 'g-main', { title: '主构件（改名）' });
        assert.strictEqual(edited.reason, undefined);
        saveGroups(root, edited.groups, { sources: loaded.doc.mapSources });
        const text = read(root, '.cfiwv/groups.yaml');
        const parsed = yaml.load(text);
        assert.deepStrictEqual(parsed.includes, ['maps/task.yaml'], 'includes must survive a save');
        assert.strictEqual(parsed.summary, '写边界 fixture', 'summary must survive a save');
        assert.strictEqual(parsed.edges.length, 1, 'edges must survive a save');
        assert.deepStrictEqual(parsed.groups.map((group) => group.id), ['g-main', 'mod-main']);
        assert.ok(parsed.groups.find((group) => group.id === 'g-main').title.includes('改名'));
        assert.strictEqual(read(root, '.cfiwv/maps/task.yaml'), fragmentBefore, 'fragment file must stay byte-identical');

        // A main-file annotation edit stays in the main file too.
        updateAnnotation(root, 'function:src/main.ts:run', { label: '主入口2' });
        const after = yaml.load(read(root, '.cfiwv/groups.yaml'));
        assert.strictEqual(after.symbols['function:src/main.ts:run'].label, '主入口2');
        assert.ok(!Object.keys(after.symbols).includes('function:src/task.ts:create'), 'fragment symbol must not be copied');
        assert.strictEqual(read(root, '.cfiwv/maps/task.yaml'), fragmentBefore, 'fragment file must stay byte-identical');
        console.log('ok - normal saves keep includes/summary/edges and never touch fragment files');
    }

    // --- 16. MF2: a fragment disappearing mid-edit cannot leak content into groups.yaml
    {
        const root = writeBoundaryRoot('cfiwv-writes-broken-');
        const loaded = loadMapDoc(root);
        const fragmentText = read(root, '.cfiwv/maps/task.yaml');
        fs.rmSync(path.join(root, '.cfiwv', 'maps', 'task.yaml'));

        // The snapshot captured at load time still decides what the main file owns.
        saveGroups(root, loaded.doc.groups, { sources: loaded.doc.mapSources });
        const parsed = yaml.load(read(root, '.cfiwv/groups.yaml'));
        assert.deepStrictEqual(parsed.groups.map((group) => group.id), ['g-main', 'mod-main']);
        assert.deepStrictEqual(parsed.includes, ['maps/task.yaml'], 'includes must be preserved even when the fragment is gone');

        // Annotations: fragment-owned symbols stay out of the main file too.
        saveAnnotations(
            root,
            { ...loaded.doc.symbols, 'function:src/task.ts:create': { label: 'frag', note: 'x', file: 'src/task.ts' } },
            { sources: loaded.doc.mapSources },
        );
        const withSymbols = yaml.load(read(root, '.cfiwv/groups.yaml'));
        assert.deepStrictEqual(Object.keys(withSymbols.symbols), ['function:src/main.ts:run']);

        // replaceCanvasDoc with the stale snapshot must not copy fragment nodes/groups.
        const snapshot = JSON.parse(JSON.stringify(loaded.doc));
        replaceCanvasDoc(root, snapshot);
        const restored = yaml.load(read(root, '.cfiwv/groups.yaml'));
        assert.ok(!restored.groups.some((group) => group.id === 'g-task'));
        assert.deepStrictEqual(restored.nodes, ['function:src/main.ts:run']);
        assert.ok(!read(root, '.cfiwv/groups.yaml').includes('src/task.ts:create'));

        // Without a load-time snapshot, a broken composition refuses the write outright.
        expectWriteError(() => saveGroups(root, loaded.doc.groups), /include 组合已坏/);
        expectWriteError(() => replaceCanvasDoc(root, { ...snapshot, mapSources: undefined }), /include 组合已坏/);

        // Restoring the fragment heals the map without duplicate ids.
        writeFile(root, '.cfiwv/maps/task.yaml', fragmentText);
        const healed = loadMapDoc(root);
        assert.deepStrictEqual(healed.errors, [], JSON.stringify(healed.errors));
        assert.strictEqual(healed.doc.groups.length, 3);
        console.log('ok - MF2: broken include refuses writes / never copies fragment content');
    }

    // --- 17. loader hardening: same-file duplicates, duplicate edges, symlink escape --
    {
        // The same node twice inside one fragment is an authoring error, not silent dedupe.
        const dupNodes = makeRoot('cfiwv-includes-dup-samefile-', {
            '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: 同文件重复
includes:
  - maps/dup.yaml
`,
            '.cfiwv/maps/dup.yaml': fragment({
                id: 'dup',
                nodes: ['function:src/x.ts:a', 'function:src/x.ts:a'],
                symbols: ['function:src/x.ts:a'],
            }),
        });
        assert.ok(codes(loadMapDoc(dupNodes).errors).includes('INCLUDE-DUPLICATE'));
        assert.strictEqual(runChecker(dupNodes).status, 1);

        // The same from->to edge in two files merges to one but is reported as a warning.
        const dupEdge = writeBoundaryRoot('cfiwv-includes-dup-edge-');
        writeFile(
            dupEdge,
            '.cfiwv/maps/task.yaml',
            `${WRITE_TASK}  - from: function:src/main.ts:run
    to: group:g-task
    label: 重复
`,
        );
        const dupEdgeLoaded = loadMapDoc(dupEdge);
        assert.deepStrictEqual(dupEdgeLoaded.errors, [], JSON.stringify(dupEdgeLoaded.errors));
        assert.ok(codes(dupEdgeLoaded.warnings).includes('INCLUDE-DUP-EDGE'), JSON.stringify(dupEdgeLoaded.warnings));
        assert.strictEqual(dupEdgeLoaded.doc.edges.length, 2, 'the duplicate edge is merged into one');
        const dupEdgeCheck = runChecker(dupEdge);
        assert.strictEqual(dupEdgeCheck.status, 0, dupEdgeCheck.output);
        assert.ok(dupEdgeCheck.output.includes('WARN INCLUDE-DUP-EDGE'), dupEdgeCheck.output);
        assert.ok(
            doctorMap(dupEdge).issues.some((issue) => issue.code === 'INCLUDE-DUP-EDGE' && issue.severity === 'warn'),
            'doctor reports the merged duplicate edge as a warning',
        );

        // A symlink inside maps/ that points outside .cfiwv/ must not be merged.
        const linkRoot = makeRoot('cfiwv-includes-symlink-', {
            '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: symlink
includes:
  - maps/link.yaml
`,
        });
        writeFile(
            linkRoot,
            'outside.yaml',
            fragment({ id: 'evil', nodes: ['function:src/evil.ts:x'], symbols: ['function:src/evil.ts:x'] }),
        );
        fs.symlinkSync('../../outside.yaml', path.join(linkRoot, '.cfiwv', 'maps', 'link.yaml'));
        const linked = loadMapDoc(linkRoot);
        assert.ok(codes(linked.errors).includes('INCLUDE-PATH'), JSON.stringify(linked.errors));
        assert.ok(!linked.fragments.some((entry) => entry.id === 'evil'));
        checkerFailsWith(linkRoot, 'INCLUDE-PATH');

        // The default fragment id comes from the file stem: dotted names must set `id:`.
        const dotted = makeRoot('cfiwv-includes-dotted-', {
            '.cfiwv/groups.yaml': `schema: cfiwv-groups/1
summary: dotted
includes:
  - maps/task.v2.yaml
`,
            '.cfiwv/maps/task.v2.yaml': fragment({ nodes: ['function:src/x.ts:a'], symbols: ['function:src/x.ts:a'] }),
        });
        assert.ok(codes(loadMapDoc(dotted).errors).includes('FRAGMENT-SCHEMA'));
        console.log('ok - loader hardening: same-file dup, duplicate-edge warning, symlink escape, dotted stem');
    }

    // --- 18. MF3: include-mode acceptance scripts read the merged map ----------------
    {
        const example = path.join(REPO, 'skills', 'cfiwv-architecture', 'examples', 'includes');
        const root = makeRoot('cfiwv-includes-metrics-', {});
        fs.copyFileSync(path.join(example, 'groups.yaml'), path.join(root, '.cfiwv', 'groups.yaml'));
        fs.mkdirSync(path.join(root, '.cfiwv', 'maps'), { recursive: true });
        for (const name of ['task.yaml', 'eval.yaml']) {
            fs.copyFileSync(path.join(example, 'maps', name), path.join(root, '.cfiwv', 'maps', name));
        }
        const merged = loadMapDoc(root);
        assert.deepStrictEqual(merged.errors, [], JSON.stringify(merged.errors));

        const metrics = execFileSync(process.execPath, [METRICS, '--root', root, '--level', '2'], {
            cwd: REPO,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        assert.match(metrics, /nodes 2/, metrics);
        assert.match(metrics, /bands 2/, metrics);

        const dumpFile = path.join(root, 'model-l0.json');
        execFileSync(process.execPath, [MODEL_DUMP, '--root', root, '--level', '0', '--out', dumpFile], {
            cwd: REPO,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const model = JSON.parse(fs.readFileSync(dumpFile, 'utf8'));
        // L0 is the code layer: the merged doc's group edge (mod-task -> mod-eval) belongs to
        // L1/L2 and must not become placeholder L0 nodes — only code-symbol endpoints count.
        const expectedNodes = new Set([
            ...merged.doc.nodes,
            ...merged.doc.edges.flatMap((edge) => [edge.from, edge.to]).filter((sym) => !sym.startsWith('group:')),
        ]).size;
        assert.strictEqual(model.nodes.length, expectedNodes, 'model-dump must see the merged L0 code nodes (group endpoints stay out)');
        const l0Edges = merged.doc.edges.filter((edge) => !edge.from.startsWith('group:') && !edge.to.startsWith('group:'));
        assert.strictEqual(model.edges.length, l0Edges.length, 'L0 draws the symbol edges only');
        assert.strictEqual(model.summary, merged.doc.summary);

        // A broken composition must make both scripts fail instead of measuring a partial map.
        const broken = makeRoot('cfiwv-includes-metrics-bad-', {
            '.cfiwv/groups.yaml': MAIN_WITH_TWO,
            '.cfiwv/maps/task.yaml': TASK_FILE,
        });
        for (const [script, extra] of [[METRICS, ['--level', '2']], [MODEL_DUMP, ['--level', '0', '--out', path.join(broken, 'm.json')]]]) {
            let refused = false;
            try {
                execFileSync(process.execPath, [script, '--root', broken, ...extra], {
                    cwd: REPO,
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
            } catch (error) {
                refused = true;
                assert.strictEqual(error.status, 1, `expected exit 1 from ${path.basename(script)}`);
                assert.match(String(error.stderr), /include 组合/);
            }
            assert.ok(refused, `${path.basename(script)} must fail on a broken include`);
        }
        console.log('ok - MF3: canvas-metrics / canvas-model-dump read the merged include map');
    }
} finally {
    for (const root of roots) {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

console.log('OK map-includes');
