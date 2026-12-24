/**
 * services/windowInsetService.js
 *
 * Single responsibility: track normal Meta.Windows, apply padded
 * maximize insets and gap-aware tiling rectangles using Main.layoutManager
 * work areas without ever reserving workspace struts (affectsStruts: false).
 *
 * Designed for Wayland GNOME Shell 50 (including fractional scaling and
 * coexistence with ubuntu-dock / tiling-assistant):
 * - All geometry updates run inside coalesced GLib.idle_add callbacks
 *   tracked by ResourceTracker.
 * - Strict per-window re-entrancy guards prevent resize feedback loops.
 * - Frame tolerance matching skips redundant move_resize_frame() calls.
 */

import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_RECT_TOLERANCE_PX,
    DEFAULT_WORKAREA_COVER_TOLERANCE_PX,
    TILE_SLOTS,
    computePaddedRect,
    computeTiledRect,
    hasAnyMaximizeFlag,
    isEligibleWindow,
    isTrackableWindow,
    isValidTileSlot,
    isWindowCoveringWorkArea,
    rectsMatch,
    sanitizeScaleFactor,
    shouldApplyDockClearance,
    shouldWindowInsetHandleGeometry,
    shouldWindowInsetTrackWindows,
} from '../logic/insetGeometry.js';

const UNMAXIMIZE_CONFIRM_DELAY_MS = 80;
const GAP_SETTING_KEYS = [
    'inset-enabled',
    'top-gap',
    'bottom-gap',
    'side-gap',
    'inner-gap',
    'respect-island-top-gap',
    'island-top-clearance',
    'respect-dock-gap',
    'dock-clearance',
];

function readFrameRect(metaWindow) {
    try {
        const frame = metaWindow.get_frame_rect();
        if (!frame || frame.width <= 0 || frame.height <= 0)
            return null;
        return {
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
        };
    } catch {
        return null;
    }
}

function isWindowMoveOrResizeGrab(grabOp) {
    if (grabOp === undefined || grabOp === null)
        return false;
    if (Meta.GrabOp?.NONE !== undefined && grabOp === Meta.GrabOp.NONE)
        return false;
    if (Meta.GrabOp?.COMPOSITOR !== undefined && grabOp === Meta.GrabOp.COMPOSITOR)
        return false;
    if (Meta.GrabOp?.WAYLAND_POPUP !== undefined && grabOp === Meta.GrabOp.WAYLAND_POPUP)
        return false;
    return true;
}

function isWindowMaximized(metaWindow) {
    if (typeof metaWindow.is_maximized === 'function')
        return Boolean(metaWindow.is_maximized());

    return Boolean(
        metaWindow.maximized_horizontally &&
        metaWindow.maximized_vertically
    );
}

function isWindowAnyMaximized(metaWindow) {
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

function unmaximizeWindow(metaWindow) {
    if (typeof metaWindow.unmaximize !== 'function')
        return;

    try {
        // Mutter 49+/50 removed the flags parameter from unmaximize().
        metaWindow.unmaximize();
    } catch {
        const bothFlags = Meta.MaximizeFlags?.BOTH ??
            ((Meta.MaximizeFlags?.HORIZONTAL ?? 1) | (Meta.MaximizeFlags?.VERTICAL ?? 2));
        metaWindow.unmaximize(bothFlags);
    }
}

function extractEligibilityInfo(metaWindow) {
    let transientFor = null;
    try {
        transientFor = typeof metaWindow.get_transient_for === 'function'
            ? metaWindow.get_transient_for()
            : null;
    } catch {
        transientFor = null;
    }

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
    };
}

