/**
 * ui/islandInteractionController.js
 *
 * Single responsibility: manage pointer clicks, hover enter/leave timers,
 * scroll-wheel workspace switching / volume adjustment, modal-dismiss outside
 * click & Escape handling, and keyboard focus capture/restoration for Nomon
 * Island.
 *
 * Tracks all signals, child scopes, and timers via ResourceTracker and guards
 * every callback/cleanup with isObjectDisposed(). Accepts runtime dependencies
 * via constructor DI so it can be unit-tested directly in GJS.
 */

import {
    canHoverExpand,
    classifyExpandedDismissEvent,
} from '../logic/fullscreenPolicy.js';
import {
    DEFAULT_VOLUME_SCROLL_STEP,
    WorkspaceScrollController,
    resolveVolumeScrollDelta,
} from '../logic/workspaceLogic.js';

export const HOVER_OPEN_DELAY_MS = 160;
export const HOVER_CLOSE_DELAY_MS = 320;
export const PUSH_LEAVE_DISMISS_MS = 1800;
const VOLUME_SMOOTH_COOLDOWN_MS = 40;

const DEFAULT_CLUTTER = Object.freeze({
    EVENT_PROPAGATE: false,
    EVENT_STOP: true,
    KEY_Escape: 65307,
    KEY_Tab: 65289,
    KEY_ISO_Left_Tab: 65056,
    ModifierType: Object.freeze({
        SHIFT_MASK: 1,
    }),
    EventType: Object.freeze({
        KEY_PRESS: 1,
        BUTTON_PRESS: 2,
        MOTION: 3,
        TOUCH_BEGIN: 4,
    }),
    ScrollDirection: Object.freeze({
        UP: 0,
        DOWN: 1,
        LEFT: 2,
        RIGHT: 3,
        SMOOTH: 4,
    }),
});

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

export class IslandInteractionController {
    constructor(tracker, settings, {
        reveal,
        getPill = () => null,
        compactClickActor = null,
        isInteractiveCompactActor = null,
        microCapsuleActor = null,
        onVolumeStep = null,
        onWorkspaceStep = null,
        isInteractionActive = null,
        getFocusContainer = null,
        tabDirections = {forward: 0, backward: 1},
        getStage = () => globalThis.global?.stage ?? null,
        pushModal = null,
        popModal = null,
        createClickGesture = null,
        isObjectDisposed = defaultIsObjectDisposed,
        clutter = DEFAULT_CLUTTER,
        popupActionMode = 0,
    } = {}) {
        this._scope = tracker.createScope();
        this._settings = settings;
        this._reveal = reveal;
        this._getPill = getPill;
        this._compactClickActor = compactClickActor;
        this._isInteractiveCompactActor = isInteractiveCompactActor;
        this._microCapsuleActor = microCapsuleActor;
        this._onVolumeStep = onVolumeStep;
        this._onWorkspaceStep = onWorkspaceStep;
        this._isInteractionActive = isInteractionActive;
        this._getFocusContainer = getFocusContainer;
        this._tabDirections = tabDirections;
        this._getStage = getStage;
        this._pushModal = pushModal;
        this._popModal = popModal;
        this._createClickGesture = createClickGesture;
        this._isObjectDisposed = isObjectDisposed;
        this._clutter = clutter;
        this._popupActionMode = popupActionMode;

        this._workspaceScroll = new WorkspaceScrollController();
        this._volumeScroll = new WorkspaceScrollController({
            allowHorizontal: false,
            cooldownMs: VOLUME_SMOOTH_COOLDOWN_MS,
        });

        this._suppressCompactClick = false;
        this._expandedScope = null;
        this._pushScope = null;
        this._modalGrab = null;
        this._previousKeyFocus = null;
        this._hoverOpenTimer = 0;
        this._hoverCloseTimer = 0;
        this._destroyed = false;

        this._bindInteractions();

        this._scope.addCleanup(() => {
            this.destroy();
        });
    }

    get destroyed() {
        return this._destroyed;
    }

    _isActorAlive(actor) {
        return Boolean(actor) && !this._isObjectDisposed(actor);
    }

    _hasLivePill() {
        return !this._destroyed && this._isActorAlive(this._getPill?.());
    }

