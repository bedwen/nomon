/**
 * extensions/focus/services/focusFeedbackService.js
 *
 * Single responsibility: play completion sound and show a native GNOME Shell
 * notification when a focus or break phase finishes.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {FOCUS_PHASES, getPhaseLabel} from '../lib/shared/focusTimerLogic.js';

export class FocusFeedbackService {
    constructor(settings) {
        this._settings = settings;
    }

    notifyPhaseFinished({finishedPhase, nextPhase}, {locked = false, suppressNotification = false} = {}) {
        if (this._settings.get_boolean('sound-enabled'))
            this._playCompletionSound();

        if (!locked && !suppressNotification && this._settings.get_boolean('notifications-enabled'))
            this._showNotification(finishedPhase, nextPhase);
    }

    notifyAppUnavailable() {
        const title = 'Nomon Focus app unavailable';
        const body = 'The nomon-focus companion app is not installed. Run "make install-focus-app" to install it.';

        try {
            Main.notify(title, body);
        } catch {
            // Notification daemon unavailable
        }
    }

    notifyDailyGoalReached(progress, {locked = false} = {}) {
        if (locked || !progress?.enabled || !progress?.reached)
            return;

        if (!this._settings.get_boolean('notifications-enabled'))
            return;

        const noun = progress.target === 1 ? 'session' : 'sessions';
        const title = 'Daily focus goal reached';
        const body = `Completed ${progress.completed} of ${progress.target} focus ${noun} today.`;

        try {
            Main.notify(title, body);
        } catch {
            // Notification daemon unavailable
        }
    }

    _playCompletionSound() {
        try {
            const player = global.display?.get_sound_player?.();
            player?.play_from_theme('complete', 'Nomon Focus timer finished', null);
        } catch {
            // Sound player unavailable (e.g., headless test session)
        }
    }

    _showNotification(finishedPhase, nextPhase) {
        const finishedLabel = getPhaseLabel(finishedPhase);
        const nextLabel = getPhaseLabel(nextPhase);
        const title = finishedPhase === FOCUS_PHASES.FOCUS
            ? 'Focus session complete'
            : `${finishedLabel} complete`;
        const body = `Ready for ${nextLabel}.`;

        try {
            Main.notify(title, body);
        } catch {
            // Notification daemon unavailable
        }
    }
}
