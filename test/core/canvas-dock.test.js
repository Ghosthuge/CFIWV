// test/core/canvas-dock.test.js
// UX4 acceptance, host-free side: the diagram dock is a bottom bar, not a left column.
//   1. height rules [200px, 60vh], splitter drag and persistence hook;
//   2. an open dock follows the scene step: an authored view / explicit dressing wins,
//      otherwise the reader's hand-picked dressing follows, otherwise the level default;
//   3. structure: the dock lives AFTER `.cf-body` inside `.cf-app` (in flow, bottom edge,
//      the board gets shorter instead of being covered) and the floating window is gone.
// The real-browser behaviour (open / kind tabs / close / Esc / no overlap) is asserted in
// scripts/interaction-smoke.mjs and scripts/canvas-smoke.mjs.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const canvasDir = path.join(REPO, 'media', 'canvas');
const dock = require(path.join(canvasDir, 'dockLayout.js'));
const highlight = require(path.join(canvasDir, 'sceneHighlight.js'));

// ---- 1. the dock is a resizable bottom bar, never a floating window ---------------------
{
    assert.strictEqual(dock.MIN_DOCK_H, 200, 'minimum height is 200px');
    assert.strictEqual(dock.DEFAULT_DOCK_H, 340, 'default height is 340px');
    assert.strictEqual(dock.MAX_DOCK_VH, 0.6, 'maximum dock share is 60vh');
    assert.strictEqual(dock.TOPBAR_H, 40, 'the top bar reservation is 40px');
    assert.strictEqual(dock.CANVAS_MIN_H, 240, 'the canvas floor is 240px');
    assert.strictEqual(dock.RAIL_H, 36, 'the collapsed rail is 36px');

    assert.strictEqual(dock.clampDockHeight(undefined, 900), 340, 'junk height falls back to the default');
    assert.strictEqual(dock.clampDockHeight(100, 900), 200, 'too short clamps up to 200');
    assert.strictEqual(dock.clampDockHeight(340, 900), 340, 'a sane height is kept');
    // 900 - 40 (top bar) - 240 (canvas floor) = 620 beats 60vh (540) at 900.
    assert.strictEqual(dock.dockMaxHeight(900), 540, '60vh caps the dock at 900');
    assert.strictEqual(dock.clampDockHeight(1200, 900), 540, 'too tall clamps to 60vh');
    assert.strictEqual(dock.clampDockHeight(600, 600), 320, 'the canvas floor caps the dock before 60vh at 600');
    assert.strictEqual(dock.clampDockHeight(340, 400), 200, 'a tiny viewport still allows the 200 floor');
    assert.strictEqual(dock.dragDockHeight(340, -100, 900), 440, 'dragging the top edge up grows the dock');
    assert.strictEqual(dock.dragDockHeight(340, 500, 900), 200, 'dragging down stops at the minimum');
    assert.strictEqual(dock.dragDockHeight(340, -99999, 900), 540, 'dragging far up stops at 60vh');
    console.log('ok - dock height clamps to [200px, min(60vh, viewport - 40 - 240)] (default 340px)');
}

// ---- 2. an open dock follows the scene; a step never silently opens it ------------------
{
    const authored = [{ id: 'open-command-l1', level: 1 }];
    assert.strictEqual(highlight.refreshStepViewRequest(null, [], 0, null), null, 'no step = no refresh');

    assert.deepStrictEqual(
        highlight.refreshStepViewRequest({ level: 0, view: 'sequence' }, [], 0, { kind: 'swimlane' }),
        { kind: 'sequence' },
        'an explicit step dressing wins over the previous one',
    );
    assert.deepStrictEqual(
        highlight.refreshStepViewRequest({ level: 1, view: 'open-command-l1' }, authored, 1, { kind: 'callflow' }),
        { viewId: 'open-command-l1' },
        'an authored view referenced by the step is re-opened by id',
    );
    assert.deepStrictEqual(
        highlight.refreshStepViewRequest({ level: 1 }, [], 1, { kind: 'sequence' }),
        { kind: 'sequence' },
        'a hand-picked dressing follows the reader to the next step',
    );
    assert.deepStrictEqual(
        highlight.refreshStepViewRequest({ level: 2 }, [], 2, null),
        { kind: 'framework' },
        'with no previous picture the level default is used',
    );
    assert.deepStrictEqual(
        highlight.refreshStepViewRequest({ level: 0 }, [], 0, { kind: 'bogus' }),
        { kind: 'swimlane' },
        'a junk previous kind is ignored',
    );
    assert.deepStrictEqual(
        highlight.refreshStepViewRequest({ level: 1 }, [], 1, { kind: 'framework' }),
        { kind: 'swimlane' },
        'an L2 framework picture never leaks onto an L1 step (the dock has no framework tab there)',
    );
    assert.deepStrictEqual(
        highlight.refreshStepViewRequest({ level: 0 }, [], 0, { kind: 'callflow' }),
        { kind: 'callflow' },
        'a dressing the new level offers still follows the step',
    );
    console.log('ok - the open dock follows the step (authored view / step dressing / reader choice)');
}

