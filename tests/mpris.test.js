/**
 * tests/mpris.test.js
 *
 * Zero-dependency GJS unit tests for:
 * - MprisService multi-player tracking, selection, cycling, and Raise support
 * - Capability flags (CanGoNext, CanGoPrevious, CanPlay, CanPause, CanControl, CanRaise)
 *   and Position / mpris:length microsecond parsing
 * - ArtLoader safe async file:// and remote http(s):// artwork resolution,
 *   caching, size guard, cancellation, and temp file cleanup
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
import {ResourceTracker} from '../shared/lifecycle.js';
import {MprisService, derivePlayerIdentity} from '../extensions/island/services/mprisService.js';
import {ArtLoader, classifyArtUrl, sanitizeCssUrl} from '../extensions/island/services/artLoader.js';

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

function getAllInterfaceArg(call) {
    if (call.methodName !== 'GetAll' || !call.parameters)
        return null;
    const [iface] = call.parameters.deepUnpack();
    return iface;
}

/**
 * Creates a mock Gio.File-like object backed by Gio.MemoryInputStream for
 * deterministic async remote artwork tests without network access.
 */
function createMemoryRemoteFile(bytesOrError, onRead = null) {
    return {
        read_async(_priority, cancellable, callback) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                onRead?.();
                callback(this, {cancellable});
                return GLib.SOURCE_REMOVE;
            });
        },
        read_finish(res) {
            if (res.cancellable?.is_cancelled())
                throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Cancelled'});
            if (bytesOrError instanceof Error)
                throw bytesOrError;
            return Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(bytesOrError));
        },
    };
}

