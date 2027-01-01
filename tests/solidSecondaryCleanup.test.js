/**
 * tests/solidSecondaryCleanup.test.js
 *
 * Unit and architectural contract tests for Touchpad, Salah, and Focus
 * SOLID/DRY cleanups:
 * - EvdevSubprocessClient serialized write queue, partial writes, framing, graceful stop
 * - ActionRegistry + domain action handlers + dbusGetProperty in mprisActions
 * - GestureStateMachine processRelativeScroll & zoneModel readLayoutRect
 * - Salah sliding-window exports & salahFormatLogic reuse
 * - Focus extension, tools/focus.js _activeTimer, and focusWindow.js tracker scopes
 */

import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    addUtcDays,
    buildSlidingWindowCandidates,
    findNextPrayerFromCandidates,
    getNextSalah,
} from '../shared/salah/salahSchedule.js';
import {
    formatLocalPrayerTime,
    readSalahCalcConfig,
} from '../extensions/salah/logic/salahFormatLogic.js';
import {ActionRegistry} from '../extensions/touchpad/logic/actionRegistryLogic.js';
import {GestureStateMachine} from '../extensions/touchpad/logic/gestureStateMachine.js';
import {computeSurfaceLayout, readLayoutRect} from '../extensions/touchpad/logic/zoneModel.js';
import {createDesktopToggleActions} from '../extensions/touchpad/services/actions/desktopToggleActions.js';
import {EvdevSubprocessClient} from '../extensions/touchpad/services/evdevSubprocessClient.js';

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

function createMockSubprocess({partialWriteSize = null} = {}) {
    const writtenChunks = [];
    const pendingWrites = [];
    const pendingReads = [];
    let inFlightWrites = 0;
    let maxConcurrentWrites = 0;
    let forceExited = false;
    let stdinClosed = false;
    let stdoutClosed = false;

    const stdinPipe = {
        write_bytes_async(gbytes, _prio, cancellable, callback) {
            inFlightWrites += 1;
            if (inFlightWrites > maxConcurrentWrites)
                maxConcurrentWrites = inFlightWrites;

            const raw = new Uint8Array(gbytes.get_data());
            pendingWrites.push({
                raw,
                cancellable,
                callback,
                finish: () => {
                    inFlightWrites -= 1;
                    if (cancellable?.is_cancelled?.())
                        throw new Error('Cancelled');
                    const count = partialWriteSize !== null
                        ? Math.min(partialWriteSize, raw.length)
                        : raw.length;
                    writtenChunks.push(textDecoder.decode(raw.subarray(0, count)));
                    return count;
                },
            });
        },
        write_bytes_finish(res) {
            return res.finish();
        },
        close_async() {
            stdinClosed = true;
        },
    };

    const stdoutPipe = {
        read_bytes_async(_count, _prio, cancellable, callback) {
            pendingReads.push({cancellable, callback});
        },
        read_bytes_finish(res) {
            if (res.error)
                throw res.error;
            return res.gbytes;
        },
        close_async() {
            stdoutClosed = true;
        },
    };

    const proc = {
        get_stdin_pipe: () => stdinPipe,
        get_stdout_pipe: () => stdoutPipe,
        force_exit() {
            forceExited = true;
        },
    };

    return {
        proc,
        flushOneWrite() {
            const next = pendingWrites.shift();
            if (!next)
                return false;
            next.callback(stdinPipe, next);
            return true;
        },
        flushAllWrites() {
            let count = 0;
            while (pendingWrites.length > 0) {
                const next = pendingWrites.shift();
                next.callback(stdinPipe, next);
                count += 1;
            }
            return count;
        },
        pushStdout(textOrBytes) {
            const reader = pendingReads.shift();
            if (!reader)
                throw new Error('No pending stdout reader');
            const bytes = typeof textOrBytes === 'string'
                ? textEncoder.encode(textOrBytes)
                : textOrBytes;
            reader.callback(stdoutPipe, {gbytes: new GLib.Bytes(bytes)});
        },
        pushEof() {
            const reader = pendingReads.shift();
            if (!reader)
                throw new Error('No pending stdout reader');
            reader.callback(stdoutPipe, {gbytes: new GLib.Bytes(new Uint8Array(0))});
        },
        get writtenText() {
            return writtenChunks.join('');
        },
        get pendingWriteCount() {
            return pendingWrites.length;
        },
        get maxConcurrentWrites() {
            return maxConcurrentWrites;
        },
        get forceExited() {
            return forceExited;
        },
        get stdinClosed() {
            return stdinClosed;
        },
        get stdoutClosed() {
            return stdoutClosed;
        },
    };
}

