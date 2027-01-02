/**
 * extensions/focus/logic/focusBreakAlertLogic.js
 *
 * Pure state, visibility, suppression, and snooze logic for Nomon Focus break
 * alerts (full-screen overlay, compact banner, or off).
 * Zero gi://, resource:///, ui/, or services/ imports.
 */

export const BREAK_ALERT_MODES = Object.freeze({
    OVERLAY: 'overlay',
    BANNER: 'banner',
    NONE: 'none',
});

export const SNOOZE_DURATION_SEC = 5 * 60;

const VALID_MODES = new Set(Object.values(BREAK_ALERT_MODES));
const BREAK_PHASES = new Set(['short_break', 'long_break']);

/**
 * Normalizes a break alert mode string to one of 'overlay', 'banner', or 'none'.
 *
 * @param {unknown} mode
 * @returns {'overlay'|'banner'|'none'}
 */
export function normalizeBreakAlertMode(mode) {
    if (typeof mode === 'string' && VALID_MODES.has(mode))
        return mode;
    return BREAK_ALERT_MODES.BANNER;
}

/**
 * Creates a clean initial break alert state.
 *
 * @returns {{active: boolean, breakPhase: string|null, snoozedUntilMs: number|null, dismissed: boolean}}
 */
export function createBreakAlertState() {
    return {
        active: false,
        breakPhase: null,
        snoozedUntilMs: null,
        dismissed: false,
    };
}

/**
 * Determines whether a completed phase transition should trigger a break alert.
 *
 * @param {object} params
 * @param {string|null} [params.finishedPhase=null]
 * @param {string|null} [params.nextPhase=null]
 * @param {string} [params.breakAlertMode='banner']
 * @returns {boolean}
 */
export function shouldTriggerBreakAlert({
    finishedPhase = null,
    nextPhase = null,
    breakAlertMode = BREAK_ALERT_MODES.BANNER,
} = {}) {
    if (normalizeBreakAlertMode(breakAlertMode) === BREAK_ALERT_MODES.NONE)
        return false;
    return finishedPhase === 'focus' && BREAK_PHASES.has(nextPhase);
}

/**
 * Activates a break alert for the given break phase.
 *
 * @param {object|null|undefined} _state
 * @param {object} params
 * @param {string} [params.breakPhase='short_break']
 * @returns {{active: boolean, breakPhase: string, snoozedUntilMs: null, dismissed: boolean}}
 */
export function activateBreakAlert(_state, {breakPhase = 'short_break'} = {}) {
    const safePhase = BREAK_PHASES.has(breakPhase) ? breakPhase : 'short_break';
    return {
        active: true,
        breakPhase: safePhase,
        snoozedUntilMs: null,
        dismissed: false,
    };
}

/**
 * Dismisses the active or snoozed break alert.
 *
 * @returns {{active: boolean, breakPhase: null, snoozedUntilMs: null, dismissed: boolean}}
 */
export function dismissBreakAlert() {
    return {
        active: false,
        breakPhase: null,
        snoozedUntilMs: null,
        dismissed: true,
    };
}

/**
 * Snoozes an active break alert for `snoozeSec` seconds (default 5 minutes).
 *
 * @param {object|null|undefined} alertState
 * @param {object} params
 * @param {number} [params.nowMs=0]
 * @param {number} [params.snoozeSec=SNOOZE_DURATION_SEC]
 * @returns {{active: boolean, breakPhase: string|null, snoozedUntilMs: number|null, dismissed: boolean}}
 */
export function snoozeBreakAlert(alertState, {
    nowMs = 0,
    snoozeSec = SNOOZE_DURATION_SEC,
} = {}) {
    const breakPhase = BREAK_PHASES.has(alertState?.breakPhase)
        ? alertState.breakPhase
        : null;
    if (!breakPhase)
        return createBreakAlertState();

    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    const safeSec = Number.isFinite(snoozeSec) && snoozeSec > 0
        ? Math.round(snoozeSec)
        : SNOOZE_DURATION_SEC;

    return {
        active: false,
        breakPhase,
        snoozedUntilMs: safeNow + safeSec * 1000,
        dismissed: false,
    };
}

