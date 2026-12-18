/**
 * services/dndService.js
 *
 * Single responsibility: observe and toggle GNOME's Do Not Disturb setting
 * (org.gnome.desktop.notifications :: show-banners) via public Gio.Settings
 * APIs and ResourceTracker (event-driven, zero polling).
 */

import Gio from 'gi://Gio';

const DESKTOP_NOTIFICATIONS_SCHEMA = 'org.gnome.desktop.notifications';
const SHOW_BANNERS_KEY = 'show-banners';

export class DndService {
    constructor(tracker, onChange) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._desktopSettings = this._loadSettings();
        this._disposed = false;

        if (this._desktopSettings) {
            this._tracker.connect(this._desktopSettings, `changed::${SHOW_BANNERS_KEY}`, () => {
                this._emit();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._desktopSettings = null;
            this._onChange = null;
        });

        this._emit();
    }

    _loadSettings() {
        try {
            const schemaSource = Gio.SettingsSchemaSource.get_default();
            const schema = schemaSource?.lookup(DESKTOP_NOTIFICATIONS_SCHEMA, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Desktop notifications schema unavailable in this environment
        }
        return null;
    }

    getState() {
        if (!this._desktopSettings)
            return {available: false, enabled: false};

        return {
            available: true,
            enabled: !this._desktopSettings.get_boolean(SHOW_BANNERS_KEY),
        };
    }

    toggle() {
        if (this._disposed || !this._desktopSettings)
            return false;

        const currentShowBanners = this._desktopSettings.get_boolean(SHOW_BANNERS_KEY);
        this._desktopSettings.set_boolean(SHOW_BANNERS_KEY, !currentShowBanners);
        return true;
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this.getState());
    }
}
