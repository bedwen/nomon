/**
 * extensions/focus/services/focusFeedbackService.js
 *
 * Single responsibility: play completion sound and show a native GNOME Shell
 * notification when a focus or break phase finishes.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {FOCUS_PHASES, getPhaseLabel} from '../lib/shared/focusTimerLogic.js';

export class FocusFeedbackService {
    constructor(settings, {translator = null} = {}) {
        this._settings = settings;
        this._t = typeof translator === 'function'
            ? translator
            : (typeof translator?.t === 'function' ? translator.t : s => s);
        this._tn = typeof translator?.tn === 'function'
            ? translator.tn
            : ((s, p, n) => (n === 1 ? s : p));
    }

    notifyPhaseFinished({finishedPhase, nextPhase}, {locked = false, suppressNotification = false} = {}) {
        if (this._settings.get_boolean('sound-enabled'))
            this._playCompletionSound();

        if (!locked && !suppressNotification && this._settings.get_boolean('notifications-enabled'))
            this._showNotification(finishedPhase, nextPhase);
    }

    notifyAppUnavailable() {
        const title = this._t('Nomon Focus app unavailable');
        const body = this._t('The nomon-focus companion app is not installed. Run "make install-focus-app" to install it.');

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

        const noun = this._tn('session', 'sessions', progress.target);
        const title = this._t('Daily focus goal reached');
        const body = this._t('Completed %d of %d focus %s today.')
            .replace('%d', String(progress.completed))
            .replace('%d', String(progress.target))
            .replace('%s', noun);

        try {
            Main.notify(title, body);
        } catch {
            // Notification daemon unavailable
        }
    }

    _playCompletionSound() {
        try {
            const player = global.display?.get_sound_player?.();
            player?.play_from_theme('complete', this._t('Nomon Focus timer finished'), null);
        } catch {
            // Sound player unavailable (e.g., headless test session)
        }
    }

    _showNotification(finishedPhase, nextPhase) {
        const finishedLabel = getPhaseLabel(finishedPhase, this._t);
        const nextLabel = getPhaseLabel(nextPhase, this._t);
        const title = finishedPhase === FOCUS_PHASES.FOCUS
            ? this._t('Focus session complete')
            : this._t('%s complete').replace('%s', finishedLabel);
        const body = this._t('Ready for %s.').replace('%s', nextLabel);

        try {
            Main.notify(title, body);
        } catch {
            // Notification daemon unavailable
        }
    }
}
