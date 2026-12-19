/**
 * prefs.js
 *
 * GTK 4 + Libadwaita preferences window for Nomon Inset.
 * Matches the layout and interaction conventions of extensions/island/prefs.js.
 */

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {AUTO_TILE_KEYBINDING_KEYS} from './logic/bspLayout.js';
import {TILE_KEYBINDING_KEYS} from './logic/insetGeometry.js';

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
            description: 'Configure padded maximize and Nomon Island top clearance without reserving workspace struts.',
        });
        page.add(behaviorGroup);

        this._addSwitch(
            behaviorGroup,
            settings,
            'auto-pad-maximize',
            'Auto-pad maximized windows',
            'Automatically inset newly maximized normal windows within the monitor work area.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'auto-tile',
            'Auto-tile windows',
            'Automatically split and arrange open windows on each workspace inside the inset area.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'respect-island-top-gap',
            'Respect Nomon Island top gap',
            'Keep windows below Nomon Island on the primary monitor and disable micro-capsule mode while active.'
        );
        const islandClearanceRow = this._addIntSpin(
            behaviorGroup,
            settings,
            'island-top-clearance',
            'Island top clearance (px)',
            'Extra top clearance on the primary monitor (0 = auto-detect from Nomon Island).',
            0,
            128,
            2,
            8
        );
        settings.bind(
            'respect-island-top-gap',
            islandClearanceRow,
            'sensitive',
            Gio.SettingsBindFlags.GET
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'respect-dock-gap',
            'Respect floating dock gap',
            'Keep windows clear of Ubuntu Dock / Dash-to-Dock so an auto-hiding dock stays visible.'
        );
        const dockClearanceRow = this._addIntSpin(
            behaviorGroup,
            settings,
            'dock-clearance',
            'Dock clearance (px)',
            'Extra clearance along the dock edge (0 = auto-detect from dock icon size).',
            0,
            160,
            2,
            8
        );
        settings.bind(
            'respect-dock-gap',
            dockClearanceRow,
            'sensitive',
            Gio.SettingsBindFlags.GET
        );

        // Gaps group
        const gapsGroup = new Adw.PreferencesGroup({
            title: 'Gaps',
            description: 'Adjust outer work-area insets and spacing between adjacent tiled windows.',
        });
        page.add(gapsGroup);

        this._addIntSpin(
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
        this._addIntSpin(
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
        this._addIntSpin(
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
            'Spacing between adjacent tiled windows in half and quarter layouts.',
            0,
            128,
            2,
            8
        );

        // Auto-Tiling Shortcuts group
        const autoTileShortcutsGroup = new Adw.PreferencesGroup({
            title: 'Auto-Tiling Shortcuts',
            description: 'Control automatic BSP tiling, floating exceptions, split rotation, and neighbor swaps.',
        });
        page.add(autoTileShortcutsGroup);

        for (const {key, label} of AUTO_TILE_KEYBINDING_KEYS)
            this._addShortcutRow(autoTileShortcutsGroup, window, settings, signalIds, key, label);

        // Shortcuts group
        const shortcutsGroup = new Adw.PreferencesGroup({
            title: 'Manual Tiling Shortcuts',
            description: 'Configure global shortcuts for gap-aware fill, half, and quarter tiling.',
        });
        page.add(shortcutsGroup);

        for (const {key, label} of TILE_KEYBINDING_KEYS)
            this._addShortcutRow(shortcutsGroup, window, settings, signalIds, key, label);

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

    _addShortcutRow(group, window, settings, signalIds, key, title) {
        const row = new Adw.ActionRow({
            title,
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
            const shortcuts = settings.get_strv(key);
            const activeAccel = shortcuts.find(entry => entry && entry.trim().length > 0) ?? '';
            shortcutLabel.accelerator = activeAccel;
            clearBtn.sensitive = activeAccel.length > 0;
        };

        const openCaptureDialog = () => {
            this._openShortcutCaptureDialog(window, settings, key, title);
        };

        row.add_suffix(shortcutLabel);
        row.add_suffix(editBtn);
        row.add_suffix(clearBtn);
        row.set_activatable_widget(editBtn);

        editBtn.connect('clicked', openCaptureDialog);
        clearBtn.connect('clicked', () => {
            settings.set_strv(key, []);
        });

        const changedId = settings.connect(`changed::${key}`, syncShortcutUi);
        signalIds.push(changedId);

        syncShortcutUi();
        group.add(row);
        return row;
    }

    _openShortcutCaptureDialog(parentWindow, settings, key, title) {
        const dialog = new Gtk.Window({
            title: `Set Shortcut — ${title}`,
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
            if (!accelerator)
                return Gdk.EVENT_STOP;

            settings.set_strv(key, [accelerator]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });

        dialog.add_controller(keyController);
        dialog.present();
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
