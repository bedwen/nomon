/**
 * extensions/clip/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon Clip preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonClipPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.initTranslations();
        const _ = s => this.gettext(s);

        fillManagerBridgePreferencesWindow({
            window,
            slug: 'clip',
            title: _('Nomon Clip Settings'),
            description: _('Configure clipboard history limits, privacy guards, auto-paste behavior, and shortcuts in Nomon Manager.'),
            iconName: 'edit-paste-symbolic',
            extensionPath: this.path,
            t: _,
        });
    }
}
