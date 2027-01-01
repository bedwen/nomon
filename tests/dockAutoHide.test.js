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
    DOCK_AUTOHIDE_PREF_KEY,
    DOCK_SAVED_STATE_KEYS,
    DOCK_SCHEMA_ID,
    createNegativeSchemaCache,
    isDockAutoHideActive,
    planDisableDockAutoHide,
    planRestoreDockAutoHide,
    shouldDisableDockAutoHide,
    shouldRestoreOnDisable,
} from '../extensions/inset/logic/dockAutoHideLogic.js';
import {
    DockAutoHideService,
    resetDockSchemaCache,
} from '../extensions/inset/services/dockAutoHideService.js';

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
        [DOCK_AUTOHIDE_PREF_KEY]: false,
        [DOCK_SAVED_STATE_KEYS.HAS_SAVED]: false,
        [DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED]: true,
        [DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE]: false,
        ...overrides,
    });
}

describe('dockAutoHideLogic: Pure Planners & Session Mode Guards', () => {
    test('isDockAutoHideActive treats dock-fixed as master switch and falls back to autohide when absent', () => {
        // When dock-fixed is present, it is authoritative regardless of autohide sub-option
        assertEqual(isDockAutoHideActive({hasDockFixed: true, dockFixed: false, hasAutohide: true, autohide: false}), true);
        assertEqual(isDockAutoHideActive({hasDockFixed: true, dockFixed: false, hasAutohide: true, autohide: true}), true);
        // Default Ubuntu Desktop state: dock-fixed=true, autohide=true -> auto-hide is OFF
        assertEqual(isDockAutoHideActive({hasDockFixed: true, dockFixed: true, hasAutohide: true, autohide: true}), false);
        assertEqual(isDockAutoHideActive({hasDockFixed: true, dockFixed: true, hasAutohide: true, autohide: false}), false);

        // Fallback when schema lacks dock-fixed: use autohide
        assertEqual(isDockAutoHideActive({hasDockFixed: false, hasAutohide: true, autohide: true}), true);
        assertEqual(isDockAutoHideActive({hasDockFixed: false, hasAutohide: true, autohide: false}), false);

        // Neither key present
        assertEqual(isDockAutoHideActive({hasDockFixed: false, hasAutohide: false}), false);
    });

    test('planDisableDockAutoHide handles active, default Ubuntu, fallback, already-saved, and read-only dock states', () => {
        // Active auto-hide with dock-fixed present -> saves state and ONLY writes dock-fixed=true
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
            ],
        });

        // Default Ubuntu Desktop (dock-fixed=true, autohide=true) -> complete no-op
        const defaultUbuntuPlan = planDisableDockAutoHide({
            hasSavedState: false,
            dockState: {
                hasDockFixed: true,
                dockFixed: true,
                dockFixedWritable: true,
                hasAutohide: true,
                autohide: true,
                autohideWritable: true,
            },
        });
        assertDeepEqual(defaultUbuntuPlan, {
            shouldSave: false,
            savedDockFixed: null,
            savedAutohide: null,
            writes: [],
        });

        // Already fixed (dock-fixed=true, autohide=false) -> no-op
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

        // Already saved (e.g. after GNOME Shell restart) -> never overwrites saved state or autohide
        const restartPlan = planDisableDockAutoHide({
            hasSavedState: true,
            dockState: {
                hasDockFixed: true,
                dockFixed: true,
                dockFixedWritable: true,
                hasAutohide: true,
                autohide: true,
                autohideWritable: true,
            },
        });
        assertEqual(restartPlan.shouldSave, false);
        assertDeepEqual(restartPlan.writes, []);

        // Non-writable dock-fixed (even if autohide is writable) -> refuses to save and performs no writes
        const readOnlyPlan = planDisableDockAutoHide({
            hasSavedState: false,
            dockState: {
                hasDockFixed: true,
                dockFixed: false,
                dockFixedWritable: false,
                hasAutohide: true,
                autohide: true,
                autohideWritable: true,
            },
        });
        assertEqual(readOnlyPlan.shouldSave, false);
        assertDeepEqual(readOnlyPlan.writes, []);

        // Fallback schema without dock-fixed -> saves state and writes autohide=false
        const fallbackPlan = planDisableDockAutoHide({
            hasSavedState: false,
            dockState: {
                hasDockFixed: false,
                hasAutohide: true,
                autohide: true,
                autohideWritable: true,
            },
        });
        assertDeepEqual(fallbackPlan, {
            shouldSave: true,
            savedDockFixed: true,
            savedAutohide: true,
            writes: [
                {key: DOCK_AUTOHIDE_KEYS.AUTOHIDE, value: false},
            ],
        });
    });

    test('planRestoreDockAutoHide restores only dock-fixed when present, or autohide in fallback mode', () => {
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

        // When dock-fixed is present, only restore dock-fixed (leave autohide untouched)
        const restoreMaster = planRestoreDockAutoHide({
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
        assertDeepEqual(restoreMaster, {
            shouldClear: true,
            writes: [
                {key: DOCK_AUTOHIDE_KEYS.DOCK_FIXED, value: false},
            ],
        });

        // Fallback when dock-fixed is absent -> restore autohide
        const restoreFallback = planRestoreDockAutoHide({
            hasSavedState: true,
            savedDockFixed: true,
            savedAutohide: true,
            dockState: {
                hasDockFixed: false,
                hasAutohide: true,
                autohide: false,
                autohideWritable: true,
            },
        });
        assertDeepEqual(restoreFallback, {
            shouldClear: true,
            writes: [
                {key: DOCK_AUTOHIDE_KEYS.AUTOHIDE, value: true},
            ],
        });
    });

    test('shouldDisableDockAutoHide requires both insetEnabled and disableDockAutoHide', () => {
        assertEqual(shouldDisableDockAutoHide({insetEnabled: true, disableDockAutoHide: true}), true);
        assertEqual(shouldDisableDockAutoHide({insetEnabled: true, disableDockAutoHide: false}), false);
        assertEqual(shouldDisableDockAutoHide({insetEnabled: false, disableDockAutoHide: true}), false);
        assertEqual(shouldDisableDockAutoHide({insetEnabled: false, disableDockAutoHide: false}), false);
        assertEqual(shouldDisableDockAutoHide(), false);
    });

    test('shouldRestoreOnDisable skips lock-screen and unlock-dialog session transitions', () => {
        assertEqual(shouldRestoreOnDisable({sessionMode: 'user', isLocked: false}), true);
        assertEqual(shouldRestoreOnDisable({sessionMode: 'unlock-dialog', isLocked: false}), false);
        assertEqual(shouldRestoreOnDisable({sessionMode: 'user', isLocked: true}), false);
    });
});

