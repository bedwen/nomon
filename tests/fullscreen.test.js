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
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    canHoverExpand,
    computeFullscreenVisibility,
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

describe('Island Fullscreen, Menu Anchoring & Workspace Scrollbar Contracts', () => {
    test('fullscreenService.js tracks workspace switches and guards primary monitor bounds', async () => {
        const src = await readTextFile('extensions/island/services/fullscreenService.js');

        assert(src.includes('active-workspace-changed'), 'FullscreenService should re-sync on workspace switches');
        assert(src.includes('primaryIndex >= monitorCount'), 'FullscreenService should guard primaryIndex against monitors.length');
    });

    test('islandShell.js anchors menus to compact bounds and coordinates fullscreen transitions cleanly', async () => {
        const src = await readTextFile('extensions/island/ui/islandShell.js');

        assert(src.includes("this._computeTargetGeometry('compact')"), 'IslandShell._syncMenuAnchor must always anchor to compact pill geometry');
        assert(src.includes('computeFullscreenVisibility('), 'IslandShell must delegate fullscreen visibility to computeFullscreenVisibility');
        assert(src.includes('shouldRehideFullscreenPeek('), 'IslandShell must guard fullscreen hover-peek rehide via shouldRehideFullscreenPeek');
        assert(src.includes('setMenuOpen(open)'), 'IslandShell must track open shell menus to avoid premature fullscreen rehide');
        assert(src.includes('this._snapViewsToCompact()'), 'IslandShell must snap views to compact when hiding for fullscreen');
        assert(src.includes('animate: decision.animate && !this._hiddenForFullscreen'), 'IslandShell.relayout must snap silently while hidden for fullscreen');
    });

    test('animator.js hardens slideFullscreen against oversized height and unmapped hide', async () => {
        const src = await readTextFile('extensions/island/ui/animator.js');

        assert(src.includes('Math.max(MIN_DIMENSION, preferredHeight, currentHeight)'),
            'slideFullscreen must clear both targetHeight and current pill height');
        assert(src.includes('(hidden && !pill.visible)'),
            'slideFullscreen must snap immediately when hiding an already-unmapped pill');
    });

    test('shellMenuService.js styles re-anchored BoxPointer cleanly and notifies menu open state', async () => {
        const src = await readTextFile('extensions/island/services/shellMenuService.js');

        assert(src.includes("const ANCHORED_MENU_CLASS = 'nomon-island-anchored-menu'"),
            'ShellMenuService should define a scoped anchored menu class');
        assert(src.includes('add_style_class_name?.(ANCHORED_MENU_CLASS)'),
            'ShellMenuService should add anchored menu class on re-anchored BoxPointer');
        assert(src.includes('remove_style_class_name?.(ANCHORED_MENU_CLASS)'),
            'ShellMenuService should remove anchored menu class when restoring anchor');
        assert(src.includes('onMenuOpenChanged'), 'ShellMenuService should expose onMenuOpenChanged callback');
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
        const [schemaSrc, prefsSrc, shellSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('extensions/island/prefs.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        assert(
            /<key name="expand-on-hover" type="b">\s*<default>false<\/default>/.test(schemaSrc),
            'expand-on-hover must default to false in gschema.xml'
        );
        assert(prefsSrc.includes("'expand-on-hover'"),
            'prefs.js must keep the expand-on-hover opt-in toggle');
        assert(shellSrc.includes('inFullscreen: this._inFullscreen'),
            'IslandShell must pass inFullscreen to canHoverExpand()');
        assert(shellSrc.includes('fullscreenPeek: this._fullscreenPeek'),
            'IslandShell must pass fullscreenPeek to canHoverExpand()');
        assert(visualSrc.includes('06-click-expanded'),
            'Visual test scenario should capture 06-click-expanded via click interaction');
        assert(!visualSrc.includes('06-hover-expanded'),
            'Visual test scenario should not rely on hover-to-expand');
    });

    test('incoming notifications render below the compact pill and reveal/rehide cleanly in fullscreen', async () => {
        const [notifSrc, extSrc, shellSrc, animatorSrc, bannerSrc] = await Promise.all([
            readTextFile('extensions/island/services/notificationService.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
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
        assert(shellSrc.includes('height = compactDims.height + bannerHeight'),
            'IslandShell push geometry must sum compact header height and notification banner height');
        assert(shellSrc.includes('this._fullscreenNotificationReveal = true'),
            'IslandShell.showPushNotification must reveal the pill when a notification arrives in fullscreen');
        assert(shellSrc.includes('fullscreenNotificationReveal: this._fullscreenNotificationReveal'),
            'IslandShell must pass fullscreenNotificationReveal to computeFullscreenVisibility and shouldRehideFullscreenPeek');
        assert(shellSrc.includes('this._animator.animateBannerVisibility('),
            'IslandShell must animate push banner visibility while keeping compactView visible');
        assert(animatorSrc.includes('animateBannerVisibility('),
            'IslandAnimator must expose animateBannerVisibility for below-pill push transitions');
        assert(bannerSrc.includes('y_expand: false'),
            'NotificationBannerView.actor must use y_expand: false to sit cleanly below the compact pill');
    });

    test('always-visible fullscreen clarity, slim top-hugging mode, and zero-struts contracts are wired end-to-end', async () => {
        const [schemaSrc, prefsSrc, extSrc, shellSrc, barrierSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('extensions/island/prefs.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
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

        // Extension watcher & IslandShell wiring
        assert(extSrc.includes("'top-hugging-mode'"),
            'extension.js must watch top-hugging-mode for live relayout');
        assert(shellSrc.includes('computeEffectiveTopMargin('),
            'IslandShell must compute effective top margin via computeEffectiveTopMargin');
        assert(shellSrc.includes('computeEffectiveCompactHeight('),
            'IslandShell must compute effective compact height via computeEffectiveCompactHeight');
        assert(shellSrc.includes('formatCompactSurfaceStyle('),
            'IslandShell must format compact surface styles via formatCompactSurfaceStyle');
        assert(shellSrc.includes('nomon-island-pill-top-hugging'),
            'IslandShell must toggle .nomon-island-pill-top-hugging on surface');

        // Zero workspace struts preserved everywhere
        assert(!shellSrc.includes('affectsStruts: true'),
            'IslandShell must never reserve workspace struts');
        assert(!barrierSrc.includes('affectsStruts: true'),
            'TopEdgeBarrier must never reserve workspace struts');
        assert(shellSrc.includes('affectsStruts: false'),
            'IslandShell must explicitly set affectsStruts: false');

        // Stylesheet top-hugging rules
        assert(cssSrc.includes('.nomon-island-pill-top-hugging'),
            'stylesheet.css must define .nomon-island-pill-top-hugging');
        assert(cssSrc.includes('.nomon-island-pill-top-hugging.nomon-island-pill-expanded'),
            'stylesheet.css must define expanded top-hugging corner styling');
        assert(cssSrc.includes('border-top-width: 0;'),
            'stylesheet.css must remove top border in top-hugging mode');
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
