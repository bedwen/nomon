/**
 * tools/focus/logic/focusSetupLogic.js
 *
 * Pure domain logic for the Nomon Focus first-run setup wizard.
 * Zero GI/GTK imports so it can be unit-tested headlessly.
 */

import {resolveLockscreenAutoResumeState} from '../../../shared/focusPresetLogic.js';

export const SETUP_BREAK_ALERT_OPTIONS = Object.freeze([
    Object.freeze({id: 'overlay', label: 'Full-Screen Overlay'}),
    Object.freeze({id: 'banner', label: 'Compact Banner'}),
    Object.freeze({id: 'none', label: 'Off'}),
]);

export const SETUP_DISPLAY_MODE_OPTIONS = Object.freeze([
    Object.freeze({id: 'companion', label: 'Companion Capsule'}),
    Object.freeze({id: 'integrated', label: 'Integrated in Island'}),
]);

export const DEFAULT_SETUP_VALUES = Object.freeze({
    focusDurationMin: 25,
    shortBreakMin: 5,
    longBreakMin: 15,
    soundEnabled: false,
    pauseOnLockscreen: false,
    autoResumeAfterUnlock: false,
    breakAlertMode: 'banner',
    displayMode: 'companion',
});

const VALID_BREAK_ALERT_MODES = new Set(SETUP_BREAK_ALERT_OPTIONS.map(opt => opt.id));
const VALID_DISPLAY_MODES = new Set(SETUP_DISPLAY_MODE_OPTIONS.map(opt => opt.id));

/**
 * Clamps a numeric duration in minutes to an integer within [min, max].
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
export function clampDuration(value, min, max, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * Normalizes and validates all setup wizard configuration fields.
 *
 * @param {object} [raw]
 * @returns {{
 *   focusDurationMin: number,
 *   shortBreakMin: number,
 *   longBreakMin: number,
 *   soundEnabled: boolean,
 *   pauseOnLockscreen: boolean,
 *   autoResumeAfterUnlock: boolean,
 *   breakAlertMode: 'overlay'|'banner'|'none',
 *   displayMode: 'companion'|'integrated',
 * }}
 */
export function normalizeSetupValues(raw = {}) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const breakAlertMode = VALID_BREAK_ALERT_MODES.has(input.breakAlertMode)
        ? input.breakAlertMode
        : DEFAULT_SETUP_VALUES.breakAlertMode;
    const displayMode = VALID_DISPLAY_MODES.has(input.displayMode)
        ? input.displayMode
        : DEFAULT_SETUP_VALUES.displayMode;
    const pauseOnLockscreen = Boolean(input.pauseOnLockscreen);
    const lockscreenAutoResume = resolveLockscreenAutoResumeState(
        pauseOnLockscreen,
        input.autoResumeAfterUnlock
    );

    return {
        focusDurationMin: clampDuration(
            input.focusDurationMin,
            1,
            120,
            DEFAULT_SETUP_VALUES.focusDurationMin
        ),
        shortBreakMin: clampDuration(
            input.shortBreakMin,
            1,
            60,
            DEFAULT_SETUP_VALUES.shortBreakMin
        ),
        longBreakMin: clampDuration(
            input.longBreakMin,
            1,
            60,
            DEFAULT_SETUP_VALUES.longBreakMin
        ),
        soundEnabled: Boolean(input.soundEnabled),
        pauseOnLockscreen,
        autoResumeAfterUnlock: lockscreenAutoResume.active,
        breakAlertMode,
        displayMode,
    };
}

/**
 * Determines whether the first-run setup wizard should automatically open
 * when Nomon Focus launches.
 *
 * @param {object} [params]
 * @param {boolean} [params.setupCompleted=false]
 * @param {boolean} [params.hasSettings=true]
 * @returns {boolean}
 */
export function shouldShowFirstRunSetup({setupCompleted = false, hasSettings = true} = {}) {
    return Boolean(hasSettings) && !setupCompleted;
}

/**
 * Determines whether Shell-extension-only settings should be displayed in the
 * Focus setup dialog.
 *
 * @param {object} [params]
 * @param {boolean} [params.shellConnected=false]
 * @param {boolean} [params.hasSettings=true]
 * @returns {boolean}
 */
export function shouldShowShellSetupControls({shellConnected = false, hasSettings = true} = {}) {
    return Boolean(shellConnected) && Boolean(hasSettings);
}
