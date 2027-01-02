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
        this.initTranslations();
        const _ = s => this.gettext(s);

        fillManagerBridgePreferencesWindow({
            window,
            slug: 'command',
            title: _('Nomon Command Settings'),
            description: _('Configure global shortcut, enabled providers, result limits, layout options, and ecosystem bridges in Nomon Manager.'),
            iconName: 'system-search-symbolic',
            extensionPath: this.path,
            t: _,
        });
    }
}
