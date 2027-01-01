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

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {watchSettings} from '../lib/shared/settings.js';
import {
    BSP_DROP_ACTIONS,
    DEFAULT_SPLIT_RATIO_STEP,
    MAX_SPLIT_RATIO,
    MIN_SPLIT_RATIO,
    SPLIT_ORIENTATIONS,
    SWAP_DIRECTIONS,
    adjustSplitRatio,
    applyBspDrop,
    computeBspRects,
    containsLeaf,
    createLeaf,
    equalizeSplitRatios,
    findNeighborLeaf,
    listLeafIds,
    promoteLeafToPrimary,
    reconcileTree,
    remapWorkspaceTreesOnRemoval,
    removeLeaf,
    resizeLeafByEdges,
    resolveBspDropTarget,
    resolveNextZoomedLeafId,
    rotateSplitForLeaf,
    shouldScheduleAutoTileRelayout,
    swapLeaves,
} from '../logic/bspLayout.js';
import {
    BspDragSessionCache,
    findMonitorIndexAtPoint,
} from '../logic/dragSnapLogic.js';
import {
    DEFAULT_RECT_TOLERANCE_PX,
    computeNextWindowFloatState,
    computePaddedRect,
    dispatchOsdFeedback,
    isEligibleWindow,
    isTrackableWindow,
    isWindowExcludedByClass,
    isWindowFloating,
    normalizeFloatingAppClasses,
    rectsMatch,
    resolveEffectiveGaps,
    shouldApplyDockClearance,
    toggleFloatingAppClass,
} from '../logic/insetGeometry.js';
import {applyProfileGaps} from '../logic/workspaceProfileLogic.js';
import {DEFAULT_MODIFIER_MASKS} from '../logic/snapLayoutPresets.js';
import {
    InsetGapSettingsReader,
    extractEligibilityInfo,
    extractWindowClassInfo,
    getMonitorScale,
    getWindowResizeEdges,
    isWindowAnyMaximized,
    isWindowMoveGrab,
    isWindowMoveOrResizeGrab,
    isWindowResizeGrab,
    scheduleUnmaximizeConfirm,
    unmaximizeWindow,
} from './insetWindowUtils.js';

const RELAYOUT_DEBOUNCE_MS = 50;
const BSP_DRAG_POLL_INTERVAL_MS = 33;

function getWindowId(metaWindow) {
    try {
        if (typeof metaWindow.get_id === 'function')
            return metaWindow.get_id();
    } catch {
        // Fallback below
    }
    return null;
}

