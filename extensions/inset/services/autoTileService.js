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

import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    SWAP_DIRECTIONS,
    computeBspRects,
    findNeighborLeaf,
    reconcileTree,
    rotateSplitForLeaf,
    swapLeaves,
} from '../logic/bspLayout.js';
import {
    DEFAULT_RECT_TOLERANCE_PX,
    computePaddedRect,
    isEligibleWindow,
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
        metaWindow.unmaximize();
    } catch {
        if (Meta.MaximizeFlags?.BOTH !== undefined)
            metaWindow.unmaximize(Meta.MaximizeFlags.BOTH);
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

export class AutoTileService {
    constructor(tracker, settings, {
        display = global.display,
        workspaceManager = global.workspace_manager,
        layoutManager = Main.layoutManager,
        getEnvironmentClearances = null,
        animateWindow = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._display = display;
        this._workspaceManager = workspaceManager;
        this._layoutManager = layoutManager;
        this._getEnvironmentClearances = getEnvironmentClearances;
        this._animateWindow = animateWindow;

        this._trees = new Map(); // key: `${wsIndex}:${monitorIndex}` -> BSP tree
        this._floatingWindowIds = new Set();
        this._windowScopes = new Map();
        this._layoutIdleId = 0;
        this._applyingLayout = false;

        this._tracker.connect(this._display, 'window-created', (_display, metaWindow) => {
            this._trackWindow(metaWindow);
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        this._tracker.connect(this._display, 'window-entered-monitor', () => {
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        this._tracker.connect(this._display, 'window-left-monitor', () => {
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        this._tracker.connect(this._display, 'workareas-changed', () => {
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        this._tracker.connect(this._layoutManager, 'monitors-changed', () => {
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        if (this._workspaceManager) {
            this._tracker.connect(this._workspaceManager, 'active-workspace-changed', () => {
                if (this.isEnabled())
                    this.scheduleRelayout();
            });
            this._tracker.connect(this._workspaceManager, 'workspace-removed', () => {
                this._trees.clear();
                if (this.isEnabled())
                    this.scheduleRelayout();
            });
        }

        this._tracker.addCleanup(() => {
            this._layoutIdleId = 0;
            this._applyingLayout = false;
            this._trees.clear();
            this._floatingWindowIds.clear();
            this._windowScopes.clear();
        });

        this._trackExistingWindows();
        if (this.isEnabled())
            this.scheduleRelayout();
    }

    isEnabled() {
        return Boolean(this._settings.get_boolean('auto-tile'));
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
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return;

        if (this._windowScopes.has(metaWindow))
            return;

        const scope = this._tracker.createScope();
        this._windowScopes.set(metaWindow, scope);

        const triggerRelayout = () => {
            if (!this.isEnabled())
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
            this._untrackWindow(metaWindow);
            if (this.isEnabled())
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

    _getInnerRectForMonitor(monitorIndex, gaps) {
        let workArea = null;
        try {
            workArea = this._layoutManager.getWorkAreaForMonitor(monitorIndex);
        } catch {
            return null;
        }
        if (!workArea)
            return null;

        const isPrimaryMonitor = monitorIndex === this._layoutManager.primaryIndex;
        const envClearances = this._getEnvironmentClearances?.() ?? {};

        return computePaddedRect(
            {
                x: workArea.x,
                y: workArea.y,
                width: workArea.width,
                height: workArea.height,
            },
            gaps,
            {
                isPrimaryMonitor,
                detectedIslandClearance: envClearances.detectedIslandClearance,
                dockEdge: isPrimaryMonitor ? envClearances.dockEdge : undefined,
                detectedDockClearance: isPrimaryMonitor ? envClearances.detectedDockClearance : 0,
            }
        );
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

    scheduleRelayout() {
        if (this._tracker.disposed || this._layoutIdleId)
            return;

        this._layoutIdleId = this._tracker.idle(() => {
            this._layoutIdleId = 0;
            this.relayoutActiveWorkspace();
            return false;
        });
    }

    relayoutActiveWorkspace() {
        if (this._tracker.disposed || !this.isEnabled() || this._applyingLayout)
            return;

        const workspace = this._getActiveWorkspace();
        if (!workspace)
            return;

        const wsIndex = workspace.index?.() ?? 0;
        const gaps = this._readGapSettings();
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

                const innerRect = this._getInnerRectForMonitor(monitorIndex, gaps);
                if (!innerRect)
                    continue;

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
                    innerGap: gaps.innerGap,
                });

                if (!nextTree) {
                    this._trees.delete(key);
                    continue;
                }

                this._trees.set(key, nextTree);
                const rects = computeBspRects(nextTree, innerRect, gaps.innerGap);

                for (const [id, targetRect] of rects.entries()) {
                    const metaWindow = windowById.get(id);
                    if (!metaWindow || isObjectDisposed(metaWindow))
                        continue;

                    const wasMaximized = isWindowMaximized(metaWindow);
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

        if (this._floatingWindowIds.has(id))
            this._floatingWindowIds.delete(id);
        else
            this._floatingWindowIds.add(id);

        this.scheduleRelayout();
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
        this.scheduleRelayout();
        return true;
    }

    swapFocused(direction) {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const context = this._getFocusedTreeContext();
        if (!context)
            return false;

        const gaps = this._readGapSettings();
        const innerRect = this._getInnerRectForMonitor(context.monitorIndex, gaps);
        if (!innerRect)
            return false;

        const rects = computeBspRects(context.tree, innerRect, gaps.innerGap);
        const neighborId = findNeighborLeaf(rects, context.focusedId, direction);
        if (neighborId === null)
            return false;

        const swapped = swapLeaves(context.tree, context.focusedId, neighborId);
        if (swapped === context.tree)
            return false;

        this._trees.set(context.key, swapped);
        this.scheduleRelayout();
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
