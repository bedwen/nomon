/**
 * tools/manager/ui/settings/clipSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Clip inside Nomon Manager.
 * Bound to GSettings schema `org.gnome.shell.extensions.nomon-clip`.
 * Pure UI layer: zero ../services/ imports, zero synchronous I/O, all signals tracked.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {setButtonAccessibleLabel} from '../uiHelpers.js';
import {
    bindSpinRow,
    bindSwitchRow,
    createShortcutRecorderRow,
    createUnavailableSettingsPage,
    safeGetBoolean,
    safeGetString,
    safeGetStrv,
} from './settingsHelpers.js';

const DEFAULT_AUTO_PASTE_SUBTITLE =
    'Disabled by default for safety. Automatically simulate paste after selecting an item.';

function hasSchemaKey(settings, key) {
    if (!settings)
        return false;
    try {
        if (settings.settings_schema && typeof settings.settings_schema.has_key === 'function')
            return Boolean(settings.settings_schema.has_key(key));
    } catch {
        // Ignore schema inspection errors on minimal mocks
    }
    return true;
}

function safeSetStrv(settings, key, value) {
    if (!hasSchemaKey(settings, key) || typeof settings.set_strv !== 'function')
        return;
    try {
        settings.set_strv(key, value);
    } catch {
        // Read-only or invalid GSettings key
    }
}

/**
 * Builds the embedded Nomon Clip settings page for Nomon Manager.
 *
 * @param {object} options
 * @param {object|null} [options.extension]
 * @param {object|null} [options.settings]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks={}]
 * @returns {{widget: Adw.PreferencesPage|Adw.StatusPage, title: string}}
 */
