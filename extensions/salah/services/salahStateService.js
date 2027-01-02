/**
 * extensions/salah/services/salahStateService.js
 *
 * Single responsibility: compute DST-safe daily prayer times, Hijri date,
 * next-prayer countdown, and reminder evaluations on a periodic tick and
 * whenever GSettings change.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const {watchSettings} = await import('../lib/shared/settings.js')
    .catch(() => import('../../../shared/settings.js'));
const {calculateSalahTimes} = await import('../lib/shared/salah/salahCalculator.js')
    .catch(() => import('../../../shared/salah/salahCalculator.js'));
const {formatGregorianDate, gregorianToHijri} = await import('../lib/shared/salah/hijriCalendar.js')
    .catch(() => import('../../../shared/salah/hijriCalendar.js'));
const {FIVE_SALAH, getSalahLabel} = await import('../lib/shared/salah/salahReminderLogic.js')
    .catch(() => import('../../../shared/salah/salahReminderLogic.js'));
const {normalizeTranslator} = await import('../lib/shared/salah/salahTranslator.js')
    .catch(() => import('../../../shared/salah/salahTranslator.js'));
// Loaded from '../lib/shared/salah/salahSchedule.js' at runtime (with ../../../shared/ fallback for standalone GJS tests).
const {
    addUtcDays,
    buildSlidingWindowCandidates,
    findNextPrayerFromCandidates,
} = await import('../lib/shared/salah/salahSchedule.js')
    .catch(() => import('../../../shared/salah/salahSchedule.js'));
import {
    CLOCK_FORMAT_24H,
    UNCONFIGURED_TIME_LABEL,
    normalizeClockFormat,
} from '../logic/prayerFormatter.js';
import {
    formatLocalPrayerTime,
    readSalahCalcConfig,
} from '../logic/salahFormatLogic.js';
import {
    buildScheduleCacheKey,
    hasConfiguredCoordinates,
    serializeIfChanged,
} from '../logic/salahStateLogic.js';

export const MIN_REFRESH_DELAY_SEC = 1;
export const MAX_REFRESH_DELAY_SEC = 3600;
const N_ = s => s;
export const DEFAULT_SETUP_LABEL = N_('Configure location in Nomon Salah');
const MS_PER_MINUTE = 60_000;
const US_PER_MINUTE = 60_000_000;
const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const CLOCK_FORMAT_KEY = 'clock-format';
const LOGIN1_BUS_NAME = 'org.freedesktop.login1';
const LOGIN1_IFACE = 'org.freedesktop.login1.Manager';
const LOGIN1_PATH = '/org/freedesktop/login1';
const LOGIN1_PREPARE_FOR_SLEEP_SIGNAL = 'PrepareForSleep';
const TIMEDATE1_BUS_NAME = 'org.freedesktop.timedate1';
const TIMEDATE1_IFACE = 'org.freedesktop.timedate1';
const TIMEDATE1_PATH = '/org/freedesktop/timedate1';
const DBUS_PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';
const PROPERTIES_CHANGED_SIGNAL = 'PropertiesChanged';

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

function formatCountdownShort(remainingMs) {
    const totalMinutes = Math.max(0, Math.ceil(remainingMs / MS_PER_MINUTE));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * Computes milliseconds until the next local midnight DST-safely using GLib.DateTime.
 *
 * @param {GLib.DateTime} nowLocal
 * @param {number} nowMs
 * @returns {number}
 */
function computeMsUntilLocalMidnight(nowLocal, nowMs) {
    try {
        const nextDay = nowLocal.add_days(1);
        const nextMidnight = GLib.DateTime.new_local(
            nextDay.get_year(),
            nextDay.get_month(),
            nextDay.get_day_of_month(),
            0,
            0,
            0
        );
        if (nextMidnight) {
            const deltaMs = Math.floor(nextMidnight.to_unix() * 1000) - nowMs;
            if (Number.isFinite(deltaMs) && deltaMs > 0)
                return deltaMs;
        }
    } catch {
        // Fallback below
    }

    const hour = nowLocal.get_hour?.() ?? 0;
    const minute = nowLocal.get_minute?.() ?? 0;
    const second = nowLocal.get_second?.() ?? 0;
    const secondsIntoDay = hour * 3600 + minute * 60 + second;
    return Math.max(1000, (86_400 - secondsIntoDay) * 1000);
}