describe('Touchpad - EvdevSubprocessClient', () => {
    test('serializes concurrent writes, handles partial writes, and flushes graceful stop before exit', () => {
        const mock = createMockSubprocess({partialWriteSize: 7});
        const messages = [];
        const errors = [];
        const exits = [];

        const client = new EvdevSubprocessClient({
            helperPath: '/tmp/fake_helper.py',
            spawnSubprocess: () => mock.proc,
            onMessage: msg => messages.push(msg),
            onError: reason => errors.push(reason),
            onExit: reason => exits.push(reason),
        });

        assertEqual(client.start(), true);
        assertEqual(client.running, true);

        // Queue two commands back-to-back before the first write completes
        assertEqual(client.sendCommand({cmd: 'probe'}), true);
        assertEqual(client.sendCommand({cmd: 'start'}), true);

        // Only 1 write may be in flight at any time
        assertEqual(mock.pendingWriteCount, 1);
        assertEqual(mock.maxConcurrentWrites, 1);

        // Request graceful stop while earlier writes are still queued
        client.stop({graceful: true, graceTimeoutMs: 5000});
        assertEqual(client.running, false);
        assertEqual(mock.forceExited, false, 'Graceful stop must not force_exit before queued stop command flushes');
        assertEqual(client.sendCommand({cmd: 'ignored'}), false, 'Must reject new commands while stopping');

        // Drain all partial writes sequentially
        const flushed = mock.flushAllWrites();
        assert(flushed > 3, 'Expected multiple partial write iterations');
        assertEqual(mock.maxConcurrentWrites, 1, 'Writes must never overlap');
        assertEqual(
            mock.writtenText,
            '{"cmd":"probe"}\n{"cmd":"start"}\n{"cmd":"stop"}\n'
        );
        assertEqual(mock.forceExited, true, 'Subprocess must exit once graceful stop write drains');
        assertEqual(mock.stdinClosed, true);
        assertEqual(mock.stdoutClosed, true);
        assertEqual(errors.length, 0);
        assertEqual(exits.length, 0, 'Intentional graceful stop must not emit unexpected exit');

        client.dispose();
    });

    test('frames split NDJSON chunks, parses helper messages, and terminates on protocol overflow', () => {
        const mock = createMockSubprocess();
        const messages = [];
        const errors = [];
        const exits = [];

        const client = new EvdevSubprocessClient({
            helperPath: '/tmp/fake_helper.py',
            spawnSubprocess: () => mock.proc,
            onMessage: msg => messages.push(msg),
            onError: reason => errors.push(reason),
            onExit: reason => exits.push(reason),
        });

        assertEqual(client.start(), true);
        mock.pushStdout('{"type":"rea');
        assertEqual(messages.length, 0);
        mock.pushStdout('dy"}\n{"type":"reset"}\n');
        assertEqual(messages.length, 2);
        assertEqual(messages[0].type, 'ready');
        assertEqual(messages[1].type, 'reset');

        // Overflow (> 4096 bytes without newline) terminates and reports protocol-overflow
        mock.pushStdout(new Uint8Array(5000).fill(0x61));
        assertEqual(mock.forceExited, true);
        assertDeepEqual(errors, ['protocol-overflow']);
        assertDeepEqual(exits, ['protocol-overflow']);

        client.dispose();
    });

    test('evdevBridgeService.js composes EvdevSubprocessClient and touchpadSettingsPage.js avoids helper subprocesses', async () => {
        const [bridgeSrc, settingsSrc] = await Promise.all([
            readTextFile('extensions/touchpad/services/evdevBridgeService.js'),
            readTextFile('tools/manager/ui/settings/touchpadSettingsPage.js'),
        ]);

        assert(
            bridgeSrc.includes("import {EvdevSubprocessClient} from './evdevSubprocessClient.js';"),
            'evdevBridgeService.js must import EvdevSubprocessClient'
        );
        assert(
            !bridgeSrc.includes('Gio.SubprocessLauncher'),
            'evdevBridgeService.js must delegate subprocess spawning to EvdevSubprocessClient'
        );
        assert(
            !settingsSrc.includes('EvdevSubprocessClient'),
            'touchpadSettingsPage.js must remain pure UI with zero helper subprocesses'
        );
    });
});