export function buildClipSettingsPage({extension, settings, tracker, callbacks = {}} = {}) {
    const title = 'Nomon Clip Settings';
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Clip'),
            title,
        };
    }

    const page = new Adw.PreferencesPage({
        title,
        icon_name: 'edit-paste-symbolic',
    });

    // 1. Shortcut
    const shortcutGroup = new Adw.PreferencesGroup({
        title: 'Shortcut',
        description: 'Configure the global keyboard shortcut for the clipboard palette.',
    });
    page.add(shortcutGroup);

    const toggleShortcutRow = createShortcutRecorderRow({
        tracker,
        title: 'Toggle Clipboard Palette',
        subtitle: 'Global shortcut to open or close the clipboard history palette.',
        settings,
        key: 'toggle-clip-shortcut',
        defaultBinding: '<Super>v',
        onShortcutChanged: callbacks?.onShortcutChanged ?? null,
    });
    shortcutGroup.add(toggleShortcutRow);

    // 2. History & Behavior
    const behaviorGroup = new Adw.PreferencesGroup({
        title: 'History &amp; Behavior',
        description: 'Configure clipboard history limits, local persistence, and paste behavior.',
    });
    page.add(behaviorGroup);

    const autoPasteRow = new Adw.SwitchRow({
        title: 'Auto-Paste Selected Item',
        subtitle: DEFAULT_AUTO_PASTE_SUBTITLE,
        use_markup: false,
    });
    const autoPasteWarningIcon = new Gtk.Image({
        icon_name: 'dialog-warning-symbolic',
        valign: Gtk.Align.CENTER,
        visible: false,
        css_classes: ['warning'],
    });
    autoPasteRow.add_suffix(autoPasteWarningIcon);

    const syncAutoPasteStatus = () => {
        const statusText = safeGetString(settings, 'auto-paste-status', '').trim();
        if (statusText) {
            autoPasteRow.subtitle = `Warning: ${statusText}`;
            autoPasteWarningIcon.visible = true;
            autoPasteWarningIcon.tooltip_text = statusText;
        } else {
            autoPasteRow.subtitle = DEFAULT_AUTO_PASTE_SUBTITLE;
            autoPasteWarningIcon.visible = false;
            autoPasteWarningIcon.tooltip_text = null;
        }
    };
    syncAutoPasteStatus();
    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::auto-paste-status', () => {
            if (!tracker.disposed)
                syncAutoPasteStatus();
        });
    }
    bindSwitchRow(tracker, autoPasteRow, settings, 'auto-paste');
    behaviorGroup.add(autoPasteRow);

    const stripNewlineRow = new Adw.SwitchRow({
        title: 'Strip Trailing Newline on Paste',
        subtitle: 'Remove trailing newline characters when restoring text to prevent accidental execution in terminals.',
        use_markup: false,
    });
    bindSwitchRow(tracker, stripNewlineRow, settings, 'strip-trailing-newline');
    behaviorGroup.add(stripNewlineRow);

    const persistHistoryRow = new Adw.SwitchRow({
        title: 'Persist Clipboard History Locally',
        subtitle: 'Save clipboard history and pinned snippets locally with owner-only file permissions.',
        use_markup: false,
    });
    bindSwitchRow(tracker, persistHistoryRow, settings, 'persist-history');
    behaviorGroup.add(persistHistoryRow);

    const maxHistoryRow = new Adw.SpinRow({
        title: 'Maximum History Items',
        subtitle: 'Maximum number of unpinned clipboard items retained. Pinned snippets are never evicted.',
        adjustment: new Gtk.Adjustment({
            lower: 10,
            upper: 500,
            step_increment: 10,
            page_increment: 50,
        }),
        use_markup: false,
    });
    bindSpinRow(tracker, maxHistoryRow, settings, 'max-history-items');
    behaviorGroup.add(maxHistoryRow);

    const maxTextBytesRow = new Adw.SpinRow({
        title: 'Maximum Text Size (Bytes)',
        subtitle: 'Ignore text payloads larger than this limit to protect memory and local storage.',
        adjustment: new Gtk.Adjustment({
            lower: 4096,
            upper: 1048576,
            step_increment: 4096,
            page_increment: 65536,
        }),
        use_markup: false,
    });
    bindSpinRow(tracker, maxTextBytesRow, settings, 'max-text-bytes');
    behaviorGroup.add(maxTextBytesRow);

    const maxImageBytesRow = new Adw.SpinRow({
        title: 'Maximum Image Size (Bytes)',
        subtitle: 'Ignore clipboard images larger than this limit to protect memory and local storage.',
        adjustment: new Gtk.Adjustment({
            lower: 262144,
            upper: 20971520,
            step_increment: 262144,
            page_increment: 1048576,
        }),
        use_markup: false,
    });
    bindSpinRow(tracker, maxImageBytesRow, settings, 'max-image-bytes');
    behaviorGroup.add(maxImageBytesRow);

    // 3. Privacy & Security
    const privacyGroup = new Adw.PreferencesGroup({
        title: 'Privacy &amp; Security',
        description: 'Pause clipboard capture or exclude sensitive applications from history.',
    });
    page.add(privacyGroup);

    const incognitoRow = new Adw.SwitchRow({
        title: 'Incognito Mode',
        subtitle: 'Pause capturing new clipboard items until turned off.',
        use_markup: false,
    });
    bindSwitchRow(tracker, incognitoRow, settings, 'incognito-mode');
    privacyGroup.add(incognitoRow);

    const ignoredAppsExpander = new Adw.ExpanderRow({
        title: 'Advanced: Ignored Applications',
        subtitle: 'Application class IDs excluded from clipboard capture when protection is enabled.',
        expanded: false,
        use_markup: false,
    });

    const ignorePwManagersRow = new Adw.SwitchRow({
        title: 'Ignore Password Managers',
        subtitle: 'Skip clipboard items flagged as sensitive or copied from ignored application class IDs.',
        use_markup: false,
    });
    bindSwitchRow(tracker, ignorePwManagersRow, settings, 'ignore-password-managers', {
        onChanged: active => {
            ignoredAppsExpander.sensitive = Boolean(active);
        },
    });
    ignoredAppsExpander.sensitive = safeGetBoolean(settings, 'ignore-password-managers', true);
    privacyGroup.add(ignorePwManagersRow);
    privacyGroup.add(ignoredAppsExpander);

    const addEntryRow = new Adw.EntryRow({
        title: 'Add Application Class ID',
        use_markup: false,
    });
    const addButton = new Gtk.Button({
        label: 'Add',
        valign: Gtk.Align.CENTER,
        sensitive: false,
        css_classes: ['suggested-action'],
    });
    setButtonAccessibleLabel(
        addButton,
        'Add application class ID',
        'Append an application window class ID to the ignored list'
    );
    addEntryRow.add_suffix(addButton);
    ignoredAppsExpander.add_row(addEntryRow);

    const readIgnoredClasses = () => safeGetStrv(settings, 'ignored-wm-classes', [])
        .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
        .filter(Boolean);

    const getEntryText = () => (
        typeof addEntryRow.get_text === 'function'
            ? addEntryRow.get_text()
            : String(addEntryRow.text ?? '')
    );

    const setEntryText = text => {
        if (typeof addEntryRow.set_text === 'function')
            addEntryRow.set_text(text);
        else
            addEntryRow.text = text;
    };

    const syncAddButtonSensitivity = () => {
        const candidate = getEntryText().trim();
        const current = readIgnoredClasses();
        const isDuplicate = current.some(entry => entry === candidate);
        addButton.sensitive = candidate.length > 0 && !isDuplicate;
    };

    const commitNewClass = () => {
        const candidate = getEntryText().trim();
        if (!candidate)
            return;
        const current = readIgnoredClasses();
        if (current.some(entry => entry === candidate))
            return;
        safeSetStrv(settings, 'ignored-wm-classes', [...current, candidate]);
        setEntryText('');
        syncAddButtonSensitivity();
    };

    tracker.connect(addEntryRow, 'changed', syncAddButtonSensitivity);
    tracker.connect(addEntryRow, 'entry-activated', commitNewClass);
    tracker.connect(addEntryRow, 'apply', commitNewClass);
    tracker.connect(addButton, 'clicked', commitNewClass);

    let dynamicClassRows = [];
    let dynamicSignals = [];

    const clearDynamicClassRows = () => {
        for (const {obj, id} of dynamicSignals) {
            try {
                if (id && typeof obj?.disconnect === 'function')
                    obj.disconnect(id);
            } catch {
                // Already disconnected
            }
        }
        dynamicSignals = [];

        for (const row of dynamicClassRows)
            ignoredAppsExpander.remove?.(row);
        dynamicClassRows = [];
    };

    const rebuildIgnoredClassRows = () => {
        clearDynamicClassRows();
        const entries = readIgnoredClasses();

        for (const wmClass of entries) {
            const row = new Adw.ActionRow({
                title: wmClass,
                use_markup: false,
            });
            const removeButton = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
            });
            setButtonAccessibleLabel(
                removeButton,
                `Remove ${wmClass}`,
                `Remove ${wmClass} from ignored applications`
            );
            row.add_suffix(removeButton);
            ignoredAppsExpander.add_row(row);

            const sigId = tracker.connect(removeButton, 'clicked', () => {
                const updated = readIgnoredClasses().filter(item => item !== wmClass);
                safeSetStrv(settings, 'ignored-wm-classes', updated);
            });
            dynamicSignals.push({obj: removeButton, id: sigId});
            dynamicClassRows.push(row);
        }

        syncAddButtonSensitivity();
    };

    rebuildIgnoredClassRows();

    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::ignored-wm-classes', () => {
            if (!tracker.disposed)
                rebuildIgnoredClassRows();
        });
    }

    tracker.addCleanup(() => {
        dynamicSignals = [];
        dynamicClassRows = [];
    });

    return {
        widget: page,
        title,
    };
}
