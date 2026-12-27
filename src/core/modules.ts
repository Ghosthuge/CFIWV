// src/core/modules.ts
//
// Module overlay (.cfiwv/modules.yaml) — the only source of truth for the W
// layer. Loading is strict (bad files must fail loudly with the file + field),
// while `suggestModules` produces an editable draft from the directory layout.
//
// Assignment priority, per contract: symbols > classes > files.

import * as fs from 'fs';
import * as path from 'path';

import yaml from 'js-yaml';

import type { GraphData, GraphNode } from '../types';
import { matchGlob } from './scan';
import { leafQName, parentQName } from './sym';
import type { Diagnostic, ModuleAssignment, ModuleDef, ModulesDoc } from './types';
import { DEFAULT_BUDGETS } from './types';
import { isContainer, isTypeKind } from './vocab';

export const MODULES_SCHEMA = 'cfiwv-modules/1' as const;

const MODULE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArray(raw: unknown, field: string, file: string): string[] | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw)) {
        throw new Error(`${file}: "${field}" must be a list of strings`);
    }
    return raw.map((entry, index) => {
        if (typeof entry !== 'string' || entry.trim() === '') {
            throw new Error(`${file}: "${field}[${index}]" must be a non-empty string`);
        }
        return entry.trim();
    });
}

/**
 * Load `.cfiwv/modules.yaml`. Returns undefined when the file does not exist;
 * throws (with file + field in the message) when it exists but is invalid.
 */
export function loadModulesDoc(root: string): ModulesDoc | undefined {
    const file = path.join(root, '.cfiwv', 'modules.yaml');
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw new Error(`${file}: cannot read: ${(err as Error).message}`);
    }

    let raw: unknown;
    try {
        raw = yaml.load(text);
    } catch (err) {
        throw new Error(`${file}: invalid YAML: ${(err as Error).message}`);
    }
    if (!isRecord(raw)) {
        throw new Error(`${file}: expected a mapping with "schema" and "modules"`);
    }
    if (raw.schema !== MODULES_SCHEMA) {
        throw new Error(
            `${file}: unsupported schema ${JSON.stringify(raw.schema)}; expected "${MODULES_SCHEMA}"`,
        );
    }

    const rawUnassigned = raw.unassigned === undefined ? 'forbid' : raw.unassigned;
    if (rawUnassigned !== 'forbid' && rawUnassigned !== 'allow') {
        throw new Error(`${file}: "unassigned" must be "forbid" or "allow"`);
    }

    if (!Array.isArray(raw.modules)) {
        throw new Error(`${file}: "modules" must be a list`);
    }

    const seen = new Set<string>();
    const modules: ModuleDef[] = raw.modules.map((entry: unknown, index: number) => {
        const at = `modules[${index}]`;
        if (!isRecord(entry)) throw new Error(`${file}: ${at} must be a mapping`);
        const id = entry.id;
        if (typeof id !== 'string' || !MODULE_ID_RE.test(id)) {
            throw new Error(`${file}: ${at}.id must match ${MODULE_ID_RE} (got ${JSON.stringify(id)})`);
        }
        if (seen.has(id)) throw new Error(`${file}: duplicate module id "${id}"`);
        seen.add(id);
        const title = entry.title ?? id;
        if (typeof title !== 'string' || title.trim() === '') {
            throw new Error(`${file}: ${at}.title must be a non-empty string`);
        }
        const responsibility = entry.responsibility;
        if (responsibility !== undefined && typeof responsibility !== 'string') {
            throw new Error(`${file}: ${at}.responsibility must be a string`);
        }
        const evidence = entry.evidence;
        if (evidence !== undefined && typeof evidence !== 'string') {
            throw new Error(`${file}: ${at}.evidence must be a string`);
        }
        const mod: ModuleDef = { id, title: title.trim() };
        const responsibilityText = typeof responsibility === 'string' ? responsibility.trim() : '';
        if (responsibilityText !== '') mod.responsibility = responsibilityText;
        const evidenceText = typeof evidence === 'string' ? evidence.trim() : '';
        if (evidenceText !== '') mod.evidence = evidenceText;
        const files = stringArray(entry.files, `${at}.files`, file);
        const classes = stringArray(entry.classes, `${at}.classes`, file);
        const symbols = stringArray(entry.symbols, `${at}.symbols`, file);
        if (files) mod.files = files;
        if (classes) mod.classes = classes;
        if (symbols) mod.symbols = symbols;
        return mod;
    });

    return {
        schema: MODULES_SCHEMA,
        unassigned: rawUnassigned,
        modules,
        sourceFile: path.resolve(file),
    };
}

export interface SuggestModulesOptions {
    /** How many modules the draft may contain (default: DEFAULT_BUDGETS.maxModules). */
    maxModules?: number;
}

function firstSegment(file: string): string {
    const normalized = file.replace(/\\/g, '/');
    const slash = normalized.indexOf('/');
    return slash < 0 ? '' : normalized.slice(0, slash);
}

function moduleIdForSegment(segment: string, used: Set<string>): string {
    const base = segment === ''
        ? 'root'
        : segment
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'module';
    let id = base;
    let n = 2;
    while (used.has(id)) {
        id = `${base}-${n}`;
        n++;
    }
    used.add(id);
    return id;
}

