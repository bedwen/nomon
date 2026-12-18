/**
 * tests/waveAArchitecture.test.js
 *
 * Unit and architectural contract tests for Wave A (Foundation & DRY):
 * - Pure extensions/island/logic/ layer and unidirectional dependency boundaries
 * - Shared extensions/island/ui/viewUtils.js adoption across UI views
 * - Unified D-Bus proxy creation via shared/async.js createDbusProxy()
 * - Single-owner SystemStatsService show-system-stats sync() coordination
 * - Removal of unused dead exports in volumeLogic.js and pillCustomizationLogic.js
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {
    assert,
    assertEqual,
    describe,
    runSuites,
    test,
} from './harness.js';
import {listDirectory, readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {watchSettings} from '../shared/settings.js';
import * as volumeLogic from '../extensions/island/services/volumeLogic.js';
import * as pillCustomizationLogic from '../extensions/island/logic/pillCustomizationLogic.js';

class MockSettings {
    constructor(initial = {}) {
        this._values = {...initial};
        this._nextId = 1;
        this._handlers = new Map();
    }

    get_boolean(key) {
        return Boolean(this._values[key]);
    }

    get_int(key) {
        return Number(this._values[key] ?? 0);
    }

    set_boolean(key, value) {
        this._values[key] = Boolean(value);
        this.emit(`changed::${key}`, key);
    }

    set_int(key, value) {
        this._values[key] = Number(value);
        this.emit(`changed::${key}`, key);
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
        for (const entry of [...this._handlers.values()]) {
            if (entry.signal === signal)
                entry.callback(this, ...args);
        }
    }
}

describe('Wave A - SystemStatsService show-system-stats Single-Owner Sync', () => {
    test('toggling show-system-stats invokes sync() and _emit() exactly once', async () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings({
            'show-system-stats': false,
            'stats-show-temperature': false,
            'stats-update-interval': 3,
        });

        let syncCalls = 0;
        let emitCalls = 0;
        let pillSyncCalls = 0;

        // Mirrors SystemStatsService's own changed::show-system-stats ownership
        const statsService = {
            sync() {
                syncCalls += 1;
                this._emit();
            },
            _emit() {
                emitCalls += 1;
            },
        };
        tracker.connect(settings, 'changed::show-system-stats', () => {
            statsService.sync();
        });

        // Mirrors extension.js watchSettings coordination (skips duplicate sync on show-system-stats)
        watchSettings(
            tracker,
            settings,
            ['show-system-stats', 'stats-show-temperature', 'stats-update-interval'],
            changedKey => {
                if (changedKey === 'show-system-stats') {
                    pillSyncCalls += 1;
                    return;
                }
                statsService.sync();
            },
            {immediate: true}
        );

        // Initial immediate sync runs once
        assertEqual(syncCalls, 1);
        assertEqual(emitCalls, 1);
        assertEqual(pillSyncCalls, 0);

        // Toggling show-system-stats ON must call sync()/_emit() exactly once
        settings.set_boolean('show-system-stats', true);
        assertEqual(syncCalls, 2);
        assertEqual(emitCalls, 2);
        assertEqual(pillSyncCalls, 1);

        // Toggling show-system-stats OFF must call sync()/_emit() exactly once
        settings.set_boolean('show-system-stats', false);
        assertEqual(syncCalls, 3);
        assertEqual(emitCalls, 3);
        assertEqual(pillSyncCalls, 2);

        // Other stats settings still trigger sync() once
        settings.set_boolean('stats-show-temperature', true);
        assertEqual(syncCalls, 4);
        assertEqual(emitCalls, 4);

        settings.set_int('stats-update-interval', 5);
        assertEqual(syncCalls, 5);
        assertEqual(emitCalls, 5);

        tracker.dispose();

        // Verify source contract in extension.js and systemStatsService.js
        const [extSrc, statsSrc] = await Promise.all([
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/services/systemStatsService.js'),
        ]);
        assert(
            statsSrc.includes("'changed::show-system-stats'"),
            'SystemStatsService must remain the single owner of changed::show-system-stats'
        );
        assert(
            extSrc.includes("if (changedKey === 'show-system-stats')") &&
            extSrc.includes('return;\n                }\n                statsService.sync();'),
            'extension.js must return early on show-system-stats so statsService.sync() is not called twice'
        );
    });
});

describe('Wave A - Unidirectional Layering, DRY ViewUtils, D-Bus Proxy & Dead Exports', () => {
    test('logic/ is pure, services/ never imports ui/, ui/ never imports services/, and motionLogic.js is removed', async () => {
        const motionLogicFile = Gio.File.new_for_path('extensions/island/ui/motionLogic.js');
        assertEqual(motionLogicFile.query_exists(null), false);

        const [logicFiles, serviceFiles, uiFiles] = await Promise.all([
            listDirectory('extensions/island/logic'),
            listDirectory('extensions/island/services'),
            listDirectory('extensions/island/ui'),
        ]);

        for (const name of logicFiles.filter(f => f.endsWith('.js'))) {
            const src = await readTextFile(`extensions/island/logic/${name}`);
            assert(!/from\s+['"]gi:\/\//.test(src), `logic/${name} must not import gi://`);
            assert(!/from\s+['"]\.\.\/ui\//.test(src), `logic/${name} must not import ../ui/`);
            assert(!/from\s+['"]\.\.\/services\//.test(src), `logic/${name} must not import ../services/`);
        }

        for (const name of serviceFiles.filter(f => f.endsWith('.js'))) {
            const src = await readTextFile(`extensions/island/services/${name}`);
            assert(!/from\s+['"]\.\.\/ui\//.test(src), `services/${name} must not import ../ui/`);
        }

        for (const name of uiFiles.filter(f => f.endsWith('.js'))) {
            const src = await readTextFile(`extensions/island/ui/${name}`);
            assert(!/from\s+['"]\.\.\/services\//.test(src), `ui/${name} must not import ../services/`);
        }
    });

    test('UI views reuse extensions/island/ui/viewUtils.js helpers', async () => {
        const viewUtilsSrc = await readTextFile('extensions/island/ui/viewUtils.js');
        assert(viewUtilsSrc.includes('export function getScaleFactor('), 'viewUtils.js must export getScaleFactor');
        assert(viewUtilsSrc.includes('export function isActorAlive('), 'viewUtils.js must export isActorAlive');
        assert(viewUtilsSrc.includes('export function measurePreferredHeight('), 'viewUtils.js must export measurePreferredHeight');

        const views = [
            'compactView.js',
            'expandedView.js',
            'islandShell.js',
            'mediaCardView.js',
            'microCapsuleView.js',
            'miniQuickActionsView.js',
            'notificationBannerView.js',
            'notificationsSectionView.js',
            'pillDragController.js',
            'pillEditorView.js',
            'quickControlsSectionView.js',
            'workspaceIndicatorWidget.js',
            'workspaceSectionView.js',
        ];

        for (const view of views) {
            const src = await readTextFile(`extensions/island/ui/${view}`);
            assert(src.includes("from './viewUtils.js'"), `ui/${view} must import shared helpers from ./viewUtils.js`);
            assert(!src.includes('function getScaleFactor('), `ui/${view} must not duplicate getScaleFactor()`);
            assert(!src.includes('actor.get_preferred_height('), `ui/${view} must delegate preferred height to measurePreferredHeight()`);
        }
    });

    test('batteryService.js and tools/manager.js unify D-Bus proxy creation on shared/async.js createDbusProxy()', async () => {
        const [batterySrc, managerSrc] = await Promise.all([
            readTextFile('extensions/island/services/batteryService.js'),
            readTextFile('tools/manager.js'),
        ]);

        assert(batterySrc.includes("import {createDbusProxy} from '../lib/shared/async.js';"),
            'batteryService.js must import createDbusProxy from ../lib/shared/async.js');
        assert(batterySrc.includes('createDbusProxy('),
            'batteryService.js must call createDbusProxy()');
        assert(!batterySrc.includes('Gio.DBusProxy.new_for_bus'),
            'batteryService.js must not call Gio.DBusProxy.new_for_bus directly');

        assert(managerSrc.includes('createDbusProxy'),
            'tools/manager.js must import and call createDbusProxy from ../shared/async.js');
        assert(!managerSrc.includes('createBusProxyAsync'),
            'tools/manager.js must remove custom createBusProxyAsync() wrapper');
        assert(!managerSrc.includes('Gio.DBusProxy.new_for_bus'),
            'tools/manager.js must not call Gio.DBusProxy.new_for_bus directly');
    });

    test('dead exports are removed from volumeLogic.js and pillCustomizationLogic.js', () => {
        assertEqual('QUICK_SETTINGS_POLL_INTERVAL_MS' in volumeLogic, false);
        assertEqual('QUICK_SETTINGS_MAX_WAIT_ATTEMPTS' in volumeLogic, false);
        assertEqual('PILL_ITEM_MAP' in pillCustomizationLogic, false);
    });
});

// Allow running this file standalone via `gjs -m tests/waveAArchitecture.test.js`
if (System.programInvocationName?.endsWith('waveAArchitecture.test.js')) {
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