describe('services/mprisService.js - Multi-Player Selection, Capabilities & Lifecycle', () => {
    test('derivePlayerIdentity() formats standard and instanced MPRIS bus names', () => {
        assertEqual(derivePlayerIdentity('org.mpris.MediaPlayer2.spotify'), 'Spotify');
        assertEqual(derivePlayerIdentity('org.mpris.MediaPlayer2.firefox.instance_1_42'), 'Firefox');
        assertEqual(derivePlayerIdentity('org.mpris.MediaPlayer2.chromium.instance999'), 'Chromium');
        assertEqual(derivePlayerIdentity(''), 'Media Player');
        assertEqual(derivePlayerIdentity(null), 'Media Player');
    });

    test('tracks multiple players deterministically and supports selectPlayer() / cyclePlayer() / fallback', () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();
        const states = [];

        const playerData = {
            'org.mpris.MediaPlayer2.vlc': {
                root: {Identity: GLib.Variant.new_string('VLC media player'), CanRaise: GLib.Variant.new_boolean(true)},
                player: {
                    PlaybackStatus: GLib.Variant.new_string('Paused'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Symphony No. 5'),
                        'xesam:artist': GLib.Variant.new_strv(['Beethoven']),
                    }),
                },
            },
            'org.mpris.MediaPlayer2.spotify': {
                root: {Identity: GLib.Variant.new_string('Spotify'), CanRaise: GLib.Variant.new_boolean(true)},
                player: {
                    PlaybackStatus: GLib.Variant.new_string('Playing'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Midnight City'),
                        'xesam:artist': GLib.Variant.new_strv(['M83']),
                    }),
                },
            },
            'org.mpris.MediaPlayer2.firefox.instance_1_2': {
                root: {Identity: GLib.Variant.new_string('Firefox'), CanRaise: GLib.Variant.new_boolean(false)},
                player: {
                    PlaybackStatus: GLib.Variant.new_string('Paused'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Lo-Fi Radio'),
                        'xesam:artist': GLib.Variant.new_strv(['Stream']),
                    }),
                },
            },
        };

        bus.setCallResponder(call => {
            if (call.methodName === 'ListNames') {
                // Intentionally unsorted order
                return new GLib.Variant('(as)', [[
                    'org.mpris.MediaPlayer2.vlc',
                    'org.mpris.MediaPlayer2.spotify',
                    'org.mpris.MediaPlayer2.firefox.instance_1_2',
                ]]);
            }
            const iface = getAllInterfaceArg(call);
            const data = playerData[call.busName];
            if (iface === 'org.mpris.MediaPlayer2.Player' && data)
                return new GLib.Variant('(a{sv})', [data.player]);
            if (iface === 'org.mpris.MediaPlayer2' && data)
                return new GLib.Variant('(a{sv})', [data.root]);
            return null;
        });

        const service = new MprisService(tracker, s => states.push(s), {bus});
        const state = service.getState();

        // Active player defaults to the playing one (Spotify)
        assertEqual(state.hasPlayer, true);
        assertEqual(state.activeBusName, 'org.mpris.MediaPlayer2.spotify');
        assertEqual(state.identity, 'Spotify');
        assertEqual(state.playing, true);

        // Players array is deterministically sorted by busName
        assertDeepEqual(
            state.players.map(p => p.busName),
            [
                'org.mpris.MediaPlayer2.firefox.instance_1_2',
                'org.mpris.MediaPlayer2.spotify',
                'org.mpris.MediaPlayer2.vlc',
            ]
        );
        assertDeepEqual(state.players[0], {
            busName: 'org.mpris.MediaPlayer2.firefox.instance_1_2',
            identity: 'Firefox',
            playing: false,
            title: 'Lo-Fi Radio',
            artist: 'Stream',
        });

        // selectPlayer() pins explicit choice
        assertEqual(service.selectPlayer('org.mpris.MediaPlayer2.vlc'), true);
        assertEqual(service.getState().activeBusName, 'org.mpris.MediaPlayer2.vlc');
        assertEqual(service.getState().title, 'Symphony No. 5');

        // Unknown player returns false
        assertEqual(service.selectPlayer('org.mpris.MediaPlayer2.unknown'), false);

        // cyclePlayer() wraps deterministically: vlc -> firefox -> spotify -> vlc
        assertEqual(service.cyclePlayer(), 'org.mpris.MediaPlayer2.firefox.instance_1_2');
        assertEqual(service.getState().activeBusName, 'org.mpris.MediaPlayer2.firefox.instance_1_2');

        assertEqual(service.cyclePlayer(), 'org.mpris.MediaPlayer2.spotify');
        assertEqual(service.getState().activeBusName, 'org.mpris.MediaPlayer2.spotify');

        assertEqual(service.cyclePlayer(), 'org.mpris.MediaPlayer2.vlc');
        assertEqual(service.getState().activeBusName, 'org.mpris.MediaPlayer2.vlc');

        // Removing the currently selected player (vlc) falls back cleanly to playing player (spotify)
        const nameOwnerSub = bus.findSubscription(s => s.member === 'NameOwnerChanged');
        bus.emitSignal(nameOwnerSub.id, new GLib.Variant('(sss)', [
            'org.mpris.MediaPlayer2.vlc',
            ':1.10',
            '',
        ]));
        const afterRemove = service.getState();
        assertEqual(afterRemove.activeBusName, 'org.mpris.MediaPlayer2.spotify');
        assertEqual(afterRemove.players.length, 2);

        tracker.dispose();
        assertEqual(bus.subscriptions.size, 0);
    });

    test('parses capability flags, sensible defaults, Position/length microseconds, and guards commands', () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();
        const states = [];

        bus.setCallResponder(call => {
            if (call.methodName === 'ListNames')
                return new GLib.Variant('(as)', [['org.mpris.MediaPlayer2.radio']]);
            const iface = getAllInterfaceArg(call);
            if (iface === 'org.mpris.MediaPlayer2.Player') {
                return new GLib.Variant('(a{sv})', [{
                    PlaybackStatus: GLib.Variant.new_string('Playing'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Live Broadcast'),
                        'mpris:length': GLib.Variant.new_int64(240000000),
                    }),
                    Position: GLib.Variant.new_int64(45000000),
                    CanGoNext: GLib.Variant.new_boolean(false),
                    CanGoPrevious: GLib.Variant.new_boolean(false),
                    CanPause: GLib.Variant.new_boolean(true),
                    // CanPlay omitted -> should default to true
                }]);
            }
            if (iface === 'org.mpris.MediaPlayer2') {
                return new GLib.Variant('(a{sv})', [{
                    Identity: GLib.Variant.new_string('Internet Radio'),
                    CanRaise: GLib.Variant.new_boolean(true),
                }]);
            }
            return null;
        });

        const service = new MprisService(tracker, s => states.push(s), {bus});
        const initial = service.getState();

        assertEqual(initial.canGoNext, false);
        assertEqual(initial.canGoPrevious, false);
        assertEqual(initial.canPlay, true);
        assertEqual(initial.canPause, true);
        assertEqual(initial.canRaise, true);
        assertEqual(initial.length, 240000000);
        assertEqual(initial.position, 45000000);

        // Unsupported next()/previous() should not dispatch D-Bus calls
        assertEqual(service.next(), false);
        assertEqual(service.previous(), false);
        assertEqual(bus.calls.filter(c => c.methodName === 'Next' || c.methodName === 'Previous').length, 0);

        // Supported playPause() and raisePlayer() dispatch to the right interfaces
        assertEqual(service.playPause(), true);
        assertEqual(service.raisePlayer(), true);

        const raiseCall = bus.calls.find(c => c.methodName === 'Raise');
        assert(raiseCall !== undefined, 'Raise D-Bus call should be dispatched');
        assertEqual(raiseCall.interfaceName, 'org.mpris.MediaPlayer2');
        assertEqual(raiseCall.busName, 'org.mpris.MediaPlayer2.radio');

        // Position-only PropertiesChanged updates position without emitting a state wakeup
        const beforeCount = states.length;
        const propSub = bus.findSubscription(s => s.member === 'PropertiesChanged');
        bus.emitSignal(propSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {Position: GLib.Variant.new_int64(50000000)},
            [],
        ]));
        assertEqual(states.length, beforeCount);
        assertEqual(service.getState().position, 50000000);

        // Setting CanControl: false disables all playback capabilities
        bus.emitSignal(propSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {CanControl: GLib.Variant.new_boolean(false)},
            [],
        ]));
        const locked = service.getState();
        assertEqual(locked.canPlay, false);
        assertEqual(locked.canPause, false);
        assertEqual(locked.canGoNext, false);
        assertEqual(locked.canGoPrevious, false);
        assertEqual(service.playPause(), false);

        tracker.dispose();
    });

    test('raisePlayer() is a no-op when CanRaise is omitted or false', () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();

        bus.setCallResponder(call => {
            if (call.methodName === 'ListNames')
                return new GLib.Variant('(as)', [['org.mpris.MediaPlayer2.mpd']]);
            const iface = getAllInterfaceArg(call);
            if (iface === 'org.mpris.MediaPlayer2.Player') {
                return new GLib.Variant('(a{sv})', [{
                    PlaybackStatus: GLib.Variant.new_string('Playing'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Track A'),
                    }),
                }]);
            }
            if (iface === 'org.mpris.MediaPlayer2') {
                // CanRaise omitted -> defaults to false
                return new GLib.Variant('(a{sv})', [{
                    Identity: GLib.Variant.new_string('MPD'),
                }]);
            }
            return null;
        });

        const service = new MprisService(tracker, () => {}, {bus});
        assertEqual(service.getState().canRaise, false);
        assertEqual(service.raisePlayer(), false);
        assertEqual(bus.calls.filter(c => c.methodName === 'Raise').length, 0);

        tracker.dispose();
    });

    test('ignores no-op PlaybackStatus and Metadata updates without bumping updatedAt or emitting', async () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();
        const states = [];

        const playerData = {
            'org.mpris.MediaPlayer2.alpha': {
                root: {Identity: GLib.Variant.new_string('Alpha')},
                player: {
                    PlaybackStatus: GLib.Variant.new_string('Playing'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Song A'),
                        'xesam:artist': GLib.Variant.new_strv(['Artist A']),
                        'mpris:artUrl': GLib.Variant.new_string('https://cdn.example.com/a.png'),
                        'mpris:length': GLib.Variant.new_int64(180000000),
                    }),
                },
            },
            'org.mpris.MediaPlayer2.beta': {
                root: {Identity: GLib.Variant.new_string('Beta')},
                player: {
                    PlaybackStatus: GLib.Variant.new_string('Playing'),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Song B'),
                        'xesam:artist': GLib.Variant.new_strv(['Artist B']),
                        'mpris:artUrl': GLib.Variant.new_string('https://cdn.example.com/b.png'),
                        'mpris:length': GLib.Variant.new_int64(200000000),
                    }),
                },
            },
        };

        bus.setCallResponder(call => {
            if (call.methodName === 'ListNames') {
                return new GLib.Variant('(as)', [[
                    'org.mpris.MediaPlayer2.alpha',
                    'org.mpris.MediaPlayer2.beta',
                ]]);
            }
            const iface = getAllInterfaceArg(call);
            const data = playerData[call.busName];
            if (iface === 'org.mpris.MediaPlayer2.Player' && data)
                return new GLib.Variant('(a{sv})', [data.player]);
            if (iface === 'org.mpris.MediaPlayer2' && data)
                return new GLib.Variant('(a{sv})', [data.root]);
            return null;
        });

        const service = new MprisService(tracker, s => states.push(s), {bus});

        // Give beta a newer real update so beta becomes the active playing player
        await sleep(5);
        const betaSub = bus.findSubscription(
            s => s.member === 'PropertiesChanged' && s.sender === 'org.mpris.MediaPlayer2.beta'
        );
        bus.emitSignal(betaSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {
                Metadata: new GLib.Variant('a{sv}', {
                    'xesam:title': GLib.Variant.new_string('Song B2'),
                    'xesam:artist': GLib.Variant.new_strv(['Artist B']),
                    'mpris:artUrl': GLib.Variant.new_string('https://cdn.example.com/b.png'),
                    'mpris:length': GLib.Variant.new_int64(200000000),
                }),
            },
            [],
        ]));
        assertEqual(service.getState().activeBusName, 'org.mpris.MediaPlayer2.beta');

        // Emit identical PlaybackStatus + Metadata on alpha; should NOT emit or bump updatedAt
        await sleep(5);
        const emitCountBefore = states.length;
        const alphaSub = bus.findSubscription(
            s => s.member === 'PropertiesChanged' && s.sender === 'org.mpris.MediaPlayer2.alpha'
        );
        bus.emitSignal(alphaSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {
                PlaybackStatus: GLib.Variant.new_string('Playing'),
                Metadata: new GLib.Variant('a{sv}', {
                    'xesam:title': GLib.Variant.new_string('Song A'),
                    'xesam:artist': GLib.Variant.new_strv(['Artist A']),
                    'mpris:artUrl': GLib.Variant.new_string('https://cdn.example.com/a.png'),
                    'mpris:length': GLib.Variant.new_int64(180000000),
                }),
            },
            [],
        ]));

        assertEqual(states.length, emitCountBefore);
        assertEqual(service.getState().activeBusName, 'org.mpris.MediaPlayer2.beta');

        // A genuine Metadata change on alpha DOES emit and bump updatedAt
        bus.emitSignal(alphaSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {
                Metadata: new GLib.Variant('a{sv}', {
                    'xesam:title': GLib.Variant.new_string('Song A2'),
                    'xesam:artist': GLib.Variant.new_strv(['Artist A']),
                    'mpris:artUrl': GLib.Variant.new_string('https://cdn.example.com/a.png'),
                    'mpris:length': GLib.Variant.new_int64(180000000),
                }),
            },
            [],
        ]));

        assertEqual(states.length, emitCountBefore + 1);
        assertEqual(service.getState().activeBusName, 'org.mpris.MediaPlayer2.alpha');
        assertEqual(service.getState().title, 'Song A2');

        tracker.dispose();
    });
});

