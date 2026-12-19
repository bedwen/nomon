/**
 * extension.js
 *
 * Thin composition root for Nomon Frame.
 * Wires GSettings, window tracking, deferred geometry application, and global
 * tiling keybindings with deterministic ResourceTracker teardown in disable().
 */

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';

import {FrameApplier} from './services/frameApplier.js';
import {KeybindingService} from './services/keybindingService.js';
import {SettingsService} from './services/settingsService.js';
import {WindowTrackerService} from './services/windowTrackerService.js';

export default class NomonFrameExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();

        const settingsService = new SettingsService(this._tracker, this._settings);
        const frameApplier = new FrameApplier(this._tracker, settingsService);

        new WindowTrackerService(this._tracker, {
            onMaximizeStateChanged: window => frameApplier.handleMaximizeStateChanged(window),
            onWindowUnmanaged: window => frameApplier.forgetWindow(window),
        });

        new KeybindingService(this._tracker, this._settings, {
            onTile: slot => frameApplier.tileFocusedWindow(slot),
        });
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
