/**
 * extensions/clip/logic/clipStore.js
 *
 * Pure clipboard history and pinned snippet store operations:
 * deduplication, max-history eviction protecting pinned items, search/tab
 * filtering, and safe JSON serialization. Zero GI/Shell dependencies.
 */

import {
    classifyTextContent,
    formatPreviewText,
    parseColorLiteral,
} from './clipClassifier.js';

export const VALID_KINDS = new Set(['text', 'code', 'url', 'color', 'files', 'image']);
export const EDITABLE_KINDS = new Set(['text', 'code', 'url', 'color']);
export const VALID_TABS = new Set(['all', 'pinned', 'images', 'links', 'colors', 'files', 'code']);
export const MAX_DESERIALIZED_ITEMS = 1000;
export const MAX_DESERIALIZED_RAW_BYTES = 16 * 1024 * 1024;
export const MAX_DESERIALIZED_TEXT_LENGTH = 1024 * 1024;
export const MAX_DESERIALIZED_PREVIEW_LENGTH = 512;
export const MAX_DESERIALIZED_URIS = 256;
export const MAX_DESERIALIZED_URI_LENGTH = 4096;
export const MAX_PINNED_IMAGES = 20;
export const MAX_PINNED_IMAGE_BYTES = 64 * 1024 * 1024;
export const MAX_MEMORY_IMAGE_BYTES = 32 * 1024 * 1024;

export const DEFAULT_IMAGE_MIME = 'image/png';
export const SUPPORTED_IMAGE_MIME_TYPES = Object.freeze([
    'image/png',
    'image/jpeg',
    'image/webp',
]);

const IMAGE_MIME_TO_EXT = Object.freeze({
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
});

const IMAGE_EXT_TO_MIME = Object.freeze({
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
});

const SUPPORTED_IMAGE_EXTENSIONS = Object.freeze([
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
]);

/**
 * Selects the highest-priority supported image MIME type advertised by the
 * clipboard (`image/png` > `image/jpeg` > `image/webp`).
 *
 * @param {unknown} mimeTypes
 * @returns {'image/png'|'image/jpeg'|'image/webp'|null}
 */
export function selectSupportedImageMime(mimeTypes) {
    if (!Array.isArray(mimeTypes) || mimeTypes.length === 0)
        return null;

    const normalized = new Set();
    for (const mime of mimeTypes) {
        if (typeof mime !== 'string')
            continue;
        const clean = mime.trim().toLowerCase();
        if (clean)
            normalized.add(clean);
    }

    for (const candidate of SUPPORTED_IMAGE_MIME_TYPES) {
        if (normalized.has(candidate))
            return candidate;
    }

    return null;
}

/**
 * Maps a supported image MIME type to its persisted file extension.
 * Defaults to `.png` for unrecognized values.
 *
 * @param {unknown} mimeType
 * @returns {'.png'|'.jpg'|'.webp'}
 */
export function getImageExtensionForMime(mimeType) {
    if (typeof mimeType === 'string') {
        const clean = mimeType.trim().toLowerCase();
        if (Object.prototype.hasOwnProperty.call(IMAGE_MIME_TO_EXT, clean))
            return IMAGE_MIME_TO_EXT[clean];
    }
    return '.png';
}

/**
 * Infers a supported image MIME type from an image filename extension
 * (`.png`, `.jpg`, `.jpeg`, `.webp`), or returns null if unrecognized.
 *
 * @param {unknown} filename
 * @returns {'image/png'|'image/jpeg'|'image/webp'|null}
 */
export function inferImageMimeFromFilename(filename) {
    if (typeof filename !== 'string')
        return null;

    const lower = filename.trim().toLowerCase();
    for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
        if (lower.endsWith(ext))
            return IMAGE_EXT_TO_MIME[ext];
    }

    return null;
}

/**
 * Resolves a validated supported image MIME type from an explicit `imageMime`
 * value, falling back to `imageFile` extension inference and finally
 * `DEFAULT_IMAGE_MIME` (`image/png`) for legacy history entries.
 *
 * @param {unknown} imageMime
 * @param {unknown} [imageFile]
 * @returns {'image/png'|'image/jpeg'|'image/webp'}
 */
