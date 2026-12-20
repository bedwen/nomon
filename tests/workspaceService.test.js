/**
 * tests/workspaceService.test.js
 *
 * Unit tests for the 3-layer Workspace Switcher:
 * - WorkspaceService state tracking, signal deduplication, direct/relative switching,
 *   bounds clamping, safe timestamps, and ResourceTracker cleanup
 * - WorkspaceScrollController discrete & smooth scroll handling without runaway jumping
 * - Layer 1/2/3 UI, accessibility, schema, and prefs contracts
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
import {canHoverExpand} from '../extensions/island/logic/fullscreenPolicy.js';
import {computeHorizontalScrollTarget} from '../extensions/island/logic/motionMath.js';
import {
    DEFAULT_SCROLL_DIRECTIONS,
    DEFAULT_VOLUME_SCROLL_STEP,
    WorkspaceScrollController,
    resolveVolumeScrollDelta,
} from '../extensions/island/logic/workspaceLogic.js';
import {WorkspaceService} from '../extensions/island/services/workspaceService.js';

/**
 * Deterministic mock Meta.WorkspaceManager for pure GJS testing.
 */
class MockWorkspaceManager {
    constructor(count = 4, activeIndex = 0) {
        this._nextHandlerId = 1;
        this._handlers = new Map();
        this.disconnectedIds = [];
        this.activations = [];
        this._activeIndex = activeIndex;
        this._workspaces = [];
        this._rebuildWorkspaces(count);
    }

    _rebuildWorkspaces(count) {
        this._workspaces = [];
        for (let i = 0; i < count; i++) {
            const idx = i;
            this._workspaces.push({
                index: () => idx,
                activate: timestamp => {
                    this.activations.push({index: idx, timestamp});
                    this._activeIndex = idx;
                    this.emit('active-workspace-changed');
                },
            });
        }
        if (count === 0)
            this._activeIndex = -1;
        else if (this._activeIndex >= count)
            this._activeIndex = count - 1;
    }

    get n_workspaces() {
        return this._workspaces.length;
    }

    get_n_workspaces() {
        return this._workspaces.length;
    }

    get_active_workspace_index() {
        return this._activeIndex;
    }

    get_workspace_by_index(index) {
        return this._workspaces[index] ?? null;
    }

    connect(signal, callback) {
        const id = this._nextHandlerId++;
        this._handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this.disconnectedIds.push(id);
        this._handlers.delete(id);
    }

    emit(signal) {
        for (const entry of Array.from(this._handlers.values())) {
            if (entry.signal === signal)
                entry.callback(this);
        }
    }

    setActiveIndex(index) {
        this._activeIndex = index;
        this.emit('active-workspace-changed');
    }

    addWorkspace() {
        this._rebuildWorkspaces(this._workspaces.length + 1);
        this.emit('workspace-added');
        this.emit('notify::n-workspaces');
    }

    removeWorkspace() {
        if (this._workspaces.length === 0)
            return;
        this._rebuildWorkspaces(this._workspaces.length - 1);
        this.emit('workspace-removed');
        this.emit('notify::n-workspaces');
    }

    reorderActiveTo(index) {
        this._activeIndex = index;
        this.emit('workspaces-reordered');
    }

    get activeHandlerCount() {
        return this._handlers.size;
    }
}

function createScrollEvent({direction, dx = 0, dy = 0, emulated = false}) {
    return {
        get_scroll_direction: () => direction,
        get_scroll_delta: () => [dx, dy],
        is_pointer_emulated: () => emulated,
    };
}

