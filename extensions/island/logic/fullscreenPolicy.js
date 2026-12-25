/**
 * logic/fullscreenPolicy.js
 *
 * Single responsibility: pure, GNOME/Clutter-free visibility, hover-expand,
 * transient notification reveal, expanded dismiss, micro-capsule resting, and
 * shell menu anchor restoration policies for Nomon Island.
 */

import {finiteOr} from './motionMath.js';

export const DEFAULT_HOLD_CORRIDOR_MARGIN_X = 8;
export const DEFAULT_HOLD_CORRIDOR_MARGIN_Y = 8;
export const DEFAULT_HOLD_CORRIDOR_MIN_HEIGHT = 24;

export const FULLSCREEN_PHASES = Object.freeze({
    NORMAL: 'normal',
    HIDDEN: 'hidden',
    REVEALED_HOVER: 'revealed-hover',
    REVEALED_SHORTCUT: 'revealed-shortcut',
    REVEALED_NOTIFICATION: 'revealed-notification',
});

/**
 * Pure guard for hover-to-expand eligibility (both on pointer enter and in the
 * delayed hover-open timer callback).
 * Ensures the island only auto-expands from hover when expand-on-hover is
 * enabled, while alive, visible, outside fullscreen / fullscreen edge-reveal
 * peek, outside Activities Overview, and still in compact mode.
 */
export function canHoverExpand({
    expandOnHover = true,
    destroyed = false,
    hiddenForFullscreen = false,
    inFullscreen = false,
    fullscreenPeek = false,
    inOverview = false,
    mode = 'compact',
    microPillMode = false,
    shrinkingFromExpanded = false,
    shelfDragActive = false,
} = {}) {
    return Boolean(
        expandOnHover &&
        !microPillMode &&
        !shrinkingFromExpanded &&
        !shelfDragActive &&
        !destroyed &&
        !hiddenForFullscreen &&
        !inFullscreen &&
        !fullscreenPeek &&
        !inOverview &&
        mode === 'compact'
    );
}

/**
 * Pure state evaluation for fullscreen visibility and top-edge barrier sensing.
 *
 * - Hides the island only when a fullscreen window is active on the primary
 *   monitor, Activities Overview is closed, and the island is neither being
 *   peeked by the user nor temporarily revealed for an incoming notification.
 * - Enables the top-edge reveal barrier only while hidden for fullscreen,
 *   outside Overview, and when fullscreen hover-reveal is enabled.
 */
export function computeFullscreenVisibility({
    inFullscreen = false,
    inOverview = false,
    fullscreenPeek = false,
    fullscreenNotificationReveal = false,
    hoverRevealEnabled = true,
} = {}) {
    const isRevealed = Boolean(fullscreenPeek || fullscreenNotificationReveal);
    const shouldHide = Boolean(inFullscreen && !inOverview && !isRevealed);
    const shouldSenseEdge = Boolean(inFullscreen && !inOverview && shouldHide && hoverRevealEnabled);
    return {shouldHide, shouldSenseEdge};
}

/**
 * Pure guard for deciding whether a transient fullscreen reveal (edge hover
 * peek or incoming push notification reveal) should tuck away.
 * Never rehides while the pointer hovers the pill, while the island is not in
 * compact mode, while a shell menu (Quick Settings / Calendar) is open, or
 * while Activities Overview is active.
 */
export function shouldRehideFullscreenPeek({
    inFullscreen = false,
    inOverview = false,
    fullscreenPeekViaHover = false,
    fullscreenNotificationReveal = false,
    pillHover = false,
    mode = 'compact',
    menuOpen = false,
} = {}) {
    return Boolean(
        inFullscreen &&
        !inOverview &&
        (fullscreenPeekViaHover || fullscreenNotificationReveal) &&
        !pillHover &&
        mode === 'compact' &&
        !menuOpen
    );
}

/**
 * Pure guard for deciding whether an incoming notification should trigger a
 * live push banner (both in normal mode and fullscreen), respecting the
 * show-notification-banners setting and Do Not Disturb (except critical).
 */
export function shouldDeliverPushNotification({
    showNotificationBanners = true,
    doNotDisturb = false,
    isCritical = false,
} = {}) {
    if (!showNotificationBanners)
        return false;
    if (doNotDisturb && !isCritical)
        return false;
    return true;
}

