/**
 * extensions/salah/prefs.js
 *
 * Native GTK 4 / Libadwaita preferences window for Nomon Salah (Experimental).
 * Complies with DESIGN.md Section 6 conventions.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {CALCULATION_METHODS} from './lib/shared/salah/salahMethods.js';

const METHOD_OPTIONS = Object.values(CALCULATION_METHODS).map(method => ({
    id: method.id,
    label: method.name,
}));

const MADHAB_OPTIONS = [
    {id: 'STANDARD', label: 'Standard (Shafi\'i / Maliki / Hanbali)'},
    {id: 'HANAFI', label: 'Hanafi (2x shadow)'},
];

const HIGH_LAT_OPTIONS = [
    {id: 'AUTO', label: 'Auto (1/7 above 48 deg, else Midnight)'},
    {id: 'SEVENTH_OF_THE_NIGHT', label: 'Seventh of the Night'},
    {id: 'MIDDLE_OF_THE_NIGHT', label: 'Middle of the Night'},
    {id: 'TWILIGHT_ANGLE', label: 'Twilight Angle (angle / 60)'},
    {id: 'NEAREST_LATITUDE', label: 'Nearest Latitude (48.5 deg)'},
    {id: 'NONE', label: 'None (pure angle)'},
];

const ROUNDING_OPTIONS = [
    {id: 'NEAREST', label: 'Nearest Minute'},
    {id: 'UP', label: 'Round Up (Ceiling)'},
    {id: 'DOWN', label: 'Round Down (Floor)'},
    {id: 'NONE', label: 'None (Exact)'},
];

const OFFSET_ROWS = [
    {key: 'offset-fajr', title: 'Fajr Offset'},
    {key: 'offset-sunrise', title: 'Sunrise Offset'},
    {key: 'offset-dhuhr', title: 'Dhuhr Offset'},
    {key: 'offset-asr', title: 'Asr Offset'},
    {key: 'offset-maghrib', title: 'Maghrib Offset'},
    {key: 'offset-isha', title: 'Isha Offset'},
];

const RESET_KEYS = [
    'location-configured',
    'latitude',
    'longitude',
    'elevation-meters',
    'calculation-method',
    'madhab',
    'high-latitude-rule',
    'rounding-mode',
    'hijri-adjustment',
    'reminder-enabled',
    'reminder-minutes',
    'notify-at-time',
    'sound-enabled',
    'offset-fajr',
    'offset-sunrise',
    'offset-dhuhr',
    'offset-asr',
    'offset-maghrib',
    'offset-isha',
];

function createComboRow(settings, signalIds, {title, subtitle, key, options}) {
    const row = new Adw.ComboRow({
        title,
        subtitle,
        model: Gtk.StringList.new(options.map(o => o.label)),
    });

    const syncFromSettings = () => {
        const current = settings.get_string(key);
        const index = options.findIndex(o => o.id === current);
        if (index >= 0 && row.selected !== index)
            row.selected = index;
    };

    syncFromSettings();
    row.connect('notify::selected', () => {
        const chosen = options[row.selected];
        if (chosen && settings.get_string(key) !== chosen.id)
            settings.set_string(key, chosen.id);
    });
    signalIds.push(settings.connect(`changed::${key}`, syncFromSettings));
    return row;
}

function createIntSpinRow(settings, {title, subtitle, key, min, max, step = 1}) {
    const row = Adw.SpinRow.new_with_range(min, max, step);
    row.title = title;
    if (subtitle)
        row.subtitle = subtitle;
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function createDoubleSpinRow(settings, {title, subtitle, key, min, max, step = 0.01, digits = 4, onUserEdit}) {
    const row = Adw.SpinRow.new_with_range(min, max, step);
    row.digits = digits;
    row.title = title;
    if (subtitle)
        row.subtitle = subtitle;
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    if (onUserEdit) {
        row.connect('changed', () => {
            onUserEdit();
        });
    }
    return row;
}

export default class NomonSalahPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        window.set_default_size(580, 700);

        const page = new Adw.PreferencesPage({
            title: 'Salah',
            icon_name: 'preferences-system-time-symbolic',
        });

        // 1. Experimental Disclaimer
        const disclaimerGroup = new Adw.PreferencesGroup({
            title: 'Experimental — Accuracy &amp; Privacy Notice',
        });
        const disclaimerRow = new Adw.ActionRow({
            title: 'Offline Astronomical Calculation (Zero Network)',
            subtitle: 'This extension is experimental. Prayer times are computed offline using the Jean Meeus solar ephemeris (Ch. 3, 7, 12, 15, 22, 25) with zero network access and zero automatic geolocation. Times may vary by 1–2 minutes (or more at high latitudes and with regional ihtiyat margins); verify against your local authority when exact official timetables are required.',
            subtitle_lines: 0,
        });
        disclaimerRow.add_prefix(new Gtk.Image({
            icon_name: 'dialog-information-symbolic',
            valign: Gtk.Align.CENTER,
        }));
        disclaimerGroup.add(disclaimerRow);
        page.add(disclaimerGroup);

        // 2. Location
        const locationGroup = new Adw.PreferencesGroup({
            title: 'Location',
            description: 'Coordinates are stored locally only and never detected automatically.',
        });

        const enabledRow = new Adw.SwitchRow({
            title: 'Enable Prayer Time Calculation',
            subtitle: 'Activate calculations and reminders using the coordinates below.',
        });
        settings.bind('location-configured', enabledRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        locationGroup.add(enabledRow);

        let isResetting = false;
        const autoConfigure = () => {
            if (isResetting)
                return;
            if (!settings.get_boolean('location-configured'))
                settings.set_boolean('location-configured', true);
        };

        const latRow = createDoubleSpinRow(settings, {
            title: 'Latitude',
            subtitle: 'Decimal degrees (-90 to +90, positive North).',
            key: 'latitude',
            min: -90,
            max: 90,
            step: 0.01,
            digits: 4,
            onUserEdit: autoConfigure,
        });
        const lonRow = createDoubleSpinRow(settings, {
            title: 'Longitude',
            subtitle: 'Decimal degrees (-180 to +180, positive East).',
            key: 'longitude',
            min: -180,
            max: 180,
            step: 0.01,
            digits: 4,
            onUserEdit: autoConfigure,
        });
        const elevRow = createIntSpinRow(settings, {
            title: 'Elevation (Meters)',
            subtitle: 'Applied to sunrise and sunset horizon dip only.',
            key: 'elevation-meters',
            min: 0,
            max: 9000,
            step: 10,
        });

        locationGroup.add(latRow);
        locationGroup.add(lonRow);
        locationGroup.add(elevRow);
        page.add(locationGroup);

        // 3. Calculation & Calendar
        const calcGroup = new Adw.PreferencesGroup({
            title: 'Calculation &amp; Calendar',
            description: 'All calculation methods are available equally as neutral presets.',
        });
        calcGroup.add(createComboRow(settings, signalIds, {
            title: 'Calculation Method',
            subtitle: 'Twilight angles and standard method adjustments.',
            key: 'calculation-method',
            options: METHOD_OPTIONS,
        }));
        calcGroup.add(createComboRow(settings, signalIds, {
            title: 'Asr Rule (Madhab)',
            subtitle: 'Shadow ratio used to compute Asr prayer time.',
            key: 'madhab',
            options: MADHAB_OPTIONS,
        }));
        calcGroup.add(createComboRow(settings, signalIds, {
            title: 'High-Latitude Rule',
            subtitle: 'Fallback strategy when twilight angles are unreachable.',
            key: 'high-latitude-rule',
            options: HIGH_LAT_OPTIONS,
        }));
        calcGroup.add(createComboRow(settings, signalIds, {
            title: 'Rounding Mode',
            subtitle: 'How seconds are rounded to displayed minutes.',
            key: 'rounding-mode',
            options: ROUNDING_OPTIONS,
        }));
        calcGroup.add(createIntSpinRow(settings, {
            title: 'Hijri Date Adjustment (Days)',
            subtitle: 'Shift the tabular Hijri calendar date by -2 to +2 days.',
            key: 'hijri-adjustment',
            min: -2,
            max: 2,
        }));
        page.add(calcGroup);

        // 4. Notifications & Reminders
        const notifGroup = new Adw.PreferencesGroup({
            title: 'Notifications &amp; Reminders',
            description: 'Receive local desktop alerts before prayer times begin.',
        });

        const reminderRow = new Adw.SwitchRow({
            title: 'Pre-Prayer Reminder',
            subtitle: 'Send a notification before each of the five daily prayers.',
        });
        settings.bind('reminder-enabled', reminderRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        notifGroup.add(reminderRow);

        const leadRow = createIntSpinRow(settings, {
            title: 'Reminder Lead Time (Minutes)',
            subtitle: 'Notify this many minutes before the prayer begins (default: 15).',
            key: 'reminder-minutes',
            min: 1,
            max: 60,
        });
        settings.bind('reminder-enabled', leadRow, 'sensitive', Gio.SettingsBindFlags.GET);
        notifGroup.add(leadRow);

        const atTimeRow = new Adw.SwitchRow({
            title: 'Notify at Prayer Time',
            subtitle: 'Send a notification when the prayer time starts.',
        });
        settings.bind('notify-at-time', atTimeRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        notifGroup.add(atTimeRow);

        const soundRow = new Adw.SwitchRow({
            title: 'Notification Sound',
            subtitle: 'Play the system completion sound alongside alerts.',
        });
        settings.bind('sound-enabled', soundRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        notifGroup.add(soundRow);
        page.add(notifGroup);

        // 5. Fine-Tuning Offsets
        const offsetsGroup = new Adw.PreferencesGroup({
            title: 'Fine-Tuning Offsets (Minutes)',
            description: 'Add manual minute adjustments (-30 to +30) to align with a local timetable.',
        });
        for (const spec of OFFSET_ROWS) {
            offsetsGroup.add(createIntSpinRow(settings, {
                title: spec.title,
                key: spec.key,
                min: -30,
                max: 30,
            }));
        }
        page.add(offsetsGroup);

        // 6. Reset
        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        const resetRow = new Adw.ActionRow({
            title: 'Reset to Defaults',
            subtitle: 'Clear all coordinates, offsets, and reminder settings.',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
        });
        resetBtn.add_css_class('destructive-action');
        resetBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset Nomon Salah Settings?',
                body: 'All coordinates, calculation preferences, reminder settings, and offsets will be restored to defaults.',
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_d, response) => {
                if (response !== 'reset')
                    return;
                isResetting = true;
                try {
                    for (const key of RESET_KEYS)
                        settings.reset(key);
                } finally {
                    isResetting = false;
                }
                window.add_toast(new Adw.Toast({title: 'Settings reset to defaults'}));
            });
            dialog.present(window);
        });
        resetRow.add_suffix(resetBtn);
        resetGroup.add(resetRow);
        page.add(resetGroup);

        window.add(page);

        window.connect('destroy', () => {
            for (const id of signalIds)
                settings.disconnect(id);
            signalIds.length = 0;
        });
    }
}