describe('DockAutoHideService: Full Lifecycle, Persistence & Safety', () => {
    test('default disable-dock-autohide=false leaves floating dock untouched so respect-dock-gap works', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: false,
        });
        const dockSettings = new MockGSettings({'dock-fixed': false, autohide: true});

        new DockAutoHideService(tracker, insetSettings, {
            openDockSettings: () => dockSettings,
        });

        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(dockSettings.writeLog.length, 0);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        // Enabling disable-dock-autohide pins the dock and saves previous state
        insetSettings.set_boolean(DOCK_AUTOHIDE_PREF_KEY, true);
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED), false);

        // Disabling disable-dock-autohide while inset-enabled remains true restores dock-fixed
        insetSettings.set_boolean(DOCK_AUTOHIDE_PREF_KEY, false);
        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        tracker.dispose();
        assertEqual(insetSettings.activeHandlerCount, 0);
    });

    test('upgrade recovery restores previously saved dock state when disable-dock-autohide is false', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: false,
            [DOCK_SAVED_STATE_KEYS.HAS_SAVED]: true,
            [DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED]: false,
            [DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE]: true,
        });
        const dockSettings = new MockGSettings({'dock-fixed': true, autohide: true});

        new DockAutoHideService(tracker, insetSettings, {
            openDockSettings: () => dockSettings,
        });

        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        tracker.dispose();
    });

    test('auto-hide originally ON -> saved & disabled via dock-fixed only -> restored on Inset OFF and on disable()', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
        const dockSettings = new MockGSettings({'dock-fixed': false, autohide: true});

        new DockAutoHideService(tracker, insetSettings, {
            openDockSettings: () => dockSettings,
        });

        // Immediately disabled dock auto-hide via dock-fixed without touching autohide
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertDeepEqual(dockSettings.writeLog, [
            {key: DOCK_AUTOHIDE_KEYS.DOCK_FIXED, value: true},
        ]);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED), false);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE), true);

        // Turning Inset OFF restores dock-fixed and clears saved state without touching autohide
        insetSettings.set_boolean('inset-enabled', false);
        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        // Turning Inset ON again re-saves and disables dock auto-hide via dock-fixed
        insetSettings.set_boolean('inset-enabled', true);
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);

        // Disabling the extension restores dock-fixed and disconnects signals
        tracker.dispose();
        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
        assertEqual(insetSettings.activeHandlerCount, 0);
    });

    test('default Ubuntu state (dock-fixed: true, autohide: true) is treated as auto-hide INACTIVE and is a complete no-op', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
        const dockSettings = new MockGSettings({'dock-fixed': true, autohide: true});

        new DockAutoHideService(tracker, insetSettings, {
            openDockSettings: () => dockSettings,
        });

        assertEqual(dockSettings.writeLog.length, 0);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), true);

        insetSettings.set_boolean('inset-enabled', false);
        insetSettings.set_boolean('inset-enabled', true);
        tracker.dispose();

        assertEqual(dockSettings.writeLog.length, 0);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), true);
    });

    test('auto-hide originally OFF (dock-fixed: true, autohide: false) -> untouched across enable, toggles, and disable', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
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

    test('fallback schema without dock-fixed manages autohide key directly', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
        const dockSettings = new MockGSettings({autohide: true});

        new DockAutoHideService(tracker, insetSettings, {
            openDockSettings: () => dockSettings,
        });

        assertEqual(dockSettings.get_boolean('autohide'), false);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE), true);

        insetSettings.set_boolean('inset-enabled', false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        tracker.dispose();
    });

    test('missing Dash to Dock schema and non-writable keys are safe no-ops', () => {
        // Missing schema
        const tracker1 = new ResourceTracker();
        const inset1 = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
        new DockAutoHideService(tracker1, inset1, {
            openDockSettings: () => null,
        });
        assertEqual(inset1.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
        inset1.set_boolean('inset-enabled', false);
        tracker1.dispose();

        // Non-writable keys
        const tracker2 = new ResourceTracker();
        const inset2 = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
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

    test('lazily retries openDockSettings after late Dash to Dock installation and disables/restores auto-hide cleanly', () => {
        const tracker = new ResourceTracker();
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
        let dockSettings = null;
        let openCalls = 0;

        new DockAutoHideService(tracker, insetSettings, {
            openDockSettings: () => {
                openCalls += 1;
                return dockSettings;
            },
        });

        // Initially absent -> safe no-op
        assert(openCalls >= 1, 'Constructor should attempt opening dock settings initially');
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        // Simulate Dash to Dock being installed after Inset started
        dockSettings = new MockGSettings({'dock-fixed': false, autohide: true});

        // Toggling inset-enabled picks up the newly available dock schema and disables auto-hide
        insetSettings.set_boolean('inset-enabled', false);
        insetSettings.set_boolean('inset-enabled', true);

        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED), false);

        // Turning Inset OFF restores original dock auto-hide state
        insetSettings.set_boolean('inset-enabled', false);
        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(dockSettings.get_boolean('autohide'), true);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);

        // Re-enabling Inset and disposing tracker restores cleanly
        insetSettings.set_boolean('inset-enabled', true);
        assertEqual(dockSettings.get_boolean('dock-fixed'), true);
        tracker.dispose();
        assertEqual(dockSettings.get_boolean('dock-fixed'), false);
        assertEqual(insetSettings.get_boolean(DOCK_SAVED_STATE_KEYS.HAS_SAVED), false);
    });

    test('survives GNOME Shell restart/crash and lock-screen transitions without losing original dock state', () => {
        // Session 1: auto-hide originally ON, Inset enabled, then lock-screen disable()
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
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

    test('schema defines disable-dock-autohide and internal dock state keys, and insetSettingsPage exposes dynamic dock-gap controls', async () => {
        const [schemaSrc, prefsSrc] = await Promise.all([
            readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml'),
            readTextFile('tools/manager/ui/settings/insetSettingsPage.js'),
        ]);

        assert(
            /<key name="disable-dock-autohide" type="b">\s*<default>false<\/default>/.test(schemaSrc),
            'schema must define disable-dock-autohide defaulting to false'
        );
        assert(schemaSrc.includes('name="dock-autohide-saved" type="b"'), 'schema must define dock-autohide-saved');
        assert(schemaSrc.includes('name="dock-autohide-saved-dock-fixed" type="b"'), 'schema must define dock-autohide-saved-dock-fixed');
        assert(schemaSrc.includes('name="dock-autohide-saved-autohide" type="b"'), 'schema must define dock-autohide-saved-autohide');
        assert(prefsSrc.includes("'disable-dock-autohide'"), 'insetSettingsPage.js must expose disable-dock-autohide');
        assert(prefsSrc.includes('RESPECT_DOCK_PINNED_SUBTITLE'), 'insetSettingsPage.js must update respect-dock-gap subtitle when dock is pinned');
        assert(prefsSrc.includes('DOCK_CLEARANCE_PINNED_SUBTITLE'), 'insetSettingsPage.js must update dock-clearance subtitle when dock is pinned');
        assert(!prefsSrc.includes('dock-autohide-saved'), 'insetSettingsPage.js must not expose internal dock auto-hide state keys');
    });

    test('createNegativeSchemaCache negative-caches missing schemas and supports invalidation', () => {
        const cache = createNegativeSchemaCache();
        let probeCalls = 0;

        // First lookup probes and negative-caches missing schema
        const first = cache.resolve(DOCK_SCHEMA_ID, () => {
            probeCalls += 1;
            return null;
        });
        assertEqual(first, null);
        assertEqual(probeCalls, 1);
        assertEqual(cache.isMissing(DOCK_SCHEMA_ID), true);

        // Subsequent lookups return null immediately without re-probing
        const second = cache.resolve(DOCK_SCHEMA_ID, () => {
            probeCalls += 1;
            return {mock: true};
        });
        assertEqual(second, null);
        assertEqual(probeCalls, 1);

        // After invalidation, lookup probes again and returns found schema
        cache.invalidate(DOCK_SCHEMA_ID);
        assertEqual(cache.isMissing(DOCK_SCHEMA_ID), false);
        const third = cache.resolve(DOCK_SCHEMA_ID, () => {
            probeCalls += 1;
            return {mock: true};
        });
        assertDeepEqual(third, {mock: true});
        assertEqual(probeCalls, 2);
    });

    test('DockAutoHideService avoids repeated schema scans across enable/unlock/settings cycles when schema cache is active', async () => {
        resetDockSchemaCache();
        const sharedCache = createNegativeSchemaCache();
        let probeCount = 0;
        const openDockSettings = () => {
            probeCount += 1;
            return null;
        };

        // Cycle 1: enable + multiple settings toggles + lock-screen disable
        const insetSettings = createInsetSettings({
            'inset-enabled': true,
            [DOCK_AUTOHIDE_PREF_KEY]: true,
        });
        const tracker1 = new ResourceTracker();
        new DockAutoHideService(tracker1, insetSettings, {
            openDockSettings,
            schemaCache: sharedCache,
            getSessionMode: () => ({sessionMode: 'unlock-dialog', isLocked: true}),
        });
        insetSettings.set_boolean('inset-enabled', false);
        insetSettings.set_boolean('inset-enabled', true);
        tracker1.dispose();

        // Cycle 2: unlock re-enable + toggle + disable
        const tracker2 = new ResourceTracker();
        new DockAutoHideService(tracker2, insetSettings, {
            openDockSettings,
            schemaCache: sharedCache,
            getSessionMode: () => ({sessionMode: 'user', isLocked: false}),
        });
        insetSettings.set_boolean('inset-enabled', false);
        insetSettings.set_boolean('inset-enabled', true);
        tracker2.dispose();

        // Missing dock schema was probed only once across all cycles
        assertEqual(probeCount, 1);

        const serviceSrc = await readTextFile('extensions/inset/services/dockAutoHideService.js');
        assert(serviceSrc.includes('createNegativeSchemaCache('),
            'dockAutoHideService.js must negative-cache missing third-party dock schemas');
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
