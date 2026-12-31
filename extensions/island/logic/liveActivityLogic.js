/**
 * extensions/island/logic/liveActivityLogic.js
 *
 * Pure, dependency-free state manager and payload sanitizer for local
 * Nomon Island Live Activities (e.g. file conversions, archiving, video
 * compression).
 *
 * Architectural contract:
 * - Zero imports from gi://, resource:///, ../ui/, or ../services/.
 * - Strict payload sanitization, bounded capacity, priority selection, and
 *   deterministic TTL expiry evaluation.
 */

export const MAX_ACTIVE_ACTIVITIES = 8;
export const DEFAULT_ACTIVITY_TTL_MS = 30_000;
export const MIN_ACTIVITY_TTL_MS = 1_000;
export const MAX_ACTIVITY_TTL_MS = 300_000;
export const COMPLETE_PULSE_MS = 1_400;
export const DEFAULT_ACTIVITY_PRIORITY = 50;
export const MAX_LABEL_LENGTH = 48;
export const MAX_ID_LENGTH = 64;
export const MAX_SOURCE_LENGTH = 40;
export const MAX_PAYLOAD_BYTES = 4_096;

export const DEFAULT_ACTIVITY_ICON = 'system-run-symbolic';
export const COMPLETE_ACTIVITY_ICON = 'object-select-symbolic';
export const ERROR_ACTIVITY_ICON = 'dialog-error-symbolic';

const SAFE_ID_REGEX = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
const SAFE_ICON_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const ALLOWED_STATUSES = new Set(['active', 'done', 'error']);

function stripControlChars(value) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

/**
 * Validates and normalizes an activity identifier.
 *
 * @param {unknown} rawId
 * @returns {string|null}
 */
export function sanitizeActivityId(rawId) {
    if (typeof rawId !== 'string')
        return null;
    const trimmed = rawId.trim();
    if (!trimmed || trimmed.length > MAX_ID_LENGTH || !SAFE_ID_REGEX.test(trimmed))
        return null;
    return trimmed;
}

/**
 * Validates and normalizes an icon name to prevent unsafe lookups.
 *
 * @param {unknown} rawIcon
 * @param {string} [fallback=DEFAULT_ACTIVITY_ICON]
 * @returns {string}
 */
export function sanitizeIconName(rawIcon, fallback = DEFAULT_ACTIVITY_ICON) {
    if (typeof rawIcon !== 'string')
        return fallback;
    const trimmed = rawIcon.trim();
    if (!trimmed || !SAFE_ICON_REGEX.test(trimmed))
        return fallback;
    return trimmed;
}

/**
 * Sanitizes a raw live activity payload object or JSON string.
 * Returns null if the payload is malformed or missing required fields.
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {number} [options.nowMs=Date.now()]
 * @returns {object|null}
 */
export function sanitizeActivityPayload(raw, {nowMs = Date.now()} = {}) {
    let data = raw;
    if (typeof raw === 'string') {
        if (!raw || raw.length > MAX_PAYLOAD_BYTES)
            return null;
        try {
            data = JSON.parse(raw);
        } catch {
            return null;
        }
    }

    if (!data || typeof data !== 'object' || Array.isArray(data))
        return null;

    const id = sanitizeActivityId(data.id);
    if (!id)
        return null;

    const label = stripControlChars(data.label).slice(0, MAX_LABEL_LENGTH).trim();
    if (!label)
        return null;

    const rawSource = stripControlChars(data.source || 'local').slice(0, MAX_SOURCE_LENGTH).trim();
    const source = rawSource || 'local';

    const rawStatus = typeof data.status === 'string' ? data.status.trim().toLowerCase() : 'active';
    const status = ALLOWED_STATUSES.has(rawStatus) ? rawStatus : 'active';

    const defaultIcon = status === 'done'
        ? COMPLETE_ACTIVITY_ICON
        : (status === 'error' ? ERROR_ACTIVITY_ICON : DEFAULT_ACTIVITY_ICON);
    const iconName = sanitizeIconName(data.iconName, defaultIcon);

    let progress = null;
    if (data.progress !== null && data.progress !== undefined) {
        const num = Number(data.progress);
        if (!Number.isFinite(num))
            return null;
        progress = clamp(num, 0, 1);
    }
    if (status === 'done' && progress === null)
        progress = 1;

    const priority = data.priority === undefined || data.priority === null
        ? DEFAULT_ACTIVITY_PRIORITY
        : Math.round(clamp(Number(data.priority), 0, 100));

    const requestedTtl = data.ttlMs === undefined || data.ttlMs === null
        ? (status === 'done' ? COMPLETE_PULSE_MS : DEFAULT_ACTIVITY_TTL_MS)
        : Math.round(clamp(Number(data.ttlMs), MIN_ACTIVITY_TTL_MS, MAX_ACTIVITY_TTL_MS));
    const ttlMs = status === 'done'
        ? Math.min(requestedTtl, COMPLETE_PULSE_MS)
        : requestedTtl;

    const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
    return {
        id,
        source,
        label,
        iconName,
        progress,
        priority,
        ttlMs,
        status,
        updatedAtMs: safeNow,
        expiresAtMs: safeNow + ttlMs,
    };
}

