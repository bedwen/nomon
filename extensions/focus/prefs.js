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

import {validateShortcutAccelerator} from './logic/focusValidationLogic.js';

const TOGGLE_SHORTCUT_KEY = 'toggle-focus-shortcut';
const DEFAULT_TOGGLE_SHORTCUT = '<Super><Alt>f';

const DISPLAY_MODES = [
    {id: 'companion', label: 'Companion Capsule'},
    {id: 'integrated', label: 'Integrated in Island'},
];

const BREAK_ALERT_MODES = [
    {id: 'overlay', label: 'Full-Screen Overlay'},
    {id: 'banner', label: 'Compact Banner'},
    {id: 'none', label: 'Off'},
];

const DURATION_PRESETS = [
    {id: '25-5', label: '25 / 5', focusDurationMin: 25, shortBreakMin: 5, longBreakMin: 15},
    {id: '50-10', label: '50 / 10', focusDurationMin: 50, shortBreakMin: 10, longBreakMin: 20},
    {id: '90-20', label: '90 / 20', focusDurationMin: 90, shortBreakMin: 20, longBreakMin: 30},
];

const RESET_KEYS = [
    'display-mode',
    'focus-duration-min',
    'short-break-min',
    'long-break-min',
    'sessions-before-long-break',
    'daily-goal-sessions',
    'auto-dnd',
    'auto-start-breaks',
    'auto-start-focus',
    'sound-enabled',
    'notifications-enabled',
    'break-alert-mode',
    'pause-on-lockscreen',
    'auto-resume-after-unlock',
    'default-tag',
    'top-margin',
    'setup-completed',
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

        const presetRow = new Adw.ActionRow({
            title: 'Quick Presets',
            subtitle: 'Apply a focus and break cadence in one click.',
        });
        const presetBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });
        const presetButtons = new Map();
        for (const preset of DURATION_PRESETS) {
            const btn = new Gtk.Button({
                label: preset.label,
                valign: Gtk.Align.CENTER,
                tooltip_text: `${preset.focusDurationMin}m focus, ${preset.shortBreakMin}m short break, ${preset.longBreakMin}m long break`,
            });
            btn.update_property(
                [Gtk.AccessibleProperty.LABEL],
                [
                    `Apply ${preset.focusDurationMin} minute focus, ${preset.shortBreakMin} minute short break, ${preset.longBreakMin} minute long break preset`,
                ]
            );
            btn.connect('clicked', () => {
                if (settings.get_int('focus-duration-min') !== preset.focusDurationMin)
                    settings.set_int('focus-duration-min', preset.focusDurationMin);
                if (settings.get_int('short-break-min') !== preset.shortBreakMin)
                    settings.set_int('short-break-min', preset.shortBreakMin);
                if (settings.get_int('long-break-min') !== preset.longBreakMin)
                    settings.set_int('long-break-min', preset.longBreakMin);
            });
            presetButtons.set(preset.id, btn);
            presetBox.append(btn);
        }

        const syncDurationPresets = () => {
            const focusMin = settings.get_int('focus-duration-min');
            const shortMin = settings.get_int('short-break-min');
            const longMin = settings.get_int('long-break-min');
            for (const preset of DURATION_PRESETS) {
                const btn = presetButtons.get(preset.id);
                if (!btn)
                    continue;
                const matches =
                    preset.focusDurationMin === focusMin &&
                    preset.shortBreakMin === shortMin &&
                    preset.longBreakMin === longMin;
                if (matches)
                    btn.add_css_class('suggested-action');
                else
                    btn.remove_css_class('suggested-action');
            }
        };
        syncDurationPresets();
        for (const key of ['focus-duration-min', 'short-break-min', 'long-break-min'])
            signalIds.push(settings.connect(`changed::${key}`, syncDurationPresets));

        presetRow.add_suffix(presetBox);
        durationsGroup.add(presetRow);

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
        addSpinRow(
            'daily-goal-sessions',
            'Daily Goal (Sessions)',
            'Target completed focus sessions per day (0 to disable).',
            0,
            24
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

        const breakAlertRow = new Adw.ComboRow({
            title: 'Break Alert Style',
            subtitle: 'Choose a full-screen break overlay, a compact non-focus-stealing banner, or turn break alerts off.',
            model: Gtk.StringList.new(BREAK_ALERT_MODES.map(m => m.label)),
        });
        const syncBreakAlertRow = () => {
            const current = settings.get_string('break-alert-mode');
            const idx = Math.max(0, BREAK_ALERT_MODES.findIndex(m => m.id === current));
            if (breakAlertRow.selected !== idx)
                breakAlertRow.selected = idx;
        };
        syncBreakAlertRow();
        breakAlertRow.connect('notify::selected', () => {
            const choice = BREAK_ALERT_MODES[breakAlertRow.selected];
            if (choice && settings.get_string('break-alert-mode') !== choice.id)
                settings.set_string('break-alert-mode', choice.id);
        });
        signalIds.push(settings.connect('changed::break-alert-mode', syncBreakAlertRow));
        behaviorGroup.add(breakAlertRow);

        page.add(behaviorGroup);

        // 4. Lockscreen Behavior
        const lockscreenGroup = new Adw.PreferencesGroup({
            title: 'Lockscreen Behavior',
            description: 'By default, the timer keeps ticking when the screen locks while hiding visual overlays.',
        });

        const pauseLockRow = new Adw.SwitchRow({
            title: 'Pause Timer on Lockscreen',
            subtitle: 'Pause a running timer automatically when locking the screen.',
        });
        settings.bind('pause-on-lockscreen', pauseLockRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        lockscreenGroup.add(pauseLockRow);

        const autoResumeRow = new Adw.SwitchRow({
            title: 'Auto-resume After Unlock',
            subtitle: 'Resume a timer after unlocking only if it was paused by the lockscreen.',
        });
        settings.bind('auto-resume-after-unlock', autoResumeRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        const syncAutoResumeSensitivity = () => {
            autoResumeRow.sensitive = settings.get_boolean('pause-on-lockscreen');
        };
        syncAutoResumeSensitivity();
        signalIds.push(settings.connect('changed::pause-on-lockscreen', syncAutoResumeSensitivity));
        lockscreenGroup.add(autoResumeRow);

        page.add(lockscreenGroup);

        // 5. Keyboard Shortcut
        const shortcutGroup = new Adw.PreferencesGroup({
            title: 'Keyboard Shortcut',
            description: 'Configure the global shortcut to start or pause the focus timer (leave blank to disable).',
        });

        const shortcutRow = new Adw.EntryRow({
            title: 'Toggle Focus Timer (GTK accelerator)',
        });
        shortcutRow.set_show_apply_button(true);

        const syncShortcutRow = () => {
            const current = settings.get_strv(TOGGLE_SHORTCUT_KEY)[0] ?? '';
            if (shortcutRow.get_text() !== current)
                shortcutRow.set_text(current);
            shortcutRow.remove_css_class('error');
        };
        syncShortcutRow();
        signalIds.push(settings.connect(`changed::${TOGGLE_SHORTCUT_KEY}`, syncShortcutRow));

        shortcutRow.connect('changed', () => {
            shortcutRow.remove_css_class('error');
        });

        shortcutRow.connect('apply', () => {
            const raw = shortcutRow.get_text();
            const result = validateShortcutAccelerator(raw);
            if (!result.valid) {
                shortcutRow.add_css_class('error');
                window.add_toast(new Adw.Toast({
                    title: result.reason || `Invalid shortcut. Example: ${DEFAULT_TOGGLE_SHORTCUT}`,
                    use_markup: false,
                }));
                return;
            }

            if (result.value === '') {
                shortcutRow.remove_css_class('error');
                settings.set_strv(TOGGLE_SHORTCUT_KEY, []);
                window.add_toast(new Adw.Toast({
                    title: 'Focus toggle shortcut disabled',
                    use_markup: false,
                }));
                return;
            }

            let canonical = result.value;
            try {
                const parsed = Gtk.accelerator_parse(result.value);
                const ok = Array.isArray(parsed) && parsed.length >= 3 ? Boolean(parsed[0]) : false;
                const keyval = Array.isArray(parsed) && parsed.length >= 3 ? parsed[1] : 0;
                const mods = Array.isArray(parsed) && parsed.length >= 3 ? parsed[2] : 0;
                if (!ok || !keyval || !mods) {
                    shortcutRow.add_css_class('error');
                    window.add_toast(new Adw.Toast({
                        title: `Invalid GTK accelerator. Example: ${DEFAULT_TOGGLE_SHORTCUT}`,
                        use_markup: false,
                    }));
                    return;
                }
                const formatted = Gtk.accelerator_name(keyval, mods);
                if (formatted)
                    canonical = formatted;
            } catch {
                // Fall back to validated string if GTK parse helper is unavailable
            }

            shortcutRow.remove_css_class('error');
            settings.set_strv(TOGGLE_SHORTCUT_KEY, [canonical]);
            if (shortcutRow.get_text() !== canonical)
                shortcutRow.set_text(canonical);
            window.add_toast(new Adw.Toast({
                title: `Shortcut updated to ${canonical}`,
                use_markup: false,
            }));
        });

        shortcutGroup.add(shortcutRow);
        page.add(shortcutGroup);

        // 5. Reset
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
