/**
 * tests/islandPolish.test.js
 *
 * Zero-dependency GJS unit and integration-contract tests covering:
 * 1. Expanded-to-compact collapse morph smoothness (no rectangular corner/content squashing)
 * 2. Fullscreen top-edge pointer reveal reliability (pill-scoped segment, hit-testing, Wayland contracts)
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
    sleep,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker, isObjectDisposed} from '../shared/lifecycle.js';
import {FULLSCREEN_PHASES} from '../extensions/island/logic/fullscreenPolicy.js';
import {computeShrinkTransitionStart} from '../extensions/island/logic/motionMath.js';
import {
    MAX_EXPANDED_GROUP_CHILDREN,
    MAX_VISIBLE_NOTIFICATION_ROWS,
    computeNotificationOverflow,
    getNotificationGroupKey,
    groupNotificationsByApp,
    resolveExpandedGroupKey,
} from '../extensions/island/logic/notificationGroupingLogic.js';
import {
    extractNotificationActions,
    formatNotificationBannerText,
} from '../extensions/island/logic/notificationBannerLogic.js';
import {
    acceleratorsEqual,
    findShortcutConflicts,
    isValidAcceleratorString,
    normalizeAccelerator,
} from '../extensions/island/logic/shortcutConflictLogic.js';
import {
    ISLAND_THEME_CLASSES,
    resolveIslandThemeState,
} from '../extensions/island/logic/themeLogic.js';
import {ThemeService} from '../extensions/island/services/themeService.js';
import {
    computeCompactWidth,
    computeSurfaceBorderRadius,
    resolveMonitorScaleFactor,
} from '../extensions/island/logic/pillStyleLogic.js';
import {
    TOOLTIP_DELAY_MS,
    computeTooltipPosition,
} from '../extensions/island/logic/tooltipLogic.js';
import {
    computeTopEdgeSegment,
    isPointerInTopEdgeSegment,
} from '../extensions/island/logic/topEdgeGeometry.js';
import {IslandGeometryCalculator} from '../extensions/island/ui/islandGeometry.js';
import {BluetoothService} from '../extensions/island/services/bluetoothService.js';
import {
    DEFAULT_MEDIA_ACCENT_COLOR,
    buildMediaAccentStyles,
    computeContrastInkColor,
    computeReadableAccentInkColor,
    normalizeHexColor,
    parseHexRgb,
    resolveCompactAudioIcon,
    rgbToHex,
} from '../extensions/island/logic/mediaAccentLogic.js';
import {IslandInteractionController} from '../extensions/island/ui/islandInteractionController.js';
import {
    IslandRevealController,
    MAX_PUSH_QUEUE_LENGTH,
} from '../extensions/island/ui/islandRevealController.js';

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
        const [animatorSrc, geomSrc, revealSrc, cssSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/ui/animator.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        assert(animatorSrc.includes('computeShrinkCompositorTransform('),
            'animator.js must compute GPU-composited shrink transform with clamped uniform-biased scale');
        assert(animatorSrc.includes('morphActor.ease({'),
            'animator.js must ease GPU-composited properties on morphActor during shrink');
        assert(!animatorSrc.includes('scale_x: endSx'),
            'animator.js must not squash surface with extreme non-uniform scale_x/scale_y during shrink');
        assert(!animatorSrc.includes('if (!animate)\n            this._cancelGeometryTransitions(pill);'),
            'animator.js must cancel in-flight geometry transitions on every morphPill call');

        assert(geomSrc.includes('computeSurfaceBorderRadius('),
            'islandGeometry.js must use computeSurfaceBorderRadius for smooth collapse corners');
        assert(revealSrc.includes('shrinkingFromExpanded'),
            'islandRevealController.js must track expanded-to-compact shrink state for border-radius continuity');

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
    test('computeTopEdgeSegment() spans a generous central top-edge zone with corner/tab, HiDPI, and stacked-monitor safety', () => {
        // Standard 1920x1080 single monitor: 18% margins (346px each) -> 1228px (~64%) centered at 960 -> [346, 1574]
        const seg1080 = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 1920, height: 1080},
            compactWidth: 160,
            scaleFactor: 1,
        });
        assertDeepEqual(seg1080, {x1: 346, x2: 1574, y: 0, height: 6});

        // 1280x720 monitor: 18% margins (230px each) -> 820px (~64%) centered at 640 -> [230, 1050]
        const seg720 = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 1280, height: 720},
            compactWidth: 150,
            scaleFactor: 1,
        });
        assertDeepEqual(seg720, {x1: 230, x2: 1050, y: 0, height: 6});

        // 2560x1440 monitor: 18% margins (461px each) -> 1638px (~64%) centered at 1280 -> [461, 2099]
        const seg1440 = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 2560, height: 1440},
            compactWidth: 160,
            scaleFactor: 1,
        });
        assertDeepEqual(seg1440, {x1: 461, x2: 2099, y: 0, height: 6});

        // HiDPI 2x on 3840x2160 monitor: 18% margins (691px each) -> 2458px (~64%) centered at 1920 -> [691, 3149], height 12px
        const seg4k = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 3840, height: 2160},
            compactWidth: 320,
            scaleFactor: 2,
        });
        assertDeepEqual(seg4k, {x1: 691, x2: 3149, y: 0, height: 12});

        // Narrower monitor where compactWidth + sensorPaddingX * 2 exceeds 64% central span still honors pill span
        const segWidePillNarrowScreen = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 600, height: 480},
            compactWidth: 400,
            scaleFactor: 1,
        });
        assertDeepEqual(segWidePillNarrowScreen, {x1: 76, x2: 524, y: 0, height: 6});

        // Very narrow monitor clamps cleanly to scaledEdgeMarginX (64px): 300px wide -> maxSafeWidth 172 -> [64, 236]
        const segNarrow = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 300, height: 480},
            compactWidth: 260,
            scaleFactor: 1,
        });
        assertDeepEqual(segNarrow, {x1: 64, x2: 236, y: 0, height: 6});

        // Stacked monitor directly above left half subtracts overlapping span from the top-edge segment
        const primary = {x: 0, y: 1080, width: 1920, height: 1080};
        const upperLeft = {x: 0, y: 0, width: 960, height: 1080};
        const segStacked = computeTopEdgeSegment({
            primaryMonitor: primary,
            monitors: [primary, upperLeft],
            compactWidth: 160,
            scaleFactor: 1,
        });
        assertDeepEqual(segStacked, {x1: 976, x2: 1574, y: 1080, height: 6});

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

        // Horizontally adjacent side monitor does not reduce the primary top-edge reveal region
        const sideRight = {x: 1920, y: 0, width: 1920, height: 1080};
        const segSide = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 1920, height: 1080},
            monitors: [{x: 0, y: 0, width: 1920, height: 1080}, sideRight],
            compactWidth: 160,
            scaleFactor: 1,
        });
        assertDeepEqual(segSide, {x1: 346, x2: 1574, y: 0, height: 6});
    });

    test('isPointerInTopEdgeSegment() triggers broad central top-edge bumps while excluding corners and left browser tabs', () => {
        const seg1080 = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 1920, height: 1080},
            compactWidth: 160,
            scaleFactor: 1,
        });
        assertDeepEqual(seg1080, {x1: 346, x2: 1574, y: 0, height: 6});

        // Broad central top-edge bumps (400..1500 on 1920px) trigger reliably
        assertEqual(isPointerInTopEdgeSegment(346, 0, seg1080), true);
        assertEqual(isPointerInTopEdgeSegment(400, 0, seg1080), true);
        assertEqual(isPointerInTopEdgeSegment(960, 0, seg1080), true);
        assertEqual(isPointerInTopEdgeSegment(1200, 3.5, seg1080), true);
        assertEqual(isPointerInTopEdgeSegment(1500, 0, seg1080), true);
        assertEqual(isPointerInTopEdgeSegment(1574, 6, seg1080), true);

        // Top-left hot corner, left browser tabs, and top-right window controls stay excluded
        assertEqual(isPointerInTopEdgeSegment(0, 0, seg1080), false);
        assertEqual(isPointerInTopEdgeSegment(180, 0, seg1080), false);
        assertEqual(isPointerInTopEdgeSegment(345, 0, seg1080), false);
        assertEqual(isPointerInTopEdgeSegment(1575, 0, seg1080), false);
        assertEqual(isPointerInTopEdgeSegment(1750, 0, seg1080), false);
        assertEqual(isPointerInTopEdgeSegment(1919, 0, seg1080), false);

        // 1280px check: x = 180 stays excluded while off-dead-center x = 380 triggers
        const seg720 = computeTopEdgeSegment({
            primaryMonitor: {x: 0, y: 0, width: 1280, height: 720},
            compactWidth: 150,
            scaleFactor: 1,
        });
        assertEqual(isPointerInTopEdgeSegment(180, 0, seg720), false);
        assertEqual(isPointerInTopEdgeSegment(380, 0, seg720), true);
        assertEqual(isPointerInTopEdgeSegment(640, 0, seg720), true);
        assertEqual(isPointerInTopEdgeSegment(1100, 0, seg720), false);

        // Below strip height or above monitor top edge
        assertEqual(isPointerInTopEdgeSegment(960, 7, seg1080), false);
        assertEqual(isPointerInTopEdgeSegment(960, -1, seg1080), false);

        // Invalid inputs
        assertEqual(isPointerInTopEdgeSegment(NaN, 0, seg1080), false);
        assertEqual(isPointerInTopEdgeSegment(960, 0, null), false);
    });

    test('topEdgeBarrier.js, topEdgeGeometry.js, and test-visual-scenario.sh satisfy widened Wayland hover/push reveal contracts', async () => {
        const [barrierSrc, topEdgeSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/services/topEdgeBarrier.js'),
            readTextFile('extensions/island/logic/topEdgeGeometry.js'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        assert(topEdgeSrc.includes('export const DEFAULT_TOP_EDGE_MARGIN_RATIO = 0.18;'),
            'topEdgeGeometry.js must define DEFAULT_TOP_EDGE_MARGIN_RATIO = 0.18 for ~64% central top-edge reveal');
        assert(barrierSrc.includes('Main.layoutManager.addTopChrome'),
            'TopEdgeBarrier must prefer Main.layoutManager.addTopChrome when available');
        assert(barrierSrc.includes('affectsStruts: false'),
            'TopEdgeBarrier must preserve affectsStruts: false');
        assert(barrierSrc.includes('trackFullscreen: false'),
            'TopEdgeBarrier must preserve trackFullscreen: false');
        assert(barrierSrc.includes('Meta.BarrierDirection.POSITIVE_Y'),
            'TopEdgeBarrier must configure Meta.Barrier to trigger on upward (-Y) push');
        assert(barrierSrc.includes('opacity: 255,'),
            'TopEdgeBarrier hover strip must use full opacity (255) for reliable Clutter/Wayland hit-testing');
        assert(!barrierSrc.includes('opacity: 0,'),
            'TopEdgeBarrier hover strip must not set opacity: 0 which Clutter/Wayland can skip during hit-testing');
        assert(barrierSrc.includes("style: 'background-color: transparent;'"),
            'TopEdgeBarrier hover strip must use transparent CSS styling with full opacity');
        assert(barrierSrc.includes('set_child_above_sibling(this._hoverStrip, null)'),
            'TopEdgeBarrier should raise hover strip above siblings in uiGroup in addChrome fallback');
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
        assert(visualSrc.includes('FS_BUMP_PILL_POS='),
            'test-visual-scenario.sh must verify off-dead-center top-edge bump reveal');
        assert(visualSrc.includes('FS_OFFCENTER_PILL_POS='),
            'test-visual-scenario.sh must verify off-center top-edge push does not reveal the pill');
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
        const [compactSrc, liveActivitySrc, wsWidgetSrc, geomSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/compactLiveActivityView.js'),
            readTextFile('extensions/island/ui/workspaceIndicatorWidget.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        assert(compactSrc.includes('x_align: Clutter.ActorAlign.CENTER'),
            'CompactView.actor must center its children symmetrically inside the pill');
        assert(compactSrc.includes('x_expand: false,\n            y_expand: true,\n            reactive: true,'),
            'CompactView._infoGroup must not stretch with x_expand: true and create empty gaps');
        assert(compactSrc.includes('this._statsTextSignature'),
            'CompactView.updateStats must signal relayout when formatted stat text length changes');
        assert(wsWidgetSrc.includes('labelLengthChanged') && compactSrc.includes('updateResult.changed'),
            'CompactView.updateWorkspace must signal relayout when workspace number digit count changes');
        assert(liveActivitySrc.includes('this._recTextLength'),
            'CompactLiveActivityView.updateRecording must signal relayout when recording text length changes');

        assert(geomSrc.includes('computeCompactWidth({'),
            'IslandGeometryCalculator.computeCompactDimensions must delegate dynamic width calculation to computeCompactWidth');
        assert(extSrc.includes('const recChanged = compactView.updateRecording(recState);'),
            'extension.js must trigger relayout when recording text length changes');
    });
});

describe('4. GNOME Shell 50 Shutdown Teardown & Disposed-Actor Safety', () => {
    test('fullscreenService.js guards late in-fullscreen-changed during shutdown and after disable()', async () => {
        const src = await readTextFile('extensions/island/services/fullscreenService.js');

        assert(src.includes('isObjectDisposed(Main.layoutManager.uiGroup)'),
            'FullscreenService must guard against disposed Main.layoutManager.uiGroup during shutdown');
        assert(src.includes('isObjectDisposed(global.display)'),
            'FullscreenService must guard against disposed global.display during shutdown');
        assert(src.includes('isObjectDisposed(global.stage)'),
            'FullscreenService must guard against disposed global.stage during shutdown');
        assert(src.includes('tracker.addCleanup('),
            'FullscreenService must register cleanup to mark itself disposed on disable()');
    });

    test('animator.js guards all transition methods, completion callbacks, and destroy() against disposed actors', async () => {
        const src = await readTextFile('extensions/island/ui/animator.js');

        assert(src.includes('isObjectDisposed(actor)'),
            'IslandAnimator must detect disposed actors via isObjectDisposed');
        assert(src.includes('!this._isActorAlive(pill)'),
            'IslandAnimator must guard morphPill, pressFeedback, and slideFullscreen against disposed pill');
        assert(src.includes('!this._isActorAlive(surface)'),
            'IslandAnimator.morphPill must guard against disposed surface');
        assert(src.includes('mode: Clutter.AnimationMode.EASE_OUT_QUINT'),
            'IslandAnimator shrinking geometry ease must use non-overshooting EASE_OUT_QUINT');
    });

    test('topEdgeBarrier.js tracks hoverStrip destroy and guards removeChrome / properties against disposed actors', async () => {
        const src = await readTextFile('extensions/island/services/topEdgeBarrier.js');

        assert(src.includes("this._barrierScope.connect(strip, 'destroy'"),
            'TopEdgeBarrier must connect to hoverStrip destroy signal to clear references on C-side disposal');
        assert(src.includes('!isObjectDisposed(Main.layoutManager?.uiGroup) && strip.get_parent?.()'),
            'TopEdgeBarrier._destroyHoverStrip must verify uiGroup is alive and strip is parented before removeChrome');
        assert(src.includes('if (isObjectDisposed(strip))'),
            'TopEdgeBarrier._destroyHoverStrip must bail before touching properties on a disposed strip');
        assert(src.includes('if (this._destroyed)'),
            'TopEdgeBarrier must guard setEnabled/syncGeometry/destroy after teardown');
    });

    test('islandShell.js tracks actor destroy signals and guards chrome/property access during shutdown', async () => {
        const [src, revealSrc] = await Promise.all([
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
        ]);

        assert(src.includes('_bindActorDisposal()'),
            'IslandShell must connect destroy signals on owned actors');
        assert(src.includes("this._tracker.connect(pill, 'destroy'"),
            'IslandShell must track _pill destroy signal to null references and cancel timers/scopes');
        assert(src.includes("this._tracker.connect(surface, 'destroy'"),
            'IslandShell must track _surface destroy signal');
        assert(src.includes("this._tracker.connect(menuAnchor, 'destroy'"),
            'IslandShell must track _menuAnchor destroy signal');
        assert(src.includes('!isObjectDisposed(Main.layoutManager?.uiGroup) && pill.get_parent?.()'),
            'IslandShell.destroy must guard Main.layoutManager.removeChrome against disposed uiGroup');
        assert(
            revealSrc.includes('if (!this._hasLivePill() || this._isUiGroupDisposed?.())') &&
            src.includes('isUiGroupDisposed: () => isObjectDisposed(Main.layoutManager?.uiGroup)'),
            'IslandRevealController.applyVisibility must bail out when pill or uiGroup is disposed'
        );
    });

    test('compactView.js, workspaceSectionView.js, panelController.js, and shellMenuService.js guard disposed actors', async () => {
        const [compactSrc, wsSrc, panelSrc, menuSrc] = await Promise.all([
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/workspaceSectionView.js'),
            readTextFile('extensions/island/services/panelController.js'),
            readTextFile('extensions/island/services/shellMenuService.js'),
        ]);

        assert(compactSrc.includes("tracker.connect(this.actor, 'destroy'"),
            'CompactView must track actor destroy signal');
        assert(compactSrc.includes('if (!this._isAlive())'),
            'CompactView update methods must bail when actor is disposed');
        assert(wsSrc.includes('if (isObjectDisposed(btn))'),
            'WorkspaceSectionView._clearPills must skip already-disposed button actors');
        assert(panelSrc.includes('isObjectDisposed(this._panelBox)'),
            'PanelController must guard _panelBox against disposal on shutdown');
        assert(menuSrc.includes('isObjectDisposed(actor)'),
            'ShellMenuService must guard styled menu actors against disposal on shutdown');
    });

    test('mediaCardView.js, notificationBannerView.js, compactView.js, extension.js, and stylesheet.css satisfy UX, deferred-art, and hygiene contracts', async () => {
        const [mediaSrc, bannerSrc, compactSrc, expandedSrc, shellSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/mediaCardView.js'),
            readTextFile('extensions/island/ui/notificationBannerView.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/expandedView.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // Media card deferred cover art + onRaisePlayer collapse
        assert(mediaSrc.includes('this._pendingArtUrl = null;'),
            'MediaCardView must track pending deferred remote cover art URL');
        assert(mediaSrc.includes('setVisible(visible)'),
            'MediaCardView must expose setVisible() to trigger deferred cover art loading');
        assert(mediaSrc.includes('if (!this._isVisible)'),
            'MediaCardView must defer remote cover art fetching while hidden');
        assert(expandedSrc.includes('section.setVisible?.(sectionsVisible)'),
            'ExpandedView must forward visibility changes to hosted sections');
        assert(extSrc.includes('onRaisePlayer: () => {\n                shell?.setExpanded(false);\n                mprisService?.raisePlayer();\n            }'),
            'extension.js must collapse the island when raising the media player');

        // Notification banner dismiss button, icon state reset, and reference cleanup
        assert(bannerSrc.includes("style_class: 'nomon-island-push-dismiss'"),
            'NotificationBannerView must render an accessible dismiss button');
        assert(bannerSrc.includes("accessible_name: 'Dismiss notification'"),
            'NotificationBannerView dismiss button must set accessible_name');
        assert(bannerSrc.includes('clearNotification()'),
            'NotificationBannerView must expose clearNotification() to drop stored notification references');
        assert(bannerSrc.includes('this._icon.icon_name = null;') && bannerSrc.includes('this._icon.gicon = null;'),
            'NotificationBannerView must reset stale icon state when switching between gicon and icon_name');
        assert(cssSrc.includes('.nomon-island-push-dismiss') && cssSrc.includes('.nomon-island-push-main'),
            'stylesheet.css must style .nomon-island-push-main and .nomon-island-push-dismiss');

        // CompactView redundant label/icon write guards
        assert(compactSrc.includes('if (this._clockText !== nextText)'),
            'CompactView.updateClock must guard against redundant identical label writes');
        assert(compactSrc.includes('if (this._batteryText !== nextText)'),
            'CompactView.updateBattery must guard against redundant identical label writes');
        assert(compactSrc.includes('if (this._batteryIconName !== iconName)'),
            'CompactView.updateBattery must guard against redundant identical icon writes');

        // Optional-chained statsService.setVisible wiring
        assert(extSrc.includes('statsService?.setVisible?.(visible)'),
            'extension.js must notify statsService.setVisible?.(...) when compact stats visibility changes');
        assert(shellSrc.includes('_syncContentVisibility()'),
            'IslandShell must synchronize expanded and compact stats visibility');
    });
});

describe('5. Stage-2 Island Bug Fixes & UX Polish', () => {
    function createStage2Harness(settingOverrides = {}) {
        const tracker = new ResourceTracker();
        const values = {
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
            ...settingOverrides,
        };
        const settings = {
            get_boolean: key => Boolean(values[key]),
            get_int: key => Number(values[key] ?? 0),
            set: (key, val) => {
                values[key] = val;
            },
        };

        const createMockActor = () => {
            let nextId = 1;
            const handlers = new Map();
            return {
                hover: false,
                visible: true,
                mapped: true,
                can_focus: true,
                actions: [],
                connect(signal, cb) {
                    const id = nextId++;
                    handlers.set(id, {signal, cb});
                    return id;
                },
                disconnect(id) {
                    handlers.delete(id);
                },
                emit(signal, ...args) {
                    let result;
                    for (const entry of [...handlers.values()]) {
                        if (entry.signal === signal)
                            result = entry.cb(this, ...args);
                    }
                    return result;
                },
                add_action(action) {
                    this.actions.push(action);
                },
                set_style() {},
                add_style_class_name() {},
                remove_style_class_name() {},
                get_stage: () => ({}),
                get_preferred_width: () => [150, 160],
                get_preferred_height: () => [32, 32],
                is_finalized: () => false,
            };
        };

        const pill = createMockActor();
        const compactClickActor = createMockActor();
        const stage = {
            ...createMockActor(),
            _eventActor: null,
            get_event_actor() {
                return this._eventActor;
            },
            get_key_focus: () => null,
            set_key_focus: () => {},
        };

        const geometry = new IslandGeometryCalculator(settings, {
            compactView: {actor: compactClickActor, getExtraWidth: () => 0},
            expandedView: {actor: createMockActor(), getPreferredHeight: () => 280},
            pushBannerView: {actor: createMockActor(), getPreferredHeight: () => 68},
            getPrimaryMonitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            getScaleFactor: () => 1,
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });
        geometry.initRelayoutCache(geometry.computeTargetGeometry('compact'));

        const pushItems = [];
        const reveal = new IslandRevealController(tracker, settings, {
            geometry,
            hasPushBannerView: true,
            getPill: () => pill,
            getStage: () => stage,
            getPointer: () => [960, 400],
            isUiGroupDisposed: () => false,
            isObjectDisposed,
            onPushNotificationSet: item => pushItems.push(item),
        });

        const gestures = [];
        const interactiveBtn = createMockActor();
        const passiveLabel = createMockActor();
        const interactions = new IslandInteractionController(tracker, settings, {
            reveal,
            getPill: () => pill,
            compactClickActor,
            isInteractiveCompactActor: target => target === interactiveBtn,
            getStage: () => stage,
            createClickGesture: () => {
                const g = createMockActor();
                gestures.push(g);
                return g;
            },
            isObjectDisposed,
        });

        return {
            tracker,
            settings,
            pill,
            compactClickActor,
            stage,
            reveal,
            interactions,
            gestures,
            interactiveBtn,
            passiveLabel,
            pushItems,
        };
    }

    test('IslandRevealController.toggleFromShortcut() hides immediately when expanded in fullscreen', () => {
        const {tracker, reveal} = createStage2Harness();

        reveal.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(reveal.hiddenForFullscreen, true);

        reveal.revealFromEdgeHover();
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(reveal.mode, 'compact');

        reveal.setMode('expanded', {source: 'click'});
        assertEqual(reveal.mode, 'expanded');

        // Single shortcut press while expanded in fullscreen hides immediately
        reveal.toggleFromShortcut();
        assertEqual(reveal.hiddenForFullscreen, true);
        assertEqual(reveal.mode, 'compact');
        assertEqual(reveal.fullscreenState.phase, FULLSCREEN_PHASES.HIDDEN);

        reveal.destroy();
        tracker.dispose();
    });

    test('clicking compact pill header while push banner is active dismisses push and expands, while interactive buttons stay suppressed', () => {
        const {
            tracker,
            compactClickActor,
            stage,
            reveal,
            gestures,
            interactiveBtn,
            passiveLabel,
        } = createStage2Harness();

        reveal.showPushNotification({title: 'Alert 1', body: 'Body 1'});
        reveal.showPushNotification({title: 'Alert 2', body: 'Body 2'});
        assertEqual(reveal.mode, 'push');
        assertEqual(reveal.pushQueueLength, 1);

        // Clicking an interactive compact quick icon while push is active must NOT expand
        stage._eventActor = interactiveBtn;
        compactClickActor.emit('captured-event', {type: () => 2}); // BUTTON_PRESS
        gestures[0].emit('recognize');
        assertEqual(reveal.mode, 'push');

        // Clicking passive compact header (.nomon-island-info) while push is active expands & clears queue
        stage._eventActor = passiveLabel;
        compactClickActor.emit('captured-event', {type: () => 2}); // BUTTON_PRESS
        gestures[0].emit('recognize');
        assertEqual(reveal.mode, 'expanded');
        assertEqual(reveal.pushQueueLength, 0);

        reveal.destroy();
        tracker.dispose();
    });

    test('formatNotificationBannerText() suppresses title-only appName duplication', () => {
        // Exact match with empty body -> hide body
        assertDeepEqual(
            formatNotificationBannerText({title: 'Firefox', body: '', appName: 'Firefox'}),
            {
                titleText: 'Firefox',
                bodyText: '',
                showBody: false,
                accessibleName: 'Firefox',
            }
        );

        // Case-insensitive trimmed match with whitespace body -> hide body
        assertDeepEqual(
            formatNotificationBannerText({title: '  Calendar  ', body: '   ', appName: 'CALENDAR'}),
            {
                titleText: 'Calendar',
                bodyText: '',
                showBody: false,
                accessibleName: 'Calendar',
            }
        );

        // Distinct appName with empty body -> keep appName as body fallback
        assertDeepEqual(
            formatNotificationBannerText({title: 'Download Complete', body: '', appName: 'Files'}),
            {
                titleText: 'Download Complete',
                bodyText: 'Files',
                showBody: true,
                accessibleName: 'Download Complete: Files',
            }
        );

        // Non-empty body -> show body even if appName equals title
        assertDeepEqual(
            formatNotificationBannerText({title: 'Chat', body: 'New message', appName: 'Chat'}),
            {
                titleText: 'Chat',
                bodyText: 'New message',
                showBody: true,
                accessibleName: 'Chat: New message',
            }
        );

        // Missing title falls back to appName without duplicating into body
        assertDeepEqual(
            formatNotificationBannerText({title: '', body: '', appName: 'Settings'}),
            {
                titleText: 'Settings',
                bodyText: '',
                showBody: false,
                accessibleName: 'Settings',
            }
        );

        // Null item returns safe defaults
        assertDeepEqual(formatNotificationBannerText(null), {
            titleText: '',
            bodyText: '',
            showBody: false,
            accessibleName: 'Notification',
        });
    });

    test('IslandRevealController bounded FIFO push queue advances sequentially and clears on expand, clearPushQueue, and destroy', async () => {
        const {tracker, reveal, pushItems} = createStage2Harness();

        assertEqual(MAX_PUSH_QUEUE_LENGTH, 5);

        // First item shows immediately; next 6 enqueue with max capacity 5 (oldest queued 'n2' dropped)
        reveal.showPushNotification({title: 'n1'});
        for (let i = 2; i <= 7; i++)
            reveal.showPushNotification({title: `n${i}`});

        assertEqual(reveal.mode, 'push');
        assertEqual(pushItems.length, 1);
        assertEqual(pushItems[0].title, 'n1');
        assertEqual(reveal.pushQueueLength, 5);

        // Manual dismiss advances to n3 (FIFO, n2 evicted when n7 arrived)
        assertEqual(reveal.dismissPushNotification(), true);
        assertEqual(reveal.mode, 'push');
        assertEqual(pushItems.at(-1).title, 'n3');
        assertEqual(reveal.pushQueueLength, 4);

        // Auto-dismiss advances to n4
        reveal.schedulePushDismiss(15);
        await sleep(45);
        assertEqual(reveal.mode, 'push');
        assertEqual(pushItems.at(-1).title, 'n4');
        assertEqual(reveal.pushQueueLength, 3);

        // Expanding clears remaining queued items
        reveal.setMode('expanded');
        assertEqual(reveal.pushQueueLength, 0);
        reveal.setMode('compact');

        // clearPushQueue() clears pending items so next dismiss collapses to compact
        reveal.showPushNotification({title: 'a1'});
        reveal.showPushNotification({title: 'a2'});
        assertEqual(reveal.pushQueueLength, 1);
        reveal.clearPushQueue();
        assertEqual(reveal.pushQueueLength, 0);
        assertEqual(reveal.dismissPushNotification(), true);
        assertEqual(reveal.mode, 'compact');

        // destroy() clears pending queue
        reveal.showPushNotification({title: 'b1'});
        reveal.showPushNotification({title: 'b2'});
        assertEqual(reveal.pushQueueLength, 1);
        reveal.destroy();
        assertEqual(reveal.pushQueueLength, 0);
        tracker.dispose();
    });

    test('computeTooltipPosition() centers below anchor, flips above near bottom, and clamps to monitor bounds', () => {
        assertEqual(TOOLTIP_DELAY_MS, 350);
        const monitor = {x: 0, y: 0, width: 1920, height: 1080};

        // Centered below anchor in middle of screen
        assertDeepEqual(
            computeTooltipPosition({
                anchorX: 900,
                anchorY: 40,
                anchorWidth: 28,
                anchorHeight: 28,
                tooltipWidth: 100,
                tooltipHeight: 24,
                monitor,
                gap: 6,
                margin: 8,
            }),
            {x: 864, y: 74}
        );

        // Clamped to left edge
        assertDeepEqual(
            computeTooltipPosition({
                anchorX: 4,
                anchorY: 40,
                anchorWidth: 24,
                anchorHeight: 24,
                tooltipWidth: 120,
                tooltipHeight: 24,
                monitor,
                gap: 6,
                margin: 8,
            }),
            {x: 8, y: 70}
        );

        // Clamped to right edge
        assertDeepEqual(
            computeTooltipPosition({
                anchorX: 1890,
                anchorY: 40,
                anchorWidth: 24,
                anchorHeight: 24,
                tooltipWidth: 120,
                tooltipHeight: 24,
                monitor,
                gap: 6,
                margin: 8,
            }),
            {x: 1792, y: 70}
        );

        // Flips above anchor when near bottom edge
        assertDeepEqual(
            computeTooltipPosition({
                anchorX: 900,
                anchorY: 1045,
                anchorWidth: 28,
                anchorHeight: 28,
                tooltipWidth: 100,
                tooltipHeight: 24,
                monitor,
                gap: 6,
                margin: 8,
            }),
            {x: 864, y: 1015}
        );

        // Secondary monitor with offset coordinates
        assertDeepEqual(
            computeTooltipPosition({
                anchorX: 1922,
                anchorY: 120,
                anchorWidth: 24,
                anchorHeight: 24,
                tooltipWidth: 100,
                tooltipHeight: 24,
                monitor: {x: 1920, y: 100, width: 1920, height: 1080},
                gap: 6,
                margin: 8,
            }),
            {x: 1928, y: 150}
        );
    });

    test('CSS, pillDragController, and HoverTooltipController satisfy Stage-2 polish contracts', async () => {
        const [cssSrc, dragSrc, tooltipSrc, expandedSrc, miniSrc, compactSrc, shellSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/ui/pillDragController.js'),
            readTextFile('extensions/island/ui/tooltipController.js'),
            readTextFile('extensions/island/ui/expandedView.js'),
            readTextFile('extensions/island/ui/miniQuickActionsView.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        // Split-row workspace pill compactness (at least 4-5 numbered pills fit inside 153px viewport)
        const wsPillsRule = cssSrc.match(/\.nomon-island-workspace-pills\s*\{[^}]*\}/);
        const wsPillRule = cssSrc.match(/\.nomon-island-workspace-pill\s*\{[^}]*\}/);
        assert(wsPillsRule && wsPillsRule[0].includes('spacing: 4px;'),
            '.nomon-island-workspace-pills must use compact 4px spacing');
        assert(wsPillRule && wsPillRule[0].includes('min-width: 18px;') && wsPillRule[0].includes('padding: 2px 4px;'),
            '.nomon-island-workspace-pill must use compact min-width/padding so 4-5 pills fit in split row');

        // Tabular-nums on remaining numeric counters
        for (const cls of [
            '.nomon-island-stat-value',
            '.nomon-island-quick-pct',
            '.nomon-island-battery-label',
            '.nomon-island-rec-label',
        ]) {
            const escaped = cls.replace('.', '\\.');
            const match = cssSrc.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`));
            assert(match && match[0].includes('font-feature-settings: "tnum";'),
                `${cls} must declare font-feature-settings: "tnum";`);
        }

        // Pill editor dragging opacity handled in JS, ineffective CSS rule removed
        assert(!cssSrc.includes('.nomon-island-editor-chip-dragging'),
            'stylesheet.css must remove ineffective .nomon-island-editor-chip-dragging opacity rule');
        assert(dragSrc.includes('const DRAGGING_SOURCE_OPACITY = 96;') &&
            dragSrc.includes('state.sourceActor.opacity = DRAGGING_SOURCE_OPACITY;') &&
            dragSrc.includes('state.sourceActor.opacity = 255;'),
            'pillDragController.js must set sourceActor.opacity = 96 on drag start and restore 255 on cleanup');

        // Hover tooltip helper & wiring
        assert(cssSrc.includes('.nomon-island-tooltip'),
            'stylesheet.css must style .nomon-island-tooltip');
        assert(tooltipSrc.includes("'notify::hover'") &&
            tooltipSrc.includes('actor.accessible_name') &&
            tooltipSrc.includes('reactive: false') &&
            tooltipSrc.includes('can_focus: false'),
            'tooltipController.js must use notify::hover, accessible_name, and non-focusable label');
        assert(expandedSrc.includes('this._tooltip?.attach(extraBtn)') &&
            expandedSrc.includes('this._tooltip?.attach(btn)'),
            'ExpandedView must attach hover tooltips to header icon buttons');
        assert(miniSrc.includes('this._tooltip?.attach(btn)'),
            'MiniQuickActionsView must attach hover tooltips to mini quick action buttons');
        assert(compactSrc.includes('this._tooltip?.attach(btn)'),
            'CompactView must attach hover tooltips to compact quick icon buttons');
        assert(shellSrc.includes('this._tooltip?.hide()') && shellSrc.includes('clearPushQueue()'),
            'IslandShell must hide tooltips on transitions/teardown and expose clearPushQueue()');
        assert(extSrc.includes('new HoverTooltipController(this._tracker, {') &&
            extSrc.includes('getDuration: baseMs => animator.duration(baseMs)') &&
            extSrc.includes('shell?.clearPushQueue?.()'),
            'extension.js must instantiate HoverTooltipController with animator.duration and clear push queue when notifications clear');
    });

    test('remaining Island fixes: ClockService 12h/24h, transient notifications, banner dismiss, tooltip focus, and Wayland prefs shortcut capture', async () => {
        const {ClockService} = await import('../extensions/island/services/clockService.js');
        const {ResourceTracker} = await import('../shared/lifecycle.js');

        // 1. ClockService respects org.gnome.desktop.interface clock-format (12h vs 24h) and live changes
        let clockFormat = '12h';
        let clockFormatChangedCb = null;
        const fakeInterfaceSettings = {
            get_string(key) {
                return key === 'clock-format' ? clockFormat : '';
            },
            connect(signal, cb) {
                if (signal === 'changed::clock-format')
                    clockFormatChangedCb = cb;
                return 1;
            },
            disconnect() {},
        };
        const fakeDateTime = {
            get_second: () => 0,
            format(fmt) {
                return fmt;
            },
        };
        const fakeWallClock = {
            connect() { return 1; },
            disconnect() {},
        };
        const clockStates = [];
        const clockTracker = new ResourceTracker();
        new ClockService(clockTracker, state => clockStates.push(state), {
            wallClock: fakeWallClock,
            getNow: () => fakeDateTime,
            interfaceSettings: fakeInterfaceSettings,
        });
        assertEqual(clockStates.length, 1);
        assert(clockStates[0].timeText.includes('%p'),
            `12h clock-format should use 12-hour format with AM/PM (got ${clockStates[0].timeText})`);
        assert(clockStates[0].dateText.includes('%x') && clockStates[0].dateText.includes('%p'),
            `12h dateText should use locale %x and 12-hour format (got ${clockStates[0].dateText})`);

        clockFormat = '24h';
        clockFormatChangedCb?.();
        assertEqual(clockStates.length, 2);
        assertEqual(clockStates[1].timeText, '%H:%M',
            '24h clock-format should use %H:%M');
        assert(clockStates[1].dateText.includes('%x') && clockStates[1].dateText.includes('%H:%M'),
            `24h dateText should use locale %x and %H:%M (got ${clockStates[1].dateText})`);
        clockTracker.dispose();

        // 2. NotificationService expires transient / forFeedback notifications, banner close dismisses notification
        const [notifSrc, extSrc, tooltipSrc, helpersSrc] = await Promise.all([
            readTextFile('extensions/island/services/notificationService.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/tooltipController.js'),
            readTextFile('tools/manager/ui/settings/settingsHelpers.js'),
        ]);

        assert(notifSrc.includes('_isEphemeral(notification)') &&
            notifSrc.includes('isTransient') &&
            notifSrc.includes('forFeedback') &&
            notifSrc.includes('EXPIRED'),
            'NotificationService must expire transient and feedback notifications instead of accumulating them');
        assert(extSrc.includes('onDismiss: item =>') &&
            extSrc.includes('notificationService?.dismiss(item)') &&
            extSrc.includes('shell?.dismissPushNotification?.()'),
            'NotificationBannerView onDismiss must remove the notification via NotificationService.dismiss(item)');

        // 3. HoverTooltipController supports keyboard focus and scoped cleanup
        assert(tooltipSrc.includes("'key-focus-in'") && tooltipSrc.includes("'key-focus-out'") &&
            tooltipSrc.includes('scope = null'),
            'HoverTooltipController must support keyboard focus tooltips and optional child scopes');

        // 4. settingsHelpers.js captures shortcuts with Gtk.EventControllerKey in CAPTURE phase and avoids deprecated GTK4/Adw APIs
        assert(helpersSrc.includes('new Gtk.EventControllerKey()') &&
            helpersSrc.includes('Gtk.PropagationPhase.CAPTURE') &&
            helpersSrc.includes('evaluateCapturedKey('),
            'settingsHelpers.js must capture shortcuts using Gtk.EventControllerKey in CAPTURE phase');
        assert(!helpersSrc.includes('Gtk.ShortcutLabel'),
            'settingsHelpers.js must not use deprecated Gtk.ShortcutLabel');
        assert(!helpersSrc.includes("'dim-label'"),
            'settingsHelpers.js must replace deprecated dim-label CSS class with dimmed');
        assert(helpersSrc.includes('normalizeAccelerator(') && helpersSrc.includes("'dimmed'"),
            'settingsHelpers.js must format shortcut badges via normalizeAccelerator and use dimmed class');
    });
});

describe('6. Battery Efficiency, Themes, Transitions, Volume Feedback & Notification Actions', () => {
    test('IslandRevealController caps dead-zone micro-collapse retries so idle timers stop firing', async () => {
        const tracker = new ResourceTracker();
        const settings = {
            get_boolean: key => key === 'micro-pill-mode',
            get_int: () => 10,
        };
        const pill = {
            hover: false,
            visible: true,
            get_transformed_position: () => [885, 10],
            get_transformed_size: () => [150, 32],
        };

        const reveal = new IslandRevealController(tracker, settings, {
            geometry: {
                getPillBounds: () => ({x: 885, y: 10, width: 150, height: 32}),
                getScaleFactor: () => 1,
                getMonitorTopEdgeY: () => 0,
                isPointerInTopMarginZone: (_pill, ptr) => Boolean(ptr && ptr[1] < 10),
            },
            getPill: () => pill,
            getPointer: () => [960, 4], // Inside top-margin dead zone above pill
            hasMicroCapsuleView: true,
            isObjectDisposed: () => false,
            onMicroCapsuleChanged: () => {},
            onRelayout: () => {},
            onSyncSurfaceRadius: () => {},
            onSyncPillReactivity: () => {},
        });

        // Expand from micro-capsule to compact, then simulate dead-zone idle collapse
        reveal.setMenuOpen(true);
        reveal.setMenuOpen(false);
        assertEqual(reveal.isMicroCapsule, false);

        reveal.scheduleMicroCollapse(15);
        // Wait long enough for capped retries (6 * 15ms = 90ms) + margin
        await sleep(220);

        assertEqual(reveal.isMicroCapsule, true,
            'Idle pointer in top-margin dead zone should eventually collapse to micro-capsule');
        assertEqual(reveal._microCollapseTimer, 0,
            'Micro-collapse timer must be stopped after collapsing');

        tracker.dispose();
    });

    test('InsetExtensionService negative-caches missing schema and extension.js guards statsService visibility', async () => {
        const [insetSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/services/insetExtensionService.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        assert(insetSrc.includes('this._schemaLookupFailed') && insetSrc.includes('_isInsetInstalled()'),
            'InsetExtensionService must negative-cache missing schema lookups and check installation');
        assert(extSrc.includes('statsService.setVisible(shell.isCompactStatsVisible())'),
            'extension.js must initialize statsService visibility from shell.isCompactStatsVisible()');
        assert(extSrc.includes('shell?.isCompactStatsVisible?.()'),
            'extension.js onVisibilityChanged must not un-suspend stats when compact stats are hidden');
    });

    test('resolveIslandThemeState and ThemeService detect Light, Dark, and High Contrast GNOME themes', async () => {
        // Pure logic resolution
        assertDeepEqual(
            resolveIslandThemeState({colorScheme: 'default', highContrast: false}),
            {isLight: false, isHighContrast: false, classes: []}
        );
        assertDeepEqual(
            resolveIslandThemeState({colorScheme: 'prefer-dark', highContrast: false}),
            {isLight: false, isHighContrast: false, classes: []}
        );
        assertDeepEqual(
            resolveIslandThemeState({colorScheme: 'prefer-light', highContrast: false}),
            {isLight: true, isHighContrast: false, classes: [ISLAND_THEME_CLASSES.LIGHT]}
        );
        assertDeepEqual(
            resolveIslandThemeState({colorScheme: 'default', highContrast: true}),
            {isLight: false, isHighContrast: true, classes: [ISLAND_THEME_CLASSES.HIGH_CONTRAST]}
        );
        assertDeepEqual(
            resolveIslandThemeState({colorScheme: 'prefer-light', highContrast: true}),
            {
                isLight: true,
                isHighContrast: true,
                classes: [ISLAND_THEME_CLASSES.LIGHT, ISLAND_THEME_CLASSES.HIGH_CONTRAST],
            }
        );
        assertDeepEqual(
            resolveIslandThemeState({colorScheme: 2, highContrast: false, preferLightEnum: 2}),
            {isLight: true, isHighContrast: false, classes: [ISLAND_THEME_CLASSES.LIGHT]}
        );

        // ThemeService reactive GSettings updates + deduplication
        const tracker = new ResourceTracker();
        let colorScheme = 'default';
        let highContrast = false;
        let ifaceCb = null;
        let a11yCb = null;

        const mockInterfaceSettings = {
            get_string: () => colorScheme,
            connect: (_sig, cb) => { ifaceCb = cb; return 1; },
            disconnect: () => {},
        };
        const mockA11ySettings = {
            get_boolean: () => highContrast,
            connect: (_sig, cb) => { a11yCb = cb; return 2; },
            disconnect: () => {},
        };

        const states = [];
        const service = new ThemeService(tracker, state => states.push(state), {
            interfaceSettings: mockInterfaceSettings,
            a11ySettings: mockA11ySettings,
        });

        assertEqual(states.length, 1);
        assertDeepEqual(states[0], {isLight: false, isHighContrast: false, classes: []});

        // Duplicate unchanged emit is suppressed
        ifaceCb?.();
        assertEqual(states.length, 1);

        // Switch to Light theme
        colorScheme = 'prefer-light';
        ifaceCb?.();
        assertEqual(states.length, 2);
        assertDeepEqual(states[1], {isLight: true, isHighContrast: false, classes: [ISLAND_THEME_CLASSES.LIGHT]});

        // Enable High Contrast
        highContrast = true;
        a11yCb?.();
        assertEqual(states.length, 3);
        const expectedBoth = {
            isLight: true,
            isHighContrast: true,
            classes: [ISLAND_THEME_CLASSES.LIGHT, ISLAND_THEME_CLASSES.HIGH_CONTRAST],
        };
        assertDeepEqual(states[2], expectedBoth);
        assertDeepEqual(service.getState(), expectedBoth);

        tracker.dispose();

        // Stylesheet & UI integration contracts
        const [cssSrc, shellSrc, tooltipSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/tooltipController.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        assert(cssSrc.includes(`.${ISLAND_THEME_CLASSES.LIGHT}`),
            'stylesheet.css must define Light theme rules');
        assert(cssSrc.includes(`.${ISLAND_THEME_CLASSES.HIGH_CONTRAST}`),
            'stylesheet.css must define High Contrast theme rules');
        assert(shellSrc.includes('setThemeState(') && tooltipSrc.includes('setThemeState('),
            'IslandShell and HoverTooltipController must expose setThemeState()');
        assert(extSrc.includes('new ThemeService('),
            'extension.js must instantiate ThemeService');
    });

    test('IslandShell and IslandAnimator enforce smooth fullscreen slide, banner fade guard, and deferred edit-mode exit', async () => {
        const [animatorSrc, shellSrc, expandedSrc] = await Promise.all([
            readTextFile('extensions/island/ui/animator.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/expandedView.js'),
        ]);

        assert(animatorSrc.includes('const wasVisible = Boolean(pill.visible)') &&
            animatorSrc.includes('if (!hidden && !wasVisible'),
            'IslandAnimator.slideFullscreen must initialize hidden transform before revealing from invisible state');
        assert(animatorSrc.includes('onOutgoingComplete = null') &&
            animatorSrc.includes('onOutgoingComplete?.()'),
            'IslandAnimator.crossfadeViews must invoke onOutgoingComplete when outgoing finishes hiding');
        assert(shellSrc.includes('this._bannerFadingOut') &&
            shellSrc.includes("if (this._bannerFadingOut && this._reveal.mode === 'compact')"),
            'IslandShell.relayout must guard against shrinking while push banner is fading out');
        assert(shellSrc.includes('this._expandedView?.cancelDrag?.()') &&
            shellSrc.includes('onOutgoingComplete: exitedEditMode'),
            'IslandShell must cancel drag immediately and defer setEditMode(false) until outgoing fade completes');
        assert(expandedSrc.includes('cancelDrag()'),
            'ExpandedView must expose cancelDrag()');
    });

    test('compact capsule volume-scroll feedback is wired across volumeService, compactView, extension, and stylesheet', async () => {
        const [volSrc, compactSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/services/volumeService.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(volSrc.includes('return this.setLevel(current + delta);'),
            'VolumeService.step must return the updated volume snapshot');
        assert(compactSrc.includes('showVolumeFeedback(') && compactSrc.includes('nomon-island-volume-feedback'),
            'CompactView must render an inline volume-scroll feedback indicator with auto-hide');
        assert(extSrc.includes('compactView.showVolumeFeedback(state'),
            'extension.js must show compact volume feedback on scroll step');
        assert(cssSrc.includes('.nomon-island-volume-feedback'),
            'stylesheet.css must style .nomon-island-volume-feedback');
    });

    test('extractNotificationActions and NotificationBannerView support interactive notification action buttons', async () => {
        const invoked = [];
        const notification = {
            actions: [
                {id: 'reply', label: '  Reply  ', callback: () => invoked.push('reply')},
                {id: 'empty', label: '   ', callback: () => {}},
                {id: 'mark', label: 'Mark as Read', callback: () => invoked.push('mark')},
                {id: 'archive', label: 'Archive', callback: () => invoked.push('archive')},
                {id: 'extra', label: 'Extra Action', callback: () => invoked.push('extra')},
            ],
        };

        const extracted = extractNotificationActions(notification);
        assertEqual(extracted.length, 3, 'Should cap notification actions at default maxActions (3)');
        assertEqual(extracted[0].label, 'Reply');
        assertEqual(extracted[1].label, 'Mark as Read');
        assertEqual(extracted[2].label, 'Archive');
        extracted[0].callback();
        assertDeepEqual(invoked, ['reply']);

        // Fallback to _actions and graceful handling of null/empty
        assertDeepEqual(extractNotificationActions(null), []);
        assertDeepEqual(extractNotificationActions({actions: []}), []);
        const fallbackActions = extractNotificationActions({
            _actions: [{label: 'Accept', callback: () => {}}],
        });
        assertEqual(fallbackActions.length, 1);
        assertEqual(fallbackActions[0].label, 'Accept');

        // Wiring contracts
        const [notifSrc, bannerSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/services/notificationService.js'),
            readTextFile('extensions/island/ui/notificationBannerView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(notifSrc.includes('actions: extractNotificationActions(notification)') &&
            notifSrc.includes('invokeAction(item, action)'),
            'NotificationService must serialize actions and expose invokeAction()');
        assert(bannerSrc.includes('nomon-island-push-actions') &&
            bannerSrc.includes('nomon-island-push-action-btn') &&
            bannerSrc.includes('this._actionsScope'),
            'NotificationBannerView must render scoped interactive action buttons');
        assert(extSrc.includes('notificationService?.invokeAction(item, action)'),
            'extension.js must wire NotificationBannerView onAction to NotificationService.invokeAction()');
        assert(cssSrc.includes('.nomon-island-push-action-btn'),
            'stylesheet.css must style .nomon-island-push-action-btn');
    });

    test('NotificationsSectionView exposes pooled interactive action buttons wired to NotificationService.invokeAction', async () => {
        const [sectionSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/notificationsSectionView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(!sectionSrc.includes('destroy_all_children'),
            'NotificationsSectionView must use pooled action buttons rather than destroy_all_children');
        assert(sectionSrc.includes('MAX_ACTION_BUTTONS') &&
            sectionSrc.includes('slot.actionSlots') &&
            sectionSrc.includes('onActionNotification'),
            'NotificationsSectionView must pool action buttons per row and invoke onActionNotification');
        assert(sectionSrc.includes('nomon-island-notif-actions') &&
            sectionSrc.includes('nomon-island-notif-action-btn'),
            'NotificationsSectionView must use scoped notification action CSS classes');
        assert(extSrc.includes('onActionNotification: (item, action) =>') &&
            extSrc.includes('notificationService?.invokeAction(item, action)'),
            'extension.js must wire NotificationsSectionView onActionNotification to NotificationService.invokeAction()');
        assert(cssSrc.includes('.nomon-island-notif-action-btn') &&
            cssSrc.includes('.nomon-island-theme-light .nomon-island-notif-action-btn') &&
            cssSrc.includes('.nomon-island-theme-high-contrast .nomon-island-notif-action-btn') &&
            cssSrc.includes('.nomon-island-theme-light.nomon-island-theme-high-contrast .nomon-island-notif-action-btn'),
            'stylesheet.css must style .nomon-island-notif-action-btn across dark, light, and high-contrast themes');
    });

    test('notificationGroupingLogic groups notifications by app preserving newest-first order and accurate counts', async () => {
        const slackApp = {get_id: () => 'com.slack.Slack.desktop'};
        const items = [
            {title: 'Alice', appName: 'Slack', source: {app: slackApp, title: 'Slack'}},
            {title: 'Build passed', appName: 'Terminal', source: {title: 'Terminal'}},
            {title: 'Bob', appName: 'slack', source: {app: slackApp, title: 'Slack'}},
            {title: 'Charlie', appName: 'Slack', source: {app: slackApp, title: 'Slack'}},
            {title: 'Update ready', appName: 'Software', source: {title: 'Software'}},
        ];

        assertEqual(getNotificationGroupKey(items[0]), 'app:com.slack.slack.desktop');
        assertEqual(getNotificationGroupKey(items[1]), 'name:terminal');
        assertEqual(getNotificationGroupKey({title: 'Alert'}), 'title:alert');
        assertEqual(getNotificationGroupKey(null), 'unknown');

        const groups = groupNotificationsByApp(items);
        assertEqual(groups.length, 3);
        assertEqual(groups[0].key, 'app:com.slack.slack.desktop');
        assertEqual(groups[0].count, 3);
        assertEqual(groups[0].latest.title, 'Alice');
        assertEqual(groups[0].items.length, 3);
        assertEqual(groups[1].key, 'name:terminal');
        assertEqual(groups[1].count, 1);
        assertEqual(groups[2].key, 'name:software');
        assertEqual(groups[2].count, 1);
        assertDeepEqual(groupNotificationsByApp([]), []);

        const [serviceSrc, viewSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/services/notificationService.js'),
            readTextFile('extensions/island/ui/notificationsSectionView.js'),
            readTextFile('extensions/island/extension.js'),
        ]);
        assert(
            serviceSrc.includes('groupNotificationsByApp') &&
            serviceSrc.includes('dismissGroup('),
            'NotificationService must emit app groups and expose dismissGroup()'
        );
        assert(
            viewSrc.includes('nomon-island-notif-count') &&
            viewSrc.includes('groupNotificationsByApp') &&
            viewSrc.includes('slot.groupItems'),
            'NotificationsSectionView must render pooled count badges and track groupItems'
        );
        assert(
            extSrc.includes('notificationService?.dismissGroup(groupItems)'),
            'extension.js must wire grouped dismiss to NotificationService.dismissGroup()'
        );
    });

    test('Island shortcutConflictLogic and prefs.js provide per-shortcut reset and GNOME + sibling Nomon conflict detection', async () => {
        assertEqual(isValidAcceleratorString('<Super><Alt>i'), true);
        assertEqual(isValidAcceleratorString('F12'), true);
        assertEqual(isValidAcceleratorString('clock'), false);
        assertEqual(isValidAcceleratorString('<Shift>a'), false);
        assertEqual(normalizeAccelerator('<Alt><Super>I'), '<Alt><Super>i');
        assertEqual(acceleratorsEqual(['<Super><Alt>i'], ['<Alt><Super>I']), true);
        assertEqual(acceleratorsEqual(['<Super><Alt>i'], ['<Super><Alt>o']), false);

        const conflicts = findShortcutConflicts(
            [{key: 'toggle-island-shortcut', label: 'Toggle Nomon Island', accelerators: ['<Super><Alt>i']}],
            [
                {source: 'Nomon Inset', label: 'toggle-auto-tile', accelerators: ['<Alt><Super>i']},
                {source: 'GNOME Shell', label: 'toggle-message-tray', accelerators: ['<Super>v']},
            ]
        );
        assertEqual(conflicts.size, 1);
        assertDeepEqual(conflicts.get('toggle-island-shortcut'), [
            {type: 'system', source: 'Nomon Inset', label: 'toggle-auto-tile'},
        ]);

        const [islandSettingsSrc, helpersSrc, shortcutsModelSrc, shortcutsDialogSrc] = await Promise.all([
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('tools/manager/ui/settings/settingsHelpers.js'),
            readTextFile('tools/manager/logic/shortcutsModel.js'),
            readTextFile('tools/manager/ui/shortcutsDialog.js'),
        ]);
        assert(islandSettingsSrc.includes("key: 'toggle-island-shortcut'") &&
            islandSettingsSrc.includes('createShortcutRecorderRow('),
            'islandSettingsPage.js must wire toggle-island-shortcut via createShortcutRecorderRow');
        assert(helpersSrc.includes('edit-undo-symbolic') && helpersSrc.includes('settings.reset(key)'),
            'settingsHelpers.js must provide a per-shortcut reset button');
        assert(shortcutsModelSrc.includes('buildShortcutOverview') &&
            shortcutsModelSrc.includes('conflictPeers'),
            'shortcutsModel.js must detect cross-extension shortcut conflicts');
        assert(shortcutsDialogSrc.includes('nomon-manager-keycap-conflict') &&
            shortcutsDialogSrc.includes('conflictCount'),
            'shortcutsDialog.js must surface detected shortcut conflicts');
    });
});

describe('6. Bluetooth Connection State, Leading Capsule Padding & Rounded Media Ambient', () => {
    function createMockBlueZBus() {
        const subs = new Map();
        let nextSubId = 1;
        let pendingReply = null;
        return {
            signal_subscribe(_sender, iface, member, path, arg0, _flags, callback) {
                const id = nextSubId++;
                subs.set(id, {iface, member, path, arg0, callback});
                return id;
            },
            signal_unsubscribe(id) {
                subs.delete(id);
            },
            call(_bus, _path, _iface, method, _params, _replyType, _flags, _timeout, _cancellable, cb) {
                if (method === 'GetManagedObjects' && pendingReply) {
                    const reply = pendingReply;
                    cb(this, reply);
                }
            },
            call_finish(res) {
                return res;
            },
            setManagedObjectsReply(variant) {
                pendingReply = variant;
            },
            emitSignal(iface, member, objectPath, params) {
                for (const sub of subs.values()) {
                    if (sub.iface !== iface || sub.member !== member)
                        continue;
                    if (sub.path && sub.path !== objectPath)
                        continue;
                    if (sub.arg0 && params) {
                        try {
                            const firstArg = params.get_child_value(0).get_string()[0];
                            if (firstArg !== sub.arg0)
                                continue;
                        } catch {
                            continue;
                        }
                    }
                    sub.callback(this, 'org.bluez', objectPath, iface, member, params);
                }
            },
            get subscriptionCount() {
                return subs.size;
            },
        };
    }

    test('BluetoothService accurately unpacks GLib.Variant dicts and respects adapter power state', () => {
        const tracker = new ResourceTracker();
        const bus = createMockBlueZBus();
        const events = [];
        let appearedCb = null;

        const makeDeviceVariant = ({connected, alias, adapter = '/org/bluez/hci0'}) => ({
            Connected: new GLib.Variant('b', connected),
            Alias: new GLib.Variant('s', alias),
            Adapter: new GLib.Variant('o', adapter),
        });

        const managedReply = new GLib.Variant('(a{oa{sa{sv}}})', [{
            '/org/bluez/hci0': {
                'org.bluez.Adapter1': {
                    Powered: new GLib.Variant('b', true),
                },
            },
            '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF': {
                'org.bluez.Device1': makeDeviceVariant({connected: false, alias: 'Paired Buds'}),
            },
        }]);
        bus.setManagedObjectsReply(managedReply);

        const service = new BluetoothService(tracker, state => events.push(state), {
            bus,
            watchName: (_busType, _name, _flags, onAppeared) => {
                appearedCb = onAppeared;
                return 1;
            },
            unwatchName: () => {},
        });

        // Initial GetManagedObjects with only a paired-but-disconnected device must emit connected: false
        appearedCb();
        assertDeepEqual(service.getState(), {connected: false, count: 0, deviceName: ''});

        // InterfacesAdded with Connected: <false> stays disconnected
        bus.emitSignal(
            'org.freedesktop.DBus.ObjectManager',
            'InterfacesAdded',
            '/',
            new GLib.Variant('(oa{sa{sv}})', [
                '/org/bluez/hci0/dev_11_22_33_44_55_66',
                {'org.bluez.Device1': makeDeviceVariant({connected: false, alias: 'Keyboard'})},
            ])
        );
        assertEqual(service.getState().connected, false);

        // PropertiesChanged Connected: <true> reports connected with device alias
        bus.emitSignal(
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF',
            new GLib.Variant('(sa{sv}as)', [
                'org.bluez.Device1',
                {Connected: new GLib.Variant('b', true)},
                [],
            ])
        );
        assertDeepEqual(service.getState(), {
            connected: true,
            count: 1,
            deviceName: 'Paired Buds',
        });

        // Adapter Powered: <false> hides badge even if device Connected has not flipped yet
        bus.emitSignal(
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            '/org/bluez/hci0',
            new GLib.Variant('(sa{sv}as)', [
                'org.bluez.Adapter1',
                {Powered: new GLib.Variant('b', false)},
                [],
            ])
        );
        assertDeepEqual(service.getState(), {connected: false, count: 0, deviceName: ''});

        // Re-power adapter -> connected badge returns until device disconnects
        bus.emitSignal(
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            '/org/bluez/hci0',
            new GLib.Variant('(sa{sv}as)', [
                'org.bluez.Adapter1',
                {Powered: new GLib.Variant('b', true)},
                [],
            ])
        );
        assertEqual(service.getState().connected, true);

        // Disconnecting device hides badge
        bus.emitSignal(
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF',
            new GLib.Variant('(sa{sv}as)', [
                'org.bluez.Device1',
                {Connected: new GLib.Variant('b', false)},
                [],
            ])
        );
        assertDeepEqual(service.getState(), {connected: false, count: 0, deviceName: ''});

        tracker.dispose();
        assertEqual(bus.subscriptionCount, 0);
        assert(events.length >= 4, 'BluetoothService should emit on meaningful state transitions');
    });

    test('IslandGeometryCalculator uses tight left padding only when leading capsule is visible', () => {
        let leadingCapsule = true;
        let lastStyle = '';
        const compactActor = {
            set_style(s) {
                lastStyle = s;
            },
            add_style_class_name() {},
            remove_style_class_name() {},
            is_finalized: () => false,
        };
        const settings = {
            get_boolean: () => false,
            get_int: key => (key === 'compact-height' ? 32 : 8),
        };
        const geom = new IslandGeometryCalculator(settings, {
            compactView: {
                actor: compactActor,
                hasLeadingCapsule: () => leadingCapsule,
            },
            expandedView: {actor: null},
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });

        geom.syncCompactViewStyle();
        assertEqual(lastStyle, 'min-height: 24px; padding: 3px 12px 3px 5px;');

        leadingCapsule = false;
        geom.syncCompactViewStyle();
        assertEqual(lastStyle, 'min-height: 24px; padding: 3px 12px 3px 12px;');
    });

    test('compactLiveActivityView hides when empty and compactView media ambient animates opacity only', async () => {
        const [liveSrc, compactSrc] = await Promise.all([
            readTextFile('extensions/island/ui/compactLiveActivityView.js'),
            readTextFile('extensions/island/ui/compactView.js'),
        ]);

        assert(
            liveSrc.includes("style_class: 'nomon-island-live-activity'") &&
            liveSrc.includes('visible: false') &&
            liveSrc.includes('_syncContainerVisibility()'),
            'CompactLiveActivityView must hide its container when no live activity is active'
        );
        assert(
            !compactSrc.includes('clip_to_allocation: true'),
            'CompactView._mediaBox must not use rectangular clip_to_allocation: true'
        );
        assert(
            !compactSrc.includes('this._mediaAmbientA.scale_x') &&
            !compactSrc.includes('this._mediaAmbientA.translation_x') &&
            !compactSrc.includes('this._mediaAmbientB.scale_x') &&
            !compactSrc.includes('this._mediaAmbientB.translation_x'),
            'CompactView media ambient glow must animate opacity only to preserve pill-rounded corners'
        );
    });

    test('mediaAccentLogic normalizes hex colors, picks accessible contrast ink, and builds rounded styles', () => {
        assertEqual(DEFAULT_MEDIA_ACCENT_COLOR, '#78aeed');
        assertEqual(normalizeHexColor('#ABCDEF'), '#abcdef');
        assertEqual(normalizeHexColor('  #3AF  '), '#33aaff');
        assertEqual(normalizeHexColor('red; background: url(x)'), DEFAULT_MEDIA_ACCENT_COLOR);
        assertEqual(normalizeHexColor(null), DEFAULT_MEDIA_ACCENT_COLOR);
        assertEqual(normalizeHexColor('#12345'), DEFAULT_MEDIA_ACCENT_COLOR);

        assertDeepEqual(parseHexRgb('#78aeed'), {r: 120, g: 174, b: 237});
        assertEqual(rgbToHex(120, 174, 237), '#78aeed');
        assertEqual(rgbToHex(-10, 300, 12.6), '#00ff0d');

        assertEqual(computeContrastInkColor('#78aeed'), '#0a0a0c');
        assertEqual(computeContrastInkColor('#ffd60a'), '#0a0a0c');
        assertEqual(computeContrastInkColor('#ffffff'), '#0a0a0c');
        assertEqual(computeContrastInkColor('#1c71d8'), '#ffffff');
        assertEqual(computeContrastInkColor('#4a148c'), '#ffffff');
        assertEqual(computeContrastInkColor('#000000'), '#ffffff');

        const activeDark = buildMediaAccentStyles('#ff55aa', {dark: true, paused: false});
        assertEqual(activeDark.color, '#ff55aa');
        assert(activeDark.ambientAStyle.includes('border-radius: 999px;'));
        assert(activeDark.ambientAStyle.includes('rgba(255, 85, 170, 0.28)'));
        assert(activeDark.ambientBStyle.includes('border-radius: 999px;'));
        assertEqual(activeDark.badgeStyle, 'background-color: transparent;');
        assertEqual(activeDark.iconStyle, 'color: #ff55aa;');
        assertEqual(activeDark.btBadgeStyle, 'background-color: transparent;');
        assertEqual(activeDark.btIconStyle, 'color: #ffffff;');

        const pausedDark = buildMediaAccentStyles('#ff55aa', {dark: true, paused: true});
        assertEqual(pausedDark.badgeStyle, 'background-color: transparent;');
        assert(!pausedDark.badgeStyle.includes('#ffd60a') && !pausedDark.badgeStyle.includes('#b57600'));
        assertEqual(pausedDark.iconStyle, 'color: #ffffff;');
        assertEqual(pausedDark.btBadgeStyle, 'background-color: transparent;');
        assertEqual(pausedDark.btIconStyle, 'color: #ffffff;');

        const mutedPlayingDark = buildMediaAccentStyles('#ff55aa', {dark: true, paused: false, muted: true});
        assertEqual(mutedPlayingDark.badgeStyle, 'background-color: transparent;');
        assertEqual(mutedPlayingDark.iconStyle, 'color: rgba(255, 255, 255, 0.78);');
        assertEqual(mutedPlayingDark.btBadgeStyle, 'background-color: transparent;');
        assertEqual(mutedPlayingDark.btIconStyle, 'color: rgba(255, 255, 255, 0.78);');

        const activeLight = buildMediaAccentStyles('#1c71d8', {dark: false, paused: false});
        assert(activeLight.ambientAStyle.includes('rgba(28, 113, 216, 0.22)'));
        assertEqual(activeLight.badgeStyle, 'background-color: transparent;');
        assertEqual(activeLight.iconStyle, `color: ${computeReadableAccentInkColor('#1c71d8', {dark: false})};`);
        assertEqual(activeLight.btBadgeStyle, 'background-color: transparent;');
        assertEqual(activeLight.btIconStyle, 'color: #1d1d1f;');

        const pausedLight = buildMediaAccentStyles('#1c71d8', {dark: false, paused: true});
        assertEqual(pausedLight.badgeStyle, 'background-color: transparent;');
        assertEqual(pausedLight.iconStyle, 'color: #1d1d1f;');
        assertEqual(pausedLight.btIconStyle, 'color: #1d1d1f;');

        const mutedPlayingLight = buildMediaAccentStyles('#1c71d8', {dark: false, paused: false, muted: true});
        assertEqual(mutedPlayingLight.iconStyle, 'color: rgba(29, 29, 31, 0.72);');
        assertEqual(mutedPlayingLight.btIconStyle, 'color: rgba(29, 29, 31, 0.72);');

        // Readable accent ink preserves high-contrast accents and adjusts low-contrast extremes
        assertEqual(computeReadableAccentInkColor('#78aeed', {dark: true}), '#78aeed');
        assertEqual(computeReadableAccentInkColor('#000000', {dark: true}), '#ffffff');
        assertEqual(computeReadableAccentInkColor('#ffffff', {dark: false}), '#1d1d1f');
        const liftedDarkBlue = computeReadableAccentInkColor('#1a1040', {dark: true});
        assert(liftedDarkBlue !== '#1a1040' && /^#[0-9a-f]{6}$/.test(liftedDarkBlue),
            'computeReadableAccentInkColor must lift dark accents for dark pill readability');
        const darkenedLightBlue = computeReadableAccentInkColor('#78aeed', {dark: false});
        assert(darkenedLightBlue !== '#78aeed' && /^#[0-9a-f]{6}$/.test(darkenedLightBlue),
            'computeReadableAccentInkColor must darken pastel accents for light pill readability');

        // Pure compact audio icon resolver covers speaker & Bluetooth in unmuted and muted states
        assertDeepEqual(resolveCompactAudioIcon({bluetoothConnected: false, muted: false}), {
            kind: 'speaker',
            muted: false,
            iconName: 'audio-volume-high-symbolic',
        });
        assertDeepEqual(resolveCompactAudioIcon({bluetoothConnected: false, muted: true}), {
            kind: 'speaker',
            muted: true,
            iconName: 'audio-volume-muted-symbolic',
        });
        assertDeepEqual(resolveCompactAudioIcon({bluetoothConnected: true, muted: false}), {
            kind: 'bluetooth',
            muted: false,
            iconName: 'bluetooth-active-symbolic',
        });
        assertDeepEqual(resolveCompactAudioIcon({bluetoothConnected: true, muted: true}), {
            kind: 'bluetooth',
            muted: true,
            iconName: 'bluetooth-disabled-symbolic',
        });
    });

    test('media accent color preference, bare Bluetooth SVGs, muted audio sync, and transparent badge contracts', async () => {
        const [schemaSrc, prefsSrc, helpersSrc, svgSrc, mutedSvgSrc, compactSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('tools/manager/ui/settings/settingsHelpers.js'),
            readTextFile('extensions/island/icons/nomon-bluetooth-symbolic.svg'),
            readTextFile('extensions/island/icons/nomon-bluetooth-muted-symbolic.svg'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(
            /<key name="media-ambient-color" type="s">\s*<default>'#78aeed'<\/default>/.test(schemaSrc),
            'Island schema must define media-ambient-color defaulting to #78aeed'
        );
        assert(
            prefsSrc.includes('createColorActionRow(') &&
            prefsSrc.includes("key: 'media-ambient-color'") &&
            prefsSrc.includes("defaultHex: '#78aeed'") &&
            helpersSrc.includes('Gtk.ColorDialogButton') &&
            helpersSrc.includes('settings.reset(key)'),
            'islandSettingsPage.js and settingsHelpers.js must expose Gtk.ColorDialogButton with reset for media-ambient-color'
        );
        assert(
            svgSrc.includes('<svg') && svgSrc.includes('viewBox="0 0 16 16"') && svgSrc.includes('<path'),
            'nomon-bluetooth-symbolic.svg must be a valid 16x16 symbolic SVG'
        );
        assert(
            mutedSvgSrc.includes('<svg') &&
            mutedSvgSrc.includes('viewBox="0 0 16 16"') &&
            mutedSvgSrc.includes('<path') &&
            mutedSvgSrc.includes('fill="#2e3436"'),
            'nomon-bluetooth-muted-symbolic.svg must be a valid 16x16 symbolic SVG matching nomon-bluetooth-symbolic.svg style'
        );
        assert(
            compactSrc.includes('this._activityDot.add_child(this._activityIcon)') &&
            compactSrc.includes('bluetoothMutedIconPath') &&
            compactSrc.includes('resolveCompactAudioIcon(') &&
            compactSrc.includes("'audio-volume-high-symbolic'") &&
            compactSrc.includes('_syncBluetoothBadgeIcon()') &&
            compactSrc.includes('if (prevMuted !== this._volumeMuted)') &&
            compactSrc.includes('this._btConnected && !this._isMediaPillVisible()') &&
            compactSrc.includes('setMediaAccentColor(') &&
            compactSrc.includes('setThemeState(') &&
            compactSrc.includes('themeState?.isLight !== true'),
            'CompactView must wire bare speaker/Bluetooth icons, reflect mute state on both media and standalone BT icons, and read ThemeService isLight flag'
        );
        assert(
            extSrc.includes("'nomon-bluetooth-symbolic.svg'") &&
            extSrc.includes("'nomon-bluetooth-muted-symbolic.svg'") &&
            extSrc.includes("compactView.setMediaAccentColor(") &&
            extSrc.includes('compactView.setThemeState(themeState)') &&
            extSrc.includes("'media-ambient-color'"),
            'extension.js must wire bundled BT and muted BT icons, initial accent color, theme sync, and live setting watcher'
        );
        const dotRuleMatch = cssSrc.match(/\.nomon-island-dot\s*\{[^}]*\}/);
        const dotPausedRuleMatch = cssSrc.match(/\.nomon-island-dot-paused\s*\{[^}]*\}/);
        const btBadgeRuleMatch = cssSrc.match(/\.nomon-island-bt-badge\s*\{[^}]*\}/);
        assert(
            dotRuleMatch !== null &&
            dotRuleMatch[0].includes('background-color: transparent;') &&
            !dotRuleMatch[0].includes('#30d158') &&
            dotPausedRuleMatch !== null &&
            dotPausedRuleMatch[0].includes('background-color: transparent;') &&
            !dotPausedRuleMatch[0].includes('#ffd60a') &&
            btBadgeRuleMatch !== null &&
            btBadgeRuleMatch[0].includes('background-color: transparent;') &&
            cssSrc.includes('.nomon-island-dot-icon') &&
            !cssSrc.includes('rgba(52, 199, 89,'),
            'stylesheet.css must use transparent backgrounds for .nomon-island-dot, .nomon-island-dot-paused, and .nomon-island-bt-badge'
        );
    });

    test('NotificationService coalesces dynamic source/notification bursts via ResourceTracker.idle and preserves live push + synchronous user actions', async () => {
        const serviceSrc = await readTextFile('extensions/island/services/notificationService.js');

        assert(
            serviceSrc.includes('this._rebuildIdleId = 0;') &&
            serviceSrc.includes('_cancelScheduledRebuild()') &&
            serviceSrc.includes('_scheduleRebuild()') &&
            serviceSrc.includes('this._tracker.idle(') &&
            serviceSrc.includes('this._tracker.removeSource(this._rebuildIdleId)'),
            'NotificationService must coalesce rebuilds via a tracked ResourceTracker.idle source with cancel helper'
        );

        const trackSourceBlock = serviceSrc.slice(
            serviceSrc.indexOf('\n    _trackSource(source, emitPushForExisting)'),
            serviceSrc.indexOf('\n    _untrackSource(source)')
        );
        assert(
            trackSourceBlock.includes('const prevSuppress = this._suppressRebuild;') &&
            trackSourceBlock.includes('this._suppressRebuild = true;') &&
            trackSourceBlock.includes('this._suppressRebuild = prevSuppress;') &&
            trackSourceBlock.includes('this._scheduleRebuild();'),
            '_trackSource must batch existing notifications under _suppressRebuild and schedule one coalesced rebuild'
        );

        const onAddedBlock = serviceSrc.slice(
            serviceSrc.indexOf('\n    _onNotificationAdded(source, notification, isLivePush)'),
            serviceSrc.indexOf('\n    _serialize(source, notification)')
        );
        assert(
            onAddedBlock.includes('this._scheduleRebuild();') &&
            !onAddedBlock.includes('this._rebuildList();') &&
            onAddedBlock.includes('this._onPush?.(item);'),
            '_onNotificationAdded must schedule coalesced list rebuilds while delivering live pushes immediately'
        );

        const rebuildBlock = serviceSrc.slice(
            serviceSrc.indexOf('\n    _rebuildList()'),
            serviceSrc.indexOf('\n    activate(item)')
        );
        assert(
            rebuildBlock.includes('this._cancelScheduledRebuild();') &&
            rebuildBlock.includes('entries.sort((a, b) => b.arrivalSeq - a.arrivalSeq);') &&
            rebuildBlock.includes('groupNotificationsByApp(all)'),
            '_rebuildList must cancel any pending idle rebuild and preserve newest-first arrivalSeq + app grouping'
        );

        const disposeBlock = serviceSrc.slice(serviceSrc.indexOf('\n    _dispose()'));
        assert(
            disposeBlock.includes('this._cancelScheduledRebuild();'),
            '_dispose must cancel any pending idle rebuild source'
        );

        // Verify synchronous user action paths still call _rebuildList() directly
        const dismissBlock = serviceSrc.slice(
            serviceSrc.indexOf('\n    dismiss(item)'),
            serviceSrc.indexOf('\n    _dispose()')
        );
        assert(
            dismissBlock.includes('this._rebuildList();'),
            'dismiss/dismissGroup/clearAll must continue calling _rebuildList() synchronously'
        );
    });

    test('NotificationsSectionView defers row binding while drawer is closed and flushes on setVisible(true) or getPreferredHeight()', async () => {
        const viewSrc = await readTextFile('extensions/island/ui/notificationsSectionView.js');

        assert(
            viewSrc.includes('this._visible = false;') &&
            viewSrc.includes('this._pendingState = null;'),
            'NotificationsSectionView must track _visible and _pendingState'
        );
        assert(
            viewSrc.includes('setVisible(visible)') &&
            viewSrc.includes('if (this._visible && this._pendingState !== null)'),
            'NotificationsSectionView.setVisible(true) must flush deferred notification state'
        );

        const updateBlock = viewSrc.slice(
            viewSrc.indexOf('\n    updateNotifications(state)'),
            viewSrc.indexOf('\n    _applyNotifications(')
        );
        assert(
            updateBlock.includes('if (!this._visible)') &&
            updateBlock.includes('this._pendingState = state') &&
            updateBlock.includes('return false;'),
            'updateNotifications must defer binding and return false while drawer is closed'
        );

        const prefHeightBlock = viewSrc.slice(viewSrc.indexOf('\n    getPreferredHeight()'));
        assert(
            prefHeightBlock.includes('if (this._pendingState !== null)') &&
            prefHeightBlock.includes('this._applyNotifications(pending)'),
            'getPreferredHeight must flush deferred state so first-frame expand height is accurate'
        );
    });
});

describe('GPU Wakeup, Mixed-DPI Scaling & Panel/Menu Restore Fixes', () => {
    test('CompactView._startMediaAmbient() eliminates infinite recursive ease loop in favor of static/finite ambient tint', async () => {
        const src = await readTextFile('extensions/island/ui/compactView.js');
        const startIdx = src.indexOf('\n    _startMediaAmbient()');
        const stopIdx = src.indexOf('\n    _stopMediaAmbient()');
        assert(startIdx > 0 && stopIdx > startIdx, 'CompactView must define _startMediaAmbient and _stopMediaAmbient');

        const startBlock = src.slice(startIdx, stopIdx);
        assert(
            !startBlock.includes('pulse(') && !startBlock.includes('const pulse'),
            '_startMediaAmbient must not run a recursive pulse animation loop'
        );
        assert(
            startBlock.includes('actor.remove_all_transitions()') &&
            startBlock.includes('MEDIA_AMBIENT_FADE_IN_MS'),
            '_startMediaAmbient must use a single finite fade-in and stop transitions on completion'
        );
        assert(
            startBlock.includes('if (!animationsEnabled)') &&
            startBlock.includes('MEDIA_AMBIENT_A_OPACITY') &&
            startBlock.includes('MEDIA_AMBIENT_B_OPACITY'),
            '_startMediaAmbient must apply static opacities when animations are disabled'
        );
    });

    test('resolveMonitorScaleFactor() prefers monitor geometry_scale over global max stage scale_factor in mixed-DPI setups', () => {
        // 1x primary monitor next to 2x secondary monitor (global ThemeContext scale_factor = 2)
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: 1},
                stageScaleFactor: 2,
            }),
            1
        );

        // 2x primary monitor with 2x stage scale
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: 2},
                stageScaleFactor: 2,
            }),
            2
        );

        // Fractional monitor geometry_scale is preserved when stage scale covers it
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: 1.5},
                stageScaleFactor: 2,
            }),
            1.5
        );

        // Logical framebuffer mode (stageScaleFactor = 1) caps monitor geometry_scale to 1
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: 2},
                stageScaleFactor: 1,
            }),
            1
        );
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: 1.3333},
                stageScaleFactor: 1,
            }),
            1
        );
        // When stageScaleFactor is unavailable, monitor geometry_scale is preserved
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: 2},
                stageScaleFactor: null,
            }),
            2
        );

        // Missing or invalid geometry_scale falls back to stageScaleFactor
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {},
                stageScaleFactor: 2,
            }),
            2
        );
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: 0},
                stageScaleFactor: 2,
            }),
            2
        );
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: -1},
                stageScaleFactor: 1.5,
            }),
            1.5
        );
        assertEqual(
            resolveMonitorScaleFactor({
                monitor: {geometry_scale: Number.NaN},
                stageScaleFactor: 2,
            }),
            2
        );

        // Missing or invalid both falls back to 1
        assertEqual(resolveMonitorScaleFactor({monitor: null, stageScaleFactor: null}), 1);
        assertEqual(resolveMonitorScaleFactor({monitor: {}, stageScaleFactor: 0}), 1);
        assertEqual(resolveMonitorScaleFactor(), 1);
    });

    test('IslandGeometryCalculator renders 1x primary monitor at 1x size when secondary monitor raises global stage scale to 2', () => {
        const primaryMonitor = {x: 0, y: 0, width: 1920, height: 1080, geometry_scale: 1};
        const globalStageScale = 2;
        const settings = {
            get_boolean: () => false,
            get_int: key => ({
                'top-margin': 10,
                'compact-width': 150,
                'compact-height': 32,
                'expanded-width': 384,
            }[key] ?? 0),
        };
        const compactView = {
            actor: {
                get_stage: () => null,
                set_style: () => {},
            },
            getExtraWidth: () => 0,
            hasLeadingCapsule: () => false,
        };
        const expandedView = {
            actor: {get_stage: () => null},
            getPreferredHeight: () => 300,
        };

        const geometry = new IslandGeometryCalculator(settings, {
            compactView,
            expandedView,
            getPrimaryMonitor: () => primaryMonitor,
            getScaleFactor: () => resolveMonitorScaleFactor({
                monitor: primaryMonitor,
                stageScaleFactor: globalStageScale,
            }),
        });

        assertEqual(geometry.getScaleFactor(), 1);
        const compact = geometry.computeTargetGeometry('compact');
        assertEqual(compact.width, 150);
        assertEqual(compact.height, 32);
        assertEqual(compact.y, 10);
        assertEqual(compact.x, Math.round((1920 - 150) / 2));
    });

    test('viewUtils.js, islandShell.js, expandedView.js, salahCardView.js, and topEdgeBarrier.js prefer monitor geometry_scale', async () => {
        const [viewUtilsSrc, shellSrc, expandedSrc, salahSrc, barrierSrc] = await Promise.all([
            readTextFile('extensions/island/ui/viewUtils.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/expandedView.js'),
            readTextFile('extensions/island/ui/salahCardView.js'),
            readTextFile('extensions/island/services/topEdgeBarrier.js'),
        ]);

        assert(
            viewUtilsSrc.includes('resolveMonitorScaleFactor') &&
            viewUtilsSrc.includes('Main.layoutManager?.findMonitorForActor?.(actor)') &&
            viewUtilsSrc.includes('Main.layoutManager?.primaryMonitor') &&
            viewUtilsSrc.includes('St.ThemeContext.get_for_stage(stage)?.scale_factor'),
            'viewUtils.js getScaleFactor must prefer monitor geometry_scale with ThemeContext fallback'
        );
        assert(
            shellSrc.includes('getScaleFactor(this._pill, {monitor: Main.layoutManager?.primaryMonitor})'),
            'islandShell.js must pass primaryMonitor to getScaleFactor'
        );
        assert(
            expandedSrc.includes("Main.layoutManager, 'monitors-changed'") &&
            expandedSrc.includes('getScaleFactor(this.actor)'),
            'expandedView.js must use getScaleFactor(this.actor) and listen to monitors-changed'
        );
        assert(
            salahSrc.includes("Main.layoutManager, 'monitors-changed'") &&
            salahSrc.includes('getScaleFactor(this.actor)'),
            'salahCardView.js must use getScaleFactor(this.actor) and listen to monitors-changed'
        );
        assert(
            barrierSrc.includes('resolveMonitorScaleFactor({') &&
            barrierSrc.includes('stageScaleFactor: this._scaleFactor'),
            'topEdgeBarrier.js must prefer primary monitor geometry_scale when computing edge segment'
        );
    });

    test('PanelController._restore() safely restores top panel visibility and struts without leaving panel hidden', async () => {
        const src = await readTextFile('extensions/island/services/panelController.js');
        const restoreIdx = src.indexOf('\n    _restore()');
        assert(restoreIdx > 0, 'PanelController must define _restore()');
        const restoreBlock = src.slice(restoreIdx);

        assert(
            !src.includes('_wasVisibleOnEnable'),
            'PanelController must not capture transient _wasVisibleOnEnable state that can leave panel hidden'
        );
        assert(
            !restoreBlock.includes('this._panelBox.hide()'),
            'PanelController._restore() must never hide the top panel'
        );
        assert(
            restoreBlock.includes('if (!isObjectDisposed(this._panelBox) && !this._panelBox.visible)') &&
            restoreBlock.includes('this._panelBox.show();'),
            'PanelController._restore() must safely show a hidden panelBox'
        );
        assert(
            src.includes('this._didHidePanel = true;') &&
            restoreBlock.includes('this._setAffectsStruts(this._originalAffectsStruts || this._didHidePanel);'),
            'PanelController._restore() must restore affectsStruts when panel was hidden'
        );
    });

    test('ShellMenuService saves and restores exact original source alignment instead of hardcoding 0.5', async () => {
        const src = await readTextFile('extensions/island/services/shellMenuService.js');
        const anchorIdx = src.indexOf('\n    _anchorMenuTo(');
        const restoreIdx = src.indexOf('\n    _restoreAnchor(');
        assert(anchorIdx > 0 && restoreIdx > anchorIdx, 'ShellMenuService must define _anchorMenuTo and _restoreAnchor');

        const anchorBlock = src.slice(anchorIdx, restoreIdx);
        const restoreBlock = src.slice(restoreIdx);

        assert(
            src.includes('_readSourceAlignment(menu, boxPointer)'),
            'ShellMenuService must read original source alignment before mutating the menu'
        );
        assert(
            anchorBlock.includes('originalSourceAlignment'),
            '_anchorMenuTo must save originalSourceAlignment'
        );
        assert(
            !restoreBlock.includes('menu.setSourceAlignment?.(0.5)') &&
            !restoreBlock.includes('boxPointer.setSourceAlignment?.(0.5)'),
            '_restoreAnchor must not hardcode 0.5 when restoring source alignment'
        );
        assert(
            restoreBlock.includes('menu.setSourceAlignment?.(sourceAlignment)') &&
            restoreBlock.includes('boxPointer.setSourceAlignment?.(sourceAlignment)'),
            '_restoreAnchor must restore saved sourceAlignment'
        );
    });

    test('Island motion compliance: HoverTooltipController & ShelfDropOverlay getDuration wiring, rapid re-entry guard, and blur-free workspace dots', async () => {
        const [extSrc, tooltipSrc, overlaySrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/tooltipController.js'),
            readTextFile('extensions/island/ui/shelfDropOverlay.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // 1. extension.js initializes IslandAnimator before HoverTooltipController and injects getDuration into both controllers
        const animatorIdx = extSrc.indexOf('new IslandAnimator(');
        const tooltipIdx = extSrc.indexOf('new HoverTooltipController(');
        const overlayIdx = extSrc.indexOf('new ShelfDropOverlay(');
        assert(animatorIdx > 0 && tooltipIdx > animatorIdx && overlayIdx > animatorIdx,
            'extension.js must initialize IslandAnimator before HoverTooltipController and ShelfDropOverlay');

        const tooltipBlock = extSrc.slice(tooltipIdx, tooltipIdx + 220);
        const overlayBlock = extSrc.slice(overlayIdx, extSrc.indexOf('osdDropletView = new OsdDropletView', overlayIdx));
        assert(tooltipBlock.includes('getDuration: baseMs => animator.duration(baseMs)'),
            'extension.js must wire animator.duration into HoverTooltipController');
        assert(overlayBlock.includes('getDuration: baseMs => animator.duration(baseMs)'),
            'extension.js must wire animator.duration into ShelfDropOverlay');

        // 2. HoverTooltipController respects getDuration and St.Settings fallback
        assert(tooltipSrc.includes('getDuration = null'),
            'HoverTooltipController constructor must accept optional getDuration callback');
        assert(tooltipSrc.includes('_resolveDuration(baseMs)') &&
            tooltipSrc.includes('St.Settings?.get?.()') &&
            tooltipSrc.includes('settings.enable_animations'),
            'HoverTooltipController must resolve duration with safe St.Settings fallback');

        const tooltipShowIdx = tooltipSrc.indexOf('\n    _showForActor(');
        const tooltipHideIdx = tooltipSrc.indexOf('\n    hide()', tooltipShowIdx);
        assert(tooltipShowIdx > 0 && tooltipHideIdx > tooltipShowIdx);
        const tooltipShowBlock = tooltipSrc.slice(tooltipShowIdx, tooltipHideIdx);
        assert(tooltipShowBlock.includes('const duration = this._resolveDuration(TOOLTIP_FADE_MS);') &&
            tooltipShowBlock.includes('if (duration <= 0)') &&
            tooltipShowBlock.includes('label.opacity = 255;') &&
            tooltipShowBlock.includes('label.visible = true;') &&
            !tooltipShowBlock.includes('duration: TOOLTIP_FADE_MS'),
            'HoverTooltipController._showForActor must snap immediately when duration <= 0 and ease with computed duration');

        // 3. ShelfDropOverlay respects getDuration, preserves in-flight state on rapid re-entry, guards interrupted hide, and stays Gio-free
        assert(!overlaySrc.includes("from 'gi://Gio'"),
            'ShelfDropOverlay must remain free of gi://Gio imports');
        assert(overlaySrc.includes('getDuration = null') &&
            overlaySrc.includes('_resolveDuration(baseMs)') &&
            overlaySrc.includes('St.Settings?.get?.()') &&
            overlaySrc.includes('settings.enable_animations'),
            'ShelfDropOverlay must accept getDuration and resolve duration with safe St.Settings fallback');

        const showDrawerIdx = overlaySrc.indexOf('\n    _showDrawer()');
        const hideDrawerIdx = overlaySrc.indexOf('\n    _hideDrawer()');
        const readPayloadIdx = overlaySrc.indexOf('\n    _readSelectionDndPayload(', hideDrawerIdx);
        assert(showDrawerIdx > 0 && hideDrawerIdx > showDrawerIdx && readPayloadIdx > hideDrawerIdx);

        const showDrawerBlock = overlaySrc.slice(showDrawerIdx, hideDrawerIdx);
        const hideDrawerBlock = overlaySrc.slice(hideDrawerIdx, readPayloadIdx);

        const visCheckPos = showDrawerBlock.indexOf('wasVisibleWithOpacity');
        const removeTransPos = showDrawerBlock.indexOf('remove_all_transitions()');
        assert(visCheckPos > 0 && removeTransPos > visCheckPos,
            '_showDrawer must check visibility and opacity before remove_all_transitions()');
        assert(showDrawerBlock.includes('const duration = this._resolveDuration(DRAWER_ANIM_MS);') &&
            showDrawerBlock.includes('if (duration <= 0)') &&
            showDrawerBlock.includes('if (!wasVisibleWithOpacity)') &&
            !showDrawerBlock.includes('duration: DRAWER_ANIM_MS'),
            '_showDrawer must handle zero-duration snap, preserve in-flight transforms on rapid re-entry, and use computed duration');

        assert(hideDrawerBlock.includes('const duration = this._resolveDuration(DRAWER_ANIM_MS);') &&
            hideDrawerBlock.includes('if (duration <= 0)') &&
            hideDrawerBlock.includes('this._drawer.visible = false;') &&
            hideDrawerBlock.includes('this._drawerAnimGeneration === gen') &&
            hideDrawerBlock.includes('!this._machine.active') &&
            !hideDrawerBlock.includes('duration: DRAWER_ANIM_MS'),
            '_hideDrawer must handle zero-duration snap, use computed duration, and guard onComplete against interrupted hides');

        // 4. Island stylesheet removes width-transition blur on micro/workspace dots while keeping status dot color transition
        const microDotRule = cssSrc.match(/\.nomon-island-micro-dot\s*\{[^}]*\}/);
        const workspaceDotRule = cssSrc.match(/\.nomon-island-workspace-dot\s*\{[^}]*\}/);
        const microStatusDotRule = cssSrc.match(/\.nomon-island-micro-status-dot\s*\{[^}]*\}/);
        assert(microDotRule && !microDotRule[0].includes('transition-duration'),
            '.nomon-island-micro-dot must not declare transition-duration (avoids width-transition texture blur)');
        assert(workspaceDotRule && !workspaceDotRule[0].includes('transition-duration'),
            '.nomon-island-workspace-dot must not declare transition-duration (avoids width-transition texture blur)');
        assert(microStatusDotRule && microStatusDotRule[0].includes('transition-duration: 140ms;'),
            '.nomon-island-micro-status-dot color-only transition must remain intact');
    });
});

describe('12. Inline Notification Group Expansion, Safe Dismiss & Unified Topbar Polish', () => {
    test('resolveExpandedGroupKey and computeNotificationOverflow accurately track hidden items', () => {
        const makeItems = (appName, count) => Array.from({length: count}, (_, i) => ({
            id: `${appName}-${i}`,
            appName,
            title: `Msg ${i}`,
            body: `Body ${i}`,
        }));

        const singleGroup = groupNotificationsByApp(makeItems('chat.desktop', 4));
        const key = singleGroup[0].key;

        // Collapsed group of 4 shows 1 row -> 3 hidden notifications
        assertEqual(resolveExpandedGroupKey(singleGroup, null), null);
        assertEqual(computeNotificationOverflow({totalCount: 4, visibleGroups: singleGroup, expandedGroupKey: null}).overflowCount, 3);

        // Expanded group of 4 shows 1 latest + 3 older children -> 0 hidden
        assertEqual(resolveExpandedGroupKey(singleGroup, key), key);
        assertEqual(computeNotificationOverflow({totalCount: 4, visibleGroups: singleGroup, expandedGroupKey: key}).overflowCount, 0);

        // Group shrinking to 1 item automatically clears expandedKey
        const shrunkGroup = groupNotificationsByApp(makeItems('chat.desktop', 1));
        assertEqual(resolveExpandedGroupKey(shrunkGroup, key), null);
        assertEqual(computeNotificationOverflow({totalCount: 1, visibleGroups: shrunkGroup, expandedGroupKey: null}).overflowCount, 0);

        // Large group exceeding child pool cap reports remaining hidden items accurately
        const bigGroup = groupNotificationsByApp(makeItems('mail.desktop', MAX_EXPANDED_GROUP_CHILDREN + 4));
        assertEqual(
            computeNotificationOverflow({
                totalCount: MAX_EXPANDED_GROUP_CHILDREN + 4,
                visibleGroups: bigGroup,
                expandedGroupKey: bigGroup[0].key,
            }).overflowCount,
            3,
            'Expanded group exceeding MAX_EXPANDED_GROUP_CHILDREN must include unshown older items in overflow'
        );

        // 4 distinct groups (3 visible + 1 unshown) with first group having 3 items
        const manyGroups = groupNotificationsByApp([
            ...makeItems('a.desktop', 3),
            ...makeItems('b.desktop', 1),
            ...makeItems('c.desktop', 1),
            ...makeItems('d.desktop', 2),
        ]);
        const visibleThree = manyGroups.slice(0, MAX_VISIBLE_NOTIFICATION_ROWS);
        assertEqual(MAX_VISIBLE_NOTIFICATION_ROWS, 3);
        assertEqual(computeNotificationOverflow({totalCount: 7, visibleGroups: visibleThree, expandedGroupKey: null}).overflowCount, 4);
        assertEqual(computeNotificationOverflow({totalCount: 7, visibleGroups: visibleThree, expandedGroupKey: manyGroups[0].key}).overflowCount, 2);
    });

    test('NotificationsSectionView, ExpandedUnifiedBar, InsetControlsView, and stylesheet.css uphold Part A contracts', async () => {
        const [notifSrc, expandedSrc, insetSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/notificationsSectionView.js'),
            readTextFile('extensions/island/ui/expandedView.js'),
            readTextFile('extensions/island/ui/insetControlsView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // NotificationsSectionView: pooled inline expansion, safe single dismiss, explicit Clear group
        assert(!notifSrc.includes('destroy_all_children'),
            'NotificationsSectionView must use pooled child slots without destroy_all_children');
        assert(
            notifSrc.includes('childSlots') &&
            notifSrc.includes('clearGroupBtn') &&
            notifSrc.includes('this._onDismissGroup?.(slot.groupItems)') &&
            notifSrc.includes('this._onDismissNotification?.(slot.item)'),
            'NotificationsSectionView must dismiss single item on row X and full group only via Clear group'
        );
        assert(
            notifSrc.includes('computeNotificationOverflow(') &&
            notifSrc.includes('resolveExpandedGroupKey('),
            'NotificationsSectionView must use notificationGroupingLogic helpers for expansion and overflow'
        );
        assert(
            extSrc.includes('notificationService?.dismiss(item)') &&
            extSrc.includes('onDismissGroup: groupItems =>') &&
            extSrc.includes('notificationService?.dismissGroup(groupItems)'),
            'extensions/island/extension.js must wire separate single-notification and clear-group handlers'
        );

        // ExpandedUnifiedBar: caps WorkspaceSectionView logical max-width without pre-multiplying by getScaleFactor
        assert(
            expandedSrc.includes('const UNIFIED_LEFT_MAX_WIDTH_PX = 156;') &&
            expandedSrc.includes('this._leftSection.actor.set_style(`max-width: ${UNIFIED_LEFT_MAX_WIDTH_PX}px;`);') &&
            !expandedSrc.includes('UNIFIED_LEFT_MAX_WIDTH_PX * getScaleFactor') &&
            expandedSrc.includes('this._leftSection.actor.set_style(null);'),
            'ExpandedUnifiedBar must set unscaled logical max-width: 156px; when both sections are visible so StThemeNode scales it once'
        );

        // InsetControlsView: Pango ellipsize + HoverTooltipController
        assert(
            insetSrc.includes('Pango.EllipsizeMode.END') &&
            insetSrc.includes('tooltip?.attach'),
            'InsetControlsView must ellipsize chip labels and attach tooltips'
        );

        // Stylesheet: HC unified bar border reset appears AFTER HC & Light+HC blocks
        const hcResetIdx = cssSrc.indexOf('.nomon-island-theme-high-contrast .nomon-island-unified-bar .nomon-island-workspace-row');
        const lightHcResetIdx = cssSrc.indexOf('.nomon-island-theme-light.nomon-island-theme-high-contrast .nomon-island-unified-bar .nomon-island-inset-card');
        const lightHcBlockIdx = cssSrc.indexOf('.nomon-island-theme-light.nomon-island-theme-high-contrast .nomon-island-audio-drawer');
        assert(hcResetIdx > 0 && lightHcResetIdx > hcResetIdx && lightHcBlockIdx > 0 && hcResetIdx > lightHcBlockIdx,
            'High Contrast unified bar inner border reset must appear after Light+High Contrast bar border rules');

        // Stylesheet: Light-theme active Inset button uses high-contrast #1d1d1f / #ffffff plus hover & focus
        const lightActiveRule = cssSrc.match(/\.nomon-island-theme-light\s+\.nomon-island-inset-btn-active\s*\{[^}]*\}/);
        assert(
            lightActiveRule &&
            lightActiveRule[0].includes('#1d1d1f') &&
            lightActiveRule[0].includes('#ffffff'),
            'Light-theme .nomon-island-inset-btn-active must use #1d1d1f background and #ffffff text'
        );
        assert(
            cssSrc.includes('.nomon-island-theme-light .nomon-island-inset-btn-active:hover') &&
            cssSrc.includes('.nomon-island-theme-light .nomon-island-inset-btn-active:focus'),
            'Light-theme .nomon-island-inset-btn-active must define :hover and :focus rules'
        );
    });
});

describe('13. Compact Media Accent Style Cache & Shelf Preview Reduced Motion', () => {
    test('CompactView._syncMediaAccentStyles() caches 4-field composite key to skip redundant set_style() calls', async () => {
        const compactSrc = await readTextFile('extensions/island/ui/compactView.js');

        assert(
            compactSrc.includes('this._mediaAccentStyleKey = null;'),
            'CompactView constructor must initialize _mediaAccentStyleKey to null'
        );

        const syncMatch = compactSrc.match(/_syncMediaAccentStyles\(\)\s*\{[\s\S]*?\n    \}/);
        assert(syncMatch !== null, 'CompactView must define _syncMediaAccentStyles()');
        const syncBody = syncMatch[0];

        assert(
            syncBody.includes('this._mediaAccentColor') &&
            syncBody.includes('this._isDarkTheme') &&
            syncBody.includes('paused') &&
            syncBody.includes('this._volumeMuted') &&
            syncBody.includes('if (styleKey === this._mediaAccentStyleKey)') &&
            syncBody.includes('this._mediaAccentStyleKey = styleKey;'),
            '_syncMediaAccentStyles() must check and update composite cache key before buildMediaAccentStyles()'
        );
        assert(
            syncBody.indexOf('if (styleKey === this._mediaAccentStyleKey)') <
            syncBody.indexOf('buildMediaAccentStyles('),
            'Cache hit early return must occur before buildMediaAccentStyles() and set_style() calls'
        );
    });

    test('ShelfSectionView quick preview honors getDuration / St.Settings reduced motion without skipping thumbnail loading', async () => {
        const [shelfSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/ui/shelfSectionView.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        assert(
            shelfSrc.includes('getDuration = null') &&
            shelfSrc.includes("this._getDuration = typeof getDuration === 'function' ? getDuration : null;"),
            'ShelfSectionView constructor must accept optional getDuration callback'
        );
        assert(
            shelfSrc.includes('_resolveDuration(baseMs)') &&
            shelfSrc.includes('St.Settings?.get?.()') &&
            shelfSrc.includes('enable_animations'),
            'ShelfSectionView must implement _resolveDuration(baseMs) with St.Settings fallback'
        );

        const showMatch = shelfSrc.match(/_showQuickPreviewForSlot\(slot\)\s*\{[\s\S]*?\n    \}/);
        assert(showMatch !== null, 'ShelfSectionView must define _showQuickPreviewForSlot()');
        const showBody = showMatch[0];

        assert(
            showBody.includes('const duration = this._resolveDuration(PREVIEW_FADE_MS);') &&
            showBody.includes('if (duration <= 0)') &&
            showBody.includes('popover.opacity = 255;') &&
            showBody.includes('popover.visible = true;'),
            '_showQuickPreviewForSlot() must show popover immediately without .ease() when duration <= 0'
        );
        assert(
            showBody.indexOf('if (duration <= 0)') < showBody.indexOf('this._thumbnailService.loadThumbnail('),
            'Zero-duration preview path must continue into async thumbnail loading without returning early'
        );

        const shelfFactoryMatch = extSrc.match(/createShelfView:\s*\(scope,\s*\{getService\}\)\s*=>\s*new ShelfSectionView\(scope,\s*\{[\s\S]*?\}\),/);
        assert(shelfFactoryMatch !== null, 'extension.js must construct ShelfSectionView in createShelfView');
        assert(
            shelfFactoryMatch[0].includes('getDuration: baseMs => animator.duration(baseMs)'),
            'extension.js must wire animator.duration into ShelfSectionView getDuration'
        );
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
