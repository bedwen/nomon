/**
 * extensions/touchpad/services/touchpadKeybindingService.js
 *
 * Registers and cleanly unregisters the global Nomon Touchpad toggle shortcut
 * via Main.wm.addKeybinding with autorepeat suppression and key/modifier
 * metadata forwarding for hold-to-activate and toggle sessions.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const TOGGLE_TOUCHPAD_KEYBINDING = 'toggle-touchpad-shortcut';

export class TouchpadKeybindingService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {object} callbacks
     * @param {(info: {keyCode: number, keyval: number, mask: number, time: number}) => void} callbacks.onTrigger
     */
    constructor(tracker, settings, {onTrigger} = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onTrigger = onTrigger ?? null;
        this._registered = false;
        this._disposed = false;

        this._register();

        if (this._settings && typeof this._settings.connect === 'function') {
            this._tracker.connect(
                this._settings,
                `changed::${TOGGLE_TOUCHPAD_KEYBINDING}`,
                () => this._reregister()
            );
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._unregister();
            this._onTrigger = null;
            this._settings = null;
        });
    }

    _register() {
        if (this._disposed || this._registered || !this._settings)
            return;

        try {
            Main.wm.addKeybinding(
                TOGGLE_TOUCHPAD_KEYBINDING,
                this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
                (_display, _window, event, binding) => {
                    if (this._disposed)
                        return;

                    const info = {
                        keyCode: event?.get_key_code?.() ?? 0,
                        keyval: event?.get_key_symbol?.() ?? 0,
                        mask: binding?.get_mask?.() ?? 0,
                        time: event?.get_time?.() ?? 0,
                    };
                    this._onTrigger?.(info);
                }
            );
            this._registered = true;
        } catch {
            this._registered = false;
        }
    }

    _unregister() {
        if (!this._registered)
            return;

        this._registered = false;
        try {
            Main.wm.removeKeybinding(TOGGLE_TOUCHPAD_KEYBINDING);
        } catch {
            // Already removed
        }
    }

    _reregister() {
        if (this._disposed)
            return;

        this._unregister();
        this._register();
    }
}
