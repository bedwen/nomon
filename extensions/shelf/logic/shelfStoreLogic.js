/**
 * extensions/shelf/logic/shelfStoreLogic.js
 *
 * Pure, GI/UI/service-free store operations for Nomon Shelf:
 * - Capacity clamping (3–8 slots, default 5)
 * - Configurable overflow policy ('fifo' vs 'reject')
 * - Pinned item preservation, deduplication, removal, and clearing
 * - Missing-file flagging, JSON persistence, orphan image pruning, and D-Bus diffing
 */

import {
    DEFAULT_MAX_IMAGE_BYTES,
    DEFAULT_SLOTS,
    ITEM_KINDS,
    MAX_SLOTS,
    MIN_SLOTS,
    OVERFLOW_POLICIES,
    createShelfItem,
    formatByteSize,
    validateFileUri,
} from './shelfItemLogic.js';

const PERSISTENCE_VERSION = 1;
const MAX_EXPIRY_DELAY_SECONDS = 0x7fffffff;

/**
 * Clamps slot count to the supported [3, 8] range (default 5).
 *
 * @param {number} value
 * @returns {number}
 */
export function clampSlotCount(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return DEFAULT_SLOTS;
    return Math.min(MAX_SLOTS, Math.max(MIN_SLOTS, Math.round(value)));
}

/**
 * Normalizes the overflow policy to 'fifo' or 'reject'.
 *
 * @param {string} value
 * @returns {'fifo'|'reject'}
 */
export function normalizeOverflowPolicy(value) {
    return value === OVERFLOW_POLICIES.REJECT
        ? OVERFLOW_POLICIES.REJECT
        : OVERFLOW_POLICIES.FIFO;
}

/**
 * Finds an existing duplicate item index (same file URI or identical text).
 *
 * @param {Array<object>} items
 * @param {object} candidate
 * @returns {number}
 */
function findDuplicateIndex(items, candidate) {
    if (!candidate)
        return -1;
    if (candidate.kind === ITEM_KINDS.FILE && candidate.uri)
        return items.findIndex(item => item.kind === ITEM_KINDS.FILE && item.uri === candidate.uri);
    if (candidate.kind === ITEM_KINDS.TEXT && typeof candidate.text === 'string')
        return items.findIndex(item => item.kind === ITEM_KINDS.TEXT && item.text === candidate.text);
    return -1;
}

/**
 * Finds the index of the oldest item eligible for FIFO eviction.
 * Prefers the oldest unpinned item; falls back to the oldest item overall if
 * every slot is pinned.
 *
 * @param {Array<object>} items
 * @returns {number}
 */
function findFifoEvictionIndex(items) {
    if (!items.length)
        return -1;

    let oldestUnpinnedIdx = -1;
    let oldestUnpinnedTs = Infinity;
    let oldestAnyIdx = 0;
    let oldestAnyTs = Infinity;

    for (let i = 0; i < items.length; i++) {
        const ts = Number.isFinite(items[i].createdAt) ? items[i].createdAt : i;
        if (ts < oldestAnyTs) {
            oldestAnyTs = ts;
            oldestAnyIdx = i;
        }
        if (!items[i].pinned && ts < oldestUnpinnedTs) {
            oldestUnpinnedTs = ts;
            oldestUnpinnedIdx = i;
        }
    }

    return oldestUnpinnedIdx >= 0 ? oldestUnpinnedIdx : oldestAnyIdx;
}

/**
 * Adds a validated item to the shelf, respecting capacity, target slot index,
 * deduplication, and overflow policy ('fifo' vs 'reject').
 *
 * @param {Array<object>} currentItems
 * @param {object} newItem
 * @param {object} [options]
 * @param {number} [options.slotCount=DEFAULT_SLOTS]
 * @param {'fifo'|'reject'} [options.overflowPolicy='fifo']
 * @param {number} [options.targetSlotIndex=-1]
 * @returns {{ok: boolean, reason?: string, items: Array<object>, evicted: Array<object>, item?: object}}
 */
