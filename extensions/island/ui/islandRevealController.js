/**
 * ui/islandRevealController.js
 *
 * Single responsibility: own Nomon Island's 3-mode view state ('compact' |
 * 'push' | 'expanded'), Edit Mode toggle, and Micro-Capsule resting/expand/
 * collapse lifecycle while delegating fullscreen reveal/rehide coordination
 * to FullscreenRevealCoordinator (SRP).
 */

import {
    FULLSCREEN_PHASES,
    resolveMicroCapsuleState,
} from '../logic/fullscreenPolicy.js';
import {MICRO_CAPSULE_COLLAPSE_DELAY_MS} from '../logic/pillStyleLogic.js';
import {
    FULLSCREEN_PEEK_GRACE_MS,
    FULLSCREEN_REHIDE_DELAY_MS,
    FullscreenRevealCoordinator,
} from './fullscreenRevealCoordinator.js';

export {FULLSCREEN_PEEK_GRACE_MS, FULLSCREEN_REHIDE_DELAY_MS};
export const PUSH_AUTO_DISMISS_MS = 4500;
export const MAX_PUSH_QUEUE_LENGTH = 5;
export const MAX_MICRO_COLLAPSE_DEAD_ZONE_RETRIES = 6;

function defaultIsObjectDisposed(obj) {
    if (!obj)
        return true;
    if (typeof obj.is_finalized === 'function') {
        try {
            return Boolean(obj.is_finalized());
        } catch {
            return true;
        }
    }
    return false;
}

export class IslandRevealController {
    constructor(tracker, settings, {
        geometry,
        unredirectInhibitor = null,
        scopedUnredirect = false,
        initialInOverview = false,
        corridorWatchIntervalMs = undefined,
        rehideDelayMs = undefined,
        hasMicroCapsuleView = false,
        hasPushBannerView = false,
        getPill = () => null,
        getStage = () => globalThis.global?.stage ?? null,
        getPointer = () => (typeof globalThis.global?.get_pointer === 'function'
            ? globalThis.global.get_pointer()
            : null),
        getEdgeSegment = () => null,
        isUiGroupDisposed = () => false,
        isObjectDisposed = defaultIsObjectDisposed,
        motionEventType = 3,
        eventPropagate = false,
        onCancelHoverTimers = null,
        onModeChanged = null,
        onEditModeChanged = null,
        onMicroCapsuleChanged = null,
        onRelayout = null,
        onFullscreenVisibilityChanged = null,
        onSyncEdgeSensor = null,
        onPushNotificationSet = null,
        onSyncSurfaceRadius = null,
        onSyncPillReactivity = null,
    } = {}) {
        this._scope = tracker.createScope();
        this._settings = settings;
        this._geometry = geometry;
        this._hasMicroCapsuleView = Boolean(hasMicroCapsuleView);
        this._hasPushBannerView = Boolean(hasPushBannerView);
        this._getPill = getPill;
        this._getPointer = getPointer;
        this._isUiGroupDisposed = isUiGroupDisposed;
        this._isObjectDisposed = isObjectDisposed;

        this._onCancelHoverTimers = onCancelHoverTimers;
        this._onModeChanged = onModeChanged;
        this._onEditModeChanged = onEditModeChanged;
        this._onMicroCapsuleChanged = onMicroCapsuleChanged;
        this._onRelayout = onRelayout;
        this._onPushNotificationSet = onPushNotificationSet;
        this._onSyncSurfaceRadius = onSyncSurfaceRadius;
        this._onSyncPillReactivity = onSyncPillReactivity;

        const startInOverview = Boolean(initialInOverview);

        this._state = {
            mode: 'compact',
            editMode: false,
            expandSource: null,
            hasActiveActivity: false,
            isRecording: false,
            inOverview: startInOverview,
            menuOpen: false,
            isShrinking: false,
            shrinkingFromExpanded: false,
            microRevealed: false,
            isMicroCapsule: false,
            insetActive: false,
            topEdgeWindowActive: false,
            shelfDragActive: false,
        };

        this._fullscreen = new FullscreenRevealCoordinator(this._scope, settings, {
            geometry,
            unredirectInhibitor,
            scopedUnredirect,
            initialInOverview: startInOverview,
            corridorWatchIntervalMs,
            rehideDelayMs,
            hasLivePill: () => this._hasLivePill(),
            getPill,
            getStage,
            getPointer,
            getEdgeSegment,
            getState: () => ({
                mode: this._state.mode,
                menuOpen: this._state.menuOpen,
                isMicroCapsule: this._state.isMicroCapsule,
            }),
            getGeometryState: () => this.getGeometryState(),
            isUiGroupDisposed,
            isObjectDisposed,
            motionEventType,
            eventPropagate,
            onCancelAllHoverTimers: () => this._cancelAllHoverTimers(),
            onCollapseToCompact: () => this.setMode('compact'),
            onClearShrinking: () => {
                this.clearShrinkingFromExpanded();
                this._state.isShrinking = false;
            },
            onSyncMicroCapsule: opts => this.syncMicroCapsuleState(opts),
            onFullscreenVisibilityChanged,
            onSyncEdgeSensor,
        });
        this._fullscreenState = this._fullscreen.fullscreenState;

        this._microCollapseTimer = 0;
        this._pushDismissTimer = 0;
        this._pushQueue = [];
        this._destroyed = false;

        this._state.isMicroCapsule = this.shouldBeMicroCapsule();

        this._scope.addCleanup(() => {
            this.destroy();
        });
    }

