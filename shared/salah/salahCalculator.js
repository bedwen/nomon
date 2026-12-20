/**
 * shared/salah/salahCalculator.js
 *
 * Pure, UTC-first daily Islamic prayer time calculator with full
 * high-latitude, polar circle, elevation, method/user adjustment, and
 * rounding support. Zero I/O, zero network, zero host-timezone dependency.
 */

import {
    MS_PER_DAY,
    MS_PER_MINUTE,
    asrAltitude,
    correctedHourAngle,
    correctedTransit,
    createSolarDay,
    interpolate,
    sunriseSunsetAltitude,
} from './solarAstronomy.js';
import {
    DEFAULT_METHOD_ID,
    HIGH_LATITUDE_RULE,
    ROUNDING,
    resolveMethod,
    resolveShadowFactor,
} from './salahMethods.js';

export const SALAH_NAMES = Object.freeze([
    'fajr',
    'sunrise',
    'dhuhr',
    'asr',
    'maghrib',
    'isha',
]);

const HIGH_LAT_AUTO_THRESHOLD_DEG = 48;
const DEFAULT_NEAREST_LATITUDE_CAP_DEG = 48.5;

function assertFiniteRange(value, min, max, label) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        throw new Error(`Invalid ${label}: expected finite number in [${min}, ${max}], got ${value}`);
}

function validateInputs(year, month, day, latitude, longitude) {
    if (!Number.isInteger(year) || year < 1583 || year > 3000)
        throw new Error(`Invalid year: ${year}`);
    if (!Number.isInteger(month) || month < 1 || month > 12)
        throw new Error(`Invalid month: ${month}`);
    if (!Number.isInteger(day) || day < 1 || day > 31)
        throw new Error(`Invalid day: ${day}`);
    assertFiniteRange(latitude, -90, 90, 'latitude');
    assertFiniteRange(longitude, -180, 180, 'longitude');
}

function resolveHighLatitudeRule(rule, latitude) {
    if (!rule || rule === HIGH_LATITUDE_RULE.AUTO) {
        return Math.abs(latitude) > HIGH_LAT_AUTO_THRESHOLD_DEG
            ? HIGH_LATITUDE_RULE.SEVENTH_OF_THE_NIGHT
            : HIGH_LATITUDE_RULE.MIDDLE_OF_THE_NIGHT;
    }
    if (!Object.prototype.hasOwnProperty.call(HIGH_LATITUDE_RULE, rule))
        throw new Error(`Unknown highLatitudeRule: ${rule}`);
    return rule;
}

function roundTimestamp(epochMs, rounding) {
    switch (rounding) {
    case ROUNDING.NEAREST:
        return Math.round(epochMs / MS_PER_MINUTE) * MS_PER_MINUTE;
    case ROUNDING.UP:
        return Math.ceil(epochMs / MS_PER_MINUTE) * MS_PER_MINUTE;
    case ROUNDING.DOWN:
        return Math.floor(epochMs / MS_PER_MINUTE) * MS_PER_MINUTE;
    case ROUNDING.NONE:
        return epochMs;
    default:
        throw new Error(`Unknown rounding mode: ${rounding}`);
    }
}

function fractionToEpochMs(solarDay, dayFraction) {
    return solarDay.utcMidnightMs + dayFraction * MS_PER_DAY;
}

/**
 * Steps latitude magnitude down toward `capDeg` preserving hemisphere sign
 * until sunrise, sunset, and Asr all exist for the given solar day.
 */
function solvePolarFallback(
    solarDay,
    transitM,
    latitude,
    longitude,
    horizonAlt,
    deltaAtTransit,
    shadowFactor,
    capDeg
) {
    const sign = latitude < 0 ? -1 : 1;
    const startAbs = Math.abs(latitude);
    const minAbs = Math.min(startAbs, Math.abs(capDeg));

    for (let absLat = Math.floor(startAbs * 2) / 2; absLat >= minAbs; absLat -= 0.5) {
        const candidateLat = sign * absLat;
        const sunriseM = correctedHourAngle(solarDay, transitM, candidateLat, longitude, horizonAlt, false);
        const sunsetM = correctedHourAngle(solarDay, transitM, candidateLat, longitude, horizonAlt, true);
        const candidateAsrAlt = asrAltitude(candidateLat, deltaAtTransit, shadowFactor);
        const candidateAsrM = candidateAsrAlt !== null
            ? correctedHourAngle(solarDay, transitM, candidateLat, longitude, candidateAsrAlt, true)
            : null;
        if (sunriseM !== null && sunsetM !== null && candidateAsrM !== null)
            return {effectiveLat: candidateLat, sunriseM, sunsetM};
    }

    const fallbackLat = sign * minAbs;
    return {
        effectiveLat: fallbackLat,
        sunriseM: correctedHourAngle(solarDay, transitM, fallbackLat, longitude, horizonAlt, false),
        sunsetM: correctedHourAngle(solarDay, transitM, fallbackLat, longitude, horizonAlt, true),
    };
}

