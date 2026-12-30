/**
 * extensions/focus/services/focusDailyGoalService.js
 *
 * Single responsibility: track the configured daily focus session goal and
 * trigger a one-time-per-day completion callback when a completed focus
 * session causes today's count to reach the daily goal.
 */

import {
    DEFAULT_DAILY_GOAL_SESSIONS,
    clampDailyGoalSessions,
    computeDailyGoalProgress,
    shouldNotifyDailyGoalReached,
} from '../logic/dailyGoalLogic.js';

export class FocusDailyGoalService {
    constructor(tracker, settings, {onGoalReached = null} = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onGoalReached = onGoalReached;
        this._disposed = false;
        this._lastNotifiedDateKey = null;
        this._goalSessions = this._readGoalSessions();

        if (this._settings && this._tracker) {
            this._tracker.connect(this._settings, 'changed::daily-goal-sessions', () => {
                if (this._disposed)
                    return;
                // Updating the setting only refreshes the cached target; never emits a notification.
                this._goalSessions = this._readGoalSessions();
            });
        }

        this._tracker?.addCleanup(() => {
            this._disposed = true;
            this._onGoalReached = null;
            this._settings = null;
        });
    }

    _readGoalSessions() {
        if (!this._settings)
            return DEFAULT_DAILY_GOAL_SESSIONS;
        try {
            return clampDailyGoalSessions(this._settings.get_int('daily-goal-sessions'));
        } catch {
            return DEFAULT_DAILY_GOAL_SESSIONS;
        }
    }

    getGoalSessions() {
        return this._goalSessions;
    }

    getLastNotifiedDateKey() {
        return this._lastNotifiedDateKey;
    }

    /**
     * Evaluates a newly completed focus session against the daily goal.
     * Emits `onGoalReached` at most once per local calendar day.
     *
     * @param {object} params
     * @param {number} params.todaySessions - Completed focus sessions today including this one.
     * @param {string} params.todayDateKey - Local YYYY-MM-DD key for today.
     * @param {number} [params.previousTodaySessions] - Count before this session completed.
     * @param {boolean} [params.locked=false] - Whether the lockscreen is currently active.
     * @returns {boolean} True if the one-time daily goal notification was triggered.
     */
    handleFocusSessionCompleted({
        todaySessions,
        todayDateKey,
        previousTodaySessions,
        locked = false,
    } = {}) {
        if (this._disposed)
            return false;

        const prev = previousTodaySessions !== undefined
            ? previousTodaySessions
            : Math.max(0, (Number.isFinite(todaySessions) ? Math.floor(todaySessions) : 0) - 1);

        const shouldNotify = shouldNotifyDailyGoalReached({
            todaySessions,
            goalSessions: this._goalSessions,
            todayDateKey,
            lastNotifiedDateKey: this._lastNotifiedDateKey,
            previousTodaySessions: prev,
        });

        if (!shouldNotify)
            return false;

        this._lastNotifiedDateKey = todayDateKey;
        const progress = computeDailyGoalProgress(todaySessions, this._goalSessions);
        this._onGoalReached?.({progress, todayDateKey, locked});
        return true;
    }
}
