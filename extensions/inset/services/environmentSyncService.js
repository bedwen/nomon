/**
 * services/environmentSyncService.js
 *
 * Single responsibility: observe sibling GNOME Shell environment settings
 * (Nomon Island and Ubuntu Dock / Dash-to-Dock) safely in read-only mode via
 * Gio.Settings and compute live logical clearances (never reserving struts
 * and never mutating other extensions' GSettings).
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {
    DEFAULT_ISLAND_CLEARANCE_PX,
    DOCK_EDGES,
    computeDockClearance,
    computeIslandClearance,
} from '../logic/insetGeometry.js';

const ISLAND_SCHEMA_ID = 'org.gnome.shell.extensions.nomon-island';
const ISLAND_EXTENSION_UUID = 'island@nomon.local';
const DOCK_SCHEMA_ID = 'org.gnome.shell.extensions.dash-to-dock';
const DOCK_EXTENSION_UUIDS = [
    'ubuntu-dock@ubuntu.com',
    'dash-to-dock@micxgx.gmail.com',
];

const ISLAND_WATCH_KEYS = [
    'top-hugging-mode',
    'top-margin',
    'compact-height',
];

const DOCK_WATCH_KEYS = [
    'dock-position',
    'dock-fixed',
    'dash-max-icon-size',
    'multi-monitor',
    'preferred-monitor',
];

function openOptionalSettings(schemaId, extensionUuids = []) {
    const defaultSource = Gio.SettingsSchemaSource.get_default();
    if (defaultSource) {
        const schema = defaultSource.lookup(schemaId, true);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    }

    const uuids = Array.isArray(extensionUuids)
        ? extensionUuids
        : (extensionUuids ? [extensionUuids] : []);

    for (const extensionUuid of uuids) {
        const candidateDirs = [
            GLib.build_filenamev([
                GLib.get_user_data_dir(),
                'gnome-shell',
                'extensions',
                extensionUuid,
                'schemas',
            ]),
            GLib.build_filenamev([
                '/usr/share/gnome-shell/extensions',
                extensionUuid,
                'schemas',
            ]),
        ];

        for (const dir of candidateDirs) {
            try {
                const source = Gio.SettingsSchemaSource.new_from_directory(
                    dir,
                    defaultSource,
                    false
                );
                const schema = source.lookup(schemaId, true);
                if (schema)
                    return new Gio.Settings({settings_schema: schema});
            } catch {
                // Directory or compiled schema not present
            }
        }
    }

    return null;
}

export class EnvironmentSyncService {
    constructor(tracker, insetSettings, {onEnvironmentChanged} = {}) {
        this._tracker = tracker;
        this._insetSettings = insetSettings;
        this._onEnvironmentChanged = onEnvironmentChanged;

        this._islandSettings = openOptionalSettings(ISLAND_SCHEMA_ID, [ISLAND_EXTENSION_UUID]);
        this._dockSettings = openOptionalSettings(DOCK_SCHEMA_ID, DOCK_EXTENSION_UUIDS);
        this._cachedClearances = null;

        this._connectExternalSignals();

        this._tracker.addCleanup(() => {
            this._cachedClearances = null;
            this._islandSettings = null;
            this._dockSettings = null;
        });
    }

    _invalidateCacheAndNotify() {
        this._cachedClearances = null;
        this._onEnvironmentChanged?.();
    }

    _connectExternalSignals() {
        if (this._islandSettings) {
            for (const key of ISLAND_WATCH_KEYS) {
                if (!this._hasKey(this._islandSettings, key))
                    continue;

                this._tracker.connect(this._islandSettings, `changed::${key}`, () => {
                    this._invalidateCacheAndNotify();
                });
            }
        }

        if (this._dockSettings) {
            for (const key of DOCK_WATCH_KEYS) {
                if (!this._hasKey(this._dockSettings, key))
                    continue;

                this._tracker.connect(this._dockSettings, `changed::${key}`, () => {
                    this._invalidateCacheAndNotify();
                });
            }
        }

        if (Main.extensionManager) {
            this._tracker.connect(Main.extensionManager, 'extension-state-changed', (_mgr, ext) => {
                if (
                    ext?.uuid === ISLAND_EXTENSION_UUID ||
                    DOCK_EXTENSION_UUIDS.includes(ext?.uuid)
                )
                    this._invalidateCacheAndNotify();
            });
        }
    }

    _isExtensionActive(uuid) {
        try {
            const ext = Main.extensionManager?.lookup(uuid);
            if (!ext)
                return false;
            return ext.state === ExtensionState.ACTIVE || ext.state === ExtensionState.ENABLED;
        } catch {
            return false;
        }
    }

    _isIslandActive() {
        return this._isExtensionActive(ISLAND_EXTENSION_UUID);
    }

    _isDockActive() {
        return DOCK_EXTENSION_UUIDS.some(uuid => this._isExtensionActive(uuid));
    }

    _hasKey(settings, key) {
        try {
            return Boolean(settings?.settings_schema?.has_key(key));
        } catch {
            return false;
        }
    }

    /**
     * Returns live detected clearances for Nomon Island and Ubuntu Dock / Dash-to-Dock.
     * Results are cached and invalidated automatically on watched GSettings or
     * extension-state changes.
     */
    getDetectedClearances() {
        if (this._cachedClearances)
            return this._cachedClearances;

        let detectedIslandClearance = 0;
        if (this._isIslandActive()) {
            detectedIslandClearance = DEFAULT_ISLAND_CLEARANCE_PX;
            if (this._islandSettings) {
                const topHuggingMode = this._hasKey(this._islandSettings, 'top-hugging-mode')
                    ? Boolean(this._islandSettings.get_boolean('top-hugging-mode'))
                    : false;
                const topMargin = this._hasKey(this._islandSettings, 'top-margin')
                    ? this._islandSettings.get_int('top-margin')
                    : 8;
                const compactHeight = this._hasKey(this._islandSettings, 'compact-height')
                    ? this._islandSettings.get_int('compact-height')
                    : 32;

                detectedIslandClearance = computeIslandClearance({
                    topHuggingMode,
                    topMargin,
                    compactHeight,
                });
            }
        }

        let dockEdge = DOCK_EDGES.NONE;
        let detectedDockClearance = 0;
        let dockMultiMonitor = false;
        let dockPreferredMonitor = -1;

        if (this._dockSettings && this._isDockActive()) {
            const dockFixed = this._hasKey(this._dockSettings, 'dock-fixed')
                ? Boolean(this._dockSettings.get_boolean('dock-fixed'))
                : false;

            if (!dockFixed) {
                const rawPos = this._hasKey(this._dockSettings, 'dock-position')
                    ? this._dockSettings.get_string('dock-position')
                    : DOCK_EDGES.BOTTOM;
                const dashMaxIconSize = this._hasKey(this._dockSettings, 'dash-max-icon-size')
                    ? this._dockSettings.get_int('dash-max-icon-size')
                    : 44;

                dockEdge = typeof rawPos === 'string' ? rawPos.toUpperCase() : DOCK_EDGES.BOTTOM;
                detectedDockClearance = computeDockClearance({
                    dockFixed,
                    dashMaxIconSize,
                });
                dockMultiMonitor = this._hasKey(this._dockSettings, 'multi-monitor')
                    ? Boolean(this._dockSettings.get_boolean('multi-monitor'))
                    : false;
                dockPreferredMonitor = this._hasKey(this._dockSettings, 'preferred-monitor')
                    ? this._dockSettings.get_int('preferred-monitor')
                    : -1;
            }
        }

        this._cachedClearances = {
            detectedIslandClearance,
            dockEdge,
            detectedDockClearance,
            dockMultiMonitor,
            dockPreferredMonitor,
        };
        return this._cachedClearances;
    }
}
