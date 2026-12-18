/**
 * logic/fullscreenPolicy.js
 *
 * Single responsibility: pure, GNOME/Clutter-free visibility, hover-expand,
 * transient notification reveal, expanded dismiss, micro-capsule resting, and
 * shell menu anchor restoration policies for Nomon Island.
 */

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
} = {}) {
    return Boolean(
        expandOnHover &&
        !microPillMode &&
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
 * Pure hit-test for the top-edge fullscreen reveal zone.
 * Covers the pill's horizontal span [geometry.x, geometry.x + geometry.width]
 * and vertically from the monitor's top edge (monitorY) through the bottom of
 * the pill (geometry.y + geometry.height), closing the topMargin dead zone.
 */
export function isPointerInTopRevealZone(pointerX, pointerY, geometry, monitorY = 0) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY) || !Number.isFinite(monitorY))
        return false;

    if (!geometry ||
        !Number.isFinite(geometry.x) || !Number.isFinite(geometry.y) ||
        !Number.isFinite(geometry.width) || !Number.isFinite(geometry.height) ||
        geometry.width <= 0 || geometry.height <= 0)
        return false;

    return (
        pointerX >= geometry.x &&
        pointerX <= geometry.x + geometry.width &&
        pointerY >= monitorY &&
        pointerY <= geometry.y + geometry.height
    );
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
} = {}) {
    return Boolean(
        microPillMode &&
        mode === 'compact' &&
        !hovered &&
        !inOverview &&
        !menuOpen &&
        !fullscreenPeek &&
        !fullscreenNotificationReveal &&
        !hiddenForFullscreen
    );
}
