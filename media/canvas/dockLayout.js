// media/canvas/dockLayout.js
// Geometry of the bottom diagram dock (UX4).
//
// The dock is an in-flow bar under the board, not a floating window and not a side column:
// a wide picture needs width, so the bottom edge is the only place that gives it some without
// covering anything. It must never squeeze the canvas below its floor, so its height is capped
// by BOTH 60vh and
//     viewport - top bar - canvas floor.
// When even the minimum height would break the canvas floor, the dock is not rendered as a
// squeezed strip: `dockPlan()` folds it into the thin rail instead.
//
// The rules are pure so a node test can pin them without a DOM. canvas.css mirrors the 60vh
// backstop.

/** The dock never gets shorter than this, so the picture stays readable. */
export const MIN_DOCK_H = 200;
/** Default height when the user never dragged the splitter. */
export const DEFAULT_DOCK_H = 340;
/** The dock may use at most this share of the viewport height. */
export const MAX_DOCK_VH = 0.6;
/** The top bar above the board (`.cf-topbar`). */
export const TOPBAR_H = 40;
/** The board keeps at least this height while the dock is expanded (the right pane shares the row). */
export const CANVAS_MIN_H = 240;
/** Height of the collapsed dock (the horizontal rail). */
export const RAIL_H = 36;

/** Height left for the dock once the top bar and the canvas floor are reserved. */
export function dockCapacity(viewportHeight) {
    const height = Number(viewportHeight);
    if (!Number.isFinite(height) || height <= 0) {
        return Number.MAX_SAFE_INTEGER;
    }
    return Math.round(height - TOPBAR_H - CANVAS_MIN_H);
}

/** False when even a MIN_DOCK_H dock would starve the canvas below CANVAS_MIN_H. */
export function canDock(viewportHeight) {
    return dockCapacity(viewportHeight) >= MIN_DOCK_H;
}

/** Tallest the dock may get at this viewport (60vh, but never past the canvas floor). */
export function dockMaxHeight(viewportHeight) {
    const height = Number(viewportHeight);
    if (!Number.isFinite(height) || height <= 0) {
        return Number.MAX_SAFE_INTEGER;
    }
    return Math.max(MIN_DOCK_H, Math.min(Math.round(height * MAX_DOCK_VH), dockCapacity(height)));
}

/** Coerce a stored/dragged height into [MIN_DOCK_H, dockMaxHeight]; junk -> default. */
export function clampDockHeight(value, viewportHeight) {
    const height = Number(value);
    const wanted = Number.isFinite(height) ? Math.round(height) : DEFAULT_DOCK_H;
    return Math.max(MIN_DOCK_H, Math.min(wanted, dockMaxHeight(viewportHeight)));
}

/**
 * Height after dragging the splitter `deltaY` px from `startHeight`. The splitter sits on the
 * dock's TOP edge, so dragging up (negative deltaY) makes the dock taller.
 */
export function dragDockHeight(startHeight, deltaY, viewportHeight) {
    const start = Number(startHeight);
    const delta = Number(deltaY);
    return clampDockHeight(
        (Number.isFinite(start) ? start : DEFAULT_DOCK_H) - (Number.isFinite(delta) ? delta : 0),
        viewportHeight,
    );
}

/**
 * What the shell should render for this viewport:
 *   { forcedRail: true,  dockHeight: RAIL_H, canvasHeight }   the viewport is too short
 *   { forcedRail: false, dockHeight,        canvasHeight }    expanded, canvas floor intact
 * An expanded plan always satisfies dockHeight + canvasHeight + TOPBAR_H === viewport
 * and canvasHeight >= CANVAS_MIN_H.
 */
export function dockPlan(desiredHeight, viewportHeight) {
    const raw = Number(viewportHeight);
    if (!Number.isFinite(raw) || raw <= 0) {
        return { forcedRail: false, dockHeight: clampDockHeight(desiredHeight), canvasHeight: Number.MAX_SAFE_INTEGER };
    }
    // One whole height for the whole plan: a fractional viewport (browser zoom / DPR) would
    // otherwise round the three parts independently and miss the sum the flex column relies on.
    const height = Math.round(raw);
    if (!canDock(height)) {
        return { forcedRail: true, dockHeight: RAIL_H, canvasHeight: Math.max(0, height - TOPBAR_H - RAIL_H) };
    }
    const dockHeight = clampDockHeight(desiredHeight, height);
    return { forcedRail: false, dockHeight, canvasHeight: height - TOPBAR_H - dockHeight };
}
