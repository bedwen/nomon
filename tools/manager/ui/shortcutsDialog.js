/**
 * tools/manager/ui/shortcutsDialog.js
 *
 * Native Libadwaita Keyboard Shortcuts overview dialog for Nomon Manager.
 * Displays Nomon Manager shortcuts and all installed @nomon.local extensions'
 * current GSettings shortcuts grouped by extension, highlighting conflicts and
 * providing direct "Open Preferences" buttons to resolve them.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {ResourceTracker} from '../../../shared/lifecycle.js';
import {setButtonAccessibleLabel} from './uiHelpers.js';

/**
 * Escapes dynamic text for Libadwaita widgets whose properties parse Pango markup
 * (e.g. Adw.PreferencesGroup title/description).
 *
 * @param {string|null|undefined} text
 * @returns {string}
 */
export function escapePangoMarkup(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Builds a horizontal box of styled keycap pills for a shortcut item.
 *
 * @param {Array<{display: string}>} normalizedBindings
 * @param {boolean} hasConflict
 * @returns {Gtk.Box}
 */
function buildKeycapBox(normalizedBindings, hasConflict) {
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });

    if (!Array.isArray(normalizedBindings) || normalizedBindings.length === 0) {
        box.append(new Gtk.Label({
            label: 'Unassigned',
            valign: Gtk.Align.CENTER,
            css_classes: ['dimmed', 'caption'],
        }));
        return box;
    }

    for (const binding of normalizedBindings) {
        const pill = new Gtk.Label({
            label: binding.display,
            valign: Gtk.Align.CENTER,
            css_classes: hasConflict
                ? ['nomon-manager-keycap', 'nomon-manager-keycap-conflict']
                : ['nomon-manager-keycap'],
        });
        box.append(pill);
    }

    return box;
}

/**
 * Creates an "Open Preferences" button for an extension, tracking its signal in `scope`.
 *
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.scope
 * @param {object|null} options.ext
 * @param {string} options.ownerTitle
 * @param {boolean} options.shellConnected
 * @param {(ext: object) => void} options.onOpenPrefs
 * @param {string} [options.label='Open Preferences']
 * @param {boolean} [options.compact=false]
 * @returns {Gtk.Button}
 */
