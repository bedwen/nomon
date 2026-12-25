/**
 * extensions/touchpad/services/actions/desktopToggleActions.js
 *
 * Domain action handler for GNOME desktop GSettings toggles:
 * Do Not Disturb, Night Light, and Dark Style.
 */

import Gio from 'gi://Gio';

const NOTIFICATIONS_SCHEMA = 'org.gnome.desktop.notifications';
const SHOW_BANNERS_KEY = 'show-banners';

const COLOR_PLUGINS_SCHEMA = 'org.gnome.settings-daemon.plugins.color';
const NIGHT_LIGHT_KEY = 'night-light-enabled';

const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const COLOR_SCHEME_KEY = 'color-scheme';

function defaultLoadSchemaSettings(schemaId) {
    try {
        const schemaSource = Gio.SettingsSchemaSource.get_default();
        const schema = schemaSource?.lookup(schemaId, true);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    } catch {
        // Schema unavailable
    }
    return null;
}

export function createDesktopToggleActions({loadSchemaSettings = defaultLoadSchemaSettings} = {}) {
    const settingsCache = new Map();

    const getExternalSettings = schemaId => {
        if (settingsCache.has(schemaId))
            return settingsCache.get(schemaId);
        const instance = loadSchemaSettings(schemaId) ?? null;
        settingsCache.set(schemaId, instance);
        return instance;
    };

    const readDndEnabled = () => {
        const s = getExternalSettings(NOTIFICATIONS_SCHEMA);
        if (!s)
            return false;
        try {
            return !s.get_boolean(SHOW_BANNERS_KEY);
        } catch {
            return false;
        }
    };

    const toggleDnd = () => {
        const s = getExternalSettings(NOTIFICATIONS_SCHEMA);
        if (!s)
            return null;
        try {
            const currentShowBanners = s.get_boolean(SHOW_BANNERS_KEY);
            s.set_boolean(SHOW_BANNERS_KEY, !currentShowBanners);
            const dndEnabled = currentShowBanners;
            return {
                label: 'Do Not Disturb',
                valueText: dndEnabled ? 'On' : 'Off',
                iconName: dndEnabled
                    ? 'notifications-disabled-symbolic'
                    : 'preferences-system-notifications-symbolic',
            };
        } catch {
            return null;
        }
    };

    const readNightLightEnabled = () => {
        const s = getExternalSettings(COLOR_PLUGINS_SCHEMA);
        if (!s)
            return false;
        try {
            return Boolean(s.get_boolean(NIGHT_LIGHT_KEY));
        } catch {
            return false;
        }
    };

    const toggleNightLight = () => {
        const s = getExternalSettings(COLOR_PLUGINS_SCHEMA);
        if (!s)
            return null;
        try {
            const next = !s.get_boolean(NIGHT_LIGHT_KEY);
            s.set_boolean(NIGHT_LIGHT_KEY, next);
            return {
                label: 'Night Light',
                valueText: next ? 'On' : 'Off',
                iconName: 'night-light-symbolic',
            };
        } catch {
            return null;
        }
    };

    const readDarkStyleEnabled = () => {
        const s = getExternalSettings(DESKTOP_INTERFACE_SCHEMA);
        if (!s)
            return false;
        try {
            return s.get_string(COLOR_SCHEME_KEY) === 'prefer-dark';
        } catch {
            return false;
        }
    };

    const toggleDarkStyle = () => {
        const s = getExternalSettings(DESKTOP_INTERFACE_SCHEMA);
        if (!s)
            return null;
        try {
            const nextDark = s.get_string(COLOR_SCHEME_KEY) !== 'prefer-dark';
            s.set_string(COLOR_SCHEME_KEY, nextDark ? 'prefer-dark' : 'default');
            return {
                label: 'Dark Style',
                valueText: nextDark ? 'On' : 'Off',
                iconName: 'dark-mode-symbolic',
            };
        } catch {
            return null;
        }
    };

    return {
        actionIds: ['dnd-toggle', 'night-light', 'dark-style'],

        executeTile(actionId) {
            if (actionId === 'dnd-toggle')
                return toggleDnd();
            if (actionId === 'night-light')
                return toggleNightLight();
            if (actionId === 'dark-style')
                return toggleDarkStyle();
            return null;
        },

        getState(actionId) {
            if (actionId === 'dnd-toggle') {
                const dnd = readDndEnabled();
                return {
                    label: 'Do Not Disturb',
                    valueText: dnd ? 'On' : 'Off',
                    level: dnd ? 1 : 0,
                    active: dnd,
                    iconName: dnd
                        ? 'notifications-disabled-symbolic'
                        : 'preferences-system-notifications-symbolic',
                };
            }
            if (actionId === 'night-light') {
                const enabled = readNightLightEnabled();
                return {
                    label: 'Night Light',
                    valueText: enabled ? 'On' : 'Off',
                    level: enabled ? 1 : 0,
                    active: enabled,
                    iconName: 'night-light-symbolic',
                };
            }
            if (actionId === 'dark-style') {
                const dark = readDarkStyleEnabled();
                return {
                    label: 'Dark Style',
                    valueText: dark ? 'On' : 'Off',
                    level: dark ? 1 : 0,
                    active: dark,
                    iconName: 'dark-mode-symbolic',
                };
            }
            return null;
        },

        dispose() {
            settingsCache.clear();
        },
    };
}
