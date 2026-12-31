/**
 * services/insetKeybindingService.js
 *
 * Single responsibility: register and cleanly unregister all Nomon Inset
 * manual tiling and BSP auto-tiling keybindings via
 * Main.wm.addKeybinding (100% event-driven).
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {AUTO_TILE_KEYBINDING_KEYS} from '../logic/bspLayout.js';
import {TILE_KEYBINDING_KEYS} from '../logic/insetGeometry.js';
import {PROFILE_KEYBINDING_KEYS} from '../logic/workspaceProfileLogic.js';

export class InsetKeybindingService {
    constructor(tracker, settings, {onTileAction, onAutoTileAction, onProfileAction} = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._registeredKeys = [];

        for (const {slot, key} of TILE_KEYBINDING_KEYS) {
            Main.wm.addKeybinding(
                key,
                this._settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL,
                () => onTileAction?.(slot)
            );
            this._registeredKeys.push(key);
        }

        for (const {action, key} of AUTO_TILE_KEYBINDING_KEYS) {
            Main.wm.addKeybinding(
                key,
                this._settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL,
                () => onAutoTileAction?.(action)
            );
            this._registeredKeys.push(key);
        }

        if (onProfileAction) {
            for (const {action, key} of PROFILE_KEYBINDING_KEYS) {
                if (this._settings?.settings_schema && !this._settings.settings_schema.has_key(key))
                    continue;
                Main.wm.addKeybinding(
                    key,
                    this._settings,
                    Meta.KeyBindingFlags.NONE,
                    Shell.ActionMode.NORMAL,
                    () => onProfileAction?.(action)
                );
                this._registeredKeys.push(key);
            }
        }

        this._tracker.addCleanup(() => {
            for (const key of this._registeredKeys)
                Main.wm.removeKeybinding(key);
            this._registeredKeys.length = 0;
        });
    }
}
