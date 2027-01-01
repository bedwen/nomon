/**
 * extensions/salah/logic/salahStateLogic.js
 *
 * Pure state, scheduling-cache, D-Bus diffing, and coordinate validation logic
 * for Nomon Salah. Re-exports shared coordinate helpers from
 * `shared/salah/salahCoordinatesLogic.js`. Zero GI, UI, or service imports.
 */

export {
    LATITUDE_MIN,
    LATITUDE_MAX,
    LONGITUDE_MIN,
    LONGITUDE_MAX,
    hasValidNonZeroCoordinates,
    hasConfiguredCoordinates,
    evaluateEnableToggleState,
    validateCoordinateInput,
    validateCoordinatePair,
    formatCoordinateText,
} from '../../../shared/salah/salahCoordinatesLogic.js';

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