export function addItemToShelf(currentItems, newItem, {
    slotCount = DEFAULT_SLOTS,
    overflowPolicy = OVERFLOW_POLICIES.FIFO,
    targetSlotIndex = -1,
} = {}) {
    const items = Array.isArray(currentItems) ? currentItems.map(item => ({...item})) : [];
    const cap = clampSlotCount(slotCount);
    const policy = normalizeOverflowPolicy(overflowPolicy);

    if (!newItem || typeof newItem !== 'object' || !newItem.id)
        return {ok: false, reason: 'invalid-item', items, evicted: []};

    // Deduplicate identical file URI or text content by refreshing in place
    const dupIdx = findDuplicateIndex(items, newItem);
    if (dupIdx >= 0) {
        const existing = items[dupIdx];
        const refreshed = {
            ...newItem,
            id: existing.id,
            pinned: existing.pinned || Boolean(newItem.pinned),
        };
        items[dupIdx] = refreshed;
        return {ok: true, items, evicted: [], item: refreshed};
    }

    const evicted = [];

    // Explicit drop onto an occupied slot when under or at capacity
    const validTarget =
        Number.isInteger(targetSlotIndex) &&
        targetSlotIndex >= 0 &&
        targetSlotIndex < cap;

    if (items.length >= cap) {
        if (policy === OVERFLOW_POLICIES.REJECT)
            return {ok: false, reason: 'full', items, evicted: []};

        const evictIdx = validTarget && targetSlotIndex < items.length && !items[targetSlotIndex].pinned
            ? targetSlotIndex
            : findFifoEvictionIndex(items);

        if (evictIdx >= 0) {
            const [removed] = items.splice(evictIdx, 1);
            if (removed)
                evicted.push(removed);
            items.splice(evictIdx, 0, {...newItem});
            return {ok: true, items, evicted, item: items[evictIdx]};
        }
    }

    if (validTarget && targetSlotIndex <= items.length) {
        items.splice(targetSlotIndex, 0, {...newItem});
        return {ok: true, items, evicted, item: items[targetSlotIndex]};
    }

    items.push({...newItem});
    return {ok: true, items, evicted, item: items[items.length - 1]};
}

/**
 * Removes an item by ID.
 *
 * @param {Array<object>} currentItems
 * @param {string} id
 * @returns {{items: Array<object>, removed: object|null}}
 */
export function removeItemById(currentItems, id) {
    const items = Array.isArray(currentItems) ? currentItems.map(item => ({...item})) : [];
    const idx = items.findIndex(item => item.id === id);
    if (idx < 0)
        return {items, removed: null};

    const [removed] = items.splice(idx, 1);
    return {items, removed: removed ?? null};
}

/**
 * Toggles the pinned flag on a shelf item.
 *
 * @param {Array<object>} currentItems
 * @param {string} id
 * @returns {{items: Array<object>, item: object|null}}
 */
export function togglePinItem(currentItems, id) {
    const items = Array.isArray(currentItems) ? currentItems.map(item => ({...item})) : [];
    const target = items.find(item => item.id === id);
    if (!target)
        return {items, item: null};

    target.pinned = !target.pinned;
    return {items, item: target};
}

/**
 * Clears all items (or only unpinned items when `keepPinned` is true).
 *
 * @param {Array<object>} currentItems
 * @param {object} [options]
 * @param {boolean} [options.keepPinned=false]
 * @returns {{items: Array<object>, removed: Array<object>}}
 */
export function clearShelfItems(currentItems, {keepPinned = false} = {}) {
    const items = Array.isArray(currentItems) ? currentItems : [];
    if (!keepPinned)
        return {items: [], removed: items.map(item => ({...item}))};

    const kept = [];
    const removed = [];
    for (const item of items) {
        if (item.pinned)
            kept.push({...item});
        else
            removed.push({...item});
    }
    return {items: kept, removed};
}

/**
 * Updates the `missing` status on file items based on an async existence check.
 *
 * @param {Array<object>} currentItems
 * @param {Set<string>} missingIdSet
 * @returns {{items: Array<object>, changed: boolean}}
 */
export function markMissingFiles(currentItems, missingIdSet) {
    const items = Array.isArray(currentItems) ? currentItems : [];
    const missingSet = missingIdSet instanceof Set ? missingIdSet : new Set();
    let changed = false;

    const next = items.map(item => {
        if (item.kind !== ITEM_KINDS.FILE)
            return {...item};
        const isMissing = missingSet.has(item.id);
        if (Boolean(item.missing) !== isMissing)
            changed = true;
        return {
            ...item,
            missing: isMissing,
            subtitle: isMissing ? 'Missing file' : (item.isDirectory ? 'Folder' : 'File'),
        };
    });

    return {items: next, changed};
}

