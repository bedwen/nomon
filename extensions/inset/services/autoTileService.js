/**
 * services/autoTileService.js
 *
 * Single responsibility: manage per-(workspace, monitor) BSP
 * auto-tiling trees inside the padded Nomon Inset work area (respecting
 * Nomon Island and floating Ubuntu Dock without reserving struts).
 *
 * Strictly event-driven via ResourceTracker with coalesced GLib.idle_add
 * relayouts, Wayland unmaximize confirmation, and re-entrancy protection.
 */

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    SWAP_DIRECTIONS,
    computeBspRects,
    containsLeaf,
    findNeighborLeaf,
    reconcileTree,
    rotateSplitForLeaf,
    shouldScheduleAutoTileRelayout,
    swapLeaves,
} from '../logic/bspLayout.js';
import {
    DEFAULT_RECT_TOLERANCE_PX,
    computePaddedRect,
    dispatchOsdFeedback,
    hasAnyMaximizeFlag,
    isEligibleWindow,
    isTrackableWindow,
    rectsMatch,
    sanitizeScaleFactor,
    shouldApplyDockClearance,
} from '../logic/insetGeometry.js';

const UNMAXIMIZE_CONFIRM_DELAY_MS = 80;
const RELAYOUT_DEBOUNCE_MS = 50;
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
        metaWindow.unmaximize();
    } catch {
        const bothFlags = Meta.MaximizeFlags?.BOTH ??
            ((Meta.MaximizeFlags?.HORIZONTAL ?? 1) | (Meta.MaximizeFlags?.VERTICAL ?? 2));
        metaWindow.unmaximize(bothFlags);
    }
}

