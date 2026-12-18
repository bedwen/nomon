/**
 * logic/motionMath.js
 *
 * Single responsibility: pure, Clutter/St-free transition timing math,
 * interrupted-crossfade state preservation, shrink transition normalization,
 * generation-counter guards, horizontal scroll targeting, and relayout
 * geometry equality caching for Nomon Island.
 */

export const MIN_DIMENSION = 1;
export const MIN_SCALE = 0.05;
export const MAX_SCALE = 10.0;
export const SHRINK_MAX_SCALE = 1.35;
export const SHRINK_MAX_ASPECT_RATIO = 1.25;
export const SHRINK_MIN_OPACITY = 204;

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
 * Computes a GPU-composited starting transform (translation, clamped
 * uniform-biased scale, and subtle opacity ramp) for shrinking the pill into
 * its target compact geometry.
 *
 * The caller commits the target compact layout bounds once at shrink start
 * (0 per-frame Clutter relayouts) and eases these compositor properties to
 * identity (translation 0, scale 1.0, opacity 255). Bounding both the maximum
 * scale (SHRINK_MAX_SCALE) and X/Y aspect divergence (SHRINK_MAX_ASPECT_RATIO)
 * prevents border-radius squashing or rectangular corner artifacts on large
 * expanded-to-compact collapses.
 */
export function computeShrinkCompositorTransform({
    curX = 0,
    curY = 0,
    curW = MIN_DIMENSION,
    curH = MIN_DIMENSION,
    curTx = 0,
    curTy = 0,
    curSx = 1.0,
    curSy = 1.0,
    targetX = 0,
    targetY = 0,
    targetW = MIN_DIMENSION,
    targetH = MIN_DIMENSION,
} = {}) {
    const start = computeShrinkTransitionStart({
        curX,
        curY,
        curW,
        curH,
        curTx,
        curTy,
        curSx,
        curSy,
    });

    const safeTargetX = finiteOr(targetX, 0);
    const safeTargetY = finiteOr(targetY, 0);
    const safeTargetW = Math.max(MIN_DIMENSION, finiteOr(targetW, MIN_DIMENSION));
    const safeTargetH = Math.max(MIN_DIMENSION, finiteOr(targetH, MIN_DIMENSION));

    const visCenterX = start.x + start.width / 2;
    const targetCenterX = safeTargetX + safeTargetW / 2;
    const translationX = visCenterX - targetCenterX;
    const translationY = start.y - safeTargetY;

    const rawSx = clamp(start.width / safeTargetW, MIN_SCALE, MAX_SCALE);
    const rawSy = clamp(start.height / safeTargetH, MIN_SCALE, MAX_SCALE);

    let scaleX = clamp(rawSx, MIN_SCALE, SHRINK_MAX_SCALE);
    let scaleY = clamp(rawSy, MIN_SCALE, SHRINK_MAX_SCALE);

    // Keep X/Y scale ratio bounded so rounded capsule corners never squash
    if (scaleX > scaleY * SHRINK_MAX_ASPECT_RATIO)
        scaleX = scaleY * SHRINK_MAX_ASPECT_RATIO;
    else if (scaleY > scaleX * SHRINK_MAX_ASPECT_RATIO)
        scaleY = scaleX * SHRINK_MAX_ASPECT_RATIO;

    const maxExcess = Math.max(
        scaleX > 0 ? rawSx / scaleX : 1.0,
        scaleY > 0 ? rawSy / scaleY : 1.0
    );
    const clamped = maxExcess > 1.001;
    const clampFraction = clamped ? clamp((maxExcess - 1.0) / 1.5, 0, 1) : 0;
    const opacity = clamped
        ? Math.round(255 - (255 - SHRINK_MIN_OPACITY) * clampFraction)
        : 255;

    return {
        translationX,
        translationY,
        scaleX,
        scaleY,
        opacity,
        clamped,
    };
}