export class WindowInsetService {
    constructor(tracker, settings, {
        display = global.display,
        windowManager = global.window_manager,
        layoutManager = Main.layoutManager,
        getEnvironmentClearances = null,
        animateWindow = null,
        onManualTile = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._display = display;
        this._windowManager = windowManager;
        this._layoutManager = layoutManager;
        this._getEnvironmentClearances = getEnvironmentClearances;
        this._animateWindow = animateWindow;
        this._onManualTile = onManualTile;

        this._windowScopes = new Map();
        this._autoPadScope = null;
        this._managedSlots = new Map();
        this._preMaximizeBounds = new Map();
        this._paddedMaximized = new Set();
        this._grabbedWindows = new Set();
        this._adjustingWindows = new Set();
        this._pendingWindows = new Map();
        this._flushIdleId = 0;

        this._insetEnabled = this._readInsetEnabled();
        this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        this._autoPadMaximize = Boolean(this._settings.get_boolean('auto-pad-maximize'));
        this._cachedGaps = null;

        if (this._settings.settings_schema?.has_key('inset-enabled')) {
            this._tracker.connect(this._settings, 'changed::inset-enabled', () => {
                this._insetEnabled = this._readInsetEnabled();
                this._cachedGaps = null;
            });
        }

        this._tracker.connect(this._settings, 'changed::auto-tile', () => {
            this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        });

        this._tracker.connect(this._settings, 'changed::auto-pad-maximize', () => {
            this._autoPadMaximize = Boolean(this._settings.get_boolean('auto-pad-maximize'));
        });

        for (const key of GAP_SETTING_KEYS) {
            this._tracker.connect(this._settings, `changed::${key}`, () => {
                this._cachedGaps = null;
            });
        }

        this._tracker.connect(this._display, 'grab-op-begin', (_display, metaWindow, grabOp) => {
            if (!metaWindow || isObjectDisposed(metaWindow))
                return;
            if (!isWindowMoveOrResizeGrab(grabOp))
                return;
            if (this._adjustingWindows.has(metaWindow))
                return;

            this._grabbedWindows.add(metaWindow);
            this._pendingWindows.delete(metaWindow);
            this._managedSlots.delete(metaWindow);
            this._paddedMaximized.delete(metaWindow);
        });

        this._tracker.connect(this._display, 'grab-op-end', (_display, metaWindow) => {
            if (!metaWindow)
                return;

            this._grabbedWindows.delete(metaWindow);
            if (isObjectDisposed(metaWindow)) {
                this._untrackWindow(metaWindow);
                return;
            }
            if (
                this._windowScopes.has(metaWindow) &&
                !this._adjustingWindows.has(metaWindow) &&
                !this._managedSlots.has(metaWindow) &&
                !isWindowAnyMaximized(metaWindow)
            )
                this._recordPreMaximizeBounds(metaWindow);
        });

        this._tracker.connect(this._display, 'window-entered-monitor', (_display, _monitorIndex, metaWindow) => {
            if (!this._shouldHandleGeometry())
                return;
            if (!metaWindow || isObjectDisposed(metaWindow))
                return;
            if (this._grabbedWindows.has(metaWindow) || this._adjustingWindows.has(metaWindow))
                return;

            const slot = this._managedSlots.get(metaWindow);
            if (slot) {
                this._scheduleApply(metaWindow, slot, {fromAutoMaximize: false});
            } else if (this._isAutoPadEnabled() && isWindowMaximized(metaWindow)) {
                this._trackWindow(metaWindow);
                this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: true});
            }
        });

        if (this._windowManager && typeof this._windowManager.connect === 'function') {
            this._tracker.connect(this._windowManager, 'destroy', (_wm, actor) => {
                const metaWindow = typeof actor?.get_meta_window === 'function'
                    ? actor.get_meta_window()
                    : null;
                if (metaWindow)
                    this._untrackWindow(metaWindow);
            });
        }

        this._tracker.connect(this._layoutManager, 'monitors-changed', () => {
            if (this._shouldHandleGeometry())
                this.reapplyManagedWindows();
        });

        this._tracker.connect(this._display, 'workareas-changed', () => {
            if (this._shouldHandleGeometry())
                this.reapplyManagedWindows();
        });

        this._tracker.addCleanup(() => {
            this._cancelPendingFlush();
            this._cachedGaps = null;
            this._detachAutoPadTracking();
            this._clearWindowScopes();
            this._pendingWindows.clear();
            this._adjustingWindows.clear();
            this._managedSlots.clear();
            this._preMaximizeBounds.clear();
            this._paddedMaximized.clear();
            this._grabbedWindows.clear();
        });

