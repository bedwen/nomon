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
