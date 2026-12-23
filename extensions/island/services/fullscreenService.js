/**
 * services/fullscreenService.js
 *
 * Single responsibility: track whether the primary monitor currently hosts
 * a fullscreen window, respecting the user's hide-in-fullscreen preference.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    isEligibleTopEdgeWindow,
    isWindowTouchingTopEdge,
} from '../logic/topEdgeGeometry.js';

const WINDOW_MOVE_THROTTLE_MS = 100;

export class FullscreenService {
    constructor(tracker, settings, onChange, {
        isPanelHidden = null,
        moveThrottleMs = WINDOW_MOVE_THROTTLE_MS,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onChange = onChange;
        this._isPanelHidden = isPanelHidden;
        this._moveThrottleMs = Math.max(0, Number(moveThrottleMs) || 0);
        this._hideInFullscreen = Boolean(settings?.get_boolean?.('hide-in-fullscreen'));
        this._hasSettingsSignal = typeof settings?.connect === 'function';
        this._lastState = null;
        this._disposed = false;
        this._windowScopes = new Map();
        this._syncIdleId = 0;
        this._throttleTimerId = 0;

        if (this._hasSettingsSignal) {
            tracker.connect(settings, 'changed::hide-in-fullscreen', () => {
                this._hideInFullscreen = Boolean(this._settings?.get_boolean?.('hide-in-fullscreen'));
                this.sync();
            });
        }

        tracker.connect(global.display, 'in-fullscreen-changed', () => this.sync());
        tracker.connect(global.display, 'restacked', () => this.sync());
        tracker.connect(global.display, 'window-entered-monitor', () => this.sync());
        tracker.connect(global.display, 'window-left-monitor', () => this.sync());
        tracker.connect(global.display, 'grab-op-end', () => this._scheduleSync());
        tracker.connect(global.display, 'window-created', (_display, metaWindow) => {
            this._trackWindow(metaWindow);
            this._scheduleSync();
        });
        tracker.connect(Main.layoutManager, 'monitors-changed', () => this.sync());
        if (Main.overview && typeof Main.overview.connect === 'function')
            tracker.connect(Main.overview, 'hidden', () => this._scheduleSync());
        if (global.workspace_manager) {
            tracker.connect(global.workspace_manager, 'active-workspace-changed', () => {
                this.sync();
                this._scheduleSync();
            });
        }
        if (global.window_manager) {
            for (const sig of ['size-change', 'map', 'destroy', 'minimize', 'unminimize'])
                tracker.connect(global.window_manager, sig, () => this.sync());
        }

        tracker.addCleanup(() => {
            this._disposed = true;
            if (this._syncIdleId) {
                this._tracker?.removeSource?.(this._syncIdleId);
                this._syncIdleId = 0;
            }
            if (this._throttleTimerId) {
                this._tracker?.removeSource?.(this._throttleTimerId);
                this._throttleTimerId = 0;
            }
            this._windowScopes.clear();
            this._lastState = null;
            this._onChange = null;
            this._isPanelHidden = null;
            this._settings = null;
            this._tracker = null;
        });
    }

    _cancelPendingTimers() {
        if (this._syncIdleId) {
            this._tracker?.removeSource?.(this._syncIdleId);
            this._syncIdleId = 0;
        }
        if (this._throttleTimerId) {
            this._tracker?.removeSource?.(this._throttleTimerId);
            this._throttleTimerId = 0;
        }
    }

    _scheduleSync() {
        if (!this._isShellAlive() || this._syncIdleId)
            return;

        if (this._throttleTimerId) {
            this._tracker.removeSource(this._throttleTimerId);
            this._throttleTimerId = 0;
        }

        this._syncIdleId = this._tracker.idle(() => {
            this._syncIdleId = 0;
            this.sync();
            return false;
        });
    }

    _scheduleThrottledSync() {
        if (!this._isShellAlive() || this._syncIdleId || this._throttleTimerId)
            return;

        if (this._moveThrottleMs <= 0) {
            this._scheduleSync();
            return;
        }

        this._throttleTimerId = this._tracker.timeout(this._moveThrottleMs, () => {
            this._throttleTimerId = 0;
            this.sync();
            return false;
        });
    }

    _extractWindowEligibilityInfo(win) {
        return {
            isMinimized: Boolean(win.minimized),
            showingOnWorkspace: typeof win.showing_on_its_workspace === 'function'
                ? Boolean(win.showing_on_its_workspace())
                : true,
            isSkipTaskbar: typeof win.is_skip_taskbar === 'function'
                ? Boolean(win.is_skip_taskbar())
                : false,
            isOverrideRedirect: typeof win.is_override_redirect === 'function'
                ? Boolean(win.is_override_redirect())
                : false,
            windowType: typeof win.get_window_type === 'function'
                ? win.get_window_type()
                : 0,
            isOnAllWorkspaces: typeof win.is_on_all_workspaces === 'function'
                ? Boolean(win.is_on_all_workspaces())
                : false,
        };
    }

    _trackWindow(win) {
        if (!this._isShellAlive() || !win || isObjectDisposed(win))
            return;
        if (this._windowScopes.has(win))
            return;

        try {
            if (typeof win.is_override_redirect === 'function' && win.is_override_redirect())
                return;
            if (typeof win.is_skip_taskbar === 'function' && win.is_skip_taskbar())
                return;
            if (typeof win.get_window_type === 'function' && win.get_window_type() !== 0)
                return;
            if (typeof win.is_on_all_workspaces === 'function' && win.is_on_all_workspaces())
                return;
        } catch {
            return;
        }

        const scope = this._tracker.createScope();
        this._windowScopes.set(win, scope);
        scope.connect(win, 'position-changed', () => this._scheduleThrottledSync());
        scope.connect(win, 'size-changed', () => this._scheduleThrottledSync());
        scope.connect(win, 'workspace-changed', () => this._scheduleSync());
        scope.connect(win, 'notify::minimized', () => this._scheduleSync());
        scope.connect(win, 'notify::fullscreen', () => this._scheduleSync());
        scope.connect(win, 'notify::maximized-horizontally', () => this._scheduleSync());
        scope.connect(win, 'notify::maximized-vertically', () => this._scheduleSync());
        scope.connect(win, 'unmanaged', () => {
            const existing = this._windowScopes.get(win);
            if (existing) {
                this._windowScopes.delete(win);
                existing.dispose();
            }
            this._scheduleSync();
        });
    }

    _isShellAlive() {
        return Boolean(
            !this._disposed &&
            !this._tracker?.disposed &&
            this._settings &&
            Main.layoutManager &&
            !isObjectDisposed(Main.layoutManager.uiGroup) &&
            !isObjectDisposed(global.display) &&
            !isObjectDisposed(global.stage)
        );
    }

    _getPrimaryMonitorContext() {
        const primaryIndex = Main.layoutManager.primaryIndex;
        const monitors = Main.layoutManager.monitors;
        const monitorCount = monitors?.length ?? 0;
        if (primaryIndex < 0 || (monitorCount > 0 && primaryIndex >= monitorCount))
            return null;

        const primaryMonitor = monitors?.[primaryIndex] ?? Main.layoutManager.primaryMonitor ?? null;
        return {primaryIndex, primaryMonitor};
    }

    _listActiveWorkspaceWindows() {
        try {
            const activeWs = global.workspace_manager?.get_active_workspace?.();
            if (typeof activeWs?.list_windows === 'function')
                return activeWs.list_windows() ?? [];
            if (typeof global.get_window_actors === 'function') {
                return (global.get_window_actors() ?? [])
                    .map(actor => actor?.meta_window)
                    .filter(Boolean);
            }
        } catch {
            return [];
        }
        return [];
    }

    isPrimaryMonitorFullscreen() {
        if (!this._isShellAlive())
            return false;

        const ctx = this._getPrimaryMonitorContext();
        if (!ctx)
            return false;

        if (typeof global.display.get_monitor_in_fullscreen !== 'function')
            return false;

        try {
            return Boolean(global.display.get_monitor_in_fullscreen(ctx.primaryIndex));
        } catch {
            return false;
        }
    }

    _scanPrimaryMonitorWindows({trackWindows = true} = {}) {
        if (!this._isShellAlive())
            return {hasCoveringWindow: false, hasTopEdgeWindow: false};

        const ctx = this._getPrimaryMonitorContext();
        if (!ctx)
            return {hasCoveringWindow: false, hasTopEdgeWindow: false};

        const {primaryIndex, primaryMonitor} = ctx;
        const windows = this._listActiveWorkspaceWindows();

        let hasCoveringWindow = false;
        let hasTopEdgeWindow = false;

        for (const win of windows) {
            if (!win || isObjectDisposed(win))
                continue;
            if (trackWindows)
                this._trackWindow(win);
            if (hasCoveringWindow && hasTopEdgeWindow)
                continue;

            try {
                if (!isEligibleTopEdgeWindow(this._extractWindowEligibilityInfo(win)))
                    continue;
                if (typeof win.get_monitor === 'function' && win.get_monitor() !== primaryIndex)
                    continue;

                if ((typeof win.is_fullscreen === 'function' && win.is_fullscreen()) ||
                    (typeof win.is_maximized === 'function' && win.is_maximized()) ||
                    (win.maximized_horizontally && win.maximized_vertically)) {
                    hasCoveringWindow = true;
                    hasTopEdgeWindow = true;
                    continue;
                }

                if (primaryMonitor && typeof win.get_frame_rect === 'function') {
                    const rect = win.get_frame_rect();
                    if (rect) {
                        if (!hasCoveringWindow &&
                            rect.x <= primaryMonitor.x &&
                            rect.y <= primaryMonitor.y &&
                            rect.x + rect.width >= primaryMonitor.x + primaryMonitor.width &&
                            rect.y + rect.height >= primaryMonitor.y + primaryMonitor.height) {
                            hasCoveringWindow = true;
                            hasTopEdgeWindow = true;
                            continue;
                        }
                        if (!hasTopEdgeWindow && isWindowTouchingTopEdge(rect, primaryMonitor))
                            hasTopEdgeWindow = true;
                    }
                }
            } catch {
                // Window may have been destroyed during enumeration
            }
        }

        return {hasCoveringWindow, hasTopEdgeWindow};
    }

    hasPrimaryMonitorCoveringWindow() {
        return this._scanPrimaryMonitorWindows({trackWindows: false}).hasCoveringWindow;
    }

    hasPrimaryMonitorTopEdgeWindow() {
        return this._scanPrimaryMonitorWindows({trackWindows: true}).hasTopEdgeWindow;
    }

    getState() {
        if (!this._isShellAlive()) {
            return {
                monitorInFullscreen: false,
                hideInFullscreen: false,
                monitorHasCoveringWindow: false,
                monitorHasTopEdgeWindow: false,
                topPanelHidden: false,
            };
        }

        const monitorInFullscreen = this.isPrimaryMonitorFullscreen();
        const topPanelHidden = Boolean(this._isPanelHidden?.());
        let monitorHasCoveringWindow = monitorInFullscreen;
        let monitorHasTopEdgeWindow = monitorInFullscreen;
        if (!monitorInFullscreen && topPanelHidden) {
            const scan = this._scanPrimaryMonitorWindows({trackWindows: true});
            monitorHasCoveringWindow = scan.hasCoveringWindow;
            monitorHasTopEdgeWindow = scan.hasTopEdgeWindow;
        }

        const hideInFullscreen = this._hasSettingsSignal
            ? this._hideInFullscreen
            : Boolean(this._settings.get_boolean('hide-in-fullscreen'));

        return {
            monitorInFullscreen,
            hideInFullscreen,
            monitorHasCoveringWindow,
            monitorHasTopEdgeWindow,
            topPanelHidden,
        };
    }

    isHiddenForFullscreen() {
        const {monitorInFullscreen, hideInFullscreen} = this.getState();
        return Boolean(monitorInFullscreen && hideInFullscreen);
    }

    sync() {
        if (!this._isShellAlive())
            return;

        this._cancelPendingTimers();
        const next = this.getState();
        if (this._lastState &&
            this._lastState.monitorInFullscreen === next.monitorInFullscreen &&
            this._lastState.hideInFullscreen === next.hideInFullscreen &&
            this._lastState.monitorHasCoveringWindow === next.monitorHasCoveringWindow &&
            this._lastState.monitorHasTopEdgeWindow === next.monitorHasTopEdgeWindow &&
            this._lastState.topPanelHidden === next.topPanelHidden)
            return;

        this._lastState = next;
        this._onChange?.(next);
    }
}