        this.syncTrackingState();
    }

    _readInsetEnabled() {
        try {
            if (this._settings.settings_schema?.has_key('inset-enabled'))
                return Boolean(this._settings.get_boolean('inset-enabled'));
        } catch {
            // Fall through to default true
        }
        return true;
    }

    _readGapSettings() {
        if (!this._cachedGaps) {
            this._cachedGaps = {
                insetEnabled: this._insetEnabled,
                topGap: this._settings.get_int('top-gap'),
                bottomGap: this._settings.get_int('bottom-gap'),
                sideGap: this._settings.get_int('side-gap'),
                innerGap: this._settings.get_int('inner-gap'),
                respectIslandTopGap: this._settings.get_boolean('respect-island-top-gap'),
                islandTopClearance: this._settings.get_int('island-top-clearance'),
                respectDockGap: this._settings.get_boolean('respect-dock-gap'),
                dockClearance: this._settings.get_int('dock-clearance'),
            };
        }
        return this._cachedGaps;
    }

    _isAutoTileEnabled() {
        return this._autoTileEnabled;
    }

    _shouldHandleGeometry() {
        return shouldWindowInsetHandleGeometry({
            autoTileEnabled: this._isAutoTileEnabled(),
        });
    }

    _isAutoPadEnabled() {
        return shouldWindowInsetTrackWindows({
            autoTileEnabled: this._isAutoTileEnabled(),
            autoPadMaximize: this._autoPadMaximize,
            insetEnabled: this._insetEnabled,
        });
    }

    _cancelPendingFlush() {
        if (this._flushIdleId) {
            this._tracker.removeSource(this._flushIdleId);
            this._flushIdleId = 0;
        }
    }

    _attachAutoPadTracking() {
        if (this._tracker.disposed || this._autoPadScope)
            return;

        const scope = this._tracker.createScope();
        this._autoPadScope = scope;

        scope.connect(this._display, 'window-created', (_display, metaWindow) => {
            if (!metaWindow || !this._isAutoPadEnabled())
                return;
            this._trackWindow(metaWindow);
            if (this._isAutoPadEnabled() && isWindowMaximized(metaWindow))
                this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: true});
        });

        if (this._windowManager && typeof this._windowManager.connect === 'function') {
            scope.connect(this._windowManager, 'map', (_wm, actor) => {
                this._handleAutoPadWindowMap(scope, actor);
            });
        }
    }

    _handleAutoPadWindowMap(parentScope, actor) {
        if (this._tracker.disposed || !this._isAutoPadEnabled() || isObjectDisposed(actor))
            return;

        const metaWindow = typeof actor.get_meta_window === 'function'
            ? actor.get_meta_window()
            : null;
        if (!metaWindow || isObjectDisposed(metaWindow))
            return;

        this._trackWindow(metaWindow);

        const trySchedule = () => {
            if (this._tracker.disposed || !this._isAutoPadEnabled() || isObjectDisposed(metaWindow))
                return;
            if (
                this._grabbedWindows.has(metaWindow) ||
                this._adjustingWindows.has(metaWindow) ||
                this._pendingWindows.has(metaWindow) ||
                this._paddedMaximized.has(metaWindow) ||
                this._managedSlots.has(metaWindow)
            )
                return;
            if (isWindowMaximized(metaWindow))
                this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: true});
        };

        trySchedule();

        if (
            this._paddedMaximized.has(metaWindow) ||
            this._managedSlots.has(metaWindow) ||
            typeof actor.connect !== 'function'
        )
            return;

        const actorScope = parentScope.createScope();
        try {
            actorScope.connect(actor, 'first-frame', () => {
                actorScope.dispose();
                trySchedule();
            });
            actorScope.connect(actor, 'destroy', () => {
                actorScope.dispose();
            });
        } catch {
            actorScope.dispose();
        }
    }

    _detachAutoPadTracking() {
        if (this._autoPadScope) {
            const scope = this._autoPadScope;
            this._autoPadScope = null;
            scope.dispose();
        }
    }

    _clearWindowScopes({keepManaged = false} = {}) {
        for (const [metaWindow, scope] of Array.from(this._windowScopes.entries())) {
            if (keepManaged && this._managedSlots.has(metaWindow))
                continue;
            this._windowScopes.delete(metaWindow);
            this._preMaximizeBounds.delete(metaWindow);
            this._grabbedWindows.delete(metaWindow);
            this._pendingWindows.delete(metaWindow);
            scope.dispose();
        }
    }

    /**
     * Synchronizes proactive per-window tracking and manual slot ownership when
     * `auto-tile` or `auto-pad-maximize` is toggled.
     */
    syncTrackingState() {
        if (this._tracker.disposed)
            return;

        this._insetEnabled = this._readInsetEnabled();
        this._cachedGaps = null;
        this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        this._autoPadMaximize = Boolean(this._settings.get_boolean('auto-pad-maximize'));

        if (this._isAutoTileEnabled()) {
            this._cancelPendingFlush();
            this._pendingWindows.clear();
            this._managedSlots.clear();
            this._preMaximizeBounds.clear();
            this._paddedMaximized.clear();
            this._grabbedWindows.clear();
            this._detachAutoPadTracking();
            this._clearWindowScopes();
            return;
        }

        if (this._isAutoPadEnabled()) {
            this._attachAutoPadTracking();
            this._trackExistingWindows();
        } else {
            this._detachAutoPadTracking();
            this._clearWindowScopes({keepManaged: true});
        }
    }

    _isWindowTrackable(metaWindow) {
        if (isObjectDisposed(metaWindow))
            return false;

        return isTrackableWindow(extractEligibilityInfo(metaWindow), {
            normalWindowType: Meta.WindowType.NORMAL,
        });
    }

    _isWindowEligible(metaWindow) {
        if (isObjectDisposed(metaWindow))
            return false;

        return isEligibleWindow(extractEligibilityInfo(metaWindow), {
            normalWindowType: Meta.WindowType.NORMAL,
        });
    }

    _recordPreMaximizeBounds(metaWindow) {
        if (isObjectDisposed(metaWindow))
            return;
        if (isWindowAnyMaximized(metaWindow) || metaWindow.is_fullscreen?.())
            return;

        const rect = readFrameRect(metaWindow);
        if (rect)
            this._preMaximizeBounds.set(metaWindow, rect);
    }

    _getMonitorScale(monitorIndex) {
        try {
            const monitor = this._layoutManager.monitors?.[monitorIndex];
            if (monitor && Number.isFinite(monitor.geometry_scale) && monitor.geometry_scale > 0)
                return sanitizeScaleFactor(monitor.geometry_scale);
        } catch {
            // Fall through
        }

        try {
            if (typeof this._display.get_monitor_scale === 'function')
                return sanitizeScaleFactor(this._display.get_monitor_scale(monitorIndex));
        } catch {
            // Fall through
        }

        return 1;
    }

    _getMonitorContext(metaWindow) {
        if (isObjectDisposed(metaWindow))
            return null;

        let monitorIndex = -1;
        try {
            monitorIndex = metaWindow.get_monitor();
        } catch {
            return null;
        }

        if (!Number.isInteger(monitorIndex) || monitorIndex < 0)
            return null;

        let workArea = null;
        try {
            workArea = this._layoutManager.getWorkAreaForMonitor(monitorIndex);
        } catch {
            return null;
        }

        if (!workArea)
            return null;

        const primaryIndex = this._layoutManager.primaryIndex;
        const isPrimaryMonitor = monitorIndex === primaryIndex;
        const scaleFactor = this._getMonitorScale(monitorIndex);
        return {
            monitorIndex,
            primaryIndex,
            scaleFactor,
            workArea: {
                x: workArea.x,
                y: workArea.y,
                width: workArea.width,
                height: workArea.height,
            },
            isPrimaryMonitor,
        };
    }

    _isWindowCoveringMonitorWorkArea(metaWindow) {
        if (!this._isWindowEligible(metaWindow))
            return false;

        const context = this._getMonitorContext(metaWindow);
        if (!context)
            return false;

        const frameRect = readFrameRect(metaWindow);
        if (!frameRect)
            return false;

        const tolerance = Math.round(DEFAULT_WORKAREA_COVER_TOLERANCE_PX * context.scaleFactor);
        return isWindowCoveringWorkArea(frameRect, context.workArea, tolerance);
    }

    _trackExistingWindows() {
        let actors = [];
        try {
            actors = global.get_window_actors?.() ?? [];
        } catch {
            actors = [];
        }

        for (const actor of actors) {
            if (isObjectDisposed(actor))
                continue;
            const metaWindow = typeof actor.get_meta_window === 'function'
                ? actor.get_meta_window()
                : null;
            if (metaWindow) {
                this._trackWindow(metaWindow);
                if (!this._isAutoPadEnabled())
                    continue;

                if (isWindowMaximized(metaWindow)) {
                    this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: true});
                } else if (!this._managedSlots.has(metaWindow) &&
                    this._isWindowCoveringMonitorWorkArea(metaWindow)) {
                    this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: false});
                }
            }
        }
    }

    _trackWindow(metaWindow) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return;

        if (this._windowScopes.has(metaWindow))
            return;

        if (!this._isWindowTrackable(metaWindow))
            return;

        const scope = this._tracker.createScope();
        this._windowScopes.set(metaWindow, scope);

        if (!isWindowAnyMaximized(metaWindow))
            this._recordPreMaximizeBounds(metaWindow);

        const onNormalGeometryChanged = () => {
            if (isObjectDisposed(metaWindow))
                return;
            if (
                this._adjustingWindows.has(metaWindow) ||
                this._grabbedWindows.has(metaWindow) ||
                this._managedSlots.has(metaWindow) ||
                isWindowAnyMaximized(metaWindow)
            )
                return;

            this._recordPreMaximizeBounds(metaWindow);
        };

        const onMaximizeNotify = () => {
            if (!this._isAutoPadEnabled())
                return;
            if (this._adjustingWindows.has(metaWindow))
                return;
            if (isObjectDisposed(metaWindow))
                return;
            if (!isWindowMaximized(metaWindow))
                return;

            if (this._paddedMaximized.has(metaWindow) && this._preMaximizeBounds.has(metaWindow)) {
                this._scheduleRestore(metaWindow);
                return;
            }

            this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: true});
        };

        scope.connect(metaWindow, 'position-changed', onNormalGeometryChanged);
        scope.connect(metaWindow, 'size-changed', onNormalGeometryChanged);
        scope.connect(metaWindow, 'notify::maximized-horizontally', onMaximizeNotify);
        scope.connect(metaWindow, 'notify::maximized-vertically', onMaximizeNotify);

        scope.connect(metaWindow, 'notify::fullscreen', () => {
            if (isObjectDisposed(metaWindow))
                return;
            if (metaWindow.is_fullscreen?.()) {
                this._pendingWindows.delete(metaWindow);
                this._managedSlots.delete(metaWindow);
                this._paddedMaximized.delete(metaWindow);
            }
        });

        scope.connect(metaWindow, 'unmanaged', () => {
            this._untrackWindow(metaWindow);
        });
    }

    _untrackWindow(metaWindow) {
        this._pendingWindows.delete(metaWindow);
        this._adjustingWindows.delete(metaWindow);
        this._managedSlots.delete(metaWindow);
        this._preMaximizeBounds.delete(metaWindow);
        this._paddedMaximized.delete(metaWindow);
        this._grabbedWindows.delete(metaWindow);

        const scope = this._windowScopes.get(metaWindow);
        if (scope) {
            this._windowScopes.delete(metaWindow);
            scope.dispose();
        }
    }

    /**
     * Clears manual slot tracking for a window (e.g. when returning it to BSP auto-tiling).
     */
    clearManagedWindow(metaWindow) {
        if (!metaWindow)
            return;
        this._pendingWindows.delete(metaWindow);
        this._managedSlots.delete(metaWindow);
        this._paddedMaximized.delete(metaWindow);
    }

    _scheduleRestore(metaWindow) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return;

        this._pendingWindows.set(metaWindow, {restore: true});

        if (this._flushIdleId)
            return;

        this._flushIdleId = this._tracker.idle(() => {
            this._flushIdleId = 0;
            this._flushPending();
            return false;
        });
    }

    _scheduleApply(metaWindow, slot, {fromAutoMaximize = false} = {}) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return;

        if (!isValidTileSlot(slot))
            return;

        this._pendingWindows.set(metaWindow, {slot, fromAutoMaximize, restore: false});

        if (this._flushIdleId)
            return;

        this._flushIdleId = this._tracker.idle(() => {
            this._flushIdleId = 0;
            this._flushPending();
            return false;
        });
    }

    _flushPending() {
        if (this._tracker.disposed || this._pendingWindows.size === 0)
            return;

        const batch = Array.from(this._pendingWindows.entries());
        this._pendingWindows.clear();

        const gaps = this._readGapSettings();
        const envClearances = this._getEnvironmentClearances?.() ?? {};

        for (const [metaWindow, request] of batch) {
            if (isObjectDisposed(metaWindow)) {
                this._untrackWindow(metaWindow);
                continue;
            }
            if (request.restore) {
                this._restorePreMaximizeBounds(metaWindow);
            } else {
                this._applySlotNow(metaWindow, request.slot, {
                    fromAutoMaximize: request.fromAutoMaximize,
                    gaps,
                    envClearances,
                });
            }
        }
    }

    _restorePreMaximizeBounds(metaWindow) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return false;

        if (this._adjustingWindows.has(metaWindow)) {
            this._pendingWindows.set(metaWindow, {restore: true});
            return false;
        }

        const savedRect = this._preMaximizeBounds.get(metaWindow);
        if (!savedRect)
            return false;

        this._adjustingWindows.add(metaWindow);
        const wasMaximized = isWindowAnyMaximized(metaWindow);

        const moveToSaved = (animate = false) => {
            if (this._tracker.disposed || isObjectDisposed(metaWindow))
                return;

            const currentRect = readFrameRect(metaWindow);
            if (isWindowAnyMaximized(metaWindow))
                unmaximizeWindow(metaWindow);

            if (!currentRect || !rectsMatch(currentRect, savedRect, DEFAULT_RECT_TOLERANCE_PX)) {
                metaWindow.move_resize_frame(
                    false,
                    savedRect.x,
                    savedRect.y,
                    savedRect.width,
                    savedRect.height
                );
                if (animate && currentRect)
                    this._animateWindow?.(metaWindow, currentRect, savedRect);
            }
        };

        try {
            moveToSaved(true);
            this._managedSlots.delete(metaWindow);
            this._paddedMaximized.delete(metaWindow);

            const releaseGuard = () => {
                this._adjustingWindows.delete(metaWindow);
                const deferred = this._pendingWindows.get(metaWindow);
                if (deferred) {
                    this._pendingWindows.delete(metaWindow);
                    if (deferred.restore) {
                        this._scheduleRestore(metaWindow);
                    } else {
                        this._scheduleApply(metaWindow, deferred.slot, {
                            fromAutoMaximize: deferred.fromAutoMaximize,
                        });
                    }
                }
            };

            if (wasMaximized) {
                this._tracker.timeout(UNMAXIMIZE_CONFIRM_DELAY_MS, () => {
                    try {
                        moveToSaved(false);
                    } catch (err) {
                        console.error('[Nomon Inset] Failed to confirm restored window bounds:', err);
                    } finally {
                        releaseGuard();
                    }
                    return false;
                });
            } else {
                this._tracker.idle(() => {
                    releaseGuard();
                    return false;
                });
            }

            return true;
        } catch (err) {
            console.error('[Nomon Inset] Failed to restore window bounds:', err);
            this._adjustingWindows.delete(metaWindow);
            return false;
        }
    }

    _applySlotNow(metaWindow, slot, {
        fromAutoMaximize = false,
        gaps = null,
        envClearances = null,
    } = {}) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return false;

        if (this._adjustingWindows.has(metaWindow)) {
            this._pendingWindows.set(metaWindow, {slot, fromAutoMaximize, restore: false});
            return false;
        }

        if (fromAutoMaximize && !this._isAutoPadEnabled())
            return false;

        if (!this._isWindowEligible(metaWindow))
            return false;

        if (fromAutoMaximize && !isWindowMaximized(metaWindow) && !this._paddedMaximized.has(metaWindow))
            return false;

        const computeTargetRect = (useGaps = null, useClearances = null) => {
            const ctx = this._getMonitorContext(metaWindow);
            if (!ctx)
                return null;

            const resolvedGaps = useGaps ?? this._readGapSettings();
            const resolvedClearances = useClearances ?? this._getEnvironmentClearances?.() ?? {};
            const dockApplies = shouldApplyDockClearance({
                isPrimaryMonitor: ctx.isPrimaryMonitor,
                monitorIndex: ctx.monitorIndex,
                primaryIndex: ctx.primaryIndex,
                dockMultiMonitor: resolvedClearances.dockMultiMonitor,
                dockPreferredMonitor: resolvedClearances.dockPreferredMonitor,
            });
            const geometryOptions = {
                isPrimaryMonitor: ctx.isPrimaryMonitor,
                detectedIslandClearance: resolvedClearances.detectedIslandClearance,
                dockEdge: dockApplies ? resolvedClearances.dockEdge : undefined,
                detectedDockClearance: dockApplies ? resolvedClearances.detectedDockClearance : 0,
                scaleFactor: ctx.scaleFactor,
            };
            return slot === TILE_SLOTS.FILL
                ? computePaddedRect(ctx.workArea, resolvedGaps, geometryOptions)
                : computeTiledRect(ctx.workArea, slot, resolvedGaps, geometryOptions);
        };

        if (!this._managedSlots.has(metaWindow) && !isWindowAnyMaximized(metaWindow))
            this._recordPreMaximizeBounds(metaWindow);

        const initialTargetRect = computeTargetRect(gaps, envClearances);
        if (!initialTargetRect)
            return false;

        this._adjustingWindows.add(metaWindow);
        const wasMaximized = isWindowAnyMaximized(metaWindow);

        const moveToTarget = (animate = false, fresh = false) => {
            if (this._tracker.disposed || isObjectDisposed(metaWindow))
                return;
            if (fresh && !this._managedSlots.has(metaWindow))
                return;

            const targetRect = fresh ? computeTargetRect() : initialTargetRect;
            if (!targetRect)
                return;

            const currentRect = readFrameRect(metaWindow);

            if (isWindowAnyMaximized(metaWindow))
                unmaximizeWindow(metaWindow);

            if (!currentRect || !rectsMatch(currentRect, targetRect, DEFAULT_RECT_TOLERANCE_PX)) {
                metaWindow.move_resize_frame(
                    false,
                    targetRect.x,
                    targetRect.y,
                    targetRect.width,
                    targetRect.height
                );
                if (animate && currentRect)
                    this._animateWindow?.(metaWindow, currentRect, targetRect);
            }
        };

        try {
            moveToTarget(true, false);
            this._managedSlots.set(metaWindow, slot);
            if (fromAutoMaximize)
                this._paddedMaximized.add(metaWindow);
            else if (slot !== TILE_SLOTS.FILL)
                this._paddedMaximized.delete(metaWindow);

            const releaseGuard = () => {
                this._adjustingWindows.delete(metaWindow);
                const deferred = this._pendingWindows.get(metaWindow);
                if (deferred) {
                    this._pendingWindows.delete(metaWindow);
                    if (deferred.restore) {
                        this._scheduleRestore(metaWindow);
                    } else {
                        this._scheduleApply(metaWindow, deferred.slot, {
                            fromAutoMaximize: deferred.fromAutoMaximize,
                        });
                    }
                }
            };

            if (wasMaximized) {
                // On Wayland, unmaximize() queues an async configure that can
                // overwrite a same-tick move_resize_frame(). Recompute fresh
                // workArea/clearances once the compositor settles, then release
                // the re-entrancy guard.
                this._tracker.timeout(UNMAXIMIZE_CONFIRM_DELAY_MS, () => {
                    try {
                        moveToTarget(false, true);
                    } catch (err) {
                        console.error('[Nomon Inset] Failed to confirm window bounds:', err);
                    } finally {
                        releaseGuard();
                    }
                    return false;
                });
            } else {
                // Release the re-entrancy guard on the next idle tick so async
                // Wayland/Mutter notify echoes do not trigger a feedback loop.
                this._tracker.idle(() => {
                    releaseGuard();
                    return false;
                });
            }

            return true;
        } catch (err) {
            console.error('[Nomon Inset] Failed to position window:', err);
            this._adjustingWindows.delete(metaWindow);
            return false;
        }
    }

    /**
     * Applies a tiling slot (`fill`, `left`, `right`, corners, etc.) to the
     * currently focused normal window.
     */
    applySlotToFocusedWindow(slot) {
        if (this._tracker.disposed || !isValidTileSlot(slot))
            return false;

        let focused = null;
        try {
            focused = this._display.get_focus_window?.() ?? this._display.focus_window ?? null;
        } catch {
            focused = null;
        }

        if (!focused || isObjectDisposed(focused))
            return false;

        this._trackWindow(focused);
        this._onManualTile?.(focused);
        this._scheduleApply(focused, slot, {fromAutoMaximize: false});
        return true;
    }

    /**
     * Re-applies padded/tiled bounds to all windows currently tracked in a
     * Nomon Inset slot (e.g., after gap preference or monitor layout changes).
     * No-op while auto-tile is enabled so AutoTileService remains the single
     * geometry authority.
     */
    reapplyManagedWindows() {
        if (this._tracker.disposed || !this._shouldHandleGeometry())
            return;

        for (const [metaWindow, slot] of Array.from(this._managedSlots.entries())) {
            if (isObjectDisposed(metaWindow)) {
                this._untrackWindow(metaWindow);
                continue;
            }
            if (!this._isWindowEligible(metaWindow)) {
                this._managedSlots.delete(metaWindow);
                this._paddedMaximized.delete(metaWindow);
                continue;
            }
            this._scheduleApply(metaWindow, slot, {fromAutoMaximize: false});
        }
    }
}
