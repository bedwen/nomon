/**
 * tests/touchpadExtension.test.js
 *
 * Lean unit tests for Nomon Touchpad (touchpad@nomon.local) pure logic modules.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    sleep,
    test,
} from './harness.js';

import {execCommand, readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    ActivationController,
    EDGE_ACTION_SPECS,
    GRID_ACTION_SPECS,
    HOLD_THRESHOLD_MS,
    UDEV_GROUP_NAME,
    UDEV_INSTALL_COMMAND,
    UDEV_REMOVE_COMMAND,
    UDEV_RULE_CONTENT,
    getEdgeActionSpec,
    getGridActionSpec,
    validateTouchpadAccelerator,
} from '../extensions/touchpad/logic/activationLogic.js';
import {
    GestureStateMachine,
    QUICK_TAP_MAX_MS,
} from '../extensions/touchpad/logic/gestureStateMachine.js';
import {
    dispatchGestureEvents,
    expandRelatedActionIds,
    syncEdgeMetaState,
    syncFingerDotState,
    syncHeaderDisplayState,
    syncTileMetaState,
} from '../extensions/touchpad/logic/hudSyncLogic.js';
import {
    normalizeFallbackReason,
    resolvePhysicalFallbackFeedback,
} from '../extensions/touchpad/logic/modeFeedbackLogic.js';
import {MotionCoalescer} from '../extensions/touchpad/logic/motionCoalescerLogic.js';
import {createDesktopToggleActions} from '../extensions/touchpad/services/actions/desktopToggleActions.js';
import {
    MAX_NDJSON_LINE_BYTES,
    NdjsonChunkFramer,
    parseHelperMessage,
} from '../extensions/touchpad/logic/ndjsonParser.js';
import {
    computeHudSurfaceDimensions,
    isBrowserWmClass,
    resolveEffectiveSurfaceConfig,
    resolveStartupHudLayer,
    shouldDeferLayer2Input,
} from '../extensions/touchpad/logic/touchpadProfileLogic.js';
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

    test('NdjsonChunkFramer handles multi-line chunks, split UTF-8, split CRLF, boundary limits, overflow recovery, and ArrayLike inputs', () => {
        const enc = new TextEncoder();

        // 1. Multiple lines in one chunk (LF, CRLF, empty line, and trailing partial)
        const multiFramer = new NdjsonChunkFramer(64);
        const multi1 = multiFramer.push(enc.encode('{"a":1}\n{"b":2}\r\n\n{"c":'));
        assertEqual(multi1.overflow, false);
        assertDeepEqual(multi1.lines, ['{"a":1}', '{"b":2}', '']);
        const multi2 = multiFramer.push(enc.encode('3}\n'));
        assertEqual(multi2.overflow, false);
        assertDeepEqual(multi2.lines, ['{"c":3}']);

        // 2. Multi-byte UTF-8 sequences split across chunk boundaries (2-byte, 3-byte, 4-byte)
        const utf8Framer = new NdjsonChunkFramer(64);
        const utf8Payload = enc.encode('{"name":"café—🚀"}\n');
        const splitA = utf8Payload.indexOf(0xc3) + 1; // mid 2-byte 'é'
        const splitB = utf8Payload.indexOf(0xe2) + 2; // mid 3-byte '—'
        const splitC = utf8Payload.indexOf(0xf0) + 2; // mid 4-byte '🚀'
        assertDeepEqual(utf8Framer.push(utf8Payload.subarray(0, splitA)), {lines: [], overflow: false});
        assertDeepEqual(utf8Framer.push(utf8Payload.subarray(splitA, splitB)), {lines: [], overflow: false});
        assertDeepEqual(utf8Framer.push(utf8Payload.subarray(splitB, splitC)), {lines: [], overflow: false});
        assertDeepEqual(utf8Framer.push(utf8Payload.subarray(splitC)), {
            lines: ['{"name":"café—🚀"}'],
            overflow: false,
        });

        // 3. Split CRLF where \r is the last byte of chunk 1 and \n is the first byte of chunk 2
        const crlfFramer = new NdjsonChunkFramer(32);
        assertDeepEqual(crlfFramer.push(enc.encode('{"ok":true}\r')), {lines: [], overflow: false});
        assertDeepEqual(crlfFramer.push(enc.encode('\n{"next":1}\r\n')), {
            lines: ['{"ok":true}', '{"next":1}'],
            overflow: false,
        });

        // 4. Exact maxLineBytes boundary and pre-CR-trim overflow semantics
        const boundFramer = new NdjsonChunkFramer(8);
        // Exact 8 bytes without CR fits (single chunk and split across chunks)
        assertDeepEqual(boundFramer.push(enc.encode('12345678\n')), {lines: ['12345678'], overflow: false});
        assertDeepEqual(boundFramer.push(enc.encode('1234')), {lines: [], overflow: false});
        assertDeepEqual(boundFramer.push(enc.encode('5678\n')), {lines: ['12345678'], overflow: false});
        // 7 payload bytes + \r = 8 bytes before \n -> fits and trims \r
        assertDeepEqual(boundFramer.push(enc.encode('1234567\r\n')), {lines: ['1234567'], overflow: false});
        // 8 payload bytes + \r = 9 bytes before \n -> must overflow BEFORE trimming \r (single chunk)
        assertDeepEqual(boundFramer.push(enc.encode('12345678\r\n')), {lines: [], overflow: true});
        // 8 payload bytes in chunk 1 + \r\n in chunk 2 -> must overflow BEFORE trimming \r (split chunks)
        assertDeepEqual(boundFramer.push(enc.encode('12345678')), {lines: [], overflow: false});
        assertDeepEqual(boundFramer.push(enc.encode('\r\n')), {lines: [], overflow: true});
        // Valid line followed by an overflowing line in the same chunk returns overflow with empty lines
        assertDeepEqual(boundFramer.push(enc.encode('ok\n123456789\n')), {lines: [], overflow: true});

        // 5. Overflow recovery and reset()
        assertDeepEqual(boundFramer.push(enc.encode('after\n')), {lines: ['after'], overflow: false});
        assertDeepEqual(boundFramer.push(enc.encode('partial')), {lines: [], overflow: false});
        boundFramer.reset();
        assertDeepEqual(boundFramer.push(enc.encode('fresh\n')), {lines: ['fresh'], overflow: false});

        // 6. Plain ArrayLike inputs and invalid/empty input guards
        const arrFramer = new NdjsonChunkFramer(32);
        assertDeepEqual(arrFramer.push(null), {lines: [], overflow: false});
        assertDeepEqual(arrFramer.push(undefined), {lines: [], overflow: false});
        assertDeepEqual(arrFramer.push({}), {lines: [], overflow: false});
        assertDeepEqual(arrFramer.push(new Uint8Array(0)), {lines: [], overflow: false});
        assertDeepEqual(arrFramer.push([0x61, 0x62, 0x0a]), {lines: ['ab'], overflow: false});
        assertDeepEqual(arrFramer.push({length: 4, 0: 0x63, 1: 0x64, 2: 0x0d, 3: 0x0a}), {
            lines: ['cd'],
            overflow: false,
        });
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

    test('touchpad/prefs.js is a thin bridge and stopLiveTest state guard logic remains deterministic', async () => {
        const prefsSrc = await readTextFile('extensions/touchpad/prefs.js');
        assert(
            prefsSrc.includes('fillManagerBridgePreferencesWindow('),
            'touchpad/prefs.js must delegate to fillManagerBridgePreferencesWindow'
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

describe('TouchpadHud chrome & click-through invariants', () => {
    test('registers chrome with trackFullscreen: false and toggles reactivity with visibility', async () => {
        const hudSrc = await readTextFile('extensions/touchpad/ui/touchpadHud.js');

        assert(
            /addChrome\s*\(\s*this\.actor\s*,\s*\{[\s\S]*?trackFullscreen:\s*false/.test(hudSrc),
            'TouchpadHud must pass trackFullscreen: false to Main.layoutManager.addChrome()'
        );
        assert(
            !hudSrc.includes('trackFullscreen: true'),
            'TouchpadHud must never pass trackFullscreen: true to addChrome()'
        );

        assert(
            /this\.actor\s*=\s*new\s+St\.BoxLayout\s*\(\{[\s\S]*?reactive:\s*false[\s\S]*?visible:\s*false/.test(hudSrc),
            'TouchpadHud root actor must initialize with reactive: false and visible: false'
        );

        const showIdx = hudSrc.indexOf('show(layer = 1');
        const hideIdx = hudSrc.indexOf('hide() {');
        assert(showIdx >= 0 && hideIdx > showIdx, 'TouchpadHud must define show() and hide()');

        const showBody = hudSrc.slice(showIdx, hideIdx);
        assert(
            showBody.includes('this.actor.reactive = true;'),
            'TouchpadHud.show() must enable reactivity while HUD is active'
        );

        const updateIdx = hudSrc.indexOf('updateSnapshot(', hideIdx);
        const hideBody = hudSrc.slice(hideIdx, updateIdx > hideIdx ? updateIdx : undefined);
        assert(
            hideBody.includes('this.actor.reactive = false;'),
            'TouchpadHud.hide() must immediately disable reactivity before animating out'
        );
        assert(
            /onStopped:\s*\(\)\s*=>\s*\{[\s\S]*?this\.actor\.hide\(\)/.test(hideBody),
            'TouchpadHud.hide() must use onStopped to guarantee actor.hide() even if interrupted'
        );

        // Part A invariants: rapid re-entry opacity guard, blind-mode skip, and fixed 11 px _levelTrack reservation
        assert(
            /this\._levelTrack\s*=\s*new\s+St\.Widget\s*\(\{[\s\S]*?visible:\s*true[\s\S]*?opacity:\s*0/.test(hudSrc),
            'TouchpadHud._levelTrack must initialize with visible: true and opacity: 0 to reserve its 11 px height'
        );
        assert(
            showBody.includes('const wasVisibleWithOpacity = Boolean(this.actor.visible)') &&
            showBody.includes('this.actor.opacity > 0') &&
            showBody.includes('if (!wasVisibleWithOpacity)'),
            'TouchpadHud.show() must guard opacity/scale reset with wasVisibleWithOpacity to prevent rapid re-entry flicker'
        );
        assert(
            hideBody.includes('this.actor.opacity > 0'),
            'TouchpadHud.hide() must gate fade-out animation on this.actor.opacity > 0 so blind mode hides immediately'
        );
        assert(
            hideBody.includes('this._levelTrack.opacity = 0') && !hideBody.includes('this._levelTrack?.hide()'),
            'TouchpadHud.hide() must zero _levelTrack opacity instead of hiding the actor'
        );
        assert(
            hudSrc.includes('setFallbackNotice(text)'),
            'TouchpadHud must expose setFallbackNotice() for lightweight fallback banner feedback'
        );
    });

    test('modeFeedbackLogic resolves physical fallback reasons, gates notifications on showHud, and stays silent in gesture/auto modes', () => {
        // Gesture mode never fires any fallback banner or notification
        const gestureRes = resolvePhysicalFallbackFeedback({
            inputMode: 'gesture',
            reason: 'permission-denied',
            showHud: false,
        });
        assertEqual(gestureRes.shouldShowBanner, false);
        assertEqual(gestureRes.shouldNotify, false);
        assertEqual(gestureRes.hudFeedback, null);

        // Auto mode stays silent on expected fallback
        const autoRes = resolvePhysicalFallbackFeedback({
            inputMode: 'auto',
            reason: 'no-touchpad',
            showHud: false,
        });
        assertEqual(autoRes.shouldShowBanner, false);
        assertEqual(autoRes.shouldNotify, false);

        // Physical mode with showHud: true -> HUD banner shown, no duplicate system notification
        const physPermHud = resolvePhysicalFallbackFeedback({
            inputMode: 'physical',
            reason: 'permission-denied',
            showHud: true,
        });
        assertEqual(physPermHud.normalizedReason, 'permission-denied');
        assertEqual(physPermHud.shouldShowBanner, true);
        assertEqual(physPermHud.shouldNotify, false);
        assert(physPermHud.bannerText.includes('Permission denied'), 'permission-denied banner must explain cause');
        assertEqual(physPermHud.hudFeedback.valueText, 'Permissions');

        // Physical mode with showHud: false -> requests rate-limited system notification
        const physNoHud = resolvePhysicalFallbackFeedback({
            inputMode: 'physical',
            reason: 'no-touchpad',
            showHud: false,
        });
        assertEqual(physNoHud.normalizedReason, 'no-touchpad');
        assertEqual(physNoHud.shouldShowBanner, true);
        assertEqual(physNoHud.shouldNotify, true);
        assert(physNoHud.notificationBody.includes('Permissions'), 'notification must direct user to Permissions');

        // Aliases & all documented fallback reasons normalize properly
        assertEqual(normalizeFallbackReason('timeout'), 'handshake-timeout');
        assertEqual(normalizeFallbackReason('capture-failed'), 'spawn-failed');
        assertEqual(normalizeFallbackReason('device-disconnected'), 'device-disconnected');
        assertEqual(normalizeFallbackReason('helper-exited'), 'helper-exited');
        assertEqual(normalizeFallbackReason('spawn-failed'), 'spawn-failed');
        assertEqual(normalizeFallbackReason('handshake-timeout'), 'handshake-timeout');
        assertEqual(normalizeFallbackReason('unknown-code'), 'error');
    });
});

describe('Nomon Touchpad - Upgraded Profiles, Ecosystem & Gestures', () => {
    test('ndjsonParser validates optional aspectRatio on probe and status messages', async () => {
        const probeOk = parseHelperMessage(
            '{"type":"probe","foundNodes":2,"accessible":true,"deviceName":"TP","reason":"ok","aspectRatio":1.65}'
        );
        assertEqual(probeOk.aspectRatio, 1.65);

        const statusOk = parseHelperMessage(
            '{"type":"status","layer":1,"deviceName":"TP","aspectRatio":1.72}'
        );
        assertEqual(statusOk.aspectRatio, 1.72);

        const omitted = parseHelperMessage(
            '{"type":"status","layer":1,"deviceName":"TP"}'
        );
        assertEqual(omitted.aspectRatio, undefined);

        assertEqual(parseHelperMessage(
            '{"type":"status","layer":1,"deviceName":"TP","aspectRatio":0.1}'
        ), null);
        assertEqual(parseHelperMessage(
            '{"type":"probe","foundNodes":1,"accessible":true,"deviceName":"TP","reason":"ok","aspectRatio":9.5}'
        ), null);

        const helperSrc = await readTextFile('extensions/touchpad/helpers/evdev_helper.py');
        assert(helperSrc.includes('"aspect_ratio": aspect_ratio'), 'evdev_helper.py must compute aspect_ratio');
        assert(helperSrc.includes('"aspectRatio": session.caps["aspect_ratio"]'), 'evdev_helper.py must emit aspectRatio in status');
    });

    test('touchpadProfileLogic handles Shift layer, browser context, startup layer gating, and HiDPI sizing', () => {
        assertEqual(isBrowserWmClass('org.mozilla.firefox'), true);
        assertEqual(isBrowserWmClass('Chromium'), true);
        assertEqual(isBrowserWmClass('gnome-terminal-server'), false);

        const base = {
            topEdgeAction: 'media-track',
            gridActions: ['mic-mute', 'screenshot'],
            secondaryGridActions: ['inset-tile-left', 'focus-toggle'],
        };

        const shiftOnly = resolveEffectiveSurfaceConfig(base, {shiftActive: true});
        assertDeepEqual(shiftOnly.config.gridActions, ['inset-tile-left', 'focus-toggle']);
        assertEqual(shiftOnly.config.topEdgeAction, 'media-track');
        assertEqual(shiftOnly.contextTag, 'Shift');

        const both = resolveEffectiveSurfaceConfig(base, {
            shiftActive: true,
            focusedWmClass: 'google-chrome',
            contextBrowserTopEdge: true,
        });
        assertEqual(both.config.topEdgeAction, 'browser-tab');
        assertEqual(both.contextTag, 'Shift · Browser');

        assertEqual(resolveStartupHudLayer({inputMode: 'gesture', lastResolvedLayer: 1}), 2);
        assertEqual(resolveStartupHudLayer({inputMode: 'physical', lastResolvedLayer: 2}), 1);
        assertEqual(resolveStartupHudLayer({inputMode: 'auto', lastResolvedLayer: 1}), 1);
        assertEqual(resolveStartupHudLayer({inputMode: 'auto', lastResolvedLayer: null}), 2);

        assertEqual(shouldDeferLayer2Input({inputMode: 'auto', awaitingPhysicalStatus: true}), true);
        assertEqual(shouldDeferLayer2Input({inputMode: 'physical', awaitingPhysicalStatus: true}), true);
        assertEqual(shouldDeferLayer2Input({inputMode: 'gesture', awaitingPhysicalStatus: true}), false);
        assertEqual(shouldDeferLayer2Input({inputMode: 'auto', awaitingPhysicalStatus: false}), false);

        const dims1x = computeHudSurfaceDimensions({aspectRatio: 1.6, scaleFactor: 1, monitorWidth: 1920, monitorHeight: 1080});
        assert(dims1x.width > dims1x.height && dims1x.width >= 280 && dims1x.height >= 180);

        const dimsSmall = computeHudSurfaceDimensions({aspectRatio: 2.2, scaleFactor: 2, monitorWidth: 1024, monitorHeight: 640});
        assert(dimsSmall.width <= Math.floor(1024 * 0.42), 'HUD width must fit within 42% of monitor width');
        assert(dimsSmall.height <= Math.floor(640 * 0.36), 'HUD height must fit within 36% of monitor height');
    });

    test('gestureStateMachine supports autoCloseOnTile, edgeInverts, edgeClickActions, two-finger gestures, and Layer 2 tile browse', () => {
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

        const sm = new GestureStateMachine(layout, {
            sliderSensitivity: 1.0,
            gridTriggerMode: 'tap-or-click',
            oneShotOnRelease: false,
            autoCloseOnTile: true,
            edgeInverts: {right: true},
            edgeClickActions: {right: 'volume-mute'},
            twoFingerAction: 'media-seek',
            layer2SwipeUpAction: 'overview',
        });

        // Inverted right edge drag up -> negative volume delta; should NOT auto-close on release
        sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.95, y: 0.6, major: 0.1, timeMs: 10});
        const drag = sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.95, y: 0.4, major: 0.1, timeMs: 30});
        const dragEvent = drag.events.find(e => e.type === 'continuous');
        assert(Boolean(dragEvent) && dragEvent.action === 'volume' && dragEvent.delta < 0, 'Expected inverted right edge delta < 0');
        const edgeLift = sm.processFrame({touching: false, fingers: 0, clicked: false, palm: false, x: 0.95, y: 0.4, major: 0, timeMs: 60});
        assertEqual(edgeLift.shouldAutoClose, false);

        // Stationary edge click triggers volume-mute and auto-closes on release
        sm.processFrame({touching: true, fingers: 1, clicked: false, palm: false, x: 0.95, y: 0.5, major: 0.1, timeMs: 100});
        const edgeClick = sm.processFrame({touching: true, fingers: 1, clicked: true, palm: false, x: 0.95, y: 0.5, major: 0.1, timeMs: 120});
        assert(edgeClick.events.some(e => e.type === 'grid-activate' && e.action === 'volume-mute'));
        const clickLift = sm.processFrame({touching: false, fingers: 0, clicked: false, palm: false, x: 0.95, y: 0.5, major: 0, timeMs: 140});
        assertEqual(clickLift.shouldAutoClose, true);

        // Physical 2-finger horizontal drag emits continuous media-seek
        sm.processFrame({touching: true, fingers: 2, clicked: false, palm: false, x: 0.4, y: 0.5, major: 0.1, timeMs: 200});
        const seek = sm.processFrame({touching: true, fingers: 2, clicked: false, palm: false, x: 0.5, y: 0.5, major: 0.1, timeMs: 240});
        const seekEvent = seek.events.find(e => e.type === 'continuous' && e.action === 'media-seek');
        assert(Boolean(seekEvent) && seekEvent.delta > 0, 'Expected positive media-seek on 2F right drag');
        sm.processFrame({touching: false, fingers: 0, clicked: false, palm: false, x: 0.5, y: 0.5, major: 0, timeMs: 260});

        // Physical 2-finger close swipe
        sm.updateConfig(layout, {twoFingerAction: 'close'});
        sm.processFrame({touching: true, fingers: 2, clicked: false, palm: false, x: 0.5, y: 0.4, major: 0.1, timeMs: 300});
        const closeSwipe = sm.processFrame({touching: true, fingers: 2, clicked: false, palm: false, x: 0.5, y: 0.55, major: 0.1, timeMs: 340});
        assertEqual(closeSwipe.shouldAutoClose, true);

        // Layer 2 horizontal motion enters tile browsing and click activates hovered tile
        sm.reset();
        const b1 = sm.processGestureMotion(100, 0, 400);
        assertEqual(b1.snapshot.pointerVisible, true);
        assert(b1.snapshot.hoveredTileIndex !== null && b1.snapshot.hoveredTileIndex >= 0, 'Expected Layer 2 browse to hover a tile');
        const hoveredIdx = b1.snapshot.hoveredTileIndex;
        const bClick = sm.processGestureClick(true, 450);
        assert(bClick.events.some(e => e.type === 'grid-activate' && e.tileIndex === hoveredIdx));
        assertEqual(bClick.shouldAutoClose, true);

        // Layer 2 configurable vertical 3F swipe action
        sm.reset();
        sm.processGestureSwipe('begin', 3, 0, 0, 500);
        sm.processGestureSwipe('update', 3, 0, -70, 520);
        const swipeEnd = sm.processGestureSwipe('end', 3, 0, 0, 540);
        assert(swipeEnd.events.some(e => e.type === 'grid-activate' && e.action === 'overview'));
    });

    test('activationLogic registers new edge and Nomon ecosystem actions and handlers expose contracts', async () => {
        assert(EDGE_ACTION_SPECS.some(s => s.id === 'media-seek'));
        assert(EDGE_ACTION_SPECS.some(s => s.id === 'browser-tab'));
        assertEqual(getEdgeActionSpec('browser-tab').kind, 'stepped');
        assertEqual(getEdgeActionSpec('media-seek').kind, 'continuous');

        for (const id of [
            'inset-tile-left', 'inset-tile-right', 'inset-tile-fill',
            'inset-toggle', 'inset-auto-tile',
            'focus-toggle', 'focus-skip', 'clip-toggle', 'island-toggle',
        ]) {
            assert(GRID_ACTION_SPECS.some(s => s.id === id), `Missing grid action spec: ${id}`);
            assertEqual(getGridActionSpec(id).id, id);
        }

        const [ecoSrc, mprisSrc, winSrc, hudSrc, extSrc] = await Promise.all([
            readTextFile('extensions/touchpad/services/actions/nomonEcosystemActions.js'),
            readTextFile('extensions/touchpad/services/actions/mprisActions.js'),
            readTextFile('extensions/touchpad/services/actions/windowShellActions.js'),
            readTextFile('extensions/touchpad/ui/touchpadHud.js'),
            readTextFile('extensions/touchpad/extension.js'),
        ]);

        assert(ecoSrc.includes('org.nomon.Focus') && ecoSrc.includes('org.nomon.Clip'));
        assert(ecoSrc.includes('applyTileSlot') && ecoSrc.includes('toggleFromShortcut'));
        assert(mprisSrc.includes("'media-seek'") && mprisSrc.includes("'Seek'"));
        assert(winSrc.includes("'browser-tab'") && winSrc.includes('buildBrowserTabKeySequence'));
        assert(hudSrc.includes('syncActionStates(') && hudSrc.includes('setSurfaceAspectRatio(') && hudSrc.includes('nomon-touchpad-edge-fill'));
        assert(extSrc.includes('showTouchpadFeedback') && extSrc.includes('shouldDeferLayer2Input'));
    });

    test('QA regressions: ModalSessionService reacquire, Layer 1 timeMs stamping, focus-window sync, prefs Shift parity, and Focus rollback', async () => {
        const [modalSrc, extSrc, prefsSrc, ecoSrc] = await Promise.all([
            readTextFile('extensions/touchpad/services/modalSessionService.js'),
            readTextFile('extensions/touchpad/extension.js'),
            readTextFile('tools/manager/ui/settings/touchpadSettingsPage.js'),
            readTextFile('extensions/touchpad/services/actions/nomonEcosystemActions.js'),
        ]);

        // 1. ModalSessionService keeps session open during transient chord yield & reschedules reacquire cleanly
        assert(
            modalSrc.includes('this._sessionScope !== null && !this._sessionScope.disposed') &&
            modalSrc.includes('this._reacquireTimerId') &&
            modalSrc.includes('!this.isOpen') &&
            modalSrc.includes('if (!this._grab)'),
            'ModalSessionService must track session liveness via _sessionScope, reschedule _reacquireTimerId, and close cleanly if reacquire fails'
        );

        // 2. Layer 1 evdev frames receive monotonic timeMs before processFrame()
        assert(
            extSrc.includes('Number.isFinite(frame?.timeMs) ? frame : {...frame, timeMs: nowMs()}'),
            'Touchpad extension must stamp monotonic timeMs onto Layer 1 frames'
        );

        // 3. Browser top-edge context updates live on focus-window changes while HUD is open
        assert(
            extSrc.includes("notify::focus-window") &&
            extSrc.includes('isBrowserWmClass(getFocusedWindowWmClass())'),
            'Touchpad extension must re-evaluate browser context on focus-window changes'
        );

        // 4. touchpadSettingsPage.js supports Shift layer preview cleanly with zero helper subprocesses
        assert(
            prefsSrc.includes('previewShiftLayer') &&
            prefsSrc.includes("'secondary-grid-actions'"),
            'touchpadSettingsPage.js must support Shift layer preview'
        );

        // 5. nomonEcosystemActions rolls back optimistic focusRunning on D-Bus Toggle error
        assert(
            ecoSrc.includes('const prevRunning = focusRunning;') &&
            ecoSrc.includes('focusRunning = prevRunning;') &&
            ecoSrc.includes('stateUpdatedCallback?.()'),
            'nomonEcosystemActions must roll back optimistic focusRunning and notify UI on D-Bus failure'
        );
    });

    test('AutoModeProbeCache caches negative auto-mode probes, terminates helper, and resets on settings change', async () => {
        const {
            AutoModeProbeCache,
            isNegativeAutoProbeReason,
        } = await import('../extensions/touchpad/services/evdevSubprocessClient.js');

        assertEqual(isNegativeAutoProbeReason('permission-denied'), true);
        assertEqual(isNegativeAutoProbeReason('no-touchpad'), true);
        assertEqual(isNegativeAutoProbeReason('helper-missing'), false);
        assertEqual(isNegativeAutoProbeReason(''), false);

        const cache = new AutoModeProbeCache();
        assertEqual(cache.shouldSkipHelper('auto'), false);

        // Recording permission-denied in auto mode caches and requests helper termination
        const res = cache.recordStatus('auto', {layer: 2, reason: 'permission-denied'});
        assertEqual(res.cachedNegative, true);
        assertEqual(res.shouldTerminateHelper, true);
        assertEqual(cache.negativeReason, 'permission-denied');
        assertEqual(cache.shouldSkipHelper('auto'), true, 'Subsequent auto sessions must skip spawning helper');
        assertEqual(cache.shouldSkipHelper('physical'), false, 'Explicit physical mode must not be skipped by auto cache');

        // Settings change resets negative cache
        cache.reset();
        assertEqual(cache.negativeReason, null);
        assertEqual(cache.shouldSkipHelper('auto'), false);

        // no-touchpad is also cached; reaching layer 1 clears any cached negative state
        const res2 = cache.recordStatus('auto', {layer: 2, reason: 'no-touchpad'});
        assertEqual(res2.cachedNegative, true);
        assertEqual(cache.shouldSkipHelper('auto'), true);
        cache.recordStatus('auto', {layer: 1, reason: ''});
        assertEqual(cache.shouldSkipHelper('auto'), false);

        // Verify extension.js and modalSessionService.js hot-path caching & deadline idle timer wiring
        const [extSrc, modalSrc] = await Promise.all([
            readTextFile('extensions/touchpad/extension.js'),
            readTextFile('extensions/touchpad/services/modalSessionService.js'),
        ]);
        assert(extSrc.includes('AutoModeProbeCache') && extSrc.includes('terminateHelper()'),
            'extension.js must wire AutoModeProbeCache and terminateHelper() on negative auto probe');
        assert(extSrc.includes('this._cachedSettings') && extSrc.includes('this._autoProbeCache?.reset()'),
            'extension.js must cache hot-path GSettings and reset probe cache in watchSettings');
        assert(modalSrc.includes('this._lastActivityMs') && modalSrc.includes('_scheduleIdleCheck('),
            'modalSessionService.js must use monotonic timestamp deadline instead of tearing down timers per event');
        assert(modalSrc.includes('changed::${IDLE_TIMEOUT_KEY}') && modalSrc.includes('changed::natural-scroll'),
            'modalSessionService.js must cache idle-timeout-seconds and natural-scroll GSettings');
    });

    test('audioActions throttles stream.push_volume() with leading+trailing flush during 250 Hz drags', async () => {
        const {
            createAudioActions,
            VOLUME_PUSH_INTERVAL_MS,
        } = await import('../extensions/touchpad/services/actions/audioActions.js');

        let now = 1000;
        let nextTimerId = 1;
        const timers = new Map();
        const pushLog = [];
        const mockControl = {
            get_vol_max_norm: () => 65536,
        };
        const mockStream = {
            volume: 32768,
            is_muted: false,
            push_volume() {
                pushLog.push({time: now, volume: this.volume});
            },
            change_is_muted(v) {
                this.is_muted = v;
            },
        };

        const actions = createAudioActions({
            getMixerStream: kind => (kind === 'sink' ? {control: mockControl, stream: mockStream} : {control: null, stream: null}),
            nowMs: () => now,
            scheduleTimeout: (ms, cb) => {
                const id = nextTimerId++;
                timers.set(id, {due: now + ms, cb});
                return id;
            },
            removeSource: id => {
                timers.delete(id);
            },
            pushIntervalMs: VOLUME_PUSH_INTERVAL_MS,
        });

        // Simulate 10 continuous volume drag updates at 4ms intervals (250 Hz, 36ms total < 40ms interval)
        let lastFeedback = null;
        for (let i = 0; i < 10; i++) {
            now = 1000 + i * 4;
            lastFeedback = actions.executeContinuous('volume', 0.01);
        }

        // Only the leading call pushed immediately; stream.volume and HUD feedback updated every tick
        assertEqual(pushLog.length, 1, '250 Hz burst within 40ms must only push once immediately');
        assertEqual(timers.size, 1, 'Trailing flush timer must be scheduled for final volume');
        assert(lastFeedback && lastFeedback.label === 'Volume' && lastFeedback.level > 0.5);

        const finalVolume = mockStream.volume;
        // Advance to trailing flush deadline and fire callback
        const [timerId, timerEntry] = [...timers.entries()][0];
        now = timerEntry.due;
        timers.delete(timerId);
        timerEntry.cb();
        assertEqual(pushLog.length, 2, 'Trailing flush must push the final volume exactly once');
        assertEqual(pushLog[1].volume, finalVolume, 'Trailing flush must commit the exact final volume');

        // Trigger another throttled drag and verify dispose() cancels pending timer cleanly
        now += 4;
        actions.executeContinuous('volume', 0.01);
        assertEqual(timers.size, 1);
        actions.dispose();
        assertEqual(timers.size, 0, 'dispose() must cancel pending trailing volume flush timers');
    });

    test('MprisPlayerCache caches players via D-Bus signals, coalesces Seek calls, and cleans up on dispose', async () => {
        const {MprisPlayerCache} = await import('../extensions/touchpad/services/mprisPlayerCache.js');

        class MockDBusConnection {
            constructor() {
                this._nextSubId = 1;
                this.subscriptions = new Map();
                this.unsubscribedIds = [];
                this.calls = [];
                this._responder = null;
            }

            setResponder(fn) {
                this._responder = fn;
            }

            signal_subscribe(sender, interfaceName, member, objectPath, arg0, flags, callback) {
                const id = this._nextSubId++;
                this.subscriptions.set(id, {id, sender, interfaceName, member, objectPath, arg0, flags, callback});
                return id;
            }

            signal_unsubscribe(id) {
                this.unsubscribedIds.push(id);
                this.subscriptions.delete(id);
            }

            call(busName, objectPath, interfaceName, methodName, parameters, replyType, flags, timeout, cancellable, callback) {
                const record = {busName, objectPath, interfaceName, methodName, parameters, replyType, flags, timeout, cancellable};
                this.calls.push(record);

                const outcome = this._responder?.(record);
                if (!outcome || outcome.manual)
                    return;

                const deliver = () => {
                    callback?.(this, {result: outcome.result, error: outcome.error, cancellable});
                };

                if (outcome.delayMs > 0) {
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, outcome.delayMs, () => {
                        deliver();
                        return GLib.SOURCE_REMOVE;
                    });
                } else {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        deliver();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }

            call_finish(res) {
                if (res.cancellable?.is_cancelled())
                    throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Cancelled'});
                if (res.error)
                    throw res.error;
                return res.result;
            }

            emitSignal(predicate, params) {
                for (const sub of this.subscriptions.values()) {
                    if (predicate(sub))
                        sub.callback(this, sub.sender, sub.objectPath, sub.interfaceName, sub.member, params);
                }
            }
        }

        const bus = new MockDBusConnection();
        const players = [
            'org.mpris.MediaPlayer2.vlc',
            'org.mpris.MediaPlayer2.spotify',
            'org.mpris.MediaPlayer2.firefox',
        ];
        const statuses = new Map([
            ['org.mpris.MediaPlayer2.vlc', 'Paused'],
            ['org.mpris.MediaPlayer2.spotify', 'Playing'],
            ['org.mpris.MediaPlayer2.firefox', 'Paused'],
        ]);

        bus.setResponder(rec => {
            if (rec.methodName === 'ListNames')
                return {result: new GLib.Variant('(as)', [players])};
            if (rec.interfaceName === 'org.freedesktop.DBus.Properties' && rec.methodName === 'Get') {
                const status = statuses.get(rec.busName) ?? 'Stopped';
                return {result: new GLib.Variant('(v)', [new GLib.Variant('s', status)])};
            }
            return {result: new GLib.Variant('()', [])};
        });

        const tracker = new ResourceTracker();
        const cache = new MprisPlayerCache({tracker, bus, seekThrottleMs: 20});

        // Lazy initialization: no subscriptions or calls until first media command
        assertEqual(bus.subscriptions.size, 0, 'Must not subscribe before first media command');
        assertEqual(bus.calls.length, 0);

        // 5 sequential commands with 3 players -> ListNames called once, PlaybackStatus not repeated
        for (const method of ['PlayPause', 'Next', 'Previous', 'PlayPause', 'Next'])
            assertEqual(await cache.invoke(method), true);

        const listNameCalls = bus.calls.filter(c => c.methodName === 'ListNames');
        const statusCalls = bus.calls.filter(c => c.interfaceName === 'org.freedesktop.DBus.Properties');
        const actionCalls = bus.calls.filter(c => c.interfaceName === 'org.mpris.MediaPlayer2.Player');
        assertEqual(listNameCalls.length, 1, 'ListNames must be called once across 5 commands');
        assertEqual(statusCalls.length, 3, 'PlaybackStatus must only be fetched once per player on discovery');
        assertEqual(actionCalls.length, 5);
        assert(actionCalls.every(c => c.busName === 'org.mpris.MediaPlayer2.spotify'),
            'Must target the first Playing player (spotify)');

        // PropertiesChanged updates active Playing target without extra ListNames/Get calls
        bus.emitSignal(
            s => s.member === 'PropertiesChanged' && s.sender === 'org.mpris.MediaPlayer2.spotify',
            new GLib.Variant('(sa{sv}as)', ['org.mpris.MediaPlayer2.Player', {PlaybackStatus: new GLib.Variant('s', 'Paused')}, []])
        );
        // None playing -> falls back to first player in list (vlc)
        assertEqual(cache.selectTargetPlayer(), 'org.mpris.MediaPlayer2.vlc');

        bus.emitSignal(
            s => s.member === 'PropertiesChanged' && s.sender === 'org.mpris.MediaPlayer2.firefox',
            new GLib.Variant('(sa{sv}as)', ['org.mpris.MediaPlayer2.Player', {PlaybackStatus: new GLib.Variant('s', 'Playing')}, []])
        );
        assertEqual(cache.selectTargetPlayer(), 'org.mpris.MediaPlayer2.firefox');

        // NameOwnerChanged removes firefox -> falls back to first remaining player (vlc)
        bus.emitSignal(
            s => s.member === 'NameOwnerChanged',
            new GLib.Variant('(sss)', ['org.mpris.MediaPlayer2.firefox', ':1.99', ''])
        );
        assertEqual(cache.selectTargetPlayer(), 'org.mpris.MediaPlayer2.vlc');

        // Single-flight Seek coalescing: slow first Seek blocks overlapping Seek and coalesces pending offsets
        let inFlightSeeks = 0;
        let maxConcurrentSeeks = 0;
        const seekOffsets = [];
        bus.setResponder(rec => {
            if (rec.methodName === 'Seek') {
                inFlightSeeks++;
                if (inFlightSeeks > maxConcurrentSeeks)
                    maxConcurrentSeeks = inFlightSeeks;
                seekOffsets.push(rec.parameters.deepUnpack()[0]);
                return {
                    delayMs: 50,
                    result: new GLib.Variant('()', []),
                };
            }
            if (rec.methodName === 'ListNames')
                return {result: new GLib.Variant('(as)', [players])};
            return {result: new GLib.Variant('()', [])};
        });

        // Wrap call_finish to decrement inFlightSeeks when Seek completes
        const origFinish = bus.call_finish.bind(bus);
        bus.call_finish = res => {
            if (inFlightSeeks > 0)
                inFlightSeeks--;
            return origFinish(res);
        };

        cache.queueSeek(1_000_000);
        await sleep(25);
        cache.queueSeek(2_000_000);
        await sleep(10);
        cache.queueSeek(3_000_000);
        await sleep(140);

        assertEqual(maxConcurrentSeeks, 1, 'Seek calls must never overlap in flight');
        assertDeepEqual(seekOffsets, [1_000_000, 5_000_000],
            'Pending Seek deltas accumulated during in-flight Seek must coalesce into one follow-up call');

        // dispose() unsubscribes all D-Bus signals cleanly
        const activeSubCount = bus.subscriptions.size;
        assert(activeSubCount >= 2, 'Expected NameOwnerChanged + player PropertiesChanged subscriptions');
        tracker.dispose();
        assertEqual(bus.subscriptions.size, 0, 'dispose() must unsubscribe all D-Bus signals');
        assert(bus.unsubscribedIds.length >= activeSubCount);
    });

    test('touchpadSettingsPage.js uses safe Cairo xBearing fallback in schematic draw callback', async () => {
        const prefsSrc = await readTextFile('tools/manager/ui/settings/touchpadSettingsPage.js');

        // Both edge and tile Cairo label positions must use xBearing ?? x_bearing ?? 0
        const bearingMatches = prefsSrc.match(/ext\.xBearing \?\? ext\.x_bearing \?\? 0/g) ?? [];
        assertEqual(bearingMatches.length, 2, 'touchpadSettingsPage.js must use ext.xBearing ?? ext.x_bearing ?? 0 for both edge and tile labels');
        assert(!/-\s*ext\.x_bearing\b/.test(prefsSrc), 'touchpadSettingsPage.js must not subtract raw ext.x_bearing directly');
        assert(!/EvdevSubprocessClient/.test(prefsSrc), 'touchpadSettingsPage.js must not spawn helper subprocesses');
    });

    test('modalSessionService.js resolves default seat safely for GNOME Shell 50/51 pointer warping', async () => {
        const modalSrc = await readTextFile('extensions/touchpad/services/modalSessionService.js');

        assert(
            modalSrc.includes('function resolveDefaultSeat()') &&
            modalSrc.includes('global.stage?.get_context?.()?.get_backend?.()?.get_default_seat?.()') &&
            modalSrc.includes('Clutter.get_default_backend?.()?.get_default_seat?.()'),
            'modalSessionService.js must resolve seat via global.stage context/backend with Clutter fallback'
        );

        const modalCode = modalSrc
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/[^\n]*/g, '');
        const backendRefs = modalCode.match(/Clutter\.get_default_backend/g) ?? [];
        assertEqual(backendRefs.length, 1, 'Only the fallback inside resolveDefaultSeat() may reference Clutter.get_default_backend');

        const seatCalls = modalSrc.match(/resolveDefaultSeat\(\)/g) ?? [];
        assert(seatCalls.length >= 3, 'All pointer warp and virtual keyboard call sites must use resolveDefaultSeat()');
    });

    test('touchpadHud.js applies monitor geometry_scale, syncs on monitors-changed, and positions/initializes layer before show', async () => {
        const [hudSrc, extSrc] = await Promise.all([
            readTextFile('extensions/touchpad/ui/touchpadHud.js'),
            readTextFile('extensions/touchpad/extension.js'),
        ]);

        assert(
            hudSrc.includes('monitor.geometry_scale') &&
            hudSrc.includes('St.ThemeContext?.get_for_stage?.(global.stage)'),
            'TouchpadHud must prefer monitor.geometry_scale and fall back to St.ThemeContext scale_factor'
        );
        assert(
            hudSrc.includes("'monitors-changed'") && hudSrc.includes('_syncMonitorGeometry()'),
            'TouchpadHud must subscribe to Main.layoutManager monitors-changed to re-sync geometry'
        );
        assert(
            hudSrc.includes('this._layer = 1;') && hudSrc.includes('setLayer(layer = 1)'),
            'TouchpadHud must initialize in Layer 1 and expose setLayer()'
        );
        assert(
            extSrc.includes('this._hud.setLayer(this._layer);'),
            'extension.js must initialize HUD layer before rebuilding layout on session open'
        );

        const showIdx = hudSrc.indexOf('show(layer = 1');
        const hideIdx = hudSrc.indexOf('hide() {');
        const showBody = hudSrc.slice(showIdx, hideIdx);
        const posIdx = showBody.indexOf('this._positionOnMonitor();');
        const actorShowIdx = showBody.indexOf('this.actor.show();');
        assert(posIdx >= 0 && actorShowIdx > posIdx,
            'TouchpadHud.show() must compute monitor position before calling this.actor.show() to prevent open jump');
    });

    test('evdev_helper.py throttles continuous 250 Hz SYN_REPORT moves to ~60 Hz while emitting touch/click transitions immediately', async () => {
        const script = [
            'import importlib.util, json',
            'spec = importlib.util.spec_from_file_location("evdev_helper", "extensions/touchpad/helpers/evdev_helper.py")',
            'mod = importlib.util.module_from_spec(spec)',
            'spec.loader.exec_module(mod)',
            'now = [1.0]',
            'caps = {"name": "TestTP", "use_mt": True, "mt_protocol_b": True, "has_mt_slot": True, "has_mt_tracking": True, "has_mt_tool_type": True, "has_mt_major": False, "slot_min": 0, "num_slots": 2, "x_min": 0, "x_max": 1000, "y_min": 0, "y_max": 1000, "major_min": 0, "major_max": 0, "aspect_ratio": 1.6}',
            'sess = mod.TouchpadSession(None, caps, clock=lambda: now[0])',
            'emitted = []',
            'emit = lambda f: emitted.append((round(now[0], 4), f))',
            '# Touch down at t=1.000 -> immediate',
            'sess.process_event(mod.EV_ABS, mod.ABS_MT_TRACKING_ID, 1, emit)',
            'sess.process_event(mod.EV_ABS, mod.ABS_MT_POSITION_X, 100, emit)',
            'sess.process_event(mod.EV_ABS, mod.ABS_MT_POSITION_Y, 500, emit)',
            'sess.process_event(mod.EV_KEY, mod.BTN_TOUCH, 1, emit)',
            'sess.process_event(mod.EV_SYN, mod.SYN_REPORT, 0, emit)',
            '# 10 continuous moves at 4ms (250 Hz): t=1.004 .. 1.040',
            'for i in range(1, 11):',
            '    now[0] = 1.0 + i * 0.004',
            '    sess.process_event(mod.EV_ABS, mod.ABS_MT_POSITION_X, 100 + i * 50, emit)',
            '    sess.process_event(mod.EV_SYN, mod.SYN_REPORT, 0, emit)',
            'count_after_burst = len(emitted)',
            'timeout_before_flush = sess.pending_timeout()',
            '# Advance past throttle interval and flush final resting coordinate',
            'now[0] = 1.050',
            'sess.flush_pending(emit)',
            'count_after_flush = len(emitted)',
            '# Click press 2ms later -> immediate bypass of throttle',
            'now[0] = 1.052',
            'sess.process_event(mod.EV_KEY, mod.BTN_LEFT, 1, emit)',
            'sess.process_event(mod.EV_SYN, mod.SYN_REPORT, 0, emit)',
            '# Touch up 2ms later -> immediate bypass of throttle',
            'now[0] = 1.054',
            'sess.process_event(mod.EV_KEY, mod.BTN_LEFT, 0, emit)',
            'sess.process_event(mod.EV_KEY, mod.BTN_TOUCH, 0, emit)',
            'sess.process_event(mod.EV_ABS, mod.ABS_MT_TRACKING_ID, -1, emit)',
            'sess.process_event(mod.EV_SYN, mod.SYN_REPORT, 0, emit)',
            'print(json.dumps({"count_after_burst": count_after_burst, "timeout_before_flush": timeout_before_flush, "count_after_flush": count_after_flush, "total": len(emitted), "last_flush_x": emitted[count_after_flush - 1][1]["x"], "click_frame": emitted[-2][1]["clicked"], "up_touching": emitted[-1][1]["touching"]}))',
        ].join('\n');

        const result = await execCommand(['python3', '-I', '-u', '-B', '-c', script], {timeoutMs: 10000});
        assertEqual(result.exitStatus, 0, `evdev_helper behavioral check failed: ${result.stderr}`);
        const data = JSON.parse(result.stdout.trim());

        // Touch-down (1) + moves at +16ms and +32ms (2) = 3 frames during a 10-event 250 Hz burst
        assertEqual(data.count_after_burst, 3, '250 Hz 40ms burst must throttle continuous moves to ~60 Hz');
        assert(data.timeout_before_flush > 0 && data.timeout_before_flush <= 0.016,
            'Pending throttled move must report remaining select timeout');
        assertEqual(data.count_after_flush, 4, 'Trailing resting move must flush after throttle interval');
        assertEqual(data.last_flush_x, 0.6, 'Trailing flush must deliver the exact final resting x coordinate');
        assertEqual(data.click_frame, true, 'Click transition must emit immediately without waiting for move throttle');
        assertEqual(data.up_touching, false, 'Touch-up transition must emit immediately without waiting for move throttle');
        assertEqual(data.total, 6);
    });

    test('gestureStateMachine differentiates 3/4-finger vertical swipes and resets on cancel', () => {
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

        const sm = new GestureStateMachine(layout, {
            layer2SwipeUpAction: 'media-play-pause',
            layer2SwipeDownAction: 'volume-mute',
            layer2FourFingerSwipeUpAction: 'overview',
            layer2FourFingerSwipeDownAction: 'lock-screen',
        });

        // 3-finger swipe up -> layer2SwipeUpAction
        sm.processGestureSwipe('begin', 3, 0, 0, 100);
        sm.processGestureSwipe('update', 3, 0, -70, 120);
        const res3Up = sm.processGestureSwipe('end', 3, 0, 0, 140);
        assert(res3Up.events.some(e => e.type === 'grid-activate' && e.tileIndex === -1 && e.action === 'media-play-pause'),
            'Expected 3F swipe up to dispatch layer2SwipeUpAction');
        assert(res3Up.events.some(e => e.type === 'interaction'));

        // 3-finger swipe down -> layer2SwipeDownAction
        sm.processGestureSwipe('begin', 3, 0, 0, 200);
        sm.processGestureSwipe('update', 3, 0, 65, 220);
        const res3Down = sm.processGestureSwipe('end', 3, 0, 0, 240);
        assert(res3Down.events.some(e => e.type === 'grid-activate' && e.tileIndex === -1 && e.action === 'volume-mute'),
            'Expected 3F swipe down to dispatch layer2SwipeDownAction');
        assert(res3Down.events.some(e => e.type === 'interaction'));

        // 4-finger swipe up -> layer2FourFingerSwipeUpAction
        sm.processGestureSwipe('begin', 4, 0, 0, 300);
        sm.processGestureSwipe('update', 4, 0, -80, 320);
        const res4Up = sm.processGestureSwipe('end', 4, 0, 0, 340);
        assert(res4Up.events.some(e => e.type === 'grid-activate' && e.tileIndex === -1 && e.action === 'overview'),
            'Expected 4F swipe up to dispatch layer2FourFingerSwipeUpAction');
        assert(res4Up.events.some(e => e.type === 'interaction'));

        // 4-finger swipe down -> layer2FourFingerSwipeDownAction
        sm.processGestureSwipe('begin', 4, 0, 0, 400);
        sm.processGestureSwipe('update', 4, 0, 75, 420);
        const res4Down = sm.processGestureSwipe('end', 4, 0, 0, 440);
        assert(res4Down.events.some(e => e.type === 'grid-activate' && e.tileIndex === -1 && e.action === 'lock-screen'),
            'Expected 4F swipe down to dispatch layer2FourFingerSwipeDownAction');
        assert(res4Down.events.some(e => e.type === 'interaction'));

        // Below vertical threshold emits nothing
        sm.processGestureSwipe('begin', 3, 0, 0, 500);
        sm.processGestureSwipe('update', 3, 0, -30, 520);
        const resShort = sm.processGestureSwipe('end', 3, 0, 0, 540);
        assertEqual(resShort.events.length, 0, 'Short swipe below threshold must not emit events');

        // Cancel clears accumulated vertical delta
        sm.processGestureSwipe('begin', 4, 0, 0, 600);
        sm.processGestureSwipe('update', 4, 0, -90, 620);
        const resCancel = sm.processGestureSwipe('cancel', 4, 0, 0, 640);
        assertEqual(resCancel.events.length, 0);
        const resAfterCancel = sm.processGestureSwipe('end', 4, 0, 0, 660);
        assertEqual(resAfterCancel.events.length, 0, 'End after cancel must not fire stale swipe');

        // Unbound ('none') action emits nothing
        sm.updateConfig(layout, {layer2SwipeDownAction: 'none'});
        sm.processGestureSwipe('begin', 3, 0, 0, 700);
        sm.processGestureSwipe('update', 3, 0, 80, 720);
        const resNone = sm.processGestureSwipe('end', 3, 0, 0, 740);
        assertEqual(resNone.events.length, 0, 'Unbound swipe direction must not emit events');
    });

    test('gestureStateMachine processGesturePinch enforces thresholds, single-trigger hysteresis, and end/cancel resets', () => {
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

        const sm = new GestureStateMachine(layout, {
            layer2PinchInAction: 'overview',
            layer2PinchOutAction: 'screenshot',
        });

        // Begin + sub-threshold updates emit nothing
        assertEqual(sm.processGesturePinch('begin', 2, 1.0, 100).events.length, 0);
        assertEqual(sm.processGesturePinch('update', 2, 0.85, 110).events.length, 0);
        assertEqual(sm.processGesturePinch('update', 2, 1.20, 120).events.length, 0);
        assertEqual(sm.processGesturePinch('update', 2, 0, 125).events.length, 0, 'Non-positive scale must not trigger pinch-in');
        assertEqual(sm.processGesturePinch('update', 2, NaN, 126).events.length, 0, 'NaN scale must not trigger pinch');

        // Crossing pinch-in threshold (<= 0.78) triggers exactly once per gesture
        const pinchIn = sm.processGesturePinch('update', 2, 0.78, 130);
        assert(pinchIn.events.some(e => e.type === 'grid-activate' && e.tileIndex === -1 && e.action === 'overview'),
            'Expected pinch-in at scale <= 0.78 to dispatch layer2PinchInAction');
        assert(pinchIn.events.some(e => e.type === 'interaction'));

        // Further updates within the same gesture are suppressed by single-trigger guard
        assertEqual(sm.processGesturePinch('update', 2, 0.60, 140).events.length, 0,
            'Subsequent pinch-in update in same gesture must not re-trigger');
        assertEqual(sm.processGesturePinch('update', 2, 1.40, 150).events.length, 0,
            'Opposite threshold in same already-triggered gesture must not re-trigger');

        // End resets state so a new gesture can trigger pinch-out (>= 1.25)
        assertEqual(sm.processGesturePinch('end', 2, 0.60, 160).events.length, 0);
        assertEqual(sm.processGesturePinch('begin', 2, 1.0, 200).events.length, 0);
        const pinchOut = sm.processGesturePinch('update', 2, 1.25, 220);
        assert(pinchOut.events.some(e => e.type === 'grid-activate' && e.tileIndex === -1 && e.action === 'screenshot'),
            'Expected pinch-out at scale >= 1.25 to dispatch layer2PinchOutAction');
        assert(pinchOut.events.some(e => e.type === 'interaction'));
        assertEqual(sm.processGesturePinch('update', 2, 1.50, 240).events.length, 0,
            'Subsequent pinch-out update in same gesture must not re-trigger');

        // Cancel resets state cleanly for the next gesture
        assertEqual(sm.processGesturePinch('cancel', 2, 1.50, 260).events.length, 0);
        const afterCancel = sm.processGesturePinch('update', 2, 0.72, 300);
        assert(afterCancel.events.some(e => e.type === 'grid-activate' && e.action === 'overview'),
            'Pinch after cancel reset must trigger cleanly');
        sm.processGesturePinch('end', 2, 0.72, 320);

        // Unbound ('none') pinch action emits no events
        sm.updateConfig(layout, {layer2PinchInAction: 'none', layer2PinchOutAction: 'none'});
        sm.processGesturePinch('begin', 2, 1.0, 400);
        assertEqual(sm.processGesturePinch('update', 2, 0.65, 420).events.length, 0);
        sm.processGesturePinch('end', 2, 0.65, 440);
    });

    test('ModalSessionService captures TOUCHPAD_PINCH and schema, extension, and prefs wire all 6 gesture actions', async () => {
        const [modalSrc, schemaSrc, extSrc, prefsSrc] = await Promise.all([
            readTextFile('extensions/touchpad/services/modalSessionService.js'),
            readTextFile('extensions/touchpad/schemas/org.gnome.shell.extensions.nomon-touchpad.gschema.xml'),
            readTextFile('extensions/touchpad/extension.js'),
            readTextFile('tools/manager/ui/settings/touchpadSettingsPage.js'),
        ]);

        // 1. ModalSessionService TOUCHPAD_PINCH forwarding and ResourceTracker cleanup
        assert(
            modalSrc.includes('onLayer2Pinch = null') &&
            modalSrc.includes('this._onLayer2Pinch = onLayer2Pinch;') &&
            modalSrc.includes('this._onLayer2Pinch = null;'),
            'ModalSessionService must accept onLayer2Pinch and clear it in ResourceTracker cleanup'
        );
        assert(
            modalSrc.includes('case Clutter.EventType.TOUCHPAD_PINCH:') &&
            modalSrc.includes('return handlePinch(event);') &&
            modalSrc.includes('event.get_touchpad_gesture_finger_count?.() ?? 2') &&
            modalSrc.includes('event.get_gesture_pinch_scale?.()') &&
            modalSrc.includes('this._onLayer2Pinch?.(phase, fingers, scale, event.get_time?.() ?? 0)'),
            'ModalSessionService must handle Clutter.EventType.TOUCHPAD_PINCH and forward phase, fingers, scale, and time'
        );

        // Behavioral verification mirroring ModalSessionService handlePinch dispatch
        const pinchCalls = [];
        let idleResets = 0;
        const mapPhase = p => ({0: 'begin', 1: 'update', 2: 'end', 3: 'cancel'}[p] ?? 'update');
        const dispatchPinchEvent = (event, onLayer2Pinch) => {
            if (event.type?.() !== 'TOUCHPAD_PINCH')
                return 'PROPAGATE';
            const phase = mapPhase(event.get_gesture_phase?.());
            const fingers = event.get_touchpad_gesture_finger_count?.() ?? 2;
            const rawScale = event.get_gesture_pinch_scale?.();
            const scale = Number.isFinite(rawScale) ? rawScale : 1.0;
            idleResets++;
            onLayer2Pinch?.(phase, fingers, scale, event.get_time?.() ?? 0);
            return 'STOP';
        };
        const stopResult = dispatchPinchEvent({
            type: () => 'TOUCHPAD_PINCH',
            get_gesture_phase: () => 1,
            get_touchpad_gesture_finger_count: () => 2,
            get_gesture_pinch_scale: () => 0.74,
            get_time: () => 9001,
        }, (phase, fingers, scale, time) => pinchCalls.push({phase, fingers, scale, time}));
        assertEqual(stopResult, 'STOP');
        assertEqual(idleResets, 1);
        assertDeepEqual(pinchCalls, [{phase: 'update', fingers: 2, scale: 0.74, time: 9001}]);

        // 2. GSettings schema preserves layer2-swipe-up-action default and defines 5 new keys with default 'none'
        assert(
            /<key name="layer2-swipe-up-action" type="s">\s*<default>'media-play-pause'<\/default>/.test(schemaSrc),
            'Schema must preserve layer2-swipe-up-action default media-play-pause'
        );
        const newKeys = [
            'layer2-swipe-down-action',
            'layer2-four-finger-swipe-up-action',
            'layer2-four-finger-swipe-down-action',
            'layer2-pinch-in-action',
            'layer2-pinch-out-action',
        ];
        for (const key of newKeys) {
            const keyPattern = new RegExp(`<key name="${key}" type="s">\\s*<default>'none'</default>`);
            assert(keyPattern.test(schemaSrc), `Schema missing key ${key} with default 'none'`);
            assert(extSrc.includes(`'${key}'`), `extension.js must reference ${key}`);
            assert(prefsSrc.includes(`'${key}'`), `prefs.js must reference ${key}`);
        }

        // 3. extension.js wires onLayer2Pinch into processGesturePinch -> dispatchEvents
        assert(
            extSrc.includes('onLayer2Pinch: (phase, fingers, scale, timeMs) =>') &&
            extSrc.includes('this._gesture.processGesturePinch(phase, fingers, scale, timeMs)'),
            'extension.js must wire onLayer2Pinch to processGesturePinch()'
        );

        // 4. touchpadSettingsPage.js exposes all 6 gesture rows using GRID_ACTION_OPTIONS
        assert(
            prefsSrc.includes('LAYER2_GESTURE_ROWS') &&
            prefsSrc.includes('GRID_ACTION_OPTIONS'),
            'touchpadSettingsPage.js must expose all gesture matrix controls using GRID_ACTION_OPTIONS'
        );
    });

    test('event-driven dispatchGestureEvents skips syncActionStates on empty motion frames and short-circuits when showHud is false', () => {
        let lastFeedback = null;
        let lastHoveredZoneKey = null;
        let showHud = true;
        let modalOpen = true;
        let interactionCount = 0;
        let idleResetCount = 0;
        const islandFeedbacks = [];
        const snapshotCalls = [];
        const syncActionCalls = [];
        const getStateCalls = [];
        const executed = [];

        const context = {
            actions: {
                executeContinuous: (action, delta) => {
                    executed.push({type: 'continuous', action, delta});
                    return {label: 'Volume', valueText: '60%', level: 0.6, iconName: 'audio-volume-medium-symbolic'};
                },
                executeStep: (action, step) => {
                    executed.push({type: 'step', action, step});
                    return {label: 'Workspace', valueText: '2 / 4', level: 0.33, iconName: 'preferences-desktop-workspaces-symbolic'};
                },
                executeTile: action => {
                    executed.push({type: 'grid-activate', action});
                    return {label: 'Do Not Disturb', valueText: 'On', iconName: 'notifications-disabled-symbolic'};
                },
                getActionState: action => {
                    getStateCalls.push(action);
                    return {label: action, valueText: 'Live', level: 0.5, active: true, iconName: 'test-symbolic'};
                },
            },
            getLastFeedback: () => lastFeedback,
            setLastFeedback: value => {
                lastFeedback = value;
            },
            getLastHoveredZoneKey: () => lastHoveredZoneKey,
            setLastHoveredZoneKey: value => {
                lastHoveredZoneKey = value;
            },
            isModalOpen: () => modalOpen,
            isShowHudEnabled: () => showHud,
            onTouchInteraction: () => {
                interactionCount++;
            },
            resetIdleTimer: () => {
                idleResetCount++;
            },
            forwardFeedbackToIsland: fb => {
                islandFeedbacks.push(fb);
            },
            updateHudSnapshot: (snap, fb) => {
                snapshotCalls.push({snap, fb});
            },
            syncHudActionStates: ids => {
                syncActionCalls.push([...ids]);
            },
            closeSession: () => {
                modalOpen = false;
            },
        };

        // 1. Empty-event motion frames with no active zone never call getActionState or syncHudActionStates
        dispatchGestureEvents([], {activeZoneKind: null, activeAction: null}, context, false);
        dispatchGestureEvents([], {activeZoneKind: null, activeAction: null}, context, false);
        assertEqual(getStateCalls.length, 0, 'Empty motion frames without active zone must not call getActionState');
        assertEqual(syncActionCalls.length, 0, 'Empty motion frames must not call syncHudActionStates');
        assertEqual(snapshotCalls.length, 2);

        // 2. Hovering into a zone queries getActionState once on entry, then 0 times on subsequent empty motion frames
        const tileSnap = {activeZoneKind: 'grid', hoveredTileIndex: 2, activeAction: 'dnd-toggle'};
        dispatchGestureEvents([], tileSnap, context, false);
        dispatchGestureEvents([], tileSnap, context, false);
        dispatchGestureEvents([], tileSnap, context, false);
        assertEqual(getStateCalls.length, 1, 'Staying hovered in the same zone must not re-query getActionState per frame');
        assertEqual(syncActionCalls.length, 0, 'Hover-only motion frames must never call syncHudActionStates');

        // 3. Triggering continuous, step, and grid-activate events invokes targeted syncHudActionStates
        dispatchGestureEvents(
            [{type: 'continuous', action: 'volume', delta: 0.05}],
            {activeZoneKind: 'edge', activeEdge: 'right', activeAction: 'volume'},
            context,
            false
        );
        dispatchGestureEvents(
            [{type: 'step', action: 'workspace', step: 1}],
            {activeZoneKind: 'edge', activeEdge: 'bottom', activeAction: 'workspace'},
            context,
            false
        );
        dispatchGestureEvents(
            [{type: 'grid-activate', action: 'dnd-toggle'}],
            tileSnap,
            context,
            false
        );
        assertDeepEqual(syncActionCalls, [['volume'], ['workspace'], ['dnd-toggle']]);
        assertDeepEqual(expandRelatedActionIds(['volume']), ['volume', 'volume-mute']);
        assertDeepEqual(expandRelatedActionIds(['mic-mute']), ['mic-mute', 'mic-volume']);
        assertEqual(interactionCount, 3);
        assertEqual(idleResetCount, 3);

        // 4. With showHud: false, actions execute and forward to Island, while HUD snapshot/state sync short-circuit
        showHud = false;
        const prevGetState = getStateCalls.length;
        const prevSnapshots = snapshotCalls.length;
        const prevSyncs = syncActionCalls.length;
        const prevIsland = islandFeedbacks.length;

        dispatchGestureEvents(
            [{type: 'continuous', action: 'volume', delta: 0.05}],
            {activeZoneKind: 'edge', activeEdge: 'right', activeAction: 'volume'},
            context,
            false
        );
        dispatchGestureEvents([], {activeZoneKind: 'grid', hoveredTileIndex: 1, activeAction: 'night-light'}, context, false);

        assertEqual(getStateCalls.length, prevGetState, 'showHud: false must skip getActionState()');
        assertEqual(snapshotCalls.length, prevSnapshots, 'showHud: false must skip updateSnapshot()');
        assertEqual(syncActionCalls.length, prevSyncs, 'showHud: false must skip syncActionStates()');
        assertEqual(islandFeedbacks.length, prevIsland + 1, 'showHud: false must still forward action feedback to Island');
    });

    test('diff-checked HUD helpers avoid redundant St mutations on repeated identical states', () => {
        const counts = {
            addClass: 0,
            removeClass: 0,
            setIcon: 0,
            setText: 0,
            show: 0,
            hide: 0,
            setTranslation: 0,
            edgeVisibleSets: 0,
            edgeScaleSets: 0,
        };

        let edgeVis = false;
        let edgeScaleY = 0;
        const fillActor = {
            get visible() {
                return edgeVis;
            },
            set visible(v) {
                counts.edgeVisibleSets++;
                edgeVis = v;
            },
            get scale_y() {
                return edgeScaleY;
            },
            set scale_y(v) {
                counts.edgeScaleSets++;
                edgeScaleY = v;
            },
        };
        const edgeMeta = {
            id: 'right',
            axis: 'vertical',
            actionId: 'volume',
            fillActor,
            lastVisible: false,
            lastLevel: 0,
        };

        syncEdgeMetaState(edgeMeta, {level: 0.5});
        assertEqual(counts.edgeVisibleSets, 1);
        assertEqual(counts.edgeScaleSets, 1);
        // Repeated identical state performs zero mutations
        syncEdgeMetaState(edgeMeta, {level: 0.5});
        syncEdgeMetaState(edgeMeta, {level: 0.5});
        assertEqual(counts.edgeVisibleSets, 1, 'Identical edge level must not re-set fill.visible');
        assertEqual(counts.edgeScaleSets, 1, 'Identical edge level must not re-set fill.scale_y');

        const tileMeta = {
            actionId: 'dnd-toggle',
            box: {
                add_style_class_name() {
                    counts.addClass++;
                },
                remove_style_class_name() {
                    counts.removeClass++;
                },
            },
            iconActor: {
                set_icon_name() {
                    counts.setIcon++;
                },
            },
            statusDot: {visible: false},
            lastActive: false,
            lastIconName: 'preferences-system-notifications-symbolic',
        };

        // First call with inactive + same icon -> zero St mutations
        syncTileMetaState(tileMeta, {active: false, iconName: 'preferences-system-notifications-symbolic'});
        assertEqual(counts.addClass, 0);
        assertEqual(counts.removeClass, 0);
        assertEqual(counts.setIcon, 0);

        // Toggle on -> 1 add_style_class_name + 1 set_icon_name
        syncTileMetaState(tileMeta, {active: true, iconName: 'notifications-disabled-symbolic'});
        assertEqual(counts.addClass, 1);
        assertEqual(counts.setIcon, 1);
        assertEqual(tileMeta.statusDot.visible, true);

        // Repeated identical active state -> zero additional mutations
        syncTileMetaState(tileMeta, {active: true, iconName: 'notifications-disabled-symbolic'});
        syncTileMetaState(tileMeta, {active: true, iconName: 'notifications-disabled-symbolic'});
        assertEqual(counts.addClass, 1, 'Identical tile state must not repeat add_style_class_name');
        assertEqual(counts.removeClass, 0, 'Identical tile state must not repeat remove_style_class_name');
        assertEqual(counts.setIcon, 1, 'Identical tile icon must not repeat set_icon_name');

        // Header display diff-checking (levelTrack uses opacity 0 / 255 to reserve fixed 11 px height)
        let levelTrackOpacity = 0;
        let levelTrackOpacityWrites = 0;
        const headerActors = {
            headerIcon: {set_icon_name: () => counts.setIcon++},
            titleLabel: {set_text: () => counts.setText++},
            valuePill: {
                set_text: () => counts.setText++,
                show: () => counts.show++,
                hide: () => counts.hide++,
            },
            levelTrack: {
                get opacity() {
                    return levelTrackOpacity;
                },
                set opacity(val) {
                    levelTrackOpacity = val;
                    levelTrackOpacityWrites++;
                },
                show: () => counts.show++,
                hide: () => counts.hide++,
            },
            levelFill: {scale_x: 0},
        };
        const headerCache = {
            iconName: 'input-touchpad-symbolic',
            titleText: 'Touchpad',
            valueText: '',
            valueVisible: false,
            levelVisible: false,
            levelScale: 0,
        };

        const display = {iconName: 'audio-volume-high-symbolic', titleText: 'Volume', valueText: '75%', level: 0.75};
        syncHeaderDisplayState(headerActors, headerCache, display);
        assertEqual(levelTrackOpacity, 255, 'Active level must set levelTrack.opacity to 255');
        assertEqual(levelTrackOpacityWrites, 1, 'Activating level should write levelTrack.opacity once');
        assertEqual(headerCache.levelVisible, true);
        const snapCounts = {...counts};
        syncHeaderDisplayState(headerActors, headerCache, display);
        syncHeaderDisplayState(headerActors, headerCache, display);
        assertDeepEqual(counts, snapCounts, 'Repeated identical updateSnapshot header display must perform zero St mutations');
        assertEqual(levelTrackOpacityWrites, 1, 'Repeated identical level display must not rewrite levelTrack.opacity');

        // Clearing level sets opacity back to 0 without calling hide()
        syncHeaderDisplayState(headerActors, headerCache, {
            iconName: 'audio-volume-high-symbolic',
            titleText: 'Volume',
            valueText: '',
            level: null,
        });
        assertEqual(levelTrackOpacity, 0, 'Clearing level must set levelTrack.opacity to 0');
        assertEqual(levelTrackOpacityWrites, 2, 'Clearing level should write levelTrack.opacity once');
        assertEqual(headerCache.levelVisible, false);
        syncHeaderDisplayState(headerActors, headerCache, {
            iconName: 'audio-volume-high-symbolic',
            titleText: 'Volume',
            valueText: '',
            level: null,
        });
        assertEqual(levelTrackOpacityWrites, 2, 'Repeated null level must not rewrite levelTrack.opacity');

        // Finger dot diff-checking
        const fingerDot = {
            set_translation: () => counts.setTranslation++,
            show: () => counts.show++,
            hide: () => counts.hide++,
        };
        const fingerCache = {visible: false, x: null, y: null};
        syncFingerDotState(fingerDot, fingerCache, {visible: true, x: 40, y: 80});
        const afterFinger = {...counts};
        syncFingerDotState(fingerDot, fingerCache, {visible: true, x: 40, y: 80});
        assertDeepEqual(counts, afterFinger, 'Unchanged finger dot coordinates must not repeat set_translation/show');
    });

    test('MotionCoalescer accumulates consecutive Layer 2 deltas without loss and cancels pending source on close', () => {
        let nextId = 1;
        const timers = new Map();
        const removedIds = [];
        const flushed = [];

        const coalescer = new MotionCoalescer({
            intervalMs: 16,
            scheduleTimeout: (ms, cb) => {
                const id = nextId++;
                timers.set(id, {ms, cb});
                return id;
            },
            removeSource: id => {
                removedIds.push(id);
                timers.delete(id);
            },
            onFlush: (dx, dy, time) => {
                flushed.push({dx, dy, time});
            },
        });

        // Burst of 5 consecutive motion events coalesces into 1 pending timer
        coalescer.push(3, -2, 100);
        coalescer.push(4.5, -1.5, 104);
        coalescer.push(-1.5, 0.5, 108);
        coalescer.push(2, -4, 112);
        coalescer.push(2, -3, 116);

        assertEqual(timers.size, 1, 'Consecutive motion deltas must share a single coalescing timer');
        assertEqual(flushed.length, 0, 'Motion deltas must wait for coalescing flush');
        assertEqual(coalescer.hasPending, true);

        // Fire timer -> exact sum delivered in one call
        const [[firstId, firstEntry]] = [...timers.entries()];
        timers.delete(firstId);
        firstEntry.cb();

        assertEqual(flushed.length, 1);
        assertDeepEqual(flushed[0], {dx: 10, dy: -10, time: 116});
        assertEqual(coalescer.hasPending, false);

        // Explicit flush (e.g. before click) cancels timer and delivers immediately
        coalescer.push(6, 4, 200);
        coalescer.push(-1, 2, 204);
        assertEqual(timers.size, 1);
        coalescer.flush();
        assertEqual(timers.size, 0, 'flush() must remove pending timer');
        assertEqual(flushed.length, 2);
        assertDeepEqual(flushed[1], {dx: 5, dy: 6, time: 204});

        // Cancel on session close removes pending timer and never invokes onFlush
        coalescer.push(12, -8, 300);
        assertEqual(timers.size, 1);
        coalescer.cancel();
        assertEqual(timers.size, 0, 'cancel() must clean up pending timer source on session close');
        assertEqual(coalescer.hasPending, false);
        assertEqual(flushed.length, 2, 'cancel() must discard pending deltas without calling onFlush');
        assert(removedIds.length >= 2);
    });

    test('desktopToggleActions keeps GSettings reads accurate on session open and after toggles', () => {
        const backing = {
            'org.gnome.desktop.notifications': {'show-banners': true},
            'org.gnome.settings-daemon.plugins.color': {'night-light-enabled': false},
            'org.gnome.desktop.interface': {'color-scheme': 'default'},
        };
        const makeMockSettings = schemaId => ({
            get_boolean: key => backing[schemaId][key],
            set_boolean: (key, val) => {
                backing[schemaId][key] = Boolean(val);
            },
            get_string: key => backing[schemaId][key],
            set_string: (key, val) => {
                backing[schemaId][key] = String(val);
            },
        });

        const handler = createDesktopToggleActions({loadSchemaSettings: makeMockSettings});
        assertEqual(handler.getState('dnd-toggle').active, false);
        assertEqual(handler.getState('night-light').active, false);
        assertEqual(handler.getState('dark-style').active, false);

        handler.executeTile('dnd-toggle');
        handler.executeTile('night-light');
        handler.executeTile('dark-style');

        assertEqual(handler.getState('dnd-toggle').active, true);
        assertEqual(handler.getState('night-light').active, true);
        assertEqual(handler.getState('dark-style').active, true);
        handler.dispose();
    });

    test('HUD sync, hidden-HUD short-circuit, app cache, and motion coalescing wiring contracts', async () => {
        const [extSrc, hudSrc, modalSrc, winSrc] = await Promise.all([
            readTextFile('extensions/touchpad/extension.js'),
            readTextFile('extensions/touchpad/ui/touchpadHud.js'),
            readTextFile('extensions/touchpad/services/modalSessionService.js'),
            readTextFile('extensions/touchpad/services/actions/windowShellActions.js'),
        ]);

        // 1. extension.js uses dispatchGestureEvents, short-circuits syncHudStates when showHud is false
        assert(extSrc.includes('dispatchGestureEvents('), 'extension.js must delegate dispatchEvents to dispatchGestureEvents()');
        assert(extSrc.includes('!this._cachedSettings?.showHud'), 'extension.js must short-circuit HUD sync when showHud is false');
        assert(extSrc.includes('syncActionState('), 'extension.js must use targeted syncActionState() for triggered actions');

        // 2. touchpadHud.js precomputes _uniqueTiles, has no new Set() in syncActionStates, short-circuits when !this._visualVisible
        const syncStart = hudSrc.indexOf('syncActionStates(getActionState)');
        const syncEnd = hudSrc.indexOf('syncActionState(actionId', syncStart);
        assert(syncStart >= 0 && syncEnd > syncStart, 'TouchpadHud must define syncActionStates() and syncActionState()');
        const syncBody = hudSrc.slice(syncStart, syncEnd);
        assert(!syncBody.includes('new Set()'), 'syncActionStates() must use precomputed _uniqueTiles instead of allocating new Set()');
        assert(syncBody.includes('!this._visualVisible'), 'syncActionStates() must short-circuit when HUD is visually hidden');
        assert(hudSrc.includes('this._uniqueTiles = []') && hudSrc.includes('this._uniqueTiles.push(meta)'),
            'TouchpadHud must precompute _uniqueTiles in rebuildLayout()');

        const updateStart = hudSrc.indexOf('updateSnapshot(snapshot, feedback = null)');
        const updateSlice = hudSrc.slice(updateStart, updateStart + 200);
        assert(updateSlice.includes('!this._visualVisible'), 'updateSnapshot() must short-circuit when HUD is visually hidden');

        // Preserves zero-opacity actor visibility for Main.pushModal when visualVisible is false
        const showStart = hudSrc.indexOf('show(layer = 1');
        const hideStart = hudSrc.indexOf('hide() {', showStart);
        const showSlice = hudSrc.slice(showStart, hideStart);
        assert(showSlice.includes('if (!this._visualVisible)') && showSlice.includes('this.actor.opacity = 0;') && showSlice.includes('this.actor.show();'),
            'TouchpadHud.show() must keep actor visible with opacity 0 when visualVisible is false');

        // 3. modalSessionService.js wires MotionCoalescer with session scope cleanup
        assert(modalSrc.includes('new MotionCoalescer(') &&
            modalSrc.includes('this._motionCoalescer?.push(dx, dy,') &&
            modalSrc.includes('this._motionCoalescer?.flush()') &&
            modalSrc.includes('motionCoalescer?.cancel()'),
            'ModalSessionService must coalesce Layer 2 motion deltas, flush before discrete events, and cancel on close()');

        // 4. windowShellActions.js caches app: name lookups and clears cache on dispose
        assert(winSrc.includes('const appNameCache = new Map()') &&
            winSrc.includes('resolveAppLabel(desktopId)') &&
            winSrc.includes('appNameCache.clear()'),
            'windowShellActions.js must cache app: name lookups and clear the cache on dispose()');
    });

    test('Touchpad HUD top and bottom swipe bars lay out icon and cue label horizontally with balanced padding', async () => {
        const [hudSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/touchpad/ui/touchpadHud.js'),
            readTextFile('extensions/touchpad/stylesheet.css'),
        ]);

        // 1. Horizontal edges use horizontal BoxLayout orientation and scoped style classes
        assert(
            hudSrc.includes("const isHorizontal = axis === 'horizontal';") &&
            hudSrc.includes('Clutter.Orientation.HORIZONTAL') &&
            hudSrc.includes('nomon-touchpad-edge-content-horizontal') &&
            hudSrc.includes('nomon-touchpad-edge-content-vertical'),
            'TouchpadHud must use horizontal orientation and scoped content classes for top/bottom swipe bars'
        );

        // 2. Edge icon and gesture cue label are vertically centered within the bar
        const rebuildStart = hudSrc.indexOf('rebuildLayout(layout)');
        const tilesStart = hudSrc.indexOf('const tiles = Array.isArray', rebuildStart);
        assert(rebuildStart >= 0 && tilesStart > rebuildStart, 'Expected edge construction block in rebuildLayout()');
        const edgeBlock = hudSrc.slice(rebuildStart, tilesStart);
        const yCenterMatches = edgeBlock.match(/y_align:\s*Clutter\.ActorAlign\.CENTER/g) ?? [];
        assert(
            yCenterMatches.length >= 4,
            `Expected vertical centering on content box, icon, fallback label, and cue label (found ${yCenterMatches.length})`
        );

        // 3. Stylesheet defines balanced padding and spacing on edge content containers
        const horizRule = cssSrc.match(/\.nomon-touchpad-edge-content-horizontal\s*\{([^}]*)\}/);
        assert(horizRule !== null, 'stylesheet.css must define .nomon-touchpad-edge-content-horizontal');
        assert(
            /padding:\s*[1-9]\d*px\s+[1-9]\d*px;/.test(horizRule[1]) &&
            /spacing:\s*[1-9]\d*px;/.test(horizRule[1]),
            'Horizontal swipe bar content must define non-zero vertical/horizontal padding and spacing'
        );

        const vertRule = cssSrc.match(/\.nomon-touchpad-edge-content-vertical\s*\{([^}]*)\}/);
        assert(vertRule !== null, 'stylesheet.css must define .nomon-touchpad-edge-content-vertical');
        assert(
            /padding:\s*[1-9]\d*px\s+[1-9]\d*px;/.test(vertRule[1]) &&
            /spacing:\s*[1-9]\d*px;/.test(vertRule[1]),
            'Vertical swipe bar content must define non-zero padding and spacing'
        );

        // 4. Outer .nomon-touchpad-edge stays unpadded so edge fill bars align edge-to-edge
        const edgeRule = cssSrc.match(/\.nomon-touchpad-edge\s*\{([^}]*)\}/);
        assert(edgeRule !== null && !/\bpadding\b/.test(edgeRule[1]),
            '.nomon-touchpad-edge should not add padding directly so .nomon-touchpad-edge-fill stays edge-to-edge');
    });
});