    get mode() {
        return this._state.mode;
    }

    get editMode() {
        return this._state.editMode;
    }

    get expandSource() {
        return this._state.expandSource;
    }

    get hasActiveActivity() {
        return this._state.hasActiveActivity;
    }

    get isRecording() {
        return this._state.isRecording;
    }

    get inOverview() {
        return this._state.inOverview;
    }

    get hiddenForFullscreen() {
        return this._fullscreen.hiddenForFullscreen;
    }

    get _fullscreenHideTimer() {
        return this._fullscreen.hideTimer;
    }

    get menuOpen() {
        return this._state.menuOpen;
    }

    get isShrinking() {
        return this._state.isShrinking;
    }

    get shrinkingFromExpanded() {
        return this._state.shrinkingFromExpanded;
    }

    get isMicroCapsule() {
        return this._state.isMicroCapsule;
    }

    get shelfDragActive() {
        return this._state.shelfDragActive;
    }

    get destroyed() {
        return this._destroyed;
    }

    get fullscreenState() {
        return this._fullscreenState;
    }

    get pushQueueLength() {
        return this._pushQueue.length;
    }

    clearPushQueue() {
        this._pushQueue.length = 0;
    }

    getGeometryState() {
        return {
            mode: this._state.mode,
            inOverview: this._state.inOverview,
            isMicroCapsule: this._state.isMicroCapsule,
            hasActiveActivity: this._state.hasActiveActivity,
            isRecording: this._state.isRecording,
            shrinkingFromExpanded: this._state.shrinkingFromExpanded,
        };
    }

    _hasLivePill() {
        if (this._destroyed)
            return false;
        const pill = this._getPill?.();
        return Boolean(pill) && !this._isObjectDisposed(pill);
    }

