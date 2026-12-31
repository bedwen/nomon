/**
 * tools/manager/ui/settings/focusSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Focus in Nomon Manager.
 * Bound to GSettings schema `org.gnome.shell.extensions.nomon-focus`.
 * Pure UI layer: zero ../services/ imports, zero synchronous I/O, zero raw
 * accelerator text entry fields, all signals tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {setButtonAccessibleLabel} from '../uiHelpers.js';
import {
    bindComboRow,
    bindEntryRow,
    bindSpinRow,
    bindSwitchRow,
    createShortcutRecorderRow,
    createUnavailableSettingsPage,
    safeGetBoolean,
    safeGetInt,
} from './settingsHelpers.js';

const PAGE_TITLE = 'Nomon Focus Settings';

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

function createIntSpinRow({tracker, settings, key, title, subtitle, lower, upper, step = 1, pageIncrement = 5}) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        use_markup: false,
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower,
            upper,
            step_increment: step,
            page_increment: pageIncrement,
            value: safeGetInt(settings, key, lower),
        }),
    });
    bindSpinRow(tracker, row, settings, key, {isDouble: false});
    return row;
}

function createBoundSwitchRow({tracker, settings, key, title, subtitle, onChanged = null}) {
    const row = new Adw.SwitchRow({
        title,
        subtitle,
        use_markup: false,
    });
    bindSwitchRow(tracker, row, settings, key, {onChanged});
    return row;
}

/**
 * Builds the embedded Libadwaita preferences page for `org.gnome.shell.extensions.nomon-focus`.
 *
 * @param {object} options
 * @param {object|null} [options.extension]
 * @param {object|null} [options.settings]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks={}]
 * @returns {{widget: Adw.PreferencesPage|Adw.StatusPage, title: string}}
 */
