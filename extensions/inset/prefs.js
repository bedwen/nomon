/**
 * prefs.js
 *
 * GTK 4 + Libadwaita preferences window for Nomon Inset.
 * Matches the layout and interaction conventions of extensions/island/prefs.js.
 */

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {AUTO_TILE_KEYBINDING_KEYS} from './logic/bspLayout.js';
import {INTERNAL_INSET_STATE_KEYS} from './logic/dockAutoHideLogic.js';
import {
    DEFAULT_FOCUS_BORDER_COLOR,
    MAX_FOCUS_BORDER_WIDTH,
    MIN_FOCUS_BORDER_WIDTH,
    normalizeFocusBorderColor,
    rgbToHex,
} from './logic/focusBorderLogic.js';
import {
    TILE_KEYBINDING_KEYS,
    addFloatingAppClass,
    findShortcutConflicts,
    isValidAcceleratorString,
    normalizeAccelerator,
    normalizeFloatingAppClasses,
    removeFloatingAppClass,
} from './logic/insetGeometry.js';
import {
    SNAP_LAYOUT_PRESET_OPTIONS,
    SNAP_OVERLAY_MODIFIER_OPTIONS,
    normalizeOverlayModifier,
    normalizePresetId,
} from './logic/snapLayoutPresets.js';

const SYSTEM_KEYBINDING_SCHEMAS = [
    {schemaId: 'org.gnome.desktop.wm.keybindings', source: 'GNOME WM'},
    {schemaId: 'org.gnome.shell.keybindings', source: 'GNOME Shell'},
    {schemaId: 'org.gnome.mutter.keybindings', source: 'GNOME Mutter'},
    {schemaId: 'org.gnome.shell.extensions.nomon-island', source: 'Nomon Island', uuid: 'island@nomon.local'},
    {schemaId: 'org.gnome.shell.extensions.nomon-clip', source: 'Nomon Clip', uuid: 'clip@nomon.local'},
    {schemaId: 'org.gnome.shell.extensions.nomon-focus', source: 'Nomon Focus', uuid: 'focus@nomon.local'},
    {schemaId: 'org.gnome.shell.extensions.nomon-file', source: 'Nomon File', uuid: 'file@nomon.local'},
];

const AUTO_PAD_ACTIVE_SUBTITLE =
    'Automatically inset newly maximized normal windows within the monitor work area.';
const AUTO_PAD_PAUSED_SUBTITLE =
    'Paused while Auto-tile windows is enabled (auto-tiling manages all normal windows).';
const AUTO_PAD_INSET_OFF_SUBTITLE =
    'Paused while Inset framing is disabled.';
const INTERNAL_STATE_KEY_SET = new Set(INTERNAL_INSET_STATE_KEYS);

function lookupKeybindingSchema(defaultSource, schemaId, uuid) {
    let schema = defaultSource?.lookup(schemaId, true) ?? null;
    if (schema || !uuid)
        return schema;

    try {
        const schemaDir = GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'gnome-shell',
            'extensions',
            uuid,
            'schemas',
        ]);
        const extSource = Gio.SettingsSchemaSource.new_from_directory(
            schemaDir,
            defaultSource,
            false
        );
        schema = extSource?.lookup(schemaId, false) ?? null;
    } catch {
        // Sibling extension schema is not installed
    }
    return schema;
}

function readSystemKeybindings() {
    const bindings = [];
    const defaultSource = Gio.SettingsSchemaSource.get_default();
    if (!defaultSource)
        return bindings;

    for (const {schemaId, source, uuid} of SYSTEM_KEYBINDING_SCHEMAS) {
        try {
            const schema = lookupKeybindingSchema(defaultSource, schemaId, uuid);
            if (!schema)
                continue;

            const sysSettings = new Gio.Settings({settings_schema: schema});
            for (const key of schema.list_keys()) {
                try {
                    const keyObj = schema.get_key(key);
                    if (keyObj.get_value_type().dup_string() !== 'as')
                        continue;
                    const accelerators = sysSettings.get_strv(key).filter(isValidAcceleratorString);
                    if (accelerators.length > 0)
                        bindings.push({source, label: key, accelerators});
                } catch {
                    // Skip unreadable key
                }
            }
        } catch {
            // Schema unavailable on this system
        }
    }

    return bindings;
}

