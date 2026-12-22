/**
 * services/themeService.js
 *
 * Single responsibility: observe GNOME's Light color-scheme preference
 * (`org.gnome.desktop.interface` `color-scheme`) and High Contrast
 * accessibility setting (`org.gnome.desktop.a11y.interface` `high-contrast`),
 * with safe fallback to St.Settings when available.
 */

import Gio from 'gi://Gio';

import {resolveIslandThemeState} from '../logic/themeLogic.js';

const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const COLOR_SCHEME_KEY = 'color-scheme';
const A11Y_INTERFACE_SCHEMA = 'org.gnome.desktop.a11y.interface';
const HIGH_CONTRAST_KEY = 'high-contrast';

function loadSchemaSettings(schemaId) {
    try {
        const source = Gio.SettingsSchemaSource.get_default();
        const schema = source?.lookup(schemaId, true);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    } catch {
        // Schema unavailable in this environment
    }
    return null;
}

export class ThemeService {
    constructor(tracker, onChange, {
        interfaceSettings = undefined,
        a11ySettings = undefined,
        stSettings = undefined,
        preferLightEnum = null,
    } = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._interfaceSettings = interfaceSettings !== undefined
            ? interfaceSettings
            : loadSchemaSettings(INTERFACE_SCHEMA);
        this._a11ySettings = a11ySettings !== undefined
            ? a11ySettings
            : loadSchemaSettings(A11Y_INTERFACE_SCHEMA);
        this._stSettings = stSettings !== undefined ? stSettings : null;
        this._preferLightEnum = preferLightEnum;
        this._lastState = null;
        this._disposed = false;

        if (this._interfaceSettings && typeof this._interfaceSettings.connect === 'function') {
            this._tracker.connect(this._interfaceSettings, `changed::${COLOR_SCHEME_KEY}`, () => {
                this.sync();
            });
        }

        if (this._a11ySettings && typeof this._a11ySettings.connect === 'function') {
            this._tracker.connect(this._a11ySettings, `changed::${HIGH_CONTRAST_KEY}`, () => {
                this.sync();
            });
        }

        if (this._stSettings && typeof this._stSettings.connect === 'function') {
            this._tracker.connect(this._stSettings, 'notify::color-scheme', () => {
                this.sync();
            });
            this._tracker.connect(this._stSettings, 'notify::high-contrast', () => {
                this.sync();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onChange = null;
            this._interfaceSettings = null;
            this._a11ySettings = null;
            this._stSettings = null;
            this._lastState = null;
        });

        this.sync();
    }

    getState() {
        let colorScheme = 'default';
        if (this._interfaceSettings) {
            try {
                if (!this._interfaceSettings.settings_schema ||
                    this._interfaceSettings.settings_schema.has_key(COLOR_SCHEME_KEY))
                    colorScheme = this._interfaceSettings.get_string(COLOR_SCHEME_KEY);
            } catch {
                colorScheme = 'default';
            }
        } else if (this._stSettings && this._stSettings.color_scheme !== undefined) {
            colorScheme = this._stSettings.color_scheme;
        }

        let highContrast = false;
        if (this._a11ySettings) {
            try {
                if (!this._a11ySettings.settings_schema ||
                    this._a11ySettings.settings_schema.has_key(HIGH_CONTRAST_KEY))
                    highContrast = Boolean(this._a11ySettings.get_boolean(HIGH_CONTRAST_KEY));
            } catch {
                highContrast = false;
            }
        } else if (this._stSettings && this._stSettings.high_contrast !== undefined) {
            highContrast = Boolean(this._stSettings.high_contrast);
        }

        return resolveIslandThemeState({
            colorScheme,
            highContrast,
            preferLightEnum: this._preferLightEnum,
        });
    }

    sync() {
        if (this._disposed)
            return;

        const next = this.getState();
        if (this._lastState &&
            this._lastState.isLight === next.isLight &&
            this._lastState.isHighContrast === next.isHighContrast)
            return;

        this._lastState = next;
        this._onChange?.(next);
    }
}
