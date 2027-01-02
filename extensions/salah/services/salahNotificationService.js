/**
 * extensions/salah/services/salahNotificationService.js
 *
 * Single responsibility: dispatch native GNOME Shell notifications and optional
 * completion sounds for prayer reminders and exact prayer times, with strict
 * per-day deduplication and opt-in Silent Prayer Mode integration.
 */

import Gio from 'gi://Gio';

const Main = await import('resource:///org/gnome/shell/ui/main.js').catch(() => null);
const MessageTray = await import('resource:///org/gnome/shell/ui/messageTray.js').catch(() => null);
const {evaluateSalahReminders} = await import('../lib/shared/salah/salahReminderLogic.js')
    .catch(() => import('../../../shared/salah/salahReminderLogic.js'));
const {normalizeTranslator} = await import('../lib/shared/salah/salahTranslator.js')
    .catch(() => import('../../../shared/salah/salahTranslator.js'));

const N_ = s => s;

export const SILENT_MODE_ICON = 'audio-volume-muted-symbolic';
export const UNMUTE_ACTION_LABEL = N_('Unmute Now');

export class SalahNotificationService {
    constructor(settings, {silentModeService = null, mainModule = Main, messageTrayModule = MessageTray, t, tn, tp} = {}) {
        this._settings = settings;
        this._silentModeService = silentModeService;
        this._main = mainModule;
        this._messageTray = messageTrayModule;
        this._translator = (t && typeof t === 'object')
            ? normalizeTranslator(t)
            : normalizeTranslator({t, tn, tp});
        this._t = this._translator.t;
        this._notificationSource = null;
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
        silentModeEnabled,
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
            t: this._translator,
        });

        const shouldUseSilentMode = silentModeEnabled ?? this._readSilentModeEnabled();

        for (const item of triggered) {
            this._firedKeys.add(item.key);
            const activateSilent = item.kind === 'at' && shouldUseSilentMode && Boolean(this._silentModeService);
            if (activateSilent) {
                Promise.resolve(this._silentModeService.activate()).catch(() => {
                    // Best-effort silent mode activation
                });
            }
            this._dispatch(item, soundEnabled, {silentActive: activateSilent});
        }

        return triggered;
    }

    _readSilentModeEnabled() {
        try {
            return Boolean(this._settings?.get_boolean?.('silent-mode-enabled') ?? false);
        } catch {
            return false;
        }
    }

    _ensureSource(iconName) {
        const tray = this._main?.messageTray;
        const MT = this._messageTray;
        if (!tray || !MT?.Source)
            return null;

        if (this._notificationSource) {
            if (iconName && this._notificationSource.iconName !== iconName)
                this._notificationSource.iconName = iconName;
            return this._notificationSource;
        }

        const source = new MT.Source({
            title: this._t('Nomon Salah'),
            iconName: iconName || 'preferences-system-time-symbolic',
        });
        this._notificationSource = source;
        source.connect?.('destroy', () => {
            if (this._notificationSource === source)
                this._notificationSource = null;
        });
        tray.add?.(source);
        return source;
    }

    _dispatch(item, soundEnabled, {silentActive = false} = {}) {
        const shouldPlaySound = !silentActive && (soundEnabled ?? this._settings.get_boolean('sound-enabled'));
        if (shouldPlaySound)
            this._playSound(item.title);

        if (silentActive) {
            const body = this._t('{body} · Silent Mode active').replace('{body}', item.body);
            const source = this._ensureSource(SILENT_MODE_ICON);
            const MT = this._messageTray;
            if (source && MT?.Notification) {
                try {
                    const gicon = typeof Gio.ThemedIcon?.new === 'function'
                        ? Gio.ThemedIcon.new(SILENT_MODE_ICON)
                        : null;
                    const notification = new MT.Notification({
                        source,
                        title: item.title,
                        body,
                        ...(gicon ? {gicon} : {}),
                    });
                    notification.addAction?.(this._t(UNMUTE_ACTION_LABEL), () => {
                        this._silentModeService?.restore?.({manual: true});
                    });
                    source.addNotification?.(notification);
                    return;
                } catch {
                    // Fall back to Main.notify below
                }
            }
            try {
                this._main?.notify?.(item.title, body);
            } catch {
                // Notification daemon unavailable
            }
            return;
        }

        try {
            this._main?.notify?.(item.title, item.body);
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

    dispose() {
        const source = this._notificationSource;
        this._notificationSource = null;
        if (source) {
            try {
                source.destroy?.();
            } catch {
                // Already destroyed
            }
        }
    }
}