/**
 * Shrinks the item list if the configured slot capacity decreased.
 * Evicts oldest unpinned items first, returning any evicted items for cleanup.
 *
 * @param {Array<object>} currentItems
 * @param {number} slotCount
 * @returns {{items: Array<object>, evicted: Array<object>}}
 */
export function resizeShelfCapacity(currentItems, slotCount) {
    const cap = clampSlotCount(slotCount);
    const items = Array.isArray(currentItems) ? currentItems.map(item => ({...item})) : [];
    const evicted = [];

    while (items.length > cap) {
        const idx = findFifoEvictionIndex(items);
        if (idx < 0)
            break;
        const [removed] = items.splice(idx, 1);
        if (removed)
            evicted.push(removed);
    }

    return {items, evicted};
}

/**
 * Separates expired unpinned shelf items from active items using a wall-clock
 * TTL threshold. Pinned items are never expired, `ttlMs <= 0` disables
 * expiration completely, and backwards clock skew (`nowMs < item.createdAt`)
 * never triggers early expiration.
 *
 * @param {Array<object>} items
 * @param {object} [options]
 * @param {number} [options.nowMs]
 * @param {number} [options.ttlMs]
 * @returns {{items: Array<object>, expired: Array<object>}}
 */
export function pruneExpiredShelfItems(items, {nowMs, ttlMs} = {}) {
    const list = Array.isArray(items) ? items : [];
    if (
        typeof ttlMs !== 'number' ||
        !Number.isFinite(ttlMs) ||
        ttlMs <= 0 ||
        typeof nowMs !== 'number' ||
        !Number.isFinite(nowMs)
    ) {
        return {
            items: list.map(item => (item && typeof item === 'object' ? {...item} : item)),
            expired: [],
        };
    }

    const kept = [];
    const expired = [];
    for (const item of list) {
        if (!item || typeof item !== 'object')
            continue;
        if (item.pinned === true) {
            kept.push({...item});
            continue;
        }
        if (typeof item.createdAt !== 'number' || !Number.isFinite(item.createdAt)) {
            kept.push({...item});
            continue;
        }
        const ageMs = nowMs - item.createdAt;
        if (ageMs >= ttlMs)
            expired.push({...item});
        else
            kept.push({...item});
    }

    return {items: kept, expired};
}

/**
 * Computes the positive integer delay in seconds (at least 1s) until the next
 * unpinned shelf item expires, or `null` when expiration is disabled (`ttlMs <= 0`)
 * or when no unpinned items with a valid `createdAt` timestamp exist.
 *
 * @param {Array<object>} items
 * @param {object} [options]
 * @param {number} [options.nowMs]
 * @param {number} [options.ttlMs]
 * @returns {number|null}
 */
export function computeNextExpiryDelaySeconds(items, {nowMs, ttlMs} = {}) {
    if (
        !Array.isArray(items) ||
        items.length === 0 ||
        typeof ttlMs !== 'number' ||
        !Number.isFinite(ttlMs) ||
        ttlMs <= 0 ||
        typeof nowMs !== 'number' ||
        !Number.isFinite(nowMs)
    ) {
        return null;
    }

    let minRemainingMs = Infinity;
    for (const item of items) {
        if (!item || typeof item !== 'object' || item.pinned === true)
            continue;
        if (typeof item.createdAt !== 'number' || !Number.isFinite(item.createdAt))
            continue;
        const remainingMs = ttlMs - (nowMs - item.createdAt);
        if (remainingMs < minRemainingMs)
            minRemainingMs = remainingMs;
    }

    if (!Number.isFinite(minRemainingMs))
        return null;

    if (minRemainingMs <= 0)
        return 1;

    return Math.min(MAX_EXPIRY_DELAY_SECONDS, Math.max(1, Math.ceil(minRemainingMs / 1000)));
}

