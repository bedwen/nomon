/**
 * shared/salah/salahCoordinatesLogic.js
 *
 * Pure coordinate validation and formatting helpers shared between the
 * Nomon Salah extension (`extensions/salah/`) and Nomon Manager's embedded
 * Salah settings page (`tools/manager/ui/settings/salahSettingsPage.js`).
 * Zero GI, UI, or service imports.
 */

import {normalizeTranslator} from './salahTranslator.js';

export const LATITUDE_MIN = -90;
export const LATITUDE_MAX = 90;
export const LONGITUDE_MIN = -180;
export const LONGITUDE_MAX = 180;

const DECIMAL_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

/**
 * Returns true if the given latitude and longitude are finite numbers within
 * valid geographic bounds and not the unconfigured `(0, 0)` default.
 *
 * @param {number} latitude
 * @param {number} longitude
 * @returns {boolean}
 */
export function hasValidNonZeroCoordinates(latitude, longitude) {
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
    return hasValidNonZeroCoordinates(latitude, longitude);
}

const N_ = s => s;

/**
 * Evaluates the consistent UI state of the "Enable Prayer Time Calculation"
 * toggle so it cannot be turned on while saved coordinates are invalid or
 * `(0, 0)`.
 *
 * @param {boolean} configured
 * @param {number} latitude
 * @param {number} longitude
 * @param {((text: string) => string) | {t?: Function, tn?: Function, tp?: Function}} [t]
 * @returns {{canEnable: boolean, active: boolean, sensitive: boolean, subtitle: string}}
 */
export function evaluateEnableToggleState(configured, latitude, longitude, t) {
    const {t: translate} = normalizeTranslator(t);
    const canEnable = hasValidNonZeroCoordinates(latitude, longitude);
    if (!canEnable) {
        return {
            canEnable: false,
            active: false,
            sensitive: false,
            subtitle: translate(N_('Select a city or apply valid non-zero coordinates below to enable prayer time calculation.')),
        };
    }

    return {
        canEnable: true,
        active: Boolean(configured),
        sensitive: true,
        subtitle: translate(N_('Calculate offline prayer times and reminders for your saved location.')),
    };
}

/**
 * Validates a single raw coordinate string against a numeric [min, max] range.
 *
 * @param {unknown} rawText
 * @param {{min: number, max: number, label: string, t?: (text: string) => string}} bounds
 * @returns {{valid: boolean, value: number | null, error: string}}
 */
export function validateCoordinateInput(rawText, {min, max, label, t}) {
    const {t: translate} = normalizeTranslator(t);
    if (typeof rawText !== 'string') {
        return {
            valid: false,
            value: null,
            error: translate(N_('{label} is required.')).replace('{label}', label),
        };
    }

    const trimmed = rawText.trim();
    if (!trimmed) {
        return {
            valid: false,
            value: null,
            error: translate(N_('{label} is required.')).replace('{label}', label),
        };
    }

    if (!DECIMAL_NUMBER_RE.test(trimmed)) {
        return {
            valid: false,
            value: null,
            error: translate(N_('{label} must be a valid decimal number.')).replace('{label}', label),
        };
    }

    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
        return {
            valid: false,
            value: null,
            error: translate(N_('{label} must be a finite number.')).replace('{label}', label),
        };
    }

    if (num < min || num > max) {
        return {
            valid: false,
            value: null,
            error: translate(N_('{label} must be between {min} and {max}.'))
                .replace('{label}', label)
                .replace('{min}', String(min))
                .replace('{max}', String(max)),
        };
    }

    return {valid: true, value: num, error: ''};
}

/**
 * Validates a latitude/longitude text pair together.
 *
 * @param {unknown} latText
 * @param {unknown} lonText
 * @param {(text: string) => string} [t]
 * @returns {{valid: boolean, latitude: number | null, longitude: number | null, latError: string, lonError: string}}
 */
export function validateCoordinatePair(latText, lonText, t) {
    const translator = normalizeTranslator(t);
    const {t: translate} = translator;
    const lat = validateCoordinateInput(latText, {
        min: LATITUDE_MIN,
        max: LATITUDE_MAX,
        label: translate(N_('Latitude')),
        t: translator,
    });
    const lon = validateCoordinateInput(lonText, {
        min: LONGITUDE_MIN,
        max: LONGITUDE_MAX,
        label: translate(N_('Longitude')),
        t: translator,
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