export function resolveImageMime(imageMime, imageFile = null) {
    if (typeof imageMime === 'string') {
        const clean = imageMime.trim().toLowerCase();
        if (Object.prototype.hasOwnProperty.call(IMAGE_MIME_TO_EXT, clean))
            return clean;
    }
    return inferImageMimeFromFilename(imageFile) ?? DEFAULT_IMAGE_MIME;
}

function getItemImageBytesSize(item) {
    if (!item || !item.imageBytes)
        return 0;
    if (typeof item.imageBytes.get_size === 'function')
        return item.imageBytes.get_size();
    if (typeof item.imageBytes.byteLength === 'number')
        return item.imageBytes.byteLength;
    return Number.isFinite(item.byteSize) && item.byteSize > 0 ? item.byteSize : 0;
}

/**
 * Enforces a bounded total in-memory image buffer budget (LRU eviction by
 * item recency order). Evicts raw `imageBytes` references on older items while
 * preserving metadata and any persisted disk `imageFile` path.
 *
 * @param {Array<object>} items
 * @param {object} [options]
 * @param {number} [options.maxMemoryImageBytes=MAX_MEMORY_IMAGE_BYTES]
 * @returns {Array<object>}
 */
export function enforceImageMemoryBudget(
    items = [],
    {maxMemoryImageBytes = MAX_MEMORY_IMAGE_BYTES} = {}
) {
    if (!Array.isArray(items) || items.length === 0)
        return [];

    const budget = Number.isFinite(maxMemoryImageBytes) && maxMemoryImageBytes >= 0
        ? Math.floor(maxMemoryImageBytes)
        : MAX_MEMORY_IMAGE_BYTES;

    let usedBytes = 0;
    return items.map(item => {
        if (!item || !item.imageBytes)
            return item;
        const size = getItemImageBytesSize(item);
        if (!Number.isFinite(size) || size <= 0 || usedBytes + size > budget)
            return {...item, imageBytes: null};
        usedBytes += size;
        return item;
    });
}

function splitPinnedImagesByLimit(
    pinnedItems,
    {
        maxPinnedImages = MAX_PINNED_IMAGES,
        maxPinnedImageBytes = MAX_PINNED_IMAGE_BYTES,
        protectedId = null,
    } = {}
) {
    const countLimit = Number.isFinite(maxPinnedImages) && maxPinnedImages >= 0
        ? Math.floor(maxPinnedImages)
        : MAX_PINNED_IMAGES;
    const byteLimit = Number.isFinite(maxPinnedImageBytes) && maxPinnedImageBytes >= 0
        ? Math.floor(maxPinnedImageBytes)
        : MAX_PINNED_IMAGE_BYTES;

    const nonImages = [];
    const images = [];
    for (const item of pinnedItems) {
        if (item.kind === 'image')
            images.push(item);
        else
            nonImages.push(item);
    }

    images.sort((a, b) => {
        if (protectedId) {
            if (a.id === protectedId && b.id !== protectedId)
                return -1;
            if (b.id === protectedId && a.id !== protectedId)
                return 1;
        }
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });

    const keptImages = [];
    const overflowImages = [];
    let totalBytes = 0;

    for (const img of images) {
        const size = Number.isFinite(img.byteSize) && img.byteSize > 0
            ? img.byteSize
            : getItemImageBytesSize(img);
        const fitsCount = keptImages.length < countLimit;
        const fitsBytes = totalBytes + size <= byteLimit;
        if (fitsCount && fitsBytes) {
            keptImages.push(img);
            totalBytes += size;
        } else {
            overflowImages.push(img);
        }
    }

    return {
        keptPinned: [...nonImages, ...keptImages],
        overflowImages,
    };
}

/**
 * Deterministic 32-bit FNV-1a hex hash for fast local content deduplication.
 *
 * @param {string|Uint8Array} input
 * @returns {string}
 */
