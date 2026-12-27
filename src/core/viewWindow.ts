/**
 * Geometry of the floating diagram window.
 *
 * The window is a local convenience, not a diagram property: its rect is persisted in
 * `.cfiwv/local/view-window.json` (git-ignored) and normalised here so a broken or
 * hand-edited file can never produce an off-screen or zero-sized window.
 */

export interface ViewRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface ViewWindowDoc {
    schema: 'cfiwv-view-window/1';
    rect: ViewRect;
}

export const VIEW_WINDOW_SCHEMA = 'cfiwv-view-window/1';
export const VIEW_WINDOW_MIN_W = 360;
export const VIEW_WINDOW_MIN_H = 240;
export const VIEW_WINDOW_DEFAULT: ViewRect = { x: 80, y: 72, width: 900, height: 580 };

function num(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
}

/** Coerce anything into a usable rect: defaults for junk, minimum size, inside the viewport. */
export function normaliseViewRect(raw: unknown, viewport?: { width: number; height: number }): ViewRect {
    const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const rect: ViewRect = {
        x: num(source.x, VIEW_WINDOW_DEFAULT.x),
        y: num(source.y, VIEW_WINDOW_DEFAULT.y),
        width: Math.max(VIEW_WINDOW_MIN_W, num(source.width, VIEW_WINDOW_DEFAULT.width)),
        height: Math.max(VIEW_WINDOW_MIN_H, num(source.height, VIEW_WINDOW_DEFAULT.height)),
    };
    if (viewport && viewport.width > 0 && viewport.height > 0) {
        rect.width = Math.min(rect.width, Math.max(VIEW_WINDOW_MIN_W, Math.round(viewport.width - 24)));
        rect.height = Math.min(rect.height, Math.max(VIEW_WINDOW_MIN_H, Math.round(viewport.height - 48)));
        rect.x = Math.max(0, Math.min(rect.x, Math.round(viewport.width - rect.width - 12)));
        rect.y = Math.max(0, Math.min(rect.y, Math.round(viewport.height - rect.height - 12)));
    } else {
        rect.x = Math.max(0, rect.x);
        rect.y = Math.max(0, rect.y);
    }
    return rect;
}

export function viewWindowDoc(raw: unknown): ViewWindowDoc {
    const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    return { schema: VIEW_WINDOW_SCHEMA, rect: normaliseViewRect(source.rect) };
}