function createOpenPrefsButton({
    scope,
    ext,
    ownerTitle,
    shellConnected,
    onOpenPrefs,
    label = 'Open Preferences',
    compact = false,
}) {
    const canOpen = Boolean(shellConnected && ext?.hasPrefs && typeof onOpenPrefs === 'function');
    let tooltip;
    if (canOpen)
        tooltip = `Open preferences for ${ownerTitle}`;
    else if (!shellConnected)
        tooltip = 'Unavailable while disconnected from the shell session.';
    else
        tooltip = `${ownerTitle} does not expose a preferences window.`;

    const btn = new Gtk.Button({
        label,
        valign: Gtk.Align.CENTER,
        sensitive: canOpen,
        tooltip_text: tooltip,
        css_classes: compact ? ['flat'] : ['flat', 'nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(btn, `Open Preferences for ${ownerTitle}`, tooltip);

    if (canOpen) {
        scope.connect(btn, 'clicked', () => {
            onOpenPrefs(ext);
        });
    }

    return btn;
}

/**
 * Builds the Shortcut Conflicts preferences group when one or more conflicts exist.
 *
 * @param {object} options
 * @param {Array<object>} options.conflicts
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.scope
 * @param {Map<string, object>} options.extensionsByUuid
 * @param {boolean} options.shellConnected
 * @param {(ext: object) => void} options.onOpenPrefs
 * @returns {Adw.PreferencesGroup}
 */
function buildConflictsGroup({
    conflicts,
    scope,
    extensionsByUuid,
    shellConnected,
    onOpenPrefs,
}) {
    const group = new Adw.PreferencesGroup({
        title: escapePangoMarkup('Shortcut Conflicts'),
        description: escapePangoMarkup(
            'Multiple extensions share the same keybinding. Open preferences to reassign one of them.'
        ),
    });

    for (const conflict of conflicts) {
        const entryLabels = conflict.entries.map(e => `${e.ownerTitle}: ${e.label}`);
        const row = new Adw.ActionRow({
            title: conflict.display,
            subtitle: entryLabels.join(' · '),
            use_markup: false,
        });

        const suffixBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });

        const seenUuids = new Set();
        for (const entry of conflict.entries) {
            if (!entry.uuid || seenUuids.has(entry.uuid))
                continue;
            seenUuids.add(entry.uuid);
            const ext = extensionsByUuid.get(entry.uuid) ?? {
                uuid: entry.uuid,
                displayName: entry.ownerTitle,
                hasPrefs: entry.hasPrefs,
            };
            suffixBox.append(createOpenPrefsButton({
                scope,
                ext,
                ownerTitle: entry.ownerTitle,
                shellConnected,
                onOpenPrefs,
                label: entry.ownerTitle,
                compact: true,
            }));
        }

        row.add_suffix(suffixBox);
        group.add(row);
    }

    return group;
}

/**
 * Presents the native Libadwaita Keyboard Shortcuts overview dialog.
 *
 * @param {Gtk.Window} parentWindow
 * @param {ReturnType<import('../logic/shortcutsModel.js').buildShortcutOverview>} overview
 * @param {object} [options]
 * @param {import('../../../shared/lifecycle.js').ResourceTracker|null} [options.tracker=null]
 * @param {(ext: object) => void} [options.onOpenPrefs=null]
 * @param {Array<object>} [options.extensions=[]]
 * @param {boolean} [options.shellConnected=false]
 * @returns {Adw.Dialog|Adw.Window}
 */
export function showShortcutsDialog(
    parentWindow,
    overview,
    {
        tracker = null,
        onOpenPrefs = null,
        extensions = [],
        shellConnected = false,
    } = {}
) {
    const dialogScope = tracker ? tracker.createScope() : new ResourceTracker();
    const extensionsByUuid = new Map();
    if (Array.isArray(extensions)) {
        for (const ext of extensions) {
            if (ext?.uuid)
                extensionsByUuid.set(ext.uuid, ext);
        }
    }

    const toolbarView = new Adw.ToolbarView();
    toolbarView.add_top_bar(new Adw.HeaderBar());

    const conflicts = Array.isArray(overview?.conflicts) ? overview.conflicts : [];
    const conflictCount = overview?.conflictCount ?? conflicts.length;

    if (conflictCount > 0) {
        const bannerTitle = conflictCount === 1
            ? '1 shortcut conflict detected across installed extensions.'
            : `${conflictCount} shortcut conflicts detected across installed extensions.`;
        const conflictBanner = new Adw.Banner({
            title: escapePangoMarkup(bannerTitle),
            revealed: true,
            css_classes: ['nomon-manager-conflict-banner'],
        });
        toolbarView.add_top_bar(conflictBanner);
    }

    const prefsPage = new Adw.PreferencesPage();

    if (conflictCount > 0) {
        prefsPage.add(buildConflictsGroup({
            conflicts,
            scope: dialogScope,
            extensionsByUuid,
            shellConnected,
            onOpenPrefs,
        }));
    }

    const groups = Array.isArray(overview?.groups) ? overview.groups : [];
    for (const groupData of groups) {
        const group = new Adw.PreferencesGroup({
            title: escapePangoMarkup(groupData.title || 'Shortcuts'),
        });

        if (!groupData.isManager && groupData.uuid) {
            const ext = extensionsByUuid.get(groupData.uuid) ?? {
                uuid: groupData.uuid,
                displayName: groupData.title,
                hasPrefs: groupData.hasPrefs,
            };
            const headerPrefsBtn = createOpenPrefsButton({
                scope: dialogScope,
                ext,
                ownerTitle: groupData.title || groupData.uuid,
                shellConnected,
                onOpenPrefs,
                label: 'Open Preferences',
            });
            group.set_header_suffix(headerPrefsBtn);
        }

        const items = Array.isArray(groupData.items) ? groupData.items : [];
        for (const item of items) {
            let subtitle = item.description || '';
            if (item.hasConflict && Array.isArray(item.conflictPeers) && item.conflictPeers.length > 0) {
                const peerSummary = item.conflictPeers
                    .map(p => `${p.ownerTitle} (${p.label})`)
                    .join(', ');
                subtitle = `Conflicts with ${peerSummary}`;
            }

            const row = new Adw.ActionRow({
                title: item.label || item.key || '',
                subtitle,
                use_markup: false,
            });
            row.add_suffix(buildKeycapBox(item.normalizedBindings, Boolean(item.hasConflict)));
            group.add(row);
        }

        prefsPage.add(group);
    }

    if (groups.length <= 1) {
        const emptyGroup = new Adw.PreferencesGroup({
            title: escapePangoMarkup('Installed Extensions'),
        });
        emptyGroup.add(new Adw.ActionRow({
            title: 'No extension keyboard shortcuts found',
            subtitle: 'Install a Nomon extension with keyboard shortcuts to inspect bindings here.',
            use_markup: false,
        }));
        prefsPage.add(emptyGroup);
    }

    toolbarView.set_content(prefsPage);

    if (Adw.Dialog) {
        const dialog = new Adw.Dialog({
            title: 'Keyboard Shortcuts',
            content_width: 640,
            content_height: 540,
            can_close: true,
            child: toolbarView,
        });
        dialogScope.connect(dialog, 'closed', () => {
            dialogScope.dispose();
        });
        dialog.present(parentWindow);
        return dialog;
    }

    const dialog = new Adw.Window({
        transient_for: parentWindow,
        modal: true,
        title: 'Keyboard Shortcuts',
        default_width: 640,
        default_height: 540,
        content: toolbarView,
    });
    dialogScope.connect(dialog, 'close-request', () => {
        dialogScope.dispose();
        return false;
    });
    dialog.present();
    return dialog;
}
