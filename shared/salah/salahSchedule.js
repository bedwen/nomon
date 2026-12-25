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

/**
 * Adds a delta in days to a UTC calendar date (year, month 1-12, day 1-31).
 *
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @param {number} deltaDays
 * @returns {{year: number, month: number, day: number}}
 */
export function addUtcDays(year, month, day, deltaDays) {
    const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
    return {
        year: dt.getUTCFullYear(),
        month: dt.getUTCMonth() + 1,
        day: dt.getUTCDate(),
    };
}

/**
 * Builds a sorted 3-day sliding-window candidate list from precomputed prayer
 * schedules so periodic ticks and one-shot queries share identical candidate
 * construction without duplicating logic.
 *
 * @param {object|null} yesterdayTimes
 * @param {object|null} todayTimes
 * @param {object|null} tomorrowTimes
 * @param {{includeSunrise?: boolean}} [options]
 * @returns {Array<{name: string, timeMs: number, dayOffset: number}>}
 */
export function buildSlidingWindowCandidates(
    yesterdayTimes,
    todayTimes,
    tomorrowTimes,
    {includeSunrise = false} = {}
) {
    const days = [
        {times: yesterdayTimes, dayOffset: -1},
        {times: todayTimes, dayOffset: 0},
        {times: tomorrowTimes, dayOffset: 1},
    ];

    const candidates = [];
    for (const {times, dayOffset} of days) {
        if (!times)
            continue;
        for (const name of SALAH_NAMES) {
            if (!includeSunrise && name === 'sunrise')
                continue;
            const timeMs = times[name];
            if (typeof timeMs === 'number' && Number.isFinite(timeMs))
                candidates.push({name, timeMs, dayOffset});
        }
    }

    candidates.sort((a, b) => a.timeMs - b.timeMs);
    return candidates;
}

/**
 * Finds the next prayer strictly after `nowMs` from sorted sliding-window
 * candidates.
 *
 * @param {number} nowMs
 * @param {Array<{name: string, timeMs: number, dayOffset: number}>} candidates
 * @returns {{name: string, timeMs: number, remainingMs: number, dayOffset: number} | null}
 */
export function findNextPrayerFromCandidates(nowMs, candidates) {
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || !Array.isArray(candidates))
        return null;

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
 * Finds the next prayer strictly after `nowMs` using a full 3-day sliding
 * window (all prayers from yesterday, today, and tomorrow) so large
 * longitude-vs-host-timezone offsets always resolve the true upcoming prayer.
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

    const candidates = buildSlidingWindowCandidates(
        yesterday,
        today,
        tomorrow,
        {includeSunrise}
    );

    return findNextPrayerFromCandidates(nowMs, candidates);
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
