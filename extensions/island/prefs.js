/**
 * extensions/island/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon Island preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonIslandPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.initTranslations();
        const _ = s => this.gettext(s);

        fillManagerBridgePreferencesWindow({
            window,
            slug: 'island',
            title: _('Nomon Island Settings'),
            description: _('Configure resting mode, dimensions, compact pill layout, expanded sections, behavior, and shortcuts in Nomon Manager.'),
            iconName: 'view-more-horizontal-symbolic',
            extensionPath: this.path,
            t: _,
        });
    }
}
