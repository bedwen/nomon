/**
 * extensions/clip/prefs.js
 *
 * Native GTK 4 + Libadwaita preferences window for Nomon Clip.
 * Auto-paste is OFF by default and clearly documented. Zero sync I/O.
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {validateAccelerator} from './logic/keybindingConflict.js';
import {formatAutoPasteStatus} from './logic/virtualPaste.js';

const TOGGLE_SHORTCUT_KEY = 'toggle-clip-shortcut';

const RESET_KEYS = [
    TOGGLE_SHORTCUT_KEY,
    'auto-paste',
    'auto-paste-status',
    'strip-trailing-newline',
    'max-history-items',
    'max-text-bytes',
    'max-image-bytes',
    'persist-history',
    'incognito-mode',
    'ignore-password-managers',
    'ignored-wm-classes',
];

export default class NomonClipPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        window.connect('destroy', () => {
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
            icon_name: 'edit-paste-symbolic',
        });
        window.add(page);

        // 1. Behavior
        const behaviorGroup = new Adw.PreferencesGroup({
            title: 'Behavior',
            description: 'Configure palette behavior and opt-in auto-paste.',
        });
        page.add(behaviorGroup);

        const autoPasteRow = new Adw.SwitchRow({
            title: 'Auto-paste selected item',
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
            const status = formatAutoPasteStatus(settings.get_string('auto-paste-status'));
            autoPasteRow.set_subtitle(status.subtitle);
            autoPasteWarningIcon.visible = status.unavailable;
            autoPasteWarningIcon.tooltip_text = status.tooltip || null;
        };
        syncAutoPasteStatus();
        signalIds.push(settings.connect('changed::auto-paste-status', syncAutoPasteStatus));
        settings.bind('auto-paste', autoPasteRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(autoPasteRow);

        const stripNewlineRow = new Adw.SwitchRow({
            title: 'Strip trailing newline on paste',
            subtitle: 'Prevents copied lines with hidden line breaks from executing immediately inside terminals.',
        });
        settings.bind('strip-trailing-newline', stripNewlineRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(stripNewlineRow);

        const persistRow = new Adw.SwitchRow({
            title: 'Persist history locally',
            subtitle: 'Save history and pinned snippets under ~/.local/share/nomon-clip/ with owner-only (0600) permissions.',
        });
        settings.bind('persist-history', persistRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(persistRow);

        const maxItemsRow = new Adw.SpinRow({
            title: 'Maximum history items',
            subtitle: 'Number of unpinned entries retained. Pinned snippets are never evicted.',
            adjustment: new Gtk.Adjustment({lower: 10, upper: 500, step_increment: 10, page_increment: 50}),
        });
        settings.bind('max-history-items', maxItemsRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(maxItemsRow);

        // 2. Privacy & Security
        const privacyGroup = new Adw.PreferencesGroup({
            title: 'Privacy &amp; Security',
            description: 'Nomon Clip runs zero external commands and filters sensitive clipboard entries before saving.',
        });
        page.add(privacyGroup);

        const incognitoRow = new Adw.SwitchRow({
            title: 'Incognito mode',
            subtitle: 'Pause capturing new clipboard items until turned off.',
        });
        settings.bind('incognito-mode', incognitoRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        privacyGroup.add(incognitoRow);

        const ignorePwRow = new Adw.SwitchRow({
            title: 'Ignore password managers',
            subtitle: 'Skip entries marked with x-kde-passwordManagerHint or copied from ignored app classes.',
        });
        settings.bind('ignore-password-managers', ignorePwRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        privacyGroup.add(ignorePwRow);

        const ignoredEntry = new Adw.EntryRow({
            title: 'Ignored WM_CLASS list (comma-separated)',
        });
        const syncIgnored = () => {
            const joined = settings.get_strv('ignored-wm-classes').join(', ');
            if (ignoredEntry.get_text() !== joined)
                ignoredEntry.set_text(joined);
        };
        syncIgnored();
        signalIds.push(settings.connect('changed::ignored-wm-classes', syncIgnored));
        ignoredEntry.connect('apply', () => {
            const list = ignoredEntry.get_text()
                .split(',')
                .map(s => s.trim())
                .filter(Boolean);
            settings.set_strv('ignored-wm-classes', list);
        });
        ignoredEntry.set_show_apply_button(true);
        settings.bind('ignore-password-managers', ignoredEntry, 'sensitive', Gio.SettingsBindFlags.GET);
        privacyGroup.add(ignoredEntry);

        const maxTextRow = new Adw.SpinRow({
            title: 'Max text size (bytes)',
            subtitle: 'Ignore text payloads larger than this limit to protect memory and disk.',
            adjustment: new Gtk.Adjustment({lower: 4096, upper: 1048576, step_increment: 4096, page_increment: 65536}),
        });
        settings.bind('max-text-bytes', maxTextRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        privacyGroup.add(maxTextRow);

        const maxImageRow = new Adw.SpinRow({
            title: 'Max image size (bytes)',
            subtitle: 'Ignore clipboard PNG images larger than this limit.',
            adjustment: new Gtk.Adjustment({lower: 262144, upper: 20971520, step_increment: 262144, page_increment: 1048576}),
        });
        settings.bind('max-image-bytes', maxImageRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        privacyGroup.add(maxImageRow);

        // 3. Shortcut
        const shortcutGroup = new Adw.PreferencesGroup({
            title: 'Shortcut',
            description: 'Global keyboard shortcut to open or close the clipboard palette.',
        });
        page.add(shortcutGroup);

        const shortcutRow = new Adw.EntryRow({
            title: 'Toggle shortcut (GTK accelerator)',
        });
        const syncShortcut = () => {
            const current = settings.get_strv(TOGGLE_SHORTCUT_KEY)[0] ?? '<Super>v';
            if (shortcutRow.get_text() !== current)
                shortcutRow.set_text(current);
            shortcutRow.remove_css_class('error');
        };
        syncShortcut();
        signalIds.push(settings.connect(`changed::${TOGGLE_SHORTCUT_KEY}`, syncShortcut));
        shortcutRow.set_show_apply_button(true);
        shortcutRow.connect('changed', () => {
            shortcutRow.remove_css_class('error');
        });
        shortcutRow.connect('apply', () => {
            const result = validateAccelerator(shortcutRow.get_text(), {
                parseAccelerator: accel => Gtk.accelerator_parse(accel),
            });
            if (!result.valid) {
                shortcutRow.add_css_class('error');
                window.add_toast(new Adw.Toast({
                    title: result.reason ?? 'Invalid shortcut accelerator.',
                    use_markup: false,
                }));
                return;
            }
            shortcutRow.remove_css_class('error');
            settings.set_strv(TOGGLE_SHORTCUT_KEY, [result.normalized]);
            window.add_toast(new Adw.Toast({
                title: `Shortcut updated to ${result.normalized}`,
                use_markup: false,
            }));
        });
        shortcutGroup.add(shortcutRow);

        // 4. Reset
        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        page.add(resetGroup);

        const resetRow = new Adw.ActionRow({
            title: 'Reset to defaults',
            subtitle: 'Restore all Nomon Clip settings (auto-paste returns to disabled).',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
        });
        resetBtn.add_css_class('destructive-action');
        resetBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset Nomon Clip settings?',
                body: 'All behavior, privacy, and shortcut settings will return to their defaults.',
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
                for (const key of RESET_KEYS)
                    settings.reset(key);
                window.add_toast(new Adw.Toast({title: 'Settings reset to defaults'}));
            });
        });
        resetRow.add_suffix(resetBtn);
        resetGroup.add(resetRow);
    }
}
