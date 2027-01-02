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

import {ResourceTracker} from '../../../../shared/lifecycle.js';
import {formatGregorianDate, gregorianToHijri} from '../../../../shared/salah/hijriCalendar.js';
import {SALAH_NAMES, calculateSalahTimes} from '../../../../shared/salah/salahCalculator.js';
import {
    CUSTOM_CITY_ID,
    buildCitySelectorOptions,
    findCityPresetByCoordinates,
} from '../../../../shared/salah/salahCityPresets.js';
import {
    evaluateEnableToggleState,
    formatCoordinateText,
    hasConfiguredCoordinates,
    validateCoordinatePair,
} from '../../../../shared/salah/salahCoordinatesLogic.js';
import {
    UNCONFIGURED_TIME_LABEL,
    formatLocalPrayerTime,
    readSalahCalcConfig,
} from '../../../../shared/salah/salahFormatLogic.js';
import {CALCULATION_METHODS} from '../../../../shared/salah/salahMethods.js';
import {SALAH_LABELS} from '../../../../shared/salah/salahReminderLogic.js';
import {
    TIMETABLE_COLUMNS,
    buildMonthlyTimetable,
    formatMonthYearTitle,
    serializeTimetableCsv,
    serializeTimetableIcs,
} from '../../../../shared/salah/timetableExportLogic.js';
import {setButtonAccessibleLabel} from '../uiHelpers.js';
import {
    bindComboRow,
    createTabbedSettingsContainer,
    bindSpinRow,
    bindSwitchRow,
    createUnavailableSettingsPage,
    safeGetBoolean,
    safeGetDouble,
    safeGetInt,
} from './settingsHelpers.js';

const PAGE_TITLE = 'Nomon Salah Settings';
const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const CLOCK_FORMAT_KEY = 'clock-format';
const MIN_TIMETABLE_YEAR = 1583;
const MAX_TIMETABLE_YEAR = 3000;
const textEncoder = new TextEncoder();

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
    {id: 'STANDARD', label: 'Standard (Shafi\'i, Maliki, Hanbali)'},
    {id: 'HANAFI', label: 'Hanafi'},
];

const HIGH_LAT_OPTIONS = [
    {id: 'AUTO', label: 'Automatic (Recommended)'},
    {id: 'SEVENTH_OF_THE_NIGHT', label: 'Seventh of the Night'},
    {id: 'MIDDLE_OF_THE_NIGHT', label: 'Middle of the Night'},
    {id: 'TWILIGHT_ANGLE', label: 'Angle-Based'},
    {id: 'NEAREST_LATITUDE', label: 'Nearest Latitude'},
    {id: 'NONE', label: 'None (Standard Calculation)'},
];

const ROUNDING_OPTIONS = [
    {id: 'NEAREST', label: 'Nearest Minute'},
    {id: 'UP', label: 'Round Up'},
    {id: 'DOWN', label: 'Round Down'},
    {id: 'NONE', label: 'Exact (No Rounding)'},
];

const OFFSET_ROWS = [
    {key: 'offset-fajr', title: 'Fajr Offset'},
    {key: 'offset-sunrise', title: 'Sunrise Offset'},
    {key: 'offset-dhuhr', title: 'Dhuhr Offset'},
    {key: 'offset-asr', title: 'Asr Offset'},
    {key: 'offset-maghrib', title: 'Maghrib Offset'},
    {key: 'offset-isha', title: 'Isha Offset'},
];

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

function getLocalTimezoneOffsetMinutes(year, month, day, epochMs = null) {
    try {
        if (typeof epochMs === 'number' && Number.isFinite(epochMs)) {
            const dt = GLib.DateTime.new_from_unix_local(Math.round(epochMs / 1000));
            if (dt)
                return Math.round(dt.get_utc_offset() / 60_000_000);
        }
        const noonLocal = GLib.DateTime.new_local(year, month, day, 12, 0, 0);
        if (noonLocal)
            return Math.round(noonLocal.get_utc_offset() / 60_000_000);
    } catch {
        // Fallback to JS Date below
    }
    if (typeof epochMs === 'number' && Number.isFinite(epochMs))
        return -(new Date(epochMs).getTimezoneOffset());
    return -(new Date(year, month - 1, day, 12, 0, 0).getTimezoneOffset());
}

