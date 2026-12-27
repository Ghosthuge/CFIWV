// Editor authoring uses the same scene v2 parser and canvas projection as playback.
import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'util';
import * as yaml from 'js-yaml';
import { expandAliases, loadAliases } from './alias';
import { buildCanvasModel } from './canvasModel';
import { loadMapDoc, type CanvasDoc } from './groups';
import { SCENES_SCHEMA_V2, validateScenes2 } from './scenes2';

interface DraftStep {
    level: number;
    title: string;
    note: string;
    interval: number;
    syms: string[];
    flow: [string, string][];
}
export interface SceneDraft {
    id: string;
    title: string;
    subtitle: string;
    steps: DraftStep[];
}

function check(ok: unknown, message: string): asserts ok {
    if (!ok) throw new Error(message);
}

function toScene(doc: CanvasDoc, draft: SceneDraft) {
    check(
        draft && typeof draft.id === 'string' && /^[a-z][a-z0-9_-]{0,63}$/i.test(draft.id),
        '方案 ID 请用字母开头，限 64 位字母、数字、短横线或下划线',
    );
    check(typeof draft.title === 'string' && draft.title.trim() && typeof draft.subtitle === 'string', '请填写方案名称');
    check(Array.isArray(draft.steps) && draft.steps.length, '请先加入一个步骤');
    const frames: { id: string; level: number; title: string; steps: object[] }[] = [];
    const byLevel = new Map<number, ReturnType<typeof buildCanvasModel>>();
    draft.steps.forEach((step, i) => {
        const at = '第 ' + (i + 1) + ' 步';
        check(step && (step.level === 0 || doc.groups.some((g) => g.level === step.level)), at + ' 层级无效');
        const { level, syms, flow, interval, title, note } = step;
        check(typeof title === 'string' && title.trim() && typeof note === 'string', at + ' 需要标题');
        check(Number.isFinite(interval) && interval >= 1 && interval <= 60, at + ' 间隔为 1 到 60 秒');
        if (!byLevel.has(level)) byLevel.set(level, buildCanvasModel({ ...doc, layout: {}, level }));
        const model = byLevel.get(level)!;
        check(
            Array.isArray(syms) && syms.length && syms.every((id) => model.nodes.some((n) => n.sym === id)),
            at + ' 对象不在该层，请检查地图',
        );
        check(Array.isArray(flow) && (syms.length === 1 ? !flow.length : flow.length > 0), at + ' 请明确交互方向');
        for (const pair of flow) {
            check(
                Array.isArray(pair) && pair.length === 2 && model.edges.some((e) => e.from === pair[0] && e.to === pair[1]),
                at + ' 没有对应的同向边',
            );
        }
        if (frames.at(-1)?.level !== level)
            frames.push({
                id: 'frame-' + (frames.length + 1),
                level,
                title: ['函数', '构件', '模块'][level] ?? 'L' + level,
                steps: [],
            });
        frames.at(-1)!.steps.push({
            title: title.trim(),
            note: note.trim(),
            interval,
            syms,
            ...(flow.length ? { kind: 'flow', flow } : { kind: 'internal' }),
        });
    });
    return { id: draft.id, title: draft.title.trim(), subtitle: draft.subtitle.trim(), frames };
}

// Only append to an ordinary list. Reparse the result to prove that existing
// entries, including aliases, survived exactly. Never reserialize the old file.
function appendText(before: string, scene: ReturnType<typeof toScene>) {
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    const raw = yaml.load(before) as { schema: string; scenes: { id: string }[] } | undefined;
    const empty = !before.replace(/^\s*#.*$/gm, '').trim();
    check(
        empty || (raw?.schema === SCENES_SCHEMA_V2 && Array.isArray(raw.scenes)),
        '仅支持追加到 v2 方案列表。请先检查或迁移 scenes.yaml，原文件未修改',
    );
    const existing = raw?.scenes ?? [];
    check(!existing.some((s) => s?.id === scene.id), '方案 ID 已存在，请换一个 ID');
    const base = empty
        ? before + (before ? eol : '') + 'schema: ' + SCENES_SCHEMA_V2 + eol + 'scenes:'
        : before.replace(/^scenes:[ \t]*\[\s*\]([ \t]*(?:#.*)?)$/m, 'scenes:$1');
    const indent = base.match(/^scenes:[ \t]*(?:#.*)?\r?\n(?:[ \t]*#.*\r?\n|[ \t]*\r?\n)*( *)- /m)?.[1] ?? '  ';
    const block = yaml
        .dump([scene], { lineWidth: -1, noRefs: true })
        .trimEnd()
        .split('\n')
        .map((s) => indent + s)
        .join(eol);
    const next = base + (base.endsWith('\n') ? '' : eol) + block + eol;
    const expected = { ...(raw ?? { schema: SCENES_SCHEMA_V2 }), scenes: [...existing, scene] };
    check(isDeepStrictEqual(yaml.load(next), expected), '无法安全追加，请确认 scenes 是最后一个顶层列表');
    return next;
}

export function prepareScene(root: string, draft: SceneDraft, saveRevision?: string) {
    const { doc, errors } = loadMapDoc(root);
    check(!doc.parseError && !errors.length, '请先修复项目地图');
    const dir = path.join(root, '.cfiwv');
    const file = path.join(dir, 'scenes.yaml');
    check(
        !fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink() &&
            !fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink(),
        '方案路径不能为符号链接',
    );
    const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
    const before = read();
    const scene = toScene(doc, draft);
    const next = appendText(before, scene);
    const aliases = loadAliases(root).table;
    check(isDeepStrictEqual(expandAliases(scene, aliases), scene), '请勿将别名作为步骤文本或 ID');
    const model = buildCanvasModel({ ...doc, layout: {}, level: 0 });
    const result = validateScenes2(model, expandAliases(yaml.load(next), aliases));
    const error = result.issues.find((issue) => issue.severity === 'error');
    const play = result.scenes.find((s) => s.id === scene.id);
    check(!error && play, error?.detail ?? '方案没有可播放的步骤');
    const revision = createHash('sha256')
        .update(JSON.stringify([doc, next]))
        .digest('hex');
    if (saveRevision !== undefined) {
        check(revision === saveRevision && read() === before, '地图、方案或草稿已变化，请重新试播');
        const tmp = file + '.' + randomUUID() + '.tmp';
        try {
            fs.writeFileSync(tmp, next, { encoding: 'utf8', flag: 'wx' });
            check(read() === before, '方案已变化，请重新试播');
            fs.renameSync(tmp, file);
        } finally {
            if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        }
    }
    return { scene: play, revision, warnings: result.issues.filter((i) => i.sceneId === scene.id).map((i) => i.detail) };
}