export class AutoTileService {
    constructor(tracker, settings, {
        display = global.display,
        windowManager = global.window_manager,
        workspaceManager = global.workspace_manager,
        layoutManager = Main.layoutManager,
        getEnvironmentClearances = null,
        getStageScaleFactor = null,
        animateWindow = null,
        onUnfloatWindow = null,
        onBspDropPreviewChange = null,
        getPointer = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._display = display;
        this._windowManager = windowManager;
        this._workspaceManager = workspaceManager;
        this._layoutManager = layoutManager;
        this._getEnvironmentClearances = getEnvironmentClearances;
        this._getStageScaleFactor = getStageScaleFactor;
        this._animateWindow = animateWindow;
        this._onUnfloatWindow = onUnfloatWindow;
        this._onBspDropPreviewChange = onBspDropPreviewChange;
        this._getPointerOverride = typeof getPointer === 'function' ? getPointer : null;

        this._trees = new Map(); // key: `${wsIndex}:${monitorIndex}` -> BSP tree
        this._zoomedWindowIds = new Map(); // key: `${wsIndex}:${monitorIndex}` -> windowId
        this._floatingWindowIds = new Set();
        this._forcedTiledWindowIds = new Set();
        this._windowScopes = new Map();
        this._enabledScope = null;
        this._dragScope = null;
        this._dragSession = null;
        this._draggedWindow = null;
        this._draggedWindowId = null;
        this._activeBspDrop = null;
        this._resizeScope = null;
        this._resizedWindow = null;
        this._resizedWindowId = null;
        this._resizeEdges = null;
        this._resizeTreeKey = null;
        this._resizeLastRect = null;
        this._layoutTimerId = 0;
        this._confirmTimerId = 0;
        this._applyingLayout = false;
        this._relayoutPendingWhileApplying = false;

        this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
        this._dragSnapEnabled = this._readDragSnapEnabled();
        this._floatingAppClasses = this._readFloatingAppClasses();
        this._gapSettings = new InsetGapSettingsReader(this._tracker, this._settings);
        this._activeProfile = null;

        this._tracker.connect(this._settings, 'changed::auto-tile', () => {
            this._autoTileEnabled = Boolean(this._settings.get_boolean('auto-tile'));
            if (!this._autoTileEnabled) {
                this._cancelBspDrag();
                this._cancelBspResize();
            }
        });

        if (!this._settings.settings_schema || this._settings.settings_schema.has_key('drag-snap-enabled')) {
            this._tracker.connect(this._settings, 'changed::drag-snap-enabled', () => {
                this._dragSnapEnabled = this._readDragSnapEnabled();
                if (!this._dragSnapEnabled)
                    this._cancelBspDrag();
            });
        }

        if (!this._settings.settings_schema || this._settings.settings_schema.has_key('floating-app-classes')) {
            watchSettings(
                this._tracker,
                this._settings,
                ['floating-app-classes'],
                () => {
                    this._floatingAppClasses = this._readFloatingAppClasses();
                    if (this.isEnabled())
                        this.scheduleRelayout({immediate: true});
                },
                {immediate: false}
            );
        }

        this._tracker.addCleanup(() => {
            this._cancelBspDrag();
            this._cancelBspResize();
            this._cancelScheduledRelayout();
            this._cancelConfirmTimer();
            this._applyingLayout = false;
            this._relayoutPendingWhileApplying = false;
            this._trees.clear();
            this._zoomedWindowIds.clear();
            this._floatingWindowIds.clear();
            this._forcedTiledWindowIds.clear();
            this._floatingAppClasses = [];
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

    isWindowTiled(metaWindow) {
        if (!this.isEnabled() || !metaWindow || isObjectDisposed(metaWindow))
            return false;
        const id = getWindowId(metaWindow);
        if (id === null || this._isWindowFloating(metaWindow, id))
            return false;
        return this._isWindowInAnyTree(id);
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
            if (!isWindowMoveOrResizeGrab(grabOp, Meta.GrabOp))
                return;

            const id = getWindowId(metaWindow);
            if (id === null)
                return;

            if (
                this._dragSnapEnabled &&
                isWindowMoveGrab(grabOp, Meta.GrabOp) &&
                this._isWindowTrackable(metaWindow)
            ) {
                this._startBspDrag(metaWindow, id);
                return;
            }

            if (this._isWindowFloating(metaWindow, id))
                return;

            if (this._isWindowInAnyTree(id)) {
                if (
                    isWindowResizeGrab(grabOp, Meta.GrabOp) &&
                    !this._isFloatOverrideModifierHeld()
                ) {
                    this._startBspResize(metaWindow, id, getWindowResizeEdges(grabOp, Meta.GrabOp));
                    return;
                }

                this._clearZoomForWindowId(id);
                this._forcedTiledWindowIds.delete(id);
                if (!this._isWindowClassExcluded(metaWindow))
                    this._floatingWindowIds.add(id);
                this._showOsdFeedback('window-restore-symbolic', 'Window: Floating', metaWindow);
                if (this._isWindowInActiveWorkspaceTree(id))
                    this.scheduleRelayout();
            }
        });

        scope.connect(this._display, 'grab-op-end', (_display, metaWindow) => {
            if (metaWindow && metaWindow === this._resizedWindow) {
                const resizedId = this._resizedWindowId;
                if (this.isEnabled() && !isObjectDisposed(metaWindow))
                    this._updateBspResizeFromWindow(metaWindow, {applyNeighbors: false});
                this._cancelBspResize();

                if (
                    this.isEnabled() &&
                    !isObjectDisposed(metaWindow) &&
                    resizedId !== null &&
                    this._isWindowInAnyTree(resizedId)
                )
                    this.scheduleRelayout({immediate: true});
                return;
            }

            if (!metaWindow || metaWindow !== this._draggedWindow)
                return;

            const drop = this._activeBspDrop;
            const draggedId = this._draggedWindowId;
            this._cancelBspDrag();

            if (!this.isEnabled() || isObjectDisposed(metaWindow) || draggedId === null)
                return;

            if (drop) {
                this._applyBspDragDrop(metaWindow, draggedId, drop);
            } else if (this._isWindowInAnyTree(draggedId)) {
                this.scheduleRelayout({immediate: true});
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
            this._dragSession?.invalidate();
            this._cancelBspResize();
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        scope.connect(this._layoutManager, 'monitors-changed', () => {
            this._dragSession?.invalidate();
            this._cancelBspResize();
            if (this.isEnabled())
                this.scheduleRelayout();
        });

        if (this._workspaceManager) {
            scope.connect(this._workspaceManager, 'active-workspace-changed', () => {
                this._cancelBspResize();
                if (this.isEnabled())
                    this.scheduleRelayout();
            });
            scope.connect(this._workspaceManager, 'workspace-removed', (_workspaceManager, removedIndex) => {
                this._dragSession?.invalidate();
                this._cancelBspResize();
                if (Number.isInteger(removedIndex) && removedIndex >= 0) {
                    this._trees = remapWorkspaceTreesOnRemoval(this._trees, removedIndex);
                    this._zoomedWindowIds = remapWorkspaceTreesOnRemoval(this._zoomedWindowIds, removedIndex);
                } else {
                    this._trees.clear();
                    this._zoomedWindowIds.clear();
                }
                if (this.isEnabled())
                    this.scheduleRelayout();
            });
        }

        if (this._windowManager && typeof this._windowManager.connect === 'function') {
            scope.connect(this._windowManager, 'map', (_wm, actor) => {
                this._handleWindowMap(scope, actor);
            });
        }
    }

    _handleWindowMap(parentScope, actor) {
        if (this._tracker.disposed || !this.isEnabled() || isObjectDisposed(actor))
            return;

        const metaWindow = typeof actor.get_meta_window === 'function'
            ? actor.get_meta_window()
            : null;
        if (!metaWindow || isObjectDisposed(metaWindow))
            return;

        this._trackWindow(metaWindow);
        if (this._shouldScheduleForWindow(metaWindow))
            this.scheduleRelayout();

        const id = getWindowId(metaWindow);
        if (this._isWindowInAnyTree(id) || typeof actor.connect !== 'function')
            return;

        const actorScope = parentScope.createScope();
        try {
            actorScope.connect(actor, 'first-frame', () => {
                actorScope.dispose();
                if (this._tracker.disposed || !this.isEnabled() || isObjectDisposed(metaWindow))
                    return;
                if (this._shouldScheduleForWindow(metaWindow))
                    this.scheduleRelayout();
            });
            actorScope.connect(actor, 'destroy', () => {
                actorScope.dispose();
            });
        } catch {
            actorScope.dispose();
        }
    }

    _detachEnabledListeners() {
        this._cancelBspDrag();
        this._cancelBspResize();
        this._cancelConfirmTimer();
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
        this._zoomedWindowIds.clear();
        this._floatingWindowIds.clear();
        this._forcedTiledWindowIds.clear();
        this._floatingAppClasses = this._readFloatingAppClasses();

        if (this.isEnabled()) {
            this._attachEnabledListeners();
            this._trackExistingWindows();
            this.scheduleRelayout({immediate: true});
        } else {
            this._cancelScheduledRelayout();
            this._cancelConfirmTimer();
            this._applyingLayout = false;
            this._relayoutPendingWhileApplying = false;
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

        const wasFloating = this._isWindowFloating(metaWindow, id);
        const wasZoomed = this._clearZoomForWindowId(id);
        this._forcedTiledWindowIds.delete(id);
        if (!this._isWindowClassExcluded(metaWindow))
            this._floatingWindowIds.add(id);

        if ((!wasFloating || wasZoomed) && this._isWindowInAnyTree(id))
            this.scheduleRelayout();

        return true;
    }

    _clearZoomForWindowId(id) {
        if (id === null || id === undefined)
            return false;
        let cleared = false;
        for (const [key, zoomedId] of Array.from(this._zoomedWindowIds.entries())) {
            if (zoomedId === id) {
                this._zoomedWindowIds.delete(key);
                cleared = true;
            }
        }
        return cleared;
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

    _cancelConfirmTimer() {
        if (this._confirmTimerId) {
            this._tracker.removeSource(this._confirmTimerId);
            this._confirmTimerId = 0;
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

    _readGapSettings() {
        const base = this._gapSettings.read();
        if (!this._activeProfile)
            return base;
        return applyProfileGaps(base, this._activeProfile);
    }

    applyProfileLayout(profile) {
        this._activeProfile = profile && typeof profile === 'object' ? profile : null;
        this._dragSession?.invalidate();

        if (!this._tracker.disposed && this.isEnabled() && this._activeProfile) {
            const rawRatio = Number(this._activeProfile.primaryRatio);
            if (Number.isFinite(rawRatio)) {
                const ratio = Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, rawRatio));
                const activeWs = this._getActiveWorkspace();
                const wsPrefix = activeWs ? `${activeWs.index?.() ?? 0}:` : null;
                for (const [key, tree] of Array.from(this._trees.entries())) {
                    if (wsPrefix && !key.startsWith(wsPrefix))
                        continue;
                    if (tree && tree.type === 'split')
                        this._trees.set(key, {...tree, ratio});
                }
            }
            this.scheduleRelayout({immediate: true});
        }
    }

    _readDragSnapEnabled() {
        try {
            if (!this._settings.settings_schema || this._settings.settings_schema.has_key('drag-snap-enabled'))
                return Boolean(this._settings.get_boolean('drag-snap-enabled'));
        } catch {
            // Default to false when unavailable on mock settings
        }
        return false;
    }

    _readFloatingAppClasses() {
        try {
            if (!this._settings.settings_schema || this._settings.settings_schema.has_key('floating-app-classes'))
                return normalizeFloatingAppClasses(this._settings.get_strv('floating-app-classes'));
        } catch {
            // Default to empty list when unavailable on mock settings
        }
        return [];
    }

    _isWindowClassExcluded(metaWindow) {
        if (!metaWindow || isObjectDisposed(metaWindow) || this._floatingAppClasses.length === 0)
            return false;
        return isWindowExcludedByClass(extractWindowClassInfo(metaWindow), this._floatingAppClasses);
    }

    _isWindowFloating(metaWindow, id = getWindowId(metaWindow)) {
        return isWindowFloating({
            isManuallyFloating: id !== null && this._floatingWindowIds.has(id),
            isClassExcluded: this._isWindowClassExcluded(metaWindow),
            isForcedTiled: id !== null && this._forcedTiledWindowIds.has(id),
        });
    }

    _readPointer() {
        if (this._getPointerOverride)
            return this._getPointerOverride();
        try {
            return global.get_pointer?.() ?? [0, 0, 0];
        } catch {
            return [0, 0, 0];
        }
    }

    _emitBspDropPreview(rect, opts = null) {
        if (this._dragSession && !this._dragSession.shouldEmitPreview(rect, opts))
            return;
        if (rect)
            this._onBspDropPreviewChange?.(rect, opts);
        else
            this._onBspDropPreviewChange?.(null);
    }

    _startBspDrag(metaWindow, windowId) {
        this._cancelBspDrag();
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return;

        this._draggedWindow = metaWindow;
        this._draggedWindowId = windowId;
        this._dragSession = new BspDragSessionCache();
        this._dragScope = this._tracker.createScope();
        this._pollBspDrag();
        this._dragScope.timeout(BSP_DRAG_POLL_INTERVAL_MS, () => {
            if (!this._draggedWindow)
                return false;
            this._pollBspDrag();
            return Boolean(this._draggedWindow);
        });
    }

    _cancelBspDrag() {
        const hadPreview = Boolean(this._dragSession?.hasVisiblePreview());
        this._draggedWindow = null;
        this._draggedWindowId = null;
        this._activeBspDrop = null;
        if (this._dragSession) {
            this._dragSession.reset();
            this._dragSession = null;
        }
        if (this._dragScope) {
            const scope = this._dragScope;
            this._dragScope = null;
            scope.dispose();
        }
        if (hadPreview)
            this._onBspDropPreviewChange?.(null);
    }

    _isFloatOverrideModifierHeld() {
        const [, , modifierState] = this._readPointer();
        if (!Number.isFinite(modifierState) || modifierState === 0)
            return false;
        const shiftMask = Clutter?.ModifierType?.SHIFT_MASK ?? DEFAULT_MODIFIER_MASKS.SHIFT_MASK;
        return Boolean(modifierState & shiftMask);
    }

    _findTreeKeyForWindow(metaWindow, windowId) {
        const workspace = this._getActiveWorkspace();
        if (workspace) {
            const wsIndex = workspace.index?.() ?? 0;
            try {
                const monitorIndex = metaWindow.get_monitor?.();
                if (Number.isInteger(monitorIndex) && monitorIndex >= 0) {
                    const candidateKey = `${wsIndex}:${monitorIndex}`;
                    const candidateTree = this._trees.get(candidateKey);
                    if (candidateTree && containsLeaf(candidateTree, windowId))
                        return candidateKey;
                }
            } catch {
                // Fall through to full tree scan
            }
        }

        for (const [key, tree] of this._trees.entries()) {
            if (containsLeaf(tree, windowId))
                return key;
        }
        return null;
    }

    _startBspResize(metaWindow, windowId, edges) {
        this._cancelBspResize();
        this._cancelBspDrag();
        if (this._tracker.disposed || !this.isEnabled() || isObjectDisposed(metaWindow))
            return;

        const treeKey = this._findTreeKeyForWindow(metaWindow, windowId);
        if (!treeKey)
            return;

        this._resizedWindow = metaWindow;
        this._resizedWindowId = windowId;
        this._resizeEdges = edges;
        this._resizeTreeKey = treeKey;
        this._resizeLastRect = null;
        this._resizeScope = this._tracker.createScope();

        const tree = this._trees.get(treeKey) ?? null;
        const isZoomed = this._zoomedWindowIds.has(treeKey);
        if (!tree || tree.type === 'leaf' || isZoomed)
            return;

        this._resizeScope.timeout(BSP_DRAG_POLL_INTERVAL_MS, () => {
            if (!this._resizedWindow)
                return false;
            this._pollBspResize();
            return Boolean(this._resizedWindow);
        });
    }

    _cancelBspResize() {
        this._resizedWindow = null;
        this._resizedWindowId = null;
        this._resizeEdges = null;
        this._resizeTreeKey = null;
        this._resizeLastRect = null;
        if (this._resizeScope) {
            const scope = this._resizeScope;
            this._resizeScope = null;
            scope.dispose();
        }
    }

    _pollBspResize() {
        if (
            this._tracker.disposed ||
            !this.isEnabled() ||
            !this._resizedWindow ||
            isObjectDisposed(this._resizedWindow) ||
            this._resizedWindowId === null
        ) {
            this._cancelBspResize();
            return;
        }

        if (this._applyingLayout)
            return;

        this._updateBspResizeFromWindow(this._resizedWindow, {applyNeighbors: true});
    }

    _updateBspResizeFromWindow(metaWindow, {applyNeighbors = true} = {}) {
        const treeKey = this._resizeTreeKey;
        const windowId = this._resizedWindowId;
        const edges = this._resizeEdges;
        if (!treeKey || windowId === null || !edges)
            return false;

        const tree = this._trees.get(treeKey) ?? null;
        if (!tree || tree.type === 'leaf' || !containsLeaf(tree, windowId))
            return false;

        if (this._zoomedWindowIds.has(treeKey))
            return false;

        let frame = null;
        try {
            frame = metaWindow.get_frame_rect();
        } catch {
            return false;
        }
        if (!frame)
            return false;

        const targetRect = {
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
        };

        if (
            applyNeighbors &&
            this._resizeLastRect &&
            this._resizeLastRect.x === targetRect.x &&
            this._resizeLastRect.y === targetRect.y &&
            this._resizeLastRect.width === targetRect.width &&
            this._resizeLastRect.height === targetRect.height
        )
            return false;

        const [, monitorPart] = treeKey.split(':');
        let monitorIndex = Number.parseInt(monitorPart, 10);
        if (!Number.isInteger(monitorIndex) || monitorIndex < 0) {
            try {
                monitorIndex = metaWindow.get_monitor?.() ?? -1;
            } catch {
                monitorIndex = -1;
            }
        }
        if (!Number.isInteger(monitorIndex) || monitorIndex < 0)
            return false;

        const gaps = this._readGapSettings();
        const effectiveGaps = resolveEffectiveGaps(gaps, {
            tiledWindowCount: listLeafIds(tree).length,
        });
        const layoutInfo = this._getMonitorLayoutInfo(monitorIndex, effectiveGaps);
        if (!layoutInfo)
            return false;

        const nextTree = resizeLeafByEdges(
            tree,
            windowId,
            layoutInfo.innerRect,
            layoutInfo.innerGap,
            targetRect,
            edges
        );
        this._resizeLastRect = targetRect;
        if (nextTree === tree)
            return false;

        this._trees.set(treeKey, nextTree);
        if (!applyNeighbors)
            return true;

        const workspace = this._getActiveWorkspace();
        if (!workspace || isObjectDisposed(workspace))
            return true;

        let windows = [];
        try {
            windows = workspace.list_windows?.() ?? [];
        } catch {
            return true;
        }

        const windowById = new Map();
        for (const win of windows) {
            if (!win || isObjectDisposed(win))
                continue;
            const winId = getWindowId(win);
            if (winId !== null)
                windowById.set(winId, win);
        }

        const rects = computeBspRects(nextTree, layoutInfo.innerRect, layoutInfo.innerGap);
        this._applyingLayout = true;
        try {
            for (const [id, rect] of rects.entries()) {
                if (id === windowId)
                    continue;
                const neighbor = windowById.get(id);
                if (!neighbor || isObjectDisposed(neighbor))
                    continue;
                this._applyFrameRect(neighbor, rect, {animate: false});
            }
        } finally {
            this._applyingLayout = false;
        }

        return true;
    }

    _pollBspDrag() {
        if (
            this._tracker.disposed ||
            !this.isEnabled() ||
            !this._dragSnapEnabled ||
            !this._draggedWindow ||
            isObjectDisposed(this._draggedWindow) ||
            this._draggedWindowId === null
        ) {
            this._cancelBspDrag();
            return;
        }

        const session = this._dragSession ?? (this._dragSession = new BspDragSessionCache());
        const workspace = this._getActiveWorkspace();
        if (!workspace) {
            session.clearLastPoll();
            this._activeBspDrop = null;
            this._emitBspDropPreview(null);
            return;
        }

        const [pointerX, pointerY] = this._readPointer();
        const monitors = this._layoutManager?.monitors ?? [];
        let monitorIndex = findMonitorIndexAtPoint(pointerX, pointerY, monitors);
        if (monitorIndex < 0) {
            try {
                monitorIndex = this._draggedWindow.get_monitor?.() ?? -1;
            } catch {
                monitorIndex = -1;
            }
        }

        if (monitorIndex < 0) {
            session.clearLastPoll();
            this._activeBspDrop = null;
            this._emitBspDropPreview(null);
            return;
        }

        const wsIndex = workspace.index?.() ?? 0;
        const key = `${wsIndex}:${monitorIndex}`;
        const tree = this._trees.get(key) ?? null;
        const {gaps, envClearances} = session.syncContext(
            this._readGapSettings(),
            this._getEnvironmentClearances
        );

        if (session.shouldSkipPoll(pointerX, pointerY, wsIndex, monitorIndex, tree))
            return;

        const layoutInfo = session.getOrComputeLayoutInfo(monitorIndex, Boolean(tree), () => {
            const effectiveGaps = !tree
                ? resolveEffectiveGaps(gaps, {tiledWindowCount: 1})
                : gaps;
            return this._getMonitorLayoutInfo(monitorIndex, effectiveGaps, envClearances);
        });
        if (!layoutInfo) {
            this._activeBspDrop = null;
            this._emitBspDropPreview(null);
            return;
        }

        if (!tree) {
            this._activeBspDrop = {
                key,
                monitorIndex,
                layoutInfo,
                dropTarget: null,
                emptyMonitor: true,
            };
            this._emitBspDropPreview(layoutInfo.innerRect, {
                label: 'Tile Here',
                variant: 'default',
            });
            return;
        }

        const rects = session.getOrComputeBspRects(key, tree, layoutInfo, () =>
            computeBspRects(tree, layoutInfo.innerRect, layoutInfo.innerGap)
        );
        const dropTarget = resolveBspDropTarget(
            pointerX,
            pointerY,
            rects,
            this._draggedWindowId,
            {innerGap: layoutInfo.innerGap}
        );

        if (!dropTarget) {
            this._activeBspDrop = null;
            this._emitBspDropPreview(null);
            return;
        }

        this._activeBspDrop = {
            key,
            monitorIndex,
            layoutInfo,
            dropTarget,
            emptyMonitor: false,
        };
        this._emitBspDropPreview(dropTarget.previewRect, {
            label: dropTarget.label,
            variant: dropTarget.action === BSP_DROP_ACTIONS.SWAP ? 'swap' : 'default',
        });
    }

    _applyBspDragDrop(metaWindow, draggedId, drop) {
        if (this._tracker.disposed || !this.isEnabled() || isObjectDisposed(metaWindow))
            return;

        this._floatingWindowIds.delete(draggedId);
        if (this._isWindowClassExcluded(metaWindow))
            this._forcedTiledWindowIds.add(draggedId);
        else
            this._forcedTiledWindowIds.delete(draggedId);
        this._onUnfloatWindow?.(metaWindow);

        // Remove draggedId from any other monitor's tree if moved across monitors.
        for (const [treeKey, existingTree] of Array.from(this._trees.entries())) {
            if (treeKey === drop.key || !containsLeaf(existingTree, draggedId))
                continue;
            const pruned = removeLeaf(existingTree, draggedId);
            if (pruned)
                this._trees.set(treeKey, pruned);
            else
                this._trees.delete(treeKey);
            if (this._zoomedWindowIds.get(treeKey) === draggedId)
                this._zoomedWindowIds.delete(treeKey);
        }

        this._zoomedWindowIds.delete(drop.key);

        const targetTree = this._trees.get(drop.key) ?? null;
        const nextTree = drop.dropTarget
            ? applyBspDrop(targetTree, draggedId, drop.dropTarget, {
                innerRect: drop.layoutInfo.innerRect,
                innerGap: drop.layoutInfo.innerGap,
            })
            : (targetTree ?? createLeaf(draggedId));

        if (nextTree)
            this._trees.set(drop.key, nextTree);

        try {
            const currentMonitor = metaWindow.get_monitor?.();
            if (
                Number.isInteger(drop.monitorIndex) &&
                drop.monitorIndex >= 0 &&
                currentMonitor !== drop.monitorIndex &&
                typeof metaWindow.move_to_monitor === 'function'
            )
                metaWindow.move_to_monitor(drop.monitorIndex);
        } catch {
            // Window monitor transfer unavailable
        }

        this.scheduleRelayout({immediate: true});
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
        if (id === null || this._isWindowFloating(metaWindow, id))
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
        if (metaWindow === this._draggedWindow)
            this._cancelBspDrag();
        if (metaWindow === this._resizedWindow)
            this._cancelBspResize();
        const id = getWindowId(metaWindow);
        if (id !== null) {
            this._clearZoomForWindowId(id);
            this._floatingWindowIds.delete(id);
            this._forcedTiledWindowIds.delete(id);
            for (const [key, tree] of Array.from(this._trees.entries())) {
                if (!containsLeaf(tree, id))
                    continue;
                const nextTree = removeLeaf(tree, id);
                if (nextTree)
                    this._trees.set(key, nextTree);
                else
                    this._trees.delete(key);
            }
        }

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

        this._dragSession?.invalidate();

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
                    this._zoomedWindowIds.delete(key);
                    continue;
                }

                const windowById = new Map();
                const activeIds = [];
                for (const metaWindow of windows) {
                    const id = getWindowId(metaWindow);
                    if (id !== null) {
                        windowById.set(id, metaWindow);
                        activeIds.push(id);
                    }
                }

                const effectiveGaps = resolveEffectiveGaps(gaps, {
                    tiledWindowCount: activeIds.length,
                });
                const layoutInfo = this._getMonitorLayoutInfo(monitorIndex, effectiveGaps, envClearances);
                if (!layoutInfo)
                    continue;

                const {innerRect, innerGap} = layoutInfo;

                const prevTree = this._trees.get(key) ?? null;
                const prevLeafIds = listLeafIds(prevTree);
                const nextTree = reconcileTree(prevTree, activeIds, {
                    focusedId,
                    innerRect,
                    innerGap,
                });

                if (!nextTree) {
                    this._trees.delete(key);
                    this._zoomedWindowIds.delete(key);
                    continue;
                }

                this._trees.set(key, nextTree);
                const nextLeafIds = listLeafIds(nextTree);
                const nextZoomedId = resolveNextZoomedLeafId({
                    currentZoomedId: this._zoomedWindowIds.get(key) ?? null,
                    prevLeafIds,
                    nextLeafIds,
                });
                if (nextZoomedId !== null)
                    this._zoomedWindowIds.set(key, nextZoomedId);
                else
                    this._zoomedWindowIds.delete(key);

                const rects = computeBspRects(nextTree, innerRect, innerGap, {
                    zoomedLeafId: nextZoomedId,
                });

                for (const [id, targetRect] of rects.entries()) {
                    const metaWindow = windowById.get(id);
                    if (!metaWindow || isObjectDisposed(metaWindow))
                        continue;

                    const wasMaximized = isWindowAnyMaximized(metaWindow);
                    this._applyFrameRect(metaWindow, targetRect, {animate: true});
                    if (wasMaximized)
                        pendingConfirm.push({metaWindow, targetRect});
                }

                if (nextZoomedId !== null) {
                    const zoomedWindow = windowById.get(nextZoomedId);
                    if (zoomedWindow && !isObjectDisposed(zoomedWindow)) {
                        try {
                            zoomedWindow.raise?.();
                        } catch {
                            // Raising unavailable in headless or mocked environments
                        }
                    }
                }
            }
        } finally {
            const finishApply = () => {
                this._confirmTimerId = 0;
                this._applyingLayout = false;
                if (this._relayoutPendingWhileApplying) {
                    this._relayoutPendingWhileApplying = false;
                    if (this.isEnabled())
                        this.scheduleRelayout();
                }
            };

            this._cancelConfirmTimer();
            this._confirmTimerId = scheduleUnmaximizeConfirm(this._tracker, {
                wasMaximized: pendingConfirm.length > 0,
                onConfirm: () => {
                    this._confirmTimerId = 0;
                    if (this._tracker.disposed || !this.isEnabled())
                        return;
                    for (const {metaWindow, targetRect} of pendingConfirm) {
                        if (isObjectDisposed(metaWindow))
                            continue;
                        const id = getWindowId(metaWindow);
                        if (id !== null && this._isWindowFloating(metaWindow, id))
                            continue;
                        this._applyFrameRect(metaWindow, targetRect, {animate: false});
                    }
                },
                onFinish: finishApply,
            });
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
        case 'toggle-floating-app':
            return this.toggleFloatingAppFocused();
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
        case 'resize-grow-width':
            return this.resizeFocusedSplit(SPLIT_ORIENTATIONS.HORIZONTAL, DEFAULT_SPLIT_RATIO_STEP);
        case 'resize-shrink-width':
            return this.resizeFocusedSplit(SPLIT_ORIENTATIONS.HORIZONTAL, -DEFAULT_SPLIT_RATIO_STEP);
        case 'resize-grow-height':
            return this.resizeFocusedSplit(SPLIT_ORIENTATIONS.VERTICAL, DEFAULT_SPLIT_RATIO_STEP);
        case 'resize-shrink-height':
            return this.resizeFocusedSplit(SPLIT_ORIENTATIONS.VERTICAL, -DEFAULT_SPLIT_RATIO_STEP);
        case 'equalize-splits':
            return this.equalizeFocusedTreeSplits();
        case 'toggle-zoom':
            return this.toggleZoom();
        case 'promote-primary':
            return this.promotePrimary();
        case 'focus-left':
            return this.focusNeighbor(SWAP_DIRECTIONS.LEFT);
        case 'focus-right':
            return this.focusNeighbor(SWAP_DIRECTIONS.RIGHT);
        case 'focus-up':
            return this.focusNeighbor(SWAP_DIRECTIONS.UP);
        case 'focus-down':
            return this.focusNeighbor(SWAP_DIRECTIONS.DOWN);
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

        const nextState = computeNextWindowFloatState({
            isManuallyFloating: this._floatingWindowIds.has(id),
            isClassExcluded: this._isWindowClassExcluded(focused),
            isForcedTiled: this._forcedTiledWindowIds.has(id),
        });

        if (nextState.isManuallyFloating)
            this._floatingWindowIds.add(id);
        else
            this._floatingWindowIds.delete(id);

        if (nextState.isForcedTiled)
            this._forcedTiledWindowIds.add(id);
        else
            this._forcedTiledWindowIds.delete(id);

        if (nextState.nowFloating)
            this._clearZoomForWindowId(id);
        else
            this._onUnfloatWindow?.(focused);

        this._showOsdFeedback(
            nextState.nowFloating ? 'window-restore-symbolic' : 'view-grid-symbolic',
            nextState.nowFloating ? 'Window: Floating' : 'Window: Tiled',
            focused
        );

        this.scheduleRelayout({immediate: true});
        return true;
    }

    toggleFloatingAppFocused() {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const focused = this._getFocusedWindow();
        if (!focused || isObjectDisposed(focused))
            return false;

        const classInfo = extractWindowClassInfo(focused);
        const result = toggleFloatingAppClass(this._readFloatingAppClasses(), classInfo);
        if (!result.changed || !result.className)
            return false;

        const id = getWindowId(focused);
        if (id !== null) {
            if (result.excluded)
                this._clearZoomForWindowId(id);
            this._floatingWindowIds.delete(id);
            this._forcedTiledWindowIds.delete(id);
        }

        if (!result.excluded)
            this._onUnfloatWindow?.(focused);

        this._floatingAppClasses = result.classes;
        this._settings.set_strv('floating-app-classes', result.classes);

        this._showOsdFeedback(
            result.excluded ? 'window-restore-symbolic' : 'view-grid-symbolic',
            result.excluded
                ? `Always Float: ${result.className}`
                : `Allow Tiling: ${result.className}`,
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

    resizeFocusedSplit(orientation, delta = DEFAULT_SPLIT_RATIO_STEP) {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const context = this._getFocusedTreeContext();
        if (!context)
            return false;

        const resized = adjustSplitRatio(context.tree, context.focusedId, orientation, delta);
        if (resized === context.tree)
            return false;

        this._trees.set(context.key, resized);
        this.scheduleRelayout({immediate: true});
        return true;
    }

    equalizeFocusedTreeSplits() {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const context = this._getFocusedTreeContext();
        if (!context)
            return false;

        const equalized = equalizeSplitRatios(context.tree);
        if (equalized === context.tree)
            return false;

        this._trees.set(context.key, equalized);
        this.scheduleRelayout({immediate: true});
        return true;
    }

    toggleZoom() {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const context = this._getFocusedTreeContext();
        if (!context)
            return false;

        const currentZoomedId = this._zoomedWindowIds.get(context.key) ?? null;
        if (currentZoomedId === context.focusedId) {
            this._zoomedWindowIds.delete(context.key);
            this._showOsdFeedback('view-restore-symbolic', 'Zoom: Off', context.focused);
            this.scheduleRelayout({immediate: true});
            return true;
        }

        if (listLeafIds(context.tree).length < 2) {
            if (currentZoomedId !== null) {
                this._zoomedWindowIds.delete(context.key);
                this.scheduleRelayout({immediate: true});
            }
            return false;
        }

        this._zoomedWindowIds.set(context.key, context.focusedId);
        this._showOsdFeedback('view-fullscreen-symbolic', 'Zoom: On', context.focused);
        this.scheduleRelayout({immediate: true});
        return true;
    }

    promotePrimary() {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const context = this._getFocusedTreeContext();
        if (!context)
            return false;

        const promoted = promoteLeafToPrimary(context.tree, context.focusedId);
        if (promoted === context.tree)
            return false;

        this._trees.set(context.key, promoted);
        this._zoomedWindowIds.delete(context.key);
        this.scheduleRelayout({immediate: true});
        return true;
    }

    focusNeighbor(direction) {
        if (this._tracker.disposed || !this.isEnabled())
            return false;

        const context = this._getFocusedTreeContext();
        if (!context || !context.workspace || isObjectDisposed(context.workspace))
            return false;

        const leafIds = listLeafIds(context.tree);
        if (leafIds.length < 2)
            return false;

        const gaps = this._readGapSettings();
        const layoutInfo = this._getMonitorLayoutInfo(context.monitorIndex, gaps);
        if (!layoutInfo)
            return false;

        const rects = computeBspRects(context.tree, layoutInfo.innerRect, layoutInfo.innerGap);
        const neighborId = findNeighborLeaf(rects, context.focusedId, direction);
        if (neighborId === null)
            return false;

        let targetWindow = null;
        let windows = [];
        try {
            windows = context.workspace.list_windows() ?? [];
        } catch {
            return false;
        }
        for (const win of windows) {
            if (!win || isObjectDisposed(win))
                continue;
            if (getWindowId(win) === neighborId) {
                targetWindow = win;
                break;
            }
        }

        if (!targetWindow || isObjectDisposed(targetWindow))
            return false;

        try {
            if (targetWindow.minimized)
                return false;
            targetWindow.activate(global.get_current_time?.() ?? 0);
            return true;
        } catch {
            return false;
        }
    }

    _getFocusedTreeContext() {
        const focused = this._getFocusedWindow();
        if (!focused || isObjectDisposed(focused))
            return null;

        const focusedId = getWindowId(focused);
        if (focusedId === null || this._isWindowFloating(focused, focusedId))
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

        return {key, tree, focusedId, focused, monitorIndex, workspace};
    }
}
