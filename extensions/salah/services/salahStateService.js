/**
 * extensions/salah/services/salahStateService.js
 *
 * Single responsibility: compute DST-safe daily prayer times, Hijri date,
 * next-prayer countdown, and reminder evaluations on a periodic tick and
 * whenever GSettings change.
 */

import GLib from 'gi://GLib';

import {watchSettings} from '../lib/shared/settings.js';
import {calculateSalahTimes} from '../lib/shared/salah/salahCalculator.js';
import {formatGregorianDate, gregorianToHijri} from '../lib/shared/salah/hijriCalendar.js';
import {FIVE_SALAH, SALAH_LABELS} from '../lib/shared/salah/salahReminderLogic.js';
import {getNextSalah} from '../lib/shared/salah/salahSchedule.js';

const REFRESH_INTERVAL_SEC = 30;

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
    'offset-fajr',
    'offset-sunrise',
    'offset-dhuhr',
    'offset-asr',
    'offset-maghrib',
    'offset-isha',
];

function formatLocalHHMM(epochMs) {
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs))
        return '--:--';
    const dt = GLib.DateTime.new_from_unix_utc(Math.round(epochMs / 1000)).to_local();
    return dt.format('%H:%M');
}

function formatCountdownShort(remainingMs) {
    const totalMinutes = Math.max(0, Math.ceil(remainingMs / 60_000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export class SalahStateService {
    constructor(tracker, settings, notificationService, onChange) {
        this._tracker = tracker;
        this._settings = settings;
        this._notificationService = notificationService;
        this._onChange = onChange;
        this._state = null;
        this._disposed = false;

        watchSettings(this._tracker, this._settings, WATCHED_KEYS, key => {
            if (key === 'reminder-minutes' || key === 'reminder-enabled' || key === 'notify-at-time')
                this._notificationService?.resetDeduplication();
            this.refresh();
        });

        this._tracker.timeoutSeconds(REFRESH_INTERVAL_SEC, () => {
            if (this._disposed)
                return false;
            this.refresh();
            return true;
        });

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onChange = null;
            this._notificationService = null;
        });

        this.refresh();
    }

    getState() {
        return this._state;
    }

    _readCalcConfig() {
        return {
            latitude: this._settings.get_double('latitude'),
            longitude: this._settings.get_double('longitude'),
            elevationMeters: this._settings.get_int('elevation-meters'),
            method: this._settings.get_string('calculation-method'),
            madhab: this._settings.get_string('madhab'),
            highLatitudeRule: this._settings.get_string('high-latitude-rule'),
            rounding: this._settings.get_string('rounding-mode'),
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

    refresh() {
        if (this._disposed)
            return;

        const nowLocal = GLib.DateTime.new_now_local();
        const year = nowLocal.get_year();
        const month = nowLocal.get_month();
        const day = nowLocal.get_day_of_month();
        const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const nowMs = Math.floor(nowLocal.to_unix() * 1000);
        const utcOffsetMinutes = Math.round(nowLocal.get_utc_offset() / 60_000_000);
        const hijriAdjustment = this._settings.get_int('hijri-adjustment');
        const configured = this._settings.get_boolean('location-configured');

        const gregorianDate = formatGregorianDate(year, month, day);
        const hijriDate = gregorianToHijri(year, month, day, hijriAdjustment).formatted;
        const methodId = this._settings.get_string('calculation-method');

        if (!configured) {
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
                    time: '--:--',
                    active: false,
                })),
            };
            this._onChange?.(this._state);
            return;
        }

        const calcConfig = this._readCalcConfig();
        let todayTimes = null;
        let next = null;

        try {
            todayTimes = calculateSalahTimes({...calcConfig, year, month, day});
            next = getNextSalah(nowMs, {
                ...calcConfig,
                year,
                month,
                day,
                utcOffsetMinutes,
                includeSunrise: false,
            });
        } catch {
            todayTimes = null;
            next = null;
        }

        if (todayTimes) {
            this._notificationService?.evaluateAndNotify({
                nowMs,
                dateKey,
                prayerTimes: todayTimes,
                formatTime: formatLocalHHMM,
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
                time: todayTimes ? formatLocalHHMM(todayTimes[id]) : '--:--',
                active: id === activeId,
            })),
        };

        this._onChange?.(this._state);
    }
}
