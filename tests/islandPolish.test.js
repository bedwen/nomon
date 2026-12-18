/**
 * tests/islandPolish.test.js
 *
 * Zero-dependency GJS unit and integration-contract tests covering:
 * 1. Expanded-to-compact collapse morph smoothness (no rectangular corner/content squashing)
 * 2. Fullscreen top-edge pointer reveal reliability (wide safe segment, hit-testing, Wayland contracts)
 * 3. Dynamic compact pill width & symmetric spacing (content-driven width with compact-width floor)
 */

import GLib from 'gi://GLib';
import System from 'system';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    runSuites,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {
    computeCompactWidth,
    computeShrinkTransitionStart,
    computeSurfaceBorderRadius,
    computeTopEdgeSegment,
    isPointerInTopEdgeSegment,
} from '../extensions/island/ui/motionLogic.js';

describe('1. Expanded-to-Compact Collapse Morph Smoothness', () => {
    test('computeShrinkTransitionStart() preserves exact bounds when steady and normalizes mid-FLIP transforms', () => {
        // Steady expanded card (identity surface transform) -> no snap needed
        assertDeepEqual(
            computeShrinkTransitionStart({
                curX: 448,
                curY: 8,
                curW: 384,
                curH: 300,
                curTx: 0,
                curTy: 0,
                curSx: 1.0,
                curSy: 1.0,
            }),
            {
                x: 448,
                y: 8,
                width: 384,
                height: 300,
                needsSnap: false,
            }
        );

        // Interrupted mid-expand FLIP transform (50% scale, offset y) -> continuous visual start rect
        assertDeepEqual(
            computeShrinkTransitionStart({
                curX: 448,
                curY: 8,
                curW: 384,
                curH: 300,
                curTx: 10,
                curTy: 4,
                curSx: 0.5,
                curSy: 0.5,
            }),
            {
                x: 554,
                y: 12,
                width: 192,
                height: 150,
                needsSnap: true,
            }
        );
    });

    test('computeSurfaceBorderRadius() keeps 24px during expanded collapse and capsule radius when settled', () => {
        // Shrinking from expanded -> stays at 24px so Cairo smoothly clamps to height/2 at capsule height
        assertEqual(
            computeSurfaceBorderRadius({
                mode: 'compact',
                compactRadius: 16,
                isShrinkingFromExpanded: true,
            }),
            24
        );
        assertEqual(
            computeSurfaceBorderRadius({
                mode: 'compact',
                compactRadius: 13,
                isShrinkingFromExpanded: true,
            }),
            24
        );

        // Settled compact -> exact capsule radius
        assertEqual(
            computeSurfaceBorderRadius({
                mode: 'compact',
                compactRadius: 16,
                isShrinkingFromExpanded: false,
            }),
            16
        );
        assertEqual(
            computeSurfaceBorderRadius({
                mode: 'compact',
                compactRadius: 22,
                isShrinkingFromExpanded: false,
            }),
            22
        );

        // Non-compact modes defer to stylesheet rules
        assertEqual(computeSurfaceBorderRadius({mode: 'expanded', compactRadius: 16}), null);
        assertEqual(computeSurfaceBorderRadius({mode: 'push', compactRadius: 16}), null);
    });

    test('animator.js, islandShell.js, stylesheet.css, and test-visual-scenario.sh satisfy smooth collapse contracts', async () => {
        const [animatorSrc, shellSrc, cssSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/ui/animator.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        assert(animatorSrc.includes('computeShrinkTransitionStart('),
            'animator.js must compute continuous visual start bounds for shrink transitions');
        assert(animatorSrc.includes('pill.ease({'),
            'animator.js must ease pill geometry directly during shrink so surface scale stays 1:1');
        assert(!animatorSrc.includes('scale_x: endSx'),
            'animator.js must not squash surface with non-uniform scale_x/scale_y during shrink');
        assert(!animatorSrc.includes('if (!animate)\n            this._cancelGeometryTransitions(pill);'),
            'animator.js must cancel in-flight geometry transitions on every morphPill call');

        assert(shellSrc.includes('computeSurfaceBorderRadius('),
            'islandShell.js must use computeSurfaceBorderRadius for smooth collapse corners');
        assert(shellSrc.includes('this._shrinkingFromExpanded'),
            'islandShell.js must track expanded-to-compact shrink state for border-radius continuity');

        const pillRuleMatch = cssSrc.match(/\.nomon-island-pill\s*\{[^}]*\}/);
        assert(pillRuleMatch !== null, 'stylesheet.css must define .nomon-island-pill');
        assert(!pillRuleMatch[0].includes('transition-duration'),
            '.nomon-island-pill must not set CSS transition-duration that conflicts with Clutter morph');

        assert(visualSrc.includes('06c-mid-collapse'),
            'test-visual-scenario.sh must capture a mid-collapse screenshot');
        assert(visualSrc.includes('metrics_start "expanded-to-compact"'),
            'test-visual-scenario.sh must measure expanded-to-compact smoothness metrics');
    });
});

