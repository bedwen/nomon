/**
 * extensions/salah/logic/prayerFormatter.js
 *
 * Pure prayer time formatting helpers supporting GNOME's 12-hour and 24-hour
 * clock-format preference. Zero GI, UI, or service imports.
 */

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

/**
 * Formats an hour (0-23) and minute (0-59) pair according to the clock format.
 *
 * @param {number} hours24
 * @param {number} minutes
 * @param {string} [clockFormat='24h']
 * @returns {string}
 */
export function formatPrayerTimeParts(hours24, minutes, clockFormat = CLOCK_FORMAT_24H) {
    if (
        typeof hours24 !== 'number' || !Number.isFinite(hours24) ||
        typeof minutes !== 'number' || !Number.isFinite(minutes)
    )
        return UNCONFIGURED_TIME_LABEL;

    const h = ((Math.trunc(hours24) % 24) + 24) % 24;
    const m = ((Math.trunc(minutes) % 60) + 60) % 60;
    const mm = String(m).padStart(2, '0');

    if (normalizeClockFormat(clockFormat) === CLOCK_FORMAT_12H) {
        const period = h >= 12 ? 'PM' : 'AM';
        const h12 = h % 12 || 12;
        return `${h12}:${mm} ${period}`;
    }

    return `${String(h).padStart(2, '0')}:${mm}`;
}

/**
 * Formats a UTC epoch millisecond timestamp into a 12h or 24h prayer time string.
 * When `utcOffsetMinutes` is provided, formats using that fixed UTC offset;
 * otherwise uses the host's local timezone via `Date`.
 *
 * @param {number} epochMs
 * @param {{clockFormat?: string, utcOffsetMinutes?: number | null}} [options]
 * @returns {string}
 */
export function formatPrayerTime(epochMs, {clockFormat = CLOCK_FORMAT_24H, utcOffsetMinutes = null} = {}) {
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs))
        return UNCONFIGURED_TIME_LABEL;

    const roundedMs = Math.round(epochMs / 1000) * 1000;

    if (typeof utcOffsetMinutes === 'number' && Number.isFinite(utcOffsetMinutes)) {
        const shifted = new Date(roundedMs + utcOffsetMinutes * 60_000);
        return formatPrayerTimeParts(shifted.getUTCHours(), shifted.getUTCMinutes(), clockFormat);
    }

    const localDate = new Date(roundedMs);
    return formatPrayerTimeParts(localDate.getHours(), localDate.getMinutes(), clockFormat);
}
