/**
 * services/windowTrackerService.js
 *
 * Single responsibility: observe window creation, maximize-state changes, and
 * window unmanaged events using per-window child ResourceTracker scopes with
 * strict disposed-object guards.
 */

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

export class WindowTrackerService {
    constructor(tracker, {onMaximizeStateChanged, onWindowUnmanaged} = {}) {
        this._tracker = tracker;
        this._onMaximizeStateChanged = onMaximizeStateChanged;
        this._onWindowUnmanaged = onWindowUnmanaged;
        this._windowScopes = new Map();
        this._disposed = false;

        if (!isObjectDisposed(global.display)) {
            this._tracker.connect(global.display, 'window-created', (_display, window) => {
                this._trackWindow(window);
            });
        }

        this._trackExistingWindows();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._windowScopes.clear();
            this._onMaximizeStateChanged = null;
            this._onWindowUnmanaged = null;
            this._tracker = null;
        });
    }

    _trackExistingWindows() {
        if (this._disposed || isObjectDisposed(global.display))
            return;

        let actors = [];
        try {
            actors = global.get_window_actors?.() ?? [];
        } catch {
            return;
        }

        for (const actor of actors) {
            if (isObjectDisposed(actor))
                continue;
            let metaWindow = null;
            try {
                metaWindow = actor.get_meta_window?.() ?? actor.meta_window ?? null;
            } catch {
                continue;
            }
            if (metaWindow)
                this._trackWindow(metaWindow);
        }
    }

    _trackWindow(window) {
        if (this._disposed || !this._tracker || this._tracker.disposed || isObjectDisposed(window))
            return;

        if (this._windowScopes.has(window))
            return;

        const scope = this._tracker.createScope();
        this._windowScopes.set(window, scope);

        const onMaximizeChanged = () => {
            if (this._disposed || this._tracker?.disposed || isObjectDisposed(window))
                return;
            this._onMaximizeStateChanged?.(window);
        };

        scope.connect(window, 'notify::maximized-horizontally', onMaximizeChanged);
        scope.connect(window, 'notify::maximized-vertically', onMaximizeChanged);
        scope.connect(window, 'unmanaged', () => {
            this._untrackWindow(window);
        });
    }

    _untrackWindow(window) {
        const scope = this._windowScopes.get(window);
        if (scope) {
            this._windowScopes.delete(window);
            scope.dispose();
        }
        if (!this._disposed)
            this._onWindowUnmanaged?.(window);
    }
}
