/**
 * extensions/salah/prefs.js
 *
 * Native GTK 4 / Libadwaita preferences window for Nomon Salah (Experimental).
 * Complies with DESIGN.md Section 6 conventions.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {formatGregorianDate, gregorianToHijri} from './lib/shared/salah/hijriCalendar.js';
import {SALAH_NAMES, calculateSalahTimes} from './lib/shared/salah/salahCalculator.js';
import {CALCULATION_METHODS} from './lib/shared/salah/salahMethods.js';
import {SALAH_LABELS} from './lib/shared/salah/salahReminderLogic.js';
import {
    CLOCK_FORMAT_24H,
    UNCONFIGURED_TIME_LABEL,
    formatPrayerTimeParts,
    normalizeClockFormat,
} from './logic/prayerFormatter.js';
import {
    formatCoordinateText,
    hasConfiguredCoordinates,
    validateCoordinatePair,
} from './logic/salahStateLogic.js';

const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const CLOCK_FORMAT_KEY = 'clock-format';

const PREVIEW_KEYS = [
    'location-configured',
    'latitude',
    'longitude',
    'elevation-meters',
    'calculation-method',
    'madhab',
    'high-latitude-rule',
    'rounding-mode',
    'hijri-adjustment',
    'offset-fajr',
    'offset-sunrise',
    'offset-dhuhr',
    'offset-asr',
    'offset-maghrib',
    'offset-isha',
];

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

function loadInterfaceSettings() {
    try {
        const schemaSource = Gio.SettingsSchemaSource.get_default();
        const schema = schemaSource?.lookup(DESKTOP_INTERFACE_SCHEMA, true);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    } catch {
        // Desktop interface schema unavailable in this environment
    }
    return null;
}

function readClockFormat(interfaceSettings) {
    try {
        return normalizeClockFormat(interfaceSettings?.get_string(CLOCK_FORMAT_KEY));
    } catch {
        return CLOCK_FORMAT_24H;
    }
}

function formatLocalPrayerTime(epochMs, clockFormat) {
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs))
        return UNCONFIGURED_TIME_LABEL;
    const dt = GLib.DateTime.new_from_unix_utc(Math.round(epochMs / 1000)).to_local();
    return formatPrayerTimeParts(dt.get_hour(), dt.get_minute(), clockFormat);
}

export default class NomonSalahPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const interfaceSettings = loadInterfaceSettings();
        const signalIds = [];
        let interfaceSignalId = 0;

        window.set_default_size(580, 740);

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
        let syncingCoords = false;
        const autoConfigure = (lat, lon) => {
            if (isResetting)
                return;
            if (lat === 0 && lon === 0)
                return;
            if (!settings.get_boolean('location-configured'))
                settings.set_boolean('location-configured', true);
        };

        const latRow = new Adw.EntryRow({
            title: 'Latitude (-90 to +90, positive North)',
            text: formatCoordinateText(settings.get_double('latitude')),
            show_apply_button: false,
        });
        const lonRow = new Adw.EntryRow({
            title: 'Longitude (-180 to +180, positive East)',
            text: formatCoordinateText(settings.get_double('longitude')),
            show_apply_button: false,
        });

        const applyRow = new Adw.ActionRow({
            title: 'Apply Coordinates',
            subtitle: 'Enter valid decimal degrees and click Apply to save.',
        });
        const applyBtn = new Gtk.Button({
            label: 'Apply',
            valign: Gtk.Align.CENTER,
            sensitive: false,
        });
        applyBtn.add_css_class('suggested-action');
        applyRow.add_suffix(applyBtn);

        const updateCoordinateValidation = () => {
            const validation = validateCoordinatePair(latRow.text, lonRow.text);

            if (validation.latError)
                latRow.add_css_class('error');
            else
                latRow.remove_css_class('error');

            if (validation.lonError)
                lonRow.add_css_class('error');
            else
                lonRow.remove_css_class('error');

            if (!validation.valid) {
                applyRow.subtitle = validation.latError || validation.lonError;
                applyBtn.sensitive = false;
                return;
            }

            const savedLat = settings.get_double('latitude');
            const savedLon = settings.get_double('longitude');
            const hasChanges =
                Math.abs(validation.latitude - savedLat) > 1e-9 ||
                Math.abs(validation.longitude - savedLon) > 1e-9 ||
                (!settings.get_boolean('location-configured') &&
                    !(validation.latitude === 0 && validation.longitude === 0));

            if (validation.latitude === 0 && validation.longitude === 0) {
                applyRow.subtitle = 'Enter non-zero coordinates and click Apply to enable calculation.';
                applyBtn.sensitive = hasChanges;
            } else if (hasChanges) {
                applyRow.subtitle = 'Unsaved coordinate changes — click Apply to save.';
                applyBtn.sensitive = true;
            } else {
                applyRow.subtitle = 'Coordinates are saved.';
                applyBtn.sensitive = false;
            }
        };

        const commitCoordinates = () => {
            const validation = validateCoordinatePair(latRow.text, lonRow.text);
            if (!validation.valid) {
                updateCoordinateValidation();
                return;
            }

            syncingCoords = true;
            try {
                if (Math.abs(settings.get_double('latitude') - validation.latitude) > 1e-9)
                    settings.set_double('latitude', validation.latitude);
                if (Math.abs(settings.get_double('longitude') - validation.longitude) > 1e-9)
                    settings.set_double('longitude', validation.longitude);
                autoConfigure(validation.latitude, validation.longitude);
                latRow.text = formatCoordinateText(validation.latitude);
                lonRow.text = formatCoordinateText(validation.longitude);
            } finally {
                syncingCoords = false;
            }

            updateCoordinateValidation();
            window.add_toast(new Adw.Toast({title: 'Coordinates applied'}));
        };

        const syncCoordsFromSettings = () => {
            if (syncingCoords)
                return;
            syncingCoords = true;
            try {
                latRow.text = formatCoordinateText(settings.get_double('latitude'));
                lonRow.text = formatCoordinateText(settings.get_double('longitude'));
            } finally {
                syncingCoords = false;
            }
            updateCoordinateValidation();
        };

        latRow.connect('changed', () => {
            if (!syncingCoords)
                updateCoordinateValidation();
        });
        lonRow.connect('changed', () => {
            if (!syncingCoords)
                updateCoordinateValidation();
        });
        latRow.connect('entry-activated', commitCoordinates);
        lonRow.connect('entry-activated', commitCoordinates);
        applyBtn.connect('clicked', commitCoordinates);

        signalIds.push(settings.connect('changed::latitude', syncCoordsFromSettings));
        signalIds.push(settings.connect('changed::longitude', syncCoordsFromSettings));
        signalIds.push(settings.connect('changed::location-configured', updateCoordinateValidation));
        updateCoordinateValidation();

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
        locationGroup.add(applyRow);
        locationGroup.add(elevRow);
        page.add(locationGroup);

        // 2b. Live Preview of Today's Prayer Times
        const previewGroup = new Adw.PreferencesGroup({
            title: 'Today\'s Prayer Times Preview',
            description: 'Calculated offline for today using your saved coordinates and settings.',
        });

        const previewStatusRow = new Adw.ActionRow({
            title: 'Location Not Configured',
            subtitle: 'Enter valid coordinates above and click Apply to preview today\'s prayer times.',
        });
        previewGroup.add(previewStatusRow);

        const previewDateRow = new Adw.ActionRow({
            title: '',
            subtitle: '',
            visible: false,
        });
        previewGroup.add(previewDateRow);

        const previewPrayerRows = new Map();
        for (const id of SALAH_NAMES) {
            const row = new Adw.ActionRow({
                title: SALAH_LABELS[id] ?? id,
                visible: false,
            });
            const timeLabel = new Gtk.Label({
                label: UNCONFIGURED_TIME_LABEL,
                valign: Gtk.Align.CENTER,
                css_classes: ['numeric'],
            });
            row.add_suffix(timeLabel);
            previewGroup.add(row);
            previewPrayerRows.set(id, {row, timeLabel});
        }

        const updatePreview = () => {
            const configured = settings.get_boolean('location-configured');
            const latitude = settings.get_double('latitude');
            const longitude = settings.get_double('longitude');
            const active = hasConfiguredCoordinates(configured, latitude, longitude);

            if (!active) {
                previewStatusRow.visible = true;
                previewDateRow.visible = false;
                for (const {row, timeLabel} of previewPrayerRows.values()) {
                    row.visible = false;
                    timeLabel.label = UNCONFIGURED_TIME_LABEL;
                }
                return;
            }

            const nowLocal = GLib.DateTime.new_now_local();
            const year = nowLocal.get_year();
            const month = nowLocal.get_month();
            const day = nowLocal.get_day_of_month();
            const clockFormat = readClockFormat(interfaceSettings);

            let times = null;
            try {
                times = calculateSalahTimes({
                    year,
                    month,
                    day,
                    latitude,
                    longitude,
                    elevationMeters: settings.get_int('elevation-meters'),
                    method: settings.get_string('calculation-method'),
                    madhab: settings.get_string('madhab'),
                    highLatitudeRule: settings.get_string('high-latitude-rule'),
                    rounding: settings.get_string('rounding-mode'),
                    adjustments: {
                        fajr: settings.get_int('offset-fajr'),
                        sunrise: settings.get_int('offset-sunrise'),
                        dhuhr: settings.get_int('offset-dhuhr'),
                        asr: settings.get_int('offset-asr'),
                        maghrib: settings.get_int('offset-maghrib'),
                        isha: settings.get_int('offset-isha'),
                    },
                });
            } catch {
                times = null;
            }

            previewStatusRow.visible = false;
            previewDateRow.title = formatGregorianDate(year, month, day);
            previewDateRow.subtitle = gregorianToHijri(
                year,
                month,
                day,
                settings.get_int('hijri-adjustment')
            ).formatted;
            previewDateRow.visible = true;

            for (const id of SALAH_NAMES) {
                const entry = previewPrayerRows.get(id);
                if (!entry)
                    continue;
                entry.row.visible = true;
                entry.timeLabel.label = times
                    ? formatLocalPrayerTime(times[id], clockFormat)
                    : UNCONFIGURED_TIME_LABEL;
            }
        };

        for (const key of PREVIEW_KEYS)
            signalIds.push(settings.connect(`changed::${key}`, updatePreview));

        if (interfaceSettings) {
            interfaceSignalId = interfaceSettings.connect(
                `changed::${CLOCK_FORMAT_KEY}`,
                updatePreview
            );
        }
        updatePreview();
        page.add(previewGroup);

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
            if (interfaceSettings && interfaceSignalId) {
                interfaceSettings.disconnect(interfaceSignalId);
                interfaceSignalId = 0;
            }
        });
    }
}