describe('Touchpad - ActionRegistry & ActionExecutorService Modularization', () => {
    test('ActionRegistry dispatches continuous, stepped, tile, prefix, state, and dispose cleanly', () => {
        const registry = new ActionRegistry();
        let disposedCount = 0;

        registry.register({
            actionIds: ['volume'],
            executeContinuous: (id, delta) => ({
                label: id,
                valueText: `${Math.round(delta * 100)}%`,
                level: delta,
                iconName: 'audio-volume-high-symbolic',
            }),
            getState: () => ({
                label: 'Volume',
                valueText: '50%',
                level: 0.5,
                active: true,
                iconName: 'audio-volume-medium-symbolic',
            }),
            dispose: () => {
                disposedCount += 1;
            },
        });

        registry.register({
            actionIds: ['workspace'],
            prefixes: ['app:'],
            executeStep: (_id, dir) => ({
                label: 'Workspace',
                valueText: dir > 0 ? '2 / 4' : '1 / 4',
                level: 0.5,
                iconName: 'preferences-desktop-workspaces-symbolic',
            }),
            executeTile: id => ({
                label: id.slice(4),
                valueText: 'Launch',
                iconName: 'application-x-executable-symbolic',
            }),
            getState: id => ({
                label: id.startsWith('app:') ? id.slice(4) : 'Workspace',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'application-x-executable-symbolic',
            }),
            dispose: () => {
                disposedCount += 1;
            },
        });

        assertEqual(registry.executeContinuous('volume', 0.25).valueText, '25%');
        assertEqual(registry.executeContinuous('volume', Number.NaN), null);
        assertEqual(registry.executeStep('workspace', 3).valueText, '2 / 4');
        assertEqual(registry.executeStep('workspace', -5).valueText, '1 / 4');
        assertEqual(registry.executeStep('workspace', 0), null);
        assertEqual(registry.executeTile('app:org.gnome.Files.desktop').label, 'org.gnome.Files.desktop');
        assertEqual(registry.executeTile('none'), null);
        assertEqual(registry.getActionState('none').label, 'Unassigned');
        assertEqual(registry.getActionState('volume').active, true);
        assertEqual(registry.getActionState('app:demo.desktop').label, 'demo.desktop');
        assertEqual(registry.getActionState('unknown-id').label, 'unknown-id');

        registry.dispose();
        assertEqual(disposedCount, 2);
        assertEqual(registry.executeContinuous('volume', 0.1), null);
        assertEqual(registry.executeTile('app:demo.desktop'), null);
    });

    test('createDesktopToggleActions toggles DND, Night Light, and Dark Style via injected settings', () => {
        const stores = {
            'org.gnome.desktop.notifications': {'show-banners': true},
            'org.gnome.settings-daemon.plugins.color': {'night-light-enabled': false},
            'org.gnome.desktop.interface': {'color-scheme': 'default'},
        };

        const handler = createDesktopToggleActions({
            loadSchemaSettings: schemaId => ({
                get_boolean: key => Boolean(stores[schemaId][key]),
                set_boolean: (key, value) => {
                    stores[schemaId][key] = Boolean(value);
                },
                get_string: key => String(stores[schemaId][key]),
                set_string: (key, value) => {
                    stores[schemaId][key] = String(value);
                },
            }),
        });

        assertEqual(handler.getState('dnd-toggle').active, false);
        assertEqual(handler.executeTile('dnd-toggle').valueText, 'On');
        assertEqual(handler.getState('dnd-toggle').active, true);

        assertEqual(handler.executeTile('night-light').valueText, 'On');
        assertEqual(handler.getState('night-light').active, true);

        assertEqual(handler.executeTile('dark-style').valueText, 'On');
        assertEqual(handler.getState('dark-style').active, true);

        handler.dispose();
    });

    test('ActionExecutorService composes domain handlers and mprisActions uses dbusGetProperty', async () => {
        const [executorSrc, mprisSrc] = await Promise.all([
            readTextFile('extensions/touchpad/services/actionExecutorService.js'),
            readTextFile('extensions/touchpad/services/actions/mprisActions.js'),
        ]);

        assert(!executorSrc.includes('switch (actionId)'), 'ActionExecutorService must not contain switch (actionId)');
        assert(executorSrc.includes('ActionRegistry'), 'ActionExecutorService must use ActionRegistry');
        for (const mod of [
            './actions/audioActions.js',
            './actions/brightnessActions.js',
            './actions/desktopToggleActions.js',
            './actions/windowShellActions.js',
            './actions/mprisActions.js',
        ]) {
            assert(executorSrc.includes(mod), `ActionExecutorService must import ${mod}`);
        }

        assert(
            mprisSrc.includes("import {dbusCall, dbusGetProperty} from '../../lib/shared/async.js';"),
            'mprisActions.js must import dbusGetProperty from ../../lib/shared/async.js'
        );
        assert(
            mprisSrc.includes('dbusGetProperty(') && !mprisSrc.includes('org.freedesktop.DBus.Properties'),
            'mprisActions.js must use dbusGetProperty instead of hand-rolled Properties.Get'
        );
    });
});

