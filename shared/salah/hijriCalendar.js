/**
 * shared/salah/hijriCalendar.js
 *
 * Pure, zero-dependency offline Gregorian <-> Hijri (tabular civil/Kuwaiti)
 * calendar conversion and date formatting helpers.
 */

import {julianDay} from './solarAstronomy.js';

const N_ = s => s;
const identity = s => s;

export const HIJRI_MONTH_NAMES = Object.freeze([
    N_('Muharram'),
    N_('Safar'),
    N_('Rabi al-Awwal'),
    N_('Rabi al-Thani'),
    N_('Jumada al-Ula'),
    N_('Jumada al-Thani'),
    N_('Rajab'),
    N_('Shaban'),
    N_('Ramadan'),
    N_('Shawwal'),
    N_('Dhu al-Qadah'),
    N_('Dhu al-Hijjah'),
]);

export const GREGORIAN_WEEKDAYS = Object.freeze([
    N_('Sun'), N_('Mon'), N_('Tue'), N_('Wed'), N_('Thu'), N_('Fri'), N_('Sat'),
]);

export const GREGORIAN_MONTHS = Object.freeze([
    N_('Jan'), N_('Feb'), N_('Mar'), N_('Apr'), N_('May'), N_('Jun'),
    N_('Jul'), N_('Aug'), N_('Sep'), N_('Oct'), N_('Nov'), N_('Dec'),
]);

/**
 * Converts a Gregorian calendar date (year, month 1-12, day 1-31) to the
 * tabular Islamic (Hijri) calendar with an optional integer day adjustment
 * (-1..+1) for local sighting alignment.
 */
export function gregorianToHijri(year, month, day, dayAdjustment = 0, t = identity) {
    const translate = typeof t === 'function' ? t : identity;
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
    const rawMonthName = HIJRI_MONTH_NAMES[hMonth - 1] ?? '';
    const monthName = rawMonthName ? translate(rawMonthName) : '';
    const era = translate(N_('AH'));

    return {
        year: hYear,
        month: hMonth,
        day: hDay,
        monthName,
        formatted: `${hDay} ${monthName} ${hYear} ${era}`,
    };
}

/**
 * Formats a Gregorian calendar date as a concise readable string,
 * e.g. "Sun, 20 Dec 2026".
 */
export function formatGregorianDate(year, month, day, t = identity) {
    const translate = typeof t === 'function' ? t : identity;
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const rawWeekday = GREGORIAN_WEEKDAYS[weekday] ?? '';
    const rawMonth = GREGORIAN_MONTHS[month - 1] ?? '';
    const weekdayName = rawWeekday ? translate(rawWeekday) : '';
    const monthName = rawMonth ? translate(rawMonth) : '';
    return `${weekdayName}, ${day} ${monthName} ${year}`;
}
