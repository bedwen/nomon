/**
 * services/fullscreenService.js
 *
 * Single responsibility: track whether the primary monitor currently hosts
 * a fullscreen window, respecting the user's hide-in-fullscreen preference.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class FullscreenService {
    constructor(tracker, settings, onChange) {
        this._settings = settings;
        this._onChange = onChange;

        tracker.connect(global.display, 'in-fullscreen-changed', () => this.sync());
        tracker.connect(Main.layoutManager, 'monitors-changed', () => this.sync());
    }

    isHiddenForFullscreen() {
        if (!this._settings.get_boolean('hide-in-fullscreen'))
            return false;

        const primaryIndex = Main.layoutManager.primaryIndex;
        return primaryIndex >= 0 && global.display.get_monitor_in_fullscreen(primaryIndex);
    }

    sync() {
        this._onChange?.(this.isHiddenForFullscreen());
    }
}
