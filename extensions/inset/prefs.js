/**
 * extensions/inset/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon Inset preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonInsetPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.initTranslations();
        const _ = s => this.gettext(s);

        fillManagerBridgePreferencesWindow({
            window,
            slug: 'inset',
            title: _('Nomon Inset Settings'),
            description: _('Configure padding, gaps, Auto-Tile, drag-snap presets, floating applications, and shortcuts in Nomon Manager.'),
            iconName: 'focus-windows-symbolic',
            extensionPath: this.path,
            t: _,
        });
    }
}
