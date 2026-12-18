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
export const TOP_HUGGING_COMPACT_HEIGHT = 24;
export const MICRO_CAPSULE_HEIGHT = 18;
export const MICRO_CAPSULE_MIN_WIDTH = 64;
export const MICRO_CAPSULE_DEFAULT_WIDTH = 68;
export const MICRO_CAPSULE_TOP_MARGIN = 4;
export const MICRO_CAPSULE_COLLAPSE_DELAY_MS = 400;
export const DEFAULT_TOP_EDGE_MARGIN_RATIO = 0.18;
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
    microPillMode = false,
    shrinkingFromExpanded = false,
} = {}) {
    return Boolean(
        expandOnHover &&
        !microPillMode &&
        !shrinkingFromExpanded &&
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
    } = {}) {
        this._monitorInFullscreen = Boolean(monitorInFullscreen);
        this._hideInFullscreen = Boolean(hideInFullscreen);
        this._inOverview = Boolean(inOverview);
        this._hoverRevealEnabled = Boolean(hoverRevealEnabled);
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
     * Inhibit Mutter fullscreen unredirect ONLY while a fullscreen window is
     * active on the primary monitor AND the island is visibly displayed over it
     * outside Overview. Keeps unredirect enabled while tucked away so games and
     * fullscreen video retain direct scanout.
     */
    get shouldInhibitUnredirect() {
        return Boolean(
            this._monitorInFullscreen &&
            !this._inOverview &&
            !this.shouldHide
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
    } = {}) {
        const nextMonitorFs = Boolean(monitorInFullscreen);
        const nextHideFs = Boolean(hideInFullscreen);
        const nextHoverReveal = Boolean(hoverRevealEnabled);

        this._monitorInFullscreen = nextMonitorFs;
        this._hideInFullscreen = nextHideFs;
        this._hoverRevealEnabled = nextHoverReveal;

        if (!this.effectiveFullscreenHiding) {
            this._phase = FULLSCREEN_PHASES.NORMAL;
        } else if (this._phase === FULLSCREEN_PHASES.NORMAL) {
            this._phase = FULLSCREEN_PHASES.HIDDEN;
        } else if (!this._hoverRevealEnabled && this._phase === FULLSCREEN_PHASES.REVEALED_HOVER) {
            this._phase = FULLSCREEN_PHASES.HIDDEN;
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
        }
        return this.getSnapshot();
    }

    revealFromEdgeHover() {
        if (!this.effectiveFullscreenHiding || this._inOverview || !this._hoverRevealEnabled)
            return false;

        if (this._phase === FULLSCREEN_PHASES.REVEALED_SHORTCUT)
            return false;

        this._phase = FULLSCREEN_PHASES.REVEALED_HOVER;
        return true;
    }

    toggleShortcut() {
        if (!this.effectiveFullscreenHiding)
            return {handled: false, revealed: false};

        if (this._phase === FULLSCREEN_PHASES.HIDDEN) {
            this._phase = FULLSCREEN_PHASES.REVEALED_SHORTCUT;
            return {handled: true, revealed: true};
        }

        this._phase = FULLSCREEN_PHASES.HIDDEN;
        return {handled: true, revealed: false};
    }

    revealForNotification() {
        if (!this.effectiveFullscreenHiding || this._inOverview)
            return false;

        if (this._phase !== FULLSCREEN_PHASES.HIDDEN)
            return false;

        this._phase = FULLSCREEN_PHASES.REVEALED_NOTIFICATION;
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
 * Resolves the effective top margin (px) for the island pill.
 * - Returns 0 in slim top-hugging mode so the pill attaches flush to the top
 *   screen edge without reserving workspace struts.
 * - Returns MICRO_CAPSULE_TOP_MARGIN (4px) when resting in floating
 *   micro-capsule mode so it floats subtly away from the screen edge.
 */
export function computeEffectiveTopMargin(
    rawTopMargin,
    topHuggingMode = false,
    {microCapsule = false} = {}
) {
    if (topHuggingMode)
        return 0;

    if (microCapsule)
        return MICRO_CAPSULE_TOP_MARGIN;

    if (!Number.isFinite(rawTopMargin))
        return 0;

    return Math.max(0, Math.round(rawTopMargin));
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

/**
 * Computes logical styling metrics for the resting Micro-Capsule.
 * - Always 18px tall with a 9px capsule radius (applied to bottom corners only
 *   when top-hugging mode is also active).
 * - Floats 4px from the top edge unless top-hugging mode pins it to 0px.
 */
export function computeMicroCapsuleStyle({topHuggingMode = false} = {}) {
    const height = MICRO_CAPSULE_HEIGHT;
    return {
        height,
        minWidth: MICRO_CAPSULE_MIN_WIDTH,
        defaultWidth: MICRO_CAPSULE_DEFAULT_WIDTH,
        borderRadius: Math.round(height / 2),
        topMargin: topHuggingMode ? 0 : MICRO_CAPSULE_TOP_MARGIN,
        verticalPadding: topHuggingMode ? 1 : 2,
        horizontalPadding: 10,
        innerMinHeight: Math.max(0, height - (topHuggingMode ? 1 : 2)),
    };
}

/**
 * Computes scaled Micro-Capsule width (px) from measured natural width once
 * mapped on stage, or falls back to a clean dot-count estimate around 64-76px
 * before mapping.
 */
export function computeMicroCapsuleWidth({
    measuredNaturalWidth = 0,
    dotCount = 1,
    hasStatusDot = false,
    scaleFactor = 1,
} = {}) {
    const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const minWidth = Math.max(MIN_DIMENSION, Math.round(MICRO_CAPSULE_MIN_WIDTH * safeScale));
    const safeNat = finiteOr(measuredNaturalWidth, 0);

    if (safeNat > 0) {
        const chromeAllowance = Math.round(4 * safeScale);
        return Math.max(minWidth, Math.ceil(safeNat) + chromeAllowance);
    }

    const safeDots = clamp(Math.round(finiteOr(dotCount, 1)), 1, 5);
    const activeDashWidth = 12;
    const inactiveDotWidth = 4;
    const dotSpacing = 4;
    const dotsContentWidth = activeDashWidth + (safeDots - 1) * (inactiveDotWidth + dotSpacing);
    const statusWidth = hasStatusDot ? 9 : 0;
    const paddingAndChrome = 24;
    const logicalWidth = Math.max(
        MICRO_CAPSULE_DEFAULT_WIDTH,
        dotsContentWidth + statusWidth + paddingAndChrome
    );
    return Math.max(minWidth, Math.round(logicalWidth * safeScale));
}

/**
 * Resolves the single subtle status accent dot shown inside the Micro-Capsule.
 * Priority: screen recording (red) > unread notifications (accent) > active media (green) > none.
 */
export function resolveMicroCapsuleStatus({
    isRecording = false,
    hasUnreadNotifications = false,
    mediaPlaying = false,
} = {}) {
    if (isRecording)
        return 'recording';
    if (hasUnreadNotifications)
        return 'notification';
    if (mediaPlaying)
        return 'media';
    return 'none';
}

/**
 * Resolves the effective compact pill height (px).
 * Uses the slimmer TOP_HUGGING_COMPACT_HEIGHT (24px) when top-hugging mode is
 * active; otherwise resolves compact-height within [26, 44] px.
 */
export function computeEffectiveCompactHeight(rawHeight, topHuggingMode = false) {
    if (topHuggingMode)
        return TOP_HUGGING_COMPACT_HEIGHT;

    return resolveCompactHeight(rawHeight);
}

/**
 * Computes compact pill styling metrics derived from compact-height:
 * - In floating mode (topHuggingMode = false):
 *   - borderRadius: Math.round(height / 2) for a true capsule silhouette
 *   - verticalPadding: scaled smoothly from 2px (at 26px) to 6px (at 44px)
 *   - innerMinHeight: logical height minus the 2px outer surface border
 * - In slim top-hugging mode (topHuggingMode = true):
 *   - height: TOP_HUGGING_COMPACT_HEIGHT (24px)
 *   - borderRadius: 12px (applied to bottom corners only)
 *   - verticalPadding: 1px to keep compact icons and labels unclipped
 *   - innerMinHeight: logical height minus the 1px bottom border (top border is 0)
 */
export function computeCompactPillStyle(height, {topHuggingMode = false} = {}) {
    if (topHuggingMode) {
        const safeHeight = TOP_HUGGING_COMPACT_HEIGHT;
        return {
            height: safeHeight,
            borderRadius: Math.round(safeHeight / 2),
            verticalPadding: 1,
            innerMinHeight: Math.max(0, safeHeight - 1),
        };
    }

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

/**
 * Computes the continuous visual starting rectangle for a geometry-eased shrink
 * transition (e.g. expanded -> compact). When interrupting an in-flight FLIP
 * transform (scale != 1 or translation != 0), returns the current visual bounds
 * so the pill can normalize its surface transform to 1:1 without any jump.
 */
export function computeShrinkTransitionStart({
    curX = 0,
    curY = 0,
    curW = MIN_DIMENSION,
    curH = MIN_DIMENSION,
    curTx = 0,
    curTy = 0,
    curSx = 1.0,
    curSy = 1.0,
} = {}) {
    const safeX = finiteOr(curX, 0);
    const safeY = finiteOr(curY, 0);
    const safeW = Math.max(MIN_DIMENSION, finiteOr(curW, MIN_DIMENSION));
    const safeH = Math.max(MIN_DIMENSION, finiteOr(curH, MIN_DIMENSION));
    const safeTx = finiteOr(curTx, 0);
    const safeTy = finiteOr(curTy, 0);
    const safeSx = clamp(finiteOr(curSx, 1.0), MIN_SCALE, MAX_SCALE);
    const safeSy = clamp(finiteOr(curSy, 1.0), MIN_SCALE, MAX_SCALE);

    const hasActiveTransform =
        Math.abs(safeSx - 1.0) > 0.001 ||
        Math.abs(safeSy - 1.0) > 0.001 ||
        Math.abs(safeTx) > 0.5 ||
        Math.abs(safeTy) > 0.5;

    const visW = Math.max(MIN_DIMENSION, Math.round(safeW * safeSx));
    const visH = Math.max(MIN_DIMENSION, Math.round(safeH * safeSy));
    const visCenterX = safeX + safeW / 2 + safeTx;
    const visX = Math.round(visCenterX - visW / 2);
    const visY = Math.round(safeY + safeTy);

    return {
        x: visX,
        y: visY,
        width: visW,
        height: visH,
        needsSnap: hasActiveTransform,
    };
}

/**
 * Resolves the inline surface border-radius (px) for the pill surface.
 * - In compact mode while shrinking from expanded, keeps at least 24px so the
 *   transition starts smoothly from the expanded card's 24px corners and Cairo
 *   clamps the radius naturally to height/2 as the pill reaches capsule height.
 * - In settled compact mode, uses the exact capsule radius Math.round(height/2).
 * - Outside compact mode, returns null so CSS rules (.nomon-island-pill /
 *   .nomon-island-pill-expanded) control the radius.
 */
export function computeSurfaceBorderRadius({
    mode = 'compact',
    compactRadius = Math.round(DEFAULT_COMPACT_HEIGHT / 2),
    isShrinkingFromExpanded = false,
    expandedRadius = 24,
} = {}) {
    if (mode !== 'compact')
        return null;

    const safeCompactRadius = Math.max(1, Math.round(finiteOr(compactRadius, Math.round(DEFAULT_COMPACT_HEIGHT / 2))));
    if (isShrinkingFromExpanded) {
        const safeExpandedRadius = Math.max(1, Math.round(finiteOr(expandedRadius, 24)));
        return Math.max(safeCompactRadius, safeExpandedRadius);
    }

    return safeCompactRadius;
}

/**
 * Formats the inline surface style string for a resolved compact border radius.
 * - Returns null when radius is null (non-compact modes defer to stylesheet).
 * - In top-hugging mode, flattens top corners (`0 0 <r>px <r>px`) and removes
 *   the top border (`border-top-width: 0`) for a clean top-edge notch.
 */
export function formatCompactSurfaceStyle(radius, {topHuggingMode = false} = {}) {
    if (radius === null || radius === undefined || !Number.isFinite(radius))
        return null;

    const safeRadius = Math.max(1, Math.round(radius));
    if (topHuggingMode)
        return `border-radius: 0 0 ${safeRadius}px ${safeRadius}px; border-top-width: 0;`;

    return `border-radius: ${safeRadius}px;`;
}

/**
 * Computes the safe top-edge fullscreen reveal segment on the primary monitor:
 * - Spans a generous central portion of the primary monitor's top edge (~64%
 *   by default via `edgeMarginRatio = 0.18` on each side) so natural upward
 *   mouse flicks/bumps reliably trigger without needing a dead-center bullseye,
 *   while keeping the top-left GNOME Hot Corner, left browser tabs (e.g. x=180
 *   on 1280px), and top-right window controls safely excluded.
 * - Still honors `compactWidth + sensorPaddingX * 2` on narrower screens,
 *   clamped to `[scaledEdgeMarginX, primaryMonitor.width - scaledEdgeMarginX]`.
 * - Subtracts any horizontal span covered by a monitor positioned directly
 *   above the primary monitor so vertical pointer travel is never blocked.
 */
export function computeTopEdgeSegment({
    primaryMonitor,
    monitors = null,
    compactWidth = 0,
    scaleFactor = 1,
    sensorPaddingX = 24,
    edgeMarginX = 64,
    edgeMarginRatio = DEFAULT_TOP_EDGE_MARGIN_RATIO,
    adjacentMarginX = 16,
    minBarrierWidth = 48,
    hoverStripHeight = 6,
} = {}) {
    if (!primaryMonitor || !Number.isFinite(primaryMonitor.width) || primaryMonitor.width <= 0)
        return null;

    const scale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const scaledPaddingX = Math.round(sensorPaddingX * scale);
    const scaledEdgeMarginX = Math.round(edgeMarginX * scale);
    const scaledAdjacentMarginX = Math.round(adjacentMarginX * scale);
    const scaledMinWidth = Math.round(minBarrierWidth * scale);
    const stripHeight = Math.max(2, Math.round(hoverStripHeight * scale));

    const hardMaxWidth = primaryMonitor.width - scaledEdgeMarginX * 2;
    if (hardMaxWidth < scaledMinWidth)
        return null;

    const safeMarginRatio = Number.isFinite(edgeMarginRatio)
        ? clamp(edgeMarginRatio, 0, 0.45)
        : DEFAULT_TOP_EDGE_MARGIN_RATIO;
    const safeEdgeMarginX = Math.max(
        scaledEdgeMarginX,
        Math.round(primaryMonitor.width * safeMarginRatio)
    );
    const centralSpanWidth = Math.max(0, primaryMonitor.width - safeEdgeMarginX * 2);

    const safeCompactWidth = Number.isFinite(compactWidth) && compactWidth > 0
        ? Math.round(compactWidth)
        : 0;
    const desiredWidth = Math.max(
        centralSpanWidth,
        safeCompactWidth + scaledPaddingX * 2,
        scaledMinWidth
    );
    const width = Math.min(desiredWidth, hardMaxWidth);
    const initialX1 = primaryMonitor.x + Math.round((primaryMonitor.width - width) / 2);
    const initialX2 = initialX1 + width;
    const y = primaryMonitor.y;

    let segments = [{x1: initialX1, x2: initialX2}];
    const allMonitors = Array.isArray(monitors) && monitors.length > 0 ? monitors : [primaryMonitor];

    for (const other of allMonitors) {
        if (!other || other === primaryMonitor)
            continue;

        // Only monitors extending above the primary monitor's top edge can be blocked
        if (other.y >= y || other.y + other.height < y)
            continue;

        const blockStart = other.x - scaledAdjacentMarginX;
        const blockEnd = other.x + other.width + scaledAdjacentMarginX;
        const nextSegments = [];

        for (const seg of segments) {
            if (blockEnd <= seg.x1 || blockStart >= seg.x2) {
                nextSegments.push(seg);
            } else {
                if (blockStart > seg.x1)
                    nextSegments.push({x1: seg.x1, x2: blockStart});
                if (blockEnd < seg.x2)
                    nextSegments.push({x1: blockEnd, x2: seg.x2});
            }
        }

        segments = nextSegments;
        if (segments.length === 0)
            return null;
    }

    const monitorCenterX = primaryMonitor.x + primaryMonitor.width / 2;
    let best = null;
    for (const seg of segments) {
        const segWidth = seg.x2 - seg.x1;
        if (segWidth < scaledMinWidth)
            continue;

        if (!best) {
            best = seg;
            continue;
        }

        const bestWidth = best.x2 - best.x1;
        if (segWidth > bestWidth) {
            best = seg;
        } else if (segWidth === bestWidth) {
            const segDist = Math.abs((seg.x1 + seg.x2) / 2 - monitorCenterX);
            const bestDist = Math.abs((best.x1 + best.x2) / 2 - monitorCenterX);
            if (segDist < bestDist)
                best = seg;
        }
    }

    if (!best)
        return null;

    return {x1: best.x1, x2: best.x2, y, height: stripHeight};
}

/**
 * Pure hit-test for whether pointer coordinates (pointerX, pointerY) fall
 * within an active top-edge fullscreen sensor segment {x1, x2, y, height}.
 */
export function isPointerInTopEdgeSegment(pointerX, pointerY, segment) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY) || !segment)
        return false;

    const {x1, x2, y, height} = segment;
    if (!Number.isFinite(x1) || !Number.isFinite(x2) ||
        !Number.isFinite(y) || !Number.isFinite(height) ||
        x2 <= x1 || height <= 0)
        return false;

    return (
        pointerX >= x1 &&
        pointerX <= x2 &&
        pointerY >= y &&
        pointerY <= y + height
    );
}

/**
 * Computes compact pill width dynamically from the measured natural width of
 * visible compact content once mapped on stage, using compactBase strictly as
 * a minimum width floor (without stacking hardcoded extra-width estimates).
 * Falls back to compactBase + fallback extras only before the actor is mapped
 * on stage (measuredNaturalWidth <= 0).
 */
export function computeCompactWidth({
    compactBase = 150,
    measuredNaturalWidth = 0,
    chromeAllowance = 4,
    fallbackExtraWidth = 0,
    activityExtraWidth = 0,
    recordingExtraWidth = 0,
} = {}) {
    const safeBase = Math.max(MIN_DIMENSION, Math.round(finiteOr(compactBase, MIN_DIMENSION)));
    const safeNat = finiteOr(measuredNaturalWidth, 0);
    const safeChrome = Math.max(0, Math.round(finiteOr(chromeAllowance, 0)));

    if (safeNat > 0)
        return Math.max(safeBase, Math.ceil(safeNat) + safeChrome);

    const safeExtra =
        Math.max(0, Math.round(finiteOr(fallbackExtraWidth, 0))) +
        Math.max(0, Math.round(finiteOr(activityExtraWidth, 0))) +
        Math.max(0, Math.round(finiteOr(recordingExtraWidth, 0)));
    return Math.max(MIN_DIMENSION, safeBase + safeExtra);
}
