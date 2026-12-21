/**
 * extensions/focus/services/focusKeybindingService.js
 *
 * Registers the global keyboard shortcut for toggling the Focus timer
 * and cleanly removes it in ResourceTracker teardown.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const KEYBINDING_NAME = 'toggle-focus-shortcut';

export class FocusKeybindingService {
    constructor(tracker, settings, {onToggle}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onToggle = onToggle;
        this._registered = false;

        this._register();
        this._tracker.addCleanup(() => this._unregister());
    }

    _register() {
        try {
            Main.wm.addKeybinding(
                KEYBINDING_NAME,
                this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
                () => this._onToggle?.()
            );
            this._registered = true;
        } catch (err) {
            console.error('[Nomon Focus] Failed to register keybinding:', err);
        }
    }

    _unregister() {
        if (!this._registered)
            return;
        this._registered = false;
        try {
            Main.wm.removeKeybinding(KEYBINDING_NAME);
        } catch {
            // Already removed
        }
    }
}
