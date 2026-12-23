/**
 * extensions/salah/logic/salahStateLogic.js
 *
 * Pure state, scheduling-cache, D-Bus diffing, and coordinate validation logic
 * for Nomon Salah. Zero GI, UI, or service imports.
 */

export const LATITUDE_MIN = -90;
export const LATITUDE_MAX = 90;
export const LONGITUDE_MIN = -180;
export const LONGITUDE_MAX = 180;

const DECIMAL_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

const SCHEDULE_PRAYER_NAMES = Object.freeze([
    'fajr',
    'sunrise',
    'dhuhr',
    'asr',
    'maghrib',
    'isha',
]);

/**
 * Returns true if location calculation is enabled with valid, non-default
 * coordinates. Treats `(0, 0)` or `configured === false` as unconfigured so
 * idle periodic timers are skipped.
 *
 * @param {boolean} configured
 * @param {number} latitude
 * @param {number} longitude
 * @returns {boolean}
 */
export function hasConfiguredCoordinates(configured, latitude, longitude) {
    if (!configured)
        return false;
    if (typeof latitude !== 'number' || !Number.isFinite(latitude))
        return false;
    if (typeof longitude !== 'number' || !Number.isFinite(longitude))
        return false;
    if (latitude < LATITUDE_MIN || latitude > LATITUDE_MAX)
        return false;
    if (longitude < LONGITUDE_MIN || longitude > LONGITUDE_MAX)
        return false;
    return !(latitude === 0 && longitude === 0);
}

/**
 * Builds a deterministic cache key for a calendar date and calculation config.
 *
 * @param {string} dateKey
 * @param {object} calcConfig
 * @returns {string}
 */
export function buildScheduleCacheKey(dateKey, calcConfig) {
    const adj = calcConfig?.adjustments ?? {};
    return [
        dateKey ?? '',
        calcConfig?.latitude ?? '',
        calcConfig?.longitude ?? '',
        calcConfig?.elevationMeters ?? 0,
        calcConfig?.method ?? '',
        calcConfig?.madhab ?? '',
        calcConfig?.highLatitudeRule ?? '',
        calcConfig?.rounding ?? '',
        adj.fajr ?? 0,
        adj.sunrise ?? 0,
        adj.dhuhr ?? 0,
        adj.asr ?? 0,
        adj.maghrib ?? 0,
        adj.isha ?? 0,
    ].join('|');
}

/**
 * Adds a delta in days to a calendar date (year, month 1-12, day 1-31).
 *
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @param {number} deltaDays
 * @returns {{year: number, month: number, day: number}}
 */
export function addCalendarDays(year, month, day, deltaDays) {
    const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
    return {
        year: dt.getUTCFullYear(),
        month: dt.getUTCMonth() + 1,
        day: dt.getUTCDate(),
    };
}

/**
 * Builds a sorted 3-day sliding-window candidate list from precomputed prayer
 * schedules so periodic ticks can resolve the next prayer without recalculating
 * the solar ephemeris.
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
        for (const name of SCHEDULE_PRAYER_NAMES) {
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
 * Finds the next prayer strictly after `nowMs` from cached sorted candidates.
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
 * Validates a single raw coordinate string against a numeric [min, max] range.
 *
 * @param {unknown} rawText
 * @param {{min: number, max: number, label: string}} bounds
 * @returns {{valid: boolean, value: number | null, error: string}}
 */
export function validateCoordinateInput(rawText, {min, max, label}) {
    if (typeof rawText !== 'string')
        return {valid: false, value: null, error: `${label} is required.`};

    const trimmed = rawText.trim();
    if (!trimmed)
        return {valid: false, value: null, error: `${label} is required.`};

    if (!DECIMAL_NUMBER_RE.test(trimmed))
        return {valid: false, value: null, error: `${label} must be a valid decimal number.`};

    const num = Number(trimmed);
    if (!Number.isFinite(num))
        return {valid: false, value: null, error: `${label} must be a finite number.`};

    if (num < min || num > max)
        return {valid: false, value: null, error: `${label} must be between ${min} and ${max}.`};

    return {valid: true, value: num, error: ''};
}

/**
 * Validates a latitude/longitude text pair together.
 *
 * @param {unknown} latText
 * @param {unknown} lonText
 * @returns {{valid: boolean, latitude: number | null, longitude: number | null, latError: string, lonError: string}}
 */
export function validateCoordinatePair(latText, lonText) {
    const lat = validateCoordinateInput(latText, {
        min: LATITUDE_MIN,
        max: LATITUDE_MAX,
        label: 'Latitude',
    });
    const lon = validateCoordinateInput(lonText, {
        min: LONGITUDE_MIN,
        max: LONGITUDE_MAX,
        label: 'Longitude',
    });

    return {
        valid: lat.valid && lon.valid,
        latitude: lat.value,
        longitude: lon.value,
        latError: lat.error,
        lonError: lon.error,
    };
}

/**
 * Formats a numeric coordinate for display in text inputs without trailing
 * floating-point noise while keeping 4 decimal places for readability.
 *
 * @param {number} value
 * @returns {string}
 */
export function formatCoordinateText(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return '0.0000';
    return value.toFixed(4);
}

/**
 * Serializes a state payload and reports whether it changed relative to the
 * previous serialized snapshot.
 *
 * @param {string | null} previousJson
 * @param {unknown} state
 * @returns {{changed: boolean, json: string}}
 */
export function serializeIfChanged(previousJson, state) {
    const json = JSON.stringify(state);
    return {
        changed: json !== previousJson,
        json,
    };
}
