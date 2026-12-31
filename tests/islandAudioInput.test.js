/**
 * tests/islandAudioInput.test.js
 *
 * Zero-dependency GJS unit and contract tests for Nomon Island audio input
 * controls:
 * 1. logic/audioInputLogic.js (device normalization, icon mapping, mic level
 *    icon resolution, sorting, summary, accessible labels)
 * 2. services/volumeLogic.js (VolumeInputTracker events, seeding, switching,
 *    and ResourceTracker scope cleanup)
 * 3. VolumeService, QuickControlsSectionView, extension.js, and stylesheet.css
 *    integration and mutual-exclusion contracts
 */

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
    DEFAULT_INPUT_ICON,
    DEFAULT_INPUT_NAME,
    MIC_MUTED_ICON,
    buildInputDeviceList,
    buildInputToggleAccessibleName,
    buildMicMuteAccessibleName,
    normalizeInputDeviceName,
    resolveActiveInputSummary,
    resolveInputDeviceIcon,
    resolveMicLevelIcon,
} from '../extensions/island/logic/audioInputLogic.js';
import {VolumeInputTracker} from '../extensions/island/services/volumeLogic.js';

class MockInputMixerControl {
    constructor({sources = [], defaultSource = null, devicesById = new Map(), streamToDevice = new Map()} = {}) {
        this._nextId = 1;
        this._handlers = new Map();
        this._sources = sources;
        this._defaultSource = defaultSource;
        this._devicesById = new Map(devicesById);
        this._streamToDevice = new Map(streamToDevice);
        this.changedInputs = [];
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

    get_sources() {
        return this._sources;
    }

    get_default_source() {
        return this._defaultSource;
    }

    setDefaultSource(source) {
        this._defaultSource = source;
    }

    lookup_device_from_stream(stream) {
        return this._streamToDevice.get(stream) ?? null;
    }

    lookup_input_id(id) {
        return this._devicesById.get(id) ?? null;
    }

    change_input(device) {
        this.changedInputs.push(device);
    }

    addDevice(device) {
        this._devicesById.set(device.get_id(), device);
    }

    removeDevice(id) {
        this._devicesById.delete(id);
    }
}

function createMockInputDevice({id, description, origin = '', iconName = ''}) {
    return {
        get_id: () => id,
        get_description: () => description,
        get_origin: () => origin,
        get_icon_name: () => iconName,
    };
}

describe('1. logic/audioInputLogic.js - Normalization, Icons & Sorting', () => {
    test('normalizeInputDeviceName() simplifies noisy suffixes and disambiguates generic labels', () => {
        assertEqual(normalizeInputDeviceName('', ''), DEFAULT_INPUT_NAME);
        assertEqual(normalizeInputDeviceName(null, null), DEFAULT_INPUT_NAME);
        assertEqual(
            normalizeInputDeviceName('Built-in Audio Analog Stereo'),
            'Built-in Audio'
        );
        assertEqual(
            normalizeInputDeviceName('Studio Headset - Handsfree Head Unit (HFP/HSP)'),
            'Studio Headset'
        );
        assertEqual(
            normalizeInputDeviceName('USB Condenser Mic Mono'),
            'USB Condenser Mic'
        );
        assertEqual(
            normalizeInputDeviceName('Internal Microphone', 'Built-in Audio Analog Stereo'),
            'Internal Microphone — Built-in Audio'
        );
        assertEqual(
            normalizeInputDeviceName('Microphone', 'USB Audio Interface Digital Stereo'),
            'Microphone — USB Audio Interface'
        );
        assertEqual(
            normalizeInputDeviceName('Desk Podcast Mic Multichannel Input', 'Desk Podcast Mic'),
            'Desk Podcast Mic'
        );
    });

    test('resolveInputDeviceIcon() maps headset, webcam, Bluetooth, USB, and default microphone icons', () => {
        assertEqual(
            resolveInputDeviceIcon({description: 'Wireless Headset Microphone', iconName: ''}),
            'audio-headset-symbolic'
        );
        assertEqual(
            resolveInputDeviceIcon({description: 'HD Webcam C920', iconName: ''}),
            'camera-web-symbolic'
        );
        assertEqual(
            resolveInputDeviceIcon({description: 'Bluetooth Earbuds Mic', iconName: ''}),
            'bluetooth-active-symbolic'
        );
        assertEqual(
            resolveInputDeviceIcon({description: 'External USB Audio Interface', iconName: ''}),
            'audio-card-symbolic'
        );
        assertEqual(
            resolveInputDeviceIcon({description: 'Built-in Digital Microphone', iconName: ''}),
            DEFAULT_INPUT_ICON
        );
        assertEqual(
            resolveInputDeviceIcon({description: 'Custom', iconName: 'audio-headset-symbolic'}),
            'audio-headset-symbolic'
        );
    });

    test('resolveMicLevelIcon() maps mute state and sensitivity thresholds accurately', () => {
        assertEqual(resolveMicLevelIcon(0.8, true), MIC_MUTED_ICON);
        assertEqual(resolveMicLevelIcon(0, false), MIC_MUTED_ICON);
        assertEqual(resolveMicLevelIcon(0.001, false), MIC_MUTED_ICON);
        assertEqual(resolveMicLevelIcon(-0.2, false), MIC_MUTED_ICON);
        assertEqual(resolveMicLevelIcon(Number.NaN, false), MIC_MUTED_ICON);
        assertEqual(resolveMicLevelIcon(0.05, false), 'microphone-sensitivity-low-symbolic');
        assertEqual(resolveMicLevelIcon(0.33, false), 'microphone-sensitivity-low-symbolic');
        assertEqual(resolveMicLevelIcon(0.34, false), 'microphone-sensitivity-medium-symbolic');
        assertEqual(resolveMicLevelIcon(0.66, false), 'microphone-sensitivity-medium-symbolic');
        assertEqual(resolveMicLevelIcon(0.67, false), 'microphone-sensitivity-high-symbolic');
        assertEqual(resolveMicLevelIcon(1.0, false), 'microphone-sensitivity-high-symbolic');
    });

    test('buildInputDeviceList() and resolveActiveInputSummary() sort stably and handle empty/single/multi states', () => {
        assertDeepEqual(buildInputDeviceList([]), []);
        assertDeepEqual(buildInputDeviceList(null), []);
        assertDeepEqual(resolveActiveInputSummary([]), {
            activeInputId: null,
            activeInputName: '',
            activeInputIcon: DEFAULT_INPUT_ICON,
            hasMultipleInputs: false,
        });

        const single = buildInputDeviceList([
            {id: 10, description: 'Internal Microphone', origin: 'Built-in Audio'},
        ], 10);
        assertEqual(single.length, 1);
        assertEqual(single[0].active, true);
        assertEqual(resolveActiveInputSummary(single, 10).hasMultipleInputs, false);

        const multi = buildInputDeviceList([
            {id: 3, description: 'USB Condenser Mic', origin: ''},
            {id: 1, description: 'HD Webcam', origin: ''},
            {id: 2, description: 'Internal Microphone', origin: 'Built-in Audio Analog Stereo'},
            {id: 2, description: 'Internal Microphone', origin: 'Built-in Audio Analog Stereo'},
            {id: null, description: 'Invalid'},
            {id: Number.NaN, description: 'Invalid NaN'},
        ], 2);

        assertDeepEqual(
            multi.map(d => ({id: d.id, name: d.name, iconName: d.iconName, active: d.active})),
            [
                {
                    id: 1,
                    name: 'HD Webcam',
                    iconName: 'camera-web-symbolic',
                    active: false,
                },
                {
                    id: 2,
                    name: 'Internal Microphone — Built-in Audio',
                    iconName: 'audio-input-microphone-symbolic',
                    active: true,
                },
                {
                    id: 3,
                    name: 'USB Condenser Mic',
                    iconName: 'audio-card-symbolic',
                    active: false,
                },
            ]
        );

        assertDeepEqual(resolveActiveInputSummary(multi, 2), {
            activeInputId: 2,
            activeInputName: 'Internal Microphone — Built-in Audio',
            activeInputIcon: 'audio-input-microphone-symbolic',
            hasMultipleInputs: true,
        });
    });

    test('accessible label builders format mute and device switcher labels cleanly', () => {
        assertEqual(
            buildMicMuteAccessibleName({available: false, muted: true}),
            'Toggle microphone mute'
        );
        assertEqual(
            buildMicMuteAccessibleName({available: true, muted: true, activeInputName: 'Desk Mic'}),
            'Unmute microphone (Desk Mic)'
        );
        assertEqual(
            buildMicMuteAccessibleName({available: true, muted: false, activeInputName: 'Desk Mic'}),
            'Mute microphone (Desk Mic)'
        );
        assertEqual(
            buildInputToggleAccessibleName({expanded: false, activeInputName: 'Desk Mic'}),
            'Show audio input devices (current: Desk Mic)'
        );
        assertEqual(
            buildInputToggleAccessibleName({expanded: true, activeInputName: ''}),
            'Hide audio input devices (current)'
        );
    });
});

describe('2. services/volumeLogic.js - VolumeInputTracker Events & Switching', () => {
    test('tracks input-added, input-removed, active-input-update, seeding, setInputDevice, and cleanup', () => {
        const tracker = new ResourceTracker();
        const controlScope = tracker.createScope();

        const devInternal = createMockInputDevice({
            id: 11,
            description: 'Internal Microphone',
            origin: 'Built-in Audio Analog Stereo',
            iconName: 'audio-input-microphone-symbolic',
        });
        const devUsbMic = createMockInputDevice({
            id: 12,
            description: 'USB Podcast Mic',
            origin: '',
            iconName: 'audio-card-symbolic',
        });
        const devHeadset = createMockInputDevice({
            id: 13,
            description: 'Wireless Headset',
            origin: '',
            iconName: 'audio-headset-symbolic',
        });

        const source1 = {name: 'source1'};
        const source2 = {name: 'source2'};
        const control = new MockInputMixerControl({
            sources: [source1],
            defaultSource: source1,
            devicesById: new Map([[11, devInternal]]),
            streamToDevice: new Map([
                [source1, devInternal],
                [source2, devUsbMic],
            ]),
        });

        let changeCount = 0;
        const inputTracker = new VolumeInputTracker(control, controlScope, () => {
            changeCount += 1;
        });

        assertEqual(
            control.handlerCount,
            3,
            'Should subscribe to input-added, input-removed, active-input-update'
        );

        // Seeded initial state
        const initial = inputTracker.getSnapshot();
        assertEqual(initial.inputs.length, 1);
        assertEqual(initial.activeInputId, 11);
        assertEqual(initial.activeInputName, 'Internal Microphone — Built-in Audio');
        assertEqual(initial.activeInputIcon, 'audio-input-microphone-symbolic');

        // input-added adds new device and triggers onChange
        control.addDevice(devUsbMic);
        control.emit('input-added', 12);
        assertEqual(changeCount, 1);
        assertEqual(inputTracker.getSnapshot().inputs.length, 2);

        // active-input-update switches active input (also resolves uncached device)
        control.addDevice(devHeadset);
        control.emit('active-input-update', 13);
        assertEqual(changeCount, 2);
        const afterSwitch = inputTracker.getSnapshot();
        assertEqual(afterSwitch.inputs.length, 3);
        assertEqual(afterSwitch.activeInputId, 13);
        assertEqual(afterSwitch.activeInputName, 'Wireless Headset');
        assertEqual(afterSwitch.activeInputIcon, 'audio-headset-symbolic');

        // syncFromDefaultSource() aligns active device with default source
        control.setDefaultSource(source2);
        inputTracker.syncFromDefaultSource();
        assertEqual(inputTracker.getSnapshot().activeInputId, 12);

        // setInputDevice() looks up device and calls change_input()
        assertEqual(inputTracker.setInputDevice(13), true);
        assertEqual(control.changedInputs.length, 1);
        assertEqual(control.changedInputs[0], devHeadset);
        assertEqual(inputTracker.setInputDevice(999), false);
        assertEqual(inputTracker.setInputDevice(Number.NaN), false);

        // input-removed removes device and clears active ID if removed
        control.removeDevice(12);
        control.emit('input-removed', 12);
        assertEqual(inputTracker.getSnapshot().inputs.length, 2);
        assertEqual(inputTracker.getSnapshot().activeInputId, null);

        // Disposing controlScope disconnects all mixer signals and disables switching
        controlScope.dispose();
        assertEqual(control.handlerCount, 0);
        assertEqual(inputTracker.setInputDevice(11), false);

        tracker.dispose();
    });

    test('handles null control or empty sources gracefully without throwing', () => {
        const tracker = new ResourceTracker();
        const controlScope = tracker.createScope();
        const emptyTracker = new VolumeInputTracker(null, controlScope, () => {});
        const snap = emptyTracker.getSnapshot();
        assertEqual(snap.inputs.length, 0);
        assertEqual(snap.activeInputId, null);
        assertEqual(snap.activeInputIcon, DEFAULT_INPUT_ICON);
        assertEqual(emptyTracker.setInputDevice(1), false);
        tracker.dispose();
    });

    test('caches getSnapshot() references across unchanged calls and invalidates on topology, active, and default source mutations', () => {
        const tracker = new ResourceTracker();
        const controlScope = tracker.createScope();

        let micDesc = 'Internal Microphone';
        const devInternal = {
            get_id: () => 11,
            get_description: () => micDesc,
            get_origin: () => 'Built-in Audio Analog Stereo',
            get_icon_name: () => 'audio-input-microphone-symbolic',
        };
        const devUsbMic = createMockInputDevice({
            id: 12,
            description: 'USB Podcast Mic',
            origin: '',
            iconName: 'audio-card-symbolic',
        });

        const source1 = {name: 'source1'};
        const source2 = {name: 'source2'};
        const control = new MockInputMixerControl({
            sources: [source1],
            defaultSource: source1,
            devicesById: new Map([[11, devInternal]]),
            streamToDevice: new Map([
                [source1, devInternal],
                [source2, devUsbMic],
            ]),
        });

        const inputTracker = new VolumeInputTracker(control, controlScope, () => {});

        // Consecutive getSnapshot() calls return exact same frozen snapshot and array references
        const snap1 = inputTracker.getSnapshot();
        const snap2 = inputTracker.getSnapshot();
        assert(snap1 === snap2, 'Unchanged getSnapshot() must return cached snapshot reference');
        assert(snap1.inputs === snap2.inputs, 'Unchanged getSnapshot() must return cached inputs array reference');
        assert(Object.isFrozen(snap1), 'Cached input snapshot should be frozen');
        assert(Object.isFrozen(snap1.inputs), 'Cached inputs array should be frozen');
        assert(Object.isFrozen(snap1.inputs[0]), 'Cached input device entries should be frozen');

        // syncFromDefaultSource() with unchanged descriptor and active ID preserves cache
        inputTracker.syncFromDefaultSource();
        const snapAfterNoopSync = inputTracker.getSnapshot();
        assert(snapAfterNoopSync === snap1, 'No-op syncFromDefaultSource() must not invalidate cached snapshot');
        assert(snapAfterNoopSync.inputs === snap1.inputs, 'No-op syncFromDefaultSource() must preserve inputs reference');

        // input-added invalidates cache
        control.addDevice(devUsbMic);
        control.emit('input-added', 12);
        const snapAfterAdd = inputTracker.getSnapshot();
        assert(snapAfterAdd !== snap1, 'input-added must invalidate cached snapshot');
        assert(snapAfterAdd.inputs !== snap1.inputs, 'input-added must produce a new inputs array reference');
        assert(inputTracker.getSnapshot() === snapAfterAdd, 'Subsequent getSnapshot() after add must be cached');

        // active-input-update invalidates cache
        control.emit('active-input-update', 12);
        const snapAfterActive = inputTracker.getSnapshot();
        assert(snapAfterActive !== snapAfterAdd, 'active-input-update must invalidate cached snapshot');
        assert(snapAfterActive.inputs !== snapAfterAdd.inputs, 'active-input-update must produce a new inputs array reference');
        assertEqual(snapAfterActive.activeInputId, 12);

        // syncFromDefaultSource() changing active device invalidates cache
        control.setDefaultSource(source1);
        inputTracker.syncFromDefaultSource();
        const snapAfterDefaultSwitch = inputTracker.getSnapshot();
        assert(snapAfterDefaultSwitch !== snapAfterActive, 'syncFromDefaultSource() changing active ID must invalidate cache');
        assertEqual(snapAfterDefaultSwitch.activeInputId, 11);

        // syncFromDefaultSource() changing descriptor fields invalidates cache
        micDesc = 'Studio Array Mic';
        inputTracker.syncFromDefaultSource();
        const snapAfterDescChange = inputTracker.getSnapshot();
        assert(snapAfterDescChange !== snapAfterDefaultSwitch, 'syncFromDefaultSource() changing descriptor fields must invalidate cache');
        assertEqual(snapAfterDescChange.activeInputName, 'Studio Array Mic');

        // input-removed invalidates cache
        control.removeDevice(12);
        control.emit('input-removed', 12);
        const snapAfterRemove = inputTracker.getSnapshot();
        assert(snapAfterRemove !== snapAfterDescChange, 'input-removed must invalidate cached snapshot');
        assertEqual(snapAfterRemove.inputs.length, 1);

        tracker.dispose();
    });
});

describe('3. VolumeService, QuickControlsSectionView, extension.js & CSS Contracts', () => {
    test('volumeService.js tracks default source, input devices, mic mute/level, and cleans up scopes', async () => {
        const volumeSrc = await readTextFile('extensions/island/services/volumeService.js');

        assert(volumeSrc.includes("'default-source-changed'"),
            'VolumeService must listen to default-source-changed');
        assert(volumeSrc.includes('VolumeInputTracker'),
            'VolumeService must track inputs via VolumeInputTracker');
        assert(volumeSrc.includes('get_default_source'),
            'VolumeService must read default input source via get_default_source()');
        assert(volumeSrc.includes('toggleMicMute()'),
            'VolumeService must expose toggleMicMute()');
        assert(volumeSrc.includes('setMicLevel(level)'),
            'VolumeService must expose setMicLevel(level)');
        assert(volumeSrc.includes('setInputDevice(deviceId)'),
            'VolumeService must expose setInputDevice(deviceId)');
        assert(volumeSrc.includes('_unbindSourceStream()'),
            'VolumeService must clean up source stream signal scope');
        assert(volumeSrc.includes('resolveMicLevelIcon('),
            'VolumeService must resolve mic icon via audioInputLogic.resolveMicLevelIcon');
        assert(volumeSrc.includes('...inputSnapshot'),
            'VolumeService must include input device snapshot fields in emitted state');
    });

    test('quickControlsSectionView.js, extension.js, and stylesheet.css wire mic controls and drawer mutual exclusion', async () => {
        const [viewSrc, extSrc, cssSrc, inputLogicSrc] = await Promise.all([
            readTextFile('extensions/island/ui/quickControlsSectionView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/logic/audioInputLogic.js'),
        ]);

        // QuickControlsSectionView microphone mute action, capsule sliders, Night Light toggle, and input drawer
        assert(viewSrc.includes('this._micRow'),
            'QuickControlsSectionView must render compact microphone action container');
        assert(viewSrc.includes('this._micMuteBtn') && viewSrc.includes('nomon-island-capsule-slider'),
            'QuickControlsSectionView must render mic mute toggle button alongside capsule sliders');
        assert(viewSrc.includes('this._nightLightBtn') && viewSrc.includes('updateNightLight('),
            'QuickControlsSectionView must render Night Light toggle button beside brightness slider');
        assert(viewSrc.includes('this._inputToggleBtn') && viewSrc.includes('this._inputDrawer'),
            'QuickControlsSectionView must render input device toggle button and drawer');
        assert(!viewSrc.includes('this._inputToggleBtn = this._micMuteBtn'),
            'QuickControlsSectionView must render a dedicated input toggle button instead of aliasing _micMuteBtn');
        assert(viewSrc.includes('this._inputToggleIcon') &&
            viewSrc.includes('nomon-island-input-toggle-btn') &&
            viewSrc.includes('nomon-island-input-toggle-icon'),
            'QuickControlsSectionView must render a visible input dropdown chevron button and icon');
        assert(viewSrc.includes('this._inputToggleBtn.visible = hasMultipleInputs') &&
            viewSrc.includes('this._inputToggleBtn.reactive = hasMultipleInputs') &&
            viewSrc.includes('this._inputToggleBtn.can_focus = hasMultipleInputs'),
            'QuickControlsSectionView must toggle input dropdown visibility, reactivity, and focus for 2+ inputs');
        assert(viewSrc.includes("this._inputToggleIcon.icon_name = this._inputDrawerExpanded\n            ? 'pan-up-symbolic'\n            : 'pan-down-symbolic'"),
            'QuickControlsSectionView must flip input chevron between pan-down-symbolic and pan-up-symbolic');
        assert(viewSrc.includes('_inputDrawerItemsScope = this._tracker.createScope()'),
            'Input drawer must scope child signal handlers via createScope()');
        assert(viewSrc.includes('this.collapseInputDrawer({notify: false})'),
            'Opening other drawers must collapse input drawer for mutual exclusion');
        assert(viewSrc.includes('collapseInputDrawer('),
            'QuickControlsSectionView must expose collapseInputDrawer()');
        assert(viewSrc.includes('nomon-island-mic-mute-btn-muted'),
            'QuickControlsSectionView must toggle muted styling class on mic mute button');
        assert(viewSrc.includes('buildMicMuteAccessibleName(') && viewSrc.includes('buildInputToggleAccessibleName('),
            'QuickControlsSectionView must keep accessible names updated for mic controls');
        assert(viewSrc.includes('nextInputs !== this._lastInputsRef'),
            'QuickControlsSectionView.updateVolume() must short-circuit unchanged inputs array references');
        assert(inputLogicSrc.includes("new Intl.Collator(undefined, {sensitivity: 'base'})"),
            'audioInputLogic.js must use a shared module-level Intl.Collator for sorting');
        assert(!inputLogicSrc.includes('.localeCompare('),
            'audioInputLogic.js must not invoke per-comparison localeCompare');

        // extension.js wiring
        assert(extSrc.includes('onToggleMicMute: () => volumeService?.toggleMicMute()'),
            'extension.js must wire onToggleMicMute to volumeService.toggleMicMute()');
        assert(extSrc.includes('onToggleNightLight: () => nightLightService?.toggle()'),
            'extension.js must wire onToggleNightLight to nightLightService.toggle()');
        assert(extSrc.includes('quickControlsSection.updateNightLight(nightLightState)'),
            'extension.js must sync Night Light state into QuickControlsSectionView');
        assert(extSrc.includes('onSelectInput: deviceId => volumeService?.setInputDevice(deviceId)'),
            'extension.js must wire onSelectInput to volumeService.setInputDevice()');
        assert(extSrc.includes("onInputDrawerChanged: () => shell?.relayout(true, 'resize')"),
            'extension.js must trigger shell.relayout on input drawer toggle');
        assert(extSrc.includes('quickControlsSection.collapseInputDrawer({notify: false})'),
            'extension.js must collapse input drawer when Island closes');

        // Stylesheet classes
        for (const cls of [
            '.nomon-island-capsule-slider',
            '.nomon-island-quick-side-btn',
            '.nomon-island-night-light-btn-active',
            '.nomon-island-mic-mute-btn-muted',
            '.nomon-island-input-toggle-btn',
            '.nomon-island-input-toggle-btn-active',
            '.nomon-island-input-toggle-icon',
        ]) {
            assert(cssSrc.includes(cls), `stylesheet.css must define ${cls}`);
        }
    });
});
