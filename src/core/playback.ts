// src/core/playback.ts
// Runtime model for "方案" playback (v2): a scene is authored as frames (抽象层) that
// contain steps. A step is either:
//   - `internal`: exactly one node — "this component is working inside"
//   - `flow`: two or more nodes — "these interact; the arrows animate in order"
//
// This module is pure (types + functions, no fs) so the webview can import it and the
// host can test it. The authored YAML shape lives in scenes2.ts; this is what both sides
// play. v1 scenes (flat beats) convert via `fromV1` so old files keep working.

import type { Scene, SceneBeat } from './scenes';

/** Playback interval: user asked for seconds, minimum 1s, no speed multiplier. */
export const MIN_INTERVAL_MS = 1000;
export const MAX_INTERVAL_MS = 60000;
export const DEFAULT_INTERVAL_MS = 3000;

export type StepKind = 'internal' | 'flow';

/** Hand-authored "what is happening inside this component" payload (not derived). */
export interface StepInternal {
    /** Short label shown on the badge, e.g. "probe 阶段". */
    label?: string;
    /** Optional count (suggested from facts when available), e.g. 7. */
    count?: number;
    note?: string;
}

export interface PlayStep {
    /** 0-based, unique within the scene (flat order across frames). */
    index: number;
    sceneId: string;
    /** Frame this step belongs to (undefined for v1 scenes). */
    frameId?: string;
    frameTitle?: string;
    /** 0 = L0 函数, 1 = L1 构件, 2 = L2 模块 (3 = legacy whole view, clamped by the host). */
    level: number;
    kind: StepKind;
    title: string;
    note?: string;
    syms: string[];
    flow: Array<[string, string]>;
    internal?: StepInternal;
    /** Milliseconds this step stays on screen (already normalized/clamped). */
    intervalMs: number;
    /** Optional projection view: the drawer opens this dressing when the step starts. */
    view?: string;
}

export interface PlayFrame {
    id: string;
    title?: string;
    level: number;
    /** Indexes into PlayScene.steps. */
    from: number;
    count: number;
}

export interface PlayScene {
    id: string;
    title: string;
    subtitle?: string;
    intervalMs: number;
    frames: PlayFrame[];
    steps: PlayStep[];
    /** Recommended diagrams for this scene, by `views.yaml` id (0-2 of them). */
    views?: string[];
}

export type PlayIssueSeverity = 'error' | 'warn';

export interface PlayIssue {
    code: string;
    severity: PlayIssueSeverity;
    sceneId: string;
    frameIndex?: number;
    stepIndex?: number;
    detail: string;
}

/** Accepts seconds (number) or "3s"/"3" strings; clamps to [1s, 60s]. */
export function intervalMsOf(value: unknown, fallback = DEFAULT_INTERVAL_MS): number {
    let seconds: number | undefined;
    if (typeof value === 'number' && Number.isFinite(value)) {
        seconds = value;
    } else if (typeof value === 'string') {
        const parsed = Number(value.trim().replace(/s(ec(onds)?)?$/i, ''));
        if (Number.isFinite(parsed)) {
            seconds = parsed;
        }
    }
    if (seconds === undefined || seconds <= 0) {
        return fallback;
    }
    return clampInterval(seconds * 1000);
}

export function clampInterval(ms: number): number {
    if (!Number.isFinite(ms) || ms <= 0) {
        return DEFAULT_INTERVAL_MS;
    }
    return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(ms)));
}

/** Frame a flat step index belongs to (undefined if the scene has no frames). */
export function frameOfStep(scene: PlayScene, index: number): PlayFrame | undefined {
    return scene.frames.find((frame) => index >= frame.from && index < frame.from + frame.count);
}

export function stepAt(scene: PlayScene, index: number): PlayStep | undefined {
    if (!scene.steps.length) {
        return undefined;
    }
    return scene.steps[Math.min(scene.steps.length - 1, Math.max(0, index))];
}

export function clampIndex(scene: PlayScene, index: number): number {
    if (!Number.isFinite(index)) {
        return 0;
    }
    return Math.min(scene.steps.length - 1, Math.max(0, Math.trunc(index)));
}