export function computeSimpleHash(input) {
    let hash = 0x811c9dc5;
    if (input instanceof Uint8Array) {
        for (let i = 0; i < input.length; i++) {
            hash ^= input[i];
            hash = Math.imul(hash, 0x01000193);
        }
    } else {
        const str = String(input ?? '');
        for (let i = 0; i < str.length; i++) {
            hash ^= str.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193);
        }
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Adds or promotes a clipboard entry. Deduplicates by `kind + hash` while
 * preserving `pinned` state and enforcing `maxHistory` strictly on unpinned
 * items so pinned snippets are never evicted.
 *
 * @param {Array<object>} items
 * @param {object} candidate
 * @param {object} [options]
 * @param {number} [options.maxHistory=100]
 * @returns {{items: Array<object>, evictedImageFiles: string[]}}
 */
export function addClipItem(
    items = [],
    candidate,
    {
        maxHistory = 100,
        maxPinnedImages = MAX_PINNED_IMAGES,
        maxPinnedImageBytes = MAX_PINNED_IMAGE_BYTES,
        maxMemoryImageBytes = MAX_MEMORY_IMAGE_BYTES,
    } = {}
) {
    if (!candidate || !candidate.hash || !candidate.kind)
        return {items: Array.isArray(items) ? [...items] : [], evictedImageFiles: []};

    const current = Array.isArray(items) ? [...items] : [];
    const limit = Number.isFinite(maxHistory) && maxHistory > 0 ? Math.floor(maxHistory) : 100;
    const now = candidate.updatedAt ?? Date.now();

    const existingIdx = current.findIndex(
        entry => entry.kind === candidate.kind && entry.hash === candidate.hash
    );

    let next;
    if (existingIdx !== -1) {
        const existing = current[existingIdx];
        current.splice(existingIdx, 1);
        next = [{
            ...existing,
            ...candidate,
            id: existing.id,
            pinned: Boolean(existing.pinned),
            createdAt: existing.createdAt,
            updatedAt: now,
        }, ...current];
    } else {
        next = [{
            ...candidate,
            pinned: Boolean(candidate.pinned),
            createdAt: candidate.createdAt ?? now,
            updatedAt: now,
        }, ...current];
    }

    const evictedImageFiles = [];
    const pinnedRaw = [];
    const unpinned = [];

    for (const item of next) {
        if (item.pinned)
            pinnedRaw.push(item);
        else
            unpinned.push(item);
    }

    const {keptPinned, overflowImages} = splitPinnedImagesByLimit(pinnedRaw, {
        maxPinnedImages,
        maxPinnedImageBytes,
    });
    for (const overflow of overflowImages) {
        if (overflow.imageFile)
            evictedImageFiles.push(overflow.imageFile);
    }

    if (unpinned.length > limit) {
        const removed = unpinned.splice(limit);
        for (const r of removed) {
            if (r.imageFile)
                evictedImageFiles.push(r.imageFile);
        }
    }

    const merged = [...keptPinned, ...unpinned].sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned))
            return a.pinned ? -1 : 1;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });

    const budgeted = enforceImageMemoryBudget(merged, {maxMemoryImageBytes});

    return {items: budgeted, evictedImageFiles};
}

/**
 * Toggles the pinned status of an entry by id while enforcing pinned image
 * count and total byte bounds (oldest pinned images are unpinned when over cap).
 *
 * @param {Array<object>} items
 * @param {string} id
 * @param {object} [options]
 * @param {number} [options.maxPinnedImages=MAX_PINNED_IMAGES]
 * @param {number} [options.maxPinnedImageBytes=MAX_PINNED_IMAGE_BYTES]
 * @returns {Array<object>}
 */
export function togglePinItem(
    items = [],
    id,
    {
        maxPinnedImages = MAX_PINNED_IMAGES,
        maxPinnedImageBytes = MAX_PINNED_IMAGE_BYTES,
    } = {}
) {
    let newlyPinnedId = null;
    const toggled = items.map(item => {
        if (item.id !== id)
            return item;
        const nextPinned = !item.pinned;
        if (nextPinned)
            newlyPinnedId = item.id;
        return {...item, pinned: nextPinned};
    });

    const pinnedRaw = [];
    const unpinned = [];
    for (const item of toggled) {
        if (item.pinned)
            pinnedRaw.push(item);
        else
            unpinned.push(item);
    }

    const {keptPinned, overflowImages} = splitPinnedImagesByLimit(pinnedRaw, {
        maxPinnedImages,
        maxPinnedImageBytes,
        protectedId: newlyPinnedId,
    });

    const unpinnedOverflow = overflowImages.map(item => ({...item, pinned: false}));

    return [...keptPinned, ...unpinned, ...unpinnedOverflow].sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned))
            return a.pinned ? -1 : 1;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
}

