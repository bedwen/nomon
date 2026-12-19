/**
 * ui/islandShell.js
 *
 * Thin orchestrator for the floating Nomon Island container.
 * Owns the Clutter/St container hierarchy, chrome registration
 * (affectsStruts: false, trackFullscreen: false), actor disposal wiring,
 * and theme-context listeners while delegating:
 * - Multi-monitor & scale-factor layout geometry -> IslandGeometryCalculator
 * - Pointer, scroll, modal-dismiss & focus handling -> IslandInteractionController
 * - 3-mode, micro-capsule & fullscreen reveal state -> IslandRevealController
 * - Transitions -> injected IslandAnimator
 * - Rendering -> injected view components
 * - Top-edge sensing -> injected edgeBarrier
 */

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {CHROME_OPTIONS, IslandGeometryCalculator} from './islandGeometry.js';
import {IslandInteractionController} from './islandInteractionController.js';
import {IslandRevealController} from './islandRevealController.js';
import {getScaleFactor, isActorAlive, measurePreferredHeight} from './viewUtils.js';

export class IslandShell {
    constructor(tracker, settings, {
        animator,
        compactView,
        microCapsuleView = null,
        expandedView,
        pushBannerView,
        edgeBarrier,
        unredirectInhibitor = null,
        onVolumeStep,
        onWorkspaceStep,
        onVisibilityChanged,
    }) {
        this._tracker = tracker;
        this._settings = settings;
        this._animator = animator;
        this._compactView = compactView;
        this._microCapsuleView = microCapsuleView;
        this._expandedView = expandedView;
        this._pushBannerView = pushBannerView;
        this._edgeBarrier = edgeBarrier;
        this._onVisibilityChanged = onVisibilityChanged;
        this._destroyed = false;

        this._pill = null;
        this._surface = null;
        this._contentBox = null;
        this._compactStack = null;
        this._menuAnchor = null;
        this._interactions = null;

        this._geometry = new IslandGeometryCalculator(settings, {
            compactView,
            microCapsuleView,
            expandedView,
            pushBannerView,
            getPrimaryMonitor: () => Main.layoutManager.primaryMonitor,
            getScaleFactor: () => getScaleFactor(this._pill),
            isActorAlive,
            measurePreferredHeight,
        });

        this._reveal = new IslandRevealController(tracker, settings, {
            geometry: this._geometry,
            unredirectInhibitor,
            initialInOverview: Boolean(Main.overview?.visible),
            hasMicroCapsuleView: Boolean(microCapsuleView),
            hasPushBannerView: Boolean(pushBannerView),
            getPill: () => this._pill,
            getStage: () => global.stage,
            getPointer: () => (typeof global.get_pointer === 'function' ? global.get_pointer() : null),
            getEdgeSegment: () => this._edgeBarrier?.getSegment?.() ?? null,
            isUiGroupDisposed: () => isObjectDisposed(Main.layoutManager?.uiGroup),
            isObjectDisposed,
            motionEventType: Clutter.EventType.MOTION,
            eventPropagate: Clutter.EVENT_PROPAGATE,
            onCancelHoverTimers: () => this._interactions?.cancelHoverTimers(),
            onModeChanged: info => this._handleModeChanged(info),
            onEditModeChanged: enabled => this._expandedView?.setEditMode?.(enabled),
            onMicroCapsuleChanged: info => this._handleMicroCapsuleChanged(info),
            onRelayout: (animate, kind) => this.relayout(animate, kind),
            onFullscreenVisibilityChanged: info => this._handleFullscreenVisibilityChanged(info),
            onSyncEdgeSensor: () => this._syncEdgeSensor(),
            onPushNotificationSet: item => this._pushBannerView?.setNotification?.(item),
            onSyncSurfaceRadius: () => this._syncSurfaceRadius(this._geometry.lastGeometry),
            onSyncPillReactivity: () => this._syncPillReactivity(),
        });

        this._geometry.syncCompactViewStyle();
        this._geometry.syncMicroCapsuleStyle();
        const initialGeometry = this._computeTargetGeometry();
        this._geometry.initRelayoutCache(initialGeometry);
        const fallback = this._geometry.computeFallbackDimensions();
        const initialWidth = initialGeometry?.width ?? fallback.width;
        const initialHeight = initialGeometry?.height ?? fallback.height;

        // Outer chrome container owns hit-testing, layout bounds, press feedback,
        // and fullscreen slide transforms. Always initialized with positive size
        // before addChrome so Clutter/Pixman never sees a 0x0 chrome region.
        this._pill = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            track_hover: true,
            width: initialWidth,
            height: initialHeight,
            visible: Boolean(initialGeometry),
        });
        this._pill.set_pivot_point(0.5, 0.0);
        if (initialGeometry)
            this._pill.set_position(initialGeometry.x, initialGeometry.y);

        // Visual pill surface renders rounded corners (no rectangular clip) and
        // owns compositor FLIP morph transforms independently of outer transforms.
        this._surface = new St.Widget({
            style_class: 'nomon-island-pill',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        this._surface.set_pivot_point(0.5, 0.0);
        this._syncSurfaceRadius(initialGeometry);

        // Inner content container clips transitioning child views cleanly.
        // Compact header and push notification banner live in a vertical stack
        // so incoming notifications always appear cleanly beneath the pill.
        this._contentBox = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
        });
        this._compactStack = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._compactStack.set_pivot_point(0.5, 0.0);
        this._compactStack.add_child(this._compactView.actor);
        if (this._pushBannerView)
            this._compactStack.add_child(this._pushBannerView.actor);

        if (this._microCapsuleView)
            this._contentBox.add_child(this._microCapsuleView.actor);
        this._contentBox.add_child(this._compactStack);
        this._contentBox.add_child(this._expandedView.actor);
        this._snapViewsToCompact();

        this._surface.add_child(this._contentBox);
        this._pill.add_child(this._surface);

        if (typeof Main.layoutManager.addTopChrome === 'function') {
            Main.layoutManager.addTopChrome(this._pill, CHROME_OPTIONS);
        } else {
            Main.layoutManager.addChrome(this._pill, CHROME_OPTIONS);
            const pillParent = this._pill.get_parent?.();
            if (typeof pillParent?.set_child_above_sibling === 'function')
                pillParent.set_child_above_sibling(this._pill, null);
        }

        // Dedicated non-reactive anchor actor always synced to target layout
        // geometry so shell menus anchor beneath the compact pill immediately
        // even while the outer pill container is still mid-shrink.
        this._menuAnchor = new St.Widget({
            reactive: false,
            can_focus: false,
            opacity: 0,
            width: initialWidth,
            height: initialHeight,
            visible: Boolean(initialGeometry),
        });
        if (initialGeometry)
            this._menuAnchor.set_position(initialGeometry.x, initialGeometry.y);
        Main.layoutManager.uiGroup.add_child(this._menuAnchor);

        this._interactions = new IslandInteractionController(tracker, settings, {
            reveal: this._reveal,
            getPill: () => this._pill,
            compactClickActor: this._compactView.clickActor,
            isInteractiveCompactActor: target => this._compactView.isInteractiveActor?.(target),
            microCapsuleActor: this._microCapsuleView?.actor ?? null,
            onVolumeStep,
            onWorkspaceStep,
            getStage: () => global.stage,
            pushModal: typeof Main.pushModal === 'function'
                ? (actor, params) => Main.pushModal(actor, params)
                : null,
            popModal: grab => Main.popModal(grab),
            createClickGesture: () => new Clutter.ClickGesture(),
            isObjectDisposed,
            clutter: Clutter,
            popupActionMode: Shell.ActionMode.POPUP,
        });

        this._tracker.addCleanup(() => this.destroy());

        this._bindActorDisposal();
        this._bindThemeContext();
        if (initialGeometry) {
            this._syncEdgeSensor();
            this._tracker.idle(() => {
                this.relayout(false);
                return false;
            });
        } else {
            this.relayout(false);
        }
    }

    _hasLivePill() {
        return !this._destroyed && isActorAlive(this._pill);
    }

    _bindActorDisposal() {
        const pill = this._pill;
        if (isActorAlive(pill)) {
            this._tracker.connect(pill, 'destroy', () => {
                if (this._pill === pill)
                    this._pill = null;
                this._surface = null;
                this._contentBox = null;
                this._compactStack = null;
                this._handlePillDestroyed();
            });
        }

        const surface = this._surface;
        if (isActorAlive(surface)) {
            this._tracker.connect(surface, 'destroy', () => {
                if (this._surface === surface)
                    this._surface = null;
            });
        }

        const menuAnchor = this._menuAnchor;
        if (isActorAlive(menuAnchor)) {
            this._tracker.connect(menuAnchor, 'destroy', () => {
                if (this._menuAnchor === menuAnchor)
                    this._menuAnchor = null;
            });
        }
    }

    _handlePillDestroyed() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._expandedView?.setEditMode?.(false);
        this._interactions?.destroy();
        this._reveal?.destroy();
        this._animator?.destroy?.();

        if (this._menuAnchor) {
            const menuAnchor = this._menuAnchor;
            this._menuAnchor = null;
            if (!isObjectDisposed(menuAnchor)) {
                try {
                    menuAnchor.destroy();
                } catch {
                    // Actor already destroyed
                }
            }
        }

        this._geometry.resetCache();
    }

    _bindThemeContext() {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        if (!themeContext)
            return;

        this._tracker.connect(themeContext, 'notify::scale-factor', () => {
            this.relayout(false);
        });
        this._tracker.connect(themeContext, 'changed', () => {
            this.relayout(false);
        });
    }

    get anchorActor() {
        return isActorAlive(this._menuAnchor) ? this._menuAnchor : null;
    }

    _computeTargetGeometry(mode = this._reveal.mode, {forceFullCompact = false} = {}) {
        return this._geometry.computeTargetGeometry(mode, {
            ...this._reveal.getGeometryState(),
            forceFullCompact,
        });
    }

    _syncSurfaceRadius(geometry = null) {
        this._geometry.syncSurfaceRadius({
            surface: this._surface,
            mode: this._reveal.mode,
            isMicroCapsule: this._reveal.isMicroCapsule,
            shrinkingFromExpanded: this._reveal.shrinkingFromExpanded,
            geometry,
        });
    }

    _syncPillReactivity() {
        if (!this._hasLivePill())
            return;

        this._pill.reactive = !this._reveal.hiddenForFullscreen;
    }

    _syncEdgeSensor() {
        if (!this._hasLivePill() || !this._edgeBarrier || isObjectDisposed(Main.layoutManager?.uiGroup))
            return;

        const scaleFactor = this._geometry.getScaleFactor();
        const actualCompactWidth = this._geometry.getCompactWidthForEdgeSensor(
            this._reveal.getGeometryState()
        );
        this._edgeBarrier.syncGeometry(actualCompactWidth, scaleFactor);
        this._edgeBarrier.setEnabled(this._reveal.fullscreenState.shouldSenseEdge);
    }

    _snapViewsToCompact() {
        const snap = (actor, visible) => {
            if (!isActorAlive(actor))
                return;
            actor.remove_all_transitions();
            actor.visible = visible;
            actor.opacity = visible ? 255 : 0;
            actor.translation_y = 0;
            actor.scale_x = 1.0;
            actor.scale_y = 1.0;
        };

        const showMicro = Boolean(this._reveal.isMicroCapsule && isActorAlive(this._microCapsuleView?.actor));
        snap(this._microCapsuleView?.actor, showMicro);
        snap(this._compactStack, !showMicro);
        snap(this._compactView?.actor, true);
        snap(this._pushBannerView?.actor, false);
        snap(this._expandedView?.actor, false);
    }

    _handleMicroCapsuleChanged({isMicroCapsule, animate, kind}) {
        if (!this._hasLivePill())
            return;

        if (isActorAlive(this._microCapsuleView?.actor) && isActorAlive(this._compactStack)) {
            if (animate) {
                this._animator.crossfadeViews(
                    this._microCapsuleView.actor,
                    this._compactStack,
                    !isMicroCapsule,
                    () => !this._destroyed &&
                        this._reveal.mode === 'compact' &&
                        this._reveal.isMicroCapsule === isMicroCapsule
                );
            } else {
                this._snapViewsToCompact();
            }
            this.relayout(animate, kind);
        }
    }

    _handleFullscreenVisibilityChanged({shouldHide, collapsedOnHide, isMicroCapsule}) {
        if (!this._hasLivePill())
            return;

        if (collapsedOnHide) {
            this._snapViewsToCompact();
            this.relayout(false);
        }

        const {topMargin, targetHeight} = this._geometry.getSlideFullscreenMetrics({isMicroCapsule});
        this._animator.slideFullscreen(this._pill, shouldHide, topMargin, {targetHeight});
        this._syncPillReactivity();
        this._onVisibilityChanged?.(!shouldHide);
    }

    _handleModeChanged({prevMode, nextMode, prevMicro, isMicroCapsule, focus, exitedEditMode}) {
        this._interactions?.resetScrollControllers();

        if (!isActorAlive(this._surface))
            return;

        if (nextMode === 'expanded') {
            this._surface.add_style_class_name('nomon-island-pill-expanded');
            this._interactions?.capturePreviousFocus();
            this._interactions?.enterExpandedDismissScope({
                focus,
                onFocusDefault: () => this._expandedView.focusDefault?.(),
            });
        } else {
            if (exitedEditMode)
                this._expandedView?.setEditMode?.(false);
            this._surface.remove_style_class_name('nomon-island-pill-expanded');
            this._interactions?.exitExpandedDismissScope();
            if (prevMode === 'expanded')
                this._interactions?.restoreFocusAfterCollapse();
        }

        const hideActor = actor => {
            if (!isActorAlive(actor))
                return;
            actor.remove_all_transitions();
            actor.visible = false;
            actor.opacity = 0;
            actor.translation_y = 0;
            actor.scale_x = 1.0;
            actor.scale_y = 1.0;
        };

        const expanding = nextMode !== 'compact';
        const isCompactPushTransition =
            (prevMode === 'compact' && nextMode === 'push') ||
            (prevMode === 'push' && nextMode === 'compact');

        if (isCompactPushTransition && this._pushBannerView) {
            hideActor(this._expandedView?.actor);
            if (nextMode === 'push' && prevMicro && isActorAlive(this._microCapsuleView?.actor)) {
                this._animator.crossfadeViews(
                    this._microCapsuleView.actor,
                    this._compactStack,
                    true,
                    () => !this._destroyed && this._reveal.mode === 'push'
                );
            } else if (nextMode === 'compact' && isMicroCapsule &&
                isActorAlive(this._microCapsuleView?.actor)) {
                this._animator.crossfadeViews(
                    this._microCapsuleView.actor,
                    this._compactStack,
                    false,
                    () => !this._destroyed && this._reveal.mode === 'compact' && this._reveal.isMicroCapsule
                );
            } else {
                hideActor(this._microCapsuleView?.actor);
                if (this._compactStack) {
                    this._compactStack.remove_all_transitions();
                    this._compactStack.visible = true;
                    this._compactStack.opacity = 255;
                    this._compactStack.translation_y = 0;
                    this._compactStack.scale_x = 1.0;
                    this._compactStack.scale_y = 1.0;
                }
            }
            this._animator.animateBannerVisibility(
                this._pushBannerView.actor,
                nextMode === 'push',
                () => !this._destroyed && this._reveal.mode === nextMode,
                {immediate: this._reveal.hiddenForFullscreen}
            );
        } else {
            if (this._pushBannerView?.actor && prevMode === 'expanded') {
                const showBanner = nextMode === 'push';
                this._pushBannerView.actor.remove_all_transitions();
                this._pushBannerView.actor.visible = showBanner;
                this._pushBannerView.actor.opacity = showBanner ? 255 : 0;
                this._pushBannerView.actor.translation_y = 0;
                this._pushBannerView.actor.scale_x = 1.0;
                this._pushBannerView.actor.scale_y = 1.0;
            }
            const toExpanded = nextMode === 'expanded';
            const compactActor = toExpanded
                ? (prevMicro && isActorAlive(this._microCapsuleView?.actor)
                    ? this._microCapsuleView.actor
                    : this._compactStack)
                : (isMicroCapsule && isActorAlive(this._microCapsuleView?.actor)
                    ? this._microCapsuleView.actor
                    : this._compactStack);
            const unusedCompactActor = compactActor === this._compactStack
                ? this._microCapsuleView?.actor
                : this._compactStack;
            hideActor(unusedCompactActor);

            this._animator.crossfadeViews(
                compactActor,
                this._expandedView.actor,
                toExpanded,
                () => !this._destroyed && this._reveal.mode === nextMode
            );
        }

        this.relayout(true, expanding ? 'expand' : 'collapse');
    }

    // --- Public API consumed by extension.js ---

    cancelHoverTimers() {
        this._interactions?.cancelHoverTimers();
        this._reveal?.cancelMicroCollapseTimer();
    }

    syncMicroPillMode() {
        this._reveal.syncMicroPillMode();
    }

    setInsetActive(active) {
        this._reveal.setInsetActive(active);
    }

    setMenuOpen(open) {
        this._reveal.setMenuOpen(open);
    }

    setActivityActive(active) {
        return this._reveal.setActivityActive(active);
    }

    setRecordingActive(recording) {
        return this._reveal.setRecordingActive(recording);
    }

    setOverviewActive(inOverview) {
        this._reveal.setOverviewActive(inOverview);
    }

    setFullscreenState(state) {
        this._reveal.setFullscreenState(state);
    }

    syncFullscreenHoverReveal() {
        this._reveal.syncFullscreenHoverReveal();
    }

    revealFromEdgeHover() {
        this._reveal.revealFromEdgeHover();
    }

    toggleFromShortcut() {
        this._reveal.toggleFromShortcut();
    }

    setExpanded(expanded) {
        this._reveal.setExpanded(expanded);
    }

    setEditMode(enabled) {
        return this._reveal.setEditMode(enabled);
    }

    toggleEditMode() {
        return this._reveal.toggleEditMode();
    }

    showPushNotification(item) {
        this._reveal.showPushNotification(item);
    }

    setMode(nextMode, options) {
        this._reveal.setMode(nextMode, options);
    }

    relayout(animate = true, kind = 'resize') {
        if (!this._hasLivePill())
            return;

        const geometry = this._computeTargetGeometry();
        if (!geometry)
            return;

        const hadValidLayout = this._geometry.hasValidLayout;
        const decision = this._geometry.evaluateRelayout(geometry, animate);
        if (!decision.shouldApply) {
            this._reveal.clearShrinkingFromExpanded();
            this._syncSurfaceRadius(decision.geometry ?? geometry);
            this._syncEdgeSensor();
            return;
        }
        this._syncSurfaceRadius(decision.geometry ?? geometry);

        if (!hadValidLayout && !this._reveal.hiddenForFullscreen)
            this._pill.visible = true;

        this._geometry.syncMenuAnchor(this._menuAnchor, decision.geometry, this._reveal.getGeometryState());

        this._animator.morphPill(this._pill, decision.geometry, {
            kind,
            animate: decision.animate && !this._reveal.hiddenForFullscreen,
            surface: this._surface,
            onShrinkingChanged: shrinking => this._reveal.handleShrinkingChanged(shrinking),
        });
        this._syncEdgeSensor();
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._expandedView?.setEditMode?.(false);
        this._interactions?.destroy();
        this._reveal?.destroy();
        this._animator?.destroy?.();

        for (const actor of [
            this._pill,
            this._surface,
            this._contentBox,
            this._microCapsuleView?.actor,
            this._compactStack,
            this._compactView?.actor,
            this._expandedView?.actor,
            this._pushBannerView?.actor,
        ]) {
            if (!isActorAlive(actor))
                continue;
            try {
                actor.remove_all_transitions();
            } catch {
                // Actor already destroyed
            }
        }

        if (this._pill) {
            const pill = this._pill;
            this._pill = null;
            if (!isObjectDisposed(pill)) {
                if (!isObjectDisposed(Main.layoutManager?.uiGroup) && pill.get_parent?.()) {
                    try {
                        Main.layoutManager.removeChrome(pill);
                    } catch {
                        // Chrome already removed
                    }
                }
                if (!isObjectDisposed(pill)) {
                    try {
                        pill.destroy();
                    } catch {
                        // Actor already destroyed
                    }
                }
            }
        }

        if (this._menuAnchor) {
            const menuAnchor = this._menuAnchor;
            this._menuAnchor = null;
            if (!isObjectDisposed(menuAnchor)) {
                try {
                    menuAnchor.destroy();
                } catch {
                    // Actor already destroyed
                }
            }
        }

        this._surface = null;
        this._contentBox = null;
        this._compactStack = null;
        this._geometry.resetCache();
    }
}