    _resolveMicroPolicy({ignoreReveal = false} = {}) {
        if (!this._hasMicroCapsuleView) {
            return {
                effectiveMicroMode: false,
                shouldRestMicro: false,
                clearMicroRevealed: true,
            };
        }

        const pill = this._getPill?.();
        const pillHovered = Boolean(pill && !this._isObjectDisposed(pill) && pill.hover);
        const userMicroPillMode = Boolean(
            typeof this._settings.get_boolean === 'function' &&
            this._settings.get_boolean('micro-pill-mode')
        );

        return resolveMicroCapsuleState({
            userMicroPillMode,
            insetActive: this._state.insetActive,
            topEdgeWindowActive: this._state.topEdgeWindowActive,
            monitorInFullscreen: this._fullscreenState.monitorInFullscreen,
            mode: this._state.mode,
            hovered: Boolean(!ignoreReveal && pillHovered),
            inOverview: this._state.inOverview,
            menuOpen: this._state.menuOpen,
            microRevealed: Boolean(!ignoreReveal && this._state.microRevealed),
            fullscreenPeek: this._fullscreenState.isRevealed,
            fullscreenNotificationReveal:
                this._fullscreenState.phase === FULLSCREEN_PHASES.REVEALED_NOTIFICATION,
            hiddenForFullscreen: this.hiddenForFullscreen,
            shelfDragActive: this._state.shelfDragActive,
        });
    }

    isMicroPillMode() {
        return this._resolveMicroPolicy().effectiveMicroMode;
    }

    setInsetActive(active) {
        const next = Boolean(active);
        if (this._state.insetActive === next)
            return;
        this._state.insetActive = next;
        this._reconcileMicroCapsule({immediate: false, relayoutIfUnchanged: true});
    }

    setShelfDragActive(active, {restoreMicroCapsule = false} = {}) {
        const next = Boolean(active);
        if (this._state.shelfDragActive === next)
            return;
        this._state.shelfDragActive = next;
        if (next) {
            this._cancelAllHoverTimers();
            this._reconcileMicroCapsule({
                immediate: false,
                kind: 'expand',
                relayoutIfUnchanged: true,
            });
            return;
        }
        const forceCollapse = Boolean(restoreMicroCapsule);
        if (forceCollapse || !this._getPill?.()?.hover)
            this._state.microRevealed = false;
        this._reconcileMicroCapsule({
            immediate: false,
            kind: 'collapse',
            relayoutIfUnchanged: true,
            ignoreReveal: forceCollapse,
        });
    }

    shouldBeMicroCapsule({ignoreReveal = false} = {}) {
        return this._resolveMicroPolicy({ignoreReveal}).shouldRestMicro;
    }

    cancelMicroCollapseTimer() {
        if (this._microCollapseTimer) {
            this._scope.removeSource(this._microCollapseTimer);
            this._microCollapseTimer = 0;
        }
    }

    cancelFullscreenHideTimer() {
        this._fullscreen.cancelFullscreenHideTimer();
    }

    cancelPushTimer() {
        if (this._pushDismissTimer) {
            this._scope.removeSource(this._pushDismissTimer);
            this._pushDismissTimer = 0;
        }
    }

    _cancelAllHoverTimers() {
        this._onCancelHoverTimers?.();
        this.cancelMicroCollapseTimer();
    }

    isPointerInPillOrTopMargin(pointerX = null, pointerY = null) {
        if (!this._hasLivePill())
            return false;
        const pill = this._getPill();
        if (pointerX === null && pointerY === null && pill.hover)
            return true;

        let px = pointerX;
        let py = pointerY;
        if (px === null || py === null) {
            const coords = this._getPointer?.();
            if (!Array.isArray(coords) || coords.length < 2)
                return false;
            [px, py] = coords;
        }

        return this._geometry.isPointerInTopMarginZone({
            pointerX: px,
            pointerY: py,
            state: this.getGeometryState(),
            includeEdgeCorridor: false,
        });
    }

    isPointerHoldingReveal(options = {}) {
        return this._fullscreen.isPointerHoldingReveal(options);
    }

