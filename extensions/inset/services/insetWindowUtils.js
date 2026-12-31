/**
 * extensions/inset/services/insetWindowUtils.js
 *
 * Shared Meta.Window inspection/unmaximize helpers, cached gap GSettings
 * reader, and Wayland unmaximize confirmation scheduler reused by both
 * WindowInsetService and AutoTileService.
 *
 * Zero static GNOME Shell (`resource:///`), `gi://Meta`, or `../lib/shared/`
 * imports so this module can be directly unit-tested in standalone GJS.
 */

import {
    hasAnyMaximizeFlag,
    sanitizeScaleFactor,
} from '../logic/insetGeometry.js';

export const UNMAXIMIZE_CONFIRM_DELAY_MS = 80;

export const GAP_SETTING_KEYS = Object.freeze([
    'inset-enabled',
    'top-gap',
    'bottom-gap',
    'side-gap',
    'inner-gap',
    'smart-gaps',
    'respect-island-top-gap',
    'island-top-clearance',
    'respect-dock-gap',
    'dock-clearance',
]);

/**
 * Returns true when `grabOp` represents an interactive window move or resize
 * grab rather than NONE, COMPOSITOR, or WAYLAND_POPUP.
 */
export function isWindowMoveOrResizeGrab(grabOp, grabOpEnum = null) {
    if (grabOp === undefined || grabOp === null)
        return false;
    if (grabOpEnum?.NONE !== undefined && grabOp === grabOpEnum.NONE)
        return false;
    if (grabOpEnum?.COMPOSITOR !== undefined && grabOp === grabOpEnum.COMPOSITOR)
        return false;
    if (grabOpEnum?.WAYLAND_POPUP !== undefined && grabOp === grabOpEnum.WAYLAND_POPUP)
        return false;
    return true;
}

/**
 * Returns true when `grabOp` represents an interactive window move grab
 * (excluding resize grabs, NONE, COMPOSITOR, and WAYLAND_POPUP).
 */
export function isWindowMoveGrab(grabOp, grabOpEnum = null) {
    if (!isWindowMoveOrResizeGrab(grabOp, grabOpEnum))
        return false;

    if (!grabOpEnum)
        return true;

    const moveOps = [
        grabOpEnum.MOVING,
        grabOpEnum.MOVING_UNCONSTRAINED,
        grabOpEnum.KEYBOARD_MOVING,
    ].filter(op => op !== undefined);

    if (moveOps.length === 0)
        return true;

    return moveOps.includes(grabOp);
}

const EMPTY_RESIZE_EDGES = Object.freeze({
    left: false,
    right: false,
    top: false,
    bottom: false,
});

/**
 * Maps a `Meta.GrabOp` value to `{left, right, top, bottom}` boolean edge flags
 * for interactive mouse (`RESIZING_*`) and keyboard (`KEYBOARD_RESIZING_*`)
 * resize grabs. Returns all-false flags for non-resize grabs or when
 * `grabOpEnum` is unavailable.
 */
export function getWindowResizeEdges(grabOp, grabOpEnum = null) {
    if (!isWindowMoveOrResizeGrab(grabOp, grabOpEnum) || !grabOpEnum)
        return {...EMPTY_RESIZE_EDGES};

    const matches = (...keys) => keys.some(key => {
        const value = grabOpEnum[key];
        return value !== undefined && grabOp === value;
    });

    if (matches('KEYBOARD_RESIZING_UNKNOWN'))
        return {left: true, right: true, top: true, bottom: true};

    const left = matches(
        'RESIZING_W', 'RESIZING_NW', 'RESIZING_SW',
        'KEYBOARD_RESIZING_W', 'KEYBOARD_RESIZING_NW', 'KEYBOARD_RESIZING_SW'
    );
    const right = matches(
        'RESIZING_E', 'RESIZING_NE', 'RESIZING_SE',
        'KEYBOARD_RESIZING_E', 'KEYBOARD_RESIZING_NE', 'KEYBOARD_RESIZING_SE'
    );
    const top = matches(
        'RESIZING_N', 'RESIZING_NW', 'RESIZING_NE',
        'KEYBOARD_RESIZING_N', 'KEYBOARD_RESIZING_NW', 'KEYBOARD_RESIZING_NE'
    );
    const bottom = matches(
        'RESIZING_S', 'RESIZING_SW', 'RESIZING_SE',
        'KEYBOARD_RESIZING_S', 'KEYBOARD_RESIZING_SW', 'KEYBOARD_RESIZING_SE'
    );

    return {left, right, top, bottom};
}

