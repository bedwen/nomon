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
import {
    DEFAULT_SCROLL_DIRECTIONS,
    WorkspaceScrollController,
    WorkspaceService,
} from '../extensions/island/services/workspaceService.js';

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

    test('workspaceSectionView.js manages dynamic pills with createScope() and accessibility', async () => {
        const src = await readTextFile('extensions/island/ui/workspaceSectionView.js');

        assert(src.includes('this._tracker.createScope()'), 'Dynamic pills must use ResourceTracker.createScope()');
        assert(src.includes('this._pillScope.dispose()'), 'Must dispose child scope before rebuilding pills');
        assert(src.includes('accessible_name: `Switch to workspace ${displayIndex}`'),
            'Every workspace pill St.Button must set accessible_name at construction');
        assert(src.includes('nomon-island-workspace-pill-active'), 'Must highlight active workspace pill');
    });

    test('islandShell.js, extension.js, schema, and prefs wire all 3 workspace layers', async () => {
        const [shellSrc, extSrc, schemaSrc, prefsSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('extensions/island/prefs.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(shellSrc.includes('workspace-scroll-switch'), 'IslandShell must check workspace-scroll-switch setting');
        assert(shellSrc.includes('WorkspaceScrollController'), 'IslandShell must use WorkspaceScrollController');
        assert(extSrc.includes('WorkspaceService'), 'extension.js must wire WorkspaceService');
        assert(extSrc.includes('WorkspaceSectionView'), 'extension.js must wire WorkspaceSectionView');
        assert(extSrc.includes("'show-workspace-indicator'"), 'extension.js must watch show-workspace-indicator');
        assert(schemaSrc.includes('name="show-workspace-indicator"'), 'Schema must define show-workspace-indicator');
        assert(schemaSrc.includes('name="workspace-scroll-switch"'), 'Schema must define workspace-scroll-switch');
        assert(prefsSrc.includes("'show-workspace-indicator'"), 'prefs.js must expose show-workspace-indicator toggle');
        assert(prefsSrc.includes("'workspace-scroll-switch'"), 'prefs.js must expose workspace-scroll-switch toggle');
        assert(cssSrc.includes('.nomon-island-workspace-badge'), 'stylesheet.css must style compact workspace badge');
        assert(cssSrc.includes('.nomon-island-workspace-pill-active'), 'stylesheet.css must style active workspace pill');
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
