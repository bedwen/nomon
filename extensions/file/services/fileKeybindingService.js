/**
 * extensions/file/services/fileKeybindingService.js
 *
 * Registers the global keyboard shortcut for toggling the Nomon File radial
 * menu at the current pointer position via Main.wm.addKeybinding (reliable
 * across Wayland and X11 client windows) and cleans it up in ResourceTracker.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const KEYBINDING_NAME = 'toggle-file-shortcut';

export class FileKeybindingService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {object} callbacks
     * @param {(x: number, y: number) => void} callbacks.onToggle
     */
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
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
                () => {
                    const [x, y] = global.get_pointer();
                    this._onToggle?.(x, y);
                }
            );
            this._registered = true;
        } catch (err) {
            console.error('[Nomon File] Failed to register keybinding:', err);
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