describe('Touchpad - GestureStateMachine & zoneModel DRY Cleanups', () => {
    test('processRelativeScroll delegates continuous and stepped edge actions via _emitMappedEdgeAction', async () => {
        const layout = computeSurfaceLayout({
            edgeWidthPercent: 14,
            deadzonePercent: 3,
            leftEdgeAction: 'brightness',
            rightEdgeAction: 'volume',
            topEdgeAction: 'media-track',
            bottomEdgeAction: 'workspace',
            gridLayout: '2x3',
        });

        const sm = new GestureStateMachine(layout, {sliderSensitivity: 1.0});

        const vUp = sm.processRelativeScroll(0, -2, 100);
        const cont = vUp.events.find(e => e.type === 'continuous');
        assert(Boolean(cont), 'Expected continuous volume event on vertical scroll');
        assertEqual(cont.action, 'volume');
        assert(cont.delta > 0, 'Negative dy must produce positive delta');

        // Horizontal scroll accumulates stepped workspace events across calls
        const h1 = sm.processRelativeScroll(2, 0, 120);
        assertEqual(h1.events.filter(e => e.type === 'step').length, 0);
        const h2 = sm.processRelativeScroll(2, 0, 140);
        const step = h2.events.find(e => e.type === 'step');
        assert(Boolean(step), 'Expected stepped workspace event after crossing threshold');
        assertEqual(step.action, 'workspace');
        assertEqual(step.step, 1);

        const smSrc = await readTextFile('extensions/touchpad/logic/gestureStateMachine.js');
        assert(
            smSrc.includes('this._emitMappedEdgeAction(targetEdge, rawDelta, events);'),
            'processRelativeScroll must delegate to _emitMappedEdgeAction'
        );
    });

    test('readLayoutRect is exported from zoneModel.js and reused in prefs.js and touchpadHud.js', async () => {
        assertDeepEqual(readLayoutRect({rect: {x: 0.1, y: 0.2, w: 0.3, h: 0.4}}), {x: 0.1, y: 0.2, w: 0.3, h: 0.4});
        assertDeepEqual(readLayoutRect({x: 0, y: 0, width: 1, height: 0.5}), {x: 0, y: 0, w: 1, h: 0.5});
        assertEqual(readLayoutRect(null), null);
        assertEqual(readLayoutRect({x: Number.NaN, y: 0, w: 1, h: 1}), null);

        const [prefsSrc, hudSrc] = await Promise.all([
            readTextFile('extensions/touchpad/prefs.js'),
            readTextFile('extensions/touchpad/ui/touchpadHud.js'),
        ]);

        assert(!prefsSrc.includes('function readLayoutRect('), 'touchpad/prefs.js must not duplicate readLayoutRect');
        assert(!hudSrc.includes('function readRect('), 'touchpadHud.js must not duplicate readRect');
        assert(hudSrc.includes("import {readLayoutRect} from '../logic/zoneModel.js';"), 'touchpadHud.js must import readLayoutRect');
    });
});