// ---- 2b. short viewports: rail instead of squeezing the canvas -------------------------
{
    assert.strictEqual(dock.canDock(900), true, '900px can host a 200px dock and a 240px canvas');
    assert.strictEqual(dock.canDock(480), true, '480px is exactly enough (200 + 240 + 40)');
    assert.strictEqual(dock.canDock(479), false, 'one pixel less cannot host the minimum dock');
    assert.strictEqual(dock.canDock(400), false, '400px cannot host dock + canvas floor');
    assert.strictEqual(dock.dockCapacity(900), 620);
    assert.strictEqual(dock.dockMaxHeight(900), 540, 'at 900 60vh, not the canvas floor, is the cap');
    assert.strictEqual(dock.dockMaxHeight(600), 320, 'the canvas floor caps the dock at 600 too');

    // The invariant is the whole point of the fix: an expanded dock never eats the canvas
    // floor, a collapsed one keeps the top bar inside the viewport, and the flex column
    // always adds up to the viewport height.
    for (const height of [400, 479, 480, 600, 720, 900, 1080]) {
        const plan = dock.dockPlan(340, height);
        assert.strictEqual(
            plan.dockHeight + plan.canvasHeight + dock.TOPBAR_H,
            height,
            `${height}px: dock + board + top bar must fill the viewport`,
        );
        if (plan.forcedRail) {
            assert.strictEqual(plan.dockHeight, dock.RAIL_H, `${height}px: a forced rail is 36px`);
        } else {
            assert.ok(plan.canvasHeight >= dock.CANVAS_MIN_H, `${height}px: the canvas keeps its floor`);
            assert.ok(plan.dockHeight >= dock.MIN_DOCK_H, `${height}px: an expanded dock keeps its minimum`);
        }
    }
    // Pinned behaviour the browser test repeats at 400/480/900.
    assert.deepStrictEqual(dock.dockPlan(340, 400), { forcedRail: true, dockHeight: 36, canvasHeight: 324 });
    assert.deepStrictEqual(dock.dockPlan(340, 479), { forcedRail: true, dockHeight: 36, canvasHeight: 403 });
    assert.deepStrictEqual(dock.dockPlan(340, 480), { forcedRail: false, dockHeight: 200, canvasHeight: 240 });
    assert.deepStrictEqual(dock.dockPlan(340, 900), { forcedRail: false, dockHeight: 340, canvasHeight: 520 });
    // A fractional viewport (browser zoom) plans as one whole height, and a viewport shorter
    // than the top bar + rail never reports a negative board.
    assert.deepStrictEqual(dock.dockPlan(340, 900.4), dock.dockPlan(340, 900), 'a fractional viewport rounds once');
    assert.ok(dock.dockPlan(340, 30).canvasHeight >= 0, 'a viewport shorter than the shell still has a board');
    console.log('ok - short viewports fold the dock into a 36px rail instead of squeezing the canvas');
}

