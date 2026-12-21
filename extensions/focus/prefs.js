/**
 * extensions/focus/prefs.js
 *
 * Native GTK 4 / Libadwaita preferences window for Nomon Focus.
 * Complies with DESIGN.md Section 6 conventions.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const DISPLAY_MODES = [
    {id: 'companion', label: 'Companion Capsule'},
    {id: 'integrated', label: 'Integrated in Island'},
];

const RESET_KEYS = [
    'display-mode',
    'focus-duration-min',
    'short-break-min',
    'long-break-min',
    'sessions-before-long-break',
    'auto-dnd',
    'auto-start-breaks',
    'auto-start-focus',
    'sound-enabled',
    'notifications-enabled',
    'default-tag',
    'top-margin',
    'toggle-focus-shortcut',
];

export default class NomonFocusPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        window.set_default_size(560, 620);

        const page = new Adw.PreferencesPage({
            title: 'Focus',
            icon_name: 'preferences-system-time-symbolic',
        });

        // 1. Appearance & Integration
        const appearanceGroup = new Adw.PreferencesGroup({
            title: 'Appearance &amp; Integration',
            description: 'Choose how the live countdown appears alongside Nomon Island or in standalone mode.',
        });

        const modeRow = new Adw.ComboRow({
            title: 'Island Display Mode',
            subtitle: 'Use a separate companion capsule next to Nomon Island or embed the timer inline.',
            model: Gtk.StringList.new(DISPLAY_MODES.map(m => m.label)),
        });

        const syncModeRow = () => {
            const current = settings.get_string('display-mode');
            const idx = Math.max(0, DISPLAY_MODES.findIndex(m => m.id === current));
            if (modeRow.selected !== idx)
                modeRow.selected = idx;
        };
        syncModeRow();

        modeRow.connect('notify::selected', () => {
            const choice = DISPLAY_MODES[modeRow.selected];
            if (choice && settings.get_string('display-mode') !== choice.id)
                settings.set_string('display-mode', choice.id);
        });
        signalIds.push(settings.connect('changed::display-mode', syncModeRow));
        appearanceGroup.add(modeRow);

        const marginRow = new Adw.SpinRow({
            title: 'Standalone Top Margin',
            subtitle: 'Vertical spacing below the top panel when Nomon Island is inactive (pixels).',
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 48,
                step_increment: 1,
                page_increment: 4,
            }),
        });
        settings.bind('top-margin', marginRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        appearanceGroup.add(marginRow);

        const tagRow = new Adw.EntryRow({
            title: 'Default Session Tag',
        });
        settings.bind('default-tag', tagRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        appearanceGroup.add(tagRow);

        page.add(appearanceGroup);

        // 2. Timer Durations
        const durationsGroup = new Adw.PreferencesGroup({
            title: 'Timer Durations',
            description: 'Customize your Pomodoro intervals and long-break cadence.',
        });

        const addSpinRow = (key, title, subtitle, lower, upper) => {
            const row = new Adw.SpinRow({
                title,
                subtitle,
                adjustment: new Gtk.Adjustment({
                    lower,
                    upper,
                    step_increment: 1,
                    page_increment: 5,
                }),
            });
            settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
            durationsGroup.add(row);
        };

        addSpinRow('focus-duration-min', 'Focus Duration', 'Minutes per focus session.', 1, 120);
        addSpinRow('short-break-min', 'Short Break', 'Minutes per short break.', 1, 60);
        addSpinRow('long-break-min', 'Long Break', 'Minutes per long break.', 1, 60);
        addSpinRow(
            'sessions-before-long-break',
            'Sessions Before Long Break',
            'Completed focus sessions required before a long break.',
            1,
            12
        );

        page.add(durationsGroup);

        // 3. Automation & Feedback
        const behaviorGroup = new Adw.PreferencesGroup({
            title: 'Automation &amp; Feedback',
            description: 'Control Do Not Disturb, automatic phase transitions, and completion cues.',
        });

        const addSwitchRow = (key, title, subtitle) => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            behaviorGroup.add(row);
        };

        addSwitchRow(
            'auto-dnd',
            'Automatic Do Not Disturb',
            'Silence desktop notification banners while a focus session is running.'
        );
        addSwitchRow(
            'auto-start-breaks',
            'Auto-start Breaks',
            'Automatically start the break countdown when a focus session finishes.'
        );
        addSwitchRow(
            'auto-start-focus',
            'Auto-start Focus',
            'Automatically begin the next focus session when a break finishes.'
        );
        addSwitchRow(
            'sound-enabled',
            'Completion Sound',
            'Play a gentle system sound when a phase completes.'
        );
        addSwitchRow(
            'notifications-enabled',
            'Phase Notifications',
            'Show a notification banner when a focus or break phase finishes.'
        );

        page.add(behaviorGroup);

        // 4. Reset
        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        const resetRow = new Adw.ActionRow({
            title: 'Reset to Defaults',
            subtitle: 'Restore all Nomon Focus settings to their default values.',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        resetBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset Nomon Focus settings?',
                body: 'All durations, appearance modes, and automation options will return to their defaults.',
                close_response: 'cancel',
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.connect('response', (_dlg, response) => {
                if (response !== 'reset')
                    return;
                for (const key of RESET_KEYS)
                    settings.reset(key);
                window.add_toast(new Adw.Toast({title: 'Nomon Focus settings reset to defaults'}));
            });
            dialog.present(window);
        });
        resetRow.add_suffix(resetBtn);
        resetRow.set_activatable_widget(resetBtn);
        resetGroup.add(resetRow);
        page.add(resetGroup);

        window.add(page);

        window.connect('destroy', () => {
            for (const id of signalIds) {
                try {
                    settings.disconnect(id);
                } catch {
                    // Already disconnected
                }
            }
            signalIds.length = 0;
        });
    }
}
