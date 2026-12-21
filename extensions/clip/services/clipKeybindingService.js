/**
 * extensions/clip/services/clipKeybindingService.js
 *
 * Registers and cleanly unregisters the global Nomon Clip toggle shortcut
 * (`<Super>v` by default) via Main.wm.addKeybinding, temporarily yielding
 * colliding built-in GNOME Shell `toggle-message-tray` accelerators while
 * enabled and restoring them on disable or shortcut change.
 */

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    resolveKeybindingConflict,
    restoreClaimedBindings,
} from '../logic/keybindingConflict.js';

const KEYBINDING_NAME = 'toggle-clip-shortcut';
const SHELL_KEYBINDINGS_SCHEMA = 'org.gnome.shell.keybindings';
const MESSAGE_TRAY_KEY = 'toggle-message-tray';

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
        this._onToggle = onToggle;
        this._registered = false;
        this._claimedMessageTrayBindings = [];
        this._shellKeybindings = this._openShellKeybindings();

        this._syncKeybinding();

        this._tracker.connect(this._settings, `changed::${KEYBINDING_NAME}`, () => {
            this._syncKeybinding();
        });

        this._tracker.addCleanup(() => {
            this._unregisterKeybinding();
            this._restoreMessageTrayBindings();
            this._shellKeybindings = null;
        });
    }

    _openShellKeybindings() {
        try {
            const source = Gio.SettingsSchemaSource.get_default();
            if (!source?.lookup(SHELL_KEYBINDINGS_SCHEMA, true))
                return null;
            return new Gio.Settings({schema_id: SHELL_KEYBINDINGS_SCHEMA});
        } catch {
            return null;
        }
    }

    _claimConflictingMessageTrayBindings() {
        if (!this._shellKeybindings)
            return;
        try {
            const desired = this._settings.get_strv(KEYBINDING_NAME);
            const current = this._shellKeybindings.get_strv(MESSAGE_TRAY_KEY);
            const {claimed, remaining} = resolveKeybindingConflict(desired, current);
            if (claimed.length === 0)
                return;
            this._claimedMessageTrayBindings = claimed;
            this._shellKeybindings.set_strv(MESSAGE_TRAY_KEY, remaining);
        } catch {
            // Safe fallback if schema key is unavailable or read-only
        }
    }

    _restoreMessageTrayBindings() {
        if (!this._shellKeybindings || this._claimedMessageTrayBindings.length === 0)
            return;
        const claimed = this._claimedMessageTrayBindings;
        this._claimedMessageTrayBindings = [];
        try {
            const current = this._shellKeybindings.get_strv(MESSAGE_TRAY_KEY);
            const restored = restoreClaimedBindings(current, claimed);
            this._shellKeybindings.set_strv(MESSAGE_TRAY_KEY, restored);
        } catch {
            // Safe fallback on teardown
        }
    }

    _registerKeybinding() {
        if (this._registered)
            return;
        Main.wm.addKeybinding(
            KEYBINDING_NAME,
            this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._onToggle?.()
        );
        this._registered = true;
    }

    _unregisterKeybinding() {
        if (!this._registered)
            return;
        this._registered = false;
        try {
            Main.wm.removeKeybinding(KEYBINDING_NAME);
        } catch {
            // Already removed
        }
    }

    _syncKeybinding() {
        this._unregisterKeybinding();
        this._restoreMessageTrayBindings();
        this._claimConflictingMessageTrayBindings();
        this._registerKeybinding();
    }
}