function computeUtf8ByteLength(text) {
    if (typeof text !== 'string' || text.length === 0)
        return 0;
    if (typeof TextEncoder === 'function')
        return new TextEncoder().encode(text).length;

    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code <= 0x7f) {
            bytes += 1;
        } else if (code <= 0x7ff) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i++;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

/**
 * Returns whether a clipboard item kind supports inline text editing.
 * Image and file entries are non-editable.
 *
 * @param {unknown} kind
 * @returns {boolean}
 */
export function isEditableClipKind(kind) {
    return typeof kind === 'string' && EDITABLE_KINDS.has(kind);
}

/**
 * Updates a text-based clipboard item in place: refreshes its single-line
 * preview via `formatPreviewText`, re-classifies content via
 * `classifyTextContent`, recomputes hash and UTF-8 byte size, and preserves
 * `pinned` and `createdAt`.
 *
 * Rejects empty or whitespace-only edits without mutating or deleting the item.
 * If the edited text collides with another existing item's hash, deduplicates
 * cleanly into a single item and preserves `pinned` if either item was pinned.
 *
 * @param {Array<object>} items
 * @param {string} id
 * @param {string} nextText
 * @param {object} [options]
 * @param {number} [options.now=Date.now()]
 * @returns {{
 *   items: Array<object>,
 *   item: object|null,
 *   updated: boolean,
 *   merged: boolean,
 *   reason: 'updated'|'merged'|'empty'|'not-editable'|'not-found',
 * }}
 */
export function updateClipItemText(items = [], id, nextText, {now = Date.now()} = {}) {
    const current = Array.isArray(items) ? [...items] : [];
    const targetIdx = current.findIndex(entry => entry && entry.id === id);
    if (targetIdx === -1) {
        return {
            items: current,
            item: null,
            updated: false,
            merged: false,
            reason: 'not-found',
        };
    }

    const target = current[targetIdx];
    if (!isEditableClipKind(target.kind)) {
        return {
            items: current,
            item: target,
            updated: false,
            merged: false,
            reason: 'not-editable',
        };
    }

    if (typeof nextText !== 'string' || nextText.trim().length === 0) {
        return {
            items: current,
            item: target,
            updated: false,
            merged: false,
            reason: 'empty',
        };
    }

    const classified = classifyTextContent(nextText);
    const nextHash = computeSimpleHash(nextText);
    const nextPreview = formatPreviewText(nextText);
    const nextByteSize = computeUtf8ByteLength(nextText);
    const timestamp = Number.isFinite(now) ? now : Date.now();

    const duplicateIdx = current.findIndex(
        entry =>
            entry &&
            entry.id !== target.id &&
            entry.kind !== 'image' &&
            entry.hash === nextHash &&
            entry.kind === classified.kind
    );

    const duplicate = duplicateIdx !== -1 ? current[duplicateIdx] : null;
    const mergedPinned = Boolean(target.pinned || duplicate?.pinned);

    const updatedItem = {
        ...target,
        kind: classified.kind,
        text: nextText,
        preview: nextPreview,
        colorValue: classified.colorValue,
        host: classified.host,
        uris: classified.uris,
        byteSize: nextByteSize,
        hash: nextHash,
        pinned: mergedPinned,
        createdAt: target.createdAt,
        updatedAt: timestamp,
    };

    const next = [];
    for (let i = 0; i < current.length; i++) {
        if (i === targetIdx)
            next.push(updatedItem);
        else if (i === duplicateIdx)
            continue;
        else
            next.push(current[i]);
    }

    next.sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned))
            return a.pinned ? -1 : 1;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });

    return {
        items: next,
        item: updatedItem,
        updated: true,
        merged: Boolean(duplicate),
        reason: duplicate ? 'merged' : 'updated',
    };
}

