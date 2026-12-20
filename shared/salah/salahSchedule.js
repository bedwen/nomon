/**
 * shared/salah/salahSchedule.js
 *
 * 3-day sliding window scheduler for determining the next upcoming prayer
 * and exact countdown across midnight, DST boundaries, and extreme
 * longitude-vs-timezone mismatches (e.g., late Isha crossing past 00:00).
 */

import {MS_PER_MINUTE} from './solarAstronomy.js';
import {SALAH_NAMES, calculateSalahTimes} from './salahCalculator.js';

function localDateParts(nowMs, utcOffsetMinutes) {
    const shifted = new Date(nowMs + utcOffsetMinutes * MS_PER_MINUTE);
    return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
    };
}

function addUtcDays(year, month, day, deltaDays) {
    const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
    return {
        year: dt.getUTCFullYear(),
        month: dt.getUTCMonth() + 1,
        day: dt.getUTCDate(),
    };
}

/**
 * Finds the next prayer strictly after `nowMs` using a 3-day sliding window
 * (yesterday's Isha, all of today's prayers, and tomorrow's Fajr).
 */
export function getNextSalah(nowMs, config) {
    const {
        utcOffsetMinutes = 0,
        includeSunrise = true,
        year: explicitYear,
        month: explicitMonth,
        day: explicitDay,
        ...calcOptions
    } = config;

    const baseDate = (explicitYear && explicitMonth && explicitDay)
        ? {year: explicitYear, month: explicitMonth, day: explicitDay}
        : localDateParts(nowMs, utcOffsetMinutes);

    const prevDate = addUtcDays(baseDate.year, baseDate.month, baseDate.day, -1);
    const nextDate = addUtcDays(baseDate.year, baseDate.month, baseDate.day, 1);

    const yesterday = calculateSalahTimes({...calcOptions, ...prevDate});
    const today = calculateSalahTimes({...calcOptions, ...baseDate});
    const tomorrow = calculateSalahTimes({...calcOptions, ...nextDate});

    const candidates = [];

    if (yesterday.isha !== null)
        candidates.push({name: 'isha', timeMs: yesterday.isha, dayOffset: -1});

    for (const name of SALAH_NAMES) {
        if (!includeSunrise && name === 'sunrise')
            continue;
        if (today[name] !== null)
            candidates.push({name, timeMs: today[name], dayOffset: 0});
    }

    if (tomorrow.fajr !== null)
        candidates.push({name: 'fajr', timeMs: tomorrow.fajr, dayOffset: 1});

    candidates.sort((a, b) => a.timeMs - b.timeMs);

    const next = candidates.find(entry => entry.timeMs > nowMs) ?? null;
    if (!next)
        return null;

    return {
        name: next.name,
        timeMs: next.timeMs,
        remainingMs: next.timeMs - nowMs,
        dayOffset: next.dayOffset,
    };
}

/**
 * Formats a remaining duration in milliseconds as hours, minutes, seconds,
 * and a zero-padded "HH:MM:SS" label.
 */
export function formatCountdown(remainingMs) {
    const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const label = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    return {hours, minutes, seconds, label};
}
