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
const TOGGLE_SHELF_KEY = 'toggle-shelf-shortcut';

export class KeybindingService {
    constructor(tracker, settings, {onToggle, onToggleShelf = null}) {
        this._tracker = tracker;
        this._settings = settings;
        const actionMode = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP;

        Main.wm.addKeybinding(
            TOGGLE_KEY,
            this._settings,
            Meta.KeyBindingFlags.NONE,
            actionMode,
            () => onToggle?.()
        );

        const hasShelfKey = Boolean(
            onToggleShelf &&
            this._settings?.settings_schema?.has_key?.(TOGGLE_SHELF_KEY) !== false
        );
        if (hasShelfKey) {
            Main.wm.addKeybinding(
                TOGGLE_SHELF_KEY,
                this._settings,
                Meta.KeyBindingFlags.NONE,
                actionMode,
                () => onToggleShelf?.()
            );
        }

        this._tracker.addCleanup(() => {
            Main.wm.removeKeybinding(TOGGLE_KEY);
            if (hasShelfKey)
                Main.wm.removeKeybinding(TOGGLE_SHELF_KEY);
        });
    }
}