function acceleratorsEqual(a = [], b = []) {
    const normA = a.map(normalizeAccelerator).filter(Boolean);
    const normB = b.map(normalizeAccelerator).filter(Boolean);
    if (normA.length !== normB.length)
        return false;
    return normA.every((val, idx) => val === normB[idx]);
}

const MODIFIER_KEYVALS = new Set([
    Gdk.KEY_Shift_L,
    Gdk.KEY_Shift_R,
    Gdk.KEY_Control_L,
    Gdk.KEY_Control_R,
    Gdk.KEY_Alt_L,
    Gdk.KEY_Alt_R,
    Gdk.KEY_Meta_L,
    Gdk.KEY_Meta_R,
    Gdk.KEY_Super_L,
    Gdk.KEY_Super_R,
    Gdk.KEY_Hyper_L,
    Gdk.KEY_Hyper_R,
    Gdk.KEY_ISO_Level3_Shift,
    Gdk.KEY_ISO_Level5_Shift,
    Gdk.KEY_Caps_Lock,
    Gdk.KEY_Num_Lock,
    Gdk.KEY_Scroll_Lock,
]);

function isFunctionKey(keyval) {
    return keyval >= Gdk.KEY_F1 && keyval <= Gdk.KEY_F35;
}

function validateShortcutAccelerator(accelerator) {
    if (!isValidAcceleratorString(accelerator))
        return false;

    try {
        const [ok, keyval, mods] = Gtk.accelerator_parse(accelerator);
        return Boolean(ok && keyval && Gtk.accelerator_valid(keyval, mods));
    } catch {
        return false;
    }
}

function formatAcceleratorLabel(accelerator, disabledText = 'Disabled') {
    if (!validateShortcutAccelerator(accelerator))
        return disabledText;

    try {
        const [ok, keyval, mods] = Gtk.accelerator_parse(accelerator);
        if (ok && keyval) {
            const label = Gtk.accelerator_get_label(keyval, mods);
            if (label && label.trim().length > 0)
                return label;
        }
    } catch {
        // Fall through to disabledText
    }

    return disabledText;
}

