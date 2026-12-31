/**
 * tools/manager/ui/settings/insetSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Inset in Nomon Manager.
 * Pure UI layer: zero ../services/ imports, zero synchronous I/O, zero raw
 * accelerator text entry fields, all signals tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {setButtonAccessibleLabel} from '../uiHelpers.js';
import {
    bindComboRow,
    bindSpinRow,
    bindSwitchRow,
    createColorActionRow,
    createShortcutRecorderRow,
    createUnavailableSettingsPage,
    safeGetBoolean,
    safeGetInt,
    safeGetStrv,
} from './settingsHelpers.js';

const PAGE_TITLE = 'Nomon Inset Settings';

const AUTO_PAD_ACTIVE_SUBTITLE =
    'Automatically inset newly maximized normal windows within the monitor work area.';
const AUTO_PAD_PAUSED_SUBTITLE =
    'Paused while Auto-tile windows is enabled (auto-tiling manages all normal windows).';
const AUTO_PAD_INSET_OFF_SUBTITLE =
    'Paused while Inset framing is disabled.';

const SNAP_LAYOUT_PRESET_OPTIONS = Object.freeze([
    Object.freeze({id: '2x2', label: '2×2 Grid'}),
    Object.freeze({id: 'thirds', label: 'Thirds'}),
    Object.freeze({id: 'priority-center', label: 'Priority Center'}),
]);

const SNAP_OVERLAY_MODIFIER_OPTIONS = Object.freeze([
    Object.freeze({id: 'shift', label: 'Shift'}),
    Object.freeze({id: 'ctrl', label: 'Ctrl'}),
    Object.freeze({id: 'alt', label: 'Alt'}),
    Object.freeze({id: 'super', label: 'Super'}),
]);

const AUTO_TILE_SHORTCUTS = Object.freeze([
    Object.freeze({key: 'toggle-auto-tile', label: 'Toggle Auto-Tiling', defaultBinding: '<Super><Alt>t'}),
    Object.freeze({key: 'toggle-floating', label: 'Toggle Window Floating', defaultBinding: '<Super><Alt>g'}),
    Object.freeze({key: 'toggle-floating-app', label: 'Toggle App Floating Rule', defaultBinding: '<Super><Shift>c'}),
    Object.freeze({key: 'rotate-split', label: 'Rotate Split Orientation', defaultBinding: '<Super><Alt>r'}),
    Object.freeze({key: 'swap-left', label: 'Swap Window Left', defaultBinding: '<Super><Control><Shift>Left'}),
    Object.freeze({key: 'swap-right', label: 'Swap Window Right', defaultBinding: '<Super><Control><Shift>Right'}),
    Object.freeze({key: 'swap-up', label: 'Swap Window Up', defaultBinding: '<Super><Control><Shift>Up'}),
    Object.freeze({key: 'swap-down', label: 'Swap Window Down', defaultBinding: '<Super><Control><Shift>Down'}),
    Object.freeze({key: 'focus-left', label: 'Focus Window Left', defaultBinding: '<Super><Control>h'}),
    Object.freeze({key: 'focus-right', label: 'Focus Window Right', defaultBinding: '<Super><Control>l'}),
    Object.freeze({key: 'focus-up', label: 'Focus Window Up', defaultBinding: '<Super><Control>k'}),
    Object.freeze({key: 'focus-down', label: 'Focus Window Down', defaultBinding: '<Super><Control>j'}),
    Object.freeze({key: 'resize-grow-width', label: 'Grow Tiled Window Width', defaultBinding: '<Super><Control><Alt>Right'}),
    Object.freeze({key: 'resize-shrink-width', label: 'Shrink Tiled Window Width', defaultBinding: '<Super><Control><Alt>Left'}),
    Object.freeze({key: 'resize-grow-height', label: 'Grow Tiled Window Height', defaultBinding: '<Super><Control><Alt>Down'}),
    Object.freeze({key: 'resize-shrink-height', label: 'Shrink Tiled Window Height', defaultBinding: '<Super><Control><Alt>Up'}),
    Object.freeze({key: 'equalize-splits', label: 'Equalize Split Ratios', defaultBinding: '<Super><Alt>e'}),
    Object.freeze({key: 'toggle-zoom', label: 'Toggle Zoom (Monocle)', defaultBinding: '<Super><Alt>z'}),
    Object.freeze({key: 'promote-primary', label: 'Promote Window to Primary', defaultBinding: '<Super><Alt>p'}),
]);

const MANUAL_TILE_SHORTCUTS = Object.freeze([
    Object.freeze({key: 'tile-fill', label: 'Fill with Gaps', defaultBinding: '<Super><Alt>Return'}),
    Object.freeze({key: 'tile-left', label: 'Left Half', defaultBinding: '<Super><Control>Left'}),
    Object.freeze({key: 'tile-right', label: 'Right Half', defaultBinding: '<Super><Control>Right'}),
    Object.freeze({key: 'tile-top', label: 'Top Half', defaultBinding: '<Super><Control>Up'}),
    Object.freeze({key: 'tile-bottom', label: 'Bottom Half', defaultBinding: '<Super><Control>Down'}),
    Object.freeze({key: 'tile-top-left', label: 'Top-Left Quarter', defaultBinding: '<Super><Alt>u'}),
    Object.freeze({key: 'tile-top-right', label: 'Top-Right Quarter', defaultBinding: '<Super><Alt>o'}),
    Object.freeze({key: 'tile-bottom-left', label: 'Bottom-Left Quarter', defaultBinding: '<Super><Alt>j'}),
    Object.freeze({key: 'tile-bottom-right', label: 'Bottom-Right Quarter', defaultBinding: '<Super><Alt>k'}),
    Object.freeze({key: 'tile-left-third', label: 'Left Third', defaultBinding: '<Super><Alt>1'}),
    Object.freeze({key: 'tile-center-third', label: 'Center Third', defaultBinding: '<Super><Alt>2'}),
    Object.freeze({key: 'tile-right-third', label: 'Right Third', defaultBinding: '<Super><Alt>3'}),
    Object.freeze({key: 'tile-left-two-thirds', label: 'Left Two-Thirds', defaultBinding: '<Super><Alt>4'}),
    Object.freeze({key: 'tile-right-two-thirds', label: 'Right Two-Thirds', defaultBinding: '<Super><Alt>5'}),
]);

function normalizeFloatingClasses(classes) {
    if (!Array.isArray(classes))
        return [];
    const normalized = [];
    const seen = new Set();
    for (const entry of classes) {
        if (typeof entry !== 'string')
            continue;
        const trimmed = entry.trim();
        if (!trimmed)
            continue;
        const lower = trimmed.toLowerCase();
        if (seen.has(lower))
            continue;
        seen.add(lower);
        normalized.push(trimmed);
    }
    return normalized;
}

function addFloatingClass(classes, className) {
    const normalized = normalizeFloatingClasses(classes);
    const trimmed = typeof className === 'string' ? className.trim() : '';
    if (!trimmed)
        return {classes: normalized, added: false, value: ''};

    const lower = trimmed.toLowerCase();
    const existing = normalized.find(entry => entry.toLowerCase() === lower);
    if (existing)
        return {classes: normalized, added: false, value: existing};

    return {
        classes: [...normalized, trimmed],
        added: true,
        value: trimmed,
    };
}

function removeFloatingClass(classes, className) {
    const normalized = normalizeFloatingClasses(classes);
    const trimmed = typeof className === 'string' ? className.trim() : '';
    if (!trimmed)
        return {classes: normalized, removed: false};

    const lower = trimmed.toLowerCase();
    const next = normalized.filter(entry => entry.toLowerCase() !== lower);
    return {
        classes: next,
        removed: next.length !== normalized.length,
    };
}

function loadAvailableApps() {
    let allApps = [];
    try {
        if (typeof Gio?.AppInfo?.get_all === 'function')
            allApps = Gio.AppInfo.get_all() ?? [];
    } catch {
        allApps = [];
    }

    const entries = [];
    const seen = new Set();
    for (const info of allApps) {
        try {
            if (typeof info?.should_show === 'function' && !info.should_show())
                continue;
            const rawId = typeof info?.get_id === 'function' ? info.get_id() : '';
            const classId = typeof rawId === 'string'
                ? rawId.trim().replace(/\.desktop$/i, '')
                : '';
            if (!classId)
                continue;
            const lower = classId.toLowerCase();
            if (seen.has(lower))
                continue;
            seen.add(lower);

            const displayName = (typeof info?.get_display_name === 'function'
                ? info.get_display_name()
                : '') || (typeof info?.get_name === 'function' ? info.get_name() : '') || classId;
            entries.push({
                id: classId,
                displayName,
                label: displayName !== classId ? `${displayName} (${classId})` : classId,
                sortKey: displayName.toLowerCase(),
            });
        } catch {
            // Skip unreadable desktop entry
        }
    }

    entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    return entries;
}

function createBoundSpinRow({tracker, settings, key, title, subtitle, min, max, step = 2, pageStep = 8, fallback = 0}) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        use_markup: false,
        adjustment: new Gtk.Adjustment({
            lower: min,
            upper: max,
            step_increment: step,
            page_increment: pageStep,
            value: safeGetInt(settings, key, fallback),
        }),
    });
    bindSpinRow(tracker, row, settings, key);
    return row;
}

/**
 * Builds the embedded settings page for Nomon Inset.
 *
 * @param {object} [params]
 * @param {object|null} [params.extension]
 * @param {object|null} [params.settings]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} [params.tracker]
 * @param {object} [params.callbacks]
 * @returns {{widget: Gtk.Widget, title: string}}
 */
