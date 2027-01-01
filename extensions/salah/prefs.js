/**
 * extensions/salah/prefs.js
 *
 * Thin Libadwaita bridge redirecting Nomon Salah preferences to the
 * unified embedded settings page inside Nomon Manager.
 */

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';

export default class NomonSalahPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.initTranslations();
        const _ = s => this.gettext(s);

        fillManagerBridgePreferencesWindow({
            window,
            slug: 'salah',
            title: _('Nomon Salah Settings'),
            description: _('Choose a built-in city or custom coordinates, calculation method, live prayer preview, reminders, and offsets in Nomon Manager.'),
            iconName: 'preferences-system-time-symbolic',
            extensionPath: this.path,
            t: _,
        });
    }
}
