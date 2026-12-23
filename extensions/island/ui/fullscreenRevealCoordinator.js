/**
 * ui/fullscreenRevealCoordinator.js
 *
 * Single responsibility: coordinate Nomon Island's fullscreen hiding, top-edge
 * hover/push reveal, scoped stage pointer monitoring, rehide timers, and
 * balanced UnredirectInhibitor lifecycle.
 *
 * Extracted from IslandRevealController for SRP while preserving all GNOME 50
 * Wayland barrier, top-edge corridor, and direct-scanout unredirect invariants.
 */

import {FullscreenStateMachine} from '../logic/fullscreenPolicy.js';

export const FULLSCREEN_PEEK_GRACE_MS = 1800;
export const FULLSCREEN_REHIDE_DELAY_MS = 500;
export const CORRIDOR_WATCH_INTERVAL_MS = 250;

export class FullscreenRevealCoordinator {
    constructor(scope, settings, {
        geometry,
        unredirectInhibitor = null,
        scopedUnredirect = false,
        initialInOverview = false,
        corridorWatchIntervalMs = CORRIDOR_WATCH_INTERVAL_MS,
        rehideDelayMs = FULLSCREEN_REHIDE_DELAY_MS,
        hasLivePill = () => false,
        getPill = () => null,
        getStage = () => globalThis.global?.stage ?? null,
        getPointer = () => null,
        getEdgeSegment = () => null,
        getState = () => ({mode: 'compact', menuOpen: false, isMicroCapsule: false}),
        getGeometryState = () => ({}),
        isUiGroupDisposed = () => false,
        isObjectDisposed = () => false,
        motionEventType = 3,
        eventPropagate = false,
        onCancelAllHoverTimers = null,
        onCollapseToCompact = null,
        onClearShrinking = null,
        onSyncMicroCapsule = null,
        onFullscreenVisibilityChanged = null,
        onSyncEdgeSensor = null,
    } = {}) {
        this._scope = scope;
        this._settings = settings;
        this._geometry = geometry;
        this._unredirectInhibitor = unredirectInhibitor;
        this._corridorWatchIntervalMs = Math.max(10, Number(corridorWatchIntervalMs) || CORRIDOR_WATCH_INTERVAL_MS);
        this._rehideDelayMs = Math.max(10, Number(rehideDelayMs) || FULLSCREEN_REHIDE_DELAY_MS);
        this._hasLivePill = hasLivePill;
        this._getPill = getPill;
        this._getStage = getStage;
        this._getPointer = getPointer;
        this._getEdgeSegment = getEdgeSegment;
        this._getState = getState;
        this._getGeometryState = getGeometryState;
        this._isUiGroupDisposed = isUiGroupDisposed;
        this._isObjectDisposed = isObjectDisposed;
        this._motionEventType = motionEventType;
        this._eventPropagate = eventPropagate;

        this._onCancelAllHoverTimers = onCancelAllHoverTimers;
        this._onCollapseToCompact = onCollapseToCompact;
        this._onClearShrinking = onClearShrinking;
        this._onSyncMicroCapsule = onSyncMicroCapsule;
        this._onFullscreenVisibilityChanged = onFullscreenVisibilityChanged;
        this._onSyncEdgeSensor = onSyncEdgeSensor;

        this._fullscreenState = new FullscreenStateMachine({
            monitorInFullscreen: false,
            hideInFullscreen: Boolean(this._settings.get_boolean('hide-in-fullscreen')),
            inOverview: Boolean(initialInOverview),
            hoverRevealEnabled: Boolean(this._settings.get_boolean('fullscreen-hover-reveal')),
            legacyUnredirectPolicy: !scopedUnredirect,
        });

        this._hiddenForFullscreen = false;
        this._revealMonitorScope = null;
        this._fullscreenHideTimer = 0;
        this._corridorWatchTimer = 0;
        this._destroyed = false;
    }

    get fullscreenState() {
        return this._fullscreenState;
    }

    get hiddenForFullscreen() {
        return this._hiddenForFullscreen;
    }

    get hideTimer() {
        return this._fullscreenHideTimer;
    }

    cancelFullscreenHideTimer() {
        if (this._fullscreenHideTimer) {
            this._scope.removeSource(this._fullscreenHideTimer);
            this._fullscreenHideTimer = 0;
        }
    }

    _cancelCorridorWatchTimer() {
        if (this._corridorWatchTimer) {
            this._scope.removeSource(this._corridorWatchTimer);
            this._corridorWatchTimer = 0;
        }
    }

    _ensureCorridorWatchTimer() {
        if (this._corridorWatchTimer || !this._hasLivePill() || !this._fullscreenState.shouldMonitorPointer)
            return;

        this._corridorWatchTimer = this._scope.timeout(this._corridorWatchIntervalMs, () => {
            this._corridorWatchTimer = 0;
            if (!this._hasLivePill() || !this._fullscreenState.shouldMonitorPointer)
                return false;

            const pill = this._getPill();
            if (pill.hover)
                return false;

            const pointerHolding = this.isPointerHoldingReveal();
            if (pointerHolding) {
                this._ensureCorridorWatchTimer();
                return false;
            }

            if (!this._fullscreenHideTimer) {
                const {mode, menuOpen} = this._getState();
                if (this._fullscreenState.canRehide({
                    mode,
                    menuOpen,
                    pointerHolding: false,
                }))
                    this.scheduleFullscreenRehide(this._rehideDelayMs);
            }
            return false;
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
            state: this._getGeometryState(),
            edgeSegment: this._getEdgeSegment?.() ?? null,
            includeEdgeCorridor: true,
        });
    }