/**
 * Single-source-of-truth pure state machine for fullscreen visibility,
 * top-edge reveal sensing, pointer-corridor monitoring, and Mutter unredirect
 * inhibition.
 *
 * Explicit phases:
 * - 'normal': no fullscreen hiding active (either not fullscreen or hide-in-fullscreen = false)
 * - 'hidden': fullscreen + hide-in-fullscreen = true, island tucked away
 * - 'revealed-hover': transient top-edge hover/push reveal while fullscreen
 * - 'revealed-shortcut': persistent shortcut reveal while fullscreen
 * - 'revealed-notification': transient push notification reveal while fullscreen
 */
export class FullscreenStateMachine {
    constructor({
        monitorInFullscreen = false,
        hideInFullscreen = true,
        inOverview = false,
        hoverRevealEnabled = true,
        monitorHasCoveringWindow = false,
        topPanelHidden = false,
        legacyUnredirectPolicy = false,
    } = {}) {
        this._monitorInFullscreen = Boolean(monitorInFullscreen);
        this._hideInFullscreen = Boolean(hideInFullscreen);
        this._inOverview = Boolean(inOverview);
        this._hoverRevealEnabled = Boolean(hoverRevealEnabled);
        this._monitorHasCoveringWindow = Boolean(monitorHasCoveringWindow);
        this._topPanelHidden = Boolean(topPanelHidden);
        this._legacyUnredirectPolicy = Boolean(legacyUnredirectPolicy);
        this._shortcutEscalated = false;
        this._phase = this.effectiveFullscreenHiding
            ? FULLSCREEN_PHASES.HIDDEN
            : FULLSCREEN_PHASES.NORMAL;
    }

    get phase() {
        return this._phase;
    }

    get monitorInFullscreen() {
        return this._monitorInFullscreen;
    }

    get hideInFullscreen() {
        return this._hideInFullscreen;
    }

    get inOverview() {
        return this._inOverview;
    }

    get hoverRevealEnabled() {
        return this._hoverRevealEnabled;
    }

    get monitorHasCoveringWindow() {
        return this._monitorHasCoveringWindow;
    }

    get topPanelHidden() {
        return this._topPanelHidden;
    }

    get effectiveFullscreenHiding() {
        return Boolean(this._monitorInFullscreen && this._hideInFullscreen);
    }

    get isRevealed() {
        return (
            this._phase === FULLSCREEN_PHASES.REVEALED_HOVER ||
            this._phase === FULLSCREEN_PHASES.REVEALED_SHORTCUT ||
            this._phase === FULLSCREEN_PHASES.REVEALED_NOTIFICATION
        );
    }

    get isTransientReveal() {
        return (
            this._phase === FULLSCREEN_PHASES.REVEALED_HOVER ||
            this._phase === FULLSCREEN_PHASES.REVEALED_NOTIFICATION
        );
    }

    get shouldHide() {
        return Boolean(
            this.effectiveFullscreenHiding &&
            !this._inOverview &&
            this._phase === FULLSCREEN_PHASES.HIDDEN
        );
    }

    get shouldSenseEdge() {
        return Boolean(this.shouldHide && this._hoverRevealEnabled);
    }

    /**
     * Inhibit Mutter direct scanout (unredirect) only when Nomon Island is
     * visibly shown outside Activities Overview and a window on the primary
     * monitor could actually trigger unredirect (either a fullscreen window or
     * a maximized/full-monitor covering window while the top panel is hidden
     * with affectsStruts: false). Releases unredirect whenever shouldHide is
     * true, in Overview, or when no covering/fullscreen window is present so
     * desktop compositing and fullscreen games/video retain direct scanout.
     */
    get shouldInhibitUnredirect() {
        if (this.shouldHide)
            return false;
        if (this._legacyUnredirectPolicy)
            return true;
        if (this._inOverview)
            return false;
        return Boolean(
            this._monitorInFullscreen ||
            (this._topPanelHidden && this._monitorHasCoveringWindow)
        );
    }

    /**
     * Monitor stage pointer motion ONLY during transient fullscreen reveals
     * outside Overview.
     */
    get shouldMonitorPointer() {
        return Boolean(
            this.effectiveFullscreenHiding &&
            !this._inOverview &&
            this.isTransientReveal
        );
    }

    getSnapshot() {
        return {
            phase: this._phase,
            monitorInFullscreen: this._monitorInFullscreen,
            hideInFullscreen: this._hideInFullscreen,
            inOverview: this._inOverview,
            hoverRevealEnabled: this._hoverRevealEnabled,
            monitorHasCoveringWindow: this._monitorHasCoveringWindow,
            topPanelHidden: this._topPanelHidden,
            effectiveFullscreenHiding: this.effectiveFullscreenHiding,
            isRevealed: this.isRevealed,
            isTransientReveal: this.isTransientReveal,
            shouldHide: this.shouldHide,
            shouldSenseEdge: this.shouldSenseEdge,
            shouldInhibitUnredirect: this.shouldInhibitUnredirect,
            shouldMonitorPointer: this.shouldMonitorPointer,
        };
    }

