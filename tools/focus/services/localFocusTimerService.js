/**
 * tools/focus/services/localFocusTimerService.js
 *
 * Standalone Pomodoro timer engine used by the GTK 4 Focus app when the
 * focus@nomon.local Shell extension is absent or disabled. Reuses the exact
 * same pure domain logic from shared/focusTimerLogic.js.
 */

import GLib from 'gi://GLib';

import {
    DEFAULT_EXTEND_SEC,
    DEFAULT_FOCUS_CONFIG,
    FOCUS_STATUS,
    advanceTimerState,
    applyConfigToTimerState,
    createInitialTimerState,
    extendTimerState,
    normalizeFocusConfig,
    pauseTimerState,
    setPhaseState,
    setTagState,
    skipPhaseState,
    startTimerState,
    stopTimerState,
} from '../../../shared/focusTimerLogic.js';

export class LocalFocusTimerService {
    constructor(tracker, {
        config = DEFAULT_FOCUS_CONFIG,
        onStateChanged = null,
        onSessionCompleted = null,
        onPhaseFinished = null,
    } = {}) {
        this._tracker = tracker;
        this._config = normalizeFocusConfig({...DEFAULT_FOCUS_CONFIG, ...config});
        this._onStateChanged = onStateChanged;
        this._onSessionCompleted = onSessionCompleted;
        this._onPhaseFinished = onPhaseFinished;
        this._state = createInitialTimerState(this._config);
        this._tickSourceId = 0;
        this._lastTickUs = 0;
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._stopTicker();
            this._onStateChanged = null;
            this._onSessionCompleted = null;
            this._onPhaseFinished = null;
        });
    }

    getState() {
        return {
            ...this._state,
            remainingSec: Math.max(0, Math.ceil(this._state.remainingSec)),
            running: this._state.status === FOCUS_STATUS.RUNNING,
        };
    }

    updateConfig(config = {}) {
        if (this._disposed)
            return false;
        this._config = normalizeFocusConfig({...this._config, ...config});
        this._state = applyConfigToTimerState(this._state, this._config);
        this._emitState();
        return true;
    }

    _startTicker() {
        if (this._tickSourceId || this._disposed)
            return;

        this._lastTickUs = GLib.get_monotonic_time();
        this._tickSourceId = this._tracker.timeoutSeconds(1, () => {
            if (this._disposed || this._state.status !== FOCUS_STATUS.RUNNING) {
                this._tickSourceId = 0;
                return false;
            }
            const nowUs = GLib.get_monotonic_time();
            const elapsedSec = this._lastTickUs > 0
                ? Math.max(0, (nowUs - this._lastTickUs) / 1_000_000)
                : 1;
            this._lastTickUs = nowUs;

            const result = advanceTimerState(this._state, elapsedSec, this._config);
            this._state = result.state;

            if (result.phaseFinished) {
                if (this._state.status !== FOCUS_STATUS.RUNNING)
                    this._stopTicker();
                if (result.completedSession)
                    this._onSessionCompleted?.(result.completedSession);
                this._onPhaseFinished?.(result);
            }

            this._emitState();
            return this._state.status === FOCUS_STATUS.RUNNING;
        });
    }

    _stopTicker() {
        if (this._tickSourceId) {
            this._tracker.removeSource(this._tickSourceId);
            this._tickSourceId = 0;
        }
        this._lastTickUs = 0;
    }

    _emitState() {
        if (!this._disposed)
            this._onStateChanged?.(this.getState());
    }

    start(tag) {
        if (this._disposed)
            return false;
        this._state = startTimerState(this._state, this._config, {tag});
        this._startTicker();
        this._emitState();
        return true;
    }

    startWithDurationMinutes(minutes, tag) {
        if (this._disposed)
            return false;
        const safeMinutes = Number.isFinite(minutes) ? Math.max(1, Math.min(180, Math.round(minutes))) : 0;
        if (safeMinutes <= 0)
            return this.start(tag);
        const totalSec = safeMinutes * 60;
        const customConfig = {
            ...this._config,
            focusDurationMin: safeMinutes,
        };
        this._state = startTimerState({
            ...this._state,
            status: FOCUS_STATUS.IDLE,
            totalSec,
            remainingSec: totalSec,
        }, customConfig, {tag});
        this._startTicker();
        this._emitState();
        return true;
    }

    pause() {
        if (this._disposed || this._state.status !== FOCUS_STATUS.RUNNING)
            return false;
        this._state = pauseTimerState(this._state);
        this._stopTicker();
        this._emitState();
        return true;
    }

    toggle() {
        return this._state.status === FOCUS_STATUS.RUNNING ? this.pause() : this.start();
    }

    stop() {
        if (this._disposed)
            return false;
        this._stopTicker();
        this._state = stopTimerState(this._state, this._config);
        this._emitState();
        return true;
    }

    skip() {
        if (this._disposed)
            return false;
        this._state = skipPhaseState(this._state, this._config).state;
        if (this._state.status === FOCUS_STATUS.RUNNING) {
            this._stopTicker();
            this._startTicker();
        } else {
            this._stopTicker();
        }
        this._emitState();
        return true;
    }

    extend(deltaSec = DEFAULT_EXTEND_SEC) {
        if (this._disposed)
            return false;
        if (
            this._state.status !== FOCUS_STATUS.RUNNING &&
            this._state.status !== FOCUS_STATUS.PAUSED
        ) {
            return false;
        }
        const nextState = extendTimerState(this._state, deltaSec, Date.now());
        if (nextState === this._state)
            return false;
        this._state = nextState;
        this._emitState();
        return true;
    }

    setTag(tag) {
        if (this._disposed)
            return false;
        this._state = setTagState(this._state, tag, this._config);
        this._emitState();
        return true;
    }

    setPhase(phase) {
        if (this._disposed)
            return false;
        this._stopTicker();
        this._state = setPhaseState(this._state, phase, this._config);
        this._emitState();
        return true;
    }
}
