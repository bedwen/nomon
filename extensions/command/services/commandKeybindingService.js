/**
 * extensions/command/services/commandKeybindingService.js
 *
 * Registers and cleanly unregisters the global Nomon Command toggle shortcut
 * (`toggle-command-shortcut`) via `Main.wm.addKeybinding`, with conflict-safe
 * re-synchronization on GSettings change and deterministic cleanup on disable.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const COMMAND_KEYBINDING_NAME = 'toggle-command-shortcut';

export class CommandKeybindingService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {object} callbacks
     * @param {() => void} callbacks.onToggle
     */
    constructor(tracker, settings, {onToggle}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onToggle = onToggle;
        this._registered = false;

        this._syncKeybinding();

        this._tracker.connect(this._settings, `changed::${COMMAND_KEYBINDING_NAME}`, () => {
            this._syncKeybinding();
        });

        this._tracker.addCleanup(() => {
            this._unregisterKeybinding();
            this._onToggle = null;
            this._settings = null;
        });
    }

    _registerKeybinding() {
        if (this._registered || !this._settings)
            return;
        try {
            Main.wm.addKeybinding(
                COMMAND_KEYBINDING_NAME,
                this._settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
                () => this._onToggle?.()
            );
            this._registered = true;
        } catch (err) {
            console.warn('[Nomon Command] Failed to register keybinding:', err);
            this._registered = false;
        }
    }

    _unregisterKeybinding() {
        if (!this._registered)
            return;
        this._registered = false;
        try {
            Main.wm.removeKeybinding(COMMAND_KEYBINDING_NAME);
        } catch {
            // Already removed
        }
    }

    _syncKeybinding() {
        this._unregisterKeybinding();
        this._registerKeybinding();
    }
}
