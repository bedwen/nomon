/**
 * tools/manager/logic/synergyModel.js
 *
 * Pure, GI-free domain model for cross-extension opt-in synergy bridges
 * displayed in the Nomon Manager Integrations hub.
 */

import {EXT_STATE, formatManagerDisplayName} from './extensionModel.js';

export const SYNERGY_BRIDGES = Object.freeze([
    Object.freeze({
        id: 'shelf-file',
        title: 'Drop & Transform',
        description: 'Transform staged Shelf items directly in Nomon File and return results to Shelf.',
        companions: Object.freeze(['shelf@nomon.local', 'file@nomon.local']),
        defaultEnabled: true,
        schemaId: 'org.gnome.shell.extensions.nomon-shelf',
        schemaKey: 'synergy-file-bridge',
    }),
    Object.freeze({
        id: 'clip-shelf',
        title: 'Quick Stage',
        description: 'Send text, images, or files from Nomon Clip straight to Nomon Shelf.',
        companions: Object.freeze(['clip@nomon.local', 'shelf@nomon.local']),
        defaultEnabled: true,
        schemaId: 'org.gnome.shell.extensions.nomon-clip',
        schemaKey: 'synergy-shelf-bridge',
    }),
    Object.freeze({
        id: 'focus-inset',
        title: 'Focus Layout Mode',
        description: 'Automatically switch to a distraction-free Inset layout during Focus sessions.',
        companions: Object.freeze(['focus@nomon.local', 'inset@nomon.local']),
        defaultEnabled: false,
        schemaId: 'org.gnome.shell.extensions.nomon-focus',
        schemaKey: 'synergy-inset-focus-mode',
    }),
    Object.freeze({
        id: 'salah-focus',
        title: 'Prayer-Aware Pomodoro',
        description: 'Suggest adjusted Focus session lengths when a prayer time is approaching.',
        companions: Object.freeze(['salah@nomon.local', 'focus@nomon.local']),
        defaultEnabled: false,
        schemaId: 'org.gnome.shell.extensions.nomon-focus',
        schemaKey: 'synergy-salah-aware',
    }),
    Object.freeze({
        id: 'command-clip',
        title: 'Command Clipboard Search',
        description: 'Search Nomon Clip history and restore entries directly from Nomon Command.',
        companions: Object.freeze(['command@nomon.local', 'clip@nomon.local']),
        defaultEnabled: true,
        schemaId: 'org.gnome.shell.extensions.nomon-command',
        schemaKey: 'synergy-clip-bridge',
    }),
    Object.freeze({
        id: 'command-shelf',
        title: 'Command Shelf Actions',
        description: 'Activate staged Nomon Shelf items or stage clipboard content from Nomon Command.',
        companions: Object.freeze(['command@nomon.local', 'shelf@nomon.local']),
        defaultEnabled: true,
        schemaId: 'org.gnome.shell.extensions.nomon-command',
        schemaKey: 'synergy-shelf-bridge',
    }),
    Object.freeze({
        id: 'command-focus',
        title: 'Command Focus Controls',
        description: 'Start, pause, stop, or skip Nomon Focus timer sessions from Nomon Command.',
        companions: Object.freeze(['command@nomon.local', 'focus@nomon.local']),
        defaultEnabled: true,
        schemaId: 'org.gnome.shell.extensions.nomon-command',
        schemaKey: 'synergy-focus-bridge',
    }),
    Object.freeze({
        id: 'command-file',
        title: 'Command File Launcher',
        description: 'Open local file paths directly in Nomon File from Nomon Command.',
        companions: Object.freeze(['command@nomon.local', 'file@nomon.local']),
        defaultEnabled: true,
        schemaId: 'org.gnome.shell.extensions.nomon-command',
        schemaKey: 'synergy-file-bridge',
    }),
]);

function isExtensionActive(ext) {
    if (!ext || typeof ext !== 'object')
        return false;
    return Boolean(
        ext.status
            ? (ext.status.isActive || ext.status.state === EXT_STATE.ACTIVE)
            : (ext.enabled || ext.state === EXT_STATE.ACTIVE)
    );
}

function readSchemaValue(schemaValues, bridge) {
    if (!schemaValues || typeof schemaValues !== 'object')
        return {found: false, value: null};

    const bySchema = schemaValues instanceof Map
        ? schemaValues.get(bridge.schemaId)
        : (Object.prototype.hasOwnProperty.call(schemaValues, bridge.schemaId)
            ? schemaValues[bridge.schemaId]
            : null);

    if (bySchema && typeof bySchema === 'object' && Object.prototype.hasOwnProperty.call(bySchema, bridge.schemaKey))
        return {found: true, value: Boolean(bySchema[bridge.schemaKey])};

    if (!(schemaValues instanceof Map) && Object.prototype.hasOwnProperty.call(schemaValues, bridge.schemaKey))
        return {found: true, value: Boolean(schemaValues[bridge.schemaKey])};

    return {found: false, value: null};
}

