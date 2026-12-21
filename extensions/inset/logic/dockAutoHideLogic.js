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
 * Returns true if the Dash to Dock / Ubuntu Dock GSettings snapshot indicates
 * that dock auto-hide is currently active.
 *
 * On GNOME 50/51 Dash to Dock / Ubuntu Dock, auto-hide is active when
 * `dock-fixed === false` or `autohide === true`.
 */
export function isDockAutoHideActive({
    hasDockFixed = false,
    dockFixed = true,
    hasAutohide = false,
    autohide = false,
} = {}) {
    if (hasDockFixed && dockFixed === false)
        return true;
    if (hasAutohide && autohide === true)
        return true;
    return false;
}

/**
 * Plans the GSettings writes needed when Inset framing is enabled.
 *
 * - If pre-inset state is already saved (e.g. after a GNOME Shell restart),
 *   never overwrites the saved state; still ensures auto-hide remains disabled
 *   on writable keys.
 * - If no pre-inset state is saved and auto-hide is inactive, performs no writes.
 * - If no pre-inset state is saved and auto-hide is active, computes writable
 *   key mutations (`dock-fixed = true`, `autohide = false`). If no keys are
 *   writable, refuses to save bogus state and performs a safe no-op.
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
    if (hasDockFixed && dockFixedWritable && dockFixed !== true)
        writes.push({key: DOCK_AUTOHIDE_KEYS.DOCK_FIXED, value: true});
    if (hasAutohide && autohideWritable && autohide !== false)
        writes.push({key: DOCK_AUTOHIDE_KEYS.AUTOHIDE, value: false});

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
 * - If saved state exists, restores any writable keys whose current value
 *   differs from the saved value and marks the saved state to be cleared.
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
    const targetDockFixed = Boolean(savedDockFixed);
    const targetAutohide = Boolean(savedAutohide);

    if (hasDockFixed && dockFixedWritable && Boolean(dockFixed) !== targetDockFixed)
        writes.push({key: DOCK_AUTOHIDE_KEYS.DOCK_FIXED, value: targetDockFixed});
    if (hasAutohide && autohideWritable && Boolean(autohide) !== targetAutohide)
        writes.push({key: DOCK_AUTOHIDE_KEYS.AUTOHIDE, value: targetAutohide});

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
