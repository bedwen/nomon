/**
 * extensions/focus/services/focusLockscreenService.js
 *
 * Single responsibility: observe GNOME Shell `sessionMode` (`unlock-dialog`)
 * and `screenShield` lock state transitions, keep the timer ticking by default
 * across lockscreen, and coordinate opt-in lockscreen pause / unlock resume.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    LOCKSCREEN_ACTIONS,
    clearLockscreenPauseFlag,
    createLockscreenState,
    evaluateLockscreenTransition,
    isLockscreenActive,
} from '../logic/focusLockscreenLogic.js';

export class FocusLockscreenService {
    constructor(tracker, settings, {
        getTimerStatus = () => 'idle',
        onLockStateChanged = null,
        onPauseForLock = null,
        onResumeFromLock = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._getTimerStatus = getTimerStatus;
        this._onLockStateChanged = onLockStateChanged;
        this._onPauseForLock = onPauseForLock;
        this._onResumeFromLock = onResumeFromLock;
        this._state = createLockscreenState();
        this._hasEmittedInitial = false;
        this._disposed = false;

        if (Main.sessionMode)
            this._tracker.connect(Main.sessionMode, 'updated', () => this.sync());

        if (Main.screenShield) {
            try {
                this._tracker.connect(Main.screenShield, 'locked-changed', () => this.sync());
            } catch {
                // Signal unavailable on this Shell build
            }
            try {
                this._tracker.connect(Main.screenShield, 'active-changed', () => this.sync());
            } catch {
                // Signal unavailable on this Shell build
            }
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._state = createLockscreenState();
            this._getTimerStatus = null;
            this._onLockStateChanged = null;
            this._onPauseForLock = null;
            this._onResumeFromLock = null;
            this._settings = null;
            this._tracker = null;
        });
    }

    isLocked() {
        if (this._disposed)
            return false;

        return isLockscreenActive({
            currentMode: Main.sessionMode?.currentMode ?? null,
            isLocked: Boolean(Main.sessionMode?.isLocked),
            screenShieldLocked: Boolean(Main.screenShield?.locked),
            screenShieldActive: Boolean(Main.screenShield?.active),
        });
    }

    onTimerStateChanged(timerState) {
        if (this._disposed)
            return;
        if (timerState?.status !== 'paused' && this._state.pausedByLockscreen)
            this._state = clearLockscreenPauseFlag(this._state);
    }

    sync() {
        if (this._disposed)
            return;

        const locked = this.isLocked();
        const prevLocked = this._state.locked;
        const timerStatus = this._getTimerStatus?.() ?? 'idle';
        const pauseOnLockscreen = Boolean(this._settings?.get_boolean('pause-on-lockscreen'));
        const autoResumeAfterUnlock = Boolean(this._settings?.get_boolean('auto-resume-after-unlock'));

        const {state, action} = evaluateLockscreenTransition(this._state, {
            locked,
            timerStatus,
            pauseOnLockscreen,
            autoResumeAfterUnlock,
        });
        this._state = state;

        if (!this._hasEmittedInitial || prevLocked !== state.locked) {
            this._hasEmittedInitial = true;
            this._onLockStateChanged?.(state.locked);
        }

        if (action === LOCKSCREEN_ACTIONS.PAUSE)
            this._onPauseForLock?.();
        else if (action === LOCKSCREEN_ACTIONS.RESUME)
            this._onResumeFromLock?.();
    }
}