    setFullscreenState({
        monitorInFullscreen = this._monitorInFullscreen,
        hideInFullscreen = this._hideInFullscreen,
        hoverRevealEnabled = this._hoverRevealEnabled,
        monitorHasCoveringWindow = undefined,
        topPanelHidden = undefined,
    } = {}) {
        const nextMonitorFs = Boolean(monitorInFullscreen);
        const nextHideFs = Boolean(hideInFullscreen);
        const nextHoverReveal = Boolean(hoverRevealEnabled);

        this._monitorInFullscreen = nextMonitorFs;
        this._hideInFullscreen = nextHideFs;
        this._hoverRevealEnabled = nextHoverReveal;

        if (monitorHasCoveringWindow !== undefined || topPanelHidden !== undefined) {
            this._legacyUnredirectPolicy = false;
            if (monitorHasCoveringWindow !== undefined)
                this._monitorHasCoveringWindow = Boolean(monitorHasCoveringWindow);
            if (topPanelHidden !== undefined)
                this._topPanelHidden = Boolean(topPanelHidden);
        }

        if (!this.effectiveFullscreenHiding) {
            this._phase = FULLSCREEN_PHASES.NORMAL;
            this._shortcutEscalated = false;
        } else if (this._phase === FULLSCREEN_PHASES.NORMAL) {
            this._phase = FULLSCREEN_PHASES.HIDDEN;
            this._shortcutEscalated = false;
        } else if (!this._hoverRevealEnabled && this._phase === FULLSCREEN_PHASES.REVEALED_HOVER) {
            this._phase = FULLSCREEN_PHASES.HIDDEN;
            this._shortcutEscalated = false;
        }

        return this.getSnapshot();
    }

    setHoverRevealEnabled(enabled) {
        return this.setFullscreenState({hoverRevealEnabled: Boolean(enabled)});
    }

    setOverview(inOverview) {
        this._inOverview = Boolean(inOverview);
        if (this.isTransientReveal) {
            this._phase = this.effectiveFullscreenHiding
                ? FULLSCREEN_PHASES.HIDDEN
                : FULLSCREEN_PHASES.NORMAL;
            this._shortcutEscalated = false;
        }
        return this.getSnapshot();
    }

    revealFromEdgeHover() {
        if (!this.effectiveFullscreenHiding || this._inOverview || !this._hoverRevealEnabled)
            return false;

        if (this._phase === FULLSCREEN_PHASES.REVEALED_SHORTCUT)
            return false;

        this._phase = FULLSCREEN_PHASES.REVEALED_HOVER;
        this._shortcutEscalated = false;
        return true;
    }

    toggleShortcut({mode = 'compact'} = {}) {
        if (!this.effectiveFullscreenHiding || this._inOverview)
            return {handled: false, revealed: false};

        if (this._phase === FULLSCREEN_PHASES.HIDDEN) {
            this._phase = FULLSCREEN_PHASES.REVEALED_SHORTCUT;
            this._shortcutEscalated = false;
            return {handled: true, revealed: true};
        }

        if (mode !== 'expanded' && !this._shortcutEscalated) {
            this._phase = FULLSCREEN_PHASES.REVEALED_SHORTCUT;
            this._shortcutEscalated = true;
            return {handled: false, revealed: true};
        }

        this._phase = FULLSCREEN_PHASES.HIDDEN;
        this._shortcutEscalated = false;
        return {handled: true, revealed: false};
    }

    revealForNotification() {
        if (!this.effectiveFullscreenHiding || this._inOverview)
            return false;

        if (this._phase !== FULLSCREEN_PHASES.HIDDEN)
            return false;

        this._phase = FULLSCREEN_PHASES.REVEALED_NOTIFICATION;
        this._shortcutEscalated = false;
        return true;
    }

    canRehide({mode = 'compact', menuOpen = false, pointerHolding = false} = {}) {
        return Boolean(
            this.effectiveFullscreenHiding &&
            !this._inOverview &&
            this.isTransientReveal &&
            !pointerHolding &&
            mode === 'compact' &&
            !menuOpen
        );
    }

    rehide({mode = 'compact', menuOpen = false, pointerHolding = false} = {}) {
        if (!this.canRehide({mode, menuOpen, pointerHolding}))
            return false;

        this._phase = FULLSCREEN_PHASES.HIDDEN;
        this._shortcutEscalated = false;
        return true;
    }
}