/**
 * Computes the remaining TTL in milliseconds for an unpinned shelf item.
 * Always returns `null` for pinned items, when TTL is disabled (`ttlMs <= 0`),
 * or when timestamps are invalid.
 *
 * @param {object} item
 * @param {object} [options]
 * @param {number} [options.nowMs]
 * @param {number} [options.ttlMs]
 * @returns {number|null}
 */
export function computeItemRemainingTtlMs(item, {nowMs, ttlMs} = {}) {
    if (
        !item ||
        typeof item !== 'object' ||
        item.pinned === true ||
        typeof ttlMs !== 'number' ||
        !Number.isFinite(ttlMs) ||
        ttlMs <= 0 ||
        typeof nowMs !== 'number' ||
        !Number.isFinite(nowMs) ||
        typeof item.createdAt !== 'number' ||
        !Number.isFinite(item.createdAt)
    ) {
        return null;
    }

    const ageMs = Math.max(0, nowMs - item.createdAt);
    return Math.max(0, ttlMs - ageMs);
}

/**
 * Formats a remaining TTL duration (in milliseconds) for concise UI tooltips.
 *
 * @param {number|null} remainingMs
 * @returns {string|null}
 */
export function formatRemainingTtl(remainingMs) {
    if (typeof remainingMs !== 'number' || !Number.isFinite(remainingMs))
        return null;
    if (remainingMs <= 0)
        return 'Expires soon';

    const totalMinutes = Math.ceil(remainingMs / 60000);
    if (totalMinutes <= 1)
        return 'Expires in <1m';
    if (totalMinutes < 60)
        return `Expires in ${totalMinutes}m`;

    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0
        ? `Expires in ${hours}h ${minutes}m`
        : `Expires in ${hours}h`;
}

/**
 * Attaches non-destructive TTL tooltip metadata (`remainingTtlMs` and
 * `expiresLabel`) to shelf items. Pinned items are always explicitly exempt.
 *
 * @param {Array<object>} items
 * @param {object} [options]
 * @param {number} [options.nowMs]
 * @param {number} [options.ttlMs=0]
 * @param {boolean} [options.clearOnLogout=false]
 * @returns {Array<object>}
 */
export function attachRemainingTtlMetadata(items, {
    nowMs,
    ttlMs = 0,
    clearOnLogout = false,
} = {}) {
    const list = Array.isArray(items) ? items : [];
    const hasTtl = typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0;
    const clearLogout = Boolean(clearOnLogout);

    return list.map(item => {
        if (!item || typeof item !== 'object')
            return item;
        const copy = {...item};
        if (copy.pinned === true) {
            copy.remainingTtlMs = null;
            copy.expiresLabel = (hasTtl || clearLogout) ? 'Pinned' : null;
            return copy;
        }
        if (hasTtl) {
            const remainingMs = computeItemRemainingTtlMs(copy, {nowMs, ttlMs});
            copy.remainingTtlMs = remainingMs;
            copy.expiresLabel = formatRemainingTtl(remainingMs);
            return copy;
        }
        copy.remainingTtlMs = null;
        copy.expiresLabel = clearLogout ? 'Clears on logout' : null;
        return copy;
    });
}

/**
 * Clears unpinned items on logout/disable when `clearOnLogout` is enabled.
 * Pinned items are strictly exempt and always preserved.
 *
 * @param {Array<object>} currentItems
 * @param {object} [options]
 * @param {boolean} [options.clearOnLogout=false]
 * @returns {{items: Array<object>, removed: Array<object>}}
 */
export function resolveClearOnLogoutItems(currentItems, {clearOnLogout = false} = {}) {
    const items = Array.isArray(currentItems) ? currentItems : [];
    if (!clearOnLogout)
        return {items: items.map(item => (item && typeof item === 'object' ? {...item} : item)), removed: []};
    return clearShelfItems(items, {keepPinned: true});
}

const MAX_SESSION_TOKEN_LENGTH = 512;

/**
 * Normalizes a single environment value for safe inclusion in a session token.
 * Strips control characters and collapses outer whitespace.
 *
 * @param {unknown} value
 * @returns {string}
 */
function sanitizeSessionEnvValue(value) {
    if (typeof value !== 'string')
        return '';
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\u0000-\u001F\u007F]/g, '').trim();
}