/**
 * Maps a numeric quick-select shortcut digit (`1..9`) to a 0-based list index
 * (`0..8`), returning `-1` for out-of-range digits or empty/shorter lists.
 *
 * @param {number} digit
 * @param {number} itemCount
 * @returns {number}
 */
export function resolveQuickSelectIndex(digit, itemCount) {
    if (!Number.isInteger(digit) || digit < 1 || digit > 9)
        return -1;
    if (!Number.isInteger(itemCount) || itemCount <= 0)
        return -1;
    const index = digit - 1;
    return index < itemCount ? index : -1;
}

/**
 * Removes an entry by id and returns any associated image file to delete.
 *
 * @param {Array<object>} items
 * @param {string} id
 * @returns {{items: Array<object>, removedImageFile: string|null}}
 */
export function removeClipItem(items = [], id) {
    let removedImageFile = null;
    const next = [];
    for (const item of items) {
        if (item.id === id) {
            removedImageFile = item.imageFile ?? null;
            continue;
        }
        next.push(item);
    }
    return {items: next, removedImageFile};
}

/**
 * Removes all unpinned items while preserving pinned snippets.
 *
 * @param {Array<object>} items
 * @returns {{items: Array<object>, removedImageFiles: string[]}}
 */
export function clearUnpinnedItems(items = []) {
    const kept = [];
    const removedImageFiles = [];
    for (const item of items) {
        if (item.pinned) {
            kept.push(item);
        } else if (item.imageFile) {
            removedImageFiles.push(item.imageFile);
        }
    }
    return {items: kept, removedImageFiles};
}

const searchHaystackCache = new WeakMap();
const serializedItemCache = new WeakMap();

/**
 * Returns the cached lowercase search haystack for a clipboard item,
 * recomputing only when relevant item fields change.
 *
 * @param {object} item
 * @returns {string}
 */
function getSearchHaystack(item) {
    if (!item || typeof item !== 'object')
        return '';

    const uris = Array.isArray(item.uris) ? item.uris : null;
    const urisLength = uris ? uris.length : -1;
    const cached = searchHaystackCache.get(item);
    if (
        cached &&
        cached.text === item.text &&
        cached.preview === item.preview &&
        cached.host === item.host &&
        cached.colorValue === item.colorValue &&
        cached.uris === uris &&
        cached.urisLength === urisLength
    ) {
        return cached.haystack;
    }

    const haystack = [
        item.text,
        item.preview,
        item.host,
        item.colorValue,
        uris ? uris.join(' ') : '',
    ].filter(Boolean).join(' ').toLowerCase();

    searchHaystackCache.set(item, {
        text: item.text,
        preview: item.preview,
        host: item.host,
        colorValue: item.colorValue,
        uris,
        urisLength,
        haystack,
    });

    return haystack;
}

/**
 * Filters and sorts items by active tab and search query.
 *
 * @param {Array<object>} items
 * @param {object} [options]
 * @param {string} [options.query='']
 * @param {'all'|'pinned'|'images'|'links'|'colors'|'files'|'code'} [options.tab='all']
 * @returns {Array<object>}
 */
export function filterClipItems(items = [], {query = '', tab = 'all'} = {}) {
    if (!Array.isArray(items) || items.length === 0)
        return [];

    const safeTab = VALID_TABS.has(tab) ? tab : 'all';
    const q = typeof query === 'string' ? query.trim().toLowerCase() : '';

    return items.filter(item => {
        if (!item || typeof item !== 'object')
            return false;
        if (safeTab === 'pinned' && !item.pinned)
            return false;
        if (safeTab === 'images' && item.kind !== 'image')
            return false;
        if (safeTab === 'links' && item.kind !== 'url')
            return false;
        if (safeTab === 'colors' && item.kind !== 'color')
            return false;
        if (safeTab === 'files' && item.kind !== 'files')
            return false;
        if (safeTab === 'code' && item.kind !== 'code')
            return false;

        if (!q)
            return true;

        return getSearchHaystack(item).includes(q);
    });
}