describe('services/workspaceService.js - WorkspaceService', () => {
    test('emits initial workspace state and updates cleanly on manager signals', () => {
        const tracker = new ResourceTracker();
        const wm = new MockWorkspaceManager(3, 1);
        const states = [];

        const service = new WorkspaceService(tracker, state => states.push(state), {
            workspaceManager: wm,
            getCurrentTime: () => 12345,
        });

        assertEqual(states.length, 1);
        assertDeepEqual(states[0], {activeIndex: 1, displayIndex: 2, count: 3});
        assertEqual(service.activeIndex, 1);
        assertEqual(service.displayIndex, 2);
        assertEqual(service.count, 3);

        // Switching active workspace emits updated state
        wm.setActiveIndex(2);
        assertEqual(states.length, 2);
        assertDeepEqual(states[1], {activeIndex: 2, displayIndex: 3, count: 3});

        // Adding a workspace fires both workspace-added and notify::n-workspaces,
        // but state deduplication ensures only one emission
        wm.addWorkspace();
        assertEqual(states.length, 3);
        assertDeepEqual(states[2], {activeIndex: 2, displayIndex: 3, count: 4});

        // Removing workspaces clamps activeIndex and updates count
        wm.removeWorkspace();
        wm.removeWorkspace();
        assertEqual(states.length, 5);
        assertDeepEqual(states[4], {activeIndex: 1, displayIndex: 2, count: 2});

        tracker.dispose();
    });

    test('activateWorkspace() validates bounds, avoids redundant calls, and uses safe timestamp', () => {
        const tracker = new ResourceTracker();
        const wm = new MockWorkspaceManager(4, 1);
        let clock = 98765;

        const service = new WorkspaceService(tracker, () => {}, {
            workspaceManager: wm,
            getCurrentTime: () => clock,
        });

        // Out-of-bounds and invalid inputs return false
        assertEqual(service.activateWorkspace(-1), false);
        assertEqual(service.activateWorkspace(4), false);
        assertEqual(service.activateWorkspace(Number.NaN), false);
        assertEqual(service.activateWorkspace(1), false); // Already active
        assertEqual(wm.activations.length, 0);

        // Valid switch activates with current timestamp
        assertEqual(service.activateWorkspace(3), true);
        assertDeepEqual(wm.activations, [{index: 3, timestamp: 98765}]);
        assertEqual(service.activeIndex, 3);
        assertEqual(service.displayIndex, 4);

        // Non-finite or throwing timestamp falls back safely to 0
        const tracker2 = new ResourceTracker();
        const wm2 = new MockWorkspaceManager(2, 0);
        const service2 = new WorkspaceService(tracker2, () => {}, {
            workspaceManager: wm2,
            getCurrentTime: () => {
                throw new Error('unavailable');
            },
        });
        assertEqual(service2.activateWorkspace(1), true);
        assertDeepEqual(wm2.activations, [{index: 1, timestamp: 0}]);

        tracker.dispose();
        tracker2.dispose();
    });

    test('switchRelative() steps forward/backward and clamps at boundaries', () => {
        const tracker = new ResourceTracker();
        const wm = new MockWorkspaceManager(3, 0);

        const service = new WorkspaceService(tracker, () => {}, {
            workspaceManager: wm,
            getCurrentTime: () => 500,
        });

        // At first workspace (0), stepping backward is clamped (no-op)
        assertEqual(service.switchRelative(-1), false);
        assertEqual(wm.activations.length, 0);

        // Step forward to 1, then to 2
        assertEqual(service.switchRelative(1), true);
        assertEqual(service.activeIndex, 1);
        assertEqual(service.switchRelative(1), true);
        assertEqual(service.activeIndex, 2);

        // At last workspace (2), stepping forward is clamped (no-op)
        assertEqual(service.switchRelative(1), false);
        assertEqual(service.activeIndex, 2);

        // Zero or NaN delta is a no-op
        assertEqual(service.switchRelative(0), false);
        assertEqual(service.switchRelative(Number.NaN), false);

        // Large negative delta clamps to 0
        assertEqual(service.switchRelative(-10), true);
        assertEqual(service.activeIndex, 0);

        tracker.dispose();
    });

    test('disconnects all workspace_manager signals on destroy() and tracker.dispose()', () => {
        const tracker1 = new ResourceTracker();
        const wm1 = new MockWorkspaceManager(3, 0);
        const states1 = [];

        const service1 = new WorkspaceService(tracker1, state => states1.push(state), {
            workspaceManager: wm1,
        });
        assert(wm1.activeHandlerCount > 0, 'Should subscribe to workspace manager signals');
        const initialCount = states1.length;

        service1.destroy();
        service1.destroy(); // Idempotent
        assertEqual(wm1.activeHandlerCount, 0, 'destroy() must disconnect all handlers');

        wm1.setActiveIndex(2);
        assertEqual(states1.length, initialCount, 'No updates should emit after destroy()');
        assertEqual(service1.activateWorkspace(1), false);
        assertEqual(service1.switchRelative(1), false);
        tracker1.dispose();

        // Also verify automatic cleanup via tracker.dispose()
        const tracker2 = new ResourceTracker();
        const wm2 = new MockWorkspaceManager(3, 0);
        new WorkspaceService(tracker2, () => {}, {workspaceManager: wm2});
        assert(wm2.activeHandlerCount > 0, 'Should subscribe to workspace manager signals');

        tracker2.dispose();
        assertEqual(wm2.activeHandlerCount, 0, 'tracker.dispose() must disconnect all handlers');
    });

    test('handles null workspaceManager and zero workspaces gracefully', () => {
        const tracker = new ResourceTracker();
        const states = [];

        const service = new WorkspaceService(tracker, state => states.push(state), {
            workspaceManager: null,
        });
        assertDeepEqual(service.getState(), {activeIndex: -1, displayIndex: 1, count: 0});
        assertEqual(service.activateWorkspace(0), false);
        assertEqual(service.switchRelative(1), false);
        assertEqual(states.length, 1);

        tracker.dispose();
    });

    test('emits updated state on workspaces-reordered and disconnects cleanly on destroy()', () => {
        const tracker = new ResourceTracker();
        const wm = new MockWorkspaceManager(4, 0);
        const states = [];

        const service = new WorkspaceService(tracker, state => states.push(state), {
            workspaceManager: wm,
        });
        assertEqual(states.length, 1);
        assertDeepEqual(states[0], {activeIndex: 0, displayIndex: 1, count: 4});

        // Reordering workspaces shifts the active workspace index
        wm.reorderActiveTo(2);
        assertEqual(states.length, 2);
        assertDeepEqual(states[1], {activeIndex: 2, displayIndex: 3, count: 4});

        // Duplicate reorder without index change is deduplicated
        wm.reorderActiveTo(2);
        assertEqual(states.length, 2);

        // destroy() must disconnect workspaces-reordered
        service.destroy();
        assertEqual(wm.activeHandlerCount, 0, 'destroy() must disconnect workspaces-reordered');
        wm.reorderActiveTo(1);
        assertEqual(states.length, 2, 'No updates should emit after destroy()');

        tracker.dispose();
    });

    test('handles many-workspace state transitions cleanly (12 workspaces)', () => {
        const tracker = new ResourceTracker();
        const wm = new MockWorkspaceManager(12, 0);
        const states = [];

        const service = new WorkspaceService(tracker, state => states.push(state), {
            workspaceManager: wm,
            getCurrentTime: () => 4200,
        });
        assertDeepEqual(states[0], {activeIndex: 0, displayIndex: 1, count: 12});

        // Jump to workspace 12 (index 11) and verify bounds clamping
        assertEqual(service.activateWorkspace(11), true);
        assertDeepEqual(states[states.length - 1], {activeIndex: 11, displayIndex: 12, count: 12});
        assertEqual(service.switchRelative(1), false);
        assertEqual(service.activateWorkspace(12), false);

        // Step backward into middle of 12-workspace strip and back to first
        assertEqual(service.switchRelative(-4), true);
        assertDeepEqual(states[states.length - 1], {activeIndex: 7, displayIndex: 8, count: 12});
        assertEqual(service.activateWorkspace(0), true);
        assertDeepEqual(states[states.length - 1], {activeIndex: 0, displayIndex: 1, count: 12});

        tracker.dispose();
    });
});