/**
 * Computes the adaptive one-shot timer delay (in whole seconds) until the next
 * meaningful Salah boundary:
 * - next countdown minute decrement (`Math.ceil(remainingMs / 60_000)` boundary)
 * - next prayer transition
 * - pre-prayer reminder lead threshold (when reminders are enabled)
 * - at-time notification threshold (when enabled)
 * - local midnight rollover (Gregorian/Hijri date and schedule change)
 *
 * @param {object} params
 * @param {number} params.nowMs
 * @param {{remainingMs?: number, timeMs?: number}|null} [params.nextPrayer=null]
 * @param {Record<string, number>|null} [params.prayerTimes=null]
 * @param {boolean} [params.reminderEnabled=false]
 * @param {number} [params.reminderMinutes=15]
 * @param {boolean} [params.notifyAtTime=false]
 * @param {number|null} [params.msUntilMidnight=null]
 * @returns {number} Delay in seconds clamped to [MIN_REFRESH_DELAY_SEC, MAX_REFRESH_DELAY_SEC]
 */
export function computeNextSalahRefreshSec({
    nowMs,
    nextPrayer = null,
    prayerTimes = null,
    reminderEnabled = false,
    reminderMinutes = 15,
    notifyAtTime = false,
    msUntilMidnight = null,
} = {}) {
    let minDelayMs = MAX_REFRESH_DELAY_SEC * 1000;
    const consider = deltaMs => {
        if (typeof deltaMs === 'number' && Number.isFinite(deltaMs) && deltaMs > 0 && deltaMs < minDelayMs)
            minDelayMs = deltaMs;
    };

    if (typeof msUntilMidnight === 'number' && Number.isFinite(msUntilMidnight) && msUntilMidnight > 0)
        consider(msUntilMidnight);

    if (nextPrayer && typeof nextPrayer.remainingMs === 'number' && Number.isFinite(nextPrayer.remainingMs) && nextPrayer.remainingMs > 0) {
        // Countdown is displayed in rounded-up whole minutes (`ceil(remainingMs / 60_000)`).
        // It changes when `remainingMs` crosses down to the next 60s multiple (or 0 at prayer time).
        const modMs = nextPrayer.remainingMs % MS_PER_MINUTE;
        const msToCountdownBoundary = modMs === 0 ? MS_PER_MINUTE : modMs;
        consider(msToCountdownBoundary);
        consider(nextPrayer.remainingMs);
    }

    if (prayerTimes && typeof nowMs === 'number' && Number.isFinite(nowMs)) {
        const safeLeadMs = reminderEnabled && Number.isFinite(reminderMinutes) && reminderMinutes > 0
            ? Math.trunc(reminderMinutes) * MS_PER_MINUTE
            : 0;

        for (const prayer of FIVE_SALAH) {
            const targetMs = prayerTimes[prayer];
            if (typeof targetMs !== 'number' || !Number.isFinite(targetMs))
                continue;

            const deltaToPrayer = targetMs - nowMs;
            if (notifyAtTime && deltaToPrayer > 0)
                consider(deltaToPrayer);

            if (safeLeadMs > 0) {
                const deltaToReminder = deltaToPrayer - safeLeadMs;
                if (deltaToReminder > 0)
                    consider(deltaToReminder);
            }
        }
    }

    const delaySec = Math.ceil(minDelayMs / 1000);
    return Math.min(MAX_REFRESH_DELAY_SEC, Math.max(MIN_REFRESH_DELAY_SEC, delaySec));
}

/**
 * Computes the local UTC offset in minutes for a specific UTC epoch millisecond
 * timestamp via `GLib.DateTime`, reflecting runtime system timezone changes and
 * DST transition days without relying on JS `Date`'s cached process timezone.
 *
 * @param {number} epochMs
 * @returns {number | null}
 */
export function getLocalUtcOffsetMinutes(epochMs) {
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs))
        return null;
    try {
        const dt = GLib.DateTime.new_from_unix_local(Math.round(epochMs / 1000));
        if (!dt)
            return null;
        const offsetMinutes = dt.get_utc_offset() / US_PER_MINUTE;
        return Number.isFinite(offsetMinutes) ? Math.round(offsetMinutes) : null;
    } catch {
        return null;
    }
}

