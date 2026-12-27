// src/core/schemaCheck.ts
// Runs the JSON Schemas from `schemas.ts` over the authored `.cfiwv/*.yaml` files.
//
// Why this exists next to the editor contribution: `contributes.yamlValidation` only takes
// effect when redhat.vscode-yaml is installed, and a headless run (CI, an agent, the
// extension host on save) has no editor at all. Same schema objects, three consumers:
// the editor, `cfiwv map schema`, and the extension's diagnostics.
//
// The validator implements the keyword subset the schemas use — type / const / enum /
// required / properties / propertyNames / additionalProperties (false or a schema) / items /
// min+maxItems / min+maxLength / minimum / maximum / pattern / oneOf — and nothing else: a
// keyword it does not know is ignored rather than half-implemented, so adding one to a
// schema can never silently pass.

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { MAP_SCHEMAS } from './schemas';
import type { JsonSchema } from './schemas';
import { ALIASES_FILE, collectAliasTokens, loadAliases } from './alias';

export interface SchemaViolation {
    code: string;
    path: string;
    detail: string;
}

export interface SchemaIssue extends SchemaViolation {
    severity: 'error' | 'warn';
    /** Workspace-relative file the violation was found in. */
    file: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeName(value: unknown): string {
    if (value === null) {
        return 'null';
    }
    if (Array.isArray(value)) {
        return 'array';
    }
    if (typeof value === 'number') {
        return Number.isInteger(value) ? 'integer' : 'number';
    }
    return typeof value;
}

function matchesType(value: unknown, expected: string): boolean {
    const actual = typeName(value);
    if (expected === 'number') {
        return actual === 'number' || actual === 'integer';
    }
    return actual === expected;
}

function describe(value: unknown): string {
    if (typeof value === 'string') {
        return `字符串 ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)}`;
    }
    if (value === undefined) {
        return 'undefined';
    }
    return typeName(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
    }
    if (isObject(a) && isObject(b)) {
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every((key) => deepEqual(a[key], b[key]));
    }
    return false;
}

function branchLabel(branch: JsonSchema): string {
    const properties = isObject(branch.properties) ? branch.properties : {};
    const schemaProp = isObject(properties.schema) ? properties.schema : undefined;
    return typeof schemaProp?.const === 'string' ? schemaProp.const : '分支';
}

function check(value: unknown, schema: JsonSchema, at: string, out: SchemaViolation[]): void {
    if (Array.isArray(schema.oneOf)) {
        const branches = schema.oneOf as JsonSchema[];
        const results = branches.map((branch) => {
            const violations: SchemaViolation[] = [];
            check(value, branch, at, violations);
            return violations;
        });
        const passing = results.filter((violations) => violations.length === 0).length;
        if (passing === 1) {
            return;
        }
        if (passing > 1) {
            out.push({ code: 'SCHEMA-ONEOF', path: at, detail: `${at} 同时满足多种格式（应该只满足一种）` });
            return;
        }
        // Report the branch the document claims to be, so the message names the real problem
        // instead of "no branch matched".
        const claimed = branches.findIndex((branch) => {
            const properties = isObject(branch.properties) ? branch.properties : {};
            const schemaProp = isObject(properties.schema) ? properties.schema : undefined;
            return isObject(value) && schemaProp !== undefined && deepEqual(value.schema, schemaProp.const);
        });
        if (claimed >= 0) {
            out.push(...results[claimed]);
            return;
        }
        out.push({
            code: 'SCHEMA-ONEOF',
            path: at,
            detail: `${at} 不符合任何一种格式（${branches.map(branchLabel).join(' 或 ')}）`,
        });
        return;
    }

    const type = schema.type;
    if (type !== undefined) {
        const allowed = Array.isArray(type) ? (type as string[]) : [type as string];
        if (!allowed.some((expected) => matchesType(value, expected))) {
            out.push({ code: 'SCHEMA-TYPE', path: at, detail: `${at} 必须是 ${allowed.join(' / ')}（收到 ${describe(value)}）` });
            return;
        }
    }
    if ('const' in schema && !deepEqual(value, schema.const)) {
        out.push({ code: 'SCHEMA-CONST', path: at, detail: `${at} 必须是 ${JSON.stringify(schema.const)}（收到 ${describe(value)}）` });
    }
    if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => deepEqual(value, candidate))) {
        out.push({
            code: 'SCHEMA-ENUM',
            path: at,
            detail: `${at} 只能是 ${(schema.enum as unknown[]).map((item) => JSON.stringify(item)).join(' / ')}（收到 ${describe(value)}）`,
        });
    }

    if (typeof value === 'string') {
        if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
            out.push({ code: 'SCHEMA-LENGTH', path: at, detail: `${at} 不能为空` });
        }
        if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
            out.push({ code: 'SCHEMA-LENGTH', path: at, detail: `${at} 太长（${value.length} > ${schema.maxLength}）` });
        }
        if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) {
            out.push({ code: 'SCHEMA-PATTERN', path: at, detail: `${at}「${value}」不合法（要求 ${schema.pattern}）` });
        }
    }

    if (typeof value === 'number') {
        if (typeof schema.minimum === 'number' && value < schema.minimum) {
            out.push({ code: 'SCHEMA-RANGE', path: at, detail: `${at} 不能小于 ${schema.minimum}（收到 ${value}）` });
        }
        if (typeof schema.maximum === 'number' && value > schema.maximum) {
            out.push({ code: 'SCHEMA-RANGE', path: at, detail: `${at} 不能大于 ${schema.maximum}（收到 ${value}）` });
        }
    }

    if (Array.isArray(value)) {
        if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
            out.push({ code: 'SCHEMA-ITEMS', path: at, detail: `${at} 至少要 ${schema.minItems} 项（收到 ${value.length} 项）` });
        }
        if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
            out.push({ code: 'SCHEMA-ITEMS', path: at, detail: `${at} 最多 ${schema.maxItems} 项（收到 ${value.length} 项）` });
        }
        if (isObject(schema.items)) {
            value.forEach((item, index) => check(item, schema.items as JsonSchema, `${at}[${index}]`, out));
        }
    }

    if (isObject(value)) {
        const properties = isObject(schema.properties) ? schema.properties : {};
        for (const key of Array.isArray(schema.required) ? (schema.required as string[]) : []) {
            if (value[key] === undefined) {
                out.push({ code: 'SCHEMA-REQUIRED', path: at, detail: `${at} 缺少必填字段 ${key}` });
            }
        }
        if (isObject(schema.propertyNames)) {
            for (const key of Object.keys(value)) {
                check(key, schema.propertyNames as JsonSchema, `${at} 的键「${key}」`, out);
            }
        }
        for (const [key, propSchema] of Object.entries(properties)) {
            if (value[key] !== undefined && isObject(propSchema)) {
                check(value[key], propSchema, `${at}.${key}`, out);
            }
        }
        if (schema.additionalProperties === false) {
            for (const key of Object.keys(value)) {
                if (!(key in properties)) {
                    out.push({ code: 'SCHEMA-UNKNOWN-KEY', path: at, detail: `${at}.${key} 不是已定义的字段（工具会忽略它）` });
                }
            }
        } else if (isObject(schema.additionalProperties)) {
            // A map of one shape (`symbols:` is id -> annotation): every key that is not a
            // named property is checked against it. Without this the whole section — the one
            // place a typo hides best — would go unchecked.
            for (const key of Object.keys(value)) {
                if (!(key in properties) && value[key] !== undefined) {
                    check(value[key], schema.additionalProperties as JsonSchema, `${at}[${JSON.stringify(key)}]`, out);
                }
            }
        }
    }
}