/**
 * Computes adjacent-day sunrise/sunset UTC instants for accurate night
 * durations (yesterday's sunset -> today's sunrise; today's sunset ->
 * tomorrow's sunrise).
 */
function adjacentSunriseSunsetMs(year, month, dayOffset, effectiveLat, longitude, horizonAlt) {
    const dt = new Date(Date.UTC(year, month - 1, dayOffset));
    const solarDay = createSolarDay(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    const transitM = correctedTransit(solarDay, longitude);
    const riseM = correctedHourAngle(solarDay, transitM, effectiveLat, longitude, horizonAlt, false);
    const setM = correctedHourAngle(solarDay, transitM, effectiveLat, longitude, horizonAlt, true);
    return {
        sunriseMs: riseM !== null ? fractionToEpochMs(solarDay, riseM) : null,
        sunsetMs: setM !== null ? fractionToEpochMs(solarDay, setM) : null,
    };
}

function nightPortions(rule, method) {
    switch (rule) {
    case HIGH_LATITUDE_RULE.MIDDLE_OF_THE_NIGHT:
        return {fajr: 0.5, isha: 0.5};
    case HIGH_LATITUDE_RULE.SEVENTH_OF_THE_NIGHT:
        return {fajr: 1 / 7, isha: 1 / 7};
    case HIGH_LATITUDE_RULE.TWILIGHT_ANGLE:
        return {
            fajr: method.fajrAngle / 60,
            isha: (method.ishaAngle ?? 17) / 60,
        };
    default:
        return null;
    }
}

/**
 * Calculates daily prayer times as UTC epoch millisecond timestamps.
 */
export function calculateSalahTimes(options) {
    const {
        year,
        month,
        day,
        latitude,
        longitude,
        elevationMeters = 0,
        method: methodInput = DEFAULT_METHOD_ID,
        madhab = 'STANDARD',
        highLatitudeRule = HIGH_LATITUDE_RULE.AUTO,
        nearestLatitudeCap = DEFAULT_NEAREST_LATITUDE_CAP_DEG,
        rounding = ROUNDING.NEAREST,
        isRamadan = false,
        adjustments = {},
    } = options;

    validateInputs(year, month, day, latitude, longitude);

    const method = resolveMethod(methodInput);
    const shadowFactor = resolveShadowFactor(madhab);
    const resolvedRule = resolveHighLatitudeRule(highLatitudeRule, latitude);
    const solarDay = createSolarDay(year, month, day);
    const transitM = correctedTransit(solarDay, longitude);
    const deltaAtTransit = interpolate(
        solarDay.prev.declination,
        solarDay.curr.declination,
        solarDay.next.declination,
        transitM
    );
    const horizonAlt = sunriseSunsetAltitude(elevationMeters);

    let effectiveLat = latitude;
    let polarFallbackApplied = false;

    let sunriseM = correctedHourAngle(solarDay, transitM, effectiveLat, longitude, horizonAlt, false);
    let sunsetM = correctedHourAngle(solarDay, transitM, effectiveLat, longitude, horizonAlt, true);

    if (sunriseM === null || sunsetM === null) {
        const fallback = solvePolarFallback(
            solarDay,
            transitM,
            latitude,
            longitude,
            horizonAlt,
            deltaAtTransit,
            shadowFactor,
            nearestLatitudeCap
        );
        effectiveLat = fallback.effectiveLat;
        sunriseM = fallback.sunriseM;
        sunsetM = fallback.sunsetM;
        polarFallbackApplied = true;
    }

    const dhuhrM = transitM;

    const asrAlt = asrAltitude(effectiveLat, deltaAtTransit, shadowFactor);
    const asrM = asrAlt !== null
        ? correctedHourAngle(solarDay, transitM, effectiveLat, longitude, asrAlt, true)
        : null;

    let maghribM = sunsetM;
    if (method.maghribAngle !== null) {
        const angleMaghrib = correctedHourAngle(
            solarDay,
            transitM,
            effectiveLat,
            longitude,
            -method.maghribAngle,
            true
        );
        if (angleMaghrib !== null)
            maghribM = angleMaghrib;
    }

    const fajrM = correctedHourAngle(solarDay, transitM, effectiveLat, longitude, -method.fajrAngle, false);

    let ishaM;
    if (method.ishaInterval !== null) {
        const intervalMin = isRamadan && method.ramadanIshaInterval
            ? method.ramadanIshaInterval
            : method.ishaInterval;
        ishaM = maghribM + intervalMin / 1440;
    } else {
        ishaM = correctedHourAngle(solarDay, transitM, effectiveLat, longitude, -method.ishaAngle, true);
    }

    const sunriseMs = fractionToEpochMs(solarDay, sunriseM);
    const sunsetMs = fractionToEpochMs(solarDay, sunsetM);
    const dhuhrMs = fractionToEpochMs(solarDay, dhuhrM);
    let asrMs = asrM !== null ? fractionToEpochMs(solarDay, asrM) : null;
    if (asrMs === null && dhuhrMs !== null && sunsetMs !== null)
        asrMs = dhuhrMs + (sunsetMs - dhuhrMs) * 0.5;
    const maghribMs = fractionToEpochMs(solarDay, maghribM);
    let fajrMs = fajrM !== null ? fractionToEpochMs(solarDay, fajrM) : null;
    let ishaMs = ishaM !== null ? fractionToEpochMs(solarDay, ishaM) : null;

    if (resolvedRule !== HIGH_LATITUDE_RULE.NONE) {
        if (resolvedRule === HIGH_LATITUDE_RULE.NEAREST_LATITUDE) {
            const sign = latitude < 0 ? -1 : 1;
            const cappedLat = Math.abs(effectiveLat) > nearestLatitudeCap
                ? sign * nearestLatitudeCap
                : effectiveLat;

            if (fajrMs === null) {
                const capFajr = correctedHourAngle(
                    solarDay, transitM, cappedLat, longitude, -method.fajrAngle, false
                );
                if (capFajr !== null)
                    fajrMs = fractionToEpochMs(solarDay, capFajr);
            }
            if (ishaMs === null && method.ishaInterval === null) {
                const capIsha = correctedHourAngle(
                    solarDay, transitM, cappedLat, longitude, -method.ishaAngle, true
                );
                if (capIsha !== null)
                    ishaMs = fractionToEpochMs(solarDay, capIsha);
            }
        } else {
            const portions = nightPortions(resolvedRule, method);
            const dayLengthMs = sunsetMs - sunriseMs;
            const fallbackNightMs = Math.max(0, MS_PER_DAY - dayLengthMs);

            const prevDay = adjacentSunriseSunsetMs(year, month, day - 1, effectiveLat, longitude, horizonAlt);
            const nextDay = adjacentSunriseSunsetMs(year, month, day + 1, effectiveLat, longitude, horizonAlt);

            const morningNightMs = prevDay.sunsetMs !== null
                ? Math.max(0, sunriseMs - prevDay.sunsetMs)
                : fallbackNightMs;
            const eveningNightMs = nextDay.sunriseMs !== null
                ? Math.max(0, nextDay.sunriseMs - sunsetMs)
                : fallbackNightMs;

            const safeFajrMs = sunriseMs - portions.fajr * morningNightMs;
            if (fajrMs === null || fajrMs < safeFajrMs)
                fajrMs = safeFajrMs;

            if (method.ishaInterval === null) {
                const safeIshaMs = sunsetMs + portions.isha * eveningNightMs;
                if (ishaMs === null || ishaMs > safeIshaMs)
                    ishaMs = safeIshaMs;
            }
        }
    }

    const raw = {
        fajr: fajrMs,
        sunrise: sunriseMs,
        dhuhr: dhuhrMs,
        asr: asrMs,
        maghrib: maghribMs,
        isha: ishaMs,
    };

    const methodAdj = method.methodAdjustments ?? {};
    const result = {};
    for (const name of SALAH_NAMES) {
        const value = raw[name];
        if (value === null) {
            result[name] = null;
            continue;
        }
        const totalOffsetMin = (methodAdj[name] ?? 0) + (adjustments[name] ?? 0);
        result[name] = roundTimestamp(value + totalOffsetMin * MS_PER_MINUTE, rounding);
    }

    result.meta = {
        methodId: method.id,
        madhab: shadowFactor === 2 ? 'HANAFI' : 'STANDARD',
        highLatitudeRule: resolvedRule,
        polarFallbackApplied,
    };

    return result;
}

/**
 * Formats a UTC epoch millisecond timestamp as 24-hour "HH:MM" at a fixed
 * UTC offset in minutes (supports negative and non-integer hour offsets such
 * as +330, +345, -210). Completely independent of host OS timezone.
 */
export function formatTimeAtOffset(epochMs, utcOffsetMinutes) {
    const shifted = new Date(epochMs + utcOffsetMinutes * MS_PER_MINUTE);
    const hh = String(shifted.getUTCHours()).padStart(2, '0');
    const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

/**
 * Computes the signed minute difference (actual - expected) between a UTC
 * epoch timestamp and a published local "HH:MM" string on (year, month, day)
 * at `utcOffsetMinutes`, accounting for midnight wraparound.
 */
export function diffMinutes(actualMs, expectedHHMM, year, month, day, utcOffsetMinutes) {
    const [hh, mm] = expectedHHMM.split(':').map(Number);
    const expectedMs = Date.UTC(year, month - 1, day, hh, mm) - utcOffsetMinutes * MS_PER_MINUTE;
    let deltaMin = (actualMs - expectedMs) / MS_PER_MINUTE;
    if (deltaMin > 720)
        deltaMin -= 1440;
    else if (deltaMin < -720)
        deltaMin += 1440;
    return deltaMin;
}
