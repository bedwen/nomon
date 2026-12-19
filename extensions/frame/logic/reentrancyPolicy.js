/**
 * logic/reentrancyPolicy.js
 *
 * Single responsibility: pure per-window operation token and suppression-window
 * policy preventing resize/unmaximize feedback loops on Wayland GNOME Shell 50
 * (including alongside ubuntu-dock and tiling-assistant).
 */

export const DEFAULT_SUPPRESSION_MS = 300;

export class ReentrancyGuard {
    constructor({suppressionMs = DEFAULT_SUPPRESSION_MS} = {}) {
        this._suppressionMs = Number.isFinite(suppressionMs) && suppressionMs >= 0
            ? suppressionMs
            : DEFAULT_SUPPRESSION_MS;
        this._tokens = new Map();
        this._suppressedUntil = new Map();
    }

    /**
     * Issues a new monotonic operation token for `windowKey`. Any earlier
     * deferred idle callback holding an older token becomes stale.
     */
    nextToken(windowKey) {
        if (windowKey === null || windowKey === undefined)
            return 0;

        const next = (this._tokens.get(windowKey) ?? 0) + 1;
        this._tokens.set(windowKey, next);
        return next;
    }

    /**
     * Returns true if `token` is still the latest active operation for `windowKey`.
     */
    isCurrentToken(windowKey, token) {
        if (windowKey === null || windowKey === undefined || !token)
            return false;

        return this._tokens.get(windowKey) === token;
    }

    /**
     * Marks `windowKey` as suppressed from automatic reactions until
     * `nowMs + durationMs`.
     */
    suppress(windowKey, nowMs, durationMs = this._suppressionMs) {
        if (windowKey === null || windowKey === undefined || !Number.isFinite(nowMs))
            return;

        const safeDuration = Number.isFinite(durationMs) && durationMs >= 0
            ? durationMs
            : this._suppressionMs;
        const until = nowMs + safeDuration;
        const prev = this._suppressedUntil.get(windowKey) ?? -Infinity;
        if (until > prev)
            this._suppressedUntil.set(windowKey, until);
    }

    /**
     * Returns true if automatic reactions for `windowKey` are currently
     * suppressed at `nowMs`. Automatically expires stale entries.
     */
    isSuppressed(windowKey, nowMs) {
        if (windowKey === null || windowKey === undefined || !Number.isFinite(nowMs))
            return false;

        const until = this._suppressedUntil.get(windowKey);
        if (until === undefined)
            return false;

        if (nowMs < until)
            return true;

        this._suppressedUntil.delete(windowKey);
        return false;
    }

    /**
     * Removes all tracked state for a closed/unmanaged window.
     */
    clearWindow(windowKey) {
        if (windowKey === null || windowKey === undefined)
            return;

        this._tokens.delete(windowKey);
        this._suppressedUntil.delete(windowKey);
    }

    /**
     * Clears all tracked tokens and suppression windows (e.g. on disable()).
     */
    clear() {
        this._tokens.clear();
        this._suppressedUntil.clear();
    }

    /**
     * Returns the number of tracked window keys (useful for leak verification).
     */
    get size() {
        return Math.max(this._tokens.size, this._suppressedUntil.size);
    }
}
