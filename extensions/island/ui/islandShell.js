/**
 * ui/islandShell.js
 *
 * Single responsibility: manage the floating Nomon Island container,
 * state machine ('compact' | 'push' | 'expanded'), layout geometry,
 * fullscreen top-edge reveal, and pointer/scroll interactions. Delegates all
 * motion to IslandAnimator, rendering to injected views, and edge sensing to an
 * injected barrier (DIP / OCP).
 */

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_HOLD_CORRIDOR_MARGIN_X,
    DEFAULT_HOLD_CORRIDOR_MARGIN_Y,
    DEFAULT_HOLD_CORRIDOR_MIN_HEIGHT,
    FULLSCREEN_PHASES,
    FullscreenStateMachine,
    canHoverExpand,
    classifyExpandedDismissEvent,
    computeFullscreenVisibility,
    isPointerInTopRevealZone,
    shouldRehideFullscreenPeek,
    shouldRestInMicroCapsule,
} from '../logic/fullscreenPolicy.js';
import {RelayoutCache} from '../logic/motionMath.js';
import {
    MICRO_CAPSULE_COLLAPSE_DELAY_MS,
    computeCompactPillStyle,
    computeCompactWidth,
    computeEffectiveCompactHeight,
    computeEffectiveTopMargin,
    computeMicroCapsuleStyle,
    computeMicroCapsuleWidth,
    computeSurfaceBorderRadius,
    formatCompactSurfaceStyle,
    resolveCompactHeight,
} from '../logic/pillStyleLogic.js';
import {
    DEFAULT_VOLUME_SCROLL_STEP,
    WorkspaceScrollController,
    resolveVolumeScrollDelta,
} from '../logic/workspaceLogic.js';
import {getScaleFactor, isActorAlive, measurePreferredHeight} from './viewUtils.js';

