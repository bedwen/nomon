/**
 * tests/audioSwitcherAndQuickActions.test.js
 *
 * Zero-dependency GJS unit and integration-contract tests covering:
 * 1. Quick Settings Audio Output Device Switcher Fix:
 *    - hasQuickSettingsSlider() public actor tree inspection & disposed-actor safety
 *    - VolumeMixerCoordinator startup deferral (prevents racing OutputStreamSlider),
 *      immediate attach when ready, startup-complete trigger, bounded fallback, and cleanup
 *    - VolumeService & ShellMenuService integration contracts
 * 2. Expanded View Fixed Half-Width Numbers-Only Workspaces + Symmetric Mini Quick Actions Card:
 *    - NightLightService event-driven GSettings observation, toggling, fallback, and cleanup
 *    - miniQuickActionsLogic.js presentation rules (DND, Night Light, Screenshot, Screen Lock)
 *    - QuickControlsSectionView, WorkspaceSectionView, MiniQuickActionsView, ExpandedSplitRow, extension.js, and CSS contracts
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
    APP_MUTED_ICON,
    DEFAULT_APP_STREAM_ICON,
    DEFAULT_APP_STREAM_NAME,
    buildAppMixerToggleAccessibleName,
    buildAppStreamList,
    buildAppStreamMuteAccessibleName,
    buildAppStreamSliderAccessibleName,
    buildAppStreamStructureKey,
    clampAppStreamLevel,
    isValidAppStream,
    normalizeAppStreamName,
    resolveAppStreamIcon,
    resolveAppStreamVolumeIcon,
} from '../extensions/island/logic/appMixerLogic.js';
import {
    COLOR_PLUGINS_SCHEMA,
    NIGHT_LIGHT_ENABLED_KEY,
    NightLightService,
} from '../extensions/island/services/nightLightService.js';
import {
    VolumeAppMixerTracker,
    VolumeMixerCoordinator,
    hasQuickSettingsSlider,
} from '../extensions/island/services/volumeLogic.js';
import {
    MINI_QUICK_ACTION_IDS,
    resolveDndActionPresentation,
    resolveLockScreenActionPresentation,
    resolveNightLightActionPresentation,
    resolveScreenshotActionPresentation,
} from '../extensions/island/ui/miniQuickActionsLogic.js';

function createMockActor({classes = [], children = [], disposed = false} = {}) {
    const classSet = new Set(classes);
    return {
        disposed,
        has_style_class_name: name => classSet.has(name),
        get_children: () => children,
    };
}

class MockEmitter {
    constructor() {
        this._nextId = 1;
        this._handlers = new Map();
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
}

class MockBooleanSettings extends MockEmitter {
    constructor(key, initialValue = false) {
        super();
        this._key = key;
        this._value = Boolean(initialValue);
    }

    get_boolean(key) {
        if (key !== this._key)
            throw new Error(`Unexpected key: ${key}`);
        return this._value;
    }

    set_boolean(key, value) {
        if (key !== this._key)
            throw new Error(`Unexpected key: ${key}`);
        const next = Boolean(value);
        if (this._value === next)
            return;
        this._value = next;
        this.emit(`changed::${key}`, key);
    }
}

function waitMs(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

describe('1. Quick Settings Audio Output Switcher Fix - volumeLogic.js', () => {
    test('hasQuickSettingsSlider() detects nested quick-slider actors and guards disposed nodes', () => {
        assertEqual(hasQuickSettingsSlider(null), false);

        const emptyBox = createMockActor({classes: ['quick-settings'], children: []});
        assertEqual(hasQuickSettingsSlider(emptyBox), false);

        const slider = createMockActor({classes: ['quick-slider']});
        const grid = createMockActor({classes: ['quick-settings-grid'], children: [slider]});
        const populatedBox = createMockActor({classes: ['quick-settings'], children: [grid]});
        assertEqual(hasQuickSettingsSlider(populatedBox), true);

        // Disposed slider must be skipped safely
        const disposedSlider = createMockActor({classes: ['quick-slider'], disposed: true});
        const disposedTree = createMockActor({children: [disposedSlider]});
        assertEqual(
            hasQuickSettingsSlider(disposedTree, {isDisposed: a => Boolean(a?.disposed)}),
            false
        );

        // Cyclic references do not infinite-loop
        const cycleA = createMockActor({children: []});
        const cycleB = createMockActor({children: [cycleA]});
        cycleA.get_children = () => [cycleB];
        assertEqual(hasQuickSettingsSlider(cycleA), false);
    });

    test('VolumeMixerCoordinator attaches immediately when Quick Settings slider is already mounted', () => {
        const tracker = new ResourceTracker();
        const layoutManager = new MockEmitter();
        let readyCalls = 0;

        const coordinator = new VolumeMixerCoordinator(tracker, {
            layoutManager,
            isQuickSettingsReady: () => true,
            onReady: () => {
                readyCalls += 1;
            },
        });
        coordinator.start();

        assertEqual(readyCalls, 1, 'Should attach immediately when Quick Settings is already ready');
        assertEqual(coordinator.attached, true);
        assertEqual(layoutManager.handlerCount, 0, 'Should not attach startup-complete listener when already ready');

        tracker.dispose();
    });

    test('VolumeMixerCoordinator defers mixer attachment during startup until Quick Settings mounts slider', async () => {
        const tracker = new ResourceTracker();
        const layoutManager = new MockEmitter();
        let quickSettingsReady = false;
        let readyCalls = 0;

        const coordinator = new VolumeMixerCoordinator(tracker, {
            layoutManager,
            pollIntervalMs: 10,
            maxWaitAttempts: 20,
            isQuickSettingsReady: () => quickSettingsReady,
            onReady: () => {
                readyCalls += 1;
            },
        });
        coordinator.start();

        // Must NOT call Volume.getMixerControl() synchronously before Quick Settings creates OutputStreamSlider
        assertEqual(readyCalls, 0);
        assertEqual(coordinator.attached, false);
        assertEqual(layoutManager.handlerCount, 1);

        // Simulate QuickSettings._setupIndicators() finishing after dynamic imports
        quickSettingsReady = true;
        await waitMs(35);

        assertEqual(readyCalls, 1, 'Should attach once Quick Settings slider is detected');
        assertEqual(coordinator.attached, true);
        assertEqual(layoutManager.handlerCount, 0, 'Should clean up wait scope after attachment');

        tracker.dispose();
    });

    test('VolumeMixerCoordinator attaches immediately on startup-complete when Quick Settings is ready', () => {
        const tracker = new ResourceTracker();
        const layoutManager = new MockEmitter();
        let quickSettingsReady = false;
        let readyCalls = 0;

        const coordinator = new VolumeMixerCoordinator(tracker, {
            layoutManager,
            pollIntervalMs: 500,
            maxWaitAttempts: 10,
            isQuickSettingsReady: () => quickSettingsReady,
            onReady: () => {
                readyCalls += 1;
            },
        });
        coordinator.start();
        assertEqual(readyCalls, 0);

        quickSettingsReady = true;
        layoutManager.emit('startup-complete');

        assertEqual(readyCalls, 1, 'startup-complete should trigger immediate attachment when ready');
        assertEqual(coordinator.attached, true);
        assertEqual(layoutManager.handlerCount, 0);

        tracker.dispose();
    });

    test('VolumeMixerCoordinator falls back after bounded wait and cleans up cleanly if disposed early', async () => {
        // Bounded fallback when Quick Settings panel is absent
        const tracker1 = new ResourceTracker();
        let fallbackCalls = 0;
        const fallbackCoord = new VolumeMixerCoordinator(tracker1, {
            pollIntervalMs: 8,
            maxWaitAttempts: 2,
            isQuickSettingsReady: () => false,
            onReady: () => {
                fallbackCalls += 1;
            },
        });
        fallbackCoord.start();
        await waitMs(40);
        assertEqual(fallbackCalls, 1, 'Should fall back after maxWaitAttempts when panel is absent');
        tracker1.dispose();

        // Early disposal before ready must never invoke onReady
        const tracker2 = new ResourceTracker();
        const layoutManager = new MockEmitter();
        let disposedCalls = 0;
        const disposedCoord = new VolumeMixerCoordinator(tracker2, {
            layoutManager,
            pollIntervalMs: 10,
            maxWaitAttempts: 3,
            isQuickSettingsReady: () => false,
            onReady: () => {
                disposedCalls += 1;
            },
        });
        disposedCoord.start();
        tracker2.dispose();
        await waitMs(50);

        assertEqual(disposedCalls, 0, 'Disposed coordinator must never attach mixer');
        assertEqual(layoutManager.handlerCount, 0, 'Disposed coordinator must disconnect layoutManager signal');
    });
});

describe('2. NightLightService & MiniQuickActionsLogic', () => {
    test('NightLightService observes, toggles, and disposes cleanly with ResourceTracker', () => {
        assertEqual(COLOR_PLUGINS_SCHEMA, 'org.gnome.settings-daemon.plugins.color');
        assertEqual(NIGHT_LIGHT_ENABLED_KEY, 'night-light-enabled');

        const tracker = new ResourceTracker();
        const mockSettings = new MockBooleanSettings(NIGHT_LIGHT_ENABLED_KEY, false);
        const states = [];

        const service = new NightLightService(tracker, state => states.push(state), {
            settings: mockSettings,
        });

        assertEqual(states.length, 1);
        assertDeepEqual(states[0], {available: true, enabled: false});
        assertEqual(mockSettings.handlerCount, 1);

        assertEqual(service.toggle(), true);
        assertEqual(states.length, 2);
        assertDeepEqual(states[1], {available: true, enabled: true});

        // External GSettings change updates state reactively
        mockSettings.set_boolean(NIGHT_LIGHT_ENABLED_KEY, false);
        assertEqual(states.length, 3);
        assertDeepEqual(states[2], {available: true, enabled: false});

        // Teardown disconnects signals and prevents post-dispose toggles/emissions
        tracker.dispose();
        assertEqual(mockSettings.handlerCount, 0);
        assertEqual(service.toggle(), false);
        assertDeepEqual(service.getState(), {available: false, enabled: false});
        mockSettings.set_boolean(NIGHT_LIGHT_ENABLED_KEY, true);
        assertEqual(states.length, 3);
    });

    test('NightLightService degrades gracefully when color schema is unavailable', () => {
        const tracker = new ResourceTracker();
        const states = [];

        const service = new NightLightService(tracker, state => states.push(state), {
            settings: null,
        });

        assertEqual(states.length, 1);
        assertDeepEqual(states[0], {available: false, enabled: false});
        assertEqual(service.toggle(), false);
        tracker.dispose();
    });

    test('miniQuickActionsLogic.js resolves icons, accessible names, and active/reactive states', () => {
        assertDeepEqual(MINI_QUICK_ACTION_IDS, ['dnd', 'night-light', 'keep-awake', 'screenshot', 'lock-screen']);

        assertDeepEqual(resolveDndActionPresentation({available: false, enabled: false}), {
            id: 'dnd',
            iconName: 'preferences-system-notifications-symbolic',
            accessibleName: 'Do Not Disturb unavailable',
            active: false,
            reactive: false,
        });
        assertDeepEqual(resolveDndActionPresentation({available: true, enabled: false}), {
            id: 'dnd',
            iconName: 'preferences-system-notifications-symbolic',
            accessibleName: 'Enable Do Not Disturb',
            active: false,
            reactive: true,
        });
        assertDeepEqual(resolveDndActionPresentation({available: true, enabled: true}), {
            id: 'dnd',
            iconName: 'notifications-disabled-symbolic',
            accessibleName: 'Disable Do Not Disturb',
            active: true,
            reactive: true,
        });

        assertDeepEqual(resolveNightLightActionPresentation({available: false, enabled: true}), {
            id: 'night-light',
            iconName: 'night-light-symbolic',
            accessibleName: 'Night Light unavailable',
            active: false,
            reactive: false,
        });
        assertDeepEqual(resolveNightLightActionPresentation({available: true, enabled: false}), {
            id: 'night-light',
            iconName: 'night-light-symbolic',
            accessibleName: 'Enable Night Light',
            active: false,
            reactive: true,
        });
        assertDeepEqual(resolveNightLightActionPresentation({available: true, enabled: true}), {
            id: 'night-light',
            iconName: 'night-light-symbolic',
            accessibleName: 'Disable Night Light',
            active: true,
            reactive: true,
        });

        assertDeepEqual(resolveScreenshotActionPresentation(), {
            id: 'screenshot',
            iconName: 'camera-photo-symbolic',
            accessibleName: 'Take screenshot',
            active: false,
            reactive: true,
        });

        assertDeepEqual(resolveLockScreenActionPresentation(), {
            id: 'lock-screen',
            iconName: 'system-lock-screen-symbolic',
            accessibleName: 'Lock screen',
            active: false,
            reactive: true,
        });
    });
});

describe('3. Integration & Architecture Contracts (Audio Switcher + 50/50 Split Row)', () => {
    test('volumeService.js and shellMenuService.js use public GNOME Shell 50 APIs with disposed guards', async () => {
        const [volumeSrc, menuSrc] = await Promise.all([
            readTextFile('extensions/island/services/volumeService.js'),
            readTextFile('extensions/island/services/shellMenuService.js'),
        ]);

        assert(volumeSrc.includes('VolumeMixerCoordinator'),
            'VolumeService must defer mixer attachment via VolumeMixerCoordinator');
        assert(volumeSrc.includes('hasQuickSettingsSlider('),
            'VolumeService must inspect QuickSettings menu via public hasQuickSettingsSlider()');
        assert(volumeSrc.includes('isObjectDisposed('),
            'VolumeService must guard objects with isObjectDisposed()');
        assert(!volumeSrc.includes('_volumeOutput'),
            'VolumeService must not access private QuickSettings._volumeOutput');
        assert(!volumeSrc.includes('_startingUp'),
            'VolumeService must not access private LayoutManager._startingUp');

        assert(menuSrc.includes('menu.actor !== actor && !isObjectDisposed(menu.actor)'),
            'ShellMenuService must also theme QuickSettingsMenu outer actor so submenu overlays inherit dark styling');
        assert(menuSrc.includes('lockScreen()'),
            'ShellMenuService must implement lockScreen()');
        assert(menuSrc.includes('Main.screenShield?.lock'),
            'ShellMenuService.lockScreen() must prefer public Main.screenShield.lock');
        assert(menuSrc.includes("org.gnome.ScreenSaver") && menuSrc.includes('dbusCall('),
            'ShellMenuService.lockScreen() must provide async org.gnome.ScreenSaver D-Bus fallback via shared/async.js');
        assert(menuSrc.includes('createCancellable'),
            'ShellMenuService.lockScreen() must track D-Bus fallback cancellables via ResourceTracker');
    });

    test('expandedView.js, workspaceSectionView.js, miniQuickActionsView.js, quickControlsSectionView.js, extension.js, and CSS satisfy 50/50 split contracts', async () => {
        const [expandedSrc, wsSrc, miniSrc, quickCtrlSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/expandedView.js'),
            readTextFile('extensions/island/ui/workspaceSectionView.js'),
            readTextFile('extensions/island/ui/miniQuickActionsView.js'),
            readTextFile('extensions/island/ui/quickControlsSectionView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // ExpandedSplitRow: homogeneous 50/50 Clutter.GridLayout
        assert(expandedSrc.includes('export class ExpandedSplitRow'),
            'expandedView.js must export ExpandedSplitRow');
        assert(expandedSrc.includes('column_homogeneous: true'),
            'ExpandedSplitRow must enforce equal 50/50 column widths');
        assert(expandedSrc.includes('row_homogeneous: true'),
            'ExpandedSplitRow must enforce equal row height');
        assert(expandedSrc.includes('this._layout.attach(this._leftSection.actor, 0, 0, 1, 1)'),
            'ExpandedSplitRow must attach left card at column 0');
        assert(expandedSrc.includes('this._layout.attach(this._rightSection.actor, 1, 0, 1, 1)'),
            'ExpandedSplitRow must attach right card at column 1');

        // WorkspaceSectionView: numbers-only, no "Workspaces" label, horizontal scrolling, disposed guards
        assert(!wsSrc.includes("text: 'Workspaces'"),
            'WorkspaceSectionView must remove the Workspaces text label');
        assert(!wsSrc.includes('nomon-island-workspace-heading'),
            'WorkspaceSectionView must not render a heading label');
        assert(!wsSrc.includes('nomon-island-workspace-dot-btn'),
            'WorkspaceSectionView must render numbers-only pills');
        assert(wsSrc.includes('new St.ScrollView('),
            'WorkspaceSectionView must retain horizontal St.ScrollView for many workspaces');
        assert(wsSrc.includes('clip_to_allocation: true'),
            'WorkspaceSectionView must clip to its fixed half-width allocation');
        assert(wsSrc.includes('isObjectDisposed('),
            'WorkspaceSectionView must guard actors with isObjectDisposed()');

        // MiniQuickActionsView: symmetric card, 4 actions including Screen Lock, accessible names, active states, ResourceTracker & disposed guards
        assert(miniSrc.includes('nomon-island-mini-actions-card'),
            'MiniQuickActionsView must use .nomon-island-mini-actions-card');
        assert(miniSrc.includes('nomon-island-mini-action-btn-active'),
            'MiniQuickActionsView must toggle active-state styling');
        assert(miniSrc.includes('accessible_name: accessibleName'),
            'MiniQuickActionsView must set accessible_name on every button');
        assert(miniSrc.includes('resolveLockScreenActionPresentation'),
            'MiniQuickActionsView must include Screen Lock action');
        assert(miniSrc.includes('onLockScreen'),
            'MiniQuickActionsView must accept onLockScreen callback');
        assert(miniSrc.includes('this._tracker.connect('),
            'MiniQuickActionsView must track signals with ResourceTracker');
        assert(miniSrc.includes('isObjectDisposed('),
            'MiniQuickActionsView must guard actors with isObjectDisposed()');

        // QuickControlsSectionView: volume bar row must not duplicate the Screenshot button
        assert(!quickCtrlSrc.includes('onScreenshot'),
            'QuickControlsSectionView must remove unused onScreenshot wiring');
        assert(!quickCtrlSrc.includes('camera-photo-symbolic'),
            'QuickControlsSectionView must not render a duplicate Screenshot icon');
        assert(!quickCtrlSrc.includes('Take screenshot'),
            'QuickControlsSectionView must not render a duplicate Screenshot button');

        // extension.js wiring
        assert(extSrc.includes('NightLightService'), 'extension.js must instantiate NightLightService');
        assert(extSrc.includes('MiniQuickActionsView'), 'extension.js must instantiate MiniQuickActionsView');
        assert(
            extSrc.includes('new ExpandedSplitRow(') || extSrc.includes('new ExpandedUnifiedBar('),
            'extension.js must compose top row with ExpandedUnifiedBar or ExpandedSplitRow'
        );
        assert(extSrc.includes('onLockScreen: lockScreen'),
            'extension.js must wire lockScreen action to MiniQuickActionsView');
        assert(extSrc.includes('shellMenus.lockScreen()'),
            'extension.js lockScreen helper must call shellMenus.lockScreen()');
        assert(extSrc.includes('miniQuickActionsView.updateDnd(dndState)'),
            'extension.js must forward DndService updates to MiniQuickActionsView');
        assert(extSrc.includes('miniQuickActionsView.updateNightLight(nightLightState)'),
            'extension.js must forward NightLightService updates to MiniQuickActionsView');

        // Stylesheet symmetric card & button classes
        for (const cls of [
            '.nomon-island-split-row',
            '.nomon-island-workspace-row',
            '.nomon-island-mini-actions-card',
            '.nomon-island-mini-actions-box',
            '.nomon-island-mini-action-btn',
            '.nomon-island-mini-action-btn-active',
            '.nomon-island-mini-action-btn-unavailable',
            '.nomon-island-mini-action-icon',
        ]) {
            assert(cssSrc.includes(cls), `stylesheet.css must define ${cls}`);
        }
        assert(!cssSrc.includes('.nomon-island-workspace-heading'),
            'stylesheet.css must remove unused .nomon-island-workspace-heading rule');
    });
});

class MockAppStream extends MockEmitter {
    constructor({
        id,
        name = '',
        description = '',
        iconName = '',
        volume = 32768,
        muted = false,
        isEventStream = false,
        isSinkInput = true,
    }) {
        super();
        this.id = id;
        this.name = name;
        this.description = description;
        this.icon_name = iconName;
        this.volume = volume;
        this.is_muted = Boolean(muted);
        this._isEventStream = Boolean(isEventStream);
        this.isSinkInput = Boolean(isSinkInput);
        this.pushCount = 0;
        this.muteCalls = [];
    }

    get_id() {
        return this.id;
    }

    get_name() {
        return this.name;
    }

    get_description() {
        return this.description;
    }

    get_icon_name() {
        return this.icon_name;
    }

    is_event_stream() {
        return this._isEventStream;
    }

    push_volume() {
        this.pushCount += 1;
        this.emit('notify::volume');
    }

    change_is_muted(muted) {
        this.is_muted = Boolean(muted);
        this.muteCalls.push(this.is_muted);
        this.emit('notify::is-muted');
    }
}

class MockAppMixerControl extends MockEmitter {
    constructor({maxNorm = 65536, sinkInputs = []} = {}) {
        super();
        this._maxNorm = maxNorm;
        this._streamsById = new Map();
        this._sinkInputs = [];
        for (const stream of sinkInputs)
            this.registerStream(stream, {asSinkInput: stream.isSinkInput !== false});
    }

    get_vol_max_norm() {
        return this._maxNorm;
    }

    get_sink_inputs() {
        return [...this._sinkInputs];
    }

    lookup_stream_id(id) {
        return this._streamsById.get(id) ?? null;
    }

    registerStream(stream, {asSinkInput = true} = {}) {
        this._streamsById.set(stream.get_id(), stream);
        if (asSinkInput && !this._sinkInputs.includes(stream))
            this._sinkInputs.push(stream);
    }

    unregisterStream(id) {
        const stream = this._streamsById.get(id);
        this._streamsById.delete(id);
        this._sinkInputs = this._sinkInputs.filter(s => s !== stream);
    }
}

describe('4. Per-Application Audio Mixer - appMixerLogic.js', () => {
    test('clampAppStreamLevel() and resolveAppStreamVolumeIcon() handle edge cases accurately', () => {
        assertEqual(clampAppStreamLevel(-0.5), 0);
        assertEqual(clampAppStreamLevel(0), 0);
        assertEqual(clampAppStreamLevel(0.45), 0.45);
        assertEqual(clampAppStreamLevel(1.8), 1);
        assertEqual(clampAppStreamLevel(Number.NaN), 0);
        assertEqual(clampAppStreamLevel(null), 0);

        assertEqual(resolveAppStreamVolumeIcon(0.8, true), APP_MUTED_ICON);
        assertEqual(resolveAppStreamVolumeIcon(0, false), APP_MUTED_ICON);
        assertEqual(resolveAppStreamVolumeIcon(0.001, false), APP_MUTED_ICON);
        assertEqual(resolveAppStreamVolumeIcon(0.2, false), 'audio-volume-low-symbolic');
        assertEqual(resolveAppStreamVolumeIcon(0.5, false), 'audio-volume-medium-symbolic');
        assertEqual(resolveAppStreamVolumeIcon(0.9, false), 'audio-volume-high-symbolic');
    });

    test('normalizeAppStreamName() and resolveAppStreamIcon() normalize labels and icons', () => {
        assertEqual(normalizeAppStreamName('', ''), DEFAULT_APP_STREAM_NAME);
        assertEqual(normalizeAppStreamName('  Music   Player  ', ''), 'Music Player');
        assertEqual(normalizeAppStreamName('Playback', 'Podcast Client'), 'Podcast Client');
        assertEqual(normalizeAppStreamName('', 'Voice Call'), 'Voice Call');
        assertEqual(normalizeAppStreamName('Web Browser', 'Audio Stream'), 'Web Browser');

        assertEqual(resolveAppStreamIcon({iconName: 'audio-speakers-symbolic'}), 'audio-speakers-symbolic');
        assertEqual(resolveAppStreamIcon({iconName: '  web-browser  '}), 'web-browser');
        assertEqual(resolveAppStreamIcon({iconName: ''}), DEFAULT_APP_STREAM_ICON);
        assertEqual(resolveAppStreamIcon({iconName: '/usr/share/icon.png'}), DEFAULT_APP_STREAM_ICON);
        assertEqual(resolveAppStreamIcon({iconName: 'bad icon name'}), DEFAULT_APP_STREAM_ICON);
    });

    test('isValidAppStream() and buildAppStreamList() filter event streams, deduplicate, and sort deterministically', () => {
        assertEqual(isValidAppStream(null), false);
        assertEqual(isValidAppStream({id: Number.NaN}), false);
        assertEqual(isValidAppStream({id: 1, is_event_stream: true}), false);
        assertEqual(isValidAppStream({id: 2, isEventStream: true}), false);
        assertEqual(isValidAppStream({id: 3, isSinkInput: false}), false);
        assertEqual(isValidAppStream({id: 4, name: 'Music Player'}), true);

        const list = buildAppStreamList([
            {id: 20, name: 'Voice Call', icon_name: 'call-start-symbolic', level: 1.4, is_muted: false},
            {id: 10, name: 'Music Player', iconName: 'multimedia-player-symbolic', level: 0.5, muted: false},
            {id: 30, name: 'System Sound', is_event_stream: true, level: 1.0, muted: false},
            {id: 40, name: 'Monitor', isSinkInput: false, level: 0.8, muted: false},
            {id: 15, name: 'Music Player', iconName: '', level: 0.75, muted: true},
            {id: 10, name: 'Music Player', iconName: 'multimedia-player-symbolic', level: 0.6, muted: false},
        ]);

        assertEqual(list.length, 3);
        assertDeepEqual(list.map(s => s.id), [10, 15, 20]);

        assertEqual(list[0].name, 'Music Player');
        assertEqual(list[0].level, 0.6);
        assertEqual(list[0].percentage, 60);
        assertEqual(list[0].muted, false);
        assertEqual(list[0].volumeIconName, 'audio-volume-medium-symbolic');
        assertEqual(list[0].muteAccessibleName, 'Mute Music Player');
        assertEqual(list[0].sliderAccessibleName, 'Music Player volume 60%');

        assertEqual(list[1].level, 0);
        assertEqual(list[1].muted, true);
        assertEqual(list[1].volumeIconName, APP_MUTED_ICON);
        assertEqual(list[1].muteAccessibleName, 'Unmute Music Player');
        assertEqual(list[1].sliderAccessibleName, 'Music Player volume muted');

        assertEqual(list[2].level, 1);
        assertEqual(list[2].percentage, 100);
        assertEqual(list[2].volumeIconName, 'audio-volume-high-symbolic');

        // Accessible helpers and structural key
        assertEqual(buildAppMixerToggleAccessibleName({expanded: false, count: 0}), 'Show application audio mixer');
        assertEqual(buildAppMixerToggleAccessibleName({expanded: false, count: 1}), 'Show application audio mixer (1 app playing)');
        assertEqual(buildAppMixerToggleAccessibleName({expanded: true, count: 3}), 'Hide application audio mixer (3 apps playing)');
        assertEqual(buildAppStreamMuteAccessibleName({name: 'Browser', muted: false}), 'Mute Browser');
        assertEqual(buildAppStreamSliderAccessibleName({name: 'Browser', percentage: 42, muted: false}), 'Browser volume 42%');

        const keyBefore = buildAppStreamStructureKey(list);
        const listWithNewLevels = buildAppStreamList([
            {id: 20, name: 'Voice Call', icon_name: 'call-start-symbolic', level: 0.2, is_muted: true},
            {id: 10, name: 'Music Player', iconName: 'multimedia-player-symbolic', level: 0.1, muted: false},
            {id: 15, name: 'Music Player', iconName: '', level: 0.9, muted: false},
        ]);
        assertEqual(buildAppStreamStructureKey(listWithNewLevels), keyBefore,
            'Structure key must stay stable when only volume/mute states change');
    });

    test('buildAppStreamList() disambiguates duplicate stream names and keeps single-stream labels clean', () => {
        // Single stream keeps clean normalized name without appending description
        const single = buildAppStreamList([
            {id: 1, name: 'Media Player', description: 'Ambient Track', level: 0.5, muted: false},
        ]);
        assertEqual(single.length, 1);
        assertEqual(single[0].displayName, 'Media Player');

        // Duplicate streams with distinct meaningful descriptions append descriptions
        const distinctDescs = buildAppStreamList([
            {id: 10, name: 'Web Browser', description: 'Team Meeting', level: 0.8, muted: false},
            {id: 11, name: 'Web Browser', description: 'Podcast Episode', level: 0.3, muted: false},
            {id: 12, name: 'Music Player', description: 'Playlist', level: 0.6, muted: false},
        ]);
        assertEqual(distinctDescs.length, 3);
        const browserA = distinctDescs.find(s => s.id === 10);
        const browserB = distinctDescs.find(s => s.id === 11);
        const singleMusic = distinctDescs.find(s => s.id === 12);
        assertEqual(browserA.displayName, 'Web Browser — Team Meeting');
        assertEqual(browserB.displayName, 'Web Browser — Podcast Episode');
        assertEqual(singleMusic.displayName, 'Music Player');

        // Duplicate streams with missing, generic, or identical descriptions receive deterministic indices
        const missingDescs = buildAppStreamList([
            {id: 21, name: 'Web Browser', description: '', level: 0.5, muted: false},
            {id: 20, name: 'Web Browser', description: 'Audio Stream', level: 0.5, muted: false},
        ]);
        assertDeepEqual(missingDescs.map(s => s.id), [20, 21]);
        assertEqual(missingDescs[0].displayName, 'Web Browser (1)');
        assertEqual(missingDescs[1].displayName, 'Web Browser (2)');

        const identicalDescs = buildAppStreamList([
            {id: 30, name: 'Web Browser', description: 'Video Tab', level: 0.4, muted: false},
            {id: 31, name: 'Web Browser', description: 'Video Tab', level: 0.7, muted: false},
        ]);
        assertEqual(identicalDescs[0].displayName, 'Web Browser — Video Tab (1)');
        assertEqual(identicalDescs[1].displayName, 'Web Browser — Video Tab (2)');

        // Structure key includes disambiguated label so description changes trigger row rebuilds
        const keyBefore = buildAppStreamStructureKey(distinctDescs);
        const renamedDescs = buildAppStreamList([
            {id: 10, name: 'Web Browser', description: 'Design Review', level: 0.8, muted: false},
            {id: 11, name: 'Web Browser', description: 'Podcast Episode', level: 0.3, muted: false},
            {id: 12, name: 'Music Player', description: 'Playlist', level: 0.6, muted: false},
        ]);
        assert(
            buildAppStreamStructureKey(renamedDescs) !== keyBefore,
            'Structure key must change when disambiguated displayName changes'
        );
    });
});

describe('5. Per-Application Audio Mixer - VolumeAppMixerTracker', () => {
    test('VolumeAppMixerTracker seeds sink inputs, filters event streams, reacts to events, and cleans up scopes with zero leaks', () => {
        const tracker = new ResourceTracker();
        const controlScope = tracker.createScope();
        let changeCount = 0;

        const music = new MockAppStream({
            id: 101,
            name: 'Music Player',
            iconName: 'multimedia-player-symbolic',
            volume: 32768,
            muted: false,
        });
        const eventSound = new MockAppStream({
            id: 102,
            name: 'Bell',
            volume: 65536,
            isEventStream: true,
        });
        const control = new MockAppMixerControl({
            maxNorm: 65536,
            sinkInputs: [music, eventSound],
        });

        const appTracker = new VolumeAppMixerTracker(
            control,
            controlScope,
            () => {
                changeCount += 1;
            }
        );

        // Initial seed: music tracked, event stream filtered out
        assertEqual(control.handlerCount, 2, 'Should connect stream-added and stream-removed on control');
        assertEqual(music.handlerCount, 5, 'Should connect 5 notify signals on tracked stream');
        assertEqual(eventSound.handlerCount, 0, 'Event streams must never be tracked');

        let snap = appTracker.getSnapshot();
        assertEqual(snap.appStreams.length, 1);
        assertEqual(snap.appStreams[0].id, 101);
        assertEqual(snap.appStreams[0].percentage, 50);

        // Adding a new sink input emits change and tracks its signals
        const browser = new MockAppStream({
            id: 103,
            name: 'Web Browser',
            iconName: 'web-browser-symbolic',
            volume: 65536,
            muted: false,
        });
        control.registerStream(browser, {asSinkInput: true});
        control.emit('stream-added', 103);

        assertEqual(changeCount, 1);
        assertEqual(browser.handlerCount, 5);
        snap = appTracker.getSnapshot();
        assertDeepEqual(snap.appStreams.map(s => s.id), [101, 103]);

        // Adding a non-sink-input stream (e.g. hardware sink) is ignored
        const sinkStream = new MockAppStream({
            id: 104,
            name: 'Built-in Audio',
            isSinkInput: false,
        });
        control.registerStream(sinkStream, {asSinkInput: false});
        control.emit('stream-added', 104);
        assertEqual(changeCount, 1);
        assertEqual(sinkStream.handlerCount, 0);

        // Property updates on tracked stream trigger change and update snapshot
        browser.name = 'Browser Tab';
        browser.emit('notify::name');
        assertEqual(changeCount, 2);
        snap = appTracker.getSnapshot();
        assertEqual(snap.appStreams[0].name, 'Browser Tab');

        // setStreamLevel() adjusts volume, mutes at 0, and unmutes above 0
        const setRes = appTracker.setStreamLevel(101, 0.75);
        assertEqual(setRes.muted, false);
        assertEqual(music.volume, Math.round(0.75 * 65536));
        assertEqual(music.pushCount, 1);

        const muteRes = appTracker.setStreamLevel(101, 0);
        assertEqual(muteRes.muted, true);
        assertEqual(music.volume, 0);
        assertEqual(music.is_muted, true);

        // toggleStreamMute() unmutes and restores last non-zero volume (75%)
        assertEqual(appTracker.toggleStreamMute(101), true);
        assertEqual(music.is_muted, false);
        assertEqual(music.volume, Math.round(0.75 * 65536));

        // Removing a stream disposes its child ResourceTracker scope immediately
        control.unregisterStream(103);
        control.emit('stream-removed', 103);
        assertEqual(browser.handlerCount, 0, 'Removed stream must have zero remaining signal handlers');
        snap = appTracker.getSnapshot();
        assertDeepEqual(snap.appStreams.map(s => s.id), [101]);

        // Disposing parent tracker disconnects control and all remaining streams
        const countBeforeDispose = changeCount;
        tracker.dispose();
        assertEqual(control.handlerCount, 0);
        assertEqual(music.handlerCount, 0);
        assertEqual(appTracker.setStreamLevel(101, 0.5), null);
        assertEqual(appTracker.toggleStreamMute(101), false);
        music.emit('notify::volume');
        assertEqual(changeCount, countBeforeDispose);
    });
});

describe('6. Per-Application Audio Mixer - Integration & UI Contracts', () => {
    test('appMixerLogic.js, VolumeService, QuickControlsSectionView, extension.js, schema, Manager, and CSS satisfy contracts', async () => {
        const [logicSrc, volumeSrc, quickCtrlSrc, extSrc, schemaSrc, managerSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/logic/appMixerLogic.js'),
            readTextFile('extensions/island/services/volumeService.js'),
            readTextFile('extensions/island/ui/quickControlsSectionView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // Pure logic layer: zero GI/Shell imports
        assert(!logicSrc.includes('gi://'), 'appMixerLogic.js must not import gi:// modules');
        assert(!logicSrc.includes('resource:///'), 'appMixerLogic.js must not import resource:/// modules');

        // VolumeService integration
        assert(volumeSrc.includes('VolumeAppMixerTracker'), 'VolumeService must instantiate VolumeAppMixerTracker');
        assert(volumeSrc.includes('...appMixerSnapshot'), 'VolumeService._emit() must include appStreams snapshot');
        assert(volumeSrc.includes('setAppStreamLevel('), 'VolumeService must expose setAppStreamLevel()');
        assert(volumeSrc.includes('toggleAppStreamMute('), 'VolumeService must expose toggleAppStreamMute()');

        // QuickControlsSectionView UI drawer, mutual exclusion, syncing guard, and height accounting
        assert(quickCtrlSrc.includes('this._appMixerToggleBtn'), 'QuickControlsSectionView must define _appMixerToggleBtn');
        assert(quickCtrlSrc.includes('this._appMixerDrawer'), 'QuickControlsSectionView must define _appMixerDrawer');
        assert(
            quickCtrlSrc.includes("style_class: 'nomon-island-ctrl-btn nomon-island-quick-side-btn nomon-island-app-mixer-toggle-btn'") &&
            quickCtrlSrc.includes('child: this._appMixerToggleIcon'),
            'QuickControlsSectionView must render _appMixerToggleBtn with a single icon child and matching side-button classes'
        );
        const appMixerToggleCssMatch = cssSrc.match(/\.nomon-island-app-mixer-toggle-btn\s*\{([^}]*)\}/);
        assert(appMixerToggleCssMatch !== null, 'stylesheet.css must define .nomon-island-app-mixer-toggle-btn block');
        assert(
            appMixerToggleCssMatch[1].includes('min-width: 16px;') &&
            appMixerToggleCssMatch[1].includes('min-height: 16px;') &&
            appMixerToggleCssMatch[1].includes('padding: 6px;'),
            '.nomon-island-app-mixer-toggle-btn must match .nomon-island-quick-side-btn sizing (16px + 6px padding = 28px)'
        );
        const appMixerIconCssMatch = cssSrc.match(/\.nomon-island-app-mixer-toggle-icon\s*\{([^}]*)\}/);
        assert(
            appMixerIconCssMatch !== null && appMixerIconCssMatch[1].includes('icon-size: 15px;'),
            '.nomon-island-app-mixer-toggle-icon must match .nomon-island-quick-icon size (15px)'
        );
        const panDownCount = (quickCtrlSrc.match(/icon_name:\s*'pan-down-symbolic'/g) || []).length;
        assertEqual(panDownCount, 1, 'QuickControlsSectionView must render only a single pan-down-symbolic icon (for output switcher)');
        assert(quickCtrlSrc.includes('this._syncingAppStreamIds'), 'QuickControlsSectionView must guard slider feedback loops with _syncingAppStreamIds');
        assert(quickCtrlSrc.includes('_syncAppMixerRowsInPlace()'), 'QuickControlsSectionView must update app mixer rows in place on volume/mute changes');
        assert(quickCtrlSrc.includes('buildAppStreamStructureKey('), 'QuickControlsSectionView must rebuild rows only when stream structure changes');
        assert(quickCtrlSrc.includes('setAppVolumeMixerEnabled('), 'QuickControlsSectionView must expose setAppVolumeMixerEnabled()');
        assert(quickCtrlSrc.includes('collapseAppMixerDrawer('), 'QuickControlsSectionView must expose collapseAppMixerDrawer()');
        assert(quickCtrlSrc.includes('this._appMixerDrawerExpanded && this._appMixerDrawer.visible'),
            'QuickControlsSectionView.getPreferredHeight() must account for _appMixerDrawer');
        assert(
            quickCtrlSrc.includes('this._appMixerScroll = new St.ScrollView(') &&
            quickCtrlSrc.includes('this._appMixerScroll.set_child(this._appMixerListBox)') &&
            quickCtrlSrc.includes('MAX_VISIBLE_APP_MIXER_ROWS = 5') &&
            quickCtrlSrc.includes('Math.min(MAX_VISIBLE_APP_MIXER_ROWS, this._appStreams.length)'),
            'QuickControlsSectionView must wrap app mixer rows in a bounded 5-row vertical St.ScrollView using set_child()'
        );
        assert(
            quickCtrlSrc.includes('stream.displayName || stream.name') &&
            quickCtrlSrc.includes('nomon-island-app-mixer-pct') &&
            quickCtrlSrc.includes('nomon-island-app-mixer-pct-muted') &&
            quickCtrlSrc.includes('isActorAlive(pctLabel)'),
            'QuickControlsSectionView must render disambiguated labels and update percentage labels in place'
        );

        // Schema, extension.js, and Manager toggle
        assert(schemaSrc.includes('name="show-app-volume-mixer"'), 'gschema.xml must define show-app-volume-mixer');
        assert(extSrc.includes('onSetAppVolume:'), 'extension.js must wire onSetAppVolume');
        assert(extSrc.includes('onToggleAppMute:'), 'extension.js must wire onToggleAppMute');
        assert(extSrc.includes('onAppMixerDrawerChanged:'), 'extension.js must wire onAppMixerDrawerChanged');
        assert(extSrc.includes("changedKey === 'show-app-volume-mixer'"), 'extension.js must listen for show-app-volume-mixer changes');
        assert(managerSrc.includes("key: 'show-app-volume-mixer'"), 'islandSettingsPage.js must add show-app-volume-mixer switch row');

        // Dark, light, and high-contrast CSS rules
        for (const selector of [
            '.nomon-island-app-mixer-toggle-btn',
            '.nomon-island-app-mixer-drawer',
            '.nomon-island-app-mixer-scroll',
            '.nomon-island-app-mixer-list',
            '.nomon-island-app-mixer-row',
            '.nomon-island-app-mixer-pct',
            '.nomon-island-app-mixer-pct-muted',
            '.nomon-island-app-mixer-mute-btn',
            '.nomon-island-slider.nomon-island-app-mixer-slider',
            '.nomon-island-theme-light .nomon-island-app-mixer-row',
            '.nomon-island-theme-light .nomon-island-app-mixer-pct',
            '.nomon-island-theme-high-contrast .nomon-island-app-mixer-row',
            '.nomon-island-theme-high-contrast .nomon-island-app-mixer-pct',
            '.nomon-island-theme-light.nomon-island-theme-high-contrast .nomon-island-app-mixer-row',
            '.nomon-island-theme-light.nomon-island-theme-high-contrast .nomon-island-app-mixer-pct',
        ]) {
            assert(cssSrc.includes(selector), `stylesheet.css must define ${selector}`);
        }
    });
});

// Allow running this file standalone via `gjs -m tests/audioSwitcherAndQuickActions.test.js`
if (System.programInvocationName?.endsWith('audioSwitcherAndQuickActions.test.js')) {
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