export function buildInsetSettingsPage({extension, settings, tracker, callbacks = {}} = {}) {
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Inset'),
            title: PAGE_TITLE,
        };
    }

    const page = new Adw.PreferencesPage({
        title: PAGE_TITLE,
        icon_name: 'preferences-system-symbolic',
    });

    let initialized = false;
    let syncSensitivity = () => {};

    // 1. Behavior & Clearances
    const behaviorGroup = new Adw.PreferencesGroup({
        title: 'Behavior &amp; Clearances',
        description: 'Configure Inset framing, edge-to-edge tiling, and clearances without reserving workspace struts.',
    });
    page.add(behaviorGroup);

    const insetEnabledRow = new Adw.SwitchRow({
        title: 'Enable Inset framing',
        subtitle: 'Apply outer margins and clearances around windows. Turn off for edge-to-edge tiling.',
        use_markup: false,
    });
    bindSwitchRow(tracker, insetEnabledRow, settings, 'inset-enabled', {
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(insetEnabledRow);

    const autoPadRow = new Adw.SwitchRow({
        title: 'Auto-pad maximized windows',
        subtitle: AUTO_PAD_ACTIVE_SUBTITLE,
        use_markup: false,
    });
    bindSwitchRow(tracker, autoPadRow, settings, 'auto-pad-maximize');
    behaviorGroup.add(autoPadRow);

    const autoTileRow = new Adw.SwitchRow({
        title: 'Auto-tile windows',
        subtitle: 'Automatically split and arrange open windows on each workspace (edge-to-edge when Inset framing is off).',
        use_markup: false,
    });
    bindSwitchRow(tracker, autoTileRow, settings, 'auto-tile', {
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(autoTileRow);

    const respectIslandRow = new Adw.SwitchRow({
        title: 'Respect Nomon Island top gap',
        subtitle: 'Keep padded and tiled windows below Nomon Island on the primary monitor when Nomon Island is active.',
        use_markup: false,
    });
    bindSwitchRow(tracker, respectIslandRow, settings, 'respect-island-top-gap', {
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(respectIslandRow);

    const islandClearanceRow = createBoundSpinRow({
        tracker,
        settings,
        key: 'island-top-clearance',
        title: 'Island top clearance (px)',
        subtitle: 'Override top clearance on the primary monitor when Nomon Island is active (0 = auto-detect).',
        min: 0,
        max: 128,
        fallback: 0,
    });
    behaviorGroup.add(islandClearanceRow);

    const respectDockRow = new Adw.SwitchRow({
        title: 'Respect floating dock gap',
        subtitle: 'Keep padded and tiled windows clear of an active auto-hiding or intellihide dock.',
        use_markup: false,
    });
    bindSwitchRow(tracker, respectDockRow, settings, 'respect-dock-gap', {
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(respectDockRow);

    const dockClearanceRow = createBoundSpinRow({
        tracker,
        settings,
        key: 'dock-clearance',
        title: 'Dock clearance (px)',
        subtitle: 'Override clearance along an active floating dock edge (0 = auto-detect; ignored for fixed or disabled docks).',
        min: 0,
        max: 160,
        fallback: 0,
    });
    behaviorGroup.add(dockClearanceRow);

    // 2. Gaps
    const gapsGroup = new Adw.PreferencesGroup({
        title: 'Gaps',
        description: 'Adjust outer work-area insets and spacing between adjacent tiled windows.',
    });
    page.add(gapsGroup);

    const topGapRow = createBoundSpinRow({
        tracker,
        settings,
        key: 'top-gap',
        title: 'Top gap (px)',
        subtitle: 'Outer margin along the top edge of the work area.',
        min: 0,
        max: 128,
        fallback: 8,
    });
    gapsGroup.add(topGapRow);

    const bottomGapRow = createBoundSpinRow({
        tracker,
        settings,
        key: 'bottom-gap',
        title: 'Bottom gap (px)',
        subtitle: 'Outer margin along the bottom edge of the work area.',
        min: 0,
        max: 128,
        fallback: 8,
    });
    gapsGroup.add(bottomGapRow);

    const sideGapRow = createBoundSpinRow({
        tracker,
        settings,
        key: 'side-gap',
        title: 'Side gap (px)',
        subtitle: 'Outer margin along the left and right edges of the work area.',
        min: 0,
        max: 128,
        fallback: 8,
    });
    gapsGroup.add(sideGapRow);

    const innerGapRow = createBoundSpinRow({
        tracker,
        settings,
        key: 'inner-gap',
        title: 'Inner gap (px)',
        subtitle: 'Spacing between adjacent tiled windows (applies both with and without Inset framing).',
        min: 0,
        max: 128,
        fallback: 10,
    });
    gapsGroup.add(innerGapRow);

    const smartGapsRow = new Adw.SwitchRow({
        title: 'Smart outer gaps',
        subtitle: 'Hide outer monitor gaps when only a single tiled window is open on that monitor during auto-tiling.',
        use_markup: false,
    });
    bindSwitchRow(tracker, smartGapsRow, settings, 'smart-gaps');
    gapsGroup.add(smartGapsRow);

    // 3. Drag & Snap
    const dragSnapGroup = new Adw.PreferencesGroup({
        title: 'Drag &amp; Snap',
        description: 'Configure live edge and corner snap previews, modifier-triggered multi-zone overlays, and smart BSP drag-to-tile.',
    });
    page.add(dragSnapGroup);

    const dragSnapEnabledRow = new Adw.SwitchRow({
        title: 'Enable smart drag-to-snap',
        subtitle: 'Show live snap previews near monitor edges and corners, enable the multi-zone overlay, and split or swap BSP tiles on drop.',
        use_markup: false,
    });
    bindSwitchRow(tracker, dragSnapEnabledRow, settings, 'drag-snap-enabled', {
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    dragSnapGroup.add(dragSnapEnabledRow);

    const presetRow = new Adw.ComboRow({
        title: 'Multi-zone layout preset',
        subtitle: 'Zone template shown when holding the overlay modifier.',
        use_markup: false,
    });
    bindComboRow(tracker, presetRow, settings, 'snap-layout-preset', SNAP_LAYOUT_PRESET_OPTIONS);
    dragSnapGroup.add(presetRow);

    const modifierRow = new Adw.ComboRow({
        title: 'Multi-zone overlay modifier',
        subtitle: 'Key held while dragging to show the multi-zone overlay.',
        use_markup: false,
    });
    bindComboRow(tracker, modifierRow, settings, 'snap-overlay-modifier', SNAP_OVERLAY_MODIFIER_OPTIONS);
    dragSnapGroup.add(modifierRow);

    // 4. Focus Border
    const focusBorderGroup = new Adw.PreferencesGroup({
        title: 'Focus Border',
        description: 'Highlight the active focused window with a lightweight non-interactive border overlay.',
    });
    page.add(focusBorderGroup);

    const focusBorderEnabledRow = new Adw.SwitchRow({
        title: 'Show active window focus border',
        subtitle: 'Draw a border around the currently focused window without reserving workspace struts.',
        use_markup: false,
    });
    bindSwitchRow(tracker, focusBorderEnabledRow, settings, 'focus-border-enabled', {
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    focusBorderGroup.add(focusBorderEnabledRow);

    const focusBorderAutoTileOnlyRow = new Adw.SwitchRow({
        title: 'Only show when auto-tiling is active',
        subtitle: 'Display the focus border only while automatic BSP window tiling is enabled.',
        use_markup: false,
    });
    bindSwitchRow(tracker, focusBorderAutoTileOnlyRow, settings, 'focus-border-auto-tile-only');
    focusBorderGroup.add(focusBorderAutoTileOnlyRow);

    const focusBorderWidthRow = createBoundSpinRow({
        tracker,
        settings,
        key: 'focus-border-width',
        title: 'Border width (px)',
        subtitle: 'Thickness of the active window focus border (1 to 8 px).',
        min: 1,
        max: 8,
        step: 1,
        pageStep: 2,
        fallback: 2,
    });
    focusBorderGroup.add(focusBorderWidthRow);

    const focusBorderColorRow = createColorActionRow({
        tracker,
        title: 'Border color',
        subtitle: 'Accent color used for the active window focus border.',
        settings,
        key: 'focus-border-color',
        defaultHex: '#78aeed',
    });
    focusBorderGroup.add(focusBorderColorRow);

    syncSensitivity = () => {
        const insetEnabled = safeGetBoolean(settings, 'inset-enabled', true);
        const autoTileActive = safeGetBoolean(settings, 'auto-tile', false);
        const respectIsland = safeGetBoolean(settings, 'respect-island-top-gap', true);
        const respectDock = safeGetBoolean(settings, 'respect-dock-gap', true);
        const dragSnapEnabled = safeGetBoolean(settings, 'drag-snap-enabled', true);
        const focusBorderEnabled = safeGetBoolean(settings, 'focus-border-enabled', true);

        autoPadRow.sensitive = insetEnabled && !autoTileActive;
        if (autoTileActive)
            autoPadRow.subtitle = AUTO_PAD_PAUSED_SUBTITLE;
        else if (!insetEnabled)
            autoPadRow.subtitle = AUTO_PAD_INSET_OFF_SUBTITLE;
        else
            autoPadRow.subtitle = AUTO_PAD_ACTIVE_SUBTITLE;

        respectIslandRow.sensitive = insetEnabled;
        islandClearanceRow.sensitive = insetEnabled && respectIsland;
        respectDockRow.sensitive = insetEnabled;
        dockClearanceRow.sensitive = insetEnabled && respectDock;

        topGapRow.sensitive = insetEnabled;
        bottomGapRow.sensitive = insetEnabled;
        sideGapRow.sensitive = insetEnabled;
        smartGapsRow.sensitive = insetEnabled && autoTileActive;

        presetRow.sensitive = dragSnapEnabled && !autoTileActive;
        modifierRow.sensitive = dragSnapEnabled && !autoTileActive;

        focusBorderAutoTileOnlyRow.sensitive = focusBorderEnabled;
        focusBorderWidthRow.sensitive = focusBorderEnabled;
        focusBorderColorRow.sensitive = focusBorderEnabled;
    };

    initialized = true;
    syncSensitivity();

    // 5. Floating Applications
    const floatingAppsGroup = new Adw.PreferencesGroup({
        title: 'Floating Applications',
        description: 'Exclude specific applications from automatic BSP tiling. Changes apply immediately.',
    });
    page.add(floatingAppsGroup);

    const availableApps = loadAvailableApps();
    const appPickerRow = new Adw.ComboRow({
        title: 'Installed Application',
        subtitle: availableApps.length > 0
            ? 'Choose an application to keep floating during auto-tiling.'
            : 'No launchable applications found in this environment.',
        use_markup: false,
        sensitive: availableApps.length > 0,
    });
    if (typeof Gtk.StringList?.new === 'function' && typeof appPickerRow.set_model === 'function') {
        const labels = availableApps.length > 0
            ? availableApps.map(app => app.label)
            : ['No applications available'];
        appPickerRow.set_model(Gtk.StringList.new(labels));
        if (typeof appPickerRow.set_selected === 'function')
            appPickerRow.set_selected(0);
        else
            appPickerRow.selected = 0;
    }

    const addAppBtn = new Gtk.Button({
        label: 'Add App',
        valign: Gtk.Align.CENTER,
        sensitive: availableApps.length > 0,
    });
    setButtonAccessibleLabel(addAppBtn, 'Add App', 'Add selected application to floating list');
    appPickerRow.add_suffix(addAppBtn);
    floatingAppsGroup.add(appPickerRow);

    const advancedExpanderRow = new Adw.ExpanderRow({
        title: 'Advanced: Custom Window Class',
        subtitle: 'Add an unlisted window class identifier manually.',
        use_markup: false,
        expanded: false,
    });
    const customClassRow = new Adw.EntryRow({
        title: 'Window Class ID',
        show_apply_button: false,
    });
    const addCustomBtn = new Gtk.Button({
        label: 'Add',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
        sensitive: false,
    });
    setButtonAccessibleLabel(addCustomBtn, 'Add custom window class', 'Add custom window class ID to floating applications');
    customClassRow.add_suffix(addCustomBtn);
    advancedExpanderRow.add_row(customClassRow);
    floatingAppsGroup.add(advancedExpanderRow);

    const floatingListBox = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ['boxed-list'],
        margin_top: 12,
    });
    floatingAppsGroup.add(floatingListBox);

    let renderedFloatingRows = [];

    const writeFloatingClasses = nextClasses => {
        if (typeof settings.set_strv !== 'function')
            return;
        try {
            settings.set_strv('floating-app-classes', nextClasses);
        } catch {
            // Read-only key
        }
    };

    const syncAddAppButtonSensitivity = () => {
        if (availableApps.length === 0) {
            addAppBtn.sensitive = false;
            return;
        }
        const idx = typeof appPickerRow.get_selected === 'function'
            ? appPickerRow.get_selected()
            : appPickerRow.selected;
        const selectedApp = availableApps[idx];
        if (!selectedApp) {
            addAppBtn.sensitive = false;
            return;
        }
        const current = normalizeFloatingClasses(safeGetStrv(settings, 'floating-app-classes', []));
        const alreadyAdded = current.some(entry => entry.toLowerCase() === selectedApp.id.toLowerCase());
        addAppBtn.sensitive = !alreadyAdded;
    };

    const syncFloatingAppRows = () => {
        for (const row of renderedFloatingRows)
            floatingListBox.remove(row);
        renderedFloatingRows = [];

        const classes = normalizeFloatingClasses(safeGetStrv(settings, 'floating-app-classes', []));
        if (classes.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: 'No floating applications configured',
                subtitle: 'Choose an application above or expand Advanced to add a custom window class.',
                use_markup: false,
                sensitive: false,
            });
            floatingListBox.append(emptyRow);
            renderedFloatingRows.push(emptyRow);
            syncAddAppButtonSensitivity();
            return;
        }

        const appNameByLowerId = new Map(
            availableApps.map(app => [app.id.toLowerCase(), app.displayName])
        );

        for (const className of classes) {
            const knownName = appNameByLowerId.get(className.toLowerCase()) ?? '';
            const row = new Adw.ActionRow({
                subtitle: knownName && knownName !== className ? knownName : '',
                use_markup: false,
            });
            row.set_title(className);

            const removeBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
            });
            setButtonAccessibleLabel(
                removeBtn,
                `Remove ${className}`,
                `Remove ${className} from floating applications`
            );

            tracker.connect(removeBtn, 'clicked', () => {
                const current = safeGetStrv(settings, 'floating-app-classes', []);
                const result = removeFloatingClass(current, className);
                if (result.removed)
                    writeFloatingClasses(result.classes);
            });

            row.add_suffix(removeBtn);
            floatingListBox.append(row);
            renderedFloatingRows.push(row);
        }

        syncAddAppButtonSensitivity();
    };

    tracker.connect(appPickerRow, 'notify::selected', syncAddAppButtonSensitivity);

    tracker.connect(addAppBtn, 'clicked', () => {
        const idx = typeof appPickerRow.get_selected === 'function'
            ? appPickerRow.get_selected()
            : appPickerRow.selected;
        const selectedApp = availableApps[idx];
        if (!selectedApp)
            return;
        const current = safeGetStrv(settings, 'floating-app-classes', []);
        const result = addFloatingClass(current, selectedApp.id);
        if (result.added)
            writeFloatingClasses(result.classes);
    });

    const submitCustomClass = () => {
        const raw = typeof customClassRow.get_text === 'function'
            ? customClassRow.get_text()
            : String(customClassRow.text ?? '');
        const current = safeGetStrv(settings, 'floating-app-classes', []);
        const result = addFloatingClass(current, raw);
        if (!result.value)
            return;
        if (result.added)
            writeFloatingClasses(result.classes);
        if (typeof customClassRow.set_text === 'function')
            customClassRow.set_text('');
        else
            customClassRow.text = '';
    };

    tracker.connect(customClassRow, 'changed', () => {
        const text = typeof customClassRow.get_text === 'function'
            ? customClassRow.get_text()
            : String(customClassRow.text ?? '');
        addCustomBtn.sensitive = text.trim().length > 0;
    });
    tracker.connect(customClassRow, 'entry-activated', submitCustomClass);
    tracker.connect(addCustomBtn, 'clicked', submitCustomClass);

    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::floating-app-classes', () => {
            if (!tracker.disposed)
                syncFloatingAppRows();
        });
    }

    syncFloatingAppRows();

    // 6. Keyboard Shortcuts
    const shortcutsGroup = new Adw.PreferencesGroup({
        title: 'Keyboard Shortcuts',
        description: 'Click any shortcut button to record a new key combination (Esc cancels, Backspace clears).',
    });
    page.add(shortcutsGroup);

    const onShortcutChanged = typeof callbacks?.onShortcutChanged === 'function'
        ? callbacks.onShortcutChanged
        : null;

    const autoTileExpander = new Adw.ExpanderRow({
        title: 'Auto-Tiling Shortcuts',
        subtitle: `${AUTO_TILE_SHORTCUTS.length} shortcuts for BSP auto-tiling, focus, resizing, and floating rules`,
        use_markup: false,
    });
    for (const spec of AUTO_TILE_SHORTCUTS) {
        autoTileExpander.add_row(createShortcutRecorderRow({
            tracker,
            title: spec.label,
            settings,
            key: spec.key,
            defaultBinding: spec.defaultBinding,
            onShortcutChanged,
        }));
    }
    shortcutsGroup.add(autoTileExpander);

    const manualTileExpander = new Adw.ExpanderRow({
        title: 'Manual Tiling Shortcuts',
        subtitle: `${MANUAL_TILE_SHORTCUTS.length} shortcuts for fill, half, quarter, third, and two-thirds tiling`,
        use_markup: false,
    });
    for (const spec of MANUAL_TILE_SHORTCUTS) {
        manualTileExpander.add_row(createShortcutRecorderRow({
            tracker,
            title: spec.label,
            settings,
            key: spec.key,
            defaultBinding: spec.defaultBinding,
            onShortcutChanged,
        }));
    }
    shortcutsGroup.add(manualTileExpander);

    return {
        widget: page,
        title: PAGE_TITLE,
    };
}
