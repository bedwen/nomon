/**
 * logic/workspaceLogic.js
 *
 * Single responsibility: pure, GNOME/Clutter-free workspace indicator style
 * normalization, compact dot-window slicing, and throttled scroll step logic.
 */

const DEFAULT_SMOOTH_THRESHOLD = 1.0;
const DEFAULT_SMOOTH_COOLDOWN_MS = 180;
const DEFAULT_SMOOTH_RESET_GAP_MS = 250;
export const DEFAULT_VOLUME_SCROLL_STEP = 0.05;
export const WORKSPACE_INDICATOR_STYLES = Object.freeze({
    DOTS: 'dots',
    NUMBERS: 'numbers',
});
export const MAX_COMPACT_WORKSPACE_DOTS = 5;

export function normalizeWorkspaceIndicatorStyle(style) {
    return style === WORKSPACE_INDICATOR_STYLES.DOTS
        ? WORKSPACE_INDICATOR_STYLES.DOTS
        : WORKSPACE_INDICATOR_STYLES.NUMBERS;
}

/**
 * Computes a centered sliding window of workspace indices for compact dot mode
 * so high workspace counts (8-12+) stay compact and never crowd the clock.
 */
export function computeCompactDotWindow(activeIndex, count, maxVisible = MAX_COMPACT_WORKSPACE_DOTS) {
    const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
    if (safeCount <= 0) {
        return {
            start: 0,
            end: 0,
            activeIndex: -1,
            hasMoreLeft: false,
            hasMoreRight: false,
            indices: [],
        };
    }

    const safeActive = Number.isFinite(activeIndex)
        ? Math.max(0, Math.min(safeCount - 1, Math.trunc(activeIndex)))
        : 0;
    const safeMax = Number.isFinite(maxVisible) && maxVisible >= 1
        ? Math.trunc(maxVisible)
        : MAX_COMPACT_WORKSPACE_DOTS;
    const visibleCount = Math.min(safeCount, safeMax);

    let start = safeActive - Math.floor(visibleCount / 2);
    start = Math.max(0, Math.min(safeCount - visibleCount, start));
    const end = start + visibleCount;

    const indices = [];
    for (let i = start; i < end; i++)
        indices.push(i);

    return {
        start,
        end,
        activeIndex: safeActive,
        hasMoreLeft: start > 0,
        hasMoreRight: end < safeCount,
        indices,
    };
}

export const DEFAULT_SCROLL_DIRECTIONS = Object.freeze({
    UP: 0,
    DOWN: 1,
    LEFT: 2,
    RIGHT: 3,
    SMOOTH: 4,
});

/**
 * Pure, testable controller that converts discrete and smooth Clutter scroll
 * events into bounded single-step workspace deltas (-1, 0, or +1).
 */
export class WorkspaceScrollController {
    constructor({
        threshold = DEFAULT_SMOOTH_THRESHOLD,
        cooldownMs = DEFAULT_SMOOTH_COOLDOWN_MS,
        resetGapMs = DEFAULT_SMOOTH_RESET_GAP_MS,
        allowHorizontal = true,
        getNowMs = () => Date.now(),
    } = {}) {
        this._threshold = Number.isFinite(threshold) && threshold > 0
            ? threshold
            : DEFAULT_SMOOTH_THRESHOLD;
        this._cooldownMs = Number.isFinite(cooldownMs) && cooldownMs >= 0
            ? cooldownMs
            : DEFAULT_SMOOTH_COOLDOWN_MS;
        this._resetGapMs = Number.isFinite(resetGapMs) && resetGapMs >= 0
            ? resetGapMs
            : DEFAULT_SMOOTH_RESET_GAP_MS;
        this._allowHorizontal = Boolean(allowHorizontal);
        this._getNowMs = getNowMs;

        this._smoothAccum = 0;
        this._lastSmoothMs = -Infinity;
        this._lastSwitchMs = -Infinity;
    }

    reset() {
        this._smoothAccum = 0;
        this._lastSmoothMs = -Infinity;
    }

    /**
     * Evaluates a Clutter scroll event and returns -1 (previous workspace),
     * +1 (next workspace), or 0 (no switch).
     */
    handleScrollEvent(event, directions = DEFAULT_SCROLL_DIRECTIONS, nowMs = this._getNowMs()) {
        if (!event || typeof event.get_scroll_direction !== 'function')
            return 0;

        // Ignore emulated discrete events paired with smooth scroll events
        if (typeof event.is_pointer_emulated === 'function' && event.is_pointer_emulated())
            return 0;

        const dir = event.get_scroll_direction();

        if (dir === directions.UP || (this._allowHorizontal && dir === directions.LEFT)) {
            this._smoothAccum = 0;
            this._lastSwitchMs = nowMs;
            return -1;
        }

        if (dir === directions.DOWN || (this._allowHorizontal && dir === directions.RIGHT)) {
            this._smoothAccum = 0;
            this._lastSwitchMs = nowMs;
            return 1;
        }

        if (dir !== directions.SMOOTH)
            return 0;

        if (typeof event.get_scroll_delta !== 'function')
            return 0;

        const [rawDx, rawDy] = event.get_scroll_delta();
        const dx = Number.isFinite(rawDx) ? rawDx : 0;
        const dy = Number.isFinite(rawDy) ? rawDy : 0;

        return this.handleSmoothDelta(dx, dy, nowMs);
    }

    /**
     * Accumulates smooth scroll deltas and triggers at most one workspace step
     * per cooldown window to prevent runaway jumping on touchpads.
     */
    handleSmoothDelta(dx, dy, nowMs = this._getNowMs()) {
        if (nowMs - this._lastSmoothMs > this._resetGapMs)
            this._smoothAccum = 0;
        this._lastSmoothMs = nowMs;

        const delta = this._allowHorizontal && Math.abs(dx) > Math.abs(dy) ? dx : dy;
        if (!Number.isFinite(delta) || delta === 0) {
            this._smoothAccum = 0;
            return 0;
        }

        if (this._smoothAccum !== 0 && Math.sign(delta) !== Math.sign(this._smoothAccum))
            this._smoothAccum = 0;

        this._smoothAccum += delta;

        if (Math.abs(this._smoothAccum) < this._threshold)
            return 0;

        if (nowMs - this._lastSwitchMs < this._cooldownMs) {
            this._smoothAccum = 0;
            return 0;
        }

        const step = this._smoothAccum > 0 ? 1 : -1;
        this._smoothAccum = 0;
        this._lastSwitchMs = nowMs;
        return step;
    }
}

/**
 * Translates a discrete or smooth Clutter scroll event into a signed volume
 * delta (+stepSize for UP / SMOOTH dy < 0, -stepSize for DOWN / SMOOTH dy > 0,
 * or 0 for ignored/emulated/sub-threshold events).
 */
export function resolveVolumeScrollDelta(
    controller,
    event,
    directions = DEFAULT_SCROLL_DIRECTIONS,
    stepSize = DEFAULT_VOLUME_SCROLL_STEP,
    nowMs = undefined
) {
    if (!controller || !Number.isFinite(stepSize) || stepSize <= 0)
        return 0;

    const step = controller.handleScrollEvent(event, directions, nowMs);
    if (step === 0)
        return 0;

    return -step * stepSize;
}
