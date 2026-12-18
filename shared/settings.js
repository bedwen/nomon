/**
 * shared/settings.js
 *
 * Helpers for observing GSettings keys safely with ResourceTracker.
 */

/**
 * Watches a single GSettings key and optionally invokes the callback immediately.
 */
export function watchSetting(tracker, settings, key, callback, {immediate = false} = {}) {
    const handler = () => callback(settings.get_value(key).deepUnpack());
    tracker.connect(settings, `changed::${key}`, handler);

    if (immediate)
        handler();
}

/**
 * Watches multiple GSettings keys with a single callback.
 */
export function watchSettings(tracker, settings, keys, callback, {immediate = false} = {}) {
    for (const key of keys)
        tracker.connect(settings, `changed::${key}`, () => callback(key));

    if (immediate)
        callback(null);
}
