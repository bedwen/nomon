/**
 * tools/manager/ui/settings/commandSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Command inside Nomon Manager.
 * Bound to GSettings schema `org.gnome.shell.extensions.nomon-command`.
 * Pure UI layer: zero ../services/ imports, zero synchronous I/O, all signals tracked.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {
    bindSpinRow,
    bindSwitchRow,
    createShortcutRecorderRow,
    createUnavailableSettingsPage,
} from './settingsHelpers.js';

/**
 * Builds the embedded Nomon Command settings page for Nomon Manager.
 *
 * @param {object} options
 * @param {object|null} [options.extension]
 * @param {object|null} [options.settings]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks={}]
 * @returns {{widget: Adw.PreferencesPage|Adw.StatusPage, title: string}}
 */
export function buildCommandSettingsPage({extension, settings, tracker, callbacks = {}} = {}) {
    const title = 'Nomon Command Settings';
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Command'),
            title,
        };
    }

    const page = new Adw.PreferencesPage({
        title,
        icon_name: 'system-search-symbolic',
    });

    // 1. Shortcut
    const shortcutGroup = new Adw.PreferencesGroup({
        title: 'Shortcut',
        description: 'Configure the global keyboard shortcut to open or close Nomon Command.',
    });
    page.add(shortcutGroup);

    const toggleShortcutRow = createShortcutRecorderRow({
        tracker,
        title: 'Toggle Command Palette',
        subtitle: 'Global shortcut to open or dismiss the keyboard command palette.',
        settings,
        key: 'toggle-command-shortcut',
        defaultBinding: '<Super>space',
        excludeSchemaId: 'org.gnome.shell.extensions.nomon-command',
        onShortcutChanged: callbacks?.onShortcutChanged ?? null,
    });
    shortcutGroup.add(toggleShortcutRow);

    // 2. Built-in Providers
    const providersGroup = new Adw.PreferencesGroup({
        title: 'Providers',
        description: 'Choose which offline built-in providers appear in command palette search results.',
    });
    page.add(providersGroup);

    const providerSwitches = [
        {
            key: 'enable-apps',
            title: 'Applications',
            subtitle: 'Discover and launch installed desktop applications.',
        },
        {
            key: 'enable-windows',
            title: 'Open Windows',
            subtitle: 'Search and focus open windows across workspaces.',
        },
        {
            key: 'enable-calculator',
            title: 'Inline Calculator',
            subtitle: 'Evaluate arithmetic expressions offline and copy results with Enter.',
        },
        {
            key: 'enable-units',
            title: 'Unit Converter',
            subtitle: 'Convert universal SI and imperial units across length, mass, temperature, data, and time.',
        },
        {
            key: 'enable-system-actions',
            title: 'System Actions',
            subtitle: 'Include Lock Screen, Suspend, and Nomon dark/light theme toggle commands.',
        },
    ];

    for (const item of providerSwitches) {
        const row = new Adw.SwitchRow({
            title: item.title,
            subtitle: item.subtitle,
            use_markup: false,
        });
        bindSwitchRow(tracker, row, settings, item.key);
        providersGroup.add(row);
    }

    // 3. Appearance & Results
    const appearanceGroup = new Adw.PreferencesGroup({
        title: 'Appearance &amp; Results',
        description: 'Adjust result density and category filter hints.',
    });
    page.add(appearanceGroup);

    const maxResultsRow = new Adw.SpinRow({
        title: 'Maximum Visible Results',
        subtitle: 'Maximum number of ranked results shown in the command palette.',
        adjustment: new Gtk.Adjustment({
            lower: 4,
            upper: 20,
            step_increment: 1,
            page_increment: 4,
        }),
        use_markup: false,
    });
    bindSpinRow(tracker, maxResultsRow, settings, 'max-results');
    appearanceGroup.add(maxResultsRow);

    const hintsRow = new Adw.SwitchRow({
        title: 'Show Category Prefix Hints',
        subtitle: 'Display quick filter prefix chips (a:, w:, =, u:, s:, c:, sh:, f:, fl:) under the search bar.',
        use_markup: false,
    });
    bindSwitchRow(tracker, hintsRow, settings, 'show-category-hints');
    appearanceGroup.add(hintsRow);

    const compactRow = new Adw.SwitchRow({
        title: 'Compact Layout',
        subtitle: 'Use tighter vertical padding for denser result rows.',
        use_markup: false,
    });
    bindSwitchRow(tracker, compactRow, settings, 'compact-mode');
    appearanceGroup.add(compactRow);

    // 4. Ecosystem Bridges
    const bridgesGroup = new Adw.PreferencesGroup({
        title: 'Nomon Ecosystem Bridges',
        description: 'Connect to active companion extensions over the local session D-Bus. Disabled or absent companions are omitted automatically.',
    });
    page.add(bridgesGroup);

    const bridgeSwitches = [
        {
            key: 'synergy-clip-bridge',
            title: 'Nomon Clip History',
            subtitle: 'Search clipboard history and restore entries via org.nomon.Clip.',
        },
        {
            key: 'synergy-shelf-bridge',
            title: 'Nomon Shelf Staging',
            subtitle: 'List and activate staged items or stage from clipboard via org.nomon.Shelf.',
        },
        {
            key: 'synergy-focus-bridge',
            title: 'Nomon Focus Timer',
            subtitle: 'Start, toggle, stop, or skip focus sessions via org.nomon.Focus.',
        },
        {
            key: 'synergy-file-bridge',
            title: 'Nomon File Actions',
            subtitle: 'Open local file paths or URIs in Nomon File via org.nomon.File.',
        },
    ];

    for (const item of bridgeSwitches) {
        const row = new Adw.SwitchRow({
            title: item.title,
            subtitle: item.subtitle,
            use_markup: false,
        });
        bindSwitchRow(tracker, row, settings, item.key);
        bridgesGroup.add(row);
    }

    return {widget: page, title};
}
