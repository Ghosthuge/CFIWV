#!/usr/bin/env node
// canvas-map-diff.cjs
// 对比两份 .cfiwv/groups.yaml：L2/L1/L0/边的数量变化 + 符号/组/节点/边的增删改。
//
//   node scripts/canvas-map-diff.cjs <old.yaml> <new.yaml>
//   node scripts/canvas-map-diff.cjs --help
//
// 只报告，不判对错。退出码：0 完成（有无差异都是 0）；2 参数/文件不可读/解析失败。
// 依赖 js-yaml（从本脚本所在仓库的 node_modules 解析）。
'use strict';

const fs = require('fs');
const path = require('path');

function usage() {
    console.log(`canvas-map-diff — 两份 groups.yaml 的结构 diff

用法:
  node scripts/canvas-map-diff.cjs <old.yaml> <new.yaml>
  node scripts/canvas-map-diff.cjs --help

输出:
  - L2 模块 / L1 构件 / L0 节点 / 边的数量变化
  - symbols（按 id）、groups（按 id）、nodes（按 id）、edges（按 from -> to）的增 / 删 / 改
  - 每处改动只列字段名，不打印整段 YAML

用途:
  回改前后留档：node scripts/canvas-map-diff.cjs .cfiwv/groups.yaml.bak .cfiwv/groups.yaml | tee .cfiwv/diff-1.txt

退出码: 0 完成（有差异也是 0，只报告）；2 参数/文件不可读/解析失败。`);
}

function loadYaml() {
    try {
        return require('js-yaml');
    } catch {
        /* fall through to repo-local node_modules */
    }
    try {
        return require(path.join(__dirname, '..', 'node_modules', 'js-yaml'));
    } catch {
        console.error('canvas-map-diff: 找不到 js-yaml（请在插件仓内运行，或安装 node_modules）');
        process.exit(2);
    }
}

const yaml = loadYaml();

const REPO = path.resolve(__dirname, '..');

/**
 * `$name` -> symbol id, expanded in the raw text before parsing.
 *
 * Without this a map written with aliases and the same map written by a tool (which
 * always emits full ids) diff as "every id changed" — pure noise. Both sides are
 * expanded, each with the table of the workspace that owns the file.
 */
let aliasApi;
try {
    const esbuild = require(path.join(REPO, 'node_modules', 'esbuild'));
    require.extensions['.ts'] = (module, filename) => {
        const { code } = esbuild.transformSync(fs.readFileSync(filename, 'utf8'), {
            loader: 'ts',
            format: 'cjs',
            target: 'node18',
            sourcefile: filename,
        });
        module._compile(code, filename);
    };
    aliasApi = require(path.join(REPO, 'src', 'core', 'alias.ts'));
} catch (error) {
    const message = error && error.message ? String(error.message).split('\n')[0] : String(error);
    console.error(`canvas-map-diff: 没能加载 src/core/alias.ts（${message}）；本次不展开 $name 别名（别名会被报成差异）`);
}

/** Files whose text was alias-expanded, with how many names the table had. */
const expandedFiles = [];

function expandAliasesInText(file, text) {
    if (!aliasApi) {
        return text;
    }
    const root = aliasApi.rootOfCfiwvFile(file);
    if (!root) {
        return text;
    }
    const { table, issues } = aliasApi.loadAliases(root);
    for (const issue of issues || []) {
        if (issue && issue.severity === 'error') {
            console.error(`canvas-map-diff: ${issue.code}: ${issue.detail}`);
        }
    }
    if (!table || table.size === 0) {
        return text;
    }
    expandedFiles.push({ file, names: table.size });
    return aliasApi.expandAliasesInText(text, table);
}

function parseArgs(argv) {
    const positional = [];
    for (const arg of argv) {
        if (arg === '--help' || arg === '-h') return { help: true, positional: [] };
        if (arg.startsWith('--')) {
            console.error(`canvas-map-diff: 未知参数 ${arg}`);
            console.error('提示: 用 --help 看用法');
            process.exit(2);
        }
        positional.push(arg);
    }
    return { help: false, positional };
}

