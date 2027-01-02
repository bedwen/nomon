/**
 * shared/salah/timetableExportLogic.js
 *
 * Pure offline monthly prayer timetable builder and RFC 4180 CSV / RFC 5545 ICS
 * serializers for Nomon Salah. Zero GI, resource:///, UI, or network imports.
 */

import {formatGregorianDate, gregorianToHijri} from './hijriCalendar.js';
import {SALAH_NAMES, calculateSalahTimes} from './salahCalculator.js';
import {
    CLOCK_FORMAT_24H,
    UNCONFIGURED_TIME_LABEL,
    formatPrayerTime,
    normalizeClockFormat,
} from './salahFormatLogic.js';
import {getSalahLabel} from './salahReminderLogic.js';
import {normalizeTranslator} from './salahTranslator.js';

const N_ = s => s;
const C_ = (_context, s) => s;

export const TIMETABLE_COLUMNS = Object.freeze([
    N_('Date'),
    N_('Hijri'),
    N_('Fajr'),
    N_('Sunrise'),
    N_('Dhuhr'),
    N_('Asr'),
    N_('Maghrib'),
    N_('Isha'),
]);

export const DEFAULT_ICS_PROD_ID = '-//Nomon//Nomon Salah//EN';
export const DEFAULT_ICS_EVENT_DURATION_MINUTES = 15;

export const FULL_GREGORIAN_MONTHS = Object.freeze([
    N_('January'),
    N_('February'),
    N_('March'),
    N_('April'),
    C_('month-long', 'May'),
    N_('June'),
    N_('July'),
    N_('August'),
    N_('September'),
    N_('October'),
    N_('November'),
    N_('December'),
]);

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const ICS_UTC_TIMESTAMP_RE = /^\d{8}T\d{6}Z$/;
const ICS_MAX_LINE_OCTETS = 75;
const MS_PER_MINUTE = 60_000;

/**
 * Returns the number of calendar days (28, 29, 30, or 31) in a Gregorian month.
 *
 * @param {number} year Integer Gregorian year (1583..3000).
 * @param {number} month Integer Gregorian month (1..12).
 * @returns {number}
 */
