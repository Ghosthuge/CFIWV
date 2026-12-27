/**
 * Symbol-id and path-prefix relocation across every file that quotes a symbol id.
 *
 * `renameGroupAcrossFiles` (mapDoctor) rewrites `group:<id>` refs; symbol ids had no
 * equivalent, which is why a renamed directory meant rewriting the whole map by hand:
 * `nodes:`, `symbols:` keys, group `members`, `edges` endpoints, every `.cfiwv/maps/*.yaml`
 * fragment, `local/layout.json` keys, `local/view.json` lists, `scenes.yaml` step `syms`,
 * `views.yaml` node refs — and the *values* of `.cfiwv/aliases.yaml`.
 *
 * Two modes:
 *   - exact:  `function:old/path.c:foo` -> `function:new/path.c:foo`
 *   - prefix: `drivers/pci/controller/dwc/` -> `drivers/pci/controller/dwc2/`
 *
 * Safety contract (all of it is load-bearing):
 *   - dry run unless `write`;
 *   - a prefix MUST end with `/`, so `drivers/pci/` can never eat `drivers/pci2/`;
 *   - an exact id must not be glued to a longer token (`run` never rewrites `run2`);
 *   - the move is refused when the target id already exists in the merged map;
 *   - every file is backed up to `<file>.bak` before it is rewritten.
 *
 * Aliases: the scan has to see through them, and the rewrite must not change the style
 * an author chose. A `$name` token is left exactly as written — its meaning moves because
 * the *value* in `.cfiwv/aliases.yaml` is relocated — while a spelled-out id is rewritten
 * in place. (Expanding the whole file and writing the expansion back would bake 36-char
 * ids into an aliased file; expanding and collapsing every id would rewrite spelled-out
 * ids into tokens. Both change a file the author did not ask to restyle, so neither is
 * done here. `map alias apply` does not exist yet — see the TODO in `relocateSymbol`.)
 *
 * Layering rule: pure Node, no `vscode` import.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { aliasesPath, loadAliases } from './alias';
import { GROUP_PREFIX, groupsPath, isGroupRef, loadMapDoc, MAPS_DIR } from './groups';
import { layoutPath } from './layout';
import { scenesPath } from './mapDoctor';
import { viewPath } from './view';
import { viewsPath } from './views';

export interface RelocateChange {
    file: string;
    kind: string;
    count: number;
}

export interface RelocateReport {
    oldId: string;
    newId: string;
    prefix: boolean;
    write: boolean;
    changes: RelocateChange[];
    error?: string;
}

/**
 * A symbol id must not be glued to a longer token on either side: rewriting
 * `function:src/a.c:run` must never touch `function:src/a.c:run2`, and a `::`-scoped
 * qname (`...:ns::run`) must not be cut in half. A single trailing `:` is allowed because
 * that is how YAML spells a mapping key (`function:src/a.c:run:`).
 */
const ID_HEAD = '(?<![A-Za-z0-9_])';
const ID_TAIL = '(?![A-Za-z0-9_])(?!::)';

function escapeForRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function patternFor(from: string, prefix: boolean): RegExp {
    // Prefix mode: `from` already ends with `/`, and that slash *is* the boundary —
    // `drivers/pci/` simply does not occur inside `drivers/pci2/`.
    return prefix
        ? new RegExp(escapeForRegExp(from), 'g')
        : new RegExp(`${ID_HEAD}${escapeForRegExp(from)}${ID_TAIL}`, 'g');
}

function replaceAll(text: string, from: string, to: string, prefix: boolean): { text: string; count: number } {
    const pattern = patternFor(from, prefix);
    let count = 0;
    const out = text.replace(pattern, () => {
        count += 1;
        return to;
    });
    return { text: out, count };
}

/**
 * Rewrite every spelled-out occurrence in `raw`, never touching an alias token: a token
 * keeps working because its table value is relocated too, so rewriting it in place would
 * be wrong (and expanding it here would bake a full id into an aliased file).
 */
function relocateText(
    raw: string,
    from: string,
    to: string,
    prefix: boolean,
    table: Map<string, string>,
): { text: string; count: number } {
    if (table.size === 0) {
        return replaceAll(raw, from, to, prefix);
    }
    const names = [...table.keys()].sort((a, b) => b.length - a.length).map(escapeForRegExp);
    const tokens = new RegExp(`\\$(${names.join('|')})(?![A-Za-z0-9_.-])`, 'g');
    let out = '';
    let count = 0;
    let last = 0;
    let match = tokens.exec(raw);
    while (match) {
        const segment = replaceAll(raw.slice(last, match.index), from, to, prefix);
        out += segment.text + match[0];
        count += segment.count;
        last = match.index + match[0].length;
        match = tokens.exec(raw);
    }
    const tail = replaceAll(raw.slice(last), from, to, prefix);
    return { text: out + tail.text, count: count + tail.count };
}

function relFile(root: string, file: string): string {
    return path.relative(root, file).split(path.sep).join('/');
}

/** Every symbol id the merged map (main file + fragments) knows about. */
function knownSymbolIds(root: string): Set<string> {
    const ids = new Set<string>();
    const doc = loadMapDoc(root).doc;
    const add = (value: unknown): void => {
        if (typeof value !== 'string') {
            return;
        }
        const trimmed = value.trim();
        if (trimmed.length > 0 && !isGroupRef(trimmed)) {
            ids.add(trimmed);
        }
    };
    for (const node of doc.nodes) {
        add(node);
    }
    for (const sym of Object.keys(doc.symbols)) {
        add(sym);
    }
    for (const group of doc.groups) {
        for (const member of group.members) {
            add(member);
        }
    }
    for (const edge of doc.edges) {
        add(edge.from);
        add(edge.to);
    }
    return ids;
}

