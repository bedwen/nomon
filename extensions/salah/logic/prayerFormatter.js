/**
 * extensions/salah/logic/prayerFormatter.js
 *
 * Re-exports pure prayer time formatting helpers from
 * `shared/salah/salahFormatLogic.js` supporting GNOME's 12-hour and 24-hour
 * clock-format preference. Zero GI, UI, or service imports.
 */

export {
    CLOCK_FORMAT_24H,
    CLOCK_FORMAT_12H,
    UNCONFIGURED_TIME_LABEL,
    normalizeClockFormat,
    formatPrayerTimeParts,
    formatPrayerTime,
} from '../../../shared/salah/salahFormatLogic.js';