export function buildFocusSettingsPage({extension, settings, tracker, callbacks = {}} = {}) {
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Focus'),
            title: PAGE_TITLE,
        };
    }

    const page = new Adw.PreferencesPage({
        title: PAGE_TITLE,
        icon_name: 'preferences-system-time-symbolic',
    });

    // 1. Appearance & Defaults
    const appearanceGroup = new Adw.PreferencesGroup({
        title: 'Appearance &amp; Defaults',
        description: 'Choose how the live countdown appears alongside Nomon Island and set your default session tag.',
    });

    const modeRow = new Adw.ComboRow({
        title: 'Island Display Mode',
        subtitle: 'Show Focus as a separate companion capsule next to Nomon Island or integrated inline.',
        use_markup: false,
    });
    bindComboRow(tracker, modeRow, settings, 'display-mode', DISPLAY_MODES);
    appearanceGroup.add(modeRow);

    appearanceGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'top-margin',
        title: 'Standalone Top Margin (px)',
        subtitle: 'Vertical spacing below the top panel when Nomon Island is inactive.',
        lower: 0,
        upper: 48,
        step: 1,
        pageIncrement: 4,
    }));

    const tagRow = new Adw.EntryRow({
        title: 'Default Session Tag',
        show_apply_button: true,
        use_markup: false,
    });
    bindEntryRow(tracker, tagRow, settings, 'default-tag', {
        validate: v => typeof v === 'string' && v.trim().length > 0 && v.length <= 48,
    });
    appearanceGroup.add(tagRow);
    page.add(appearanceGroup);

    // 2. Timer Durations & Quick Presets
    const durationsGroup = new Adw.PreferencesGroup({
        title: 'Timer Durations',
        description: 'Customize your Pomodoro intervals, quick presets, and long-break cadence.',
    });

    const presetRow = new Adw.ActionRow({
        title: 'Quick Presets',
        subtitle: 'Apply a focus and break cadence in one click.',
        use_markup: false,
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
        setButtonAccessibleLabel(
            btn,
            `Apply ${preset.label} preset`,
            `${preset.focusDurationMin}m focus, ${preset.shortBreakMin}m short break, ${preset.longBreakMin}m long break`
        );
        tracker.connect(btn, 'clicked', () => {
            if (safeGetInt(settings, 'focus-duration-min', 25) !== preset.focusDurationMin)
                settings.set_int?.('focus-duration-min', preset.focusDurationMin);
            if (safeGetInt(settings, 'short-break-min', 5) !== preset.shortBreakMin)
                settings.set_int?.('short-break-min', preset.shortBreakMin);
            if (safeGetInt(settings, 'long-break-min', 15) !== preset.longBreakMin)
                settings.set_int?.('long-break-min', preset.longBreakMin);
        });
        presetButtons.set(preset.id, btn);
        presetBox.append(btn);
    }

    const syncPresetHighlights = () => {
        const focusMin = safeGetInt(settings, 'focus-duration-min', 25);
        const shortMin = safeGetInt(settings, 'short-break-min', 5);
        const longMin = safeGetInt(settings, 'long-break-min', 15);
        for (const preset of DURATION_PRESETS) {
            const btn = presetButtons.get(preset.id);
            if (!btn)
                continue;
            const matches =
                preset.focusDurationMin === focusMin &&
                preset.shortBreakMin === shortMin &&
                preset.longBreakMin === longMin;
            if (matches)
                btn.add_css_class?.('suggested-action');
            else
                btn.remove_css_class?.('suggested-action');
        }
    };
    syncPresetHighlights();
    if (typeof settings.connect === 'function') {
        for (const key of ['focus-duration-min', 'short-break-min', 'long-break-min']) {
            tracker.connect(settings, `changed::${key}`, () => {
                if (!tracker.disposed)
                    syncPresetHighlights();
            });
        }
    }

    presetRow.add_suffix(presetBox);
    durationsGroup.add(presetRow);

    durationsGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'focus-duration-min',
        title: 'Focus Duration (Minutes)',
        subtitle: 'Length of each focus session.',
        lower: 1,
        upper: 120,
    }));
    durationsGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'short-break-min',
        title: 'Short Break (Minutes)',
        subtitle: 'Length of a short break between focus sessions.',
        lower: 1,
        upper: 60,
    }));
    durationsGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'long-break-min',
        title: 'Long Break (Minutes)',
        subtitle: 'Length of a long break after a full cycle of focus sessions.',
        lower: 1,
        upper: 60,
    }));
    durationsGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'sessions-before-long-break',
        title: 'Sessions Before Long Break',
        subtitle: 'Completed focus sessions required before switching to a long break.',
        lower: 1,
        upper: 12,
        pageIncrement: 2,
    }));
    durationsGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'daily-goal-sessions',
        title: 'Daily Goal (Sessions)',
        subtitle: 'Target completed focus sessions per day. Set to 0 to disable.',
        lower: 0,
        upper: 24,
        pageIncrement: 4,
    }));
    page.add(durationsGroup);

    // 3. Automation & Break Alerts
    const behaviorGroup = new Adw.PreferencesGroup({
        title: 'Automation &amp; Break Alerts',
        description: 'Control Do Not Disturb, automatic transitions, completion sounds, and break alerts.',
    });

    behaviorGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'auto-dnd',
        title: 'Automatic Do Not Disturb',
        subtitle: 'Silence desktop notification banners while a focus session is running.',
    }));
    behaviorGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'auto-start-breaks',
        title: 'Auto-start Breaks',
        subtitle: 'Automatically start the break countdown when a focus session finishes.',
    }));
    behaviorGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'auto-start-focus',
        title: 'Auto-start Focus',
        subtitle: 'Automatically begin the next focus session when a break finishes.',
    }));
    behaviorGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'sound-enabled',
        title: 'Completion Sound',
        subtitle: 'Play a gentle system sound when a focus or break phase completes.',
    }));
    behaviorGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'notifications-enabled',
        title: 'Phase Notifications',
        subtitle: 'Show a desktop notification when a focus or break phase finishes.',
    }));

    const breakAlertRow = new Adw.ComboRow({
        title: 'Break Alert Style',
        subtitle: 'Choose a full-screen break overlay, a compact non-focus-stealing banner, or turn break alerts off.',
        use_markup: false,
    });
    bindComboRow(tracker, breakAlertRow, settings, 'break-alert-mode', BREAK_ALERT_MODES);
    behaviorGroup.add(breakAlertRow);
    page.add(behaviorGroup);

    // 4. Lockscreen Rules
    const lockscreenGroup = new Adw.PreferencesGroup({
        title: 'Lockscreen Rules',
        description: 'By default, the timer keeps ticking when the screen locks while hiding visual overlays.',
    });

    const autoResumeRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'auto-resume-after-unlock',
        title: 'Auto-resume After Unlock',
        subtitle: 'Resume a timer after unlocking only if it was paused by the lockscreen.',
    });
    const pauseLockRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'pause-on-lockscreen',
        title: 'Pause Timer on Lockscreen',
        subtitle: 'Pause a running timer automatically when locking the screen.',
        onChanged: active => {
            autoResumeRow.sensitive = Boolean(active);
        },
    });
    autoResumeRow.sensitive = safeGetBoolean(settings, 'pause-on-lockscreen', false);
    lockscreenGroup.add(pauseLockRow);
    lockscreenGroup.add(autoResumeRow);
    page.add(lockscreenGroup);

    // 5. Keyboard Shortcut
    const shortcutGroup = new Adw.PreferencesGroup({
        title: 'Keyboard Shortcut',
        description: 'Click the shortcut button to record a new key combination (Esc cancels, Backspace clears).',
    });
    shortcutGroup.add(createShortcutRecorderRow({
        tracker,
        title: 'Toggle Focus Timer',
        subtitle: 'Global shortcut to start or pause the active focus timer.',
        settings,
        key: 'toggle-focus-shortcut',
        defaultBinding: '<Super><Alt>f',
        onShortcutChanged: callbacks?.onShortcutChanged ?? null,
    }));
    page.add(shortcutGroup);

    return {
        widget: page,
        title: PAGE_TITLE,
    };
}
