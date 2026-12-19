/**
 * prefs.js
 *
 * GTK 4 + Libadwaita preferences window for Nomon Frame.
 */

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {TILING_ACTIONS} from './logic/tilingSlots.js';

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

export default class NomonFramePreferences extends ExtensionPreferences {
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

        // Page 1: General (Behavior, Gaps, Reset)
        const generalPage = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(generalPage);

        const behaviorGroup = new Adw.PreferencesGroup({
            title: 'Behavior',
            description: 'Configure macOS-style padded maximize and Nomon Island top clearance.',
        });
        generalPage.add(behaviorGroup);

        this._addSwitch(
            behaviorGroup,
            settings,
            'auto-pad-maximized',
            'Auto-pad maximized windows',
            'Automatically unmaximize normal windows and fit them inside the padded work area.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'respect-island-top-gap',
            'Respect Nomon Island top clearance',
            'Add extra top clearance below Nomon Island on the primary monitor.'
        );

        const gapsGroup = new Adw.PreferencesGroup({
            title: 'Gaps',
            description: 'Configure outer work-area margins and inner gaps between tiled windows.',
        });
        generalPage.add(gapsGroup);

        this._addIntSpin(
            gapsGroup,
            settings,
            'top-gap',
            'Top outer gap (px)',
            'Space between the top edge of the work area and managed windows.',
            0,
            128,
            2,
            8
        );
        this._addIntSpin(
            gapsGroup,
            settings,
            'bottom-gap',
            'Bottom outer gap (px)',
            'Space between the bottom edge of the work area and managed windows.',
            0,
            128,
            2,
            8
        );
        this._addIntSpin(
            gapsGroup,
            settings,
            'side-gap',
            'Side outer gap (px)',
            'Space between the left and right edges of the work area and managed windows.',
            0,
            128,
            2,
            8
        );
        this._addIntSpin(
            gapsGroup,
            settings,
            'inner-gap',
            'Inner tiling gap (px)',
            'Space between adjacent half-tiled and quarter-tiled windows.',
            0,
            128,
            2,
            8
        );

        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        generalPage.add(resetGroup);
        this._addResetRow(resetGroup, window, settings);

        // Page 2: Shortcuts (all tiling keybindings)
        const shortcutsPage = new Adw.PreferencesPage({
            title: 'Shortcuts',
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        });
        window.add(shortcutsPage);

        const shortcutsGroup = new Adw.PreferencesGroup({
            title: 'Tiling Shortcuts',
            description: 'Configure global keyboard shortcuts for padded fill, half tiling, and quarter tiling.',
        });
        shortcutsPage.add(shortcutsGroup);

        for (const action of TILING_ACTIONS) {
            this._addShortcutRow(
                shortcutsGroup,
                window,
                settings,
                signalIds,
                action
            );
        }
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

    _addShortcutRow(group, window, settings, signalIds, action) {
        const row = new Adw.ActionRow({
            title: action.title,
            subtitle: action.subtitle,
            activatable: true,
        });

        const shortcutLabel = new Gtk.ShortcutLabel({
            disabled_text: 'Disabled',
            valign: Gtk.Align.CENTER,
        });

        const editBtn = new Gtk.Button({
            label: 'Set',
            valign: Gtk.Align.CENTER,
            tooltip_text: `Capture a new shortcut for ${action.title}`,
        });

        const clearBtn = new Gtk.Button({
            icon_name: 'edit-clear-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Disable shortcut',
        });

        const syncShortcutUi = () => {
            const shortcuts = settings.get_strv(action.settingKey);
            const activeAccel = shortcuts.find(entry => entry && entry.trim().length > 0) ?? '';
            shortcutLabel.accelerator = activeAccel;
            clearBtn.sensitive = activeAccel.length > 0;
        };

        const openCaptureDialog = () => {
            this._openShortcutCaptureDialog(window, settings, action);
        };

        row.add_suffix(shortcutLabel);
        row.add_suffix(editBtn);
        row.add_suffix(clearBtn);
        row.set_activatable_widget(editBtn);

        editBtn.connect('clicked', openCaptureDialog);
        clearBtn.connect('clicked', () => {
            settings.set_strv(action.settingKey, []);
        });

        const changedId = settings.connect(`changed::${action.settingKey}`, syncShortcutUi);
        signalIds.push(changedId);

        syncShortcutUi();
        group.add(row);
        return row;
    }

    _openShortcutCaptureDialog(parentWindow, settings, action) {
        const dialog = new Gtk.Window({
            title: `Set Shortcut — ${action.title}`,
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
                settings.set_strv(action.settingKey, []);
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

            settings.set_strv(action.settingKey, [accelerator]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });

        dialog.add_controller(keyController);
        dialog.present();
    }

    _addResetRow(group, window, settings) {
        const row = new Adw.ActionRow({
            title: 'Reset all settings',
            subtitle: 'Restore every Nomon Frame preference and shortcut to its default value.',
        });

        const resetBtn = new Gtk.Button({
            label: 'Reset to Defaults',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });

        resetBtn.connect('clicked', () => {
            const confirmDialog = new Adw.AlertDialog({
                heading: 'Reset All Settings?',
                body: 'This will restore all Nomon Frame preferences and keybindings to their default values.',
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
