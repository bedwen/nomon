/**
 * logic/pillCustomizationLogic.js
 *
 * Single responsibility: pure, Clutter/St-free compact pill item registry,
 * slot-limit enforcement, GSettings list sanitization, reorder/insert/remove
 * state transitions, and pointer drag-and-drop insertion-index math.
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
        interactive: true,
        approxWidth: 32,
    }),
    Object.freeze({
        id: 'media',
        label: 'Media',
        shortLabel: 'Media',
        iconName: 'audio-x-generic-symbolic',
        description: 'Live playback dot and active track title',
        interactive: false,
        approxWidth: 0,
    }),
    Object.freeze({
        id: 'clock',
        label: 'Clock',
        shortLabel: 'Clock',
        iconName: 'preferences-system-time-symbolic',
        description: 'Current time',
        interactive: false,
        approxWidth: 0,
    }),
    Object.freeze({
        id: 'notifications',
        label: 'Notifications',
        shortLabel: 'Alerts',
        iconName: 'preferences-system-notifications-symbolic',
        description: 'Unread notifications indicator',
        interactive: false,
        approxWidth: 28,
    }),
    Object.freeze({
        id: 'battery',
        label: 'Battery',
        shortLabel: 'Battery',
        iconName: 'battery-good-symbolic',
        description: 'Battery status and percentage',
        interactive: false,
        approxWidth: 58,
    }),
    Object.freeze({
        id: 'stats',
        label: 'System Stats',
        shortLabel: 'Stats',
        iconName: 'utilities-system-monitor-symbolic',
        description: 'Live CPU, memory, and optional temperature',
        interactive: false,
        approxWidth: 172,
    }),
    Object.freeze({
        id: 'volume',
        label: 'Mute Toggle',
        shortLabel: 'Mute',
        iconName: 'audio-volume-high-symbolic',
        description: 'Live audio output icon (click to toggle mute)',
        interactive: true,
        approxWidth: 26,
    }),
    Object.freeze({
        id: 'dnd',
        label: 'Do Not Disturb',
        shortLabel: 'DND',
        iconName: 'notifications-disabled-symbolic',
        description: 'Toggle notification banners on or off',
        interactive: true,
        approxWidth: 26,
    }),
    Object.freeze({
        id: 'wifi',
        label: 'Wi-Fi',
        shortLabel: 'Wi-Fi',
        iconName: 'network-wireless-signal-excellent-symbolic',
        description: 'Live Wi-Fi status icon (click to open Wi-Fi drawer)',
        interactive: true,
        approxWidth: 26,
    }),
    Object.freeze({
        id: 'settings',
        label: 'Quick Settings',
        shortLabel: 'Settings',
        iconName: 'emblem-system-symbolic',
        description: 'Open GNOME Quick Settings menu',
        interactive: true,
        approxWidth: 26,
    }),
    Object.freeze({
        id: 'screenshot',
        label: 'Screenshot',
        shortLabel: 'Capture',
        iconName: 'camera-photo-symbolic',
        description: 'Open GNOME Screenshot UI',
        interactive: true,
        approxWidth: 26,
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

/**
 * Looks up a pill item definition by ID. Returns null for unknown IDs.
 */
export function getPillItemDefinition(id) {
    if (typeof id !== 'string')
        return null;
    return PILL_ITEM_MAP.get(id) ?? null;
}

/**
 * Returns all registered pill item definitions in canonical catalog order.
 */
export function getAllPillItemDefinitions() {
    return PILL_ITEM_DEFINITIONS;
}

/**
 * Validates and sanitizes a raw GSettings pill-items array:
 * - Drops unknown or non-string entries
 * - Deduplicates while preserving order
 * - Enforces MAX_PILL_ITEMS cap
 * - Falls back to DEFAULT_PILL_ITEMS when empty
 */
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

/**
 * Shallow equality check for two pill item ID arrays.
 */
export function arePillItemListsEqual(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
        return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i])
            return false;
    }
    return true;
}

/**
 * Checks whether an item can be added to the current pill list.
 */
export function canAddPillItem(rawItems, id) {
    if (!PILL_ITEM_MAP.has(id))
        return {allowed: false, reason: 'invalid'};

    const items = sanitizePillItems(rawItems);
    if (items.includes(id))
        return {allowed: false, reason: 'duplicate'};
    if (items.length >= MAX_PILL_ITEMS)
        return {allowed: false, reason: 'limit'};

    return {allowed: true, reason: 'ok'};
}

/**
 * Checks whether an item can be removed from the current pill list.
 */
export function canRemovePillItem(rawItems, id) {
    const items = sanitizePillItems(rawItems);
    if (!items.includes(id))
        return {allowed: false, reason: 'missing'};
    if (items.length <= MIN_PILL_ITEMS)
        return {allowed: false, reason: 'minimum'};

    return {allowed: true, reason: 'ok'};
}

/**
 * Adds a valid pill item at insertIndex (or appends when insertIndex < 0).
 */
