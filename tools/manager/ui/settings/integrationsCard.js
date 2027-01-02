/**
 * tools/manager/ui/settings/integrationsCard.js
 *
 * Shared compact Integrations status & jump card component for embedded
 * extension settings pages in Nomon Manager, plus a parent-bridge sensitivity
 * binding helper for integration sub-options.
 *
 * Pure UI layer: zero ../services/ or extensions/* imports, all signals
 * tracked via ResourceTracker, Pango-safe (use_markup: false).
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {
    SYNERGY_BRIDGES,
    resolveExtensionSynergySummary,
} from '../../logic/synergyModel.js';
import {applyToneClass, setButtonAccessibleLabel} from '../uiHelpers.js';
import {hasSchemaKey, safeGetBoolean} from './settingsHelpers.js';

const TONE_CLASS_MAP = Object.freeze({
    ready: 'nomon-manager-pill-active',
    inactive: 'nomon-manager-pill-warning',
    missing: 'nomon-manager-pill-inactive',
});

function buildMergedSchemaValues(extensionUuid, settings, baseSchemaValues) {
    const merged = {};
    if (baseSchemaValues instanceof Map) {
        for (const [k, v] of baseSchemaValues.entries())
            merged[k] = v && typeof v === 'object' ? {...v} : v;
    } else if (baseSchemaValues && typeof baseSchemaValues === 'object') {
        for (const [k, v] of Object.entries(baseSchemaValues))
            merged[k] = v && typeof v === 'object' ? {...v} : v;
    }

    if (settings && typeof extensionUuid === 'string' && extensionUuid) {
        const slug = extensionUuid.split('@')[0];
        const expectedSchemaId = `org.gnome.shell.extensions.nomon-${slug}`;
        const ownedBridges = SYNERGY_BRIDGES.filter(b => b.schemaId === expectedSchemaId);
        if (ownedBridges.length > 0) {
            const bucket = merged[expectedSchemaId] && typeof merged[expectedSchemaId] === 'object'
                ? {...merged[expectedSchemaId]}
                : {};
            for (const bridge of ownedBridges) {
                if (hasSchemaKey(settings, bridge.schemaKey))
                    bucket[bridge.schemaKey] = safeGetBoolean(settings, bridge.schemaKey, bridge.defaultEnabled);
            }
            merged[expectedSchemaId] = bucket;
        }
    }

    return merged;
}

/**
 * Creates a compact `Adw.ActionRow` showing live cross-extension bridge status
 * for `extensionUuid` and an action button that jumps directly to the Manager
 * Integrations (`synergy`) hub.
 *
 * @param {object} options
 * @param {string} options.extensionUuid
 * @param {object|null} [options.settings=null]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks={}]
 * @returns {{row: Adw.ActionRow, update: (extensions?: Array<object>, schemaValues?: object|null) => void}}
 */
export function createIntegrationsStatusRow({
    extensionUuid,
    settings = null,
    tracker,
    callbacks = {},
} = {}) {
    const row = new Adw.ActionRow({
        title: 'Cross-Extension Integrations',
        subtitle: 'Manage cross-extension bridges in the Integrations hub.',
        use_markup: false,
    });

    const badge = new Gtk.Label({
        label: 'Off',
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-status-pill', 'nomon-manager-pill-inactive'],
    });

    const jumpBtn = new Gtk.Button({
        label: 'Open Integrations',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Jump to the Integrations hub to enable or disable cross-extension bridges',
    });
    setButtonAccessibleLabel(
        jumpBtn,
        'Open Integrations',
        'Switch to the Integrations hub in Nomon Manager'
    );

    tracker.connect(jumpBtn, 'clicked', () => {
        callbacks?.onOpenIntegrations?.();
    });

    row.add_suffix(badge);
    row.add_suffix(jumpBtn);
    row.activatable_widget = jumpBtn;

    let lastExtensions = [];
    let lastSchemaValues = null;

    const update = (extensions = lastExtensions, schemaValues = lastSchemaValues) => {
        if (tracker?.disposed)
            return;
        lastExtensions = Array.isArray(extensions) ? extensions : [];
        lastSchemaValues = schemaValues ?? null;

        const mergedSchemaValues = buildMergedSchemaValues(extensionUuid, settings, lastSchemaValues);
        const summary = resolveExtensionSynergySummary(extensionUuid, lastExtensions, {
            schemaValues: mergedSchemaValues,
        });

        row.subtitle = summary.subtitle;
        badge.label = summary.badgeLabel;
        applyToneClass(badge, TONE_CLASS_MAP[summary.tone] || 'nomon-manager-pill-inactive');
    };

    const initialSnapshot = callbacks?.onGetSynergySnapshot?.() ?? null;
    update(initialSnapshot?.extensions ?? [], initialSnapshot?.schemaValues ?? null);

    if (settings && typeof settings.connect === 'function' && typeof extensionUuid === 'string') {
        const slug = extensionUuid.split('@')[0];
        const expectedSchemaId = `org.gnome.shell.extensions.nomon-${slug}`;
        const ownedBridges = SYNERGY_BRIDGES.filter(b => b.schemaId === expectedSchemaId);
        for (const bridge of ownedBridges) {
            if (!hasSchemaKey(settings, bridge.schemaKey))
                continue;
            tracker.connect(settings, `changed::${bridge.schemaKey}`, () => {
                if (!tracker.disposed)
                    update();
            });
        }
    }

    return {row, update};
}

/**
 * Binds a sub-option row's `sensitive` property to a parent boolean bridge key
 * in GSettings, updating immediately whenever the parent key changes.
 *
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} tracker
 * @param {Gtk.Widget} row
 * @param {object|null} settings
 * @param {string} parentKey
 * @param {boolean} [defaultEnabled=false]
 */
export function bindBridgeSubOptionSensitivity(tracker, row, settings, parentKey, defaultEnabled = false) {
    const syncSensitivity = () => {
        row.sensitive = safeGetBoolean(settings, parentKey, defaultEnabled);
    };

    syncSensitivity();

    if (settings && typeof settings.connect === 'function' && hasSchemaKey(settings, parentKey)) {
        tracker.connect(settings, `changed::${parentKey}`, () => {
            if (!tracker.disposed)
                syncSensitivity();
        });
    }
}
