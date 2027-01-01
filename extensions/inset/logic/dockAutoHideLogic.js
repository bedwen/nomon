/**
 * logic/dockAutoHideLogic.js
 *
 * Pure, dependency-free state transition rules for managing Dash to Dock /
 * Ubuntu Dock auto-hide while Nomon Inset framing is enabled or disabled.
 *
 * Architectural contract:
 * - Zero imports from gi://, ../services/, or ../ui/.
 * - Deterministic pure planners so every edge case (missing keys, non-writable
 *   keys, crash/restart persistence, lock-screen transitions) is unit-testable.
 */

export const DOCK_SCHEMA_ID = 'org.gnome.shell.extensions.dash-to-dock';

export const DOCK_EXTENSION_UUIDS = Object.freeze([
    'ubuntu-dock@ubuntu.com',
    'dash-to-dock@micxgx.gmail.com',
]);

export const DOCK_AUTOHIDE_PREF_KEY = 'disable-dock-autohide';

export const DOCK_AUTOHIDE_KEYS = Object.freeze({
    DOCK_FIXED: 'dock-fixed',
    AUTOHIDE: 'autohide',
});

export const DOCK_SAVED_STATE_KEYS = Object.freeze({
    HAS_SAVED: 'dock-autohide-saved',
    SAVED_DOCK_FIXED: 'dock-autohide-saved-dock-fixed',
    SAVED_AUTOHIDE: 'dock-autohide-saved-autohide',
});

export const INTERNAL_INSET_STATE_KEYS = Object.freeze([
    DOCK_SAVED_STATE_KEYS.HAS_SAVED,
    DOCK_SAVED_STATE_KEYS.SAVED_DOCK_FIXED,
    DOCK_SAVED_STATE_KEYS.SAVED_AUTOHIDE,
]);

/**
 * Returns true only when both Inset framing and the optional dock-pinning
 * preference (`disable-dock-autohide`) are enabled.
 */
export function shouldDisableDockAutoHide({
    insetEnabled = true,
    disableDockAutoHide = false,
} = {}) {
    return Boolean(insetEnabled && disableDockAutoHide);
}

/**
 * Returns true if the Dash to Dock / Ubuntu Dock GSettings snapshot indicates
 * that dock auto-hide is currently active.
 *
 * In Dash to Dock / Ubuntu Dock, `dock-fixed` is the authoritative master
 * switch for auto-hide, while `autohide` is a sub-option whose schema default
 * is `true` even when `dock-fixed` is `true` (e.g., default Ubuntu Desktop).
 * Only fall back to `autohide` when the schema does not expose `dock-fixed`.
 */
export function isDockAutoHideActive({
    hasDockFixed = false,
    dockFixed = true,
    hasAutohide = false,
    autohide = false,
} = {}) {
    if (hasDockFixed)
        return dockFixed === false;
    if (hasAutohide)
        return autohide === true;
    return false;
}

/**
 * Plans the GSettings writes needed when Inset framing is enabled.
 *
 * - If pre-inset state is already saved (e.g. after a GNOME Shell restart),
 *   never overwrites the saved state; still ensures auto-hide remains disabled
 *   on the authoritative writable key.
 * - If no pre-inset state is saved and auto-hide is inactive, performs no writes.
 * - When `hasDockFixed` is true, only writes `dock-fixed = true` so user
 *   `autohide` / `intellihide` sub-preferences are never clobbered.
 * - When `hasDockFixed` is false and `hasAutohide` is true, falls back to
 *   writing `autohide = false`.
 * - If no target key is writable, refuses to save bogus state and performs a
 *   safe no-op.
 */
