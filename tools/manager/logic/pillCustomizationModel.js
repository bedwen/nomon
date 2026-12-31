/**
 * tools/manager/logic/pillCustomizationModel.js
 *
 * Pure, GI-free model for Nomon Island's compact pill module catalog,
 * sanitization, slot-limit enforcement, and reorder/add/remove transitions.
 */

export const MIN_PILL_ITEMS = 1;
export const MAX_PILL_ITEMS = 6;

export const PILL_ITEM_DEFINITIONS = Object.freeze([
    Object.freeze({
        id: 'workspace',
        label: 'Workspaces',
        shortLabel: 'WS',
        iconName: 'view-grid-symbolic',
        description: 'Active workspace indicator (click to toggle Overview)',
    }),
    Object.freeze({
        id: 'media',
        label: 'Media',
        shortLabel: 'Media',
        iconName: 'audio-x-generic-symbolic',
        description: 'Live playback dot and active track title',
    }),
    Object.freeze({
        id: 'clock',
        label: 'Clock',
        shortLabel: 'Clock',
        iconName: 'preferences-system-time-symbolic',
        description: 'Current time',
    }),
    Object.freeze({
        id: 'notifications',
        label: 'Notifications',
        shortLabel: 'Alerts',
        iconName: 'preferences-system-notifications-symbolic',
        description: 'Unread notifications indicator',
    }),
    Object.freeze({
        id: 'battery',
        label: 'Battery',
        shortLabel: 'Battery',
        iconName: 'battery-good-symbolic',
        description: 'Battery status and percentage',
    }),
    Object.freeze({
        id: 'stats',
        label: 'System Stats',
        shortLabel: 'Stats',
        iconName: 'utilities-system-monitor-symbolic',
        description: 'Live CPU, memory, and optional temperature',
    }),
    Object.freeze({
        id: 'volume',
        label: 'Mute Toggle',
        shortLabel: 'Mute',
        iconName: 'audio-volume-high-symbolic',
        description: 'Live audio output icon (click to toggle mute)',
    }),
    Object.freeze({
        id: 'dnd',
        label: 'Do Not Disturb',
        shortLabel: 'DND',
        iconName: 'notifications-disabled-symbolic',
        description: 'Toggle notification banners on or off',
    }),
    Object.freeze({
        id: 'wifi',
        label: 'Wi-Fi',
        shortLabel: 'Wi-Fi',
        iconName: 'network-wireless-signal-excellent-symbolic',
        description: 'Live Wi-Fi status icon (click to open Wi-Fi drawer)',
    }),
    Object.freeze({
        id: 'settings',
        label: 'Quick Settings',
        shortLabel: 'Settings',
        iconName: 'emblem-system-symbolic',
        description: 'Open GNOME Quick Settings menu',
    }),
    Object.freeze({
        id: 'screenshot',
        label: 'Screenshot',
        shortLabel: 'Capture',
        iconName: 'camera-photo-symbolic',
        description: 'Open GNOME Screenshot UI',
    }),
]);

const PILL_ITEM_MAP = new Map(
    PILL_ITEM_DEFINITIONS.map(def => [def.id, def])
);

export const DEFAULT_PILL_ITEMS = Object.freeze([
    'workspace',
    'media',
    'clock',
    'notifications',
    'battery',
]);

export function getPillItemDefinition(id) {
    if (typeof id !== 'string')
        return null;
    return PILL_ITEM_MAP.get(id) ?? null;
}

export function sanitizePillItems(rawItems) {
    if (!Array.isArray(rawItems))
        return [...DEFAULT_PILL_ITEMS];

    const seen = new Set();
    const cleaned = [];
    for (const raw of rawItems) {
        if (typeof raw !== 'string')
            continue;
        const id = raw.trim();
        if (!PILL_ITEM_MAP.has(id) || seen.has(id))
            continue;
        seen.add(id);
        cleaned.push(id);
        if (cleaned.length >= MAX_PILL_ITEMS)
            break;
    }

    return cleaned.length >= MIN_PILL_ITEMS ? cleaned : [...DEFAULT_PILL_ITEMS];
}

export function movePillItem(rawItems, fromIndex, toIndex) {
    const items = sanitizePillItems(rawItems);
    if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex))
        return {items, changed: false};
    if (fromIndex < 0 || fromIndex >= items.length || toIndex < 0 || toIndex >= items.length)
        return {items, changed: false};
    if (fromIndex === toIndex)
        return {items, changed: false};

    const next = [...items];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    return {items: next, changed: true};
}

export function addPillItem(rawItems, id) {
    const items = sanitizePillItems(rawItems);
    if (typeof id !== 'string' || !PILL_ITEM_MAP.has(id))
        return {items, changed: false, reason: 'invalid'};
    if (items.includes(id))
        return {items, changed: false, reason: 'duplicate'};
    if (items.length >= MAX_PILL_ITEMS)
        return {items, changed: false, reason: 'limit'};

    return {items: [...items, id], changed: true, reason: 'added'};
}

export function removePillItem(rawItems, id) {
    const items = sanitizePillItems(rawItems);
    if (items.length <= MIN_PILL_ITEMS)
        return {items, changed: false, reason: 'min'};
    const idx = items.indexOf(id);
    if (idx < 0)
        return {items, changed: false, reason: 'missing'};

    const next = items.filter(item => item !== id);
    return {items: next, changed: true, reason: 'removed'};
}

export function getAvailablePillItems(rawItems) {
    const activeSet = new Set(sanitizePillItems(rawItems));
    return PILL_ITEM_DEFINITIONS.filter(def => !activeSet.has(def.id));
}

export function formatPillItemsSummary(rawItems) {
    const items = sanitizePillItems(rawItems);
    const names = items
        .map(id => PILL_ITEM_MAP.get(id)?.label)
        .filter(Boolean);
    return names.length > 0 ? names.join(' · ') : 'Default layout';
}
