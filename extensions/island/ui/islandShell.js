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
import {ISLAND_THEME_CLASSES} from '../logic/themeLogic.js';
import {CHROME_OPTIONS, IslandGeometryCalculator} from './islandGeometry.js';
import {IslandInteractionController} from './islandInteractionController.js';
import {IslandRevealController} from './islandRevealController.js';
import {getHorizontalChrome, getScaleFactor, getVerticalChrome, isActorAlive, measurePreferredHeight} from './viewUtils.js';

export class IslandShell {
    constructor(tracker, settings, {
        animator,
        compactView,
        microCapsuleView = null,
        expandedView,
        pushBannerView,
        edgeBarrier,
        unredirectInhibitor = null,
        tooltip = null,
        onVolumeStep,
        onWorkspaceStep,
        onVisibilityChanged,
        onExpandedVisibilityChanged = null,
        onCompactStatsVisibilityChanged = null,
        onGeometryChanged = null,
        isInteractionActive = null,
    }) {
        this._tracker = tracker;
        this._settings = settings;
        this._animator = animator;
        this._compactView = compactView;
        this._microCapsuleView = microCapsuleView;
        this._expandedView = expandedView;
        this._pushBannerView = pushBannerView;
        this._edgeBarrier = edgeBarrier;
        this._tooltip = tooltip;
        this._onVisibilityChanged = onVisibilityChanged;
        this._onExpandedVisibilityChanged = onExpandedVisibilityChanged;
        this._onCompactStatsVisibilityChanged = onCompactStatsVisibilityChanged;
        this._onGeometryChanged = onGeometryChanged;
        this._lastExpandedVisible = null;
        this._lastCompactStatsVisible = null;
        this._bannerFadingOut = false;
        this._themeState = {isLight: false, isHighContrast: false};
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
            getScaleFactor: () => getScaleFactor(this._pill, {monitor: Main.layoutManager?.primaryMonitor}),
            getSurfaceHorizontalChrome: () => getHorizontalChrome(this._surface),
            getSurfaceVerticalChrome: () => getVerticalChrome(this._surface),
            isActorAlive,
            measurePreferredHeight,
        });

        this._reveal = new IslandRevealController(tracker, settings, {
            geometry: this._geometry,
            unredirectInhibitor,
            scopedUnredirect: true,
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
            isInteractionActive,
            getFocusContainer: () => this._expandedView?.actor ?? this._pill,
            tabDirections: {
                forward: St.DirectionType.TAB_FORWARD,
                backward: St.DirectionType.TAB_BACKWARD,
            },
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
                this._syncContentVisibility();
                return false;
            });
        } else {
            this.relayout(false);
        }
    }

    _hasLivePill() { return !this._destroyed && isActorAlive(this._pill); }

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
        if (isActorAlive(surface))
            this._tracker.connect(surface, 'destroy', () => { if (this._surface === surface) this._surface = null; });
        const menuAnchor = this._menuAnchor;
        if (isActorAlive(menuAnchor))
            this._tracker.connect(menuAnchor, 'destroy', () => { if (this._menuAnchor === menuAnchor) this._menuAnchor = null; });
    }

    _handlePillDestroyed() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._bannerFadingOut = false;
        this._tooltip?.hide();
        this._expandedView?.setEditMode?.(false, {animate: false});
        this._interactions?.destroy();
        this._reveal?.destroy();
        this._animator?.destroy?.();
        this._destroyMenuAnchor();
        this._geometry.resetCache();
    }

    _destroyMenuAnchor() {
        const menuAnchor = this._menuAnchor;
        this._menuAnchor = null;
        if (menuAnchor && !isObjectDisposed(menuAnchor)) {
            try { menuAnchor.destroy(); } catch { /* already destroyed */ }
        }
    }

    _bindThemeContext() {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        if (!themeContext)
            return;
        this._tracker.connect(themeContext, 'notify::scale-factor', () => this.relayout(false));
        this._tracker.connect(themeContext, 'changed', () => this.relayout(false));
    }

    get anchorActor() { return isActorAlive(this._menuAnchor) ? this._menuAnchor : null; }
    get mode() { return this._reveal.mode; }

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

        const shouldSenseEdge = this._reveal.fullscreenState.shouldSenseEdge;
        if (!shouldSenseEdge) {
            this._edgeBarrier.setEnabled(false);
            return;
        }

        const scaleFactor = this._geometry.getScaleFactor();
        const actualCompactWidth = this._geometry.getCompactWidthForEdgeSensor(
            this._reveal.getGeometryState()
        );
        this._edgeBarrier.syncGeometry(actualCompactWidth, scaleFactor);
        this._edgeBarrier.setEnabled(true);
    }

    isCompactStatsVisible() {
        return !this._reveal.hiddenForFullscreen &&
            this._reveal.mode !== 'expanded' &&
            !this._reveal.isMicroCapsule;
    }

    setThemeState({isLight = false, isHighContrast = false} = {}) {
        this._themeState = {isLight: Boolean(isLight), isHighContrast: Boolean(isHighContrast)};
        if (!isActorAlive(this._surface))
            return;
        const toggle = (cls, on) => (on
            ? this._surface.add_style_class_name(cls)
            : this._surface.remove_style_class_name(cls));
        toggle(ISLAND_THEME_CLASSES.LIGHT, this._themeState.isLight);
        toggle(ISLAND_THEME_CLASSES.HIGH_CONTRAST, this._themeState.isHighContrast);
    }

    _syncContentVisibility() {
        const expandedVisible = this._reveal.mode === 'expanded' && !this._reveal.hiddenForFullscreen;
        this._expandedView?.setVisible?.(expandedVisible);
        if (this._lastExpandedVisible !== expandedVisible) {
            this._lastExpandedVisible = expandedVisible;
            this._onExpandedVisibilityChanged?.(expandedVisible);
        }
        const compactStatsVisible = this.isCompactStatsVisible();
        if (this._lastCompactStatsVisible !== compactStatsVisible) {
            this._lastCompactStatsVisible = compactStatsVisible;
            this._onCompactStatsVisibilityChanged?.(compactStatsVisible);
        }
    }

    _resetViewActor(actor, visible = false) {
        if (!isActorAlive(actor))
            return;
        actor.remove_all_transitions();
        actor.set({visible, opacity: visible ? 255 : 0, translation_y: 0, scale_x: 1.0, scale_y: 1.0});
    }

    _snapViewsToCompact() {
        const showMicro = Boolean(this._reveal.isMicroCapsule && isActorAlive(this._microCapsuleView?.actor));
        this._resetViewActor(this._microCapsuleView?.actor, showMicro);
        this._resetViewActor(this._compactStack, !showMicro);
        this._resetViewActor(this._compactView?.actor, true);
        this._resetViewActor(this._pushBannerView?.actor, false);
        this._resetViewActor(this._expandedView?.actor, false);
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
        this._syncContentVisibility();
    }

    _handleFullscreenVisibilityChanged({shouldHide, collapsedOnHide, isMicroCapsule, onHideComplete}) {
        if (!this._hasLivePill()) {
            if (shouldHide)
                onHideComplete?.();
            return false;
        }

        this._bannerFadingOut = false;

        if (collapsedOnHide) {
            this._snapViewsToCompact();
            this.relayout(false);
        } else if (shouldHide) {
            this._syncSurfaceRadius(this._geometry.lastGeometry);
        }
        if (shouldHide) {
            this._tooltip?.hide();
            this._interactions?.exitPushDismissScope();
            this._pushBannerView?.clearNotification?.();
        }

        const {topMargin, targetHeight} = this._geometry.getSlideFullscreenMetrics({isMicroCapsule});
        this._animator.slideFullscreen(this._pill, shouldHide, topMargin, {
            targetHeight,
            surface: this._surface,
            onHideComplete,
        });
        this._syncPillReactivity();
        this._syncContentVisibility();
        this._onVisibilityChanged?.(!shouldHide);
        this._emitGeometryChanged();
        return Boolean(shouldHide);
    }

    _handleModeChanged({prevMode, nextMode, prevMicro, isMicroCapsule, focus, exitedEditMode}) {
        this._tooltip?.hide();
        this._interactions?.resetScrollControllers();

        if (!isActorAlive(this._surface))
            return;

        if (nextMode === 'push') {
            this._interactions?.enterPushDismissScope();
        } else {
            this._interactions?.exitPushDismissScope();
            if (prevMode === 'push')
                this._pushBannerView?.clearNotification?.();
        }

        if (nextMode === 'expanded') {
            this._bannerFadingOut = false;
            if (!this._reveal.editMode && this._expandedView?.isEditMode?.())
                this._expandedView.setEditMode(false, {animate: false});
            this._surface.add_style_class_name('nomon-island-pill-expanded');
            this._interactions?.capturePreviousFocus();
            this._interactions?.enterExpandedDismissScope({
                focus,
                onFocusDefault: () => this._expandedView.focusDefault?.(),
            });
        } else {
            if (exitedEditMode)
                this._expandedView?.cancelDrag?.();
            this._surface.remove_style_class_name('nomon-island-pill-expanded');
            this._interactions?.exitExpandedDismissScope();
            if (prevMode === 'expanded')
                this._interactions?.restoreFocusAfterCollapse();
        }

        const expanding = nextMode !== 'compact';
        const isCompactPushTransition =
            (prevMode === 'compact' && nextMode === 'push') ||
            (prevMode === 'push' && nextMode === 'compact');

        if (isCompactPushTransition && this._pushBannerView) {
            if (exitedEditMode)
                this._expandedView?.setEditMode?.(false, {animate: false});
            this._resetViewActor(this._expandedView?.actor, false);
            if (nextMode === 'push') {
                this._bannerFadingOut = false;
                if (prevMicro && isActorAlive(this._microCapsuleView?.actor)) {
                    this._animator.crossfadeViews(
                        this._microCapsuleView.actor,
                        this._compactStack,
                        true,
                        () => !this._destroyed && this._reveal.mode === 'push'
                    );
                } else {
                    this._resetViewActor(this._microCapsuleView?.actor, false);
                    this._resetViewActor(this._compactStack, true);
                }
                this._animator.animateBannerVisibility(
                    this._pushBannerView.actor,
                    true,
                    () => !this._destroyed && this._reveal.mode === 'push',
                    {immediate: this._reveal.hiddenForFullscreen}
                );
                this.relayout(true, 'expand');
                this._syncContentVisibility();
                return;
            }

            // Closing push banner -> compact: wait for banner fade-out to finish
            // before shrinking _pill / _contentBox so clip_to_allocation never
            // clips the banner mid-fade.
            this._bannerFadingOut = !this._reveal.hiddenForFullscreen;
            const finishPushCollapse = () => {
                this._bannerFadingOut = false;
                if (this._destroyed || !this._hasLivePill() || this._reveal.mode !== 'compact')
                    return;
                if (this._reveal.isMicroCapsule && isActorAlive(this._microCapsuleView?.actor)) {
                    this._animator.crossfadeViews(
                        this._microCapsuleView.actor,
                        this._compactStack,
                        false,
                        () => !this._destroyed && this._reveal.mode === 'compact' && this._reveal.isMicroCapsule
                    );
                } else {
                    this._resetViewActor(this._microCapsuleView?.actor, false);
                    this._resetViewActor(this._compactStack, true);
                }
                this.relayout(true, 'collapse');
                this._syncContentVisibility();
            };

            this._animator.animateBannerVisibility(
                this._pushBannerView.actor,
                false,
                () => !this._destroyed && this._reveal.mode === 'compact',
                {
                    immediate: this._reveal.hiddenForFullscreen,
                    onComplete: finishPushCollapse,
                }
            );
            return;
        } else {
            this._bannerFadingOut = false;
            if (this._pushBannerView?.actor && prevMode === 'expanded')
                this._resetViewActor(this._pushBannerView.actor, nextMode === 'push');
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
            this._resetViewActor(unusedCompactActor, false);

            this._animator.crossfadeViews(
                compactActor,
                this._expandedView.actor,
                toExpanded,
                () => !this._destroyed && this._reveal.mode === nextMode,
                {
                    onOutgoingComplete: exitedEditMode
                        ? () => this._expandedView?.setEditMode?.(false, {animate: false})
                        : null,
                }
            );
        }

        this._syncContentVisibility();
        this.relayout(true, expanding ? 'expand' : 'collapse');
    }

    // --- Public API consumed by extension.js ---

    cancelHoverTimers() {
        this._interactions?.cancelHoverTimers();
        this._reveal?.cancelMicroCollapseTimer();
    }

    syncMicroPillMode() { this._reveal.syncMicroPillMode(); }
    setInsetActive(active) { this._reveal.setInsetActive(active); }
    setMenuOpen(open) { this._reveal.setMenuOpen(open); }
    setActivityActive(active) { return this._reveal.setActivityActive(active); }
    setRecordingActive(recording) { return this._reveal.setRecordingActive(recording); }
    setOverviewActive(inOverview) { this._reveal.setOverviewActive(inOverview); }
    setFullscreenState(state) { this._reveal.setFullscreenState(state); }
    syncFullscreenHoverReveal() { this._reveal.syncFullscreenHoverReveal(); }
    revealFromEdgeHover() { this._reveal.revealFromEdgeHover(); }
    toggleFromShortcut() { this._reveal.toggleFromShortcut(); }
    setExpanded(expanded) { this._reveal.setExpanded(expanded); }
    setEditMode(enabled) { return this._reveal.setEditMode(enabled); }
    toggleEditMode() { return this._reveal.toggleEditMode(); }
    showPushNotification(item, options) { this._reveal.showPushNotification(item, options); }
    dismissPushNotification() { return this._reveal.dismissPushNotification(); }
    clearPushQueue() { this._reveal.clearPushQueue(); }
    get editMode() { return this._reveal.editMode; }
    get hiddenForFullscreen() { return this._reveal.hiddenForFullscreen; }
    get isMicroCapsule() { return this._reveal.isMicroCapsule; }
    setShelfDragActive(active, options) { this._reveal.setShelfDragActive(active, options); }
    setMode(nextMode, options) { this._reveal.setMode(nextMode, options); }

    getHostAnchor() {
        const g = this._geometry.lastGeometry;
        if (!g)
            return null;
        return {
            x: Math.round(g.x),
            y: Math.round(g.y),
            width: Math.round(g.width),
            height: Math.round(g.height),
            visible: Boolean(!this._reveal.hiddenForFullscreen && !this._reveal.isMicroCapsule && this._hasLivePill() && this._pill.visible),
            expanded: this._reveal.mode === 'expanded',
        };
    }

    _emitGeometryChanged() {
        if (this._destroyed || typeof this._onGeometryChanged !== 'function')
            return;
        const anchor = this.getHostAnchor();
        if (anchor)
            this._onGeometryChanged(anchor);
    }

    relayout(animate = true, kind = 'resize') {
        if (!this._hasLivePill())
            return;

        if (this._bannerFadingOut && this._reveal.mode === 'compact')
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
            this._emitGeometryChanged();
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
        this._emitGeometryChanged();
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._bannerFadingOut = false;
        this._tooltip?.hide();
        this._expandedView?.setEditMode?.(false, {animate: false});
        this._interactions?.destroy();
        this._reveal?.destroy();
        this._animator?.destroy?.();

        for (const actor of [
            this._pill, this._surface, this._contentBox, this._microCapsuleView?.actor,
            this._compactStack, this._compactView?.actor, this._expandedView?.actor,
            this._pushBannerView?.actor,
        ]) {
            if (isActorAlive(actor))
                try { actor.remove_all_transitions(); } catch { /* already destroyed */ }
        }

        if (this._pill) {
            const pill = this._pill;
            this._pill = null;
            if (!isObjectDisposed(pill)) {
                if (!isObjectDisposed(Main.layoutManager?.uiGroup) && pill.get_parent?.())
                    try { Main.layoutManager.removeChrome(pill); } catch { /* already removed */ }
                if (!isObjectDisposed(pill))
                    try { pill.destroy(); } catch { /* already destroyed */ }
            }
        }
        this._destroyMenuAnchor();
        this._surface = this._contentBox = this._compactStack = null;
        this._geometry.resetCache();
    }
}