    _bindInteractions() {
        const pill = this._getPill?.();
        if (this._isActorAlive(pill)) {
            this._scope.connect(pill, 'enter-event', () => this._handleEnterEvent());
            this._scope.connect(pill, 'leave-event', (_actor, event) => this._handleLeaveEvent(event));
            this._scope.connect(pill, 'scroll-event', (_actor, event) => this._handleScrollEvent(event));
        }

        // Track pointer presses on compact interactive buttons via public
        // stage.get_event_actor() so clicking quick icons (workspace, mute,
        // DND, settings, screenshot) never competes with tap-to-expand.
        if (this._isActorAlive(this._compactClickActor)) {
            this._scope.connect(this._compactClickActor, 'captured-event', (_actor, event) => {
                if (this._reveal.mode !== 'compact' && this._reveal.mode !== 'push')
                    return this._clutter.EVENT_PROPAGATE;
                const eventType = event.type();
                if (eventType === this._clutter.EventType.BUTTON_PRESS ||
                    eventType === this._clutter.EventType.TOUCH_BEGIN) {
                    const stage = this._getStage?.();
                    const target = typeof stage?.get_event_actor === 'function'
                        ? stage.get_event_actor(event)
                        : (event.get_source?.() ?? null);
                    this._suppressCompactClick = Boolean(
                        this._isInteractiveCompactActor?.(target)
                    );
                }
                return this._clutter.EVENT_PROPAGATE;
            });

            // Only passive info items and pill background handle "tap to expand";
            // interactive children therefore never compete with it.
            const compactClick = this._createClickGesture?.();
            if (compactClick) {
                this._scope.connect(compactClick, 'recognize', () => {
                    if (this._suppressCompactClick) {
                        this._suppressCompactClick = false;
                        return;
                    }
                    if (this._reveal.mode !== 'compact' && this._reveal.mode !== 'push')
                        return;
                    this.cancelHoverTimers();
                    if (this._reveal.mode === 'push') {
                        this._reveal.clearPushQueue?.();
                        this._reveal.cancelPushTimer?.();
                    }
                    this._reveal.setMode('expanded', {source: 'click'});
                });
                this._compactClickActor.add_action?.(compactClick);
            }
        }

        if (this._isActorAlive(this._microCapsuleActor)) {
            const microClick = this._createClickGesture?.();
            if (microClick) {
                this._scope.connect(microClick, 'recognize', () => {
                    if (this._reveal.mode !== 'compact')
                        return;
                    this.cancelHoverTimers();
                    this._reveal.setMode('expanded', {source: 'click'});
                });
                this._microCapsuleActor.add_action?.(microClick);
            }
        }
    }

    _canHoverExpandNow() {
        return canHoverExpand({
            expandOnHover: this._settings.get_boolean('expand-on-hover'),
            destroyed: this._destroyed,
            hiddenForFullscreen: this._reveal.hiddenForFullscreen,
            inFullscreen: this._reveal.fullscreenState.effectiveFullscreenHiding,
            fullscreenPeek: this._reveal.fullscreenState.isRevealed,
            inOverview: this._reveal.inOverview,
            mode: this._reveal.mode,
            microPillMode: this._reveal.isMicroPillMode(),
            shrinkingFromExpanded: this._reveal.shrinkingFromExpanded,
            shelfDragActive: Boolean(this._reveal.shelfDragActive),
        });
    }

    _handleEnterEvent() {
        this.cancelHoverTimers();
        this._reveal.cancelFullscreenHideTimer();

        if (this._reveal.mode === 'push') {
            this._reveal.cancelPushTimer();
            return this._clutter.EVENT_PROPAGATE;
        }

        this._reveal.revealMicroCapsuleOnHover();

        if (!this._canHoverExpandNow())
            return this._clutter.EVENT_PROPAGATE;

        this._hoverOpenTimer = this._scope.timeout(HOVER_OPEN_DELAY_MS, () => {
            this._hoverOpenTimer = 0;
            if (this._canHoverExpandNow())
                this._reveal.setMode('expanded', {source: 'hover'});
            return false;
        });
        return this._clutter.EVENT_PROPAGATE;
    }

    _handleLeaveEvent(event) {
        this.cancelHoverTimers();

        if (this._reveal.mode === 'push') {
            this._reveal.schedulePushDismiss(PUSH_LEAVE_DISMISS_MS);
            return this._clutter.EVENT_PROPAGATE;
        }

        if (this._reveal.mode === 'expanded') {
            const shouldAutoCollapse =
                !this._reveal.editMode &&
                !this._isInteractionActive?.() &&
                this._reveal.expandSource === 'hover' &&
                this._settings.get_boolean('expand-on-hover');
            if (shouldAutoCollapse) {
                this._hoverCloseTimer = this._scope.timeout(HOVER_CLOSE_DELAY_MS, () => {
                    this._hoverCloseTimer = 0;
                    if (this._hasLivePill() &&
                        !this._getPill().hover &&
                        !this._reveal.editMode &&
                        !this._isInteractionActive?.() &&
                        this._reveal.mode === 'expanded' &&
                        this._reveal.expandSource === 'hover' &&
                        this._settings.get_boolean('expand-on-hover')) {
                        this._reveal.setMode('compact');
                        this._reveal.scheduleRehideIfEligible();
                    }
                    return false;
                });
            }
            return this._clutter.EVENT_PROPAGATE;
        }

        let pointerX = null;
        let pointerY = null;
        if (typeof event?.get_coords === 'function') {
            const [ex, ey] = event.get_coords();
            if (Number.isFinite(ex) && Number.isFinite(ey)) {
                pointerX = ex;
                pointerY = ey;
            }
        }
        this._reveal.handleCompactPointerLeave({pointerX, pointerY});
        return this._clutter.EVENT_PROPAGATE;
    }

