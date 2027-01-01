// src/core/schemas.ts
// JSON Schema (draft-07) for the hand-authored `.cfiwv/*.yaml` files.
//
// These files are written by people and by AI agents, so the two failure modes are a
// typo'd key (the loader ignores it and the picture is quietly wrong) and a wrong shape.
// The schemas exist to make both loud *while authoring*: `scripts/emit-schemas.cjs` writes
// them to `media/schemas/*.json` for the editor, and `schemaCheck.ts` runs the same
// objects in the extension host and in `cfiwv map schema` (the editor contribution only
// works when redhat.vscode-yaml is installed).
//
// Deliberate limits:
//   - no `$ref` / `definitions`: shared shapes are plain objects spread in, so the emitted
//     JSON stays readable and the small validator in schemaCheck.ts needs no resolver;
//   - the schema is *stricter* than the loaders on unknown keys (a loader keeps unknown
//     top-level keys on purpose for forward compatibility; a typo is worth a red squiggle);
//   - semantic rules (an edge endpoint must exist, a band must be declared, …) stay in
//     doctorMap / validateViews / validateScenes — a schema cannot see the other files.

import { moduleRoles, relationFlows } from './diagramSemantics';
import { FRAGMENT_SCHEMA, GROUPS_SCHEMA, GROUP_STATUSES } from './groups';
import {
    DECISION_STATUSES,
    REQUIREMENT_PRIORITIES,
    REQUIREMENT_STATUSES,
    REQUIREMENT_TYPES,
} from './requirements';
import { knowledgeFields, knowledgeKinds } from './knowledgeGraph';
import { ALIASES_SCHEMA } from './alias';
import { CODEMAP_SCHEMA } from './codeMap';
import { SCENES_SCHEMA } from './scenes';
import { SCENES_SCHEMA_V2 } from './scenes2';
import { VIEWS_SCHEMA, VIEW_DEF_KINDS, VIEW_MAX_NODES } from './views';

export const JSON_SCHEMA_DRAFT = 'http://json-schema.org/draft-07/schema#';

/** A JSON Schema object; kept loose on purpose — the validator owns the keyword subset. */
export interface JsonSchema {
    [keyword: string]: unknown;
}

const ID = { type: 'string', minLength: 1 } as const;
const HANDLE = { enum: ['t', 'r', 'b', 'l'] } as const;
const FLOW_PAIR = { type: 'array', items: ID, minItems: 2, maxItems: 2 } as const;

const ANNOTATION: JsonSchema = {
    type: 'object',
    description: '一个人工覆盖：label / note / color 是作者写的；file / kind / line / className 是接入时记下的。',
    properties: {
        label: { type: 'string' },
        note: { type: 'string' },
        color: { type: 'string' },
        className: { type: 'string' },
        file: { type: 'string' },
        kind: { type: 'string' },
        evidenceKind: { enum: ['data', 'report', 'ref', 'claim', 'evidence'] },
        line: { type: 'integer', minimum: 1 },
    },
    additionalProperties: false,
};

const BAND: JsonSchema = {
    type: 'object',
    required: ['id'],
    properties: {
        id: { type: 'string', minLength: 1, maxLength: 32 },
        title: { type: 'string', maxLength: 80 },
        order: { type: 'number' },
        color: { type: 'string', maxLength: 32 },
        description: { type: 'string', maxLength: 500 },
    },
    additionalProperties: false,
};

/** One `requirements:` entry: what the system must do, and how it is accepted. */
const REQUIREMENT: JsonSchema = {
    type: 'object',
    required: ['id', 'text', 'type', 'priority'],
    properties: {
        id: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z][A-Za-z0-9._-]*$' },
        text: { type: 'string', minLength: 1, maxLength: 500 },
        type: { enum: [...REQUIREMENT_TYPES] },
        priority: { enum: [...REQUIREMENT_PRIORITIES] },
        // Optional, but a requirement nobody can accept is a wish (REQ-NO-ACCEPTANCE warns).
        acceptance: { type: 'string', maxLength: 500 },
        status: { enum: [...REQUIREMENT_STATUSES] },
    },
    additionalProperties: false,
};

