/**
 * shared/lifecycle.js
 *
 * Zero-dependency lifecycle and resource tracker.
 * All signals, timers, cancellables, and custom cleanup callbacks registered
 * during enable() are cleanly disposed in disable() to prevent memory leaks.
 */

import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';

/**
 * Returns true if `object` is nullish or is a GObject whose underlying C
 * instance has already been disposed/finalized, without emitting Gjs-CRITICAL.
 */
export function isObjectDisposed(object) {
    if (!object)
        return true;

    if (object instanceof GObject.Object) {
        const isFinalizedFn = GObject.Object.prototype?.is_finalized;
        if (typeof isFinalizedFn === 'function') {
            try {
                if (isFinalizedFn.call(object))
                    return true;
            } catch {
                return true;
            }
        }
        try {
            const repr = GObject.Object.prototype.toString.call(object);
            if (repr.includes('(DISPOSED)') || repr.includes('(FINALIZED)'))
                return true;
        } catch {
            return true;
        }
        return false;
    }

    if (typeof object.is_finalized === 'function') {
        try {
            return Boolean(object.is_finalized());
        } catch {
            return true;
        }
    }

    return false;
}

function safeDisconnect(object, id) {
    if (!id || isObjectDisposed(object))
        return;

    if (object instanceof GObject.Object) {
        try {
            if (!GObject.signal_handler_is_connected(object, id))
                return;
        } catch {
            return;
        }
    }

    try {
        object.disconnect(id);
    } catch {
        // Object already destroyed
    }
}

export class ResourceTracker {
    constructor(parent = null) {
        this._parent = parent;
        this._children = new Set();
        this._signals = [];
        this._sources = new Set();
        this._cancellables = new Set();
        this._cancellableHandlers = new Map();
        this._cleanups = [];
        this._disposed = false;
    }

    /**
     * Returns whether this tracker has been disposed.
     */
    get disposed() {
        return this._disposed;
    }

    /**
     * Creates a child ResourceTracker scope tied to this tracker's lifecycle.
     * Disposing the child detaches it from the parent; disposing the parent
     * automatically disposes all active child scopes.
     */
    createScope() {
        const child = new ResourceTracker(this);
        if (this._disposed) {
            child._parent = null;
            child.dispose();
            return child;
        }

        this._children.add(child);
        return child;
    }

    /**
     * Connects a GObject signal and disconnects it automatically on dispose().
     */
    connect(object, signal, callback) {
        if (this._disposed || isObjectDisposed(object))
            return 0;

        const id = object.connect(signal, callback);
        this._signals.push({object, id});
        return id;
    }

    /**
     * Disconnects and untracks a single previously connected signal.
     * Returns true if the signal was found and disconnected, false otherwise.
     */
    disconnect(object, signalId) {
        if (!object || !signalId)
            return false;

        const index = this._signals.findIndex(
            entry => entry.object === object && entry.id === signalId
        );
        if (index === -1)
            return false;

        this._signals.splice(index, 1);
        safeDisconnect(object, signalId);
        return true;
    }

    /**
     * Wrapper around GLib.timeout_add. Automatically removes the source when
     * the callback returns false or when dispose() is called.
     */
    timeout(ms, callback, priority = GLib.PRIORITY_DEFAULT) {
        if (this._disposed)
            return 0;

        const id = GLib.timeout_add(priority, ms, () => {
            let keep = false;
            try {
                keep = Boolean(callback()) && !this._disposed;
            } finally {
                if (!keep)
                    this._sources.delete(id);
            }
            return keep ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });

        this._sources.add(id);
        return id;
    }

    /**
     * Wrapper around GLib.timeout_add_seconds for power-efficient second-granularity
     * timers. Automatically removes the source when the callback returns false
     * or when dispose() is called.
     */
    timeoutSeconds(seconds, callback, priority = GLib.PRIORITY_DEFAULT) {
        if (this._disposed)
            return 0;

        const id = GLib.timeout_add_seconds(priority, seconds, () => {
            let keep = false;
            try {
                keep = Boolean(callback()) && !this._disposed;
            } finally {
                if (!keep)
                    this._sources.delete(id);
            }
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
            let keep = false;
            try {
                keep = Boolean(callback()) && !this._disposed;
            } finally {
                if (!keep)
                    this._sources.delete(id);
            }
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
            try {
                GLib.Source.remove(id);
            } catch {
                // Source already removed
            }
            return true;
        }
        return false;
    }

    /**
     * Prunes any disposed or already-cancelled cancellables from tracking.
     */
    _pruneCancellables() {
        for (const existing of this._cancellables) {
            if (isObjectDisposed(existing) || existing.is_cancelled()) {
                this._cancellables.delete(existing);
                const handlerId = this._cancellableHandlers.get(existing);
                this._cancellableHandlers.delete(existing);
                if (handlerId && !isObjectDisposed(existing)) {
                    try {
                        existing.disconnect(handlerId);
                    } catch {
                        // Already disconnected
                    }
                }
            }
        }
    }

    /**
     * Creates a Gio.Cancellable that is automatically cancelled on dispose()
     * and untracked automatically once cancelled.
     */
    createCancellable() {
        const cancellable = new Gio.Cancellable();
        if (this._disposed) {
            cancellable.cancel();
            return cancellable;
        }

        this._pruneCancellables();
        this._cancellables.add(cancellable);

        const handlerId = cancellable.connect(() => {
            this._cancellables.delete(cancellable);
            const id = this._cancellableHandlers.get(cancellable);
            this._cancellableHandlers.delete(cancellable);
            if (id) {
                // Defer disconnect outside the cancelled callback to avoid GLib mutex deadlock
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (!isObjectDisposed(cancellable)) {
                        try {
                            cancellable.disconnect(id);
                        } catch {
                            // Already disconnected
                        }
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        this._cancellableHandlers.set(cancellable, handlerId);

        return cancellable;
    }

    /**
     * Stops tracking a completed or externally managed Gio.Cancellable without
     * cancelling it. Returns true if the cancellable was tracked and removed.
     */
    releaseCancellable(cancellable) {
        if (!cancellable || !this._cancellables.has(cancellable))
            return false;

        this._cancellables.delete(cancellable);
        const handlerId = this._cancellableHandlers.get(cancellable);
        this._cancellableHandlers.delete(cancellable);
        if (handlerId && !isObjectDisposed(cancellable)) {
            try {
                cancellable.disconnect(handlerId);
            } catch {
                // Already disconnected
            }
        }
        return true;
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
            if (this._disposed)
                return;
            if (timerId) {
                this.removeSource(timerId);
                timerId = 0;
            }
            timerId = this.timeout(ms, () => {
                timerId = 0;
                if (this._disposed)
                    return false;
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
            if (this._disposed)
                return;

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
                    if (this._disposed)
                        return false;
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

        if (this._parent) {
            this._parent._children.delete(this);
            this._parent = null;
        }

        if (this._children.size > 0) {
            const children = Array.from(this._children);
            this._children.clear();
            for (let i = children.length - 1; i >= 0; i--) {
                children[i]._parent = null;
                children[i].dispose();
            }
        }

        for (const [cancellable, handlerId] of this._cancellableHandlers) {
            if (handlerId && !isObjectDisposed(cancellable)) {
                try {
                    cancellable.disconnect(handlerId);
                } catch {
                    // Already disconnected
                }
            }
        }
        this._cancellableHandlers.clear();

        for (const cancellable of this._cancellables) {
            if (isObjectDisposed(cancellable))
                continue;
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
            safeDisconnect(object, id);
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