export function planDisableDockAutoHide({
    hasSavedState = false,
    dockState = null,
} = {}) {
    if (!dockState || typeof dockState !== 'object') {
        return {
            shouldSave: false,
            savedDockFixed: null,
            savedAutohide: null,
            writes: [],
        };
    }

    const {
        hasDockFixed = false,
        dockFixed = true,
        dockFixedWritable = false,
        hasAutohide = false,
        autohide = false,
        autohideWritable = false,
    } = dockState;

    const writes = [];
    if (hasDockFixed) {
        if (dockFixedWritable && dockFixed !== true)
            writes.push({key: DOCK_AUTOHIDE_KEYS.DOCK_FIXED, value: true});
    } else if (hasAutohide) {
        if (autohideWritable && autohide !== false)
            writes.push({key: DOCK_AUTOHIDE_KEYS.AUTOHIDE, value: false});
    }

    if (hasSavedState) {
        return {
            shouldSave: false,
            savedDockFixed: null,
            savedAutohide: null,
            writes,
        };
    }

    if (!isDockAutoHideActive(dockState) || writes.length === 0) {
        return {
            shouldSave: false,
            savedDockFixed: null,
            savedAutohide: null,
            writes: [],
        };
    }

    return {
        shouldSave: true,
        savedDockFixed: hasDockFixed ? Boolean(dockFixed) : true,
        savedAutohide: hasAutohide ? Boolean(autohide) : false,
        writes,
    };
}

/**
 * Plans the GSettings writes needed when Inset framing is disabled (or when
 * the extension is unloaded outside a lock-screen transition).
 *
 * - If no pre-inset state was saved, performs a no-op (never force-enables
 *   dock auto-hide).
 * - When `hasDockFixed` is true, only restores `dock-fixed` (leaving `autohide`
 *   sub-preferences untouched).
 * - When `hasDockFixed` is false and `hasAutohide` is true, falls back to
 *   restoring `autohide`.
 */
export function planRestoreDockAutoHide({
    hasSavedState = false,
    savedDockFixed = true,
    savedAutohide = false,
    dockState = null,
} = {}) {
    if (!hasSavedState) {
        return {
            shouldClear: false,
            writes: [],
        };
    }

    if (!dockState || typeof dockState !== 'object') {
        return {
            shouldClear: true,
            writes: [],
        };
    }

    const {
        hasDockFixed = false,
        dockFixed = true,
        dockFixedWritable = false,
        hasAutohide = false,
        autohide = false,
        autohideWritable = false,
    } = dockState;

    const writes = [];
    if (hasDockFixed) {
        const targetDockFixed = Boolean(savedDockFixed);
        if (dockFixedWritable && Boolean(dockFixed) !== targetDockFixed)
            writes.push({key: DOCK_AUTOHIDE_KEYS.DOCK_FIXED, value: targetDockFixed});
    } else if (hasAutohide) {
        const targetAutohide = Boolean(savedAutohide);
        if (autohideWritable && Boolean(autohide) !== targetAutohide)
            writes.push({key: DOCK_AUTOHIDE_KEYS.AUTOHIDE, value: targetAutohide});
    }

    return {
        shouldClear: true,
        writes,
    };
}

/**
 * Determines whether `disable()` should restore the user's saved dock
 * auto-hide settings. Skips restoration during lock-screen / unlock-dialog
 * session transitions so GNOME Shell's lock-screen extension disable/re-enable
 * cycle does not churn dock settings.
 */
export function shouldRestoreOnDisable({
    sessionMode = 'user',
    isLocked = false,
} = {}) {
    if (isLocked)
        return false;
    if (sessionMode === 'unlock-dialog')
        return false;
    return true;
}

/**
 * Creates a lightweight negative cache for missing optional third-party
 * GSettings schemas so repeated enable/unlock/settings cycles do not re-scan
 * extension schema directories synchronously on disk.
 */
export function createNegativeSchemaCache() {
    const missingSchemas = new Set();

    return {
        isMissing(schemaId) {
            return typeof schemaId === 'string' && missingSchemas.has(schemaId);
        },
        markMissing(schemaId) {
            if (typeof schemaId === 'string' && schemaId.length > 0)
                missingSchemas.add(schemaId);
        },
        invalidate(schemaId) {
            if (schemaId === undefined)
                missingSchemas.clear();
            else if (typeof schemaId === 'string')
                missingSchemas.delete(schemaId);
        },
        resolve(schemaId, probeFn) {
            if (typeof schemaId !== 'string' || schemaId.length === 0)
                return null;
            if (missingSchemas.has(schemaId))
                return null;
            const resolved = typeof probeFn === 'function' ? probeFn(schemaId) : null;
            if (!resolved) {
                missingSchemas.add(schemaId);
                return null;
            }
            return resolved;
        },
    };
}
