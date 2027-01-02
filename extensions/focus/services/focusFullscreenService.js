/**
 * extensions/focus/services/focusFullscreenService.js
 *
 * Single responsibility: track whether the primary monitor or any connected
 * monitor currently hosts a fullscreen window so the Focus capsule and break
 * alerts respond without interrupting fullscreen sessions.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

export class FocusFullscreenService {
    constructor(tracker, onChange) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._lastState = null;
        this._disposed = false;

        tracker.connect(global.display, 'in-fullscreen-changed', () => this.sync());
        tracker.connect(Main.layoutManager, 'monitors-changed', () => this.sync());
        if (global.workspace_manager)
            tracker.connect(global.workspace_manager, 'active-workspace-changed', () => this.sync());

        tracker.addCleanup(() => {
            this._disposed = true;
            this._onChange = null;
            this._tracker = null;
            this._lastState = null;
        });
    }

    _isMonitorFullscreen(index) {
        if (!Number.isInteger(index) || index < 0)
            return false;

        try {
            return Boolean(global.display.get_monitor_in_fullscreen(index));
        } catch {
            return false;
        }
    }

    getFullscreenState() {
        if (
            this._disposed ||
            this._tracker?.disposed ||
            !Main.layoutManager ||
            isObjectDisposed(Main.layoutManager.uiGroup) ||
            isObjectDisposed(global.display) ||
            typeof global.display.get_monitor_in_fullscreen !== 'function'
        ) {
            return {primaryFullscreen: false, anyMonitorFullscreen: false};
        }

        const primaryIndex = Main.layoutManager.primaryIndex;
        const monitorCount = Main.layoutManager.monitors?.length ?? 0;

        let primaryFullscreen = false;
        if (
            Number.isInteger(primaryIndex) &&
            primaryIndex >= 0 &&
            (monitorCount === 0 || primaryIndex < monitorCount)
        ) {
            primaryFullscreen = this._isMonitorFullscreen(primaryIndex);
        }

        let anyMonitorFullscreen = primaryFullscreen;
        if (!anyMonitorFullscreen && monitorCount > 0) {
            for (let i = 0; i < monitorCount; i++) {
                if (i === primaryIndex)
                    continue;
                if (this._isMonitorFullscreen(i)) {
                    anyMonitorFullscreen = true;
                    break;
                }
            }
        }

        return {primaryFullscreen, anyMonitorFullscreen};
    }

    isPrimaryMonitorFullscreen() {
        return this.getFullscreenState().primaryFullscreen;
    }

    sync() {
        if (this._disposed)
            return;

        const next = this.getFullscreenState();
        if (
            this._lastState &&
            this._lastState.primaryFullscreen === next.primaryFullscreen &&
            this._lastState.anyMonitorFullscreen === next.anyMonitorFullscreen
        ) {
            return;
        }

        this._lastState = next;
        this._onChange?.(next);
    }
}