    handleCompactPointerLeave({pointerX = null, pointerY = null} = {}) {
        if (!this._hasLivePill())
            return;

        // St.Widget::leave-event is G_SIGNAL_RUN_LAST, so pill.hover is still
        // true inside this handler; ignore stale hover state and schedule
        // rehide even if the pointer is currently in the top-edge/top-margin
        // corridor so leaving the corridor over a focused Wayland client
        // (where global.stage::captured-event receives no MOTION) still rehides.
        const {mode, menuOpen} = this._getState();
        const pointerHolding = this.isPointerHoldingReveal({
            pointerX,
            pointerY,
            ignorePillHover: true,
        });
        if (this._fullscreenState.canRehide({
            mode,
            menuOpen,
            pointerHolding,
        }) || (pointerHolding && this._fullscreenState.canRehide({
            mode,
            menuOpen,
            pointerHolding: false,
        })))
            this.scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
    }

    scheduleRehideIfEligible(delayMs = FULLSCREEN_REHIDE_DELAY_MS) {
        const {mode, menuOpen} = this._getState();
        if (this._fullscreenState.canRehide({
            mode,
            menuOpen,
            pointerHolding: this.isPointerHoldingReveal(),
        }))
            this.scheduleFullscreenRehide(delayMs);
    }

    _disposeFullscreenPointerMonitor() {
        this._cancelCorridorWatchTimer();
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
                const pill = this._getPill();
                if (pill?.hover)
                    this._cancelCorridorWatchTimer();
                else
                    this._ensureCorridorWatchTimer();
            } else {
                this._cancelCorridorWatchTimer();
                if (!this._fullscreenHideTimer) {
                    const {mode, menuOpen} = this._getState();
                    if (this._fullscreenState.canRehide({
                        mode,
                        menuOpen,
                        pointerHolding: false,
                    }))
                        this.scheduleFullscreenRehide(this._rehideDelayMs);
                }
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
            const {mode, menuOpen} = this._getState();
            const pointerHolding = this.isPointerHoldingReveal();
            if (this._fullscreenState.rehide({
                mode,
                menuOpen,
                pointerHolding,
            })) {
                this.applyVisibility();
            } else if (pointerHolding && !pill.hover &&
                this._fullscreenState.canRehide({
                    mode,
                    menuOpen,
                    pointerHolding: false,
                })) {
                this.scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
            }
            return false;
        });
    }

    setOverview(inOverview) {
        const prevPhase = this._fullscreenState.phase;
        const snapshot = this._fullscreenState.setOverview(inOverview);
        if (prevPhase !== snapshot.phase) {
            this.cancelFullscreenHideTimer();
            this._cancelCorridorWatchTimer();
        }
        return snapshot;
    }

    setFullscreenState({
        monitorInFullscreen = false,
        hideInFullscreen = true,
        monitorHasCoveringWindow = undefined,
        topPanelHidden = undefined,
    } = {}) {
        if (!this._hasLivePill())
            return null;

        const prevPhase = this._fullscreenState.phase;
        const snapshot = this._fullscreenState.setFullscreenState({
            monitorInFullscreen,
            hideInFullscreen,
            hoverRevealEnabled: this._settings.get_boolean('fullscreen-hover-reveal'),
            monitorHasCoveringWindow,
            topPanelHidden,
        });
        if (!snapshot.isTransientReveal && prevPhase !== snapshot.phase)
            this.cancelFullscreenHideTimer();

        this.applyVisibility();
        return snapshot;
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
            return false;

        this._fullscreenState.setHoverRevealEnabled(
            this._settings.get_boolean('fullscreen-hover-reveal')
        );
        if (!this._fullscreenState.revealFromEdgeHover())
            return false;

        this._onCollapseToCompact?.();
        this._onSyncMicroCapsule?.({animate: false});
        this.applyVisibility();

        // If the pointer never moves into or leaves the hold corridor, tuck away
        // cleanly after a short grace window (cancelled immediately on corridor motion).
        this.scheduleFullscreenRehide(FULLSCREEN_PEEK_GRACE_MS);
        return true;
    }

    toggleShortcut() {
        const {mode} = this._getState();
        const result = this._fullscreenState.toggleShortcut({mode});
        if (!result.handled)
            return result;

        this.cancelFullscreenHideTimer();
        this._cancelCorridorWatchTimer();
        if (result.revealed) {
            this._onCollapseToCompact?.();
            this._onSyncMicroCapsule?.({animate: false});
        }
        this.applyVisibility();
        return result;
    }

    revealForNotification() {
        const revealingInFullscreen = this._fullscreenState.revealForNotification();
        this.cancelFullscreenHideTimer();
        return revealingInFullscreen;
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
            this._onCancelAllHoverTimers?.();

        let deferredUnredirectRelease = false;
        if (this._hiddenForFullscreen !== shouldHide) {
            this._hiddenForFullscreen = shouldHide;
            const {mode, isMicroCapsule} = this._getState();
            const collapsedOnHide = Boolean(shouldHide && mode !== 'compact');
            if (collapsedOnHide)
                this._onCollapseToCompact?.();
            if (shouldHide)
                this._onClearShrinking?.();

            const onHideComplete = shouldHide
                ? () => this._handleFullscreenHideComplete()
                : null;
            const handledDeferral = this._onFullscreenVisibilityChanged?.({
                shouldHide,
                collapsedOnHide,
                isMicroCapsule,
                onHideComplete,
            });
            if (shouldHide)
                this._onSyncMicroCapsule?.({animate: false});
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

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._disposeFullscreenPointerMonitor();
        this._unredirectInhibitor?.dispose?.();
        this.cancelFullscreenHideTimer();
        this._cancelCorridorWatchTimer();
    }
}