/**
 * Builds a deterministic token identifying the current desktop login session.
 * Prioritizes `XDG_SESSION_ID` and falls back to sanitized session environment
 * identifiers when `XDG_SESSION_ID` is unavailable.
 *
 * @param {object} [env={}] Environment snapshot (e.g. from `GLib.getenv`).
 * @returns {string} Non-empty session token string.
 */
export function buildSessionToken(env = {}) {
    const source = env && typeof env === 'object' ? env : {};
    const xdgSessionId = sanitizeSessionEnvValue(source.XDG_SESSION_ID);
    if (xdgSessionId)
        return `xdg-session:${xdgSessionId}`.slice(0, MAX_SESSION_TOKEN_LENGTH);

    const fallbackEntries = [
        ['dbus', sanitizeSessionEnvValue(source.DBUS_SESSION_BUS_ADDRESS)],
        ['wayland', sanitizeSessionEnvValue(source.WAYLAND_DISPLAY)],
        ['display', sanitizeSessionEnvValue(source.DISPLAY)],
        ['runtime', sanitizeSessionEnvValue(source.XDG_RUNTIME_DIR)],
        ['user', sanitizeSessionEnvValue(source.USER) || sanitizeSessionEnvValue(source.LOGNAME)],
    ].filter(([, value]) => value.length > 0);

    if (fallbackEntries.length === 0)
        return 'fallback:default';

    const joined = fallbackEntries.map(([key, value]) => `${key}=${value}`).join('|');
    return `fallback:${joined}`.slice(0, MAX_SESSION_TOKEN_LENGTH);
}

/**
 * Decides whether `_hydrateAsync()` should clear unpinned items for
 * `clear-on-logout` by comparing the persisted runtime session marker against
 * the active desktop session token.
 *
 * Returns `false` when `clearOnLogout` is disabled or when the stored marker
 * matches the current session (e.g. screen lock/unlock within the same login).
 * Returns `true` when `clearOnLogout` is enabled and the marker is missing,
 * blank, or belongs to a different login session.
 *
 * @param {object} [options]
 * @param {boolean} [options.clearOnLogout=false]
 * @param {string|null} [options.storedSessionToken=null]
 * @param {string|null} [options.currentSessionToken=null]
 * @returns {boolean}
 */
export function shouldClearOnLogoutHydrate({
    clearOnLogout = false,
    storedSessionToken = null,
    currentSessionToken = null,
} = {}) {
    if (!clearOnLogout)
        return false;

    const stored = sanitizeSessionEnvValue(storedSessionToken);
    const current = sanitizeSessionEnvValue(currentSessionToken);
    if (!stored || !current)
        return true;

    return stored !== current;
}

/**
 * Serializes shelf items to versioned JSON for owner-only local persistence.
 *
 * @param {Array<object>} items
 * @returns {string}
 */
export function serializeShelfState(items) {
    const safeItems = Array.isArray(items) ? items : [];
    return JSON.stringify({
        version: PERSISTENCE_VERSION,
        items: safeItems,
    }, null, 2);
}

/**
 * Deserializes and validates persisted shelf items JSON.
 * Drops invalid entries and clamps to `slotCount`.
 *
 * @param {string} rawJson
 * @param {object} [options]
 * @param {number} [options.slotCount=DEFAULT_SLOTS]
 * @param {number} [options.maxImageBytes]
 * @returns {Array<object>}
 */
export function deserializeShelfState(rawJson, {slotCount = DEFAULT_SLOTS, maxImageBytes} = {}) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return [];

    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return [];
    }

    const rawItems = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object' && Array.isArray(parsed.items) ? parsed.items : []);

    const cap = clampSlotCount(slotCount);
    const result = [];
    const seenIds = new Set();

    for (const raw of rawItems) {
        if (result.length >= cap)
            break;
        if (!raw || typeof raw !== 'object')
            continue;
        const built = createShelfItem(raw, {
            id: typeof raw.id === 'string' ? raw.id : null,
            now: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
            maxImageBytes,
        });
        if (!built.ok || seenIds.has(built.item.id))
            continue;
        seenIds.add(built.item.id);
        result.push(built.item);
    }

    return result;
}

/**
 * Returns image cache filenames not referenced by any active shelf item.
 *
 * @param {string[]} dirEntries
 * @param {Array<object>} activeItems
 * @returns {string[]}
 */
