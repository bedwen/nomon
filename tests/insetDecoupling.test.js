/**
 * tests/insetDecoupling.test.js
 *
 * Unit and integration-contract tests covering:
 * 1. Zero-inset edge-to-edge tiling geometry (auto-tile BSP and manual slots)
 *    with and without inner gaps and HiDPI scaling.
 * 2. Independent Inset framing vs. Auto-Tile / auto-pad-maximize state rules.
 * 3. Nomon Island top-edge window detection (`isWindowTouchingTopEdge`) and
 *    smooth micro-capsule transitions when zero-inset tiled windows touch the
 *    top edge of the primary monitor.
 * 4. End-to-end wiring contracts across extensions/inset and extensions/island.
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
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    DOCK_EDGES,
    TILE_SLOTS,
    computePaddedRect,
    computeTiledRect,
    normalizeGaps,
    resolveEffectiveGaps,
    shouldWindowInsetTrackWindows,
} from '../extensions/inset/logic/insetGeometry.js';
import {
    computeBspRects,
    reconcileTree,
} from '../extensions/inset/logic/bspLayout.js';
import {
    isEligibleTopEdgeWindow,
    isWindowTouchingTopEdge,
} from '../extensions/island/logic/topEdgeGeometry.js';
import {IslandGeometryCalculator} from '../extensions/island/ui/islandGeometry.js';
import {IslandRevealController} from '../extensions/island/ui/islandRevealController.js';

class MockIslandSettings {
    constructor(initial = {}) {
        this._values = {
            'top-hugging-mode': false,
            'micro-pill-mode': false,
            'top-margin': 10,
            'compact-width': 150,
            'compact-height': 32,
            'expanded-width': 384,
            'hide-in-fullscreen': true,
            'fullscreen-hover-reveal': true,
            'expand-on-hover': false,
            'workspace-scroll-switch': true,
            'show-notification-banners': true,
            ...initial,
        };
    }

    get_boolean(key) {
        return Boolean(this._values[key]);
    }

    get_int(key) {
        return this._values[key] ?? 0;
    }

    set(key, value) {
        this._values[key] = value;
    }
}

function createMockRevealHarness(settingsInit = {}) {
    const tracker = new ResourceTracker();
    const settings = new MockIslandSettings(settingsInit);
    const pill = {
        hover: false,
        visible: true,
        is_finalized: () => false,
    };
    const microChanges = [];
    const geometry = new IslandGeometryCalculator(settings, {
        compactView: {actor: {is_finalized: () => false, set_style: () => {}}},
        microCapsuleView: {actor: {is_finalized: () => false, set_style: () => {}}, getDotCount: () => 2, hasStatusDot: () => false},
        expandedView: {actor: {is_finalized: () => false, set_style: () => {}}},
        getPrimaryMonitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
        getScaleFactor: () => 1,
        isActorAlive: a => Boolean(a && !a.is_finalized?.()),
        measurePreferredHeight: () => 32,
    });

    const reveal = new IslandRevealController(tracker, settings, {
        geometry,
        hasMicroCapsuleView: true,
        getPill: () => pill,
        getStage: () => null,
        getPointer: () => [960, 540],
        onMicroCapsuleChanged: info => microChanges.push(info),
    });

    return {tracker, settings, pill, reveal, microChanges};
}

describe('Inset Decoupling: Zero-Inset Edge-to-Edge Tiling Geometry', () => {
    const workArea = {x: 0, y: 0, width: 1920, height: 1080};
    const configuredGaps = {
        topGap: 12,
        bottomGap: 12,
        sideGap: 12,
        innerGap: 10,
        respectIslandTopGap: true,
        islandTopClearance: 40,
        respectDockGap: true,
        dockClearance: 64,
    };

    test('normalizeGaps zeroes all outer margins and clearances when insetEnabled is false while preserving innerGap', () => {
        const zeroInset = normalizeGaps(
            {...configuredGaps, insetEnabled: false},
            {
                isPrimaryMonitor: true,
                detectedIslandClearance: 40,
                dockEdge: DOCK_EDGES.BOTTOM,
                detectedDockClearance: 64,
                scaleFactor: 1,
            }
        );

        assertDeepEqual(zeroInset, {
            topGap: 0,
            bottomGap: 0,
            leftGap: 0,
            rightGap: 0,
            sideGap: 0,
            innerGap: 10,
        });

        // HiDPI 2x scaling still scales innerGap cleanly while keeping outer gaps at 0
        const zeroInsetHiDpi = normalizeGaps(
            {...configuredGaps, insetEnabled: false},
            {
                isPrimaryMonitor: true,
                detectedIslandClearance: 40,
                dockEdge: DOCK_EDGES.LEFT,
                detectedDockClearance: 64,
                scaleFactor: 2,
            }
        );
        assertDeepEqual(zeroInsetHiDpi, {
            topGap: 0,
            bottomGap: 0,
            leftGap: 0,
            rightGap: 0,
            sideGap: 0,
            innerGap: 20,
        });
    });

    test('resolveEffectiveGaps hides outer gaps only when smartGaps is true and exactly 1 tiled window exists', () => {
        const smart = {...configuredGaps, insetEnabled: true, smartGaps: true};

        // 1 tiled window: outer gaps zeroed, clearances and innerGap preserved
        const single = resolveEffectiveGaps(smart, {tiledWindowCount: 1});
        assertEqual(single.topGap, 0);
        assertEqual(single.bottomGap, 0);
        assertEqual(single.sideGap, 0);
        assertEqual(single.innerGap, 10);
        assertEqual(single.insetEnabled, true);
        assertEqual(single.respectIslandTopGap, true);
        assertEqual(single.islandTopClearance, 40);
        assertEqual(single.respectDockGap, true);
        assertEqual(single.dockClearance, 64);

        const singleNorm = normalizeGaps(single, {
            isPrimaryMonitor: true,
            detectedIslandClearance: 40,
            dockEdge: DOCK_EDGES.BOTTOM,
            detectedDockClearance: 64,
            scaleFactor: 1,
        });
        assertEqual(singleNorm.topGap, 40, 'Island clearance preserved on single tiled window');
        assertEqual(singleNorm.bottomGap, 64, 'Dock clearance preserved on single tiled window');
        assertEqual(singleNorm.sideGap, 0);

        // Multiple tiled windows: full outer gaps retained
        const multi = resolveEffectiveGaps(smart, {tiledWindowCount: 2});
        assertEqual(multi.topGap, 12);
        assertEqual(multi.bottomGap, 12);
        assertEqual(multi.sideGap, 12);

        // Disabled smartGaps: full outer gaps retained even for 1 window
        const disabled = resolveEffectiveGaps({...configuredGaps, insetEnabled: true, smartGaps: false}, {tiledWindowCount: 1});
        assertEqual(disabled.topGap, 12);
        assertEqual(disabled.bottomGap, 12);
        assertEqual(disabled.sideGap, 12);

        // insetEnabled=false preserved untouched
        const noInset = resolveEffectiveGaps({...configuredGaps, insetEnabled: false, smartGaps: true}, {tiledWindowCount: 1});
        assertEqual(noInset.insetEnabled, false);
        assertEqual(noInset.innerGap, 10);
    });

    test('computePaddedRect and computeTiledRect tile edge-to-edge when insetEnabled is false', () => {
        const opts = {
            isPrimaryMonitor: true,
            detectedIslandClearance: 40,
            dockEdge: DOCK_EDGES.BOTTOM,
            detectedDockClearance: 64,
        };
        const gapsOff = {...configuredGaps, insetEnabled: false};

        // Full work-area fill touches all four monitor edges
        assertDeepEqual(computePaddedRect(workArea, gapsOff, opts), workArea);
        assertDeepEqual(computeTiledRect(workArea, TILE_SLOTS.FILL, gapsOff, opts), workArea);

        // Left & right halves touch outer edges (x=0, y=0, height=1080) with 10px inner gap
        const left = computeTiledRect(workArea, TILE_SLOTS.LEFT, gapsOff, opts);
        const right = computeTiledRect(workArea, TILE_SLOTS.RIGHT, gapsOff, opts);
        assertDeepEqual(left, {x: 0, y: 0, width: 955, height: 1080});
        assertDeepEqual(right, {x: 965, y: 0, width: 955, height: 1080});
        assertEqual(right.x - (left.x + left.width), 10);
        assertEqual(right.x + right.width, workArea.width);

        // Zero inner gap produces flush edge-to-edge tiling
        const flushLeft = computeTiledRect(workArea, TILE_SLOTS.LEFT, {...gapsOff, innerGap: 0}, opts);
        const flushRight = computeTiledRect(workArea, TILE_SLOTS.RIGHT, {...gapsOff, innerGap: 0}, opts);
        assertDeepEqual(flushLeft, {x: 0, y: 0, width: 960, height: 1080});
        assertDeepEqual(flushRight, {x: 960, y: 0, width: 960, height: 1080});

        // With insetEnabled: true, outer gaps & clearances still apply as before
        const insetFill = computePaddedRect(workArea, {...configuredGaps, insetEnabled: true}, opts);
        assertEqual(insetFill.x, 12);
        assertEqual(insetFill.y, 52); // 12 topGap + 40 islandTopClearance
        assertEqual(insetFill.width, 1920 - 24);
        assertEqual(insetFill.height, 1080 - 52 - (12 + 64));
    });

    test('BSP auto-tiling inside a zero-inset work area tiles windows edge-to-edge with inner gaps', () => {
        const innerRect = computePaddedRect(
            workArea,
            {...configuredGaps, insetEnabled: false},
            {isPrimaryMonitor: true, detectedIslandClearance: 40}
        );
        const tree = reconcileTree(null, [1, 2], {innerRect, innerGap: 10});
        const rects = computeBspRects(tree, innerRect, 10);

        assertDeepEqual(rects.get(1), {x: 0, y: 0, width: 955, height: 1080});
        assertDeepEqual(rects.get(2), {x: 965, y: 0, width: 955, height: 1080});
    });

    test('shouldWindowInsetTrackWindows gates auto-pad-maximize on insetEnabled as well as autoTileEnabled', () => {
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: false, autoPadMaximize: true, insetEnabled: true}), true);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: false, autoPadMaximize: true, insetEnabled: false}), false);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: true, autoPadMaximize: true, insetEnabled: true}), false);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: true, autoPadMaximize: true, insetEnabled: false}), false);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: false, autoPadMaximize: false, insetEnabled: true}), false);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: false, autoPadMaximize: false, insetEnabled: false}), false);
    });
});

describe('Inset Decoupling: Island Top-Edge Detection & Micro-Capsule Transitions', () => {
    const primaryMonitor = {x: 0, y: 0, width: 1920, height: 1080};

    test('isWindowTouchingTopEdge accurately detects zero-inset tiled windows vs. inset or off-edge windows', () => {
        // Zero-inset left-half, right-half, and full tiled windows touch top edge
        assertEqual(isWindowTouchingTopEdge({x: 0, y: 0, width: 955, height: 1080}, primaryMonitor), true);
        assertEqual(isWindowTouchingTopEdge({x: 965, y: 0, width: 955, height: 1080}, primaryMonitor), true);
        assertEqual(isWindowTouchingTopEdge({x: 0, y: 2, width: 1920, height: 1078}, primaryMonitor), true);

        // Inset window below Island clearance (y=52) does not touch top edge
        assertEqual(isWindowTouchingTopEdge({x: 12, y: 52, width: 1896, height: 1016}, primaryMonitor), false);

        // Bottom-half tiled window (y=545) does not touch top edge
        assertEqual(isWindowTouchingTopEdge({x: 0, y: 545, width: 1920, height: 535}, primaryMonitor), false);

        // Window on a secondary monitor to the right (x=1920) does not overlap primaryMonitor
        assertEqual(isWindowTouchingTopEdge({x: 1920, y: 0, width: 1920, height: 1080}, primaryMonitor), false);

        // Invalid inputs safely return false
        assertEqual(isWindowTouchingTopEdge(null, primaryMonitor), false);
        assertEqual(isWindowTouchingTopEdge({x: 0, y: 0, width: 0, height: 100}, primaryMonitor), false);
    });

    test('isEligibleTopEdgeWindow excludes sticky DING/desktop, override-redirect, minimized, off-workspace, skip-taskbar, and non-normal windows', () => {
        const normalActive = {
            isMinimized: false,
            showingOnWorkspace: true,
            isSkipTaskbar: false,
            isOverrideRedirect: false,
            windowType: 0,
            isOnAllWorkspaces: false,
        };

        // Genuine normal user window on active workspace is eligible
        assertEqual(isEligibleTopEdgeWindow(normalActive), true);

        // Ubuntu Desktop Icons NG (DING): normal window type placed on all workspaces -> excluded
        assertEqual(isEligibleTopEdgeWindow({...normalActive, isOnAllWorkspaces: true}), false);

        // Override-redirect, skip-taskbar, minimized, off-workspace, and non-normal window types -> excluded
        assertEqual(isEligibleTopEdgeWindow({...normalActive, isOverrideRedirect: true}), false);
        assertEqual(isEligibleTopEdgeWindow({...normalActive, isSkipTaskbar: true}), false);
        assertEqual(isEligibleTopEdgeWindow({...normalActive, isMinimized: true}), false);
        assertEqual(isEligibleTopEdgeWindow({...normalActive, showingOnWorkspace: false}), false);
        assertEqual(isEligibleTopEdgeWindow({...normalActive, windowType: 1}), false);
        assertEqual(isEligibleTopEdgeWindow(null), false);

        // Empty workspace with only a sticky DING window produces monitorHasTopEdgeWindow = false
        const workspaceWindows = [
            {...normalActive, isOnAllWorkspaces: true, rect: primaryMonitor},
            {...normalActive, isOverrideRedirect: true, rect: primaryMonitor},
        ];
        const monitorHasTopEdgeWindow = workspaceWindows.some(
            w => isEligibleTopEdgeWindow(w) && isWindowTouchingTopEdge(w.rect, primaryMonitor)
        );
        assertEqual(monitorHasTopEdgeWindow, false);
    });

    test('IslandRevealController switches to micro-capsule on zero-inset top-edge tiled windows and restores cleanly', () => {
        const {tracker, pill, reveal, microChanges} = createMockRevealHarness({
            'micro-pill-mode': false,
        });

        // Initially no window touches top edge -> full compact pill
        assertEqual(reveal.isMicroPillMode(), false);
        assertEqual(reveal.isMicroCapsule, false);

        // Zero-inset tiled window touches top edge while Inset framing is off
        reveal.setFullscreenState({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            monitorHasTopEdgeWindow: true,
            topPanelHidden: true,
        });
        assertEqual(reveal.isMicroPillMode(), true);
        assertEqual(reveal.isMicroCapsule, true);
        assertEqual(microChanges.at(-1)?.isMicroCapsule, true);

        // Hovering micro-capsule reveals full compact pill
        pill.hover = true;
        reveal.revealMicroCapsuleOnHover();
        assertEqual(reveal.isMicroCapsule, false);

        // Turning Inset framing ON restores normal compact pill mode even if a window is present
        pill.hover = false;
        reveal.setInsetActive(true);
        assertEqual(reveal.isMicroPillMode(), false);
        assertEqual(reveal.isMicroCapsule, false);

        // Turning Inset framing OFF again while a top-edge window is present returns to micro-capsule
        reveal.setInsetActive(false);
        assertEqual(reveal.isMicroPillMode(), true);
        assertEqual(reveal.isMicroCapsule, true);

        // Closing/moving tiled windows away from top edge restores full compact pill
        reveal.setFullscreenState({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            monitorHasTopEdgeWindow: false,
            topPanelHidden: true,
        });
        assertEqual(reveal.isMicroPillMode(), false);
        assertEqual(reveal.isMicroCapsule, false);

        tracker.dispose();
    });

    test('IslandRevealController preserves user micro-pill-mode when Inset framing is toggled independently', () => {
        const {tracker, reveal} = createMockRevealHarness({
            'micro-pill-mode': true,
        });

        assertEqual(reveal.isMicroCapsule, true);

        // Inset framing ON -> shows full compact pill above inset windows
        reveal.setInsetActive(true);
        assertEqual(reveal.isMicroCapsule, false);

        // Inset framing OFF (e.g. edge-to-edge auto-tile active) -> back to micro-capsule
        reveal.setInsetActive(false);
        assertEqual(reveal.isMicroCapsule, true);

        tracker.dispose();
    });

    test('IslandRevealController returns to micro-capsule after fullscreen enter/exit while hover-revealed (topEdgeWindowActive)', () => {
        const {tracker, pill, reveal, microChanges} = createMockRevealHarness({
            'micro-pill-mode': false,
        });

        // Rest in micro-capsule via top-edge tiled window with inset-enabled=false
        reveal.setFullscreenState({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            monitorHasTopEdgeWindow: true,
            topPanelHidden: true,
        });
        assertEqual(reveal.isMicroPillMode(), true);
        assertEqual(reveal.isMicroCapsule, true);

        // Hover micro-capsule to reveal full compact pill, then leave so collapse timer is pending
        pill.hover = true;
        reveal.revealMicroCapsuleOnHover();
        assertEqual(reveal.isMicroCapsule, false);
        pill.hover = false;
        reveal.handleCompactPointerLeave();

        // Enter fullscreen before collapse timer fires
        reveal.setFullscreenState({
            monitorInFullscreen: true,
            hideInFullscreen: true,
            monitorHasTopEdgeWindow: true,
            topPanelHidden: true,
        });
        assertEqual(reveal.hiddenForFullscreen, true);

        // Exit fullscreen back to same topEdgeWindowActive=true state with pointer away
        reveal.setFullscreenState({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            monitorHasTopEdgeWindow: true,
            topPanelHidden: true,
        });
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(reveal.isMicroPillMode(), true);
        assertEqual(reveal.isMicroCapsule, true);
        assertEqual(microChanges.at(-1)?.isMicroCapsule, true);

        tracker.dispose();
    });

    test('IslandRevealController returns to micro-capsule after fullscreen enter/exit while hover-revealed (micro-pill-mode)', () => {
        const {tracker, pill, reveal, microChanges} = createMockRevealHarness({
            'micro-pill-mode': true,
        });

        assertEqual(reveal.isMicroPillMode(), true);
        assertEqual(reveal.isMicroCapsule, true);

        // Hover micro-capsule to reveal full compact pill
        pill.hover = true;
        reveal.revealMicroCapsuleOnHover();
        assertEqual(reveal.isMicroCapsule, false);

        // Enter fullscreen while hovered
        reveal.setFullscreenState({
            monitorInFullscreen: true,
            hideInFullscreen: true,
        });
        assertEqual(reveal.hiddenForFullscreen, true);

        // Exit fullscreen with pointer away -> must cleanly return to micro-capsule
        pill.hover = false;
        reveal.setFullscreenState({
            monitorInFullscreen: false,
            hideInFullscreen: true,
        });
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(reveal.isMicroCapsule, true);
        assertEqual(microChanges.at(-1)?.isMicroCapsule, true);

        // If pointer IS still hovering on fullscreen exit, stay in full compact pill
        pill.hover = true;
        reveal.revealMicroCapsuleOnHover();
        assertEqual(reveal.isMicroCapsule, false);
        reveal.setFullscreenState({
            monitorInFullscreen: true,
            hideInFullscreen: true,
        });
        assertEqual(reveal.hiddenForFullscreen, true);
        reveal.setFullscreenState({
            monitorInFullscreen: false,
            hideInFullscreen: true,
        });
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(reveal.isMicroCapsule, false);

        tracker.dispose();
    });

    test('IslandRevealController exits fullscreen directly to empty workspace in normal compact pill', () => {
        const {tracker, reveal, microChanges} = createMockRevealHarness({
            'micro-pill-mode': false,
        });

        // Start in fullscreen with top-edge window active
        reveal.setFullscreenState({
            monitorInFullscreen: true,
            hideInFullscreen: true,
            monitorHasTopEdgeWindow: true,
            topPanelHidden: true,
        });
        assertEqual(reveal.hiddenForFullscreen, true);

        // Exit fullscreen directly onto an empty workspace (topEdgeWindowActive=false)
        reveal.setFullscreenState({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            monitorHasTopEdgeWindow: false,
            topPanelHidden: true,
        });
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(reveal.isMicroPillMode(), false);
        assertEqual(reveal.isMicroCapsule, false);
        assertEqual(microChanges.length, 0);

        tracker.dispose();
    });
});

describe('Inset Decoupling: Schema, Prefs & Island Controls Contracts', () => {
    test('inset schema, prefs, extension, and Island controls wire inset-enabled independently from auto-tile', async () => {
        const [
            schemaSrc,
            prefsSrc,
            insetExtSrc,
            islandInsetSvcSrc,
            islandInsetViewSrc,
            fullscreenSvcSrc,
        ] = await Promise.all([
            readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml'),
            readTextFile('tools/manager/ui/settings/insetSettingsPage.js'),
            readTextFile('extensions/inset/extension.js'),
            readTextFile('extensions/island/services/insetExtensionService.js'),
            readTextFile('extensions/island/ui/insetControlsView.js'),
            readTextFile('extensions/island/services/fullscreenService.js'),
        ]);

        assert(
            /<key name="inset-enabled" type="b">\s*<default>true<\/default>/.test(schemaSrc),
            'inset schema must define inset-enabled defaulting to true'
        );
        assert(prefsSrc.includes("'inset-enabled'"), 'insetSettingsPage.js must expose an inset-enabled switch');
        assert(insetExtSrc.includes("'inset-enabled'"), 'inset extension.js must watch inset-enabled');
        assert(insetExtSrc.includes('new DockAutoHideService('), 'inset extension.js must wire DockAutoHideService');

        assert(islandInsetSvcSrc.includes("'inset-enabled'"), 'InsetExtensionService must observe and toggle inset-enabled');
        const toggleAutoTileMatch = islandInsetSvcSrc.match(/toggleAutoTile\(\)\s*\{[\s\S]*?\n    \}/);
        assert(toggleAutoTileMatch, 'InsetExtensionService must define toggleAutoTile()');
        assert(
            !toggleAutoTileMatch[0].includes('set_boolean(INSET_ENABLED_KEY, false)'),
            'InsetExtensionService.toggleAutoTile() must not force inset-enabled = false when enabling Inset from a disabled state'
        );
        assert(
            toggleAutoTileMatch[0].includes('set_boolean(AUTO_TILE_KEY, true)') &&
            toggleAutoTileMatch[0].includes('enableExtension?.(INSET_EXTENSION_UUID)'),
            'InsetExtensionService.toggleAutoTile() must enable auto-tile and enable inset@nomon.local while preserving inset-enabled'
        );
        assert(
            !islandInsetViewSrc.includes('Auto-Tiling requires Nomon Inset'),
            'InsetControlsView must not gate Auto-Tile on Inset framing being enabled'
        );
        assert(
            islandInsetViewSrc.includes('this._autoTileBtn.reactive = isInstalled'),
            'InsetControlsView must keep Auto-Tile reactive whenever Inset extension is installed'
        );

        assert(
            fullscreenSvcSrc.includes('hasPrimaryMonitorTopEdgeWindow') &&
            fullscreenSvcSrc.includes('monitorHasTopEdgeWindow'),
            'FullscreenService must detect and emit monitorHasTopEdgeWindow'
        );
        assert(
            fullscreenSvcSrc.includes('isEligibleTopEdgeWindow(') &&
            fullscreenSvcSrc.includes('is_on_all_workspaces'),
            'FullscreenService must share isEligibleTopEdgeWindow() and exclude sticky is_on_all_workspaces windows'
        );
        assert(
            fullscreenSvcSrc.includes("active-workspace-changed") &&
            fullscreenSvcSrc.includes("notify::minimized") &&
            fullscreenSvcSrc.includes("notify::fullscreen") &&
            fullscreenSvcSrc.includes("notify::maximized-horizontally") &&
            fullscreenSvcSrc.includes("notify::maximized-vertically"),
            'FullscreenService must track minimized, fullscreen, and maximize signals and schedule deferred sync on workspace switch'
        );
    });

    test('WindowInsetService._attachAutoPadTracking schedules auto-pad FILL for already-maximized new windows only when enabled', async () => {
        const src = await readTextFile('extensions/inset/services/windowInsetService.js');
        const attachMatch = src.match(/_attachAutoPadTracking\(\)\s*\{[\s\S]*?\n    \}/);
        assert(attachMatch, 'WindowInsetService must define _attachAutoPadTracking()');
        const attachBody = attachMatch[0];

        assert(
            attachBody.includes("scope.connect(this._display, 'window-created'"),
            '_attachAutoPadTracking() must connect to display window-created'
        );
        assert(
            attachBody.includes('this._trackWindow(metaWindow)'),
            'window-created handler must track the newly created window'
        );
        assert(
            attachBody.includes('if (this._isAutoPadEnabled() && isWindowMaximized(metaWindow))'),
            'window-created handler must check _isAutoPadEnabled() && isWindowMaximized(metaWindow) after _trackWindow()'
        );
        assert(
            attachBody.includes('this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: true})'),
            'window-created handler must schedule TILE_SLOTS.FILL with {fromAutoMaximize: true}'
        );

        // Behavioral verification of the window-created auto-pad decision matrix
        const simulateWindowCreated = ({autoTileEnabled, autoPadMaximize, insetEnabled, isMaximized}) => {
            const scheduled = [];
            const tracked = [];
            const isAutoPadEnabled = () => shouldWindowInsetTrackWindows({
                autoTileEnabled,
                autoPadMaximize,
                insetEnabled,
            });
            const metaWindow = {id: 1, is_maximized: () => isMaximized};

            if (!isAutoPadEnabled())
                return {tracked, scheduled};
            tracked.push(metaWindow);
            if (isAutoPadEnabled() && metaWindow.is_maximized())
                scheduled.push({slot: TILE_SLOTS.FILL, fromAutoMaximize: true});
            return {tracked, scheduled};
        };

        // Already-maximized new window with auto-pad-maximize + inset-enabled -> scheduled
        const enabledMax = simulateWindowCreated({
            autoTileEnabled: false,
            autoPadMaximize: true,
            insetEnabled: true,
            isMaximized: true,
        });
        assertEqual(enabledMax.tracked.length, 1);
        assertDeepEqual(enabledMax.scheduled, [{slot: TILE_SLOTS.FILL, fromAutoMaximize: true}]);

        // Normal (non-maximized) new window -> tracked, not auto-padded immediately
        const enabledNormal = simulateWindowCreated({
            autoTileEnabled: false,
            autoPadMaximize: true,
            insetEnabled: true,
            isMaximized: false,
        });
        assertEqual(enabledNormal.tracked.length, 1);
        assertEqual(enabledNormal.scheduled.length, 0);

        // Disabled via auto-pad-maximize=false, inset-enabled=false, or auto-tile=true -> never scheduled
        for (const disabledCase of [
            {autoTileEnabled: false, autoPadMaximize: false, insetEnabled: true, isMaximized: true},
            {autoTileEnabled: false, autoPadMaximize: true, insetEnabled: false, isMaximized: true},
            {autoTileEnabled: true, autoPadMaximize: true, insetEnabled: true, isMaximized: true},
        ]) {
            const res = simulateWindowCreated(disabledCase);
            assertEqual(res.scheduled.length, 0);
        }
    });

    test('WindowInsetService hooks window_manager::map and one-shot actor::first-frame for Wayland auto-pad with clean signal teardown', async () => {
        const src = await readTextFile('extensions/inset/services/windowInsetService.js');
        const attachMatch = src.match(/_attachAutoPadTracking\(\)\s*\{[\s\S]*?\n    \}/);
        const mapHandlerMatch = src.match(/_handleAutoPadWindowMap\([^)]*\)\s*\{[\s\S]*?\n    \}/);
        assert(attachMatch, 'WindowInsetService must define _attachAutoPadTracking()');
        assert(mapHandlerMatch, 'WindowInsetService must define _handleAutoPadWindowMap()');

        assert(
            attachMatch[0].includes("scope.connect(this._windowManager, 'map'"),
            '_attachAutoPadTracking() must hook window_manager::map on autoPadScope'
        );
        assert(
            mapHandlerMatch[0].includes("actorScope.connect(actor, 'first-frame'") &&
            mapHandlerMatch[0].includes("actorScope.connect(actor, 'destroy'") &&
            mapHandlerMatch[0].includes('actorScope.dispose()'),
            '_handleAutoPadWindowMap() must connect one-shot first-frame and destroy listeners with actorScope.dispose() cleanup'
        );

        // Behavioral verification of map + first-frame auto-pad and signal cleanup
        const makeEmitter = () => {
            let nextId = 1;
            const listeners = new Map();
            return {
                connect(signal, cb) {
                    const id = nextId++;
                    listeners.set(id, {signal, cb});
                    return id;
                },
                disconnect(id) {
                    listeners.delete(id);
                },
                emit(signal, ...args) {
                    for (const entry of Array.from(listeners.values())) {
                        if (entry.signal === signal)
                            entry.cb(this, ...args);
                    }
                },
                listenerCount(signal = null) {
                    if (!signal)
                        return listeners.size;
                    return Array.from(listeners.values()).filter(e => e.signal === signal).length;
                },
            };
        };

        const tracker = new ResourceTracker();
        const autoPadScope = tracker.createScope();
        const wm = makeEmitter();
        const scheduled = [];
        const paddedMaximized = new Set();
        const managedSlots = new Set();
        const pendingWindows = new Set();

        const handleMap = (parentScope, actor) => {
            const metaWindow = actor.get_meta_window();
            if (!metaWindow)
                return;
            const trySchedule = () => {
                if (pendingWindows.has(metaWindow) || paddedMaximized.has(metaWindow) || managedSlots.has(metaWindow))
                    return;
                if (metaWindow.is_maximized()) {
                    pendingWindows.add(metaWindow);
                    scheduled.push(metaWindow);
                }
            };
            trySchedule();
            if (paddedMaximized.has(metaWindow) || managedSlots.has(metaWindow))
                return;
            const actorScope = parentScope.createScope();
            actorScope.connect(actor, 'first-frame', () => {
                actorScope.dispose();
                trySchedule();
            });
            actorScope.connect(actor, 'destroy', () => {
                actorScope.dispose();
            });
        };

        autoPadScope.connect(wm, 'map', (_w, actor) => handleMap(autoPadScope, actor));

        // 1. Wayland window commits maximized state only by first-frame -> scheduled once and signals cleaned up
        let win1Max = false;
        const win1 = {id: 'wayland-1', is_maximized: () => win1Max};
        const actor1 = Object.assign(makeEmitter(), {get_meta_window: () => win1});
        wm.emit('map', actor1);
        assertEqual(scheduled.length, 0, 'Not yet maximized at map');
        assertEqual(actor1.listenerCount('first-frame'), 1);
        assertEqual(actor1.listenerCount('destroy'), 1);

        win1Max = true;
        actor1.emit('first-frame');
        assertEqual(scheduled.length, 1, 'Maximized Wayland window must be scheduled on first-frame');
        assertEqual(actor1.listenerCount(), 0, 'first-frame and destroy listeners must be disconnected after first-frame');

        // 2. Window already maximized at map -> scheduled once at map, no double-apply on first-frame
        const win2 = {id: 'wayland-2', is_maximized: () => true};
        const actor2 = Object.assign(makeEmitter(), {get_meta_window: () => win2});
        wm.emit('map', actor2);
        assertEqual(scheduled.length, 2);
        actor2.emit('first-frame');
        assertEqual(scheduled.length, 2, 'Must not double-apply when already pending');
        assertEqual(actor2.listenerCount(), 0);

        // 3. Actor destroyed before first-frame -> cleans up listeners cleanly
        const win3 = {id: 'wayland-3', is_maximized: () => false};
        const actor3 = Object.assign(makeEmitter(), {get_meta_window: () => win3});
        wm.emit('map', actor3);
        assertEqual(actor3.listenerCount(), 2);
        actor3.emit('destroy');
        assertEqual(actor3.listenerCount(), 0, 'destroy must clean up pending first-frame listener');

        // 4. Disabling extension disposes autoPadScope and disconnects map + pending actor listeners
        const win4 = {id: 'wayland-4', is_maximized: () => false};
        const actor4 = Object.assign(makeEmitter(), {get_meta_window: () => win4});
        wm.emit('map', actor4);
        assertEqual(actor4.listenerCount(), 2);
        tracker.dispose();
        assertEqual(wm.listenerCount(), 0, 'window_manager::map must disconnect on dispose');
        assertEqual(actor4.listenerCount(), 0, 'pending actor listeners must disconnect on dispose');
    });
});

if (System.programInvocationName?.endsWith('insetDecoupling.test.js')) {
    const loop = new GLib.MainLoop(null, false);
    let exitCode = 1;
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        runSuites()
            .then(({failed}) => {
                exitCode = failed === 0 ? 0 : 1;
            })
            .catch(err => {
                printerr(`Fatal test error: ${err?.stack ?? err}`);
                exitCode = 1;
            })
            .finally(() => loop.quit());
        return GLib.SOURCE_REMOVE;
    });
    loop.run();
    System.exit(exitCode);
}
