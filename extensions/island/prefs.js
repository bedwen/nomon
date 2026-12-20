/**
 * prefs.js
 *
 * GTK 4 + Libadwaita preferences window for Nomon Island.
 */

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    MAX_PILL_ITEMS,
    applyLegacyToggleToPillItems,
    arePillItemListsEqual,
    canAddPillItem,
    canRemovePillItem,
    getPillItemDefinition,
    sanitizePillItems,
} from './logic/pillCustomizationLogic.js';

const TOGGLE_SHORTCUT_KEY = 'toggle-island-shortcut';
const ANIMATION_SPEED_KEY = 'animation-speed';
const WORKSPACE_INDICATOR_STYLE_KEY = 'workspace-indicator-style';
const PILL_ITEMS_KEY = 'pill-items';
const SHOW_WORKSPACE_KEY = 'show-workspace-indicator';
const SHOW_STATS_KEY = 'show-system-stats';
const WORKSPACE_SWITCH_SUBTITLE = 'Display the active workspace indicator in the compact pill. Click it to toggle Overview.';
const STATS_SWITCH_SUBTITLE = 'Reads /proc asynchronously. Sampling pauses while the island is hidden.';
const WORKSPACE_STYLE_LABELS = ['GNOME Dots', 'Numbers'];
const WORKSPACE_STYLE_VALUES = ['dots', 'numbers'];
const MIN_SPEED_FACTOR = 0.5;
const MAX_SPEED_FACTOR = 2.0;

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

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function durationScaleToSpeed(durationScale) {
    const safeScale = Number.isFinite(durationScale) && durationScale > 0 ? durationScale : 1.0;
    return clamp(Math.round((1.0 / safeScale) * 10) / 10, MIN_SPEED_FACTOR, MAX_SPEED_FACTOR);
}

function speedToDurationScale(speed) {
    const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1.0;
    return clamp(Math.round((1.0 / safeSpeed) * 100) / 100, MIN_SPEED_FACTOR, MAX_SPEED_FACTOR);
}

function isFunctionKey(keyval) {
    return keyval >= Gdk.KEY_F1 && keyval <= Gdk.KEY_F35;
}