describe('services/workspaceService.js - WorkspaceScrollController', () => {
    test('handles discrete UP/DOWN/LEFT/RIGHT directions and ignores emulated discrete events', () => {
        let now = 1000;
        const controller = new WorkspaceScrollController({getNowMs: () => now});
        const D = DEFAULT_SCROLL_DIRECTIONS;

        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.UP}), D), -1);
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.DOWN}), D), 1);
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.LEFT}), D), -1);
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.RIGHT}), D), 1);

        // Emulated discrete events must be ignored to avoid double-stepping with smooth scroll
        assertEqual(
            controller.handleScrollEvent(createScrollEvent({direction: D.DOWN, emulated: true}), D),
            0
        );
    });

    test('accumulates smooth scroll deltas and enforces cooldown to prevent runaway jumping', () => {
        let now = 1000;
        const controller = new WorkspaceScrollController({
            threshold: 1.0,
            cooldownMs: 180,
            resetGapMs: 250,
            getNowMs: () => now,
        });
        const D = DEFAULT_SCROLL_DIRECTIONS;

        // Sub-threshold deltas accumulate without firing prematurely
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: 0.4}), D), 0);
        now += 16;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: 0.4}), D), 0);
        now += 16;
        // Crossing threshold triggers +1
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: 0.4}), D), 1);

        // Rapid momentum events inside cooldown window must NOT cause runaway jumping
        now += 20;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: 1.5}), D), 0);
        now += 50;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: 2.0}), D), 0);

        // Once cooldown elapses, next full gesture triggers cleanly
        now += 150;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: -1.1}), D), -1);
    });

    test('resets smooth accumulator on direction reversal, zero momentum stop, and idle gap', () => {
        let now = 2000;
        const controller = new WorkspaceScrollController({
            threshold: 1.0,
            cooldownMs: 100,
            resetGapMs: 200,
            getNowMs: () => now,
        });
        const D = DEFAULT_SCROLL_DIRECTIONS;

        // Partial positive scroll, then reverse direction
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: 0.8}), D), 0);
        now += 16;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: -0.6}), D), 0);
        now += 16;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: -0.5}), D), -1);

        // Wait past cooldown, build partial delta, then pause past resetGapMs
        now += 150;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: 0.7}), D), 0);
        now += 300; // Exceeds resetGapMs (200)
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dy: 0.5}), D), 0);

        // Zero delta (touchpad finger lift) clears partial delta
        now += 16;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dx: 0, dy: 0}), D), 0);
        now += 16;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dx: 0.6, dy: 0}), D), 0);
        now += 16;
        assertEqual(controller.handleScrollEvent(createScrollEvent({direction: D.SMOOTH, dx: 0.5, dy: 0}), D), 1);
    });

    test('volume fallback mode handles discrete, emulated, and smooth touchpad scroll events', () => {
        let now = 3000;
        const volumeScroll = new WorkspaceScrollController({
            allowHorizontal: false,
            threshold: 1.0,
            cooldownMs: 40,
            resetGapMs: 250,
            getNowMs: () => now,
        });
        const D = DEFAULT_SCROLL_DIRECTIONS;

        // Discrete UP -> +0.05, DOWN -> -0.05
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.UP}), D, DEFAULT_VOLUME_SCROLL_STEP),
            0.05
        );
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.DOWN}), D, DEFAULT_VOLUME_SCROLL_STEP),
            -0.05
        );

        // Horizontal discrete & smooth events do not alter volume
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.LEFT}), D, DEFAULT_VOLUME_SCROLL_STEP),
            0
        );
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.RIGHT}), D, DEFAULT_VOLUME_SCROLL_STEP),
            0
        );
        now += 100;
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.SMOOTH, dx: 2.0, dy: 0}), D),
            0
        );

        // Emulated discrete events are ignored
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.UP, emulated: true}), D),
            0
        );

        // Smooth touchpad dy < 0 maps to +0.05, dy > 0 maps to -0.05
        now += 100;
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.SMOOTH, dy: -0.6}), D),
            0
        );
        now += 16;
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.SMOOTH, dy: -0.5}), D),
            0.05
        );

        // Cooldown suppresses rapid momentum burst
        now += 10;
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.SMOOTH, dy: 1.5}), D),
            0
        );

        // After cooldown elapses, smooth downward scroll maps to -0.05
        now += 50;
        assertEqual(
            resolveVolumeScrollDelta(volumeScroll, createScrollEvent({direction: D.SMOOTH, dy: 1.2}), D),
            -0.05
        );
    });
});

