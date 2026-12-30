/**
 * shared/salah/qiblaCalculator.js
 *
 * Pure, offline, zero-dependency great-circle Qibla bearing and haversine
 * distance calculator relative to true north.
 *
 * Longitude convention: East-positive degrees (standard GPS/GeoJSON).
 * All functions are stateless, synchronous, and never return NaN.
 */

import {
    normalizeDegrees,
    toDegrees,
    toRadians,
} from './solarAstronomy.js';

export const KAABA_LATITUDE = 21.422487;
export const KAABA_LONGITUDE = 39.826206;
export const EARTH_RADIUS_KM = 6371.0088;
export const AT_KAABA_THRESHOLD_KM = 0.5;

export const CARDINALS_8 = Object.freeze([
    'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW',
]);

export const CARDINALS_16 = Object.freeze([
    'N', 'NNE', 'NE', 'ENE',
    'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW',
    'W', 'WNW', 'NW', 'NNW',
]);

const POLE_EPSILON_DEG = 1e-9;
const VECTOR_EPSILON = 1e-12;

/**
 * Maps a bearing in degrees clockwise from true north to an 8- or 16-point
 * compass cardinal label. Returns an empty string for non-finite inputs.
 *
 * @param {number} bearingDeg
 * @param {8|16} [points=8]
 * @returns {string}
 */
export function bearingToCardinal(bearingDeg, points = 8) {
    if (typeof bearingDeg !== 'number' || !Number.isFinite(bearingDeg))
        return '';

    const table = points === 16 ? CARDINALS_16 : CARDINALS_8;
    const step = 360 / table.length;
    const normalized = normalizeDegrees(bearingDeg);
    const index = Math.round(normalized / step) % table.length;
    return table[index];
}

/**
 * Computes the great-circle haversine distance in kilometers from the given
 * coordinates to the Kaaba. Never returns NaN.
 *
 * @param {number} latitude
 * @param {number} longitude
 * @returns {number}
 */
export function calculateDistanceKm(latitude, longitude) {
    if (typeof latitude !== 'number' || !Number.isFinite(latitude) ||
        typeof longitude !== 'number' || !Number.isFinite(longitude))
        return 0;

    const clampedLat = Math.max(-90, Math.min(90, latitude));
    const lat1 = toRadians(clampedLat);
    const lat2 = toRadians(KAABA_LATITUDE);
    const dLat = toRadians(KAABA_LATITUDE - clampedLat);
    const dLon = toRadians(KAABA_LONGITUDE - longitude);

    const sinHalfLat = Math.sin(dLat / 2);
    const sinHalfLon = Math.sin(dLon / 2);
    const rawA = sinHalfLat * sinHalfLat +
        Math.cos(lat1) * Math.cos(lat2) * sinHalfLon * sinHalfLon;
    const a = Math.max(0, Math.min(1, rawA));
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return EARTH_RADIUS_KM * c;
}

/**
 * Computes great-circle initial bearing clockwise from true north toward the
 * Kaaba, compass cardinal label, haversine distance in kilometers, and an
 * `atKaaba` flag for near-zero distance edge cases.
 *
 * Guarantees finite, non-NaN results across all hemispheres, poles, and the
 * antipode.
 *
 * @param {number} latitude Degrees in [-90, 90] (positive North)
 * @param {number} longitude Degrees in [-180, 180] (positive East)
 * @param {{points?: 8|16}} [options]
 * @returns {{bearingDeg: number|null, cardinal: string, distanceKm: number, atKaaba: boolean}}
 */
export function calculateQibla(latitude, longitude, {points = 8} = {}) {
    if (typeof latitude !== 'number' || !Number.isFinite(latitude) ||
        typeof longitude !== 'number' || !Number.isFinite(longitude)) {
        return {
            bearingDeg: null,
            cardinal: '',
            distanceKm: 0,
            atKaaba: false,
        };
    }

    const clampedLat = Math.max(-90, Math.min(90, latitude));
    const distanceKm = calculateDistanceKm(clampedLat, longitude);

    if (distanceKm <= AT_KAABA_THRESHOLD_KM) {
        return {
            bearingDeg: null,
            cardinal: '',
            distanceKm,
            atKaaba: true,
        };
    }

    // At the geographic poles, every meridian points strictly due South or due North.
    if (clampedLat >= 90 - POLE_EPSILON_DEG) {
        return {
            bearingDeg: 180,
            cardinal: bearingToCardinal(180, points),
            distanceKm,
            atKaaba: false,
        };
    }

    if (clampedLat <= -90 + POLE_EPSILON_DEG) {
        return {
            bearingDeg: 0,
            cardinal: bearingToCardinal(0, points),
            distanceKm,
            atKaaba: false,
        };
    }

    const lat1 = toRadians(clampedLat);
    const lat2 = toRadians(KAABA_LATITUDE);
    const dLon = toRadians(KAABA_LONGITUDE - longitude);

    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) -
        Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

    // At the exact antipode, all great-circle bearings are equidistant; return a deterministic value.
    if (Math.hypot(x, y) < VECTOR_EPSILON) {
        return {
            bearingDeg: 0,
            cardinal: bearingToCardinal(0, points),
            distanceKm,
            atKaaba: false,
        };
    }

    const bearingDeg = normalizeDegrees(toDegrees(Math.atan2(y, x)));
    return {
        bearingDeg,
        cardinal: bearingToCardinal(bearingDeg, points),
        distanceKm,
        atKaaba: false,
    };
}