function readDoc(file) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        console.error(`canvas-map-diff: 读不到 ${file}（${error.code || error.message}）`);
        process.exit(2);
    }
    let doc;
    try {
        doc = yaml.load(expandAliasesInText(file, text));
    } catch (error) {
        console.error(`canvas-map-diff: ${file} 不是合法 YAML（${error.message}）`);
        process.exit(2);
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        console.error(`canvas-map-diff: ${file} 顶层不是映射（不是 groups.yaml 吗）`);
        process.exit(2);
    }
    return doc;
}

function normalize(doc) {
    const groups = Array.isArray(doc.groups) ? doc.groups.filter((group) => group && group.id) : [];
    const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
    const edges = Array.isArray(doc.edges) ? doc.edges.filter((edge) => edge && typeof edge === 'object') : [];
    const symbols = doc.symbols && typeof doc.symbols === 'object' && !Array.isArray(doc.symbols) ? doc.symbols : {};
    return {
        summary: typeof doc.summary === 'string' ? doc.summary.trim() : '',
        groups,
        nodes,
        edges,
        symbols,
        counts: {
            L2: groups.filter((group) => group.level === 2).length,
            L1: groups.filter((group) => group.level === 1).length,
            L0: nodes.length,
            EDGE: edges.length,
        },
    };
}

const SIGN = (value) => (value > 0 ? `+${value}` : value < 0 ? `${value}` : '0');

function diffFields(oldObj, newObj, fields) {
    const changed = [];
    for (const field of fields) {
        const before = oldObj[field];
        const after = newObj[field];
        const same = JSON.stringify(normalizeValue(before)) === JSON.stringify(normalizeValue(after));
        if (!same) changed.push(field);
    }
    return changed;
}

function normalizeValue(value) {
    if (Array.isArray(value)) return value.map((item) => String(item));
    if (value === undefined) return null;
    return value;
}

function diffMap(oldEntries, newEntries, fields) {
    const oldMap = new Map(oldEntries);
    const newMap = new Map(newEntries);
    const added = [];
    const removed = [];
    const changed = [];
    for (const key of newMap.keys()) if (!oldMap.has(key)) added.push(key);
    for (const key of oldMap.keys()) if (!newMap.has(key)) removed.push(key);
    for (const key of newMap.keys()) {
        if (!oldMap.has(key)) continue;
        const fieldDiff = diffFields(oldMap.get(key), newMap.get(key), fields);
        if (fieldDiff.length) changed.push({ key, fields: fieldDiff });
    }
    const sort = (list) => list.sort((a, b) => String(a).localeCompare(String(b)));
    sort(added);
    sort(removed);
    changed.sort((a, b) => a.key.localeCompare(b.key));
    return { added, removed, changed };
}

function diffSet(oldSet, newSet) {
    const added = [...newSet].filter((item) => !oldSet.has(item)).sort();
    const removed = [...oldSet].filter((item) => !newSet.has(item)).sort();
    return { added, removed };
}

function printSection(title, diff, formatKey) {
    console.log(`== ${title} ==`);
    let total = 0;
    for (const key of diff.added) {
        console.log(`  + ${formatKey(key)}`);
        total += 1;
    }
    for (const key of diff.removed) {
        console.log(`  - ${formatKey(key)}`);
        total += 1;
    }
    for (const item of diff.changed) {
        console.log(`  ~ ${formatKey(item.key)}（${item.fields.join(',')}）`);
        total += 1;
    }
    if (total === 0) console.log('  （无增删改）');
    console.log('');
    return total;
}