/** Every way `value` violates `schema`; empty means it conforms. */
export function validateAgainstSchema(value: unknown, schema: JsonSchema): SchemaViolation[] {
    const out: SchemaViolation[] = [];
    check(value, schema, '$', out);
    return out;
}

function filesFor(root: string, pattern: string): string[] {
    if (!pattern.includes('*')) {
        const file = path.join(root, pattern);
        return fs.existsSync(file) ? [file] : [];
    }
    const dir = path.join(root, path.dirname(pattern));
    const extension = path.extname(pattern);
    let names: string[];
    try {
        names = fs.readdirSync(dir);
    } catch {
        return [];
    }
    return names
        .filter((name) => name.endsWith(extension))
        .sort()
        .map((name) => path.join(dir, name));
}

/**
 * Validate every authored file that exists under `root`. A missing file is not an issue
 * (a map without scenes is a normal map); a broken one always is.
 *
 * `$name` tokens are checked against `.cfiwv/aliases.yaml` here rather than in the loaders:
 * a token the table does not know is left in place by the loader (so it stays visible as a
 * broken id) and reported here, where the author is.
 */
export function validateMapFiles(root: string): SchemaIssue[] {
    const issues: SchemaIssue[] = [];
    const aliases = loadAliases(root);
    const used = new Set<string>();
    for (const entry of MAP_SCHEMAS) {
        for (const file of filesFor(root, entry.file)) {
            const rel = path.relative(root, file).replace(/\\/g, '/');
            let raw: unknown;
            try {
                raw = yaml.load(fs.readFileSync(file, 'utf8'));
            } catch (error) {
                const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
                issues.push({ code: 'SCHEMA-YAML', severity: 'error', file: rel, path: '$', detail: `YAML 解析失败：${message}` });
                continue;
            }
            for (const violation of validateAgainstSchema(raw, entry.schema)) {
                issues.push({ ...violation, severity: 'error', file: rel });
            }
            if (entry.name === 'aliases') {
                continue;
            }
            for (const name of collectAliasTokens(raw)) {
                if (aliases.table.has(name)) {
                    used.add(name);
                } else {
                    issues.push({
                        code: 'ALIAS-UNKNOWN',
                        severity: 'error',
                        file: rel,
                        path: '$',
                        detail: `$${name} 不在 .cfiwv/aliases.yaml 里（要么加进表里，要么写全 id）`,
                    });
                }
            }
        }
    }
    issues.push(...aliases.issues.map((issue) => ({ ...issue, path: '$', file: issue.file ?? `.cfiwv/${ALIASES_FILE}` })));
    if (aliases.table.size > 0) {
        for (const name of aliases.table.keys()) {
            if (!used.has(name)) {
                issues.push({
                    code: 'ALIAS-UNUSED',
                    severity: 'warn',
                    file: `.cfiwv/${ALIASES_FILE}`,
                    path: '$',
                    detail: `别名 ${name} 没有被任何 map/scenes/views 文件用到（留着无害，但通常是改名后忘了删）`,
                });
            }
        }
    }
    return issues;
}