    // Mouse wheel or touchpad scroll over the compact pill switches
    // workspaces when enabled; otherwise it adjusts system volume directly.
    // Expanded and push modes always propagate so child controls scroll cleanly.
    _handleScrollEvent(event) {
        if (this._reveal.mode !== 'compact')
            return this._clutter.EVENT_PROPAGATE;

        if (this._settings.get_boolean('workspace-scroll-switch')) {
            this.cancelHoverTimers();
            if (this._reveal.fullscreenState.isTransientReveal)
                this._reveal.cancelFullscreenHideTimer();
            const step = this._workspaceScroll.handleScrollEvent(event, this._clutter.ScrollDirection);
            if (step !== 0)
                this._onWorkspaceStep?.(step);
            return this._clutter.EVENT_STOP;
        }

        if (typeof event.is_pointer_emulated === 'function' && event.is_pointer_emulated())
            return this._clutter.EVENT_STOP;

        const dir = event.get_scroll_direction();
        if (dir !== this._clutter.ScrollDirection.UP &&
            dir !== this._clutter.ScrollDirection.DOWN &&
            dir !== this._clutter.ScrollDirection.SMOOTH)
            return this._clutter.EVENT_PROPAGATE;

        this.cancelHoverTimers();
        const delta = resolveVolumeScrollDelta(
            this._volumeScroll,
            event,
            this._clutter.ScrollDirection,
            DEFAULT_VOLUME_SCROLL_STEP
        );
        if (delta !== 0)
            this._onVolumeStep?.(delta);
        return this._clutter.EVENT_STOP;
    }

    cancelHoverTimers() {
        if (this._hoverOpenTimer) {
            this._scope.removeSource(this._hoverOpenTimer);
            this._hoverOpenTimer = 0;
        }
        if (this._hoverCloseTimer) {
            this._scope.removeSource(this._hoverCloseTimer);
            this._hoverCloseTimer = 0;
        }
        this._reveal?.cancelMicroCollapseTimer?.();
    }

    resetScrollControllers() {
        this._workspaceScroll.reset();
        this._volumeScroll.reset();
    }

    isActorInsidePill(actor) {
        const pill = this._getPill?.();
        return Boolean(
            this._isActorAlive(actor) &&
            this._hasLivePill() &&
            (actor === pill || pill.contains?.(actor))
        );
    }

    capturePreviousFocus() {
        const stage = this._getStage?.();
        this._previousKeyFocus = !this._isObjectDisposed(stage)
            ? (stage.get_key_focus?.() ?? null)
            : null;
    }