/** Next index, or null when the current step is the last one (auto-play stops there). */
export function nextIndex(scene: PlayScene, index: number): number | null {
    const target = index + 1;
    return target < scene.steps.length ? target : null;
}

export function prevIndex(scene: PlayScene, index: number): number {
    return Math.max(0, index - 1);
}

export function isLastStep(scene: PlayScene, index: number): boolean {
    return index >= scene.steps.length - 1;
}

/** Progress label for the transport bar, e.g. "步 3/12 · L2 模块". */
export function progressLabel(scene: PlayScene, index: number, levelLabel: (level: number) => string = (l) => `L${l}`): string {
    const step = stepAt(scene, index);
    if (!step) {
        return `步 0/${scene.steps.length}`;
    }
    return `步 ${step.index + 1}/${scene.steps.length} · ${levelLabel(step.level)}`;
}

// ---------------------------------------------------------------------------
// v1 compatibility: flat beats become one implicit frame at L0.
// ---------------------------------------------------------------------------

const inferKind = (beat: SceneBeat): StepKind => (beat.syms.length > 1 ? 'flow' : 'internal');

function beatToStep(beat: SceneBeat, index: number, sceneId: string, intervalMs: number): PlayStep {
    return {
        index,
        sceneId,
        level: 0,
        kind: inferKind(beat),
        title: beat.title,
        note: beat.note,
        syms: beat.syms.slice(),
        flow: (beat.flow || []).map((pair) => [pair[0], pair[1]] as [string, string]),
        intervalMs,
    };
}

export function fromV1(scene: Scene, intervalMs = DEFAULT_INTERVAL_MS): PlayScene {
    const resolved = clampInterval(intervalMs);
    const steps = (scene.beats || []).map((beat, index) => beatToStep(beat, index, scene.id, resolved));
    return {
        id: scene.id,
        title: scene.title,
        subtitle: scene.subtitle,
        intervalMs: resolved,
        frames: steps.length > 0
            ? [{ id: 'main', level: 0, from: 0, count: steps.length }]
            : [],
        steps,
    };
}

// ---------------------------------------------------------------------------
// Player state helpers (no React, no timers: the caller owns the clock).
// ---------------------------------------------------------------------------

export interface PlayerCursor {
    sceneId: string;
    index: number;
    playing: boolean;
}

export function startCursor(scene: PlayScene, playing = false): PlayerCursor {
    return { sceneId: scene.id, index: 0, playing };
}

/** Advance one step; on the last step auto-play stops (playing=false) but stays there. */
export function advance(scene: PlayScene, cursor: PlayerCursor): PlayerCursor {
    const next = nextIndex(scene, cursor.index);
    if (next === null) {
        return { ...cursor, playing: false };
    }
    return { ...cursor, index: next };
}

export function rewind(scene: PlayScene, cursor: PlayerCursor): PlayerCursor {
    return { ...cursor, index: prevIndex(scene, cursor.index) };
}

/** Interval for a step, allowing per-step override (already merged by the validator). */
/**
 * Precedence for the auto-advance timer: the user's box > the step's own interval >
 * the scene's interval (which already carries the global default when the file is silent).
 */
export function effectiveIntervalMs(
    step: { intervalMs?: number } | null | undefined,
    scene: { intervalMs?: number } | null | undefined,
    overrideSec: number | null | undefined,
    fallbackMs: number = DEFAULT_INTERVAL_MS
): number {
    if (overrideSec != null && Number.isFinite(overrideSec)) {
        return clampInterval(overrideSec * 1000);
    }
    const own = step && Number.isFinite(step.intervalMs) && step.intervalMs ? step.intervalMs : 0;
    if (own) {
        return clampInterval(own);
    }
    const sceneMs = scene && Number.isFinite(scene.intervalMs) && scene.intervalMs ? scene.intervalMs : 0;
    return sceneMs ? clampInterval(sceneMs) : clampInterval(fallbackMs);
}

export function intervalForStep(step: PlayStep | undefined, fallbackMs: number): number {
    return step ? clampInterval(step.intervalMs || fallbackMs) : clampInterval(fallbackMs);
}