/**
 * Returns true if an activity has indeterminate progress (`progress === null`).
 *
 * @param {object|null} activity
 * @returns {boolean}
 */
export function isActivityIndeterminate(activity) {
    return !activity || activity.progress === null || activity.progress === undefined;
}

/**
 * Formats a normalized progress value (`0..1` or `null`) into a compact
 * percentage string (`"65%"`) or empty string when indeterminate.
 *
 * @param {number|null|undefined} progress
 * @returns {string}
 */
export function formatActivityProgressPercent(progress) {
    if (progress === null || progress === undefined || !Number.isFinite(Number(progress)))
        return '';
    return `${Math.round(clamp(Number(progress), 0, 1) * 100)}%`;
}

/**
 * Compares two live activities to determine display precedence.
 * Higher return value means `b` should win over `a`.
 */
function compareActivityPriority(a, b) {
    if (a.priority !== b.priority)
        return b.priority - a.priority;

    const aActiveRank = a.status === 'active' ? 1 : 0;
    const bActiveRank = b.status === 'active' ? 1 : 0;
    if (aActiveRank !== bActiveRank)
        return bActiveRank - aActiveRank;

    if (a.updatedAtMs !== b.updatedAtMs)
        return b.updatedAtMs - a.updatedAtMs;

    return a.id.localeCompare(b.id);
}

/**
 * Selects the highest-priority non-expired activity from a collection.
 *
 * @param {Iterable<object>} activities
 * @param {number} [nowMs=Date.now()]
 * @returns {object|null}
 */
export function selectHighestPriorityActivity(activities, nowMs = Date.now()) {
    let best = null;
    for (const item of activities) {
        if (!item || item.expiresAtMs <= nowMs)
            continue;
        if (!best || compareActivityPriority(best, item) > 0)
            best = item;
    }
    return best;
}

function activitiesVisuallyEqual(a, b) {
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    return (
        a.id === b.id &&
        a.label === b.label &&
        a.iconName === b.iconName &&
        a.progress === b.progress &&
        a.status === b.status &&
        a.priority === b.priority
    );
}

/**
 * Bounded, TTL-aware in-memory store for local Live Activities.
 */
export class LiveActivityStore {
    /**
     * @param {object} [options]
     * @param {number} [options.maxActivities=MAX_ACTIVE_ACTIVITIES]
     * @param {() => number} [options.nowMs]
     */
    constructor({
        maxActivities = MAX_ACTIVE_ACTIVITIES,
        nowMs = () => Date.now(),
    } = {}) {
        this._maxActivities = Number.isInteger(maxActivities) && maxActivities > 0
            ? maxActivities
            : MAX_ACTIVE_ACTIVITIES;
        this._nowMs = typeof nowMs === 'function' ? nowMs : () => Date.now();
        this._items = new Map();
    }

    _clone(item) {
        return item ? {...item} : null;
    }

