/**
 * tools/manager/ui/settings/salahSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Salah in Nomon Manager.
 * Bound to GSettings schema `org.gnome.shell.extensions.nomon-salah`.
 * Reuses pure offline astronomy modules from `shared/salah/` (zero cross-extension
 * imports, zero ../services/ imports, zero network calls).
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {formatGregorianDate, gregorianToHijri} from '../../../../shared/salah/hijriCalendar.js';
import {SALAH_NAMES, calculateSalahTimes} from '../../../../shared/salah/salahCalculator.js';
import {CALCULATION_METHODS} from '../../../../shared/salah/salahMethods.js';
import {SALAH_LABELS} from '../../../../shared/salah/salahReminderLogic.js';
import {
    bindComboRow,
    bindSpinRow,
    bindSwitchRow,
    createUnavailableSettingsPage,
    safeGetBoolean,
    safeGetDouble,
    safeGetInt,
    safeGetString,
} from './settingsHelpers.js';

const PAGE_TITLE = 'Nomon Salah Settings';
const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const CLOCK_FORMAT_KEY = 'clock-format';
const UNCONFIGURED_TIME_LABEL = '--:--';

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

function formatCoordinateText(value) {
    const num = Number(value);
    if (!Number.isFinite(num))
        return '0';
    return String(Math.round(num * 1e6) / 1e6);
}

function validateCoordinatePair(latText, lonText) {
    const rawLat = String(latText ?? '').trim();
    const rawLon = String(lonText ?? '').trim();
    const lat = Number(rawLat);
    const lon = Number(rawLon);

    let latError = null;
    let lonError = null;

    if (!rawLat || !Number.isFinite(lat))
        latError = 'Enter a valid decimal latitude between -90 and +90.';
    else if (lat < -90 || lat > 90)
        latError = 'Latitude must be between -90 and +90.';

    if (!rawLon || !Number.isFinite(lon))
        lonError = 'Enter a valid decimal longitude between -180 and +180.';
    else if (lon < -180 || lon > 180)
        lonError = 'Longitude must be between -180 and +180.';

    return {
        valid: !latError && !lonError,
        latitude: Number.isFinite(lat) ? lat : 0,
        longitude: Number.isFinite(lon) ? lon : 0,
        latError,
        lonError,
    };
}

function hasConfiguredCoordinates(configured, latitude, longitude) {
    return Boolean(configured) &&
        Number.isFinite(latitude) &&
        Number.isFinite(longitude) &&
        !(latitude === 0 && longitude === 0);
}

function readSalahCalcConfig(settings) {
    return {
        latitude: safeGetDouble(settings, 'latitude', 0),
        longitude: safeGetDouble(settings, 'longitude', 0),
        elevationMeters: safeGetInt(settings, 'elevation-meters', 0),
        methodId: safeGetString(settings, 'calculation-method', 'MWL'),
        madhab: safeGetString(settings, 'madhab', 'STANDARD'),
        highLatitudeRule: safeGetString(settings, 'high-latitude-rule', 'AUTO'),
        rounding: safeGetString(settings, 'rounding-mode', 'NEAREST'),
        offsets: {
            fajr: safeGetInt(settings, 'offset-fajr', 0),
            sunrise: safeGetInt(settings, 'offset-sunrise', 0),
            dhuhr: safeGetInt(settings, 'offset-dhuhr', 0),
            asr: safeGetInt(settings, 'offset-asr', 0),
            maghrib: safeGetInt(settings, 'offset-maghrib', 0),
            isha: safeGetInt(settings, 'offset-isha', 0),
        },
    };
}

function loadInterfaceSettings() {
    try {
        const schemaSource = Gio.SettingsSchemaSource.get_default();
        const schema = schemaSource?.lookup(DESKTOP_INTERFACE_SCHEMA, true);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    } catch {
        // Optional in headless test environments
    }
    return null;
}

function readClockFormat(interfaceSettings) {
    try {
        const raw = interfaceSettings?.get_string(CLOCK_FORMAT_KEY);
        return raw === '12h' ? '12h' : '24h';
    } catch {
        return '24h';
    }
}

function formatLocalPrayerTime(epochMs, clockFormat = '24h') {
    if (!Number.isFinite(epochMs))
        return UNCONFIGURED_TIME_LABEL;
    try {
        const dt = GLib.DateTime.new_from_unix_local(Math.floor(epochMs / 1000));
        if (!dt)
            return UNCONFIGURED_TIME_LABEL;
        return dt.format(clockFormat === '12h' ? '%-I:%M %p' : '%H:%M') || UNCONFIGURED_TIME_LABEL;
    } catch {
        return UNCONFIGURED_TIME_LABEL;
    }
}

function createIntSpinRow({tracker, settings, key, title, subtitle = '', min, max, step = 1}) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        use_markup: false,
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower: min,
            upper: max,
            step_increment: step,
            page_increment: Math.max(step, 5),
            value: safeGetInt(settings, key, min),
        }),
    });
    bindSpinRow(tracker, row, settings, key, {isDouble: false});
    return row;
}

/**
 * Builds the embedded Libadwaita preferences page for `org.gnome.shell.extensions.nomon-salah`.
 *
 * @param {object} options
 * @param {object|null} [options.extension]
 * @param {object|null} [options.settings]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @returns {{widget: Adw.PreferencesPage|Adw.StatusPage, title: string}}
 */
