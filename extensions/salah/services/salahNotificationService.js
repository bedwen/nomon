/**
 * extensions/salah/services/salahNotificationService.js
 *
 * Single responsibility: dispatch native GNOME Shell notifications and optional
 * completion sounds for prayer reminders and exact prayer times, with strict
 * per-day deduplication.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {evaluateSalahReminders} from '../lib/shared/salah/salahReminderLogic.js';

export class SalahNotificationService {
    constructor(settings) {
        this._settings = settings;
        this._firedKeys = new Set();
        this._currentDateKey = '';
    }

    resetDeduplication() {
        this._firedKeys.clear();
    }

    evaluateAndNotify({
        nowMs,
        dateKey,
        prayerTimes,
        formatTime,
        reminderEnabled,
        reminderMinutes,
        notifyAtTime,
        soundEnabled,
    }) {
        if (this._currentDateKey !== dateKey) {
            this._firedKeys.clear();
            this._currentDateKey = dateKey;
        }

        const triggered = evaluateSalahReminders({
            nowMs,
            dateKey,
            prayerTimes,
            formatTime,
            reminderEnabled: reminderEnabled ?? this._settings.get_boolean('reminder-enabled'),
            reminderMinutes: reminderMinutes ?? this._settings.get_int('reminder-minutes'),
            notifyAtTime: notifyAtTime ?? this._settings.get_boolean('notify-at-time'),
            firedKeys: this._firedKeys,
        });

        for (const item of triggered) {
            this._firedKeys.add(item.key);
            this._dispatch(item, soundEnabled);
        }

        return triggered;
    }

    _dispatch(item, soundEnabled) {
        const shouldPlaySound = soundEnabled ?? this._settings.get_boolean('sound-enabled');
        if (shouldPlaySound)
            this._playSound(item.title);

        try {
            Main.notify(item.title, item.body);
        } catch {
            // Notification daemon unavailable
        }
    }

    _playSound(description) {
        try {
            const player = global.display?.get_sound_player?.();
            player?.play_from_theme('complete', description, null);
        } catch {
            // Sound player unavailable
        }
    }
}
