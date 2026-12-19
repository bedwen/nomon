/**
 * services/unredirectInhibitor.js
 *
 * Single responsibility: balanced, single-owner wrapper around GNOME Shell 50's
 * public global.compositor.disable_unredirect() / enable_unredirect() APIs.
 *
 * Guarantees:
 * - Strictly idempotent: repeated setInhibited(true) calls invoke
 *   disable_unredirect() at most once.
 * - Balanced teardown: setInhibited(false) and dispose() (wired into
 *   ResourceTracker) always invoke enable_unredirect() if currently inhibited,
 *   so fullscreen unredirect is never leaked on rehide, fullscreen exit, or
 *   extension disable().
 * - Zero Shell imports so it can be unit-tested directly in GJS.
 */

function defaultIsDisposed(obj) {
    if (!obj)
        return true;
    if (typeof obj.is_finalized === 'function') {
        try {
            return Boolean(obj.is_finalized());
        } catch {
            return true;
        }
    }
    return false;
}

export class UnredirectInhibitor {
    constructor(tracker, {
        getCompositor = () => globalThis.global?.compositor ?? null,
        isDisposed = defaultIsDisposed,
    } = {}) {
        this._getCompositor = getCompositor;
        this._isDisposed = isDisposed;
        this._inhibited = false;
        this._disposing = false;
        this._disposed = false;

        tracker?.addCleanup?.(() => this.dispose());
    }

    get inhibited() {
        return this._inhibited;
    }

    get disposed() {
        return this._disposed;
    }

    setInhibited(inhibited) {
        if (this._disposed)
            return false;

        const next = Boolean(inhibited);
        if (next === this._inhibited)
            return this._inhibited;

        const compositor = this._getCompositor?.();
        if (!compositor || this._isDisposed?.(compositor)) {
            if (!next)
                this._inhibited = false;
            return this._inhibited;
        }

        if (next) {
            if (typeof compositor.disable_unredirect !== 'function')
                return false;
            try {
                compositor.disable_unredirect();
                this._inhibited = true;
            } catch (err) {
                if (!this._disposing && !this._isDisposed?.(compositor))
                    console.warn(`[nomon-island] Failed to disable unredirect: ${err?.message ?? err}`);
            }
        } else {
            this._inhibited = false;
            if (typeof compositor.enable_unredirect === 'function') {
                try {
                    compositor.enable_unredirect();
                } catch (err) {
                    if (!this._disposing && !this._isDisposed?.(compositor))
                        console.warn(`[nomon-island] Failed to enable unredirect: ${err?.message ?? err}`);
                }
            }
        }

        return this._inhibited;
    }

    dispose() {
        if (this._disposed)
            return;

        this._disposing = true;
        try {
            if (this._inhibited)
                this.setInhibited(false);
        } finally {
            this._disposing = false;
            this._disposed = true;
            this._getCompositor = null;
            this._isDisposed = null;
        }
    }
}
