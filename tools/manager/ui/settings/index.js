/**
 * tools/manager/ui/settings/index.js
 *
 * Registry mapping @nomon.local extension UUIDs to their embedded
 * GTK 4 / Libadwaita settings page builders in Nomon Manager.
 */

import {normalizeTranslator} from '../../../../shared/gtkGettext.js';
import {buildClipSettingsPage} from './clipSettingsPage.js';
import {buildCommandSettingsPage} from './commandSettingsPage.js';
import {buildFileSettingsPage} from './fileSettingsPage.js';
import {buildFocusSettingsPage} from './focusSettingsPage.js';
import {buildInsetSettingsPage} from './insetSettingsPage.js';
import {buildIslandSettingsPage} from './islandSettingsPage.js';
import {buildSalahSettingsPage} from './salahSettingsPage.js';
import {createUnavailableSettingsPage} from './settingsHelpers.js';
import {buildShelfSettingsPage} from './shelfSettingsPage.js';
import {buildTouchpadSettingsPage} from './touchpadSettingsPage.js';

const SETTINGS_BUILDERS = Object.freeze({
    'island@nomon.local': buildIslandSettingsPage,
    'inset@nomon.local': buildInsetSettingsPage,
    'file@nomon.local': buildFileSettingsPage,
    'clip@nomon.local': buildClipSettingsPage,
    'command@nomon.local': buildCommandSettingsPage,
    'focus@nomon.local': buildFocusSettingsPage,
    'shelf@nomon.local': buildShelfSettingsPage,
    'salah@nomon.local': buildSalahSettingsPage,
    'touchpad@nomon.local': buildTouchpadSettingsPage,
});

export const EMBEDDED_SETTINGS_UUIDS = Object.freeze(Object.keys(SETTINGS_BUILDERS));

/**
 * Returns true when an extension UUID has an embedded settings page inside
 * Nomon Manager.
 *
 * @param {string|null|undefined} uuid
 * @returns {boolean}
 */
export function hasEmbeddedSettingsPage(uuid) {
    return typeof uuid === 'string' && Object.prototype.hasOwnProperty.call(SETTINGS_BUILDERS, uuid);
}

/**
 * Builds the embedded settings page for a supported @nomon.local extension.
 *
 * @param {object} options
 * @param {string} options.uuid
 * @param {object|null} options.extension
 * @param {object|null} options.settings
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks={}]
 * @param {object|null} [options.themeState=null]
 * @param {((text: string) => string)|{t?: Function, tn?: Function, tp?: Function}|null} [options.translator=null]
 * @param {((text: string) => string)|{t?: Function, tn?: Function, tp?: Function}|null} [options.t=null]
 * @returns {{widget: import('gi://Gtk?version=4.0').Widget, title: string, onThemeChange?: (nextTheme: object|null) => void}|null}
 */
export function buildExtensionSettingsPage({
    uuid,
    extension = null,
    settings = null,
    tracker,
    callbacks = {},
    themeState = null,
    translator = null,
    t = null,
}) {
    const builder = typeof uuid === 'string' ? SETTINGS_BUILDERS[uuid] : null;
    if (!builder)
        return null;

    const resolvedTranslator = normalizeTranslator(translator ?? t);

    if (!settings) {
        const displayName = extension?.displayName || extension?.name || uuid;
        return {
            widget: createUnavailableSettingsPage(displayName, null, resolvedTranslator),
            title: resolvedTranslator.t('{name} Settings').replace('{name}', displayName),
        };
    }

    return builder({
        extension,
        settings,
        tracker,
        callbacks,
        themeState,
        translator: resolvedTranslator,
        t: resolvedTranslator.t,
    });
}
