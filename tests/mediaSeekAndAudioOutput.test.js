/**
 * tests/mediaSeekAndAudioOutput.test.js
 *
 * Zero-dependency GJS unit and contract tests for:
 * 1. Interactive Media Seek Bar & Scrubbing (mediaSeekLogic, MprisService, MediaCardView)
 * 2. Collapsible Inline Audio Output Switcher (audioOutputLogic, VolumeOutputTracker,
 *    VolumeService, QuickControlsSectionView)
 * 3. InteractionController drag-safety guard, extension.js wiring, and stylesheet rules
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
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    canSeekMedia,
    estimatePlaybackPosition,
    formatDuration,
    positionToRatio,
    ratioToPosition,
} from '../extensions/island/logic/mediaSeekLogic.js';
import {
    DEFAULT_OUTPUT_ICON,
    DEFAULT_OUTPUT_NAME,
    buildOutputDeviceList,
    normalizeOutputDeviceName,
    resolveActiveOutputSummary,
    resolveOutputDeviceIcon,
} from '../extensions/island/logic/audioOutputLogic.js';
import {MprisService} from '../extensions/island/services/mprisService.js';
import {VolumeOutputTracker} from '../extensions/island/services/volumeLogic.js';
import {IslandInteractionController} from '../extensions/island/ui/islandInteractionController.js';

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

class MockMixerControl {
    constructor({sinks = [], defaultSink = null, devicesById = new Map(), streamToDevice = new Map()} = {}) {
        this._nextId = 1;
        this._handlers = new Map();
        this._sinks = sinks;
        this._defaultSink = defaultSink;
        this._devicesById = new Map(devicesById);
        this._streamToDevice = new Map(streamToDevice);
        this.changedOutputs = [];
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
        for (const entry of Array.from(this._handlers.values())) {
            if (entry.signal === signal)
                entry.callback(this, ...args);
        }
    }

    get handlerCount() {
        return this._handlers.size;
    }

    get_sinks() {
        return this._sinks;
    }

    get_default_sink() {
        return this._defaultSink;
    }

    lookup_device_from_stream(stream) {
        return this._streamToDevice.get(stream) ?? null;
    }

    lookup_output_id(id) {
        return this._devicesById.get(id) ?? null;
    }

    change_output(device) {
        this.changedOutputs.push(device);
    }

    addDevice(device) {
        this._devicesById.set(device.get_id(), device);
    }

    removeDevice(id) {
        this._devicesById.delete(id);
    }
}

function createMockDevice({id, description, origin = '', iconName = ''}) {
    return {
        get_id: () => id,
        get_description: () => description,
        get_origin: () => origin,
        get_icon_name: () => iconName,
    };
}

function getAllInterfaceArg(call) {
    if (call.methodName !== 'GetAll' || !call.parameters)
        return null;
    const [iface] = call.parameters.deepUnpack();
    return iface;
}

describe('1. logic/mediaSeekLogic.js - Estimation, Formatting & Ratio Conversion', () => {
    test('canSeekMedia() requires canSeek=true and finite positive length', () => {
        assertEqual(canSeekMedia({canSeek: true, length: 180_000_000}), true);
        assertEqual(canSeekMedia({canSeek: false, length: 180_000_000}), false);
        assertEqual(canSeekMedia({canSeek: true, length: 0}), false);
        assertEqual(canSeekMedia({canSeek: true, length: -10}), false);
        assertEqual(canSeekMedia({canSeek: true, length: null}), false);
        assertEqual(canSeekMedia({canSeek: true, length: Number.NaN}), false);
        assertEqual(canSeekMedia(), false);
    });

    test('estimatePlaybackPosition() interpolates using monotonic delta and rate with safe clamping', () => {
        // Playing at 1.0x
        assertEqual(
            estimatePlaybackPosition({
                positionUs: 10_000_000,
                lengthUs: 120_000_000,
                rate: 1.0,
                playing: true,
                anchorTimeUs: 1_000_000,
                nowUs: 6_000_000,
            }),
            15_000_000
        );

        // Playing at 1.5x
        assertEqual(
            estimatePlaybackPosition({
                positionUs: 10_000_000,
                lengthUs: 120_000_000,
                rate: 1.5,
                playing: true,
                anchorTimeUs: 1_000_000,
                nowUs: 5_000_000,
            }),
            16_000_000
        );

        // Clamped to lengthUs
        assertEqual(
            estimatePlaybackPosition({
                positionUs: 115_000_000,
                lengthUs: 120_000_000,
                rate: 2.0,
                playing: true,
                anchorTimeUs: 1_000_000,
                nowUs: 11_000_000,
            }),
            120_000_000
        );

        // Paused does not advance
        assertEqual(
            estimatePlaybackPosition({
                positionUs: 30_000_000,
                lengthUs: 120_000_000,
                rate: 1.0,
                playing: false,
                anchorTimeUs: 1_000_000,
                nowUs: 50_000_000,
            }),
            30_000_000
        );

        // Zero rate does not advance
        assertEqual(
            estimatePlaybackPosition({
                positionUs: 30_000_000,
                lengthUs: 120_000_000,
                rate: 0,
                playing: true,
                anchorTimeUs: 1_000_000,
                nowUs: 50_000_000,
            }),
            30_000_000
        );

        // Backwards clock delta or negative position safely clamped to >= 0
        assertEqual(
            estimatePlaybackPosition({
                positionUs: -5_000_000,
                lengthUs: 60_000_000,
                rate: 1.0,
                playing: true,
                anchorTimeUs: 10_000_000,
                nowUs: 5_000_000,
            }),
            0
        );
    });

    test('formatDuration() formats mm:ss and h:mm:ss and handles invalid inputs', () => {
        assertEqual(formatDuration(0), '00:00');
        assertEqual(formatDuration(-5_000_000), '00:00');
        assertEqual(formatDuration(null), '00:00');
        assertEqual(formatDuration(Number.NaN), '00:00');
        assertEqual(formatDuration(9_500_000), '00:09');
        assertEqual(formatDuration(185_000_000), '03:05');
        assertEqual(formatDuration(3_599_000_000), '59:59');
        assertEqual(formatDuration(3_600_000_000), '1:00:00');
        assertEqual(formatDuration(3_909_000_000), '1:05:09');
        assertEqual(formatDuration(45_296_000_000), '12:34:56');
    });

    test('positionToRatio() and ratioToPosition() handle normal and boundary values safely', () => {
        assertEqual(positionToRatio(0, 200_000_000), 0);
        assertEqual(positionToRatio(100_000_000, 200_000_000), 0.5);
        assertEqual(positionToRatio(300_000_000, 200_000_000), 1);
        assertEqual(positionToRatio(-10, 200_000_000), 0);
        assertEqual(positionToRatio(50_000_000, 0), 0);
        assertEqual(positionToRatio(50_000_000, null), 0);

        assertEqual(ratioToPosition(0, 200_000_000), 0);
        assertEqual(ratioToPosition(0.25, 200_000_000), 50_000_000);
        assertEqual(ratioToPosition(1.5, 200_000_000), 200_000_000);
        assertEqual(ratioToPosition(-0.2, 200_000_000), 0);
        assertEqual(ratioToPosition(0.5, 0), 0);
        assertEqual(ratioToPosition(Number.NaN, 200_000_000), 0);
    });
});

describe('2. logic/audioOutputLogic.js - Normalization, Icons & Sorting', () => {
    test('normalizeOutputDeviceName() simplifies noisy suffixes and disambiguates generic labels', () => {
        assertEqual(normalizeOutputDeviceName('', ''), DEFAULT_OUTPUT_NAME);
        assertEqual(normalizeOutputDeviceName(null, null), DEFAULT_OUTPUT_NAME);
        assertEqual(
            normalizeOutputDeviceName('Built-in Audio Analog Stereo'),
            'Built-in Audio'
        );
        assertEqual(
            normalizeOutputDeviceName('Studio Wireless - High Fidelity Playback (A2DP Sink)'),
            'Studio Wireless'
        );
        assertEqual(
            normalizeOutputDeviceName('Headphones', 'Built-in Audio Analog Stereo'),
            'Headphones — Built-in Audio'
        );
        assertEqual(
            normalizeOutputDeviceName('USB Audio DAC Digital Stereo (IEC958)', 'USB Audio DAC'),
            'USB Audio DAC'
        );
    });

    test('resolveOutputDeviceIcon() maps headphones, headset, Bluetooth, HDMI, USB, and speakers', () => {
        assertEqual(
            resolveOutputDeviceIcon({description: 'Wireless Headset', iconName: ''}),
            'audio-headset-symbolic'
        );
        assertEqual(
            resolveOutputDeviceIcon({description: 'Studio Headphones', iconName: ''}),
            'audio-headphones-symbolic'
        );
        assertEqual(
            resolveOutputDeviceIcon({description: 'Portable Bluetooth Speaker', iconName: ''}),
            'bluetooth-active-symbolic'
        );
        assertEqual(
            resolveOutputDeviceIcon({description: 'HDMI / DisplayPort 2', iconName: ''}),
            'video-display-symbolic'
        );
        assertEqual(
            resolveOutputDeviceIcon({description: 'External USB DAC', iconName: ''}),
            'audio-card-symbolic'
        );
        assertEqual(
            resolveOutputDeviceIcon({description: 'Built-in Speakers', iconName: ''}),
            DEFAULT_OUTPUT_ICON
        );
        assertEqual(
            resolveOutputDeviceIcon({description: 'Custom', iconName: 'audio-headphones-symbolic'}),
            'audio-headphones-symbolic'
        );
    });

    test('buildOutputDeviceList() and resolveActiveOutputSummary() sort stably and handle empty/single states', () => {
        assertDeepEqual(buildOutputDeviceList([]), []);
        assertDeepEqual(resolveActiveOutputSummary([]), {
            activeOutputId: null,
            activeOutputName: '',
            activeOutputIcon: DEFAULT_OUTPUT_ICON,
            hasMultipleOutputs: false,
        });

        const single = buildOutputDeviceList([
            {id: 4, description: 'Built-in Speakers', origin: ''},
        ], 4);
        assertEqual(single.length, 1);
        assertEqual(single[0].active, true);
        assertEqual(resolveActiveOutputSummary(single, 4).hasMultipleOutputs, false);

        const multi = buildOutputDeviceList([
            {id: 3, description: 'Speakers', origin: 'Built-in Audio Analog Stereo'},
            {id: 1, description: 'HDMI / DisplayPort', origin: 'External Monitor'},
            {id: 2, description: 'Studio Headphones', origin: ''},
            {id: 2, description: 'Studio Headphones', origin: ''}, // duplicate ID
            {id: null, description: 'Invalid'},
        ], 2);

        assertDeepEqual(
            multi.map(d => ({id: d.id, name: d.name, iconName: d.iconName, active: d.active})),
            [
                {
                    id: 1,
                    name: 'HDMI / DisplayPort — External Monitor',
                    iconName: 'video-display-symbolic',
                    active: false,
                },
                {
                    id: 3,
                    name: 'Speakers — Built-in Audio',
                    iconName: 'audio-speakers-symbolic',
                    active: false,
                },
                {
                    id: 2,
                    name: 'Studio Headphones',
                    iconName: 'audio-headphones-symbolic',
                    active: true,
                },
            ]
        );

        assertDeepEqual(resolveActiveOutputSummary(multi, 2), {
            activeOutputId: 2,
            activeOutputName: 'Studio Headphones',
            activeOutputIcon: 'audio-headphones-symbolic',
            hasMultipleOutputs: true,
        });
    });
});

describe('3. services/mprisService.js - Seek, Seeked Signal, CanSeek, Rate & Fallback', () => {
    test('parses CanSeek, Rate, mpris:trackid, handles Seeked signal, and cleans up subscriptions', () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();
        const states = [];

        bus.setCallResponder(call => {
            if (call.methodName === 'ListNames')
                return new GLib.Variant('(as)', [['org.mpris.MediaPlayer2.playerA']]);
            const iface = getAllInterfaceArg(call);
            if (iface === 'org.mpris.MediaPlayer2.Player') {
                return new GLib.Variant('(a{sv})', [{
                    PlaybackStatus: GLib.Variant.new_string('Playing'),
                    CanSeek: GLib.Variant.new_boolean(true),
                    Rate: GLib.Variant.new_double(1.25),
                    Position: GLib.Variant.new_int64(20_000_000),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Track One'),
                        'mpris:length': GLib.Variant.new_int64(200_000_000),
                        'mpris:trackid': GLib.Variant.new_object_path('/org/mpris/MediaPlayer2/Track/1'),
                    }),
                }]);
            }
            if (iface === 'org.mpris.MediaPlayer2') {
                return new GLib.Variant('(a{sv})', [{
                    Identity: GLib.Variant.new_string('Player A'),
                }]);
            }
            if (call.methodName === 'Get') {
                return new GLib.Variant('(v)', [GLib.Variant.new_int64(35_000_000)]);
            }
            return null;
        });

        const service = new MprisService(tracker, s => states.push(s), {bus});
        const initial = service.getState();

        assertEqual(initial.canSeek, true);
        assertEqual(initial.rate, 1.25);
        assertEqual(initial.trackId, '/org/mpris/MediaPlayer2/Track/1');
        assertEqual(initial.position, 20_000_000);
        assertEqual(initial.length, 200_000_000);
        assert(typeof initial.positionUpdatedAt === 'number' && initial.positionUpdatedAt > 0,
            'positionUpdatedAt should be populated');

        // Seeked signal updates position and emits state
        const seekedSub = bus.findSubscription(s => s.member === 'Seeked');
        assert(seekedSub !== null, 'Should subscribe to Seeked signal');
        const beforeSeekedCount = states.length;
        bus.emitSignal(seekedSub.id, new GLib.Variant('(x)', [90_000_000]));
        assertEqual(states.length, beforeSeekedCount + 1);
        assertEqual(service.getState().position, 90_000_000);

        // setExpanded(true) triggers one-shot async refreshPosition() via Properties.Get
        const getCallsBefore = bus.calls.filter(c => c.methodName === 'Get').length;
        service.setExpanded(true);
        const getCallsAfter = bus.calls.filter(c => c.methodName === 'Get');
        assertEqual(getCallsAfter.length, getCallsBefore + 1);
        assertDeepEqual(getCallsAfter[getCallsAfter.length - 1].parameters.deepUnpack(), [
            'org.mpris.MediaPlayer2.Player',
            'Position',
        ]);
        assertEqual(service.getState().position, 35_000_000);

        // Invalidation of CanSeek or Rate triggers GetAll refresh
        const getAllBefore = bus.calls.filter(c => c.methodName === 'GetAll').length;
        const propSub = bus.findSubscription(s => s.member === 'PropertiesChanged');
        bus.emitSignal(propSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {},
            ['CanSeek', 'Rate'],
        ]));
        assertEqual(bus.calls.filter(c => c.methodName === 'GetAll').length, getAllBefore + 1);

        tracker.dispose();
        assertEqual(bus.subscriptions.size, 0, 'All D-Bus subscriptions including Seeked must be cleaned up');
    });

    test('seekTo() dispatches SetPosition with trackId, falls back to Seek on error or missing trackId, and respects CanSeek', () => {
        const tracker = new ResourceTracker();
        const bus = new MockDBusConnection();
        let failSetPosition = false;

        bus.setCallResponder(call => {
            if (call.methodName === 'ListNames')
                return new GLib.Variant('(as)', [['org.mpris.MediaPlayer2.playerB']]);
            const iface = getAllInterfaceArg(call);
            if (iface === 'org.mpris.MediaPlayer2.Player') {
                return new GLib.Variant('(a{sv})', [{
                    PlaybackStatus: GLib.Variant.new_string('Paused'),
                    CanSeek: GLib.Variant.new_boolean(true),
                    Position: GLib.Variant.new_int64(40_000_000),
                    Metadata: new GLib.Variant('a{sv}', {
                        'xesam:title': GLib.Variant.new_string('Track Two'),
                        'mpris:length': GLib.Variant.new_int64(180_000_000),
                        'mpris:trackid': GLib.Variant.new_object_path('/org/mpris/MediaPlayer2/Track/2'),
                    }),
                }]);
            }
            if (iface === 'org.mpris.MediaPlayer2')
                return new GLib.Variant('(a{sv})', [{Identity: GLib.Variant.new_string('Player B')}]);
            if (call.methodName === 'SetPosition') {
                if (failSetPosition)
                    return new Error('SetPosition not supported');
                return new GLib.Variant('()', []);
            }
            if (call.methodName === 'Seek')
                return new GLib.Variant('()', []);
            return null;
        });

        const service = new MprisService(tracker, () => {}, {bus});

        // 1. Valid trackId -> calls SetPosition(trackId, targetUs)
        assertEqual(service.seekTo(100_000_000), true);
        const setPosCalls = bus.calls.filter(c => c.methodName === 'SetPosition');
        assertEqual(setPosCalls.length, 1);
        assertDeepEqual(setPosCalls[0].parameters.deepUnpack(), [
            '/org/mpris/MediaPlayer2/Track/2',
            100_000_000,
        ]);
        assertEqual(bus.calls.filter(c => c.methodName === 'Seek').length, 0);

        // 2. SetPosition error -> falls back to relative Seek(offsetUs) from pre-seek position (100s -> 130s = +30s)
        failSetPosition = true;
        assertEqual(service.seekTo(130_000_000), true);
        const seekCallsAfterFail = bus.calls.filter(c => c.methodName === 'Seek');
        assertEqual(seekCallsAfterFail.length, 1);
        assertDeepEqual(seekCallsAfterFail[0].parameters.deepUnpack(), [30_000_000]);

        // 3. Missing trackId -> directly calls relative Seek(offsetUs) (130s -> 50s = -80s)
        const propSub = bus.findSubscription(s => s.member === 'PropertiesChanged');
        bus.emitSignal(propSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {
                Metadata: new GLib.Variant('a{sv}', {
                    'xesam:title': GLib.Variant.new_string('Track Without ID'),
                    'mpris:length': GLib.Variant.new_int64(180_000_000),
                }),
                Position: GLib.Variant.new_int64(130_000_000),
            },
            [],
        ]));
        assertEqual(service.seekTo(50_000_000), true);
        const seekCallsAfterNoTrack = bus.calls.filter(c => c.methodName === 'Seek');
        assertEqual(seekCallsAfterNoTrack.length, 2);
        assertDeepEqual(seekCallsAfterNoTrack[1].parameters.deepUnpack(), [-80_000_000]);

        // 4. CanSeek: false -> seekTo() returns false without dispatching D-Bus calls
        bus.emitSignal(propSub.id, new GLib.Variant('(sa{sv}as)', [
            'org.mpris.MediaPlayer2.Player',
            {CanSeek: GLib.Variant.new_boolean(false)},
            [],
        ]));
        const callCountBeforeLocked = bus.calls.length;
        assertEqual(service.seekTo(60_000_000), false);
        assertEqual(bus.calls.length, callCountBeforeLocked);

        tracker.dispose();
    });
});

describe('4. services/volumeLogic.js - VolumeOutputTracker Events & Switching', () => {
    test('tracks output-added, output-removed, active-output-update, initial seeding, setOutputDevice, and cleanup', () => {
        const tracker = new ResourceTracker();
        const controlScope = tracker.createScope();

        const devSpeakers = createMockDevice({
            id: 1,
            description: 'Speakers',
            origin: 'Built-in Audio Analog Stereo',
            iconName: 'audio-speakers-symbolic',
        });
        const devHeadphones = createMockDevice({
            id: 2,
            description: 'Studio Headphones',
            origin: '',
            iconName: 'audio-headphones-symbolic',
        });
        const devHdmi = createMockDevice({
            id: 3,
            description: 'HDMI / DisplayPort',
            origin: 'External Display',
            iconName: 'video-display-symbolic',
        });

        const sink1 = {name: 'sink1'};
        const control = new MockMixerControl({
            sinks: [sink1],
            defaultSink: sink1,
            devicesById: new Map([[1, devSpeakers]]),
            streamToDevice: new Map([[sink1, devSpeakers]]),
        });

        let changeCount = 0;
        const outputTracker = new VolumeOutputTracker(control, controlScope, () => {
            changeCount += 1;
        });

        assertEqual(control.handlerCount, 3, 'Should subscribe to output-added, output-removed, active-output-update');

        // Seeded initial state
        const initial = outputTracker.getSnapshot();
        assertEqual(initial.outputs.length, 1);
        assertEqual(initial.activeOutputId, 1);
        assertEqual(initial.activeOutputName, 'Speakers — Built-in Audio');
        assertEqual(initial.activeOutputIcon, 'audio-speakers-symbolic');

        // output-added adds new device and triggers onChange
        control.addDevice(devHeadphones);
        control.emit('output-added', 2);
        assertEqual(changeCount, 1);
        assertEqual(outputTracker.getSnapshot().outputs.length, 2);

        // active-output-update switches active output
        control.emit('active-output-update', 2);
        assertEqual(changeCount, 2);
        const afterSwitch = outputTracker.getSnapshot();
        assertEqual(afterSwitch.activeOutputId, 2);
        assertEqual(afterSwitch.activeOutputName, 'Studio Headphones');
        assertEqual(afterSwitch.activeOutputIcon, 'audio-headphones-symbolic');

        // setOutputDevice() looks up device and calls change_output()
        control.addDevice(devHdmi);
        control.emit('output-added', 3);
        assertEqual(outputTracker.setOutputDevice(3), true);
        assertEqual(control.changedOutputs.length, 1);
        assertEqual(control.changedOutputs[0], devHdmi);
        assertEqual(outputTracker.setOutputDevice(999), false);

        // output-removed removes device
        control.removeDevice(2);
        control.emit('output-removed', 2);
        assertEqual(outputTracker.getSnapshot().outputs.length, 2);

        // Disposing controlScope disconnects all mixer signals and disables switching
        controlScope.dispose();
        assertEqual(control.handlerCount, 0);
        assertEqual(outputTracker.setOutputDevice(1), false);

        tracker.dispose();
    });

    test('caches getSnapshot() references across unchanged calls and invalidates on topology, active, and default sink mutations', () => {
        const tracker = new ResourceTracker();
        const controlScope = tracker.createScope();

        let speakerDesc = 'Speakers';
        const devSpeakers = {
            get_id: () => 1,
            get_description: () => speakerDesc,
            get_origin: () => 'Built-in Audio Analog Stereo',
            get_icon_name: () => 'audio-speakers-symbolic',
        };
        const devHeadphones = createMockDevice({
            id: 2,
            description: 'Studio Headphones',
            origin: '',
            iconName: 'audio-headphones-symbolic',
        });

        const sink1 = {name: 'sink1'};
        const sink2 = {name: 'sink2'};
        const control = new MockMixerControl({
            sinks: [sink1],
            defaultSink: sink1,
            devicesById: new Map([[1, devSpeakers]]),
            streamToDevice: new Map([
                [sink1, devSpeakers],
                [sink2, devHeadphones],
            ]),
        });

        const outputTracker = new VolumeOutputTracker(control, controlScope, () => {});

        // Consecutive getSnapshot() calls return exact same frozen snapshot and array references
        const snap1 = outputTracker.getSnapshot();
        const snap2 = outputTracker.getSnapshot();
        assert(snap1 === snap2, 'Unchanged getSnapshot() must return cached snapshot reference');
        assert(snap1.outputs === snap2.outputs, 'Unchanged getSnapshot() must return cached outputs array reference');
        assert(Object.isFrozen(snap1), 'Cached output snapshot should be frozen');
        assert(Object.isFrozen(snap1.outputs), 'Cached outputs array should be frozen');
        assert(Object.isFrozen(snap1.outputs[0]), 'Cached output device entries should be frozen');

        // syncFromDefaultSink() with unchanged descriptor and active ID must preserve cache
        outputTracker.syncFromDefaultSink();
        const snapAfterNoopSync = outputTracker.getSnapshot();
        assert(snapAfterNoopSync === snap1, 'No-op syncFromDefaultSink() must not invalidate cached snapshot');
        assert(snapAfterNoopSync.outputs === snap1.outputs, 'No-op syncFromDefaultSink() must preserve outputs reference');

        // output-added invalidates cache
        control.addDevice(devHeadphones);
        control.emit('output-added', 2);
        const snapAfterAdd = outputTracker.getSnapshot();
        assert(snapAfterAdd !== snap1, 'output-added must invalidate cached snapshot');
        assert(snapAfterAdd.outputs !== snap1.outputs, 'output-added must produce a new outputs array reference');
        assert(outputTracker.getSnapshot() === snapAfterAdd, 'Subsequent getSnapshot() after add must be cached');

        // active-output-update invalidates cache
        control.emit('active-output-update', 2);
        const snapAfterActive = outputTracker.getSnapshot();
        assert(snapAfterActive !== snapAfterAdd, 'active-output-update must invalidate cached snapshot');
        assert(snapAfterActive.outputs !== snapAfterAdd.outputs, 'active-output-update must produce a new outputs array reference');
        assertEqual(snapAfterActive.activeOutputId, 2);

        // syncFromDefaultSink() with changed active device invalidates cache
        control._defaultSink = sink1;
        outputTracker.syncFromDefaultSink();
        const snapAfterDefaultSwitch = outputTracker.getSnapshot();
        assert(snapAfterDefaultSwitch !== snapAfterActive, 'syncFromDefaultSink() changing active ID must invalidate cache');
        assertEqual(snapAfterDefaultSwitch.activeOutputId, 1);

        // syncFromDefaultSink() with changed descriptor field invalidates cache
        speakerDesc = 'External Speakers';
        outputTracker.syncFromDefaultSink();
        const snapAfterDescChange = outputTracker.getSnapshot();
        assert(snapAfterDescChange !== snapAfterDefaultSwitch, 'syncFromDefaultSink() changing descriptor fields must invalidate cache');
        assertEqual(snapAfterDescChange.activeOutputName, 'External Speakers');

        // output-removed invalidates cache
        control.removeDevice(2);
        control.emit('output-removed', 2);
        const snapAfterRemove = outputTracker.getSnapshot();
        assert(snapAfterRemove !== snapAfterDescChange, 'output-removed must invalidate cached snapshot');
        assertEqual(snapAfterRemove.outputs.length, 1);

        tracker.dispose();
    });
});

describe('5. UI, Interaction Guard & Wiring Contracts', () => {
    test('IslandInteractionController does not hover-dismiss while isInteractionActive() is true', async () => {
        const tracker = new ResourceTracker();
        let mode = 'expanded';
        let seeking = true;
        const handlers = new Map();
        const pill = {
            hover: false,
            connect(sig, cb) {
                handlers.set(sig, cb);
                return handlers.size;
            },
            disconnect() {},
            contains: () => false,
        };
        const settings = {
            get_boolean: key => key === 'expand-on-hover',
        };
        const reveal = {
            get mode() { return mode; },
            editMode: false,
            expandSource: 'hover',
            setMode(next) { mode = next; },
            cancelFullscreenHideTimer() {},
            cancelMicroCollapseTimer() {},
            scheduleRehideIfEligible() {},
        };

        const controller = new IslandInteractionController(tracker, settings, {
            reveal,
            getPill: () => pill,
            isInteractionActive: () => seeking,
        });

        // Leave pill while actively dragging seek slider -> must stay expanded
        handlers.get('leave-event')(pill, {});
        await sleep(360);
        assertEqual(mode, 'expanded', 'Hover-leave must not collapse Island while actively scrubbing');

        // Once drag ends, hover-leave collapses normally
        seeking = false;
        handlers.get('leave-event')(pill, {});
        await sleep(360);
        assertEqual(mode, 'compact');

        controller.destroy();
        tracker.dispose();
    });

    test('mediaCardView.js, quickControlsSectionView.js, volumeService.js, extension.js, islandShell.js, and stylesheet.css uphold all feature contracts', async () => {
        const [
            mediaCardSrc,
            quickCtrlSrc,
            volumeSrc,
            extSrc,
            shellSrc,
            cssSrc,
            outputLogicSrc,
        ] = await Promise.all([
            readTextFile('extensions/island/ui/mediaCardView.js'),
            readTextFile('extensions/island/ui/quickControlsSectionView.js'),
            readTextFile('extensions/island/services/volumeService.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/logic/audioOutputLogic.js'),
        ]);

        // MediaCardView seek bar contracts
        assert(mediaCardSrc.includes("from 'resource:///org/gnome/shell/ui/slider.js'"),
            'MediaCardView must use native GNOME Slider');
        assert(mediaCardSrc.includes("from '../logic/mediaSeekLogic.js'"),
            'MediaCardView must delegate math/formatting to logic/mediaSeekLogic.js');
        assert(mediaCardSrc.includes("'drag-begin'") && mediaCardSrc.includes("'drag-end'"),
            'MediaCardView must pause updates during drag and dispatch seek on drag-end');
        assert(mediaCardSrc.includes('timeoutSeconds(1,'),
            'MediaCardView must use 1-second ResourceTracker.timeoutSeconds for local interpolation');
        assert(mediaCardSrc.includes('isSeeking()'),
            'MediaCardView must expose isSeeking() for interaction controller drag safety');
        assert(mediaCardSrc.includes('canSeekMedia('),
            'MediaCardView must guard seek visibility with canSeekMedia()');

        // VolumeService audio output contracts
        assert(volumeSrc.includes('VolumeOutputTracker'),
            'VolumeService must track outputs via VolumeOutputTracker');
        assert(volumeSrc.includes('setOutputDevice(deviceId)'),
            'VolumeService must expose setOutputDevice(deviceId)');
        assert(volumeSrc.includes('...outputSnapshot'),
            'VolumeService must include output fields in emitted state');

        // QuickControlsSectionView inline audio output switcher contracts
        assert(quickCtrlSrc.includes('nomon-island-output-toggle-btn'),
            'QuickControlsSectionView must render output toggle button');
        assert(quickCtrlSrc.includes('nomon-island-audio-drawer'),
            'QuickControlsSectionView must render inline collapsible output drawer');
        assert(quickCtrlSrc.includes('collapseOutputDrawer('),
            'QuickControlsSectionView must expose collapseOutputDrawer()');
        assert(quickCtrlSrc.includes('setVisible(visible)'),
            'QuickControlsSectionView must auto-collapse drawer when hidden');
        assert(quickCtrlSrc.includes('onSelectOutput') && quickCtrlSrc.includes('onOutputDrawerChanged'),
            'QuickControlsSectionView must wire output selection and drawer height change callbacks');
        assert(quickCtrlSrc.includes('nextOutputs !== this._lastOutputsRef'),
            'QuickControlsSectionView.updateVolume() must short-circuit unchanged outputs array references');
        assert(outputLogicSrc.includes("new Intl.Collator(undefined, {sensitivity: 'base'})"),
            'audioOutputLogic.js must use a shared module-level Intl.Collator for sorting');
        assert(!outputLogicSrc.includes('.localeCompare('),
            'audioOutputLogic.js must not invoke per-comparison localeCompare');

        // IslandShell & extension.js lifecycle wiring contracts
        assert(shellSrc.includes('onExpandedVisibilityChanged'),
            'IslandShell must notify when expanded visibility changes');
        assert(shellSrc.includes('isInteractionActive'),
            'IslandShell must forward isInteractionActive to IslandInteractionController');
        assert(extSrc.includes('onSeek: positionUs => mprisService?.seekTo(positionUs)'),
            'extension.js must wire onSeek to mprisService.seekTo()');
        assert(extSrc.includes('onSelectOutput: deviceId => volumeService?.setOutputDevice(deviceId)'),
            'extension.js must wire onSelectOutput to volumeService.setOutputDevice()');
        assert(extSrc.includes("onOutputDrawerChanged: () => shell?.relayout(true, 'resize')"),
            'extension.js must trigger shell.relayout on output drawer toggle');
        assert(extSrc.includes('mprisService?.setExpanded?.(visible)'),
            'extension.js must notify mprisService when expanded view opens/closes');
        assert(extSrc.includes('quickControlsSection.collapseOutputDrawer('),
            'extension.js must auto-collapse output drawer when Island collapses');

        // Stylesheet classes
        for (const cls of [
            '.nomon-island-media-seek-row',
            '.nomon-island-media-time',
            '.nomon-island-media-seek-slider',
            '.nomon-island-output-toggle-btn',
            '.nomon-island-output-toggle-btn-active',
            '.nomon-island-audio-drawer',
            '.nomon-island-audio-device-btn',
            '.nomon-island-audio-device-btn-active',
            '.nomon-island-audio-device-icon',
            '.nomon-island-audio-device-label',
            '.nomon-island-audio-device-check',
        ]) {
            assert(cssSrc.includes(cls), `stylesheet.css must define ${cls}`);
        }
    });
});
