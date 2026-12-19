/**
 * services/keybindingService.js
 *
 * Single responsibility: register and cleanly unregister all Nomon Frame
 * global tiling keybindings via Main.wm.addKeybinding / removeKeybinding.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {TILING_ACTIONS} from '../logic/tilingSlots.js';

export class KeybindingService {
    constructor(tracker, settings, {onTile} = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._registeredKeys = [];

        for (const action of TILING_ACTIONS) {
            Main.wm.addKeybinding(
                action.settingKey,
                this._settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL,
                () => onTile?.(action.slot)
            );
            this._registeredKeys.push(action.settingKey);
        }

        this._tracker.addCleanup(() => {
            for (const key of this._registeredKeys) {
                try {
                    Main.wm.removeKeybinding(key);
                } catch {
                    // Keybinding already removed or Shell shutting down
                }
            }
            this._registeredKeys.length = 0;
            this._settings = null;
            this._tracker = null;
        });
    }
}