    scheduleMicroCollapse(delayMs = MICRO_CAPSULE_COLLAPSE_DELAY_MS, {retryCount = 0} = {}) {
        this.cancelMicroCollapseTimer();
        if (!this._hasLivePill() ||
            !this.isMicroPillMode() ||
            this._state.mode !== 'compact' ||
            this._state.isMicroCapsule ||
            this._state.inOverview ||
            this._state.menuOpen ||
            this._state.shelfDragActive ||
            this.hiddenForFullscreen ||
            this._fullscreenState.isRevealed)
            return;

        this._microCollapseTimer = this._scope.timeout(delayMs, () => {
            this._microCollapseTimer = 0;
            if (!this._hasLivePill() ||
                this._getPill().hover ||
                !this.isMicroPillMode() ||
                this._state.mode !== 'compact' ||
                this._state.isMicroCapsule ||
                this._state.inOverview ||
                this._state.menuOpen ||
                this._state.shelfDragActive ||
                this.hiddenForFullscreen ||
                this._fullscreenState.isRevealed)
                return false;
            if (this.isPointerInPillOrTopMargin()) {
                if (retryCount + 1 < MAX_MICRO_COLLAPSE_DEAD_ZONE_RETRIES) {
                    this.scheduleMicroCollapse(delayMs, {retryCount: retryCount + 1});
                    return false;
                }
            }
            this._state.microRevealed = false;
            this.syncMicroCapsuleState({animate: true, kind: 'collapse'});
            return false;
        });
    }

    _reconcileMicroCapsule({
        immediate = false,
        kind = null,
        relayoutIfUnchanged = false,
        ignoreReveal = false,
    } = {}) {
        if (!this._hasLivePill())
            return false;

        const policy = this._resolveMicroPolicy({ignoreReveal});
        if (policy.clearMicroRevealed) {
            this.cancelMicroCollapseTimer();
            this._state.microRevealed = false;
        }

        const nextMicro = policy.shouldRestMicro;
        if (this._state.isMicroCapsule === nextMicro) {
            if (relayoutIfUnchanged)
                this._onRelayout?.(!immediate, kind ?? 'resize');
            return false;
        }

        this._state.isMicroCapsule = nextMicro;
        if (this._state.mode === 'compact') {
            this._onMicroCapsuleChanged?.({
                isMicroCapsule: nextMicro,
                animate: Boolean(!immediate && !this.hiddenForFullscreen),
                kind: kind ?? (nextMicro ? 'collapse' : 'expand'),
            });
        }

        return true;
    }

    syncMicroCapsuleState({animate = true, kind = null} = {}) {
        return this._reconcileMicroCapsule({immediate: !animate, kind});
    }

    syncMicroPillMode() {
        if (!this._hasLivePill())
            return;

        if (!this._getPill().hover)
            this._state.microRevealed = false;

        this._reconcileMicroCapsule({immediate: false, relayoutIfUnchanged: true});
    }

    revealMicroCapsuleOnHover() {
        if (this._state.mode === 'compact' && this.isMicroPillMode()) {
            this._state.microRevealed = true;
            this.syncMicroCapsuleState({animate: true, kind: 'expand'});
        }
    }

    handleCompactPointerLeave({pointerX = null, pointerY = null} = {}) {
        if (!this._hasLivePill())
            return;

        if (this._state.mode === 'compact' &&
            this.isMicroPillMode() &&
            !this._state.isMicroCapsule &&
            !this._fullscreenState.isRevealed)
            this.scheduleMicroCollapse();

        this._fullscreen.handleCompactPointerLeave({pointerX, pointerY});
    }

    scheduleRehideIfEligible(delayMs = FULLSCREEN_REHIDE_DELAY_MS) {
        this._fullscreen.scheduleRehideIfEligible(delayMs);
    }

    scheduleFullscreenRehide(delayMs) {
        this._fullscreen.scheduleFullscreenRehide(delayMs);
    }

    schedulePushDismiss(delayMs = PUSH_AUTO_DISMISS_MS) {
        this.cancelPushTimer();
        this._pushDismissTimer = this._scope.timeout(delayMs, () => {
            this._pushDismissTimer = 0;
            if (this._hasLivePill() && this._state.mode === 'push' && !this._getPill().hover)
                this._advanceOrDismissPush();
            return false;
        });
    }

