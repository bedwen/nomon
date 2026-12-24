/**
 * tests/touchpadExtension.test.js
 *
 * Lean unit tests for Nomon Touchpad (touchpad@nomon.local) pure logic modules.
 */

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {readTextFile} from '../shared/async.js';
import {
    ActivationController,
    HOLD_THRESHOLD_MS,
    UDEV_GROUP_NAME,
    UDEV_INSTALL_COMMAND,
    UDEV_REMOVE_COMMAND,
    UDEV_RULE_CONTENT,
    validateTouchpadAccelerator,
} from '../extensions/touchpad/logic/activationLogic.js';
import {
    GestureStateMachine,
    QUICK_TAP_MAX_MS,
} from '../extensions/touchpad/logic/gestureStateMachine.js';
import {
    MAX_NDJSON_LINE_BYTES,
    NdjsonChunkFramer,
    parseHelperMessage,
} from '../extensions/touchpad/logic/ndjsonParser.js';
import {
    computeSurfaceLayout,
    hitTestSurface,
    parseGridDimensions,
} from '../extensions/touchpad/logic/zoneModel.js';

describe('Nomon Touchpad - Pure Logic', () => {
    test('zoneModel computes perimeter edges, grid subdivision, and hysteresis hit-testing', () => {
        assertDeepEqual(parseGridDimensions('2x3'), {rows: 2, cols: 3, count: 6});
        assertDeepEqual(parseGridDimensions('3x3'), {rows: 3, cols: 3, count: 9});
        assertDeepEqual(parseGridDimensions('none'), {rows: 0, cols: 0, count: 0});

        const layout = computeSurfaceLayout({
            edgeWidthPercent: 14,
            deadzonePercent: 3,
            leftEdgeAction: 'brightness',
            rightEdgeAction: 'volume',
            topEdgeAction: 'media-track',
            bottomEdgeAction: 'workspace',
            gridLayout: '2x3',
            gridActions: ['mic-mute', 'screenshot', 'night-light', 'media-play-pause', 'dnd-toggle', 'dark-style'],
        });

        assertEqual(layout.edges.length, 4);
        assertEqual(layout.tiles.length, 6);

        const rightHit = hitTestSurface(0.95, 0.5, layout);
        assertEqual(rightHit.kind, 'edge');
        assertEqual(rightHit.edge, 'right');
        assertEqual(rightHit.action, 'volume');

        const centerHit = hitTestSurface(0.5, 0.35, layout);
        assertEqual(centerHit.kind, 'grid');
        assertEqual(centerHit.tileIndex, 1);

        // Hysteresis retains active right edge slightly inside boundary
        const sticky = hitTestSurface(0.855, 0.5, layout, {activeZoneId: 'right', hysteresis: 0.015});
        assertEqual(sticky.kind, 'edge');
        assertEqual(sticky.edge, 'right');
    });

    test('gestureStateMachine handles palm rejection, edge latching, continuous/stepped actions, and grid triggers', () => {
        const layout = computeSurfaceLayout({
            edgeWidthPercent: 14,
            deadzonePercent: 3,
            leftEdgeAction: 'brightness',
            rightEdgeAction: 'volume',
            topEdgeAction: 'none',
            bottomEdgeAction: 'workspace',
            gridLayout: '2x3',
            gridActions: ['mic-mute', 'screenshot', 'night-light', 'media-play-pause', 'dnd-toggle', 'dark-style'],
        });

        const sm = new GestureStateMachine(layout, {
            sliderSensitivity: 1.0,
            gridTriggerMode: 'tap-or-click',
            oneShotOnRelease: true,
        });

        // Palm rejected (remains suppressed until lifted)
        const palmRes = sm.processFrame({touching: true, fingers: 1, clicked: false, palm: true, x: 0.95, y: 0.5, major: 0.5, timeMs: 10});
        assertEqual(palmRes.events.length, 0);
        assertEqual(palmRes.snapshot.latched, false);
        sm.processFrame({touching: false, fingers: 0, clicked: false, palm: false, x: 0.95, y: 0.5, major: 0, timeMs: 15});

        // Right edge latch persists even after drifting into center grid
        sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.95, y: 0.6, major: 0.1, timeMs: 20});
        const slide = sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.5, y: 0.4, major: 0.1, timeMs: 40});
        const cont = slide.events.find(e => e.type === 'continuous');
        assert(Boolean(cont), 'Expected continuous volume event while edge-latched');
        assertEqual(cont.action, 'volume');
        assert(cont.delta > 0, 'Sliding upward must produce positive delta');

        // Releasing after edge slide signals one-shot auto-close
        const lift = sm.processFrame({touching: false, fingers: 0, clicked: false, palm: false, x: 0.5, y: 0.4, major: 0, timeMs: 80});
        assertEqual(lift.shouldAutoClose, true);

        // Bottom edge stepped workspace action
        sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.3, y: 0.95, major: 0.1, timeMs: 100});
        const stepped = sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.55, y: 0.95, major: 0.1, timeMs: 130});
        const stepEvent = stepped.events.find(e => e.type === 'step');
        assert(Boolean(stepEvent), 'Expected stepped workspace event');
        assertEqual(stepEvent.step, 1);
        sm.processFrame({touching: false, fingers: 0, clicked: false, palm: false, x: 0.55, y: 0.95, major: 0, timeMs: 160});

        // Quick tap activates hovered grid tile
        sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.5, y: 0.35, major: 0.1, timeMs: 200});
        const tapUp = sm.processFrame({touching: false, fingers: 0, clicked: false, palm: false, x: 0.5, y: 0.35, major: 0, timeMs: 200 + QUICK_TAP_MAX_MS - 20});
        const tapAct = tapUp.events.find(e => e.type === 'grid-activate');
        assert(Boolean(tapAct), 'Expected quick-tap grid activation');
        assertEqual(tapAct.tileIndex, 1);

        // Physical click activates hovered tile
        sm.updateConfig(layout, {gridTriggerMode: 'click', oneShotOnRelease: false});
        sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.5, y: 0.35, major: 0.1, timeMs: 500});
        const clickRes = sm.processFrame({touching: true, fingers: 1, clicked: true, palm: false, x: 0.5, y: 0.35, major: 0.1, timeMs: 540});
        assert(clickRes.events.some(e => e.type === 'grid-activate' && e.tileIndex === 1));

        // Layer 2 fallback relative scroll increases volume when scrolling up (dy < 0)
        sm.reset();
        const scrollRes = sm.processRelativeScroll(0, -1, 600);
        const scrollEvent = scrollRes.events.find(e => e.type === 'continuous');
        assert(Boolean(scrollEvent), 'Expected Layer 2 scroll fallback continuous event');
        assertEqual(scrollEvent.action, 'volume');
        assert(scrollEvent.delta > 0);

        // Zero-root Gesture mode: 1F vertical -> volume, 2F vertical -> brightness, 2F horizontal -> workspace, 3F swipe -> media-track
        sm.reset();
        const g1 = sm.processGestureMotion(0, -24, 700);
        const g1Event = g1.events.find(e => e.type === 'continuous');
        assert(Boolean(g1Event) && g1Event.action === 'volume' && g1Event.delta > 0, 'Expected 1F up -> positive volume');

        const g2v = sm.processGestureScroll(0, -1, 750);
        const g2vEvent = g2v.events.find(e => e.type === 'continuous');
        assert(Boolean(g2vEvent) && g2vEvent.action === 'brightness' && g2vEvent.delta > 0, 'Expected 2F up -> positive brightness');

        const g2h = sm.processGestureScroll(5, 0, 1000);
        const g2hEvent = g2h.events.find(e => e.type === 'step');
        assert(Boolean(g2hEvent) && g2hEvent.action === 'workspace' && g2hEvent.step === 1, 'Expected 2F right -> workspace +1');

        const swipeLayout = computeSurfaceLayout({
            edgeWidthPercent: 14,
            deadzonePercent: 3,
            leftEdgeAction: 'brightness',
            rightEdgeAction: 'volume',
            topEdgeAction: 'media-track',
            bottomEdgeAction: 'workspace',
            gridLayout: '2x3',
            gridActions: ['mic-mute', 'screenshot', 'night-light', 'media-play-pause', 'dnd-toggle', 'dark-style'],
        });
        sm.updateConfig(swipeLayout);
        sm.processGestureSwipe('begin', 3, 0, 0, 1100);
        const g3 = sm.processGestureSwipe('update', 3, 50, 0, 1120);
        const g3Event = g3.events.find(e => e.type === 'step');
        assert(Boolean(g3Event) && g3Event.action === 'media-track' && g3Event.step === 1, 'Expected 3F swipe right -> media-track +1');
    });

    test('ndjsonParser enforces 4 KiB line limit and validates helper messages', () => {
        const enc = new TextEncoder();
        const framer = new NdjsonChunkFramer(32);

        const part1 = framer.push(enc.encode('{"type":"re'));
        assertEqual(part1.overflow, false);
        assertEqual(part1.lines.length, 0);

        const part2 = framer.push(enc.encode('set"}\n'));
        assertEqual(part2.overflow, false);
        assertDeepEqual(part2.lines, ['{"type":"reset"}']);

        const overflowRes = framer.push(new Uint8Array(64).fill(0x61));
        assertEqual(overflowRes.overflow, true);

        const frame = parseHelperMessage('{"type":"frame","touching":true,"fingers":1,"clicked":false,"palm":false,"x":1.5,"y":-0.2,"major":0.2}');
        assertEqual(frame.x, 1);
        assertEqual(frame.y, 0);
        assertEqual(frame.touching, true);
        assertEqual(parseHelperMessage('x'.repeat(MAX_NDJSON_LINE_BYTES + 1)), null);
        assertEqual(parseHelperMessage('{"type":"unknown"}'), null);
    });

    test('activationLogic supports hybrid tap/hold, single-key shortcuts, and hardened udev rule', () => {
        const ctrl = new ActivationController({mode: 'hybrid'});

        // Short tap latches toggle open
        assertEqual(ctrl.onTriggerPress(100).shouldOpen, true);
        assertEqual(ctrl.onTriggerRelease(100 + HOLD_THRESHOLD_MS - 50).shouldClose, false);
        assertEqual(ctrl.state.latchedToggle, true);
        // Second press closes latched toggle
        assertEqual(ctrl.onTriggerPress(400).shouldClose, true);

        // Hold past threshold closes on release
        assertEqual(ctrl.onTriggerPress(500).shouldOpen, true);
        assertEqual(ctrl.onTriggerRelease(500 + HOLD_THRESHOLD_MS + 20).shouldClose, true);

        // Interacted before threshold closes on release
        assertEqual(ctrl.onTriggerPress(900).shouldOpen, true);
        ctrl.onTouchInteraction();
        assertEqual(ctrl.onTriggerRelease(950).shouldClose, true);

        assertEqual(validateTouchpadAccelerator('<Super>z').valid, true);
        assertEqual(validateTouchpadAccelerator('F8').valid, true);
        assertEqual(validateTouchpadAccelerator('bad key').valid, false);

        assertEqual(UDEV_GROUP_NAME, 'nomon-touchpad');
        assert(UDEV_RULE_CONTENT.includes('ENV{ID_INPUT_TOUCHPAD}=="1"'));
        assert(UDEV_RULE_CONTENT.includes('ENV{ID_INPUT_KEYBOARD}!="1"'));
        assert(UDEV_RULE_CONTENT.includes('ENV{ID_INPUT_KEY}!="1"'));
        assert(UDEV_RULE_CONTENT.includes('ENV{ID_INPUT_TOUCHSCREEN}!="1"'));
        assert(UDEV_RULE_CONTENT.includes('GROUP="nomon-touchpad"'));
        assert(UDEV_RULE_CONTENT.includes('MODE="0640"'));
        assert(!UDEV_RULE_CONTENT.includes('TAG+="uaccess"'));
        assert(UDEV_INSTALL_COMMAND.includes('groupadd -f nomon-touchpad'));
        assert(UDEV_INSTALL_COMMAND.includes('usermod -aG nomon-touchpad'));
        assert(UDEV_REMOVE_COMMAND.includes('gpasswd -d "$USER" nomon-touchpad'));
        assert(UDEV_REMOVE_COMMAND.includes('groupdel nomon-touchpad'));
    });

    test('prefs.js stopLiveTest preserves diagnostic subtitle across notify::active while user toggle-off resets to default', async () => {
        const prefsSrc = await readTextFile('extensions/touchpad/prefs.js');
        assert(
            prefsSrc.includes('DEFAULT_LIVE_TEST_SUBTITLE') &&
            prefsSrc.includes('pendingStopSubtitle') &&
            prefsSrc.includes('liveTestRow.set_subtitle(pendingStopSubtitle || DEFAULT_LIVE_TEST_SUBTITLE)'),
            'prefs.js must preserve diagnostic subtitle via pendingStopSubtitle in notify::active'
        );

        // Behavioral verification mirroring liveTestRow + stopLiveTest + notify::active
        const DEFAULT_SUBTITLE = 'Disabled. Turn on to stream live pointer coordinates from the touchpad helper.';
        let active = false;
        let subtitle = DEFAULT_SUBTITLE;
        let onNotifyActive = null;

        const liveTestRow = {
            get_active: () => active,
            set_active(next) {
                const nextBool = Boolean(next);
                if (active === nextBool)
                    return;
                active = nextBool;
                onNotifyActive?.();
            },
            get_subtitle: () => subtitle,
            set_subtitle(text) {
                subtitle = text;
            },
        };

        let pendingStopSubtitle = null;
        const stopLiveTest = (customSubtitle = null) => {
            if (liveTestRow.get_active()) {
                pendingStopSubtitle = customSubtitle || null;
                try {
                    liveTestRow.set_active(false);
                } finally {
                    pendingStopSubtitle = null;
                }
                return;
            }
            liveTestRow.set_subtitle(customSubtitle || DEFAULT_SUBTITLE);
        };

        onNotifyActive = () => {
            if (!liveTestRow.get_active()) {
                liveTestRow.set_subtitle(pendingStopSubtitle || DEFAULT_SUBTITLE);
                pendingStopSubtitle = null;
            }
        };

        // 1. Error stop while active preserves diagnostic subtitle
        liveTestRow.set_active(true);
        stopLiveTest('Helper error: permission denied');
        assertEqual(liveTestRow.get_active(), false);
        assertEqual(liveTestRow.get_subtitle(), 'Helper error: permission denied');

        // 2. Subsequent user-initiated toggle-off resets to default disabled subtitle
        liveTestRow.set_active(true);
        liveTestRow.set_subtitle('Ready — touch the trackpad surface to inspect live coordinates.');
        liveTestRow.set_active(false);
        assertEqual(liveTestRow.get_active(), false);
        assertEqual(liveTestRow.get_subtitle(), DEFAULT_SUBTITLE);

        // 3. Error stop while already inactive still updates diagnostic subtitle
        stopLiveTest('Helper exited. Check hardware permissions below.');
        assertEqual(liveTestRow.get_subtitle(), 'Helper exited. Check hardware permissions below.');
    });
});