/** `.cfiwv/maps/*.yaml` (+ `.yml`) — every fragment, included or not. */
function fragmentFiles(root: string): string[] {
    const dir = path.join(root, '.cfiwv', MAPS_DIR);
    let names: string[];
    try {
        names = fs.readdirSync(dir);
    } catch {
        return [];
    }
    return names
        .filter((name) => /\.ya?ml$/i.test(name))
        .sort()
        .map((name) => path.join(dir, name));
}

interface RelocateTarget {
    file: string;
    kind: string;
    /** aliases.yaml carries literal ids only: an alias value may never be another alias. */
    aliasTable?: boolean;
}

function targetsFor(root: string): RelocateTarget[] {
    return [
        {
            file: groupsPath(root),
            kind: '节点 / symbols 键 / 成员 / 边端点',
        },
        ...fragmentFiles(root).map((file) => ({
            file,
            kind: 'fragment 节点 / symbols 键 / 成员 / 边端点',
        })),
        { file: layoutPath(root), kind: '坐标键' },
        { file: viewPath(root), kind: '折叠/可见引用' },
        { file: scenesPath(root), kind: '场景步骤引用' },
        { file: viewsPath(root), kind: '图节点引用' },
        { file: aliasesPath(root), kind: '别名指向', aliasTable: true },
    ];
}

/**
 * Relocate one symbol id (or one path prefix) everywhere it is quoted.
 *
 * Without `write` it only reports what would change — the safe default, because this
 * touches up to eight files. With `write` every touched file is copied to `<file>.bak`
 * first and then rewritten atomically.
 *
 * TODO(alias): there is no `cfiwv map alias apply` to re-apply the alias style after a
 * rewrite, so the alias tokens a file already uses are preserved verbatim instead (see
 * the header). If such a command lands, run it here instead of leaving tokens alone.
 */
export function relocateSymbol(
    root: string,
    oldId: string,
    newId: string,
    write: boolean,
    opts?: { prefix?: boolean },
): RelocateReport {
    const prefix = opts?.prefix === true;
    const from = (oldId ?? '').trim();
    const to = (newId ?? '').trim();
    const report: RelocateReport = { oldId: from, newId: to, prefix, write, changes: [] };

    if (!from || !to) {
        report.error = '符号 id 不能为空';
        return report;
    }
    if (from === to) {
        report.error = '新旧 id 相同';
        return report;
    }
    for (const [label, value] of [['OLD', from], ['NEW', to]] as const) {
        if (/\s/.test(value)) {
            report.error = `${label} 不能包含空白：${JSON.stringify(value)}`;
            return report;
        }
        if (value.startsWith(GROUP_PREFIX)) {
            report.error = `${label} 是 ${GROUP_PREFIX} 引用；组改名请用 cfiwv map rename`;
            return report;
        }
    }

    // The trailing slash is the boundary that makes a prefix safe: without it
    // `drivers/pci` would happily rewrite `drivers/pci2/host.c` and corrupt every longer
    // path that merely starts with the same characters.
    let target = to;
    if (prefix) {
        if (!from.endsWith('/')) {
            report.error = `前缀模式要求 OLD 以 / 结尾（写 ${from}/），否则会误伤更长的路径`;
            return report;
        }
        if (!target.endsWith('/')) {
            target = `${target}/`;
        }
    }

    const known = knownSymbolIds(root);
    if (!prefix) {
        if (known.has(target)) {
            report.error = `${target} 已经存在`;
            return report;
        }
    } else {
        const moved = new Map<string, string>();
        for (const id of known) {
            const next = replaceAll(id, from, target, true).text;
            if (next !== id) {
                moved.set(id, next);
            }
        }
        const owner = new Map<string, string>();
        for (const [id, next] of moved) {
            if (known.has(next) && !moved.has(next)) {
                report.error = `${next} 已经存在（${id} 改过去会撞上）`;
                return report;
            }
            const previous = owner.get(next);
            if (previous !== undefined) {
                report.error = `${previous} 与 ${id} 都会改成 ${next}`;
                return report;
            }
            owner.set(next, id);
        }
    }

    const table = loadAliases(root).table;
    const plans: Array<{ file: string; kind: string; count: number; text: string }> = [];
    for (const entry of targetsFor(root)) {
        let raw: string;
        try {
            raw = fs.readFileSync(entry.file, 'utf8');
        } catch {
            continue; // a map without scenes/views/aliases is a normal map
        }
        const replaced = relocateText(raw, from, target, prefix, entry.aliasTable ? new Map() : table);
        if (replaced.count === 0) {
            continue;
        }
        plans.push({ file: entry.file, kind: entry.kind, count: replaced.count, text: replaced.text });
    }

    for (const plan of plans) {
        if (write) {
            fs.copyFileSync(plan.file, `${plan.file}.bak`);
            const tmp = `${plan.file}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, plan.text, 'utf8');
            fs.renameSync(tmp, plan.file);
        }
        report.changes.push({ file: relFile(root, plan.file), kind: plan.kind, count: plan.count });
    }

    return report;
}