/**
 * Stateful incremental filter cache for Clip palette search.
 * Reuses the previous filtered subset whenever the items array reference and
 * active tab are unchanged and the new query narrows the previous query.
 */
export class ClipSearchCache {
    constructor() {
        this._lastItems = null;
        this._lastTab = null;
        this._lastQuery = null;
        this._lastFiltered = null;
    }

    /**
     * Filters `items` with incremental narrowing and exact-match reuse.
     *
     * @param {Array<object>} items
     * @param {object} [options]
     * @param {string} [options.query='']
     * @param {'all'|'pinned'|'images'|'links'|'colors'|'files'|'code'} [options.tab='all']
     * @returns {Array<object>}
     */
    filter(items = [], {query = '', tab = 'all'} = {}) {
        const safeItems = Array.isArray(items) ? items : [];
        const safeTab = VALID_TABS.has(tab) ? tab : 'all';
        const q = typeof query === 'string' ? query.trim().toLowerCase() : '';

        if (safeItems === this._lastItems && safeTab === this._lastTab) {
            if (q === this._lastQuery && this._lastFiltered !== null)
                return this._lastFiltered;

            if (
                this._lastFiltered !== null &&
                this._lastQuery !== null &&
                q.includes(this._lastQuery)
            ) {
                const narrowed = filterClipItems(this._lastFiltered, {query: q, tab: safeTab});
                this._lastQuery = q;
                this._lastFiltered = narrowed;
                return narrowed;
            }
        }

        const filtered = filterClipItems(safeItems, {query: q, tab: safeTab});
        this._lastItems = safeItems;
        this._lastTab = safeTab;
        this._lastQuery = q;
        this._lastFiltered = filtered;
        return filtered;
    }

    reset() {
        this._lastItems = null;
        this._lastTab = null;
        this._lastQuery = null;
        this._lastFiltered = null;
    }
}

/**
 * Returns the appropriate empty-state label for the Clip palette:
 * "No matching entries" when a search query or non-"all" filter tab is active,
 * and "No clipboard entries yet" only when truly empty with no search/filter.
 *
 * @param {object} [options]
 * @param {string} [options.query='']
 * @param {string} [options.tab='all']
 * @returns {string}
 */
export function resolveEmptyStateMessage({query = '', tab = 'all'} = {}) {
    const hasQuery = typeof query === 'string' && query.trim().length > 0;
    const hasFilter = typeof tab === 'string' && tab.length > 0 && tab !== 'all';
    return (hasQuery || hasFilter) ? 'No matching entries' : 'No clipboard entries yet';
}

const EMPTY_STATE_TAB_DETAILS = Object.freeze({
    pinned: Object.freeze({
        iconName: 'view-pin-symbolic',
        subtitle: 'Press Ctrl+P or click the pin icon on any entry to keep it here.',
    }),
    images: Object.freeze({
        iconName: 'image-x-generic-symbolic',
        subtitle: 'Copy an image or screenshot to see it under Images.',
    }),
    links: Object.freeze({
        iconName: 'web-browser-symbolic',
        subtitle: 'Copy a web address to see it under Links.',
    }),
    colors: Object.freeze({
        iconName: 'color-select-symbolic',
        subtitle: 'Copy a hex or RGB color value to see it under Colors.',
    }),
    files: Object.freeze({
        iconName: 'folder-documents-symbolic',
        subtitle: 'Copy local files from your file manager to see them under Files.',
    }),
    code: Object.freeze({
        iconName: 'utilities-terminal-symbolic',
        subtitle: 'Copy a code snippet to see it under Code.',
    }),
});

/**
 * Returns icon, primary title, and actionable subtitle for the Clip palette
 * empty state. Keeps `title` aligned with `resolveEmptyStateMessage()`.
 *
 * @param {object} [options]
 * @param {string} [options.query='']
 * @param {string} [options.tab='all']
 * @param {boolean} [options.incognito=false]
 * @returns {{iconName: string, title: string, subtitle: string}}
 */
