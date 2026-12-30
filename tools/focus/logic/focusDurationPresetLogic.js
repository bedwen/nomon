/**
 * tools/focus/logic/focusDurationPresetLogic.js
 *
 * Pure domain logic for Nomon Focus duration presets and custom duration bounds.
 * Zero GI/GTK imports so it can be unit-tested headlessly.
 */

export const DURATION_PRESET_BOUNDS = Object.freeze({
    focusMin: 1,
    focusMax: 120,
    shortBreakMin: 1,
    shortBreakMax: 60,
    longBreakMin: 1,
    longBreakMax: 60,
});

export const DEFAULT_DURATION_PRESET_VALUES = Object.freeze({
    focusDurationMin: 25,
    shortBreakMin: 5,
    longBreakMin: 15,
});

export const CUSTOM_DURATION_PRESET_ID = 'custom';

export const DURATION_PRESETS = Object.freeze([
    Object.freeze({
        id: '25-5',
        label: '25 / 5',
        focusDurationMin: 25,
        shortBreakMin: 5,
        longBreakMin: 15,
    }),
    Object.freeze({
        id: '50-10',
        label: '50 / 10',
        focusDurationMin: 50,
        shortBreakMin: 10,
        longBreakMin: 20,
    }),
    Object.freeze({
        id: '90-20',
        label: '90 / 20',
        focusDurationMin: 90,
        shortBreakMin: 20,
        longBreakMin: 30,
    }),
]);

function clampDurationMinutes(value, min, max, fallback) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean')
        return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * Normalizes and clamps focus, short break, and long break durations in minutes
 * to valid GSettings bounds (1..120 for focus, 1..60 for breaks).
 *
 * @param {object} [raw]
 * @returns {{focusDurationMin: number, shortBreakMin: number, longBreakMin: number}}
 */
export function normalizeDurationPresetValues(raw = {}) {
    const input = raw && typeof raw === 'object' ? raw : {};
    return {
        focusDurationMin: clampDurationMinutes(
            input.focusDurationMin,
            DURATION_PRESET_BOUNDS.focusMin,
            DURATION_PRESET_BOUNDS.focusMax,
            DEFAULT_DURATION_PRESET_VALUES.focusDurationMin
        ),
        shortBreakMin: clampDurationMinutes(
            input.shortBreakMin,
            DURATION_PRESET_BOUNDS.shortBreakMin,
            DURATION_PRESET_BOUNDS.shortBreakMax,
            DEFAULT_DURATION_PRESET_VALUES.shortBreakMin
        ),
        longBreakMin: clampDurationMinutes(
            input.longBreakMin,
            DURATION_PRESET_BOUNDS.longBreakMin,
            DURATION_PRESET_BOUNDS.longBreakMax,
            DEFAULT_DURATION_PRESET_VALUES.longBreakMin
        ),
    };
}

/**
 * Matches a duration configuration against built-in presets.
 * Returns the preset ID when all three durations match, or `'custom'` otherwise.
 *
 * @param {object} [config]
 * @returns {string}
 */
export function matchDurationPreset(config = {}) {
    const normalized = normalizeDurationPresetValues(config);
    for (const preset of DURATION_PRESETS) {
        if (
            preset.focusDurationMin === normalized.focusDurationMin &&
            preset.shortBreakMin === normalized.shortBreakMin &&
            preset.longBreakMin === normalized.longBreakMin
        ) {
            return preset.id;
        }
    }
    return CUSTOM_DURATION_PRESET_ID;
}

/**
 * Looks up a built-in duration preset by its identifier.
 *
 * @param {string|null|undefined} presetId
 * @returns {object|null}
 */
export function getDurationPresetById(presetId) {
    if (typeof presetId !== 'string' || !presetId)
        return null;
    return DURATION_PRESETS.find(preset => preset.id === presetId) ?? null;
}
