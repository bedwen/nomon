/**
 * tests/dockAutoHide.test.js
 *
 * Comprehensive unit tests for automatic Dash to Dock / Ubuntu Dock auto-hide
 * management when Nomon Inset framing is enabled or disabled:
 * - Pure logic (`extensions/inset/logic/dockAutoHideLogic.js`)
 * - Full `DockAutoHideService` lifecycle with `ResourceTracker` and mock GSettings:
 *   - Auto-hide originally ON -> saved & disabled -> restored on inset off / disable
 *   - Auto-hide originally OFF -> untouched (never force-enabled)
 *   - Missing schema / missing keys / non-writable keys -> safe no-op
 *   - GNOME Shell restart/crash persistence & recovery
 *   - Lock-screen (`unlock-dialog` / `isLocked`) disable preserves saved state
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
    DOCK_AUTOHIDE_KEYS,
    DOCK_SAVED_STATE_KEYS,
    isDockAutoHideActive,
    planDisableDockAutoHide,
    planRestoreDockAutoHide,
    shouldRestoreOnDisable,
} from '../extensions/inset/logic/dockAutoHideLogic.js';
import {DockAutoHideService} from '../extensions/inset/services/dockAutoHideService.js';

class MockGSettings {
    constructor(initial = {}, {writableKeys = null} = {}) {
        this._values = new Map(Object.entries(initial));
        this._writableKeys = writableKeys ? new Set(writableKeys) : null;
        this._handlers = new Map();
        this._nextId = 1;
        this.writeLog = [];
        this.settings_schema = {
            has_key: key => this._values.has(key),
        };
    }

    connect(signal, callback) {
        const id = this._nextId++;
        this._handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this._handlers.delete(id);
    }

    is_writable(key) {
        if (!this._values.has(key))
            return false;
        if (this._writableKeys === null)
            return true;
        return this._writableKeys.has(key);
    }

    get_boolean(key) {
        if (!this._values.has(key))
            throw new Error(`Missing key: ${key}`);
        return Boolean(this._values.get(key));
    }

    set_boolean(key, value) {
        if (!this.is_writable(key))
            throw new Error(`Key not writable: ${key}`);
        const next = Boolean(value);
        this._values.set(key, next);
        this.writeLog.push({key, value: next});
        const sig = `changed::${key}`;
        for (const entry of Array.from(this._handlers.values())) {
            if (entry.signal === sig)
                entry.callback(this, key);
        }
    }

    get activeHandlerCount() {
        return this._handlers.size;
    }
}

function createInsetSettings(overrides = {}) {
    return new MockGSettings({
        'inset-enabled': true,
        [DOCK_SAVED_STATE_KEYS.HAS_SAVED]: false,
        [DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED]: true,
        [DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE]: false,
        ...overrides,
    });
}

describe('dockAutoHideLogic: Pure Planners & Session Mode Guards', () => {
    test('isDockAutoHideActive detects auto-hide via dock-fixed=false or autohide=true', () => {
        assertEqual(isDockAutoHideActive({hasDockFixed: true, dockFixed: false, hasAutohide: true, autohide: false}), true);
        assertEqual(isDockAutoHideActive({hasDockFixed: true, dockFixed: true, hasAutohide: true, autohide: true}), true);
        assertEqual(isDockAutoHideActive({hasDockFixed: true, dockFixed: false, hasAutohide: true, autohide: true}), true);
        assertEqual(isDockAutoHideActive({hasDockFixed: true, dockFixed: true, hasAutohide: true, autohide: false}), false);
        assertEqual(isDockAutoHideActive({hasDockFixed: false, hasAutohide: false}), false);
    });

    test('planDisableDockAutoHide handles active, inactive, already-saved, and read-only dock states', () => {
        // Active auto-hide with writable keys -> saves original values and disables both
        const activePlan = planDisableDockAutoHide({
            hasSavedState: false,
            dockState: {
                hasDockFixed: true,
                dockFixed: false,
                dockFixedWritable: true,
                hasAutohide: true,
                autohide: true,
                autohideWritable: true,
            },
        });
        assertDeepEqual(activePlan, {
            shouldSave: true,
            savedDockFixed: false,
            savedAutohide: true,
            writes: [
                {key: DOCK_AUTOHIDE_KEYS.DOCK_FIXED, value: true},
                {key: DOCK_AUTOHIDE_KEYS.AUTOHIDE, value: false},
            ],
        });

        // Already fixed (auto-hide off) -> no-op
        const inactivePlan = planDisableDockAutoHide({
            hasSavedState: false,
            dockState: {
                hasDockFixed: true,
                dockFixed: true,
                dockFixedWritable: true,
                hasAutohide: true,
                autohide: false,
                autohideWritable: true,
            },
        });
        assertDeepEqual(inactivePlan, {
            shouldSave: false,
            savedDockFixed: null,
            savedAutohide: null,
            writes: [],
        });

        // Already saved (e.g. after GNOME Shell restart) -> never overwrites saved state
        const restartPlan = planDisableDockAutoHide({
            hasSavedState: true,
            dockState: {
                hasDockFixed: true,
                dockFixed: true,
                dockFixedWritable: true,
                hasAutohide: true,
                autohide: false,
                autohideWritable: true,
            },
        });
        assertEqual(restartPlan.shouldSave, false);
        assertDeepEqual(restartPlan.writes, []);

        // Non-writable keys -> refuses to save bogus state and performs no writes
        const readOnlyPlan = planDisableDockAutoHide({
            hasSavedState: false,
            dockState: {
                hasDockFixed: true,
                dockFixed: false,
                dockFixedWritable: false,
                hasAutohide: true,
                autohide: true,
                autohideWritable: false,
            },
        });
        assertEqual(readOnlyPlan.shouldSave, false);
        assertDeepEqual(readOnlyPlan.writes, []);
    });

    test('planRestoreDockAutoHide restores only when saved state exists and never force-enables', () => {
        const noOp = planRestoreDockAutoHide({
            hasSavedState: false,
            dockState: {
                hasDockFixed: true,
                dockFixed: true,
                dockFixedWritable: true,
                hasAutohide: true,
                autohide: false,
                autohideWritable: true,
            },
        });
        assertDeepEqual(noOp, {shouldClear: false, writes: []});

        const restore = planRestoreDockAutoHide({
            hasSavedState: true,
            savedDockFixed: false,
            savedAutohide: true,
            dockState: {
                hasDockFixed: true,
                dockFixed: true,
                dockFixedWritable: true,
                hasAutohide: true,
                autohide: false,
                autohideWritable: true,
            },
        });
        assertDeepEqual(restore, {
            shouldClear: true,
            writes: [
                {key: DOCK_AUTOHIDE_KEYS.DOCK_FIXED, value: false},
                {key: DOCK_AUTOHIDE_KEYS.AUTOHIDE, value: true},
            ],
        });
    });

    test('shouldRestoreOnDisable skips lock-screen and unlock-dialog session transitions', () => {
        assertEqual(shouldRestoreOnDisable({sessionMode: 'user', isLocked: false}), true);
        assertEqual(shouldRestoreOnDisable({sessionMode: 'unlock-dialog', isLocked: false}), false);
        assertEqual(shouldRestoreOnDisable({sessionMode: 'user', isLocked: true}), false);
    });
});

describe('DockAutoHideService: Full Lifecycle, Persistence & Safety', () => {
    test('auto-hide originally ON -> saved & disabled on Inset ON -> restored on Inset OFF and on disable()', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({'inset-enabled': true});
        const dockSettings = new MockGSettings({'dock-fixed': false, autohide: true});

        new DockAutoHideService(tracker, insetSettings, {
            openDockSettings: () => dockSettings,
        });

        // Immediately disabled dock auto-hide and persisted pre-inset state
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), false);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED), false);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE), true);

        // Turning Inset OFF restores original dock auto-hide and clears saved state
        insetSettings.set_boolean('inset-enabled', false);
        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        // Turning Inset ON again re-saves and disables dock auto-hide
        insetSettings.set_boolean('inset-enabled', true);
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), false);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);

        // Disabling the extension restores original dock auto-hide and disconnects signals
        tracker.dispose();
        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
        assertEqual(insetSettings.activeHandlerCount, 0);
    });

    test('auto-hide originally OFF -> untouched across enable, toggles, and disable', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({'inset-enabled': true});
        const dockSettings = new MockGSettings({'dock-fixed': true, autohide: false});

        new DockAutoHideService(tracker, insetSettings, {
            openDockSettings: () => dockSettings,
        });

        assertEqual(dockSettings.writeLog.length, 0);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        insetSettings.set_boolean('inset-enabled', false);
        insetSettings.set_boolean('inset-enabled', true);
        tracker.dispose();

        assertEqual(dockSettings.writeLog.length, 0);
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), false);
    });

    test('missing Dash to Dock schema and non-writable keys are safe no-ops', () => {
        // Missing schema
        const tracker1 = new ResourceTracker();
        const inset1 = createInsetSettings({'inset-enabled': true});
        new DockAutoHideService(tracker1, inset1, {
            openDockSettings: () => null,
        });
        assertEqual(inset1.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
        inset1.set_boolean('inset-enabled', false);
        tracker1.dispose();

        // Non-writable keys
        const tracker2 = new ResourceTracker();
        const inset2 = createInsetSettings({'inset-enabled': true});
        const lockedDock = new MockGSettings(
            {'dock-fixed': false, autohide: true},
            {writableKeys: []}
        );
        new DockAutoHideService(tracker2, inset2, {
            openDockSettings: () => lockedDock,
        });
        assertEqual(lockedDock.writeLog.length, 0);
        assertEqual(inset2.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
        tracker2.dispose();
    });

    test('survives GNOME Shell restart/crash and lock-screen transitions without losing original dock state', () => {
        // Session 1: auto-hide originally ON, Inset enabled, then lock-screen disable()
        const insetSettings = createInsetSettings({'inset-enabled': true});
        const dockSettings = new MockGSettings({'dock-fixed': false, autohide: true});
        let locked = false;

        const tracker1 = new ResourceTracker();
        new DockAutoHideService(tracker1, insetSettings, {
            openDockSettings: () => dockSettings,
            getSessionMode: () => ({sessionMode: locked ? 'unlock-dialog' : 'user', isLocked: locked}),
        });
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);

        // Screen locks -> extension disables during unlock-dialog, must preserve saved state
        locked = true;
        tracker1.dispose();
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED), false);

        // Session 2 (unlock / restart): re-enables with saved state still intact
        locked = false;
        const tracker2 = new ResourceTracker();
        new DockAutoHideService(tracker2, insetSettings, {
            openDockSettings: () => dockSettings,
            getSessionMode: () => ({sessionMode: 'user', isLocked: false}),
        });
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED), false);

        // User disables extension -> original dock auto-hide restored!
        tracker2.dispose();
        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
    });

    test('schema defines internal dock auto-hide keys and prefs reset preserves them', async () => {
        const [schemaSrc, prefsSrc] = await Promise.all([
            readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml'),
            readTextFile('extensions/inset/prefs.js'),
        ]);

        assert(schemaSrc.includes('name="dock-autohide-saved" type="b"'), 'schema must define dock-autohide-saved');
        assert(schemaSrc.includes('name="dock-autohide-saved-dock-fixed" type="b"'), 'schema must define dock-autohide-saved-dock-fixed');
        assert(schemaSrc.includes('name="dock-autohide-saved-autohide" type="b"'), 'schema must define dock-autohide-saved-autohide');
        assert(prefsSrc.includes('INTERNAL_STATE_KEY_SET'), 'prefs.js reset must preserve internal dock auto-hide state keys');
    });
});

if (System.programInvocationName?.endsWith('dockAutoHide.test.js')) {
    const loop = new GLib.MainLoop(null, false);
    let exitCode = 1;
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        runSuites()
            .then(({failed}) => {
                exitCode = failed === 0 ? 0 : 1;
            })
            .catch(err => {
                printerr(`Fatal test error: ${err?.stack ?? err}`);
                exitCode = 1;
            })
            .finally(() => loop.quit());
        return GLib.SOURCE_REMOVE;
    });
    loop.run();
    System.exit(exitCode);
}