const MIN_PILL_DIMENSION = 1;
const DEFAULT_COMPACT_WIDTH = 150;
const DEFAULT_EXPANDED_WIDTH = 384;
const ACTIVITY_EXTRA_WIDTH = 96;
const RECORDING_EXTRA_WIDTH = 64;
const PUSH_BANNER_WIDTH = 360;
const HOVER_OPEN_DELAY_MS = 160;
const HOVER_CLOSE_DELAY_MS = 320;
const FULLSCREEN_PEEK_GRACE_MS = 1800;
const FULLSCREEN_REHIDE_DELAY_MS = 500;
const PUSH_AUTO_DISMISS_MS = 4500;
const VOLUME_SMOOTH_COOLDOWN_MS = 40;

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
        this._onVolumeStep = onVolumeStep;
        this._onWorkspaceStep = onWorkspaceStep;
        this._onVisibilityChanged = onVisibilityChanged;
        this._workspaceScroll = new WorkspaceScrollController();
        this._volumeScroll = new WorkspaceScrollController({
            allowHorizontal: false,
            cooldownMs: VOLUME_SMOOTH_COOLDOWN_MS,
        });

        this._mode = 'compact';
        this._editMode = false;
        this._suppressCompactClick = false;
        this._expandSource = null;
        this._expandedScope = null;
        this._modalGrab = null;
        this._previousKeyFocus = null;
        this._hasActiveActivity = false;
        this._isRecording = false;
        this._inOverview = false;
        this._fullscreenState = new FullscreenStateMachine({
            monitorInFullscreen: false,
            hideInFullscreen: Boolean(this._settings.get_boolean('hide-in-fullscreen')),
            inOverview: false,
            hoverRevealEnabled: Boolean(this._settings.get_boolean('fullscreen-hover-reveal')),
        });
        this._unredirectInhibitor = unredirectInhibitor;
        this._revealMonitorScope = null;
        this._hiddenForFullscreen = false;
        this._menuOpen = false;
        this._isShrinking = false;
        this._shrinkingFromExpanded = false;
        this._microRevealed = false;
        this._isMicroCapsule = false;
        this._hoverOpenTimer = 0;
        this._hoverCloseTimer = 0;
        this._microCollapseTimer = 0;
        this._fullscreenHideTimer = 0;
        this._pushDismissTimer = 0;
        this._lastCompactViewStyle = null;
        this._lastMicroCapsuleStyle = null;
        this._lastSurfaceStyle = null;
        this._lastTopHuggingMode = null;
        this._lastMicroCapsuleClass = null;
        this._destroyed = false;

        this._isMicroCapsule = this._shouldBeMicroCapsule();
        this._syncCompactViewStyle();
        this._syncMicroCapsuleStyle();
        const scaleFactor = this._getScaleFactor();
        const initialGeometry = this._computeTargetGeometry();
        this._relayoutCache = new RelayoutCache(initialGeometry);
        const fallbackWidth = Math.max(
            MIN_PILL_DIMENSION,
            Math.round((this._settings.get_int('compact-width') || DEFAULT_COMPACT_WIDTH) * scaleFactor)
        );
        const initialWidth = initialGeometry?.width ?? fallbackWidth;
        const initialHeight = initialGeometry?.height ?? Math.round(this._getCompactHeight() * scaleFactor);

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

        const chromeOptions = {
            affectsStruts: false,
            trackFullscreen: false,
        };
        if (typeof Main.layoutManager.addTopChrome === 'function') {
            Main.layoutManager.addTopChrome(this._pill, chromeOptions);
        } else {
            Main.layoutManager.addChrome(this._pill, chromeOptions);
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

        this._tracker.addCleanup(() => this.destroy());

        this._bindActorDisposal();
        this._bindInteractions();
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

    _isActorAlive(actor) {
        return isActorAlive(actor);
    }

    _hasLivePill() {
        return !this._destroyed && this._isActorAlive(this._pill);
    }

    _bindActorDisposal() {
        const pill = this._pill;
        if (this._isActorAlive(pill)) {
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
        if (this._isActorAlive(surface)) {
            this._tracker.connect(surface, 'destroy', () => {
                if (this._surface === surface)
                    this._surface = null;
            });
        }

        const menuAnchor = this._menuAnchor;
        if (this._isActorAlive(menuAnchor)) {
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
        this._editMode = false;
        this._suppressCompactClick = false;
        this._expandedView?.setEditMode?.(false);
        this._expandSource = null;
        this._previousKeyFocus = null;
        this._exitExpandedDismissScope();
        this._disposeFullscreenPointerMonitor();
        this._unredirectInhibitor?.dispose?.();
        this._cancelHoverTimers();
        this._cancelFullscreenHideTimer();
        this._cancelPushTimer();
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

        this._isShrinking = false;
        this._shrinkingFromExpanded = false;
        this._relayoutCache.reset();
    }

    _getScaleFactor() {
        return getScaleFactor(this._pill);
    }

    _isTopHuggingMode() {
        return Boolean(this._settings.get_boolean('top-hugging-mode'));
    }

    _isMicroPillMode() {
        return Boolean(
            this._microCapsuleView &&
            typeof this._settings.get_boolean === 'function' &&
            this._settings.get_boolean('micro-pill-mode')
        );
    }

    _shouldBeMicroCapsule({ignoreReveal = false} = {}) {
        return shouldRestInMicroCapsule({
            microPillMode: this._isMicroPillMode(),
            mode: this._mode,
            hovered: Boolean(
                !ignoreReveal &&
                (this._microRevealed || (this._hasLivePill() && this._pill.hover))
            ),
            inOverview: this._inOverview,
            menuOpen: this._menuOpen,
            fullscreenPeek: this._fullscreenState.isRevealed,
            fullscreenNotificationReveal:
                this._fullscreenState.phase === FULLSCREEN_PHASES.REVEALED_NOTIFICATION,
            hiddenForFullscreen: this._hiddenForFullscreen,
        });
    }

    _getEffectiveTopMargin(microCapsule = this._isMicroCapsule) {
        return computeEffectiveTopMargin(
            this._settings.get_int('top-margin'),
            this._isTopHuggingMode(),
            {microCapsule: Boolean(microCapsule)}
        );
    }

    _getCompactHeight() {
        const rawHeight = resolveCompactHeight(this._settings.get_int('compact-height'));
        return computeEffectiveCompactHeight(rawHeight, this._isTopHuggingMode());
    }

    _syncMicroCapsuleStyle() {
        if (!this._isActorAlive(this._microCapsuleView?.actor))
            return;

        const topHuggingMode = this._isTopHuggingMode();
        const {innerMinHeight, verticalPadding, horizontalPadding} = computeMicroCapsuleStyle({
            topHuggingMode,
        });
        const nextStyle = `min-height: ${innerMinHeight}px; padding: ${verticalPadding}px ${horizontalPadding}px;`;
        if (this._lastMicroCapsuleStyle === nextStyle)
            return;

        this._lastMicroCapsuleStyle = nextStyle;
        this._microCapsuleView.actor.set_style(nextStyle);
    }

    _syncCompactViewStyle() {
        if (!this._isActorAlive(this._compactView?.actor))
            return;

        const topHuggingMode = this._isTopHuggingMode();
        if (topHuggingMode)
            this._compactView.actor.add_style_class_name?.('nomon-island-compact-top-hugging');
        else
            this._compactView.actor.remove_style_class_name?.('nomon-island-compact-top-hugging');

        const {innerMinHeight, verticalPadding} = computeCompactPillStyle(
            this._getCompactHeight(),
            {topHuggingMode}
        );
        const horizontalPadding = topHuggingMode ? 12 : 14;
        const nextStyle = `min-height: ${innerMinHeight}px; padding: ${verticalPadding}px ${horizontalPadding}px;`;
        if (this._lastCompactViewStyle === nextStyle)
            return;

        this._lastCompactViewStyle = nextStyle;
        this._compactView.actor.set_style(nextStyle);
    }

    _syncSurfaceRadius(geometry = null) {
        if (!this._isActorAlive(this._surface))
            return;

        const topHuggingMode = this._isTopHuggingMode();
        if (this._lastTopHuggingMode !== topHuggingMode) {
            this._lastTopHuggingMode = topHuggingMode;
            if (topHuggingMode)
                this._surface.add_style_class_name?.('nomon-island-pill-top-hugging');
            else
                this._surface.remove_style_class_name?.('nomon-island-pill-top-hugging');
        }

        const isMicro = Boolean(this._mode === 'compact' && this._isMicroCapsule);
        if (this._lastMicroCapsuleClass !== isMicro) {
            this._lastMicroCapsuleClass = isMicro;
            if (isMicro)
                this._surface.add_style_class_name?.('nomon-island-pill-micro');
            else
                this._surface.remove_style_class_name?.('nomon-island-pill-micro');
        }

        let nextStyle = null;
        if (this._mode === 'compact') {
            const scaleFactor = this._getScaleFactor();
            const fallbackHeight = isMicro
                ? computeMicroCapsuleStyle({topHuggingMode}).height
                : this._getCompactHeight();
            const logicalHeight = geometry?.height > 0
                ? Math.round(geometry.height / scaleFactor)
                : fallbackHeight;
            const compactRadius = Math.round(logicalHeight / 2);
            const radius = computeSurfaceBorderRadius({
                mode: this._mode,
                compactRadius,
                isShrinkingFromExpanded: this._shrinkingFromExpanded,
            });
            nextStyle = formatCompactSurfaceStyle(radius, {topHuggingMode});
        }

        if (this._lastSurfaceStyle === nextStyle)
            return;

        this._lastSurfaceStyle = nextStyle;
        this._surface.set_style(nextStyle);
    }

    _measureNaturalWidth(actor) {
        if (!this._isActorAlive(actor) || !actor.get_stage?.())
            return 0;
        try {
            const [, natWidth] = actor.get_preferred_width(-1);
            return Number.isFinite(natWidth) && natWidth > 0 ? Math.ceil(natWidth) : 0;
        } catch {
            return 0;
        }
    }

    _measureMinWidth(actor) {
        if (!this._isActorAlive(actor) || !actor.get_stage?.())
            return 0;
        try {
            const [minWidth] = actor.get_preferred_width(-1);
            return Number.isFinite(minWidth) && minWidth > 0 ? Math.ceil(minWidth) : 0;
        } catch {
            return 0;
        }
    }

    _measureNaturalHeight(actor, forWidth = -1) {
        return measurePreferredHeight(actor, 0, {forWidth});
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
        return this._isActorAlive(this._menuAnchor) ? this._menuAnchor : null;
    }

    _syncMenuAnchor(geometry) {
        if (!this._isActorAlive(this._menuAnchor) || !geometry)
            return;

        // Always anchor shell menus (Quick Settings / Calendar) to the full compact
        // pill bounds so their vertical origin never drifts to an expanded card's
        // height or a resting micro-capsule's dimensions.
        const anchorGeometry = this._mode === 'compact' && !this._isMicroCapsule
            ? geometry
            : (this._computeTargetGeometry('compact', {forceFullCompact: true}) ?? geometry);

        const safeWidth = Math.max(MIN_PILL_DIMENSION, Math.round(anchorGeometry.width));
        const safeHeight = Math.max(MIN_PILL_DIMENSION, Math.round(anchorGeometry.height));
        this._menuAnchor.set_position(Math.round(anchorGeometry.x), Math.round(anchorGeometry.y));
        this._menuAnchor.set_size(safeWidth, safeHeight);
        this._menuAnchor.visible = true;
    }

    _syncPillReactivity() {
        if (!this._hasLivePill())
            return;

        this._pill.reactive = !this._hiddenForFullscreen;
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._editMode = false;
        this._suppressCompactClick = false;
        this._expandedView?.setEditMode?.(false);
        this._expandSource = null;
        this._previousKeyFocus = null;
        this._exitExpandedDismissScope();
        this._disposeFullscreenPointerMonitor();
        this._unredirectInhibitor?.dispose?.();
        this._cancelHoverTimers();
        this._cancelFullscreenHideTimer();
        this._cancelPushTimer();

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
            if (!this._isActorAlive(actor))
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
        this._isShrinking = false;
        this._shrinkingFromExpanded = false;
        this._relayoutCache.reset();
    }

    _bindInteractions() {
        this._tracker.connect(this._pill, 'enter-event', () => {
            this._cancelHoverTimers();
            this._cancelFullscreenHideTimer();

            if (this._mode === 'push') {
                this._cancelPushTimer();
                return Clutter.EVENT_PROPAGATE;
            }

            if (this._mode === 'compact' && this._isMicroPillMode()) {
                this._microRevealed = true;
                this._syncMicroCapsuleState({animate: true, kind: 'expand'});
            }

            if (!canHoverExpand({
                expandOnHover: this._settings.get_boolean('expand-on-hover'),
                destroyed: this._destroyed,
                hiddenForFullscreen: this._hiddenForFullscreen,
                inFullscreen: this._fullscreenState.effectiveFullscreenHiding,
                fullscreenPeek: this._fullscreenState.isRevealed,
                inOverview: this._inOverview,
                mode: this._mode,
                microPillMode: this._isMicroPillMode(),
                shrinkingFromExpanded: this._shrinkingFromExpanded,
            }))
                return Clutter.EVENT_PROPAGATE;

            this._hoverOpenTimer = this._tracker.timeout(HOVER_OPEN_DELAY_MS, () => {
                this._hoverOpenTimer = 0;
                if (canHoverExpand({
                    expandOnHover: this._settings.get_boolean('expand-on-hover'),
                    destroyed: this._destroyed,
                    hiddenForFullscreen: this._hiddenForFullscreen,
                    inFullscreen: this._fullscreenState.effectiveFullscreenHiding,
                    fullscreenPeek: this._fullscreenState.isRevealed,
                    inOverview: this._inOverview,
                    mode: this._mode,
                    microPillMode: this._isMicroPillMode(),
                    shrinkingFromExpanded: this._shrinkingFromExpanded,
                }))
                    this.setMode('expanded', {source: 'hover'});
                return false;
            });
            return Clutter.EVENT_PROPAGATE;
        });

        this._tracker.connect(this._pill, 'leave-event', (_actor, event) => {
            this._cancelHoverTimers();

            if (this._mode === 'push') {
                this._schedulePushDismiss(1800);
                return Clutter.EVENT_PROPAGATE;
            }

            if (this._mode === 'expanded') {
                const shouldAutoCollapse =
                    !this._editMode &&
                    this._expandSource === 'hover' &&
                    this._settings.get_boolean('expand-on-hover');
                if (shouldAutoCollapse) {
                    this._hoverCloseTimer = this._tracker.timeout(HOVER_CLOSE_DELAY_MS, () => {
                        this._hoverCloseTimer = 0;
                        if (this._hasLivePill() &&
                            !this._pill.hover &&
                            !this._editMode &&
                            this._mode === 'expanded' &&
                            this._expandSource === 'hover' &&
                            this._settings.get_boolean('expand-on-hover')) {
                            this.setMode('compact');
                            if (this._fullscreenState.canRehide({
                                mode: this._mode,
                                menuOpen: this._menuOpen,
                                pointerHolding: this._isPointerHoldingReveal(),
                            }))
                                this._scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
                        }
                        return false;
                    });
                }
                return Clutter.EVENT_PROPAGATE;
            }

            if (this._mode === 'compact' &&
                this._isMicroPillMode() &&
                !this._isMicroCapsule &&
                !this._fullscreenState.isRevealed)
                this._scheduleMicroCollapse();

            // St.Widget::leave-event is G_SIGNAL_RUN_LAST, so this._pill.hover is
            // still true inside this handler; ignore stale hover state and schedule
            // rehide even if the pointer is currently in the top-edge/top-margin
            // corridor so leaving the corridor over a focused Wayland client
            // (where global.stage::captured-event receives no MOTION) still rehides.
            let pointerX = null;
            let pointerY = null;
            if (typeof event?.get_coords === 'function') {
                const [ex, ey] = event.get_coords();
                if (Number.isFinite(ex) && Number.isFinite(ey)) {
                    pointerX = ex;
                    pointerY = ey;
                }
            }
            const pointerHolding = this._isPointerHoldingReveal({
                pointerX,
                pointerY,
                ignorePillHover: true,
            });
            if (this._fullscreenState.canRehide({
                mode: this._mode,
                menuOpen: this._menuOpen,
                pointerHolding,
            }) || (pointerHolding && this._fullscreenState.canRehide({
                mode: this._mode,
                menuOpen: this._menuOpen,
                pointerHolding: false,
            })))
                this._scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);

            return Clutter.EVENT_PROPAGATE;
        });

        // Track pointer presses on compact interactive buttons via public
        // stage.get_event_actor() so clicking quick icons (workspace, mute,
        // DND, settings, screenshot) never competes with tap-to-expand.
        this._tracker.connect(this._compactView.clickActor, 'captured-event', (_actor, event) => {
            if (this._mode !== 'compact')
                return Clutter.EVENT_PROPAGATE;
            const eventType = event.type();
            if (eventType === Clutter.EventType.BUTTON_PRESS ||
                eventType === Clutter.EventType.TOUCH_BEGIN) {
                const target = typeof global.stage?.get_event_actor === 'function'
                    ? global.stage.get_event_actor(event)
                    : (event.get_source?.() ?? null);
                this._suppressCompactClick = Boolean(
                    this._compactView.isInteractiveActor?.(target)
                );
            }
            return Clutter.EVENT_PROPAGATE;
        });

        // Only passive info items and pill background handle "tap to expand";
        // interactive children therefore never compete with it.
        const compactClick = new Clutter.ClickGesture();
        this._tracker.connect(compactClick, 'recognize', () => {
            if (this._suppressCompactClick) {
                this._suppressCompactClick = false;
                return;
            }
            if (this._mode !== 'compact')
                return;
            this._cancelHoverTimers();
            this.setMode('expanded', {source: 'click'});
        });
        this._compactView.clickActor.add_action(compactClick);

        if (this._isActorAlive(this._microCapsuleView?.actor)) {
            const microClick = new Clutter.ClickGesture();
            this._tracker.connect(microClick, 'recognize', () => {
                if (this._mode !== 'compact')
                    return;
                this._cancelHoverTimers();
                this.setMode('expanded', {source: 'click'});
            });
            this._microCapsuleView.actor.add_action(microClick);
        }

        // Mouse wheel or touchpad scroll over the compact pill switches
        // workspaces when enabled; otherwise it adjusts system volume directly.
        // Expanded and push modes always propagate so child controls scroll cleanly.
        this._tracker.connect(this._pill, 'scroll-event', (_actor, event) => {
            if (this._mode !== 'compact')
                return Clutter.EVENT_PROPAGATE;

            if (this._settings.get_boolean('workspace-scroll-switch')) {
                this._cancelHoverTimers();
                if (this._fullscreenState.isTransientReveal)
                    this._cancelFullscreenHideTimer();
                const step = this._workspaceScroll.handleScrollEvent(event, Clutter.ScrollDirection);
                if (step !== 0)
                    this._onWorkspaceStep?.(step);
                return Clutter.EVENT_STOP;
            }

            if (typeof event.is_pointer_emulated === 'function' && event.is_pointer_emulated())
                return Clutter.EVENT_STOP;

            const dir = event.get_scroll_direction();
            if (dir !== Clutter.ScrollDirection.UP &&
                dir !== Clutter.ScrollDirection.DOWN &&
                dir !== Clutter.ScrollDirection.SMOOTH)
                return Clutter.EVENT_PROPAGATE;

            this._cancelHoverTimers();
            const delta = resolveVolumeScrollDelta(
                this._volumeScroll,
                event,
                Clutter.ScrollDirection,
                DEFAULT_VOLUME_SCROLL_STEP
            );
            if (delta !== 0)
                this._onVolumeStep?.(delta);
            return Clutter.EVENT_STOP;
        });
    }

    cancelHoverTimers() {
        this._cancelHoverTimers();
    }

    _cancelHoverTimers() {
        if (this._hoverOpenTimer) {
            this._tracker.removeSource(this._hoverOpenTimer);
            this._hoverOpenTimer = 0;
        }
        if (this._hoverCloseTimer) {
            this._tracker.removeSource(this._hoverCloseTimer);
            this._hoverCloseTimer = 0;
        }
        this._cancelMicroCollapseTimer();
    }

    _cancelMicroCollapseTimer() {
        if (this._microCollapseTimer) {
            this._tracker.removeSource(this._microCollapseTimer);
            this._microCollapseTimer = 0;
        }
    }

    _isPointerInPillOrTopMargin(pointerX = null, pointerY = null) {
        if (!this._hasLivePill())
            return false;
        if (pointerX === null && pointerY === null && this._pill.hover)
            return true;

        let px = pointerX;
        let py = pointerY;
        if (px === null || py === null) {
            if (typeof global.get_pointer !== 'function')
                return false;
            [px, py] = global.get_pointer();
        }

        const scaleFactor = this._getScaleFactor();
        const geometry = this._relayoutCache.lastGeometry ?? this._computeTargetGeometry('compact');
        const monitorY = Main.layoutManager.primaryMonitor?.y ?? 0;
        return isPointerInTopRevealZone(px, py, geometry, monitorY, {
            marginX: Math.round(DEFAULT_HOLD_CORRIDOR_MARGIN_X * scaleFactor),
            marginY: Math.round(DEFAULT_HOLD_CORRIDOR_MARGIN_Y * scaleFactor),
        });
    }

    _scheduleMicroCollapse(delayMs = MICRO_CAPSULE_COLLAPSE_DELAY_MS) {
        this._cancelMicroCollapseTimer();
        if (!this._hasLivePill() || !this._isMicroPillMode() || this._fullscreenState.isRevealed)
            return;

        this._microCollapseTimer = this._tracker.timeout(delayMs, () => {
            this._microCollapseTimer = 0;
            if (!this._hasLivePill() || this._pill.hover || this._fullscreenState.isRevealed)
                return false;
            if (this._isPointerInPillOrTopMargin()) {
                this._scheduleMicroCollapse(delayMs);
                return false;
            }
            this._microRevealed = false;
            this._syncMicroCapsuleState({animate: true, kind: 'collapse'});
            return false;
        });
    }

    _syncMicroCapsuleState({animate = true, kind = null} = {}) {
        if (!this._hasLivePill())
            return false;

        const nextMicro = this._shouldBeMicroCapsule();
        if (this._isMicroCapsule === nextMicro)
            return false;

        this._isMicroCapsule = nextMicro;
        if (this._mode === 'compact' &&
            this._isActorAlive(this._microCapsuleView?.actor) &&
            this._isActorAlive(this._compactStack)) {
            if (animate && !this._hiddenForFullscreen) {
                this._animator.crossfadeViews(
                    this._microCapsuleView.actor,
                    this._compactStack,
                    !nextMicro,
                    () => !this._destroyed && this._mode === 'compact' && this._isMicroCapsule === nextMicro
                );
            } else {
                this._snapViewsToCompact();
            }
            this.relayout(animate, kind ?? (nextMicro ? 'collapse' : 'expand'));
        }

        return true;
    }

    syncMicroPillMode() {
        if (!this._hasLivePill())
            return;

        if (!this._isMicroPillMode()) {
            this._cancelMicroCollapseTimer();
            this._microRevealed = false;
        } else if (!this._pill.hover) {
            this._microRevealed = false;
        }

        if (!this._syncMicroCapsuleState({animate: true}))
            this.relayout(true, 'resize');
    }

    _cancelFullscreenHideTimer() {
        if (this._fullscreenHideTimer) {
            this._tracker.removeSource(this._fullscreenHideTimer);
            this._fullscreenHideTimer = 0;
        }
    }

    _isPointerHoldingReveal({pointerX = null, pointerY = null, ignorePillHover = false} = {}) {
        if (!this._hasLivePill())
            return false;
        if (!ignorePillHover && pointerX === null && pointerY === null && this._pill.hover)
            return true;

        let px = pointerX;
        let py = pointerY;
        if (px === null || py === null) {
            if (typeof global.get_pointer !== 'function')
                return false;
            [px, py] = global.get_pointer();
        }

        const scaleFactor = this._getScaleFactor();
        const geometry = this._relayoutCache.lastGeometry ?? this._computeTargetGeometry('compact');
        const monitorY = Main.layoutManager.primaryMonitor?.y ?? 0;
        const segment = this._edgeBarrier?.getSegment?.() ?? null;
        const marginX = Math.round(DEFAULT_HOLD_CORRIDOR_MARGIN_X * scaleFactor);
        const marginY = Math.round(DEFAULT_HOLD_CORRIDOR_MARGIN_Y * scaleFactor);
        const corridorHeight = Math.max(
            Math.round(DEFAULT_HOLD_CORRIDOR_MIN_HEIGHT * scaleFactor),
            (segment?.height ?? 0) + marginY
        );
        return isPointerInTopRevealZone(px, py, geometry, monitorY, {
            segment,
            marginX,
            marginY,
            corridorHeight,
        });
    }

    _disposeFullscreenPointerMonitor() {
        if (this._revealMonitorScope) {
            this._revealMonitorScope.dispose();
            this._revealMonitorScope = null;
        }
    }

    _syncFullscreenPointerMonitor() {
        const shouldMonitor = Boolean(
            this._hasLivePill() &&
            !isObjectDisposed(global.stage) &&
            this._fullscreenState.shouldMonitorPointer
        );
        if (!shouldMonitor) {
            this._disposeFullscreenPointerMonitor();
            return;
        }
        if (this._revealMonitorScope)
            return;

        this._revealMonitorScope = this._tracker.createScope();
        this._revealMonitorScope.connect(global.stage, 'captured-event', (_actor, event) => {
            if (!this._hasLivePill() || !this._fullscreenState.shouldMonitorPointer)
                return Clutter.EVENT_PROPAGATE;
            if (event.type() !== Clutter.EventType.MOTION)
                return Clutter.EVENT_PROPAGATE;

            const [px, py] = event.get_coords();
            if (this._isPointerHoldingReveal({pointerX: px, pointerY: py})) {
                this._cancelFullscreenHideTimer();
            } else if (!this._fullscreenHideTimer &&
                this._fullscreenState.canRehide({
                    mode: this._mode,
                    menuOpen: this._menuOpen,
                    pointerHolding: false,
                })) {
                this._scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
            }

            return Clutter.EVENT_PROPAGATE;
        });
    }

    _scheduleFullscreenRehide(delayMs) {
        this._cancelFullscreenHideTimer();
        this._fullscreenHideTimer = this._tracker.timeout(delayMs, () => {
            this._fullscreenHideTimer = 0;
            if (!this._hasLivePill())
                return false;

            const pointerHolding = this._isPointerHoldingReveal();
            if (this._fullscreenState.rehide({
                mode: this._mode,
                menuOpen: this._menuOpen,
                pointerHolding,
            })) {
                this._applyVisibility();
            } else if (pointerHolding && !this._pill.hover &&
                this._fullscreenState.canRehide({
                    mode: this._mode,
                    menuOpen: this._menuOpen,
                    pointerHolding: false,
                })) {
                this._scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
            }
            return false;
        });
    }

    setMenuOpen(open) {
        if (!this._hasLivePill())
            return;

        const nextOpen = Boolean(open);
        if (this._menuOpen === nextOpen)
            return;

        this._menuOpen = nextOpen;
        if (this._menuOpen) {
            this._cancelFullscreenHideTimer();
            this._cancelMicroCollapseTimer();
            this._syncMicroCapsuleState({animate: true, kind: 'expand'});
            return;
        }

        if (this._mode === 'compact' &&
            this._isMicroPillMode() &&
            !this._pill.hover &&
            !this._fullscreenState.isRevealed)
            this._scheduleMicroCollapse();

        if (this._fullscreenState.canRehide({
            mode: this._mode,
            menuOpen: false,
            pointerHolding: this._isPointerHoldingReveal(),
        }))
            this._scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
    }

    _cancelPushTimer() {
        if (this._pushDismissTimer) {
            this._tracker.removeSource(this._pushDismissTimer);
            this._pushDismissTimer = 0;
        }
    }

    _schedulePushDismiss(delayMs = PUSH_AUTO_DISMISS_MS) {
        this._cancelPushTimer();
        this._pushDismissTimer = this._tracker.timeout(delayMs, () => {
            this._pushDismissTimer = 0;
            if (this._hasLivePill() && this._mode === 'push' && !this._pill.hover)
                this.setMode('compact');
            return false;
        });
    }

    setActivityActive(active) {
        if (this._hasActiveActivity === active)
            return false;
        this._hasActiveActivity = active;
        if (this._mode === 'compact') {
            this.relayout(true, 'resize');
            return true;
        }
        return false;
    }

    setRecordingActive(recording) {
        if (this._isRecording === recording)
            return false;
        this._isRecording = recording;
        if (this._mode === 'compact') {
            this.relayout(true, 'resize');
            return true;
        }
        return false;
    }

    setOverviewActive(inOverview) {
        if (!this._hasLivePill())
            return;

        if (inOverview) {
            this._cancelHoverTimers();
            this._cancelFullscreenHideTimer();
        }
        if (this._inOverview === inOverview)
            return;

        const wasHidden = this._hiddenForFullscreen;
        this._inOverview = inOverview;
        if (!inOverview)
            this._microRevealed = Boolean(this._pill.hover);

        const prevPhase = this._fullscreenState.phase;
        const snapshot = this._fullscreenState.setOverview(inOverview);
        if (prevPhase !== snapshot.phase)
            this._cancelFullscreenHideTimer();

        if (!this._syncMicroCapsuleState({animate: !wasHidden, kind: 'overview'}))
            this.relayout(!wasHidden, 'overview');
        this._applyVisibility();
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
            this._cancelFullscreenHideTimer();

        this._applyVisibility();
        if (!snapshot.effectiveFullscreenHiding && !this._hiddenForFullscreen)
            this._syncMicroCapsuleState({animate: true});
    }

    syncFullscreenHoverReveal() {
        if (!this._hasLivePill())
            return;

        const prevPhase = this._fullscreenState.phase;
        const snapshot = this._fullscreenState.setHoverRevealEnabled(
            this._settings.get_boolean('fullscreen-hover-reveal')
        );
        if (!snapshot.isTransientReveal && prevPhase !== snapshot.phase)
            this._cancelFullscreenHideTimer();

        this._applyVisibility();
    }

    /**
     * Called when the pointer pushes against the top-center screen edge while
     * the island is tucked away in fullscreen: drops the island in right away.
     */
    revealFromEdgeHover() {
        if (!this._hasLivePill())
            return;

        this._fullscreenState.setHoverRevealEnabled(
            this._settings.get_boolean('fullscreen-hover-reveal')
        );
        if (!this._fullscreenState.revealFromEdgeHover())
            return;

        this.setMode('compact');
        this._syncMicroCapsuleState({animate: false});
        this._applyVisibility();

        // If the pointer never moves into or leaves the hold corridor, tuck away
        // cleanly after a short grace window (cancelled immediately on corridor motion).
        this._scheduleFullscreenRehide(FULLSCREEN_PEEK_GRACE_MS);
    }

    toggleFromShortcut() {
        if (!this._hasLivePill())
            return;

        const result = this._fullscreenState.toggleShortcut();
        if (result.handled) {
            this._cancelFullscreenHideTimer();
            if (result.revealed) {
                this.setMode('compact');
                this._syncMicroCapsuleState({animate: false});
            }
            this._applyVisibility();
            return;
        }

        if (this._mode === 'expanded')
            this.setMode('compact');
        else
            this.setMode('expanded', {source: 'shortcut', focus: true});
    }

    _isActorInsidePill(actor) {
        return Boolean(
            this._isActorAlive(actor) &&
            this._hasLivePill() &&
            (actor === this._pill || this._pill.contains(actor))
        );
    }

    _enterExpandedDismissScope() {
        this._exitExpandedDismissScope();
        this._expandedScope = this._tracker.createScope();

        let captureTarget = global.stage;
        if (typeof Main.pushModal === 'function' && this._pill) {
            try {
                this._modalGrab = Main.pushModal(this._pill, {
                    actionMode: Shell.ActionMode.POPUP,
                });
                captureTarget = this._pill;
            } catch {
                this._modalGrab = null;
                captureTarget = global.stage;
            }
        }

        this._expandedScope.connect(captureTarget, 'captured-event', (_actor, event) => {
            if (this._destroyed || this._mode !== 'expanded' || !this._pill)
                return Clutter.EVENT_PROPAGATE;

            const eventType = event.type();
            const keySymbol = eventType === Clutter.EventType.KEY_PRESS
                ? event.get_key_symbol()
                : null;
            let targetInsidePill = false;
            if (eventType === Clutter.EventType.BUTTON_PRESS ||
                eventType === Clutter.EventType.TOUCH_BEGIN) {
                const target = typeof global.stage?.get_event_actor === 'function'
                    ? global.stage.get_event_actor(event)
                    : (event.get_source?.() ?? null);
                targetInsidePill = this._isActorInsidePill(target);
            }

            const action = classifyExpandedDismissEvent({
                eventType,
                keySymbol,
                targetInsidePill,
                types: Clutter.EventType,
                escapeKey: Clutter.KEY_Escape,
            });
            if (action === 'collapse-stop') {
                this.setMode('compact');
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        });
    }

    _exitExpandedDismissScope() {
        if (this._expandedScope) {
            this._expandedScope.dispose();
            this._expandedScope = null;
        }

        const grab = this._modalGrab;
        this._modalGrab = null;
        if (grab) {
            try {
                Main.popModal(grab);
            } catch {
                // Modal grab already popped
            }
        }
    }

    _restoreFocusAfterCollapse() {
        const previous = this._previousKeyFocus;
        this._previousKeyFocus = null;

        if (!this._hasLivePill() || isObjectDisposed(global.stage))
            return;

        const currentFocus = global.stage?.get_key_focus?.();
        const focusInsidePill = Boolean(
            this._isActorAlive(currentFocus) &&
            (currentFocus === this._pill || this._pill.contains(currentFocus))
        );
        if (!focusInsidePill)
            return;

        if (this._isActorAlive(previous) && previous !== this._pill && !this._pill.contains(previous)) {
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
            global.stage?.set_key_focus?.(null);
        } catch {
            // Stage unavailable
        }
    }

    _syncEdgeSensor() {
        if (!this._hasLivePill() || !this._edgeBarrier || isObjectDisposed(Main.layoutManager?.uiGroup))
            return;

        const scaleFactor = this._getScaleFactor();
        const shouldSenseEdge = this._fullscreenState.shouldSenseEdge;
        const actualCompactWidth =
            (this._mode === 'compact' && !this._isMicroCapsule ? this._relayoutCache.lastGeometry?.width : null) ??
            this._computeTargetGeometry('compact', {forceFullCompact: true})?.width ??
            Math.round((this._settings.get_int('compact-width') || DEFAULT_COMPACT_WIDTH) * scaleFactor);

        this._edgeBarrier.syncGeometry(actualCompactWidth, scaleFactor);
        this._edgeBarrier.setEnabled(shouldSenseEdge);
    }

    _snapViewsToCompact() {
        const snap = (actor, visible) => {
            if (!this._isActorAlive(actor))
                return;
            actor.remove_all_transitions();
            actor.visible = visible;
            actor.opacity = visible ? 255 : 0;
            actor.translation_y = 0;
            actor.scale_x = 1.0;
            actor.scale_y = 1.0;
        };

        const showMicro = Boolean(this._isMicroCapsule && this._isActorAlive(this._microCapsuleView?.actor));
        snap(this._microCapsuleView?.actor, showMicro);
        snap(this._compactStack, !showMicro);
        snap(this._compactView?.actor, true);
        snap(this._pushBannerView?.actor, false);
        snap(this._expandedView?.actor, false);
    }

    _applyVisibility() {
        if (!this._hasLivePill() || isObjectDisposed(Main.layoutManager?.uiGroup))
            return;

        const {shouldHide, shouldInhibitUnredirect} = this._fullscreenState.getSnapshot();
        if (shouldHide)
            this._cancelHoverTimers();
        if (this._hiddenForFullscreen !== shouldHide) {
            this._hiddenForFullscreen = shouldHide;
            if (shouldHide && this._mode !== 'compact') {
                this.setMode('compact');
                this._snapViewsToCompact();
                this.relayout(false);
            }

            const scaleFactor = this._getScaleFactor();
            const topMargin = Math.round(
                this._getEffectiveTopMargin() * scaleFactor
            );
            const targetHeight =
                this._relayoutCache.lastGeometry?.height ??
                Math.round(this._getCompactHeight() * scaleFactor);
            this._animator.slideFullscreen(this._pill, shouldHide, topMargin, {targetHeight});
            this._syncPillReactivity();
            this._onVisibilityChanged?.(!shouldHide);
        }

        this._unredirectInhibitor?.setInhibited?.(shouldInhibitUnredirect);
        this._syncFullscreenPointerMonitor();
        this._syncEdgeSensor();
    }

    setExpanded(expanded) {
        this._cancelHoverTimers();
        this.setMode(expanded ? 'expanded' : 'compact', {source: 'manual'});
    }

    setEditMode(enabled) {
        if (!this._hasLivePill())
            return false;

        const nextEdit = Boolean(enabled && this._mode === 'expanded');
        if (this._editMode === nextEdit)
            return false;

        this._editMode = nextEdit;
        this._cancelHoverTimers();
        this._expandedView?.setEditMode?.(nextEdit);
        this.relayout(true, 'resize');
        return true;
    }

    toggleEditMode() {
        if (!this._hasLivePill())
            return false;
        if (this._mode !== 'expanded')
            this.setMode('expanded', {source: 'manual'});
        return this.setEditMode(!this._editMode);
    }

    showPushNotification(item) {
        if (!this._pushBannerView || !this._hasLivePill())
            return;
        if (!this._settings.get_boolean('show-notification-banners'))
            return;

        this._pushBannerView.setNotification(item);

        if (this._mode === 'expanded')
            return;

        const revealingInFullscreen = this._fullscreenState.revealForNotification();

        this._cancelFullscreenHideTimer();

        if (this._mode === 'push')
            this.relayout(true, 'resize');
        else
            this.setMode('push');

        if (revealingInFullscreen)
            this._applyVisibility();

        this._schedulePushDismiss(PUSH_AUTO_DISMISS_MS);
    }

    setMode(nextMode, {source = 'manual', focus = false} = {}) {
        this._cancelHoverTimers();
        if (!this._hasLivePill() || this._mode === nextMode || !this._isActorAlive(this._surface))
            return;

        const prevMode = this._mode;
        const prevMicro = this._isMicroCapsule;
        this._mode = nextMode;
        this._workspaceScroll.reset();
        this._volumeScroll.reset();

        if (nextMode === 'compact') {
            this._microRevealed = Boolean(this._hasLivePill() && this._pill.hover);
            this._isMicroCapsule = this._shouldBeMicroCapsule();
        } else {
            this._microRevealed = false;
            this._isMicroCapsule = false;
        }

        if (nextMode !== 'push')
            this._cancelPushTimer();

        if (nextMode === 'expanded') {
            this._shrinkingFromExpanded = false;
            this._expandSource = source;
            this._surface.add_style_class_name('nomon-island-pill-expanded');
            this._previousKeyFocus = global.stage?.get_key_focus?.() ?? null;
            this._enterExpandedDismissScope();
            if (focus) {
                this._expandedScope?.idle(() => {
                    if (!this._destroyed && this._mode === 'expanded')
                        this._expandedView.focusDefault?.();
                    return false;
                });
            }
        } else {
            if (this._editMode) {
                this._editMode = false;
                this._expandedView?.setEditMode?.(false);
            }
            this._shrinkingFromExpanded = nextMode === 'compact' && prevMode === 'expanded';
            this._expandSource = null;
            this._surface.remove_style_class_name('nomon-island-pill-expanded');
            this._exitExpandedDismissScope();
            if (prevMode === 'expanded')
                this._restoreFocusAfterCollapse();
        }

        const hideActor = actor => {
            if (!this._isActorAlive(actor))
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
            if (nextMode === 'push' && prevMicro && this._isActorAlive(this._microCapsuleView?.actor)) {
                this._animator.crossfadeViews(
                    this._microCapsuleView.actor,
                    this._compactStack,
                    true,
                    () => !this._destroyed && this._mode === 'push'
                );
            } else if (nextMode === 'compact' && this._isMicroCapsule &&
                this._isActorAlive(this._microCapsuleView?.actor)) {
                this._animator.crossfadeViews(
                    this._microCapsuleView.actor,
                    this._compactStack,
                    false,
                    () => !this._destroyed && this._mode === 'compact' && this._isMicroCapsule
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
                () => !this._destroyed && this._mode === nextMode,
                {immediate: this._hiddenForFullscreen}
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
                ? (prevMicro && this._isActorAlive(this._microCapsuleView?.actor)
                    ? this._microCapsuleView.actor
                    : this._compactStack)
                : (this._isMicroCapsule && this._isActorAlive(this._microCapsuleView?.actor)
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
                () => !this._destroyed && this._mode === nextMode
            );
        }

        this.relayout(true, expanding ? 'expand' : 'collapse');

        if (nextMode === 'compact' && this._fullscreenState.canRehide({
            mode: this._mode,
            menuOpen: this._menuOpen,
            pointerHolding: this._isPointerHoldingReveal(),
        }))
            this._scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
    }

    _computeCompactDimensions(scaleFactor, compactBase, scaledCompactHeight) {
        const rawExtra = this._compactView.getExtraWidth(scaleFactor);
        const extraWidth = Number.isFinite(rawExtra) ? Math.max(0, rawExtra) : 0;
        const chromeAllowance = Math.round(4 * scaleFactor);
        const verticalChromeAllowance = Math.round((this._isTopHuggingMode() ? 1 : 2) * scaleFactor);
        const natCompactWidth = this._measureNaturalWidth(this._compactView.actor);
        const width = computeCompactWidth({
            compactBase,
            measuredNaturalWidth: natCompactWidth,
            chromeAllowance,
            fallbackExtraWidth: extraWidth,
            activityExtraWidth: this._hasActiveActivity ? Math.round(ACTIVITY_EXTRA_WIDTH * scaleFactor) : 0,
            recordingExtraWidth: this._isRecording ? Math.round(RECORDING_EXTRA_WIDTH * scaleFactor) : 0,
        });
        const natCompactHeight = this._measureNaturalHeight(this._compactView.actor, width);
        const requiredCompactHeight = natCompactHeight > 0 ? natCompactHeight + verticalChromeAllowance : 0;
        const height = Math.max(scaledCompactHeight, requiredCompactHeight);
        return {width, height};
    }

    _computeTargetGeometry(mode = this._mode, {forceFullCompact = false} = {}) {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor ||
            !Number.isFinite(monitor.width) || !Number.isFinite(monitor.height) ||
            monitor.width < MIN_PILL_DIMENSION || monitor.height < MIN_PILL_DIMENSION)
            return null;

        const useMicroCapsule = Boolean(
            !forceFullCompact &&
            mode === 'compact' &&
            this._isMicroCapsule &&
            this._microCapsuleView
        );
        this._syncCompactViewStyle();
        this._syncMicroCapsuleStyle();

        const scaleFactor = this._getScaleFactor();
        const scaledCompactHeight = Math.max(
            MIN_PILL_DIMENSION,
            Math.round(this._getCompactHeight() * scaleFactor)
        );
        const edgeMargin = Math.round(16 * scaleFactor);

        const topMargin = Math.max(
            0,
            Math.round(this._getEffectiveTopMargin(useMicroCapsule) * scaleFactor)
        );

        const rawCompact = this._settings.get_int('compact-width');
        const compactBase = Math.max(
            MIN_PILL_DIMENSION,
            Math.round(
                (Number.isFinite(rawCompact) && rawCompact > 0 ? rawCompact : DEFAULT_COMPACT_WIDTH) *
                scaleFactor
            )
        );

        const rawExpanded = this._settings.get_int('expanded-width');
        const expandedBase = Math.max(
            MIN_PILL_DIMENSION,
            Math.round(
                (Number.isFinite(rawExpanded) && rawExpanded > 0 ? rawExpanded : DEFAULT_EXPANDED_WIDTH) *
                scaleFactor
            )
        );

        let width;
        let height;

        if (mode === 'expanded') {
            const minExpandedWidth = this._measureMinWidth(this._expandedView.actor);
            width = Math.max(expandedBase, minExpandedWidth);
            const preferred = this._expandedView.getPreferredHeight(width);
            height = Number.isFinite(preferred) && preferred > 0 ? preferred : scaledCompactHeight;
        } else if (mode === 'push' && this._pushBannerView) {
            const compactDims = this._computeCompactDimensions(
                scaleFactor,
                compactBase,
                scaledCompactHeight
            );
            width = Math.max(Math.round(PUSH_BANNER_WIDTH * scaleFactor), compactDims.width);
            const natBannerHeight = this._measureNaturalHeight(this._pushBannerView.actor, width);
            let bannerHeight;
            if (natBannerHeight > 0) {
                bannerHeight = natBannerHeight;
            } else {
                const rawFallback = this._pushBannerView.getPreferredHeight?.();
                bannerHeight = Number.isFinite(rawFallback) && rawFallback > 0
                    ? Math.ceil(rawFallback)
                    : scaledCompactHeight;
            }
            height = compactDims.height + bannerHeight;
        } else if (useMicroCapsule) {
            const microStyle = computeMicroCapsuleStyle({
                topHuggingMode: this._isTopHuggingMode(),
            });
            const natMicroWidth = this._measureNaturalWidth(this._microCapsuleView.actor);
            width = computeMicroCapsuleWidth({
                measuredNaturalWidth: natMicroWidth,
                dotCount: this._microCapsuleView.getDotCount?.() ?? 1,
                hasStatusDot: Boolean(this._microCapsuleView.hasStatusDot?.()),
                scaleFactor,
            });
            height = Math.max(MIN_PILL_DIMENSION, Math.round(microStyle.height * scaleFactor));
        } else {
            const compactDims = this._computeCompactDimensions(
                scaleFactor,
                compactBase,
                scaledCompactHeight
            );
            width = compactDims.width;
            height = compactDims.height;
        }

        const monitorWidth = Math.round(monitor.width);
        const monitorHeight = Math.round(monitor.height);
        const monitorX = Number.isFinite(monitor.x) ? Math.round(monitor.x) : 0;
        const monitorY = Number.isFinite(monitor.y) ? Math.round(monitor.y) : 0;

        const maxWidth = monitorWidth > edgeMargin * 2 ? monitorWidth - edgeMargin * 2 : monitorWidth;
        width = Math.max(MIN_PILL_DIMENSION, Math.round(Math.min(width, maxWidth)));

        const maxHeight = Math.max(MIN_PILL_DIMENSION, monitorHeight - topMargin);
        height = Math.max(MIN_PILL_DIMENSION, Math.round(Math.min(height, maxHeight)));

        const x = this._inOverview
            ? Math.max(monitorX, monitorX + monitorWidth - width - edgeMargin)
            : monitorX + Math.round((monitorWidth - width) / 2);
        const y = monitorY + topMargin;

        return {x, y, width, height};
    }

    relayout(animate = true, kind = 'resize') {
        if (!this._hasLivePill())
            return;

        const geometry = this._computeTargetGeometry();
        if (!geometry)
            return;

        const hadValidLayout = this._relayoutCache.hasValidLayout;
        const decision = this._relayoutCache.evaluate(geometry, animate);
        if (!decision.shouldApply) {
            if (this._shrinkingFromExpanded)
                this._shrinkingFromExpanded = false;
            this._syncSurfaceRadius(decision.geometry ?? geometry);
            this._syncEdgeSensor();
            return;
        }
        this._syncSurfaceRadius(decision.geometry ?? geometry);

        if (!hadValidLayout && !this._hiddenForFullscreen)
            this._pill.visible = true;

        this._syncMenuAnchor(decision.geometry);

        this._animator.morphPill(this._pill, decision.geometry, {
            kind,
            animate: decision.animate && !this._hiddenForFullscreen,
            surface: this._surface,
            onShrinkingChanged: shrinking => {
                if (this._destroyed)
                    return;
                if (!shrinking && this._shrinkingFromExpanded) {
                    this._shrinkingFromExpanded = false;
                    this._syncSurfaceRadius(this._relayoutCache.lastGeometry);
                }
                if (this._isShrinking === shrinking)
                    return;
                this._isShrinking = shrinking;
                this._syncPillReactivity();
            },
        });
        this._syncEdgeSensor();
    }
}