export function findOrphanImageFiles(dirEntries = [], activeItems = []) {
    const referenced = new Set();
    for (const item of activeItems) {
        if (item?.kind === ITEM_KINDS.IMAGE && typeof item.imageFile === 'string' && item.imageFile)
            referenced.add(item.imageFile);
    }

    const orphans = [];
    for (const name of dirEntries) {
        if (typeof name !== 'string' || !name)
            continue;
        if (!/\.(png|jpg|jpeg)$/i.test(name))
            continue;
        if (!referenced.has(name))
            orphans.push(name);
    }
    return orphans;
}

/**
 * Moves an existing item by ID to a target slot index within the current list.
 *
 * @param {Array<object>} currentItems
 * @param {string} id
 * @param {number} targetSlotIndex
 * @param {object} [options]
 * @param {number} [options.slotCount=DEFAULT_SLOTS]
 * @returns {{ok: boolean, changed?: boolean, reason?: string, items: Array<object>, item?: object}}
 */
export function moveItemToSlot(currentItems, id, targetSlotIndex, {
    slotCount = DEFAULT_SLOTS,
} = {}) {
    const items = Array.isArray(currentItems) ? currentItems.map(item => ({...item})) : [];
    if (typeof id !== 'string' || !id)
        return {ok: false, reason: 'invalid-id', items};

    const fromIdx = items.findIndex(item => item.id === id);
    if (fromIdx < 0)
        return {ok: false, reason: 'not-found', items};

    const cap = clampSlotCount(slotCount);
    const maxIdx = Math.min(items.length - 1, cap - 1);
    if (!Number.isInteger(targetSlotIndex) || targetSlotIndex < 0)
        return {ok: true, changed: false, items, item: items[fromIdx]};

    const toIdx = Math.min(targetSlotIndex, maxIdx);
    if (toIdx === fromIdx)
        return {ok: true, changed: false, items, item: items[fromIdx]};

    const [moved] = items.splice(fromIdx, 1);
    items.splice(toIdx, 0, moved);
    return {ok: true, changed: true, items, item: moved};
}

/**
 * Projects Shelf state into a metadata-only snapshot for Session D-Bus
 * transport, stripping raw text bodies while retaining all UI and interaction
 * metadata.
 *
 * @param {object} state
 * @returns {object}
 */
export function projectShelfDbusState(state) {
    const rawItems = Array.isArray(state?.items) ? state.items : [];
    const items = rawItems
        .filter(item => item && typeof item === 'object' && typeof item.id === 'string')
        .map(item => {
            const label = typeof item.label === 'string' ? item.label : '';
            const preview = typeof item.preview === 'string' ? item.preview : '';
            const projected = {
                id: item.id,
                kind: item.kind,
                label,
                subtitle: typeof item.subtitle === 'string' ? item.subtitle : '',
                iconName: typeof item.iconName === 'string' ? item.iconName : null,
                pinned: Boolean(item.pinned),
                createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
            };
            if (preview && preview !== label)
                projected.preview = preview;
            if (typeof item.uri === 'string' && item.uri)
                projected.uri = item.uri;
            if (typeof item.path === 'string' && item.path)
                projected.path = item.path;
            if (item.isLink)
                projected.isLink = true;
            if (typeof item.mimeType === 'string' && item.mimeType)
                projected.mimeType = item.mimeType;
            if (typeof item.imageFile === 'string' && item.imageFile)
                projected.imageFile = item.imageFile;
            if (item.missing)
                projected.missing = true;
            if (typeof item.remainingTtlMs === 'number' && Number.isFinite(item.remainingTtlMs))
                projected.remainingTtlMs = item.remainingTtlMs;
            if (typeof item.expiresLabel === 'string' && item.expiresLabel)
                projected.expiresLabel = item.expiresLabel;
            return projected;
        });

    return {
        available: Boolean(state?.available),
        slotCount: clampSlotCount(state?.slotCount),
        overflowPolicy: normalizeOverflowPolicy(state?.overflowPolicy),
        removeOnDragOut: state?.removeOnDragOut !== false,
        autoExpireMinutes: Number.isFinite(state?.autoExpireMinutes) ? Math.max(0, Math.round(state.autoExpireMinutes)) : 0,
        clearOnLogout: Boolean(state?.clearOnLogout),
        synergyFileBridge: state?.synergyFileBridge !== false,
        items,
    };
}

