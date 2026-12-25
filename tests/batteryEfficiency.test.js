/**
 * tests/batteryEfficiency.test.js
 *
 * Unit tests for Wave 2 Battery & CPU Efficiency improvements:
 * - MprisService D-Bus signal filtering (MATCH_ARG0_NAMESPACE + targeted PropertiesChanged)
 *   and scoped lifecycle cleanup
 * - SystemStatsService & ScreenRecordingService coalesced timer and pause/sensor contracts
 */

import Gio from 'gi://Gio';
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
import {ClockService} from '../extensions/island/services/clockService.js';
import {MprisService} from '../extensions/island/services/mprisService.js';

/**
 * Deterministic mock Gio.DBusConnection for testing MprisService without a live session bus.
 */
class MockDBusConnection {
    constructor() {
        this._nextSubId = 1;
        this.subscriptions = new Map();
        this.unsubscribedIds = [];
        this.calls = [];
        this._callResponder = null;
    }

    setCallResponder(fn) {
        this._callResponder = fn;
    }

    signal_subscribe(sender, interfaceName, member, objectPath, arg0, flags, callback) {
        const id = this._nextSubId++;
        this.subscriptions.set(id, {
            id,
            sender,
            interfaceName,
            member,
            objectPath,
            arg0,
            flags,
            callback,
        });
        return id;
    }

    signal_unsubscribe(id) {
        this.unsubscribedIds.push(id);
        this.subscriptions.delete(id);
    }

    call(busName, objectPath, interfaceName, methodName, parameters, replyType, flags, timeout, cancellable, callback) {
        const record = {
            busName,
            objectPath,
            interfaceName,
            methodName,
            parameters,
            replyType,
            flags,
            timeout,
            cancellable,
        };
        this.calls.push(record);

        if (!callback)
            return;

        const result = this._callResponder?.(record) ?? null;
        if (result !== null)
            callback(this, {result, cancellable});
    }

    call_finish(res) {
        if (res.cancellable?.is_cancelled())
            throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Cancelled'});
        if (res.result instanceof Error)
            throw res.result;
        return res.result;
    }

    emitSignal(subId, params) {
        const sub = this.subscriptions.get(subId);
        if (!sub)
            throw new Error(`No active subscription with id ${subId}`);
        sub.callback(this, sub.sender, sub.objectPath, sub.interfaceName, sub.member, params);
    }

    findSubscription(predicate) {
        for (const sub of this.subscriptions.values()) {
            if (predicate(sub))
                return sub;
        }
        return null;
    }
}

