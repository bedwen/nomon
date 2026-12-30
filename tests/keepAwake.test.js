/**
 * tests/keepAwake.test.js
 *
 * Zero-dependency GJS unit and contract tests for Nomon Island Keep-Awake:
 * 1. resolveKeepAwakeActionPresentation() in miniQuickActionsLogic.js
 * 2. InhibitService async org.gnome.SessionManager D-Bus cookie lifecycle,
 *    bus availability transitions, toggle races, error handling, screen lock
 *    release, and destroy() / ResourceTracker.dispose() cleanup
 * 3. UI, controller, and stylesheet integration contracts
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
    DEFAULT_INHIBIT_APP_ID,
    DEFAULT_INHIBIT_REASON,
    INHIBIT_IDLE,
    INHIBIT_SUSPEND,
    InhibitService,
    KEEP_AWAKE_INHIBIT_FLAGS,
    SESSION_MANAGER_BUS_NAME,
    SESSION_MANAGER_INTERFACE,
    SESSION_MANAGER_OBJECT_PATH,
} from '../extensions/island/services/inhibitService.js';
import {
    MINI_QUICK_ACTION_IDS,
    resolveKeepAwakeActionPresentation,
} from '../extensions/island/ui/miniQuickActionsLogic.js';

function flushMicrotasks() {
    return new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

class MockScreenShield {
    constructor() {
        this.locked = false;
        this.active = false;
        this._nextId = 1;
        this._handlers = new Map();
    }

    connect(signal, cb) {
        const id = this._nextId++;
        this._handlers.set(id, {signal, cb});
        return id;
    }

    disconnect(id) {
        this._handlers.delete(id);
    }

    setLocked(locked) {
        this.locked = Boolean(locked);
        this.active = Boolean(locked);
        for (const entry of Array.from(this._handlers.values())) {
            if (entry.signal === 'active-changed')
                entry.cb(this, this.active);
        }
    }

    get handlerCount() {
        return this._handlers.size;
    }
}

function createFakeDbusHarness() {
    const calls = [];
    const watches = new Map();
    const unwatched = [];
    let nextWatchId = 100;

    const watchName = (_busType, name, _flags, appeared, vanished) => {
        const id = nextWatchId++;
        watches.set(name, {id, appeared, vanished});
        return id;
    };

    const unwatchName = id => {
        unwatched.push(id);
    };

    const dbusCallFn = (busName, objectPath, interfaceName, methodName, options = {}) => {
        let resolveCall;
        let rejectCall;
        const promise = new Promise((resolve, reject) => {
            resolveCall = resolve;
            rejectCall = reject;
        });

        const record = {
            busName,
            objectPath,
            interfaceName,
            methodName,
            parameters: options.parameters ?? null,
            replyType: options.replyType ?? null,
            cancellable: options.cancellable ?? null,
            resolve: value => resolveCall(value),
            reject: err => rejectCall(err),
        };
        calls.push(record);
        return promise;
    };

    return {
        calls,
        watches,
        unwatched,
        watchName,
        unwatchName,
        dbusCallFn,
        appear() {
            watches.get(SESSION_MANAGER_BUS_NAME)?.appeared();
        },
        vanish() {
            watches.get(SESSION_MANAGER_BUS_NAME)?.vanished();
        },
    };
}

describe('1. Keep-Awake Quick Action Presentation Logic', () => {
    test('MINI_QUICK_ACTION_IDS includes keep-awake and resolveKeepAwakeActionPresentation handles all states', () => {
        assert(MINI_QUICK_ACTION_IDS.includes('keep-awake'),
            'MINI_QUICK_ACTION_IDS must include keep-awake');

        // Unavailable state (even if enabled=true is passed)
        assertDeepEqual(resolveKeepAwakeActionPresentation({available: false, enabled: false}), {
            id: 'keep-awake',
            iconName: 'view-conceal-symbolic',
            accessibleName: 'Keep Awake unavailable',
            active: false,
            reactive: false,
        });
        assertDeepEqual(resolveKeepAwakeActionPresentation({available: false, enabled: true}), {
            id: 'keep-awake',
            iconName: 'view-conceal-symbolic',
            accessibleName: 'Keep Awake unavailable',
            active: false,
            reactive: false,
        });

        // Inactive state
        assertDeepEqual(resolveKeepAwakeActionPresentation({available: true, enabled: false}), {
            id: 'keep-awake',
            iconName: 'view-conceal-symbolic',
            accessibleName: 'Enable Keep Awake',
            active: false,
            reactive: true,
        });

        // Active state
        assertDeepEqual(resolveKeepAwakeActionPresentation({available: true, enabled: true}), {
            id: 'keep-awake',
            iconName: 'view-reveal-symbolic',
            accessibleName: 'Disable Keep Awake',
            active: true,
            reactive: true,
        });
    });
});

describe('2. InhibitService SessionManager D-Bus Lifecycle', () => {
    test('handles bus availability, Inhibit(flags=12) cookie acquisition, and Uninhibit(cookie) release', async () => {
        assertEqual(SESSION_MANAGER_BUS_NAME, 'org.gnome.SessionManager');
        assertEqual(SESSION_MANAGER_OBJECT_PATH, '/org/gnome/SessionManager');
        assertEqual(SESSION_MANAGER_INTERFACE, 'org.gnome.SessionManager');
        assertEqual(INHIBIT_SUSPEND, 4);
        assertEqual(INHIBIT_IDLE, 8);
        assertEqual(KEEP_AWAKE_INHIBIT_FLAGS, 12);

        const tracker = new ResourceTracker();
        const harness = createFakeDbusHarness();
        const states = [];

        const service = new InhibitService(tracker, state => states.push(state), {
            watchName: harness.watchName,
            unwatchName: harness.unwatchName,
            dbusCallFn: harness.dbusCallFn,
        });

        // Starts unavailable until SessionManager appears
        assertDeepEqual(service.getState(), {available: false, enabled: false, pending: false});
        assertEqual(service.toggle(), false);

        // SessionManager appears on session bus
        harness.appear();
        assertDeepEqual(service.getState(), {available: true, enabled: false, pending: false});

        // Toggle ON calls Inhibit with (app_id, 0, reason, 12)
        assertEqual(service.toggle(), true);
        assertDeepEqual(service.getState(), {available: true, enabled: false, pending: true});
        assertEqual(harness.calls.length, 1);

        const inhibitCall = harness.calls[0];
        assertEqual(inhibitCall.busName, 'org.gnome.SessionManager');
        assertEqual(inhibitCall.objectPath, '/org/gnome/SessionManager');
        assertEqual(inhibitCall.interfaceName, 'org.gnome.SessionManager');
        assertEqual(inhibitCall.methodName, 'Inhibit');
        assertEqual(inhibitCall.replyType, '(u)');
        assert(inhibitCall.cancellable !== null, 'Inhibit call must pass Gio.Cancellable');
        assertDeepEqual(inhibitCall.parameters.deepUnpack(), [
            DEFAULT_INHIBIT_APP_ID,
            0,
            DEFAULT_INHIBIT_REASON,
            12,
        ]);

        // Resolve Inhibit with cookie 4242
        inhibitCall.resolve(new GLib.Variant('(u)', [4242]));
        await flushMicrotasks();
        assertDeepEqual(service.getState(), {available: true, enabled: true, pending: false});

        // Toggle OFF calls Uninhibit(4242)
        assertEqual(service.toggle(), true);
        assertEqual(harness.calls.length, 2);
        const uninhibitCall = harness.calls[1];
        assertEqual(uninhibitCall.methodName, 'Uninhibit');
        assertDeepEqual(uninhibitCall.parameters.deepUnpack(), [4242]);

        uninhibitCall.resolve(null);
        await flushMicrotasks();
        assertDeepEqual(service.getState(), {available: true, enabled: false, pending: false});

        tracker.dispose();
        assertEqual(harness.unwatched.length, 1, 'Bus name watch must be cleaned up on dispose');
        assert(states.length >= 4);
    });

    test('toggle OFF during in-flight Inhibit immediately uninhibits returned cookie without leaking', async () => {
        const tracker = new ResourceTracker();
        const harness = createFakeDbusHarness();
        const service = new InhibitService(tracker, () => {}, {
            watchName: harness.watchName,
            unwatchName: harness.unwatchName,
            dbusCallFn: harness.dbusCallFn,
        });

        harness.appear();
        assertEqual(service.toggle(), true); // ON -> Inhibit in flight
        assertEqual(harness.calls.length, 1);

        // User toggles OFF before Inhibit resolves
        assertEqual(service.toggle(), true);
        assertEqual(harness.calls.length, 1, 'Should not issue duplicate call while Inhibit is in flight');

        // Inhibit returns cookie 777 -> service must immediately Uninhibit(777)
        harness.calls[0].resolve(new GLib.Variant('(u)', [777]));
        await flushMicrotasks();

        assertEqual(harness.calls.length, 2);
        assertEqual(harness.calls[1].methodName, 'Uninhibit');
        assertDeepEqual(harness.calls[1].parameters.deepUnpack(), [777]);

        harness.calls[1].resolve(null);
        await flushMicrotasks();
        assertDeepEqual(service.getState(), {available: true, enabled: false, pending: false});

        tracker.dispose();
    });

    test('triple toggle (ON -> OFF -> ON) during in-flight Inhibit retains cookie cleanly', async () => {
        const tracker = new ResourceTracker();
        const harness = createFakeDbusHarness();
        const service = new InhibitService(tracker, () => {}, {
            watchName: harness.watchName,
            unwatchName: harness.unwatchName,
            dbusCallFn: harness.dbusCallFn,
        });

        harness.appear();
        service.toggle(); // ON
        service.toggle(); // OFF
        service.toggle(); // ON again before Inhibit settles
        assertEqual(harness.calls.length, 1);

        harness.calls[0].resolve(new GLib.Variant('(u)', [9001]));
        await flushMicrotasks();

        assertEqual(harness.calls.length, 1, 'Should keep cookie without calling Uninhibit or duplicate Inhibit');
        assertDeepEqual(service.getState(), {available: true, enabled: true, pending: false});

        // Dispose must release cookie 9001
        tracker.dispose();
        assertEqual(harness.calls.length, 2);
        assertEqual(harness.calls[1].methodName, 'Uninhibit');
        assertDeepEqual(harness.calls[1].parameters.deepUnpack(), [9001]);
    });

    test('toggle ON during in-flight Uninhibit re-inhibits cleanly after Uninhibit settles', async () => {
        const tracker = new ResourceTracker();
        const harness = createFakeDbusHarness();
        const service = new InhibitService(tracker, () => {}, {
            watchName: harness.watchName,
            unwatchName: harness.unwatchName,
            dbusCallFn: harness.dbusCallFn,
        });

        harness.appear();
        service.toggle(); // ON
        harness.calls[0].resolve(new GLib.Variant('(u)', [101]));
        await flushMicrotasks();

        service.toggle(); // OFF -> Uninhibit(101) in flight
        assertEqual(harness.calls.length, 2);
        assertEqual(harness.calls[1].methodName, 'Uninhibit');

        // User toggles ON again while Uninhibit is still in flight
        service.toggle();
        assertEqual(harness.calls.length, 2);

        // Uninhibit settles -> service automatically starts fresh Inhibit
        harness.calls[1].resolve(null);
        await flushMicrotasks();
        assertEqual(harness.calls.length, 3);
        assertEqual(harness.calls[2].methodName, 'Inhibit');

        harness.calls[2].resolve(new GLib.Variant('(u)', [202]));
        await flushMicrotasks();
        assertDeepEqual(service.getState(), {available: true, enabled: true, pending: false});

        tracker.dispose();
        assertEqual(harness.calls.length, 4);
        assertDeepEqual(harness.calls[3].parameters.deepUnpack(), [202]);
    });

    test('destroy() / disable() during active inhibit and during in-flight Inhibit guarantees Uninhibit', async () => {
        // Case A: Active cookie when ResourceTracker disposes (extension disable)
        const trackerA = new ResourceTracker();
        const harnessA = createFakeDbusHarness();
        const serviceA = new InhibitService(trackerA, () => {}, {
            watchName: harnessA.watchName,
            unwatchName: harnessA.unwatchName,
            dbusCallFn: harnessA.dbusCallFn,
        });

        harnessA.appear();
        serviceA.toggle();
        harnessA.calls[0].resolve(new GLib.Variant('(u)', [555]));
        await flushMicrotasks();
        assertEqual(serviceA.getState().enabled, true);

        trackerA.dispose();
        assertEqual(harnessA.calls.length, 2);
        assertEqual(harnessA.calls[1].methodName, 'Uninhibit');
        assertEqual(harnessA.calls[1].cancellable, null,
            'Teardown Uninhibit must not be aborted by cancelled tracker cancellable');
        assertDeepEqual(harnessA.calls[1].parameters.deepUnpack(), [555]);
        assertDeepEqual(serviceA.getState(), {available: false, enabled: false, pending: false});
        assertEqual(serviceA.toggle(), false);

        // Case B: destroy() called while Inhibit is still in flight
        const trackerB = new ResourceTracker();
        const harnessB = createFakeDbusHarness();
        const serviceB = new InhibitService(trackerB, () => {}, {
            watchName: harnessB.watchName,
            unwatchName: harnessB.unwatchName,
            dbusCallFn: harnessB.dbusCallFn,
        });

        harnessB.appear();
        serviceB.toggle();
        const inFlightCall = harnessB.calls[0];
        assertEqual(inFlightCall.cancellable.is_cancelled(), false);

        serviceB.destroy();
        assertEqual(inFlightCall.cancellable.is_cancelled(), true,
            'destroy() must cancel in-flight Gio.Cancellable');

        // Even if the in-flight call had already completed on the bus and returns a cookie,
        // service must immediately fire best-effort Uninhibit so no cookie is leaked
        inFlightCall.resolve(new GLib.Variant('(u)', [888]));
        await flushMicrotasks();

        assertEqual(harnessB.calls.length, 2);
        assertEqual(harnessB.calls[1].methodName, 'Uninhibit');
        assertDeepEqual(harnessB.calls[1].parameters.deepUnpack(), [888]);
        assertEqual(harnessB.calls[1].cancellable, null);

        trackerB.dispose();
    });

    test('handles D-Bus errors, invalid cookies, and bus vanishing gracefully without stale state', async () => {
        const tracker = new ResourceTracker();
        const harness = createFakeDbusHarness();
        const service = new InhibitService(tracker, () => {}, {
            watchName: harness.watchName,
            unwatchName: harness.unwatchName,
            dbusCallFn: harness.dbusCallFn,
        });

        harness.appear();

        // Rejected D-Bus call
        service.toggle();
        harness.calls[0].reject(new Error('org.freedesktop.DBus.Error.ServiceUnknown'));
        await flushMicrotasks();
        assertDeepEqual(service.getState(), {available: true, enabled: false, pending: false});

        // Invalid / zero cookie reply
        service.toggle();
        harness.calls[1].resolve(new GLib.Variant('(u)', [0]));
        await flushMicrotasks();
        assertDeepEqual(service.getState(), {available: true, enabled: false, pending: false});

        // Valid inhibit followed by bus vanishing
        service.toggle();
        harness.calls[2].resolve(new GLib.Variant('(u)', [321]));
        await flushMicrotasks();
        assertEqual(service.getState().enabled, true);

        harness.vanish();
        assertDeepEqual(service.getState(), {available: false, enabled: false, pending: false});
        assertEqual(service.toggle(), false);

        // Bus reappears: state stays cleanly inactive (no stale cookie)
        harness.appear();
        assertDeepEqual(service.getState(), {available: true, enabled: false, pending: false});

        tracker.dispose();
    });

    test('releases Keep-Awake automatically on screen lock and cleans up ScreenShield signal', async () => {
        const tracker = new ResourceTracker();
        const harness = createFakeDbusHarness();
        const screenShield = new MockScreenShield();

        const service = new InhibitService(tracker, () => {}, {
            watchName: harness.watchName,
            unwatchName: harness.unwatchName,
            dbusCallFn: harness.dbusCallFn,
            screenShield,
        });

        assertEqual(screenShield.handlerCount, 1);

        harness.appear();
        service.toggle();
        harness.calls[0].resolve(new GLib.Variant('(u)', [654]));
        await flushMicrotasks();
        assertEqual(service.getState().enabled, true);

        // Screen locks -> service calls Uninhibit(654)
        screenShield.setLocked(true);
        assertEqual(harness.calls.length, 2);
        assertEqual(harness.calls[1].methodName, 'Uninhibit');
        assertDeepEqual(harness.calls[1].parameters.deepUnpack(), [654]);

        harness.calls[1].resolve(null);
        await flushMicrotasks();
        assertDeepEqual(service.getState(), {available: true, enabled: false, pending: false});

        tracker.dispose();
        assertEqual(screenShield.handlerCount, 0, 'ScreenShield listener must disconnect on dispose');
    });
});

describe('3. Keep-Awake Integration & Architecture Contracts', () => {
    test('inhibitService, miniQuickActionsView, compactView, extension.js, and stylesheet satisfy contracts', async () => {
        const [inhibitSrc, miniSrc, compactSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/services/inhibitService.js'),
            readTextFile('extensions/island/ui/miniQuickActionsView.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // Ephemeral session state (no GSettings) and proper D-Bus/ResourceTracker usage
        assert(!inhibitSrc.includes('Gio.Settings'),
            'InhibitService must keep state ephemeral and never persist in GSettings');
        assert(inhibitSrc.includes('org.gnome.SessionManager'),
            'InhibitService must target org.gnome.SessionManager');
        assert(inhibitSrc.includes('/org/gnome/SessionManager'),
            'InhibitService must target /org/gnome/SessionManager');
        assert(inhibitSrc.includes('createCancellable'),
            'InhibitService must track Gio.Cancellable via ResourceTracker');
        assert(inhibitSrc.includes('addCleanup'),
            'InhibitService must register cleanup with ResourceTracker');

        // MiniQuickActionsView wiring
        assert(miniSrc.includes('resolveKeepAwakeActionPresentation'),
            'MiniQuickActionsView must use resolveKeepAwakeActionPresentation');
        assert(miniSrc.includes('onToggleKeepAwake'),
            'MiniQuickActionsView must accept onToggleKeepAwake');
        assert(miniSrc.includes('updateKeepAwake('),
            'MiniQuickActionsView must expose updateKeepAwake()');

        // CompactView subtle indicator & width accounting
        assert(compactSrc.includes('nomon-island-keep-awake-badge'),
            'CompactView must render .nomon-island-keep-awake-badge');
        assert(compactSrc.includes('KEEP_AWAKE_BADGE_EXTRA_WIDTH'),
            'CompactView must account for Keep-Awake badge in getExtraWidth()');
        assert(compactSrc.includes('updateKeepAwake('),
            'CompactView must expose updateKeepAwake()');

        // extension.js wiring
        assert(extSrc.includes('InhibitService'),
            'extension.js must instantiate InhibitService');
        assert(extSrc.includes('onToggleKeepAwake: () => inhibitService?.toggle()'),
            'extension.js must wire Keep-Awake toggle callback to MiniQuickActionsView');
        assert(extSrc.includes('miniQuickActionsView.updateKeepAwake(keepAwakeState)'),
            'extension.js must forward InhibitService updates to MiniQuickActionsView');
        assert(extSrc.includes('compactView.updateKeepAwake(keepAwakeState)'),
            'extension.js must forward InhibitService updates to CompactView');

        // Scoped stylesheet rules
        for (const cls of [
            '.nomon-island-keep-awake-badge',
            '.nomon-island-keep-awake-icon',
            '.nomon-island-theme-light .nomon-island-keep-awake-badge',
            '.nomon-island-theme-high-contrast .nomon-island-keep-awake-badge',
        ]) {
            assert(cssSrc.includes(cls), `stylesheet.css must define ${cls}`);
        }
    });
});

// Allow running this file standalone via `gjs -m tests/keepAwake.test.js`
if (System.programInvocationName?.endsWith('keepAwake.test.js')) {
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