/**
 * Resolves live availability and opt-in state for each synergy bridge.
 *
 * @param {Array<object>} [extensions=[]]
 * @param {{schemaValues?: Record<string, any>|Map<string, Record<string, any>>|null}} [options={}]
 * @returns {Array<object>}
 */
export function resolveSynergyBridgeStates(extensions = [], {schemaValues = null} = {}) {
    const byUuid = new Map();
    if (Array.isArray(extensions)) {
        for (const ext of extensions) {
            if (ext && typeof ext.uuid === 'string')
                byUuid.set(ext.uuid, ext);
        }
    }

    return SYNERGY_BRIDGES.map(bridge => {
        const missingUuids = [];
        const inactiveUuids = [];

        for (const uuid of bridge.companions) {
            const ext = byUuid.get(uuid);
            if (!ext?.installedOnDisk) {
                missingUuids.push(uuid);
            } else if (!isExtensionActive(ext)) {
                inactiveUuids.push(uuid);
            }
        }

        const bothInstalled = missingUuids.length === 0;
        const bothActive = bothInstalled && inactiveUuids.length === 0;

        let availabilityTone = 'ready';
        let availabilityLabel = 'Ready';
        if (!bothInstalled) {
            availabilityTone = 'missing';
            const missingNames = missingUuids.map(uuid => formatManagerDisplayName(byUuid.get(uuid)?.name || uuid));
            availabilityLabel = missingNames.length === 1 ? `Missing ${missingNames[0]}` : 'Not Installed';
        } else if (!bothActive) {
            availabilityTone = 'inactive';
            availabilityLabel = 'Inactive';
        }

        const schemaLookup = readSchemaValue(schemaValues, bridge);
        const schemaReady = schemaLookup.found;
        const enabled = schemaReady ? schemaLookup.value : bridge.defaultEnabled;

        return {
            ...bridge,
            bothInstalled,
            bothActive,
            missingUuids,
            inactiveUuids,
            schemaReady,
            enabled,
            availabilityLabel,
            availabilityTone,
        };
    });
}

/**
 * Resolves a compact Integrations summary for a single extension UUID.
 *
 * @param {string} extensionUuid
 * @param {Array<object>} [extensions=[]]
 * @param {{schemaValues?: Record<string, any>|Map<string, Record<string, any>>|null}} [options={}]
 * @returns {{
 *   bridges: Array<object>,
 *   totalCount: number,
 *   enabledCount: number,
 *   activeCount: number,
 *   tone: 'ready'|'inactive'|'missing',
 *   badgeLabel: string,
 *   subtitle: string,
 * }}
 */
export function resolveExtensionSynergySummary(extensionUuid, extensions = [], {schemaValues = null} = {}) {
    const allStates = resolveSynergyBridgeStates(extensions, {schemaValues});
    const bridges = typeof extensionUuid === 'string' && extensionUuid
        ? allStates.filter(bridge => bridge.companions.includes(extensionUuid))
        : [];

    const totalCount = bridges.length;
    const enabledCount = bridges.filter(b => b.enabled).length;
    const activeCount = bridges.filter(b => b.enabled && b.bothActive).length;
    const readyCount = bridges.filter(b => b.bothInstalled).length;

    let tone = 'inactive';
    let badgeLabel = 'Off';
    if (totalCount === 0) {
        tone = 'missing';
        badgeLabel = 'None';
    } else if (readyCount === 0 && Array.isArray(extensions) && extensions.length > 0) {
        tone = 'missing';
        badgeLabel = 'Not Installed';
    } else if (enabledCount > 0) {
        tone = activeCount > 0 || !Array.isArray(extensions) || extensions.length === 0 ? 'ready' : 'inactive';
        badgeLabel = `${enabledCount} / ${totalCount} On`;
    } else {
        tone = 'inactive';
        badgeLabel = `0 / ${totalCount} On`;
    }

    const bridgeNoun = totalCount === 1 ? 'integration' : 'integrations';
    const subtitle = totalCount === 0
        ? 'Manage cross-extension bridges in the Integrations hub.'
        : `${enabledCount} of ${totalCount} ${bridgeNoun} enabled. Toggle bridges and check companion status in Integrations.`;

    return {
        bridges,
        totalCount,
        enabledCount,
        activeCount,
        tone,
        badgeLabel,
        subtitle,
    };
}