function detectLocalTimeZoneName() {
    try {
        const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (typeof resolved === 'string' && resolved.trim().length > 0)
            return resolved.trim();
    } catch {
        // Optional in minimal runtimes
    }
    try {
        const envTz = GLib.getenv('TZ');
        if (typeof envTz === 'string' && envTz.trim().length > 0)
            return envTz.trim();
    } catch {
        // Ignore
    }
    return '';
}

function isFileDialogCancelled(err) {
    if (!err)
        return false;
    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
        return true;
    if (Gtk.DialogError && err.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
        return true;
    if (Gtk.DialogError && err.matches?.(Gtk.DialogError, Gtk.DialogError.CANCELLED))
        return true;
    return false;
}

function createExportFileFilters(format) {
    if (typeof Gtk.FileFilter !== 'function' || typeof Gio.ListStore !== 'function')
        return {filters: null, defaultFilter: null};

    const filter = new Gtk.FileFilter();
    if (format === 'ics') {
        filter.set_name('iCalendar Files (*.ics)');
        filter.add_pattern('*.ics');
        if (typeof filter.add_mime_type === 'function')
            filter.add_mime_type('text/calendar');
    } else {
        filter.set_name('CSV Files (*.csv)');
        filter.add_pattern('*.csv');
        if (typeof filter.add_mime_type === 'function')
            filter.add_mime_type('text/csv');
    }

    const filters = Gio.ListStore.new(Gtk.FileFilter.$gtype);
    filters.append(filter);
    return {filters, defaultFilter: filter};
}

function pickTimetableExportFile(parentWindow, {format, suggestedName, cancellable = null}) {
    if (typeof Gtk.FileDialog !== 'function')
        return Promise.reject(new Error('Native Gtk.FileDialog is unavailable in this GTK version.'));

    const {filters, defaultFilter} = createExportFileFilters(format);
    const fileDialog = new Gtk.FileDialog({
        title: format === 'ics' ? 'Export Monthly Timetable (.ics)' : 'Export Monthly Timetable (.csv)',
        initial_name: suggestedName,
        modal: true,
    });
    if (filters)
        fileDialog.set_filters(filters);
    if (defaultFilter)
        fileDialog.set_default_filter(defaultFilter);

    return new Promise((resolve, reject) => {
        fileDialog.save(parentWindow, cancellable, (dlg, res) => {
            try {
                const file = dlg.save_finish(res);
                resolve(file ?? null);
            } catch (err) {
                if (isFileDialogCancelled(err)) {
                    resolve(null);
                    return;
                }
                reject(err);
            }
        });
    });
}

function writeGioFileTextAsync(file, content, cancellable = null) {
    const bytes = new GLib.Bytes(textEncoder.encode(content));
    return new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            cancellable,
            (target, res) => {
                try {
                    target.replace_contents_finish(res);
                    resolve();
                } catch (err) {
                    reject(err);
                }
            }
        );
    });
}

function showTimetableToast(toastOverlay, message, timeout = 4) {
    if (!toastOverlay || typeof toastOverlay.add_toast !== 'function')
        return;
    toastOverlay.add_toast(new Adw.Toast({
        title: String(message ?? ''),
        timeout,
        use_markup: false,
    }));
}

function formatHijriMonthSpan(rows) {
    if (!Array.isArray(rows) || rows.length === 0)
        return '';
    const first = rows[0]?.hijri;
    const last = rows[rows.length - 1]?.hijri;
    if (!first || !last)
        return '';
    if (first.month === last.month && first.year === last.year)
        return `${first.monthName} ${first.year} AH`;
    if (first.year === last.year)
        return `${first.monthName} – ${last.monthName} ${first.year} AH`;
    return `${first.monthName} ${first.year} – ${last.monthName} ${last.year} AH`;
}

