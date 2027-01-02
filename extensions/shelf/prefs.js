/**
 * extensions/shelf/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon Shelf preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonShelfPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.initTranslations();
        const _ = s => this.gettext(s);

        fillManagerBridgePreferencesWindow({
            window,
            slug: 'shelf',
            title: _('Nomon Shelf Settings'),
            description: _('Configure staging slots, overflow policy, slot usage behavior, offline storage, and the Shelf shortcut in Nomon Manager.'),
            iconName: 'folder-drag-accept-symbolic',
            extensionPath: this.path,
            dependency: {
                uuid: 'island@nomon.local',
                name: 'Nomon Island',
                dependentName: 'Nomon Shelf',
            },
            t: _,
        });
    }
}
