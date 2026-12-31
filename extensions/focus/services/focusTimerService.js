/**
 * extensions/focus/services/focusTimerService.js
 *
 * Single responsibility: manage the live Pomodoro timer state machine,
 * drift-free monotonic tick scheduling, and GSettings configuration binding.
 */

import GLib from 'gi://GLib';

import {
    DEFAULT_EXTEND_SEC,
    FOCUS_STATUS,
    advanceTimerState,
    applyConfigToTimerState,
    createInitialTimerState,
    extendTimerState,
    pauseTimerState,
    setPhaseState,
    setTagState,
    skipPhaseState,
    startTimerState,
    stopTimerState,
} from '../lib/shared/focusTimerLogic.js';
import {serializeTimerState} from '../logic/focusValidationLogic.js';

const WATCHED_KEYS = [
    'focus-duration-min',
    'short-break-min',
    'long-break-min',
    'sessions-before-long-break',
    'auto-start-breaks',
    'auto-start-focus',
    'default-tag',
    'display-mode',
    'auto-dnd',
    'sound-enabled',
];

export class FocusTimerService {
    constructor(tracker, settings, {
        onStateChanged = null,
        onSessionCompleted = null,
        onPhaseFinished = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onStateChanged = onStateChanged;
        this._onSessionCompleted = onSessionCompleted;
        this._onPhaseFinished = onPhaseFinished;
        this._disposed = false;
        this._tickSourceId = 0;
        this._lastTickUs = 0;
        this._lastEmittedStateJson = null;

        this._cachedConfig = null;
        this._cachedDisplayMode = 'companion';
        this._cachedAutoDnd = true;
        this._cachedSoundEnabled = false;
        this._refreshSettingsCache();

        this._state = createInitialTimerState(this._cachedConfig);

        for (const key of WATCHED_KEYS) {
            this._tracker.connect(this._settings, `changed::${key}`, () => {
                if (this._disposed)
                    return;
                this._refreshSettingsCache();
                this._state = applyConfigToTimerState(this._state, this._cachedConfig);
                this._emitState();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._stopTicker();
            this._onStateChanged = null;
            this._onSessionCompleted = null;
            this._onPhaseFinished = null;
        });
    }

    _refreshSettingsCache() {
        this._cachedConfig = {
            focusDurationMin: this._settings.get_int('focus-duration-min'),
            shortBreakMin: this._settings.get_int('short-break-min'),
            longBreakMin: this._settings.get_int('long-break-min'),
            sessionsBeforeLongBreak: this._settings.get_int('sessions-before-long-break'),
            autoStartBreaks: this._settings.get_boolean('auto-start-breaks'),
            autoStartFocus: this._settings.get_boolean('auto-start-focus'),
            defaultTag: this._settings.get_string('default-tag'),
        };
        this._cachedDisplayMode = this._settings.get_string('display-mode');
        this._cachedAutoDnd = this._settings.get_boolean('auto-dnd');
        this._cachedSoundEnabled = this._settings.get_boolean('sound-enabled');
    }

    getState() {
        return {
            ...this._state,
            remainingSec: Math.max(0, Math.ceil(this._state.remainingSec)),
            running: this._state.status === FOCUS_STATUS.RUNNING,
            displayMode: this._cachedDisplayMode,
            autoDnd: this._cachedAutoDnd,
            soundEnabled: this._cachedSoundEnabled,
        };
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
            this._onTick();
            if (this._state.status !== FOCUS_STATUS.RUNNING) {
                this._tickSourceId = 0;
                return false;
            }
            return true;
        });
    }

    _stopTicker() {
        if (this._tickSourceId) {
            this._tracker.removeSource(this._tickSourceId);
            this._tickSourceId = 0;
        }
        this._lastTickUs = 0;
    }

    _onTick() {
        const nowUs = GLib.get_monotonic_time();
        const elapsedSec = this._lastTickUs > 0
            ? Math.max(0, (nowUs - this._lastTickUs) / 1_000_000)
            : 1;
        this._lastTickUs = nowUs;

        const result = advanceTimerState(this._state, elapsedSec, this._cachedConfig);
        this._state = result.state;

        if (result.phaseFinished && this._state.status !== FOCUS_STATUS.RUNNING)
            this._stopTicker();

        this._emitState();

        if (result.phaseFinished) {
            if (result.completedSession)
                this._onSessionCompleted?.(result.completedSession);
            this._onPhaseFinished?.({
                finishedPhase: result.finishedPhase,
                nextPhase: result.nextPhase,
                completedSession: result.completedSession,
                state: this.getState(),
            });
        }
    }

    _emitState() {
        if (this._disposed)
            return false;
        const nextState = this.getState();
        const serialized = serializeTimerState(nextState);
        if (serialized === this._lastEmittedStateJson)
            return false;
        this._lastEmittedStateJson = serialized;
        this._onStateChanged?.(nextState);
        return true;
    }

    start(tag) {
        if (this._disposed)
            return false;
        this._state = startTimerState(this._state, this._cachedConfig, {tag});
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
            ...this._cachedConfig,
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
        if (this._disposed)
            return false;
        if (this._state.status !== FOCUS_STATUS.RUNNING)
            return false;
        this._state = pauseTimerState(this._state);
        this._stopTicker();
        this._emitState();
        return true;
    }

    toggle() {
        if (this._disposed)
            return false;
        return this._state.status === FOCUS_STATUS.RUNNING
            ? this.pause()
            : this.start();
    }

    stop() {
        if (this._disposed)
            return false;
        this._stopTicker();
        this._state = stopTimerState(this._state, this._cachedConfig);
        this._emitState();
        return true;
    }

    skip() {
        if (this._disposed)
            return false;
        this._stopTicker();
        const {state} = skipPhaseState(this._state, this._cachedConfig);
        this._state = state;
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
        this._state = setTagState(this._state, tag, this._cachedConfig);
        this._emitState();
        return true;
    }

    setPhase(phase) {
        if (this._disposed)
            return false;
        this._stopTicker();
        this._state = setPhaseState(this._state, phase, this._cachedConfig);
        this._emitState();
        return true;
    }

    setSoundEnabled(enabled) {
        if (this._disposed)
            return false;
        const next = Boolean(enabled);
        if (this._settings.get_boolean('sound-enabled') !== next)
            this._settings.set_boolean('sound-enabled', next);
        return true;
    }
}
