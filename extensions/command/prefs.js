/**
 * extensions/command/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon Command preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonCommandPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        fillManagerBridgePreferencesWindow({
            window,
            slug: 'command',
            title: 'Nomon Command Settings',
            description: 'Configure global shortcut, enabled providers, result limits, layout options, and ecosystem bridges in Nomon Manager.',
            iconName: 'system-search-symbolic',
            extensionPath: this.path,
        });
    }
}