/**
 * Pure hit-test for the top-edge fullscreen reveal / hold corridor.
 * Covers BOTH:
 * 1. The pill bounds bridged to monitorY (closing the top-margin dead zone)
 *    with optional horizontal/vertical forgiveness margins (marginX, marginY).
 * 2. When `segment` is provided, the active top-edge trigger segment corridor
 *    [segment.x1 - marginX, segment.x2 + marginX] x [segment.y, segment.y + corridorHeight]
 *    so sliding horizontally from the trigger point to the pill never drops out.
 */
export function isPointerInTopRevealZone(
    pointerX,
    pointerY,
    geometry,
    monitorY = 0,
    {
        segment = null,
        marginX = 0,
        marginY = 0,
        corridorHeight = null,
    } = {}
) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY) || !Number.isFinite(monitorY))
        return false;

    const safeMarginX = Math.max(0, finiteOr(marginX, 0));
    const safeMarginY = Math.max(0, finiteOr(marginY, 0));

    const hasValidGeometry = Boolean(
        geometry &&
        Number.isFinite(geometry.x) &&
        Number.isFinite(geometry.y) &&
        Number.isFinite(geometry.width) &&
        Number.isFinite(geometry.height) &&
        geometry.width > 0 &&
        geometry.height > 0
    );

    if (hasValidGeometry) {
        const inPillBridge =
            pointerX >= geometry.x - safeMarginX &&
            pointerX <= geometry.x + geometry.width + safeMarginX &&
            pointerY >= monitorY &&
            pointerY <= geometry.y + geometry.height + safeMarginY;
        if (inPillBridge)
            return true;
    }

    const hasValidSegment = Boolean(
        segment &&
        Number.isFinite(segment.x1) &&
        Number.isFinite(segment.x2) &&
        Number.isFinite(segment.y) &&
        Number.isFinite(segment.height) &&
        segment.x2 > segment.x1 &&
        segment.height > 0
    );

    if (hasValidSegment) {
        const effectiveHeight = Number.isFinite(corridorHeight) && corridorHeight > 0
            ? corridorHeight
            : Math.max(segment.height, segment.height + safeMarginY);
        const inEdgeCorridor =
            pointerX >= segment.x1 - safeMarginX &&
            pointerX <= segment.x2 + safeMarginX &&
            pointerY >= segment.y &&
            pointerY <= segment.y + effectiveHeight;
        if (inEdgeCorridor)
            return true;
    }

    return false;
}

/**
 * Classifies a captured stage/modal event while the island is expanded.
 * Returns 'collapse-stop' to collapse to compact mode and stop propagation,
 * or 'propagate' to let interactive controls inside the pill handle the event.
 */
export function classifyExpandedDismissEvent({
    eventType,
    keySymbol = null,
    targetInsidePill = false,
    types = {},
    escapeKey = null,
} = {}) {
    if (escapeKey !== null && eventType === types.KEY_PRESS && keySymbol === escapeKey)
        return 'collapse-stop';

    if ((eventType === types.BUTTON_PRESS || eventType === types.TOUCH_BEGIN) && !targetInsidePill)
        return 'collapse-stop';

    return 'propagate';
}

/**
 * Pure policy helper deciding whether a shell popup (Quick Settings or Calendar)
 * opened from Nomon Island should anchor beneath the Island capsule.
 * Always anchors when a live Island anchor actor is available, regardless of
 * whether GNOME's top panel is hidden or visible.
 */
export function shouldAnchorShellMenu({
    hasAnchorActor = false,
    anchorDisposed = false,
} = {}) {
    return Boolean(hasAnchorActor && !anchorDisposed);
}

/**
 * Pure policy helper deciding whether a shell popup (Quick Settings or Calendar)
 * opened natively (e.g. Super+S / menu.toggle() bypassing Island buttons) should
 * be anchored and centered beneath the live Island capsule.
 * Only anchors when the menu just opened, hide-top-panel is active, the menu is
 * not already anchored by ShellMenuService, and a live Island anchor exists.
 */
export function shouldAnchorNativeShellMenu({
    isOpen = false,
    hideTopPanel = false,
    alreadyAnchored = false,
    hasAnchorActor = false,
    anchorDisposed = false,
} = {}) {
    return Boolean(
        isOpen &&
        hideTopPanel &&
        !alreadyAnchored &&
        shouldAnchorShellMenu({hasAnchorActor, anchorDisposed})
    );
}

