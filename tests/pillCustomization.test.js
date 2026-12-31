/**
 * tests/pillCustomization.test.js
 *
 * Zero-dependency GJS unit and integration-contract tests covering:
 * 1. Pill item registry, default layout, and GSettings sanitization
 * 2. Slot limits (MIN_PILL_ITEMS / MAX_PILL_ITEMS) and add/remove/move/insertOrMove
 * 3. Pointer drag-and-drop insertion slot hit-testing math
 * 4. Legacy boolean flag synchronization (show-workspace-indicator / show-system-stats)
 * 5. Edit Mode UI, drag-and-drop, accessibility, lifecycle, and GNOME Shell 50 contracts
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
import {
    DEFAULT_PILL_ITEMS,
    MAX_PILL_ITEMS,
    MIN_PILL_ITEMS,
    PILL_ITEM_DEFINITIONS,
    addPillItem,
    applyLegacyToggleToPillItems,
    arePillItemListsEqual,
    canAddPillItem,
    canRemovePillItem,
    computeDropInsertionIndex,
    getAllPillItemDefinitions,
    getAvailablePillItems,
    getPillItemDefinition,
    insertOrMovePillItem,
    movePillItem,
    removePillItem,
    sanitizePillItems,
} from '../extensions/island/logic/pillCustomizationLogic.js';

describe('ui/pillCustomizationLogic.js - Registry & Sanitization', () => {
    test('exposes complete pill item registry and safe default layout', () => {
        assertEqual(MIN_PILL_ITEMS, 1);
        assertEqual(MAX_PILL_ITEMS, 6);
        assert(PILL_ITEM_DEFINITIONS.length >= 8, 'Registry should provide rich compact pill modules');
        assertDeepEqual([...DEFAULT_PILL_ITEMS], [
            'workspace',
            'media',
            'clock',
            'notifications',
            'battery',
        ]);

        const all = getAllPillItemDefinitions();
        const ids = new Set(all.map(d => d.id));
        assertEqual(ids.size, all.length, 'Every registered pill item ID must be unique');

        for (const def of all) {
            assert(typeof def.id === 'string' && def.id.length > 0, 'Item must have non-empty id');
            assert(typeof def.label === 'string' && def.label.length > 0, 'Item must have label');
            assert(typeof def.shortLabel === 'string' && def.shortLabel.length > 0, 'Item must have shortLabel');
            assert(typeof def.iconName === 'string' && def.iconName.endsWith('-symbolic'),
                `Item ${def.id} must use a symbolic icon`);
            assertEqual(getPillItemDefinition(def.id), def);
        }

        assertEqual(getPillItemDefinition('nonexistent'), null);
        assertEqual(getPillItemDefinition(null), null);
    });

    test('sanitizePillItems() strips unknown/duplicate entries, caps at MAX_PILL_ITEMS, and falls back safely', () => {
        assertDeepEqual(sanitizePillItems(null), [...DEFAULT_PILL_ITEMS]);
        assertDeepEqual(sanitizePillItems(undefined), [...DEFAULT_PILL_ITEMS]);
        assertDeepEqual(sanitizePillItems('clock'), [...DEFAULT_PILL_ITEMS]);
        assertDeepEqual(sanitizePillItems([]), [...DEFAULT_PILL_ITEMS]);
        assertDeepEqual(sanitizePillItems(['unknown', '', 42]), [...DEFAULT_PILL_ITEMS]);

        assertDeepEqual(
            sanitizePillItems([' clock ', 'volume', 'clock', 'bogus', 'dnd']),
            ['clock', 'volume', 'dnd']
        );

        // Caps strictly at MAX_PILL_ITEMS (6)
        assertDeepEqual(
            sanitizePillItems([
                'workspace',
                'media',
                'clock',
                'notifications',
                'battery',
                'volume',
                'dnd',
                'settings',
            ]),
            ['workspace', 'media', 'clock', 'notifications', 'battery', 'volume']
        );

        assertEqual(arePillItemListsEqual(['clock', 'dnd'], ['clock', 'dnd']), true);
        assertEqual(arePillItemListsEqual(['clock', 'dnd'], ['dnd', 'clock']), false);
        assertEqual(arePillItemListsEqual(['clock'], ['clock', 'dnd']), false);
    });

    test('getAvailablePillItems() returns only items not currently active in pill', () => {
        const available = getAvailablePillItems(['workspace', 'clock']);
        const ids = available.map(d => d.id);
        assert(!ids.includes('workspace'), 'Active workspace item must not appear in available picker');
        assert(!ids.includes('clock'), 'Active clock item must not appear in available picker');
        assert(ids.includes('volume'), 'Inactive volume item should appear in available picker');
        assert(ids.includes('dnd'), 'Inactive dnd item should appear in available picker');
        assert(ids.includes('settings'), 'Inactive settings item should appear in available picker');
    });
});

describe('ui/pillCustomizationLogic.js - Add, Remove, Reorder, Insert & Slot Limits', () => {
    test('enforces MIN_PILL_ITEMS and MAX_PILL_ITEMS on add and remove', () => {
        // Cannot remove the last remaining item
        assertDeepEqual(canRemovePillItem(['clock'], 'clock'), {allowed: false, reason: 'minimum'});
        const minRes = removePillItem(['clock'], 'clock');
        assertEqual(minRes.changed, false);
        assertEqual(minRes.reason, 'minimum');
        assertDeepEqual(minRes.items, ['clock']);

        // Cannot remove missing item
        const missingRes = removePillItem(['clock', 'battery'], 'dnd');
        assertEqual(missingRes.changed, false);
        assertEqual(missingRes.reason, 'missing');

        // Normal removal succeeds
        const okRemove = removePillItem(['workspace', 'clock', 'battery'], 'clock');
        assertEqual(okRemove.changed, true);
        assertDeepEqual(okRemove.items, ['workspace', 'battery']);

        // Cannot add duplicate or invalid item
        assertDeepEqual(canAddPillItem(['clock'], 'clock'), {allowed: false, reason: 'duplicate'});
        assertDeepEqual(canAddPillItem(['clock'], 'bogus'), {allowed: false, reason: 'invalid'});

        // Add at specific index and append
        const insertMid = addPillItem(['workspace', 'clock'], 'volume', 1);
        assertEqual(insertMid.changed, true);
        assertDeepEqual(insertMid.items, ['workspace', 'volume', 'clock']);

        const appendEnd = addPillItem(['workspace', 'clock'], 'dnd');
        assertEqual(appendEnd.changed, true);
        assertDeepEqual(appendEnd.items, ['workspace', 'clock', 'dnd']);

        // Cannot exceed MAX_PILL_ITEMS (6)
        const full = ['workspace', 'media', 'clock', 'notifications', 'battery', 'volume'];
        assertDeepEqual(canAddPillItem(full, 'dnd'), {allowed: false, reason: 'limit'});
        const overLimit = addPillItem(full, 'dnd');
        assertEqual(overLimit.changed, false);
        assertEqual(overLimit.reason, 'limit');
        assertDeepEqual(overLimit.items, full);
    });

    test('movePillItem() reorders items cleanly and ignores out-of-bounds / no-op moves', () => {
        const items = ['workspace', 'clock', 'battery', 'volume'];

        const moveRight = movePillItem(items, 0, 2);
        assertEqual(moveRight.changed, true);
        assertDeepEqual(moveRight.items, ['clock', 'battery', 'workspace', 'volume']);

        const moveLeft = movePillItem(items, 3, 1);
        assertEqual(moveLeft.changed, true);
        assertDeepEqual(moveLeft.items, ['workspace', 'volume', 'clock', 'battery']);

        const noop = movePillItem(items, 1, 1);
        assertEqual(noop.changed, false);
        assertDeepEqual(noop.items, items);

        const invalid = movePillItem(items, -1, 2);
        assertEqual(invalid.changed, false);
    });

    test('insertOrMovePillItem() handles both drag-reorder slots and picker-to-slot insertion', () => {
        const items = ['workspace', 'clock', 'battery', 'volume'];

        // Dragging first item (index 0) to slot 0 or slot 1 is a no-op
        assertEqual(insertOrMovePillItem(items, 'workspace', 0).changed, false);
        assertEqual(insertOrMovePillItem(items, 'workspace', 1).changed, false);

        // Dragging first item (index 0) to slot 2 (between clock and battery) -> index 1
        const dragRight = insertOrMovePillItem(items, 'workspace', 2);
        assertEqual(dragRight.changed, true);
        assertDeepEqual(dragRight.items, ['clock', 'workspace', 'battery', 'volume']);

        // Dragging first item (index 0) to end slot 4 -> index 3
        const dragEnd = insertOrMovePillItem(items, 'workspace', 4);
        assertEqual(dragEnd.changed, true);
        assertDeepEqual(dragEnd.items, ['clock', 'battery', 'volume', 'workspace']);

        // Dragging last item (index 3) to slot 0 -> index 0
        const dragStart = insertOrMovePillItem(items, 'volume', 0);
        assertEqual(dragStart.changed, true);
        assertDeepEqual(dragStart.items, ['volume', 'workspace', 'clock', 'battery']);

        // Dragging a new item from picker to slot 2 inserts cleanly between clock and battery
        const insertFromPicker = insertOrMovePillItem(items, 'dnd', 2);
        assertEqual(insertFromPicker.changed, true);
        assertDeepEqual(insertFromPicker.items, ['workspace', 'clock', 'dnd', 'battery', 'volume']);

        // Dragging a new item when full is rejected with reason 'limit'
        const full = ['workspace', 'media', 'clock', 'notifications', 'battery', 'volume'];
        const blocked = insertOrMovePillItem(full, 'dnd', 1);
        assertEqual(blocked.changed, false);
        assertEqual(blocked.reason, 'limit');
    });

    test('computeDropInsertionIndex() maps pointer X coordinates accurately to chip midpoints', () => {
        assertEqual(computeDropInsertionIndex(100, []), 0);
        assertEqual(computeDropInsertionIndex(NaN, [{left: 10, width: 40}]), 0);

        const rects = [
            {left: 100, width: 40}, // midpoint 120
            {left: 146, width: 50}, // midpoint 171
            {left: 202, width: 44}, // midpoint 224
        ];

        assertEqual(computeDropInsertionIndex(80, rects), 0);
        assertEqual(computeDropInsertionIndex(119, rects), 0);
        assertEqual(computeDropInsertionIndex(121, rects), 1);
        assertEqual(computeDropInsertionIndex(170, rects), 1);
        assertEqual(computeDropInsertionIndex(172, rects), 2);
        assertEqual(computeDropInsertionIndex(223, rects), 2);
        assertEqual(computeDropInsertionIndex(225, rects), 3);
        assertEqual(computeDropInsertionIndex(400, rects), 3);
    });

    test('applyLegacyToggleToPillItems() syncs workspace and stats toggles cleanly', () => {
        const base = ['workspace', 'media', 'clock', 'notifications', 'battery'];

        // Enabling stats appends 'stats' (5 -> 6, within MAX_PILL_ITEMS)
        const withStats = applyLegacyToggleToPillItems(base, 'stats', true);
        assertEqual(withStats.changed, true);
        assertDeepEqual(withStats.items, [...base, 'stats']);

        // Disabling workspace removes 'workspace'
        const withoutWs = applyLegacyToggleToPillItems(base, 'workspace', false);
        assertEqual(withoutWs.changed, true);
        assertDeepEqual(withoutWs.items, ['media', 'clock', 'notifications', 'battery']);

        // Re-enabling workspace with insertIndex 0 prepends 'workspace'
        const readdedWs = applyLegacyToggleToPillItems(withoutWs.items, 'workspace', true, 0);
        assertEqual(readdedWs.changed, true);
        assertDeepEqual(readdedWs.items, base);
    });
});

describe('Island Pill Customization - Integration, Lifecycle & Accessibility Contracts', () => {
    test('schema and prefs.js persist and reset pill-items cleanly', async () => {
        const [schemaSrc, prefsSrc, pillDialogSrc, managerSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('tools/manager/ui/pillEditorDialog.js'),
            readTextFile('tools/manager.js'),
        ]);

        assert(
            /<key name="pill-items" type="as">[\s\S]*?<default>\['workspace', 'media', 'clock', 'notifications', 'battery'\]<\/default>/.test(schemaSrc),
            'Schema must define pill-items (as) with safe default compact pill layout'
        );
        assert(prefsSrc.includes("'pill-items'") && prefsSrc.includes('onOpenPillEditor'),
            'islandSettingsPage.js must reference pill-items and delegate editing to onOpenPillEditor');
        assert(pillDialogSrc.includes("label: 'Reset'") && pillDialogSrc.includes('onResetItems'),
            'pillEditorDialog.js must provide a Reset button wired to onResetItems');
        assert(managerSrc.includes("settings.reset('pill-items')"),
            'tools/manager.js must reset pill-items when clicking Reset in PillEditorDialog');
    });

    test('expandedView.js, pillEditorView.js, compactView.js, islandShell.js, dndService.js, and extension.js satisfy GNOME Shell 50 & lifecycle contracts', async () => {
        const [expandedSrc, editorSrc, dragSrc, compactSrc, shellSrc, dndSrc, coordSrc, extSrc, cssSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/ui/expandedView.js'),
            readTextFile('extensions/island/ui/pillEditorView.js'),
            readTextFile('extensions/island/ui/pillDragController.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/services/dndService.js'),
            readTextFile('extensions/island/services/pillSettingsCoordinator.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        // ExpandedView: edit pencil button restored in header; setEditMode/crossfade remain safe
        assert(expandedSrc.includes("'document-edit-symbolic'") && expandedSrc.includes('nomon-island-edit-btn'),
            'ExpandedView header must render the Edit Mode pencil button (.nomon-island-edit-btn)');
        assert(expandedSrc.includes('setEditMode(enabled'),
            'ExpandedView must expose setEditMode()');
        assert(expandedSrc.includes('this._bodyStack') && expandedSrc.includes('this._animator.crossfadeViews('),
            'ExpandedView must crossfade between normal sections and editor section inside a BinLayout stack');
        const [managerSrc, detailSectionsSrc, pillDialogSrc] = await Promise.all([
            readTextFile('tools/manager.js'),
            readTextFile('tools/manager/ui/detailSections.js'),
            readTextFile('tools/manager/ui/pillEditorDialog.js'),
        ]);
        assert(detailSectionsSrc.includes('Customize Compact Pill') && detailSectionsSrc.includes('onOpenPillEditor'),
            'Nomon Manager detailSections must expose Customize Compact Pill row for Island');
        assert(managerSrc.includes('_handleOpenPillEditor') && managerSrc.includes('showPillEditorDialog'),
            'Nomon Manager app must wire _handleOpenPillEditor to showPillEditorDialog');
        assert(pillDialogSrc.includes('showPillEditorDialog') && pillDialogSrc.includes('movePillItem'),
            'Nomon Manager must provide Libadwaita PillEditorDialog with reorder controls');
        assert(editorSrc.includes('this._tooltip?.attach(') && editorSrc.includes('scope: this._contentScope'),
            'PillEditorView must attach hover/focus tooltips to icon-only buttons with scoped cleanup for dynamic chips');
        assert(editorSrc.includes('_selectItem(id)') && editorSrc.includes('_syncSelectionState()'),
            'PillEditorView must update chip selection in place without rebuilding the actor tree');

        // PillEditorView: drag-and-drop, ResourceTracker scopes, disposed-actor guards, no event.get_source(), compact icon-first strip chips
        assert(editorSrc.includes('this._tracker.createScope()'),
            'PillEditorView must use ResourceTracker child scopes for dynamic widgets and drag sessions');
        assert(editorSrc.includes('isObjectDisposed('),
            'PillEditorView must guard actors with isObjectDisposed()');
        assert(dragSrc.includes('evaluateStripDropTarget('),
            'PillDragController must delegate drag drop-target calculation to evaluateStripDropTarget()');
        assert(editorSrc.includes('insertOrMovePillItem('),
            'PillEditorView must commit drag reorder/insertion via insertOrMovePillItem()');
        assert(editorSrc.includes('cancelDrag()'),
            'PillEditorView must expose cancelDrag() for clean exit and teardown');
        assert(!editorSrc.includes('event.get_source('),
            'PillEditorView must not rely on event.get_source() which is NULL on Mutter 50');
        assert(editorSrc.includes('nomon-island-editor-strip-track'),
            'PillEditorView must center the active chip strip inside the ScrollView fallback');
        assert(!editorSrc.includes('nomon-island-editor-chip-content'),
            'PillEditorView must render active strip chips as compact icon-first pills without inline text labels');
        assert(editorSrc.includes('this._dropIndicatorSlot === clamped'),
            'PillEditorView._showDropIndicatorAt must no-op when the drop slot has not changed');
        assert(editorSrc.includes('indicator.destroy()'),
            'PillEditorView._handleDestroy must explicitly destroy detached _dropIndicator');
        assert(editorSrc.includes('_captureLogicalFocus()') && editorSrc.includes('_restoreLogicalFocus('),
            'PillEditorView must preserve logical keyboard focus across content rebuilds');
        assert(editorSrc.includes("'notify::allocation'"),
            'PillEditorView must invalidate cached drag strip metrics on allocation change');

        // PillDragController: cached ghost dimensions, GPU translation_x/y, cached strip metrics
        assert(dragSrc.includes('ghost.set_position(0, 0)'),
            'PillDragController must pin the drag ghost base position at (0, 0)');
        assert(dragSrc.includes('ghost.translation_x =') && dragSrc.includes('ghost.translation_y ='),
            'PillDragController must move the drag ghost via GPU-composited translation_x/translation_y');
        assert(dragSrc.includes('state.ghostWidth =') && dragSrc.includes('state.ghostHeight ='),
            'PillDragController must cache drag ghost dimensions once at drag start');
        assert(dragSrc.includes('state.stripMetrics =') && dragSrc.includes('invalidateStripMetrics()'),
            'PillDragController must cache strip chip metrics at drag start and expose invalidation');

        // CompactView: ordered pill items, quick icon buttons, interactive actor detection, volume fallback when no sink
        assert(compactSrc.includes('setPillItems(rawItems)'),
            'CompactView must expose setPillItems()');
        assert(compactSrc.includes('isInteractiveActor(actor)'),
            'CompactView must expose isInteractiveActor() for compact quick buttons');
        assert(compactSrc.includes('!btn.reactive'),
            'CompactView.isInteractiveActor() must ignore non-reactive unavailable buttons');
        assert(compactSrc.includes('updateVolume('),
            'CompactView must expose updateVolume()');
        assert(compactSrc.includes('nomon-island-pill-quick-btn-unavailable'),
            'CompactView must style unavailable volume quick button instead of hiding it');
        assert(compactSrc.includes("setVisible(this._volumeBtn, this._pillItemSet.has('volume'))"),
            'CompactView must keep user-added volume quick button visible even when no audio sink is available');
        assert(compactSrc.includes('this._volumeBtn.reactive = nextAvailable;'),
            'CompactView must disable reactivity on volume quick button when no audio sink is available');
        assert(compactSrc.includes('updateDnd('),
            'CompactView must expose updateDnd()');
        assert(!compactSrc.includes('destroy_all_children'),
            'CompactView must reuse persistent item widgets without destroy_all_children()');

        // IslandShell: Edit Mode coordination, clean exit on collapse, interactive button guard via stage.get_event_actor
        assert(shellSrc.includes('setEditMode(enabled)'),
            'IslandShell must expose setEditMode()');
        assert(shellSrc.includes('toggleEditMode()'),
            'IslandShell must expose toggleEditMode()');
        assert(shellSrc.includes('this._compactView.isInteractiveActor?.(target)'),
            'IslandShell must guard compact click-to-expand against interactive compact buttons');
        assert(shellSrc.includes('this._expandedView?.setEditMode?.(false'),
            'IslandShell must cleanly exit Edit Mode on collapse and teardown');

        // DndService & extension.js wiring
        assert(expandedSrc.includes('nomon-island-edit-btn') && expandedSrc.includes('this._editBtn'),
            'ExpandedView must render the Edit Mode pencil button (.nomon-island-edit-btn)');
        assert(expandedSrc.includes("icon_name: 'document-edit-symbolic'") &&
            expandedSrc.includes("'object-select-symbolic'"),
            'ExpandedView must switch Edit Mode button icon between pencil and checkmark');
        assert(expandedSrc.includes('nomon-island-icon-btn-active'),
            'ExpandedView must toggle active style class on Edit Mode button');
        assert(extSrc.includes('onToggleEditMode: () => shell?.toggleEditMode()'),
            'extension.js must wire onToggleEditMode to shell.toggleEditMode()');
        assert(dndSrc.includes('org.gnome.desktop.notifications'),
            'DndService must use public org.gnome.desktop.notifications schema');
        assert(extSrc.includes('PillEditorView'),
            'extension.js must instantiate PillEditorView');
        assert(extSrc.includes('DndService'),
            'extension.js must instantiate DndService');
        assert(extSrc.includes('PillSettingsCoordinator') && coordSrc.includes("'pill-items'"),
            'extension.js and PillSettingsCoordinator must read and watch pill-items in GSettings');

        // Stylesheet & visual scenario
        for (const cls of [
            '.nomon-island-icon-btn-active',
            '.nomon-island-pill-quick-btn',
            '.nomon-island-pill-quick-btn-unavailable',
            '.nomon-island-editor',
            '.nomon-island-editor-chip',
            '.nomon-island-editor-drop-indicator',
            '.nomon-island-editor-drag-ghost',
            '.nomon-island-editor-picker-item',
        ]) {
            assert(cssSrc.includes(cls), `stylesheet.css must define ${cls}`);
        }

        assert(visualSrc.includes('06d-edit-mode'),
            'test-visual-scenario.sh must capture Edit Mode screenshot');
        assert(visualSrc.includes('06e-customized-pill'),
            'test-visual-scenario.sh must capture customized compact pill screenshot');
        assert(visualSrc.includes('nomon-island-edit-btn'),
            'test-visual-scenario.sh must exercise the Edit Mode pencil button');
        assert(visualSrc.includes('nomon-island-editor-nudge-btn'),
            'test-visual-scenario.sh must exercise the Edit Mode reorder button');
        assert(visualSrc.includes('Add Do Not Disturb to compact pill'),
            'test-visual-scenario.sh must select a universally functional quick icon from the picker');
    });

    test('tools/manager/logic/pillCustomizationModel.js sanitizes, reorders, adds, removes, and formats pill items', async () => {
        const model = await import('../tools/manager/logic/pillCustomizationModel.js');
        assertDeepEqual(model.sanitizePillItems(null), [...model.DEFAULT_PILL_ITEMS]);
        assertDeepEqual(model.sanitizePillItems(['clock', 'invalid', 'clock']), ['clock']);

        const moved = model.movePillItem(['workspace', 'clock', 'battery'], 0, 2);
        assertEqual(moved.changed, true);
        assertDeepEqual(moved.items, ['clock', 'battery', 'workspace']);

        const added = model.addPillItem(['workspace', 'clock'], 'wifi');
        assertEqual(added.changed, true);
        assertDeepEqual(added.items, ['workspace', 'clock', 'wifi']);

        const removed = model.removePillItem(['workspace', 'clock'], 'workspace');
        assertEqual(removed.changed, true);
        assertDeepEqual(removed.items, ['clock']);

        const blockedMin = model.removePillItem(['clock'], 'clock');
        assertEqual(blockedMin.changed, false);
        assertEqual(blockedMin.reason, 'min');

        assertEqual(model.formatPillItemsSummary(['workspace', 'clock']), 'Workspaces · Clock');
    });
});

// Allow running this file standalone via `gjs -m tests/pillCustomization.test.js`
if (System.programInvocationName?.endsWith('pillCustomization.test.js')) {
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
