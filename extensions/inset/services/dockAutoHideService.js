/**
 * services/dockAutoHideService.js
 *
 * Single responsibility: automatically disable Dash to Dock / Ubuntu Dock
 * auto-hide while Nomon Inset framing is active, persisting the user's
 * original settings in Inset's own GSettings schema so they survive GNOME
 * Shell restarts and are cleanly restored when Inset framing is turned off
 * or the extension is disabled.
 *
 * Architectural contract:
 * - Zero static GNOME Shell (`resource:///org/gnome/shell/...`) imports so
 *   the full service lifecycle can be unit-tested in standalone GJS.
 * - Safe schema/key/writability checks everywhere (never crashes if Dash to
 *   Dock / Ubuntu Dock is absent or locked down via dconf).
 * - Deterministic cleanup via ResourceTracker.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {
    DOCK_AUTOHIDE_KEYS,
    DOCK_AUTOHIDE_PREF_KEY,
    DOCK_EXTENSION_UUIDS,
    DOCK_SAVED_STATE_KEYS,
    DOCK_SCHEMA_ID,
    createNegativeSchemaCache,
    planDisableDockAutoHide,
    planRestoreDockAutoHide,
    shouldDisableDockAutoHide,
    shouldRestoreOnDisable,
} from '../logic/dockAutoHideLogic.js';

const _dockSchemaCache = createNegativeSchemaCache();

export function resetDockSchemaCache() {
    _dockSchemaCache.invalidate();
}

function probeDockSettings() {
    const defaultSource = Gio.SettingsSchemaSource.get_default();
    if (defaultSource) {
        try {
            const schema = defaultSource.lookup(DOCK_SCHEMA_ID, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Fall through to extension-local schema directories
        }
    }

    for (const extensionUuid of DOCK_EXTENSION_UUIDS) {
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
                const schema = source.lookup(DOCK_SCHEMA_ID, true);
                if (schema)
                    return new Gio.Settings({settings_schema: schema});
            } catch {
                // Directory or compiled schema not present
            }
        }
    }

    return null;
}

function defaultOpenDockSettings() {
    return _dockSchemaCache.resolve(DOCK_SCHEMA_ID, probeDockSettings);
}

function hasKey(settings, key) {
    try {
        return Boolean(settings?.settings_schema?.has_key(key));
    } catch {
        return false;
    }
}

function isWritable(settings, key) {
    try {
        if (typeof settings?.is_writable === 'function')
            return Boolean(settings.is_writable(key));
        return true;
    } catch {
        return false;
    }
}

function safeGetBoolean(settings, key, fallback) {
    try {
        if (!hasKey(settings, key))
            return fallback;
        return Boolean(settings.get_boolean(key));
    } catch {
        return fallback;
    }
}

function safeSetBoolean(settings, key, value) {
    try {
        if (!hasKey(settings, key) || !isWritable(settings, key))
            return false;
        settings.set_boolean(key, Boolean(value));
        return true;
    } catch (err) {
        console.error(`[Nomon Inset] Failed to write GSettings key "${key}":`, err);
        return false;
    }
}

export class DockAutoHideService {
    constructor(tracker, insetSettings, {
        openDockSettings = defaultOpenDockSettings,
        getSessionMode = null,
        schemaCache = null,
    } = {}) {
        this._tracker = tracker;
        this._insetSettings = insetSettings;
        this._openDockSettings = openDockSettings;
        this._getSessionMode = getSessionMode;
        this._schemaCache = schemaCache;
        this._dockSettings = null;
        this._disposed = false;

        if (this._insetSettings && hasKey(this._insetSettings, 'inset-enabled')) {
            this._tracker.connect(this._insetSettings, 'changed::inset-enabled', () => {
                this.syncInsetState();
            });
        }
        if (this._insetSettings && hasKey(this._insetSettings, DOCK_AUTOHIDE_PREF_KEY)) {
            this._tracker.connect(this._insetSettings, `changed::${DOCK_AUTOHIDE_PREF_KEY}`, () => {
                this.syncInsetState();
            });
        }

        this._tracker.addCleanup(() => {
            if (this._disposed)
                return;
            const sessionInfo = this._readSessionMode();
            if (shouldRestoreOnDisable(sessionInfo))
                this._restoreIfSaved();
            this._disposed = true;
            this._dockSettings = null;
            this._insetSettings = null;
        });

        this.syncInsetState();
    }

    _readSessionMode() {
        if (typeof this._getSessionMode !== 'function')
            return {sessionMode: 'user', isLocked: false};

        try {
            const info = this._getSessionMode();
            if (info && typeof info === 'object') {
                return {
                    sessionMode: info.sessionMode ?? 'user',
                    isLocked: Boolean(info.isLocked),
                };
            }
        } catch {
            // Fall back to user session mode
        }

        return {sessionMode: 'user', isLocked: false};
    }

    _ensureDockSettings() {
        if (this._dockSettings)
            return this._dockSettings;

        try {
            if (this._schemaCache) {
                this._dockSettings = this._schemaCache.resolve(
                    DOCK_SCHEMA_ID,
                    () => this._openDockSettings?.() ?? null
                );
            } else {
                this._dockSettings = this._openDockSettings?.() ?? null;
            }
        } catch {
            this._dockSettings = null;
        }

        return this._dockSettings;
    }

    _readDockState() {
        const dock = this._ensureDockSettings();
        if (!dock)
            return null;

        const hasDockFixed = hasKey(dock, DOCK_AUTOHIDE_KEYS.DOCK_FIXED);
        const hasAutohide = hasKey(dock, DOCK_AUTOHIDE_KEYS.AUTOHIDE);
        if (!hasDockFixed && !hasAutohide)
            return null;

        return {
            hasDockFixed,
            dockFixed: hasDockFixed ? safeGetBoolean(dock, DOCK_AUTOHIDE_KEYS.DOCK_FIXED, true) : true,
            dockFixedWritable: hasDockFixed ? isWritable(dock, DOCK_AUTOHIDE_KEYS.DOCK_FIXED) : false,
            hasAutohide,
            autohide: hasAutohide ? safeGetBoolean(dock, DOCK_AUTOHIDE_KEYS.AUTOHIDE, false) : false,
            autohideWritable: hasAutohide ? isWritable(dock, DOCK_AUTOHIDE_KEYS.AUTOHIDE) : false,
        };
    }

    _readSavedState() {
        return {
            hasSavedState: safeGetBoolean(
                this._insetSettings,
                DOCK_SAVED_STATE_KEYS.HAS_SAVED,
                false
            ),
            savedDockFixed: safeGetBoolean(
                this._insetSettings,
                DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED,
                true
            ),
            savedAutohide: safeGetBoolean(
                this._insetSettings,
                DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE,
                false
            ),
        };
    }

    _persistSavedState(savedDockFixed, savedAutohide) {
        safeSetBoolean(this._insetSettings, DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED, savedDockFixed);
        safeSetBoolean(this._insetSettings, DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE, savedAutohide);
        safeSetBoolean(this._insetSettings, DOCK_SAVED_STATE_KEYS.HAS_SAVED, true);
    }

    _clearSavedState() {
        safeSetBoolean(this._insetSettings, DOCK_SAVED_STATE_KEYS.HAS_SAVED, false);
        safeSetBoolean(this._insetSettings, DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED, true);
        safeSetBoolean(this._insetSettings, DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE, false);
    }

    _applyDockWrites(writes) {
        if (!this._dockSettings || !Array.isArray(writes))
            return;
        for (const {key, value} of writes)
            safeSetBoolean(this._dockSettings, key, value);
    }

    _applyInsetEnabled() {
        const dockState = this._readDockState();
        if (!dockState)
            return;

        const {hasSavedState} = this._readSavedState();
        const plan = planDisableDockAutoHide({hasSavedState, dockState});

        if (plan.shouldSave)
            this._persistSavedState(plan.savedDockFixed, plan.savedAutohide);

        this._applyDockWrites(plan.writes);
    }

    _restoreIfSaved() {
        if (!this._insetSettings)
            return;

        const {hasSavedState, savedDockFixed, savedAutohide} = this._readSavedState();
        if (!hasSavedState)
            return;

        const dockState = this._readDockState();
        const plan = planRestoreDockAutoHide({
            hasSavedState,
            savedDockFixed,
            savedAutohide,
            dockState,
        });

        this._applyDockWrites(plan.writes);
        if (plan.shouldClear)
            this._clearSavedState();
    }

    /**
     * Synchronizes dock auto-hide state with whether both Nomon Inset framing
     * and the optional `disable-dock-autohide` preference are enabled.
     */
    syncInsetState(insetEnabled = undefined, disableDockAutoHide = undefined) {
        if (this._disposed || !this._insetSettings)
            return;

        const isInsetEnabled = insetEnabled !== undefined
            ? Boolean(insetEnabled)
            : safeGetBoolean(this._insetSettings, 'inset-enabled', true);
        const isDisableDockAutoHideEnabled = disableDockAutoHide !== undefined
            ? Boolean(disableDockAutoHide)
            : safeGetBoolean(this._insetSettings, DOCK_AUTOHIDE_PREF_KEY, false);

        if (shouldDisableDockAutoHide({
            insetEnabled: isInsetEnabled,
            disableDockAutoHide: isDisableDockAutoHideEnabled,
        }))
            this._applyInsetEnabled();
        else
            this._restoreIfSaved();
    }
}
