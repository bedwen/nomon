/**
 * ui/islandRevealController.js
 *
 * Single responsibility: own Nomon Island's 3-mode view state ('compact' |
 * 'push' | 'expanded'), Edit Mode toggle, Micro-Capsule resting/expand/collapse
 * lifecycle, and fullscreen reveal/rehide state machine (FullscreenStateMachine,
 * balanced UnredirectInhibitor, scoped stage pointer monitor, and ResourceTracker
 * timers).
 *
 * Consolidates all mode, micro-capsule, and fullscreen state into a single
 * coherent state object and accepts runtime dependencies via constructor DI
 * so it can be unit-tested directly in GJS.
 */

import {
    FULLSCREEN_PHASES,
    FullscreenStateMachine,
    shouldRestInMicroCapsule,
} from '../logic/fullscreenPolicy.js';
import {MICRO_CAPSULE_COLLAPSE_DELAY_MS} from '../logic/pillStyleLogic.js';

export const FULLSCREEN_PEEK_GRACE_MS = 1800;
export const FULLSCREEN_REHIDE_DELAY_MS = 500;
export const PUSH_AUTO_DISMISS_MS = 4500;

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
        initialInOverview = false,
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
        this._unredirectInhibitor = unredirectInhibitor;
        this._hasMicroCapsuleView = Boolean(hasMicroCapsuleView);
        this._hasPushBannerView = Boolean(hasPushBannerView);
        this._getPill = getPill;
        this._getStage = getStage;
        this._getPointer = getPointer;
        this._getEdgeSegment = getEdgeSegment;
        this._isUiGroupDisposed = isUiGroupDisposed;
        this._isObjectDisposed = isObjectDisposed;
        this._motionEventType = motionEventType;
        this._eventPropagate = eventPropagate;

        this._onCancelHoverTimers = onCancelHoverTimers;
        this._onModeChanged = onModeChanged;
        this._onEditModeChanged = onEditModeChanged;
        this._onMicroCapsuleChanged = onMicroCapsuleChanged;
        this._onRelayout = onRelayout;
        this._onFullscreenVisibilityChanged = onFullscreenVisibilityChanged;
        this._onSyncEdgeSensor = onSyncEdgeSensor;
        this._onPushNotificationSet = onPushNotificationSet;
        this._onSyncSurfaceRadius = onSyncSurfaceRadius;
        this._onSyncPillReactivity = onSyncPillReactivity;

        const startInOverview = Boolean(initialInOverview);

        this._fullscreenState = new FullscreenStateMachine({
            monitorInFullscreen: false,
            hideInFullscreen: Boolean(this._settings.get_boolean('hide-in-fullscreen')),
            inOverview: startInOverview,
            hoverRevealEnabled: Boolean(this._settings.get_boolean('fullscreen-hover-reveal')),
        });

        this._state = {
            mode: 'compact',
            editMode: false,
            expandSource: null,
            hasActiveActivity: false,
            isRecording: false,
            inOverview: startInOverview,
            hiddenForFullscreen: false,
            menuOpen: false,
            isShrinking: false,
            shrinkingFromExpanded: false,
            microRevealed: false,
            isMicroCapsule: false,
            insetActive: false,
        };

        this._revealMonitorScope = null;
        this._microCollapseTimer = 0;
        this._fullscreenHideTimer = 0;
        this._pushDismissTimer = 0;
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
        return this._state.hiddenForFullscreen;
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

    get destroyed() {
        return this._destroyed;
    }

    get fullscreenState() {
        return this._fullscreenState;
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

    isMicroPillMode() {
        const settingEnabled = Boolean(
            this._hasMicroCapsuleView &&
            typeof this._settings.get_boolean === 'function' &&
            this._settings.get_boolean('micro-pill-mode')
        );
        if (!settingEnabled)
            return false;

        // While Nomon Inset is active outside fullscreen, show the full compact
        // pill above inset windows without mutating the user's micro-pill-mode
        // preference. In fullscreen (or when Inset is off), keep micro-capsule.
        if (this._state.insetActive && !this._fullscreenState.monitorInFullscreen)
            return false;

        return true;
    }

    setInsetActive(active) {
        const next = Boolean(active);
        if (this._state.insetActive === next)
            return;
        this._state.insetActive = next;
        this.syncMicroPillMode();
    }

    shouldBeMicroCapsule({ignoreReveal = false} = {}) {
        const pill = this._getPill?.();
        const pillHovered = Boolean(pill && !this._isObjectDisposed(pill) && pill.hover);
        return shouldRestInMicroCapsule({
            microPillMode: this.isMicroPillMode(),
            mode: this._state.mode,
            hovered: Boolean(
                !ignoreReveal &&
                (this._state.microRevealed || pillHovered)
            ),
            inOverview: this._state.inOverview,
            menuOpen: this._state.menuOpen,
            fullscreenPeek: this._fullscreenState.isRevealed,
            fullscreenNotificationReveal:
                this._fullscreenState.phase === FULLSCREEN_PHASES.REVEALED_NOTIFICATION,
            hiddenForFullscreen: this._state.hiddenForFullscreen,
        });
    }

    cancelMicroCollapseTimer() {
        if (this._microCollapseTimer) {
            this._scope.removeSource(this._microCollapseTimer);
            this._microCollapseTimer = 0;
        }
    }

    cancelFullscreenHideTimer() {
        if (this._fullscreenHideTimer) {
            this._scope.removeSource(this._fullscreenHideTimer);
            this._fullscreenHideTimer = 0;
        }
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

    isPointerHoldingReveal({pointerX = null, pointerY = null, ignorePillHover = false} = {}) {
        if (!this._hasLivePill())
            return false;
        const pill = this._getPill();
        if (!ignorePillHover && pointerX === null && pointerY === null && pill.hover)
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
            edgeSegment: this._getEdgeSegment?.() ?? null,
            includeEdgeCorridor: true,
        });
    }

    scheduleMicroCollapse(delayMs = MICRO_CAPSULE_COLLAPSE_DELAY_MS) {
        this.cancelMicroCollapseTimer();
        if (!this._hasLivePill() || !this.isMicroPillMode() || this._fullscreenState.isRevealed)
            return;

        this._microCollapseTimer = this._scope.timeout(delayMs, () => {
            this._microCollapseTimer = 0;
            if (!this._hasLivePill() || this._getPill().hover || this._fullscreenState.isRevealed)
                return false;
            if (this.isPointerInPillOrTopMargin()) {
                this.scheduleMicroCollapse(delayMs);
                return false;
            }
            this._state.microRevealed = false;
            this.syncMicroCapsuleState({animate: true, kind: 'collapse'});
            return false;
        });
    }

    syncMicroCapsuleState({animate = true, kind = null} = {}) {
        if (!this._hasLivePill())
            return false;

        const nextMicro = this.shouldBeMicroCapsule();
        if (this._state.isMicroCapsule === nextMicro)
            return false;

        this._state.isMicroCapsule = nextMicro;
        if (this._state.mode === 'compact') {
            this._onMicroCapsuleChanged?.({
                isMicroCapsule: nextMicro,
                animate: Boolean(animate && !this._state.hiddenForFullscreen),
                kind: kind ?? (nextMicro ? 'collapse' : 'expand'),
            });
        }

        return true;
    }

    syncMicroPillMode() {
        if (!this._hasLivePill())
            return;

        if (!this.isMicroPillMode()) {
            this.cancelMicroCollapseTimer();
            this._state.microRevealed = false;
        } else if (!this._getPill().hover) {
            this._state.microRevealed = false;
        }

        if (!this.syncMicroCapsuleState({animate: true}))
            this._onRelayout?.(true, 'resize');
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

        // St.Widget::leave-event is G_SIGNAL_RUN_LAST, so pill.hover is still
        // true inside this handler; ignore stale hover state and schedule
        // rehide even if the pointer is currently in the top-edge/top-margin
        // corridor so leaving the corridor over a focused Wayland client
        // (where global.stage::captured-event receives no MOTION) still rehides.
        const pointerHolding = this.isPointerHoldingReveal({
            pointerX,
            pointerY,
            ignorePillHover: true,
        });
        if (this._fullscreenState.canRehide({
            mode: this._state.mode,
            menuOpen: this._state.menuOpen,
            pointerHolding,
        }) || (pointerHolding && this._fullscreenState.canRehide({
            mode: this._state.mode,
            menuOpen: this._state.menuOpen,
            pointerHolding: false,
        })))
            this.scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
    }

    scheduleRehideIfEligible(delayMs = FULLSCREEN_REHIDE_DELAY_MS) {
        if (this._fullscreenState.canRehide({
            mode: this._state.mode,
            menuOpen: this._state.menuOpen,
            pointerHolding: this.isPointerHoldingReveal(),
        }))
            this.scheduleFullscreenRehide(delayMs);
    }

    _disposeFullscreenPointerMonitor() {
        if (this._revealMonitorScope) {
            this._revealMonitorScope.dispose();
            this._revealMonitorScope = null;
        }
    }

    _syncFullscreenPointerMonitor() {
        const stage = this._getStage?.();
        const shouldMonitor = Boolean(
            this._hasLivePill() &&
            !this._isObjectDisposed(stage) &&
            this._fullscreenState.shouldMonitorPointer
        );
        if (!shouldMonitor) {
            this._disposeFullscreenPointerMonitor();
            return;
        }
        if (this._revealMonitorScope)
            return;

        this._revealMonitorScope = this._scope.createScope();
        this._revealMonitorScope.connect(stage, 'captured-event', (_actor, event) => {
            if (!this._hasLivePill() || !this._fullscreenState.shouldMonitorPointer)
                return this._eventPropagate;
            if (event.type() !== this._motionEventType)
                return this._eventPropagate;

            const [px, py] = event.get_coords();
            if (this.isPointerHoldingReveal({pointerX: px, pointerY: py})) {
                this.cancelFullscreenHideTimer();
            } else if (!this._fullscreenHideTimer &&
                this._fullscreenState.canRehide({
                    mode: this._state.mode,
                    menuOpen: this._state.menuOpen,
                    pointerHolding: false,
                })) {
                this.scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
            }

            return this._eventPropagate;
        });
    }

    scheduleFullscreenRehide(delayMs) {
        this.cancelFullscreenHideTimer();
        this._fullscreenHideTimer = this._scope.timeout(delayMs, () => {
            this._fullscreenHideTimer = 0;
            if (!this._hasLivePill())
                return false;

            const pill = this._getPill();
            const pointerHolding = this.isPointerHoldingReveal();
            if (this._fullscreenState.rehide({
                mode: this._state.mode,
                menuOpen: this._state.menuOpen,
                pointerHolding,
            })) {
                this.applyVisibility();
            } else if (pointerHolding && !pill.hover &&
                this._fullscreenState.canRehide({
                    mode: this._state.mode,
                    menuOpen: this._state.menuOpen,
                    pointerHolding: false,
                })) {
                this.scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
            }
            return false;
        });
    }

    schedulePushDismiss(delayMs = PUSH_AUTO_DISMISS_MS) {
        this.cancelPushTimer();
        this._pushDismissTimer = this._scope.timeout(delayMs, () => {
            this._pushDismissTimer = 0;
            if (this._hasLivePill() && this._state.mode === 'push' && !this._getPill().hover)
                this.setMode('compact');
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
            this.syncMicroCapsuleState({animate: true, kind: 'expand'});
            return;
        }

        if (this._state.mode === 'compact' &&
            this.isMicroPillMode() &&
            !this._getPill().hover &&
            !this._fullscreenState.isRevealed)
            this.scheduleMicroCollapse();

        if (this._fullscreenState.canRehide({
            mode: this._state.mode,
            menuOpen: false,
            pointerHolding: this.isPointerHoldingReveal(),
        }))
            this.scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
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

        const wasHidden = this._state.hiddenForFullscreen;
        this._state.inOverview = inOverview;
        if (!inOverview)
            this._state.microRevealed = Boolean(this._getPill().hover);

        const prevPhase = this._fullscreenState.phase;
        const snapshot = this._fullscreenState.setOverview(inOverview);
        if (prevPhase !== snapshot.phase)
            this.cancelFullscreenHideTimer();

        if (!this.syncMicroCapsuleState({animate: !wasHidden, kind: 'overview'}))
            this._onRelayout?.(!wasHidden, 'overview');
        this.applyVisibility();
    }

    setFullscreenState({monitorInFullscreen = false, hideInFullscreen = true} = {}) {
        if (!this._hasLivePill())
            return;

        const prevPhase = this._fullscreenState.phase;
        const snapshot = this._fullscreenState.setFullscreenState({
            monitorInFullscreen,
            hideInFullscreen,
            hoverRevealEnabled: this._settings.get_boolean('fullscreen-hover-reveal'),
        });
        if (!snapshot.isTransientReveal && prevPhase !== snapshot.phase)
            this.cancelFullscreenHideTimer();

        this.applyVisibility();
        if (!snapshot.effectiveFullscreenHiding && !this._state.hiddenForFullscreen)
            this.syncMicroCapsuleState({animate: true});
    }

    syncFullscreenHoverReveal() {
        if (!this._hasLivePill())
            return;

        const prevPhase = this._fullscreenState.phase;
        const snapshot = this._fullscreenState.setHoverRevealEnabled(
            this._settings.get_boolean('fullscreen-hover-reveal')
        );
        if (!snapshot.isTransientReveal && prevPhase !== snapshot.phase)
            this.cancelFullscreenHideTimer();

        this.applyVisibility();
    }

    revealFromEdgeHover() {
        if (!this._hasLivePill())
            return;

        this._fullscreenState.setHoverRevealEnabled(
            this._settings.get_boolean('fullscreen-hover-reveal')
        );
        if (!this._fullscreenState.revealFromEdgeHover())
            return;

        this.setMode('compact');
        this.syncMicroCapsuleState({animate: false});
        this.applyVisibility();

        // If the pointer never moves into or leaves the hold corridor, tuck away
        // cleanly after a short grace window (cancelled immediately on corridor motion).
        this.scheduleFullscreenRehide(FULLSCREEN_PEEK_GRACE_MS);
    }

    toggleFromShortcut() {
        if (!this._hasLivePill())
            return;

        const result = this._fullscreenState.toggleShortcut();
        if (result.handled) {
            this.cancelFullscreenHideTimer();
            if (result.revealed) {
                this.setMode('compact');
                this.syncMicroCapsuleState({animate: false});
            }
            this.applyVisibility();
            return;
        }

        if (this._state.mode === 'expanded')
            this.setMode('compact');
        else
            this.setMode('expanded', {source: 'shortcut', focus: true});
    }

    _handleFullscreenHideComplete() {
        if (this._destroyed)
            return;

        const {shouldHide, shouldInhibitUnredirect} = this._fullscreenState.getSnapshot();
        if (shouldHide && !shouldInhibitUnredirect)
            this._unredirectInhibitor?.setInhibited?.(false);
    }

    applyVisibility() {
        if (!this._hasLivePill() || this._isUiGroupDisposed?.())
            return;

        const {shouldHide, shouldInhibitUnredirect} = this._fullscreenState.getSnapshot();
        if (shouldHide)
            this._cancelAllHoverTimers();

        let deferredUnredirectRelease = false;
        if (this._state.hiddenForFullscreen !== shouldHide) {
            this._state.hiddenForFullscreen = shouldHide;
            const collapsedOnHide = Boolean(shouldHide && this._state.mode !== 'compact');
            if (collapsedOnHide)
                this.setMode('compact');
            if (shouldHide) {
                this.clearShrinkingFromExpanded();
                this._state.isShrinking = false;
            }

            const onHideComplete = shouldHide
                ? () => this._handleFullscreenHideComplete()
                : null;
            const handledDeferral = this._onFullscreenVisibilityChanged?.({
                shouldHide,
                collapsedOnHide,
                isMicroCapsule: this._state.isMicroCapsule,
                onHideComplete,
            });
            deferredUnredirectRelease = Boolean(
                shouldHide &&
                !shouldInhibitUnredirect &&
                handledDeferral === true
            );
        }

        if (shouldInhibitUnredirect || !deferredUnredirectRelease)
            this._unredirectInhibitor?.setInhibited?.(shouldInhibitUnredirect);
        this._syncFullscreenPointerMonitor();
        this._onSyncEdgeSensor?.();
    }

    dismissPushNotification() {
        if (!this._hasLivePill() || this._state.mode !== 'push')
            return false;

        this.cancelPushTimer();
        return this.setMode('compact');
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

    showPushNotification(item) {
        if (!this._hasPushBannerView || !this._hasLivePill())
            return;
        if (!this._settings.get_boolean('show-notification-banners'))
            return;

        this._onPushNotificationSet?.(item);

        if (this._state.mode === 'expanded')
            return;

        const revealingInFullscreen = this._fullscreenState.revealForNotification();

        this.cancelFullscreenHideTimer();

        if (this._state.mode === 'push')
            this._onRelayout?.(true, 'resize');
        else
            this.setMode('push');

        if (revealingInFullscreen)
            this.applyVisibility();

        this.schedulePushDismiss(PUSH_AUTO_DISMISS_MS);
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

        if (nextMode !== 'push')
            this.cancelPushTimer();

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

        if (nextMode === 'compact' && this._fullscreenState.canRehide({
            mode: this._state.mode,
            menuOpen: this._state.menuOpen,
            pointerHolding: this.isPointerHoldingReveal(),
        }))
            this.scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);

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
        this._disposeFullscreenPointerMonitor();
        this._unredirectInhibitor?.dispose?.();
        this.cancelMicroCollapseTimer();
        this.cancelFullscreenHideTimer();
        this.cancelPushTimer();
        this._scope.dispose();
    }
}