describe('Salah - Shared Sliding Window & Formatting/Config Single Source of Truth', () => {
    test('salahSchedule exports addUtcDays, buildSlidingWindowCandidates, and findNextPrayerFromCandidates', () => {
        assertDeepEqual(addUtcDays(2024, 2, 28, 1), {year: 2024, month: 2, day: 29});
        assertDeepEqual(addUtcDays(2026, 1, 1, -1), {year: 2025, month: 12, day: 31});

        const y = {fajr: 100, sunrise: 200, dhuhr: 300, asr: 400, maghrib: 500, isha: 600};
        const t = {fajr: 1100, sunrise: 1200, dhuhr: 1300, asr: 1400, maghrib: 1500, isha: 1600};
        const tm = {fajr: 2100, sunrise: 2200, dhuhr: 2300, asr: 2400, maghrib: 2500, isha: 2600};

        const noSunrise = buildSlidingWindowCandidates(y, t, tm, {includeSunrise: false});
        assertEqual(noSunrise.length, 15);
        assertEqual(noSunrise.some(c => c.name === 'sunrise'), false);

        const withSunrise = buildSlidingWindowCandidates(y, t, tm, {includeSunrise: true});
        assertEqual(withSunrise.length, 18);

        const next = findNextPrayerFromCandidates(1150, noSunrise);
        assertDeepEqual(next, {name: 'dhuhr', timeMs: 1300, remainingMs: 150, dayOffset: 0});
        assertEqual(findNextPrayerFromCandidates(Number.NaN, noSunrise), null);

        // Sanity check getNextSalah still resolves identically
        const direct = getNextSalah(Date.UTC(2026, 11, 20, 11, 0), {
            latitude: 41.0082,
            longitude: 28.9784,
            method: 'DIYANET',
            utcOffsetMinutes: 180,
            includeSunrise: false,
        });
        assert(Boolean(direct && direct.name && direct.remainingMs > 0), 'Expected valid upcoming prayer');
    });

    test('salahFormatLogic formats local prayer times and reads calculation config cleanly', async () => {
        assertEqual(formatLocalPrayerTime(null, '24h'), '--:--');
        assertEqual(formatLocalPrayerTime(Number.NaN, '12h'), '--:--');
        const sampleMs = Date.UTC(2026, 5, 1, 12, 30, 0);
        const formatted24 = formatLocalPrayerTime(sampleMs, '24h');
        const formatted12 = formatLocalPrayerTime(sampleMs, '12h');
        assert(/^\d{2}:\d{2}$/.test(formatted24), `Expected HH:MM, got ${formatted24}`);
        assert(/^\d{1,2}:\d{2} (AM|PM)$/.test(formatted12), `Expected H:MM AM/PM, got ${formatted12}`);
        assertEqual(formatLocalPrayerTime(sampleMs, '24h', 0), '12:30');
        assertEqual(formatLocalPrayerTime(sampleMs, '24h', 120), '14:30');
        assertEqual(formatLocalPrayerTime(sampleMs, '12h', -300), '7:30 AM');
        assertEqual(formatLocalPrayerTime(sampleMs, '12h', 330), '6:00 PM');
        assertEqual(
            formatLocalPrayerTime(sampleMs, '12h', 120, s => (s === 'PM' ? 'AFTERNOON' : s)),
            '2:30 AFTERNOON'
        );
        assertEqual(formatLocalPrayerTime(null, '24h', 60), '--:--');
        assertEqual(formatLocalPrayerTime(Number.NaN, '12h', 60), '--:--');
        assert(
            formatLocalPrayerTime(sampleMs, '12h', s => (s === 'AM' || s === 'PM' ? 'MERIDIEM' : s))
                .endsWith(' MERIDIEM'),
            '3-argument translation callback overload must remain backward-compatible'
        );

        const mockSettings = {
            get_double: key => (key === 'latitude' ? 41.0082 : 28.9784),
            get_int: key => ({
                'elevation-meters': 40,
                'offset-fajr': -1,
                'offset-sunrise': 0,
                'offset-dhuhr': 2,
                'offset-asr': 1,
                'offset-maghrib': 3,
                'offset-isha': -2,
            }[key] ?? 0),
            get_string: key => ({
                'calculation-method': 'DIYANET',
                madhab: 'STANDARD',
                'high-latitude-rule': 'AUTO',
                'rounding-mode': 'NEAREST',
            }[key] ?? ''),
        };

        assertDeepEqual(readSalahCalcConfig(mockSettings), {
            latitude: 41.0082,
            longitude: 28.9784,
            elevationMeters: 40,
            method: 'DIYANET',
            madhab: 'STANDARD',
            highLatitudeRule: 'AUTO',
            rounding: 'NEAREST',
            adjustments: {
                fajr: -1,
                sunrise: 0,
                dhuhr: 2,
                asr: 1,
                maghrib: 3,
                isha: -2,
            },
        });

        const [serviceSrc, settingsSrc] = await Promise.all([
            readTextFile('extensions/salah/services/salahStateService.js'),
            readTextFile('tools/manager/ui/settings/salahSettingsPage.js'),
        ]);
        assert(serviceSrc.includes("from '../lib/shared/salah/salahSchedule.js'"));
        assert(serviceSrc.includes("from '../logic/salahFormatLogic.js'"));
        assert(settingsSrc.includes("from '../../../../shared/salah/salahCalculator.js'"));
        assert(settingsSrc.includes("from '../../../../shared/salah/salahCoordinatesLogic.js'"));
        assert(settingsSrc.includes("from '../../../../shared/salah/salahFormatLogic.js'"));
        assert(!serviceSrc.includes('function formatLocalPrayerTime('));
        assert(!settingsSrc.includes('function formatCoordinateText('));
        assert(!settingsSrc.includes('function validateCoordinatePair('));
        assert(!settingsSrc.includes('function hasConfiguredCoordinates('));
        assert(!settingsSrc.includes('function readSalahCalcConfig('));
        assert(!settingsSrc.includes('function formatLocalPrayerTime('));
    });
});