describe('Island Hover Guard & Horizontal Workspace Scroll Math', () => {
    test('canHoverExpand() only permits expansion while alive, visible, outside fullscreen/overview, and compact', () => {
        assertEqual(canHoverExpand({
            destroyed: false,
            hiddenForFullscreen: false,
            inFullscreen: false,
            fullscreenPeek: false,
            inOverview: false,
            mode: 'compact',
        }), true);

        assertEqual(canHoverExpand({destroyed: true, mode: 'compact'}), false);
        assertEqual(canHoverExpand({hiddenForFullscreen: true, mode: 'compact'}), false);
        assertEqual(canHoverExpand({inFullscreen: true, mode: 'compact'}), false);
        assertEqual(canHoverExpand({fullscreenPeek: true, mode: 'compact'}), false);
        assertEqual(canHoverExpand({inOverview: true, mode: 'compact'}), false);
        assertEqual(canHoverExpand({mode: 'expanded'}), false);
        assertEqual(canHoverExpand({mode: 'push'}), false);
    });

    test('computeHorizontalScrollTarget() scrolls active pill into view across 12 workspaces and guards unallocated states', () => {
        // 12 pills * 30px each = 360px total width inside 220px viewport
        // Pill 10 at [270, 294] is right of viewport [0, 220] -> scrolls to 74
        assertEqual(computeHorizontalScrollTarget({
            current: 0,
            lower: 0,
            upper: 360,
            pageSize: 220,
            actorLeft: 270,
            actorRight: 294,
        }), 74);

        // Pill 2 at [30, 54] is left of viewport [100, 320] -> scrolls left to 30
        assertEqual(computeHorizontalScrollTarget({
            current: 100,
            lower: 0,
            upper: 360,
            pageSize: 220,
            actorLeft: 30,
            actorRight: 54,
        }), 30);

        // Pill already fully visible inside [100, 320] -> no scroll needed (null)
        assertEqual(computeHorizontalScrollTarget({
            current: 100,
            lower: 0,
            upper: 360,
            pageSize: 220,
            actorLeft: 150,
            actorRight: 174,
        }), null);

        // Fits without scrolling (1-6 workspaces: upper <= pageSize) -> null
        assertEqual(computeHorizontalScrollTarget({
            current: 0,
            lower: 0,
            upper: 180,
            pageSize: 220,
            actorLeft: 120,
            actorRight: 144,
        }), null);

        // Headless / unallocated states (zero pageSize or NaN) -> safe null
        assertEqual(computeHorizontalScrollTarget({
            current: 0,
            lower: 0,
            upper: 360,
            pageSize: 0,
            actorLeft: 0,
            actorRight: 24,
        }), null);
        assertEqual(computeHorizontalScrollTarget({
            current: Number.NaN,
            lower: 0,
            upper: 360,
            pageSize: 220,
            actorLeft: 0,
            actorRight: 24,
        }), null);
    });
});