export function buildSalahSettingsPage({extension, settings, tracker} = {}) {
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Salah'),
            title: PAGE_TITLE,
        };
    }

    const interfaceSettings = loadInterfaceSettings();
    const page = new Adw.PreferencesPage({
        title: PAGE_TITLE,
        icon_name: 'preferences-system-time-symbolic',
    });

    // 1. Offline Accuracy & Privacy Notice
    const noticeGroup = new Adw.PreferencesGroup({
        title: 'Offline Accuracy &amp; Privacy Notice',
    });
    const noticeRow = new Adw.ActionRow({
        title: 'Offline Astronomical Calculation (Zero Network)',
        subtitle: 'Prayer times are computed locally using solar ephemeris math with zero network access and zero automatic geolocation. Times may vary by 1–2 minutes; verify against your local authority when exact timetables are required.',
        subtitle_lines: 0,
        use_markup: false,
    });
    noticeRow.add_prefix(new Gtk.Image({
        icon_name: 'dialog-information-symbolic',
        valign: Gtk.Align.CENTER,
    }));
    noticeGroup.add(noticeRow);
    page.add(noticeGroup);

    // 2. Location Setup
    const locationGroup = new Adw.PreferencesGroup({
        title: 'Location',
        description: 'Coordinates are stored locally only and never detected automatically.',
    });

    const enabledRow = new Adw.SwitchRow({
        title: 'Enable Prayer Time Calculation',
        subtitle: 'Activate offline calculations and reminders using the coordinates below.',
        use_markup: false,
    });
    bindSwitchRow(tracker, enabledRow, settings, 'location-configured');
    locationGroup.add(enabledRow);

    let syncingCoords = false;
    const latRow = new Adw.EntryRow({
        title: 'Latitude (-90 to +90, positive North)',
        text: formatCoordinateText(safeGetDouble(settings, 'latitude', 0)),
        show_apply_button: false,
        use_markup: false,
    });
    const lonRow = new Adw.EntryRow({
        title: 'Longitude (-180 to +180, positive East)',
        text: formatCoordinateText(safeGetDouble(settings, 'longitude', 0)),
        show_apply_button: false,
        use_markup: false,
    });

    const applyRow = new Adw.ActionRow({
        title: 'Apply Coordinates',
        subtitle: 'Enter valid decimal degrees and click Apply to save.',
        use_markup: false,
    });
    const applyBtn = new Gtk.Button({
        label: 'Apply',
        valign: Gtk.Align.CENTER,
        sensitive: false,
        css_classes: ['suggested-action'],
    });
    applyRow.add_suffix(applyBtn);

    const getRowText = row => (typeof row.get_text === 'function' ? row.get_text() : String(row.text ?? ''));
    const setRowText = (row, val) => {
        if (typeof row.set_text === 'function')
            row.set_text(val);
        else
            row.text = val;
    };

    const updateCoordinateValidation = () => {
        const validation = validateCoordinatePair(getRowText(latRow), getRowText(lonRow));
        if (validation.latError)
            latRow.add_css_class?.('error');
        else
            latRow.remove_css_class?.('error');

        if (validation.lonError)
            lonRow.add_css_class?.('error');
        else
            lonRow.remove_css_class?.('error');

        if (!validation.valid) {
            applyRow.subtitle = validation.latError || validation.lonError;
            applyBtn.sensitive = false;
            return;
        }

        const savedLat = safeGetDouble(settings, 'latitude', 0);
        const savedLon = safeGetDouble(settings, 'longitude', 0);
        const configured = safeGetBoolean(settings, 'location-configured', false);
        const hasChanges =
            Math.abs(validation.latitude - savedLat) > 1e-9 ||
            Math.abs(validation.longitude - savedLon) > 1e-9 ||
            (!configured && !(validation.latitude === 0 && validation.longitude === 0));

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
        const validation = validateCoordinatePair(getRowText(latRow), getRowText(lonRow));
        if (!validation.valid) {
            updateCoordinateValidation();
            return;
        }

        syncingCoords = true;
        try {
            if (Math.abs(safeGetDouble(settings, 'latitude', 0) - validation.latitude) > 1e-9)
                settings.set_double?.('latitude', validation.latitude);
            if (Math.abs(safeGetDouble(settings, 'longitude', 0) - validation.longitude) > 1e-9)
                settings.set_double?.('longitude', validation.longitude);
            if (!(validation.latitude === 0 && validation.longitude === 0) &&
                !safeGetBoolean(settings, 'location-configured', false)) {
                settings.set_boolean?.('location-configured', true);
            }
            setRowText(latRow, formatCoordinateText(validation.latitude));
            setRowText(lonRow, formatCoordinateText(validation.longitude));
        } finally {
            syncingCoords = false;
        }
        updateCoordinateValidation();
    };

    const syncCoordsFromSettings = () => {
        if (syncingCoords)
            return;
        syncingCoords = true;
        try {
            setRowText(latRow, formatCoordinateText(safeGetDouble(settings, 'latitude', 0)));
            setRowText(lonRow, formatCoordinateText(safeGetDouble(settings, 'longitude', 0)));
        } finally {
            syncingCoords = false;
        }
        updateCoordinateValidation();
    };

    tracker.connect(latRow, 'changed', () => {
        if (!syncingCoords)
            updateCoordinateValidation();
    });
    tracker.connect(lonRow, 'changed', () => {
        if (!syncingCoords)
            updateCoordinateValidation();
    });
    tracker.connect(latRow, 'entry-activated', commitCoordinates);
    tracker.connect(lonRow, 'entry-activated', commitCoordinates);
    tracker.connect(applyBtn, 'clicked', commitCoordinates);

    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::latitude', () => {
            if (!tracker.disposed)
                syncCoordsFromSettings();
        });
        tracker.connect(settings, 'changed::longitude', () => {
            if (!tracker.disposed)
                syncCoordsFromSettings();
        });
        tracker.connect(settings, 'changed::location-configured', () => {
            if (!tracker.disposed)
                updateCoordinateValidation();
        });
    }
    updateCoordinateValidation();

    locationGroup.add(latRow);
    locationGroup.add(lonRow);
    locationGroup.add(applyRow);
    locationGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'elevation-meters',
        title: 'Elevation (Meters)',
        subtitle: 'Applied to sunrise and sunset horizon dip only.',
        min: 0,
        max: 9000,
        step: 10,
    }));
    page.add(locationGroup);

    // 3. Today's Prayer Times Preview
    const previewGroup = new Adw.PreferencesGroup({
        title: 'Today\'s Prayer Times Preview',
        description: 'Calculated offline for today using your saved coordinates and settings.',
    });

    const previewStatusRow = new Adw.ActionRow({
        title: 'Location Not Configured',
        subtitle: 'Enter valid coordinates above and click Apply to preview today\'s prayer times.',
        use_markup: false,
    });
    previewGroup.add(previewStatusRow);

    const previewDateRow = new Adw.ActionRow({
        title: '',
        subtitle: '',
        visible: false,
        use_markup: false,
    });
    previewGroup.add(previewDateRow);

    const previewPrayerRows = new Map();
    for (const id of SALAH_NAMES) {
        const row = new Adw.ActionRow({
            title: SALAH_LABELS[id] ?? id,
            visible: false,
            use_markup: false,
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
        const configured = safeGetBoolean(settings, 'location-configured', false);
        const latitude = safeGetDouble(settings, 'latitude', 0);
        const longitude = safeGetDouble(settings, 'longitude', 0);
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
                ...readSalahCalcConfig(settings),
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
            safeGetInt(settings, 'hijri-adjustment', 0)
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

    if (typeof settings.connect === 'function') {
        for (const key of PREVIEW_KEYS) {
            tracker.connect(settings, `changed::${key}`, () => {
                if (!tracker.disposed)
                    updatePreview();
            });
        }
    }
    if (interfaceSettings && typeof interfaceSettings.connect === 'function') {
        tracker.connect(interfaceSettings, `changed::${CLOCK_FORMAT_KEY}`, () => {
            if (!tracker.disposed)
                updatePreview();
        });
    }
    updatePreview();
    page.add(previewGroup);

    // 4. Calculation & Calendar
    const calcGroup = new Adw.PreferencesGroup({
        title: 'Calculation &amp; Calendar',
        description: 'All calculation methods are available equally as neutral presets.',
    });

    const addCombo = (key, title, subtitle, options) => {
        const row = new Adw.ComboRow({
            title,
            subtitle,
            use_markup: false,
        });
        bindComboRow(tracker, row, settings, key, options);
        calcGroup.add(row);
    };

    addCombo('calculation-method', 'Calculation Method', 'Twilight angles and standard method adjustments.', METHOD_OPTIONS);
    addCombo('madhab', 'Asr Rule (Madhab)', 'Shadow ratio used to compute Asr prayer time.', MADHAB_OPTIONS);
    addCombo('high-latitude-rule', 'High-Latitude Rule', 'Fallback strategy when twilight angles are unreachable.', HIGH_LAT_OPTIONS);
    addCombo('rounding-mode', 'Rounding Mode', 'How seconds are rounded to displayed minutes.', ROUNDING_OPTIONS);
    calcGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'hijri-adjustment',
        title: 'Hijri Date Adjustment (Days)',
        subtitle: 'Shift the tabular Hijri calendar date by -1 to +1 day.',
        min: -1,
        max: 1,
    }));
    page.add(calcGroup);

    // 5. Reminders & Notifications
    const notifGroup = new Adw.PreferencesGroup({
        title: 'Reminders &amp; Notifications',
        description: 'Receive local desktop alerts before prayer times begin.',
    });

    const leadRow = createIntSpinRow({
        tracker,
        settings,
        key: 'reminder-minutes',
        title: 'Reminder Lead Time (Minutes)',
        subtitle: 'Notify this many minutes before the prayer begins (default: 15).',
        min: 1,
        max: 60,
    });
    const reminderRow = new Adw.SwitchRow({
        title: 'Pre-Prayer Reminder',
        subtitle: 'Send a notification before each of the five daily prayers.',
        use_markup: false,
    });
    bindSwitchRow(tracker, reminderRow, settings, 'reminder-enabled', {
        onChanged: active => {
            leadRow.sensitive = Boolean(active);
        },
    });
    leadRow.sensitive = safeGetBoolean(settings, 'reminder-enabled', true);

    const atTimeRow = new Adw.SwitchRow({
        title: 'Notify at Prayer Time',
        subtitle: 'Send a notification when the prayer time starts.',
        use_markup: false,
    });
    bindSwitchRow(tracker, atTimeRow, settings, 'notify-at-time');

    const soundRow = new Adw.SwitchRow({
        title: 'Notification Sound',
        subtitle: 'Play the system completion sound alongside alerts.',
        use_markup: false,
    });
    bindSwitchRow(tracker, soundRow, settings, 'sound-enabled');

    notifGroup.add(reminderRow);
    notifGroup.add(leadRow);
    notifGroup.add(atTimeRow);
    notifGroup.add(soundRow);
    page.add(notifGroup);

    // 6. Silent Prayer Mode (Opt-in, default OFF)
    const silentGroup = new Adw.PreferencesGroup({
        title: 'Silent Prayer Mode',
        description: 'Optional automatic audio muting during prayer times. Disabled by default.',
    });

    const silentDurationRow = createIntSpinRow({
        tracker,
        settings,
        key: 'silent-mode-duration-minutes',
        title: 'Silent Mode Duration (Minutes)',
        subtitle: 'Automatically restore audio after this duration unless you unmute manually.',
        min: 1,
        max: 60,
    });

    const pauseMediaRow = new Adw.SwitchRow({
        title: 'Pause Active Media',
        subtitle: 'Send pause to playing MPRIS media players when silent mode activates.',
        use_markup: false,
    });
    bindSwitchRow(tracker, pauseMediaRow, settings, 'silent-mode-pause-media');

    const silentEnabledRow = new Adw.SwitchRow({
        title: 'Enable Silent Prayer Mode',
        subtitle: 'Mute system output audio when a prayer time begins (with 1-click Unmute Now).',
        use_markup: false,
    });
    bindSwitchRow(tracker, silentEnabledRow, settings, 'silent-mode-enabled', {
        onChanged: active => {
            const enabled = Boolean(active);
            silentDurationRow.sensitive = enabled;
            pauseMediaRow.sensitive = enabled;
        },
    });
    const silentInitiallyEnabled = safeGetBoolean(settings, 'silent-mode-enabled', false);
    silentDurationRow.sensitive = silentInitiallyEnabled;
    pauseMediaRow.sensitive = silentInitiallyEnabled;

    silentGroup.add(silentEnabledRow);
    silentGroup.add(silentDurationRow);
    silentGroup.add(pauseMediaRow);
    page.add(silentGroup);

    // 7. Fine-Tuning Offsets
    const offsetsGroup = new Adw.PreferencesGroup({
        title: 'Fine-Tuning Offsets (Minutes)',
        description: 'Add manual minute adjustments (-30 to +30) to align with a local timetable.',
    });
    for (const spec of OFFSET_ROWS) {
        offsetsGroup.add(createIntSpinRow({
            tracker,
            settings,
            key: spec.key,
            title: spec.title,
            min: -30,
            max: 30,
        }));
    }
    page.add(offsetsGroup);

    return {
        widget: page,
        title: PAGE_TITLE,
    };
}