/** One `decisions:` entry (ADR): the context, the choice and what it costs. */
const DECISION: JsonSchema = {
    type: 'object',
    required: ['id', 'title', 'context', 'decision', 'status'],
    properties: {
        id: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z][A-Za-z0-9._-]*$' },
        title: { type: 'string', minLength: 1, maxLength: 80 },
        context: { type: 'string', minLength: 1, maxLength: 1000 },
        decision: { type: 'string', minLength: 1, maxLength: 1000 },
        alternatives: { type: 'string', maxLength: 1000 },
        consequences: { type: 'string', maxLength: 1000 },
        status: { enum: [...DECISION_STATUSES] },
    },
    additionalProperties: false,
};

const GROUP: JsonSchema = {
    type: 'object',
    required: ['id'],
    properties: {
        id: { type: 'string', minLength: 1 },
        title: { type: 'string' },
        // Optional and unbounded: the level is derived from the tree, and this only has to
        // be present for a group the tree cannot measure (an empty one).
        level: { type: 'integer', minimum: 1 },
        members: { type: 'array', items: ID },
        color: { type: 'string' },
        description: { type: 'string', maxLength: 500 },
        band: { type: 'string', maxLength: 32 },
        layer: { type: 'string', maxLength: 32 },
        contract: { type: 'string', maxLength: 500 },
        interfaces: { type: 'string', maxLength: 500 },
        role: { enum:Object.keys(moduleRoles) },
        nonGoals: { type: 'string', maxLength: 500 },
        // 落地进度：design 只画了设计 / impl 写了代码 / verified 核对过；不写 = 未标注。
        status: { enum: [...GROUP_STATUSES] },
        // L2 设计态：这个模块负责的需求 id（必须是 requirements 里声明过的 REQ-…）。
        satisfies: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    },
    additionalProperties: false,
};

const EDGE: JsonSchema = {
    type: 'object',
    required: ['from', 'to'],
    properties: {
        from: ID,
        to: ID,
        label: { type: 'string' },
        kind: { enum: ['manual', 'confirmed'] },
        flow: { enum:Object.keys(relationFlows) },
        color: { type: 'string' },
        fromHandle: HANDLE,
        toHandle: HANDLE,
        rationale: { type: 'string', maxLength: 300 },
        // `file:line` proving the relationship; `kind: confirmed` requires it
        // (EDGE-CONFIRMED-NO-EVIDENCE) — the shape itself is checked by canvas-check.
        evidence: { type: 'string' },
    },
    additionalProperties: false,
};

const VIEW: JsonSchema = {
    type: 'object',
    required: ['id', 'title', 'level', 'kind', 'nodes'],
    properties: {
        id: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' },
        title: { type: 'string', minLength: 1, maxLength: 80 },
        level: { enum: [0, 1, 2] },
        kind: { enum: [...VIEW_DEF_KINDS] },
        source: { enum: ['hand', 'ai'] },
        role: { enum: ['architecture', 'perspective'] },
        scope: { type: 'string', minLength: 1, pattern: '^[A-Za-z0-9_-]+$' },
        status: { enum: ['proposed', 'partial', 'verified'] },
        basis: { type: 'string', minLength: 1 },
        nodes: { type: 'array', items: ID, minItems: 1, maxItems: VIEW_MAX_NODES },
        edges: { type: 'array', items: FLOW_PAIR },
        layout: {
            type: 'object',
            properties: {
                direction: { enum: ['LR', 'TB'] },
                lanes: { type: 'array', items: ID },
                grid: {
                    type: 'array', minItems: 1, maxItems: VIEW_MAX_NODES,
                    items: { type: 'array', minItems: 1, maxItems: VIEW_MAX_NODES, items: ID },
                },
            },
            additionalProperties: false,
        },
        note: { type: 'string', maxLength: 200 },
    },
    additionalProperties: false,
};

const MAP_SECTIONS = {
    nodes: { type: 'array', items: ID },
    symbols: { type: 'object', additionalProperties: ANNOTATION },
    groups: { type: 'array', items: GROUP },
    edges: { type: 'array', items: EDGE },
} as const;