/**
 * Draft a modules.yaml from the scanned tree: one module per top-level folder,
 * sized by the number of symbols below it. This is a starting point a human is
 * expected to edit (responsibilities are not derivable from the tree).
 */
export function suggestModules(graph: GraphData, opts: SuggestModulesOptions = {}): ModulesDoc {
    const maxModules = Math.max(1, Math.floor(opts.maxModules ?? DEFAULT_BUDGETS.maxModules));
    const counts = new Map<string, number>();
    for (const node of graph.nodes) {
        if (node.kind === 'dir' || node.kind === 'file') continue;
        const segment = firstSegment(node.file);
        counts.set(segment, (counts.get(segment) ?? 0) + 1);
    }

    const ranked = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    if (ranked.length === 0) {
        return {
            schema: MODULES_SCHEMA,
            unassigned: 'allow',
            modules: [
                {
                    id: 'main',
                    title: 'main',
                    responsibility: 'auto-suggested; edit .cfiwv/modules.yaml to name real responsibilities',
                    files: ['**/*'],
                },
            ],
        };
    }

    const used = new Set<string>();
    const modules: ModuleDef[] = ranked.slice(0, maxModules).map(([segment, count]) => {
        const id = moduleIdForSegment(segment, used);
        const glob = segment === '' ? '*' : `${segment}/**`;
        const label = segment === '' ? '(repository root)' : `${segment}/`;
        const mod: ModuleDef = {
            id,
            title: segment === '' ? 'root' : segment,
            responsibility: `auto-suggested: ${count} symbol(s) under ${label}; edit .cfiwv/modules.yaml`,
            files: [glob],
            evidence: 'directory grouping',
        };
        return mod;
    });

    return { schema: MODULES_SCHEMA, unassigned: 'allow', modules };
}

interface MatchResult {
    moduleId?: string;
    candidates: string[];
    tier: number;
}

const TIER_NAMES: Record<number, string> = { 3: 'symbols', 2: 'classes', 1: 'files' };

function classNameSet(node: GraphNode, byId: Map<string, GraphNode>): Set<string> {
    const out = new Set<string>();
    if (isTypeKind(node.kind)) {
        if (node.qname) out.add(node.qname);
        out.add(node.label);
    }
    let parent = node.parent === undefined ? undefined : byId.get(node.parent);
    while (parent) {
        if (isContainer(parent.kind)) {
            if (parent.qname) out.add(parent.qname);
            out.add(parent.label);
        }
        parent = parent.parent === undefined ? undefined : byId.get(parent.parent);
    }
    // Methods/fields declared outside the class body only know their qualified name.
    const owner = node.qname ? parentQName(node.qname) : undefined;
    if (owner) {
        out.add(owner);
        const ownerLabel = leafQName(owner);
        if (ownerLabel) out.add(ownerLabel);
    }
    return out;
}

/**
 * Assign every symbol node to at most one module. When several modules match a
 * node at the same priority the first wins by document order, but a MOD-CONFLICT
 * diagnostic is recorded instead of silently swallowing the overlap.
 */
export function assignModules(graph: GraphData, doc: ModulesDoc): ModuleAssignment {
    const byId = new Map<string, GraphNode>(graph.nodes.map((node) => [node.id, node]));
    const assignment: ModuleAssignment = {
        byNode: new Map<string, string>(),
        byModule: new Map<string, string[]>(),
        unassigned: [],
        conflicts: [],
    };
    for (const module of doc.modules) {
        if (!assignment.byModule.has(module.id)) assignment.byModule.set(module.id, []);
    }

    for (const node of graph.nodes) {
        if (node.kind === 'dir' || node.kind === 'file') continue;
        const matched: Array<{ module: ModuleDef; tier: number }> = [];
        let bestTier = 0;
        const classes = classNameSet(node, byId);
        for (const module of doc.modules) {
            let tier = 0;
            if (module.symbols && module.symbols.some((ref) => ref === node.id || (node.qname !== undefined && ref === node.qname))) {
                tier = 3;
            } else if (module.classes && module.classes.some((ref) => classes.has(ref))) {
                tier = 2;
            } else if (module.files && module.files.some((glob) => matchGlob(glob, node.file))) {
                tier = 1;
            }
            if (tier > 0) matched.push({ module, tier });
            if (tier > bestTier) bestTier = tier;
        }

        const candidates = matched.filter((entry) => entry.tier === bestTier).map((entry) => entry.module.id);
        if (candidates.length > 1) {
            const conflict: Diagnostic = {
                code: 'MOD-CONFLICT',
                severity: 'warn',
                message: `${node.id} is claimed by modules ${candidates.join(', ')} at priority "${TIER_NAMES[bestTier] ?? String(bestTier)}"; keeping ${candidates[0]}`,
                where: node.id,
                hint: 'make the overlapping rules disjoint, or delete the broader one',
            };
            assignment.conflicts.push(conflict);
        }

        const chosen = candidates.length > 0 ? candidates[0] : undefined;
        if (chosen === undefined) {
            if (doc.unassigned === 'forbid') assignment.unassigned.push(node.id);
            continue;
        }
        assignment.byNode.set(node.id, chosen);
        const list = assignment.byModule.get(chosen);
        if (list) list.push(node.id);
        else assignment.byModule.set(chosen, [node.id]);
    }

    return assignment;
}