function openMonthlyTimetableDialog({parentWidget, settings, interfaceSettings, parentTracker}) {
    const scope = new ResourceTracker();
    const nowLocal = GLib.DateTime.new_now_local();
    const todayYear = nowLocal.get_year();
    const todayMonth = nowLocal.get_month();
    const todayDay = nowLocal.get_day_of_month();

    let currentYear = todayYear;
    let currentMonth = todayMonth;
    let currentRows = [];
    let exporting = false;
    let dialog = null;

    const toastOverlay = new Adw.ToastOverlay();
    const windowTitle = new Adw.WindowTitle({
        title: 'Monthly Prayer Timetable',
        subtitle: '',
    });

    const headerBar = new Adw.HeaderBar({
        title_widget: windowTitle,
    });

    const prevBtn = new Gtk.Button({
        icon_name: 'go-previous-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Previous Month',
        css_classes: ['flat'],
    });
    setButtonAccessibleLabel(prevBtn, 'Previous Month', 'Show prayer times for the previous month');

    const todayBtn = new Gtk.Button({
        label: 'Today',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Jump to Current Month',
        css_classes: ['flat'],
    });

    const nextBtn = new Gtk.Button({
        icon_name: 'go-next-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Next Month',
        css_classes: ['flat'],
    });
    setButtonAccessibleLabel(nextBtn, 'Next Month', 'Show prayer times for the next month');

    const monthHeadingLabel = new Gtk.Label({
        label: formatMonthYearTitle(currentYear, currentMonth),
        hexpand: true,
        halign: Gtk.Align.CENTER,
        css_classes: ['title-4'],
    });

    const exportIcsBtn = new Gtk.Button({
        label: 'Export .ics',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Export this month as an offline iCalendar (.ics) file',
        css_classes: ['suggested-action'],
    });

    const exportCsvBtn = new Gtk.Button({
        label: 'Export .csv',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Export this month as an offline CSV (.csv) spreadsheet',
    });

    const navControlsBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 4,
        valign: Gtk.Align.CENTER,
    });
    navControlsBox.append(prevBtn);
    navControlsBox.append(todayBtn);
    navControlsBox.append(nextBtn);

    const exportControlsBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        valign: Gtk.Align.CENTER,
    });
    exportControlsBox.append(exportIcsBtn);
    exportControlsBox.append(exportCsvBtn);

    const controlsBar = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 12,
        margin_top: 10,
        margin_bottom: 10,
        margin_start: 16,
        margin_end: 16,
    });
    controlsBar.append(navControlsBox);
    controlsBar.append(monthHeadingLabel);
    controlsBar.append(exportControlsBox);

    const scrolled = new Gtk.ScrolledWindow({
        hexpand: true,
        vexpand: true,
        hscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
    });

    const bodyBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 0,
        hexpand: true,
        vexpand: true,
    });
    bodyBox.append(controlsBar);
    bodyBox.append(new Gtk.Separator({orientation: Gtk.Orientation.HORIZONTAL}));
    bodyBox.append(scrolled);

    const toolbarView = new Adw.ToolbarView();
    toolbarView.add_top_bar(headerBar);
    toolbarView.set_content(bodyBox);
    toastOverlay.set_child(toolbarView);

    const updateExportSensitivity = () => {
        const canExport = !exporting && currentRows.length > 0;
        exportIcsBtn.sensitive = canExport;
        exportCsvBtn.sensitive = canExport;
    };

    const renderMonth = () => {
        if (scope.disposed)
            return;

        const configured = safeGetBoolean(settings, 'location-configured', false);
        const latitude = safeGetDouble(settings, 'latitude', 0);
        const longitude = safeGetDouble(settings, 'longitude', 0);
        const active = hasConfiguredCoordinates(configured, latitude, longitude);

        monthHeadingLabel.label = formatMonthYearTitle(currentYear, currentMonth);
        prevBtn.sensitive = !(currentYear <= MIN_TIMETABLE_YEAR && currentMonth <= 1);
        nextBtn.sensitive = !(currentYear >= MAX_TIMETABLE_YEAR && currentMonth >= 12);
        todayBtn.sensitive = currentYear !== todayYear || currentMonth !== todayMonth;

        if (!active) {
            currentRows = [];
            windowTitle.subtitle = 'Location Not Configured';
            scrolled.set_child(new Adw.StatusPage({
                icon_name: 'find-location-symbolic',
                title: 'Location Not Configured',
                description: 'Select a city or apply valid coordinates to generate a monthly prayer timetable.',
            }));
            updateExportSensitivity();
            return;
        }

        const calcConfig = readSalahCalcConfig(settings);
        const hijriAdjustment = safeGetInt(settings, 'hijri-adjustment', 0);
        const clockFormat = readClockFormat(interfaceSettings);

        try {
            currentRows = buildMonthlyTimetable({
                year: currentYear,
                month: currentMonth,
                calcConfig,
                clockFormat,
                hijriAdjustment,
                getTimezoneOffsetMinutes: getLocalTimezoneOffsetMinutes,
            });
        } catch (err) {
            currentRows = [];
            windowTitle.subtitle = '';
            scrolled.set_child(new Adw.StatusPage({
                icon_name: 'dialog-error-symbolic',
                title: 'Unable to Calculate Timetable',
                description: String(err?.message ?? err),
            }));
            updateExportSensitivity();
            return;
        }

        windowTitle.subtitle = formatHijriMonthSpan(currentRows);

        const grid = new Gtk.Grid({
            column_spacing: 16,
            row_spacing: 6,
            margin_top: 12,
            margin_bottom: 16,
            margin_start: 16,
            margin_end: 16,
        });

        for (let col = 0; col < TIMETABLE_COLUMNS.length; col++) {
            const headerLabel = new Gtk.Label({
                label: TIMETABLE_COLUMNS[col],
                halign: col < 2 ? Gtk.Align.START : Gtk.Align.END,
                hexpand: col === 1,
                css_classes: ['heading', 'dimmed'],
            });
            grid.attach(headerLabel, col, 0, 1, 1);
        }

        grid.attach(
            new Gtk.Separator({orientation: Gtk.Orientation.HORIZONTAL}),
            0,
            1,
            TIMETABLE_COLUMNS.length,
            1
        );

        for (let i = 0; i < currentRows.length; i++) {
            const row = currentRows[i];
            const gridRow = i + 2;
            const isToday =
                row.year === todayYear &&
                row.month === todayMonth &&
                row.day === todayDay;

            const dateClasses = isToday ? ['heading', 'accent'] : [];
            const hijriClasses = isToday ? ['accent'] : ['dimmed'];
            const timeClasses = isToday ? ['numeric', 'heading', 'accent'] : ['numeric'];

            const dateLabel = new Gtk.Label({
                label: row.gregorianDate,
                halign: Gtk.Align.START,
                css_classes: dateClasses,
            });
            grid.attach(dateLabel, 0, gridRow, 1, 1);

            const hijriLabel = new Gtk.Label({
                label: row.hijriDate,
                halign: Gtk.Align.START,
                hexpand: true,
                css_classes: hijriClasses,
            });
            grid.attach(hijriLabel, 1, gridRow, 1, 1);

            for (let pIdx = 0; pIdx < SALAH_NAMES.length; pIdx++) {
                const prayerId = SALAH_NAMES[pIdx];
                const timeLabel = new Gtk.Label({
                    label: row.times[prayerId] ?? UNCONFIGURED_TIME_LABEL,
                    halign: Gtk.Align.END,
                    css_classes: timeClasses,
                });
                grid.attach(timeLabel, pIdx + 2, gridRow, 1, 1);
            }
        }

        scrolled.set_child(grid);
        updateExportSensitivity();
    };

    const handleExport = async format => {
        if (exporting || currentRows.length === 0 || scope.disposed)
            return;

        exporting = true;
        updateExportSensitivity();

        const cancellable = scope.createCancellable();
        const yearStr = String(currentYear).padStart(4, '0');
        const monthStr = String(currentMonth).padStart(2, '0');
        const suggestedName = `nomon-salah-${yearStr}-${monthStr}.${format}`;
        const parentWindow = typeof parentWidget?.get_root === 'function'
            ? parentWidget.get_root()
            : null;

        try {
            const file = await pickTimetableExportFile(parentWindow, {
                format,
                suggestedName,
                cancellable,
            });
            if (!file || scope.disposed)
                return;

            const payload = format === 'ics'
                ? serializeTimetableIcs(currentRows, {timeZone: detectLocalTimeZoneName()})
                : serializeTimetableCsv(currentRows);

            await writeGioFileTextAsync(file, payload, cancellable);
            if (scope.disposed)
                return;

            const targetName = file.get_basename?.() || suggestedName;
            showTimetableToast(
                toastOverlay,
                `Exported ${formatMonthYearTitle(currentYear, currentMonth)} timetable to ${targetName}`
            );
        } catch (err) {
            if (!isFileDialogCancelled(err) && !scope.disposed) {
                showTimetableToast(
                    toastOverlay,
                    `Failed to export timetable: ${err?.message ?? String(err)}`
                );
            }
        } finally {
            exporting = false;
            if (!scope.disposed)
                updateExportSensitivity();
        }
    };

    scope.connect(prevBtn, 'clicked', () => {
        if (currentYear <= MIN_TIMETABLE_YEAR && currentMonth <= 1)
            return;
        if (currentMonth === 1) {
            currentMonth = 12;
            currentYear -= 1;
        } else {
            currentMonth -= 1;
        }
        renderMonth();
    });

    scope.connect(nextBtn, 'clicked', () => {
        if (currentYear >= MAX_TIMETABLE_YEAR && currentMonth >= 12)
            return;
        if (currentMonth === 12) {
            currentMonth = 1;
            currentYear += 1;
        } else {
            currentMonth += 1;
        }
        renderMonth();
    });

    scope.connect(todayBtn, 'clicked', () => {
        currentYear = todayYear;
        currentMonth = todayMonth;
        renderMonth();
    });

    scope.connect(exportIcsBtn, 'clicked', () => {
        void handleExport('ics');
    });

    scope.connect(exportCsvBtn, 'clicked', () => {
        void handleExport('csv');
    });

    if (typeof settings.connect === 'function') {
        for (const key of PREVIEW_KEYS) {
            scope.connect(settings, `changed::${key}`, () => {
                if (!scope.disposed)
                    renderMonth();
            });
        }
    }
    if (interfaceSettings && typeof interfaceSettings.connect === 'function') {
        scope.connect(interfaceSettings, `changed::${CLOCK_FORMAT_KEY}`, () => {
            if (!scope.disposed)
                renderMonth();
        });
    }

    renderMonth();

    const parentRoot = typeof parentWidget?.get_root === 'function'
        ? parentWidget.get_root()
        : null;

    if (Adw.Dialog) {
        dialog = new Adw.Dialog({
            title: 'Monthly Prayer Timetable',
            content_width: 780,
            content_height: 540,
            can_close: true,
            child: toastOverlay,
        });
        scope.connect(dialog, 'closed', () => {
            scope.dispose();
        });
        parentTracker?.addCleanup?.(() => {
            if (!scope.disposed) {
                try {
                    dialog.force_close?.();
                } catch {
                    // Already closed
                }
                scope.dispose();
            }
        });
        dialog.present(parentRoot || parentWidget);
        return dialog;
    }

    dialog = new Adw.Window({
        transient_for: parentRoot,
        modal: true,
        title: 'Monthly Prayer Timetable',
        default_width: 780,
        default_height: 540,
        content: toastOverlay,
    });
    scope.connect(dialog, 'destroy', () => {
        scope.dispose();
    });
    parentTracker?.addCleanup?.(() => {
        if (!scope.disposed) {
            try {
                dialog.close?.();
            } catch {
                // Already closed
            }
            scope.dispose();
        }
    });
    dialog.present();
    return dialog;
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
    const {container, pages} = createTabbedSettingsContainer([
        {name: 'location', title: 'Location & Times', iconName: 'find-location-symbolic'},
        {name: 'calculation', title: 'Calculation & Offsets', iconName: 'accessories-calculator-symbolic'},
        {name: 'notifications', title: 'Notifications & Silent', iconName: 'preferences-system-notifications-symbolic'},
    ]);
    const {
        location: locationPage,
        calculation: calculationPage,
        notifications: notificationsPage,
    } = pages;

    // 1. Offline Privacy & Accuracy Notice
    const noticeGroup = new Adw.PreferencesGroup({
        title: 'Offline Privacy &amp; Accuracy',
    });
    const noticeRow = new Adw.ActionRow({
        title: 'Calculated Locally on Your Device',
        subtitle: 'Prayer times are calculated offline with no internet access and no automatic location tracking. Times may differ by 1–2 minutes from local mosque timetables.',
        subtitle_lines: 0,
        use_markup: false,
    });
    noticeRow.add_prefix(new Gtk.Image({
        icon_name: 'dialog-information-symbolic',
        valign: Gtk.Align.CENTER,
    }));
    noticeGroup.add(noticeRow);

    const technicalDetailsRow = new Adw.ExpanderRow({
        title: 'Technical & Calculation Details',
        subtitle: 'Astronomical model, twilight rules, and calendar notes.',
        expanded: false,
        use_markup: false,
    });
    const ephemerisNoteRow = new Adw.ActionRow({
        title: 'Solar Position Model',
        subtitle: 'Uses offline Jean Meeus astronomical algorithms (solar coordinates, equation of time, and rise/set transit) with zero network requests.',
        subtitle_lines: 0,
        use_markup: false,
    });
    const twilightNoteRow = new Adw.ActionRow({
        title: 'Twilight & High-Latitude Fallbacks',
        subtitle: 'Calculation methods define Fajr and Isha twilight depression angles. Automatic mode uses Seventh of the Night above 48° and Middle of the Night otherwise; Angle-Based uses angle / 60 and Nearest Latitude clamps at 48.5°.',
        subtitle_lines: 0,
        use_markup: false,
    });
    const calendarNoteRow = new Adw.ActionRow({
        title: 'Elevation, Asr & Calendar Notes',
        subtitle: 'Elevation adjusts sunrise and sunset horizon dip only. Asr uses 1x (Standard) or 2x (Hanafi) shadow length, and Hijri dates use a tabular calendar with optional -1 to +1 day adjustment.',
        subtitle_lines: 0,
        use_markup: false,
    });
    technicalDetailsRow.add_row(ephemerisNoteRow);
    technicalDetailsRow.add_row(twilightNoteRow);
    technicalDetailsRow.add_row(calendarNoteRow);
    noticeGroup.add(technicalDetailsRow);
    locationPage.add(noticeGroup);

    // 2. Location Setup
    const locationGroup = new Adw.PreferencesGroup({
        title: 'Location',
        description: 'Pick a built-in city or enter custom coordinates. Your location stays on this device.',
    });

    const cityOptions = buildCitySelectorOptions();
    const cityModel = typeof Gtk.StringList?.new === 'function'
        ? Gtk.StringList.new(cityOptions.map(opt => opt.label))
        : null;
    const cityExpression =
        typeof Gtk.PropertyExpression?.new === 'function' && Gtk.StringObject?.$gtype
            ? Gtk.PropertyExpression.new(Gtk.StringObject.$gtype, null, 'string')
            : null;
    const cityRowProps = {
        title: 'City',
        subtitle: 'Search built-in world cities or select Custom Coordinates.',
        enable_search: true,
        use_markup: false,
    };
    if (cityModel)
        cityRowProps.model = cityModel;
    if (cityExpression)
        cityRowProps.expression = cityExpression;
    const cityRow = new Adw.ComboRow(cityRowProps);
    locationGroup.add(cityRow);

    const enabledRow = new Adw.SwitchRow({
        title: 'Enable Prayer Time Calculation',
        subtitle: '',
        use_markup: false,
    });
    locationGroup.add(enabledRow);

    let syncingCoords = false;
    let syncingEnabled = false;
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
    const getSelectedCityIndex = () => (
        typeof cityRow.get_selected === 'function' ? cityRow.get_selected() : Number(cityRow.selected ?? 0)
    );
    const setSelectedCityIndex = idx => {
        if (typeof cityRow.set_selected === 'function')
            cityRow.set_selected(idx);
        else
            cityRow.selected = idx;
    };
    const setCustomCoordinateRowsVisible = isCustom => {
        latRow.visible = isCustom;
        lonRow.visible = isCustom;
        applyRow.visible = isCustom;
    };

    const syncEnabledRow = () => {
        const configured = safeGetBoolean(settings, 'location-configured', false);
        const savedLat = safeGetDouble(settings, 'latitude', 0);
        const savedLon = safeGetDouble(settings, 'longitude', 0);
        const toggleState = evaluateEnableToggleState(configured, savedLat, savedLon);

        syncingEnabled = true;
        try {
            enabledRow.sensitive = toggleState.sensitive;
            enabledRow.subtitle = toggleState.subtitle;
            if (enabledRow.active !== toggleState.active)
                enabledRow.active = toggleState.active;
        } finally {
            syncingEnabled = false;
        }
    };

    const syncCityRowFromCoords = (latitude, longitude) => {
        const matchedCity = findCityPresetByCoordinates(latitude, longitude);
        const targetIndex = matchedCity
            ? Math.max(0, cityOptions.findIndex(opt => opt.id === matchedCity.id))
            : 0;
        if (getSelectedCityIndex() !== targetIndex)
            setSelectedCityIndex(targetIndex);
        setCustomCoordinateRowsVisible(targetIndex === 0);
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

        const isOrigin = validation.latitude === 0 && validation.longitude === 0;
        syncingCoords = true;
        try {
            if (Math.abs(safeGetDouble(settings, 'latitude', 0) - validation.latitude) > 1e-9)
                settings.set_double?.('latitude', validation.latitude);
            if (Math.abs(safeGetDouble(settings, 'longitude', 0) - validation.longitude) > 1e-9)
                settings.set_double?.('longitude', validation.longitude);
            if (isOrigin) {
                if (safeGetBoolean(settings, 'location-configured', false))
                    settings.set_boolean?.('location-configured', false);
            } else if (!safeGetBoolean(settings, 'location-configured', false)) {
                settings.set_boolean?.('location-configured', true);
            }
            setRowText(latRow, formatCoordinateText(validation.latitude));
            setRowText(lonRow, formatCoordinateText(validation.longitude));
            syncCityRowFromCoords(validation.latitude, validation.longitude);
        } finally {
            syncingCoords = false;
        }
        syncEnabledRow();
        updateCoordinateValidation();
    };

    const syncCoordsFromSettings = () => {
        if (syncingCoords)
            return;
        const savedLat = safeGetDouble(settings, 'latitude', 0);
        const savedLon = safeGetDouble(settings, 'longitude', 0);
        syncingCoords = true;
        try {
            setRowText(latRow, formatCoordinateText(savedLat));
            setRowText(lonRow, formatCoordinateText(savedLon));
            syncCityRowFromCoords(savedLat, savedLon);
        } finally {
            syncingCoords = false;
        }
        syncEnabledRow();
        updateCoordinateValidation();
    };

    tracker.connect(cityRow, 'notify::selected', () => {
        if (syncingCoords)
            return;
        const chosen = cityOptions[getSelectedCityIndex()];
        if (!chosen)
            return;
        if (chosen.id === CUSTOM_CITY_ID || !chosen.city) {
            setCustomCoordinateRowsVisible(true);
            updateCoordinateValidation();
            return;
        }

        const {latitude, longitude, elevationMeters} = chosen.city;
        syncingCoords = true;
        try {
            if (Math.abs(safeGetDouble(settings, 'latitude', 0) - latitude) > 1e-9)
                settings.set_double?.('latitude', latitude);
            if (Math.abs(safeGetDouble(settings, 'longitude', 0) - longitude) > 1e-9)
                settings.set_double?.('longitude', longitude);
            if (typeof elevationMeters === 'number' && Number.isFinite(elevationMeters)) {
                const clampedElev = Math.min(9000, Math.max(0, Math.round(elevationMeters)));
                if (safeGetInt(settings, 'elevation-meters', 0) !== clampedElev)
                    settings.set_int?.('elevation-meters', clampedElev);
            }
            if (!safeGetBoolean(settings, 'location-configured', false))
                settings.set_boolean?.('location-configured', true);
            setRowText(latRow, formatCoordinateText(latitude));
            setRowText(lonRow, formatCoordinateText(longitude));
            setCustomCoordinateRowsVisible(false);
        } finally {
            syncingCoords = false;
        }
        syncEnabledRow();
        updateCoordinateValidation();
    });

    tracker.connect(enabledRow, 'notify::active', () => {
        if (syncingEnabled)
            return;
        const savedLat = safeGetDouble(settings, 'latitude', 0);
        const savedLon = safeGetDouble(settings, 'longitude', 0);
        const nextState = evaluateEnableToggleState(Boolean(enabledRow.active), savedLat, savedLon);
        if (!nextState.canEnable) {
            syncEnabledRow();
            return;
        }
        if (typeof settings.set_boolean === 'function') {
            try {
                settings.set_boolean('location-configured', nextState.active);
            } catch {
                // Read-only key
            }
        }
        syncEnabledRow();
    });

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
            if (!tracker.disposed) {
                syncEnabledRow();
                updateCoordinateValidation();
            }
        });
    }
    syncCoordsFromSettings();

    locationGroup.add(latRow);
    locationGroup.add(lonRow);
    locationGroup.add(applyRow);
    locationGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'elevation-meters',
        title: 'Elevation (Meters)',
        subtitle: 'Height above sea level used to adjust sunrise and sunset times.',
        min: 0,
        max: 9000,
        step: 10,
    }));
    locationPage.add(locationGroup);

    // 3. Today's Prayer Times Preview
    const previewGroup = new Adw.PreferencesGroup({
        title: 'Today\'s Prayer Times Preview',
        description: 'Calculated offline for today using your saved location and settings.',
    });

    const previewStatusRow = new Adw.ActionRow({
        title: 'Location Not Configured',
        subtitle: 'Select a city or apply valid coordinates above to preview today\'s prayer times.',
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

    const monthlyTimetableRow = new Adw.ActionRow({
        title: 'Monthly Timetable',
        subtitle: 'Preview full-month prayer times and export offline to .ics or .csv.',
        sensitive: false,
        use_markup: false,
    });
    const monthlyTimetableBtn = new Gtk.Button({
        label: 'View Timetable',
        valign: Gtk.Align.CENTER,
        sensitive: false,
    });
    monthlyTimetableRow.add_suffix(monthlyTimetableBtn);
    monthlyTimetableRow.activatable_widget = monthlyTimetableBtn;
    tracker.connect(monthlyTimetableBtn, 'clicked', () => {
        if (!tracker.disposed) {
            openMonthlyTimetableDialog({
                parentWidget: container,
                settings,
                interfaceSettings,
                parentTracker: tracker,
            });
        }
    });
    previewGroup.add(monthlyTimetableRow);

    const updatePreview = () => {
        const configured = safeGetBoolean(settings, 'location-configured', false);
        const latitude = safeGetDouble(settings, 'latitude', 0);
        const longitude = safeGetDouble(settings, 'longitude', 0);
        const active = hasConfiguredCoordinates(configured, latitude, longitude);

        monthlyTimetableRow.sensitive = active;
        monthlyTimetableBtn.sensitive = active;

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
            const epochMs = times?.[id];
            entry.timeLabel.label = (typeof epochMs === 'number' && Number.isFinite(epochMs))
                ? formatLocalPrayerTime(
                    epochMs,
                    clockFormat,
                    getLocalTimezoneOffsetMinutes(year, month, day, epochMs)
                )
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
    locationPage.add(previewGroup);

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

    addCombo('calculation-method', 'Calculation Method', 'Regional convention used to calculate daily prayer times.', METHOD_OPTIONS);
    addCombo('madhab', 'Asr Calculation', 'School of thought used for Asr prayer time.', MADHAB_OPTIONS);
    addCombo('high-latitude-rule', 'High-Latitude Adjustment', 'Method used during long summer days at northern or southern latitudes.', HIGH_LAT_OPTIONS);
    addCombo('rounding-mode', 'Time Rounding', 'How calculated times are rounded to displayed minutes.', ROUNDING_OPTIONS);
    calcGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'hijri-adjustment',
        title: 'Hijri Date Adjustment (Days)',
        subtitle: 'Shift the displayed Hijri date by -1 to +1 day to match local sighting.',
        min: -1,
        max: 1,
    }));
    calculationPage.add(calcGroup);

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
    notificationsPage.add(notifGroup);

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
    notificationsPage.add(silentGroup);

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
    calculationPage.add(offsetsGroup);

    return {
        widget: container,
        title: PAGE_TITLE,
    };
}
