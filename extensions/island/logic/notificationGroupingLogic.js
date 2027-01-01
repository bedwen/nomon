/**
 * logic/notificationGroupingLogic.js
 *
 * Pure helper functions for grouping notifications originating from the same
 * application while preserving newest-first arrival order.
 * Zero GI/Shell dependencies.
 */

/**
 * Computes a stable, case-insensitive group key for a serialized notification.
 * Prefers the desktop app ID when available, falling back to `appName`,
 * `source.title`, or `title`.
 *
 * @param {object|null|undefined} item
 * @returns {string}
 */
export function getNotificationGroupKey(item) {
    const appId = item?.source?.app?.get_id?.();
    if (typeof appId === 'string' && appId.trim())
        return `app:${appId.trim().toLowerCase()}`;

    const appName = typeof item?.appName === 'string' ? item.appName.trim() : '';
    if (appName)
        return `name:${appName.toLowerCase()}`;

    const sourceTitle = typeof item?.source?.title === 'string' ? item.source.title.trim() : '';
    if (sourceTitle)
        return `name:${sourceTitle.toLowerCase()}`;

    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    if (title)
        return `title:${title.toLowerCase()}`;

    return 'unknown';
}

export const MAX_VISIBLE_NOTIFICATION_ROWS = 3;
export const MAX_EXPANDED_GROUP_CHILDREN = 4;

/**
 * Resolves the active inline-expanded notification group key against the
 * current visible groups. Returns `null` when the previously expanded group is
 * no longer present or no longer has multiple notifications.
 *
 * @param {Array<{key?: string, count?: number}>} visibleGroups
 * @param {string|null|undefined} currentExpandedKey
 * @returns {string|null}
 */
export function resolveExpandedGroupKey(visibleGroups, currentExpandedKey) {
    if (typeof currentExpandedKey !== 'string' || !currentExpandedKey || !Array.isArray(visibleGroups))
        return null;

    for (const group of visibleGroups) {
        if (!group || group.key !== currentExpandedKey)
            continue;
        const count = Number.isFinite(group.count)
            ? group.count
            : (Array.isArray(group.items) ? group.items.length : 1);
        if (count > 1)
            return currentExpandedKey;
    }

    return null;
}

/**
 * Computes the number of notifications actually visible on screen (one parent
 * row per visible group plus any bounded inline child rows for the single
 * expanded group) and the remaining overflow count for `+N more notifications`.
 *
 * @param {object} params
 * @param {number} [params.totalCount]
 * @param {Array<{key?: string, count?: number, items?: Array<object>}>} [params.visibleGroups=[]]
 * @param {string|null} [params.expandedGroupKey=null]
 * @param {number} [params.maxExpandedChildren=MAX_EXPANDED_GROUP_CHILDREN]
 * @returns {{visibleRowCount: number, expandedChildCount: number, overflowCount: number}}
 */
export function computeNotificationOverflow({
    totalCount,
    visibleGroups = [],
    expandedGroupKey = null,
    maxExpandedChildren = MAX_EXPANDED_GROUP_CHILDREN,
} = {}) {
    const groups = Array.isArray(visibleGroups) ? visibleGroups : [];
    const childCap = Number.isInteger(maxExpandedChildren) && maxExpandedChildren >= 0
        ? maxExpandedChildren
        : MAX_EXPANDED_GROUP_CHILDREN;

    let visibleGroupsTotal = 0;
    let visibleRowCount = 0;
    let expandedChildCount = 0;

    for (const group of groups) {
        if (!group)
            continue;
        const groupCount = Number.isFinite(group.count)
            ? Math.max(1, Math.trunc(group.count))
            : (Array.isArray(group.items) && group.items.length > 0 ? group.items.length : 1);
        visibleGroupsTotal += groupCount;
        visibleRowCount += 1;

        if (expandedGroupKey && group.key === expandedGroupKey && groupCount > 1) {
            const olderCount = Array.isArray(group.items)
                ? Math.max(0, group.items.length - 1)
                : Math.max(0, groupCount - 1);
            const shownChildren = Math.min(olderCount, childCap);
            expandedChildCount += shownChildren;
            visibleRowCount += shownChildren;
        }
    }

    const effectiveTotal = Number.isFinite(totalCount)
        ? Math.max(Math.trunc(totalCount), visibleGroupsTotal)
        : visibleGroupsTotal;

    return {
        visibleRowCount,
        expandedChildCount,
        overflowCount: Math.max(0, effectiveTotal - visibleRowCount),
    };
}

/**
 * Groups an already newest-first list of serialized notifications by app.
 * Each group keeps the position of its most recent notification.
 *
 * @param {Array<object>} items
 * @returns {Array<{key: string, appName: string, count: number, latest: object, items: Array<object>}>}
 */
export function groupNotificationsByApp(items) {
    if (!Array.isArray(items) || items.length === 0)
        return [];

    const groups = [];
    const byKey = new Map();

    for (const item of items) {
        if (!item)
            continue;
        const key = getNotificationGroupKey(item);
        const existing = byKey.get(key);
        if (existing) {
            existing.items.push(item);
            existing.count += 1;
        } else {
            const appName = String(
                item.appName || item.source?.title || item.title || 'Notification'
            ).trim();
            const group = {
                key,
                appName,
                count: 1,
                latest: item,
                items: [item],
            };
            byKey.set(key, group);
            groups.push(group);
        }
    }

    return groups;
}
