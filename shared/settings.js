/**
 * shared/settings.js
 *
 * Helpers for observing GSettings keys safely with ResourceTracker.
 */

/**
 * Watches a single GSettings key and optionally invokes the callback immediately.
 */
export function watchSetting(tracker, settings, key, callback, {immediate = false} = {}) {
    if (tracker.disposed)
        return;

    const handler = () => callback(settings.get_value(key).deepUnpack());
    const id = tracker.connect(settings, `changed::${key}`, handler);

    if (immediate && id && !tracker.disposed)
        handler();
}

/**
 * Watches multiple GSettings keys with a single callback.
 */
export function watchSettings(tracker, settings, keys, callback, {immediate = false} = {}) {
    if (tracker.disposed)
        return;

    for (const key of keys)
        tracker.connect(settings, `changed::${key}`, () => callback(key));

    if (immediate && !tracker.disposed)
        callback(null);
}
