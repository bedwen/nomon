/**
 * shared/salah/hijriCalendar.js
 *
 * Pure, zero-dependency offline Gregorian <-> Hijri (tabular civil/Kuwaiti)
 * calendar conversion and date formatting helpers.
 */

import {normalizeTranslator} from './salahTranslator.js';
import {julianDay} from './solarAstronomy.js';

const N_ = s => s;
const C_ = (_context, s) => s;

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
    N_('Jan'), N_('Feb'), N_('Mar'), N_('Apr'), C_('month-short', 'May'), N_('Jun'),
    N_('Jul'), N_('Aug'), N_('Sep'), N_('Oct'), N_('Nov'), N_('Dec'),
]);

/**
 * Converts a Gregorian calendar date (year, month 1-12, day 1-31) to the
 * tabular Islamic (Hijri) calendar with an optional integer day adjustment
 * (-1..+1) for local sighting alignment.
 */
export function gregorianToHijri(year, month, day, dayAdjustment = 0, t) {
    const {t: translate} = normalizeTranslator(t);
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
    // Translators: Hijri date format. Keep {day}, {month}, {year}, and {era} placeholders.
    const formatted = translate(N_('{day} {month} {year} {era}'))
        .replace('{day}', String(hDay))
        .replace('{month}', monthName)
        .replace('{year}', String(hYear))
        .replace('{era}', era);

    return {
        year: hYear,
        month: hMonth,
        day: hDay,
        monthName,
        formatted,
    };
}

/**
 * Formats a Gregorian calendar date as a concise readable string,
 * e.g. "Sun, 20 Dec 2026".
 */
export function formatGregorianDate(year, month, day, t) {
    const {t: translate, tp} = normalizeTranslator(t);
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const rawWeekday = GREGORIAN_WEEKDAYS[weekday] ?? '';
    const rawMonth = GREGORIAN_MONTHS[month - 1] ?? '';
    const weekdayName = rawWeekday ? translate(rawWeekday) : '';
    const monthName = month === 5
        ? tp('month-short', 'May')
        : (rawMonth ? translate(rawMonth) : '');
    // Translators: Concise Gregorian date format. Keep {weekday}, {day}, {month}, and {year} placeholders.
    return translate(N_('{weekday}, {day} {month} {year}'))
        .replace('{weekday}', weekdayName)
        .replace('{day}', String(day))
        .replace('{month}', monthName)
        .replace('{year}', String(year));
}
