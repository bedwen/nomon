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
    COLOR_PLUGINS_SCHEMA,
    NIGHT_LIGHT_ENABLED_KEY,
    NightLightService,
} from '../extensions/island/services/nightLightService.js';
import {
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
