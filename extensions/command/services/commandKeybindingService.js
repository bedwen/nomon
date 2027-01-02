/**
 * extensions/command/services/commandKeybindingService.js
 *
 * Registers and cleanly unregisters the global Nomon Command toggle shortcut
 * (`toggle-command-shortcut`) via `Main.wm.addKeybinding`, with conflict-safe
 * re-synchronization on GSettings change and deterministic cleanup on disable.
 */

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    DEFAULT_COMMAND_SHORTCUT,
    evaluateCommandShortcutBindings,
} from '../logic/commandPaletteLogic.js';

export const COMMAND_KEYBINDING_NAME = 'toggle-command-shortcut';
const WM_KEYBINDINGS_SCHEMA = 'org.gnome.desktop.wm.keybindings';
const SWITCH_INPUT_SOURCE_KEY = 'switch-input-source';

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

    _readConfiguredBindings() {
        if (!this._settings || typeof this._settings.get_strv !== 'function')
            return [];
        try {
            const value = this._settings.get_strv(COMMAND_KEYBINDING_NAME);
            return Array.isArray(value) ? value : [];
        } catch {
            return [];
        }
    }

    _readSystemInputSourceBindings() {
        try {
            const source = Gio.SettingsSchemaSource.get_default?.();
            const schema = source?.lookup(WM_KEYBINDINGS_SCHEMA, true);
            if (!schema || (typeof schema.has_key === 'function' && !schema.has_key(SWITCH_INPUT_SOURCE_KEY)))
                return [];
            const wmSettings = new Gio.Settings({settings_schema: schema});
            const bindings = wmSettings.get_strv(SWITCH_INPUT_SOURCE_KEY);
            return Array.isArray(bindings) ? bindings : [];
        } catch {
            return [];
        }
    }

    _registerKeybinding() {
        if (this._registered || !this._settings)
            return;

        const evaluation = evaluateCommandShortcutBindings(
            this._readConfiguredBindings(),
            this._readSystemInputSourceBindings()
        );

        if (evaluation.invalidBindings.length > 0) {
            console.warn(
                `[Nomon Command] Ignoring invalid ${COMMAND_KEYBINDING_NAME} binding(s): ${evaluation.invalidBindings.join(', ')}`
            );
        }

        if (!evaluation.shouldRegister) {
            this._registered = false;
            return;
        }

        if (evaluation.conflictingBindings.length > 0) {
            console.warn(
                `[Nomon Command] Shortcut ${evaluation.conflictingBindings.join(', ')} conflicts with GNOME ${SWITCH_INPUT_SOURCE_KEY}; consider switching to ${DEFAULT_COMMAND_SHORTCUT} in Nomon Manager.`
            );
        }

        try {
            const action = Main.wm.addKeybinding(
                COMMAND_KEYBINDING_NAME,
                this._settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
                () => this._onToggle?.()
            );
            const failedAction = Meta.KeyBindingAction?.NONE ?? 0;
            if (action === 0 || action === failedAction) {
                console.warn(
                    `[Nomon Command] Failed to claim keybinding ${COMMAND_KEYBINDING_NAME} (${evaluation.validBindings.join(', ')}); shortcut may already be in use.`
                );
                this._registered = false;
                return;
            }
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