// ---- 3. structure: in flow, below the board; no floating window left -------------------
{
    const app = fs.readFileSync(path.join(canvasDir, 'app.jsx'), 'utf8');
    const css = fs.readFileSync(path.join(canvasDir, 'canvas.css'), 'utf8');
    const dockSource = fs.readFileSync(path.join(canvasDir, 'viewDock.jsx'), 'utf8');

    // The old floating window is gone from the code and the stylesheet: a regression that
    // renders it again would miss `.cf-bottom-dock` in the browser checks (and this one).
    assert.ok(!app.includes('ViewsWindow'), 'app.jsx no longer imports the floating window');
    assert.ok(!app.includes('cf-view-window'), 'app.jsx no longer requests a floating window');
    assert.ok(!app.includes('saveViewWindow'), 'the dock has no floating rect to persist');
    assert.ok(!css.includes('.cf-view-window'), 'the floating window style is gone from canvas.css');
    assert.ok(!css.includes('.cf-view-resize'), 'the resize corner is gone from canvas.css');
    assert.ok(!css.includes('.cf-left-dock'), 'the left column dock style is gone from canvas.css');
    assert.ok(!dockSource.includes('cf-left-dock'), 'the dock no longer renders a left column');

    assert.ok(dockSource.includes('className="cf-bottom-dock"'), 'the dock renders .cf-bottom-dock');
    assert.ok(dockSource.includes('cf-dock-resizer'), 'the dock offers a drag splitter');
    assert.ok(dockSource.includes('dockPlan('), 'the dock height/rail decision comes from dockPlan()');
    assert.ok(dockSource.includes("data-forced"), 'a forced rail is marked in the DOM');
    assert.ok(dockSource.includes('aria-valuemax'), 'the splitter announces its maximum height');
    assert.ok(dockSource.includes('writeViewState({ ...readViewState(), dockHeight'), 'the height is remembered in the webview state');
    assert.ok(dockSource.includes('role="separator"'), 'the splitter is announced as a separator');
    assert.ok(dockSource.includes('aria-orientation="horizontal"'), 'the splitter is horizontal (it drags the top edge)');

    // Position: the dock is the child AFTER the board row, below `.cf-body` — an overlay or a
    // side column would leave the board height untouched (the browser check catches that).
    const bodyAt = app.indexOf('className="cf-body"');
    const dockAt = app.indexOf('<ViewDock');
    const canvasAt = app.indexOf('className="cf-canvas"');
    const rightAt = app.indexOf('className="cf-right"');
    assert.ok(bodyAt > 0, 'app.jsx renders .cf-body');
    assert.ok(dockAt > bodyAt, 'the dock renders after the board row inside .cf-app');
    assert.ok(canvasAt > bodyAt && canvasAt < dockAt, 'the canvas is still inside the board row');
    assert.ok(rightAt > bodyAt && rightAt < dockAt, 'the right pane is still inside the board row');

    const start = css.indexOf('.cf-bottom-dock {');
    assert.ok(start > 0, 'canvas.css defines .cf-bottom-dock');
    const block = css.slice(start, css.indexOf('}', start));
    assert.ok(block.includes('flex: 0 0 auto'), 'the dock is an in-flow flex child (the board shortens)');
    assert.ok(block.includes('position: relative'), 'the dock is positioned in flow, not fixed');
    assert.ok(!block.includes('position: fixed'), 'the dock is not an overlay');
    assert.ok(block.includes('border-top'), 'the dock is separated from the board by its top border');
    // The old `max-width: max(360px, 60vw)` let a narrow viewport push the canvas to 0.
    assert.ok(!css.includes('max(360px, 60vw)'), 'CSS no longer overrides the canvas-floor clamp');
    assert.ok(!css.includes('max(200px, 60vh)'), 'CSS no longer overrides the canvas-floor clamp');
    assert.ok(block.includes('max-height: 60vh'), 'the stylesheet keeps the 60vh backstop only');
    const resizer = css.indexOf('.cf-dock-resizer {');
    assert.ok(resizer > 0, 'canvas.css styles the splitter');
    assert.ok(css.slice(resizer, css.indexOf('}', resizer)).includes('cursor: row-resize'), 'the splitter drags vertically');
    console.log('ok - dock renders in flow below the board; floating window removed');
}

console.log('OK canvas-dock: height rules, step-follow request, in-flow placement');
