/**
 * extensions/touchpad/services/actions/nomonEcosystemActions.js
 *
 * Domain action handler integrating Nomon Touchpad with sibling Nomon
 * extensions (Inset, Focus, Clip, and Island) using decoupled lookups,
 * safe GSettings probes, and non-blocking async D-Bus calls.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {dbusCall} from '../../lib/shared/async.js';

const INSET_UUID = 'inset@nomon.local';
const INSET_SCHEMA_ID = 'org.gnome.shell.extensions.nomon-inset';
const ISLAND_UUID = 'island@nomon.local';
const FOCUS_DBUS_NAME = 'org.nomon.Focus';
const FOCUS_DBUS_PATH = '/org/nomon/Focus';
const FOCUS_DBUS_IFACE = 'org.nomon.Focus';
const CLIP_DBUS_NAME = 'org.nomon.Clip';
const CLIP_DBUS_PATH = '/org/nomon/Clip';
const CLIP_DBUS_IFACE = 'org.nomon.Clip';
const ECOSYSTEM_DBUS_TIMEOUT_MS = 1200;

const INSET_SLOT_MAP = Object.freeze({
    'inset-tile-left': {slot: 'left', label: 'Inset', valueText: 'Tile Left', iconName: 'view-dual-symbolic'},
    'inset-tile-right': {slot: 'right', label: 'Inset', valueText: 'Tile Right', iconName: 'view-dual-symbolic'},
    'inset-tile-fill': {slot: 'fill', label: 'Inset', valueText: 'Fill Window', iconName: 'view-fullscreen-symbolic'},
});

function defaultOpenInsetSettings() {
    const defaultSource = Gio.SettingsSchemaSource.get_default();
    if (defaultSource) {
        try {
            const schema = defaultSource.lookup(INSET_SCHEMA_ID, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Fall through to local schema directories
        }
    }

    const dirs = [
        GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'gnome-shell',
            'extensions',
            INSET_UUID,
            'schemas',
        ]),
        GLib.build_filenamev([
            '/usr/share/gnome-shell/extensions',
            INSET_UUID,
            'schemas',
        ]),
    ];

    for (const dir of dirs) {
        try {
            const source = Gio.SettingsSchemaSource.new_from_directory(dir, defaultSource, false);
            const schema = source.lookup(INSET_SCHEMA_ID, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Directory or compiled schema unavailable
        }
    }
    return null;
}

export function createNomonEcosystemActions({
    tracker,
    onRequestCloseModal = null,
    extensionManager = Main.extensionManager,
    openInsetSettings = defaultOpenInsetSettings,
    dbusCallFn = dbusCall,
} = {}) {
    let requestCloseModal = onRequestCloseModal ?? null;
    let stateUpdatedCallback = null;
    let insetSettings = null;
    let insetSettingsProbed = false;
    let focusRunning = false;
    let disposed = false;

    const getInsetSettings = () => {
        if (insetSettingsProbed)
            return insetSettings;
        insetSettingsProbed = true;
        try {
            insetSettings = openInsetSettings() ?? null;
        } catch {
            insetSettings = null;
        }
        return insetSettings;
    };

    const readInsetBool = (key, fallback = false) => {
        const s = getInsetSettings();
        if (!s)
            return fallback;
        try {
            if (s.settings_schema && !s.settings_schema.has_key(key))
                return fallback;
            return Boolean(s.get_boolean(key));
        } catch {
            return fallback;
        }
    };

    const toggleInsetBool = (key, label, iconName) => {
        const s = getInsetSettings();
        if (!s) {
            return {
                label,
                valueText: 'Unavailable',
                iconName,
            };
        }
        try {
            if (s.settings_schema && !s.settings_schema.has_key(key)) {
                return {
                    label,
                    valueText: 'Unavailable',
                    iconName,
                };
            }
            const next = !s.get_boolean(key);
            s.set_boolean(key, next);
            return {
                label,
                valueText: next ? 'On' : 'Off',
                iconName,
            };
        } catch {
            return {
                label,
                valueText: 'Unavailable',
                iconName,
            };
        }
    };

    const invokeDbus = (busName, objectPath, iface, method, {onError = null} = {}) => {
        if (disposed || typeof dbusCallFn !== 'function') {
            onError?.();
            return;
        }
        const cancellable = tracker?.createCancellable?.() ?? null;
        Promise.resolve(dbusCallFn(busName, objectPath, iface, method, {
            timeoutMs: ECOSYSTEM_DBUS_TIMEOUT_MS,
            cancellable,
        }))
            .catch(() => {
                // Companion extension not running or call cancelled
                onError?.();
            })
            .finally(() => {
                if (cancellable)
                    tracker?.releaseCancellable?.(cancellable);
            });
    };

    const refreshAsyncStates = onUpdated => {
        stateUpdatedCallback = typeof onUpdated === 'function' ? onUpdated : stateUpdatedCallback;
        if (disposed || typeof dbusCallFn !== 'function')
            return;
        const cancellable = tracker?.createCancellable?.() ?? null;
        Promise.resolve(dbusCallFn(
            FOCUS_DBUS_NAME,
            FOCUS_DBUS_PATH,
            FOCUS_DBUS_IFACE,
            'GetState',
            {
                replyType: '(s)',
                timeoutMs: ECOSYSTEM_DBUS_TIMEOUT_MS,
                cancellable,
            }
        ))
            .then(reply => {
                if (disposed)
                    return;
                const unpacked = reply?.deepUnpack?.();
                const jsonStr = Array.isArray(unpacked) ? unpacked[0] : null;
                if (typeof jsonStr !== 'string' || !jsonStr)
                    return;
                const parsed = JSON.parse(jsonStr);
                const nextRunning = parsed?.status === 'running';
                if (focusRunning !== nextRunning) {
                    focusRunning = nextRunning;
                    onUpdated?.();
                }
            })
            .catch(() => {
                if (!disposed && focusRunning) {
                    focusRunning = false;
                    onUpdated?.();
                }
            })
            .finally(() => {
                if (cancellable)
                    tracker?.releaseCancellable?.(cancellable);
            });
    };

    return {
        actionIds: [
            'inset-tile-left',
            'inset-tile-right',
            'inset-tile-fill',
            'inset-toggle',
            'inset-auto-tile',
            'focus-toggle',
            'focus-skip',
            'clip-toggle',
            'island-toggle',
        ],

        refreshAsyncStates,

        executeTile(actionId) {
            const tileSpec = INSET_SLOT_MAP[actionId];
            if (tileSpec) {
                const insetExt = extensionManager?.lookup?.(INSET_UUID);
                const ok = Boolean(insetExt?.stateObj?.applyTileSlot?.(tileSpec.slot));
                return {
                    label: tileSpec.label,
                    valueText: ok ? tileSpec.valueText : 'Inset Unavailable',
                    iconName: tileSpec.iconName,
                };
            }

            if (actionId === 'inset-toggle')
                return toggleInsetBool('inset-enabled', 'Inset Framing', 'focus-windows-symbolic');

            if (actionId === 'inset-auto-tile')
                return toggleInsetBool('auto-tile', 'Auto-Tile', 'view-grid-symbolic');

            if (actionId === 'focus-toggle') {
                const prevRunning = focusRunning;
                focusRunning = !prevRunning;
                invokeDbus(FOCUS_DBUS_NAME, FOCUS_DBUS_PATH, FOCUS_DBUS_IFACE, 'Toggle', {
                    onError: () => {
                        if (!disposed && focusRunning !== prevRunning) {
                            focusRunning = prevRunning;
                            stateUpdatedCallback?.();
                        }
                    },
                });
                return {
                    label: 'Nomon Focus',
                    valueText: focusRunning ? 'Running' : 'Paused',
                    iconName: 'alarm-symbolic',
                };
            }

            if (actionId === 'focus-skip') {
                invokeDbus(FOCUS_DBUS_NAME, FOCUS_DBUS_PATH, FOCUS_DBUS_IFACE, 'Skip');
                return {
                    label: 'Nomon Focus',
                    valueText: 'Skipped Phase',
                    iconName: 'media-skip-forward-symbolic',
                };
            }

            if (actionId === 'clip-toggle') {
                requestCloseModal?.();
                invokeDbus(CLIP_DBUS_NAME, CLIP_DBUS_PATH, CLIP_DBUS_IFACE, 'Toggle');
                return {
                    label: 'Nomon Clip',
                    valueText: 'Toggle',
                    iconName: 'edit-paste-symbolic',
                };
            }

            if (actionId === 'island-toggle') {
                requestCloseModal?.();
                const islandExt = extensionManager?.lookup?.(ISLAND_UUID);
                islandExt?.stateObj?.toggleFromShortcut?.();
                return {
                    label: 'Nomon Island',
                    valueText: 'Toggle',
                    iconName: 'view-more-horizontal-symbolic',
                };
            }

            return null;
        },

        getState(actionId) {
            const tileSpec = INSET_SLOT_MAP[actionId];
            if (tileSpec) {
                return {
                    label: tileSpec.label,
                    valueText: tileSpec.valueText,
                    level: 0,
                    active: false,
                    iconName: tileSpec.iconName,
                };
            }

            if (actionId === 'inset-toggle') {
                const active = readInsetBool('inset-enabled', false);
                return {
                    label: 'Inset Framing',
                    valueText: active ? 'On' : 'Off',
                    level: active ? 1 : 0,
                    active,
                    iconName: 'focus-windows-symbolic',
                };
            }

            if (actionId === 'inset-auto-tile') {
                const active = readInsetBool('auto-tile', false);
                return {
                    label: 'Auto-Tile',
                    valueText: active ? 'On' : 'Off',
                    level: active ? 1 : 0,
                    active,
                    iconName: 'view-grid-symbolic',
                };
            }

            if (actionId === 'focus-toggle') {
                return {
                    label: 'Nomon Focus',
                    valueText: focusRunning ? 'Running' : 'Paused',
                    level: focusRunning ? 1 : 0,
                    active: focusRunning,
                    iconName: 'alarm-symbolic',
                };
            }

            if (actionId === 'focus-skip') {
                return {
                    label: 'Skip Phase',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'media-skip-forward-symbolic',
                };
            }

            if (actionId === 'clip-toggle') {
                return {
                    label: 'Nomon Clip',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'edit-paste-symbolic',
                };
            }

            if (actionId === 'island-toggle') {
                return {
                    label: 'Nomon Island',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'view-more-horizontal-symbolic',
                };
            }

            return null;
        },

        dispose() {
            disposed = true;
            requestCloseModal = null;
            stateUpdatedCallback = null;
            insetSettings = null;
        },
    };
}
