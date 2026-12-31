/**
 * tools/manager/ui/synergyPage.js
 *
 * Top-level Integrations (Synergy) hub page for Nomon Manager.
 * Lists cross-extension local session D-Bus bridges with live companion
 * availability badges and opt-in toggle switches.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {
    SYNERGY_BRIDGES,
    resolveSynergyBridgeStates,
} from '../logic/synergyModel.js';
import {applyToneClass} from './uiHelpers.js';

const TONE_CLASS_MAP = Object.freeze({
    ready: 'nomon-manager-pill-active',
    inactive: 'nomon-manager-pill-warning',
    missing: 'nomon-manager-pill-inactive',
});

/**
 * Creates the Integrations (Synergy) top-level hub page.
 *
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks={}]
 * @returns {{widget: Adw.PreferencesPage, update: (extensions?: Array<object>, schemaValues?: object|null) => void}}
 */
export function createSynergyPage({tracker, callbacks = {}} = {}) {
    const page = new Adw.PreferencesPage({
        title: 'Integrations',
        icon_name: 'network-workgroup-symbolic',
        css_classes: ['nomon-manager-hub-page'],
    });

    const introGroup = new Adw.PreferencesGroup({
        title: 'Cross-Extension Synergy',
        description: 'Optional local session connections between Nomon extensions. Each bridge is isolated and can be toggled independently.',
    });

    const bridgesGroup = new Adw.PreferencesGroup({
        title: 'Available Integrations',
        description: 'Companion availability updates automatically based on which extensions are installed and active.',
    });

    page.add(introGroup);
    page.add(bridgesGroup);

    const rows = new Map();
    let syncing = false;

    for (const bridge of SYNERGY_BRIDGES) {
        const row = new Adw.ActionRow({
            title: bridge.title,
            subtitle: bridge.description,
            use_markup: false,
        });

        const badge = new Gtk.Label({
            label: 'Not Installed',
            valign: Gtk.Align.CENTER,
            css_classes: ['nomon-manager-status-pill', 'nomon-manager-pill-inactive'],
        });

        const toggle = new Gtk.Switch({
            valign: Gtk.Align.CENTER,
            active: bridge.defaultEnabled,
            sensitive: false,
            tooltip_text: 'Available once Synergy bridge schemas are installed.',
        });

        row.add_suffix(badge);
        row.add_suffix(toggle);
        row.activatable_widget = toggle;
        bridgesGroup.add(row);

        tracker.connect(toggle, 'notify::active', () => {
            if (syncing || !toggle.sensitive)
                return;
            callbacks?.onToggleSynergyBridge?.(bridge.id, Boolean(toggle.active));
        });

        rows.set(bridge.id, {row, badge, toggle});
    }

    const update = (extensions = [], schemaValues = null) => {
        const states = resolveSynergyBridgeStates(extensions, {schemaValues});
        syncing = true;
        try {
            for (const state of states) {
                const entry = rows.get(state.id);
                if (!entry)
                    continue;
                entry.badge.label = state.availabilityLabel;
                applyToneClass(entry.badge, TONE_CLASS_MAP[state.availabilityTone] || 'nomon-manager-pill-inactive');

                if (entry.toggle.active !== state.enabled)
                    entry.toggle.active = state.enabled;

                const canToggle = Boolean(state.schemaReady && state.bothInstalled);
                entry.toggle.sensitive = canToggle;

                if (!state.schemaReady) {
                    entry.toggle.tooltip_text = 'Available once Synergy bridge schemas are installed.';
                } else if (!state.bothInstalled) {
                    entry.toggle.tooltip_text = `Install companion extensions to enable ${state.title}.`;
                } else if (!state.bothActive) {
                    entry.toggle.tooltip_text = `Activate both companion extensions for live ${state.title}.`;
                } else {
                    entry.toggle.tooltip_text = `${state.enabled ? 'Disable' : 'Enable'} ${state.title}`;
                }
            }
        } finally {
            syncing = false;
        }
    };

    update([], null);

    return {
        widget: page,
        update,
    };
}
