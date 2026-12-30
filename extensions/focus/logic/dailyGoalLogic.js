/**
 * extensions/focus/logic/dailyGoalLogic.js
 *
 * Pure, zero-dependency domain logic for daily focus session goal tracking,
 * progress calculation, and once-per-day completion notification gating.
 */

export const DAILY_GOAL_MIN = 0;
export const DAILY_GOAL_MAX = 24;
export const DEFAULT_DAILY_GOAL_SESSIONS = 4;

/**
 * Clamps a candidate daily goal target to the valid integer range [0, 24].
 * Non-finite, boolean, or non-numeric values fall back to `fallback`.
 *
 * @param {any} rawValue
 * @param {number} [fallback=DEFAULT_DAILY_GOAL_SESSIONS]
 * @returns {number}
 */
export function clampDailyGoalSessions(rawValue, fallback = DEFAULT_DAILY_GOAL_SESSIONS) {
    const safeFallback = typeof fallback === 'number' && Number.isFinite(fallback)
        ? Math.min(DAILY_GOAL_MAX, Math.max(DAILY_GOAL_MIN, Math.round(fallback)))
        : DEFAULT_DAILY_GOAL_SESSIONS;

    if (typeof rawValue !== 'number' || !Number.isFinite(rawValue))
        return safeFallback;

    return Math.min(DAILY_GOAL_MAX, Math.max(DAILY_GOAL_MIN, Math.round(rawValue)));
}

/**
 * Computes normalized daily focus goal progress.
 *
 * Handles 0 (disabled), negative, NaN/non-finite, fractional, and exceeded
 * session counts safely without throwing or producing out-of-range ratios.
 *
 * @param {number} todaySessions
 * @param {number} goalSessions
 * @returns {{completed: number, target: number, ratio: number, reached: boolean, remaining: number, enabled: boolean}}
 */
export function computeDailyGoalProgress(todaySessions, goalSessions) {
    const completed = typeof todaySessions === 'number' && Number.isFinite(todaySessions)
        ? Math.max(0, Math.floor(todaySessions))
        : 0;

    const target = typeof goalSessions === 'number' && Number.isFinite(goalSessions)
        ? Math.max(0, Math.floor(goalSessions))
        : 0;

    const enabled = target > 0;
    if (!enabled) {
        return {
            completed,
            target: 0,
            ratio: 0,
            reached: false,
            remaining: 0,
            enabled: false,
        };
    }

    const ratio = Math.min(1, completed / target);
    const reached = completed >= target;
    const remaining = Math.max(0, target - completed);

    return {
        completed,
        target,
        ratio,
        reached,
        remaining,
        enabled: true,
    };
}

/**
 * Evaluates whether completing a focus session should emit the one-time-per-day
 * daily goal celebration notification.
 *
 * @param {object} params
 * @param {number} params.todaySessions - Completed focus sessions today (including the session just finished).
 * @param {number} params.goalSessions - Configured daily goal target (0 disables).
 * @param {string} params.todayDateKey - Local YYYY-MM-DD date key for today.
 * @param {string|null|undefined} [params.lastNotifiedDateKey=null] - Date key when notification was last emitted.
 * @param {number} [params.previousTodaySessions] - Optional count prior to this completion to ensure threshold crossing.
 * @returns {boolean}
 */
export function shouldNotifyDailyGoalReached({
    todaySessions,
    goalSessions,
    todayDateKey,
    lastNotifiedDateKey = null,
    previousTodaySessions,
} = {}) {
    if (typeof todayDateKey !== 'string' || !todayDateKey.trim())
        return false;

    if (lastNotifiedDateKey === todayDateKey)
        return false;

    const progress = computeDailyGoalProgress(todaySessions, goalSessions);
    if (!progress.enabled || !progress.reached)
        return false;

    if (previousTodaySessions !== undefined) {
        const prev = typeof previousTodaySessions === 'number' && Number.isFinite(previousTodaySessions)
            ? Math.max(0, Math.floor(previousTodaySessions))
            : 0;
        if (prev >= progress.target)
            return false;
    }

    return true;
}

/**
 * Formats a concise session count label for UI display.
 *
 * @param {{completed: number, target: number, enabled: boolean}} progress
 * @returns {string}
 */
export function formatDailyGoalCount(progress) {
    if (!progress || !progress.enabled)
        return 'Off';

    const noun = progress.target === 1 ? 'session' : 'sessions';
    return `${progress.completed} / ${progress.target} ${noun}`;
}
