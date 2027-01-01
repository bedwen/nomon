/**
 * tools/focus/logic/focusTagLogic.js
 *
 * Pure domain logic for normalizing, deduplicating, and serializing custom
 * Nomon Focus session tags. Zero GI/GTK imports so it can be unit-tested
 * headlessly and shared between services and UI layers.
 */

export const DEFAULT_FOCUS_TAGS = Object.freeze([
    'Deep Work',
    'Coding',
    'Reading',
    'Design',
    'Planning',
]);

export const MAX_CUSTOM_TAGS = 64;
export const MAX_TAG_LENGTH = 32;

const CONTROL_CHARS_RE = /[\x00-\x1F\x7F-\x9F]/g;
const DEFAULT_TAG_KEYS = new Set(DEFAULT_FOCUS_TAGS.map(tag => tag.toLowerCase()));

/**
 * Sanitizes a single tag string or returns null if empty.
 *
 * @param {unknown} raw
 * @returns {string|null}
 */
export function sanitizeFocusTag(raw) {
    if (typeof raw !== 'string')
        return null;
    const clean = raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, MAX_TAG_LENGTH);
    return clean || null;
}

/**
 * Returns true if the given tag matches one of the built-in default quick tags
 * (case-insensitively).
 *
 * @param {unknown} tag
 * @returns {boolean}
 */
export function isDefaultFocusTag(tag) {
    const clean = sanitizeFocusTag(tag);
    if (!clean)
        return false;
    return DEFAULT_TAG_KEYS.has(clean.toLowerCase());
}

/**
 * Normalizes a list of custom tags: strips control characters, trims,
 * deduplicates case-insensitively, excludes built-in default tags, and caps
 * length and count.
 *
 * @param {unknown} rawTags
 * @returns {string[]}
 */
export function normalizeCustomTags(rawTags) {
    if (!Array.isArray(rawTags))
        return [];

    const seen = new Set(DEFAULT_TAG_KEYS);
    const result = [];

    for (const item of rawTags) {
        if (result.length >= MAX_CUSTOM_TAGS)
            break;
        const clean = sanitizeFocusTag(item);
        if (!clean)
            continue;
        const key = clean.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        result.push(clean);
    }

    return result;
}

/**
 * Serializes custom tags to a versioned JSON payload.
 *
 * @param {unknown} rawTags
 * @returns {string}
 */
export function serializeCustomTags(rawTags) {
    return `${JSON.stringify({
        version: 1,
        tags: normalizeCustomTags(rawTags),
    }, null, 2)}\n`;
}

/**
 * Parses a persisted custom tags JSON payload. Supports both `{version, tags}`
 * objects and plain string arrays; returns `[]` on invalid input.
 *
 * @param {unknown} rawJson
 * @returns {string[]}
 */
export function deserializeCustomTags(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return [];
    try {
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed))
            return normalizeCustomTags(parsed);
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.tags))
            return normalizeCustomTags(parsed.tags);
        return [];
    } catch {
        return [];
    }
}