export function resolveEmptyStateDetails({query = '', tab = 'all', incognito = false} = {}) {
    const title = resolveEmptyStateMessage({query, tab});
    const hasQuery = typeof query === 'string' && query.trim().length > 0;
    const safeTab = VALID_TABS.has(tab) ? tab : 'all';

    if (hasQuery) {
        return {
            iconName: 'edit-find-symbolic',
            title,
            subtitle: safeTab !== 'all'
                ? 'Try a different search term or switch back to the All filter.'
                : 'Try a different search term or clear the search box.',
        };
    }

    if (safeTab !== 'all') {
        const detail = EMPTY_STATE_TAB_DETAILS[safeTab];
        return {
            iconName: detail?.iconName ?? 'edit-paste-symbolic',
            title,
            subtitle: detail?.subtitle ?? 'Switch back to All to browse your clipboard history.',
        };
    }

    return {
        iconName: 'edit-paste-symbolic',
        title,
        subtitle: incognito
            ? 'Incognito mode is active. Turn it off to start recording new copies.'
            : 'Copy text, links, colors, files, or images to see them here.',
    };
}

/**
 * Computes the next keyboard-focused filter tab index with wrap-around support.
 *
 * @param {number} currentIndex
 * @param {number} count
 * @param {'next'|'prev'|'first'|'last'} direction
 * @returns {number}
 */
export function resolveNextTabIndex(currentIndex, count, direction) {
    if (!Number.isInteger(count) || count <= 0)
        return -1;

    if (direction === 'first')
        return 0;
    if (direction === 'last')
        return count - 1;

    const base = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < count
        ? currentIndex
        : 0;

    if (direction === 'prev')
        return (base - 1 + count) % count;
    return (base + 1) % count;
}

/**
 * Identifies unreferenced image files (`.png`, `.jpg`, `.jpeg`, `.webp`) on
 * disk that are no longer referenced by any entry in `items`. Ignores
 * non-image files and unsafe path tokens.
 *
 * @param {string[]} diskFilenames
 * @param {Array<object>} items
 * @returns {string[]}
 */
export function findOrphanImageFiles(diskFilenames = [], items = []) {
    if (!Array.isArray(diskFilenames) || diskFilenames.length === 0)
        return [];

    const referenced = new Set();
    if (Array.isArray(items)) {
        for (const item of items) {
            if (typeof item?.imageFile === 'string' && item.imageFile)
                referenced.add(item.imageFile);
        }
    }

    const orphans = [];
    for (const name of diskFilenames) {
        if (typeof name !== 'string' || !inferImageMimeFromFilename(name))
            continue;
        if (name.includes('/') || name.includes('..') || name.includes('\0'))
            continue;
        if (!referenced.has(name))
            orphans.push(name);
    }

    return orphans.sort();
}

/**
 * Serializes history entries to a versioned JSON string, caching per-entry
 * JSON fragments in a WeakMap so unchanged items are not re-serialized.
 *
 * @param {Array<object>} items
 * @returns {string}
 */
export function serializeHistory(items = []) {
    if (!Array.isArray(items) || items.length === 0)
        return '{"version":1,"items":[]}';

    const parts = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item !== null && typeof item === 'object') {
            let serialized = serializedItemCache.get(item);
            if (serialized === undefined) {
                const raw = JSON.stringify(item);
                serialized = raw === undefined ? 'null' : raw;
                serializedItemCache.set(item, serialized);
            }
            parts[i] = serialized;
        } else {
            const raw = JSON.stringify(item);
            parts[i] = raw === undefined ? 'null' : raw;
        }
    }

    return `{"version":1,"items":[${parts.join(',')}]}`;
}

/**
 * Safely parses and validates persisted history JSON. Returns an empty array
 * on malformed, oversized, or corrupted files. Re-validates `colorValue`
 * strictly via `parseColorLiteral()` and enforces item and field bounds.
 *
 * @param {string|null|undefined} rawJson
 * @param {object} [options]
 * @param {number} [options.maxItems=MAX_DESERIALIZED_ITEMS]
 * @param {number} [options.maxTextLength=MAX_DESERIALIZED_TEXT_LENGTH]
 * @param {number} [options.maxRawBytes=MAX_DESERIALIZED_RAW_BYTES]
 * @returns {Array<object>}
 */
