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
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {computeShrinkTransitionStart} from '../extensions/island/logic/motionMath.js';
import {
    computeCompactWidth,
    computeSurfaceBorderRadius,
} from '../extensions/island/logic/pillStyleLogic.js';
import {
    computeTopEdgeSegment,
    isPointerInTopEdgeSegment,
} from '../extensions/island/logic/topEdgeGeometry.js';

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
