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
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {
    DOCK_EXTENSION_UUIDS,
    DOCK_SCHEMA_ID,
    createNegativeSchemaCache,
} from '../logic/dockAutoHideLogic.js';
import {
    DEFAULT_ISLAND_CLEARANCE_PX,
    DEFAULT_TOP_PANEL_HEIGHT_PX,
    DOCK_EDGES,
    computeDockClearance,
    computeIslandClearance,
    resolveDockPreferredMonitor,
} from '../logic/insetGeometry.js';
import {getMonitorScale} from './insetWindowUtils.js';

const ISLAND_SCHEMA_ID = 'org.gnome.shell.extensions.nomon-island';
const ISLAND_EXTENSION_UUID = 'island@nomon.local';

const ISLAND_WATCH_KEYS = [
    'hide-top-panel',
    'top-hugging-mode',
    'micro-pill-mode',
    'top-margin',
    'compact-height',
];

const DOCK_WATCH_KEYS = [
    'dock-position',
    'dock-fixed',
    'dash-max-icon-size',
    'multi-monitor',
    'preferred-monitor',
    'preferred-monitor-by-connector',
];

const _missingSchemaCache = createNegativeSchemaCache();

function probeOptionalSettings(schemaId, extensionUuids = []) {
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

function openOptionalSettings(schemaId, extensionUuids = []) {
    return _missingSchemaCache.resolve(
        schemaId,
        () => probeOptionalSettings(schemaId, extensionUuids)
    );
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

    _connectSettingsKeys(settings, keys) {
        if (!settings)
            return;

        for (const key of keys) {
            if (!this._hasKey(settings, key))
                continue;

            this._tracker.connect(settings, `changed::${key}`, () => {
                this._invalidateCacheAndNotify();
            });
        }
    }

    _connectExternalSignals() {
        this._connectSettingsKeys(this._islandSettings, ISLAND_WATCH_KEYS);
        this._connectSettingsKeys(this._dockSettings, DOCK_WATCH_KEYS);

        if (Main.layoutManager) {
            this._tracker.connect(Main.layoutManager, 'monitors-changed', () => {
                this._invalidateCacheAndNotify();
            });
        }

        if (global.display) {
            this._tracker.connect(global.display, 'workareas-changed', () => {
                this._invalidateCacheAndNotify();
            });
        }

        try {
            const themeContext = global.stage
                ? St.ThemeContext?.get_for_stage?.(global.stage)
                : null;
            if (themeContext) {
                this._tracker.connect(themeContext, 'notify::scale-factor', () => {
                    this._invalidateCacheAndNotify();
                });
            }
        } catch {
            // ThemeContext unavailable in headless or mocked environments
        }

        if (Main.extensionManager) {
            this._tracker.connect(Main.extensionManager, 'extension-state-changed', (_mgr, ext) => {
                if (ext?.uuid === ISLAND_EXTENSION_UUID) {
                    if (!this._islandSettings && this._isIslandActive()) {
                        _missingSchemaCache.invalidate(ISLAND_SCHEMA_ID);
                        this._islandSettings = openOptionalSettings(ISLAND_SCHEMA_ID, [ISLAND_EXTENSION_UUID]);
                        this._connectSettingsKeys(this._islandSettings, ISLAND_WATCH_KEYS);
                    }
                    this._invalidateCacheAndNotify();
                } else if (DOCK_EXTENSION_UUIDS.includes(ext?.uuid)) {
                    if (!this._dockSettings && this._isDockActive()) {
                        _missingSchemaCache.invalidate(DOCK_SCHEMA_ID);
                        this._dockSettings = openOptionalSettings(DOCK_SCHEMA_ID, DOCK_EXTENSION_UUIDS);
                        this._connectSettingsKeys(this._dockSettings, DOCK_WATCH_KEYS);
                    }
                    this._invalidateCacheAndNotify();
                }
            });
        }
    }

    _resolveMonitorForConnector(connector) {
        try {
            const monitorManager = global.backend?.get_monitor_manager?.();
            if (typeof monitorManager?.get_monitor_for_connector === 'function') {
                const index = monitorManager.get_monitor_for_connector(connector);
                if (Number.isInteger(index) && index >= 0)
                    return index;
            }
        } catch {
            // Fall through to layoutManager lookup
        }

        try {
            const monitors = Main.layoutManager?.monitors;
            if (Array.isArray(monitors)) {
                const index = monitors.findIndex(monitor => monitor?.connector === connector);
                if (index >= 0)
                    return index;
            }
        } catch {
            // Connector unavailable
        }

        return -1;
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

    _readStageScaleFactor() {
        try {
            if (!global.stage)
                return null;
            const factor = St.ThemeContext?.get_for_stage?.(global.stage)?.scale_factor;
            return Number.isFinite(factor) && factor > 0 ? factor : null;
        } catch {
            return null;
        }
    }

    _getTopPanelLogicalHeight() {
        const primaryIndex = Main.layoutManager?.primaryIndex ?? 0;
        const monitor = Main.layoutManager?.monitors?.[primaryIndex] ?? Main.layoutManager?.primaryMonitor ?? null;
        const scaleFactor = getMonitorScale(Main.layoutManager, global.display, primaryIndex, {
            stageScaleFactor: this._readStageScaleFactor(),
        });

        try {
            const workArea = Main.layoutManager?.getWorkAreaForMonitor?.(primaryIndex);
            if (workArea && monitor && Number.isFinite(workArea.y) && Number.isFinite(monitor.y)) {
                const topStrut = workArea.y - monitor.y;
                if (topStrut > 0)
                    return Math.round(topStrut / scaleFactor);
            }
        } catch {
            // Fall through to panelBox / default height
        }

        try {
            const panelHeight = Main.layoutManager?.panelBox?.height;
            if (Number.isFinite(panelHeight) && panelHeight > 0)
                return Math.round(panelHeight / scaleFactor);
        } catch {
            // Fall through to default height
        }

        return DEFAULT_TOP_PANEL_HEIGHT_PX;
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
                const hideTopPanel = this._hasKey(this._islandSettings, 'hide-top-panel')
                    ? Boolean(this._islandSettings.get_boolean('hide-top-panel'))
                    : true;
                const topHuggingMode = this._hasKey(this._islandSettings, 'top-hugging-mode')
                    ? Boolean(this._islandSettings.get_boolean('top-hugging-mode'))
                    : false;
                const microPillMode = this._hasKey(this._islandSettings, 'micro-pill-mode')
                    ? Boolean(this._islandSettings.get_boolean('micro-pill-mode'))
                    : false;
                const topMargin = this._hasKey(this._islandSettings, 'top-margin')
                    ? this._islandSettings.get_int('top-margin')
                    : 8;
                const compactHeight = this._hasKey(this._islandSettings, 'compact-height')
                    ? this._islandSettings.get_int('compact-height')
                    : 32;
                const topPanelHeight = hideTopPanel
                    ? DEFAULT_TOP_PANEL_HEIGHT_PX
                    : this._getTopPanelLogicalHeight();

                detectedIslandClearance = computeIslandClearance({
                    hideTopPanel,
                    topHuggingMode,
                    microPillMode,
                    insetActive: true,
                    topMargin,
                    compactHeight,
                    topPanelHeight,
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
                const preferredMonitor = this._hasKey(this._dockSettings, 'preferred-monitor')
                    ? this._dockSettings.get_int('preferred-monitor')
                    : -1;
                const preferredMonitorByConnector = this._hasKey(this._dockSettings, 'preferred-monitor-by-connector')
                    ? this._dockSettings.get_string('preferred-monitor-by-connector')
                    : '';
                dockPreferredMonitor = resolveDockPreferredMonitor({
                    preferredMonitorByConnector,
                    preferredMonitor,
                    primaryIndex: Main.layoutManager?.primaryIndex ?? 0,
                    resolveConnector: connector => this._resolveMonitorForConnector(connector),
                });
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
