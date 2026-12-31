/**
 * extensions/file/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon File preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonFilePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        fillManagerBridgePreferencesWindow({
            window,
            slug: 'file',
            title: 'Nomon File Settings',
            description: 'Configure triggers, compression presets, safety limits, and file manager integration in Nomon Manager.',
            iconName: 'folder-symbolic',
            extensionPath: this.path,
        });
    }
}
