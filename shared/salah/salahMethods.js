/**
 * shared/salah/salahMethods.js
 *
 * Global, neutral catalog of Islamic prayer time calculation method presets,
 * juristic shadow factors, high-latitude rules, and rounding modes.
 *
 * All methods are equal data-driven entries (OCP); no region is hardcoded
 * as a special case in the solver.
 */

import {normalizeTranslator} from './salahTranslator.js';

const N_ = s => s;

export const MADHAB = Object.freeze({
    STANDARD: 1,
    HANAFI: 2,
});

export const HIGH_LATITUDE_RULE = Object.freeze({
    AUTO: 'AUTO',
    MIDDLE_OF_THE_NIGHT: 'MIDDLE_OF_THE_NIGHT',
    SEVENTH_OF_THE_NIGHT: 'SEVENTH_OF_THE_NIGHT',
    TWILIGHT_ANGLE: 'TWILIGHT_ANGLE',
    NEAREST_LATITUDE: 'NEAREST_LATITUDE',
    NONE: 'NONE',
});

export const ROUNDING = Object.freeze({
    NEAREST: 'NEAREST',
    UP: 'UP',
    DOWN: 'DOWN',
    NONE: 'NONE',
});

export const DEFAULT_METHOD_ID = 'MWL';

const EMPTY_ADJUSTMENTS = Object.freeze({});