const SHORT_ID = { ...ID, maxLength: 32, pattern: '^[A-Za-z][A-Za-z0-9._-]*$' };
const TITLE = { ...ID, maxLength: 80 };
const NOTE = { type: 'string', maxLength: 500 };
const LINE = { type: 'integer', minimum: 1, maximum: 10000000 };
const OFFSET = { type: 'integer', minimum: 0, maximum: 20000 };
const CONCEPT: JsonSchema = {
    type: 'object',
    required: ['id', 'title', 'refs', 'x', 'y'],
    properties: {
        id: SHORT_ID, title: TITLE, description: NOTE,
        kind: { enum: Object.keys(knowledgeKinds) },
        citation: {
            type:'object', required:['revision','relation'], additionalProperties:false,
            properties: {
                revision:{type:'string',pattern:'^[a-f0-9]{64}$'}, relation:{enum:['related','supports','refutes']},
                offset:{type:'integer',minimum:0,maximum:33554432},
                pointer:{type:'string',maxLength:2000}, from:ID, to:ID,
            },
        },
        ...Object.fromEntries(Object.entries(knowledgeFields).map(([key, maxLength]) => [key, { type: 'string', maxLength }])),
        refs: { type: 'array', items: ID, maxItems: 100 },
        x: OFFSET, y: OFFSET,
        width: { type: 'integer', minimum: 140, maximum: 3000 },
        height: { type: 'integer', minimum: 70, maximum: 3000 },
    },
    additionalProperties: false,
};
const CONCEPT_LINK: JsonSchema = {
    type: 'object',
    required: ['from', 'to', 'label', 'rationale'],
    properties: { from: ID, to: ID, label: { ...ID, maxLength: 60 }, rationale: { ...ID, maxLength: 300 } },
    additionalProperties: false,
};
const WALK_STEP: JsonSchema = {
    type: 'object',
    required: ['title', 'line', 'state'],
    properties: { title: TITLE, line: LINE, end: LINE, guard: NOTE, state: { ...ID, maxLength: 500 } },
    additionalProperties: false,
};
const WALK: JsonSchema = {
    type: 'object',
    required: ['id', 'sym', 'title', 'condition', 'steps'],
    properties: {
        id: SHORT_ID, sym: ID, title: TITLE, condition: { ...ID, maxLength: 500 },
        steps: { type: 'array', minItems: 1, maxItems: 40, items: WALK_STEP },
        trace: NOTE, revision: { type: 'string', pattern: '^([0-9a-f]{64})?$' }, reviewed: { type: 'boolean' },
    },
    additionalProperties: false,
};

/** `.cfiwv/groups.yaml` — the canvas document. */
export const GROUPS_FILE_SCHEMA: JsonSchema = {
    $schema: JSON_SCHEMA_DRAFT,
    title: 'CFIWV 画布地图（.cfiwv/groups.yaml）',
    type: 'object',
    required: ['schema'],
    properties: {
        schema: { const: GROUPS_SCHEMA },
        summary: { type: 'string', maxLength: 200 },
        profile: { enum: ['plugin', 'service', 'library', 'pipeline', 'monolith'] },
        mode: { enum: ['design', 'evidence'] },
        scope: {
            type: 'object',
            description: '限定预算检查跟随的路径（只统计 paths 内的源文件）',
            properties: {
                paths: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 },
                reason: { type: 'string', maxLength: 200 },
            },
            required: ['paths', 'reason'],
            additionalProperties: false,
        },
        budget_override: {
            type: 'object',
            description: '当实际数量等于声明值时，抑制预算警告',
            properties: {
                reason: { type: 'string', maxLength: 200 },
                roots: { type: 'integer', minimum: 1 },
                leafGroups: { type: 'integer', minimum: 1 },
                l0: { type: 'integer', minimum: 1 },
                edge: { type: 'integer', minimum: 0 },
            },
            required: ['reason'],
            additionalProperties: false,
        },
        includes: { type: 'array', items: { type: 'string', minLength: 1 } },
        bands: { type: 'array', items: BAND },
        // The git commit each repo was at when the map was last verified. A plain string is
        // the root repo's commit (backward compatible); the object form is repo-path -> commit
        // for multi-repo trees (`repo` tool, submodules, several checkouts under one --code).
        verified_at: {
            oneOf: [
                { type: 'string', pattern: '^[0-9a-f]{7,40}$' },
                {
                    type: 'object',
                    additionalProperties: { type: 'string', pattern: '^[0-9a-f]{7,40}$' },
                    minProperties: 1,
                },
            ],
        },
        ...MAP_SECTIONS,
        // Requirements / decisions are project-level: main file only (the fragment schema
        // deliberately does not list them, and the loader reports REQ-IN-FRAGMENT /
        // ADR-IN-FRAGMENT for a fragment that tries).
        requirements: { type: 'array', items: REQUIREMENT, maxItems: 200 },
        knowledge: {
            type: 'object',
            properties: {
                concepts: { type: 'array', maxItems: 500, items: CONCEPT },
                links: { type: 'array', maxItems: 500, items: CONCEPT_LINK },
                paths: { type: 'array', maxItems: 500, items: WALK },
            },
            additionalProperties: false,
        },
        decisions: { type: 'array', items: DECISION, maxItems: 100 },
    },
    // Unknown top-level keys are preserved by the writers (forward compatibility); a typo
    // here is still worth flagging, so the top level is strict like the sections below.
    additionalProperties: false,
};