    /**
     * Inserts or updates a live activity payload, pruning expired items first
     * and enforcing the bounded active capacity limit.
     *
     * @param {unknown} rawPayload
     * @param {number} [atMs]
     * @returns {{ok: boolean, reason?: string, activity?: object|null, active: object|null, count: number, changed: boolean}}
     */
    upsert(rawPayload, atMs = this._nowMs()) {
        const sanitized = sanitizeActivityPayload(rawPayload, {nowMs: atMs});
        if (!sanitized) {
            return {
                ok: false,
                reason: 'invalid-payload',
                active: this._clone(selectHighestPriorityActivity(this._items.values(), atMs)),
                count: this._items.size,
                changed: false,
            };
        }

        const prevActive = selectHighestPriorityActivity(this._items.values(), atMs);
        this.pruneExpired(atMs);

        const existing = this._items.get(sanitized.id) ?? null;
        if (!existing && this._items.size >= this._maxActivities) {
            let lowest = null;
            for (const entry of this._items.values()) {
                if (!lowest) {
                    lowest = entry;
                    continue;
                }
                if (entry.priority < lowest.priority ||
                    (entry.priority === lowest.priority && entry.updatedAtMs < lowest.updatedAtMs)) {
                    lowest = entry;
                }
            }

            if (lowest && sanitized.priority < lowest.priority) {
                return {
                    ok: false,
                    reason: 'capacity-exceeded',
                    active: this._clone(selectHighestPriorityActivity(this._items.values(), atMs)),
                    count: this._items.size,
                    changed: false,
                };
            }

            if (lowest)
                this._items.delete(lowest.id);
        }

        this._items.set(sanitized.id, sanitized);
        const nextActive = selectHighestPriorityActivity(this._items.values(), atMs);
        return {
            ok: true,
            activity: this._clone(sanitized),
            active: this._clone(nextActive),
            count: this._items.size,
            changed: !activitiesVisuallyEqual(prevActive, nextActive) || !existing,
        };
    }

    /**
     * Removes a single activity by ID.
     *
     * @param {unknown} rawId
     * @param {number} [atMs]
     * @returns {{ok: boolean, removed: boolean, active: object|null, count: number, changed: boolean}}
     */
    clear(rawId, atMs = this._nowMs()) {
        const id = sanitizeActivityId(rawId);
        if (!id) {
            return {
                ok: false,
                removed: false,
                active: this._clone(selectHighestPriorityActivity(this._items.values(), atMs)),
                count: this._items.size,
                changed: false,
            };
        }

        const prevActive = selectHighestPriorityActivity(this._items.values(), atMs);
        this.pruneExpired(atMs);
        const removed = this._items.delete(id);
        const nextActive = selectHighestPriorityActivity(this._items.values(), atMs);
        return {
            ok: true,
            removed,
            active: this._clone(nextActive),
            count: this._items.size,
            changed: removed || !activitiesVisuallyEqual(prevActive, nextActive),
        };
    }

    /**
     * Removes all activities from the store.
     */
    clearAll() {
        const hadItems = this._items.size > 0;
        this._items.clear();
        return {count: 0, changed: hadItems};
    }

    /**
     * Removes all activities whose TTL has elapsed at `atMs`.
     *
     * @param {number} [atMs]
     * @returns {{removedIds: string[], active: object|null, count: number, changed: boolean}}
     */
    pruneExpired(atMs = this._nowMs()) {
        const prevActive = selectHighestPriorityActivity(this._items.values(), atMs);
        const removedIds = [];
        for (const [id, item] of this._items.entries()) {
            if (item.expiresAtMs <= atMs) {
                this._items.delete(id);
                removedIds.push(id);
            }
        }
        const nextActive = selectHighestPriorityActivity(this._items.values(), atMs);
        return {
            removedIds,
            active: this._clone(nextActive),
            count: this._items.size,
            changed: removedIds.length > 0 || !activitiesVisuallyEqual(prevActive, nextActive),
        };
    }

    /**
     * Returns the highest-priority non-expired activity at `atMs`, or null.
     *
     * @param {number} [atMs]
     * @returns {object|null}
     */
    selectActive(atMs = this._nowMs()) {
        return this._clone(selectHighestPriorityActivity(this._items.values(), atMs));
    }

    /**
     * Returns milliseconds until the next scheduled expiry, or null when empty.
     *
     * @param {number} [atMs]
     * @returns {number|null}
     */
    getNextExpiryMs(atMs = this._nowMs()) {
        let minExpiry = Infinity;
        for (const item of this._items.values()) {
            if (item.expiresAtMs < minExpiry)
                minExpiry = item.expiresAtMs;
        }
        if (!Number.isFinite(minExpiry))
            return null;
        return Math.max(0, Math.ceil(minExpiry - atMs));
    }

    /**
     * Returns a serializable snapshot of current live activities.
     *
     * @param {number} [atMs]
     * @returns {{count: number, active: object|null, items: object[]}}
     */
    getSnapshot(atMs = this._nowMs()) {
        const items = Array.from(this._items.values())
            .filter(item => item.expiresAtMs > atMs)
            .sort((a, b) => compareActivityPriority(b, a))
            .map(item => this._clone(item));
        const active = this._clone(selectHighestPriorityActivity(items, atMs));
        return {
            count: items.length,
            active,
            items,
        };
    }
}