describe('Workspace Switcher - Layer 1/2/3 Integration & Accessibility Contracts', () => {
    test('compactView.js provides accessible workspace badge outside clickActor', async () => {
        const src = await readTextFile('extensions/island/ui/compactView.js');

        assert(src.includes('nomon-island-workspace-badge'), 'Should style compact workspace badge');
        assert(src.includes("accessible_name: 'Workspace 1, toggle Activities Overview'"),
            'Workspace badge St.Button must set accessible_name at construction');
        assert(src.includes('can_focus: true'), 'Workspace badge must be keyboard focusable');
        assert(src.includes('tracker.connect(this._workspaceBtn'), 'Badge click must be tracked via ResourceTracker');
    });

    test('workspaceSectionView.js manages dynamic pills with createScope(), horizontal ScrollView, and accessibility', async () => {
        const src = await readTextFile('extensions/island/ui/workspaceSectionView.js');

        assert(src.includes('this._tracker.createScope()'), 'Dynamic pills must use ResourceTracker.createScope()');
        assert(src.includes('this._pillScope.dispose()'), 'Must dispose child scope before rebuilding pills');
        assert(src.includes('accessible_name: `Switch to workspace ${displayIndex}`'),
            'Every workspace pill St.Button must set accessible_name at construction');
        assert(src.includes('nomon-island-workspace-pill-active'), 'Must highlight active workspace pill');
        assert(src.includes('new St.ScrollView('), 'Workspace pills must be wrapped in an St.ScrollView');
        assert(src.includes("style_class: 'nomon-island-workspace-scroll'"), 'ScrollView must use nomon-island-workspace-scroll style class');
        assert(src.includes('this._pillsScroll.set_child(this._pillsBox)'), 'ScrollView must attach pillsBox via GNOME Shell 50 set_child() API');
        assert(src.includes('computeHorizontalScrollTarget('), 'WorkspaceSectionView must keep active pill scrolled into view');
    });

    test('islandShell.js, extension.js, schema, and prefs wire all 3 workspace layers and Wave 5 fixes', async () => {
        const [shellSrc, interactSrc, revealSrc, fsCoordSrc, extSrc, coordSrc, schemaSrc, prefsSrc, cssSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandInteractionController.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
            readTextFile('extensions/island/ui/fullscreenRevealCoordinator.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/services/pillSettingsCoordinator.js'),
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('extensions/island/prefs.js'),
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        assert(interactSrc.includes('workspace-scroll-switch'), 'IslandInteractionController must check workspace-scroll-switch setting');
        assert(interactSrc.includes('WorkspaceScrollController'), 'IslandInteractionController must use WorkspaceScrollController');
        assert(interactSrc.includes('resolveVolumeScrollDelta('), 'IslandInteractionController must support smooth touchpad scrolling for volume');
        assert(
            interactSrc.includes("if (this._reveal.mode !== 'compact')\n            return this._clutter.EVENT_PROPAGATE;"),
            'IslandInteractionController scroll-event must propagate immediately outside compact mode'
        );
        assert(interactSrc.includes('canHoverExpand('), 'IslandInteractionController _hoverOpenTimer callback must guard hover expansion');
        assert(shellSrc.includes('cancelHoverTimers()'), 'IslandShell must expose cancelHoverTimers() for compact control callbacks');
        assert(
            revealSrc.includes('setExpanded(expanded) {\n        this._cancelAllHoverTimers();'),
            'IslandRevealController.setExpanded() must cancel hover timers at entry'
        );
        assert(
            revealSrc.includes('setMode(nextMode, {source = \'manual\', focus = false} = {}) {\n        this._cancelAllHoverTimers();'),
            'IslandRevealController.setMode() must cancel hover timers at entry'
        );
        assert(
            fsCoordSrc.includes('if (shouldHide)\n            this._onCancelAllHoverTimers?.();') &&
            revealSrc.includes('onCancelAllHoverTimers: () => this._cancelAllHoverTimers()'),
            'FullscreenRevealCoordinator.applyVisibility() must cancel hover timers on fullscreen hide'
        );
        assert(extSrc.includes('WorkspaceService'), 'extension.js must wire WorkspaceService');
        assert(extSrc.includes('WorkspaceSectionView'), 'extension.js must wire WorkspaceSectionView');
        assert(extSrc.includes('PillSettingsCoordinator') && coordSrc.includes("'show-workspace-indicator'"),
            'extension.js and PillSettingsCoordinator must watch show-workspace-indicator');
        assert(extSrc.includes('shell?.cancelHoverTimers()'), 'extension.js must cancel hover timers before compact control callbacks');
        assert(schemaSrc.includes('name="show-workspace-indicator"'), 'Schema must define show-workspace-indicator');
        assert(schemaSrc.includes('name="workspace-scroll-switch"'), 'Schema must define workspace-scroll-switch');
        assert(prefsSrc.includes("'show-workspace-indicator'"), 'prefs.js must expose show-workspace-indicator toggle');
        assert(prefsSrc.includes("'workspace-scroll-switch'"), 'prefs.js must expose workspace-scroll-switch toggle');
        assert(cssSrc.includes('.nomon-island-workspace-badge'), 'stylesheet.css must style compact workspace badge');
        assert(cssSrc.includes('.nomon-island-workspace-scroll'), 'stylesheet.css must style workspace horizontal ScrollView');
        assert(cssSrc.includes('.nomon-island-workspace-pill-active'), 'stylesheet.css must style active workspace pill');
        assert(visualSrc.includes('nomon-island-workspace-badge'), 'Visual test scenario must verify compact workspace badge');
        assert(visualSrc.includes('nomon-island-workspace-row'), 'Visual test scenario must verify expanded workspace row');
        assert(visualSrc.includes('06b-workspace-switch'), 'Visual test scenario must capture workspace switch screenshot');
    });
});

// Allow running this file standalone via `gjs -m tests/workspaceService.test.js`
if (System.programInvocationName?.endsWith('workspaceService.test.js')) {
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
