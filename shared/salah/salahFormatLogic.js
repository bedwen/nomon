/**
 * shared/salah/salahFormatLogic.js
 *
 * Pure prayer time formatting and calculation-config reading helpers shared
 * between the Nomon Salah extension (`extensions/salah/`) and Nomon Manager's
 * embedded Salah settings page (`tools/manager/ui/settings/salahSettingsPage.js`).
 * Zero GI, UI, or service imports.
 */

import {normalizeTranslator} from './salahTranslator.js';

export const CLOCK_FORMAT_24H = '24h';
export const CLOCK_FORMAT_12H = '12h';
export const UNCONFIGURED_TIME_LABEL = '--:--';

/**
 * Normalizes a GNOME `org.gnome.desktop.interface` `clock-format` value.
 * Falls back gracefully to '24h' for any unrecognized or missing value.
 *
 * @param {unknown} value
 * @returns {'12h' | '24h'}
 */
export function normalizeClockFormat(value) {
    return value === CLOCK_FORMAT_12H ? CLOCK_FORMAT_12H : CLOCK_FORMAT_24H;
}

const N_ = s => s;

/**
 * Formats an hour (0-23) and minute (0-59) pair according to the clock format.
 *
 * @param {number} hours24
 * @param {number} minutes
 * @param {string} [clockFormat='24h']
 * @param {((text: string) => string) | {t?: Function, tn?: Function, tp?: Function}} [t]
 * @returns {string}
 */
export function formatPrayerTimeParts(hours24, minutes, clockFormat = CLOCK_FORMAT_24H, t) {
    if (
        typeof hours24 !== 'number' || !Number.isFinite(hours24) ||
        typeof minutes !== 'number' || !Number.isFinite(minutes)
    )
        return UNCONFIGURED_TIME_LABEL;

    const {t: translate} = normalizeTranslator(t);
    const h = ((Math.trunc(hours24) % 24) + 24) % 24;
    const m = ((Math.trunc(minutes) % 60) + 60) % 60;
    const mm = String(m).padStart(2, '0');

    if (normalizeClockFormat(clockFormat) === CLOCK_FORMAT_12H) {
        const period = h >= 12 ? translate(N_('PM')) : translate(N_('AM'));
        const h12 = h % 12 || 12;
        // Translators: 12-hour clock time format. Keep {time} and {period} placeholders.
        return translate(N_('{time} {period}'))
            .replace('{time}', `${h12}:${mm}`)
            .replace('{period}', period);
    }

    return `${String(h).padStart(2, '0')}:${mm}`;
}

/**
 * Formats a UTC epoch millisecond timestamp into a 12h or 24h prayer time string.
 * When `utcOffsetMinutes` is provided, formats using that fixed UTC offset;
 * otherwise uses the host's local timezone via `Date`.
 *
 * @param {number} epochMs
 * @param {{clockFormat?: string, utcOffsetMinutes?: number | null, t?: ((text: string) => string) | {t?: Function, tn?: Function, tp?: Function}}} [options]
 * @returns {string}
 */
export function formatPrayerTime(
    epochMs,
    {clockFormat = CLOCK_FORMAT_24H, utcOffsetMinutes = null, t} = {}
) {
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs))
        return UNCONFIGURED_TIME_LABEL;

    const roundedMs = Math.round(epochMs / 1000) * 1000;

    if (typeof utcOffsetMinutes === 'number' && Number.isFinite(utcOffsetMinutes)) {
        const shifted = new Date(roundedMs + utcOffsetMinutes * 60_000);
        return formatPrayerTimeParts(shifted.getUTCHours(), shifted.getUTCMinutes(), clockFormat, t);
    }

    const localDate = new Date(roundedMs);
    return formatPrayerTimeParts(localDate.getHours(), localDate.getMinutes(), clockFormat, t);
}

/**
 * Formats a UTC epoch millisecond timestamp into local prayer time using the
 * specified GNOME clock format ('12h' or '24h').
 * When `utcOffsetMinutes` is a finite number, formats using that explicit UTC
 * offset instead of JS `Date`'s cached process timezone.
 *
 * @param {number} epochMs
 * @param {string} [clockFormat='24h']
 * @param {number | null | ((text: string) => string) | {t?: Function, tn?: Function, tp?: Function}} [utcOffsetMinutes=null]
 * @param {((text: string) => string) | {t?: Function, tn?: Function, tp?: Function}} [t]
 * @returns {string}
 */
export function formatLocalPrayerTime(
    epochMs,
    clockFormat = CLOCK_FORMAT_24H,
    utcOffsetMinutes = null,
    t
) {
    if (typeof utcOffsetMinutes === 'function' || (utcOffsetMinutes && typeof utcOffsetMinutes === 'object'))
        return formatPrayerTime(epochMs, {clockFormat, utcOffsetMinutes: null, t: utcOffsetMinutes});
    return formatPrayerTime(epochMs, {clockFormat, utcOffsetMinutes, t});
}

function hasSchemaKey(settings, key) {
    if (!settings)
        return false;
    try {
        if (settings.settings_schema && typeof settings.settings_schema.has_key === 'function')
            return Boolean(settings.settings_schema.has_key(key));
    } catch {
        // Ignore schema inspection errors on minimal mocks
    }
    return true;
}

function readDouble(settings, key, fallback = 0) {
    if (!hasSchemaKey(settings, key) || typeof settings.get_double !== 'function')
        return fallback;
    try {
        return Number(settings.get_double(key));
    } catch {
        return fallback;
    }
}

function readInt(settings, key, fallback = 0) {
    if (!hasSchemaKey(settings, key) || typeof settings.get_int !== 'function')
        return fallback;
    try {
        return Number(settings.get_int(key));
    } catch {
        return fallback;
    }
}

function readString(settings, key, fallback = '') {
    if (!hasSchemaKey(settings, key) || typeof settings.get_string !== 'function')
        return fallback;
    try {
        const value = settings.get_string(key);
        return typeof value === 'string' && value.length > 0 ? value : fallback;
    } catch {
        return fallback;
    }
}

/**
 * Reads the complete prayer calculation configuration and per-prayer minute
 * adjustments from a GSettings-compatible object.
 *
 * @param {object} settings
 * @returns {{
 *   latitude: number,
 *   longitude: number,
 *   elevationMeters: number,
 *   method: string,
 *   madhab: string,
 *   highLatitudeRule: string,
 *   rounding: string,
 *   adjustments: {
 *     fajr: number,
 *     sunrise: number,
 *     dhuhr: number,
 *     asr: number,
 *     maghrib: number,
 *     isha: number,
 *   }
 * }}
 */
export function readSalahCalcConfig(settings) {
    return {
        latitude: readDouble(settings, 'latitude', 0),
        longitude: readDouble(settings, 'longitude', 0),
        elevationMeters: readInt(settings, 'elevation-meters', 0),
        method: readString(settings, 'calculation-method', 'MWL'),
        madhab: readString(settings, 'madhab', 'STANDARD'),
        highLatitudeRule: readString(settings, 'high-latitude-rule', 'AUTO'),
        rounding: readString(settings, 'rounding-mode', 'NEAREST'),
        adjustments: {
            fajr: readInt(settings, 'offset-fajr', 0),
            sunrise: readInt(settings, 'offset-sunrise', 0),
            dhuhr: readInt(settings, 'offset-dhuhr', 0),
            asr: readInt(settings, 'offset-asr', 0),
            maghrib: readInt(settings, 'offset-maghrib', 0),
            isha: readInt(settings, 'offset-isha', 0),
        },
    };
}