export function getDaysInMonth(year, month) {
    if (!Number.isInteger(year) || year < 1583 || year > 3000)
        throw new RangeError(`Invalid year: ${year}`);
    if (!Number.isInteger(month) || month < 1 || month > 12)
        throw new RangeError(`Invalid month: ${month}`);
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Formats a Gregorian date as ISO-8601 `YYYY-MM-DD`.
 *
 * @param {number} year
 * @param {number} month 1..12
 * @param {number} day 1..31
 * @returns {string}
 */
export function formatIsoDate(year, month, day) {
    const yyyy = String(year).padStart(4, '0');
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

/**
 * Formats a Gregorian month and year heading, e.g. "December 2026".
 *
 * @param {number} year
 * @param {number} month 1..12
 * @param {(text: string) => string} [t]
 * @returns {string}
 */
export function formatMonthYearTitle(year, month, t) {
    const {t: translate, tp} = normalizeTranslator(t);
    const rawMonth = FULL_GREGORIAN_MONTHS[month - 1];
    const monthName = month === 5
        ? tp('month-long', 'May')
        : (rawMonth ? translate(rawMonth) : String(month));
    // Translators: Month and year heading format. Keep {month} and {year} placeholders.
    return translate(N_('{month} {year}'))
        .replace('{month}', monthName)
        .replace('{year}', String(year));
}

function resolveDayOffsetMinutes(year, month, day, epochMs, getTimezoneOffsetMinutes) {
    if (typeof getTimezoneOffsetMinutes === 'function') {
        const offset = getTimezoneOffsetMinutes(year, month, day, epochMs);
        if (typeof offset === 'number' && Number.isFinite(offset))
            return offset;
    }

    if (typeof epochMs === 'number' && Number.isFinite(epochMs))
        return -(new Date(epochMs).getTimezoneOffset());

    return -(new Date(year, month - 1, day, 12, 0, 0).getTimezoneOffset());
}

/**
 * Builds a complete monthly prayer timetable for the given Gregorian year and
 * month using `calculateSalahTimes` and `gregorianToHijri`.
 *
 * Handles 28/29/30/31-day months, leap years, high-latitude fallbacks, and
 * per-day/per-instant DST timezone offsets via `getTimezoneOffsetMinutes`.
 *
 * @param {object} options
 * @param {number} options.year Integer Gregorian year (1583..3000).
 * @param {number} options.month Integer Gregorian month (1..12).
 * @param {object} options.calcConfig Calculation configuration passed to `calculateSalahTimes`.
 * @param {string} [options.clockFormat='24h'] `'12h'` or `'24h'`.
 * @param {((year: number, month: number, day: number, epochMs?: number|null) => number)|null} [options.getTimezoneOffsetMinutes=null]
 * @param {number} [options.hijriAdjustment] Optional Hijri day offset (-1..+1); falls back to `calcConfig.hijriAdjustment ?? 0`.
 * @returns {Array<object>}
 */
export function buildMonthlyTimetable({
    year,
    month,
    calcConfig,
    clockFormat = CLOCK_FORMAT_24H,
    getTimezoneOffsetMinutes = null,
    hijriAdjustment = undefined,
    t,
} = {}) {
    if (!calcConfig || typeof calcConfig !== 'object')
        throw new TypeError('calcConfig must be an object');

    const translator = normalizeTranslator(t);
    const totalDays = getDaysInMonth(year, month);
    const normalizedClockFormat = normalizeClockFormat(clockFormat);
    const effectiveHijriAdj = Number.isFinite(hijriAdjustment)
        ? Math.trunc(hijriAdjustment)
        : (Number.isFinite(calcConfig.hijriAdjustment) ? Math.trunc(calcConfig.hijriAdjustment) : 0);

    const rows = [];

    for (let day = 1; day <= totalDays; day++) {
        const hijri = gregorianToHijri(year, month, day, effectiveHijriAdj, translator);
        const isRamadan = typeof calcConfig.isRamadan === 'boolean'
            ? calcConfig.isRamadan
            : hijri.month === 9;

        const calculated = calculateSalahTimes({
            ...calcConfig,
            year,
            month,
            day,
            isRamadan,
        });

        const dayUtcOffsetMinutes = resolveDayOffsetMinutes(
            year,
            month,
            day,
            null,
            getTimezoneOffsetMinutes
        );

        const timestamps = {};
        const times = {};

        for (const id of SALAH_NAMES) {
            const epochMs = calculated[id];
            timestamps[id] = typeof epochMs === 'number' && Number.isFinite(epochMs)
                ? epochMs
                : null;

            if (timestamps[id] === null) {
                times[id] = UNCONFIGURED_TIME_LABEL;
            } else {
                const instantOffset = resolveDayOffsetMinutes(
                    year,
                    month,
                    day,
                    timestamps[id],
                    getTimezoneOffsetMinutes
                );
                times[id] = formatPrayerTime(timestamps[id], {
                    clockFormat: normalizedClockFormat,
                    utcOffsetMinutes: instantOffset,
                    t: translator,
                });
            }
        }

        rows.push({
            year,
            month,
            day,
            isoDate: formatIsoDate(year, month, day),
            gregorianDate: formatGregorianDate(year, month, day, translator),
            hijriDate: hijri.formatted,
            hijri,
            utcOffsetMinutes: dayUtcOffsetMinutes,
            timestamps,
            times,
            meta: calculated.meta,
        });
    }

    return rows;
}

/**
 * Neutralizes spreadsheet formula injection by prefixing values that start with
 * `=`, `+`, `-`, `@`, `\t`, or `\r` with a single quote (`'`), while leaving
 * standard dates and times untouched.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function neutralizeCsvFormula(value) {
    const str = value === null || value === undefined ? '' : String(value);
    if (str.length > 0 && CSV_FORMULA_PREFIX_RE.test(str))
        return `'${str}`;
    return str;
}

/**
 * Escapes a single CSV field according to RFC 4180 after applying formula
 * injection neutralization.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvCell(value) {
    const safe = neutralizeCsvFormula(value);
    if (/[,"\r\n]/.test(safe))
        return `"${safe.replace(/"/g, '""')}"`;
    return safe;
}

/**
 * Serializes monthly timetable rows into a UTF-8, RFC 4180-compliant CSV string
 * with formula-injection neutralization and CRLF (`\r\n`) line endings.
 *
 * @param {Array<object>} rows
 * @returns {string}
 */
export function serializeTimetableCsv(rows, {t} = {}) {
    const {t: translate} = normalizeTranslator(t);
    const list = Array.isArray(rows) ? rows : [];
    const lines = [TIMETABLE_COLUMNS.map(col => escapeCsvCell(translate(col))).join(',')];

    for (const row of list) {
        if (!row || typeof row !== 'object')
            continue;
        const times = row.times ?? {};
        const dateCell = row.isoDate ?? row.gregorianDate ?? '';
        const hijriCell = row.hijriDate ?? row.hijri?.formatted ?? '';

        const fields = [
            dateCell,
            hijriCell,
            ...SALAH_NAMES.map(id => times[id] ?? UNCONFIGURED_TIME_LABEL),
        ];
        lines.push(fields.map(escapeCsvCell).join(','));
    }

    return `${lines.join('\r\n')}\r\n`;
}

/**
 * Escapes a TEXT property value per RFC 5545 Section 3.3.11.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeIcsText(value) {
    const str = value === null || value === undefined ? '' : String(value);
    return str
        .replace(/\\/g, '\\\\')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/\n/g, '\\n')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,');
}

function sanitizeIcsToken(value, fallback = '') {
    const cleaned = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
    return cleaned.length > 0 ? cleaned : fallback;
}

function utf8CodePointLength(codePoint) {
    if (codePoint <= 0x7f)
        return 1;
    if (codePoint <= 0x7ff)
        return 2;
    if (codePoint <= 0xffff)
        return 3;
    return 4;
}

/**
 * Folds an iCalendar content line to at most 75 UTF-8 octets per RFC 5545
 * Section 3.1, inserting `\r\n ` between folded segments without splitting
 * multi-byte UTF-8 characters.
 *
 * @param {string} line
 * @returns {string}
 */
export function foldIcsLine(line) {
    const str = String(line ?? '');
    const chunks = [];
    let current = '';
    let currentOctets = 0;
    let maxOctets = ICS_MAX_LINE_OCTETS;

    for (const ch of str) {
        const octets = utf8CodePointLength(ch.codePointAt(0));
        if (current.length > 0 && currentOctets + octets > maxOctets) {
            chunks.push(current);
            current = ` ${ch}`;
            currentOctets = 1 + octets;
            maxOctets = ICS_MAX_LINE_OCTETS;
        } else {
            current += ch;
            currentOctets += octets;
        }
    }

    if (current.length > 0 || chunks.length === 0)
        chunks.push(current);

    return chunks.join('\r\n');
}

/**
 * Formats a UTC epoch millisecond timestamp as RFC 5545 UTC DATE-TIME
 * (`YYYYMMDDTHHMMSSZ`).
 *
 * @param {number} epochMs
 * @returns {string}
 */
export function formatIcsUtcDateTime(epochMs) {
    const dt = new Date(epochMs);
    const yyyy = String(dt.getUTCFullYear()).padStart(4, '0');
    const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    const hh = String(dt.getUTCHours()).padStart(2, '0');
    const mi = String(dt.getUTCMinutes()).padStart(2, '0');
    const ss = String(dt.getUTCSeconds()).padStart(2, '0');
    return `${yyyy}${mo}${dd}T${hh}${mi}${ss}Z`;
}

function resolveDtStamp(dtStamp) {
    if (typeof dtStamp === 'string' && ICS_UTC_TIMESTAMP_RE.test(dtStamp))
        return dtStamp;
    if (dtStamp instanceof Date && Number.isFinite(dtStamp.getTime()))
        return formatIcsUtcDateTime(dtStamp.getTime());
    if (typeof dtStamp === 'number' && Number.isFinite(dtStamp))
        return formatIcsUtcDateTime(dtStamp);
    return formatIcsUtcDateTime(Date.now());
}

/**
 * Serializes monthly timetable rows into an RFC 5545 compliant iCalendar (`.ics`)
 * payload with UTC `DTSTART`/`DTEND`, deterministic `UID`s, proper text escaping,
 * 75-octet line folding, and `\r\n` line endings.
 *
 * @param {Array<object>} rows
 * @param {object} [options]
 * @param {string} [options.timeZone=''] Optional IANA timezone metadata (`X-WR-TIMEZONE`).
 * @param {string} [options.prodId='-//Nomon//Nomon Salah//EN'] iCalendar PRODID.
 * @param {Date|number|string|null} [options.dtStamp=null] Optional deterministic DTSTAMP.
 * @param {number} [options.eventDurationMinutes=15] Event duration in minutes (>= 1).
 * @returns {string}
 */
export function serializeTimetableIcs(
    rows,
    {
        timeZone = '',
        prodId = DEFAULT_ICS_PROD_ID,
        dtStamp = null,
        eventDurationMinutes = DEFAULT_ICS_EVENT_DURATION_MINUTES,
        t,
    } = {}
) {
    const translator = normalizeTranslator(t);
    const {t: translate} = translator;
    const list = Array.isArray(rows) ? rows : [];
    const safeProdId = sanitizeIcsToken(prodId, DEFAULT_ICS_PROD_ID);
    const safeTimeZone = sanitizeIcsToken(timeZone, '');
    const stamp = resolveDtStamp(dtStamp);
    const durationMin = typeof eventDurationMinutes === 'number' && Number.isFinite(eventDurationMinutes) && eventDurationMinutes >= 1
        ? Math.trunc(eventDurationMinutes)
        : DEFAULT_ICS_EVENT_DURATION_MINUTES;
    const durationMs = durationMin * MS_PER_MINUTE;

    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `PRODID:${safeProdId}`,
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        `X-WR-CALNAME:${escapeIcsText(translate(N_('Nomon Salah Prayer Times')))}`,
    ];

    if (safeTimeZone)
        lines.push(`X-WR-TIMEZONE:${escapeIcsText(safeTimeZone)}`);

    for (let idx = 0; idx < list.length; idx++) {
        const row = list[idx];
        if (!row || typeof row !== 'object')
            continue;

        const timestamps = row.timestamps ?? {};
        const isoDate = sanitizeIcsToken(
            row.isoDate ?? (
                Number.isInteger(row.year) && Number.isInteger(row.month) && Number.isInteger(row.day)
                    ? formatIsoDate(row.year, row.month, row.day)
                    : `day-${idx + 1}`
            ),
            `day-${idx + 1}`
        );
        const gregorianDate = row.gregorianDate ?? isoDate;
        const hijriDate = row.hijriDate ?? row.hijri?.formatted ?? '';

        for (const id of SALAH_NAMES) {
            const startMs = timestamps[id];
            if (typeof startMs !== 'number' || !Number.isFinite(startMs))
                continue;

            const endMs = startMs + durationMs;
            const label = getSalahLabel(id, translator);
            const uid = `nomon-salah-${isoDate}-${id}@nomon.local`;
            const description = hijriDate
                ? `${label} (${gregorianDate} / ${hijriDate})`
                : `${label} (${gregorianDate})`;

            lines.push(
                'BEGIN:VEVENT',
                `UID:${uid}`,
                `DTSTAMP:${stamp}`,
                `DTSTART:${formatIcsUtcDateTime(startMs)}`,
                `DTEND:${formatIcsUtcDateTime(endMs)}`,
                `SUMMARY:${escapeIcsText(label)}`,
                `DESCRIPTION:${escapeIcsText(description)}`,
                'END:VEVENT'
            );
        }
    }

    lines.push('END:VCALENDAR');

    return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
