/**
 * extensions/focus/services/focusDndService.js
 *
 * Single responsibility: enable Do Not Disturb (show-banners = false) during
 * active focus sessions when auto-dnd is enabled, and faithfully restore the
 * user's previous preference on pause, stop, break, setting toggle, or disable().
 */

import Gio from 'gi://Gio';

import {FOCUS_PHASES, FOCUS_STATUS} from '../lib/shared/focusTimerLogic.js';

const DESKTOP_NOTIFICATIONS_SCHEMA = 'org.gnome.desktop.notifications';
const SHOW_BANNERS_KEY = 'show-banners';

export class FocusDndService {
    constructor(tracker, settings) {
        this._tracker = tracker;
        this._settings = settings;
        this._desktopSettings = this._loadDesktopSettings();
        this._savedShowBanners = null;
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this.restore();
            this._disposed = true;
            this._desktopSettings = null;
        });
    }

    _loadDesktopSettings() {
        try {
            const schemaSource = Gio.SettingsSchemaSource.get_default();
            const schema = schemaSource?.lookup(DESKTOP_NOTIFICATIONS_SCHEMA, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Desktop notifications schema unavailable
        }
        return null;
    }

    sync(timerState) {
        if (this._disposed || !this._desktopSettings)
            return;

        const autoDnd = Boolean(this._settings.get_boolean('auto-dnd'));
        const shouldSilence = Boolean(
            autoDnd &&
            timerState?.status === FOCUS_STATUS.RUNNING &&
            timerState?.phase === FOCUS_PHASES.FOCUS
        );

        if (shouldSilence) {
            try {
                if (this._savedShowBanners === null)
                    this._savedShowBanners = this._desktopSettings.get_boolean(SHOW_BANNERS_KEY);
                if (this._desktopSettings.get_boolean(SHOW_BANNERS_KEY))
                    this._desktopSettings.set_boolean(SHOW_BANNERS_KEY, false);
            } catch (err) {
                console.error('[Nomon Focus] Failed to enable Do Not Disturb:', err);
            }
        } else {
            this.restore();
        }
    }

    restore() {
        if (!this._desktopSettings || this._savedShowBanners === null)
            return;

        const previous = this._savedShowBanners;
        this._savedShowBanners = null;
        try {
            this._desktopSettings.set_boolean(SHOW_BANNERS_KEY, previous);
        } catch (err) {
            console.error('[Nomon Focus] Failed to restore Do Not Disturb:', err);
        }
    }
}