function printSetSection(title, diff) {
    console.log(`== ${title} ==`);
    const total = diff.added.length + diff.removed.length;
    for (const key of diff.added) console.log(`  + ${key}`);
    for (const key of diff.removed) console.log(`  - ${key}`);
    if (total === 0) console.log('  （无增删改）');
    console.log('');
    return total;
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        usage();
        process.exit(0);
    }
    if (args.positional.length !== 2) {
        console.error('canvas-map-diff: 需要两个参数 <old.yaml> <new.yaml>');
        console.error('提示: 用 --help 看用法');
        process.exit(2);
    }
    const [oldFile, newFile] = args.positional;
    const oldDoc = normalize(readDoc(path.resolve(oldFile)));
    const newDoc = normalize(readDoc(path.resolve(newFile)));

    console.log(`canvas-map-diff: ${path.resolve(oldFile)}`);
    console.log(`              -> ${path.resolve(newFile)}`);
    console.log('（只报告增删改，不判对错；groups.yaml 仍是唯一真源）');
    console.log('');

    console.log('== 计数 ==');
    let grew = 0;
    for (const key of ['L2', 'L1', 'L0', 'EDGE']) {
        const before = oldDoc.counts[key];
        const after = newDoc.counts[key];
        const delta = after - before;
        grew += Math.abs(delta);
        const label = key === 'L2' ? 'L2 模块' : key === 'L1' ? 'L1 构件' : key === 'L0' ? 'L0 节点' : 'L0 边  ';
        console.log(`${label}   ${before} → ${after}   (${SIGN(delta)})`);
    }
    console.log('');

    // 顶层 summary
    if (oldDoc.summary !== newDoc.summary) {
        console.log('== summary（L3 一句话）==');
        console.log(`  ~ 内容变化`);
        console.log(`    旧: ${oldDoc.summary || '（空）'}`);
        console.log(`    新: ${newDoc.summary || '（空）'}`);
        console.log('');
    }

    const symbolDiff = diffMap(
        Object.entries(oldDoc.symbols),
        Object.entries(newDoc.symbols),
        ['label', 'note', 'file', 'line', 'kind', 'className'],
    );
    const groupDiff = diffMap(
        oldDoc.groups.map((group) => [group.id, group]),
        newDoc.groups.map((group) => [group.id, group]),
        ['title', 'level', 'layer', 'description', 'members'],
    );
    const nodeDiff = diffSet(new Set(oldDoc.nodes), new Set(newDoc.nodes));
    const edgeKey = (edge) => `${edge.from || '（缺 from）'} -> ${edge.to || '（缺 to）'}`;
    const edgeDiff = diffMap(
        oldDoc.edges.map((edge) => [edgeKey(edge), edge]),
        newDoc.edges.map((edge) => [edgeKey(edge), edge]),
        ['label', 'kind'],
    );

    let changes = printSection('symbols（L0 符号注解，按 id）', symbolDiff, (key) => key);
    changes += printSection('groups（L1 构件 / L2 模块，按 id）', groupDiff, (key) => key);
    changes += printSetSection('nodes（接入节点）', nodeDiff);
    changes += printSection('edges（按 from -> to）', edgeDiff, (key) => key);

    const total = changes + (oldDoc.summary !== newDoc.summary ? 1 : 0);
    const added = symbolDiff.added.length + groupDiff.added.length + nodeDiff.added.length + edgeDiff.added.length;
    const removed = symbolDiff.removed.length + groupDiff.removed.length + nodeDiff.removed.length + edgeDiff.removed.length;
    const changed =
        symbolDiff.changed.length + groupDiff.changed.length + edgeDiff.changed.length + (oldDoc.summary !== newDoc.summary ? 1 : 0);

    console.log('== 合计 ==');
    if (total === 0) {
        console.log('增 0 / 删 0 / 改 0（0 变化）');
    } else {
        console.log(`增 ${added} / 删 ${removed} / 改 ${changed}（共 ${total} 处变化）`);
    }
    if (grew > 0) console.log(`数量净变化合计 ${grew}（绝对值之和，见上「计数」）`);
    process.exit(0);
}

main();