/**
 * Returns true when `grabOp` represents an interactive window resize grab
 * (`RESIZING_*` or `KEYBOARD_RESIZING_*`).
 */
export function isWindowResizeGrab(grabOp, grabOpEnum = null) {
    const edges = getWindowResizeEdges(grabOp, grabOpEnum);
    return edges.left || edges.right || edges.top || edges.bottom;
}

/**
 * Returns true if `metaWindow` is maximized horizontally, vertically, or both.
 */
export function isWindowAnyMaximized(metaWindow) {
    let maximizedFlags = 0;
    try {
        if (typeof metaWindow.get_maximized === 'function')
            maximizedFlags = metaWindow.get_maximized();
    } catch {
        maximizedFlags = 0;
    }

    return hasAnyMaximizeFlag({
        isMaximized: typeof metaWindow.is_maximized === 'function'
            ? Boolean(metaWindow.is_maximized())
            : false,
        maximizedFlags,
        maximizedHorizontally: Boolean(metaWindow.maximized_horizontally),
        maximizedVertically: Boolean(metaWindow.maximized_vertically),
    });
}

/**
 * Unmaximizes a Meta.Window compatibly across Mutter 49+/50 (0-argument
 * `unmaximize()`) and older Mutter versions requiring `Meta.MaximizeFlags.BOTH`.
 */
export function unmaximizeWindow(metaWindow, maximizeFlagsEnum = null) {
    if (typeof metaWindow?.unmaximize !== 'function')
        return;

    try {
        // Mutter 49+/50 removed the flags parameter from unmaximize().
        metaWindow.unmaximize();
    } catch {
        const bothFlags = maximizeFlagsEnum?.BOTH ??
            ((maximizeFlagsEnum?.HORIZONTAL ?? 1) | (maximizeFlagsEnum?.VERTICAL ?? 2));
        metaWindow.unmaximize(bothFlags);
    }
}

/**
 * Safely extracts `wmClass` and `wmClassInstance` strings from a Meta.Window
 * without throwing on mock or incomplete window objects.
 */
export function extractWindowClassInfo(metaWindow) {
    let wmClass = '';
    try {
        if (typeof metaWindow?.get_wm_class === 'function') {
            const raw = metaWindow.get_wm_class();
            wmClass = typeof raw === 'string' ? raw : '';
        }
    } catch {
        wmClass = '';
    }

    let wmClassInstance = '';
    try {
        if (typeof metaWindow?.get_wm_class_instance === 'function') {
            const raw = metaWindow.get_wm_class_instance();
            wmClassInstance = typeof raw === 'string' ? raw : '';
        }
    } catch {
        wmClassInstance = '';
    }

    return {wmClass, wmClassInstance};
}

/**
 * Extracts a plain eligibility descriptor from a Meta.Window for pure
 * `isTrackableWindow` / `isEligibleWindow` checks.
 */
export function extractEligibilityInfo(metaWindow) {
    let transientFor = null;
    try {
        transientFor = typeof metaWindow.get_transient_for === 'function'
            ? metaWindow.get_transient_for()
            : null;
    } catch {
        transientFor = null;
    }

    const {wmClass, wmClassInstance} = extractWindowClassInfo(metaWindow);

    return {
        windowType: typeof metaWindow.get_window_type === 'function'
            ? metaWindow.get_window_type()
            : metaWindow.window_type,
        isFullscreen: typeof metaWindow.is_fullscreen === 'function'
            ? Boolean(metaWindow.is_fullscreen())
            : false,
        isMaximized: isWindowAnyMaximized(metaWindow),
        isModal: typeof metaWindow.is_modal === 'function'
            ? Boolean(metaWindow.is_modal())
            : false,
        hasTransientFor: Boolean(transientFor),
        allowsResize: typeof metaWindow.allows_resize === 'function'
            ? Boolean(metaWindow.allows_resize())
            : true,
        isOverrideRedirect: typeof metaWindow.is_override_redirect === 'function'
            ? Boolean(metaWindow.is_override_redirect())
            : false,
        isSkipTaskbar: typeof metaWindow.is_skip_taskbar === 'function'
            ? Boolean(metaWindow.is_skip_taskbar())
            : false,
        isMinimized: Boolean(metaWindow.minimized),
        wmClass,
        wmClassInstance,
    };
}

