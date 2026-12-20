/**
 * tests/waveCPillSettings.test.js
 *
 * Unit and architectural contract tests for Wave C
 * (Pill Customization & Settings Consolidation):
 * - PillSettingsCoordinator bidirectional sync (pill-items <-> show-workspace-indicator / show-system-stats)
 * - Re-entrancy safety, slot-limit preservation, and ResourceTracker / destroy() cleanup
 * - Pure strip drop-target hit-testing helper (evaluateStripDropTarget)
 * - Single-source-of-truth pill item labels in prefs.js
 * - PillDragController extraction from PillEditorView
 * - Shared WorkspaceIndicatorWidget adoption in CompactView and MicroCapsuleView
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
import {
    DEFAULT_PILL_ITEMS,
    evaluateStripDropTarget,
} from '../extensions/island/logic/pillCustomizationLogic.js';
import {PillSettingsCoordinator} from '../extensions/island/services/pillSettingsCoordinator.js';

class MockSettings {
    constructor(initial = {}) {
        this._values = {
            'pill-items': [...DEFAULT_PILL_ITEMS],
            'show-workspace-indicator': true,
            'show-system-stats': false,
            ...initial,
        };
        this._nextId = 1;
        this._handlers = new Map();
        this.writeCounts = {
            'pill-items': 0,
            'show-workspace-indicator': 0,
            'show-system-stats': 0,
        };
    }

    get_strv(key) {
        return [...(this._values[key] ?? [])];
    }

    set_strv(key, value) {
        this._values[key] = [...value];
        this.writeCounts[key] = (this.writeCounts[key] ?? 0) + 1;
        this.emit(`changed::${key}`, key);
    }

    get_boolean(key) {
        return Boolean(this._values[key]);
    }

    set_boolean(key, value) {
        this._values[key] = Boolean(value);
        this.writeCounts[key] = (this.writeCounts[key] ?? 0) + 1;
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

    get activeHandlerCount() {
        return this._handlers.size;
    }

    emit(signal, ...args) {
        for (const entry of [...this._handlers.values()]) {
            if (entry.signal === signal)
                entry.callback(this, ...args);
        }
    }
}

describe('Wave C - PillSettingsCoordinator Bidirectional Sync & Re-entrancy Safety', () => {
    test('reads sanitized pill-items and computes workspace indicator visibility cleanly', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings({
            'pill-items': [' clock ', 'bogus', 'clock', 'workspace'],
            'show-workspace-indicator': true,
            'show-system-stats': false,
        });

        const coordinator = new PillSettingsCoordinator(tracker, settings);
        assertDeepEqual(coordinator.getItems(), ['clock', 'workspace']);
        assertEqual(coordinator.isWorkspaceIndicatorVisible(), true);

        settings._values['show-workspace-indicator'] = false;
        assertEqual(coordinator.isWorkspaceIndicatorVisible(), false);

        coordinator.destroy();
        tracker.dispose();
    });

    test('setItems() and resetItems() sync legacy flags atomically without re-entrant loops', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings();
        const notifications = [];

        const coordinator = new PillSettingsCoordinator(tracker, settings, {
            onChange: payload => notifications.push(payload),
        });

        // Remove workspace, add stats -> single atomic sync, single notification
        const updated = coordinator.setItems(['clock', 'battery', 'stats']);
        assertDeepEqual(updated, ['clock', 'battery', 'stats']);
        assertDeepEqual(settings.get_strv('pill-items'), ['clock', 'battery', 'stats']);
        assertEqual(settings.get_boolean('show-workspace-indicator'), false);
        assertEqual(settings.get_boolean('show-system-stats'), true);
        assertEqual(settings.writeCounts['pill-items'], 1);
        assertEqual(settings.writeCounts['show-workspace-indicator'], 1);
        assertEqual(settings.writeCounts['show-system-stats'], 1);
        assertEqual(notifications.length, 1);
        assertDeepEqual(notifications[0].items, ['clock', 'battery', 'stats']);
        assertEqual(notifications[0].showWorkspaceIndicator, false);
        assertEqual(notifications[0].showSystemStats, true);
        assertEqual(notifications[0].source, 'editor');

        // Calling setItems() with identical items is a no-op (no redundant writes or notifications)
        coordinator.setItems(['clock', 'battery', 'stats']);
        assertEqual(settings.writeCounts['pill-items'], 1);
        assertEqual(notifications.length, 1);

        // resetItems() restores DEFAULT_PILL_ITEMS and legacy flags once
        const defaults = coordinator.resetItems();
        assertDeepEqual(defaults, [...DEFAULT_PILL_ITEMS]);
        assertDeepEqual(settings.get_strv('pill-items'), [...DEFAULT_PILL_ITEMS]);
        assertEqual(settings.get_boolean('show-workspace-indicator'), true);
        assertEqual(settings.get_boolean('show-system-stats'), false);
        assertEqual(settings.writeCounts['pill-items'], 2);
        assertEqual(settings.writeCounts['show-workspace-indicator'], 2);
        assertEqual(settings.writeCounts['show-system-stats'], 2);
        assertEqual(notifications.length, 2);
        assertEqual(notifications[1].source, 'reset');

        coordinator.destroy();
        tracker.dispose();
    });

    test('external changed::pill-items syncs show-workspace-indicator and show-system-stats once', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings();
        const notifications = [];

        const coordinator = new PillSettingsCoordinator(tracker, settings, {
            onChange: payload => notifications.push(payload),
        });

        // Simulate external gsettings write (e.g. prefs or CLI)
        settings.set_strv('pill-items', ['clock', 'stats']);

        assertEqual(settings.get_boolean('show-workspace-indicator'), false);
        assertEqual(settings.get_boolean('show-system-stats'), true);
        // Only the external write to pill-items + 1 write per changed legacy flag (no feedback loop)
        assertEqual(settings.writeCounts['pill-items'], 1);
        assertEqual(settings.writeCounts['show-workspace-indicator'], 1);
        assertEqual(settings.writeCounts['show-system-stats'], 1);
        assertEqual(notifications.length, 1);
        assertDeepEqual(notifications[0].items, ['clock', 'stats']);
        assertEqual(notifications[0].showWorkspaceIndicator, false);
        assertEqual(notifications[0].showSystemStats, true);

        coordinator.destroy();
        tracker.dispose();
    });

    test('external legacy boolean toggles update pill-items cleanly without feedback loops', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings();
        const notifications = [];

        const coordinator = new PillSettingsCoordinator(tracker, settings, {
            onChange: payload => notifications.push(payload),
        });

        // 1. Toggle show-system-stats ON -> appends 'stats'
        settings.set_boolean('show-system-stats', true);
        assertDeepEqual(settings.get_strv('pill-items'), [...DEFAULT_PILL_ITEMS, 'stats']);
        assertEqual(settings.writeCounts['pill-items'], 1);
        assertEqual(settings.writeCounts['show-system-stats'], 1);
        assertEqual(notifications.length, 1);

        // 2. Toggle show-workspace-indicator OFF -> removes 'workspace'
        settings.set_boolean('show-workspace-indicator', false);
        assertDeepEqual(settings.get_strv('pill-items'), ['media', 'clock', 'notifications', 'battery', 'stats']);
        assertEqual(settings.writeCounts['pill-items'], 2);
        assertEqual(settings.writeCounts['show-workspace-indicator'], 1);
        assertEqual(notifications.length, 2);
        assertEqual(notifications[1].showWorkspaceIndicator, false);

        // 3. Toggle show-workspace-indicator ON -> prepends 'workspace' at index 0
        settings.set_boolean('show-workspace-indicator', true);
        assertDeepEqual(settings.get_strv('pill-items'), ['workspace', 'media', 'clock', 'notifications', 'battery', 'stats']);
        assertEqual(settings.writeCounts['pill-items'], 3);
        assertEqual(notifications.length, 3);
        assertEqual(notifications[2].showWorkspaceIndicator, true);

        // 4. Toggle show-system-stats OFF -> removes 'stats'
        settings.set_boolean('show-system-stats', false);
        assertDeepEqual(settings.get_strv('pill-items'), [...DEFAULT_PILL_ITEMS]);
        assertEqual(settings.writeCounts['pill-items'], 4);
        assertEqual(notifications.length, 4);

        coordinator.destroy();
        tracker.dispose();
    });

    test('respects MAX_PILL_ITEMS when legacy toggle is enabled on a full pill without silent desync', () => {
        const tracker = new ResourceTracker();
        const fullWithoutStats = ['workspace', 'media', 'clock', 'notifications', 'battery', 'volume'];
        const settings = new MockSettings({
            'pill-items': fullWithoutStats,
            'show-workspace-indicator': true,
            'show-system-stats': false,
        });
        const notifications = [];

        const coordinator = new PillSettingsCoordinator(tracker, settings, {
            onChange: payload => notifications.push(payload),
        });

        settings.set_boolean('show-system-stats', true);
        assertDeepEqual(settings.get_strv('pill-items'), fullWithoutStats);
        assertEqual(settings.writeCounts['pill-items'], 0);
        assertEqual(settings.get_boolean('show-system-stats'), false,
            'show-system-stats must revert to false when blocked by MAX_PILL_ITEMS cap');
        assertEqual(notifications.length, 1);
        assertEqual(notifications[0].showSystemStats, false);

        coordinator.destroy();
        tracker.dispose();
    });

    test('respects MIN_PILL_ITEMS when legacy toggle disables the sole remaining pill item without silent desync', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings({
            'pill-items': ['workspace'],
            'show-workspace-indicator': true,
            'show-system-stats': false,
        });
        const notifications = [];

        const coordinator = new PillSettingsCoordinator(tracker, settings, {
            onChange: payload => notifications.push(payload),
        });

        settings.set_boolean('show-workspace-indicator', false);
        assertDeepEqual(settings.get_strv('pill-items'), ['workspace']);
        assertEqual(settings.writeCounts['pill-items'], 0);
        assertEqual(settings.get_boolean('show-workspace-indicator'), true,
            'show-workspace-indicator must revert to true when blocked by MIN_PILL_ITEMS floor');
        assertEqual(notifications.length, 1);
        assertEqual(notifications[0].showWorkspaceIndicator, true);

        coordinator.destroy();
        tracker.dispose();
    });

    test('destroy() and parent ResourceTracker.dispose() disconnect all GSettings signals', () => {
        const tracker1 = new ResourceTracker();
        const settings1 = new MockSettings();
        let calls1 = 0;

        const coord1 = new PillSettingsCoordinator(tracker1, settings1, {
            onChange: () => {
                calls1 += 1;
            },
        });
        assertEqual(settings1.activeHandlerCount, 3);
        coord1.destroy();
        coord1.destroy(); // idempotent
        assertEqual(settings1.activeHandlerCount, 0);

        settings1.set_boolean('show-system-stats', true);
        assertEqual(calls1, 0);
        tracker1.dispose();

        // Disposing parent tracker also tears down coordinator signals
        const tracker2 = new ResourceTracker();
        const settings2 = new MockSettings();
        let calls2 = 0;

        new PillSettingsCoordinator(tracker2, settings2, {
            onChange: () => {
                calls2 += 1;
            },
        });
        assertEqual(settings2.activeHandlerCount, 3);
        tracker2.dispose();
        assertEqual(settings2.activeHandlerCount, 0);

        settings2.set_strv('pill-items', ['clock']);
        assertEqual(calls2, 0);
    });
});

describe('Wave C - Pure Strip Drop Target Helper (evaluateStripDropTarget)', () => {
    const slotRects = [
        {left: 100, width: 40}, // midpoint 120
        {left: 146, width: 40}, // midpoint 166
        {left: 192, width: 40}, // midpoint 212
    ];

    test('computes in-band insertion slots, above-strip cancel, and below-strip removal', () => {
        // Inside vertical band (stripY=200, stripH=32, margin=28 -> [172..260])
        assertDeepEqual(
            evaluateStripDropTarget({
                pointerX: 110,
                pointerY: 215,
                stripY: 200,
                stripH: 32,
                slotRects,
                verticalMargin: 28,
            }),
            {inStripBand: true, dropSlot: 0, dropOutsideStrip: false}
        );

        assertDeepEqual(
            evaluateStripDropTarget({
                pointerX: 170,
                pointerY: 172,
                stripY: 200,
                stripH: 32,
                slotRects,
                verticalMargin: 28,
            }),
            {inStripBand: true, dropSlot: 2, dropOutsideStrip: false}
        );

        // Above vertical band -> cancel (not dropOutsideStrip)
        assertDeepEqual(
            evaluateStripDropTarget({
                pointerX: 150,
                pointerY: 171,
                stripY: 200,
                stripH: 32,
                slotRects,
                verticalMargin: 28,
            }),
            {inStripBand: false, dropSlot: -1, dropOutsideStrip: false}
        );

        // Below vertical band -> dropOutsideStrip = true (removes active chip)
        assertDeepEqual(
            evaluateStripDropTarget({
                pointerX: 150,
                pointerY: 261,
                stripY: 200,
                stripH: 32,
                slotRects,
                verticalMargin: 28,
            }),
            {inStripBand: false, dropSlot: -1, dropOutsideStrip: true}
        );

        // Invalid inputs fail safely
        assertDeepEqual(
            evaluateStripDropTarget({pointerX: NaN, pointerY: 200, stripY: 200, stripH: 32, slotRects}),
            {inStripBand: false, dropSlot: -1, dropOutsideStrip: false}
        );
    });
});

describe('Wave C - Architecture, Single-Source-of-Truth & Modularity Contracts', () => {
    test('pillCustomizationLogic.js lives in pure logic/ layer and prefs.js removes duplicate PILL_ITEM_LABELS', async () => {
        const legacyFile = Gio.File.new_for_path('extensions/island/ui/pillCustomizationLogic.js');
        assertEqual(legacyFile.query_exists(null), false);

        const [logicSrc, prefsSrc] = await Promise.all([
            readTextFile('extensions/island/logic/pillCustomizationLogic.js'),
            readTextFile('extensions/island/prefs.js'),
        ]);

        assert(!/from\s+['"]gi:\/\//.test(logicSrc), 'logic/pillCustomizationLogic.js must not import gi://');
        assert(!/from\s+['"]\.\.\/ui\//.test(logicSrc), 'logic/pillCustomizationLogic.js must not import ../ui/');
        assert(!/from\s+['"]\.\.\/services\//.test(logicSrc), 'logic/pillCustomizationLogic.js must not import ../services/');

        assert(!prefsSrc.includes('PILL_ITEM_LABELS'), 'prefs.js must not duplicate PILL_ITEM_LABELS');
        assert(
            prefsSrc.includes("from './logic/pillCustomizationLogic.js'"),
            'prefs.js must import canonical pill item metadata from ./logic/pillCustomizationLogic.js'
        );
        assert(!prefsSrc.includes('gi://St') && !prefsSrc.includes('gi://Clutter'),
            'prefs.js must remain free of GNOME Shell St/Clutter imports');
        assert(prefsSrc.includes('_bindPillToggleConstraints('),
            'prefs.js must synchronize show-workspace-indicator and show-system-stats with pill-items constraints');
        assert(prefsSrc.includes('canAddPillItem(') && prefsSrc.includes('canRemovePillItem('),
            'prefs.js must enforce 6-item cap and 1-item floor sensitivity on pill toggle switches');
        assert(
            /settings\.bind\(\s*'micro-pill-mode',\s*expandOnHoverRow,\s*'sensitive',\s*Gio\.SettingsBindFlags\.GET\s*\|\s*Gio\.SettingsBindFlags\.INVERT_BOOLEAN\s*\)/.test(prefsSrc),
            'prefs.js must dim expand-on-hover when micro-pill-mode is active'
        );
        assert(
            /settings\.bind\(\s*'top-hugging-mode',\s*compactHeightRow,\s*'sensitive',\s*Gio\.SettingsBindFlags\.GET\s*\|\s*Gio\.SettingsBindFlags\.INVERT_BOOLEAN\s*\)/.test(prefsSrc),
            'prefs.js must dim compact-height when top-hugging-mode is active'
        );
        assert(
            prefsSrc.includes('When disabled, scrolling adjusts system volume.'),
            'prefs.js must clarify scroll-wheel fallback to volume control in workspace-scroll-switch subtitle'
        );
    });

    test('PillDragController and WorkspaceIndicatorWidget extract duplicated mechanics cleanly', async () => {
        const [dragSrc, editorSrc, wsWidgetSrc, compactSrc, microSrc, coordSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/ui/pillDragController.js'),
            readTextFile('extensions/island/ui/pillEditorView.js'),
            readTextFile('extensions/island/ui/workspaceIndicatorWidget.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/microCapsuleView.js'),
            readTextFile('extensions/island/services/pillSettingsCoordinator.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        // PillDragController & PillEditorView separation
        assert(dragSrc.includes('export class PillDragController'), 'pillDragController.js must export PillDragController');
        assert(dragSrc.includes('getScaleFactor('), 'PillDragController must import and use getScaleFactor() from viewUtils.js');
        assert(dragSrc.includes('isObjectDisposed('), 'PillDragController must guard actors with isObjectDisposed()');
        assert(dragSrc.includes('this._tracker.createScope()'), 'PillDragController must scope drag sessions via ResourceTracker');
        assert(!dragSrc.includes('event.get_source('), 'PillDragController must not use event.get_source()');
        assert(editorSrc.includes('new PillDragController('), 'PillEditorView must delegate drag-and-drop to PillDragController');
        assert(!editorSrc.includes('_handleDragStageEvent'), 'PillEditorView must not inline drag stage event handling');

        // Shared WorkspaceIndicatorWidget in CompactView and MicroCapsuleView
        assert(wsWidgetSrc.includes('export class WorkspaceIndicatorWidget'),
            'workspaceIndicatorWidget.js must export WorkspaceIndicatorWidget');
        assert(wsWidgetSrc.includes('computeCompactDotWindow('),
            'WorkspaceIndicatorWidget must compute sliding dot window via computeCompactDotWindow()');
        assert(wsWidgetSrc.includes('Pango.EllipsizeMode.NONE'),
            'WorkspaceIndicatorWidget must disable ellipsization on workspace number label');
        assert(compactSrc.includes('new WorkspaceIndicatorWidget('),
            'CompactView must reuse WorkspaceIndicatorWidget');
        assert(microSrc.includes('new WorkspaceIndicatorWidget('),
            'MicroCapsuleView must reuse WorkspaceIndicatorWidget');

        // PillSettingsCoordinator wiring in extension.js
        assert(coordSrc.includes('export class PillSettingsCoordinator'),
            'pillSettingsCoordinator.js must export PillSettingsCoordinator');
        assert(!coordSrc.includes('../ui/'), 'PillSettingsCoordinator must respect services/ layering (no ../ui/ imports)');
        assert(coordSrc.includes('_withSyncGuard('), 'PillSettingsCoordinator must guard re-entrant writes');
        assert(extSrc.includes('new PillSettingsCoordinator('), 'extension.js must wire PillSettingsCoordinator');
        assert(!extSrc.includes('persistPillItems'), 'extension.js must remove duplicated persistPillItems helper');
    });
});

// Allow running this file standalone via `gjs -m tests/waveCPillSettings.test.js`
if (System.programInvocationName?.endsWith('waveCPillSettings.test.js')) {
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
