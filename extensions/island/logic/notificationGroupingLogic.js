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
