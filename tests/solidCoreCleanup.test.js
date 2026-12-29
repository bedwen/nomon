/**
 * tests/solidCoreCleanup.test.js
 *
 * Focused unit tests for the SOLID & lifecycle cleanup modules:
 * - DbusCompanionBridge (local unique-name spoofing rejection, pinning, re-attach, cleanup)
 * - DndTransferService (6-arg Meta.Selection.transfer_async signature, MIME negotiation,
 *   BoundedOutputStream cap, single-flight guard, ResourceTracker timeout & cancellation)
 * - insetWindowUtils (Meta.Window helpers, InsetGapSettingsReader, scheduleUnmaximizeConfirm)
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
    DbusCompanionBridge,
    EXTENSION_STATE_ACTIVE,
} from '../extensions/island/services/dbusCompanionBridge.js';
import {
    DndTransferService,
    MAX_DND_IMAGE_BYTES,
    MAX_DND_TEXT_BYTES,
    PREFERRED_DND_MIMES,
} from '../extensions/island/services/dndTransferService.js';
import {
    GAP_SETTING_KEYS,
    InsetGapSettingsReader,
    UNMAXIMIZE_CONFIRM_DELAY_MS,
    extractEligibilityInfo,
    getMonitorScale,
    isWindowAnyMaximized,
    isWindowMoveOrResizeGrab,
    scheduleUnmaximizeConfirm,
    unmaximizeWindow,
} from '../extensions/inset/services/insetWindowUtils.js';

function flushMicrotasks() {
    return new Promise(resolve => {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

function sleepMs(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

function createFakeEmitter() {
    let nextId = 1;
    const listeners = new Map();
    return {
        connect(signal, cb) {
            const id = nextId++;
            if (!listeners.has(signal))
                listeners.set(signal, new Map());
            listeners.get(signal).set(id, cb);
            return id;
        },
        disconnect(id) {
            for (const map of listeners.values()) {
                if (map.delete(id))
                    return;
            }
        },
        emit(signal, ...args) {
            const map = listeners.get(signal);
            if (!map)
                return;
            for (const cb of Array.from(map.values()))
                cb(this, ...args);
        },
        listenerCount(signal) {
            return listeners.get(signal)?.size ?? 0;
        },
    };
}

describe('DbusCompanionBridge - Security Pinning, Spoofing Rejection & Re-Attach', () => {
    test('rejects spoofed bus name owners in bus_watch_name and GetNameOwner', async () => {
        const tracker = new ResourceTracker();
        try {
            const localUnique = ':1.42';
            const spoofedOwner = ':1.999';
            let watchAppeared = null;
            let watchVanished = null;
            let proxyCreations = 0;
            let unavailableCount = 0;
            let currentOwnerReply = spoofedOwner;

            const extMgr = {
                ...createFakeEmitter(),
                lookup: () => ({uuid: 'focus@nomon.local', state: EXTENSION_STATE_ACTIVE}),
            };

            const bridge = new DbusCompanionBridge(tracker, {
                extensionUuid: 'focus@nomon.local',
                dbusName: 'org.nomon.Focus',
                dbusPath: '/org/nomon/Focus',
                dbusInterface: 'org.nomon.Focus',
                extensionManager: extMgr,
                getLocalUniqueName: () => localUnique,
                watchBusName: (_busType, _name, _flags, onAppeared, onVanished) => {
                    watchAppeared = onAppeared;
                    watchVanished = onVanished;
                    return 77;
                },
                unwatchBusName: () => {},
                createDbusProxy: async () => {
                    proxyCreations++;
                    return createFakeEmitter();
                },
                dbusCall: async (_bus, _path, _iface, method) => {
                    if (method === 'GetNameOwner')
                        return {deepUnpack: () => [currentOwnerReply]};
                    return null;
                },
                onUnavailable: () => {
                    unavailableCount++;
                },
            });

            // Spoofed owner in bus_watch_name callback must be rejected before GetNameOwner/proxy
            watchAppeared(null, 'org.nomon.Focus', spoofedOwner);
            await flushMicrotasks();
            assertEqual(bridge.available, false);
            assertEqual(proxyCreations, 0);
            assert(unavailableCount >= 1);

            // Even if bus_watch_name reported localUnique, a mismatched GetNameOwner must reject
            watchAppeared(null, 'org.nomon.Focus', localUnique);
            await flushMicrotasks();
            assertEqual(bridge.available, false);
            assertEqual(proxyCreations, 0);

            watchVanished();
            assertEqual(bridge.available, false);
        } finally {
            tracker.dispose();
        }
    });

    test('pins calls to localUniqueName, rejects spoofed g-signal senders, and re-attaches on extension re-enable', async () => {
        const tracker = new ResourceTracker();
        try {
            const localUnique = ':1.55';
            let watchAppeared = null;
            let unwatchedId = 0;
            let extState = EXTENSION_STATE_ACTIVE;
            let attachedCount = 0;
            let unavailableCount = 0;
            const receivedSignals = [];
            const outgoingCalls = [];
            let activeProxy = null;

            const extMgr = {
                ...createFakeEmitter(),
                lookup: uuid => (uuid === 'salah@nomon.local' ? {uuid, state: extState} : null),
            };

            const bridge = new DbusCompanionBridge(tracker, {
                extensionUuid: 'salah@nomon.local',
                dbusName: 'org.nomon.Salah',
                dbusPath: '/org/nomon/Salah',
                dbusInterface: 'org.nomon.Salah',
                extensionManager: extMgr,
                getLocalUniqueName: () => localUnique,
                watchBusName: (_busType, _name, _flags, onAppeared) => {
                    watchAppeared = onAppeared;
                    return 88;
                },
                unwatchBusName: id => {
                    unwatchedId = id;
                },
                createDbusProxy: async busName => {
                    assertEqual(busName, localUnique, 'createDbusProxy must pin to localUniqueName');
                    activeProxy = {
                        ...createFakeEmitter(),
                        g_name_owner: localUnique,
                    };
                    return activeProxy;
                },
                dbusCall: async (busName, _path, _iface, method) => {
                    outgoingCalls.push({busName, method});
                    if (method === 'GetNameOwner')
                        return {deepUnpack: () => [localUnique]};
                    return {deepUnpack: () => ['{"ok":true}']};
                },
                onAttached: async ({busName}) => {
                    assertEqual(busName, localUnique);
                    attachedCount++;
                },
                onSignal: (sender, signalName, params) => {
                    receivedSignals.push({sender, signalName, params});
                },
                onUnavailable: () => {
                    unavailableCount++;
                },
            });

            // Initial valid attach
            watchAppeared(null, 'org.nomon.Salah', localUnique);
            await flushMicrotasks();
            assertEqual(bridge.available, true);
            assertEqual(bridge.pinnedBusName, localUnique);
            assertEqual(attachedCount, 1);

            // Outgoing invoke() must target pinned localUniqueName, never well-known name
            assertEqual(bridge.invoke('OpenPreferences', {replyType: '(b)'}), true);
            const openCall = outgoingCalls.find(c => c.method === 'OpenPreferences');
            assert(openCall, 'Expected OpenPreferences call');
            assertEqual(openCall.busName, localUnique);

            // Spoofed g-signal sender must be ignored; authentic sender must be forwarded
            activeProxy.emit('g-signal', ':1.666', 'StateChanged', {deepUnpack: () => ['{}']});
            assertEqual(receivedSignals.length, 0);
            activeProxy.emit('g-signal', localUnique, 'StateChanged', {deepUnpack: () => ['{"v":1}']});
            assertEqual(receivedSignals.length, 1);
            assertEqual(receivedSignals[0].sender, localUnique);

            // Owner drift on notify::g-name-owner must mark unavailable
            activeProxy.g_name_owner = ':1.777';
            activeProxy.emit('notify::g-name-owner');
            assertEqual(bridge.available, false);
            assert(unavailableCount >= 1);

            // Re-enable extension via extension-state-changed must trigger re-attach
            extState = 2; // disabled
            extMgr.emit('extension-state-changed', {uuid: 'salah@nomon.local', state: 2});
            assertEqual(bridge.available, false);

            extState = EXTENSION_STATE_ACTIVE;
            extMgr.emit('extension-state-changed', {uuid: 'salah@nomon.local', state: EXTENSION_STATE_ACTIVE});
            await flushMicrotasks();
            assertEqual(bridge.available, true);
            assertEqual(attachedCount, 2);

            tracker.dispose();
            assertEqual(unwatchedId, 88);
            assertEqual(bridge.available, false);
            assertEqual(bridge.invoke('OpenPreferences'), false);
        } finally {
            tracker.dispose();
        }
    });
});

describe('DndTransferService - Signature, Bounds, Single-Flight & Timeout', () => {
    test('uses verified 6-arg selection.transfer_async signature and dispatches URI, text, and base64 image payloads', () => {
        const tracker = new ResourceTracker();
        try {
            const SELECTION_DND = 2;
            const calls = [];
            const droppedFiles = [];
            const droppedTexts = [];
            const droppedImages = [];
            let offeredMimes = ['text/plain', 'text/uri-list'];
            let nextPayloadBytes = new TextEncoder().encode('file:///tmp/a.txt\nfile:///tmp/b.txt\n');

            const fakeSelection = {
                get_mimetypes: type => {
                    assertEqual(type, SELECTION_DND);
                    return offeredMimes;
                },
                transfer_async(selectionType, mime, size, stream, cancellable, cb) {
                    calls.push({
                        argCount: arguments.length,
                        selectionType,
                        mime,
                        size,
                        stream,
                        cancellable,
                    });
                    stream.write(nextPayloadBytes, cancellable);
                    cb(fakeSelection, 'ok');
                },
                transfer_finish: () => true,
            };

            const service = new DndTransferService(tracker, {
                getSelection: () => fakeSelection,
                selectionType: SELECTION_DND,
                onDropFileUri: (uri, slot) => droppedFiles.push({uri, slot}),
                onDropText: (text, slot) => droppedTexts.push({text, slot}),
                onDropImageBase64: (mime, b64, label, slot) => droppedImages.push({mime, b64, label, slot}),
            });

            // 1. URI list preferred over text/plain
            assertEqual(service.readSelectionDndPayload(1), true);
            assertEqual(calls[0].argCount, 6, 'transfer_async must pass 6 arguments matching Mutter signature');
            assertEqual(calls[0].selectionType, SELECTION_DND);
            assertEqual(calls[0].mime, 'text/uri-list');
            assertEqual(calls[0].size, MAX_DND_TEXT_BYTES + 1);
            assertDeepEqual(droppedFiles, [
                {uri: 'file:///tmp/a.txt', slot: 1},
                {uri: 'file:///tmp/b.txt', slot: -1},
            ]);
            assertEqual(service.transferInFlight, false);

            // 2. Plain text fallback
            offeredMimes = ['text/plain'];
            nextPayloadBytes = new TextEncoder().encode('hello shelf');
            assertEqual(service.readSelectionDndPayload(2), true);
            assertDeepEqual(droppedTexts, [{text: 'hello shelf', slot: 2}]);

            // 3. Image payload base64 encoding
            offeredMimes = ['image/png', 'text/plain'];
            nextPayloadBytes = new Uint8Array([137, 80, 78, 71]);
            assertEqual(service.readSelectionDndPayload(3), true);
            assertEqual(calls[2].mime, 'image/png');
            assertEqual(calls[2].size, MAX_DND_IMAGE_BYTES + 1);
            assertEqual(droppedImages.length, 1);
            assertEqual(droppedImages[0].mime, 'image/png');
            assertEqual(droppedImages[0].b64, GLib.base64_encode(nextPayloadBytes));
            assertEqual(droppedImages[0].label, 'Dropped image.png');
            assertEqual(droppedImages[0].slot, 3);
        } finally {
            tracker.dispose();
        }
    });

    test('enforces BoundedOutputStream byte cap, single-flight guard, and ResourceTracker timeout', async () => {
        const tracker = new ResourceTracker();
        try {
            const droppedTexts = [];
            let lastCancellable = null;
            let pendingCallback = null;

            const oversizedSelection = {
                get_mimetypes: () => ['text/plain'],
                transfer_async(_type, _mime, _size, stream, cancellable, cb) {
                    try {
                        stream.write(new TextEncoder().encode('0123456789ABCDEF'), cancellable);
                    } catch {
                        // Expected NO_SPACE from BoundedOutputStream
                    }
                    cb(oversizedSelection, 'done');
                },
                transfer_finish: () => true,
            };

            const boundedSvc = new DndTransferService(tracker, {
                getSelection: () => oversizedSelection,
                selectionType: 2,
                maxTextBytes: 8,
                onDropText: text => droppedTexts.push(text),
            });

            assertEqual(boundedSvc.readSelectionDndPayload(0), true);
            assertEqual(droppedTexts.length, 0, 'Oversized payload must be dropped');
            assertEqual(boundedSvc.transferInFlight, false);

            // Hung transfer: single-flight guard blocks second transfer, timeout cancels first
            const hangingSelection = {
                get_mimetypes: () => ['text/plain'],
                transfer_async(_type, _mime, _size, _stream, cancellable, cb) {
                    lastCancellable = cancellable;
                    pendingCallback = cb;
                },
                transfer_finish: () => {
                    if (lastCancellable?.is_cancelled())
                        throw new Error('Cancelled');
                    return true;
                },
            };

            const timeoutSvc = new DndTransferService(tracker, {
                getSelection: () => hangingSelection,
                selectionType: 2,
                timeoutMs: 25,
                onDropText: text => droppedTexts.push(text),
            });

            assertEqual(timeoutSvc.readSelectionDndPayload(0), true);
            assertEqual(timeoutSvc.transferInFlight, true);
            assertEqual(timeoutSvc.readSelectionDndPayload(0), false, 'Single-flight guard must block overlapping transfer');

            await sleepMs(60);
            assertEqual(lastCancellable.is_cancelled(), true, 'ResourceTracker timeout must cancel hung transfer');
            pendingCallback(hangingSelection, 'cancelled');
            assertEqual(timeoutSvc.transferInFlight, false);
            assertEqual(droppedTexts.length, 0);
        } finally {
            tracker.dispose();
        }
    });

    test('prefetchSelectionDndPayload supports x-special/gnome-copied-files fallback, parsed payload shapes, and cancellation suppression', () => {
        const tracker = new ResourceTracker();
        try {
            const SELECTION_DND = 2;
            assertEqual(PREFERRED_DND_MIMES[0], 'text/uri-list');
            assertEqual(PREFERRED_DND_MIMES[1], 'x-special/gnome-copied-files');

            let offeredMimes = ['x-special/gnome-copied-files', 'text/plain'];
            let nextBytes = new TextEncoder().encode('copy\nfile:///tmp/first.pdf\nfile:///tmp/second.pdf\n');
            let chosenMimes = [];
            let pendingCb = null;
            let pendingCancellable = null;
            let deferTransfer = false;

            const fakeSelection = {
                get_mimetypes: () => offeredMimes,
                transfer_async(_type, mime, _size, stream, cancellable, cb) {
                    chosenMimes.push(mime);
                    if (deferTransfer) {
                        pendingCancellable = cancellable;
                        pendingCb = () => {
                            if (!cancellable.is_cancelled())
                                stream.write(nextBytes, cancellable);
                            cb(fakeSelection, 'ok');
                        };
                        return;
                    }
                    stream.write(nextBytes, cancellable);
                    cb(fakeSelection, 'ok');
                },
                transfer_finish: () => true,
            };

            const svc = new DndTransferService(tracker, {
                getSelection: () => fakeSelection,
                selectionType: SELECTION_DND,
            });

            // 1. x-special/gnome-copied-files preferred over text/plain when text/uri-list is absent
            const payloads = [];
            let settledCount = 0;
            assertEqual(svc.prefetchSelectionDndPayload({
                onPayloadReady: payload => payloads.push(payload),
                onTransferSettled: hasPayload => {
                    assertEqual(hasPayload, true);
                    settledCount++;
                },
            }), true);
            assertEqual(chosenMimes[0], 'x-special/gnome-copied-files');
            assertDeepEqual(payloads[0], {
                kind: 'file',
                uris: ['file:///tmp/first.pdf', 'file:///tmp/second.pdf'],
            });
            assertEqual(settledCount, 1);

            // 2. Plain text payload shape
            offeredMimes = ['text/plain;charset=utf-8'];
            nextBytes = new TextEncoder().encode('dragged snippet');
            assertEqual(svc.prefetchSelectionDndPayload({
                onPayloadReady: payload => payloads.push(payload),
            }), true);
            assertDeepEqual(payloads[1], {
                kind: 'text',
                text: 'dragged snippet',
            });

            // 3. Image payload shape
            offeredMimes = ['image/jpeg'];
            nextBytes = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0]);
            assertEqual(svc.prefetchSelectionDndPayload({
                onPayloadReady: payload => payloads.push(payload),
            }), true);
            assertDeepEqual(payloads[2], {
                kind: 'image',
                mimeType: 'image/jpeg',
                base64: GLib.base64_encode(nextBytes),
                label: 'Dropped image.jpg',
            });

            // 4. Cancelled in-flight prefetch suppresses onPayloadReady even if transfer_finish returns true
            deferTransfer = true;
            offeredMimes = ['text/plain'];
            nextBytes = new TextEncoder().encode('should not deliver');
            let cancelledReadyCalled = false;
            let cancelledSettledValue = null;
            assertEqual(svc.prefetchSelectionDndPayload({
                onPayloadReady: () => {
                    cancelledReadyCalled = true;
                },
                onTransferSettled: hasPayload => {
                    cancelledSettledValue = hasPayload;
                },
            }), true);
            assertEqual(svc.transferInFlight, true);
            svc.cancelActiveTransfer();
            assertEqual(pendingCancellable.is_cancelled(), true);
            assertEqual(svc.transferInFlight, false);
            pendingCb();
            assertEqual(cancelledReadyCalled, false, 'Cancelled prefetch must not invoke onPayloadReady');
            assertEqual(cancelledSettledValue, false);
        } finally {
            tracker.dispose();
        }
    });
});

describe('insetWindowUtils - Shared Window Helpers, Gap Settings Cache & Confirm Timing', () => {
    test('isWindowMoveOrResizeGrab, isWindowAnyMaximized, unmaximizeWindow, extractEligibilityInfo, and getMonitorScale', () => {
        const fakeGrabEnum = {NONE: 0, COMPOSITOR: 2, WAYLAND_POPUP: 3, MOVING: 1, RESIZING_SE: 5};
        assertEqual(isWindowMoveOrResizeGrab(null, fakeGrabEnum), false);
        assertEqual(isWindowMoveOrResizeGrab(undefined, fakeGrabEnum), false);
        assertEqual(isWindowMoveOrResizeGrab(fakeGrabEnum.NONE, fakeGrabEnum), false);
        assertEqual(isWindowMoveOrResizeGrab(fakeGrabEnum.COMPOSITOR, fakeGrabEnum), false);
        assertEqual(isWindowMoveOrResizeGrab(fakeGrabEnum.WAYLAND_POPUP, fakeGrabEnum), false);
        assertEqual(isWindowMoveOrResizeGrab(fakeGrabEnum.MOVING, fakeGrabEnum), true);
        assertEqual(isWindowMoveOrResizeGrab(fakeGrabEnum.RESIZING_SE, fakeGrabEnum), true);

        // isWindowAnyMaximized
        assertEqual(isWindowAnyMaximized({is_maximized: () => false, get_maximized: () => 0}), false);
        assertEqual(isWindowAnyMaximized({is_maximized: () => true}), true);
        assertEqual(isWindowAnyMaximized({maximized_horizontally: true, maximized_vertically: false}), true);
        assertEqual(isWindowAnyMaximized({get_maximized: () => 2}), true);

        // unmaximizeWindow: 0-arg modern path + 1-arg fallback
        const modernCalls = [];
        unmaximizeWindow({unmaximize: (...args) => modernCalls.push(args)});
        assertDeepEqual(modernCalls, [[]]);

        const legacyCalls = [];
        unmaximizeWindow(
            {
                unmaximize(...args) {
                    if (args.length === 0)
                        throw new Error('requires flags');
                    legacyCalls.push(args);
                },
            },
            {BOTH: 3, HORIZONTAL: 1, VERTICAL: 2}
        );
        assertDeepEqual(legacyCalls, [[3]]);

        // extractEligibilityInfo
        const info = extractEligibilityInfo({
            get_window_type: () => 0,
            is_fullscreen: () => false,
            is_maximized: () => true,
            is_modal: () => false,
            get_transient_for: () => ({id: 10}),
            allows_resize: () => true,
            is_override_redirect: () => false,
            is_skip_taskbar: () => true,
            minimized: true,
        });
        assertDeepEqual(info, {
            windowType: 0,
            isFullscreen: false,
            isMaximized: true,
            isModal: false,
            hasTransientFor: true,
            allowsResize: true,
            isOverrideRedirect: false,
            isSkipTaskbar: true,
            isMinimized: true,
            wmClass: '',
            wmClassInstance: '',
        });

        // getMonitorScale
        assertEqual(getMonitorScale({monitors: [{geometry_scale: 2}]}, null, 0), 2);
        assertEqual(getMonitorScale({monitors: [{}]}, {get_monitor_scale: () => 1.5}, 0), 1.5);
        assertEqual(getMonitorScale(null, null, 0), 1);
        // Logical framebuffer mode caps fractional monitor scale to stage scale (1)
        assertEqual(
            getMonitorScale({monitors: [{geometry_scale: 1.3333}]}, null, 0, {stageScaleFactor: 1}),
            1
        );
        // Physical integer HiDPI mode preserves matching scale (2)
        assertEqual(
            getMonitorScale({monitors: [{geometry_scale: 2}]}, null, 0, {stageScaleFactor: 2}),
            2
        );
        // Mixed-DPI physical mode keeps the lower per-monitor scale (1)
        assertEqual(
            getMonitorScale({monitors: [{geometry_scale: 1}]}, null, 0, {stageScaleFactor: 2}),
            1
        );
    });

    test('InsetGapSettingsReader caches values and invalidates on any watched key change', () => {
        const tracker = new ResourceTracker();
        try {
            const emitter = createFakeEmitter();
            let intReads = 0;
            const values = {
                'inset-enabled': true,
                'top-gap': 12,
                'bottom-gap': 12,
                'side-gap': 12,
                'inner-gap': 8,
                'respect-island-top-gap': true,
                'island-top-clearance': 44,
                'respect-dock-gap': true,
                'dock-clearance': 64,
            };
            const fakeSettings = {
                ...emitter,
                settings_schema: {has_key: k => Object.prototype.hasOwnProperty.call(values, k)},
                get_boolean: k => Boolean(values[k]),
                get_int: k => {
                    intReads++;
                    return values[k];
                },
            };

            const reader = new InsetGapSettingsReader(tracker, fakeSettings);
            assertEqual(GAP_SETTING_KEYS.length, 10);
            assertEqual(reader.isInsetEnabled(), true);
            assertEqual(reader.read().smartGaps, false);

            const first = reader.read();
            const second = reader.read();
            assertEqual(first, second, 'Repeated read() should return cached object');
            const readsAfterFirst = intReads;
            assertEqual(first.topGap, 12);

            values['top-gap'] = 20;
            fakeSettings.emit('changed::top-gap');
            const third = reader.read();
            assertEqual(third.topGap, 20);
            assert(intReads > readsAfterFirst, 'Cache should re-read after changed::top-gap');

            values['inset-enabled'] = false;
            fakeSettings.emit('changed::inset-enabled');
            assertEqual(reader.isInsetEnabled(), false);
            assertEqual(reader.read().insetEnabled, false);

            values['smart-gaps'] = true;
            const smartReader = new InsetGapSettingsReader(tracker, {
                ...emitter,
                settings_schema: {has_key: k => Object.prototype.hasOwnProperty.call({...values, 'smart-gaps': true}, k)},
                get_boolean: k => Boolean(values[k]),
                get_int: k => values[k],
            });
            assertEqual(smartReader.read().smartGaps, true);
            values['smart-gaps'] = false;
            fakeSettings.emit('changed::smart-gaps');
            assertEqual(smartReader.read().smartGaps, false);
        } finally {
            tracker.dispose();
        }
    });

    test('scheduleUnmaximizeConfirm preserves 80ms timeout path and idle path with guaranteed onFinish', async () => {
        const tracker = new ResourceTracker();
        try {
            assertEqual(UNMAXIMIZE_CONFIRM_DELAY_MS, 80);

            // Non-maximized path runs on idle without invoking onConfirm
            let idleConfirmed = false;
            let idleFinished = false;
            scheduleUnmaximizeConfirm(tracker, {
                wasMaximized: false,
                onConfirm: () => {
                    idleConfirmed = true;
                },
                onFinish: () => {
                    idleFinished = true;
                },
            });
            await flushMicrotasks();
            assertEqual(idleConfirmed, false);
            assertEqual(idleFinished, true);

            // Maximized path runs onConfirm after delayMs, forwards errors, and always invokes onFinish
            let confirmed = false;
            let caughtErr = null;
            let finished = false;
            scheduleUnmaximizeConfirm(tracker, {
                wasMaximized: true,
                delayMs: 15,
                onConfirm: () => {
                    confirmed = true;
                    throw new Error('confirm boom');
                },
                onError: err => {
                    caughtErr = err;
                },
                onFinish: () => {
                    finished = true;
                },
            });
            await sleepMs(45);
            assertEqual(confirmed, true);
            assertEqual(caughtErr?.message, 'confirm boom');
            assertEqual(finished, true);
        } finally {
            tracker.dispose();
        }
    });
});

describe('SOLID Cleanup - Architecture & Deduplication Source Contracts', () => {
    test('Island companion services compose DbusCompanionBridge, ShelfDropOverlay delegates transfers, and IslandRevealController factors _canCollapseToMicro', async () => {
        const [focusSrc, salahSrc, shelfSrc, overlaySrc, extensionSrc, revealSrc, envSrc] = await Promise.all([
            readTextFile('extensions/island/services/focusExtensionService.js'),
            readTextFile('extensions/island/services/salahExtensionService.js'),
            readTextFile('extensions/island/services/shelfExtensionService.js'),
            readTextFile('extensions/island/ui/shelfDropOverlay.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
            readTextFile('extensions/inset/services/environmentSyncService.js'),
        ]);

        for (const [name, src] of [
            ['focusExtensionService.js', focusSrc],
            ['salahExtensionService.js', salahSrc],
            ['shelfExtensionService.js', shelfSrc],
        ]) {
            assert(src.includes("from './dbusCompanionBridge.js'"), `${name} must compose DbusCompanionBridge`);
            assert(!src.includes('Gio.bus_watch_name('), `${name} must not duplicate Gio.bus_watch_name boilerplate`);
        }

        assert(!overlaySrc.includes("from 'gi://Meta'"), 'ShelfDropOverlay must not import gi://Meta');
        assert(!overlaySrc.includes("from 'gi://Gio'"), 'ShelfDropOverlay must not import gi://Gio');
        assert(!overlaySrc.includes("from 'gi://GLib'"), 'ShelfDropOverlay must not import gi://GLib');
        assert(
            extensionSrc.includes('prefetchSelectionDndPayload'),
            'extension.js must wire prefetchSelectionDndPayload from DndTransferService into ShelfDropOverlay'
        );
        assert(revealSrc.includes('_canCollapseToMicro('), 'IslandRevealController must factor _canCollapseToMicro()');
        assert(
            envSrc.includes('DOCK_SCHEMA_ID') &&
            envSrc.includes('DOCK_EXTENSION_UUIDS') &&
            envSrc.includes("from '../logic/dockAutoHideLogic.js'"),
            'EnvironmentSyncService must import DOCK_SCHEMA_ID and DOCK_EXTENSION_UUIDS from dockAutoHideLogic.js'
        );
    });
});

if (System.programInvocationName?.endsWith('solidCoreCleanup.test.js')) {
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
