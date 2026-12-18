/**
 * services/nightLightService.js
 *
 * Single responsibility: observe and toggle GNOME's Night Light setting
 * (org.gnome.settings-daemon.plugins.color :: night-light-enabled) via public
 * Gio.Settings APIs and ResourceTracker (event-driven, zero polling).
 */

import Gio from 'gi://Gio';

export const COLOR_PLUGINS_SCHEMA = 'org.gnome.settings-daemon.plugins.color';
export const NIGHT_LIGHT_ENABLED_KEY = 'night-light-enabled';

export class NightLightService {
    constructor(tracker, onChange, {settings = undefined} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._colorSettings = settings !== undefined ? settings : this._loadSettings();
        this._disposed = false;

        if (this._colorSettings) {
            this._tracker.connect(
                this._colorSettings,
                `changed::${NIGHT_LIGHT_ENABLED_KEY}`,
                () => this._emit()
            );
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._colorSettings = null;
            this._onChange = null;
            this._tracker = null;
        });

        this._emit();
    }

    _loadSettings() {
        try {
            const schemaSource = Gio.SettingsSchemaSource.get_default();
            const schema = schemaSource?.lookup(COLOR_PLUGINS_SCHEMA, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Color plugin schema unavailable in this environment
        }
        return null;
    }

    getState() {
        if (this._disposed || !this._colorSettings)
            return {available: false, enabled: false};

        try {
            return {
                available: true,
                enabled: Boolean(this._colorSettings.get_boolean(NIGHT_LIGHT_ENABLED_KEY)),
            };
        } catch {
            return {available: false, enabled: false};
        }
    }

    toggle() {
        if (this._disposed || !this._colorSettings)
            return false;

        try {
            const current = Boolean(this._colorSettings.get_boolean(NIGHT_LIGHT_ENABLED_KEY));
            this._colorSettings.set_boolean(NIGHT_LIGHT_ENABLED_KEY, !current);
            return true;
        } catch {
            return false;
        }
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this.getState());
    }
}