export class SalahStateService {
    constructor(
        tracker,
        settings,
        notificationService,
        onChange,
        {
            interfaceSettings = undefined,
            getNow = null,
            getUtcOffsetMinutes = null,
            systemBus = undefined,
            t,
            tn,
            tp,
        } = {}
    ) {
        this._tracker = tracker;
        this._settings = settings;
        this._notificationService = notificationService;
        this._onChange = onChange;
        this._translator = (t && typeof t === 'object')
            ? normalizeTranslator(t)
            : normalizeTranslator({t, tn, tp});
        this._t = this._translator.t;
        this._getNow = typeof getNow === 'function'
            ? getNow
            : () => GLib.DateTime.new_now_local();
        this._getUtcOffsetMinutes = typeof getUtcOffsetMinutes === 'function'
            ? getUtcOffsetMinutes
            : getLocalUtcOffsetMinutes;
        this._interfaceSettings = interfaceSettings !== undefined
            ? interfaceSettings
            : this._loadInterfaceSettings();
        this._clockFormat = this._readClockFormat();
        this._config = this._loadConfig();
        this._scheduleCache = null;
        this._timerId = 0;
        this._state = null;
        this._lastSerializedState = null;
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

        this._subscribeSystemSignals(systemBus);

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._timerId = 0;
            this._scheduleCache = null;
            this._lastSerializedState = null;
            this._interfaceSettings = null;
            this._getNow = null;
            this._getUtcOffsetMinutes = null;
            this._onChange = null;
            this._notificationService = null;
        });

        this.refresh();
    }

    _subscribeSystemSignals(systemBus) {
        let bus = systemBus;
        if (bus === undefined) {
            try {
                bus = Gio.DBus.system;
            } catch {
                return;
            }
        }
        if (!bus || typeof bus.signal_subscribe !== 'function')
            return;

        const subIds = [];
        const addSub = id => {
            if (id)
                subIds.push(id);
        };

        try {
            addSub(bus.signal_subscribe(
                LOGIN1_BUS_NAME,
                LOGIN1_IFACE,
                LOGIN1_PREPARE_FOR_SLEEP_SIGNAL,
                LOGIN1_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._disposed)
                        return;
                    let goingToSleep = true;
                    try {
                        const unpacked = params?.deepUnpack?.();
                        if (Array.isArray(unpacked) && unpacked.length > 0)
                            goingToSleep = Boolean(unpacked[0]);
                    } catch {
                        return;
                    }
                    if (!goingToSleep)
                        this.refresh();
                }
            ));
        } catch {
            // systemd-logind or system D-Bus unavailable; fall back to adaptive timer
        }

        try {
            addSub(bus.signal_subscribe(
                TIMEDATE1_BUS_NAME,
                DBUS_PROPERTIES_IFACE,
                PROPERTIES_CHANGED_SIGNAL,
                TIMEDATE1_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._disposed)
                        return;
                    let ifaceName = '';
                    let changedProps = null;
                    let invalidatedProps = null;
                    try {
                        const unpacked = params?.deepUnpack?.();
                        if (!Array.isArray(unpacked) || unpacked.length < 2)
                            return;
                        [ifaceName, changedProps, invalidatedProps] = unpacked;
                    } catch {
                        return;
                    }
                    if (ifaceName !== TIMEDATE1_IFACE)
                        return;
                    const timezoneChanged =
                        (changedProps && typeof changedProps === 'object' &&
                            Object.prototype.hasOwnProperty.call(changedProps, 'Timezone')) ||
                        (Array.isArray(invalidatedProps) && invalidatedProps.includes('Timezone'));
                    if (timezoneChanged) {
                        this._scheduleCache = null;
                        this.refresh();
                    }
                }
            ));
        } catch {
            // systemd-timedated or system D-Bus unavailable; fall back to adaptive timer
        }

        if (subIds.length > 0) {
            this._tracker.addCleanup(() => {
                for (const id of subIds) {
                    try {
                        bus.signal_unsubscribe?.(id);
                    } catch {
                        // Already unsubscribed or bus closed
                    }
                }
                subIds.length = 0;
            });
        }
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
            ...readSalahCalcConfig(this._settings),
            hijriAdjustment: this._settings.get_int('hijri-adjustment'),
            reminderEnabled: this._settings.get_boolean('reminder-enabled'),
            reminderMinutes: this._settings.get_int('reminder-minutes'),
            notifyAtTime: this._settings.get_boolean('notify-at-time'),
            soundEnabled: this._settings.get_boolean('sound-enabled'),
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

    _syncPeriodicTimer(active, delaySec = MAX_REFRESH_DELAY_SEC) {
        if (this._timerId) {
            this._tracker.removeSource(this._timerId);
            this._timerId = 0;
        }

        if (!active || this._disposed)
            return;

        const safeDelaySec = Number.isFinite(delaySec)
            ? Math.min(MAX_REFRESH_DELAY_SEC, Math.max(MIN_REFRESH_DELAY_SEC, Math.ceil(delaySec)))
            : MAX_REFRESH_DELAY_SEC;

        this._timerId = this._tracker.timeoutSeconds(safeDelaySec, () => {
            this._timerId = 0;
            if (this._disposed)
                return false;
            this.refresh();
            return false;
        });
    }

    _emitStateIfChanged(state) {
        const {changed, json} = serializeIfChanged(this._lastSerializedState, state);
        if (!changed)
            return false;
        this._lastSerializedState = json;
        this._onChange?.(state);
        return true;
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

        const prevDate = addUtcDays(year, month, day, -1);
        const nextDate = addUtcDays(year, month, day, 1);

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

        const gregorianDate = formatGregorianDate(year, month, day, this._translator);
        const hijriDate = gregorianToHijri(year, month, day, cfg.hijriAdjustment, this._translator).formatted;
        const setupLabel = this._t(DEFAULT_SETUP_LABEL);
        const methodId = cfg.method;

        if (!active) {
            this._syncPeriodicTimer(false);
            this._scheduleCache = null;
            this._state = {
                available: true,
                experimental: true,
                configured: false,
                gregorianDate,
                hijriDate,
                setupLabel,
                methodId,
                nextPrayer: null,
                nextPrayerLabel: '',
                nextPrayerIn: '',
                nextPrayerRemainingMinutes: 0,
                prayers: FIVE_SALAH.map(id => ({
                    id,
                    label: getSalahLabel(id, this._translator),
                    time: UNCONFIGURED_TIME_LABEL,
                    active: false,
                })),
            };
            this._emitStateIfChanged(this._state);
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
        const formatTime = ms => {
            if (typeof ms !== 'number' || !Number.isFinite(ms))
                return UNCONFIGURED_TIME_LABEL;
            let offsetMinutes = null;
            try {
                offsetMinutes = this._getUtcOffsetMinutes?.(ms) ?? null;
            } catch {
                offsetMinutes = null;
            }
            return formatLocalPrayerTime(ms, clockFormat, offsetMinutes, this._translator);
        };
        let notificationPrayerTimes = null;

        if (todayTimes) {
            notificationPrayerTimes = (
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

        const delaySec = computeNextSalahRefreshSec({
            nowMs,
            nextPrayer: next,
            prayerTimes: notificationPrayerTimes,
            reminderEnabled: cfg.reminderEnabled,
            reminderMinutes: cfg.reminderMinutes,
            notifyAtTime: cfg.notifyAtTime,
            msUntilMidnight: computeMsUntilLocalMidnight(nowLocal, nowMs),
        });
        this._syncPeriodicTimer(true, delaySec);

        const activeId = next?.name ?? null;
        this._state = {
            available: true,
            experimental: true,
            configured: true,
            gregorianDate,
            hijriDate,
            setupLabel,
            methodId,
            nextPrayer: activeId,
            nextPrayerLabel: activeId ? getSalahLabel(activeId, this._translator) : '',
            nextPrayerIn: next ? formatCountdownShort(next.remainingMs) : '',
            nextPrayerRemainingMinutes: next && Number.isFinite(next.remainingMs) && next.remainingMs > 0
                ? Math.max(0, Math.ceil(next.remainingMs / MS_PER_MINUTE))
                : 0,
            prayers: FIVE_SALAH.map(id => ({
                id,
                label: getSalahLabel(id, this._translator),
                time: todayTimes ? formatTime(todayTimes[id]) : UNCONFIGURED_TIME_LABEL,
                active: id === activeId,
            })),
        };

        this._emitStateIfChanged(this._state);
    }
}
