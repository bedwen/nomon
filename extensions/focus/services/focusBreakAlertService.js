/**
 * extensions/focus/services/focusBreakAlertService.js
 *
 * Single responsibility: coordinate break alert lifecycle, 5-minute snooze
 * scheduling, and fullscreen/lockscreen suppression, emitting presentation
 * updates to the composition root without importing any UI modules.
 */

import GLib from 'gi://GLib';

import {FOCUS_PHASES, FOCUS_STATUS} from '../lib/shared/focusTimerLogic.js';
import {
    SNOOZE_DURATION_SEC,
    activateBreakAlert,
    createBreakAlertState,
    dismissBreakAlert,
    normalizeBreakAlertMode,
    resolveBreakAlertPresentation,
    shouldTriggerBreakAlert,
    snoozeBreakAlert,
} from '../logic/focusBreakAlertLogic.js';

export class FocusBreakAlertService {
    constructor(tracker, settings, {
        onPresentationChanged = null,
        onStartBreak = null,
        onPauseBreak = null,
        onSkipBreak = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onPresentationChanged = onPresentationChanged;
        this._onStartBreak = onStartBreak;
        this._onPauseBreak = onPauseBreak;
        this._onSkipBreak = onSkipBreak;

        this._alertState = createBreakAlertState();
        this._timerState = null;
        this._primaryFullscreen = false;
        this._anyMonitorFullscreen = false;
        this._locked = false;
        this._snoozeSourceId = 0;
        this._disposed = false;
        this._breakAlertMode = this._readBreakAlertMode();

        this._tracker.connect(this._settings, 'changed::break-alert-mode', () => {
            if (this._disposed)
                return;
            this._breakAlertMode = this._readBreakAlertMode();
            if (this._getBreakAlertMode() === 'none') {
                this._cancelSnoozeTimer();
                this._alertState = dismissBreakAlert();
            }
            this._emitPresentation();
        });

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._cancelSnoozeTimer();
            this._alertState = createBreakAlertState();
            this._onPresentationChanged = null;
            this._onStartBreak = null;
            this._onPauseBreak = null;
            this._onSkipBreak = null;
            this._settings = null;
            this._tracker = null;
        });
    }

    _readBreakAlertMode() {
        try {
            return normalizeBreakAlertMode(this._settings?.get_string('break-alert-mode'));
        } catch {
            return 'banner';
        }
    }

    _getBreakAlertMode() {
        return this._breakAlertMode;
    }

    _cancelSnoozeTimer() {
        if (this._snoozeSourceId) {
            this._tracker?.removeSource(this._snoozeSourceId);
            this._snoozeSourceId = 0;
        }
    }

    _emitPresentation() {
        if (this._disposed)
            return {visible: false, mode: this._getBreakAlertMode(), suppressedReason: 'inactive'};

        const presentation = resolveBreakAlertPresentation({
            alertState: this._alertState,
            breakAlertMode: this._getBreakAlertMode(),
            primaryFullscreen: this._primaryFullscreen,
            anyMonitorFullscreen: this._anyMonitorFullscreen,
            locked: this._locked,
        });

        this._onPresentationChanged?.({
            ...presentation,
            breakPhase: this._alertState.breakPhase,
            timerState: this._timerState,
        });
        return presentation;
    }

    onPhaseFinished(info) {
        if (this._disposed || !info)
            return {visible: false, mode: this._getBreakAlertMode(), suppressedReason: 'inactive'};

        if (info.state)
            this._timerState = info.state;

        const mode = this._getBreakAlertMode();
        if (!shouldTriggerBreakAlert({
            finishedPhase: info.finishedPhase,
            nextPhase: info.nextPhase,
            breakAlertMode: mode,
        })) {
            return {
                visible: false,
                mode,
                suppressedReason: mode === 'none' ? 'none' : 'inactive',
            };
        }

        this._cancelSnoozeTimer();
        this._alertState = activateBreakAlert(this._alertState, {
            breakPhase: info.nextPhase,
        });
        return this._emitPresentation();
    }

    updateTimerState(timerState) {
        if (this._disposed)
            return;

        this._timerState = timerState;

        if (timerState?.phase === FOCUS_PHASES.FOCUS && (this._alertState.active || this._snoozeSourceId)) {
            this._cancelSnoozeTimer();
            this._alertState = dismissBreakAlert();
            this._emitPresentation();
            return;
        }

        if (this._alertState.active)
            this._emitPresentation();
    }

    updateFullscreen(fullscreenState) {
        if (this._disposed)
            return;

        let nextPrimary = false;
        let nextAny = false;
        if (fullscreenState && typeof fullscreenState === 'object') {
            nextPrimary = Boolean(fullscreenState.primaryFullscreen);
            nextAny = Boolean(fullscreenState.anyMonitorFullscreen) || nextPrimary;
        } else {
            nextPrimary = Boolean(fullscreenState);
            nextAny = nextPrimary;
        }

        if (
            this._primaryFullscreen === nextPrimary &&
            this._anyMonitorFullscreen === nextAny
        ) {
            return;
        }

        this._primaryFullscreen = nextPrimary;
        this._anyMonitorFullscreen = nextAny;
        this._emitPresentation();
    }

    updateLocked(locked) {
        if (this._disposed)
            return;

        const next = Boolean(locked);
        if (this._locked === next)
            return;

        this._locked = next;
        this._emitPresentation();
    }

    startBreak() {
        if (this._disposed)
            return;

        this._cancelSnoozeTimer();
        this._alertState = dismissBreakAlert();
        this._emitPresentation();

        if (this._timerState?.status !== FOCUS_STATUS.RUNNING)
            this._onStartBreak?.();
    }

    snoozeBreak(snoozeSec = SNOOZE_DURATION_SEC) {
        if (this._disposed)
            return;

        this._cancelSnoozeTimer();
        const nowMs = Math.floor(GLib.get_monotonic_time() / 1000);
        const safeSec = Number.isFinite(snoozeSec) && snoozeSec > 0
            ? Math.round(snoozeSec)
            : SNOOZE_DURATION_SEC;

        this._alertState = snoozeBreakAlert(this._alertState, {
            nowMs,
            snoozeSec: safeSec,
        });

        if (
            this._timerState?.phase !== FOCUS_PHASES.FOCUS &&
            this._timerState?.status === FOCUS_STATUS.RUNNING
        ) {
            this._onPauseBreak?.();
        }

        this._emitPresentation();

        if (this._alertState.breakPhase) {
            const targetPhase = this._alertState.breakPhase;
            this._snoozeSourceId = this._tracker.timeoutSeconds(safeSec, () => {
                this._snoozeSourceId = 0;
                if (this._disposed)
                    return false;
                if (this._timerState?.phase === FOCUS_PHASES.FOCUS)
                    return false;
                if (this._getBreakAlertMode() === 'none')
                    return false;
                this._alertState = activateBreakAlert(this._alertState, {
                    breakPhase: targetPhase,
                });
                this._emitPresentation();
                return false;
            });
        }
    }

    skipBreak() {
        if (this._disposed)
            return;

        this._cancelSnoozeTimer();
        this._alertState = dismissBreakAlert();
        this._emitPresentation();
        this._onSkipBreak?.();
    }

    dismiss() {
        if (this._disposed)
            return;

        this._cancelSnoozeTimer();
        this._alertState = dismissBreakAlert();
        this._emitPresentation();
    }
}