export default class NomonInsetPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        const cleanupSignals = () => {
            while (signalIds.length > 0) {
                const id = signalIds.pop();
                try {
                    settings.disconnect(id);
                } catch {
                    // Settings or handler already disconnected
                }
            }
        };
        window.connect('destroy', cleanupSignals);

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        // Behavior group
        const behaviorGroup = new Adw.PreferencesGroup({
            title: 'Behavior',
            description: 'Configure Inset framing, edge-to-edge tiling, and clearances without reserving workspace struts.',
        });
        page.add(behaviorGroup);

        this._addSwitch(
            behaviorGroup,
            settings,
            'inset-enabled',
            'Enable Inset framing',
            'Apply outer margins and clearances around windows. Turn off for edge-to-edge tiling.'
        );
        const autoPadRow = this._addSwitch(
            behaviorGroup,
            settings,
            'auto-pad-maximize',
            'Auto-pad maximized windows',
            AUTO_PAD_ACTIVE_SUBTITLE
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'auto-tile',
            'Auto-tile windows',
            'Automatically split and arrange open windows on each workspace (edge-to-edge when Inset framing is off).'
        );

        const respectIslandRow = this._addSwitch(
            behaviorGroup,
            settings,
            'respect-island-top-gap',
            'Respect Nomon Island top gap',
            'Keep padded and tiled windows below Nomon Island on the primary monitor when Nomon Island is active.'
        );
        const islandClearanceRow = this._addIntSpin(
            behaviorGroup,
            settings,
            'island-top-clearance',
            'Island top clearance (px)',
            'Override top clearance on the primary monitor when Nomon Island is active (0 = auto-detect).',
            0,
            128,
            2,
            8
        );
        const respectDockRow = this._addSwitch(
            behaviorGroup,
            settings,
            'respect-dock-gap',
            'Respect floating dock gap',
            'Keep windows clear of an active auto-hiding or intellihide Ubuntu Dock / Dash-to-Dock.'
        );
        const dockClearanceRow = this._addIntSpin(
            behaviorGroup,
            settings,
            'dock-clearance',
            'Dock clearance (px)',
            'Override clearance along an active floating dock edge (0 = auto-detect; ignored for fixed or disabled docks).',
            0,
            160,
            2,
            8
        );

        // Drag & Snap group
        const dragSnapGroup = new Adw.PreferencesGroup({
            title: 'Drag &amp; Snap',
            description: 'Configure live edge/corner snap previews, modifier-triggered multi-zone overlays, and smart BSP drag-to-tile.',
        });
        page.add(dragSnapGroup);

        this._addSwitch(
            dragSnapGroup,
            settings,
            'drag-snap-enabled',
            'Enable smart drag-to-snap',
            'Show live snap previews near monitor edges and corners, enable the multi-zone overlay, and split or swap BSP tiles on drop.'
        );

        const presetRow = this._addChoiceCombo(
            dragSnapGroup,
            settings,
            signalIds,
            'snap-layout-preset',
            'Multi-zone layout preset',
            'Zone template shown when holding the overlay modifier.',
            SNAP_LAYOUT_PRESET_OPTIONS,
            normalizePresetId
        );

        const modifierRow = this._addChoiceCombo(
            dragSnapGroup,
            settings,
            signalIds,
            'snap-overlay-modifier',
            'Multi-zone overlay modifier',
            'Key held while dragging to show the multi-zone overlay.',
            SNAP_OVERLAY_MODIFIER_OPTIONS,
            normalizeOverlayModifier
        );

        const syncDragSnapRows = () => {
            const enabled = settings.get_boolean('drag-snap-enabled');
            const autoTileActive = settings.get_boolean('auto-tile');
            presetRow.sensitive = enabled && !autoTileActive;
            modifierRow.sensitive = enabled && !autoTileActive;
        };
        signalIds.push(settings.connect('changed::drag-snap-enabled', syncDragSnapRows));
        signalIds.push(settings.connect('changed::auto-tile', syncDragSnapRows));
        syncDragSnapRows();

        // Focus Border group
        const focusBorderGroup = new Adw.PreferencesGroup({
            title: 'Focus Border',
            description: 'Highlight the active focused window with a lightweight non-interactive border overlay.',
        });
        page.add(focusBorderGroup);

        this._addSwitch(
            focusBorderGroup,
            settings,
            'focus-border-enabled',
            'Show active window focus border',
            'Draw a border around the currently focused window without reserving workspace struts.'
        );
        const focusBorderAutoTileOnlyRow = this._addSwitch(
            focusBorderGroup,
            settings,
            'focus-border-auto-tile-only',
            'Only show when auto-tiling is active',
            'Display the focus border only while automatic BSP window tiling is enabled.'
        );
        const focusBorderWidthRow = this._addIntSpin(
            focusBorderGroup,
            settings,
            'focus-border-width',
            'Border width (px)',
            'Thickness of the active window focus border (1 to 8 px).',
            MIN_FOCUS_BORDER_WIDTH,
            MAX_FOCUS_BORDER_WIDTH,
            1,
            2
        );
        const focusBorderColorRow = this._addFocusBorderColorRow(
            focusBorderGroup,
            settings,
            signalIds
        );

        const syncFocusBorderRows = () => {
            const enabled = settings.get_boolean('focus-border-enabled');
            focusBorderAutoTileOnlyRow.sensitive = enabled;
            focusBorderWidthRow.sensitive = enabled;
            focusBorderColorRow.sensitive = enabled;
        };
        signalIds.push(settings.connect('changed::focus-border-enabled', syncFocusBorderRows));
        syncFocusBorderRows();

        // Gaps group
        const gapsGroup = new Adw.PreferencesGroup({
            title: 'Gaps',
            description: 'Adjust outer work-area insets and spacing between adjacent tiled windows.',
        });
        page.add(gapsGroup);

        const topGapRow = this._addIntSpin(
            gapsGroup,
            settings,
            'top-gap',
            'Top gap (px)',
            'Outer margin along the top edge of the work area.',
            0,
            128,
            2,
            8
        );
        const bottomGapRow = this._addIntSpin(
            gapsGroup,
            settings,
            'bottom-gap',
            'Bottom gap (px)',
            'Outer margin along the bottom edge of the work area.',
            0,
            128,
            2,
            8
        );
        const sideGapRow = this._addIntSpin(
            gapsGroup,
            settings,
            'side-gap',
            'Side gap (px)',
            'Outer margin along the left and right edges of the work area.',
            0,
            128,
            2,
            8
        );
        this._addIntSpin(
            gapsGroup,
            settings,
            'inner-gap',
            'Inner gap (px)',
            'Spacing between adjacent tiled windows (applies both with and without Inset framing).',
            0,
            128,
            2,
            8
        );
        const smartGapsRow = new Adw.SwitchRow({
            title: 'Smart outer gaps',
            subtitle: 'Hide outer monitor gaps when only a single tiled window is open on that monitor.',
        });
        settings.bind('smart-gaps', smartGapsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        gapsGroup.add(smartGapsRow);

        const syncInsetDependentRows = () => {
            const insetEnabled = settings.get_boolean('inset-enabled');
            const autoTileActive = settings.get_boolean('auto-tile');
            autoPadRow.sensitive = insetEnabled && !autoTileActive;
            if (autoTileActive)
                autoPadRow.subtitle = AUTO_PAD_PAUSED_SUBTITLE;
            else if (!insetEnabled)
                autoPadRow.subtitle = AUTO_PAD_INSET_OFF_SUBTITLE;
            else
                autoPadRow.subtitle = AUTO_PAD_ACTIVE_SUBTITLE;

            respectIslandRow.sensitive = insetEnabled;
            islandClearanceRow.sensitive = insetEnabled && settings.get_boolean('respect-island-top-gap');
            respectDockRow.sensitive = insetEnabled;
            dockClearanceRow.sensitive = insetEnabled && settings.get_boolean('respect-dock-gap');
            topGapRow.sensitive = insetEnabled;
            bottomGapRow.sensitive = insetEnabled;
            sideGapRow.sensitive = insetEnabled;
            smartGapsRow.sensitive = insetEnabled && autoTileActive;
        };
        signalIds.push(settings.connect('changed::inset-enabled', syncInsetDependentRows));
        signalIds.push(settings.connect('changed::auto-tile', syncInsetDependentRows));
        signalIds.push(settings.connect('changed::respect-island-top-gap', syncInsetDependentRows));
        signalIds.push(settings.connect('changed::respect-dock-gap', syncInsetDependentRows));
        syncInsetDependentRows();

        // Floating Applications group
        const floatingAppsGroup = new Adw.PreferencesGroup({
            title: 'Floating Applications',
            description: 'Applications matching these WM_CLASS values stay floating during automatic BSP tiling. Changes apply immediately.',
        });
        page.add(floatingAppsGroup);

        this._addFloatingAppsSection(floatingAppsGroup, window, settings, signalIds);

        const allShortcutSpecs = [
            ...AUTO_TILE_KEYBINDING_KEYS,
            ...TILE_KEYBINDING_KEYS,
        ];
        const systemBindings = readSystemKeybindings();
        const shortcutRows = new Map();

        const refreshAllShortcutConflicts = () => {
            const insetBindings = allShortcutSpecs.map(({key, label}) => ({
                key,
                label,
                accelerators: settings.get_strv(key),
            }));
            const conflicts = findShortcutConflicts(insetBindings, systemBindings);

            for (const [key, entry] of shortcutRows.entries()) {
                const rawShortcuts = settings.get_strv(key);
                const hasInvalidShortcut = rawShortcuts.some(
                    accel => typeof accel === 'string' && accel.trim().length > 0 && !validateShortcutAccelerator(accel)
                );
                const keyConflicts = conflicts.get(key) ?? [];
                const warnings = [];
                if (hasInvalidShortcut)
                    warnings.push('Invalid shortcut format');
                if (keyConflicts.length > 0) {
                    const summary = keyConflicts
                        .map(item => (item.type === 'system'
                            ? `${item.source} (${item.label})`
                            : item.label))
                        .join(', ');
                    warnings.push(`Conflicts with ${summary}`);
                }

                if (warnings.length > 0) {
                    const message = warnings.join(' · ');
                    entry.row.subtitle = message;
                    entry.conflictIcon.tooltip_text = message;
                    entry.conflictIcon.visible = true;
                } else {
                    entry.row.subtitle = '';
                    entry.conflictIcon.tooltip_text = '';
                    entry.conflictIcon.visible = false;
                }
            }
        };

        // Auto-Tiling Shortcuts group
        const autoTileShortcutsGroup = new Adw.PreferencesGroup({
            title: 'Auto-Tiling Shortcuts',
            description: 'Control automatic BSP tiling, floating exceptions, temporary zoom, primary promotion, directional focus switching, split rotation, split resizing, and neighbor swaps.',
        });
        page.add(autoTileShortcutsGroup);

        for (const {key, label} of AUTO_TILE_KEYBINDING_KEYS) {
            const entry = this._addShortcutRow(
                autoTileShortcutsGroup,
                window,
                settings,
                signalIds,
                key,
                label,
                refreshAllShortcutConflicts
            );
            shortcutRows.set(key, entry);
        }

        // Shortcuts group
        const shortcutsGroup = new Adw.PreferencesGroup({
            title: 'Manual Tiling Shortcuts',
            description: 'Configure global shortcuts for gap-aware fill, half, quarter, third, and two-thirds tiling.',
        });
        page.add(shortcutsGroup);

        for (const {key, label} of TILE_KEYBINDING_KEYS) {
            const entry = this._addShortcutRow(
                shortcutsGroup,
                window,
                settings,
                signalIds,
                key,
                label,
                refreshAllShortcutConflicts
            );
            shortcutRows.set(key, entry);
        }

        refreshAllShortcutConflicts();

        // Reset group
        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        page.add(resetGroup);

        this._addResetRow(resetGroup, window, settings);
    }

    _addSwitch(group, settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        group.add(row);
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _addChoiceCombo(group, settings, signalIds, key, title, subtitle, options, normalizeFn) {
        const labels = options.map(opt => opt.label);
        const model = Gtk.StringList.new(labels);
        const row = new Adw.ComboRow({
            title,
            subtitle,
            model,
        });

        const indexForValue = value => {
            const normalized = normalizeFn(value);
            const idx = options.findIndex(opt => opt.id === normalized);
            return idx >= 0 ? idx : 0;
        };

        let updating = false;
        const syncFromSettings = () => {
            const idx = indexForValue(settings.get_string(key));
            if (row.selected !== idx) {
                updating = true;
                row.selected = idx;
                updating = false;
            }
        };

        row.connect('notify::selected', () => {
            if (updating)
                return;
            const opt = options[row.selected];
            if (opt && settings.get_string(key) !== opt.id)
                settings.set_string(key, opt.id);
        });

        signalIds.push(settings.connect(`changed::${key}`, syncFromSettings));
        syncFromSettings();
        group.add(row);
        return row;
    }

    _addIntSpin(group, settings, key, title, subtitle, min, max, step, pageIncrement = step) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            adjustment: new Gtk.Adjustment({
                lower: min,
                upper: max,
                step_increment: step,
                page_increment: pageIncrement,
                value: settings.get_int(key),
            }),
        });
        group.add(row);
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _addFocusBorderColorRow(group, settings, signalIds) {
        let syncing = false;
        const row = new Adw.ActionRow({
            title: 'Border color',
            subtitle: 'Accent color used for the active window focus border.',
            use_markup: false,
        });

        const dialog = new Gtk.ColorDialog({
            with_alpha: false,
            title: 'Choose Focus Border Color',
        });
        const colorBtn = new Gtk.ColorDialogButton({
            dialog,
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Choose active window focus border color',
        });
        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Reset border color to default',
        });
        if (typeof resetBtn.update_property === 'function' && Gtk.AccessibleProperty?.LABEL !== undefined) {
            resetBtn.update_property(
                [Gtk.AccessibleProperty.LABEL],
                ['Reset border color to default']
            );
        }

        const syncFromSettings = () => {
            if (syncing)
                return;
            syncing = true;
            try {
                const hex = normalizeFocusBorderColor(settings.get_string('focus-border-color'));
                const rgba = new Gdk.RGBA();
                rgba.parse(hex);
                colorBtn.rgba = rgba;
                resetBtn.sensitive = hex !== DEFAULT_FOCUS_BORDER_COLOR;
            } finally {
                syncing = false;
            }
        };

        colorBtn.connect('notify::rgba', () => {
            if (syncing)
                return;
            syncing = true;
            try {
                const rgba = colorBtn.rgba;
                const hex = rgbToHex(
                    Math.round(rgba.red * 255),
                    Math.round(rgba.green * 255),
                    Math.round(rgba.blue * 255)
                );
                if (settings.get_string('focus-border-color').toLowerCase() !== hex)
                    settings.set_string('focus-border-color', hex);
                resetBtn.sensitive = hex !== DEFAULT_FOCUS_BORDER_COLOR;
            } finally {
                syncing = false;
            }
        });

        resetBtn.connect('clicked', () => {
            settings.reset('focus-border-color');
        });

        row.add_suffix(colorBtn);
        row.add_suffix(resetBtn);
        row.set_activatable_widget(colorBtn);
        group.add(row);

        signalIds.push(settings.connect('changed::focus-border-color', syncFromSettings));
        syncFromSettings();
        return row;
    }

    _addShortcutRow(group, window, settings, signalIds, key, title, onAnyShortcutChanged) {
        const row = new Adw.ActionRow({
            title,
            activatable: true,
            use_markup: false,
        });

        const conflictIcon = new Gtk.Image({
            icon_name: 'dialog-warning-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['warning'],
            visible: false,
        });

        const shortcutLabel = new Gtk.Label({
            label: 'Disabled',
            valign: Gtk.Align.CENTER,
            css_classes: ['dimmed'],
        });

        const editBtn = new Gtk.Button({
            label: 'Set',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Capture a new keyboard shortcut',
        });

        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Reset shortcut to default',
        });

        const clearBtn = new Gtk.Button({
            icon_name: 'edit-clear-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Disable shortcut',
        });

        const readDefaultShortcuts = () => {
            try {
                const defaultVariant = settings.get_default_value(key);
                return defaultVariant ? defaultVariant.deep_unpack() : [];
            } catch {
                return [];
            }
        };

        const syncShortcutUi = () => {
            const shortcuts = settings.get_strv(key);
            const nonEmpty = shortcuts.filter(entry => typeof entry === 'string' && entry.trim().length > 0);
            const activeAccel = nonEmpty.find(validateShortcutAccelerator) ?? '';
            const formatted = activeAccel ? formatAcceleratorLabel(activeAccel, 'Disabled') : 'Disabled';
            const isActive = activeAccel.length > 0 && formatted !== 'Disabled';
            shortcutLabel.label = isActive
                ? formatted
                : (nonEmpty.length > 0 ? 'Invalid' : 'Disabled');
            if (isActive) {
                shortcutLabel.remove_css_class('dimmed');
                shortcutLabel.add_css_class('caption');
            } else {
                shortcutLabel.remove_css_class('caption');
                shortcutLabel.add_css_class('dimmed');
            }
            clearBtn.sensitive = nonEmpty.length > 0;
            resetBtn.sensitive = !acceleratorsEqual(shortcuts, readDefaultShortcuts());
            onAnyShortcutChanged?.();
        };

        const openCaptureDialog = () => {
            this._openShortcutCaptureDialog(window, settings, key, title);
        };

        row.add_suffix(conflictIcon);
        row.add_suffix(shortcutLabel);
        row.add_suffix(editBtn);
        row.add_suffix(resetBtn);
        row.add_suffix(clearBtn);
        row.set_activatable_widget(editBtn);

        editBtn.connect('clicked', openCaptureDialog);
        resetBtn.connect('clicked', () => {
            settings.reset(key);
        });
        clearBtn.connect('clicked', () => {
            settings.set_strv(key, []);
        });

        const changedId = settings.connect(`changed::${key}`, syncShortcutUi);
        signalIds.push(changedId);

        syncShortcutUi();
        group.add(row);
        return {row, conflictIcon};
    }

    _openShortcutCaptureDialog(parentWindow, settings, key, title) {
        const dialog = new Adw.Dialog({
            title: `Set Shortcut — ${title}`,
            content_width: 380,
            content_height: 220,
            can_close: true,
        });

        const toolbarView = new Adw.ToolbarView();
        toolbarView.add_top_bar(new Adw.HeaderBar());

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 24,
            margin_bottom: 24,
            margin_start: 24,
            margin_end: 24,
            valign: Gtk.Align.CENTER,
            halign: Gtk.Align.CENTER,
        });

        const promptLabel = new Gtk.Label({
            label: 'Press a new shortcut combination',
            css_classes: ['title-3'],
        });
        const hintLabel = new Gtk.Label({
            label: 'Press Escape to cancel, or Backspace to disable.',
            css_classes: ['dimmed'],
            wrap: true,
            justify: Gtk.Justification.CENTER,
        });
        const errorLabel = new Gtk.Label({
            label: '',
            css_classes: ['error'],
            visible: false,
            wrap: true,
            justify: Gtk.Justification.CENTER,
        });

        box.append(promptLabel);
        box.append(hintLabel);
        box.append(errorLabel);
        toolbarView.set_content(box);
        dialog.set_child(toolbarView);

        let inhibitedSurface = null;

        const inhibitShortcuts = () => {
            if (inhibitedSurface)
                return;
            const surface = dialog.get_root?.()?.get_surface?.()
                ?? parentWindow?.get_native?.()?.get_surface?.()
                ?? parentWindow?.get_surface?.()
                ?? null;
            if (surface && typeof surface.inhibit_system_shortcuts === 'function') {
                try {
                    surface.inhibit_system_shortcuts(null);
                    inhibitedSurface = surface;
                } catch {
                    // Compositor or backend does not support shortcut inhibition
                }
            }
        };

        const restoreShortcuts = () => {
            if (!inhibitedSurface)
                return;
            const surface = inhibitedSurface;
            inhibitedSurface = null;
            if (typeof surface.restore_system_shortcuts === 'function') {
                try {
                    surface.restore_system_shortcuts();
                } catch {
                    // Surface already destroyed or inhibition already released
                }
            }
        };

        dialog.connect('map', inhibitShortcuts);
        dialog.connect('closed', restoreShortcuts);
        dialog.connect('destroy', restoreShortcuts);

        const keyController = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
        });
        keyController.connect('key-pressed', (_controller, keyval, _keycode, state) => {
            const mods = state & Gtk.accelerator_get_default_mod_mask();

            if (keyval === Gdk.KEY_Escape && mods === 0) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (keyval === Gdk.KEY_BackSpace && mods === 0) {
                settings.set_strv(key, []);
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (MODIFIER_KEYVALS.has(keyval))
                return Gdk.EVENT_STOP;

            const nonShiftMask =
                Gdk.ModifierType.CONTROL_MASK |
                Gdk.ModifierType.ALT_MASK |
                Gdk.ModifierType.SUPER_MASK |
                Gdk.ModifierType.META_MASK |
                Gdk.ModifierType.HYPER_MASK;

            const hasPrimaryModifier = (mods & nonShiftMask) !== 0;
            if ((!hasPrimaryModifier && !isFunctionKey(keyval)) || !Gtk.accelerator_valid(keyval, mods)) {
                errorLabel.label = 'Include Ctrl, Alt, or Super with a key, or press a function key.';
                errorLabel.visible = true;
                return Gdk.EVENT_STOP;
            }

            const accelerator = Gtk.accelerator_name(keyval, mods);
            if (!validateShortcutAccelerator(accelerator)) {
                errorLabel.label = 'Invalid keyboard shortcut combination.';
                errorLabel.visible = true;
                return Gdk.EVENT_STOP;
            }

            settings.set_strv(key, [accelerator]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });

        dialog.add_controller(keyController);
        dialog.present(parentWindow);
        inhibitShortcuts();
    }

    _addFloatingAppsSection(group, window, settings, signalIds) {
        const entryRow = new Adw.EntryRow({
            title: 'Add application WM_CLASS',
            show_apply_button: false,
        });

        const addBtn = new Gtk.Button({
            icon_name: 'list-add-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Add application class to floating list',
            sensitive: false,
        });
        if (typeof addBtn.update_property === 'function' && Gtk.AccessibleProperty?.LABEL !== undefined) {
            addBtn.update_property(
                [Gtk.AccessibleProperty.LABEL],
                ['Add application class to floating list']
            );
        }

        const submitClassEntry = () => {
            const raw = entryRow.get_text();
            const current = settings.get_strv('floating-app-classes');
            const result = addFloatingAppClass(current, raw);
            if (!result.value)
                return;

            if (!result.added) {
                if (typeof window.add_toast === 'function') {
                    const toast = new Adw.Toast({use_markup: false});
                    toast.set_title(`${result.value} is already in the floating list`);
                    window.add_toast(toast);
                }
                return;
            }

            settings.set_strv('floating-app-classes', result.classes);
            entryRow.set_text('');
        };

        entryRow.connect('changed', () => {
            addBtn.sensitive = entryRow.get_text().trim().length > 0;
        });
        entryRow.connect('entry-activated', submitClassEntry);
        addBtn.connect('clicked', submitClassEntry);

        entryRow.add_suffix(addBtn);
        group.add(entryRow);

        let renderedRows = [];

        const syncFloatingAppRows = () => {
            for (const row of renderedRows)
                group.remove(row);
            renderedRows = [];

            const classes = normalizeFloatingAppClasses(settings.get_strv('floating-app-classes'));
            if (classes.length === 0) {
                const emptyRow = new Adw.ActionRow({
                    title: 'No excluded applications',
                    subtitle: 'Add a WM_CLASS above or use the Toggle App Floating Rule shortcut on a focused window.',
                    use_markup: false,
                    sensitive: false,
                });
                group.add(emptyRow);
                renderedRows.push(emptyRow);
                return;
            }

            for (const className of classes) {
                const row = new Adw.ActionRow({use_markup: false});
                row.set_title(className);

                const removeBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                    tooltip_text: `Remove ${className} from floating applications`,
                });
                if (typeof removeBtn.update_property === 'function' && Gtk.AccessibleProperty?.LABEL !== undefined) {
                    removeBtn.update_property(
                        [Gtk.AccessibleProperty.LABEL],
                        [`Remove ${className} from floating applications`]
                    );
                }

                removeBtn.connect('clicked', () => {
                    const current = settings.get_strv('floating-app-classes');
                    const result = removeFloatingAppClass(current, className);
                    if (result.removed)
                        settings.set_strv('floating-app-classes', result.classes);
                });

                row.add_suffix(removeBtn);
                group.add(row);
                renderedRows.push(row);
            }
        };

        signalIds.push(settings.connect('changed::floating-app-classes', syncFloatingAppRows));
        syncFloatingAppRows();
    }

    _addResetRow(group, window, settings) {
        const row = new Adw.ActionRow({
            title: 'Reset all settings',
            subtitle: 'Restore every Nomon Inset preference and shortcut to its default value.',
        });

        const resetBtn = new Gtk.Button({
            label: 'Reset to Defaults',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });

        resetBtn.connect('clicked', () => {
            const confirmDialog = new Adw.AlertDialog({
                heading: 'Reset All Settings?',
                body: 'This will restore all Nomon Inset preferences and keybindings to their default values.',
            });
            confirmDialog.add_response('cancel', 'Cancel');
            confirmDialog.add_response('reset', 'Reset');
            confirmDialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            confirmDialog.set_default_response('cancel');
            confirmDialog.set_close_response('cancel');

            confirmDialog.connect('response', (_dialog, response) => {
                if (response !== 'reset')
                    return;

                for (const key of settings.settings_schema.list_keys()) {
                    if (INTERNAL_STATE_KEY_SET.has(key))
                        continue;
                    settings.reset(key);
                }

                if (typeof window.add_toast === 'function')
                    window.add_toast(new Adw.Toast({title: 'Settings reset to defaults'}));
            });

            confirmDialog.present(window);
        });

        row.add_suffix(resetBtn);
        group.add(row);
        return row;
    }
}
