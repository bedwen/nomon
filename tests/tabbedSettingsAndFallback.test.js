/**
 * tests/tabbedSettingsAndFallback.test.js
 *
 * Unit and contract tests for:
 * - Tabbed Touchpad & Inset embedded settings pages (Adw.ViewStack + Adw.ViewSwitcher)
 * - Touchpad syncTileSensitivity hiding inactive tiles and Shift expander on grid-layout=none
 * - NomonManagerWindow in-page settings search (Ctrl+F, filtering, auto-expand, tab handling,
 *   and strict preservation of conditional row visibility on clear)
 * - Touchpad physical-mode fallback HUD feedback and once-per-session desktop notification
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {EXT_STATE} from '../tools/manager/logic/extensionModel.js';
import {createNomonPreviewRegistry} from '../tools/manager/previews/desktopPreviews.js';
import {NomonManagerWindow} from '../tools/manager/ui/managerWindow.js';
import {buildExtensionSettingsPage} from '../tools/manager/ui/settings/index.js';
import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

function ensureAdwDisplayReady() {
    if (!Gtk.init_check() || !Gdk.Display.get_default())
        return false;
    if (typeof Adw.init === 'function')
        Adw.init();
    return true;
}

function createMockGSettings(initial = {}) {
    const store = new Map(Object.entries(initial));
    const listeners = new Map();
    let nextId = 1;

    const emit = key => {
        for (const entry of listeners.values()) {
            if (entry.signal === `changed::${key}`)
                entry.cb();
        }
    };

    return {
        settings_schema: {
            has_key: () => true,
        },
        get_boolean: key => Boolean(store.get(key) ?? false),
        set_boolean: (key, val) => {
            store.set(key, Boolean(val));
            emit(key);
        },
        get_int: key => Number(store.get(key) ?? 0),
        set_int: (key, val) => {
            store.set(key, Math.round(Number(val)));
            emit(key);
        },
        get_double: key => Number(store.get(key) ?? 0),
        set_double: (key, val) => {
            store.set(key, Number(val));
            emit(key);
        },
        get_string: key => String(store.get(key) ?? ''),
        set_string: (key, val) => {
            store.set(key, String(val));
            emit(key);
        },
        get_strv: key => {
            const val = store.get(key);
            return Array.isArray(val) ? [...val] : [];
        },
        set_strv: (key, val) => {
            store.set(key, Array.isArray(val) ? [...val] : []);
            emit(key);
        },
        reset: key => {
            store.delete(key);
            emit(key);
        },
        connect: (signal, cb) => {
            const id = nextId++;
            listeners.set(id, {signal, cb});
            return id;
        },
        disconnect: id => {
            listeners.delete(id);
        },
        _listenerCount: () => listeners.size,
    };
}

function makeExt(uuid, name) {
    return {
        uuid,
        slug: uuid.split('@')[0],
        name,
        displayName: name,
        description: `${name} test extension`,
        badgeLabel: null,
        versionLabel: 'v1.0',
        installedOnDisk: true,
        inRepo: true,
        enabled: true,
        hasPrefs: true,
        hasError: false,
        status: {
            label: 'Active',
            tone: 'active',
            detail: 'Enabled and running',
            isActive: true,
            canToggle: true,
            state: EXT_STATE.ACTIVE,
        },
    };
}

function findWidgets(root, predicate, out = []) {
    if (!root)
        return out;
    if (predicate(root))
        out.push(root);
    let child = root.get_first_child?.();
    while (child) {
        findWidgets(child, predicate, out);
        child = child.get_next_sibling?.();
    }
    return out;
}

function getStackPages(viewStack) {
    const pages = [];
    let child = viewStack.get_first_child?.();
    while (child) {
        const page = viewStack.get_page?.(child);
        pages.push({
            child,
            page,
            name: page?.name ?? page?.get_name?.() ?? null,
            title: page?.title ?? page?.get_title?.() ?? null,
        });
        child = child.get_next_sibling?.();
    }
    return pages;
}

function findRowsByTitle(root, title) {
    return findWidgets(root, w => {
        if (!(w instanceof Adw.PreferencesRow))
            return false;
        // Skip internal AdwActionRow header inside AdwExpanderRow
        if (!(w instanceof Adw.ExpanderRow)) {
            let p = w.get_parent?.();
            while (p) {
                if (p instanceof Gtk.Revealer)
                    break;
                if (p instanceof Adw.ExpanderRow)
                    return false;
                p = p.get_parent?.();
            }
        }
        return w.title === title;
    });
}

describe('Tabbed Touchpad & Inset Embedded Settings Pages', () => {
    test('Touchpad settings page uses 3 focused tabs and hides inactive tiles and Shift expander', () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const settings = createMockGSettings({
            'toggle-touchpad-shortcut': ['<Super>z'],
            'input-mode': 'auto',
            'activation-mode': 'hybrid',
            'show-hud': true,
            'idle-timeout-seconds': 5,
            'edge-width-percent': 14,
            'deadzone-percent': 3,
            'slider-sensitivity': 1.2,
            'left-edge-action': 'brightness',
            'right-edge-action': 'volume',
            'top-edge-action': 'media-track',
            'bottom-edge-action': 'workspace',
            'grid-layout': '2x2',
            'grid-trigger-mode': 'click',
            'grid-actions': ['mic-mute', 'screenshot', 'night-light', 'media-play-pause'],
            'secondary-grid-actions': ['inset-tile-left', 'inset-tile-fill'],
        });

        const built = buildExtensionSettingsPage({
            uuid: 'touchpad@nomon.local',
            extension: makeExt('touchpad@nomon.local', 'Nomon Touchpad'),
            settings,
            tracker,
        });
        assert(built && built.widget, 'Expected built Touchpad settings page');

        const stacks = findWidgets(built.widget, w => w instanceof Adw.ViewStack);
        assertEqual(stacks.length, 1, 'Expected a single Adw.ViewStack');
        const stack = stacks[0];
        const pages = getStackPages(stack);
        assertDeepEqual(
            pages.map(p => ({name: p.name, title: p.title})),
            [
                {name: 'general', title: 'General & Mode'},
                {name: 'surface', title: 'Surface & Grid'},
                {name: 'permissions', title: 'Permissions'},
            ]
        );
        assertEqual(stack.get_visible_child_name(), 'general');

        const switchers = findWidgets(built.widget, w => w instanceof Adw.ViewSwitcher);
        assertEqual(switchers.length, 1, 'Expected an Adw.ViewSwitcher');

        const surfaceChild = pages.find(p => p.name === 'surface').child;
        const shiftExpander = findRowsByTitle(surfaceChild, 'Shift Layer Tiles (Secondary Grid)')[0];
        assert(Boolean(shiftExpander), 'Expected Shift Layer Tiles expander row');

        // grid-layout = '2x2' -> 4 primary + 4 Shift tiles visible, 5 hidden each
        for (let i = 1; i <= 9; i++) {
            const pRow = findRowsByTitle(surfaceChild, `Tile ${i}`)[0];
            const sRow = findRowsByTitle(surfaceChild, `Shift Tile ${i}`)[0];
            assert(Boolean(pRow) && Boolean(sRow), `Expected Tile ${i} and Shift Tile ${i}`);
            assertEqual(pRow.visible, i <= 4, `Primary Tile ${i} visibility for 2x2`);
            assertEqual(sRow.visible, i <= 4, `Shift Tile ${i} visibility for 2x2`);
        }
        assertEqual(shiftExpander.visible, true, 'Shift expander must be visible for 2x2');

        // grid-layout = 'none' -> 0 tiles visible and Shift expander hidden
        settings.set_string('grid-layout', 'none');
        for (let i = 1; i <= 9; i++) {
            const pRow = findRowsByTitle(surfaceChild, `Tile ${i}`)[0];
            const sRow = findRowsByTitle(surfaceChild, `Shift Tile ${i}`)[0];
            assertEqual(pRow.visible, false, `Primary Tile ${i} hidden for none`);
            assertEqual(sRow.visible, false, `Shift Tile ${i} hidden for none`);
        }
        assertEqual(shiftExpander.visible, false, 'Shift expander must be hidden for grid-layout=none');

        // grid-layout = '3x3' -> all 9 primary + 9 Shift tiles visible and Shift expander visible
        settings.set_string('grid-layout', '3x3');
        for (let i = 1; i <= 9; i++) {
            const pRow = findRowsByTitle(surfaceChild, `Tile ${i}`)[0];
            const sRow = findRowsByTitle(surfaceChild, `Shift Tile ${i}`)[0];
            assertEqual(pRow.visible, true, `Primary Tile ${i} visible for 3x3`);
            assertEqual(sRow.visible, true, `Shift Tile ${i} visible for 3x3`);
        }
        assertEqual(shiftExpander.visible, true, 'Shift expander must be visible for 3x3');

        tracker.dispose();
        assertEqual(settings._listenerCount(), 0, 'Expected zero leaked Touchpad GSettings listeners');
    });

    test('Touchpad Permissions tab runs async setup diagnostics via callbacks and copies manual command', async () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const settings = createMockGSettings({
            'toggle-touchpad-shortcut': ['<Super>z'],
            'input-mode': 'physical',
            'activation-mode': 'hybrid',
            'show-hud': true,
            'grid-layout': '2x2',
            'grid-actions': ['mic-mute', 'screenshot', 'night-light', 'media-play-pause'],
        });

        let diagCalls = 0;
        let copiedPayload = null;
        const built = buildExtensionSettingsPage({
            uuid: 'touchpad@nomon.local',
            extension: makeExt('touchpad@nomon.local', 'Nomon Touchpad'),
            settings,
            tracker,
            callbacks: {
                onRunTouchpadDiagnostics: async () => {
                    diagCalls += 1;
                    return {
                        ruleInstalled: false,
                        inGroup: false,
                        pendingRelogin: false,
                        helperFound: true,
                        probe: {
                            status: 'permission-denied',
                            accessible: false,
                            deviceName: null,
                            foundNodes: 2,
                        },
                    };
                },
                onCopyText: (text, toast) => {
                    copiedPayload = {text, toast};
                },
            },
        });

        const stack = findWidgets(built.widget, w => w instanceof Adw.ViewStack)[0];
        const permissionsChild = getStackPages(stack).find(p => p.name === 'permissions').child;
        const buttons = findWidgets(permissionsChild, w => w instanceof Gtk.Button);
        const checkBtn = buttons.find(b => b.label === 'Check Setup');
        const copyBtn = buttons.find(b => b.label === 'Copy Command');
        assert(Boolean(checkBtn), 'Expected Check Setup button in Permissions tab');
        assert(Boolean(copyBtn), 'Expected Copy Command button in Permissions tab');

        checkBtn.emit('clicked');
        await Promise.resolve();
        await Promise.resolve();

        assertEqual(diagCalls, 1, 'Check Setup button must invoke callbacks.onRunTouchpadDiagnostics');
        const statusRows = findRowsByTitle(permissionsChild, 'Permission Setup Needed');
        assertEqual(statusRows.length, 1, 'Status row must update to formatted permission-denied label');
        const manualExpander = findRowsByTitle(permissionsChild, 'Manual Setup Command')[0];
        assertEqual(manualExpander.expanded, true, 'Manual Setup Command expander should auto-expand when setup is needed');

        copyBtn.emit('clicked');
        assert(copiedPayload && copiedPayload.text.includes('70-nomon-touchpad.rules'), 'Copy Command must copy udev setup command');

        tracker.dispose();
        assertEqual(settings._listenerCount(), 0);
    });

    test('Inset settings page organizes 7 groups into 3 focused tabs starting on Layout & Gaps', () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const settings = createMockGSettings({
            'inset-enabled': true,
            'auto-pad-maximize': true,
            'auto-tile': false,
            'respect-island-top-gap': true,
            'island-top-clearance': 0,
            'disable-dock-autohide': false,
            'respect-dock-gap': true,
            'dock-clearance': 0,
            'top-gap': 8,
            'bottom-gap': 8,
            'side-gap': 8,
            'inner-gap': 10,
            'smart-gaps': false,
            'drag-snap-enabled': true,
            'snap-layout-preset': '2x2',
            'snap-overlay-modifier': 'shift',
            'focus-border-enabled': true,
            'focus-border-auto-tile-only': false,
            'focus-border-width': 2,
            'focus-border-color': '#78aeed',
            'workspace-profiles-json': '[]',
            'workspace-profile-bindings': '{}',
            'active-workspace-profile': '',
            'floating-app-classes': [],
        });

        const built = buildExtensionSettingsPage({
            uuid: 'inset@nomon.local',
            extension: makeExt('inset@nomon.local', 'Nomon Inset'),
            settings,
            tracker,
        });
        assert(built && built.widget, 'Expected built Inset settings page');

        const stacks = findWidgets(built.widget, w => w instanceof Adw.ViewStack);
        assertEqual(stacks.length, 1, 'Expected a single Adw.ViewStack');
        const stack = stacks[0];
        const pages = getStackPages(stack);
        assertDeepEqual(
            pages.map(p => ({name: p.name, title: p.title})),
            [
                {name: 'layout', title: 'Layout & Gaps'},
                {name: 'profiles', title: 'Profiles & Floating Apps'},
                {name: 'shortcuts', title: 'Shortcuts'},
            ]
        );
        assertEqual(stack.get_visible_child_name(), 'layout');

        const layoutGroups = findWidgets(pages[0].child, w => w instanceof Adw.PreferencesGroup);
        const profileGroups = findWidgets(pages[1].child, w => w instanceof Adw.PreferencesGroup);
        const shortcutGroups = findWidgets(pages[2].child, w => w instanceof Adw.PreferencesGroup);
        assertEqual(layoutGroups.length, 4, 'Layout & Gaps tab should hold 4 layout/gap groups');
        assertEqual(profileGroups.length, 2, 'Profiles & Floating Apps tab should hold 2 groups');
        assertEqual(shortcutGroups.length, 1, 'Shortcuts tab should hold 1 group');

        // Verify disable-dock-autohide dynamically updates sensitivity & subtitles
        const switchRows = findWidgets(pages[0].child, w => w instanceof Adw.SwitchRow);
        const spinRows = findWidgets(pages[0].child, w => w instanceof Adw.SpinRow);
        const disableDockRow = switchRows.find(r => r.title === 'Disable dock auto-hide');
        const respectDockRow = switchRows.find(r => r.title === 'Respect floating dock gap');
        const dockClearanceRow = spinRows.find(r => r.title === 'Dock clearance (px)');
        assert(disableDockRow && respectDockRow && dockClearanceRow, 'Expected dock preference rows');

        assertEqual(disableDockRow.sensitive, true);
        assertEqual(respectDockRow.sensitive, true);
        assertEqual(dockClearanceRow.sensitive, true);
        assert(respectDockRow.subtitle.includes('auto-hiding'), 'Expected active floating dock subtitle');

        settings.set_boolean('disable-dock-autohide', true);
        assertEqual(respectDockRow.sensitive, false, 'respect-dock-gap must be insensitive when dock auto-hide is disabled');
        assertEqual(dockClearanceRow.sensitive, false, 'dock-clearance must be insensitive when dock auto-hide is disabled');
        assert(respectDockRow.subtitle.includes('Unavailable while Disable dock auto-hide is enabled'), 'Expected pinned dock subtitle on respect-dock-gap');
        assert(dockClearanceRow.subtitle.includes('Unavailable while Disable dock auto-hide is enabled'), 'Expected pinned dock subtitle on dock-clearance');

        settings.set_boolean('disable-dock-autohide', false);
        assertEqual(respectDockRow.sensitive, true);
        assertEqual(dockClearanceRow.sensitive, true);
        assert(respectDockRow.subtitle.includes('auto-hiding'), 'Expected active subtitle restored when dock auto-hide override is off');

        tracker.dispose();
        assertEqual(settings._listenerCount(), 0, 'Expected zero leaked Inset GSettings listeners');
    });
});

describe('NomonManagerWindow In-Page Settings Search', () => {
    test('Ctrl+F focuses search, filters rows/expanders/tabs, and preserves conditional visibility on clear', () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const app = new Adw.Application({application_id: 'local.nomon.Manager.TestSettingsSearch'});

        const touchpadSettings = createMockGSettings({
            'toggle-touchpad-shortcut': ['<Super>z'],
            'input-mode': 'auto',
            'activation-mode': 'hybrid',
            'show-hud': true,
            'idle-timeout-seconds': 5,
            'edge-width-percent': 14,
            'deadzone-percent': 3,
            'slider-sensitivity': 1.2,
            'left-edge-action': 'brightness',
            'right-edge-action': 'volume',
            'top-edge-action': 'media-track',
            'bottom-edge-action': 'workspace',
            'grid-layout': '2x2',
            'grid-trigger-mode': 'click',
            'grid-actions': ['mic-mute', 'screenshot', 'night-light', 'media-play-pause'],
            'secondary-grid-actions': ['inset-tile-left', 'inset-tile-fill'],
        });

        const insetSettings = createMockGSettings({
            'inset-enabled': true,
            'auto-pad-maximize': true,
            'auto-tile': false,
            'top-gap': 8,
            'bottom-gap': 8,
            'side-gap': 8,
            'inner-gap': 10,
            'workspace-profiles-json': '[]',
            'workspace-profile-bindings': '{}',
            'active-workspace-profile': '',
            'floating-app-classes': [],
        });

        const shelfSettings = createMockGSettings({
            'slot-count': 5,
            'overflow-policy': 'fifo',
            'remove-on-drag-out': true,
            'max-image-size-mb': 10,
            'persist-items': true,
            'auto-expire-minutes': 0,
        });

        const settingsByUuid = {
            'touchpad@nomon.local': touchpadSettings,
            'inset@nomon.local': insetSettings,
            'shelf@nomon.local': shelfSettings,
        };

        const win = new NomonManagerWindow({
            application: app,
            tracker,
            previewRegistry: createNomonPreviewRegistry(),
            callbacks: {
                onGetExtensionSettings: ext => settingsByUuid[ext?.uuid] ?? null,
            },
        });

        const exts = [
            makeExt('touchpad@nomon.local', 'Nomon Touchpad'),
            makeExt('inset@nomon.local', 'Nomon Inset'),
            makeExt('shelf@nomon.local', 'Nomon Shelf'),
        ];
        win.renderState(exts, 'touchpad@nomon.local', {shellConnected: true, userExtensionsDisabled: false});

        // 1. Ctrl+F shortcut handler works when in extensions hub with embedded settings
        assertEqual(win._settingsSearchBox.visible, true, 'Search box should be visible for embedded settings');
        assertEqual(win._handleShortcutAction('search-settings'), true, 'Ctrl+F should focus settings search');
        win.setActiveHub('profiles');
        assertEqual(win._handleShortcutAction('search-settings'), false, 'Ctrl+F should not activate on non-extensions hub');
        win.setActiveHub('extensions');

        // 2. Touchpad multi-tab search switches to Permissions tab for "udev"
        const tpStack = findWidgets(win._settingsSearchWidget, w => w instanceof Adw.ViewStack)[0];
        assertEqual(tpStack.get_visible_child_name(), 'general');
        win._applySettingsSearch('udev');
        assertEqual(tpStack.get_visible_child_name(), 'permissions', 'Searching udev should switch to permissions tab');
        assertEqual(win._settingsSearchEmptyLabel.visible, false);

        // Clear restores original tab
        win._applySettingsSearch('');
        assertEqual(tpStack.get_visible_child_name(), 'general', 'Clearing search should restore pre-search tab');

        // 3. CRITICAL: Conditional visibility preservation for Touchpad grid-layout=2x2
        const tpPages = getStackPages(tpStack);
        const surfaceChild = tpPages.find(p => p.name === 'surface').child;
        const tile1 = findRowsByTitle(surfaceChild, 'Tile 1')[0];
        const tile5 = findRowsByTitle(surfaceChild, 'Tile 5')[0];
        const shiftExpander = findRowsByTitle(surfaceChild, 'Shift Layer Tiles (Secondary Grid)')[0];
        assertEqual(tile1.visible, true);
        assertEqual(tile5.visible, false);

        // Searching for hidden "Tile 5" must NOT reveal it
        win._applySettingsSearch('Tile 5');
        assertEqual(tile5.visible, false, 'Hidden Tile 5 must not be shown during search');
        assertEqual(win._settingsSearchEmptyLabel.visible, true, 'Searching only hidden row should show empty state');

        // Searching for "Tile" shows active tiles only, keeps Tile 5 hidden
        win._applySettingsSearch('Tile');
        assertEqual(tile1.visible, true, 'Active Tile 1 must match Tile query');
        assertEqual(tile5.visible, false, 'Inactive Tile 5 must remain hidden during Tile query');

        // Clearing search restores exact base visibility (Tile 1 visible, Tile 5 hidden)
        win._applySettingsSearch('');
        assertEqual(tile1.visible, true, 'Tile 1 must remain visible after clearing search');
        assertEqual(tile5.visible, false, 'Tile 5 must NOT be unhidden after clearing search');

        // Dynamic change while search is active: switch grid-layout to 'none', then clear search
        win._applySettingsSearch('Tile');
        touchpadSettings.set_string('grid-layout', 'none');
        win._applySettingsSearch('');
        assertEqual(tile1.visible, false, 'Tile 1 must remain hidden after grid-layout changed to none during search');
        assertEqual(shiftExpander.visible, false, 'Shift expander must remain hidden after grid-layout=none during search');

        // 4. Inset multi-tab search auto-expands matching Adw.ExpanderRow on Shortcuts tab
        win.openExtensionSettings('inset@nomon.local');
        const insetStack = findWidgets(win._settingsSearchWidget, w => w instanceof Adw.ViewStack)[0];
        assertEqual(insetStack.get_visible_child_name(), 'layout');

        const insetPages = getStackPages(insetStack);
        const shortcutsChild = insetPages.find(p => p.name === 'shortcuts').child;
        const autoTileExpander = findRowsByTitle(shortcutsChild, 'Auto-Tiling Shortcuts')[0];
        const monocleRow = findRowsByTitle(shortcutsChild, 'Toggle Zoom (Monocle)')[0];
        assertEqual(autoTileExpander.expanded, false, 'Auto-Tiling Shortcuts should start collapsed');

        win._applySettingsSearch('MONOCLE');
        assertEqual(insetStack.get_visible_child_name(), 'shortcuts', 'Searching MONOCLE should switch to shortcuts tab');
        assertEqual(autoTileExpander.visible, true);
        assertEqual(autoTileExpander.expanded, true, 'Matching expander should auto-expand');
        assertEqual(monocleRow.visible, true, 'Matching shortcut row should be visible');

        win._applySettingsSearch('');
        assertEqual(autoTileExpander.expanded, false, 'Clearing search should restore expander collapsed state');
        assertEqual(insetStack.get_visible_child_name(), 'layout', 'Clearing search should restore layout tab');

        // 5. Non-tabbed page (Shelf) filtering & restore
        win.openExtensionSettings('shelf@nomon.local');
        assertEqual(win._settingsSearchBox.visible, true);
        const shelfGroups = findWidgets(win._settingsSearchWidget, w => w instanceof Adw.PreferencesGroup);
        assert(shelfGroups.length > 0, 'Shelf page should have PreferencesGroups');
        win._applySettingsSearch('zzzz-no-such-setting');
        assertEqual(win._settingsSearchEmptyLabel.visible, true);
        win._applySettingsSearch('');
        assertEqual(win._settingsSearchEmptyLabel.visible, false);
        assertEqual(win._settingsSearchWidget.visible, true);

        tracker.dispose();
        assertEqual(touchpadSettings._listenerCount(), 0);
        assertEqual(insetSettings._listenerCount(), 0);
        assertEqual(shelfSettings._listenerCount(), 0);
    });
});

describe('Nomon Touchpad Physical-Mode Fallback Feedback', () => {
    test('extension.js surfaces HUD status and once-per-session desktop notification on all 3 fallback paths', async () => {
        const src = await readTextFile('extensions/touchpad/extension.js');

        assert(src.includes('this._physicalFallbackNotified = false;'),
            'extension.js must track per-session physical fallback notification state');
        assert(src.includes('const handlePhysicalFallback = reason =>'),
            'extension.js must centralize physical fallback handling');
        assert(src.includes("handlePhysicalFallback('error')"),
            'onError must invoke handlePhysicalFallback');
        assert(src.includes("handlePhysicalFallback('capture-failed')"),
            'startCapture() failure must invoke handlePhysicalFallback');
        assert(src.includes("handlePhysicalFallback('timeout')"),
            'PHYSICAL_HANDSHAKE_TIMEOUT_MS expiry must invoke handlePhysicalFallback');
        assert(src.includes("this._cachedSettings?.inputMode === 'physical'"),
            'Desktop notification and fallback banner must gate on explicit physical mode');
        assert(src.includes('Gesture Mode Fallback'),
            'HUD status and notification must explain fallback to Gesture mode');
        assert(src.includes('Permissions'),
            'Fallback notification must point to the Touchpad Permissions tab');
        assert(src.includes('Main.notify?.('),
            'Fallback must emit a desktop notification via Main.notify');
        assert(src.includes('!this._physicalFallbackNotified'),
            'Desktop notification must be emitted at most once per session');
    });
});