export const CALCULATION_METHODS = Object.freeze({
    MWL: Object.freeze({
        id: 'MWL',
        name: N_('Muslim World League'),
        fajrAngle: 18.0,
        ishaAngle: 17.0,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    ISNA: Object.freeze({
        id: 'ISNA',
        name: N_('Islamic Society of North America'),
        fajrAngle: 15.0,
        ishaAngle: 15.0,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    EGYPTIAN: Object.freeze({
        id: 'EGYPTIAN',
        name: N_('Egyptian General Authority of Survey'),
        fajrAngle: 19.5,
        ishaAngle: 17.5,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    UMM_AL_QURA: Object.freeze({
        id: 'UMM_AL_QURA',
        name: N_('Umm al-Qura University'),
        fajrAngle: 18.5,
        ishaAngle: null,
        ishaInterval: 90,
        ramadanIshaInterval: 120,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    KARACHI: Object.freeze({
        id: 'KARACHI',
        name: N_('University of Islamic Sciences, Karachi'),
        fajrAngle: 18.0,
        ishaAngle: 18.0,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    TEHRAN: Object.freeze({
        id: 'TEHRAN',
        name: N_('Institute of Geophysics, University of Tehran'),
        fajrAngle: 17.7,
        ishaAngle: 14.0,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: 4.5,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    DIYANET: Object.freeze({
        id: 'DIYANET',
        name: N_('Presidency of Religious Affairs (Diyanet)'),
        fajrAngle: 18.0,
        ishaAngle: 17.0,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: Object.freeze({sunrise: -7, dhuhr: 5, asr: 4, maghrib: 7}),
    }),
    MUIS: Object.freeze({
        id: 'MUIS',
        name: N_('Majlis Ugama Islam Singapura (MUIS)'),
        fajrAngle: 20.0,
        ishaAngle: 18.0,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: Object.freeze({dhuhr: 1}),
    }),
    JAKIM: Object.freeze({
        id: 'JAKIM',
        name: N_('Department of Islamic Development Malaysia (JAKIM)'),
        fajrAngle: 20.0,
        ishaAngle: 18.0,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    DUBAI: Object.freeze({
        id: 'DUBAI',
        name: N_('Dubai / UAE'),
        fajrAngle: 18.2,
        ishaAngle: 18.2,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: Object.freeze({sunrise: -3, dhuhr: 3, asr: 3, maghrib: 3}),
    }),
    GULF: Object.freeze({
        id: 'GULF',
        name: N_('Gulf Region'),
        fajrAngle: 19.5,
        ishaAngle: null,
        ishaInterval: 90,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    QATAR: Object.freeze({
        id: 'QATAR',
        name: N_('Qatar'),
        fajrAngle: 18.0,
        ishaAngle: null,
        ishaInterval: 90,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    KUWAIT: Object.freeze({
        id: 'KUWAIT',
        name: N_('Kuwait'),
        fajrAngle: 18.0,
        ishaAngle: 17.5,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
    FRANCE_12: Object.freeze({
        id: 'FRANCE_12',
        name: N_('Union of Islamic Organizations of France (12 deg)'),
        fajrAngle: 12.0,
        ishaAngle: 12.0,
        ishaInterval: null,
        ramadanIshaInterval: null,
        maghribAngle: null,
        methodAdjustments: EMPTY_ADJUSTMENTS,
    }),
});

/**
 * Returns the localized display label for a calculation method ID or method object.
 * Falls back to the English default when no translator is supplied.
 *
 * @param {string | {id?: string, name?: string} | null | undefined} methodOrId
 * @param {((text: string) => string) | {t?: Function, tn?: Function, tp?: Function}} [t]
 * @returns {string}
 */
export function getCalculationMethodLabel(methodOrId, t) {
    const {t: translate} = normalizeTranslator(t);
    if (typeof methodOrId === 'string') {
        const preset = CALCULATION_METHODS[methodOrId];
        return preset ? translate(preset.name) : methodOrId;
    }
    if (methodOrId && typeof methodOrId === 'object') {
        if (typeof methodOrId.name === 'string' && methodOrId.name.length > 0)
            return translate(methodOrId.name);
        if (typeof methodOrId.id === 'string' && CALCULATION_METHODS[methodOrId.id])
            return translate(CALCULATION_METHODS[methodOrId.id].name);
    }
    return '';
}

/**
 * Resolves a calculation method from a preset ID string or a custom method object.
 */
export function resolveMethod(methodOrId = DEFAULT_METHOD_ID) {
    if (typeof methodOrId === 'string') {
        const preset = CALCULATION_METHODS[methodOrId];
        if (!preset)
            throw new Error(`Unknown calculation method: ${methodOrId}`);
        return preset;
    }

    if (methodOrId && typeof methodOrId === 'object') {
        if (typeof methodOrId.fajrAngle !== 'number' || !Number.isFinite(methodOrId.fajrAngle))
            throw new Error('Custom method requires a finite numeric fajrAngle');
        const hasAngle = typeof methodOrId.ishaAngle === 'number' && Number.isFinite(methodOrId.ishaAngle);
        const hasInterval = typeof methodOrId.ishaInterval === 'number' && Number.isFinite(methodOrId.ishaInterval);
        if (!hasAngle && !hasInterval)
            throw new Error('Custom method requires either ishaAngle or ishaInterval');

        return {
            id: methodOrId.id ?? 'CUSTOM',
            name: methodOrId.name ?? 'Custom',
            fajrAngle: methodOrId.fajrAngle,
            ishaAngle: hasAngle ? methodOrId.ishaAngle : null,
            ishaInterval: hasInterval ? methodOrId.ishaInterval : null,
            ramadanIshaInterval: typeof methodOrId.ramadanIshaInterval === 'number'
                ? methodOrId.ramadanIshaInterval
                : null,
            maghribAngle: typeof methodOrId.maghribAngle === 'number'
                ? methodOrId.maghribAngle
                : null,
            methodAdjustments: methodOrId.methodAdjustments ?? EMPTY_ADJUSTMENTS,
        };
    }

    throw new Error('Invalid calculation method');
}

/**
 * Resolves a madhab specification to its numeric shadow factor (1 or 2).
 */
export function resolveShadowFactor(madhab = 'STANDARD') {
    if (madhab === MADHAB.STANDARD || madhab === 'STANDARD')
        return MADHAB.STANDARD;
    if (madhab === MADHAB.HANAFI || madhab === 'HANAFI')
        return MADHAB.HANAFI;
    throw new Error(`Unknown madhab: ${madhab}`);
}