export function deserializeHistory(
    rawJson,
    {
        maxItems = MAX_DESERIALIZED_ITEMS,
        maxTextLength = MAX_DESERIALIZED_TEXT_LENGTH,
        maxRawBytes = MAX_DESERIALIZED_RAW_BYTES,
        maxPinnedImages = MAX_PINNED_IMAGES,
        maxPinnedImageBytes = MAX_PINNED_IMAGE_BYTES,
    } = {}
) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return [];

    const rawLimit = Number.isFinite(maxRawBytes) && maxRawBytes > 0
        ? Math.floor(maxRawBytes)
        : MAX_DESERIALIZED_RAW_BYTES;
    if (rawJson.length > rawLimit)
        return [];

    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return [];
    }

    const list = Array.isArray(parsed) ? parsed : parsed?.items;
    if (!Array.isArray(list))
        return [];

    const itemLimit = Number.isFinite(maxItems) && maxItems > 0
        ? Math.floor(maxItems)
        : MAX_DESERIALIZED_ITEMS;
    const textLimit = Number.isFinite(maxTextLength) && maxTextLength > 0
        ? Math.floor(maxTextLength)
        : MAX_DESERIALIZED_TEXT_LENGTH;

    const valid = [];
    for (const entry of list) {
        if (valid.length >= itemLimit)
            break;
        if (!entry || typeof entry !== 'object')
            continue;
        if (typeof entry.id !== 'string' || !entry.id || entry.id.length > 256)
            continue;
        if (!VALID_KINDS.has(entry.kind))
            continue;
        if (typeof entry.hash !== 'string' || !entry.hash || entry.hash.length > 256)
            continue;

        const text = typeof entry.text === 'string'
            ? (entry.text.length > textLimit ? entry.text.slice(0, textLimit) : entry.text)
            : '';
        const preview = typeof entry.preview === 'string'
            ? (entry.preview.length > MAX_DESERIALIZED_PREVIEW_LENGTH
                ? entry.preview.slice(0, MAX_DESERIALIZED_PREVIEW_LENGTH)
                : entry.preview)
            : '';
        const colorValue = typeof entry.colorValue === 'string'
            ? parseColorLiteral(entry.colorValue.trim())
            : null;
        const host = typeof entry.host === 'string'
            ? entry.host.slice(0, 255)
            : null;
        const uris = Array.isArray(entry.uris)
            ? entry.uris
                .filter(u => typeof u === 'string' && u.length > 0 && u.length <= MAX_DESERIALIZED_URI_LENGTH)
                .slice(0, MAX_DESERIALIZED_URIS)
            : [];

        const imageFile = typeof entry.imageFile === 'string' &&
            !entry.imageFile.includes('..') &&
            !entry.imageFile.includes('/') &&
            !entry.imageFile.includes('\0')
            ? entry.imageFile
            : null;
        const imageMime = entry.kind === 'image'
            ? resolveImageMime(entry.imageMime, imageFile)
            : null;

        valid.push({
            id: entry.id,
            kind: entry.kind,
            text,
            preview,
            colorValue,
            host,
            imageFile,
            imageMime,
            imageWidth: Number.isFinite(entry.imageWidth) ? entry.imageWidth : 0,
            imageHeight: Number.isFinite(entry.imageHeight) ? entry.imageHeight : 0,
            uris,
            pinned: Boolean(entry.pinned),
            createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : 0,
            updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
            byteSize: Number.isFinite(entry.byteSize) ? entry.byteSize : 0,
            hash: entry.hash,
        });
    }

    const pinnedRaw = [];
    const unpinned = [];
    for (const item of valid) {
        if (item.pinned)
            pinnedRaw.push(item);
        else
            unpinned.push(item);
    }

    const {keptPinned, overflowImages} = splitPinnedImagesByLimit(pinnedRaw, {
        maxPinnedImages,
        maxPinnedImageBytes,
    });
    const demotedOverflow = overflowImages.map(item => ({...item, pinned: false}));
    return [...keptPinned, ...unpinned, ...demotedOverflow];
}
