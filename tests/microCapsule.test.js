/**
 * tests/microCapsule.test.js
 *
 * Unit and integration-contract tests covering the Micro-Capsule (Mini Pill)
 * resting mode (`micro-pill-mode`):
 * - Pure resting-state transitions (`shouldRestInMicroCapsule`)
 * - Pure geometry, margin, and radius helpers (`computeMicroCapsuleStyle`,
 *   `computeMicroCapsuleWidth`, `computeEffectiveTopMargin`)
 * - Pure status dot priority resolution (`resolveMicroCapsuleStatus`)
 * - 3-tier hover/expand guard (`canHoverExpand` with `microPillMode`)
 * - End-to-end wiring contracts across schema, prefs, MicroCapsuleView,
 *   IslandShell, extension.js, stylesheet.css, and test-visual-scenario.sh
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
    canHoverExpand,
    resolveMicroCapsuleState,
    shouldRestInMicroCapsule,
} from '../extensions/island/logic/fullscreenPolicy.js';
import {
    MICRO_CAPSULE_COLLAPSE_DELAY_MS,
    MICRO_CAPSULE_DEFAULT_WIDTH,
    MICRO_CAPSULE_HEIGHT,
    MICRO_CAPSULE_MIN_WIDTH,
    MICRO_CAPSULE_TOP_MARGIN,
    computeEffectiveTopMargin,
    computeMicroCapsuleStyle,
    computeMicroCapsuleWidth,
    formatCompactSurfaceStyle,
    resolveMicroCapsuleStatus,
} from '../extensions/island/logic/pillStyleLogic.js';

describe('ui/motionLogic.js - Micro-Capsule Resting State Transitions', () => {
    test('rests in micro-capsule only when micro-pill-mode is enabled and island is idle in compact mode', () => {
        const resting = {
            microPillMode: true,
            mode: 'compact',
            hovered: false,
            inOverview: false,
            menuOpen: false,
            fullscreenPeek: false,
            fullscreenNotificationReveal: false,
            hiddenForFullscreen: false,
        };

        assertEqual(shouldRestInMicroCapsule(resting), true);
        assertEqual(shouldRestInMicroCapsule({...resting, microPillMode: false}), false);
        assertEqual(shouldRestInMicroCapsule({...resting, hovered: true}), false);
        assertEqual(shouldRestInMicroCapsule({...resting, mode: 'expanded'}), false);
        assertEqual(shouldRestInMicroCapsule({...resting, mode: 'push'}), false);
        assertEqual(shouldRestInMicroCapsule({...resting, inOverview: true}), false);
        assertEqual(shouldRestInMicroCapsule({...resting, menuOpen: true}), false);
        assertEqual(shouldRestInMicroCapsule({...resting, fullscreenPeek: true}), false);
        assertEqual(shouldRestInMicroCapsule({...resting, fullscreenNotificationReveal: true}), false);
        assertEqual(shouldRestInMicroCapsule({...resting, hiddenForFullscreen: true}), false);
    });

    test('canHoverExpand() suppresses auto-expand to Expanded View when micro-pill-mode is active', () => {
        // 3-tier model: hover on micro-capsule reveals Compact Pill (tier 2), not Expanded View (tier 3)
        assertEqual(
            canHoverExpand({
                expandOnHover: true,
                mode: 'compact',
                microPillMode: true,
            }),
            false
        );
        assertEqual(
            canHoverExpand({
                expandOnHover: true,
                mode: 'compact',
                microPillMode: false,
            }),
            true
        );
    });

    test('resolveMicroCapsuleState handles Inset off + top-edge, empty workspace, Inset on, hover reveal, and fullscreen transitions', () => {
        // Inset off + maximized/top-edge window -> rests in micro-capsule
        assertDeepEqual(
            resolveMicroCapsuleState({
                userMicroPillMode: false,
                insetActive: false,
                topEdgeWindowActive: true,
                monitorInFullscreen: false,
                mode: 'compact',
                hovered: false,
                inOverview: false,
                menuOpen: false,
                microRevealed: false,
                hiddenForFullscreen: false,
            }),
            {
                effectiveMicroMode: true,
                shouldRestMicro: true,
                clearMicroRevealed: false,
            }
        );

        // Switch to empty workspace (topEdgeWindowActive=false) -> normal compact pill & clears microRevealed
        assertDeepEqual(
            resolveMicroCapsuleState({
                userMicroPillMode: false,
                insetActive: false,
                topEdgeWindowActive: false,
                monitorInFullscreen: false,
                mode: 'compact',
                hovered: false,
                inOverview: false,
                menuOpen: false,
                microRevealed: true,
                hiddenForFullscreen: false,
            }),
            {
                effectiveMicroMode: false,
                shouldRestMicro: false,
                clearMicroRevealed: true,
            }
        );

        // Inset toggled on -> normal compact pill even while topEdgeWindowActive or userMicroPillMode is true
        assertDeepEqual(
            resolveMicroCapsuleState({
                userMicroPillMode: true,
                insetActive: true,
                topEdgeWindowActive: true,
                monitorInFullscreen: false,
                mode: 'compact',
                hovered: false,
                inOverview: false,
                menuOpen: false,
                microRevealed: true,
                hiddenForFullscreen: false,
            }),
            {
                effectiveMicroMode: false,
                shouldRestMicro: false,
                clearMicroRevealed: true,
            }
        );

        // Hover reveal while resting in micro-capsule preserves microRevealed during collapse grace window
        assertDeepEqual(
            resolveMicroCapsuleState({
                userMicroPillMode: false,
                insetActive: false,
                topEdgeWindowActive: true,
                monitorInFullscreen: false,
                mode: 'compact',
                hovered: false,
                inOverview: false,
                menuOpen: false,
                microRevealed: true,
                hiddenForFullscreen: false,
            }),
            {
                effectiveMicroMode: true,
                shouldRestMicro: false,
                clearMicroRevealed: false,
            }
        );

        // Fullscreen hidden -> does not rest in micro-capsule and clears stale microRevealed
        assertDeepEqual(
            resolveMicroCapsuleState({
                userMicroPillMode: false,
                insetActive: false,
                topEdgeWindowActive: true,
                monitorInFullscreen: true,
                mode: 'compact',
                hovered: false,
                inOverview: false,
                menuOpen: false,
                microRevealed: true,
                hiddenForFullscreen: true,
            }),
            {
                effectiveMicroMode: false,
                shouldRestMicro: false,
                clearMicroRevealed: true,
            }
        );

        // Fullscreen with hide-in-fullscreen=false and user micro-pill-mode=true -> rests in micro-capsule
        assertDeepEqual(
            resolveMicroCapsuleState({
                userMicroPillMode: true,
                insetActive: true,
                topEdgeWindowActive: true,
                monitorInFullscreen: true,
                mode: 'compact',
                hovered: false,
                inOverview: false,
                menuOpen: false,
                microRevealed: false,
                hiddenForFullscreen: false,
            }),
            {
                effectiveMicroMode: true,
                shouldRestMicro: true,
                clearMicroRevealed: false,
            }
        );

        // Overview or expanded mode clears microRevealed and shows full pill
        assertDeepEqual(
            resolveMicroCapsuleState({
                userMicroPillMode: true,
                insetActive: false,
                topEdgeWindowActive: false,
                monitorInFullscreen: false,
                mode: 'compact',
                hovered: false,
                inOverview: true,
                menuOpen: false,
                microRevealed: true,
                hiddenForFullscreen: false,
            }),
            {
                effectiveMicroMode: true,
                shouldRestMicro: false,
                clearMicroRevealed: true,
            }
        );
    });
});

describe('ui/motionLogic.js - Micro-Capsule Geometry, Margins & Status Dot', () => {
    test('computeMicroCapsuleStyle() and computeEffectiveTopMargin() compute floating and top-hugging metrics', () => {
        assert(
            MICRO_CAPSULE_HEIGHT >= 16 && MICRO_CAPSULE_HEIGHT <= 18,
            `Expected MICRO_CAPSULE_HEIGHT in 16..18px, got ${MICRO_CAPSULE_HEIGHT}`
        );
        assertEqual(MICRO_CAPSULE_MIN_WIDTH, 64);
        assertEqual(MICRO_CAPSULE_DEFAULT_WIDTH, 68);
        assertEqual(MICRO_CAPSULE_TOP_MARGIN, 4);
        assert(
            MICRO_CAPSULE_COLLAPSE_DELAY_MS >= 350 && MICRO_CAPSULE_COLLAPSE_DELAY_MS <= 450,
            `Expected collapse delay in 350..450ms, got ${MICRO_CAPSULE_COLLAPSE_DELAY_MS}`
        );

        const floating = computeMicroCapsuleStyle({topHuggingMode: false});
        assertDeepEqual(floating, {
            height: 18,
            minWidth: 64,
            defaultWidth: 68,
            borderRadius: 9,
            topMargin: 4,
            verticalPadding: 2,
            horizontalPadding: 10,
            innerMinHeight: 16,
        });
        assertEqual(
            formatCompactSurfaceStyle(floating.borderRadius, {topHuggingMode: false}),
            'border-radius: 9px;'
        );

        const topHugging = computeMicroCapsuleStyle({topHuggingMode: true});
        assertDeepEqual(topHugging, {
            height: 18,
            minWidth: 64,
            defaultWidth: 68,
            borderRadius: 9,
            topMargin: 0,
            verticalPadding: 1,
            horizontalPadding: 10,
            innerMinHeight: 17,
        });
        assertEqual(
            formatCompactSurfaceStyle(topHugging.borderRadius, {topHuggingMode: true}),
            'border-radius: 0 0 9px 9px; border-top-width: 0;'
        );

        assertEqual(computeEffectiveTopMargin(8, false, {microCapsule: true}), 4);
        assertEqual(computeEffectiveTopMargin(8, true, {microCapsule: true}), 0);
        assertEqual(computeEffectiveTopMargin(12, false, {microCapsule: false}), 12);
    });

    test('computeMicroCapsuleWidth() stays within 64-76px for dot fallback and honors measured width and HiDPI', () => {
        const oneDot = computeMicroCapsuleWidth({dotCount: 1, hasStatusDot: false, scaleFactor: 1});
        const threeDots = computeMicroCapsuleWidth({dotCount: 3, hasStatusDot: false, scaleFactor: 1});
        const fiveDotsStatus = computeMicroCapsuleWidth({dotCount: 5, hasStatusDot: true, scaleFactor: 1});

        assertEqual(oneDot, 68);
        assertEqual(threeDots, 68);
        assert(
            fiveDotsStatus >= 68 && fiveDotsStatus <= 80,
            `Expected 5 dots + status dot width around 68..80px, got ${fiveDotsStatus}`
        );

        // Measured width overrides estimate while respecting minWidth floor
        assertEqual(computeMicroCapsuleWidth({measuredNaturalWidth: 40, scaleFactor: 1}), 64);
        assertEqual(computeMicroCapsuleWidth({measuredNaturalWidth: 70, scaleFactor: 1}), 74);

        // HiDPI 2x scaling
        assertEqual(computeMicroCapsuleWidth({dotCount: 3, hasStatusDot: false, scaleFactor: 2}), 136);
        assertEqual(computeMicroCapsuleWidth({measuredNaturalWidth: 140, scaleFactor: 2}), 148);
    });

    test('resolveMicroCapsuleStatus() prioritizes recording > unread notifications > active media > none', () => {
        assertEqual(resolveMicroCapsuleStatus({}), 'none');
        assertEqual(resolveMicroCapsuleStatus({mediaPlaying: true}), 'media');
        assertEqual(
            resolveMicroCapsuleStatus({hasUnreadNotifications: true, mediaPlaying: true}),
            'notification'
        );
        assertEqual(
            resolveMicroCapsuleStatus({
                isRecording: true,
                hasUnreadNotifications: true,
                mediaPlaying: true,
            }),
            'recording'
        );
    });
});

describe('Micro-Capsule Mode - End-to-End Integration Contracts', () => {
    test('schema, prefs, MicroCapsuleView, IslandShell, extension, CSS, and visual scenario wire micro-pill-mode cleanly', async () => {
        const [schemaSrc, prefsSrc, microSrc, wsWidgetSrc, shellSrc, geomSrc, revealSrc, extSrc, cssSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('extensions/island/ui/microCapsuleView.js'),
            readTextFile('extensions/island/ui/workspaceIndicatorWidget.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        // Schema defaults to false
        assert(
            /<key name="micro-pill-mode" type="b">\s*<default>false<\/default>/.test(schemaSrc),
            'micro-pill-mode must default to false in gschema.xml'
        );

        // Embedded Manager settings control
        assert(prefsSrc.includes("'micro-pill-mode'"),
            'islandSettingsPage.js must expose micro-pill-mode');

        // Dedicated MicroCapsuleView uses shared WorkspaceIndicatorWidget, status priority, disposed guards, and accessible_name
        assert(microSrc.includes('WorkspaceIndicatorWidget') && wsWidgetSrc.includes('computeCompactDotWindow('),
            'MicroCapsuleView must reuse computeCompactDotWindow() via WorkspaceIndicatorWidget');
        assert(microSrc.includes('resolveMicroCapsuleStatus('),
            'MicroCapsuleView must resolve status dot priority via resolveMicroCapsuleStatus()');
        assert(microSrc.includes('isObjectDisposed('),
            'MicroCapsuleView must guard disposed actors');
        assert(microSrc.includes('accessible_name:'),
            'MicroCapsuleView must set a meaningful accessible_name');

        // Extracted controllers + IslandShell wire 3-tier hover/click/collapse, preserve affectsStruts: false, and clean up timers
        assert(revealSrc.includes('resolveMicroCapsuleState('),
            'IslandRevealController must evaluate micro-capsule policy via resolveMicroCapsuleState()');
        assert(revealSrc.includes('_reconcileMicroCapsule('),
            'IslandRevealController must reconcile micro-capsule state through a single idempotent _reconcileMicroCapsule() method');
        assert(!revealSrc.includes('onClearMicroReveal'),
            'IslandRevealController must not rely on ad-hoc onClearMicroReveal patch callbacks');
        assert(geomSrc.includes('computeMicroCapsuleStyle('),
            'IslandGeometryCalculator must compute micro-capsule styling via computeMicroCapsuleStyle()');
        assert(geomSrc.includes('computeMicroCapsuleWidth('),
            'IslandGeometryCalculator must compute micro-capsule width via computeMicroCapsuleWidth()');
        assert(revealSrc.includes('scheduleMicroCollapse('),
            'IslandRevealController must collapse back to micro-capsule after a short leave delay');
        assert(revealSrc.includes('cancelMicroCollapseTimer()'),
            'IslandRevealController must cancel pending micro-collapse timers cleanly');
        assert(revealSrc.includes('isPointerInPillOrTopMargin('),
            'IslandRevealController must hold micro-capsule open while pointer is in the top-margin dead zone above the pill');
        assert(revealSrc.includes('!this._fullscreenState.isRevealed'),
            'IslandRevealController must never collapse to micro-capsule while revealed in fullscreen');
        assert(geomSrc.includes('affectsStruts: false') && !geomSrc.includes('affectsStruts: true') &&
            shellSrc.includes('CHROME_OPTIONS') && !shellSrc.includes('affectsStruts: true'),
            'IslandGeometryCalculator and IslandShell must strictly preserve affectsStruts: false');

        // extension.js instantiates MicroCapsuleView, forwards updates, and watches micro-pill-mode
        assert(extSrc.includes('new MicroCapsuleView('),
            'extension.js must instantiate MicroCapsuleView');
        assert(extSrc.includes("'micro-pill-mode'"),
            'extension.js must watch micro-pill-mode in existing settings group');
        assert(extSrc.includes('shell.syncMicroPillMode()'),
            'extension.js must invoke shell.syncMicroPillMode() when micro-pill-mode changes');

        // Stylesheet defines micro-capsule and dot classes
        assert(cssSrc.includes('.nomon-island-micro-capsule'),
            'stylesheet.css must style .nomon-island-micro-capsule');
        assert(cssSrc.includes('.nomon-island-micro-dot-active'),
            'stylesheet.css must style .nomon-island-micro-dot-active');
        assert(cssSrc.includes('.nomon-island-micro-status-recording'),
            'stylesheet.css must style .nomon-island-micro-status-recording');

        // Visual scenario verifies micro-pill-mode and restores default false
        assert(visualSrc.includes("set_boolean('micro-pill-mode', true)"),
            'test-visual-scenario.sh must enable micro-pill-mode during visual verification');
        assert(visualSrc.includes("set_boolean('micro-pill-mode', false)"),
            'test-visual-scenario.sh must restore micro-pill-mode to false');
        assert(visualSrc.includes('nomon-island-micro-capsule'),
            'test-visual-scenario.sh must assert .nomon-island-micro-capsule visibility');
    });
});

// Allow running this file standalone via `gjs -m tests/microCapsule.test.js`
if (System.programInvocationName?.endsWith('microCapsule.test.js')) {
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
