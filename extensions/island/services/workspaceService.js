/**
 * services/workspaceService.js
 *
 * Single responsibility: observe GNOME Shell's global.workspace_manager via
 * ResourceTracker, expose workspace state and switching helpers with safe
 * bounds clamping and timestamps, and translate discrete/smooth scroll events
 * into throttled workspace steps without runaway jumping.
 */

import GLib from 'gi://GLib';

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
        getNowMs = () => GLib.get_monotonic_time() / 1000,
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

export class WorkspaceService {
    constructor(tracker, onChange, {
        workspaceManager = globalThis.global?.workspace_manager ?? null,
        getCurrentTime = () => globalThis.global?.get_current_time?.() ?? 0,
    } = {}) {
        this._tracker = tracker;
        this._scope = tracker.createScope();
        this._onChange = onChange;
        this._workspaceManager = workspaceManager;
        this._getCurrentTime = getCurrentTime;
        this._destroyed = false;
        this._lastState = null;

        if (this._workspaceManager) {
            const onUpdate = () => this._emit();
            this._scope.connect(this._workspaceManager, 'active-workspace-changed', onUpdate);
            this._scope.connect(this._workspaceManager, 'notify::n-workspaces', onUpdate);
            this._scope.connect(this._workspaceManager, 'workspace-added', onUpdate);
            this._scope.connect(this._workspaceManager, 'workspace-removed', onUpdate);
            this._scope.connect(this._workspaceManager, 'workspaces-reordered', onUpdate);
        }

        this._tracker.addCleanup(() => this.destroy());

        this._emit();
    }

    get activeIndex() {
        return this.getState().activeIndex;
    }

    get displayIndex() {
        return this.getState().displayIndex;
    }

    get count() {
        return this.getState().count;
    }

    getState() {
        if (this._destroyed || !this._workspaceManager) {
            return {
                activeIndex: -1,
                displayIndex: 1,
                count: 0,
            };
        }

        const rawCount = typeof this._workspaceManager.get_n_workspaces === 'function'
            ? this._workspaceManager.get_n_workspaces()
            : this._workspaceManager.n_workspaces;
        const count = Number.isFinite(rawCount) ? Math.max(0, Math.trunc(rawCount)) : 0;

        if (count === 0) {
            return {
                activeIndex: -1,
                displayIndex: 1,
                count: 0,
            };
        }

        const rawActive = typeof this._workspaceManager.get_active_workspace_index === 'function'
            ? this._workspaceManager.get_active_workspace_index()
            : 0;
        const activeIndex = Number.isFinite(rawActive)
            ? Math.max(0, Math.min(count - 1, Math.trunc(rawActive)))
            : 0;

        return {
            activeIndex,
            displayIndex: activeIndex + 1,
            count,
        };
    }

    _getSafeTimestamp() {
        try {
            const ts = this._getCurrentTime?.();
            return Number.isFinite(ts) && ts >= 0 ? Math.trunc(ts) : 0;
        } catch {
            return 0;
        }
    }

    activateWorkspace(index) {
        if (this._destroyed || !this._workspaceManager)
            return false;

        if (!Number.isFinite(index))
            return false;

        const target = Math.trunc(index);
        const {activeIndex, count} = this.getState();
        if (count <= 0 || target < 0 || target >= count)
            return false;

        if (target === activeIndex)
            return false;

        const workspace = this._workspaceManager.get_workspace_by_index?.(target);
        if (!workspace || typeof workspace.activate !== 'function')
            return false;

        workspace.activate(this._getSafeTimestamp());
        return true;
    }

    switchRelative(delta) {
        if (this._destroyed || !this._workspaceManager)
            return false;

        if (!Number.isFinite(delta) || delta === 0)
            return false;

        const {activeIndex, count} = this.getState();
        if (count <= 1 || activeIndex < 0)
            return false;

        const step = Math.abs(delta) < 1 ? Math.sign(delta) : Math.trunc(delta);
        const target = Math.max(0, Math.min(count - 1, activeIndex + step));
        if (target === activeIndex)
            return false;

        return this.activateWorkspace(target);
    }

    _emit() {
        if (this._destroyed)
            return;

        const state = this.getState();
        if (this._lastState &&
            this._lastState.activeIndex === state.activeIndex &&
            this._lastState.count === state.count)
            return;

        this._lastState = state;
        this._onChange?.(state);
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._scope?.dispose();
        this._scope = null;
        this._workspaceManager = null;
        this._onChange = null;
        this._lastState = null;
    }
}
