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
 * Normalizes a list of hidden/removed custom tags (same sanitization and
 * default-tag exclusion rules as custom tags).
 *
 * @param {unknown} rawTags
 * @returns {string[]}
 */
export function normalizeHiddenTags(rawTags) {
    return normalizeCustomTags(rawTags);
}

/**
 * Normalizes a complete tag store state `{tags, hiddenTags}`, ensuring no
 * tag appears in both lists (`tags` takes precedence when re-added).
 *
 * @param {object} [rawState]
 * @returns {{tags: string[], hiddenTags: string[]}}
 */
export function normalizeTagStoreState(rawState = {}) {
    const src = rawState && typeof rawState === 'object' ? rawState : {};
    const tags = normalizeCustomTags(src.tags);
    const activeKeys = new Set(tags.map(tag => tag.toLowerCase()));
    const hiddenTags = normalizeHiddenTags(src.hiddenTags).filter(
        tag => !activeKeys.has(tag.toLowerCase())
    );
    return {tags, hiddenTags};
}

/**
 * Merges historical session tags into the current visible tag list while
 * skipping any user-removed/hidden legacy tags (case-insensitively).
 *
 * @param {string[]} currentTags
 * @param {unknown[]} sessionTags
 * @param {string[]} [hiddenTags=[]]
 * @returns {{tags: string[], changed: boolean}}
 */
export function mergeSessionTags(currentTags, sessionTags, hiddenTags = []) {
    const base = Array.isArray(currentTags) ? [...currentTags] : [...DEFAULT_FOCUS_TAGS];
    if (!Array.isArray(sessionTags) || sessionTags.length === 0)
        return {tags: base, changed: false};

    const existingKeys = new Set(base.map(tag => String(tag).toLowerCase()));
    const hiddenKeys = new Set(
        normalizeHiddenTags(hiddenTags).map(tag => tag.toLowerCase())
    );
    let changed = false;

    for (const raw of sessionTags) {
        const clean = sanitizeFocusTag(raw);
        if (!clean)
            continue;
        const key = clean.toLowerCase();
        if (existingKeys.has(key) || hiddenKeys.has(key))
            continue;
        existingKeys.add(key);
        base.push(clean);
        changed = true;
    }

    return {tags: base, changed};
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
 * Serializes custom tags and hidden/removed legacy session tags to a
 * versioned JSON payload.
 *
 * @param {object} [rawState]
 * @returns {string}
 */
export function serializeTagStoreState(rawState = {}) {
    const {tags, hiddenTags} = normalizeTagStoreState(rawState);
    return `${JSON.stringify({
        version: 1,
        tags,
        hiddenTags,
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
    return deserializeTagStoreState(rawJson).tags;
}

/**
 * Parses a persisted tag store JSON payload into `{tags, hiddenTags}`.
 * Supports legacy string arrays, `{version, tags}`, and `{version, tags, hiddenTags}`.
 *
 * @param {unknown} rawJson
 * @returns {{tags: string[], hiddenTags: string[]}}
 */
export function deserializeTagStoreState(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return {tags: [], hiddenTags: []};
    try {
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed))
            return {tags: normalizeCustomTags(parsed), hiddenTags: []};
        if (parsed && typeof parsed === 'object') {
            return normalizeTagStoreState({
                tags: Array.isArray(parsed.tags) ? parsed.tags : [],
                hiddenTags: Array.isArray(parsed.hiddenTags) ? parsed.hiddenTags : [],
            });
        }
        return {tags: [], hiddenTags: []};
    } catch {
        return {tags: [], hiddenTags: []};
    }
}
