/**
 * extensions/shelf/logic/shelfItemLogic.js
 *
 * Pure, GI/UI/service-free validation, URI parsing, MIME icon classification,
 * and item construction for Nomon Shelf. Strictly offline: zero network calls
 * or remote previews.
 */

export const ITEM_KINDS = Object.freeze({
    FILE: 'file',
    TEXT: 'text',
    IMAGE: 'image',
});

export const SUPPORTED_IMAGE_MIMES = Object.freeze([
    'image/png',
    'image/jpeg',
]);

export const MIN_SLOTS = 3;
export const MAX_SLOTS = 8;
export const DEFAULT_SLOTS = 5;

export const OVERFLOW_POLICIES = Object.freeze({
    FIFO: 'fifo',
    REJECT: 'reject',
});

export const MAX_TEXT_PREVIEW_LENGTH = 48;
export const MAX_TEXT_BYTES = 256 * 1024;
export const MAX_LABEL_INPUT_LENGTH = 4096;
export const MAX_FILE_URI_LENGTH = 8192;
export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_CACHE_BYTES = 50 * 1024 * 1024;
export const IMAGE_FILE_REGEX = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg)$/;

const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/=\s]+$/;
const UNSAFE_URI_CHARS_REGEX = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
const UNSAFE_PREVIEW_CHARS_REGEX = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g;
const PNG_MAGIC = Object.freeze([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const textEncoder = new TextEncoder();

const IMAGE_EXTENSIONS = new Set([
    'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif', 'heic', 'ico', 'tiff', 'tif',
]);
const AUDIO_EXTENSIONS = new Set([
    'mp3', 'flac', 'ogg', 'opus', 'wav', 'm4a', 'aac', 'wma',
]);
const VIDEO_EXTENSIONS = new Set([
    'mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'flv', 'wmv',
]);
const ARCHIVE_EXTENSIONS = new Set([
    'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'deb', 'rpm',
]);
const CODE_EXTENSIONS = new Set([
    'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rs', 'go', 'c', 'h', 'cpp', 'hpp',
    'java', 'kt', 'sh', 'bash', 'zsh', 'json', 'yaml', 'yml', 'toml', 'xml', 'html', 'css',
]);
const DOCUMENT_EXTENSIONS = new Set([
    'md', 'txt', 'rst', 'org', 'rtf', 'doc', 'docx', 'odt', 'csv', 'tsv',
]);

/**
 * Safely decodes a percent-encoded URI path component without throwing on
 * malformed sequences.
 *
 * @param {string} encoded
 * @returns {string|null}
 */
export function safeDecodeUriPath(encoded) {
    if (typeof encoded !== 'string')
        return null;
    try {
        return decodeURIComponent(encoded);
    } catch {
        return null;
    }
}

/**
 * Validates and normalizes a local `file://` URI without performing any I/O
 * or network calls. Rejects non-`file://` schemes, remote hosts, null bytes,
 * and malformed percent-encoding.
 *
 * @param {string} rawUri
 * @returns {{valid: true, uri: string, path: string, displayName: string} | {valid: false, reason: string}}
 */
export function validateFileUri(rawUri) {
    if (typeof rawUri !== 'string')
        return {valid: false, reason: 'invalid-type'};

    if (rawUri.length > MAX_FILE_URI_LENGTH)
        return {valid: false, reason: 'uri-too-long'};

    const trimmed = rawUri.trim();
    if (!trimmed)
        return {valid: false, reason: 'empty'};

    if (UNSAFE_URI_CHARS_REGEX.test(trimmed))
        return {valid: false, reason: 'unsafe-characters'};

    if (!trimmed.toLowerCase().startsWith('file://'))
        return {valid: false, reason: 'unsupported-scheme'};

    const afterScheme = trimmed.slice(7);
    let rawPath;
    if (afterScheme.startsWith('/')) {
        rawPath = afterScheme;
    } else if (afterScheme.toLowerCase().startsWith('localhost/')) {
        rawPath = afterScheme.slice(9);
    } else {
        return {valid: false, reason: 'non-local-host'};
    }

    // Strip any query/fragment suffixes if present
    const cleanEncoded = rawPath.split(/[?#]/, 1)[0];
    const decoded = safeDecodeUriPath(cleanEncoded);
    if (decoded === null || !decoded.startsWith('/'))
        return {valid: false, reason: 'malformed-encoding'};

    if (UNSAFE_URI_CHARS_REGEX.test(decoded))
        return {valid: false, reason: 'unsafe-characters'};

    const rawSegments = decoded.split('/');
    if (rawSegments.some(seg => seg === '..'))
        return {valid: false, reason: 'path-traversal'};

    // Normalize trailing slashes (except root '/')
    const normalizedPath = decoded.length > 1
        ? decoded.replace(/\/+$/, '') || '/'
        : '/';

    const segments = normalizedPath.split('/').filter(Boolean);
    const displayName = segments.length > 0 ? segments[segments.length - 1] : '/';
    const canonicalUri = `file://${encodeURI(normalizedPath).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;

    return {
        valid: true,
        uri: canonicalUri,
        path: normalizedPath,
        displayName,
    };
}

/**
 * Parses a standard `text/uri-list` payload into validated local `file://`
 * entries. Comment lines starting with `#` and blank lines are ignored.
 *
 * @param {string} rawUriList
 * @returns {Array<{uri: string, path: string, displayName: string}>}
 */
export function parseUriList(rawUriList) {
    if (typeof rawUriList !== 'string' || !rawUriList.trim())
        return [];

    const results = [];
    const seen = new Set();
    const lines = rawUriList.split(/\r?\n/);

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#'))
            continue;
        const parsed = validateFileUri(line);
        if (!parsed.valid || seen.has(parsed.uri))
            continue;
        seen.add(parsed.uri);
        results.push({
            uri: parsed.uri,
            path: parsed.path,
            displayName: parsed.displayName,
        });
    }

    return results;
}

/**
 * Maps a filename and directory flag to a standard Freedesktop symbolic icon name.
 *
 * @param {string} filename
 * @param {boolean} [isDirectory=false]
 * @returns {string}
 */
export function classifyFileIcon(filename, isDirectory = false) {
    if (isDirectory)
        return 'folder-symbolic';

    if (typeof filename !== 'string' || !filename)
        return 'text-x-generic-symbolic';

    const dotIdx = filename.lastIndexOf('.');
    if (dotIdx <= 0 || dotIdx === filename.length - 1)
        return 'text-x-generic-symbolic';

    const ext = filename.slice(dotIdx + 1).toLowerCase();
    if (ext === 'pdf')
        return 'application-pdf-symbolic';
    if (IMAGE_EXTENSIONS.has(ext))
        return 'image-x-generic-symbolic';
    if (AUDIO_EXTENSIONS.has(ext))
        return 'audio-x-generic-symbolic';
    if (VIDEO_EXTENSIONS.has(ext))
        return 'video-x-generic-symbolic';
    if (ARCHIVE_EXTENSIONS.has(ext))
        return 'package-x-generic-symbolic';
    if (CODE_EXTENSIONS.has(ext))
        return 'text-x-script-symbolic';
    if (DOCUMENT_EXTENSIONS.has(ext))
        return 'x-office-document-symbolic';

    return 'text-x-generic-symbolic';
}

/**
 * Syntactically checks whether a trimmed text snippet is an HTTP(S) link.
 * Purely local string inspection — zero network calls or previews.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isLinkText(text) {
    if (typeof text !== 'string')
        return false;
    const trimmed = text.trim();
    if (!trimmed || /\s/.test(trimmed))
        return false;
    return /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed);
}

/**
 * Produces a concise single-line preview label for text or links.
 *
 * @param {string} text
 * @param {number} [maxLen=MAX_TEXT_PREVIEW_LENGTH]
 * @returns {string}
 */
export function buildTextPreview(text, maxLen = MAX_TEXT_PREVIEW_LENGTH) {
    if (typeof text !== 'string')
        return '';

    const bounded = text.length > MAX_LABEL_INPUT_LENGTH
        ? text.slice(0, MAX_LABEL_INPUT_LENGTH)
        : text;
    const collapsed = bounded
        .replace(/\s+/g, ' ')
        .replace(UNSAFE_PREVIEW_CHARS_REGEX, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!collapsed)
        return '';

    const cap = Number.isFinite(maxLen) && maxLen >= 8 ? Math.floor(maxLen) : MAX_TEXT_PREVIEW_LENGTH;
    if (collapsed.length <= cap)
        return collapsed;

    return `${collapsed.slice(0, cap - 1).trimEnd()}\u2026`;
}

/**
 * Validates Base64 image input BEFORE calling GLib.base64_decode() to prevent
 * oversized payload DoS and malformed characters.
 *
 * @param {string} mimeType
 * @param {string} base64Data
 * @param {number} [maxBytes=DEFAULT_MAX_IMAGE_BYTES]
 * @returns {{valid: true, mimeType: string, extension: string, trimmed: string} | {valid: false, reason: string}}
 */
export function validateBase64ImageInput(mimeType, base64Data, maxBytes = DEFAULT_MAX_IMAGE_BYTES) {
    const normalizedMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
    if (!SUPPORTED_IMAGE_MIMES.includes(normalizedMime))
        return {valid: false, reason: 'unsupported-mime'};

    if (typeof base64Data !== 'string')
        return {valid: false, reason: 'empty-image'};

    const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_IMAGE_BYTES;
    const maxEncodedLength = Math.ceil(limit / 3) * 4 + 1024;
    if (base64Data.length > maxEncodedLength)
        return {valid: false, reason: 'image-too-large'};

    const trimmed = base64Data.trim();
    if (!trimmed)
        return {valid: false, reason: 'empty-image'};

    if (!STRICT_BASE64_REGEX.test(trimmed))
        return {valid: false, reason: 'invalid-base64'};

    return {
        valid: true,
        mimeType: normalizedMime,
        extension: normalizedMime === 'image/jpeg' ? 'jpg' : 'png',
        trimmed,
    };
}

/**
 * Verifies decoded image bytes match the expected PNG or JPEG file signature.
 *
 * @param {string} mimeType
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function verifyImageMagicBytes(mimeType, bytes) {
    if (!bytes || typeof bytes.length !== 'number')
        return false;

    const normalizedMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
    if (normalizedMime === 'image/png') {
        if (bytes.length < PNG_MAGIC.length)
            return false;
        for (let i = 0; i < PNG_MAGIC.length; i++) {
            if (bytes[i] !== PNG_MAGIC[i])
                return false;
        }
        return true;
    }

    if (normalizedMime === 'image/jpeg') {
        return bytes.length >= 3 &&
            bytes[0] === 0xFF &&
            bytes[1] === 0xD8 &&
            bytes[2] === 0xFF;
    }

    return false;
}

/**
 * Validates an image payload's MIME type and byte size against the configured
 * offline cache bound.
 *
 * @param {object} params
 * @param {string} params.mimeType
 * @param {number} params.byteLength
 * @param {number} [params.maxBytes=DEFAULT_MAX_IMAGE_BYTES]
 * @returns {{valid: true, mimeType: string, extension: string} | {valid: false, reason: string}}
 */
export function validateImagePayload({
    mimeType,
    byteLength,
    maxBytes = DEFAULT_MAX_IMAGE_BYTES,
} = {}) {
    const normalizedMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
    if (!SUPPORTED_IMAGE_MIMES.includes(normalizedMime))
        return {valid: false, reason: 'unsupported-mime'};

    if (typeof byteLength !== 'number' || !Number.isFinite(byteLength) || byteLength <= 0)
        return {valid: false, reason: 'empty-image'};

    const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_IMAGE_BYTES;
    if (byteLength > limit)
        return {valid: false, reason: 'image-too-large'};

    return {
        valid: true,
        mimeType: normalizedMime,
        extension: normalizedMime === 'image/jpeg' ? 'jpg' : 'png',
    };
}

/**
 * Formats a byte size into a concise human-readable label (e.g. "24 KB", "1.4 MB").
 *
 * @param {number} bytes
 * @returns {string}
 */
export function formatByteSize(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0)
        return '0 B';
    if (bytes < 1024)
        return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024)
        return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Normalizes and builds a validated shelf item object for file, text, or image.
 *
 * @param {object} input
 * @param {object} [options]
 * @param {string} [options.id]
 * @param {number} [options.now]
 * @param {number} [options.maxImageBytes]
 * @returns {{ok: true, item: object} | {ok: false, reason: string}}
 */
export function createShelfItem(input, {
    id = null,
    now = Date.now(),
    maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
} = {}) {
    if (!input || typeof input !== 'object')
        return {ok: false, reason: 'invalid-input'};

    const itemId = typeof id === 'string' && id.trim()
        ? id.trim()
        : `shelf-${Math.round(now)}-${Math.random().toString(36).slice(2, 8)}`;
    const createdAt = Number.isFinite(now) ? Math.round(now) : Date.now();
    const pinned = Boolean(input.pinned);

    if (input.kind === ITEM_KINDS.FILE) {
        const validated = validateFileUri(input.uri);
        if (!validated.valid)
            return {ok: false, reason: validated.reason};

        const isDirectory = Boolean(input.isDirectory);
        const iconName = typeof input.iconName === 'string' && input.iconName.trim()
            ? input.iconName.trim()
            : classifyFileIcon(validated.displayName, isDirectory);

        return {
            ok: true,
            item: {
                id: itemId,
                kind: ITEM_KINDS.FILE,
                label: validated.displayName,
                subtitle: isDirectory ? 'Folder' : 'File',
                iconName,
                createdAt,
                pinned,
                uri: validated.uri,
                path: validated.path,
                isDirectory,
                missing: Boolean(input.missing),
            },
        };
    }

    if (input.kind === ITEM_KINDS.TEXT) {
        if (typeof input.text !== 'string')
            return {ok: false, reason: 'invalid-text'};

        if (input.text.includes('\0'))
            return {ok: false, reason: 'unsafe-characters'};

        if (input.text.length > MAX_TEXT_BYTES)
            return {ok: false, reason: 'text-too-large'};

        if (textEncoder.encode(input.text).length > MAX_TEXT_BYTES)
            return {ok: false, reason: 'text-too-large'};

        const trimmed = input.text.trim();
        if (!trimmed)
            return {ok: false, reason: 'empty-text'};

        const link = isLinkText(trimmed);
        return {
            ok: true,
            item: {
                id: itemId,
                kind: ITEM_KINDS.TEXT,
                label: buildTextPreview(trimmed),
                subtitle: link ? 'Link' : 'Text',
                iconName: link ? 'web-browser-symbolic' : 'text-x-generic-symbolic',
                createdAt,
                pinned,
                text: input.text,
                isLink: link,
            },
        };
    }

    if (input.kind === ITEM_KINDS.IMAGE) {
        const validation = validateImagePayload({
            mimeType: input.mimeType,
            byteLength: input.byteLength,
            maxBytes: maxImageBytes,
        });
        if (!validation.valid)
            return {ok: false, reason: validation.reason};

        const imageFile = typeof input.imageFile === 'string' ? input.imageFile.trim() : '';
        if (!IMAGE_FILE_REGEX.test(imageFile))
            return {ok: false, reason: 'invalid-image-file'};

        const boundedLabel = typeof input.label === 'string'
            ? input.label.slice(0, MAX_LABEL_INPUT_LENGTH).trim()
            : '';
        const sanitizedLabel = boundedLabel ? buildTextPreview(boundedLabel, 32) : '';
        const rawLabel = sanitizedLabel || `Image.${validation.extension}`;

        return {
            ok: true,
            item: {
                id: itemId,
                kind: ITEM_KINDS.IMAGE,
                label: rawLabel,
                subtitle: `${validation.extension.toUpperCase()} \u00b7 ${formatByteSize(input.byteLength)}`,
                iconName: 'image-x-generic-symbolic',
                createdAt,
                pinned,
                mimeType: validation.mimeType,
                imageFile,
                byteLength: Math.round(input.byteLength),
            },
        };
    }

    return {ok: false, reason: 'unsupported-kind'};
}
