/**
 * tools/manager/ui/settings/shelfSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Shelf in Nomon Manager.
 * Bound strictly to existing GSettings keys on `org.gnome.shell.extensions.nomon-shelf`
 * (and reads `toggle-shelf-shortcut` from `org.gnome.shell.extensions.nomon-island`
 * via the injected `onGetExtensionSettings` callback).
 *
 * Pure UI layer: zero ../services/ imports, zero synchronous I/O, zero raw
 * accelerator text entry fields, all signals tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {createExtensionDependencyBanner} from '../../../../shared/prefsBridge.js';
import {
    bindBridgeSubOptionSensitivity,
    createIntegrationsStatusRow,
} from './integrationsCard.js';
import {
    bindComboRow,
    bindSpinRow,
    bindSwitchRow,
    createShortcutRecorderRow,
    createUnavailableSettingsPage,
    safeGetBoolean,
    safeGetInt,
} from './settingsHelpers.js';

const PAGE_TITLE = 'Nomon Shelf Settings';

const OVERFLOW_OPTIONS = [
    {id: 'fifo', label: 'Replace oldest unpinned item (FIFO)'},
    {id: 'reject', label: 'Reject drop when full'},
];

const AUTO_EXPIRE_OPTIONS = [
    {minutes: 0, clearOnLogout: false, label: 'Off'},
    {minutes: 60, clearOnLogout: false, label: '1h'},
    {minutes: 360, clearOnLogout: false, label: '6h'},
    {minutes: 1440, clearOnLogout: false, label: '24h'},
    {minutes: 0, clearOnLogout: true, label: 'On Logout'},
];

/**
 * Builds the embedded Libadwaita preferences page for `org.gnome.shell.extensions.nomon-shelf`.
 *
 * @param {object} options
 * @param {object|null} [options.extension]
 * @param {object|null} [options.settings]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks={}]
 * @returns {{widget: Adw.PreferencesPage|Adw.StatusPage, title: string}}
 */
