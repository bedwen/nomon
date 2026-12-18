/**
 * ui/motionLogic.js
 *
 * Single responsibility: pure, Clutter/St-free transition timing math,
 * interrupted-crossfade state preservation, generation-counter guards, and
 * relayout geometry equality caching for Nomon Island.
 */

export const MIN_DIMENSION = 1;
export const MIN_SCALE = 0.05;
export const MAX_SCALE = 10.0;
export const MIN_COMPACT_HEIGHT = 26;
export const MAX_COMPACT_HEIGHT = 44;
export const DEFAULT_COMPACT_HEIGHT = 32;

const MIN_ANIMATION_DURATION_MS = 40;
const SMALL_DELTA_THRESHOLD_PX = 48;
const DEFAULT_REF_DISTANCE_PX = 240;
const OVERVIEW_REF_DISTANCE_PX = 400;
const MIN_DISTANCE_FACTOR = 0.45;
const MIN_REMAINING_OPACITY_FACTOR = 0.25;

const BASE_MORPH_MS = Object.freeze({
    expand: 380,
    collapse: 280,
    overview: 400,
    resize: 280,
});

export function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

export function finiteOr(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
}

export function sanitizeGeometry(geometry) {
    if (!geometry)
        return null;

    const {x, y, width, height} = geometry;
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(width) || !Number.isFinite(height))
        return null;

    return {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.max(MIN_DIMENSION, Math.round(width)),
        height: Math.max(MIN_DIMENSION, Math.round(height)),
    };
}

export function isSameGeometry(a, b) {
    return Boolean(
        a && b &&
        a.x === b.x &&
        a.y === b.y &&
        a.width === b.width &&
        a.height === b.height
    );
}

/**
 * Caches the last applied island target geometry so animated relayouts can
 * skip redundant morphs while non-animated relayouts (monitors-changed,
 * initial placement) always apply and refresh the cache.
 */
export class RelayoutCache {
    constructor(initialGeometry = null) {
        const sanitized = sanitizeGeometry(initialGeometry);
        this._hasValidLayout = Boolean(sanitized);
        this._lastGeometry = sanitized;
    }

    get hasValidLayout() {
        return this._hasValidLayout;
    }

    get lastGeometry() {
        return this._lastGeometry ? {...this._lastGeometry} : null;
    }

    /**
     * Evaluates whether a target geometry should be applied via morphPill().
     * Returns {shouldApply, animate, geometry}.
     */
    evaluate(geometry, animate = true) {
        const target = sanitizeGeometry(geometry);
        if (!target)
            return {shouldApply: false, animate: false, geometry: null};

        if (!this._hasValidLayout) {
            this._hasValidLayout = true;
            this._lastGeometry = target;
            return {shouldApply: true, animate: false, geometry: target};
        }

        if (animate && isSameGeometry(this._lastGeometry, target))
            return {shouldApply: false, animate: false, geometry: this._lastGeometry};

        this._lastGeometry = target;
        return {shouldApply: true, animate: Boolean(animate), geometry: target};
    }

    reset() {
        this._hasValidLayout = false;
        this._lastGeometry = null;
    }
}

/**
 * Computes distance-aware morph duration and easing mode.
 *
 * - Returns duration 0 when animations are disabled (reduced motion) or when
 *   the visual delta is sub-pixel (< 1 px), so callers snap immediately.
 * - Scales duration proportionally to visual travel distance so small
 *   adjustments finish crisply instead of dragging.
 * - Avoids EASE_OUT_BACK overshoot for small geometry changes (< 48 px).
 */
export function computeMorphTiming({
    kind = 'resize',
    distance = 0,
    speedMultiplier = 1.0,
    animationsEnabled = true,
    modes = {EASE_OUT_QUINT: 'EASE_OUT_QUINT', EASE_OUT_BACK: 'EASE_OUT_BACK'},
} = {}) {
    const fallbackMode = modes.EASE_OUT_QUINT;
    if (!animationsEnabled)
        return {duration: 0, mode: fallbackMode};

    const safeDistance = Math.max(0, finiteOr(distance, 0));
    if (safeDistance < 1)
        return {duration: 0, mode: fallbackMode};

    const baseMs = BASE_MORPH_MS[kind] ?? BASE_MORPH_MS.resize;
    const refDistance = kind === 'overview' ? OVERVIEW_REF_DISTANCE_PX : DEFAULT_REF_DISTANCE_PX;
    const distanceFactor = clamp(
        MIN_DISTANCE_FACTOR + (1 - MIN_DISTANCE_FACTOR) * Math.min(1, safeDistance / refDistance),
        MIN_DISTANCE_FACTOR,
        1.0
    );
    const multiplier = Math.max(0, finiteOr(speedMultiplier, 1.0));
    if (multiplier === 0)
        return {duration: 0, mode: fallbackMode};

    const duration = Math.max(
        MIN_ANIMATION_DURATION_MS,
        Math.round(baseMs * distanceFactor * multiplier)
    );
    const mode = kind === 'expand' && safeDistance >= SMALL_DELTA_THRESHOLD_PX
        ? modes.EASE_OUT_BACK
        : modes.EASE_OUT_QUINT;

    return {duration, mode};
}

