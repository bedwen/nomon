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
    TILE_SLOTS,
    computePaddedRect,
    computeTiledRect,
    isEligibleWindow,
    isValidTileSlot,
    rectsMatch,
} from '../logic/insetGeometry.js';

const UNMAXIMIZE_CONFIRM_DELAY_MS = 80;

function isWindowMaximized(metaWindow) {
    if (typeof metaWindow.is_maximized === 'function')
        return Boolean(metaWindow.is_maximized());

    return Boolean(
        metaWindow.maximized_horizontally &&
        metaWindow.maximized_vertically
    );
}

function unmaximizeWindow(metaWindow) {
    if (typeof metaWindow.unmaximize !== 'function')
        return;

    try {
        // Mutter 49+/50 removed the flags parameter from unmaximize().
        metaWindow.unmaximize();
    } catch {
        if (Meta.MaximizeFlags?.BOTH !== undefined)
            metaWindow.unmaximize(Meta.MaximizeFlags.BOTH);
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
        isMaximized: isWindowMaximized(metaWindow),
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
        layoutManager = Main.layoutManager,
        getEnvironmentClearances = null,
        animateWindow = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._display = display;
        this._layoutManager = layoutManager;
        this._getEnvironmentClearances = getEnvironmentClearances;
        this._animateWindow = animateWindow;

        this._windowScopes = new Map();
        this._managedSlots = new Map();
        this._adjustingWindows = new Set();
        this._pendingWindows = new Map();
        this._flushIdleId = 0;

        this._tracker.connect(this._display, 'window-created', (_display, metaWindow) => {
            this._trackWindow(metaWindow);
        });

        this._tracker.connect(this._layoutManager, 'monitors-changed', () => {
            this.reapplyManagedWindows();
        });

        this._tracker.connect(this._display, 'workareas-changed', () => {
            this.reapplyManagedWindows();
        });

        this._tracker.addCleanup(() => {
            this._flushIdleId = 0;
            this._pendingWindows.clear();
            this._adjustingWindows.clear();
            this._managedSlots.clear();
            this._windowScopes.clear();
        });

        this._trackExistingWindows();
    }

    _readGapSettings() {
        return {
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

    _isAutoPadEnabled() {
        if (this._settings.get_boolean('auto-tile'))
            return false;
        return Boolean(this._settings.get_boolean('auto-pad-maximize'));
    }

    _isWindowEligible(metaWindow) {
        if (isObjectDisposed(metaWindow))
            return false;

        return isEligibleWindow(extractEligibilityInfo(metaWindow), {
            normalWindowType: Meta.WindowType.NORMAL,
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

        const isPrimaryMonitor = monitorIndex === this._layoutManager.primaryIndex;
        return {
            monitorIndex,
            workArea: {
                x: workArea.x,
                y: workArea.y,
                width: workArea.width,
                height: workArea.height,
            },
            isPrimaryMonitor,
        };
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
                if (this._isAutoPadEnabled() && isWindowMaximized(metaWindow))
                    this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: true});
            }
        }
    }

    _trackWindow(metaWindow) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return;

        if (this._windowScopes.has(metaWindow))
            return;

        const scope = this._tracker.createScope();
        this._windowScopes.set(metaWindow, scope);

        const onMaximizeNotify = () => {
            if (!this._isAutoPadEnabled())
                return;
            if (this._adjustingWindows.has(metaWindow))
                return;
            if (isObjectDisposed(metaWindow))
                return;
            if (!isWindowMaximized(metaWindow))
                return;

            this._scheduleApply(metaWindow, TILE_SLOTS.FILL, {fromAutoMaximize: true});
        };

        scope.connect(metaWindow, 'notify::maximized-horizontally', onMaximizeNotify);
        scope.connect(metaWindow, 'notify::maximized-vertically', onMaximizeNotify);

        scope.connect(metaWindow, 'notify::fullscreen', () => {
            if (isObjectDisposed(metaWindow))
                return;
            if (metaWindow.is_fullscreen?.()) {
                this._pendingWindows.delete(metaWindow);
                this._managedSlots.delete(metaWindow);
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

        const scope = this._windowScopes.get(metaWindow);
        if (scope) {
            this._windowScopes.delete(metaWindow);
            scope.dispose();
        }
    }

    _scheduleApply(metaWindow, slot, {fromAutoMaximize = false} = {}) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return;

        if (!isValidTileSlot(slot))
            return;

        this._pendingWindows.set(metaWindow, {slot, fromAutoMaximize});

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

        for (const [metaWindow, request] of batch) {
            this._applySlotNow(metaWindow, request.slot, {
                fromAutoMaximize: request.fromAutoMaximize,
            });
        }
    }

    _applySlotNow(metaWindow, slot, {fromAutoMaximize = false} = {}) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return false;

        if (this._adjustingWindows.has(metaWindow)) {
            this._pendingWindows.set(metaWindow, {slot, fromAutoMaximize});
            return false;
        }

        if (fromAutoMaximize && !this._isAutoPadEnabled())
            return false;

        if (!this._isWindowEligible(metaWindow))
            return false;

        if (fromAutoMaximize && !isWindowMaximized(metaWindow))
            return false;

        const context = this._getMonitorContext(metaWindow);
        if (!context)
            return false;

        const gaps = this._readGapSettings();
        const envClearances = this._getEnvironmentClearances?.() ?? {};
        const geometryOptions = {
            isPrimaryMonitor: context.isPrimaryMonitor,
            detectedIslandClearance: envClearances.detectedIslandClearance,
            dockEdge: context.isPrimaryMonitor ? envClearances.dockEdge : undefined,
            detectedDockClearance: context.isPrimaryMonitor ? envClearances.detectedDockClearance : 0,
        };
        const targetRect = slot === TILE_SLOTS.FILL
            ? computePaddedRect(context.workArea, gaps, geometryOptions)
            : computeTiledRect(context.workArea, slot, gaps, geometryOptions);

        if (!targetRect)
            return false;

        this._adjustingWindows.add(metaWindow);
        const wasMaximized = isWindowMaximized(metaWindow);

        const moveToTarget = (animate = false) => {
            if (this._tracker.disposed || isObjectDisposed(metaWindow))
                return;

            let currentRect = null;
            try {
                const frame = metaWindow.get_frame_rect();
                if (frame) {
                    currentRect = {
                        x: frame.x,
                        y: frame.y,
                        width: frame.width,
                        height: frame.height,
                    };
                }
            } catch {
                currentRect = null;
            }

            if (isWindowMaximized(metaWindow))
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
            moveToTarget(true);
            this._managedSlots.set(metaWindow, slot);

            const releaseGuard = () => {
                this._adjustingWindows.delete(metaWindow);
                const deferred = this._pendingWindows.get(metaWindow);
                if (deferred) {
                    this._pendingWindows.delete(metaWindow);
                    this._scheduleWindowSlot(metaWindow, deferred.slot, {
                        fromAutoMaximize: deferred.fromAutoMaximize,
                    });
                }
            };

            if (wasMaximized) {
                // On Wayland, unmaximize() queues an async configure that can
                // overwrite a same-tick move_resize_frame(). Confirm once the
                // compositor settles, then release the re-entrancy guard.
                this._tracker.timeout(UNMAXIMIZE_CONFIRM_DELAY_MS, () => {
                    try {
                        moveToTarget(false);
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
        this._scheduleApply(focused, slot, {fromAutoMaximize: false});
        return true;
    }

    /**
     * Re-applies padded/tiled bounds to all windows currently tracked in a
     * Nomon Inset slot (e.g., after gap preference or monitor layout changes).
     */
    reapplyManagedWindows() {
        if (this._tracker.disposed)
            return;

        for (const [metaWindow, slot] of Array.from(this._managedSlots.entries())) {
            if (isObjectDisposed(metaWindow)) {
                this._untrackWindow(metaWindow);
                continue;
            }
            if (!this._isWindowEligible(metaWindow)) {
                this._managedSlots.delete(metaWindow);
                continue;
            }
            this._scheduleApply(metaWindow, slot, {fromAutoMaximize: false});
        }
    }
}