/** `.cfiwv/maps/*.yaml` — a module-owned fragment of the same map. */
export const FRAGMENT_FILE_SCHEMA: JsonSchema = {
    $schema: JSON_SCHEMA_DRAFT,
    title: 'CFIWV 地图 fragment（.cfiwv/maps/*.yaml）',
    type: 'object',
    required: ['schema'],
    properties: {
        schema: { const: FRAGMENT_SCHEMA },
        id: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' },
        title: { type: 'string' },
        owner: { type: 'string' },
        layer: { type: 'string' },
        band: { type: 'string' },
        includes: { type: 'array', items: { type: 'string', minLength: 1 } },
        views: { type: 'array', items: VIEW },
        ...MAP_SECTIONS,
    },
    additionalProperties: false,
};

const SCENES_V1: JsonSchema = {
    type: 'object',
    required: ['schema', 'scenes'],
    properties: {
        schema: { const: SCENES_SCHEMA },
        scenes: {
            type: 'array',
            items: {
                type: 'object',
                required: ['id', 'beats'],
                properties: {
                    id: { type: 'string', minLength: 1 },
                    title: { type: 'string' },
                    subtitle: { type: 'string' },
                    beats: {
                        type: 'array',
                        // SCENE-NO-BEATS is a loader error; warn-level advice (≤8 beats, a note
                        // per beat) stays out of the schema, which has no severity to express it.
                        minItems: 1,
                        items: {
                            type: 'object',
                            required: ['title', 'syms'],
                            properties: {
                                title: { type: 'string', minLength: 1 },
                                note: { type: 'string' },
                                syms: { type: 'array', items: ID, minItems: 1 },
                                flow: { type: 'array', items: FLOW_PAIR },
                            },
                            additionalProperties: false,
                        },
                    },
                },
                additionalProperties: false,
            },
        },
    },
    additionalProperties: false,
};