export function addPillItem(rawItems, id, insertIndex = -1) {
    const items = sanitizePillItems(rawItems);
    const check = canAddPillItem(items, id);
    if (!check.allowed)
        return {items, changed: false, reason: check.reason};

    const next = [...items];
    const targetIndex = Number.isFinite(insertIndex) && insertIndex >= 0
        ? Math.min(next.length, Math.trunc(insertIndex))
        : next.length;
    next.splice(targetIndex, 0, id);
    return {items: next, changed: true, reason: 'ok'};
}

/**
 * Removes an active pill item while preserving MIN_PILL_ITEMS.
 */
export function removePillItem(rawItems, id) {
    const items = sanitizePillItems(rawItems);
    const check = canRemovePillItem(items, id);
    if (!check.allowed)
        return {items, changed: false, reason: check.reason};

    const next = items.filter(entry => entry !== id);
    return {items: next, changed: true, reason: 'ok'};
}

/**
 * Reorders an item from fromIndex to toIndex (clamped to valid bounds).
 */
export function movePillItem(rawItems, fromIndex, toIndex) {
    const items = sanitizePillItems(rawItems);
    if (!Number.isFinite(fromIndex) || !Number.isFinite(toIndex))
        return {items, changed: false};

    const from = Math.trunc(fromIndex);
    const to = Math.max(0, Math.min(items.length - 1, Math.trunc(toIndex)));
    if (from < 0 || from >= items.length || from === to)
        return {items, changed: false};

    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return {items: next, changed: true};
}

/**
 * Unified drop operation for a visual insertion slot in [0..items.length]:
 * - If `id` is already in `items`, moves it to the target insertion slot
 *   (accounting for index shift when moving rightward).
 * - If `id` is not yet in `items`, inserts it at the target insertion slot
 *   if under MAX_PILL_ITEMS.
 */
export function insertOrMovePillItem(rawItems, id, insertionSlot) {
    const items = sanitizePillItems(rawItems);
    if (!PILL_ITEM_MAP.has(id))
        return {items, changed: false, reason: 'invalid'};

    const clampedSlot = Number.isFinite(insertionSlot)
        ? Math.max(0, Math.min(items.length, Math.trunc(insertionSlot)))
        : items.length;

    const existingIndex = items.indexOf(id);
    if (existingIndex === -1)
        return addPillItem(items, id, clampedSlot);

    const adjustedTarget = clampedSlot > existingIndex ? clampedSlot - 1 : clampedSlot;
    if (adjustedTarget === existingIndex)
        return {items, changed: false, reason: 'noop'};

    const next = [...items];
    const [moved] = next.splice(existingIndex, 1);
    next.splice(adjustedTarget, 0, moved);
    return {items: next, changed: true, reason: 'ok'};
}

/**
 * Computes the visual insertion slot index [0..slotRects.length] from a stage
 * pointer X coordinate and an ordered array of chip rectangles {left, width}.
 */
export function computeDropInsertionIndex(pointerX, slotRects) {
    if (!Array.isArray(slotRects) || slotRects.length === 0 || !Number.isFinite(pointerX))
        return 0;

    for (let i = 0; i < slotRects.length; i++) {
        const rect = slotRects[i];
        if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.width))
            continue;
        const midpoint = rect.left + rect.width / 2;
        if (pointerX < midpoint)
            return i;
    }

    return slotRects.length;
}

/**
 * Evaluates whether a drag pointer position falls inside the active chip strip
 * drop band (yielding an insertion slot index) or below it (indicating removal).
 */
export function evaluateStripDropTarget({
    pointerX,
    pointerY,
    stripY,
    stripH,
    slotRects,
    verticalMargin = 0,
} = {}) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY) ||
        !Number.isFinite(stripY) || !Number.isFinite(stripH)) {
        return {inStripBand: false, dropSlot: -1, dropOutsideStrip: false};
    }

    const safeMargin = Number.isFinite(verticalMargin) && verticalMargin >= 0 ? verticalMargin : 0;
    const minY = stripY - safeMargin;
    const maxY = stripY + stripH + safeMargin;
    if (pointerY >= minY && pointerY <= maxY) {
        return {
            inStripBand: true,
            dropSlot: computeDropInsertionIndex(pointerX, slotRects),
            dropOutsideStrip: false,
        };
    }

    return {
        inStripBand: false,
        dropSlot: -1,
        dropOutsideStrip: pointerY > maxY,
    };
}

/**
 * Returns definitions of registered pill items not currently in activeItems.
 */
export function getAvailablePillItems(rawItems) {
    const activeSet = new Set(sanitizePillItems(rawItems));
    return PILL_ITEM_DEFINITIONS.filter(def => !activeSet.has(def.id));
}

/**
 * Applies a legacy boolean toggle (e.g. show-workspace-indicator or
 * show-system-stats) onto a pill-items array without exceeding MAX_PILL_ITEMS.
 */
export function applyLegacyToggleToPillItems(rawItems, itemId, enabled, insertIndex = -1) {
    const items = sanitizePillItems(rawItems);
    const hasItem = items.includes(itemId);
    if (Boolean(enabled) === hasItem)
        return {items, changed: false};

    if (enabled)
        return addPillItem(items, itemId, insertIndex);

    return removePillItem(items, itemId);
}
