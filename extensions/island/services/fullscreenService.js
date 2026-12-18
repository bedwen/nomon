/**
 * services/fullscreenService.js
 *
 * Single responsibility: track whether the primary monitor currently hosts
 * a fullscreen window, respecting the user's hide-in-fullscreen preference.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

export class FullscreenService {
    constructor(tracker, settings, onChange) {
        this._tracker = tracker;
        this._settings = settings;
        this._onChange = onChange;
        this._lastState = null;
        this._disposed = false;

        tracker.connect(global.display, 'in-fullscreen-changed', () => this.sync());
        tracker.connect(Main.layoutManager, 'monitors-changed', () => this.sync());
        if (global.workspace_manager)
            tracker.connect(global.workspace_manager, 'active-workspace-changed', () => this.sync());

        tracker.addCleanup(() => {
            this._disposed = true;
            this._lastState = null;
            this._onChange = null;
            this._settings = null;
            this._tracker = null;
        });
    }

    _isShellAlive() {
        return Boolean(
            !this._disposed &&
            !this._tracker?.disposed &&
            this._settings &&
            Main.layoutManager &&
            !isObjectDisposed(Main.layoutManager.uiGroup) &&
            !isObjectDisposed(global.display) &&
            !isObjectDisposed(global.stage)
        );
    }

    isPrimaryMonitorFullscreen() {
        if (!this._isShellAlive())
            return false;

        const primaryIndex = Main.layoutManager.primaryIndex;
        const monitorCount = Main.layoutManager.monitors?.length ?? 0;
        if (primaryIndex < 0 || (monitorCount > 0 && primaryIndex >= monitorCount))
            return false;

        if (typeof global.display.get_monitor_in_fullscreen !== 'function')
            return false;

        try {
            return Boolean(global.display.get_monitor_in_fullscreen(primaryIndex));
        } catch {
            return false;
        }
    }

    getState() {
        if (!this._isShellAlive()) {
            return {
                monitorInFullscreen: false,
                hideInFullscreen: false,
            };
        }

        return {
            monitorInFullscreen: this.isPrimaryMonitorFullscreen(),
            hideInFullscreen: Boolean(this._settings.get_boolean('hide-in-fullscreen')),
        };
    }

    isHiddenForFullscreen() {
        const {monitorInFullscreen, hideInFullscreen} = this.getState();
        return Boolean(monitorInFullscreen && hideInFullscreen);
    }

    sync() {
        if (!this._isShellAlive())
            return;

        const next = this.getState();
        if (this._lastState &&
            this._lastState.monitorInFullscreen === next.monitorInFullscreen &&
            this._lastState.hideInFullscreen === next.hideInFullscreen)
            return;

        this._lastState = next;
        this._onChange?.(next);
    }
}
