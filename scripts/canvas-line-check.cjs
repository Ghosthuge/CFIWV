#!/usr/bin/env node
if (Number(process.versions.node.split('.')[0]) < 18) {
    console.error('canvas-line-check: needs Node >= 18 (running ' + process.versions.node + ')');
    process.exit(2);
}
// scripts/canvas-line-check.cjs
// 批量筛 `.cfiwv/groups.yaml` 的 symbols：逐条读 `file:line`，用精确行判断该行是否出现符号名。
// 它复用 src/core 的 loader 与 verifyLines：别名展开、file 派生、符号名提取与 `cfiwv map check
// --verify-lines` 完全同一套逻辑（不再自己解析 YAML/派生 file，也不会因缺 file 字段误报）。
//
//   node scripts/canvas-line-check.cjs --root <target> [--code <code>] [--json]
//
// 需要 checkout 的 node_modules（esbuild）。退出码：0 = 全部命中；1 = 有不匹配；2 = 参数/路径/解析错误。
'use strict';

const fs = require('fs');
const path = require('path');
const { registerTs } = require('./lib/load-ts.cjs');

const REPO = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const option = (name) => {
    const index = argv.indexOf(name);
    if (index < 0) return undefined;
    const value = argv[index + 1];
    return value && !value.startsWith('--') ? value : undefined;
};

function usage() {
    console.log(`canvas-line-check — 批量筛 groups.yaml 的 file:line（精确行 + 短名启发式，辅助脚本，不代替人核）

用法:
  node scripts/canvas-line-check.cjs --root <target> [--code <code>] [--json]

  --root  目标工程的 .cfiwv/groups.yaml 所在目录（必填）
  --code  file 相对的代码根；缺省 = --root
  --json  只输出 {checked, mismatches:[...]} JSON

判定：符号 id 的最后一段（\`::\` 后或 \`:\` 后，去掉参数）必须出现在注解的**那一行**；
别名、file 派生、行号越界与 \`map check --verify-lines\` 共用 src/core 的同一套实现。
不匹配会打印 \`sym file:line\`，任一不匹配即 exit 1。
退出码: 0 全部命中 / 1 有不匹配 / 2 参数或路径错误。`);
}

if (argv.includes('--help') || argv.includes('-h')) {
    usage();
    process.exit(0);
}
const JSON_MODE = argv.includes('--json');
const rootArg = option('--root');
if (!rootArg) {
    console.error('canvas-line-check: 缺少 --root <target>（这里没有默认值：默认值会把别处的图当成目标图）');
    usage();
    process.exit(2);
}
const ROOT = path.resolve(rootArg);
const CODE = path.resolve(option('--code') || rootArg);
for (const [label, dir] of [['--root', ROOT], ['--code', CODE]]) {
    if (!fs.existsSync(dir)) {
        console.error(`canvas-line-check: ${label} ${dir} 不存在`);
        process.exit(2);
    }
}
const groupsFile = path.join(ROOT, '.cfiwv', 'groups.yaml');
if (!fs.existsSync(groupsFile)) {
    console.error(`canvas-line-check: ${groupsFile} 不存在（--root 指向目标工程，不是插件仓库）`);
    process.exit(2);
}

registerTs(REPO);
const { loadMapDoc } = require(path.join(REPO, 'src/core/groups.ts'));
const { verifyLines } = require(path.join(REPO, 'src/core/lineVerify.ts'));

const loaded = loadMapDoc(ROOT);
if (loaded.errors.length > 0) {
    for (const issue of loaded.errors) console.error(`canvas-line-check: ${issue.code}: ${issue.detail}`);
    process.exit(2);
}
const doc = loaded.doc;
const symbols = Object.entries(doc.symbols || {});
if (symbols.length === 0) {
    console.error(`canvas-line-check: ${groupsFile} 的 symbols 段解析出 0 条（格式不符或没有 symbols）`);
    process.exit(2);
}

const REASONS = {
    'missing-annotation': 'symbol 缺 file 或 line',
    'file-missing': '在 --code 下找不到文件',
    'line-out-of-range': '行号超出文件行数',
    'name-not-on-line': '该行没有出现符号短名',
};
const checkedRows = [];
const mismatches = [];
let checked = 0;
for (const [sym, annotation] of symbols) {
    const file = annotation && annotation.file;
    const line = annotation && annotation.line;
    if (!file || !line) {
        mismatches.push({ sym, file: file || null, line: line || null, reason: 'missing-annotation' });
        continue;
    }
    checked += 1;
    const result = verifyLines(CODE, [{ sym, file, line }], { tier: 1, contextLines: 0 })[0];
    if (result.status === 'ok') {
        checkedRows.push({ sym, file, line });
        continue;
    }
    const reason = result.status === 'file-not-found'
        ? 'file-missing'
        : result.status === 'wrong-line' && result.detail === 'line out of range'
          ? 'line-out-of-range'
          : 'name-not-on-line';
    mismatches.push({
        sym,
        file,
        line,
        reason,
        ...(result.suggestion ? { suggestion: result.suggestion } : {}),
        ...(result.status === 'missing' ? { detail: result.detail } : {}),
    });
}

if (JSON_MODE) {
    console.log(JSON.stringify({ checked, mismatches }, null, 2));
} else {
    for (const mismatch of mismatches) {
        const suggestion = mismatch.suggestion ? `  （最近匹配 ${mismatch.suggestion.line}：${mismatch.suggestion.context}）` : '';
        console.log(`WARN  ${mismatch.sym}  ${mismatch.file}:${mismatch.line}  (${REASONS[mismatch.reason]})${suggestion}`);
    }
    if (mismatches.length === 0) {
        console.log(`canvas-line-check: checked ${checked} file:line · 0 mismatch`);
        console.log('all file:line mention their symbol on the annotated line (heuristic — still sample-check by hand)');
    } else {
        console.log(`canvas-line-check: checked ${checked} file:line · ${mismatches.length} mismatch`);
    }
}
process.exit(mismatches.length === 0 ? 0 : 1);