describe('services/mprisService.js - Filtered D-Bus Subscriptions & Lifecycle', () => {
    test('subscribes to NameOwnerChanged with MATCH_ARG0_NAMESPACE for org.mpris.MediaPlayer2', () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();

        new MprisService(tracker, () => {}, {bus});

        const nameOwnerSub = bus.findSubscription(s => s.member === 'NameOwnerChanged');
        assert(nameOwnerSub !== null, 'NameOwnerChanged subscription should be registered');
        assertEqual(nameOwnerSub.sender, 'org.freedesktop.DBus');
        assertEqual(nameOwnerSub.interfaceName, 'org.freedesktop.DBus');
        assertEqual(nameOwnerSub.objectPath, '/org/freedesktop/DBus');
        assertEqual(nameOwnerSub.arg0, 'org.mpris.MediaPlayer2');
        assertEqual(nameOwnerSub.flags, Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE);

        tracker.dispose();
        assertEqual(bus.subscriptions.size, 0);
        assertDeepEqual(bus.unsubscribedIds, [nameOwnerSub.id]);
    });

    test('subscribes to PropertiesChanged with targeted sender, path, and arg0 filters', () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();
        const states = [];

        bus.setCallResponder(call => {
            if (call.methodName === 'ListNames') {
                return new GLib.Variant('(as)', [[
                    'org.freedesktop.Notifications',
                    'org.mpris.MediaPlayer2.spotify',
                ]]);
            }
            if (call.methodName === 'GetAll') {
                const [iface] = call.parameters.deepUnpack();
                if (iface === 'org.mpris.MediaPlayer2') {
                    return new GLib.Variant('(a{sv})', [{
                        Identity: GLib.Variant.new_string('Spotify'),
                        CanRaise: GLib.Variant.new_boolean(false),
                    }]);
                }
                return new GLib.Variant('(a{sv})', [{
                    PlaybackStatus: GLib.Variant.new_string('Playing'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Midnight City'),
                        'xesam:artist': GLib.Variant.new_strv(['M83']),
                        'mpris:artUrl': GLib.Variant.new_string('file:///cover.jpg'),
                    }),
                }]);
            }
            return null;
        });

        const service = new MprisService(tracker, state => states.push(state), {bus});

        const propSub = bus.findSubscription(s => s.member === 'PropertiesChanged');
        assert(propSub !== null, 'PropertiesChanged subscription should be registered');
        assertEqual(propSub.sender, 'org.mpris.MediaPlayer2.spotify');
        assertEqual(propSub.interfaceName, 'org.freedesktop.DBus.Properties');
        assertEqual(propSub.objectPath, '/org/mpris/MediaPlayer2');
        assertEqual(propSub.arg0, 'org.mpris.MediaPlayer2.Player');
        assertEqual(propSub.flags, Gio.DBusSignalFlags.NONE);

        assert(states.length >= 1, 'Initial player state should be emitted');
        const initialState = states[states.length - 1];
        assertEqual(initialState.hasPlayer, true);
        assertEqual(initialState.activeBusName, 'org.mpris.MediaPlayer2.spotify');
        assertEqual(initialState.playing, true);
        assertEqual(initialState.status, 'Playing');
        assertEqual(initialState.title, 'Midnight City');
        assertEqual(initialState.artist, 'M83');
        assertEqual(initialState.artUrl, 'file:///cover.jpg');

        const countBeforeIrrelevant = states.length;
        // Irrelevant property changes (Volume, Position) must not wake/emit state updates
        bus.emitSignal(propSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {Volume: GLib.Variant.new_double(0.75)},
            [],
        ]));
        assertEqual(states.length, countBeforeIrrelevant);

        // Partial update with PlaybackStatus preserves existing metadata
        bus.emitSignal(propSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {PlaybackStatus: GLib.Variant.new_string('Paused')},
            [],
        ]));
        assertEqual(states.length, countBeforeIrrelevant + 1);
        const pausedState = states[states.length - 1];
        assertEqual(pausedState.status, 'Paused');
        assertEqual(pausedState.playing, false);
        assertEqual(pausedState.title, 'Midnight City');
        assertEqual(pausedState.artist, 'M83');

        // Playback commands call directly on the active bus name
        service.playPause();
        const playPauseCall = bus.calls.find(c => c.methodName === 'PlayPause');
        assert(playPauseCall !== undefined, 'PlayPause D-Bus call should be dispatched');
        assertEqual(playPauseCall.busName, 'org.mpris.MediaPlayer2.spotify');
        assertEqual(playPauseCall.interfaceName, 'org.mpris.MediaPlayer2.Player');

        tracker.dispose();
        assertEqual(bus.subscriptions.size, 0);
    });

    test('handles player appearance, invalidation refresh, and removal cleanly', () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();
        const states = [];
        let getAllCount = 0;

        bus.setCallResponder(call => {
            if (call.methodName === 'ListNames')
                return new GLib.Variant('(as)', [[]]);
            if (call.methodName === 'GetAll') {
                const [iface] = call.parameters.deepUnpack();
                if (iface === 'org.mpris.MediaPlayer2') {
                    return new GLib.Variant('(a{sv})', [{
                        Identity: GLib.Variant.new_string('VLC'),
                        CanRaise: GLib.Variant.new_boolean(false),
                    }]);
                }
                getAllCount++;
                return new GLib.Variant('(a{sv})', [{
                    PlaybackStatus: GLib.Variant.new_string(getAllCount > 1 ? 'Paused' : 'Playing'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string(`Track ${getAllCount}`),
                    }),
                }]);
            }
            return null;
        });

        new MprisService(tracker, state => states.push(state), {bus});

        const nameOwnerSub = bus.findSubscription(s => s.member === 'NameOwnerChanged');
        assertEqual(bus.subscriptions.size, 1);

        // New player appears
        bus.emitSignal(nameOwnerSub.id, new GLib.Variant('(sss)', [
            'org.mpris.MediaPlayer2.vlc',
            '',
            ':1.99',
        ]));

        const propSub = bus.findSubscription(s => s.member === 'PropertiesChanged');
        assert(propSub !== null, 'Player PropertiesChanged subscription should exist');
        assertEqual(getAllCount, 1);
        assertEqual(states[states.length - 1].title, 'Track 1');

        // Invalidated Metadata triggers GetAll refresh
        bus.emitSignal(propSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {},
            ['Metadata'],
        ]));
        assertEqual(getAllCount, 2);
        assertEqual(states[states.length - 1].title, 'Track 2');

        // Player disappears -> unsubscribes PropertiesChanged
        bus.emitSignal(nameOwnerSub.id, new GLib.Variant('(sss)', [
            'org.mpris.MediaPlayer2.vlc',
            ':1.99',
            '',
        ]));
        assertEqual(bus.findSubscription(s => s.member === 'PropertiesChanged'), null);
        assertEqual(states[states.length - 1].hasPlayer, false);

        tracker.dispose();
        assertEqual(bus.subscriptions.size, 0);
    });
});