/**
 * Pure policy helper deciding whether an anchored shell popup must re-apply
 * centered BoxPointer positioning right after menu.open().
 * GNOME Shell's QuickSettingsMenu constructs PopupMenu with arrowAlignment = 0,
 * and PopupMenu.open() calls boxPointer.setPosition(sourceActor, arrowAlignment),
 * overwriting centered alignment (0.5) even when sourceActor is unchanged.
 */
export function shouldRepositionAnchoredMenuAfterOpen({
    shouldAnchor = false,
    isOpen = false,
} = {}) {
    return Boolean(shouldAnchor && isOpen);
}

/**
 * Pure lifecycle decision helper for ShellMenuService deferred anchor restore.
 * Prevents restoring an unmapped panel sourceActor while the BoxPointer close
 * animation is still visible, while guaranteeing restoration once closed and
 * hidden (and never restoring during a rapid re-open).
 */
export function shouldRestoreMenuAnchor({
    event = '',
    isOpen = false,
    boxPointerVisible = false,
} = {}) {
    if (isOpen)
        return false;

    if (event === 'open-state-changed')
        return !boxPointerVisible;

    if (event === 'menu-closed')
        return true;

    if (event === 'notify-visible')
        return !boxPointerVisible;

    return false;
}

/**
 * Pure state guard for deciding whether the island should rest in its
 * Micro-Capsule (mini dot pill) state.
 *
 * Rests in Micro-Capsule only when micro-pill-mode is enabled, the island is
 * in compact mode, not hovered/revealed, outside Activities Overview, no shell
 * menu is open, and not hidden or temporarily revealed in fullscreen.
 */
export function shouldRestInMicroCapsule({
    microPillMode = false,
    mode = 'compact',
    hovered = false,
    inOverview = false,
    menuOpen = false,
    fullscreenPeek = false,
    fullscreenNotificationReveal = false,
    hiddenForFullscreen = false,
    shelfDragActive = false,
} = {}) {
    return Boolean(
        microPillMode &&
        mode === 'compact' &&
        !hovered &&
        !inOverview &&
        !menuOpen &&
        !fullscreenPeek &&
        !fullscreenNotificationReveal &&
        !hiddenForFullscreen &&
        !shelfDragActive
    );
}

/**
 * Single-source-of-truth pure policy resolving effective Micro-Capsule mode,
 * whether the island should currently rest in Micro-Capsule form, and whether
 * transient `microRevealed` hover state must be cleared.
 *
 * Cleanly separates the user's explicit `micro-pill-mode` preference from
 * environmental state (`insetActive`, `topEdgeWindowActive`, `monitorInFullscreen`):
 * - While Nomon Inset framing is active outside fullscreen, shows the full
 *   compact pill above inset windows without mutating `micro-pill-mode`.
 * - Otherwise enables micro-capsule mode when `userMicroPillMode` is enabled OR
 *   when a window touches the primary monitor's top edge outside fullscreen.
 * - Clears `microRevealed` whenever micro-capsule mode is inactive, while hidden
 *   or revealed in fullscreen, in Activities Overview, or outside compact mode.
 */
export function resolveMicroCapsuleState({
    userMicroPillMode = false,
    insetActive = false,
    topEdgeWindowActive = false,
    monitorInFullscreen = false,
    mode = 'compact',
    hovered = false,
    inOverview = false,
    menuOpen = false,
    microRevealed = false,
    fullscreenPeek = false,
    fullscreenNotificationReveal = false,
    hiddenForFullscreen = false,
    shelfDragActive = false,
} = {}) {
    const effectiveMicroMode = Boolean(
        !(insetActive && !monitorInFullscreen) &&
        (userMicroPillMode || (topEdgeWindowActive && !monitorInFullscreen))
    );

    const clearMicroRevealed = Boolean(
        !effectiveMicroMode ||
        hiddenForFullscreen ||
        fullscreenPeek ||
        fullscreenNotificationReveal ||
        inOverview ||
        mode !== 'compact'
    );

    const effectiveHovered = Boolean(hovered || (microRevealed && !clearMicroRevealed));
    const shouldRestMicro = shouldRestInMicroCapsule({
        microPillMode: effectiveMicroMode,
        mode,
        hovered: effectiveHovered,
        inOverview,
        menuOpen,
        fullscreenPeek,
        fullscreenNotificationReveal,
        hiddenForFullscreen,
        shelfDragActive,
    });

    return {
        effectiveMicroMode,
        shouldRestMicro,
        clearMicroRevealed,
    };
}
