/**
 * tests/waveBIslandShell.test.js
 *
 * Unit and architectural contract tests for Wave B (IslandShell Decomposition):
 * - IslandGeometryCalculator: multi-monitor layout, HiDPI scaling, top-hugging
 *   and micro-capsule margins, push/expanded sizing, menu-anchor alignment,
 *   RelayoutCache evaluation, hold-corridor hit-testing, and affectsStruts: false.
 * - IslandInteractionController: hover enter/leave timers, compact interactive
 *   button suppression, scroll workspace/volume routing, expanded modal-dismiss
 *   (pushModal/popModal + Escape/outside-click), keyboard focus capture/restore,
 *   and ResourceTracker/isObjectDisposed teardown.
 * - IslandRevealController: 3-mode + edit-mode state machine, micro-capsule
 *   resting & top-margin dead-zone hold, FullscreenStateMachine + balanced
 *   UnredirectInhibitor, scoped stage pointer monitor, Wayland leave-event
 *   stale hover & corridor rehide, and deterministic ResourceTracker cleanup.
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
import {UnredirectInhibitor} from '../extensions/island/services/unredirectInhibitor.js';
import {
    CHROME_OPTIONS,
    IslandGeometryCalculator,
} from '../extensions/island/ui/islandGeometry.js';
import {IslandInteractionController} from '../extensions/island/ui/islandInteractionController.js';
import {IslandRevealController} from '../extensions/island/ui/islandRevealController.js';

const MOCK_CLUTTER = {
    EVENT_PROPAGATE: false,
    EVENT_STOP: true,
    KEY_Escape: 65307,
    KEY_Tab: 65289,
    KEY_ISO_Left_Tab: 65056,
    ModifierType: {
        SHIFT_MASK: 1,
    },
    EventType: {
        KEY_PRESS: 1,
        BUTTON_PRESS: 2,
        MOTION: 3,
        TOUCH_BEGIN: 4,
    },
    ScrollDirection: {
        UP: 0,
        DOWN: 1,
        LEFT: 2,
        RIGHT: 3,
        SMOOTH: 4,
    },
};

class MockSettings {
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

class MockSignalObject {
    constructor() {
        this._nextId = 1;
        this._handlers = new Map();
        this._finalized = false;
    }

    connect(signal, callback) {
        const id = this._nextId++;
        this._handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this._handlers.delete(id);
    }

    emit(signal, ...args) {
        let lastResult;
        for (const entry of [...this._handlers.values()]) {
            if (entry.signal === signal)
                lastResult = entry.callback(this, ...args);
        }
        return lastResult;
    }

    get activeHandlerCount() {
        return this._handlers.size;
    }

    is_finalized() {
        return this._finalized;
    }
}

class MockActor extends MockSignalObject {
    constructor({
        staged = true,
        natWidth = 0,
        minWidth = 0,
        natHeight = 0,
        hover = false,
        mapped = true,
        canFocus = true,
    } = {}) {
        super();
        this._staged = staged;
        this._natWidth = natWidth;
        this._minWidth = minWidth;
        this._natHeight = natHeight;
        this.hover = hover;
        this.mapped = mapped;
        this.can_focus = canFocus;
        this.visible = false;
        this.x = 0;
        this.y = 0;
        this.width = 0;
        this.height = 0;
        this.style = null;
        this.styleSetCount = 0;
        this.classes = new Set();
        this.actions = [];
        this.children = new Set();
        this.grabbedFocusCount = 0;
        this.preferredWidthCalls = 0;
        this.navigateFocusCalls = [];
    }

    get_stage() {
        return this._staged ? {} : null;
    }

    get_preferred_width(_forHeight) {
        this.preferredWidthCalls += 1;
        return [this._minWidth, this._natWidth];
    }

    get_preferred_height(_forWidth) {
        return [this._natHeight, this._natHeight];
    }

    set_position(x, y) {
        this.x = x;
        this.y = y;
    }

    set_size(width, height) {
        this.width = width;
        this.height = height;
    }

    set_style(style) {
        this.style = style;
        this.styleSetCount += 1;
    }

    add_style_class_name(cls) {
        this.classes.add(cls);
    }

    remove_style_class_name(cls) {
        this.classes.delete(cls);
    }

    add_action(action) {
        this.actions.push(action);
    }

    contains(other) {
        return this.children.has(other);
    }

    grab_key_focus() {
        this.grabbedFocusCount += 1;
    }

    navigate_focus(from, direction, wrapAround) {
        this.navigateFocusCalls.push({from, direction, wrapAround});
        return true;
    }
}

class MockStage extends MockSignalObject {
    constructor() {
        super();
        this._keyFocus = null;
        this._eventActor = null;
        this.setKeyFocusCalls = [];
    }

    get_key_focus() {
        return this._keyFocus;
    }

    set_key_focus(actor) {
        this._keyFocus = actor;
        this.setKeyFocusCalls.push(actor);
    }

    get_event_actor(_event) {
        return this._eventActor;
    }
}

describe('Wave B - IslandGeometryCalculator', () => {
    test('exports frozen CHROME_OPTIONS enforcing affectsStruts: false and trackFullscreen: false', () => {
        assertEqual(CHROME_OPTIONS.affectsStruts, false);
        assertEqual(CHROME_OPTIONS.trackFullscreen, false);
        assertEqual(Object.isFrozen(CHROME_OPTIONS), true);
    });

    test('computes multi-monitor, HiDPI, Overview, top-hugging, micro-capsule, push, and expanded geometries', () => {
        const settings = new MockSettings({
            'top-margin': 12,
            'compact-width': 150,
            'compact-height': 32,
            'expanded-width': 384,
        });
        let primaryMonitor = {x: 1920, y: 100, width: 1920, height: 1080};
        let scaleFactor = 2;

        const compactActor = new MockActor({natWidth: 340, natHeight: 56});
        const microActor = new MockActor({natWidth: 128, natHeight: 36});
        const expandedActor = new MockActor({minWidth: 700, natHeight: 500});
        const bannerActor = new MockActor({natHeight: 96});

        const calc = new IslandGeometryCalculator(settings, {
            compactView: {actor: compactActor, getExtraWidth: () => 0},
            microCapsuleView: {actor: microActor, getDotCount: () => 3, hasStatusDot: () => true},
            expandedView: {actor: expandedActor, getPreferredHeight: () => 520},
            pushBannerView: {actor: bannerActor, getPreferredHeight: () => 96},
            getPrimaryMonitor: () => primaryMonitor,
            getScaleFactor: () => scaleFactor,
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });

        // Centered compact on secondary-offset HiDPI monitor
        const compactGeom = calc.computeTargetGeometry('compact');
        // width = max(150*2=300, 340 + 4*2=348) = 348
        assertEqual(compactGeom.width, 348);
        // height = max(32*2=64, 56 + 2*2=60) = 64
        assertEqual(compactGeom.height, 64);
        assertEqual(compactGeom.x, 1920 + Math.round((1920 - 348) / 2));
        assertEqual(compactGeom.y, 100 + 24);

        // Overview right-aligned positioning (edgeMargin = 16 * 2 = 32)
        const overviewGeom = calc.computeTargetGeometry('compact', {inOverview: true});
        assertEqual(overviewGeom.x, 1920 + 1920 - 348 - 32);
        assertEqual(overviewGeom.y, 124);

        // Micro-capsule resting geometry (topMargin = 4*2 = 8, height = 18*2 = 36)
        const microGeom = calc.computeTargetGeometry('compact', {isMicroCapsule: true});
        assertEqual(microGeom.height, 36);
        assertEqual(microGeom.y, 108);
        assertEqual(microGeom.width, 136); // 128 + 4*2

        // Top-hugging mode pins topMargin to 0 and height to 24*scale = 48
        settings.set('top-hugging-mode', true);
        compactActor._natHeight = 40;
        const hugGeom = calc.computeTargetGeometry('compact');
        assertEqual(hugGeom.y, 100);
        assertEqual(hugGeom.height, 48);
        assert(compactActor.classes.has('nomon-island-compact-top-hugging'));

        // Push notification mode sums compact height + banner height
        settings.set('top-hugging-mode', false);
        const pushGeom = calc.computeTargetGeometry('push');
        assertEqual(pushGeom.width, 720); // max(360*2, 348)
        assertEqual(pushGeom.height, 64 + 96);

        // Expanded mode uses expanded-width * scale and getPreferredHeight
        const expGeom = calc.computeTargetGeometry('expanded');
        assertEqual(expGeom.width, 768); // max(384*2, 700)
        assertEqual(expGeom.height, 520);

        // Clamping on tiny monitor
        scaleFactor = 1;
        primaryMonitor = {x: 0, y: 0, width: 300, height: 200};
        const clampedExp = calc.computeTargetGeometry('expanded');
        assertEqual(clampedExp.width, 268); // 300 - 16*2
        assertEqual(clampedExp.height, 188); // 200 - 12

        // Invalid monitor returns null
        primaryMonitor = null;
        assertEqual(calc.computeTargetGeometry('compact'), null);
    });

    test('anchors shell menus to full compact bounds and caches surface radius styles', () => {
        const settings = new MockSettings({'top-margin': 8, 'compact-width': 150, 'compact-height': 32});
        const compactActor = new MockActor({natWidth: 160, natHeight: 28});
        const microActor = new MockActor({natWidth: 68, natHeight: 18});
        const expandedActor = new MockActor({minWidth: 384, natHeight: 300});
        const surface = new MockActor();
        const menuAnchor = new MockActor();

        const calc = new IslandGeometryCalculator(settings, {
            compactView: {actor: compactActor, getExtraWidth: () => 0},
            microCapsuleView: {actor: microActor, getDotCount: () => 2, hasStatusDot: () => false},
            expandedView: {actor: expandedActor, getPreferredHeight: () => 300},
            getPrimaryMonitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            getScaleFactor: () => 1,
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });

        const expGeom = calc.computeTargetGeometry('expanded');
        calc.syncMenuAnchor(menuAnchor, expGeom, {mode: 'expanded', isMicroCapsule: false});
        assertEqual(menuAnchor.height, 32, 'Menu anchor must stay at compact height when expanded');
        assertEqual(menuAnchor.width, 164, 'Menu anchor must stay at full compact width when expanded');
        assertEqual(menuAnchor.visible, true);

        const microGeom = calc.computeTargetGeometry('compact', {isMicroCapsule: true});
        calc.syncMenuAnchor(menuAnchor, microGeom, {mode: 'compact', isMicroCapsule: true});
        assertEqual(menuAnchor.height, 32, 'Menu anchor must use full compact height when in micro-capsule');
        assertEqual(menuAnchor.width, 164, 'Menu anchor must use full compact width when in micro-capsule');

        // Surface radius caching & shrink continuity
        calc.syncSurfaceRadius({
            surface,
            mode: 'compact',
            isMicroCapsule: false,
            shrinkingFromExpanded: true,
            geometry: {x: 878, y: 8, width: 164, height: 32},
        });
        assertEqual(surface.style, 'border-radius: 24px;');
        const firstCount = surface.styleSetCount;
        // Identical call should be skipped by cache
        calc.syncSurfaceRadius({
            surface,
            mode: 'compact',
            isMicroCapsule: false,
            shrinkingFromExpanded: true,
            geometry: {x: 878, y: 8, width: 164, height: 32},
        });
        assertEqual(surface.styleSetCount, firstCount);

        // Settled compact switches to capsule radius (16px)
        calc.syncSurfaceRadius({
            surface,
            mode: 'compact',
            isMicroCapsule: false,
            shrinkingFromExpanded: false,
            geometry: {x: 878, y: 8, width: 164, height: 32},
        });
        assertEqual(surface.style, 'border-radius: 16px;');

        // RelayoutCache deduplicates animated identical geometry
        calc.initRelayoutCache({x: 878, y: 8, width: 164, height: 32});
        assertEqual(calc.evaluateRelayout({x: 878, y: 8, width: 164, height: 32}, true).shouldApply, false);
        assertEqual(calc.evaluateRelayout({x: 878, y: 8, width: 164, height: 32}, false).shouldApply, true);

        // Hold corridor hit-test covers top-margin dead zone and edge segment
        assertEqual(calc.isPointerInTopMarginZone({
            pointerX: 960,
            pointerY: 2,
            includeEdgeCorridor: false,
        }), true);
        assertEqual(calc.isPointerInTopMarginZone({
            pointerX: 960,
            pointerY: 200,
            includeEdgeCorridor: true,
            edgeSegment: {x1: 400, x2: 1500, y: 0, height: 6},
        }), false);
    });

    test('caches full compact width for edge sensor across micro-capsule and expanded modes', () => {
        const settings = new MockSettings({'top-margin': 8, 'compact-width': 150, 'compact-height': 32});
        let scaleFactor = 1;
        const compactActor = new MockActor({natWidth: 180, natHeight: 28});
        const microActor = new MockActor({natWidth: 68, natHeight: 18});
        const expandedActor = new MockActor({minWidth: 384, natHeight: 300});

        const calc = new IslandGeometryCalculator(settings, {
            compactView: {actor: compactActor, getExtraWidth: () => 0},
            microCapsuleView: {actor: microActor, getDotCount: () => 2, hasStatusDot: () => false},
            expandedView: {actor: expandedActor, getPreferredHeight: () => 300},
            getPrimaryMonitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            getScaleFactor: () => scaleFactor,
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });

        const compactGeom = calc.computeTargetGeometry('compact');
        assertEqual(compactGeom.width, 184);
        const callsAfterCompact = compactActor.preferredWidthCalls;

        // Edge sensor width while in micro-capsule or expanded mode reuses cached compact width
        assertEqual(calc.getCompactWidthForEdgeSensor({mode: 'compact', isMicroCapsule: true}), 184);
        assertEqual(calc.getCompactWidthForEdgeSensor({mode: 'expanded', isMicroCapsule: false}), 184);
        assertEqual(compactActor.preferredWidthCalls, callsAfterCompact,
            'Cached compact width should avoid redundant get_preferred_width measurements');

        // Scale change invalidates cached width and re-measures cleanly
        scaleFactor = 2;
        assertEqual(calc.getCompactWidthForEdgeSensor({mode: 'compact', isMicroCapsule: true}), 300);
        assert(compactActor.preferredWidthCalls > callsAfterCompact,
            'Scale factor change must invalidate cached compact width');
    });

    test('widens expanded geometry for scaled header text and surface chrome while keeping 1.0x layout unchanged and clamping to monitor width', () => {
        const settings = new MockSettings({
            'top-margin': 8,
            'compact-width': 150,
            'compact-height': 32,
            'expanded-width': 384,
        });
        let primaryMonitor = {x: 0, y: 0, width: 1920, height: 1080};
        let minHeaderWidth = 312;
        let surfaceHorizontalChrome = 2;
        const measuredWidths = [];

        const compactActor = new MockActor({natWidth: 160, natHeight: 28});
        const expandedActor = new MockActor({minWidth: 280, natHeight: 300});

        const calc = new IslandGeometryCalculator(settings, {
            compactView: {actor: compactActor, getExtraWidth: () => 0},
            expandedView: {
                actor: expandedActor,
                getMinHeaderWidth: () => minHeaderWidth,
                getPreferredHeight: forWidth => {
                    measuredWidths.push(forWidth);
                    return 320;
                },
            },
            getPrimaryMonitor: () => primaryMonitor,
            getScaleFactor: () => 1,
            getSurfaceHorizontalChrome: () => surfaceHorizontalChrome,
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });

        // At 1.0x text scale, header + surface chrome fits inside 384px so expandedBase is unchanged
        const baseGeom = calc.computeTargetGeometry('expanded');
        assertEqual(baseGeom.width, 384);
        assertEqual(measuredWidths[0], 384);

        // At 1.25x / 1.5x text scale, header natural width plus surface chrome widens the expanded card
        minHeaderWidth = 417;
        surfaceHorizontalChrome = 2;
        const scaledGeom = calc.computeTargetGeometry('expanded');
        assertEqual(scaledGeom.width, 419);
        assertEqual(measuredWidths[1], 419);

        // Fractional header and surface chrome values round up cleanly
        minHeaderWidth = 447.3;
        surfaceHorizontalChrome = 1.5;
        const fractionalGeom = calc.computeTargetGeometry('expanded');
        assertEqual(fractionalGeom.width, 450); // ceil(447.3) + ceil(1.5) = 448 + 2
        assertEqual(measuredWidths[2], 450);

        // Narrow monitor still clamps expanded width (including surface chrome) to monitorWidth - edgeMargin * 2
        primaryMonitor = {x: 0, y: 0, width: 420, height: 800};
        const clampedGeom = calc.computeTargetGeometry('expanded');
        assertEqual(clampedGeom.width, 388); // 420 - 16*2
    });

    test('adds surface vertical chrome to expanded height so borders never clip bottom-edge children', () => {
        const settings = new MockSettings({
            'top-margin': 8,
            'compact-width': 150,
            'compact-height': 32,
            'expanded-width': 384,
        });
        let surfaceVerticalChrome = 2;
        const compactActor = new MockActor({natWidth: 160, natHeight: 28});
        const expandedActor = new MockActor({minWidth: 320, natHeight: 156});

        const calc = new IslandGeometryCalculator(settings, {
            compactView: {actor: compactActor, getExtraWidth: () => 0},
            expandedView: {
                actor: expandedActor,
                getPreferredHeight: () => 156,
            },
            getPrimaryMonitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            getScaleFactor: () => 1,
            getSurfaceVerticalChrome: () => surfaceVerticalChrome,
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });

        const standardGeom = calc.computeTargetGeometry('expanded');
        assertEqual(standardGeom.height, 158, 'Expanded height must include 2px surface vertical border chrome');

        surfaceVerticalChrome = 4;
        const highContrastGeom = calc.computeTargetGeometry('expanded');
        assertEqual(highContrastGeom.height, 160, 'Expanded height must include 4px high-contrast surface vertical border chrome');
    });
});

describe('Wave B - IslandRevealController', () => {
    function createRevealHarness(settingOverrides = {}, revealOverrides = {}) {
        const tracker = new ResourceTracker();
        const settings = new MockSettings(settingOverrides);
        const pill = new MockActor();
        const stage = new MockStage();
        let pointerCoords = [960, 400];
        let edgeSegment = {x1: 400, x2: 1520, y: 0, height: 6};
        const compositor = {
            disableCalls: 0,
            enableCalls: 0,
            disable_unredirect() {
                this.disableCalls += 1;
            },
            enable_unredirect() {
                this.enableCalls += 1;
            },
        };
        const inhibitor = new UnredirectInhibitor(tracker, {
            getCompositor: () => compositor,
            isDisposed: isObjectDisposed,
        });

        const compactActor = new MockActor({natWidth: 160, natHeight: 28});
        const microActor = new MockActor({natWidth: 68, natHeight: 18});
        const expandedActor = new MockActor({minWidth: 384, natHeight: 300});
        const bannerActor = new MockActor({natHeight: 72});

        const geometry = new IslandGeometryCalculator(settings, {
            compactView: {actor: compactActor, getExtraWidth: () => 0},
            microCapsuleView: {actor: microActor, getDotCount: () => 3, hasStatusDot: () => false},
            expandedView: {actor: expandedActor, getPreferredHeight: () => 300},
            pushBannerView: {actor: bannerActor, getPreferredHeight: () => 72},
            getPrimaryMonitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            getScaleFactor: () => 1,
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });
        geometry.initRelayoutCache(geometry.computeTargetGeometry('compact'));

        const events = {
            cancelHoverCount: 0,
            modeChanges: [],
            editChanges: [],
            microChanges: [],
            relayouts: [],
            visibilityChanges: [],
            edgeSyncCount: 0,
            pushItems: [],
            surfaceRadiusSyncs: 0,
            reactivitySyncs: 0,
        };

        const reveal = new IslandRevealController(tracker, settings, {
            geometry,
            unredirectInhibitor: inhibitor,
            hasMicroCapsuleView: true,
            hasPushBannerView: true,
            getPill: () => pill,
            getStage: () => stage,
            getPointer: () => pointerCoords,
            getEdgeSegment: () => edgeSegment,
            isUiGroupDisposed: () => false,
            isObjectDisposed,
            motionEventType: MOCK_CLUTTER.EventType.MOTION,
            eventPropagate: MOCK_CLUTTER.EVENT_PROPAGATE,
            onCancelHoverTimers: () => {
                events.cancelHoverCount += 1;
            },
            onModeChanged: info => events.modeChanges.push(info),
            onEditModeChanged: enabled => events.editChanges.push(enabled),
            onMicroCapsuleChanged: info => events.microChanges.push(info),
            onRelayout: (animate, kind) => events.relayouts.push({animate, kind}),
            onFullscreenVisibilityChanged: info => events.visibilityChanges.push(info),
            onSyncEdgeSensor: () => {
                events.edgeSyncCount += 1;
            },
            onPushNotificationSet: item => events.pushItems.push(item),
            onSyncSurfaceRadius: () => {
                events.surfaceRadiusSyncs += 1;
            },
            onSyncPillReactivity: () => {
                events.reactivitySyncs += 1;
            },
            ...revealOverrides,
        });

        return {
            tracker,
            settings,
            pill,
            stage,
            compositor,
            inhibitor,
            geometry,
            reveal,
            events,
            setPointer: (x, y) => {
                pointerCoords = [x, y];
            },
            setEdgeSegment: seg => {
                edgeSegment = seg;
            },
        };
    }

    test('manages 3-mode transitions, edit mode, and shrinking state cleanly', () => {
        const {tracker, reveal, events} = createRevealHarness();

        assertEqual(reveal.mode, 'compact');
        assertEqual(reveal.editMode, false);

        // toggleEditMode expands first, then enables edit mode
        assertEqual(reveal.toggleEditMode(), true);
        assertEqual(reveal.mode, 'expanded');
        assertEqual(reveal.editMode, true);
        assertEqual(events.editChanges.at(-1), true);

        // Collapsing exits editMode and marks shrinkingFromExpanded
        reveal.setMode('compact');
        assertEqual(reveal.mode, 'compact');
        assertEqual(reveal.editMode, false);
        assertEqual(reveal.shrinkingFromExpanded, true);
        assertEqual(events.modeChanges.at(-1).exitedEditMode, true);

        // Completing shrink clears shrinkingFromExpanded and refreshes surface radius
        reveal.handleShrinkingChanged(true);
        assertEqual(reveal.isShrinking, true);
        reveal.handleShrinkingChanged(false);
        assertEqual(reveal.isShrinking, false);
        assertEqual(reveal.shrinkingFromExpanded, false);
        assertEqual(events.surfaceRadiusSyncs, 1);

        // setEditMode(true) is ignored in compact mode
        assertEqual(reveal.setEditMode(true), false);

        reveal.destroy();
        tracker.dispose();
    });

    test('enforces Wayland fullscreen reveal, balanced UnredirectInhibitor, scoped stage monitor, and stale leave-event rehide', async () => {
        const {tracker, pill, stage, compositor, inhibitor, reveal, events, setPointer} = createRevealHarness({
            'hide-in-fullscreen': true,
            'fullscreen-hover-reveal': true,
        });

        // Initial enable() sync on normal desktop / maximized window inhibits direct scanout
        reveal.setFullscreenState({monitorInFullscreen: false, hideInFullscreen: true});
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(reveal.fullscreenState.phase, FULLSCREEN_PHASES.NORMAL);
        assertEqual(inhibitor.inhibited, true);
        assertEqual(compositor.disableCalls, 1);
        assertEqual(compositor.enableCalls, 0);

        // Enter fullscreen -> hidden, unredirect restored (zero-copy direct scanout for games/video)
        reveal.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(reveal.hiddenForFullscreen, true);
        assertEqual(reveal.fullscreenState.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(inhibitor.inhibited, false);
        assertEqual(compositor.disableCalls, 1);
        assertEqual(compositor.enableCalls, 1);
        assertEqual(stage.activeHandlerCount, 0);

        // Edge hover reveals pill, inhibits unredirect, and attaches scoped stage monitor
        reveal.revealFromEdgeHover();
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(reveal.fullscreenState.phase, FULLSCREEN_PHASES.REVEALED_HOVER);
        assertEqual(inhibitor.inhibited, true);
        assertEqual(compositor.disableCalls, 2);
        assertEqual(stage.activeHandlerCount, 1);

        // Simulating G_SIGNAL_RUN_LAST leave-event: pill.hover is STILL true,
        // pointer is outside hold corridor -> ignorePillHover: true MUST allow rehide scheduling
        pill.hover = true;
        setPointer(960, 500);
        reveal.handleCompactPointerLeave({pointerX: 960, pointerY: 500});
        // Now hover becomes false as GTK/Clutter finishes leave-event
        pill.hover = false;

        // Motion back into hold corridor cancels rehide timer
        stage.emit('captured-event', {
            type: () => MOCK_CLUTTER.EventType.MOTION,
            get_coords: () => [960, 12],
        });
        assertEqual(reveal._fullscreenHideTimer, 0);

        // Leaving corridor via Wayland focused client (no further stage motion) still rehides
        setPointer(960, 500);
        reveal.scheduleFullscreenRehide(25);
        await sleep(50);
        assertEqual(reveal.hiddenForFullscreen, true);
        assertEqual(reveal.fullscreenState.phase, FULLSCREEN_PHASES.HIDDEN);
        assertEqual(inhibitor.inhibited, false);
        assertEqual(compositor.enableCalls, 2);
        assertEqual(stage.activeHandlerCount, 0, 'Stage pointer monitor must be disposed after rehide');

        // Push notification in fullscreen reveals transiently and restores unredirect on destroy
        reveal.showPushNotification({title: 'Hello'});
        assertEqual(reveal.mode, 'push');
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(events.pushItems.length, 1);
        assertEqual(inhibitor.inhibited, true);
        assertEqual(compositor.disableCalls, 3);

        // Exiting fullscreen keeps unredirect inhibited (idempotent, no duplicate call)
        reveal.setFullscreenState({monitorInFullscreen: false, hideInFullscreen: true});
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(inhibitor.inhibited, true);
        assertEqual(compositor.disableCalls, 3);

        // destroy() balances unredirect and disposes stage monitor + timers
        reveal.destroy();
        assertEqual(inhibitor.inhibited, false);
        assertEqual(compositor.enableCalls, 3);
        assertEqual(stage.activeHandlerCount, 0);
        tracker.dispose();
    });

    test('initializes inOverview from initialInOverview option to avoid startup desync in Activities Overview', () => {
        const {tracker, compositor, inhibitor, reveal} = createRevealHarness(
            {
                'hide-in-fullscreen': true,
                'micro-pill-mode': true,
            },
            {initialInOverview: true}
        );

        assertEqual(reveal.inOverview, true);
        assertEqual(reveal.fullscreenState.inOverview, true);
        assertEqual(reveal.isMicroCapsule, false, 'Micro-capsule should not rest while starting in Overview');

        // Initial fullscreen sync while Overview is open keeps pill visible and unredirect inhibited
        reveal.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(reveal.hiddenForFullscreen, false);
        assertEqual(inhibitor.inhibited, true);
        assertEqual(compositor.disableCalls, 1);
        assertEqual(compositor.enableCalls, 0);

        // Leaving Overview into fullscreen hides pill and restores direct scanout
        reveal.setOverviewActive(false);
        assertEqual(reveal.inOverview, false);
        assertEqual(reveal.fullscreenState.inOverview, false);
        assertEqual(reveal.hiddenForFullscreen, true);
        assertEqual(inhibitor.inhibited, false);
        assertEqual(compositor.enableCalls, 1);

        reveal.destroy();
        tracker.dispose();
    });

    test('manages micro-capsule resting state, top-margin dead-zone hold, and menu-open lock', async () => {
        const {tracker, pill, reveal, setPointer} = createRevealHarness({
            'micro-pill-mode': true,
        });

        assertEqual(reveal.isMicroCapsule, true);

        // Hover reveals full compact pill
        pill.hover = true;
        reveal.revealMicroCapsuleOnHover();
        assertEqual(reveal.isMicroCapsule, false);

        // Open menu keeps micro-capsule expanded even after pointer leaves
        reveal.setMenuOpen(true);
        pill.hover = false;
        assertEqual(reveal.isMicroCapsule, false);
        reveal.setMenuOpen(false);

        // Pointer in top-margin dead zone above pill keeps micro-capsule open
        setPointer(960, 2);
        reveal.scheduleMicroCollapse(20);
        await sleep(40);
        assertEqual(reveal.isMicroCapsule, false, 'Top-margin dead zone must prevent premature micro-capsule collapse');

        // Pointer leaves dead zone -> collapses back to micro-capsule
        setPointer(960, 300);
        await sleep(50);
        assertEqual(reveal.isMicroCapsule, true);

        reveal.destroy();
        tracker.dispose();
    });

    test('defers unredirect release until fullscreen hide animation completes and clears shrinkingFromExpanded', () => {
        let pendingHideComplete = null;
        const {tracker, compositor, inhibitor, reveal} = createRevealHarness(
            {'hide-in-fullscreen': true, 'fullscreen-hover-reveal': true},
            {
                onFullscreenVisibilityChanged: info => {
                    if (info.shouldHide) {
                        pendingHideComplete = info.onHideComplete;
                        return true;
                    }
                    return false;
                },
            }
        );

        // Start visible on normal desktop
        reveal.setFullscreenState({monitorInFullscreen: false, hideInFullscreen: true});
        assertEqual(inhibitor.inhibited, true);
        assertEqual(compositor.disableCalls, 1);

        // Expand then collapse so shrinkingFromExpanded is true, then enter fullscreen
        reveal.setMode('expanded');
        reveal.setMode('compact');
        assertEqual(reveal.shrinkingFromExpanded, true);

        reveal.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(reveal.hiddenForFullscreen, true);
        assertEqual(reveal.shrinkingFromExpanded, false,
            'Fullscreen hide must clear shrinkingFromExpanded');
        assertEqual(inhibitor.inhibited, true,
            'Unredirect release must be deferred until fullscreen hide slide finishes');
        assertEqual(compositor.enableCalls, 0);
        assert(typeof pendingHideComplete === 'function', 'onHideComplete callback must be provided');

        // Completing the hide animation releases unredirect
        pendingHideComplete();
        assertEqual(inhibitor.inhibited, false);
        assertEqual(compositor.enableCalls, 1);

        // Stale hide completion after reveal must NOT release unredirect
        reveal.revealFromEdgeHover();
        assertEqual(inhibitor.inhibited, true);
        pendingHideComplete();
        assertEqual(inhibitor.inhibited, true,
            'Stale onHideComplete must not release unredirect while revealed');

        // Push notification dismiss transitions cleanly to compact
        reveal.showPushNotification({title: 'Ping'});
        assertEqual(reveal.mode, 'push');
        assertEqual(reveal.dismissPushNotification(), true);
        assertEqual(reveal.mode, 'compact');
        assertEqual(reveal.dismissPushNotification(), false);

        reveal.destroy();
        tracker.dispose();
    });
});

describe('Wave B - IslandInteractionController', () => {
    function createInteractionHarness(settingOverrides = {}) {
        const tracker = new ResourceTracker();
        const settings = new MockSettings(settingOverrides);
        const pill = new MockActor();
        const compactClickActor = new MockActor();
        const microCapsuleActor = new MockActor();
        const interactiveBtn = new MockActor();
        const passiveLabel = new MockActor();
        const stage = new MockStage();

        const modalCalls = {pushed: [], popped: []};
        const volumeSteps = [];
        const workspaceSteps = [];
        const gestures = [];

        const geometry = new IslandGeometryCalculator(settings, {
            compactView: {actor: compactClickActor, getExtraWidth: () => 0},
            microCapsuleView: {actor: microCapsuleActor, getDotCount: () => 2, hasStatusDot: () => false},
            expandedView: {actor: new MockActor(), getPreferredHeight: () => 300},
            getPrimaryMonitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            getScaleFactor: () => 1,
            isActorAlive: a => Boolean(a) && !isObjectDisposed(a),
        });
        geometry.initRelayoutCache(geometry.computeTargetGeometry('compact'));

        const reveal = new IslandRevealController(tracker, settings, {
            geometry,
            hasMicroCapsuleView: true,
            getPill: () => pill,
            getStage: () => stage,
            getPointer: () => [960, 400],
            isObjectDisposed,
            motionEventType: MOCK_CLUTTER.EventType.MOTION,
            eventPropagate: MOCK_CLUTTER.EVENT_PROPAGATE,
        });

        const focusContainer = new MockActor();

        const controller = new IslandInteractionController(tracker, settings, {
            reveal,
            getPill: () => pill,
            compactClickActor,
            isInteractiveCompactActor: target => target === interactiveBtn,
            microCapsuleActor,
            onVolumeStep: delta => volumeSteps.push(delta),
            onWorkspaceStep: step => workspaceSteps.push(step),
            getFocusContainer: () => focusContainer,
            tabDirections: {forward: 10, backward: 20},
            getStage: () => stage,
            pushModal: (actor, params) => {
                const grab = {actor, params};
                modalCalls.pushed.push(grab);
                return grab;
            },
            popModal: grab => modalCalls.popped.push(grab),
            createClickGesture: () => {
                const gesture = new MockSignalObject();
                gestures.push(gesture);
                return gesture;
            },
            isObjectDisposed,
            clutter: MOCK_CLUTTER,
            popupActionMode: 42,
        });

        return {
            tracker,
            settings,
            pill,
            compactClickActor,
            microCapsuleActor,
            interactiveBtn,
            passiveLabel,
            stage,
            reveal,
            controller,
            focusContainer,
            modalCalls,
            volumeSteps,
            workspaceSteps,
            gestures,
        };
    }

    test('suppresses tap-to-expand on interactive compact buttons and expands on passive clicks', () => {
        const {
            tracker,
            compactClickActor,
            interactiveBtn,
            passiveLabel,
            stage,
            reveal,
            controller,
            gestures,
        } = createInteractionHarness();

        // Click on interactive compact button suppresses ClickGesture expand
        stage._eventActor = interactiveBtn;
        compactClickActor.emit('captured-event', {type: () => MOCK_CLUTTER.EventType.BUTTON_PRESS});
        gestures[0].emit('recognize');
        assertEqual(reveal.mode, 'compact');

        // Click on passive compact info expands pill
        stage._eventActor = passiveLabel;
        compactClickActor.emit('captured-event', {type: () => MOCK_CLUTTER.EventType.BUTTON_PRESS});
        gestures[0].emit('recognize');
        assertEqual(reveal.mode, 'expanded');
        assertEqual(reveal.expandSource, 'click');

        controller.destroy();
        tracker.dispose();
    });

    test('routes compact scroll events to workspace switching or volume and propagates outside compact', () => {
        const {tracker, settings, pill, reveal, controller, workspaceSteps, volumeSteps} = createInteractionHarness({
            'workspace-scroll-switch': true,
        });

        // Workspace scroll in compact mode
        const wsResult = pill.emit('scroll-event', {
            get_scroll_direction: () => MOCK_CLUTTER.ScrollDirection.DOWN,
        });
        assertEqual(wsResult, MOCK_CLUTTER.EVENT_STOP);
        assertDeepEqual(workspaceSteps, [1]);

        // Volume scroll when workspace-scroll-switch is disabled
        settings.set('workspace-scroll-switch', false);
        const volResult = pill.emit('scroll-event', {
            is_pointer_emulated: () => false,
            get_scroll_direction: () => MOCK_CLUTTER.ScrollDirection.UP,
        });
        assertEqual(volResult, MOCK_CLUTTER.EVENT_STOP);
        assertEqual(volumeSteps.length, 1);
        assert(volumeSteps[0] > 0);

        // Propagates immediately in expanded mode
        reveal.setMode('expanded');
        const expResult = pill.emit('scroll-event', {
            get_scroll_direction: () => MOCK_CLUTTER.ScrollDirection.DOWN,
        });
        assertEqual(expResult, MOCK_CLUTTER.EVENT_PROPAGATE);

        controller.destroy();
        tracker.dispose();
    });

    test('manages expanded modal-dismiss (Escape, outside click, inside click), focus restore, and ResourceTracker cleanup', () => {
        const {tracker, pill, stage, reveal, controller, modalCalls} = createInteractionHarness();

        const externalFocus = new MockActor();
        const innerChild = new MockActor();
        pill.children.add(innerChild);
        stage._keyFocus = externalFocus;

        reveal.setMode('expanded', {source: 'shortcut'});
        controller.capturePreviousFocus();
        controller.enterExpandedDismissScope();

        assertEqual(modalCalls.pushed.length, 1);
        assertEqual(modalCalls.pushed[0].params.actionMode, 42);

        // Click inside pill propagates and stays expanded
        stage._eventActor = innerChild;
        const insideRes = pill.emit('captured-event', {type: () => MOCK_CLUTTER.EventType.BUTTON_PRESS});
        assertEqual(insideRes, MOCK_CLUTTER.EVENT_PROPAGATE);
        assertEqual(reveal.mode, 'expanded');

        // Outside click collapses and stops propagation
        stage._eventActor = externalFocus;
        const outsideRes = pill.emit('captured-event', {type: () => MOCK_CLUTTER.EventType.BUTTON_PRESS});
        assertEqual(outsideRes, MOCK_CLUTTER.EVENT_STOP);
        assertEqual(reveal.mode, 'compact');

        // Focus inside pill is restored to previous external focus on collapse
        stage._keyFocus = innerChild;
        controller.exitExpandedDismissScope();
        controller.restoreFocusAfterCollapse();
        assertEqual(modalCalls.popped.length, 1);
        assertEqual(externalFocus.grabbedFocusCount, 1);

        // Escape key also collapses
        reveal.setMode('expanded', {source: 'click'});
        controller.enterExpandedDismissScope();
        const escRes = pill.emit('captured-event', {
            type: () => MOCK_CLUTTER.EventType.KEY_PRESS,
            get_key_symbol: () => MOCK_CLUTTER.KEY_Escape,
        });
        assertEqual(escRes, MOCK_CLUTTER.EVENT_STOP);
        assertEqual(reveal.mode, 'compact');

        // Full ResourceTracker teardown disconnects every signal and pops modal grab
        tracker.dispose();
        assertEqual(controller.destroyed, true);
        assertEqual(pill.activeHandlerCount, 0);
        assertEqual(modalCalls.popped.length, 2);
    });

    test('handles Tab/Shift+Tab focus traversal, Edit Mode Escape-first exit, and push banner Escape dismissal', () => {
        const {tracker, pill, stage, reveal, controller, focusContainer} = createInteractionHarness();

        const innerBtn = new MockActor();
        focusContainer.children.add(innerBtn);
        stage._keyFocus = innerBtn;

        reveal.setMode('expanded', {source: 'shortcut'});
        controller.enterExpandedDismissScope();

        // Tab moves focus forward inside focusContainer
        const tabRes = pill.emit('captured-event', {
            type: () => MOCK_CLUTTER.EventType.KEY_PRESS,
            get_key_symbol: () => MOCK_CLUTTER.KEY_Tab,
            get_state: () => 0,
        });
        assertEqual(tabRes, MOCK_CLUTTER.EVENT_STOP);
        assertEqual(focusContainer.navigateFocusCalls.length, 1);
        assertDeepEqual(focusContainer.navigateFocusCalls[0], {
            from: innerBtn,
            direction: 10,
            wrapAround: true,
        });

        // Shift+Tab (via KEY_ISO_Left_Tab or SHIFT_MASK) moves focus backward
        const shiftTabRes = pill.emit('captured-event', {
            type: () => MOCK_CLUTTER.EventType.KEY_PRESS,
            get_key_symbol: () => MOCK_CLUTTER.KEY_ISO_Left_Tab,
            get_state: () => MOCK_CLUTTER.ModifierType.SHIFT_MASK,
        });
        assertEqual(shiftTabRes, MOCK_CLUTTER.EVENT_STOP);
        assertEqual(focusContainer.navigateFocusCalls.length, 2);
        assertDeepEqual(focusContainer.navigateFocusCalls[1], {
            from: innerBtn,
            direction: 20,
            wrapAround: true,
        });

        // First Escape in Edit Mode exits Edit Mode back to Expanded view
        reveal.setEditMode(true);
        assertEqual(reveal.editMode, true);
        const escEditRes = pill.emit('captured-event', {
            type: () => MOCK_CLUTTER.EventType.KEY_PRESS,
            get_key_symbol: () => MOCK_CLUTTER.KEY_Escape,
        });
        assertEqual(escEditRes, MOCK_CLUTTER.EVENT_STOP);
        assertEqual(reveal.editMode, false);
        assertEqual(reveal.mode, 'expanded');

        // Second Escape collapses the island
        const escCollapseRes = pill.emit('captured-event', {
            type: () => MOCK_CLUTTER.EventType.KEY_PRESS,
            get_key_symbol: () => MOCK_CLUTTER.KEY_Escape,
        });
        assertEqual(escCollapseRes, MOCK_CLUTTER.EVENT_STOP);
        assertEqual(reveal.mode, 'compact');
        controller.exitExpandedDismissScope();

        // Escape dismisses an active push banner cleanly
        reveal.setMode('push');
        controller.enterPushDismissScope();
        const escPushRes = stage.emit('captured-event', {
            type: () => MOCK_CLUTTER.EventType.KEY_PRESS,
            get_key_symbol: () => MOCK_CLUTTER.KEY_Escape,
        });
        assertEqual(escPushRes, MOCK_CLUTTER.EVENT_STOP);
        assertEqual(reveal.mode, 'compact');

        controller.destroy();
        tracker.dispose();
        assertEqual(stage.activeHandlerCount, 0);
    });
});

describe('Wave B - IslandShell Thin Orchestrator Architecture Contracts', () => {
    test('IslandShell delegates cleanly to the 3 extracted controllers with zero services/ imports', async () => {
        const [shellSrc, geomSrc, interactSrc, revealSrc] = await Promise.all([
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/ui/islandInteractionController.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
        ]);

        assert(shellSrc.includes("from './islandGeometry.js'"), 'IslandShell must import IslandGeometryCalculator');
        assert(shellSrc.includes("from './islandInteractionController.js'"), 'IslandShell must import IslandInteractionController');
        assert(shellSrc.includes("from './islandRevealController.js'"), 'IslandShell must import IslandRevealController');

        const shellLines = shellSrc.split('\n').length;
        assert(shellLines < 700, `Thin IslandShell orchestrator should be < 700 lines (got ${shellLines})`);

        for (const [name, src] of [
            ['islandShell.js', shellSrc],
            ['islandGeometry.js', geomSrc],
            ['islandInteractionController.js', interactSrc],
            ['islandRevealController.js', revealSrc],
        ]) {
            assert(!/from\s+['"]\.\.\/services\//.test(src), `${name} must not import ../services/`);
        }
    });
});

// Allow running this file standalone via `gjs -m tests/waveBIslandShell.test.js`
if (System.programInvocationName?.endsWith('waveBIslandShell.test.js')) {
    const loop = new GLib.MainLoop(null, false);
    let exitCode = 1;
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        runSuites()
            .then(({failed}) => {
                exitCode = failed === 0 ? 0 : 1;
            })
            .catch(err => {
                printerr(err?.stack ?? String(err));
                exitCode = 1;
            })
            .finally(() => loop.quit());
        return GLib.SOURCE_REMOVE;
    });
    loop.run();
    System.exit(exitCode);
}