/**
 * Resolves the sanitized HiDPI geometry scale factor for a monitor index.
 * When `stageScaleFactor` is provided, caps the returned factor to match
 * GNOME Shell's active coordinate mode (returns 1 in logical
 * `scale-monitor-framebuffer` mode where work areas, Island, and Dock are
 * already in logical pixels; preserves per-monitor integer scaling in
 * physical layout mode).
 */
export function getMonitorScale(layoutManager, display, monitorIndex, {stageScaleFactor} = {}) {
    let monitorScale = 1;
    let resolved = false;

    try {
        const monitor = layoutManager?.monitors?.[monitorIndex];
        if (monitor && Number.isFinite(monitor.geometry_scale) && monitor.geometry_scale > 0) {
            monitorScale = sanitizeScaleFactor(monitor.geometry_scale);
            resolved = true;
        }
    } catch {
        // Fall through
    }

    if (!resolved) {
        try {
            if (typeof display?.get_monitor_scale === 'function')
                monitorScale = sanitizeScaleFactor(display.get_monitor_scale(monitorIndex));
        } catch {
            // Fall through
        }
    }

    if (Number.isFinite(stageScaleFactor) && stageScaleFactor > 0)
        return Math.min(sanitizeScaleFactor(stageScaleFactor), monitorScale);

    return monitorScale;
}

/**
 * Cached reader for Nomon Inset gap/clearance GSettings keys with automatic
 * invalidation whenever any watched key changes or the tracker disposes.
 */
export class InsetGapSettingsReader {
    constructor(tracker, settings) {
        this._settings = settings;
        this._cachedGaps = null;
        this._insetEnabled = this._readInsetEnabled();

        for (const key of GAP_SETTING_KEYS) {
            if ((key === 'inset-enabled' || key === 'smart-gaps') &&
                this._settings.settings_schema &&
                !this._settings.settings_schema.has_key(key)) {
                continue;
            }
            tracker.connect(this._settings, `changed::${key}`, () => {
                if (key === 'inset-enabled')
                    this._insetEnabled = this._readInsetEnabled();
                this._cachedGaps = null;
            });
        }

        tracker.addCleanup(() => {
            this._cachedGaps = null;
        });
    }

    _readInsetEnabled() {
        try {
            if (!this._settings.settings_schema || this._settings.settings_schema.has_key('inset-enabled'))
                return Boolean(this._settings.get_boolean('inset-enabled'));
        } catch {
            // Fall through to default true
        }
        return true;
    }

    _readSmartGaps() {
        try {
            if (!this._settings.settings_schema || this._settings.settings_schema.has_key('smart-gaps'))
                return Boolean(this._settings.get_boolean('smart-gaps'));
        } catch {
            // Fall through to default false
        }
        return false;
    }

    isInsetEnabled() {
        return this._insetEnabled;
    }

    invalidate() {
        this._insetEnabled = this._readInsetEnabled();
        this._cachedGaps = null;
    }

    read() {
        if (!this._cachedGaps) {
            this._cachedGaps = {
                insetEnabled: this._insetEnabled,
                topGap: this._settings.get_int('top-gap'),
                bottomGap: this._settings.get_int('bottom-gap'),
                sideGap: this._settings.get_int('side-gap'),
                innerGap: this._settings.get_int('inner-gap'),
                smartGaps: this._readSmartGaps(),
                respectIslandTopGap: this._settings.get_boolean('respect-island-top-gap'),
                islandTopClearance: this._settings.get_int('island-top-clearance'),
                respectDockGap: this._settings.get_boolean('respect-dock-gap'),
                dockClearance: this._settings.get_int('dock-clearance'),
            };
        }
        return this._cachedGaps;
    }
}

/**
 * Schedules Wayland post-unmaximize bounds confirmation (capped at 80ms) or
 * an idle guard release when the window was not maximized.
 */
export function scheduleUnmaximizeConfirm(tracker, {
    wasMaximized = false,
    onConfirm = null,
    onFinish = null,
    onError = null,
    delayMs = UNMAXIMIZE_CONFIRM_DELAY_MS,
} = {}) {
    if (wasMaximized) {
        return tracker.timeout(delayMs, () => {
            try {
                onConfirm?.();
            } catch (err) {
                onError?.(err);
            } finally {
                onFinish?.();
            }
            return false;
        });
    }

    return tracker.idle(() => {
        onFinish?.();
        return false;
    });
}
