/**
 * extensions/touchpad/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon Touchpad preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonTouchpadPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        fillManagerBridgePreferencesWindow({
            window,
            slug: 'touchpad',
            title: 'Nomon Touchpad Settings',
            description: 'Configure input mode, activation, edge and grid zones, gestures, and permissions disclosure in Nomon Manager.',
            iconName: 'input-touchpad-symbolic',
            extensionPath: this.path,
        });
    }
}
