/**
 * services/fullscreenService.js
 *
 * Single responsibility: track whether the primary monitor currently hosts
 * a fullscreen window, respecting the user's hide-in-fullscreen preference.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {isWindowTouchingTopEdge} from '../logic/topEdgeGeometry.js';

export class FullscreenService {
    constructor(tracker, settings, onChange, {isPanelHidden = null} = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onChange = onChange;
        this._isPanelHidden = isPanelHidden;
        this._lastState = null;
        this._disposed = false;
        this._windowScopes = new Map();
        this._syncIdleId = 0;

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
        if (global.workspace_manager)
            tracker.connect(global.workspace_manager, 'active-workspace-changed', () => this.sync());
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
            this._windowScopes.clear();
            this._lastState = null;
            this._onChange = null;
            this._isPanelHidden = null;
            this._settings = null;
            this._tracker = null;
        });
    }

    _scheduleSync() {
        if (!this._isShellAlive() || this._syncIdleId)
            return;

        this._syncIdleId = this._tracker.idle(() => {
            this._syncIdleId = 0;
            this.sync();
            return false;
        });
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
        } catch {
            return;
        }

        const scope = this._tracker.createScope();
        this._windowScopes.set(win, scope);
        scope.connect(win, 'position-changed', () => this._scheduleSync());
        scope.connect(win, 'size-changed', () => this._scheduleSync());
        scope.connect(win, 'workspace-changed', () => this._scheduleSync());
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

    isPrimaryMonitorFullscreen() {
        if (!this._isShellAlive())
            return false;

        const primaryIndex = Main.layoutManager.primaryIndex;
        const monitorCount = Main.layoutManager.monitors?.length ?? 0;
        if (primaryIndex < 0 || (monitorCount > 0 && primaryIndex >= monitorCount))
            return false;

        if (typeof global.display.get_monitor_in_fullscreen !== 'function')
            return false;

        try {
            return Boolean(global.display.get_monitor_in_fullscreen(primaryIndex));
        } catch {
            return false;
        }
    }

    hasPrimaryMonitorCoveringWindow() {
        if (!this._isShellAlive())
            return false;

        const primaryIndex = Main.layoutManager.primaryIndex;
        const monitors = Main.layoutManager.monitors;
        const monitorCount = monitors?.length ?? 0;
        if (primaryIndex < 0 || (monitorCount > 0 && primaryIndex >= monitorCount))
            return false;

        const primaryMonitor = monitors?.[primaryIndex] ?? Main.layoutManager.primaryMonitor ?? null;
        let windows = [];
        try {
            const activeWs = global.workspace_manager?.get_active_workspace?.();
            if (typeof activeWs?.list_windows === 'function') {
                windows = activeWs.list_windows() ?? [];
            } else if (typeof global.get_window_actors === 'function') {
                windows = (global.get_window_actors() ?? [])
                    .map(actor => actor?.meta_window)
                    .filter(Boolean);
            }
        } catch {
            return false;
        }

        for (const win of windows) {
            if (!win || isObjectDisposed(win))
                continue;
            try {
                if (win.minimized)
                    continue;
                if (typeof win.showing_on_its_workspace === 'function' && !win.showing_on_its_workspace())
                    continue;
                if (typeof win.is_skip_taskbar === 'function' && win.is_skip_taskbar())
                    continue;
                if (typeof win.get_monitor === 'function' && win.get_monitor() !== primaryIndex)
                    continue;

                if (typeof win.is_fullscreen === 'function' && win.is_fullscreen())
                    return true;
                if (typeof win.is_maximized === 'function' && win.is_maximized())
                    return true;
                if (win.maximized_horizontally && win.maximized_vertically)
                    return true;

                if (primaryMonitor && typeof win.get_frame_rect === 'function') {
                    const rect = win.get_frame_rect();
                    if (rect &&
                        rect.x <= primaryMonitor.x &&
                        rect.y <= primaryMonitor.y &&
                        rect.x + rect.width >= primaryMonitor.x + primaryMonitor.width &&
                        rect.y + rect.height >= primaryMonitor.y + primaryMonitor.height)
                        return true;
                }
            } catch {
                // Window may have been destroyed during enumeration
            }
        }

        return false;
    }

    hasPrimaryMonitorTopEdgeWindow() {
        if (!this._isShellAlive())
            return false;

        const primaryIndex = Main.layoutManager.primaryIndex;
        const monitors = Main.layoutManager.monitors;
        const monitorCount = monitors?.length ?? 0;
        if (primaryIndex < 0 || (monitorCount > 0 && primaryIndex >= monitorCount))
            return false;

        const primaryMonitor = monitors?.[primaryIndex] ?? Main.layoutManager.primaryMonitor ?? null;
        if (!primaryMonitor)
            return false;

        let windows = [];
        try {
            const activeWs = global.workspace_manager?.get_active_workspace?.();
            if (typeof activeWs?.list_windows === 'function') {
                windows = activeWs.list_windows() ?? [];
            } else if (typeof global.get_window_actors === 'function') {
                windows = (global.get_window_actors() ?? [])
                    .map(actor => actor?.meta_window)
                    .filter(Boolean);
            }
        } catch {
            return false;
        }

        let found = false;
        for (const win of windows) {
            if (!win || isObjectDisposed(win))
                continue;
            this._trackWindow(win);
            if (found)
                continue;
            try {
                if (win.minimized)
                    continue;
                if (typeof win.showing_on_its_workspace === 'function' && !win.showing_on_its_workspace())
                    continue;
                if (typeof win.is_skip_taskbar === 'function' && win.is_skip_taskbar())
                    continue;
                if (typeof win.get_window_type === 'function' && win.get_window_type() !== 0)
                    continue;
                if (typeof win.get_monitor === 'function' && win.get_monitor() !== primaryIndex)
                    continue;

                if (typeof win.is_fullscreen === 'function' && win.is_fullscreen()) {
                    found = true;
                    continue;
                }
                if (typeof win.is_maximized === 'function' && win.is_maximized()) {
                    found = true;
                    continue;
                }
                if (win.maximized_horizontally && win.maximized_vertically) {
                    found = true;
                    continue;
                }

                if (typeof win.get_frame_rect === 'function') {
                    const rect = win.get_frame_rect();
                    if (isWindowTouchingTopEdge(rect, primaryMonitor))
                        found = true;
                }
            } catch {
                // Window may have been destroyed during enumeration
            }
        }

        return found;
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
        const monitorHasCoveringWindow = monitorInFullscreen ||
            (topPanelHidden ? this.hasPrimaryMonitorCoveringWindow() : false);
        const monitorHasTopEdgeWindow = monitorInFullscreen ||
            (topPanelHidden ? this.hasPrimaryMonitorTopEdgeWindow() : false);

        return {
            monitorInFullscreen,
            hideInFullscreen: Boolean(this._settings.get_boolean('hide-in-fullscreen')),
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
