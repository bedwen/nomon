/**
 * logic/notificationBannerLogic.js
 *
 * Single responsibility: pure formatting helpers for Nomon Island's live push
 * notification banner (zero GNOME/Clutter imports).
 */

/**
 * Resolves title, body, body visibility, and accessible name for a push
 * notification banner item. Avoids duplicating the title in the body when the
 * notification has no body and the fallback appName matches the title
 * (case-insensitive, trimmed).
 *
 * @param {object|null|undefined} item
 * @returns {{titleText: string, bodyText: string, showBody: boolean, accessibleName: string}}
 */
export function formatNotificationBannerText(item) {
    if (!item) {
        return {
            titleText: '',
            bodyText: '',
            showBody: false,
            accessibleName: 'Notification',
        };
    }

    const rawTitle = String(item.title ?? '').trim();
    const rawBody = String(item.body ?? '').trim();
    const rawAppName = String(item.appName ?? '').trim();

    const titleText = rawTitle || rawAppName || 'Notification';
    let bodyText = rawBody;
    if (!bodyText && rawAppName && rawAppName.toLowerCase() !== titleText.toLowerCase())
        bodyText = rawAppName;

    const showBody = Boolean(bodyText);
    const accessibleName = showBody ? `${titleText}: ${bodyText}` : titleText;

    return {
        titleText,
        bodyText,
        showBody,
        accessibleName,
    };
}

/**
 * Extracts up to `maxActions` interactive action descriptors from a GNOME
 * Shell MessageTray notification object.
 *
 * @param {object|null|undefined} notification
 * @param {{maxActions?: number}} [options]
 * @returns {Array<{id: string, label: string, callback: Function|null, index: number}>}
 */
export function extractNotificationActions(notification, {maxActions = 3} = {}) {
    if (!notification || maxActions <= 0)
        return [];

    const rawActions = Array.isArray(notification.actions)
        ? notification.actions
        : (Array.isArray(notification._actions) ? notification._actions : []);
    if (rawActions.length === 0)
        return [];

    const result = [];
    for (let i = 0; i < rawActions.length && result.length < maxActions; i++) {
        const entry = rawActions[i];
        if (!entry || typeof entry !== 'object')
            continue;

        const label = String(entry.label ?? '').trim();
        if (!label)
            continue;

        const callback = typeof entry.callback === 'function' ? entry.callback : null;
        const id = String(entry.id ?? entry.actionId ?? `action-${i}`).trim() || `action-${i}`;
        if (!callback && !entry.id && !entry.actionId)
            continue;

        result.push({
            id,
            label,
            callback,
            index: result.length,
        });
    }

    return result;
}
