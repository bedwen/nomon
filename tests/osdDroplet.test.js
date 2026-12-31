/**
 * tests/osdDroplet.test.js
 *
 * Comprehensive unit and contract tests for Nomon Island's liquid-droplet OSD:
 * 1. Level-bar OSDs: volume, display brightness, keyboard backlight
 * 2. Status-label OSDs: mic mute, touchpad toggle, airplane mode, keyboard layout, rotation lock
 * 3. Label normalization and truncation
 * 4. Bar <-> status display mode transitions
 * 5. Native fallback policy and service/UI/CSS contracts
 */

import {
    describe,
    test,
    assert,
    assertEqual,
    assertDeepEqual,
} from './harness.js';
import {readTextFile} from '../shared/async.js';

import {
    OSD_DISPLAY_MODES,
    OSD_DROPLET_CLOSED_STATE,
    OSD_DROPLET_OPEN_STATE,
    OSD_DROPLET_PHASES,
    MAX_OSD_LABEL_LENGTH,
    normalizeOsdLabel,
    classifyOsdIcon,
    normalizeOsdPayload,
    resolveDropletDisplayState,
    resolveDropletShowTransition,
    resolveOsdAction,
} from '../extensions/island/logic/osdDropletLogic.js';

describe('Island OSD Droplet: Level-Bar Mode Indicators', () => {
    test('classifies and normalizes keyboard backlight alongside volume and display brightness', () => {
        assertDeepEqual(
            classifyOsdIcon('keyboard-brightness-symbolic'),
            {kind: 'keyboard-brightness', displayMode: OSD_DISPLAY_MODES.BAR, iconName: 'keyboard-brightness-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('keyboard-brightness-high-symbolic'),
            {kind: 'keyboard-brightness', displayMode: OSD_DISPLAY_MODES.BAR, iconName: 'keyboard-brightness-high-symbolic'}
        );

        assertDeepEqual(
            normalizeOsdPayload({
                kind: 'keyboard-brightness',
                iconName: 'keyboard-brightness-symbolic',
                level: 0.5,
                maxLevel: 1,
            }),
            {
                kind: 'keyboard-brightness',
                displayMode: OSD_DISPLAY_MODES.BAR,
                iconName: 'keyboard-brightness-symbolic',
                label: '',
                level: 0.5,
                percentage: 50,
                muted: false,
            }
        );

        // Keyboard backlight at 0% or off icon marks muted and zeros bar
        assertDeepEqual(
            normalizeOsdPayload({
                kind: 'keyboard-brightness',
                iconName: 'keyboard-brightness-off-symbolic',
                level: 0.25,
                maxLevel: 1,
            }),
            {
                kind: 'keyboard-brightness',
                displayMode: OSD_DISPLAY_MODES.BAR,
                iconName: 'keyboard-brightness-off-symbolic',
                label: '',
                level: 0,
                percentage: 0,
                muted: true,
            }
        );

        // Scales non-unit maxLevel and clamps out-of-range inputs
        assertDeepEqual(
            normalizeOsdPayload({
                kind: 'keyboard-brightness',
                iconName: 'keyboard-brightness-symbolic',
                level: 3,
                maxLevel: 3,
            }),
            {
                kind: 'keyboard-brightness',
                displayMode: OSD_DISPLAY_MODES.BAR,
                iconName: 'keyboard-brightness-symbolic',
                label: '',
                level: 1,
                percentage: 100,
                muted: false,
            }
        );
    });
});

describe('Island OSD Droplet: Status-Label Mode Indicators', () => {
    test('handles microphone mute icons with default and custom labels', () => {
        assertDeepEqual(
            classifyOsdIcon('microphone-sensitivity-muted-symbolic'),
            {kind: 'mic-mute', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'microphone-sensitivity-muted-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('microphone-sensitivity-high-symbolic'),
            {kind: 'mic-mute', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'microphone-sensitivity-high-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('microphone-sensitivity-medium-symbolic'),
            {kind: 'mic-mute', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'microphone-sensitivity-medium-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('microphone-sensitivity-low-symbolic'),
            {kind: 'mic-mute', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'microphone-sensitivity-low-symbolic'}
        );

        assertDeepEqual(
            normalizeOsdPayload({kind: 'mic-mute', iconName: 'microphone-sensitivity-muted-symbolic'}),
            {
                kind: 'mic-mute',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'microphone-sensitivity-muted-symbolic',
                label: 'Mic Muted',
                level: 0,
                percentage: 0,
                muted: true,
            }
        );

        assertDeepEqual(
            normalizeOsdPayload({kind: 'mic-mute', iconName: 'microphone-sensitivity-high-symbolic'}),
            {
                kind: 'mic-mute',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'microphone-sensitivity-high-symbolic',
                label: 'Mic On',
                level: 0,
                percentage: 0,
                muted: false,
            }
        );

        assertDeepEqual(
            normalizeOsdPayload({
                kind: 'mic-mute',
                iconName: 'microphone-sensitivity-muted-symbolic',
                label: 'Muted',
            }),
            {
                kind: 'mic-mute',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'microphone-sensitivity-muted-symbolic',
                label: 'Muted',
                level: 0,
                percentage: 0,
                muted: true,
            }
        );
    });

    test('handles touchpad toggle icons with default and custom labels', () => {
        assertDeepEqual(
            classifyOsdIcon('touchpad-disabled-symbolic'),
            {kind: 'touchpad', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'touchpad-disabled-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('touchpad-enabled-symbolic'),
            {kind: 'touchpad', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'touchpad-enabled-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('input-touchpad-symbolic'),
            {kind: 'touchpad', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'input-touchpad-symbolic'}
        );

        assertDeepEqual(
            normalizeOsdPayload({kind: 'touchpad', iconName: 'touchpad-disabled-symbolic'}),
            {
                kind: 'touchpad',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'touchpad-disabled-symbolic',
                label: 'Touchpad Off',
                level: 0,
                percentage: 0,
                muted: true,
            }
        );

        assertDeepEqual(
            normalizeOsdPayload({kind: 'touchpad', iconName: 'touchpad-enabled-symbolic'}),
            {
                kind: 'touchpad',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'touchpad-enabled-symbolic',
                label: 'Touchpad On',
                level: 0,
                percentage: 0,
                muted: false,
            }
        );

        assertDeepEqual(
            normalizeOsdPayload({
                kind: 'touchpad',
                iconName: 'input-touchpad-symbolic',
                label: 'Touchpad Off',
            }),
            {
                kind: 'touchpad',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'input-touchpad-symbolic',
                label: 'Touchpad Off',
                level: 0,
                percentage: 0,
                muted: true,
            }
        );
    });

    test('handles airplane mode icons with default and custom labels', () => {
        assertDeepEqual(
            classifyOsdIcon('airplane-mode-symbolic'),
            {kind: 'airplane-mode', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'airplane-mode-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('airplane-mode-disabled-symbolic'),
            {kind: 'airplane-mode', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'airplane-mode-disabled-symbolic'}
        );

        assertDeepEqual(
            normalizeOsdPayload({kind: 'airplane-mode', iconName: 'airplane-mode-symbolic'}),
            {
                kind: 'airplane-mode',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'airplane-mode-symbolic',
                label: 'Airplane On',
                level: 0,
                percentage: 0,
                muted: false,
            }
        );

        assertDeepEqual(
            normalizeOsdPayload({kind: 'airplane-mode', iconName: 'airplane-mode-disabled-symbolic'}),
            {
                kind: 'airplane-mode',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'airplane-mode-disabled-symbolic',
                label: 'Airplane Off',
                level: 0,
                percentage: 0,
                muted: true,
            }
        );
    });

    test('handles keyboard layout / input source with null or input-keyboard icon', () => {
        assertDeepEqual(
            classifyOsdIcon(null, 'US'),
            {kind: 'keyboard-layout', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'input-keyboard-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('', '  TR  '),
            {kind: 'keyboard-layout', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'input-keyboard-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('input-keyboard-symbolic', 'English (US)'),
            {kind: 'keyboard-layout', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'input-keyboard-symbolic'}
        );

        assertDeepEqual(
            normalizeOsdPayload({
                kind: 'keyboard-layout',
                iconName: 'input-keyboard-symbolic',
                label: '  English   (US)  ',
            }),
            {
                kind: 'keyboard-layout',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'input-keyboard-symbolic',
                label: 'English (US)',
                level: 0,
                percentage: 0,
                muted: false,
            }
        );
    });

    test('handles screen rotation lock icons with default and custom labels', () => {
        assertDeepEqual(
            classifyOsdIcon('rotation-locked-symbolic'),
            {kind: 'rotation-lock', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'rotation-locked-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('rotation-allowed-symbolic'),
            {kind: 'rotation-lock', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: 'rotation-allowed-symbolic'}
        );

        assertDeepEqual(
            normalizeOsdPayload({kind: 'rotation-lock', iconName: 'rotation-locked-symbolic'}),
            {
                kind: 'rotation-lock',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'rotation-locked-symbolic',
                label: 'Rotation Lock',
                level: 0,
                percentage: 0,
                muted: false,
            }
        );

        assertDeepEqual(
            normalizeOsdPayload({kind: 'rotation-lock', iconName: 'rotation-allowed-symbolic'}),
            {
                kind: 'rotation-lock',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'rotation-allowed-symbolic',
                label: 'Auto Rotate',
                level: 0,
                percentage: 0,
                muted: false,
            }
        );

        assertDeepEqual(
            normalizeOsdPayload({
                kind: 'rotation-lock',
                iconName: 'rotation-locked-symbolic',
                label: 'Locked',
            }),
            {
                kind: 'rotation-lock',
                displayMode: OSD_DISPLAY_MODES.STATUS,
                iconName: 'rotation-locked-symbolic',
                label: 'Locked',
                level: 0,
                percentage: 0,
                muted: false,
            }
        );
    });
});

describe('Island OSD Droplet: Normalization, Mode Transitions & Native Fallbacks', () => {
    test('normalizeOsdLabel trims, collapses whitespace, and truncates cleanly', () => {
        assertEqual(normalizeOsdLabel(null), '');
        assertEqual(normalizeOsdLabel(undefined), '');
        assertEqual(normalizeOsdLabel('   \n\t  '), '');
        assertEqual(normalizeOsdLabel('  English\n\t(US)  '), 'English (US)');
        assertEqual(normalizeOsdLabel('TR'), 'TR');

        const longLabel = 'German (Switzerland, legacy)';
        const truncated = normalizeOsdLabel(longLabel);
        assertEqual(truncated.length <= MAX_OSD_LABEL_LENGTH, true);
        assertEqual(truncated.endsWith('…'), true);
        assertEqual(truncated, 'German (Switzer…');

        assertEqual(normalizeOsdLabel('Hello World', 8), 'Hello W…');
    });

    test('falls back to native GNOME Shell OSD for unknown or unsupported OSDs', () => {
        assertEqual(classifyOsdIcon('caps-lock-symbolic'), null);
        assertEqual(classifyOsdIcon('caps-lock-symbolic', 'Caps Lock'), null);
        assertEqual(classifyOsdIcon('media-eject-symbolic'), null);
        assertEqual(classifyOsdIcon('input-keyboard-symbolic'), null);
        assertEqual(classifyOsdIcon('input-keyboard-symbolic', '   '), null);
        assertEqual(classifyOsdIcon(null, null), null);
        assertEqual(classifyOsdIcon(null, '   '), null);
        // Iconless custom slider with numeric level should not be misclassified as keyboard layout
        assertEqual(classifyOsdIcon(null, 'Custom Slider', {hasLevel: true}), null);

        // Hidden or fullscreen states pass through to native OSD
        assertDeepEqual(
            resolveOsdAction({visible: false, mode: 'compact', hiddenForFullscreen: false}),
            {intercept: false, showDroplet: false}
        );
        assertDeepEqual(
            resolveOsdAction({visible: true, mode: 'compact', hiddenForFullscreen: true}),
            {intercept: false, showDroplet: false}
        );
    });

    test('resolveDropletDisplayState handles bar-to-status and status-to-bar transitions cleanly', () => {
        const barPayload = normalizeOsdPayload({
            kind: 'keyboard-brightness',
            iconName: 'keyboard-brightness-symbolic',
            level: 0.6,
            maxLevel: 1,
        });
        const statusPayload = normalizeOsdPayload({
            kind: 'keyboard-layout',
            iconName: 'input-keyboard-symbolic',
            label: 'US',
        });

        // Initial bar display: no bar tween on first reveal
        const initialBar = resolveDropletDisplayState(barPayload, {
            wasVisible: false,
            previousMode: OSD_DISPLAY_MODES.BAR,
            animationsEnabled: true,
        });
        assertEqual(initialBar.displayMode, OSD_DISPLAY_MODES.BAR);
        assertEqual(initialBar.showBar, true);
        assertEqual(initialBar.showStatus, false);
        assertEqual(initialBar.animateBar, false);
        assertEqual(initialBar.pctText, '60%');
        assertEqual(initialBar.targetScaleX, 0.6);

        // Bar -> bar while visible: animates bar smoothly when animations enabled
        const repeatedBar = resolveDropletDisplayState(barPayload, {
            wasVisible: true,
            previousMode: OSD_DISPLAY_MODES.BAR,
            animationsEnabled: true,
        });
        assertEqual(repeatedBar.animateBar, true);

        // Bar -> bar with animations disabled: snaps immediately
        const reducedMotionBar = resolveDropletDisplayState(barPayload, {
            wasVisible: true,
            previousMode: OSD_DISPLAY_MODES.BAR,
            animationsEnabled: false,
        });
        assertEqual(reducedMotionBar.animateBar, false);

        // Bar -> status while visible: hides bar and shows concise label
        const barToStatus = resolveDropletDisplayState(statusPayload, {
            wasVisible: true,
            previousMode: OSD_DISPLAY_MODES.BAR,
            animationsEnabled: true,
        });
        assertEqual(barToStatus.displayMode, OSD_DISPLAY_MODES.STATUS);
        assertEqual(barToStatus.showBar, false);
        assertEqual(barToStatus.showStatus, true);
        assertEqual(barToStatus.animateBar, false);
        assertEqual(barToStatus.statusText, 'US');
        assertEqual(barToStatus.iconName, 'input-keyboard-symbolic');

        // Status -> bar while visible: snaps bar immediately instead of easing from stale level
        const statusToBar = resolveDropletDisplayState(barPayload, {
            wasVisible: true,
            previousMode: OSD_DISPLAY_MODES.STATUS,
            animationsEnabled: true,
        });
        assertEqual(statusToBar.displayMode, OSD_DISPLAY_MODES.BAR);
        assertEqual(statusToBar.showBar, true);
        assertEqual(statusToBar.showStatus, false);
        assertEqual(statusToBar.animateBar, false);
        assertEqual(statusToBar.pctText, '60%');
        assertEqual(statusToBar.targetScaleX, 0.6);
    });

    test('service, view, and stylesheet preserve architecture, InjectionManager, lifecycle, and styling contracts', async () => {
        const [serviceSrc, viewSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/services/osdInterceptorService.js'),
            readTextFile('extensions/island/ui/osdDropletView.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // Service contracts: InjectionManager, label forwarding, hasLevel guard, cleanup
        assert(serviceSrc.includes('this._injectionManager.overrideMethod(target, \'show\''),
            'OsdInterceptorService must override show() via InjectionManager');
        assert(serviceSrc.includes('this._injectionManager.overrideMethod(target, \'showAll\''),
            'OsdInterceptorService must override showAll() via InjectionManager');
        assert(serviceSrc.includes('classifyOsdIcon(iconName, label, {hasLevel})'),
            'OsdInterceptorService must forward label and hasLevel to classifyOsdIcon');
        assert(serviceSrc.includes('this._injectionManager?.clear()'),
            'OsdInterceptorService must clear InjectionManager in ResourceTracker cleanup');

        // View contracts: dual-mode widgets, ellipsization, affectsStruts: false, animations check, destroy cleanup
        assert(viewSrc.includes('resolveDropletDisplayState('),
            'OsdDropletView must delegate mode switching to pure resolveDropletDisplayState');
        assert(viewSrc.includes('this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END'),
            'OsdDropletView must ellipsize status labels to prevent overflow');
        assert(viewSrc.includes('affectsStruts: false'),
            'OsdDropletView must not reserve workspace struts');
        assert(viewSrc.includes('St.Settings.get().enable_animations'),
            'OsdDropletView must respect St.Settings.get().enable_animations');
        assert(viewSrc.includes('this._statusLabel = null;'),
            'OsdDropletView.destroy() must null out _statusLabel');

        // Stylesheet contracts: status label style + light/muted variants
        assert(cssSrc.includes('.nomon-island-osd-droplet-status'),
            'stylesheet.css must define .nomon-island-osd-droplet-status');
        assert(cssSrc.includes('.nomon-island-theme-light .nomon-island-osd-droplet-status'),
            'stylesheet.css must style .nomon-island-osd-droplet-status in light theme');
        assert(cssSrc.includes('.nomon-island-osd-droplet-muted .nomon-island-osd-droplet-status'),
            'stylesheet.css must style .nomon-island-osd-droplet-status in muted state');
    });
});

describe('Island OSD Droplet: Flicker-Free Entrance, Rapid Key & Hide Re-Entry', () => {
    test('resolveDropletShowTransition handles initial reveal from hidden with and without animations', () => {
        assertDeepEqual(OSD_DROPLET_CLOSED_STATE, {
            opacity: 0,
            scaleY: 0.25,
            translationY: -4,
        });
        assertDeepEqual(OSD_DROPLET_OPEN_STATE, {
            opacity: 255,
            scaleY: 1.0,
            translationY: 0,
        });

        assertDeepEqual(
            resolveDropletShowTransition({
                phase: OSD_DROPLET_PHASES.HIDDEN,
                animationsEnabled: true,
            }),
            {
                cancelTransitions: true,
                resetToClosedBeforeShow: true,
                snapToOpen: false,
                invalidateCanvasBeforeShow: true,
                startShowAnimation: true,
                nextPhase: OSD_DROPLET_PHASES.OPENING,
            }
        );

        assertDeepEqual(
            resolveDropletShowTransition({
                phase: OSD_DROPLET_PHASES.HIDDEN,
                animationsEnabled: false,
            }),
            {
                cancelTransitions: true,
                resetToClosedBeforeShow: false,
                snapToOpen: true,
                invalidateCanvasBeforeShow: true,
                startShowAnimation: false,
                nextPhase: OSD_DROPLET_PHASES.OPEN,
            }
        );
    });

    test('resolveDropletShowTransition preserves ongoing entrance on rapid repeated show while opening or open', () => {
        assertDeepEqual(
            resolveDropletShowTransition({
                phase: OSD_DROPLET_PHASES.OPENING,
                animationsEnabled: true,
            }),
            {
                cancelTransitions: false,
                resetToClosedBeforeShow: false,
                snapToOpen: false,
                invalidateCanvasBeforeShow: false,
                startShowAnimation: false,
                nextPhase: OSD_DROPLET_PHASES.OPENING,
            }
        );

        assertDeepEqual(
            resolveDropletShowTransition({
                phase: OSD_DROPLET_PHASES.OPEN,
                animationsEnabled: true,
            }),
            {
                cancelTransitions: false,
                resetToClosedBeforeShow: false,
                snapToOpen: false,
                invalidateCanvasBeforeShow: false,
                startShowAnimation: false,
                nextPhase: OSD_DROPLET_PHASES.OPEN,
            }
        );

        // If animations were disabled mid-entrance, snap cleanly to open
        assertDeepEqual(
            resolveDropletShowTransition({
                phase: OSD_DROPLET_PHASES.OPENING,
                animationsEnabled: false,
            }),
            {
                cancelTransitions: true,
                resetToClosedBeforeShow: false,
                snapToOpen: true,
                invalidateCanvasBeforeShow: false,
                startShowAnimation: false,
                nextPhase: OSD_DROPLET_PHASES.OPEN,
            }
        );
    });

    test('resolveDropletShowTransition smoothly reverses an in-progress hide animation without resetting to closed', () => {
        assertDeepEqual(
            resolveDropletShowTransition({
                phase: OSD_DROPLET_PHASES.HIDING,
                animationsEnabled: true,
            }),
            {
                cancelTransitions: true,
                resetToClosedBeforeShow: false,
                snapToOpen: false,
                invalidateCanvasBeforeShow: false,
                startShowAnimation: true,
                nextPhase: OSD_DROPLET_PHASES.OPENING,
            }
        );

        assertDeepEqual(
            resolveDropletShowTransition({
                phase: OSD_DROPLET_PHASES.HIDING,
                animationsEnabled: false,
            }),
            {
                cancelTransitions: true,
                resetToClosedBeforeShow: false,
                snapToOpen: true,
                invalidateCanvasBeforeShow: false,
                startShowAnimation: false,
                nextPhase: OSD_DROPLET_PHASES.OPEN,
            }
        );
    });

    test('osdDropletView prepares initial transform/canvas before showing, avoids overshoot, and guards rapid/hide transitions', async () => {
        const viewSrc = await readTextFile('extensions/island/ui/osdDropletView.js');

        // Uses pure transition planner and lifecycle phases
        assert(viewSrc.includes('resolveDropletShowTransition('),
            'OsdDropletView must delegate container show transitions to resolveDropletShowTransition');
        assert(viewSrc.includes('OSD_DROPLET_PHASES.HIDING'),
            'OsdDropletView must track the hiding phase for clean re-entry');

        // Non-overshooting entrance curve (no EASE_OUT_BACK)
        assert(!viewSrc.includes('EASE_OUT_BACK'),
            'OsdDropletView must not use overshooting EASE_OUT_BACK on the droplet entrance');
        assert(viewSrc.includes('Clutter.AnimationMode.EASE_OUT_CUBIC'),
            'OsdDropletView must use non-overshooting EASE_OUT_CUBIC for droplet entrance');

        // Initial opacity, scale_y, translation_y, and canvas repaint must occur BEFORE setting visible = true
        const showMethodStart = viewSrc.indexOf('show(payload = {})');
        const hideMethodStart = viewSrc.indexOf('hide({animate = true} = {})');
        assert(showMethodStart !== -1 && hideMethodStart > showMethodStart,
            'OsdDropletView must define show() before hide()');
        const showBody = viewSrc.slice(showMethodStart, hideMethodStart);

        const opacityIdx = showBody.indexOf('this._container.opacity = OSD_DROPLET_CLOSED_STATE.opacity;');
        const scaleIdx = showBody.indexOf('this._container.scale_y = OSD_DROPLET_CLOSED_STATE.scaleY;');
        const translateIdx = showBody.indexOf('this._container.translation_y = OSD_DROPLET_CLOSED_STATE.translationY;');
        const repaintIdx = showBody.indexOf('this._bgCanvas?.queue_repaint();');
        const visibleIdx = showBody.indexOf('this._container.visible = true;');

        assert(opacityIdx !== -1 && scaleIdx !== -1 && translateIdx !== -1,
            'show() must set initial opacity, scale_y, and translation_y from OSD_DROPLET_CLOSED_STATE');
        assert(repaintIdx !== -1,
            'show() must invalidate _bgCanvas before showing');
        assert(visibleIdx !== -1,
            'show() must reveal this._container');
        assert(opacityIdx < visibleIdx && scaleIdx < visibleIdx && translateIdx < visibleIdx,
            'show() must set initial opacity, scale_y, and translation_y BEFORE setting visible = true');
        assert(repaintIdx < visibleIdx,
            'show() must call _bgCanvas.queue_repaint() BEFORE setting visible = true');

        // Transitions are only cancelled when transition.cancelTransitions is true
        assert(showBody.includes('if (transition.cancelTransitions)'),
            'show() must guard remove_all_transitions behind transition.cancelTransitions');
        assert(showBody.includes('if (transition.resetToClosedBeforeShow)'),
            'show() must guard closed-state reset behind transition.resetToClosedBeforeShow');
        assert(showBody.includes('if (transition.startShowAnimation)'),
            'show() must guard entrance ease behind transition.startShowAnimation');
    });
});