/**
 * Serializes D-Bus state JSON and reports whether it changed from the previous
 * emission so redundant StateChanged signals are suppressed.
 *
 * @param {string|null} prevJson
 * @param {object} state
 * @returns {{changed: boolean, json: string}}
 */
export function serializeStateIfChanged(prevJson, state) {
    const json = JSON.stringify(state ?? {});
    return {
        changed: json !== prevJson,
        json,
    };
}

/**
 * Formats a concise, user-visible rejection message for actionable Shelf drop
 * errors (full shelf, size limits, cache cap, unsupported formats). Returns
 * `null` for non-user-facing internal states such as disposal or empty input.
 *
 * @param {string} reason
 * @param {object} [options]
 * @param {number} [options.slotCount=DEFAULT_SLOTS]
 * @param {number} [options.maxImageBytes=DEFAULT_MAX_IMAGE_BYTES]
 * @returns {string|null}
 */
export function formatDropRejectionMessage(reason, {
    slotCount = DEFAULT_SLOTS,
    maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
} = {}) {
    const cap = clampSlotCount(slotCount);
    const limitBytes = Number.isFinite(maxImageBytes) && maxImageBytes > 0
        ? maxImageBytes
        : DEFAULT_MAX_IMAGE_BYTES;

    switch (reason) {
    case 'full':
        return `Shelf is full (${cap}/${cap} slots). Remove an item or switch overflow policy to replace oldest.`;
    case 'image-too-large':
        return `Image exceeds the ${formatByteSize(limitBytes)} shelf size limit.`;
    case 'text-too-large':
        return 'Text snippet exceeds the 256 KB shelf size limit.';
    case 'cache-limit-exceeded':
        return 'Shelf image cache limit reached. Remove cached images to add more.';
    case 'unsupported-mime':
        return 'Unsupported image format. Only PNG and JPEG images can be added to the shelf.';
    case 'invalid-image-signature':
        return 'Dropped image data is invalid or corrupted.';
    case 'uri-too-long':
        return 'Dropped file path is too long for the shelf.';
    case 'unsupported-scheme':
    case 'non-local-host':
        return 'Only local files can be added to the shelf.';
    default:
        return null;
    }
}

export const MAX_BATCH_FILE_URIS = 64;

function pathToFileUri(filePath) {
    if (typeof filePath !== 'string' || !filePath.startsWith('/'))
        return null;
    return `file://${filePath.split('/').map(seg => encodeURIComponent(seg)).join('/')}`;
}

/**
 * Collects deduplicated `file://` URIs for all non-missing `file` items and
 * resolved cached `image` items, capped at `maxUris` (matches `org.nomon.File`
 * `MAX_DBUS_URIS` = 64).
 *
 * @param {Array<object>} [items=[]]
 * @param {((imageFile: string) => string|null)|null} [resolveImagePath=null]
 * @param {{maxUris?: number}} [options]
 * @returns {string[]}
 */
export function collectBatchFileUris(items = [], resolveImagePath = null, {maxUris = MAX_BATCH_FILE_URIS} = {}) {
    if (!Array.isArray(items) || items.length === 0)
        return [];

    const cap = Number.isInteger(maxUris) && maxUris > 0 ? maxUris : MAX_BATCH_FILE_URIS;
    const seen = new Set();
    const uris = [];

    for (const item of items) {
        if (uris.length >= cap)
            break;
        if (!item || typeof item !== 'object' || item.missing)
            continue;

        let uri = null;
        if (item.kind === ITEM_KINDS.FILE) {
            if (typeof item.uri === 'string' && item.uri.startsWith('file://'))
                uri = item.uri;
            else if (typeof item.path === 'string' && item.path.startsWith('/'))
                uri = pathToFileUri(item.path);
        } else if (item.kind === ITEM_KINDS.IMAGE && item.imageFile && typeof resolveImagePath === 'function') {
            const resolvedPath = resolveImagePath(item.imageFile);
            if (typeof resolvedPath === 'string' && resolvedPath.startsWith('/'))
                uri = pathToFileUri(resolvedPath);
        }

        if (uri && !seen.has(uri)) {
            seen.add(uri);
            uris.push(uri);
        }
    }

    return uris;
}

