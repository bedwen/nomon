/**
 * tests/fullscreen.test.js
 *
 * Regression unit and integration-contract tests covering:
 * - Fullscreen visibility & edge-barrier state transitions (Overview, peek, hover-reveal setting)
 * - Fullscreen hover-peek rehide guards (hover, expanded/push mode, open shell menus, shortcuts)
 * - Compact-only menu anchor synchronization and anchored BoxPointer CSS polish
 * - WorkspaceSectionView external scrollbar policy (no visible scrollbar track)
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
import {ResourceTracker} from '../shared/lifecycle.js';
import {UnredirectInhibitor} from '../extensions/island/services/unredirectInhibitor.js';
import {FullscreenRevealCoordinator} from '../extensions/island/ui/fullscreenRevealCoordinator.js';
import {
    DEFAULT_HOLD_CORRIDOR_MARGIN_X,
    DEFAULT_HOLD_CORRIDOR_MARGIN_Y,
    DEFAULT_HOLD_CORRIDOR_MIN_HEIGHT,
    FULLSCREEN_PHASES,
    FullscreenStateMachine,
    canHoverExpand,
    computeFullscreenVisibility,
    isPointerInTopRevealZone,
    shouldDeliverPushNotification,
    shouldRehideFullscreenPeek,
} from '../extensions/island/logic/fullscreenPolicy.js';
import {
    TOP_HUGGING_COMPACT_HEIGHT,
    computeCompactPillStyle,
    computeEffectiveCompactHeight,
    computeEffectiveTopMargin,
    formatCompactSurfaceStyle,
} from '../extensions/island/logic/pillStyleLogic.js';
import {computeTopEdgeSegment} from '../extensions/island/logic/topEdgeGeometry.js';
import {WorkspaceScrollController} from '../extensions/island/logic/workspaceLogic.js';
import {WorkspaceService} from '../extensions/island/services/workspaceService.js';

describe('ui/motionLogic.js - Fullscreen Visibility & Edge Barrier Transitions', () => {
    test('stays visible and disables edge barrier outside fullscreen', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: false,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );
    });

    test('hides pill and enables edge barrier in fullscreen when hover-reveal is enabled', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: true, shouldSenseEdge: true}
        );
    });

    test('hides pill and disables edge barrier in fullscreen when hover-reveal is disabled', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: false,
            }),
            {shouldHide: true, shouldSenseEdge: false}
        );
    });

    test('reveals pill and disables edge barrier while peeking in fullscreen', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: true,
                hoverRevealEnabled: true,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );
    });

    test('reveals pill and disables edge barrier in Activities Overview during fullscreen', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: true,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );

        // Exiting Overview back to fullscreen hides pill and re-arms edge barrier
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: true, shouldSenseEdge: true}
        );
    });

    test('reveals pill and disables edge barrier for incoming fullscreen notifications (even when hover-reveal is disabled)', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: false,
                fullscreenNotificationReveal: true,
                hoverRevealEnabled: true,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );

        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: false,
                fullscreenNotificationReveal: true,
                hoverRevealEnabled: false,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );
    });

    test('stays always visible and disables edge barrier when hide-in-fullscreen is false (inFullscreen reported as false)', () => {
        // When hide-in-fullscreen is false, FullscreenService reports false so the pill stays visible
        // above fullscreen windows and TopEdgeBarrier remains disabled.
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: false,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: false,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: false,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );
    });
});

describe('ui/motionLogic.js - Slim Top-Hugging Mode Helpers', () => {
    test('computeEffectiveTopMargin() returns 0 in top-hugging mode and preserves clamped margin in floating mode', () => {
        assertEqual(computeEffectiveTopMargin(8, true), 0);
        assertEqual(computeEffectiveTopMargin(32, true), 0);
        assertEqual(computeEffectiveTopMargin(8, false), 8);
        assertEqual(computeEffectiveTopMargin(0, false), 0);
        assertEqual(computeEffectiveTopMargin(-4, false), 0);
        assertEqual(computeEffectiveTopMargin(NaN, false), 0);
    });

    test('computeEffectiveCompactHeight() and computeCompactPillStyle() provide slim 24px geometry when top-hugging is enabled', () => {
        assertEqual(TOP_HUGGING_COMPACT_HEIGHT, 24);
        assertEqual(computeEffectiveCompactHeight(32, true), 24);
        assertEqual(computeEffectiveCompactHeight(44, true), 24);
        assertEqual(computeEffectiveCompactHeight(32, false), 32);
        assertEqual(computeEffectiveCompactHeight(26, false), 26);

        assertDeepEqual(computeCompactPillStyle(32, {topHuggingMode: true}), {
            height: 24,
            borderRadius: 12,
            verticalPadding: 1,
            innerMinHeight: 23,
        });
        // Floating mode remains unchanged when topHuggingMode is false
        assertDeepEqual(computeCompactPillStyle(32, {topHuggingMode: false}), {
            height: 32,
            borderRadius: 16,
            verticalPadding: 3,
            innerMinHeight: 30,
        });
    });

    test('formatCompactSurfaceStyle() flattens top corners and removes top border in top-hugging mode', () => {
        assertEqual(
            formatCompactSurfaceStyle(12, {topHuggingMode: true}),
            'border-radius: 0 0 12px 12px; border-top-width: 0;'
        );
        assertEqual(
            formatCompactSurfaceStyle(24, {topHuggingMode: true}),
            'border-radius: 0 0 24px 24px; border-top-width: 0;'
        );
        assertEqual(
            formatCompactSurfaceStyle(16, {topHuggingMode: false}),
            'border-radius: 16px;'
        );
        assertEqual(formatCompactSurfaceStyle(null, {topHuggingMode: true}), null);
        assertEqual(formatCompactSurfaceStyle(null, {topHuggingMode: false}), null);
    });
});

describe('ui/motionLogic.js - Fullscreen Hover-Peek & Notification Rehide Guards', () => {
    test('permits rehide when compact, unhovered, outside Overview, and no shell menu is open', () => {
        assertEqual(
            shouldRehideFullscreenPeek({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeekViaHover: true,
                pillHover: false,
                mode: 'compact',
                menuOpen: false,
            }),
            true
        );

        // Also permits rehide after a fullscreen notification banner dismisses back to compact
        assertEqual(
            shouldRehideFullscreenPeek({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeekViaHover: false,
                fullscreenNotificationReveal: true,
                pillHover: false,
                mode: 'compact',
                menuOpen: false,
            }),
            true
        );
    });

    test('blocks rehide while pointer hovers pill, while expanded/push, or while shell menu is open', () => {
        const base = {
            inFullscreen: true,
            inOverview: false,
            fullscreenPeekViaHover: true,
            fullscreenNotificationReveal: false,
            pillHover: false,
            mode: 'compact',
            menuOpen: false,
        };

        assertEqual(shouldRehideFullscreenPeek({...base, pillHover: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, mode: 'expanded'}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, mode: 'push'}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, menuOpen: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, inOverview: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, fullscreenPeekViaHover: false}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, inFullscreen: false}), false);

        // Same guards apply to fullscreen notification reveals
        const notifBase = {
            inFullscreen: true,
            inOverview: false,
            fullscreenPeekViaHover: false,
            fullscreenNotificationReveal: true,
            pillHover: false,
            mode: 'compact',
            menuOpen: false,
        };
        assertEqual(shouldRehideFullscreenPeek({...notifBase, pillHover: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...notifBase, mode: 'expanded'}), false);
        assertEqual(shouldRehideFullscreenPeek({...notifBase, mode: 'push'}), false);
        assertEqual(shouldRehideFullscreenPeek({...notifBase, menuOpen: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...notifBase, inOverview: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...notifBase, inFullscreen: false}), false);
    });

    test('shouldDeliverPushNotification() respects DND and show-notification-banners', () => {
        assertEqual(
            shouldDeliverPushNotification({
                showNotificationBanners: true,
                doNotDisturb: false,
                isCritical: false,
            }),
            true
        );
        assertEqual(
            shouldDeliverPushNotification({
                showNotificationBanners: true,
                doNotDisturb: true,
                isCritical: false,
            }),
            false
        );
        assertEqual(
            shouldDeliverPushNotification({
                showNotificationBanners: true,
                doNotDisturb: true,
                isCritical: true,
            }),
            true
        );
        assertEqual(
            shouldDeliverPushNotification({
                showNotificationBanners: false,
                doNotDisturb: false,
                isCritical: true,
            }),
            false
        );
    });
});

describe('ui/motionLogic.js - Fullscreen Hover-Expand Suppression & Compact Scroll', () => {
    test('canHoverExpand() blocks hover expansion when expandOnHover is false or during fullscreen / fullscreenPeek', () => {
        const base = {
            expandOnHover: true,
            destroyed: false,
            hiddenForFullscreen: false,
            inFullscreen: false,
            fullscreenPeek: false,
            inOverview: false,
            mode: 'compact',
        };

        assertEqual(canHoverExpand(base), true);
        assertEqual(canHoverExpand({...base, expandOnHover: false}), false);
        assertEqual(canHoverExpand({...base, inFullscreen: true}), false);
        assertEqual(canHoverExpand({...base, fullscreenPeek: true}), false);
        assertEqual(canHoverExpand({...base, inFullscreen: true, fullscreenPeek: true}), false);
        assertEqual(canHoverExpand({...base, hiddenForFullscreen: true}), false);
        assertEqual(canHoverExpand({...base, inOverview: true}), false);
        assertEqual(canHoverExpand({...base, mode: 'expanded'}), false);
    });

    test('compact-pill scroll switches workspaces cleanly without triggering hover-expansion', () => {
        const SCROLL_DIRS = {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4};
        let activeIndex = 0;
        const handlers = new Map();
        const mockManager = {
            get_n_workspaces: () => 4,
            get_active_workspace_index: () => activeIndex,
            get_workspace_by_index: index => ({
                activate: () => {
                    activeIndex = index;
                    for (const cb of (handlers.get('active-workspace-changed') ?? []))
                        cb();
                },
            }),
            connect: (signal, cb) => {
                if (!handlers.has(signal))
                    handlers.set(signal, []);
                handlers.get(signal).push(cb);
                return handlers.get(signal).length;
            },
            disconnect: () => {},
        };

        const tracker = new ResourceTracker();
        const updates = [];
        const workspaceService = new WorkspaceService(tracker, state => updates.push(state), {
            workspaceManager: mockManager,
            getTimestamp: () => 0,
        });
        const scrollController = new WorkspaceScrollController({now: () => 1000});

        try {
            // Normal compact mode with default expandOnHover=false: scroll switches workspaces
            assertEqual(canHoverExpand({expandOnHover: false, mode: 'compact'}), false);
            const downEvent = {
                get_scroll_direction: () => SCROLL_DIRS.DOWN,
                is_pointer_emulated: () => false,
            };
            const stepForward = scrollController.handleScrollEvent(downEvent, SCROLL_DIRS);
            assertEqual(stepForward, 1);
            assertEqual(workspaceService.switchRelative(stepForward), true);
            assertEqual(activeIndex, 1);
            assertEqual(updates.at(-1).activeIndex, 1);

            // Fullscreen edge-reveal peek even with expandOnHover=true: hover never expands, scroll still switches
            assertEqual(canHoverExpand({
                expandOnHover: true,
                inFullscreen: true,
                fullscreenPeek: true,
                mode: 'compact',
            }), false);
            const upEvent = {
                get_scroll_direction: () => SCROLL_DIRS.UP,
                is_pointer_emulated: () => false,
            };
            const stepBackward = scrollController.handleScrollEvent(upEvent, SCROLL_DIRS);
            assertEqual(stepBackward, -1);
            assertEqual(workspaceService.switchRelative(stepBackward), true);
            assertEqual(activeIndex, 0);
            assertEqual(updates.at(-1).activeIndex, 0);
        } finally {
            tracker.dispose();
        }
    });
});

describe('ui/motionLogic.js - FullscreenStateMachine & Unified Hold Corridor', () => {
    test('transitions cleanly across normal, hidden, revealed-hover, revealed-shortcut, and revealed-notification', () => {
        const fsm = new FullscreenStateMachine({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            inOverview: false,
            hoverRevealEnabled: true,
        });

        // Initial normal state outside fullscreen with no covering window -> unredirect stays enabled
        assertEqual(fsm.phase, FULLSCREEN_PHASES.NORMAL);
        assertEqual(fsm.shouldHide, false);
        assertEqual(fsm.shouldSenseEdge, false);
        assertEqual(fsm.shouldInhibitUnredirect, false);
        assertEqual(fsm.shouldMonitorPointer, false);

        // Enter fullscreen with hide-in-fullscreen = true -> hidden (unredirect stays enabled!)
        fsm.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(fsm.shouldHide, true);
        assertEqual(fsm.shouldSenseEdge, true);
        assertEqual(fsm.shouldInhibitUnredirect, false);
        assertEqual(fsm.shouldMonitorPointer, false);

        // Top-edge hover reveal -> revealed-hover (unredirect disabled, pointer monitored, edge sensor off)
        assertEqual(fsm.revealFromEdgeHover(), true);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_HOVER);
        assertEqual(fsm.shouldHide, false);
        assertEqual(fsm.shouldSenseEdge, false);
        assertEqual(fsm.shouldInhibitUnredirect, true);
        assertEqual(fsm.shouldMonitorPointer, true);

        // Rehide blocked while pointer holds corridor, expanded, push, or menu is open
        assertEqual(fsm.rehide({mode: 'compact', menuOpen: false, pointerHolding: true}), false);
        assertEqual(fsm.rehide({mode: 'expanded', menuOpen: false, pointerHolding: false}), false);
        assertEqual(fsm.rehide({mode: 'push', menuOpen: false, pointerHolding: false}), false);
        assertEqual(fsm.rehide({mode: 'compact', menuOpen: true, pointerHolding: false}), false);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_HOVER);

        // Rehide succeeds when compact, no menu, pointer outside corridor -> hidden + unredirect restored
        assertEqual(fsm.rehide({mode: 'compact', menuOpen: false, pointerHolding: false}), true);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(fsm.shouldHide, true);
        assertEqual(fsm.shouldSenseEdge, true);
        assertEqual(fsm.shouldInhibitUnredirect, false);
        assertEqual(fsm.shouldMonitorPointer, false);

        // Shortcut toggle reveals persistently (no pointer monitor, rehide blocked)
        assertDeepEqual(fsm.toggleShortcut(), {handled: true, revealed: true});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_SHORTCUT);
        assertEqual(fsm.shouldHide, false);
        assertEqual(fsm.shouldInhibitUnredirect, true);
        assertEqual(fsm.shouldMonitorPointer, false);
        assertEqual(fsm.rehide({mode: 'compact', menuOpen: false, pointerHolding: false}), false);
        // Edge hover does not downgrade persistent shortcut reveal
        assertEqual(fsm.revealFromEdgeHover(), false);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_SHORTCUT);

        // Second shortcut press while revealed in compact mode escalates to expanded (handled: false)
        assertDeepEqual(fsm.toggleShortcut(), {handled: false, revealed: true});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_SHORTCUT);
        assertEqual(fsm.shouldHide, false);

        // Third shortcut press (after escalation) hides back to hidden
        assertDeepEqual(fsm.toggleShortcut(), {handled: true, revealed: false});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(fsm.shouldInhibitUnredirect, false);

        // Explicit mode: 'expanded' while revealed immediately hides back to hidden
        assertDeepEqual(fsm.toggleShortcut(), {handled: true, revealed: true});
        assertDeepEqual(fsm.toggleShortcut({mode: 'expanded'}), {handled: true, revealed: false});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);

        // Shortcut press during Overview in fullscreen delegates to expanded toggle (handled: false)
        fsm.setOverview(true);
        assertDeepEqual(fsm.toggleShortcut(), {handled: false, revealed: false});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(fsm.shouldHide, false);
        fsm.setOverview(false);
        assertEqual(fsm.shouldHide, true);

        // Shortcut press during hover reveal promotes to persistent shortcut reveal & escalates
        assertEqual(fsm.revealFromEdgeHover(), true);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_HOVER);
        assertDeepEqual(fsm.toggleShortcut(), {handled: false, revealed: true});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_SHORTCUT);
        assertDeepEqual(fsm.toggleShortcut(), {handled: true, revealed: false});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);

        // Push notification reveals transiently -> revealed-notification
        assertEqual(fsm.revealForNotification(), true);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_NOTIFICATION);
        assertEqual(fsm.shouldHide, false);
        assertEqual(fsm.shouldInhibitUnredirect, true);
        assertEqual(fsm.shouldMonitorPointer, true);
        // Blocked during push mode, succeeds once back in compact and pointer outside
        assertEqual(fsm.rehide({mode: 'push', menuOpen: false, pointerHolding: false}), false);
        assertEqual(fsm.rehide({mode: 'compact', menuOpen: false, pointerHolding: false}), true);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);

        // Exiting fullscreen with no covering window resets to normal and releases unredirect
        fsm.revealFromEdgeHover();
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_HOVER);
        fsm.setFullscreenState({monitorInFullscreen: false, hideInFullscreen: true});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.NORMAL);
        assertEqual(fsm.shouldHide, false);
        assertEqual(fsm.shouldInhibitUnredirect, false);
        assertEqual(fsm.shouldMonitorPointer, false);
    });

    test('handles hide-in-fullscreen = false, Overview transitions, and hover-reveal toggle cleanly', () => {
        const fsm = new FullscreenStateMachine({
            monitorInFullscreen: true,
            hideInFullscreen: false,
            inOverview: false,
            hoverRevealEnabled: true,
        });

        // Fullscreen + hide-in-fullscreen = false -> normal phase, stays visible AND inhibits unredirect!
        assertEqual(fsm.phase, FULLSCREEN_PHASES.NORMAL);
        assertEqual(fsm.shouldHide, false);
        assertEqual(fsm.shouldSenseEdge, false);
        assertEqual(fsm.shouldInhibitUnredirect, true);
        assertEqual(fsm.shouldMonitorPointer, false);
        assertDeepEqual(fsm.toggleShortcut(), {handled: false, revealed: false});

        // Overview during fullscreen + hide-in-fullscreen = false releases unredirect
        fsm.setOverview(true);
        assertEqual(fsm.shouldHide, false);
        assertEqual(fsm.shouldInhibitUnredirect, false);
        fsm.setOverview(false);
        assertEqual(fsm.shouldInhibitUnredirect, true);

        // Switching hide-in-fullscreen to true tucks away and restores unredirect
        fsm.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(fsm.shouldHide, true);
        assertEqual(fsm.shouldInhibitUnredirect, false);

        // Opening Overview during transient hover reveal clears transient reveal; island stays visible in Overview
        // without inhibiting unredirect, then closing Overview rehides and keeps direct scanout enabled
        fsm.revealFromEdgeHover();
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_HOVER);
        fsm.setOverview(true);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(fsm.shouldHide, false);
        assertEqual(fsm.shouldInhibitUnredirect, false);
        fsm.setOverview(false);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(fsm.shouldHide, true);
        assertEqual(fsm.shouldInhibitUnredirect, false);

        // Disabling fullscreen-hover-reveal while in revealed-hover tucks away immediately
        fsm.revealFromEdgeHover();
        assertEqual(fsm.phase, FULLSCREEN_PHASES.REVEALED_HOVER);
        fsm.setHoverRevealEnabled(false);
        assertEqual(fsm.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(fsm.shouldSenseEdge, false);
        assertEqual(fsm.revealFromEdgeHover(), false);
    });

    test('isPointerInTopRevealZone() unifies top-edge segment corridor + pill + top-margin bridge across multi-monitor and HiDPI', () => {
        const monitor1080 = {x: 0, y: 0, width: 1920, height: 1080};
        const seg1080 = computeTopEdgeSegment({
            primaryMonitor: monitor1080,
            compactWidth: 160,
            scaleFactor: 1,
        });
        const pill1080 = {x: 880, y: 8, width: 160, height: 32};
        const corridorOpts = {
            segment: seg1080,
            marginX: DEFAULT_HOLD_CORRIDOR_MARGIN_X,
            marginY: DEFAULT_HOLD_CORRIDOR_MARGIN_Y,
            corridorHeight: DEFAULT_HOLD_CORRIDOR_MIN_HEIGHT,
        };

        // Triggering off-pill at x = 400, y = 0 and sliding horizontally to pill stays inside hold corridor
        assertEqual(isPointerInTopRevealZone(400, 0, pill1080, 0, corridorOpts), true);
        assertEqual(isPointerInTopRevealZone(600, 12, pill1080, 0, corridorOpts), true);
        assertEqual(isPointerInTopRevealZone(872, 20, pill1080, 0, corridorOpts), true);
        // Inside pill and slight forgiveness margin below/beside pill
        assertEqual(isPointerInTopRevealZone(960, 44, pill1080, 0, corridorOpts), true);
        assertEqual(isPointerInTopRevealZone(1048, 24, pill1080, 0, corridorOpts), true);
        // Outside corridor below pill or far outside trigger segment
        assertEqual(isPointerInTopRevealZone(400, 30, pill1080, 0, corridorOpts), false);
        assertEqual(isPointerInTopRevealZone(960, 52, pill1080, 0, corridorOpts), false);
        assertEqual(isPointerInTopRevealZone(100, 0, pill1080, 0, corridorOpts), false);

        // Non-zero monitor.x / monitor.y with HiDPI 2x scaling
        const monitor4kOffset = {x: 1920, y: 1080, width: 3840, height: 2160};
        const seg4k = computeTopEdgeSegment({
            primaryMonitor: monitor4kOffset,
            compactWidth: 320,
            scaleFactor: 2,
        });
        const pill4k = {x: 1920 + 1760, y: 1080 + 16, width: 320, height: 64};
        const hidpiOpts = {
            segment: seg4k,
            marginX: DEFAULT_HOLD_CORRIDOR_MARGIN_X * 2,
            marginY: DEFAULT_HOLD_CORRIDOR_MARGIN_Y * 2,
            corridorHeight: DEFAULT_HOLD_CORRIDOR_MIN_HEIGHT * 2,
        };

        // Sliding along top-edge segment on offset HiDPI monitor holds reveal
        assertEqual(isPointerInTopRevealZone(seg4k.x1 + 100, 1080, pill4k, 1080, hidpiOpts), true);
        assertEqual(isPointerInTopRevealZone(seg4k.x1 + 100, 1080 + 48, pill4k, 1080, hidpiOpts), true);
        assertEqual(isPointerInTopRevealZone(seg4k.x1 + 100, 1080 + 50, pill4k, 1080, hidpiOpts), false);
        // Pill + top-margin bridge + 2x forgiveness margin (y <= 1080 + 16 + 64 + 16 = 1176)
        assertEqual(isPointerInTopRevealZone(pill4k.x + 160, 1080 + 8, pill4k, 1080, hidpiOpts), true);
        assertEqual(isPointerInTopRevealZone(pill4k.x + 160, 1176, pill4k, 1080, hidpiOpts), true);
        assertEqual(isPointerInTopRevealZone(pill4k.x + 160, 1177, pill4k, 1080, hidpiOpts), false);
        // Above monitor.y is outside
        assertEqual(isPointerInTopRevealZone(pill4k.x + 160, 1079, pill4k, 1080, hidpiOpts), false);
    });
});

describe('services/unredirectInhibitor.js - Balanced Unredirect Lifecycle', () => {
    test('balances disable_unredirect() and enable_unredirect() across hide, reveal, exit, and tracker dispose', () => {
        let disableCount = 0;
        let enableCount = 0;
        const mockCompositor = {
            disable_unredirect: () => {
                disableCount += 1;
            },
            enable_unredirect: () => {
                enableCount += 1;
            },
        };

        const tracker = new ResourceTracker();
        const inhibitor = new UnredirectInhibitor(tracker, {
            getCompositor: () => mockCompositor,
            isDisposed: () => false,
        });

        // Initially uninhibited (e.g. normal desktop or hidden in fullscreen)
        assertEqual(inhibitor.inhibited, false);
        inhibitor.setInhibited(false);
        assertEqual(disableCount, 0);
        assertEqual(enableCount, 0);

        // Visibly overlaying fullscreen -> calls disable_unredirect once (idempotent on repeat calls)
        inhibitor.setInhibited(true);
        inhibitor.setInhibited(true);
        assertEqual(inhibitor.inhibited, true);
        assertEqual(disableCount, 1);
        assertEqual(enableCount, 0);

        // Rehide or fullscreen exit -> calls enable_unredirect once (idempotent on repeat calls)
        inhibitor.setInhibited(false);
        inhibitor.setInhibited(false);
        assertEqual(inhibitor.inhibited, false);
        assertEqual(disableCount, 1);
        assertEqual(enableCount, 1);

        // Re-inhibit, then dispose tracker (simulating extension disable() / shell destroy()) -> auto-restores!
        inhibitor.setInhibited(true);
        assertEqual(disableCount, 2);
        assertEqual(enableCount, 1);

        tracker.dispose();
        assertEqual(inhibitor.inhibited, false);
        assertEqual(inhibitor.disposed, true);
        assertEqual(disableCount, 2);
        assertEqual(enableCount, 2);

        // Post-dispose calls are no-ops
        inhibitor.setInhibited(true);
        assertEqual(disableCount, 2);
        assertEqual(enableCount, 2);
    });

    test('handles disposed or unavailable compositor safely without throwing', () => {
        let disposed = false;
        let disableCount = 0;
        let enableCount = 0;
        const mockCompositor = {
            disable_unredirect: () => {
                disableCount += 1;
            },
            enable_unredirect: () => {
                enableCount += 1;
            },
        };

        const tracker = new ResourceTracker();
        const inhibitor = new UnredirectInhibitor(tracker, {
            getCompositor: () => mockCompositor,
            isDisposed: () => disposed,
        });

        inhibitor.setInhibited(true);
        assertEqual(disableCount, 1);
        assertEqual(inhibitor.inhibited, true);

        // Compositor disposed during GNOME Shell shutdown -> dispose() resets cleanly without calling enable_unredirect
        disposed = true;
        tracker.dispose();
        assertEqual(inhibitor.inhibited, false);
        assertEqual(enableCount, 0);
    });

    test('balances FullscreenStateMachine enable, fullscreen hide, reveal, exit, and ResourceTracker.dispose()', () => {
        let disableCount = 0;
        let enableCount = 0;
        const mockCompositor = {
            disable_unredirect: () => {
                disableCount += 1;
            },
            enable_unredirect: () => {
                enableCount += 1;
            },
        };

        const tracker = new ResourceTracker();
        const inhibitor = new UnredirectInhibitor(tracker, {
            getCompositor: () => mockCompositor,
            isDisposed: () => false,
        });
        const fsm = new FullscreenStateMachine({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            inOverview: false,
            hoverRevealEnabled: true,
            monitorHasCoveringWindow: true,
            topPanelHidden: true,
        });
        const sync = () => inhibitor.setInhibited(fsm.shouldInhibitUnredirect);

        // Initial enable with top panel hidden and covering/maximized window -> disable_unredirect()
        sync();
        assertEqual(inhibitor.inhibited, true);
        assertEqual(disableCount, 1);
        assertEqual(enableCount, 0);

        // Enter fullscreen with hide-in-fullscreen = true -> enable_unredirect()
        fsm.setFullscreenState({
            monitorInFullscreen: true,
            hideInFullscreen: true,
            monitorHasCoveringWindow: true,
            topPanelHidden: true,
        });
        sync();
        assertEqual(inhibitor.inhibited, false);
        assertEqual(disableCount, 1);
        assertEqual(enableCount, 1);

        // Transient hover reveal -> disable_unredirect()
        fsm.revealFromEdgeHover();
        sync();
        assertEqual(inhibitor.inhibited, true);
        assertEqual(disableCount, 2);
        assertEqual(enableCount, 1);

        // Rehide -> enable_unredirect()
        fsm.rehide({mode: 'compact', menuOpen: false, pointerHolding: false});
        sync();
        assertEqual(inhibitor.inhibited, false);
        assertEqual(disableCount, 2);
        assertEqual(enableCount, 2);

        // Exit fullscreen -> back to covering/maximized window with top panel hidden -> disable_unredirect()
        fsm.setFullscreenState({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            monitorHasCoveringWindow: true,
            topPanelHidden: true,
        });
        sync();
        assertEqual(inhibitor.inhibited, true);
        assertEqual(disableCount, 3);
        assertEqual(enableCount, 2);

        // Extension disable() via ResourceTracker.dispose() -> balanced enable_unredirect()
        tracker.dispose();
        assertEqual(inhibitor.inhibited, false);
        assertEqual(disableCount, 3);
        assertEqual(enableCount, 3);
    });

    test('scopes shouldInhibitUnredirect to covering windows with hidden top panel or visible fullscreen', () => {
        const fsm = new FullscreenStateMachine({
            monitorInFullscreen: false,
            hideInFullscreen: true,
            inOverview: false,
            monitorHasCoveringWindow: false,
            topPanelHidden: true,
        });

        // Empty desktop with hidden top panel does not inhibit unredirect
        assertEqual(fsm.shouldInhibitUnredirect, false);

        // Maximized/covering window with top panel visible does not inhibit unredirect
        fsm.setFullscreenState({monitorHasCoveringWindow: true, topPanelHidden: false});
        assertEqual(fsm.shouldInhibitUnredirect, false);

        // Maximized/covering window with top panel hidden inhibits unredirect
        fsm.setFullscreenState({monitorHasCoveringWindow: true, topPanelHidden: true});
        assertEqual(fsm.shouldInhibitUnredirect, true);

        // Entering Overview releases unredirect even with covering window
        fsm.setOverview(true);
        assertEqual(fsm.shouldInhibitUnredirect, false);
        fsm.setOverview(false);
        assertEqual(fsm.shouldInhibitUnredirect, true);

        // Unmaximizing releases unredirect
        fsm.setFullscreenState({monitorHasCoveringWindow: false, topPanelHidden: true});
        assertEqual(fsm.shouldInhibitUnredirect, false);
    });
});

describe('Island Fullscreen, Menu Anchoring & Workspace Scrollbar Contracts', () => {
    test('fullscreenService.js separates monitor fullscreen state from preference and deduplicates sync', async () => {
        const src = await readTextFile('extensions/island/services/fullscreenService.js');

        assert(src.includes('active-workspace-changed'), 'FullscreenService should re-sync on workspace switches');
        assert(
            src.includes("scope.connect(win, 'workspace-changed', () => this._scheduleSync())"),
            'FullscreenService._trackWindow should re-sync when a tracked window moves to another workspace'
        );
        assert(src.includes('primaryIndex >= monitorCount'), 'FullscreenService should guard primaryIndex against monitors.length');
        assert(src.includes('isPrimaryMonitorFullscreen()'), 'FullscreenService should separate isPrimaryMonitorFullscreen() from hide-in-fullscreen');
        assert(src.includes('hasPrimaryMonitorCoveringWindow()'), 'FullscreenService should detect maximized/covering windows on primary monitor');
        assert(src.includes('monitorHasCoveringWindow') && src.includes('topPanelHidden'),
            'FullscreenService should emit monitorHasCoveringWindow and topPanelHidden in state');
        assert(src.includes('getState()'), 'FullscreenService should expose getState() returning {monitorInFullscreen, hideInFullscreen}');
        assert(src.includes('this._lastState'), 'FullscreenService should deduplicate unchanged fullscreen state notifications');
    });

    test('islandShell.js uses addTopChrome, FullscreenStateMachine, injected UnredirectInhibitor, and scoped pointer monitor', async () => {
        const [src, geomSrc, revealSrc, fsCoordSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
            readTextFile('extensions/island/ui/fullscreenRevealCoordinator.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        assert(src.includes('Main.layoutManager.addTopChrome(this._pill'), 'IslandShell must register this._pill via addTopChrome for top-window-group z-order');
        assert(src.includes('set_child_above_sibling(this._pill, null)'), 'IslandShell must raise pill above siblings in addChrome fallback');
        assert(geomSrc.includes("this.computeTargetGeometry('compact', {"), 'IslandGeometryCalculator.syncMenuAnchor must always anchor to compact pill geometry');
        assert(fsCoordSrc.includes('new FullscreenStateMachine(') && revealSrc.includes('new FullscreenRevealCoordinator('),
            'FullscreenRevealCoordinator must own a single-source-of-truth FullscreenStateMachine');
        assert(src.includes('unredirectInhibitor = null') && revealSrc.includes('unredirectInhibitor = null') && fsCoordSrc.includes('unredirectInhibitor = null'),
            'IslandShell, IslandRevealController, and FullscreenRevealCoordinator must accept UnredirectInhibitor via constructor DI');
        assert(src.includes('initialInOverview: Boolean(Main.overview?.visible)'),
            'IslandShell must pass initialInOverview from Main.overview.visible to prevent startup desync');
        assert(revealSrc.includes('initialInOverview = false') && fsCoordSrc.includes('initialInOverview = false'),
            'IslandRevealController and FullscreenRevealCoordinator must accept initialInOverview via constructor options');
        assert(!src.includes("from '../services/") && !revealSrc.includes("from '../services/") && !fsCoordSrc.includes("from '../services/"),
            'UI layer must not import from ../services/ directly');
        assert(fsCoordSrc.includes('this._unredirectInhibitor?.setInhibited?.(shouldInhibitUnredirect)'),
            'FullscreenRevealCoordinator must sync unredirect inhibition in applyVisibility');
        assert(extSrc.includes('new UnredirectInhibitor('), 'extension.js must instantiate UnredirectInhibitor in the composition root');
        assert(extSrc.includes('unredirectInhibitor,'), 'extension.js must inject unredirectInhibitor into IslandShell');
        assert(fsCoordSrc.includes('this._revealMonitorScope = this._scope.createScope()'),
            'FullscreenRevealCoordinator must scope stage captured-event pointer monitor to transient fullscreen reveal');
        assert(fsCoordSrc.includes("this._revealMonitorScope.connect(stage, 'captured-event'"),
            'FullscreenRevealCoordinator must monitor stage motion events during transient fullscreen reveal');
        assert(fsCoordSrc.includes('isPointerHoldingReveal({pointerX = null, pointerY = null, ignorePillHover = false} = {})'),
            'FullscreenRevealCoordinator.isPointerHoldingReveal must accept options including ignorePillHover');
        assert(fsCoordSrc.includes('!ignorePillHover && pointerX === null && pointerY === null && pill.hover'),
            'FullscreenRevealCoordinator.isPointerHoldingReveal must only short-circuit on pill.hover when ignorePillHover is false and coords are omitted');
        assert(fsCoordSrc.includes('ignorePillHover: true'),
            'FullscreenRevealCoordinator leave handler must ignore stale G_SIGNAL_RUN_LAST pill.hover');
        assert(fsCoordSrc.includes('this.isPointerHoldingReveal({pointerX: px, pointerY: py})'),
            'FullscreenRevealCoordinator stage motion monitor must pass explicit pointer coordinates as an options object');
        assert(fsCoordSrc.includes('pointerHolding && !pill.hover &&'),
            'FullscreenRevealCoordinator.scheduleFullscreenRehide must reschedule for Wayland corridor hold when not hovering pill');
        assert(!fsCoordSrc.includes('pointerHolding && !this._revealMonitorScope'),
            'FullscreenRevealCoordinator.scheduleFullscreenRehide must not gate corridor reschedule on !this._revealMonitorScope');
        assert(src.includes('setMenuOpen(open)') && revealSrc.includes('setMenuOpen(open)'),
            'IslandShell and IslandRevealController must track open shell menus to avoid premature fullscreen rehide');
        assert(src.includes('this._snapViewsToCompact()'), 'IslandShell must snap views to compact when hiding for fullscreen');
        assert(src.includes('animate: decision.animate && !this._reveal.hiddenForFullscreen'),
            'IslandShell.relayout must snap silently while hidden for fullscreen');
    });

    test('animator.js hardens slideFullscreen against oversized height and unmapped hide', async () => {
        const src = await readTextFile('extensions/island/ui/animator.js');

        assert(src.includes('Math.max(MIN_DIMENSION, preferredHeight, currentHeight)'),
            'slideFullscreen must clear both targetHeight and current pill height');
        assert(src.includes('(hidden && !pill.visible)'),
            'slideFullscreen must snap immediately when hiding an already-unmapped pill');
    });

    test('shellMenuService.js styles re-anchored BoxPointer cleanly and always observes menu close signals', async () => {
        const src = await readTextFile('extensions/island/services/shellMenuService.js');

        assert(src.includes("const ANCHORED_MENU_CLASS = 'nomon-island-anchored-menu'"),
            'ShellMenuService should define a scoped anchored menu class');
        assert(src.includes('add_style_class_name?.(ANCHORED_MENU_CLASS)'),
            'ShellMenuService should add anchored menu class on re-anchored BoxPointer');
        assert(src.includes('remove_style_class_name?.(ANCHORED_MENU_CLASS)'),
            'ShellMenuService should remove anchored menu class when restoring anchor');
        assert(src.includes('onMenuOpenChanged'), 'ShellMenuService should expose onMenuOpenChanged callback');
        assert(src.includes('this._observeMenuClose(menu);'),
            'ShellMenuService must always attach menu close listeners even when top panel is visible');
        assert(src.includes('this._menuCloseScopes = new Map();'),
            'ShellMenuService should track scoped close listeners per opened menu');
        assert(src.includes('this._unobserveAllMenuCloses();'),
            'ShellMenuService must dispose all menu close scopes on cleanup');
    });

    test('notificationService.js orders notifications newest-first by monotonic arrival sequence', async () => {
        const src = await readTextFile('extensions/island/services/notificationService.js');

        assert(src.includes('this._arrivalSeq = 0;'),
            'NotificationService should track a monotonic arrival sequence counter');
        assert(src.includes('const arrivalSeq = ++this._arrivalSeq;'),
            'NotificationService should assign monotonic arrivalSeq per notification');
        assert(src.includes('entries.sort((a, b) => b.arrivalSeq - a.arrivalSeq)'),
            'NotificationService should sort notifications newest-first by arrivalSeq');
        assert(!src.includes('all.reverse()'),
            'NotificationService must not rely on reversing source registration order');
    });

    test('workspaceSectionView.js and stylesheet.css hide the horizontal scrollbar track cleanly', async () => {
        const [wsSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/workspaceSectionView.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(wsSrc.includes('hscrollbar_policy: St.PolicyType.EXTERNAL'),
            'WorkspaceSectionView should use St.PolicyType.EXTERNAL to hide the scrollbar track');
        assert(wsSrc.includes('enable_mouse_scrolling: true'),
            'WorkspaceSectionView should keep mouse/touchpad horizontal scrolling enabled');
        assert(cssSrc.includes('.nomon-island-workspace-scroll StScrollBar'),
            'stylesheet.css should include a zero-size StScrollBar safeguard for workspace scroll');
        assert(cssSrc.includes('.nomon-island-anchored-menu'),
            'stylesheet.css should define .nomon-island-anchored-menu positioning rules');
    });

    test('expand-on-hover defaults to false, stays opt-in in prefs, and never expands during fullscreen edge-reveal', async () => {
        const [schemaSrc, prefsSrc, interactSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('extensions/island/prefs.js'),
            readTextFile('extensions/island/ui/islandInteractionController.js'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        assert(
            /<key name="expand-on-hover" type="b">\s*<default>false<\/default>/.test(schemaSrc),
            'expand-on-hover must default to false in gschema.xml'
        );
        assert(prefsSrc.includes("'expand-on-hover'"),
            'prefs.js must keep the expand-on-hover opt-in toggle');
        assert(interactSrc.includes('inFullscreen: this._reveal.fullscreenState.effectiveFullscreenHiding'),
            'IslandInteractionController must pass fullscreen hiding state to canHoverExpand()');
        assert(interactSrc.includes('fullscreenPeek: this._reveal.fullscreenState.isRevealed'),
            'IslandInteractionController must pass fullscreen reveal state to canHoverExpand()');
        assert(visualSrc.includes('06-click-expanded'),
            'Visual test scenario should capture 06-click-expanded via click interaction');
        assert(!visualSrc.includes('06-hover-expanded'),
            'Visual test scenario should not rely on hover-to-expand');
    });

    test('incoming notifications render below the compact pill and reveal/rehide cleanly in fullscreen', async () => {
        const [notifSrc, extSrc, shellSrc, geomSrc, revealSrc, fsCoordSrc, animatorSrc, bannerSrc] = await Promise.all([
            readTextFile('extensions/island/services/notificationService.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
            readTextFile('extensions/island/ui/fullscreenRevealCoordinator.js'),
            readTextFile('extensions/island/ui/animator.js'),
            readTextFile('extensions/island/ui/notificationBannerView.js'),
        ]);

        assert(notifSrc.includes('shouldDeliverPushNotification('),
            'NotificationService must check DND and show-notification-banners via shouldDeliverPushNotification');
        assert(!notifSrc.includes('_fullscreenQueue'),
            'NotificationService must not defer incoming notifications into a fullscreen queue');
        assert(!extSrc.includes('notificationService.setFullscreen'),
            'extension.js must not suppress live notification delivery during fullscreen');

        assert(shellSrc.includes('this._compactStack'),
            'IslandShell must stack compactView and pushBannerView vertically so notifications appear below the pill');
        assert(geomSrc.includes('height = compactDims.height + bannerHeight'),
            'IslandGeometryCalculator push geometry must sum compact header height and notification banner height');
        assert(fsCoordSrc.includes('this._fullscreenState.revealForNotification()') && revealSrc.includes('this._fullscreen.revealForNotification()'),
            'IslandRevealController.showPushNotification must reveal the pill when a notification arrives in fullscreen');
        assert(fsCoordSrc.includes('this._fullscreenState.canRehide('),
            'FullscreenRevealCoordinator must guard fullscreen rehide via FullscreenStateMachine.canRehide()');
        assert(shellSrc.includes('this._animator.animateBannerVisibility('),
            'IslandShell must animate push banner visibility while keeping compactView visible');
        assert(animatorSrc.includes('animateBannerVisibility('),
            'IslandAnimator must expose animateBannerVisibility for below-pill push transitions');
        assert(bannerSrc.includes('y_expand: false'),
            'NotificationBannerView.actor must use y_expand: false to sit cleanly below the compact pill');
    });

    test('always-visible fullscreen clarity, slim top-hugging mode, and zero-struts contracts are wired end-to-end', async () => {
        const [schemaSrc, prefsSrc, extSrc, shellSrc, geomSrc, barrierSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('extensions/island/prefs.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/services/topEdgeBarrier.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // Schema defaults & keys
        assert(
            /<key name="hide-in-fullscreen" type="b">\s*<default>true<\/default>/.test(schemaSrc),
            'hide-in-fullscreen must default to true in gschema.xml'
        );
        assert(
            /<key name="top-hugging-mode" type="b">\s*<default>false<\/default>/.test(schemaSrc),
            'top-hugging-mode must default to false in gschema.xml'
        );

        // Prefs clarity & top-margin dimming
        assert(prefsSrc.includes("'top-hugging-mode'"),
            'prefs.js must expose top-hugging-mode switch row');
        assert(prefsSrc.includes('Gio.SettingsBindFlags.INVERT_BOOLEAN'),
            'prefs.js must dim top-margin spin row when top-hugging-mode is enabled');
        assert(prefsSrc.includes('always visible above fullscreen windows without reserving workspace space'),
            'prefs.js must clarify always-visible fullscreen behavior without reserving workspace space');

        // Extension watcher & IslandGeometryCalculator wiring
        assert(extSrc.includes("'top-hugging-mode'"),
            'extension.js must watch top-hugging-mode for live relayout');
        assert(geomSrc.includes('computeEffectiveTopMargin('),
            'IslandGeometryCalculator must compute effective top margin via computeEffectiveTopMargin');
        assert(geomSrc.includes('computeEffectiveCompactHeight('),
            'IslandGeometryCalculator must compute effective compact height via computeEffectiveCompactHeight');
        assert(geomSrc.includes('formatCompactSurfaceStyle('),
            'IslandGeometryCalculator must format compact surface styles via formatCompactSurfaceStyle');
        assert(geomSrc.includes('nomon-island-pill-top-hugging'),
            'IslandGeometryCalculator must toggle .nomon-island-pill-top-hugging on surface');

        // Zero workspace struts preserved everywhere
        assert(!shellSrc.includes('affectsStruts: true') && !geomSrc.includes('affectsStruts: true'),
            'IslandShell and IslandGeometryCalculator must never reserve workspace struts');
        assert(!barrierSrc.includes('affectsStruts: true'),
            'TopEdgeBarrier must never reserve workspace struts');
        assert(geomSrc.includes('affectsStruts: false') && shellSrc.includes('CHROME_OPTIONS'),
            'IslandGeometryCalculator and IslandShell must explicitly enforce affectsStruts: false via CHROME_OPTIONS');

        // Stylesheet top-hugging rules
        assert(cssSrc.includes('.nomon-island-pill-top-hugging'),
            'stylesheet.css must define .nomon-island-pill-top-hugging');
        assert(cssSrc.includes('.nomon-island-pill-top-hugging.nomon-island-pill-expanded'),
            'stylesheet.css must define expanded top-hugging corner styling');
        assert(cssSrc.includes('border-top-width: 0;'),
            'stylesheet.css must remove top border in top-hugging mode');
    });

    test('FullscreenRevealCoordinator Wayland corridor watchdog rehides pill and releases unredirect when pointer leaves without stage motion events', async () => {
        const tracker = new ResourceTracker();
        let stageNextId = 1;
        const stageHandlers = new Map();
        const stage = {
            connect(signal, cb) {
                const id = stageNextId++;
                stageHandlers.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                stageHandlers.delete(id);
            },
            emit(signal, ...args) {
                for (const entry of [...stageHandlers.values()]) {
                    if (entry.signal === signal)
                        entry.cb(this, ...args);
                }
            },
        };

        let pointer = [960, 12];
        const pill = {
            hover: false,
            visible: true,
            get_transformed_position: () => [885, 10],
            get_transformed_size: () => [150, 32],
        };
        const compositor = {
            disableCalls: 0,
            enableCalls: 0,
            disable_unredirect() { this.disableCalls += 1; },
            enable_unredirect() { this.enableCalls += 1; },
        };
        const unredirectInhibitor = new UnredirectInhibitor(tracker, {
            getCompositor: () => compositor,
            isDisposed: () => false,
        });

        const visibilityEvents = [];
        const coordinator = new FullscreenRevealCoordinator(tracker, {
            get_boolean: () => true,
        }, {
            geometry: {
                getPillBounds: () => ({x: 885, y: 10, width: 150, height: 32}),
                getScaleFactor: () => 1,
                getMonitorTopEdgeY: () => 0,
                isPointerInTopMarginZone: ({pointerY}) => pointerY <= 50,
            },
            unredirectInhibitor,
            scopedUnredirect: true,
            corridorWatchIntervalMs: 20,
            rehideDelayMs: 25,
            hasLivePill: () => true,
            getPill: () => pill,
            getStage: () => stage,
            getPointer: () => pointer,
            getEdgeSegment: () => ({x: 885, y: 0, width: 150, height: 6}),
            isUiGroupDisposed: () => false,
            isObjectDisposed: () => false,
            motionEventType: 7,
            eventPropagate: false,
            onFullscreenVisibilityChanged: info => {
                visibilityEvents.push(info.shouldHide);
                if (info.shouldHide)
                    info.onHideComplete?.();
                return info.shouldHide;
            },
            onSyncEdgeSensor: () => {},
        });

        // Enter fullscreen -> hides Island, unredirect stays enabled
        coordinator.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(coordinator.hiddenForFullscreen, true);
        assertEqual(compositor.disableCalls, 0);

        // Reveal via edge hover -> disables unredirect while visible
        coordinator.revealFromEdgeHover();
        assertEqual(coordinator.hiddenForFullscreen, false);
        assertEqual(compositor.disableCalls, 1);
        assertEqual(compositor.enableCalls, 0);

        // Pointer moves inside corridor (not hovering pill) -> cancels hide timer and starts watchdog
        stage.emit('captured-event', {type: () => 7, get_coords: () => [960, 12]});
        assertEqual(coordinator.hiddenForFullscreen, false);

        // Now move pointer deep into fullscreen client WITHOUT emitting any stage MOTION event
        pointer = [960, 500];
        await sleep(90);

        assertEqual(coordinator.hiddenForFullscreen, true,
            'Wayland corridor watchdog should detect pointer exit and rehide the Island');
        assertEqual(compositor.enableCalls, 1,
            'Rehiding via watchdog should release UnredirectInhibitor');
        assert(visibilityEvents.includes(true),
            'Coordinator should notify visibility hide transition');

        tracker.dispose();
    });

    test('FullscreenService and extension.js wire Overview hidden sync, cached hide-in-fullscreen, single-pass scan, and throttled window moves', async () => {
        const [fsSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/services/fullscreenService.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        assert(fsSrc.includes("Main.overview, 'hidden'"),
            'FullscreenService must connect Main.overview hidden signal to resync after Overview exit');
        assert(extSrc.includes("Main.overview, 'hidden'") && extSrc.includes('panelController.sync(false)'),
            'extension.js must connect Main.overview hidden signal and resync panel/shell/fullscreen');
        assert(fsSrc.includes('this._hideInFullscreen =') && fsSrc.includes('changed::hide-in-fullscreen'),
            'FullscreenService must cache hide-in-fullscreen and update it reactively');
        assert(fsSrc.includes('_scanPrimaryMonitorWindows('),
            'FullscreenService must combine covering and top-edge checks into a single-pass window scan');
        assert(fsSrc.includes('_scheduleThrottledSync(') && fsSrc.includes('WINDOW_MOVE_THROTTLE_MS'),
            'FullscreenService must throttle position-changed and size-changed scans');
    });
});

// Allow running this file standalone via `gjs -m tests/fullscreen.test.js`
if (System.programInvocationName?.endsWith('fullscreen.test.js')) {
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
