/**
 * shared/salah/hijriCalendar.js
 *
 * Pure, zero-dependency offline Gregorian <-> Hijri (tabular civil/Kuwaiti)
 * calendar conversion and date formatting helpers.
 */

import {julianDay} from './solarAstronomy.js';

export const HIJRI_MONTH_NAMES = Object.freeze([
    'Muharram',
    'Safar',
    'Rabi al-Awwal',
    'Rabi al-Thani',
    'Jumada al-Ula',
    'Jumada al-Thani',
    'Rajab',
    'Shaban',
    'Ramadan',
    'Shawwal',
    'Dhu al-Qadah',
    'Dhu al-Hijjah',
]);

export const GREGORIAN_WEEKDAYS = Object.freeze([
    'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat',
]);

export const GREGORIAN_MONTHS = Object.freeze([
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]);

/**
 * Converts a Gregorian calendar date (year, month 1-12, day 1-31) to the
 * tabular Islamic (Hijri) calendar with an optional integer day adjustment
 * (-2..+2) for local sighting alignment.
 */
export function gregorianToHijri(year, month, day, dayAdjustment = 0) {
    const jdn = Math.floor(julianDay(year, month, day, 12)) + Math.trunc(dayAdjustment);
    const l = jdn - 1948440 + 10632;
    const n = Math.floor((l - 1) / 10631);
    const l2 = l - 10631 * n + 354;
    const j = Math.floor((10985 - l2) / 5316) * Math.floor((50 * l2) / 17719)
        + Math.floor(l2 / 5670) * Math.floor((43 * l2) / 15238);
    const l3 = l2 - Math.floor((30 - j) / 15) * Math.floor((17719 * j) / 50)
        - Math.floor(j / 16) * Math.floor((15238 * j) / 43) + 29;
    const hMonth = Math.floor((24 * l3) / 709);
    const hDay = l3 - Math.floor((709 * hMonth) / 24);
    const hYear = 30 * n + j - 30;
    const monthName = HIJRI_MONTH_NAMES[hMonth - 1] ?? '';

    return {
        year: hYear,
        month: hMonth,
        day: hDay,
        monthName,
        formatted: `${hDay} ${monthName} ${hYear} AH`,
    };
}

/**
 * Formats a Gregorian calendar date as a concise readable string,
 * e.g. "Sun, 20 Dec 2026".
 */
export function formatGregorianDate(year, month, day) {
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const weekdayName = GREGORIAN_WEEKDAYS[weekday] ?? '';
    const monthName = GREGORIAN_MONTHS[month - 1] ?? '';
    return `${weekdayName}, ${day} ${monthName} ${year}`;
}