const SCENES_V2: JsonSchema = {
    type: 'object',
    required: ['schema', 'scenes'],
    properties: {
        schema: { const: SCENES_SCHEMA_V2 },
        scenes: {
            type: 'array',
            items: {
                type: 'object',
                required: ['id', 'frames'],
                properties: {
                    id: { type: 'string', minLength: 1 },
                    title: { type: 'string' },
                    subtitle: { type: 'string' },
                    interval: { type: ['number', 'string'] },
                    views: { type: 'array', items: { type: 'string', minLength: 1 } },
                    frames: {
                        type: 'array',
                        minItems: 1,
                        items: {
                            type: 'object',
                            required: ['id', 'level', 'steps'],
                            properties: {
                                id: { type: 'string', minLength: 1 },
                                title: { type: 'string' },
                                level: { type: 'integer', minimum: 0 },
                                interval: { type: ['number', 'string'] },
                                steps: {
                                    type: 'array',
                                    minItems: 1,
                                    items: {
                                        type: 'object',
                                        required: ['title', 'syms'],
                                        properties: {
                                            kind: { enum: ['internal', 'flow'] },
                                            title: { type: 'string', minLength: 1 },
                                            note: { type: 'string' },
                                            syms: { type: 'array', items: ID, minItems: 1 },
                                            flow: { type: 'array', items: FLOW_PAIR },
                                            level: { type: 'integer', minimum: 0 },
                                            interval: { type: ['number', 'string'] },
                                            internal: {
                                                type: 'object',
                                                properties: {
                                                    label: { type: 'string', maxLength: 40 },
                                                    count: { type: 'number', minimum: 0 },
                                                    note: { type: 'string', maxLength: 200 },
                                                },
                                                additionalProperties: false,
                                            },
                                            view: { type: 'string', minLength: 1 },
                                        },
                                        additionalProperties: false,
                                    },
                                },
                            },
                            additionalProperties: false,
                        },
                    },
                },
                additionalProperties: false,
            },
        },
    },
    additionalProperties: false,
};

/**
 * `.cfiwv/scenes.yaml` — one file, two live formats. The branches are mutually exclusive
 * (each pins `schema` with a const), so `oneOf` can never match both.
 */
export const SCENES_FILE_SCHEMA: JsonSchema = {
    $schema: JSON_SCHEMA_DRAFT,
    title: 'CFIWV 方案（.cfiwv/scenes.yaml，v1 beats 或 v2 frames+steps）',
    oneOf: [SCENES_V1, SCENES_V2],
};

/** `.cfiwv/views.yaml` — a view is a subset of one level's nodes, never a copy. */
export const ARCHITECTURES_FILE_SCHEMA: JsonSchema = {
    $schema: JSON_SCHEMA_DRAFT,
    title: 'CFIWV architecture scopes',
    type: 'object',
    required: ['schema'],
    properties: {
        schema: { const: 'cfiwv-architectures/1' },
        scopes: {
            type: 'array',
            items: {
                type: 'object',
                required: ['id', 'title', 'kind'],
                properties: {
                    id: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' },
                    title: { type: 'string', minLength: 1 },
                    kind: { enum: ['system', 'subsystem', 'component', 'concept'] },
                    parent: { type: 'string' },
                    status: { enum: ['proposed', 'partial', 'verified'] },
                    description: { type: 'string' },
                },
                additionalProperties: false,
            },
        },
        objects: {
            type: 'array',
            items: {
                type: 'object',
                required: ['id', 'title', 'kind', 'scope'],
                properties: {
                    id: { type: 'string', pattern: '^[A-Za-z0-9_.:-]+$' },
                    title: { type: 'string', minLength: 1 },
                    kind: { enum: ['system', 'subsystem', 'component', 'concept'] },
                    scope: { type: 'string', minLength: 1 },
                    parent: { type: 'string' },
                    status: { enum: ['proposed', 'partial', 'verified'] },
                    description: { type: 'string' },
                },
                additionalProperties: false,
            },
        },
        memberships: {
            type: 'array',
            items: {
                type: 'object',
                required: ['object', 'ref'],
                properties: { object: { type: 'string', minLength: 1 }, ref: { type: 'string', minLength: 1 }, role: { type: 'string' } },
                additionalProperties: false,
            },
        },
        relations: {
            type: 'array',
            items: {
                type: 'object',
                required: ['from', 'to', 'kind'],
                properties: { from: { type: 'string', minLength: 1 }, to: { type: 'string', minLength: 1 }, kind: { enum: ['contains', 'depends_on', 'runtime_flow', 'evidence'] }, label: { type: 'string' } },
                additionalProperties: false,
            },
        },
    },
    additionalProperties: false,
};

export const VIEWS_FILE_SCHEMA: JsonSchema = {
    $schema: JSON_SCHEMA_DRAFT,
    title: 'CFIWV 图（.cfiwv/views.yaml）',
    type: 'object',
    required: ['schema', 'views'],
    properties: {
        schema: { const: VIEWS_SCHEMA },
        views: { type: 'array', items: VIEW },
    },
    additionalProperties: false,
};