describe('services/artLoader.js - Safe Async Artwork Resolution & Caching', () => {
    test('classifyArtUrl() and sanitizeCssUrl() validate schemes and escape unsafe characters', () => {
        assertEqual(classifyArtUrl('file:///tmp/cover.png'), 'file');
        assertEqual(classifyArtUrl('https://cdn.example.com/art.jpg'), 'remote');
        assertEqual(classifyArtUrl('http://example.com/art.png'), 'unsupported');
        assertEqual(classifyArtUrl('data:image/png;base64,AAAA'), 'unsupported');
        assertEqual(classifyArtUrl('javascript:alert(1)'), 'unsupported');
        assertEqual(classifyArtUrl('file:///tmp/bad\nline.png'), 'unsupported');
        assertEqual(classifyArtUrl(''), 'unsupported');
        assertEqual(classifyArtUrl(null), 'unsupported');

        assertEqual(
            sanitizeCssUrl("file:///tmp/o'reilly(1).png"),
            'file:///tmp/o%27reilly%281%29.png'
        );
    });

    test('resolve() returns file:// URIs directly and blocks remote URLs by default (offline-first)', async () => {
        const tracker = new ResourceTracker();
        let factoryCalls = 0;
        const loader = new ArtLoader(tracker, {
            fileFactory: () => {
                factoryCalls += 1;
                return createMemoryRemoteFile(new Uint8Array([1, 2, 3, 4]));
            },
        });

        assertEqual(loader.allowRemote, false);
        assertEqual(await loader.resolve('file:///tmp/cover.jpg'), 'file:///tmp/cover.jpg');
        assertEqual(await loader.resolve('https://cdn.example.com/album.png'), null);
        assertEqual(await loader.resolve('http://example.com/album.png'), null);
        assertEqual(await loader.resolve('ftp://example.com/cover.jpg'), null);
        assertEqual(await loader.resolve(''), null);
        assertEqual(factoryCalls, 0);

        tracker.dispose();
    });

    test('resolve() downloads remote https:// artwork asynchronously when opted in, caches it, and cleans up on dispose', async () => {
        const tracker = new ResourceTracker();
        const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        let readCalls = 0;

        const loader = new ArtLoader(tracker, {
            allowRemote: true,
            fileFactory: () => createMemoryRemoteFile(payload, () => {
                readCalls += 1;
            }),
        });

        const uri1 = await loader.resolve('https://cdn.example.com/album.png');
        assert(uri1 !== null && uri1.startsWith('file://'), 'Expected local file:// URI for downloaded art');
        assertEqual(readCalls, 1);

        const localFile = Gio.File.new_for_uri(uri1);
        const path = localFile.get_path();
        assert(GLib.file_test(path, GLib.FileTest.EXISTS), 'Downloaded temp art file should exist');

        // Second resolve hits cache without re-reading
        const uri2 = await loader.resolve('https://cdn.example.com/album.png');
        assertEqual(uri2, uri1);
        assertEqual(readCalls, 1);

        // Disposing tracker deletes temp file asynchronously
        tracker.dispose();
        await sleep(30);
        assertEqual(GLib.file_test(path, GLib.FileTest.EXISTS), false);
    });

    test('resolve() enforces maxBytes size guard and handles errors and cancellation cleanly', async () => {
        const tracker = new ResourceTracker();
        const oversized = new Uint8Array(2048);

        const loader = new ArtLoader(tracker, {
            allowRemote: true,
            maxBytes: 1024,
            fileFactory: uri => {
                if (uri.includes('oversized'))
                    return createMemoryRemoteFile(oversized);
                if (uri.includes('broken'))
                    return createMemoryRemoteFile(new Error('Network unreachable'));
                return createMemoryRemoteFile(new Uint8Array([1, 2, 3, 4]));
            },
        });

        assertEqual(await loader.resolve('https://cdn.example.com/oversized.png'), null);
        assertEqual(await loader.resolve('https://cdn.example.com/broken.png'), null);

        const cancelled = new Gio.Cancellable();
        cancelled.cancel();
        assertEqual(await loader.resolve('https://cdn.example.com/ok.png', cancelled), null);

        tracker.dispose();
    });

    test('evicts oldest cached temp file when maxEntries is exceeded', async () => {
        const tracker = new ResourceTracker();
        const payload = new Uint8Array([1, 2, 3, 4]);

        const loader = new ArtLoader(tracker, {
            allowRemote: true,
            maxEntries: 2,
            fileFactory: () => createMemoryRemoteFile(payload),
        });

        const uriA = await loader.resolve('https://cdn.example.com/a.png');
        const uriB = await loader.resolve('https://cdn.example.com/b.png');
        const uriC = await loader.resolve('https://cdn.example.com/c.png');

        await sleep(30);

        const pathA = Gio.File.new_for_uri(uriA).get_path();
        const pathB = Gio.File.new_for_uri(uriB).get_path();
        const pathC = Gio.File.new_for_uri(uriC).get_path();

        assertEqual(GLib.file_test(pathA, GLib.FileTest.EXISTS), false);
        assertEqual(GLib.file_test(pathB, GLib.FileTest.EXISTS), true);
        assertEqual(GLib.file_test(pathC, GLib.FileTest.EXISTS), true);

        tracker.dispose();
        await sleep(30);
        assertEqual(GLib.file_test(pathB, GLib.FileTest.EXISTS), false);
        assertEqual(GLib.file_test(pathC, GLib.FileTest.EXISTS), false);
    });

    test('cancelling first caller on a shared in-flight download does not abort other waiters', async () => {
        const tracker = new ResourceTracker();
        const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
        let readCalls = 0;
        let finishRead = null;
        let capturedInternalCancellable = null;

        const loader = new ArtLoader(tracker, {
            allowRemote: true,
            fileFactory: () => ({
                read_async(_priority, cancellable, callback) {
                    readCalls += 1;
                    capturedInternalCancellable = cancellable;
                    finishRead = () => callback(this, {cancellable});
                },
                read_finish(res) {
                    if (res.cancellable?.is_cancelled())
                        throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Cancelled'});
                    return Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(payload));
                },
            }),
        });

        const c1 = new Gio.Cancellable();
        const c2 = new Gio.Cancellable();

        const p1 = loader.resolve('https://cdn.example.com/shared.png', c1);
        const p2 = loader.resolve('https://cdn.example.com/shared.png', c2);

        assertEqual(readCalls, 1);

        // Cancel first caller while download is still in-flight
        c1.cancel();
        assertEqual(await p1, null);
        assertEqual(capturedInternalCancellable.is_cancelled(), false);

        // Complete the underlying download; second caller still gets the resolved file URI
        finishRead();
        const uri2 = await p2;
        assert(uri2 !== null && uri2.startsWith('file://'), 'Second waiter should receive downloaded art URI');

        const path2 = Gio.File.new_for_uri(uri2).get_path();
        assert(GLib.file_test(path2, GLib.FileTest.EXISTS), 'Downloaded temp file should exist');

        tracker.dispose();
        await sleep(30);
        assertEqual(GLib.file_test(path2, GLib.FileTest.EXISTS), false);
    });

    test('cancelling all waiters on a shared in-flight download cancels the underlying fetch', async () => {
        const tracker = new ResourceTracker();
        let capturedInternalCancellable = null;

        const loader = new ArtLoader(tracker, {
            allowRemote: true,
            fileFactory: () => ({
                read_async(_priority, cancellable, _callback) {
                    capturedInternalCancellable = cancellable;
                },
                read_finish() {
                    throw new Error('Should not finish');
                },
            }),
        });

        const c1 = new Gio.Cancellable();
        const c2 = new Gio.Cancellable();

        const p1 = loader.resolve('https://cdn.example.com/all-cancel.png', c1);
        const p2 = loader.resolve('https://cdn.example.com/all-cancel.png', c2);

        c1.cancel();
        assertEqual(await p1, null);
        assertEqual(capturedInternalCancellable.is_cancelled(), false);

        c2.cancel();
        assertEqual(await p2, null);
        assertEqual(capturedInternalCancellable.is_cancelled(), true);

        tracker.dispose();
    });

    test('stalled remote artwork fetch times out cleanly after timeoutMs', async () => {
        const tracker = new ResourceTracker();
        let capturedInternalCancellable = null;

        const loader = new ArtLoader(tracker, {
            allowRemote: true,
            timeoutMs: 40,
            fileFactory: () => ({
                read_async(_priority, cancellable, _callback) {
                    capturedInternalCancellable = cancellable;
                    // Intentionally never invoke callback to simulate hung network request
                },
                read_finish() {
                    throw new Error('Should not finish');
                },
            }),
        });

        const result = await loader.resolve('https://cdn.example.com/stalled.png');
        assertEqual(result, null);
        assertEqual(capturedInternalCancellable.is_cancelled(), true);

        tracker.dispose();
    });
});
