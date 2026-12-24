/**
 * extensions/salah/services/salahStateService.js
 *
 * Single responsibility: compute DST-safe daily prayer times, Hijri date,
 * next-prayer countdown, and reminder evaluations on a periodic tick and
 * whenever GSettings change.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {watchSettings} from '../lib/shared/settings.js';
import {calculateSalahTimes} from '../lib/shared/salah/salahCalculator.js';
import {formatGregorianDate, gregorianToHijri} from '../lib/shared/salah/hijriCalendar.js';
import {FIVE_SALAH, SALAH_LABELS} from '../lib/shared/salah/salahReminderLogic.js';
import {
    CLOCK_FORMAT_24H,
    UNCONFIGURED_TIME_LABEL,
    formatPrayerTimeParts,
    normalizeClockFormat,
} from '../logic/prayerFormatter.js';
import {
    addCalendarDays,
    buildScheduleCacheKey,
    buildSlidingWindowCandidates,
    findNextPrayerFromCandidates,
    hasConfiguredCoordinates,
} from '../logic/salahStateLogic.js';

const REFRESH_INTERVAL_SEC = 30;
const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const CLOCK_FORMAT_KEY = 'clock-format';

const WATCHED_KEYS = [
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

function formatLocalPrayerTime(epochMs, clockFormat) {
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs))
        return UNCONFIGURED_TIME_LABEL;
    const dt = GLib.DateTime.new_from_unix_utc(Math.round(epochMs / 1000)).to_local();
    return formatPrayerTimeParts(dt.get_hour(), dt.get_minute(), clockFormat);
}

function formatCountdownShort(remainingMs) {
    const totalMinutes = Math.max(0, Math.ceil(remainingMs / 60_000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export class SalahStateService {
    constructor(
        tracker,
        settings,
        notificationService,
        onChange,
        {interfaceSettings = undefined, getNow = null} = {}
    ) {
        this._tracker = tracker;
        this._settings = settings;
        this._notificationService = notificationService;
        this._onChange = onChange;
        this._getNow = typeof getNow === 'function'
            ? getNow
            : () => GLib.DateTime.new_now_local();
        this._interfaceSettings = interfaceSettings !== undefined
            ? interfaceSettings
            : this._loadInterfaceSettings();
        this._clockFormat = this._readClockFormat();
        this._config = this._loadConfig();
        this._scheduleCache = null;
        this._timerId = 0;
        this._state = null;
        this._disposed = false;

        watchSettings(this._tracker, this._settings, WATCHED_KEYS, key => {
            this._updateCachedSetting(key);
            if (key === 'reminder-minutes' || key === 'reminder-enabled' || key === 'notify-at-time')
                this._notificationService?.resetDeduplication();
            this.refresh();
        });

        if (this._interfaceSettings) {
            this._tracker.connect(this._interfaceSettings, `changed::${CLOCK_FORMAT_KEY}`, () => {
                const nextFormat = this._readClockFormat();
                if (nextFormat === this._clockFormat)
                    return;
                this._clockFormat = nextFormat;
                this.refresh();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._timerId = 0;
            this._scheduleCache = null;
            this._interfaceSettings = null;
            this._getNow = null;
            this._onChange = null;
            this._notificationService = null;
        });

        this.refresh();
    }

    getState() {
        return this._state;
    }

    _loadInterfaceSettings() {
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

    _readClockFormat() {
        try {
            return normalizeClockFormat(this._interfaceSettings?.get_string(CLOCK_FORMAT_KEY));
        } catch {
            return CLOCK_FORMAT_24H;
        }
    }

    _loadConfig() {
        return {
            locationConfigured: this._settings.get_boolean('location-configured'),
            latitude: this._settings.get_double('latitude'),
            longitude: this._settings.get_double('longitude'),
            elevationMeters: this._settings.get_int('elevation-meters'),
            method: this._settings.get_string('calculation-method'),
            madhab: this._settings.get_string('madhab'),
            highLatitudeRule: this._settings.get_string('high-latitude-rule'),
            rounding: this._settings.get_string('rounding-mode'),
            hijriAdjustment: this._settings.get_int('hijri-adjustment'),
            reminderEnabled: this._settings.get_boolean('reminder-enabled'),
            reminderMinutes: this._settings.get_int('reminder-minutes'),
            notifyAtTime: this._settings.get_boolean('notify-at-time'),
            soundEnabled: this._settings.get_boolean('sound-enabled'),
            adjustments: {
                fajr: this._settings.get_int('offset-fajr'),
                sunrise: this._settings.get_int('offset-sunrise'),
                dhuhr: this._settings.get_int('offset-dhuhr'),
                asr: this._settings.get_int('offset-asr'),
                maghrib: this._settings.get_int('offset-maghrib'),
                isha: this._settings.get_int('offset-isha'),
            },
        };
    }

    _updateCachedSetting(key) {
        const cfg = this._config;
        switch (key) {
            case 'location-configured':
                cfg.locationConfigured = this._settings.get_boolean(key);
                break;
            case 'latitude':
                cfg.latitude = this._settings.get_double(key);
                this._scheduleCache = null;
                break;
            case 'longitude':
                cfg.longitude = this._settings.get_double(key);
                this._scheduleCache = null;
                break;
            case 'elevation-meters':
                cfg.elevationMeters = this._settings.get_int(key);
                this._scheduleCache = null;
                break;
            case 'calculation-method':
                cfg.method = this._settings.get_string(key);
                this._scheduleCache = null;
                break;
            case 'madhab':
                cfg.madhab = this._settings.get_string(key);
                this._scheduleCache = null;
                break;
            case 'high-latitude-rule':
                cfg.highLatitudeRule = this._settings.get_string(key);
                this._scheduleCache = null;
                break;
            case 'rounding-mode':
                cfg.rounding = this._settings.get_string(key);
                this._scheduleCache = null;
                break;
            case 'hijri-adjustment':
                cfg.hijriAdjustment = this._settings.get_int(key);
                break;
            case 'reminder-enabled':
                cfg.reminderEnabled = this._settings.get_boolean(key);
                break;
            case 'reminder-minutes':
                cfg.reminderMinutes = this._settings.get_int(key);
                break;
            case 'notify-at-time':
                cfg.notifyAtTime = this._settings.get_boolean(key);
                break;
            case 'sound-enabled':
                cfg.soundEnabled = this._settings.get_boolean(key);
                break;
            case 'offset-fajr':
                cfg.adjustments.fajr = this._settings.get_int(key);
                this._scheduleCache = null;
                break;
            case 'offset-sunrise':
                cfg.adjustments.sunrise = this._settings.get_int(key);
                this._scheduleCache = null;
                break;
            case 'offset-dhuhr':
                cfg.adjustments.dhuhr = this._settings.get_int(key);
                this._scheduleCache = null;
                break;
            case 'offset-asr':
                cfg.adjustments.asr = this._settings.get_int(key);
                this._scheduleCache = null;
                break;
            case 'offset-maghrib':
                cfg.adjustments.maghrib = this._settings.get_int(key);
                this._scheduleCache = null;
                break;
            case 'offset-isha':
                cfg.adjustments.isha = this._settings.get_int(key);
                this._scheduleCache = null;
                break;
            default:
                break;
        }
    }

    _syncPeriodicTimer(active) {
        if (active) {
            if (!this._timerId && !this._disposed) {
                this._timerId = this._tracker.timeoutSeconds(REFRESH_INTERVAL_SEC, () => {
                    if (this._disposed)
                        return false;
                    this.refresh();
                    return true;
                });
            }
            return;
        }

        if (this._timerId) {
            this._tracker.removeSource(this._timerId);
            this._timerId = 0;
        }
    }

    _getCalcConfig() {
        const cfg = this._config;
        return {
            latitude: cfg.latitude,
            longitude: cfg.longitude,
            elevationMeters: cfg.elevationMeters,
            method: cfg.method,
            madhab: cfg.madhab,
            highLatitudeRule: cfg.highLatitudeRule,
            rounding: cfg.rounding,
            adjustments: {
                fajr: cfg.adjustments.fajr,
                sunrise: cfg.adjustments.sunrise,
                dhuhr: cfg.adjustments.dhuhr,
                asr: cfg.adjustments.asr,
                maghrib: cfg.adjustments.maghrib,
                isha: cfg.adjustments.isha,
            },
        };
    }

    _getOrComputeSchedule(dateKey, year, month, day, calcConfig) {
        const cacheKey = buildScheduleCacheKey(dateKey, calcConfig);
        if (this._scheduleCache && this._scheduleCache.key === cacheKey)
            return this._scheduleCache;

        const prevDate = addCalendarDays(year, month, day, -1);
        const nextDate = addCalendarDays(year, month, day, 1);

        const yesterdayTimes = calculateSalahTimes({...calcConfig, ...prevDate});
        const todayTimes = calculateSalahTimes({...calcConfig, year, month, day});
        const tomorrowTimes = calculateSalahTimes({...calcConfig, ...nextDate});
        const candidates = buildSlidingWindowCandidates(
            yesterdayTimes,
            todayTimes,
            tomorrowTimes,
            {includeSunrise: false}
        );

        this._scheduleCache = {key: cacheKey, todayTimes, tomorrowTimes, candidates};
        return this._scheduleCache;
    }

    refresh() {
        if (this._disposed)
            return;

        const nowLocal = this._getNow();
        const year = nowLocal.get_year();
        const month = nowLocal.get_month();
        const day = nowLocal.get_day_of_month();
        const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const nowMs = Math.floor(nowLocal.to_unix() * 1000);

        const cfg = this._config;
        const active = hasConfiguredCoordinates(
            cfg.locationConfigured,
            cfg.latitude,
            cfg.longitude
        );
        this._syncPeriodicTimer(active);

        const gregorianDate = formatGregorianDate(year, month, day);
        const hijriDate = gregorianToHijri(year, month, day, cfg.hijriAdjustment).formatted;
        const methodId = cfg.method;

        if (!active) {
            this._scheduleCache = null;
            this._state = {
                available: true,
                experimental: true,
                configured: false,
                gregorianDate,
                hijriDate,
                methodId,
                nextPrayer: null,
                nextPrayerLabel: '',
                nextPrayerIn: '',
                prayers: FIVE_SALAH.map(id => ({
                    id,
                    label: SALAH_LABELS[id],
                    time: UNCONFIGURED_TIME_LABEL,
                    active: false,
                })),
            };
            this._onChange?.(this._state);
            return;
        }

        const calcConfig = this._getCalcConfig();
        let todayTimes = null;
        let tomorrowTimes = null;
        let next = null;

        try {
            const schedule = this._getOrComputeSchedule(dateKey, year, month, day, calcConfig);
            todayTimes = schedule.todayTimes;
            tomorrowTimes = schedule.tomorrowTimes;
            next = findNextPrayerFromCandidates(nowMs, schedule.candidates);
        } catch {
            todayTimes = null;
            tomorrowTimes = null;
            next = null;
        }

        const clockFormat = this._clockFormat;
        const formatTime = ms => formatLocalPrayerTime(ms, clockFormat);

        if (todayTimes) {
            const notificationPrayerTimes = (
                tomorrowTimes &&
                typeof todayTimes.fajr === 'number' &&
                Number.isFinite(todayTimes.fajr) &&
                typeof tomorrowTimes.fajr === 'number' &&
                Number.isFinite(tomorrowTimes.fajr) &&
                nowMs > todayTimes.fajr + 60_000
            )
                ? {...todayTimes, fajr: tomorrowTimes.fajr}
                : todayTimes;

            this._notificationService?.evaluateAndNotify({
                nowMs,
                dateKey,
                prayerTimes: notificationPrayerTimes,
                formatTime,
                reminderEnabled: cfg.reminderEnabled,
                reminderMinutes: cfg.reminderMinutes,
                notifyAtTime: cfg.notifyAtTime,
                soundEnabled: cfg.soundEnabled,
            });
        }

        const activeId = next?.name ?? null;
        this._state = {
            available: true,
            experimental: true,
            configured: true,
            gregorianDate,
            hijriDate,
            methodId,
            nextPrayer: activeId,
            nextPrayerLabel: activeId ? (SALAH_LABELS[activeId] ?? activeId) : '',
            nextPrayerIn: next ? formatCountdownShort(next.remainingMs) : '',
            prayers: FIVE_SALAH.map(id => ({
                id,
                label: SALAH_LABELS[id],
                time: todayTimes ? formatTime(todayTimes[id]) : UNCONFIGURED_TIME_LABEL,
                active: id === activeId,
            })),
        };

        this._onChange?.(this._state);
    }
}