/** `.cfiwv/code-map.yaml` — which directory each drawn module owns. */
export const CODEMAP_FILE_SCHEMA: JsonSchema = {
    $schema: JSON_SCHEMA_DRAFT,
    title: 'CFIWV 代码目录分配（.cfiwv/code-map.yaml）',
    type: 'object',
    required: ['schema'],
    properties: {
        schema: { const: CODEMAP_SCHEMA },
        notes: { type: 'string' },
        layout: {
            type: 'array',
            items: {
                type: 'object',
                required: ['path'],
                properties: {
                    path: { type: 'string', minLength: 1 },
                    note: { type: 'string' },
                },
                additionalProperties: false,
            },
        },
        modules: {
            type: 'array',
            items: {
                type: 'object',
                required: ['id', 'dir'],
                properties: {
                    id: { type: 'string', minLength: 1 },
                    dir: { type: 'string', minLength: 1 },
                    files: { type: 'array', items: { type: 'string', minLength: 1 } },
                    entry: { type: 'string', minLength: 1 },
                    lang: { enum: ['cpp', 'c', 'ts', 'js', 'py'] },
                    note: { type: 'string' },
                },
                additionalProperties: false,
            },
        },
    },
    additionalProperties: false,
};

export interface MapSchemaEntry {
    /** File name under `media/schemas/`, without `.json`. */
    name: string;
    /** Path relative to the workspace root. */
    file: string;
    /** Glob(s) for `contributes.yamlValidation`. */
    fileMatch: string[];
    schema: JsonSchema;
}

/** `.cfiwv/aliases.yaml` — short names for symbol ids. */
export const ALIASES_FILE_SCHEMA: JsonSchema = {
    $schema: JSON_SCHEMA_DRAFT,
    title: 'CFIWV 符号别名（.cfiwv/aliases.yaml）',
    type: 'object',
    required: ['schema'],
    properties: {
        schema: { const: ALIASES_SCHEMA },
        notes: { type: 'string' },
        aliases: {
            type: 'object',
            description: '名字（不带 $）→ 符号 id；在 map/scenes/views 里写 $名字',
            propertyNames: { pattern: '^[A-Za-z_][A-Za-z0-9_.-]*$' },
            additionalProperties: { type: 'string', minLength: 1 },
        },
    },
    additionalProperties: false,
};

/** Every authored file the tool knows how to check, in the order `map schema` prints them. */
export const MAP_SCHEMAS: readonly MapSchemaEntry[] = [
    { name: 'architectures', file: '.cfiwv/architectures.yaml', fileMatch: ['.cfiwv/architectures.yaml', '.cfiwv/architectures.yml'], schema: ARCHITECTURES_FILE_SCHEMA },
    { name: 'groups', file: '.cfiwv/groups.yaml', fileMatch: ['.cfiwv/groups.yaml', '.cfiwv/groups.yml'], schema: GROUPS_FILE_SCHEMA },
    { name: 'fragment', file: '.cfiwv/maps/*.yaml', fileMatch: ['.cfiwv/maps/*.yaml', '.cfiwv/maps/*.yml'], schema: FRAGMENT_FILE_SCHEMA },
    { name: 'scenes', file: '.cfiwv/scenes.yaml', fileMatch: ['.cfiwv/scenes.yaml', '.cfiwv/scenes.yml'], schema: SCENES_FILE_SCHEMA },
    { name: 'views', file: '.cfiwv/views.yaml', fileMatch: ['.cfiwv/views.yaml', '.cfiwv/views.yml'], schema: VIEWS_FILE_SCHEMA },
    { name: 'code-map', file: '.cfiwv/code-map.yaml', fileMatch: ['.cfiwv/code-map.yaml', '.cfiwv/code-map.yml'], schema: CODEMAP_FILE_SCHEMA },
    { name: 'aliases', file: '.cfiwv/aliases.yaml', fileMatch: ['.cfiwv/aliases.yaml', '.cfiwv/aliases.yml'], schema: ALIASES_FILE_SCHEMA },
];
