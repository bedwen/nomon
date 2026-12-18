/**
 * services/keybindingService.js
 *
 * Single responsibility: register and cleanly unregister global GNOME Shell
 * keybindings via Main.wm.addKeybinding (100% event-driven, zero polling).
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const TOGGLE_KEY = 'toggle-island-shortcut';

export class KeybindingService {
    constructor(tracker, settings, {onToggle}) {
        this._tracker = tracker;
        this._settings = settings;

        Main.wm.addKeybinding(
            TOGGLE_KEY,
            this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => onToggle?.()
        );

        this._tracker.addCleanup(() => {
            Main.wm.removeKeybinding(TOGGLE_KEY);
        });
    }
}
