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

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_RECT_TOLERANCE_PX,
    DEFAULT_WORKAREA_COVER_TOLERANCE_PX,
    TILE_SLOTS,
    computeFallbackRestoreRect,
    computePaddedRect,
    computeTiledRect,
    isEligibleWindow,
    isTrackableWindow,
    isValidTileSlot,
    isWindowCoveringWorkArea,
    rectsMatch,
    shouldApplyDockClearance,
    shouldRestoreOnMaximize,
    shouldWindowInsetHandleGeometry,
    shouldWindowInsetTrackWindows,
} from '../logic/insetGeometry.js';
import {
    InsetGapSettingsReader,
    extractEligibilityInfo,
    getMonitorScale,
    isWindowAnyMaximized,
    isWindowMoveOrResizeGrab,
    scheduleUnmaximizeConfirm,
    unmaximizeWindow,
} from './insetWindowUtils.js';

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

function isWindowMaximized(metaWindow) {
    if (typeof metaWindow.is_maximized === 'function')
        return Boolean(metaWindow.is_maximized());

    return Boolean(
        metaWindow.maximized_horizontally &&
        metaWindow.maximized_vertically
    );
}

export class WindowInsetService {
    constructor(tracker, settings, {
        display = global.display,
        windowManager = global.window_manager,
        layoutManager = Main.layoutManager,
        getEnvironmentClearances = null,
        getStageScaleFactor = null,
        animateWindow = null,
        onManualTile = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._display = display;
        this._windowManager = windowManager;
        this._layoutManager = layoutManager;
        this._getEnvironmentClearances = getEnvironmentClearances;
        this._getStageScaleFactor = getStageScaleFactor;
        this._animateWindow = animateWindow;
        this._onManualTile = onManualTile;

        this._windowScopes = new Map();
        this._autoPadScope = null;
        this._managedSlots = new Map();
        this._preMaximizeBounds = new Map();
        this._paddedMaximized = new Set();
        this._paddedMaximizedMeta = new Map();
        this._grabbedWindows = new Set();
        this._adjustingWindows = new Set();
        this._pendingWindows = new Map();
        this._flushIdleId = 0;

        this._gapSettings = new InsetGapSettingsReader(this._tracker, this._settings);
        this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        this._autoPadMaximize = Boolean(this._settings.get_boolean('auto-pad-maximize'));

        this._tracker.connect(this._settings, 'changed::auto-tile', () => {
            this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        });

        this._tracker.connect(this._settings, 'changed::auto-pad-maximize', () => {
            this._autoPadMaximize = Boolean(this._settings.get_boolean('auto-pad-maximize'));
        });

        this._tracker.connect(this._display, 'grab-op-begin', (_display, metaWindow, grabOp) => {
            if (!metaWindow || isObjectDisposed(metaWindow))
                return;
            if (!isWindowMoveOrResizeGrab(grabOp, Meta.GrabOp))
                return;
            if (this._adjustingWindows.has(metaWindow))
                return;

            this._grabbedWindows.add(metaWindow);
            this._pendingWindows.delete(metaWindow);
            this._managedSlots.delete(metaWindow);
            this._paddedMaximized.delete(metaWindow);
            this._paddedMaximizedMeta.delete(metaWindow);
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
            this._detachAutoPadTracking();
            this._clearWindowScopes();
            this._pendingWindows.clear();
            this._adjustingWindows.clear();
            this._managedSlots.clear();
            this._preMaximizeBounds.clear();
            this._paddedMaximized.clear();
            this._paddedMaximizedMeta.clear();
            this._grabbedWindows.clear();
        });

        this.syncTrackingState();
    }

    _readGapSettings() {
        return this._gapSettings.read();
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
            insetEnabled: this._gapSettings.isInsetEnabled(),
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

        this._gapSettings.invalidate();
        this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        this._autoPadMaximize = Boolean(this._settings.get_boolean('auto-pad-maximize'));

        if (this._isAutoTileEnabled()) {
            this._cancelPendingFlush();
            this._pendingWindows.clear();
            this._managedSlots.clear();
            this._preMaximizeBounds.clear();
            this._paddedMaximized.clear();
            this._paddedMaximizedMeta.clear();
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

    _readStageScaleFactor() {
        if (typeof this._getStageScaleFactor === 'function') {
            try {
                const factor = this._getStageScaleFactor();
                return Number.isFinite(factor) && factor > 0 ? factor : null;
            } catch {
                return null;
            }
        }
        try {
            const stage = globalThis.global?.stage ?? null;
            if (!stage || isObjectDisposed(stage))
                return null;
            const factor = St.ThemeContext?.get_for_stage?.(stage)?.scale_factor;
            return Number.isFinite(factor) && factor > 0 ? factor : null;
        } catch {
            return null;
        }
    }

    _getMonitorScale(monitorIndex) {
        return getMonitorScale(this._layoutManager, this._display, monitorIndex, {
            stageScaleFactor: this._readStageScaleFactor(),
        });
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
            if (!isWindowMaximized(metaWindow)) {
                if (!isWindowAnyMaximized(metaWindow)) {
                    const meta = this._paddedMaximizedMeta.get(metaWindow);
                    if (meta)
                        meta.observedUnmaximized = true;
                } else {
                    // GNOME built-in horizontal/vertical half-tile: yield ownership
                    // so reapplyManagedWindows() never fights native half-tiling.
                    this._managedSlots.delete(metaWindow);
                    this._paddedMaximized.delete(metaWindow);
                    this._paddedMaximizedMeta.delete(metaWindow);
                }
                return;
            }

            const meta = this._paddedMaximizedMeta.get(metaWindow);
            const elapsedMs = meta ? (GLib.get_monotonic_time() / 1000) - meta.appliedAtMs : 0;
            if (shouldRestoreOnMaximize({
                isPaddedMaximized: this._paddedMaximized.has(metaWindow),
                hasObservedUnmaximized: Boolean(meta?.observedUnmaximized),
                elapsedMs,
            })) {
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
                this._paddedMaximizedMeta.delete(metaWindow);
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
        this._paddedMaximizedMeta.delete(metaWindow);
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
        this._paddedMaximizedMeta.delete(metaWindow);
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

        let savedRect = this._preMaximizeBounds.get(metaWindow);
        if (!savedRect) {
            const ctx = this._getMonitorContext(metaWindow);
            savedRect = ctx ? computeFallbackRestoreRect(ctx.workArea) : null;
        }
        if (!savedRect)
            return false;

        this._adjustingWindows.add(metaWindow);
        const wasMaximized = isWindowAnyMaximized(metaWindow);

        const moveToSaved = (animate = false) => {
            if (this._tracker.disposed || isObjectDisposed(metaWindow))
                return;

            const currentRect = readFrameRect(metaWindow);
            if (isWindowAnyMaximized(metaWindow))
                unmaximizeWindow(metaWindow, Meta.MaximizeFlags);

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
            this._paddedMaximizedMeta.delete(metaWindow);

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

            scheduleUnmaximizeConfirm(this._tracker, {
                wasMaximized,
                onConfirm: () => moveToSaved(false),
                onError: err => console.error('[Nomon Inset] Failed to confirm restored window bounds:', err),
                onFinish: releaseGuard,
            });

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
                unmaximizeWindow(metaWindow, Meta.MaximizeFlags);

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
            if (fromAutoMaximize) {
                this._paddedMaximized.add(metaWindow);
                this._paddedMaximizedMeta.set(metaWindow, {
                    appliedAtMs: GLib.get_monotonic_time() / 1000,
                    observedUnmaximized: !isWindowAnyMaximized(metaWindow),
                });
            } else if (slot !== TILE_SLOTS.FILL) {
                this._paddedMaximized.delete(metaWindow);
                this._paddedMaximizedMeta.delete(metaWindow);
            }

            const releaseGuard = () => {
                this._adjustingWindows.delete(metaWindow);
                const meta = this._paddedMaximizedMeta.get(metaWindow);
                if (meta && !isObjectDisposed(metaWindow) && !isWindowAnyMaximized(metaWindow)) {
                    meta.observedUnmaximized = true;
                    meta.appliedAtMs = GLib.get_monotonic_time() / 1000;
                }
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

            // On Wayland, unmaximize() queues an async configure that can
            // overwrite a same-tick move_resize_frame(). Recompute fresh
            // workArea/clearances once the compositor settles, then release
            // the re-entrancy guard.
            scheduleUnmaximizeConfirm(this._tracker, {
                wasMaximized,
                onConfirm: () => moveToTarget(false, true),
                onError: err => console.error('[Nomon Inset] Failed to confirm window bounds:', err),
                onFinish: releaseGuard,
            });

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
                this._paddedMaximizedMeta.delete(metaWindow);
                continue;
            }
            this._scheduleApply(metaWindow, slot, {fromAutoMaximize: false});
        }
    }
}