export default class DynamicIslandPreferences extends ExtensionPreferences {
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
            description: 'Configure panel replacement, hover expansion, and fullscreen visibility.',
        });
        page.add(behaviorGroup);

        this._addSwitch(
            behaviorGroup,
            settings,
            'hide-top-panel',
            'Hide GNOME top panel',
            'Replaces the default top bar with the Nomon Island.'
        );
        const showPanelInOverviewRow = this._addSwitch(
            behaviorGroup,
            settings,
            'show-panel-in-overview',
            'Show top panel in Overview',
            'Temporarily reveal the default top bar inside Activities Overview.'
        );
        settings.bind('hide-top-panel', showPanelInOverviewRow, 'sensitive', Gio.SettingsBindFlags.GET);

        this._addSwitch(
            behaviorGroup,
            settings,
            'hide-in-fullscreen',
            'Auto-hide in fullscreen',
            'Slide the island away in fullscreen. Disable to keep it always visible above fullscreen windows without reserving workspace space.'
        );
        const fullscreenHoverRevealRow = this._addSwitch(
            behaviorGroup,
            settings,
            'fullscreen-hover-reveal',
            'Reveal on top-edge hover in fullscreen',
            'Move the pointer to the top screen edge to slide the island down during fullscreen.'
        );
        settings.bind('hide-in-fullscreen', fullscreenHoverRevealRow, 'sensitive', Gio.SettingsBindFlags.GET);

        const expandOnHoverRow = this._addSwitch(
            behaviorGroup,
            settings,
            'expand-on-hover',
            'Expand on hover',
            'Smoothly expand the island when hovering over it. Inactive while Micro-capsule resting mode is enabled.'
        );
        settings.bind(
            'micro-pill-mode',
            expandOnHoverRow,
            'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'show-notification-banners',
            'Live push notifications',
            'Smoothly preview incoming notifications directly inside the island.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'theme-shell-menus',
            'Match Quick Settings & Calendar colors',
            'Style Quick Settings and Calendar popups with the Nomon Island obsidian palette.'
        );

        // Shortcuts group
        const shortcutsGroup = new Adw.PreferencesGroup({
            title: 'Shortcuts',
            description: 'Configure global keyboard shortcuts for toggling the island.',
        });
        page.add(shortcutsGroup);

        this._addShortcutRow(shortcutsGroup, window, settings, signalIds);

        // Workspaces group
        const workspacesGroup = new Adw.PreferencesGroup({
            title: 'Workspaces',
            description: 'Configure the compact workspace badge and scroll-wheel workspace switching.',
        });
        page.add(workspacesGroup);

        const showWorkspaceRow = this._addSwitch(
            workspacesGroup,
            settings,
            'show-workspace-indicator',
            'Show workspace indicator',
            WORKSPACE_SWITCH_SUBTITLE
        );
        this._addWorkspaceStyleRow(workspacesGroup, settings, signalIds);
        this._addSwitch(
            workspacesGroup,
            settings,
            'workspace-scroll-switch',
            'Scroll on pill to switch workspaces',
            'Use the mouse scroll wheel over the compact pill to step between workspaces. When disabled, scrolling adjusts system volume.'
        );

        // System stats group
        const statsGroup = new Adw.PreferencesGroup({
            title: 'System Stats',
            description: 'Show lightweight live system information inside the compact pill.',
        });
        page.add(statsGroup);

        const showStatsRow = this._addSwitch(
            statsGroup,
            settings,
            'show-system-stats',
            'Show CPU and memory usage',
            STATS_SWITCH_SUBTITLE
        );
        const statsTempRow = this._addSwitch(
            statsGroup,
            settings,
            'stats-show-temperature',
            'Show CPU temperature',
            'Adds the temperature when a supported hardware sensor is found.'
        );
        const statsIntervalRow = this._addIntSpin(
            statsGroup,
            settings,
            'stats-update-interval',
            'Update interval (seconds)',
            'Higher values use less CPU.',
            1,
            10,
            1
        );
        settings.bind('show-system-stats', statsTempRow, 'sensitive', Gio.SettingsBindFlags.GET);
        settings.bind('show-system-stats', statsIntervalRow, 'sensitive', Gio.SettingsBindFlags.GET);

        // Layout & Animation group
        const layoutGroup = new Adw.PreferencesGroup({
            title: 'Layout & Motion',
            description: 'Fine-tune dimensions, spacing, and spring animation timing.',
        });
        page.add(layoutGroup);

        this._addSwitch(
            layoutGroup,
            settings,
            'top-hugging-mode',
            'Slim top-hugging mode',
            'Attach a slimmer pill flush against the top screen edge without reserving workspace space.'
        );
        this._addSwitch(
            layoutGroup,
            settings,
            'micro-pill-mode',
            'Micro-capsule resting mode',
            'Shrink the idle island into a tiny dot capsule; hover to reveal the full compact pill.'
        );
        const topMarginRow = this._addIntSpin(
            layoutGroup,
            settings,
            'top-margin',
            'Top margin (px)',
            'Distance from the top edge of the screen.',
            0,
            32,
            1
        );
        settings.bind(
            'top-hugging-mode',
            topMarginRow,
            'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN
        );
        this._addIntSpin(
            layoutGroup,
            settings,
            'compact-width',
            'Compact width (px)',
            'Base width of the idle pill.',
            80,
            320,
            4
        );
        const compactHeightRow = this._addIntSpin(
            layoutGroup,
            settings,
            'compact-height',
            'Compact height (px)',
            'Height of the idle pill.',
            26,
            44,
            1,
            4
        );
        settings.bind(
            'top-hugging-mode',
            compactHeightRow,
            'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN
        );
        this._addIntSpin(
            layoutGroup,
            settings,
            'expanded-width',
            'Expanded width (px)',
            'Width of the expanded card.',
            300,
            540,
            8
        );
        this._addAnimationSpeedRow(layoutGroup, settings, signalIds);

        // Compact Pill customization group
        const pillGroup = new Adw.PreferencesGroup({
            title: 'Compact Pill Layout',
            description: 'Click the Edit (pencil) button in the expanded Island header to add, remove, or drag-reorder compact pill modules.',
        });
        page.add(pillGroup);
        this._addPillLayoutRow(pillGroup, window, settings, signalIds);
        this._bindPillToggleConstraints(settings, {showWorkspaceRow, showStatsRow}, signalIds);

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

    _addAnimationSpeedRow(group, settings, signalIds) {
        let syncing = false;

        const row = new Adw.SpinRow({
            title: 'Animation speed',
            subtitle: 'Higher values play transitions faster (0.5x slower – 2.0x faster).',
            digits: 1,
            adjustment: new Gtk.Adjustment({
                lower: MIN_SPEED_FACTOR,
                upper: MAX_SPEED_FACTOR,
                step_increment: 0.1,
                value: durationScaleToSpeed(settings.get_double(ANIMATION_SPEED_KEY)),
            }),
        });
        group.add(row);

        row.connect('notify::value', () => {
            if (syncing)
                return;

            syncing = true;
            try {
                const nextScale = speedToDurationScale(row.value);
                if (Math.abs(settings.get_double(ANIMATION_SPEED_KEY) - nextScale) > 0.001)
                    settings.set_double(ANIMATION_SPEED_KEY, nextScale);
            } finally {
                syncing = false;
            }
        });

        const changedId = settings.connect(`changed::${ANIMATION_SPEED_KEY}`, () => {
            if (syncing)
                return;

            syncing = true;
            try {
                row.value = durationScaleToSpeed(settings.get_double(ANIMATION_SPEED_KEY));
            } finally {
                syncing = false;
            }
        });
        signalIds.push(changedId);

        return row;
    }

    _addWorkspaceStyleRow(group, settings, signalIds) {
        let syncing = false;
        const styleToIndex = value => {
            const idx = WORKSPACE_STYLE_VALUES.indexOf(value);
            return idx >= 0 ? idx : WORKSPACE_STYLE_VALUES.indexOf('numbers');
        };

        const row = new Adw.ComboRow({
            title: 'Workspace indicator style',
            subtitle: 'Choose between GNOME-style dots with an active dash or numbered pills.',
            model: Gtk.StringList.new(WORKSPACE_STYLE_LABELS),
            selected: styleToIndex(settings.get_string(WORKSPACE_INDICATOR_STYLE_KEY)),
        });
        group.add(row);

        row.connect('notify::selected', () => {
            if (syncing)
                return;

            const nextValue = WORKSPACE_STYLE_VALUES[row.selected] ?? 'numbers';
            syncing = true;
            try {
                if (settings.get_string(WORKSPACE_INDICATOR_STYLE_KEY) !== nextValue)
                    settings.set_string(WORKSPACE_INDICATOR_STYLE_KEY, nextValue);
            } finally {
                syncing = false;
            }
        });

        const changedId = settings.connect(`changed::${WORKSPACE_INDICATOR_STYLE_KEY}`, () => {
            if (syncing)
                return;

            syncing = true;
            try {
                row.selected = styleToIndex(settings.get_string(WORKSPACE_INDICATOR_STYLE_KEY));
            } finally {
                syncing = false;
            }
        });
        signalIds.push(changedId);

        return row;
    }

    _addShortcutRow(group, window, settings, signalIds) {
        const row = new Adw.ActionRow({
            title: 'Toggle Nomon Island',
            subtitle: 'Reveal the pill in fullscreen or toggle the expanded island.',
            activatable: true,
        });

        const shortcutLabel = new Gtk.ShortcutLabel({
            disabled_text: 'Disabled',
            valign: Gtk.Align.CENTER,
        });

        const editBtn = new Gtk.Button({
            label: 'Set',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Capture a new keyboard shortcut',
        });

        const clearBtn = new Gtk.Button({
            icon_name: 'edit-clear-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Disable shortcut',
        });

        const syncShortcutUi = () => {
            const shortcuts = settings.get_strv(TOGGLE_SHORTCUT_KEY);
            const activeAccel = shortcuts.find(entry => entry && entry.trim().length > 0) ?? '';
            shortcutLabel.accelerator = activeAccel;
            clearBtn.sensitive = activeAccel.length > 0;
        };

        const openCaptureDialog = () => {
            this._openShortcutCaptureDialog(window, settings);
        };

        row.add_suffix(shortcutLabel);
        row.add_suffix(editBtn);
        row.add_suffix(clearBtn);
        row.set_activatable_widget(editBtn);

        editBtn.connect('clicked', openCaptureDialog);
        clearBtn.connect('clicked', () => {
            settings.set_strv(TOGGLE_SHORTCUT_KEY, []);
        });

        const changedId = settings.connect(`changed::${TOGGLE_SHORTCUT_KEY}`, syncShortcutUi);
        signalIds.push(changedId);

        syncShortcutUi();
        group.add(row);
        return row;
    }

    _openShortcutCaptureDialog(parentWindow, settings) {
        const dialog = new Gtk.Window({
            title: 'Set Shortcut',
            modal: true,
            transient_for: parentWindow,
            resizable: false,
            default_width: 380,
            default_height: 200,
        });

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
            css_classes: ['dim-label'],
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
        dialog.set_child(box);

        const keyController = new Gtk.EventControllerKey();
        keyController.connect('key-pressed', (_controller, keyval, _keycode, state) => {
            const mods = state & Gtk.accelerator_get_default_mod_mask();

            if (keyval === Gdk.KEY_Escape && mods === 0) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (keyval === Gdk.KEY_BackSpace && mods === 0) {
                settings.set_strv(TOGGLE_SHORTCUT_KEY, []);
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
            if (!accelerator)
                return Gdk.EVENT_STOP;

            settings.set_strv(TOGGLE_SHORTCUT_KEY, [accelerator]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });

        dialog.add_controller(keyController);
        dialog.present();
    }

    _addPillLayoutRow(group, window, settings, signalIds) {
        const formatSummary = () => {
            const raw = settings.get_strv(PILL_ITEMS_KEY);
            const names = raw
                .map(id => getPillItemDefinition(id)?.label)
                .filter(Boolean);
            return names.length > 0 ? names.join(' · ') : 'Default layout';
        };

        const row = new Adw.ActionRow({
            title: 'Active pill items',
            subtitle: formatSummary(),
        });

        const resetBtn = new Gtk.Button({
            label: 'Reset Pill Layout',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Restore default compact pill modules and order',
        });

        resetBtn.connect('clicked', () => {
            settings.reset(PILL_ITEMS_KEY);
            settings.reset('show-workspace-indicator');
            settings.reset('show-system-stats');
            if (typeof window.add_toast === 'function')
                window.add_toast(new Adw.Toast({title: 'Compact pill layout reset to defaults'}));
        });

        const changedId = settings.connect(`changed::${PILL_ITEMS_KEY}`, () => {
            row.subtitle = formatSummary();
        });
        signalIds.push(changedId);

        row.add_suffix(resetBtn);
        group.add(row);
        return row;
    }

    _bindPillToggleConstraints(settings, {showWorkspaceRow, showStatsRow}, signalIds) {
        let syncing = false;

        const updateRowState = (row, itemId, items, defaultSubtitle) => {
            const active = items.includes(itemId);
            if (active) {
                const removable = canRemovePillItem(items, itemId);
                row.sensitive = removable.allowed;
                row.subtitle = removable.allowed
                    ? defaultSubtitle
                    : 'At least 1 compact pill item must remain active.';
                return;
            }

            const addable = canAddPillItem(items, itemId);
            row.sensitive = addable.allowed;
            row.subtitle = addable.allowed
                ? defaultSubtitle
                : `Compact pill is full (${MAX_PILL_ITEMS} items max). Remove an item in Edit Mode to enable.`;
        };

        const syncFlagsFromItems = items => {
            const wantWorkspace = items.includes('workspace');
            if (settings.get_boolean(SHOW_WORKSPACE_KEY) !== wantWorkspace)
                settings.set_boolean(SHOW_WORKSPACE_KEY, wantWorkspace);

            const wantStats = items.includes('stats');
            if (settings.get_boolean(SHOW_STATS_KEY) !== wantStats)
                settings.set_boolean(SHOW_STATS_KEY, wantStats);
        };

        const refreshUi = () => {
            const items = sanitizePillItems(settings.get_strv(PILL_ITEMS_KEY));
            updateRowState(showWorkspaceRow, 'workspace', items, WORKSPACE_SWITCH_SUBTITLE);
            updateRowState(showStatsRow, 'stats', items, STATS_SWITCH_SUBTITLE);
        };

        const handleLegacyToggle = (itemId, key, insertIndex) => {
            if (syncing)
                return;

            syncing = true;
            try {
                const enabled = settings.get_boolean(key);
                const currentItems = sanitizePillItems(settings.get_strv(PILL_ITEMS_KEY));
                const next = applyLegacyToggleToPillItems(currentItems, itemId, enabled, insertIndex);
                if (next.changed && !arePillItemListsEqual(settings.get_strv(PILL_ITEMS_KEY), next.items))
                    settings.set_strv(PILL_ITEMS_KEY, next.items);
                syncFlagsFromItems(next.items);
            } finally {
                syncing = false;
            }
            refreshUi();
        };

        signalIds.push(settings.connect(`changed::${PILL_ITEMS_KEY}`, () => {
            if (!syncing) {
                syncing = true;
                try {
                    const items = sanitizePillItems(settings.get_strv(PILL_ITEMS_KEY));
                    syncFlagsFromItems(items);
                } finally {
                    syncing = false;
                }
            }
            refreshUi();
        }));

        signalIds.push(settings.connect(`changed::${SHOW_WORKSPACE_KEY}`, () => {
            handleLegacyToggle('workspace', SHOW_WORKSPACE_KEY, 0);
        }));

        signalIds.push(settings.connect(`changed::${SHOW_STATS_KEY}`, () => {
            handleLegacyToggle('stats', SHOW_STATS_KEY, -1);
        }));

        refreshUi();
    }

    _addResetRow(group, window, settings) {
        const row = new Adw.ActionRow({
            title: 'Reset all settings',
            subtitle: 'Restore every Nomon Island preference and shortcut to its default value.',
        });

        const resetBtn = new Gtk.Button({
            label: 'Reset to Defaults',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });

        resetBtn.connect('clicked', () => {
            const confirmDialog = new Adw.AlertDialog({
                heading: 'Reset All Settings?',
                body: 'This will restore all Nomon Island preferences and keybindings to their default values.',
            });
            confirmDialog.add_response('cancel', 'Cancel');
            confirmDialog.add_response('reset', 'Reset');
            confirmDialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            confirmDialog.set_default_response('cancel');
            confirmDialog.set_close_response('cancel');

            confirmDialog.connect('response', (_dialog, response) => {
                if (response !== 'reset')
                    return;

                for (const key of settings.settings_schema.list_keys())
                    settings.reset(key);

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