describe('Focus - Duplicate Listener, _activeTimer & Tracked Window Signals', () => {
    test('extensions/focus/extension.js, tools/focus.js, and focusWindow.js uphold cleanup contracts', async () => {
        const [extSrc, appSrc, winSrc] = await Promise.all([
            readTextFile('extensions/focus/extension.js'),
            readTextFile('tools/focus.js'),
            readTextFile('tools/focus/ui/focusWindow.js'),
        ]);

        assert(
            !extSrc.includes('changed::auto-dnd'),
            'extensions/focus/extension.js must not register duplicate changed::auto-dnd listener'
        );

        assert(appSrc.includes('get _activeTimer()'), 'tools/focus.js must define _activeTimer getter');
        assert(appSrc.includes('this._activeTimer?.stop()'), 'tools/focus.js must delegate stop via _activeTimer');
        assert(appSrc.includes('this._activeTimer?.skip()'), 'tools/focus.js must delegate skip via _activeTimer');
        assert(appSrc.includes('this._activeTimer?.setPhase('), 'tools/focus.js must delegate setPhase via _activeTimer');
        assert(appSrc.includes('this._activeTimer?.setTag('), 'tools/focus.js must delegate setTag via _activeTimer');
        assert(!appSrc.includes('setSyncedMode'), 'tools/focus.js must not call dead setSyncedMode');

        assert(!winSrc.includes('setSyncedMode'), 'focusWindow.js must remove dead setSyncedMode');
        assert(winSrc.includes('this._tracker.createScope()'), 'focusWindow.js must use child scope in _rebuildTagMenu');

        // Every signal connection in focusWindow.js must go through _tracker or _tagMenuScope
        const rawConnects = winSrc
            .split('\n')
            .filter(line => /\.connect\(/.test(line))
            .filter(line => !line.includes('this._tracker.connect(') && !line.includes('this._tagMenuScope.connect('));
        assertDeepEqual(rawConnects, []);

        // Verify child scope disposal behavior
        const tracker = new ResourceTracker();
        let disconnected = 0;
        const fakeWidget = {
            connect: () => 42,
            disconnect: () => {
                disconnected += 1;
            },
        };
        const scope = tracker.createScope();
        scope.connect(fakeWidget, 'clicked', () => {});
        scope.dispose();
        assertEqual(disconnected, 1);
        tracker.dispose();
    });
});
