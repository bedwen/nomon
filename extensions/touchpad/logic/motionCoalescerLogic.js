/**
 * extensions/touchpad/logic/motionCoalescerLogic.js
 *
 * Pure frame-interval motion delta coalescer for Layer 2 pointer input.
 * Accumulates consecutive (dx, dy) deltas without loss and flushes them
 * over a short coalescing interval, or immediately before discrete events.
 * Zero GI, Shell, or UI imports.
 */

export const DEFAULT_MOTION_COALESCE_MS = 16;

export class MotionCoalescer {
    /**
     * @param {object} options
     * @param {number} [options.intervalMs=16]
     * @param {(ms: number, cb: () => void) => number} options.scheduleTimeout
     * @param {(id: number) => void} options.removeSource
     * @param {(dx: number, dy: number, time: number) => void} options.onFlush
     */
    constructor({
        intervalMs = DEFAULT_MOTION_COALESCE_MS,
        scheduleTimeout,
        removeSource,
        onFlush,
    }) {
        this._intervalMs = Number.isFinite(intervalMs) && intervalMs > 0
            ? Math.floor(intervalMs)
            : DEFAULT_MOTION_COALESCE_MS;
        this._scheduleTimeout = scheduleTimeout;
        this._removeSource = removeSource;
        this._onFlush = onFlush;

        this._pendingDx = 0;
        this._pendingDy = 0;
        this._pendingTime = 0;
        this._hasPending = false;
        this._timerId = 0;
    }

    /**
     * @returns {boolean}
     */
    get hasPending() {
        return this._hasPending;
    }

    /**
     * Accumulate a motion delta and schedule a coalesced flush if not already armed.
     *
     * @param {number} dx
     * @param {number} dy
     * @param {number} [time=0]
     */
    push(dx, dy, time = 0) {
        if (!Number.isFinite(dx) || !Number.isFinite(dy))
            return;
        if (dx === 0 && dy === 0)
            return;

        this._pendingDx += dx;
        this._pendingDy += dy;
        this._pendingTime = time;
        this._hasPending = true;

        if (!this._timerId && typeof this._scheduleTimeout === 'function') {
            this._timerId = this._scheduleTimeout(this._intervalMs, () => {
                this._timerId = 0;
                this._deliverPending();
            });
        }
    }

    /**
     * Immediately flush any accumulated motion delta (e.g. before a click or scroll)
     * and cancel any pending coalescing timer.
     */
    flush() {
        if (this._timerId) {
            const id = this._timerId;
            this._timerId = 0;
            this._removeSource?.(id);
        }
        this._deliverPending();
    }

    /**
     * Cancel any pending coalescing timer and discard accumulated deltas without
     * invoking `onFlush`. Safe to call multiple times.
     */
    cancel() {
        if (this._timerId) {
            const id = this._timerId;
            this._timerId = 0;
            this._removeSource?.(id);
        }
        this._pendingDx = 0;
        this._pendingDy = 0;
        this._pendingTime = 0;
        this._hasPending = false;
    }

    /** @private */
    _deliverPending() {
        if (!this._hasPending)
            return;

        const dx = this._pendingDx;
        const dy = this._pendingDy;
        const time = this._pendingTime;
        this._pendingDx = 0;
        this._pendingDy = 0;
        this._pendingTime = 0;
        this._hasPending = false;

        if (dx !== 0 || dy !== 0)
            this._onFlush?.(dx, dy, time);
    }
}