    setMenuOpen(open) {
        if (!this._hasLivePill())
            return;

        const nextOpen = Boolean(open);
        if (this._state.menuOpen === nextOpen)
            return;

        this._state.menuOpen = nextOpen;
        if (this._state.menuOpen) {
            this.cancelFullscreenHideTimer();
            this.cancelMicroCollapseTimer();
            this._reconcileMicroCapsule({immediate: false, kind: 'expand'});
            return;
        }

        if (this._state.mode === 'compact' &&
            this.isMicroPillMode() &&
            !this._getPill().hover &&
            !this._fullscreenState.isRevealed)
            this.scheduleMicroCollapse();
        else
            this._reconcileMicroCapsule({immediate: false});

        this._fullscreen.scheduleRehideIfEligible(FULLSCREEN_REHIDE_DELAY_MS);
    }

    setActivityActive(active) {
        if (this._state.hasActiveActivity === active)
            return false;
        this._state.hasActiveActivity = active;
        if (this._state.mode === 'compact') {
            this._onRelayout?.(true, 'resize');
            return true;
        }
        return false;
    }

    setRecordingActive(recording) {
        if (this._state.isRecording === recording)
            return false;
        this._state.isRecording = recording;
        if (this._state.mode === 'compact') {
            this._onRelayout?.(true, 'resize');
            return true;
        }
        return false;
    }

    setOverviewActive(inOverview) {
        if (!this._hasLivePill())
            return;

        if (inOverview) {
            this._cancelAllHoverTimers();
            this.cancelFullscreenHideTimer();
        }
        if (this._state.inOverview === inOverview)
            return;

        const wasHidden = this.hiddenForFullscreen;
        this._state.inOverview = inOverview;
        if (!inOverview)
            this._state.microRevealed = Boolean(this._getPill().hover);

        this._fullscreen.setOverview(inOverview);

        this._reconcileMicroCapsule({
            immediate: wasHidden,
            kind: 'overview',
            relayoutIfUnchanged: true,
        });
        this.applyVisibility();
    }

    setFullscreenState({
        monitorInFullscreen = false,
        hideInFullscreen = true,
        monitorHasCoveringWindow = undefined,
        monitorHasTopEdgeWindow = undefined,
        topPanelHidden = undefined,
    } = {}) {
        if (monitorHasTopEdgeWindow !== undefined)
            this._state.topEdgeWindowActive = Boolean(monitorHasTopEdgeWindow);

        this._fullscreen.setFullscreenState({
            monitorInFullscreen,
            hideInFullscreen,
            monitorHasCoveringWindow,
            topPanelHidden,
        });

        this._reconcileMicroCapsule({immediate: false});
    }

    syncFullscreenHoverReveal() {
        this._fullscreen.syncFullscreenHoverReveal();
    }

    revealFromEdgeHover() {
        this._fullscreen.revealFromEdgeHover();
    }

    toggleFromShortcut() {
        if (!this._hasLivePill())
            return;

        const result = this._fullscreen.toggleShortcut();
        if (result.handled)
            return;

        if (this._state.mode === 'expanded')
            this.setMode('compact');
        else
            this.setMode('expanded', {source: 'shortcut', focus: true});
    }

    applyVisibility() {
        if (!this._hasLivePill() || this._isUiGroupDisposed?.())
            return;
        this._fullscreen.applyVisibility();
    }

    _advanceOrDismissPush() {
        if (!this._hasLivePill() || this._state.mode !== 'push')
            return false;

        this.cancelPushTimer();
        if (this._pushQueue.length > 0 && this._settings.get_boolean('show-notification-banners')) {
            const nextItem = this._pushQueue.shift();
            this._presentPushNotification(nextItem);
            return true;
        }

        this.clearPushQueue();
        return this.setMode('compact');
    }

    dismissPushNotification() {
        return this._advanceOrDismissPush();
    }

    setExpanded(expanded) {
        this._cancelAllHoverTimers();
        this.setMode(expanded ? 'expanded' : 'compact', {source: 'manual'});
    }

