/**
 * extensions/focus/logic/focusLockscreenLogic.js
 *
 * Pure state-transition logic for Nomon Focus lockscreen and `unlock-dialog`
 * session mode handling. Zero gi://, resource:///, ui/, or services/ imports.
 */

export const LOCKSCREEN_ACTIONS = Object.freeze({
    NONE: 'none',
    PAUSE: 'pause',
    RESUME: 'resume',
});

/**
 * Determines whether GNOME Shell is currently in a locked / unlock-dialog state.
 *
 * @param {object} [signals]
 * @param {string|null} [signals.currentMode=null]
 * @param {boolean} [signals.isLocked=false]
 * @param {boolean} [signals.screenShieldLocked=false]
 * @param {boolean} [signals.screenShieldActive=false]
 * @returns {boolean}
 */
export function isLockscreenActive({
    currentMode = null,
    isLocked = false,
    screenShieldLocked = false,
    screenShieldActive = false,
} = {}) {
    return (
        currentMode === 'unlock-dialog' ||
        Boolean(isLocked) ||
        Boolean(screenShieldLocked) ||
        Boolean(screenShieldActive)
    );
}

/**
 * Creates the initial pure lockscreen tracking state.
 *
 * @returns {{locked: boolean, pausedByLockscreen: boolean}}
 */
export function createLockscreenState() {
    return {
        locked: false,
        pausedByLockscreen: false,
    };
}

/**
 * Evaluates a lock/unlock transition and decides whether the timer should be
 * paused or resumed.
 *
 * Rules:
 * - When `pauseOnLockscreen` is false (default), locking never pauses the timer.
 * - When `pauseOnLockscreen` is true and the timer is `'running'`, locking pauses
 *   the timer and records `pausedByLockscreen: true`.
 * - Manually paused timers (`timerStatus === 'paused'` before lock) do NOT set
 *   `pausedByLockscreen`, so they remain paused after unlock.
 * - Unlocking only emits `'resume'` when `pausedByLockscreen` is true,
 *   `pauseOnLockscreen` is true, `autoResumeAfterUnlock` is true, and the timer
 *   is still `'paused'`.
 *
 * @param {{locked: boolean, pausedByLockscreen: boolean}|null|undefined} currentState
 * @param {object} params
 * @param {boolean} [params.locked=false]
 * @param {string} [params.timerStatus='idle']
 * @param {boolean} [params.pauseOnLockscreen=false]
 * @param {boolean} [params.autoResumeAfterUnlock=false]
 * @returns {{state: {locked: boolean, pausedByLockscreen: boolean}, action: 'none'|'pause'|'resume'}}
 */
export function evaluateLockscreenTransition(currentState, {
    locked = false,
    timerStatus = 'idle',
    pauseOnLockscreen = false,
    autoResumeAfterUnlock = false,
} = {}) {
    const prev = currentState && typeof currentState === 'object'
        ? {
            locked: Boolean(currentState.locked),
            pausedByLockscreen: Boolean(currentState.pausedByLockscreen),
        }
        : createLockscreenState();

    const nowLocked = Boolean(locked);

    if (nowLocked === prev.locked) {
        return {
            state: prev,
            action: LOCKSCREEN_ACTIONS.NONE,
        };
    }

    if (nowLocked) {
        if (Boolean(pauseOnLockscreen) && timerStatus === 'running') {
            return {
                state: {
                    locked: true,
                    pausedByLockscreen: true,
                },
                action: LOCKSCREEN_ACTIONS.PAUSE,
            };
        }

        return {
            state: {
                locked: true,
                pausedByLockscreen: false,
            },
            action: LOCKSCREEN_ACTIONS.NONE,
        };
    }

    // Unlocking
    const shouldResume = Boolean(
        prev.pausedByLockscreen &&
        pauseOnLockscreen &&
        autoResumeAfterUnlock &&
        timerStatus === 'paused'
    );

    return {
        state: {
            locked: false,
            pausedByLockscreen: false,
        },
        action: shouldResume ? LOCKSCREEN_ACTIONS.RESUME : LOCKSCREEN_ACTIONS.NONE,
    };
}

/**
 * Clears the `pausedByLockscreen` flag when a timer changes state outside of
 * lockscreen control (for example, manual start, stop, or skip).
 *
 * @param {{locked: boolean, pausedByLockscreen: boolean}|null|undefined} currentState
 * @returns {{locked: boolean, pausedByLockscreen: boolean}}
 */
export function clearLockscreenPauseFlag(currentState) {
    const prev = currentState && typeof currentState === 'object'
        ? currentState
        : createLockscreenState();

    if (!prev.pausedByLockscreen) {
        return {
            locked: Boolean(prev.locked),
            pausedByLockscreen: false,
        };
    }

    return {
        locked: Boolean(prev.locked),
        pausedByLockscreen: false,
    };
}