describe('services/clockService.js - Minute-Level Emission Deduplication', () => {
    test('skips unchanged formatted minute/date emissions on 1 Hz WallClock notify::clock ticks', () => {
        const tracker = new ResourceTracker();
        const handlers = new Map();
        let nextId = 1;
        const mockWallClock = {
            connect(signal, cb) {
                const id = nextId++;
                handlers.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                handlers.delete(id);
            },
            emit(signal) {
                for (const entry of [...handlers.values()]) {
                    if (entry.signal === signal)
                        entry.cb(this);
                }
            },
        };

        let currentMinute = 14;
        let currentDay = 19;
        const mockNow = () => ({
            format(fmt) {
                if (fmt === '%H:%M')
                    return `15:${String(currentMinute).padStart(2, '0')}`;
                return `Sat, Dec ${currentDay}  15:${String(currentMinute).padStart(2, '0')}`;
            },
        });

        const emissions = [];
        new ClockService(tracker, snapshot => emissions.push(snapshot), {
            wallClock: mockWallClock,
            getNow: mockNow,
        });

        // Initial emission
        assertEqual(emissions.length, 1);
        assertDeepEqual(emissions[0], {
            timeText: '15:14',
            dateText: 'Sat, Dec 19  15:14',
        });

        // Repeated second ticks within the same minute must NOT emit
        mockWallClock.emit('notify::clock');
        mockWallClock.emit('notify::clock');
        mockWallClock.emit('notify::clock');
        assertEqual(emissions.length, 1);

        // Minute boundary triggers a new emission
        currentMinute = 15;
        mockWallClock.emit('notify::clock');
        assertEqual(emissions.length, 2);
        assertDeepEqual(emissions[1], {
            timeText: '15:15',
            dateText: 'Sat, Dec 19  15:15',
        });

        // Duplicate tick after minute boundary is skipped again
        mockWallClock.emit('notify::clock');
        assertEqual(emissions.length, 2);

        // Date change with same HH:MM still emits
        currentDay = 20;
        mockWallClock.emit('notify::clock');
        assertEqual(emissions.length, 3);
        assertEqual(emissions[2].dateText, 'Sat, Dec 20  15:15');

        tracker.dispose();
        assertEqual(handlers.size, 0);
    });
});

describe('services - Timer Coalescing, Lock Pause & Resilient Sensor Contracts', () => {
    test('batteryService.js caches last emitted snapshot and skips unchanged UPower telemetry', async () => {
        const src = await readTextFile('extensions/island/services/batteryService.js');

        assert(src.includes('this._lastSnapshot = null;'), 'BatteryService should initialize _lastSnapshot cache');
        assert(src.includes('this._lastSnapshot.present === snapshot.present'),
            'BatteryService should compare present before emitting');
        assert(src.includes('this._lastSnapshot.percentage === snapshot.percentage'),
            'BatteryService should compare percentage before emitting');
        assert(src.includes('this._lastSnapshot.charging === snapshot.charging'),
            'BatteryService should compare charging before emitting');
        assert(src.includes('this._lastSnapshot.iconName === snapshot.iconName'),
            'BatteryService should compare iconName before emitting');
        assert(src.includes('this._lastSnapshot = snapshot;'),
            'BatteryService should cache emitted snapshot');
    });

    test('systemStatsService.js uses scope.timeoutSeconds, visibility/lock/setting pause, stale refresh, and resilient sensor scan', async () => {
        const src = await readTextFile('extensions/island/services/systemStatsService.js');

        assert(src.includes('scope.timeoutSeconds('), 'Should use ResourceTracker scope.timeoutSeconds for polling');
        assert(src.includes('Main.sessionMode'), 'Should observe Main.sessionMode for lock screen');
        assert(src.includes('isLocked'), 'Should check Main.sessionMode.isLocked');
        assert(src.includes("'updated'"), 'Should connect to Main.sessionMode updated signal');
        assert(src.includes('changed::show-system-stats'), 'Should watch show-system-stats GSettings key');
        assert(src.includes('this._tracker.createScope()'), 'Should manage polling session with createScope()');
        assert(src.includes('_isReadableTemperatureFile'), 'Should verify temp1_input readability before caching');
        assert(src.includes('setVisible(visible)'), 'Should expose setVisible(visible) lifecycle pause/resume method');
        assert(src.includes('this.setVisible(!suspended)'), 'setSuspended(suspended) should delegate cleanly to setVisible(!suspended)');
        assert(src.includes('_isSnapshotStale('), 'Should check snapshot staleness before triggering immediate refresh on resume');
        assert(src.includes('this._lastSampleTimeMs = this._now()'), 'Should record monotonic sample timestamp after successful sample');
    });

    test('screenRecordingService.js uses ResourceTracker.timeoutSeconds with safe cleanup', async () => {
        const src = await readTextFile('extensions/island/services/screenRecordingService.js');

        assert(src.includes('this._tracker.timeoutSeconds('), 'Should use ResourceTracker timeoutSeconds for elapsed timer');
        assert(!src.includes('this._tracker.timeout(1000'), 'Should not use millisecond GLib.timeout_add for 1s timer');
        assert(src.includes('this._tracker.removeSource('), 'Should remove timeoutSeconds source via ResourceTracker in _stopTimer()');
    });
});

// Allow running this file standalone via `gjs -m tests/batteryEfficiency.test.js`
if (System.programInvocationName?.endsWith('batteryEfficiency.test.js')) {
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
