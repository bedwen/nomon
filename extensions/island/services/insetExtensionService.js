/**
 * services/insetExtensionService.js
 *
 * Single responsibility: detect whether the companion Nomon Inset extension
 * (inset@nomon.local) is installed, toggle its enabled state via
 * Main.extensionManager, and observe/toggle its `auto-tile` preference
 * (100% event-driven, zero polling).
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const INSET_EXTENSION_UUID = 'inset@nomon.local';
const INSET_SCHEMA_ID = 'org.gnome.shell.extensions.nomon-inset';
const INSET_ENABLED_KEY = 'inset-enabled';
const AUTO_TILE_KEY = 'auto-tile';

// Matches GNOME Shell's ExtensionState.ACTIVE (1).
const EXTENSION_STATE_ACTIVE = 1;

function openInsetSettings() {
    const defaultSource = Gio.SettingsSchemaSource.get_default();
    if (defaultSource) {
        const schema = defaultSource.lookup(INSET_SCHEMA_ID, true);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    }

    const candidateDirs = [
        GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'gnome-shell',
            'extensions',
            INSET_EXTENSION_UUID,
            'schemas',
        ]),
        GLib.build_filenamev([
            '/usr/share/gnome-shell/extensions',
            INSET_EXTENSION_UUID,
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
            const schema = source.lookup(INSET_SCHEMA_ID, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Schema directory unavailable
        }
    }

    return null;
}

export class InsetExtensionService {
    constructor(tracker, onChange, {
        extensionManager = Main.extensionManager,
        openSettings = openInsetSettings,
    } = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._extensionManager = extensionManager;
        this._openSettings = openSettings;
        this._insetSettings = null;
        this._schemaLookupFailed = false;
        this._disposed = false;

        if (this._isInsetInstalled())
            this._bindInsetSettings();
        else
            this._schemaLookupFailed = true;

        if (this._extensionManager && typeof this._extensionManager.connect === 'function') {
            this._tracker.connect(
                this._extensionManager,
                'extension-state-changed',
                (_manager, extension) => {
                    if (!extension || extension.uuid === INSET_EXTENSION_UUID) {
                        if (extension?.uuid === INSET_EXTENSION_UUID)
                            this._schemaLookupFailed = false;
                        if (!this._insetSettings && !this._schemaLookupFailed && this._isInsetInstalled())
                            this._bindInsetSettings();
                        this._emit();
                    }
                }
            );
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onChange = null;
            this._extensionManager = null;
            this._openSettings = null;
            this._insetSettings = null;
            this._schemaLookupFailed = false;
        });

        this._emit();
    }

    _isInsetInstalled() {
        if (!this._extensionManager || typeof this._extensionManager.lookup !== 'function')
            return false;
        try {
            return Boolean(this._extensionManager.lookup(INSET_EXTENSION_UUID));
        } catch {
            return false;
        }
    }

    _bindInsetSettings({force = false} = {}) {
        if (this._insetSettings)
            return;
        if (this._schemaLookupFailed && !force)
            return;

        const settings = this._openSettings?.() ?? null;
        if (settings) {
            this._insetSettings = settings;
            this._schemaLookupFailed = false;
            this._connectInsetSettingsSignal();
        } else {
            this._schemaLookupFailed = true;
        }
    }

    _connectInsetSettingsSignal() {
        if (!this._insetSettings)
            return;

        for (const key of [INSET_ENABLED_KEY, AUTO_TILE_KEY]) {
            try {
                if (this._insetSettings.settings_schema?.has_key(key)) {
                    this._tracker.connect(this._insetSettings, `changed::${key}`, () => {
                        this._emit();
                    });
                }
            } catch {
                // Schema key unavailable
            }
        }
    }

    getState() {
        if (this._disposed || !this._extensionManager) {
            return {
                installed: false,
                enabled: false,
                insetEnabled: false,
                extensionEnabled: false,
                autoTile: false,
            };
        }

        let extension = null;
        try {
            extension = this._extensionManager.lookup?.(INSET_EXTENSION_UUID) ?? null;
        } catch {
            extension = null;
        }

        if (!extension) {
            return {
                installed: false,
                enabled: false,
                insetEnabled: false,
                extensionEnabled: false,
                autoTile: false,
            };
        }

        const extensionEnabled = extension.state === EXTENSION_STATE_ACTIVE;
        let insetEnabled = false;
        let autoTile = false;

        if (extensionEnabled) {
            if (this._insetSettings) {
                try {
                    insetEnabled = this._insetSettings.settings_schema?.has_key(INSET_ENABLED_KEY)
                        ? Boolean(this._insetSettings.get_boolean(INSET_ENABLED_KEY))
                        : true;
                } catch {
                    insetEnabled = true;
                }
                try {
                    if (this._insetSettings.settings_schema?.has_key(AUTO_TILE_KEY))
                        autoTile = Boolean(this._insetSettings.get_boolean(AUTO_TILE_KEY));
                } catch {
                    autoTile = false;
                }
            } else {
                insetEnabled = true;
            }
        }

        return {
            installed: true,
            enabled: insetEnabled,
            insetEnabled,
            extensionEnabled,
            autoTile,
        };
    }

    toggle() {
        if (this._disposed || !this._extensionManager)
            return false;

        const {installed, extensionEnabled, insetEnabled} = this.getState();
        if (!installed)
            return false;

        if (!this._insetSettings)
            this._bindInsetSettings();

        try {
            const hasInsetKey = Boolean(
                this._insetSettings?.settings_schema?.has_key(INSET_ENABLED_KEY)
            );

            if (!extensionEnabled) {
                if (hasInsetKey)
                    this._insetSettings.set_boolean(INSET_ENABLED_KEY, true);
                this._extensionManager.enableExtension?.(INSET_EXTENSION_UUID);
                this._emit();
                return true;
            }

            if (hasInsetKey) {
                this._insetSettings.set_boolean(INSET_ENABLED_KEY, !insetEnabled);
                this._emit();
                return true;
            }

            this._extensionManager.disableExtension?.(INSET_EXTENSION_UUID);
            this._emit();
            return true;
        } catch (err) {
            console.error('[Nomon Island] Failed to toggle Nomon Inset:', err);
            return false;
        }
    }

    toggleAutoTile() {
        if (this._disposed)
            return false;

        const {installed, extensionEnabled, autoTile} = this.getState();
        if (!installed)
            return false;

        if (!this._insetSettings)
            this._bindInsetSettings();

        if (!this._insetSettings)
            return false;

        try {
            if (!this._insetSettings.settings_schema?.has_key(AUTO_TILE_KEY))
                return false;

            if (!extensionEnabled) {
                if (this._insetSettings.settings_schema?.has_key(INSET_ENABLED_KEY))
                    this._insetSettings.set_boolean(INSET_ENABLED_KEY, false);
                this._insetSettings.set_boolean(AUTO_TILE_KEY, true);
                this._extensionManager?.enableExtension?.(INSET_EXTENSION_UUID);
                this._emit();
                return true;
            }

            this._insetSettings.set_boolean(AUTO_TILE_KEY, !autoTile);
            this._emit();
            return true;
        } catch (err) {
            console.error('[Nomon Island] Failed to toggle Nomon Inset auto-tile:', err);
            return false;
        }
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this.getState());
    }
}