/**
 * Returns true if a snoozed break alert is due to re-appear at `nowMs`.
 *
 * @param {object|null|undefined} alertState
 * @param {number} nowMs
 * @returns {boolean}
 */
export function isSnoozeExpired(alertState, nowMs) {
    if (!alertState || alertState.active || !BREAK_PHASES.has(alertState.breakPhase))
        return false;
    if (!Number.isFinite(alertState.snoozedUntilMs) || !Number.isFinite(nowMs))
        return false;
    return nowMs >= alertState.snoozedUntilMs;
}

/**
 * Resolves whether a break alert UI should currently be visible and which view
 * mode should render it, applying fullscreen and lockscreen suppression rules.
 *
 * When the primary monitor is fullscreen, all break alert UIs are suppressed.
 * When only a secondary monitor is fullscreen, `overlay` mode is downgraded to
 * the non-focus-stealing `banner` mode on the primary monitor.
 *
 * @param {object} params
 * @param {object|null} [params.alertState=null]
 * @param {string} [params.breakAlertMode='banner']
 * @param {boolean} [params.inFullscreen=false]
 * @param {boolean} [params.primaryFullscreen]
 * @param {boolean} [params.anyMonitorFullscreen]
 * @param {boolean} [params.locked=false]
 * @returns {{visible: boolean, mode: 'overlay'|'banner'|'none', suppressedReason: string|null}}
 */
export function resolveBreakAlertPresentation({
    alertState = null,
    breakAlertMode = BREAK_ALERT_MODES.BANNER,
    inFullscreen = false,
    primaryFullscreen = undefined,
    anyMonitorFullscreen = undefined,
    locked = false,
} = {}) {
    const mode = normalizeBreakAlertMode(breakAlertMode);

    if (mode === BREAK_ALERT_MODES.NONE) {
        return {
            visible: false,
            mode,
            suppressedReason: 'none',
        };
    }

    if (!alertState?.active || !BREAK_PHASES.has(alertState.breakPhase)) {
        return {
            visible: false,
            mode,
            suppressedReason: 'inactive',
        };
    }

    if (Boolean(locked)) {
        return {
            visible: false,
            mode,
            suppressedReason: 'lockscreen',
        };
    }

    const isPrimaryFullscreen = primaryFullscreen !== undefined
        ? Boolean(primaryFullscreen)
        : Boolean(inFullscreen);
    const isAnyMonitorFullscreen = anyMonitorFullscreen !== undefined
        ? Boolean(anyMonitorFullscreen) || isPrimaryFullscreen
        : isPrimaryFullscreen;

    if (isPrimaryFullscreen) {
        return {
            visible: false,
            mode,
            suppressedReason: 'fullscreen',
        };
    }

    const effectiveMode = isAnyMonitorFullscreen && mode === BREAK_ALERT_MODES.OVERLAY
        ? BREAK_ALERT_MODES.BANNER
        : mode;

    return {
        visible: true,
        mode: effectiveMode,
        suppressedReason: null,
    };
}

/**
 * Formats seconds as `MM:SS` for break alert displays.
 *
 * @param {number} seconds
 * @returns {string}
 */
function formatCountdown(seconds) {
    const safe = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0;
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Builds human-readable English copy for the break overlay and banner views.
 *
 * @param {object} params
 * @param {string|null} [params.breakPhase='short_break']
 * @param {number} [params.remainingSec=300]
 * @param {string} [params.timerStatus='idle']
 * @returns {{title: string, subtitle: string, countdownText: string, startLabel: string}}
 */
export function formatBreakPrompt({
    breakPhase = 'short_break',
    remainingSec = 300,
    timerStatus = 'idle',
} = {}) {
    const isLong = breakPhase === 'long_break';
    const title = isLong ? 'Long Break' : 'Short Break';
    const subtitle = isLong
        ? 'Focus cycle complete. Take a longer break to recharge.'
        : 'Focus session complete. Step away and rest your eyes.';
    const startLabel = timerStatus === 'running' ? 'Continue Break' : 'Start Break';

    return {
        title,
        subtitle,
        countdownText: formatCountdown(remainingSec),
        startLabel,
    };
}
