/**
 * shared/lifecycle.js
 *
 * Zero-dependency lifecycle and resource tracker.
 * All signals, timers, cancellables, and custom cleanup callbacks registered
 * during enable() are cleanly disposed in disable() to prevent memory leaks.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export class ResourceTracker {
    constructor() {
        this._signals = [];
        this._sources = new Set();
        this._cancellables = new Set();
        this._cleanups = [];
        this._disposed = false;
    }

    /**
     * Connects a GObject signal and disconnects it automatically on dispose().
     */
    connect(object, signal, callback) {
        if (this._disposed || !object)
            return 0;

        const id = object.connect(signal, callback);
        this._signals.push({object, id});
        return id;
    }

    /**
     * Wrapper around GLib.timeout_add. Automatically removes the source when
     * the callback returns false or when dispose() is called.
     */
    timeout(ms, callback, priority = GLib.PRIORITY_DEFAULT) {
        if (this._disposed)
            return 0;

        const id = GLib.timeout_add(priority, ms, () => {
            const keep = callback();
            if (!keep)
                this._sources.delete(id);
            return keep ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });

        this._sources.add(id);
        return id;
    }

    /**
     * Wrapper around GLib.idle_add.
     */
    idle(callback, priority = GLib.PRIORITY_DEFAULT_IDLE) {
        if (this._disposed)
            return 0;

        const id = GLib.idle_add(priority, () => {
            const keep = callback();
            if (!keep)
                this._sources.delete(id);
            return keep ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });

        this._sources.add(id);
        return id;
    }

    /**
     * Cancels a tracked timer or idle source early.
     */
    removeSource(id) {
        if (id && this._sources.has(id)) {
            this._sources.delete(id);
            GLib.Source.remove(id);
        }
    }

    /**
     * Creates a Gio.Cancellable that is automatically cancelled on dispose().
     */
    createCancellable() {
        const cancellable = new Gio.Cancellable();
        if (this._disposed) {
            cancellable.cancel();
            return cancellable;
        }

        this._cancellables.add(cancellable);
        return cancellable;
    }

    /**
     * Registers a custom cleanup function (e.g. actor.destroy(), injection.clear()).
     */
    addCleanup(fn) {
        if (this._disposed) {
            fn();
            return;
        }
        this._cleanups.push(fn);
    }

    /**
     * Leak-free debounce helper for high-frequency events.
     */
    debounce(ms, fn) {
        let timerId = 0;
        return (...args) => {
            if (timerId) {
                this.removeSource(timerId);
                timerId = 0;
            }
            timerId = this.timeout(ms, () => {
                timerId = 0;
                fn(...args);
                return false;
            });
        };
    }

    /**
     * Leak-free throttle helper for high-frequency events.
     */
    throttle(ms, fn) {
        let lastRun = 0;
        let pendingId = 0;
        let lastArgs = null;

        return (...args) => {
            const now = GLib.get_monotonic_time() / 1000;
            const remaining = ms - (now - lastRun);
            lastArgs = args;

            if (remaining <= 0) {
                if (pendingId) {
                    this.removeSource(pendingId);
                    pendingId = 0;
                }
                lastRun = now;
                fn(...lastArgs);
            } else if (!pendingId) {
                pendingId = this.timeout(Math.ceil(remaining), () => {
                    pendingId = 0;
                    lastRun = GLib.get_monotonic_time() / 1000;
                    fn(...lastArgs);
                    return false;
                });
            }
        };
    }

    /**
     * Disposes all tracked resources safely in reverse order.
     */
    dispose() {
        if (this._disposed)
            return;

        this._disposed = true;

        for (const cancellable of this._cancellables) {
            try {
                cancellable.cancel();
            } catch {
                // Already cancelled
            }
        }
        this._cancellables.clear();

        for (const id of this._sources) {
            try {
                GLib.Source.remove(id);
            } catch {
                // Source already removed
            }
        }
        this._sources.clear();

        for (let i = this._signals.length - 1; i >= 0; i--) {
            const {object, id} = this._signals[i];
            try {
                object.disconnect(id);
            } catch {
                // Object already destroyed
            }
        }
        this._signals.length = 0;

        for (let i = this._cleanups.length - 1; i >= 0; i--) {
            try {
                this._cleanups[i]();
            } catch (err) {
                console.error('[Nomon] Cleanup error:', err);
            }
        }
        this._cleanups.length = 0;
    }
}