describe('2. Fullscreen Top-Edge Pointer Reveal Reliability', () => {
    test('computeTopEdgeSegment() spans most of the top edge with hot-corner margins, HiDPI scaling, and stacked-monitor safety', () => {
        // Standard 1920x1080 single monitor: full safe top edge [64, 1856] (1792px, ~93% of width)
        const seg1080 = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 1920, height: 1080},
            compactWidth: 160,
            scaleFactor: 1,
        });
        assertDeepEqual(seg1080, {x1: 64, x2: 1856, y: 0, height: 6});

        // Compact 1280x720 monitor: full safe top edge [64, 1216] (1152px, 90% of width)
        const seg720 = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 1280, height: 720},
            compactWidth: 150,
            scaleFactor: 1,
        });
        assertDeepEqual(seg720, {x1: 64, x2: 1216, y: 0, height: 6});

        // HiDPI 2x on 3840x2160 monitor: strip height scales to 12px, hot-corner margin scales to 128px
        const seg4k = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 3840, height: 2160},
            compactWidth: 320,
            scaleFactor: 2,
        });
        assertDeepEqual(seg4k, {x1: 128, x2: 3712, y: 0, height: 12});

        // Stacked monitor directly above left-center subtracts overlapping span and picks largest free segment
        const primary = {x: 0, y: 1080, width: 1920, height: 1080};
        const upperLeft = {x: 0, y: 0, width: 1000, height: 1080};
        const segStacked = computeTopEdgeSegment({
            primaryMonitor: primary,
            monitors: [primary, upperLeft],
            compactWidth: 160,
            scaleFactor: 1,
        });
        assertDeepEqual(segStacked, {x1: 1016, x2: 1856, y: 1080, height: 6});

        // Stacked monitor covering entire top edge returns null so vertical travel is never blocked
        const upperFull = {x: 0, y: 0, width: 1920, height: 1080};
        assertEqual(
            computeTopEdgeSegment({
                primaryMonitor: primary,
                monitors: [primary, upperFull],
                compactWidth: 160,
                scaleFactor: 1,
            }),
            null
        );

        // Horizontally adjacent side monitor does not reduce top-edge coverage
        const sideRight = {x: 1920, y: 0, width: 1920, height: 1080};
        const segSide = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 1920, height: 1080},
            monitors: [{x: 0, y: 0, width: 1920, height: 1080}, sideRight],
            compactWidth: 160,
            scaleFactor: 1,
        });
        assertDeepEqual(segSide, {x1: 64, x2: 1856, y: 0, height: 6});
    });

    test('isPointerInTopEdgeSegment() matches off-center and center top-edge arrival while keeping hot-corner margins safe', () => {
        const segment = {x1: 64, x2: 1856, y: 0, height: 6};

        // Center and off-center positions across the wide top edge
        assertEqual(isPointerInTopEdgeSegment(960, 0, segment), true);
        assertEqual(isPointerInTopEdgeSegment(64, 0, segment), true);
        assertEqual(isPointerInTopEdgeSegment(180, 0, segment), true);
        assertEqual(isPointerInTopEdgeSegment(1750, 3.5, segment), true);
        assertEqual(isPointerInTopEdgeSegment(1856, 6, segment), true);

        // Top-left GNOME Hot Corner (0..63), top-right margin (1857..1920), or below strip height
        assertEqual(isPointerInTopEdgeSegment(0, 0, segment), false);
        assertEqual(isPointerInTopEdgeSegment(63, 0, segment), false);
        assertEqual(isPointerInTopEdgeSegment(1857, 0, segment), false);
        assertEqual(isPointerInTopEdgeSegment(960, 7, segment), false);
        assertEqual(isPointerInTopEdgeSegment(960, -1, segment), false);

        // Invalid inputs
        assertEqual(isPointerInTopEdgeSegment(NaN, 0, segment), false);
        assertEqual(isPointerInTopEdgeSegment(960, 0, null), false);
    });

    test('topEdgeBarrier.js and test-visual-scenario.sh satisfy wide top-edge push and Wayland hover-reveal contracts', async () => {
        const [barrierSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/services/topEdgeBarrier.js'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        assert(barrierSrc.includes('const MIN_MONITOR_WIDTH_RATIO = 1.0;'),
            'TopEdgeBarrier must span the full safe top edge (MIN_MONITOR_WIDTH_RATIO = 1.0)');
        assert(barrierSrc.includes('Meta.BarrierDirection.POSITIVE_Y'),
            'TopEdgeBarrier must configure Meta.Barrier to trigger on upward (-Y) push');
        assert(barrierSrc.includes('opacity: 255,'),
            'TopEdgeBarrier hover strip must use full opacity (255) for reliable Clutter/Wayland hit-testing');
        assert(!barrierSrc.includes('opacity: 0,'),
            'TopEdgeBarrier hover strip must not set opacity: 0 which Clutter/Wayland can skip during hit-testing');
        assert(barrierSrc.includes("style: 'background-color: transparent;'"),
            'TopEdgeBarrier hover strip must use transparent CSS styling with full opacity');
        assert(barrierSrc.includes('set_child_above_sibling(this._hoverStrip, null)'),
            'TopEdgeBarrier should raise hover strip above siblings in uiGroup');
        assert(barrierSrc.includes("'motion-event'"),
            'TopEdgeBarrier hover strip must connect motion-event in addition to enter-event');
        assert(barrierSrc.includes("this._barrierScope.connect(global.stage, 'captured-event'"),
            'TopEdgeBarrier must scope stage captured-event motion fallback to _barrierScope (fullscreen-only)');
        assert(barrierSrc.includes('isPointerInTopEdgeSegment('),
            'TopEdgeBarrier must hit-test pointer coordinates via isPointerInTopEdgeSegment');
        assert(barrierSrc.includes('computeTopEdgeSegment('),
            'TopEdgeBarrier must compute safe top-edge segment via computeTopEdgeSegment');

        assert(visualSrc.includes('FS_HOVER_PILL_POS='),
            'test-visual-scenario.sh must verify pure top-edge hover reveal');
        assert(visualSrc.includes('FS_PUSH_PILL_POS='),
            'test-visual-scenario.sh must verify off-center wide top-edge upward push reveal');
    });
});