/**
 * Joins all valid non-missing file paths, resolved cached image paths, and text
 * item contents with newlines for batch clipboard copying.
 *
 * @param {Array<object>} [items=[]]
 * @param {((imageFile: string) => string|null)|null} [resolveImagePath=null]
 * @returns {string}
 */
export function buildBatchCopyPayload(items = [], resolveImagePath = null) {
    if (!Array.isArray(items) || items.length === 0)
        return '';

    const parts = [];
    for (const item of items) {
        if (!item || typeof item !== 'object' || item.missing)
            continue;

        if (item.kind === ITEM_KINDS.FILE) {
            const value = (typeof item.path === 'string' && item.path)
                ? item.path
                : (typeof item.uri === 'string' && item.uri ? item.uri : '');
            if (value)
                parts.push(value);
        } else if (item.kind === ITEM_KINDS.IMAGE && item.imageFile && typeof resolveImagePath === 'function') {
            const resolvedPath = resolveImagePath(item.imageFile);
            if (typeof resolvedPath === 'string' && resolvedPath)
                parts.push(resolvedPath);
        } else if (item.kind === ITEM_KINDS.TEXT) {
            if (typeof item.text === 'string' && item.text.length > 0)
                parts.push(item.text);
        }
    }

    return parts.join('\n');
}

/**
 * Formats validated local `file://` URIs into an `x-special/gnome-copied-files`
 * clipboard payload (`copy\n<uri>...`). Invalid, remote, or duplicate URIs are
 * filtered out and the list is capped at `maxUris`.
 *
 * @param {string[]} [uris=[]]
 * @param {object} [options]
 * @param {'copy'|'cut'} [options.action='copy']
 * @param {number} [options.maxUris=MAX_BATCH_FILE_URIS]
 * @returns {string}
 */
export function formatGnomeCopiedFilesPayload(uris = [], {
    action = 'copy',
    maxUris = MAX_BATCH_FILE_URIS,
} = {}) {
    if (!Array.isArray(uris) || uris.length === 0)
        return '';

    const cap = Number.isInteger(maxUris) && maxUris > 0 ? maxUris : MAX_BATCH_FILE_URIS;
    const seen = new Set();
    const validUris = [];

    for (const rawUri of uris) {
        if (validUris.length >= cap)
            break;
        const parsed = validateFileUri(rawUri);
        if (!parsed.valid || seen.has(parsed.uri))
            continue;
        seen.add(parsed.uri);
        validUris.push(parsed.uri);
    }

    if (validUris.length === 0)
        return '';

    const normalizedAction = action === 'cut' ? 'cut' : 'copy';
    return `${normalizedAction}\n${validUris.join('\n')}`;
}

/**
 * Determines the batch clipboard copy strategy for the current shelf items.
 * Returns `{mode: 'files', uris, text}` when the shelf contains only non-missing
 * files or resolvable cached images, `{mode: 'text', uris: [], text}` when any
 * text item is present (preserving newline-separated text fallback), and
 * `{mode: 'empty', uris: [], text: ''}` when nothing is copyable.
 *
 * @param {Array<object>} [items=[]]
 * @param {((imageFile: string) => string|null)|null} [resolveImagePath=null]
 * @param {{maxUris?: number}} [options]
 * @returns {{mode: 'files'|'text'|'empty', uris: string[], text: string}}
 */
export function buildBatchCopyPlan(items = [], resolveImagePath = null, {maxUris = MAX_BATCH_FILE_URIS} = {}) {
    if (!Array.isArray(items) || items.length === 0)
        return {mode: 'empty', uris: [], text: ''};

    let hasText = false;
    for (const item of items) {
        if (!item || typeof item !== 'object' || item.missing)
            continue;
        if (item.kind === ITEM_KINDS.TEXT && typeof item.text === 'string' && item.text.length > 0) {
            hasText = true;
            break;
        }
    }

    const text = buildBatchCopyPayload(items, resolveImagePath);
    if (!hasText) {
        const uris = collectBatchFileUris(items, resolveImagePath, {maxUris});
        if (uris.length > 0)
            return {mode: 'files', uris, text};
    }

    if (!text)
        return {mode: 'empty', uris: [], text: ''};

    return {mode: 'text', uris: [], text};
}
