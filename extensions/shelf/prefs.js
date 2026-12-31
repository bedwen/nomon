/**
 * extensions/shelf/prefs.js
 *
 * Native GTK 4 / Libadwaita preferences window for Nomon Shelf.
 * Exposes 100% of org.gnome.shell.extensions.nomon-shelf GSettings keys.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const OVERFLOW_OPTIONS = [
    {id: 'fifo', label: 'Replace oldest unpinned item (FIFO)'},
    {id: 'reject', label: 'Reject drop when full'},
];

const AUTO_EXPIRE_OPTIONS = [
    {minutes: 0, label: 'Off'},
    {minutes: 15, label: '15 min'},
    {minutes: 60, label: '1 hour'},
    {minutes: 1440, label: '24 hours'},
];

const RESET_KEYS = [
    'slot-count',
    'overflow-policy',
    'remove-on-drag-out',
    'max-image-size-mb',
    'persist-items',
    'auto-expire-minutes',
];

export default class NomonShelfPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        window.set_default_size(640, 560);
        window.set_title('Nomon Shelf Preferences');

        const page = new Adw.PreferencesPage({
            title: 'Shelf',
            icon_name: 'folder-drag-accept-symbolic',
        });
        window.add(page);

        // --- Capacity & Overflow Group ---
        const capacityGroup = new Adw.PreferencesGroup({
            title: 'Capacity &amp; Overflow',
            description: 'Configure how many staging slots appear and how full-shelf drops behave.',
        });
        page.add(capacityGroup);

        const slotCountRow = new Adw.SpinRow({
            title: 'Staging Slots',
            subtitle: 'Number of slots available when dropping items onto Nomon Island (3 to 8).',
            adjustment: new Gtk.Adjustment({
                lower: 3,
                upper: 8,
                step_increment: 1,
                page_increment: 1,
                value: settings.get_int('slot-count'),
            }),
        });
        settings.bind('slot-count', slotCountRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        capacityGroup.add(slotCountRow);

        const overflowRow = new Adw.ComboRow({
            title: 'When Shelf Is Full',
            subtitle: 'Choose whether new drops replace the oldest unpinned item or are rejected.',
            model: Gtk.StringList.new(OVERFLOW_OPTIONS.map(o => o.label)),
        });
        const syncOverflowFromSettings = () => {
            const current = settings.get_string('overflow-policy');
            const idx = OVERFLOW_OPTIONS.findIndex(o => o.id === current);
            if (idx >= 0 && overflowRow.selected !== idx)
                overflowRow.selected = idx;
        };
        syncOverflowFromSettings();
        signalIds.push(settings.connect('changed::overflow-policy', syncOverflowFromSettings));
        overflowRow.connect('notify::selected', () => {
            const opt = OVERFLOW_OPTIONS[overflowRow.selected];
            if (opt && settings.get_string('overflow-policy') !== opt.id)
                settings.set_string('overflow-policy', opt.id);
        });
        capacityGroup.add(overflowRow);

        // --- Behavior & Offline Storage Group ---
        const behaviorGroup = new Adw.PreferencesGroup({
            title: 'Drag-Out &amp; Offline Storage',
            description: 'All staged items stay strictly offline with owner-only local permissions.',
        });
        page.add(behaviorGroup);

        const removeOnDragOutRow = new Adw.SwitchRow({
            title: 'Remove Item on Drag-Out',
            subtitle: 'Clear unpinned slots after dragging out to another app. Holding Shift always copies.',
        });
        settings.bind('remove-on-drag-out', removeOnDragOutRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(removeOnDragOutRow);

        const maxImageRow = new Adw.SpinRow({
            title: 'Maximum Cached Image Size (MB)',
            subtitle: 'Upper byte limit for locally cached PNG and JPEG image drops (1 to 25 MB).',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 25,
                step_increment: 1,
                page_increment: 5,
                value: settings.get_int('max-image-size-mb'),
            }),
        });
        settings.bind('max-image-size-mb', maxImageRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(maxImageRow);

        const persistRow = new Adw.SwitchRow({
            title: 'Persist Items Across Sessions',
            subtitle: 'Save staged items locally in owner-only storage so they survive logouts.',
        });
        settings.bind('persist-items', persistRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(persistRow);

        const autoExpireRow = new Adw.ComboRow({
            title: 'Auto-expire unpinned items',
            subtitle: 'Automatically clear unpinned items after the selected time. Pinned items are never expired.',
            model: Gtk.StringList.new(AUTO_EXPIRE_OPTIONS.map(o => o.label)),
        });
        const syncAutoExpireFromSettings = () => {
            const current = settings.get_int('auto-expire-minutes');
            const idx = AUTO_EXPIRE_OPTIONS.findIndex(o => o.minutes === current);
            if (idx >= 0 && autoExpireRow.selected !== idx)
                autoExpireRow.selected = idx;
        };
        syncAutoExpireFromSettings();
        signalIds.push(settings.connect('changed::auto-expire-minutes', syncAutoExpireFromSettings));
        autoExpireRow.connect('notify::selected', () => {
            const opt = AUTO_EXPIRE_OPTIONS[autoExpireRow.selected];
            if (opt && settings.get_int('auto-expire-minutes') !== opt.minutes)
                settings.set_int('auto-expire-minutes', opt.minutes);
        });
        behaviorGroup.add(autoExpireRow);

        // --- Maintenance Group ---
        const maintenanceGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        page.add(maintenanceGroup);

        const resetRow = new Adw.ActionRow({
            title: 'Reset to Defaults',
            subtitle: 'Restore default slot count, overflow policy, and storage settings.',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Reset all Nomon Shelf settings to defaults',
        });
        resetBtn.add_css_class('destructive-action');
        resetBtn.update_property([Gtk.AccessibleProperty.LABEL], ['Reset Nomon Shelf settings to defaults']);
        resetBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset Nomon Shelf settings?',
                body: 'All slot count, overflow policy, drag-out, and local storage settings will return to their defaults.',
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
                window.add_toast(new Adw.Toast({
                    title: 'Nomon Shelf settings reset to defaults',
                    timeout: 2,
                    use_markup: false,
                }));
            });
        });
        resetRow.add_suffix(resetBtn);
        resetRow.set_activatable_widget(resetBtn);
        maintenanceGroup.add(resetRow);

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
    }
}