export function buildShelfSettingsPage({extension, settings, tracker, callbacks = {}, translator = null, t: tFn = null} = {}) {
    const t = typeof translator?.t === 'function' ? translator.t : (typeof tFn === 'function' ? tFn : (s => s));
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Shelf', null, t),
            title: t(PAGE_TITLE),
        };
    }

    const container = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
        hexpand: true,
    });

    const {banner: islandBanner} = createExtensionDependencyBanner({
        dependency: {
            uuid: 'island@nomon.local',
            name: 'Nomon Island',
            dependentName: 'Nomon Shelf',
        },
        tracker,
        onToast: message => callbacks?.onToast?.(message),
        queryDependencyFn: callbacks?.queryDependencyFn,
        enableExtensionFn: callbacks?.enableExtensionFn,
        t,
    });
    container.append(islandBanner);

    const page = new Adw.PreferencesPage({
        title: t(PAGE_TITLE),
        icon_name: 'folder-drag-accept-symbolic',
    });
    const innerScroll = page.get_first_child?.();
    if (innerScroll && typeof innerScroll.set_policy === 'function') {
        innerScroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.NEVER);
        innerScroll.set_propagate_natural_height?.(true);
    }
    container.append(page);

    // 1. Capacity & Overflow
    const capacityGroup = new Adw.PreferencesGroup({
        title: 'Capacity &amp; Overflow',
        description: 'Configure how many staging slots appear and how full-shelf drops behave.',
    });

    const slotCountRow = new Adw.SpinRow({
        title: 'Staging Slots',
        subtitle: 'Number of slots available when dropping items onto Nomon Island (3 to 8).',
        use_markup: false,
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower: 3,
            upper: 8,
            step_increment: 1,
            page_increment: 1,
            value: safeGetInt(settings, 'slot-count', 5),
        }),
    });
    bindSpinRow(tracker, slotCountRow, settings, 'slot-count');
    capacityGroup.add(slotCountRow);

    const overflowRow = new Adw.ComboRow({
        title: 'When Shelf Is Full',
        subtitle: 'Choose whether new drops replace the oldest unpinned item or are rejected.',
        use_markup: false,
    });
    bindComboRow(tracker, overflowRow, settings, 'overflow-policy', OVERFLOW_OPTIONS);
    capacityGroup.add(overflowRow);
    page.add(capacityGroup);

    // 2. Slot Behavior & Offline Storage
    const behaviorGroup = new Adw.PreferencesGroup({
        title: 'Slot Behavior &amp; Offline Storage',
        description: 'Click text or image slots to copy them to the clipboard. All staged items stay strictly offline with owner-only local permissions.',
    });

    const removeOnDragOutRow = new Adw.SwitchRow({
        title: 'Clear Unpinned Slot on Shell Drop',
        subtitle: 'Remove unpinned items after dropping onto a GNOME Shell target. Hold Shift to keep them; clicking always copies without removing.',
        use_markup: false,
    });
    bindSwitchRow(tracker, removeOnDragOutRow, settings, 'remove-on-drag-out');
    behaviorGroup.add(removeOnDragOutRow);

    const maxImageRow = new Adw.SpinRow({
        title: 'Maximum Cached Image Size (MB)',
        subtitle: 'Upper byte limit for locally cached PNG and JPEG image drops (1 to 25 MB).',
        use_markup: false,
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower: 1,
            upper: 25,
            step_increment: 1,
            page_increment: 5,
            value: safeGetInt(settings, 'max-image-size-mb', 10),
        }),
    });
    bindSpinRow(tracker, maxImageRow, settings, 'max-image-size-mb');
    behaviorGroup.add(maxImageRow);

    const persistRow = new Adw.SwitchRow({
        title: 'Persist Items Across Sessions',
        subtitle: 'Save staged items locally in owner-only storage so they survive logouts.',
        use_markup: false,
    });
    bindSwitchRow(tracker, persistRow, settings, 'persist-items');
    behaviorGroup.add(persistRow);

    const autoExpireRow = new Adw.ComboRow({
        title: 'Auto-expire unpinned items',
        subtitle: 'Automatically clear unpinned items after the selected time. Pinned items are never expired.',
        use_markup: false,
        model: Gtk.StringList.new(AUTO_EXPIRE_OPTIONS.map(o => o.label)),
    });
    let syncingExpire = false;
    const syncAutoExpireFromSettings = () => {
        syncingExpire = true;
        try {
            const clearOnLogout = safeGetBoolean(settings, 'clear-on-logout', false);
            const currentMinutes = safeGetInt(settings, 'auto-expire-minutes', 0);
            let idx = 0;
            if (clearOnLogout)
                idx = AUTO_EXPIRE_OPTIONS.findIndex(o => o.clearOnLogout);
            else
                idx = AUTO_EXPIRE_OPTIONS.findIndex(o => !o.clearOnLogout && o.minutes === currentMinutes);
            const safeIdx = Math.max(0, idx);
            if (typeof autoExpireRow.set_selected === 'function')
                autoExpireRow.set_selected(safeIdx);
            else
                autoExpireRow.selected = safeIdx;
        } finally {
            syncingExpire = false;
        }
    };
    syncAutoExpireFromSettings();
    tracker.connect(autoExpireRow, 'notify::selected', () => {
        if (syncingExpire)
            return;
        const idx = typeof autoExpireRow.get_selected === 'function'
            ? autoExpireRow.get_selected()
            : autoExpireRow.selected;
        const opt = AUTO_EXPIRE_OPTIONS[idx];
        if (!opt)
            return;
        if (safeGetInt(settings, 'auto-expire-minutes', 0) !== opt.minutes)
            settings.set_int?.('auto-expire-minutes', opt.minutes);
        if (safeGetBoolean(settings, 'clear-on-logout', false) !== opt.clearOnLogout)
            settings.set_boolean?.('clear-on-logout', opt.clearOnLogout);
    });
    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::auto-expire-minutes', () => {
            if (!tracker.disposed)
                syncAutoExpireFromSettings();
        });
        tracker.connect(settings, 'changed::clear-on-logout', () => {
            if (!tracker.disposed)
                syncAutoExpireFromSettings();
        });
    }
    behaviorGroup.add(autoExpireRow);
    page.add(behaviorGroup);

    // 3. Keyboard Shortcut (owned visually by Shelf; stored on Nomon Island schema)
    const shortcutGroup = new Adw.PreferencesGroup({
        title: 'Keyboard Shortcut',
        description: 'Use Set, Reset, or Clear to configure the global Shelf shortcut.',
    });

    const islandSettings = callbacks?.onGetExtensionSettings?.({uuid: 'island@nomon.local'}) ?? null;
    const hasIslandShelfKey = Boolean(
        islandSettings &&
        (
            typeof islandSettings.settings_schema?.has_key !== 'function' ||
            islandSettings.settings_schema.has_key('toggle-shelf-shortcut')
        )
    );

    if (hasIslandShelfKey) {
        shortcutGroup.add(createShortcutRecorderRow({
            tracker,
            title: 'Toggle Nomon Shelf',
            subtitle: 'Global shortcut to open or close the floating Nomon Shelf drawer beneath the pill.',
            settings: islandSettings,
            key: 'toggle-shelf-shortcut',
            defaultBinding: '<Super><Alt>s',
            excludeSchemaId: 'org.gnome.shell.extensions.nomon-island',
            excludeKey: 'toggle-shelf-shortcut',
            onShortcutChanged: callbacks?.onShortcutChanged ?? null,
        }));
    } else {
        shortcutGroup.add(new Adw.ActionRow({
            title: 'Toggle Nomon Shelf',
            subtitle: 'Install Nomon Island to configure the global Shelf drawer shortcut.',
            use_markup: false,
        }));
    }

    page.add(shortcutGroup);

    // 4. Integrations (Shelf ↔ File & companions)
    const synergyGroup = new Adw.PreferencesGroup({
        title: 'Integrations',
        description: 'Manage cross-extension bridges in the Integrations hub and configure Shelf-specific behavior below.',
    });

    const integrationsCard = createIntegrationsStatusRow({
        extensionUuid: 'shelf@nomon.local',
        settings,
        tracker,
        callbacks,
    });
    synergyGroup.add(integrationsCard.row);

    const autoStageRow = new Adw.SwitchRow({
        title: 'Auto-stage Transformed Outputs',
        subtitle: 'Place transformed files back into Shelf when a job launched from Shelf completes cleanly.',
        use_markup: false,
    });
    bindSwitchRow(tracker, autoStageRow, settings, 'synergy-file-auto-stage-output');
    bindBridgeSubOptionSensitivity(tracker, autoStageRow, settings, 'synergy-file-bridge', true);
    synergyGroup.add(autoStageRow);

    page.add(synergyGroup);

    return {
        widget: container,
        title: t(PAGE_TITLE),
        onSynergyUpdate: integrationsCard.update,
    };
}