function getWindowId(metaWindow) {
    try {
        if (typeof metaWindow.get_id === 'function')
            return metaWindow.get_id();
    } catch {
        // Fallback below
    }
    return null;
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

export class AutoTileService {
    constructor(tracker, settings, {
        display = global.display,
        workspaceManager = global.workspace_manager,
        layoutManager = Main.layoutManager,
        getEnvironmentClearances = null,
        animateWindow = null,
        onUnfloatWindow = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._display = display;
        this._workspaceManager = workspaceManager;
        this._layoutManager = layoutManager;
        this._getEnvironmentClearances = getEnvironmentClearances;
        this._animateWindow = animateWindow;
        this._onUnfloatWindow = onUnfloatWindow;

        this._trees = new Map(); // key: `${wsIndex}:${monitorIndex}` -> BSP tree
        this._floatingWindowIds = new Set();
        this._windowScopes = new Map();
        this._enabledScope = null;
        this._layoutTimerId = 0;
        this._applyingLayout = false;
        this._relayoutPendingWhileApplying = false;

        this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        this._cachedGaps = null;

        this._tracker.connect(this._settings, 'changed::auto-tile', () => {
            this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        });

        for (const key of GAP_SETTING_KEYS) {
            this._tracker.connect(this._settings, `changed::${key}`, () => {
                this._cachedGaps = null;
            });
        }

        this._tracker.addCleanup(() => {
            this._cancelScheduledRelayout();
            this._applyingLayout = false;
            this._relayoutPendingWhileApplying = false;
            this._cachedGaps = null;
            this._trees.clear();
            this._floatingWindowIds.clear();
            this._detachEnabledListeners();
        });

        if (this.isEnabled()) {
            this._attachEnabledListeners();
            this._trackExistingWindows();
            this.scheduleRelayout();
        }
    }

    isEnabled() {
        return this._autoTileEnabled;
    }

    _attachEnabledListeners() {
        if (this._tracker.disposed || this._enabledScope)
            return;

        const scope = this._tracker.createScope();
        this._enabledScope = scope;

        scope.connect(this._display, 'window-created', (_display, metaWindow) => {
            if (!this.isEnabled() || !this._isWindowTrackable(metaWindow))
                return;
            this._trackWindow(metaWindow);
            if (this._shouldScheduleForWindow(metaWindow))
                this.scheduleRelayout();
        });

        scope.connect(this._display, 'grab-op-begin', (_display, metaWindow, grabOp) => {
            if (!this.isEnabled() || this._applyingLayout)
                return;
            if (!metaWindow || isObjectDisposed(metaWindow))
                return;
            if (!isWindowMoveOrResizeGrab(grabOp))
                return;

            const id = getWindowId(metaWindow);
            if (id === null || this._floatingWindowIds.has(id))
                return;

            if (this._isWindowInAnyTree(id)) {
                this._floatingWindowIds.add(id);
                this._showOsdFeedback('window-restore-symbolic', 'Window: Floating', metaWindow);
                if (this._isWindowInActiveWorkspaceTree(id))
                    this.scheduleRelayout();
            }
        });

        scope.connect(this._display, 'window-entered-monitor', (_display, _monitor, metaWindow) => {
            if (!this.isEnabled())
                return;
            if (metaWindow && !this._shouldScheduleForWindow(metaWindow))
                return;
            this.scheduleRelayout();
        });

        scope.connect(this._display, 'window-left-monitor', (_display, _monitor, metaWindow) => {
            if (!this.isEnabled())
                return;
            if (metaWindow && !this._shouldScheduleForWindow(metaWindow))
                return;
            this.scheduleRelayout();
        });

        scope.connect(this._display, 'workareas-changed', () => {
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        scope.connect(this._layoutManager, 'monitors-changed', () => {
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        if (this._workspaceManager) {
            scope.connect(this._workspaceManager, 'active-workspace-changed', () => {
                if (this.isEnabled())
                    this.scheduleRelayout();
            });
            scope.connect(this._workspaceManager, 'workspace-removed', () => {
                this._trees.clear();
                if (this.isEnabled())
                    this.scheduleRelayout();
            });
        }
    }

    _detachEnabledListeners() {
        this._clearWindowScopes();
        if (this._enabledScope) {
            const scope = this._enabledScope;
            this._enabledScope = null;
            scope.dispose();
        }
    }

    /**
     * Synchronizes internal per-window tracking and layout state when the
     * `auto-tile` setting is toggled on or off.
     */
    syncEnabledState() {
        if (this._tracker.disposed)
            return;

        this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        this._floatingWindowIds.clear();

        if (this.isEnabled()) {
            this._attachEnabledListeners();
            this._trackExistingWindows();
            this.scheduleRelayout({immediate: true});
        } else {
            this._cancelScheduledRelayout();
            this._trees.clear();
            this._detachEnabledListeners();
        }
    }

    /**
     * Marks a window as floating so Auto-Tile does not snap it back into the
     * BSP tree (e.g. after the user invokes a manual tiling shortcut).
     */
    markWindowFloating(metaWindow) {
        if (this._tracker.disposed || !this.isEnabled() || !metaWindow || isObjectDisposed(metaWindow))
            return false;

        const id = getWindowId(metaWindow);
        if (id === null)
            return false;

        const wasFloating = this._floatingWindowIds.has(id);
        this._floatingWindowIds.add(id);

        if (!wasFloating && this._isWindowInAnyTree(id))
            this.scheduleRelayout();

        return true;
    }

    _isWindowInAnyTree(id) {
        for (const tree of this._trees.values()) {
            if (containsLeaf(tree, id))
                return true;
        }
        return false;
    }

    _isWindowInActiveWorkspaceTree(id) {
        if (id === null || id === undefined)
            return false;

        const activeWs = this._getActiveWorkspace();
        if (!activeWs)
            return this._isWindowInAnyTree(id);

        const wsPrefix = `${activeWs.index?.() ?? 0}:`;
        for (const [key, tree] of this._trees.entries()) {
            if (key.startsWith(wsPrefix) && containsLeaf(tree, id))
                return true;
        }
        return false;
    }

    _isWindowOnActiveWorkspace(metaWindow) {
        const activeWs = this._getActiveWorkspace();
        if (!activeWs)
            return true;

        try {
            const winWs = metaWindow.get_workspace?.();
            if (winWs && winWs !== activeWs)
                return false;
        } catch {
            // Fall through
        }

        return true;
    }

    _shouldScheduleForWindow(metaWindow) {
        if (isObjectDisposed(metaWindow))
            return false;

        const id = getWindowId(metaWindow);
        return shouldScheduleAutoTileRelayout({
            autoTileEnabled: this.isEnabled(),
            isInActiveTree: this._isWindowInActiveWorkspaceTree(id),
            isTileable: this._isWindowTileable(metaWindow),
            isOnActiveWorkspace: this._isWindowOnActiveWorkspace(metaWindow),
        });
    }

    _cancelScheduledRelayout() {
        if (this._layoutTimerId) {
            this._tracker.removeSource(this._layoutTimerId);
            this._layoutTimerId = 0;
        }
    }

    _clearWindowScopes() {
        for (const scope of this._windowScopes.values())
            scope.dispose();
        this._windowScopes.clear();
    }

    _showOsdFeedback(iconName, label, metaWindow = null) {
        try {
            const osdManager = Main.osdWindowManager;
            if (!osdManager)
                return;

            let monitorIndex = this._layoutManager?.primaryIndex ?? -1;
            if (metaWindow && !isObjectDisposed(metaWindow)) {
                try {
                    const winMonitor = metaWindow.get_monitor?.();
                    if (Number.isInteger(winMonitor) && winMonitor >= 0)
                        monitorIndex = winMonitor;
                } catch {
                    // Use primary monitor fallback
                }
            }

            const icon = new Gio.ThemedIcon({name: iconName});
            dispatchOsdFeedback(osdManager, {monitorIndex, icon, label});
        } catch {
            // OSD unavailable in headless or mocked environments
        }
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
                insetEnabled: this._readInsetEnabled(),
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

    _isWindowTrackable(metaWindow) {
        if (isObjectDisposed(metaWindow))
            return false;

        return isTrackableWindow(extractEligibilityInfo(metaWindow), {
            normalWindowType: Meta.WindowType.NORMAL,
        });
    }

    _isWindowTileable(metaWindow) {
        if (isObjectDisposed(metaWindow))
            return false;

        const id = getWindowId(metaWindow);
        if (id === null || this._floatingWindowIds.has(id))
            return false;

        if (typeof metaWindow.is_on_all_workspaces === 'function' && metaWindow.is_on_all_workspaces())
            return false;

        return isEligibleWindow(extractEligibilityInfo(metaWindow), {
            normalWindowType: Meta.WindowType.NORMAL,
        });
    }

    _trackExistingWindows() {
        if (!this.isEnabled() || !this._enabledScope)
            return;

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
            if (metaWindow)
                this._trackWindow(metaWindow);
        }
    }

    _trackWindow(metaWindow) {
        if (this._tracker.disposed || !this.isEnabled() || !this._enabledScope || isObjectDisposed(metaWindow))
            return;

        if (this._windowScopes.has(metaWindow))
            return;

        if (!this._isWindowTrackable(metaWindow))
            return;

        const scope = this._enabledScope.createScope();
        this._windowScopes.set(metaWindow, scope);

        const triggerRelayout = () => {
            if (!this._shouldScheduleForWindow(metaWindow))
                return;
            if (this._applyingLayout) {
                this._relayoutPendingWhileApplying = true;
                return;
            }
            this.scheduleRelayout();
        };

        scope.connect(metaWindow, 'notify::minimized', triggerRelayout);
        scope.connect(metaWindow, 'notify::fullscreen', triggerRelayout);
        scope.connect(metaWindow, 'workspace-changed', triggerRelayout);
        scope.connect(metaWindow, 'shown', triggerRelayout);
        scope.connect(metaWindow, 'unmanaged', () => {
            const id = getWindowId(metaWindow);
            const wasInActiveTree = this._isWindowInActiveWorkspaceTree(id);
            this._untrackWindow(metaWindow);
            if (this.isEnabled() && wasInActiveTree)
                this.scheduleRelayout();
        });
    }

    _untrackWindow(metaWindow) {
        const id = getWindowId(metaWindow);
        if (id !== null)
            this._floatingWindowIds.delete(id);

        const scope = this._windowScopes.get(metaWindow);
        if (scope) {
            this._windowScopes.delete(metaWindow);
            scope.dispose();
        }
    }

    _getMonitorLayoutInfo(monitorIndex, gaps, envClearances = null) {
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
        const resolvedClearances = envClearances ?? this._getEnvironmentClearances?.() ?? {};
        const dockApplies = shouldApplyDockClearance({
            isPrimaryMonitor,
            monitorIndex,
            primaryIndex,
            dockMultiMonitor: resolvedClearances.dockMultiMonitor,
            dockPreferredMonitor: resolvedClearances.dockPreferredMonitor,
        });

        const innerRect = computePaddedRect(
            {
                x: workArea.x,
                y: workArea.y,
                width: workArea.width,
                height: workArea.height,
            },
            gaps,
            {
                isPrimaryMonitor,
                detectedIslandClearance: resolvedClearances.detectedIslandClearance,
                dockEdge: dockApplies ? resolvedClearances.dockEdge : undefined,
                detectedDockClearance: dockApplies ? resolvedClearances.detectedDockClearance : 0,
                scaleFactor,
            }
        );

        if (!innerRect)
            return null;

        return {
            innerRect,
            innerGap: Math.round(gaps.innerGap * scaleFactor),
            scaleFactor,
        };
    }

    _getActiveWorkspace() {
        try {
            return this._workspaceManager?.get_active_workspace?.() ?? null;
        } catch {
            return null;
        }
    }

    _getFocusedWindow() {
        try {
            return this._display.get_focus_window?.() ?? this._display.focus_window ?? null;
        } catch {
            return null;
        }
    }

    _collectWindowsByMonitor(workspace) {
        const byMonitor = new Map();
        if (!workspace || isObjectDisposed(workspace))
            return byMonitor;

        let windows = [];
        try {
            windows = workspace.list_windows?.() ?? [];
        } catch {
            windows = [];
        }

        for (const metaWindow of windows) {
            if (!this._isWindowTileable(metaWindow))
                continue;

            let monitorIndex = -1;
            try {
                monitorIndex = metaWindow.get_monitor();
            } catch {
                continue;
            }
            if (!Number.isInteger(monitorIndex) || monitorIndex < 0)
                continue;

            this._trackWindow(metaWindow);
            if (!byMonitor.has(monitorIndex))
                byMonitor.set(monitorIndex, []);
            byMonitor.get(monitorIndex).push(metaWindow);
        }

        return byMonitor;
    }

    scheduleRelayout({immediate = false} = {}) {
        if (this._tracker.disposed)
            return;

        this._cancelScheduledRelayout();

        const run = () => {
            this._layoutTimerId = 0;
            this.relayoutActiveWorkspace();
            return false;
        };

        this._layoutTimerId = immediate
            ? this._tracker.idle(run)
            : this._tracker.timeout(RELAYOUT_DEBOUNCE_MS, run);
    }

    relayoutActiveWorkspace() {
        if (this._tracker.disposed || !this.isEnabled() || this._applyingLayout)
            return;

        const workspace = this._getActiveWorkspace();
        if (!workspace)
            return;

        const wsIndex = workspace.index?.() ?? 0;
        const gaps = this._readGapSettings();
        const envClearances = this._getEnvironmentClearances?.() ?? {};
        const focusedWindow = this._getFocusedWindow();
        const focusedId = focusedWindow && !isObjectDisposed(focusedWindow)
            ? getWindowId(focusedWindow)
            : null;

        const byMonitor = this._collectWindowsByMonitor(workspace);
        const monitorCount = Math.max(
            this._layoutManager.monitors?.length ?? 0,
            ...Array.from(byMonitor.keys(), idx => idx + 1)
        );

        const pendingConfirm = [];

        this._applyingLayout = true;
        try {
            for (let monitorIndex = 0; monitorIndex < monitorCount; monitorIndex++) {
                const key = `${wsIndex}:${monitorIndex}`;
                const windows = byMonitor.get(monitorIndex) ?? [];

                if (windows.length === 0) {
                    this._trees.delete(key);
                    continue;
                }

                const layoutInfo = this._getMonitorLayoutInfo(monitorIndex, gaps, envClearances);
                if (!layoutInfo)
                    continue;

                const {innerRect, innerGap} = layoutInfo;

                const windowById = new Map();
                const activeIds = [];
                for (const metaWindow of windows) {
                    const id = getWindowId(metaWindow);
                    if (id !== null) {
                        windowById.set(id, metaWindow);
                        activeIds.push(id);
                    }
                }

                const prevTree = this._trees.get(key) ?? null;
                const nextTree = reconcileTree(prevTree, activeIds, {
                    focusedId,
                    innerRect,
                    innerGap,
                });

                if (!nextTree) {
                    this._trees.delete(key);
                    continue;
                }

                this._trees.set(key, nextTree);
                const rects = computeBspRects(nextTree, innerRect, innerGap);

                for (const [id, targetRect] of rects.entries()) {
                    const metaWindow = windowById.get(id);
                    if (!metaWindow || isObjectDisposed(metaWindow))
                        continue;

                    const wasMaximized = isWindowAnyMaximized(metaWindow);
                    this._applyFrameRect(metaWindow, targetRect, {animate: true});
                    if (wasMaximized)
                        pendingConfirm.push({metaWindow, targetRect});
                }
            }
        } finally {
            const finishApply = () => {
                this._applyingLayout = false;
                if (this._relayoutPendingWhileApplying) {
                    this._relayoutPendingWhileApplying = false;
                    if (this.isEnabled())
                        this.scheduleRelayout();
                }
            };

            if (pendingConfirm.length > 0) {
                this._tracker.timeout(UNMAXIMIZE_CONFIRM_DELAY_MS, () => {
                    try {
                        for (const {metaWindow, targetRect} of pendingConfirm)
                            this._applyFrameRect(metaWindow, targetRect, {animate: false});
                    } finally {
                        finishApply();
                    }
                    return false;
                });
            } else {
                this._tracker.idle(() => {
                    finishApply();
                    return false;
                });
            }
        }
    }

    _applyFrameRect(metaWindow, targetRect, {animate = false} = {}) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return;

        try {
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
        } catch (err) {
            console.error('[Nomon Inset] Failed to auto-tile window:', err);
        }
    }

    handleAction(action) {
        switch (action) {
        case 'toggle-auto-tile':
            return this.toggleAutoTile();
        case 'toggle-floating':
            return this.toggleFloatingFocused();
        case 'rotate-split':
            return this.rotateSplitFocused();
        case 'swap-left':
            return this.swapFocused(SWAP_DIRECTIONS.LEFT);
        case 'swap-right':
            return this.swapFocused(SWAP_DIRECTIONS.RIGHT);
        case 'swap-up':
            return this.swapFocused(SWAP_DIRECTIONS.UP);
        case 'swap-down':
            return this.swapFocused(SWAP_DIRECTIONS.DOWN);
        default:
            return false;
        }
    }

    toggleAutoTile() {
        if (this._tracker.disposed)
            return false;

        const next = !this.isEnabled();
        this._settings.set_boolean('auto-tile', next);
        this._showOsdFeedback(
            next ? 'view-grid-symbolic' : 'window-restore-symbolic',
            next ? 'Auto-Tile: On' : 'Auto-Tile: Off',
            this._getFocusedWindow()
        );
        return true;
    }

    toggleFloatingFocused() {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const focused = this._getFocusedWindow();
        if (!focused || isObjectDisposed(focused))
            return false;

        const id = getWindowId(focused);
        if (id === null)
            return false;

        let nowFloating = false;
        if (this._floatingWindowIds.has(id)) {
            this._floatingWindowIds.delete(id);
            this._onUnfloatWindow?.(focused);
            nowFloating = false;
        } else {
            this._floatingWindowIds.add(id);
            nowFloating = true;
        }

        this._showOsdFeedback(
            nowFloating ? 'window-restore-symbolic' : 'view-grid-symbolic',
            nowFloating ? 'Window: Floating' : 'Window: Tiled',
            focused
        );

        this.scheduleRelayout({immediate: true});
        return true;
    }

    rotateSplitFocused() {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const context = this._getFocusedTreeContext();
        if (!context)
            return false;

        const rotated = rotateSplitForLeaf(context.tree, context.focusedId);
        if (rotated === context.tree)
            return false;

        this._trees.set(context.key, rotated);
        this.scheduleRelayout({immediate: true});
        return true;
    }

    swapFocused(direction) {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const context = this._getFocusedTreeContext();
        if (!context)
            return false;

        const gaps = this._readGapSettings();
        const layoutInfo = this._getMonitorLayoutInfo(context.monitorIndex, gaps);
        if (!layoutInfo)
            return false;

        const rects = computeBspRects(context.tree, layoutInfo.innerRect, layoutInfo.innerGap);
        const neighborId = findNeighborLeaf(rects, context.focusedId, direction);
        if (neighborId === null)
            return false;

        const swapped = swapLeaves(context.tree, context.focusedId, neighborId);
        if (swapped === context.tree)
            return false;

        this._trees.set(context.key, swapped);
        this.scheduleRelayout({immediate: true});
        return true;
    }

    _getFocusedTreeContext() {
        const focused = this._getFocusedWindow();
        if (!focused || isObjectDisposed(focused))
            return null;

        const focusedId = getWindowId(focused);
        if (focusedId === null || this._floatingWindowIds.has(focusedId))
            return null;

        const workspace = this._getActiveWorkspace();
        if (!workspace)
            return null;

        let monitorIndex = -1;
        try {
            monitorIndex = focused.get_monitor();
        } catch {
            return null;
        }
        if (!Number.isInteger(monitorIndex) || monitorIndex < 0)
            return null;

        const wsIndex = workspace.index?.() ?? 0;
        const key = `${wsIndex}:${monitorIndex}`;
        const tree = this._trees.get(key) ?? null;
        if (!tree)
            return null;

        return {key, tree, focusedId, monitorIndex};
    }
}
