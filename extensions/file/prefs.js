/**
 * extensions/file/prefs.js
 *
 * Native GTK 4 + Libadwaita preferences window for Nomon File.
 * Follows DESIGN.md conventions with zero synchronous I/O and full signal
 * disconnection on window::destroy.
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PackageUpdateService} from './lib/shared/packageUpdateService.js';
import {
    DEFAULT_TOGGLE_SHORTCUT,
    MODIFIER_PRESETS,
    validateToggleShortcut,
} from './logic/triggerPolicy.js';
import {NautilusScriptService, getNautilusScriptPath} from './services/nautilusScriptService.js';

const IMAGE_PRESETS = [
    {id: 'web', label: 'Web optimize (quality 82, stripped)'},
    {id: 'half', label: 'Half resolution (50%)'},
    {id: '1920', label: 'Max edge 1920 px'},
];

const PDF_PRESETS = [
    {id: 'ebook', label: 'Ebook (balanced 150 dpi)'},
    {id: 'screen', label: 'Screen (smallest 72 dpi)'},
    {id: 'printer', label: 'Printer (high quality 300 dpi)'},
];

const VIDEO_PRESETS = [
    {id: '1080p', label: '1080p (high quality)'},
    {id: '720p', label: '720p (balanced)'},
    {id: 'small', label: 'Small (480p compact)'},
];

const TOGGLE_SHORTCUT_KEY = 'toggle-file-shortcut';

const RESET_KEYS = [
    TOGGLE_SHORTCUT_KEY,
    'trigger-modifier',
    'enable-drag-drop-capsule',
    'output-suffix',
    'prefer-direct-conversion-name',
    'command-timeout-seconds',
    'max-file-size-mb',
    'image-resize-preset',
    'pdf-compress-preset',
    'video-compress-preset',
    'nautilus-integration-enabled',
    'notify-tool-updates',
];

export default class NomonFilePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];
        const nautilusService = new NautilusScriptService();
        const packageUpdates = new PackageUpdateService();
        const cancellable = new Gio.Cancellable();

        window.connect('destroy', () => {
            cancellable.cancel();
            while (signalIds.length > 0) {
                const id = signalIds.pop();
                try {
                    settings.disconnect(id);
                } catch {
                    // Already disconnected
                }
            }
        });

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        // 1. Trigger & Behavior
        const triggerGroup = new Adw.PreferencesGroup({
            title: 'Trigger &amp; Behavior',
            description: 'Configure how the radial file action wheel opens and safety limits for local CLI tools.',
        });
        page.add(triggerGroup);

        const shortcutRow = new Adw.EntryRow({
            title: `Global keyboard shortcut (e.g. ${DEFAULT_TOGGLE_SHORTCUT})`,
        });
        shortcutRow.set_show_apply_button(true);

        const syncShortcutRow = () => {
            const list = settings.get_strv(TOGGLE_SHORTCUT_KEY);
            const current = list[0] ?? '';
            if (shortcutRow.get_text() !== current)
                shortcutRow.set_text(current);
            shortcutRow.remove_css_class('error');
        };
        syncShortcutRow();
        signalIds.push(settings.connect(`changed::${TOGGLE_SHORTCUT_KEY}`, syncShortcutRow));

        shortcutRow.connect('changed', () => {
            shortcutRow.remove_css_class('error');
        });
        shortcutRow.connect('apply', () => {
            const result = validateToggleShortcut(shortcutRow.get_text(), {
                parseAccelerator: accel => Gtk.accelerator_parse(accel),
            });
            if (!result.valid) {
                shortcutRow.add_css_class('error');
                window.add_toast(new Adw.Toast({
                    title: result.reason ?? `Invalid shortcut. Example: ${DEFAULT_TOGGLE_SHORTCUT}.`,
                    use_markup: false,
                }));
                return;
            }
            shortcutRow.remove_css_class('error');
            const next = result.normalized ? [result.normalized] : [];
            settings.set_strv(TOGGLE_SHORTCUT_KEY, next);
            window.add_toast(new Adw.Toast({
                title: result.normalized
                    ? `Global shortcut set to ${result.normalized}`
                    : 'Global keyboard shortcut disabled',
                use_markup: false,
            }));
        });
        triggerGroup.add(shortcutRow);

        this._addComboRow(
            triggerGroup,
            settings,
            signalIds,
            'trigger-modifier',
            'Mouse trigger modifier',
            'Hold this modifier while right-clicking (note: on Wayland, app windows may not forward clicks to the compositor stage; use the global keyboard shortcut above).',
            MODIFIER_PRESETS
        );

        const dndRow = new Adw.SwitchRow({
            title: 'Drag-and-drop capsule',
            subtitle: 'Show an obsidian drop-zone capsule near the cursor during file drags.',
        });
        settings.bind('enable-drag-drop-capsule', dndRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        triggerGroup.add(dndRow);

        const timeoutRow = new Adw.SpinRow({
            title: 'Command timeout (seconds)',
            subtitle: 'Terminate any local CLI operation that runs longer than this limit.',
            adjustment: new Gtk.Adjustment({lower: 10, upper: 600, step_increment: 10, page_increment: 30}),
        });
        settings.bind('command-timeout-seconds', timeoutRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        triggerGroup.add(timeoutRow);

        const sizeRow = new Adw.SpinRow({
            title: 'Maximum file size (MB)',
            subtitle: 'Refuse oversized input files to protect memory and temporary disk space.',
            adjustment: new Gtk.Adjustment({lower: 10, upper: 4096, step_increment: 32, page_increment: 128}),
        });
        settings.bind('max-file-size-mb', sizeRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        triggerGroup.add(sizeRow);

        const notifyUpdatesRow = new Adw.SwitchRow({
            title: 'Notify on CLI security updates',
            subtitle: 'Check the local system package cache (offline, weekly) for security-sensitive tool updates.',
        });
        settings.bind('notify-tool-updates', notifyUpdatesRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        triggerGroup.add(notifyUpdatesRow);

        // 2. Output Naming & Presets
        const namingGroup = new Adw.PreferencesGroup({
            title: 'Output Naming &amp; Presets',
            description: 'Nomon File never overwrites originals; all outputs are staged in /tmp and verified first.',
        });
        page.add(namingGroup);

        const suffixRow = new Adw.EntryRow({
            title: 'Output suffix (e.g. _edited)',
        });
        settings.bind('output-suffix', suffixRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        namingGroup.add(suffixRow);

        const directConvRow = new Adw.SwitchRow({
            title: 'Prefer clean filename for conversions',
            subtitle: 'Save report.docx as report.pdf if free; append the suffix on any collision.',
        });
        settings.bind('prefer-direct-conversion-name', directConvRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        namingGroup.add(directConvRow);

        this._addComboRow(
            namingGroup,
            settings,
            signalIds,
            'image-resize-preset',
            'Default image compress preset',
            'Preset invoked when clicking the Compress slice on images.',
            IMAGE_PRESETS
        );

        this._addComboRow(
            namingGroup,
            settings,
            signalIds,
            'pdf-compress-preset',
            'Default PDF compress preset',
            'Ghostscript PDFSETTINGS quality preset (executed with -dSAFER).',
            PDF_PRESETS
        );

        this._addComboRow(
            namingGroup,
            settings,
            signalIds,
            'video-compress-preset',
            'Default video compress preset',
            'Preset invoked when clicking the Compress slice on video files.',
            VIDEO_PRESETS
        );

        // 3. Detected CLI Tools & Offline Security Updates
        const toolsGroup = new Adw.PreferencesGroup({
            title: 'Detected CLI Tools',
            description: 'Checked offline from your PATH and local system package cache.',
        });
        page.add(toolsGroup);

        const toolRows = [];
        const populateToolRows = async () => {
            const result = await packageUpdates.checkForExtension('file@nomon.local', cancellable);
            if (cancellable.is_cancelled())
                return;

            for (const row of toolRows)
                toolsGroup.remove(row);
            toolRows.length = 0;

            const sourceLabel = result.backend === 'local-only'
                ? 'local version baseline'
                : `${result.backend} local cache`;
            toolsGroup.set_description(
                result.pendingCount > 0
                    ? `${result.pendingCount} CLI update(s) found via ${sourceLabel} (offline).`
                    : `All installed CLI tools up to date via ${sourceLabel} (offline).`
            );

            for (const item of result.reports) {
                const row = new Adw.ActionRow({
                    use_markup: false,
                });
                row.set_title(item.label);
                row.set_subtitle(item.summary);
                const badge = new Gtk.Label({
                    valign: Gtk.Align.CENTER,
                });
                if (item.status === 'update-available') {
                    badge.set_label('Update available');
                    badge.add_css_class('warning');
                } else if (item.status === 'outdated-floor') {
                    badge.set_label('Outdated');
                    badge.add_css_class('error');
                } else if (item.status === 'up-to-date') {
                    badge.set_label('Up to date');
                    badge.add_css_class('success');
                } else {
                    badge.set_label('Missing');
                    badge.add_css_class('dimmed');
                }
                row.add_suffix(badge);
                toolsGroup.add(row);
                toolRows.push(row);
            }
        };

        const toolsHeaderBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });
        const updatesBtn = new Gtk.Button({
            label: 'Software Updates',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Open GNOME Software Updates',
        });
        updatesBtn.connect('clicked', () => {
            if (!packageUpdates.openSoftwareUpdates()) {
                window.add_toast(new Adw.Toast({
                    title: 'GNOME Software not found — update via your package manager',
                }));
            }
        });
        toolsHeaderBox.append(updatesBtn);

        const refreshBtn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Re-scan PATH and local package cache',
        });
        refreshBtn.add_css_class('flat');
        refreshBtn.connect('clicked', () => {
            populateToolRows().catch(() => {});
        });
        toolsHeaderBox.append(refreshBtn);
        toolsGroup.set_header_suffix(toolsHeaderBox);
        populateToolRows().catch(() => {});

        // 4. Files Script Integration
        const integrationGroup = new Adw.PreferencesGroup({
            title: 'Files Script Integration',
            description: `Optional helper script at ${GLib.markup_escape_text(getNautilusScriptPath(), -1)} to launch Nomon File directly from the context menu.`,
        });
        page.add(integrationGroup);

        const nautilusRow = new Adw.SwitchRow({
            title: 'Install Files context-menu script',
            subtitle: 'Passes selected URIs directly over D-Bus without using the clipboard.',
        });
        integrationGroup.add(nautilusRow);

        let syncingSwitch = true;
        const applyNautilusState = (want, {showToast = false} = {}) => {
            syncingSwitch = true;
            if (nautilusRow.get_active() !== want)
                nautilusRow.set_active(want);
            return nautilusService.syncEnabled(want).then(() => {
                if (settings.get_boolean('nautilus-integration-enabled') !== want)
                    settings.set_boolean('nautilus-integration-enabled', want);
                if (showToast) {
                    window.add_toast(new Adw.Toast({
                        title: want ? 'Helper script installed' : 'Helper script removed',
                        use_markup: false,
                    }));
                }
            }).catch(async err => {
                const actual = await nautilusService.isInstalled().catch(() => !want);
                if (nautilusRow.get_active() !== actual)
                    nautilusRow.set_active(actual);
                if (settings.get_boolean('nautilus-integration-enabled') !== actual)
                    settings.set_boolean('nautilus-integration-enabled', actual);
                window.add_toast(new Adw.Toast({
                    title: `Failed: ${err?.message ?? err}`,
                    use_markup: false,
                }));
            }).finally(() => {
                syncingSwitch = false;
            });
        };

        nautilusService.isInstalled().then(installed => {
            nautilusRow.set_active(installed);
            settings.set_boolean('nautilus-integration-enabled', installed);
            syncingSwitch = false;
        }).catch(() => {
            syncingSwitch = false;
        });

        nautilusRow.connect('notify::active', () => {
            if (syncingSwitch)
                return;
            applyNautilusState(nautilusRow.get_active(), {showToast: true});
        });

        signalIds.push(settings.connect('changed::nautilus-integration-enabled', () => {
            if (syncingSwitch)
                return;
            applyNautilusState(settings.get_boolean('nautilus-integration-enabled'), {showToast: false});
        }));

        // 5. Reset to Defaults
        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        page.add(resetGroup);

        const resetRow = new Adw.ActionRow({
            title: 'Reset to defaults',
            subtitle: 'Restore all Nomon File settings to their default values.',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
        });
        resetBtn.add_css_class('destructive-action');
        resetBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset Nomon File settings?',
                body: 'All trigger, naming, and preset options will return to their default values.',
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.choose(window, null, (_dlg, res) => {
                let response = 'cancel';
                try {
                    response = dialog.choose_finish(res);
                } catch {
                    return;
                }
                if (response !== 'reset')
                    return;
                syncingSwitch = true;
                for (const key of RESET_KEYS)
                    settings.reset(key);
                const defaultNautilus = settings.get_boolean('nautilus-integration-enabled');
                applyNautilusState(defaultNautilus, {showToast: false}).then(() => {
                    window.add_toast(new Adw.Toast({title: 'Settings reset to defaults'}));
                });
            });
        });
        resetRow.add_suffix(resetBtn);
        resetGroup.add(resetRow);
    }

    _addComboRow(group, settings, signalIds, key, title, subtitle, items) {
        const model = Gtk.StringList.new(items.map(i => i.label));
        const row = new Adw.ComboRow({title, subtitle, model});

        const syncFromSettings = () => {
            const current = settings.get_string(key);
            const idx = Math.max(0, items.findIndex(i => i.id === current));
            if (row.get_selected() !== idx)
                row.set_selected(idx);
        };

        syncFromSettings();
        signalIds.push(settings.connect(`changed::${key}`, syncFromSettings));

        row.connect('notify::selected', () => {
            const idx = row.get_selected();
            const chosen = items[idx];
            if (chosen && settings.get_string(key) !== chosen.id)
                settings.set_string(key, chosen.id);
        });

        group.add(row);
        return row;
    }
}