    enterExpandedDismissScope({focus = false, onFocusDefault = null} = {}) {
        this.exitExpandedDismissScope();
        this._expandedScope = this._scope.createScope();

        const pill = this._getPill?.();
        const stage = this._getStage?.();
        let captureTarget = stage;
        if (typeof this._pushModal === 'function' && this._isActorAlive(pill)) {
            try {
                this._modalGrab = this._pushModal(pill, {
                    actionMode: this._popupActionMode,
                });
                captureTarget = pill;
            } catch {
                this._modalGrab = null;
                captureTarget = stage;
            }
        }

        if (this._isActorAlive(captureTarget)) {
            this._expandedScope.connect(captureTarget, 'captured-event', (_actor, event) => {
                if (this._destroyed || this._reveal.mode !== 'expanded' || !this._hasLivePill())
                    return this._clutter.EVENT_PROPAGATE;

                const eventType = event.type();
                const keySymbol = eventType === this._clutter.EventType.KEY_PRESS
                    ? event.get_key_symbol()
                    : null;

                if (eventType === this._clutter.EventType.KEY_PRESS &&
                    (keySymbol === this._clutter.KEY_Tab || keySymbol === this._clutter.KEY_ISO_Left_Tab)) {
                    const container = this._getFocusContainer?.() ?? this._getPill?.();
                    if (this._isActorAlive(container) && typeof container.navigate_focus === 'function') {
                        const shiftMask = this._clutter.ModifierType?.SHIFT_MASK ?? 1;
                        const backward = keySymbol === this._clutter.KEY_ISO_Left_Tab ||
                            Boolean((event.get_state?.() ?? 0) & shiftMask);
                        const direction = backward
                            ? this._tabDirections.backward
                            : this._tabDirections.forward;
                        const currentStage = this._getStage?.();
                        const currentFocus = !this._isObjectDisposed(currentStage)
                            ? (currentStage.get_key_focus?.() ?? null)
                            : null;
                        const from = this._isActorAlive(currentFocus) &&
                            (currentFocus === container || container.contains?.(currentFocus))
                            ? currentFocus
                            : null;
                        container.navigate_focus(from, direction, true);
                        return this._clutter.EVENT_STOP;
                    }
                }

                if (eventType === this._clutter.EventType.KEY_PRESS &&
                    keySymbol === this._clutter.KEY_Escape &&
                    this._reveal.editMode) {
                    this._reveal.setEditMode(false);
                    return this._clutter.EVENT_STOP;
                }

                let targetInsidePill = false;
                if (eventType === this._clutter.EventType.BUTTON_PRESS ||
                    eventType === this._clutter.EventType.TOUCH_BEGIN) {
                    const currentStage = this._getStage?.();
                    const target = typeof currentStage?.get_event_actor === 'function'
                        ? currentStage.get_event_actor(event)
                        : (event.get_source?.() ?? null);
                    targetInsidePill = this.isActorInsidePill(target);
                }

                const action = classifyExpandedDismissEvent({
                    eventType,
                    keySymbol,
                    targetInsidePill,
                    types: this._clutter.EventType,
                    escapeKey: this._clutter.KEY_Escape,
                });
                if (action === 'collapse-stop') {
                    this._reveal.setMode('compact');
                    return this._clutter.EVENT_STOP;
                }

                return this._clutter.EVENT_PROPAGATE;
            });
        }

        if (focus && typeof onFocusDefault === 'function') {
            this._expandedScope.idle(() => {
                if (!this._destroyed && this._reveal.mode === 'expanded')
                    onFocusDefault();
                return false;
            });
        }
    }

    exitExpandedDismissScope() {
        if (this._expandedScope) {
            this._expandedScope.dispose();
            this._expandedScope = null;
        }

        const grab = this._modalGrab;
        this._modalGrab = null;
        if (grab && typeof this._popModal === 'function') {
            try {
                this._popModal(grab);
            } catch {
                // Modal grab already popped
            }
        }
    }

    restoreFocusAfterCollapse() {
        const previous = this._previousKeyFocus;
        this._previousKeyFocus = null;

        const stage = this._getStage?.();
        if (!this._hasLivePill() || this._isObjectDisposed(stage))
            return;

        const pill = this._getPill();
        const currentFocus = stage.get_key_focus?.();
        const focusInsidePill = Boolean(
            this._isActorAlive(currentFocus) &&
            (currentFocus === pill || pill.contains?.(currentFocus))
        );
        if (!focusInsidePill)
            return;

        if (this._isActorAlive(previous) && previous !== pill && !pill.contains?.(previous)) {
            try {
                if (previous.mapped && previous.can_focus) {
                    previous.grab_key_focus();
                    return;
                }
            } catch {
                // Previous focus actor already destroyed
            }
        }

        try {
            stage.set_key_focus?.(null);
        } catch {
            // Stage unavailable
        }
    }

    enterPushDismissScope() {
        this.exitPushDismissScope();
        const stage = this._getStage?.();
        if (!this._isActorAlive(stage))
            return;

        this._pushScope = this._scope.createScope();
        this._pushScope.connect(stage, 'captured-event', (_actor, event) => {
            if (this._destroyed || this._reveal.mode !== 'push' || !this._hasLivePill())
                return this._clutter.EVENT_PROPAGATE;

            if (event.type() === this._clutter.EventType.KEY_PRESS &&
                event.get_key_symbol() === this._clutter.KEY_Escape) {
                this._reveal.dismissPushNotification?.();
                return this._clutter.EVENT_STOP;
            }
            return this._clutter.EVENT_PROPAGATE;
        });
    }

    exitPushDismissScope() {
        if (this._pushScope) {
            this._pushScope.dispose();
            this._pushScope = null;
        }
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._suppressCompactClick = false;
        this._previousKeyFocus = null;
        this.exitExpandedDismissScope();
        this.exitPushDismissScope();
        this.cancelHoverTimers();
        this._scope.dispose();
    }
}