    setEditMode(enabled) {
        if (!this._hasLivePill())
            return false;

        const nextEdit = Boolean(enabled && this._state.mode === 'expanded');
        if (this._state.editMode === nextEdit)
            return false;

        this._state.editMode = nextEdit;
        this._cancelAllHoverTimers();
        this._onEditModeChanged?.(nextEdit);
        this._onRelayout?.(true, 'resize');
        return true;
    }

    toggleEditMode() {
        if (!this._hasLivePill())
            return false;
        if (this._state.mode !== 'expanded')
            this.setMode('expanded', {source: 'manual'});
        return this.setEditMode(!this._state.editMode);
    }

    _presentPushNotification(item) {
        this._onPushNotificationSet?.(item);

        const revealingInFullscreen = this._fullscreen.revealForNotification();

        if (this._state.mode === 'push')
            this._onRelayout?.(true, 'resize');
        else
            this.setMode('push');

        if (revealingInFullscreen)
            this.applyVisibility();

        this.schedulePushDismiss(PUSH_AUTO_DISMISS_MS);
    }

    showPushNotification(item) {
        if (!item || !this._hasPushBannerView || !this._hasLivePill())
            return;
        if (!this._settings.get_boolean('show-notification-banners'))
            return;
        if (this._state.mode === 'expanded')
            return;

        if (this._state.mode === 'push') {
            if (this._pushQueue.length >= MAX_PUSH_QUEUE_LENGTH)
                this._pushQueue.shift();
            this._pushQueue.push(item);
            return;
        }

        this._presentPushNotification(item);
    }

    setMode(nextMode, {source = 'manual', focus = false} = {}) {
        this._cancelAllHoverTimers();
        if (!this._hasLivePill() || this._state.mode === nextMode)
            return false;

        const prevMode = this._state.mode;
        const prevMicro = this._state.isMicroCapsule;
        this._state.mode = nextMode;

        if (nextMode === 'compact') {
            this._state.microRevealed = Boolean(this._hasLivePill() && this._getPill().hover);
            this._state.isMicroCapsule = this.shouldBeMicroCapsule();
        } else {
            this._state.microRevealed = false;
            this._state.isMicroCapsule = false;
        }

        if (nextMode !== 'push') {
            this.cancelPushTimer();
            this.clearPushQueue();
        }

        let exitedEditMode = false;
        if (nextMode === 'expanded') {
            this._state.shrinkingFromExpanded = false;
            this._state.expandSource = source;
        } else {
            if (this._state.editMode) {
                this._state.editMode = false;
                exitedEditMode = true;
            }
            this._state.shrinkingFromExpanded = nextMode === 'compact' && prevMode === 'expanded';
            this._state.expandSource = null;
        }

        this._onModeChanged?.({
            prevMode,
            nextMode,
            prevMicro,
            isMicroCapsule: this._state.isMicroCapsule,
            source,
            focus,
            exitedEditMode,
        });

        if (nextMode === 'compact')
            this._fullscreen.scheduleRehideIfEligible(FULLSCREEN_REHIDE_DELAY_MS);

        return true;
    }

    clearShrinkingFromExpanded() {
        if (this._state.shrinkingFromExpanded)
            this._state.shrinkingFromExpanded = false;
    }

    handleShrinkingChanged(shrinking) {
        if (this._destroyed)
            return;

        if (!shrinking && this._state.shrinkingFromExpanded) {
            this._state.shrinkingFromExpanded = false;
            this._onSyncSurfaceRadius?.();
        }
        if (this._state.isShrinking === shrinking)
            return;
        this._state.isShrinking = shrinking;
        this._onSyncPillReactivity?.();
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._state.editMode = false;
        this._state.expandSource = null;
        this._state.isShrinking = false;
        this._state.shrinkingFromExpanded = false;
        this._fullscreen.destroy();
        this.cancelMicroCollapseTimer();
        this.cancelPushTimer();
        this.clearPushQueue();
        this._scope.dispose();
    }
}