describe('3. Dynamic Compact Pill Width & Symmetric Spacing', () => {
    test('computeCompactWidth() fits actual measured content without hardcoded extra-width bloat', () => {
        // Laptop idle (workspace badge + clock + battery) measured at 158px with default floor 150px -> 162px (not 240px!)
        assertEqual(
            computeCompactWidth({
                compactBase: 150,
                measuredNaturalWidth: 158,
                chromeAllowance: 4,
                fallbackExtraWidth: 90,
            }),
            162
        );

        // System stats enabled (measured at 281px) -> 285px (not 412px!)
        assertEqual(
            computeCompactWidth({
                compactBase: 150,
                measuredNaturalWidth: 281,
                chromeAllowance: 4,
                fallbackExtraWidth: 262,
            }),
            285
        );

        // Minimal content (clock + workspace badge = 102px):
        // - With default compact-width floor 150px -> 150px
        assertEqual(
            computeCompactWidth({
                compactBase: 150,
                measuredNaturalWidth: 102,
                chromeAllowance: 4,
                fallbackExtraWidth: 32,
            }),
            150
        );
        // - With user-lowered compact-width floor 80px -> tight 106px fit
        assertEqual(
            computeCompactWidth({
                compactBase: 80,
                measuredNaturalWidth: 102,
                chromeAllowance: 4,
                fallbackExtraWidth: 32,
            }),
            106
        );
        // - With user-raised compact-width floor 220px -> respects 220px floor
        assertEqual(
            computeCompactWidth({
                compactBase: 220,
                measuredNaturalWidth: 102,
                chromeAllowance: 4,
                fallbackExtraWidth: 32,
            }),
            220
        );

        // Off-stage fallback before first map (measuredNaturalWidth === 0) uses fallback extras
        assertEqual(
            computeCompactWidth({
                compactBase: 150,
                measuredNaturalWidth: 0,
                chromeAllowance: 4,
                fallbackExtraWidth: 90,
                activityExtraWidth: 96,
                recordingExtraWidth: 64,
            }),
            400
        );
    });

    test('compactView.js, islandShell.js, and extension.js wire symmetric centered layout and dynamic width', async () => {
        const [compactSrc, shellSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        assert(compactSrc.includes('x_align: Clutter.ActorAlign.CENTER'),
            'CompactView.actor must center its children symmetrically inside the pill');
        assert(compactSrc.includes('x_expand: false,\n            y_expand: true,\n            reactive: true,'),
            'CompactView._infoGroup must not stretch with x_expand: true and create empty gaps');
        assert(compactSrc.includes('this._statsTextSignature'),
            'CompactView.updateStats must signal relayout when formatted stat text length changes');
        assert(compactSrc.includes('this._workspaceLabelLength'),
            'CompactView.updateWorkspace must signal relayout when workspace number digit count changes');
        assert(compactSrc.includes('this._recTextLength'),
            'CompactView.updateRecording must signal relayout when recording text length changes');

        assert(shellSrc.includes('computeCompactWidth({'),
            'IslandShell._computeCompactDimensions must delegate dynamic width calculation to computeCompactWidth');
        assert(extSrc.includes('const recChanged = compactView.updateRecording(recState);'),
            'extension.js must trigger relayout when recording text length changes');
    });
});

// Allow running this file standalone via `gjs -m tests/islandPolish.test.js`
if (System.programInvocationName?.endsWith('islandPolish.test.js')) {
    const loop = new GLib.MainLoop(null, false);
    let exitCode = 1;

    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        runSuites()
            .then(({failed}) => {
                exitCode = failed === 0 ? 0 : 1;
            })
            .catch(err => {
                printerr(`Fatal test error: ${err?.message ?? err}`);
                if (err?.stack)
                    printerr(err.stack);
                exitCode = 1;
            })
            .finally(() => {
                loop.quit();
            });
        return GLib.SOURCE_REMOVE;
    });

    loop.run();
    System.exit(exitCode);
}
