/**
 * extensions/salah/logic/salahFormatLogic.js
 *
 * Shared pure prayer time local-formatting and calculation-config reading
 * helpers reused by both SalahStateService and Salah preferences.
 * Zero GI, UI, or service imports.
 */

import {formatPrayerTime} from './prayerFormatter.js';

/**
 * Formats a UTC epoch millisecond timestamp into the host's local timezone
 * using the specified GNOME clock format ('12h' or '24h').
 *
 * @param {number} epochMs
 * @param {string} clockFormat
 * @returns {string}
 */
export function formatLocalPrayerTime(epochMs, clockFormat) {
    return formatPrayerTime(epochMs, {clockFormat});
}

/**
 * Reads the complete prayer calculation configuration and per-prayer minute
 * adjustments from a GSettings-compatible object.
 *
 * @param {import('gi://Gio').Settings} settings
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
        latitude: settings.get_double('latitude'),
        longitude: settings.get_double('longitude'),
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
    };
}
