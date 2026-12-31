/**
 * extensions/focus/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon Focus preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonFocusPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        fillManagerBridgePreferencesWindow({
            window,
            slug: 'focus',
            title: 'Nomon Focus Settings',
            description: 'Configure timer durations, quick presets, break alerts, lockscreen rules, default tags, and shortcuts in Nomon Manager.',
            iconName: 'preferences-system-time-symbolic',
            extensionPath: this.path,
        });
    }
}