/**
 * Computes the starting visual state for an incoming crossfade actor.
 *
 * When interrupting an in-flight fade-out (actor is still visible with
 * opacity > 0), preserves its current visual opacity, scale, and vertical
 * translation instead of snapping to opacity 0.
 */
export function computeCrossfadeIncomingState(actor, {defaultOffsetY = 0, defaultScale = 0.97} = {}) {
    const curOpacity = clamp(finiteOr(actor?.opacity, 0), 0, 255);
    const isInFlight = Boolean(actor?.visible) && curOpacity > 0;

    if (isInFlight) {
        return {
            interrupted: true,
            opacity: curOpacity,
            scaleX: clamp(finiteOr(actor?.scale_x, 1.0), MIN_SCALE, MAX_SCALE),
            scaleY: clamp(finiteOr(actor?.scale_y, 1.0), MIN_SCALE, MAX_SCALE),
            translationY: finiteOr(actor?.translation_y, 0),
            remainingFraction: clamp((255 - curOpacity) / 255, MIN_REMAINING_OPACITY_FACTOR, 1.0),
        };
    }

    return {
        interrupted: false,
        opacity: 0,
        scaleX: defaultScale,
        scaleY: defaultScale,
        translationY: defaultOffsetY,
        remainingFraction: 1.0,
    };
}

/**
 * Monotonic generation guard for mutually exclusive actor animations
 * (e.g., morphPill shrinking completion, or pressFeedback vs. slideFullscreen).
 */
export class GenerationGuard {
    constructor() {
        this._generation = 0;
        this._disposed = false;
    }

    next() {
        if (this._disposed)
            return -1;
        this._generation += 1;
        return this._generation;
    }

    invalidate() {
        this._generation += 1;
    }

    isCurrent(token) {
        return !this._disposed && token > 0 && token === this._generation;
    }

    dispose() {
        this._disposed = true;
        this._generation += 1;
    }
}

/**
 * Per-actor generation guard so an interrupted outgoing actor's fade-out
 * completion callback can never hide the actor after it becomes incoming again.
 */
export class ActorGenerationMap {
    constructor() {
        this._generation = 0;
        this._tokens = new Map();
        this._disposed = false;
    }

    nextFor(actor) {
        if (this._disposed || !actor)
            return -1;
        this._generation += 1;
        this._tokens.set(actor, this._generation);
        return this._generation;
    }

    isCurrent(actor, token) {
        return !this._disposed && Boolean(actor) && token > 0 && this._tokens.get(actor) === token;
    }

    dispose() {
        this._disposed = true;
        this._generation += 1;
        this._tokens.clear();
    }
}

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
} = {}) {
    return Boolean(
        expandOnHover &&
        !destroyed &&
        !hiddenForFullscreen &&
        !inFullscreen &&
        !fullscreenPeek &&
        !inOverview &&
        mode === 'compact'
    );
}

/**
 * Computes the clamped horizontal ScrollView adjustment value needed to keep
 * an actor interval [actorLeft, actorRight] visible inside the current
 * viewport [current, current + pageSize]. Returns null when scrolling is
 * unnecessary or geometry is not yet allocated.
 */
export function computeHorizontalScrollTarget({
    current,
    lower = 0,
    upper,
    pageSize,
    actorLeft,
    actorRight,
} = {}) {
    if (!Number.isFinite(current) || !Number.isFinite(lower) ||
        !Number.isFinite(upper) || !Number.isFinite(pageSize) ||
        !Number.isFinite(actorLeft) || !Number.isFinite(actorRight))
        return null;

    if (pageSize <= 0 || upper <= lower + pageSize || actorRight <= actorLeft)
        return null;

    let target = current;
    if (actorLeft < current)
        target = actorLeft;
    else if (actorRight > current + pageSize)
        target = actorRight - pageSize;

    const maxScroll = Math.max(lower, upper - pageSize);
    const clamped = clamp(target, lower, maxScroll);
    return clamped === current ? null : clamped;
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
 * Resolves and clamps the compact-height preference to the safe [26, 44] px
 * range, falling back to DEFAULT_COMPACT_HEIGHT (32) for invalid values.
 */
export function resolveCompactHeight(rawHeight) {
    if (!Number.isFinite(rawHeight) || rawHeight <= 0)
        return DEFAULT_COMPACT_HEIGHT;

    return clamp(Math.round(rawHeight), MIN_COMPACT_HEIGHT, MAX_COMPACT_HEIGHT);
}

/**
 * Computes compact pill styling metrics derived from compact-height:
 * - borderRadius: Math.round(height / 2) for a true capsule silhouette
 * - verticalPadding: scaled smoothly from 2px (at 26px) to 6px (at 44px)
 * - innerMinHeight: logical height minus the 2px outer surface border
 */
export function computeCompactPillStyle(height) {
    const safeHeight = resolveCompactHeight(height);
    const borderRadius = Math.round(safeHeight / 2);
    const verticalPadding = clamp(Math.round((safeHeight - 20) / 4), 2, 6);
    const innerMinHeight = Math.max(0, safeHeight - 2);
    return {
        height: safeHeight,
        borderRadius,
        verticalPadding,
        innerMinHeight,
    };
}
