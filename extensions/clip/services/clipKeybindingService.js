/**
 * extensions/clip/services/clipKeybindingService.js
 *
 * Registers and cleanly unregisters the global Nomon Clip toggle shortcut
 * (`<Super>v` by default) via Main.wm.addKeybinding.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const KEYBINDING_NAME = 'toggle-shortcut';

export class ClipKeybindingService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {object} callbacks
     * @param {() => void} callbacks.onToggle
     */
    constructor(tracker, settings, {onToggle}) {
        this._tracker = tracker;
        this._settings = settings;

        Main.wm.addKeybinding(
            KEYBINDING_NAME,
            this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => onToggle?.()
        );

        this._tracker.addCleanup(() => {
            try {
                Main.wm.removeKeybinding(KEYBINDING_NAME);
            } catch {
                // Already removed
            }
        });
    }
}
