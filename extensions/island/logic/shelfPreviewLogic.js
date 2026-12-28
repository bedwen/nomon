/**
 * extensions/island/logic/shelfPreviewLogic.js
 *
 * Pure, GI-free classification, validation, formatting, and geometry helpers
 * for Nomon Shelf thumbnails, 2-line slot text preview cards, and the
 * non-focus-stealing quick-preview popover inside Nomon Island.
 */

export const SHELF_PREVIEW_KINDS = Object.freeze({
    IMAGE_CACHE: 'image-cache',
    IMAGE_FILE: 'image-file',
    TEXT: 'text',
    ICON: 'icon',
});

export const SUPPORTED_RASTER_EXTENSIONS = Object.freeze([
    'png',
    'jpg',
    'jpeg',
    'webp',
]);

export const SUPPORTED_RASTER_MIMES = Object.freeze([
    'image/png',
    'image/jpeg',
    'image/webp',
]);

export const DEFAULT_MAX_THUMBNAIL_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_THUMBNAIL_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB hard ceiling
export const DEFAULT_SLOT_THUMB_SIZE = 72;
export const DEFAULT_POPOVER_PREVIEW_SIZE = 240;
export const DEFAULT_MAX_CACHE_ENTRIES = 32;

export const QUICK_PREVIEW_DELAY_MS = 280;
export const QUICK_PREVIEW_GAP_PX = 8;
export const QUICK_PREVIEW_MARGIN_PX = 10;

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const BIDI_CONTROL_RE = /[\u202a-\u202e\u2066-\u2069]/;
const INLINE_CONTROL_STRIP_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;
const SHELF_IMAGE_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:png|jpg|jpeg|webp)$/i;
const REMOTE_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const SUPPORTED_EXT_SET = new Set(SUPPORTED_RASTER_EXTENSIONS);

/**
 * Extracts the lowercase file extension (without leading dot) from a filename
 * or path, or returns an empty string when absent.
 *
 * @param {unknown} pathOrName
 * @returns {string}
 */
export function extractFileExtension(pathOrName) {
    if (typeof pathOrName !== 'string')
        return '';
    const trimmed = pathOrName.trim();
    if (!trimmed)
        return '';
    const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    const base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
    const lastDot = base.lastIndexOf('.');
    if (lastDot <= 0 || lastDot >= base.length - 1)
        return '';
    return base.slice(lastDot + 1).toLowerCase();
}

/**
 * Returns true if the given filename or path has a supported raster image
 * extension (PNG, JPEG, or WebP).
 *
 * @param {unknown} pathOrName
 * @returns {boolean}
 */
export function hasSupportedRasterExtension(pathOrName) {
    const ext = extractFileExtension(pathOrName);
    return SUPPORTED_EXT_SET.has(ext);
}

/**
 * Validates a cached shelf image filename (`item.imageFile`) strictly,
 * rejecting slashes, backslashes, path traversal, control characters, and
 * unsupported extensions.
 *
 * @param {unknown} filename
 * @returns {boolean}
 */
export function isSafeCachedImageFilename(filename) {
    if (typeof filename !== 'string')
        return false;
    const trimmed = filename.trim();
    if (!trimmed || trimmed !== filename)
        return false;
    if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..'))
        return false;
    if (CONTROL_CHAR_RE.test(trimmed) || BIDI_CONTROL_RE.test(trimmed))
        return false;
    return SHELF_IMAGE_FILE_RE.test(trimmed);
}

/**
 * Validates a local raster image file path (`item.path`), rejecting relative
 * paths, remote URLs, path traversal segments, control characters, and
 * unsupported extensions.
 *
 * @param {unknown} filePath
 * @returns {boolean}
 */
export function isSafeLocalImagePath(filePath) {
    if (typeof filePath !== 'string')
        return false;
    const trimmed = filePath.trim();
    if (!trimmed || !trimmed.startsWith('/'))
        return false;
    if (REMOTE_SCHEME_RE.test(trimmed))
        return false;
    if (CONTROL_CHAR_RE.test(trimmed) || BIDI_CONTROL_RE.test(trimmed))
        return false;
    const segments = trimmed.split('/');
    for (const seg of segments) {
        if (seg === '..' || seg === '.')
            return false;
    }
    return hasSupportedRasterExtension(trimmed);
}

/**
 * Validates that a file size in bytes is strictly positive and within the
 * configured upper bound (clamped to MAX_THUMBNAIL_FILE_BYTES).
 *
 * @param {unknown} byteLength
 * @param {number} [maxBytes=DEFAULT_MAX_THUMBNAIL_FILE_BYTES]
 * @returns {boolean}
 */
export function isValidThumbnailFileSize(byteLength, maxBytes = DEFAULT_MAX_THUMBNAIL_FILE_BYTES) {
    if (typeof byteLength !== 'number' || !Number.isFinite(byteLength) || byteLength <= 0)
        return false;
    const limit = typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
        ? Math.min(Math.floor(maxBytes), MAX_THUMBNAIL_FILE_BYTES)
        : DEFAULT_MAX_THUMBNAIL_FILE_BYTES;
    return byteLength <= limit;
}

/**
 * Validates that a byte buffer begins with a supported shelf raster image
 * signature (PNG, JPEG, or WebP). Rejects SVG, HTML, GIF, plain text, and
 * truncated buffers.
 *
 * @param {Uint8Array|number[]|null|undefined} bytes
 * @returns {boolean}
 */
export function hasValidShelfImageMagicBytes(bytes) {
    if (!bytes || typeof bytes.length !== 'number' || bytes.length < 3)
        return false;

    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
        return true;

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (bytes.length >= 8 &&
        bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
        bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a)
        return true;

    // WebP: RIFF....WEBP
    if (bytes.length >= 12 &&
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50)
        return true;

    return false;
}

/**
 * Resolves the fallback symbolic icon name for a shelf item.
 *
 * @param {object|null|undefined} item
 * @returns {string}
 */
export function resolveShelfFallbackIcon(item) {
    if (!item || typeof item !== 'object')
        return 'list-add-symbolic';
    if (item.missing)
        return 'dialog-warning-symbolic';
    if (typeof item.iconName === 'string' && item.iconName.trim())
        return item.iconName.trim();
    const kind = item.kind ?? item.type;
    if (kind === 'file')
        return 'text-x-generic-symbolic';
    if (kind === 'image')
        return 'image-x-generic-symbolic';
    if (item.isLink)
        return 'web-browser-symbolic';
    return 'edit-paste-symbolic';
}

function extractRawText(item) {
    if (!item || typeof item !== 'object')
        return '';
    if (typeof item.text === 'string' && item.text.trim())
        return item.text;
    if (typeof item.preview === 'string' && item.preview.trim())
        return item.preview;
    if (typeof item.label === 'string' && item.label.trim())
        return item.label;
    return '';
}

/**
 * Classifies a shelf item by preview source:
 * - 'image-cache': cached shelf image (`imageFile`)
 * - 'image-file': local raster image file (`path` with PNG/JPEG/WebP extension)
 * - 'text': text or link snippet (`text` / `preview` / `label`)
 * - 'icon': symbolic icon fallback (empty, missing, non-image, or invalid)
 *
 * @param {object|null|undefined} item
 * @returns {{
 *   kind: string,
 *   source: string|null,
 *   extension: string,
 *   cacheKey: string|null,
 *   fallbackIcon: string,
 *   isLink: boolean,
 * }}
 */
export function classifyShelfItemPreview(item) {
    const fallbackIcon = resolveShelfFallbackIcon(item);
    if (!item || typeof item !== 'object' || item.missing) {
        return {
            kind: SHELF_PREVIEW_KINDS.ICON,
            source: null,
            extension: '',
            cacheKey: null,
            fallbackIcon,
            isLink: Boolean(item?.isLink),
        };
    }

    const itemKind = item.kind ?? item.type;

    if (itemKind === 'image' && isSafeCachedImageFilename(item.imageFile)) {
        const filename = item.imageFile.trim();
        return {
            kind: SHELF_PREVIEW_KINDS.IMAGE_CACHE,
            source: filename,
            extension: extractFileExtension(filename),
            cacheKey: `cache:${filename}`,
            fallbackIcon,
            isLink: false,
        };
    }

    if (itemKind === 'file' && !item.isDirectory && isSafeLocalImagePath(item.path)) {
        const filePath = item.path.trim();
        return {
            kind: SHELF_PREVIEW_KINDS.IMAGE_FILE,
            source: filePath,
            extension: extractFileExtension(filePath),
            cacheKey: `file:${filePath}`,
            fallbackIcon,
            isLink: false,
        };
    }

    if (itemKind === 'text') {
        const rawText = extractRawText(item);
        const sanitized = rawText.replace(INLINE_CONTROL_STRIP_RE, '').trim();
        if (sanitized) {
            return {
                kind: SHELF_PREVIEW_KINDS.TEXT,
                source: sanitized,
                extension: '',
                cacheKey: null,
                fallbackIcon,
                isLink: Boolean(item.isLink),
            };
        }
    }

    return {
        kind: SHELF_PREVIEW_KINDS.ICON,
        source: null,
        extension: '',
        cacheKey: null,
        fallbackIcon,
        isLink: Boolean(item.isLink),
    };
}

function truncateLine(line, maxChars) {
    if (line.length <= maxChars)
        return {text: line, truncated: false};
    if (maxChars <= 1)
        return {text: '\u2026', truncated: true};
    return {text: `${line.slice(0, maxChars - 1).trimEnd()}\u2026`, truncated: true};
}

function wrapParagraphs(rawText, {maxLines, maxCharsPerLine, maxTotalChars}) {
    const cleaned = String(rawText ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(INLINE_CONTROL_STRIP_RE, '');

    const rawParagraphs = cleaned
        .split('\n')
        .map(line => line.replace(/[ \t]+/g, ' ').trim())
        .filter(Boolean);

    if (rawParagraphs.length === 0)
        return {lines: [], truncated: false};

    const lines = [];
    let truncated = false;
    let totalChars = 0;

    for (let p = 0; p < rawParagraphs.length; p++) {
        let remaining = rawParagraphs[p];
        while (remaining.length > 0) {
            if (lines.length >= maxLines) {
                truncated = true;
                break;
            }

            const remainingBudget = maxTotalChars - totalChars;
            if (remainingBudget <= 0) {
                truncated = true;
                break;
            }

            const lineLimit = Math.min(maxCharsPerLine, remainingBudget);
            const isLastAllowedLine = lines.length === maxLines - 1;

            if (remaining.length <= lineLimit) {
                lines.push(remaining);
                totalChars += remaining.length;
                remaining = '';
                continue;
            }

            if (isLastAllowedLine || remainingBudget <= maxCharsPerLine) {
                const cut = truncateLine(remaining, lineLimit);
                lines.push(cut.text);
                totalChars += cut.text.length;
                truncated = true;
                remaining = '';
                break;
            }

            // Try to break cleanly on a word boundary when possible
            let breakAt = remaining.lastIndexOf(' ', lineLimit);
            if (breakAt < Math.floor(lineLimit * 0.45))
                breakAt = lineLimit;

            const chunk = remaining.slice(0, breakAt).trimEnd();
            lines.push(chunk);
            totalChars += chunk.length;
            remaining = remaining.slice(breakAt).trimStart();
        }

        if (truncated)
            break;

        if (p < rawParagraphs.length - 1 && lines.length >= maxLines) {
            truncated = true;
            break;
        }
    }

    if (truncated && lines.length > 0) {
        const lastIdx = lines.length - 1;
        if (!lines[lastIdx].endsWith('\u2026')) {
            const cut = truncateLine(
                lines[lastIdx],
                Math.min(maxCharsPerLine, lines[lastIdx].length + 1)
            );
            lines[lastIdx] = cut.text.endsWith('\u2026')
                ? cut.text
                : `${lines[lastIdx].slice(0, Math.max(1, maxCharsPerLine - 1)).trimEnd()}\u2026`;
        }
    }

    return {lines, truncated};
}

/**
 * Formats a compact 2-line readable text preview for a shelf slot card.
 *
 * @param {object|string|null|undefined} itemOrText
 * @param {object} [options]
 * @param {number} [options.maxLines=2]
 * @param {number} [options.maxCharsPerLine=16]
 * @param {number} [options.maxTotalChars=34]
 * @returns {{text: string, lines: string[], truncated: boolean}}
 */
export function formatSlotTextPreview(itemOrText, {
    maxLines = 2,
    maxCharsPerLine = 16,
    maxTotalChars = 34,
} = {}) {
    const rawText = typeof itemOrText === 'string'
        ? itemOrText
        : extractRawText(itemOrText);

    const safeMaxLines = Number.isInteger(maxLines) && maxLines >= 1 ? Math.min(maxLines, 4) : 2;
    const safeLineChars = Number.isInteger(maxCharsPerLine) && maxCharsPerLine >= 4 ? maxCharsPerLine : 16;
    const safeTotalChars = Number.isInteger(maxTotalChars) && maxTotalChars >= 4 ? maxTotalChars : 34;

    const {lines, truncated} = wrapParagraphs(rawText, {
        maxLines: safeMaxLines,
        maxCharsPerLine: safeLineChars,
        maxTotalChars: safeTotalChars,
    });

    return {
        text: lines.join('\n'),
        lines,
        truncated,
    };
}

/**
 * Formats byte size into a compact human-readable string.
 *
 * @param {unknown} bytes
 * @returns {string}
 */
export function formatByteSizeCompact(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0)
        return '';
    if (bytes < 1024)
        return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024)
        return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Formats wrapped text content and a concise metadata footer for the
 * quick-preview popover.
 *
 * @param {object|null|undefined} item
 * @param {object} [options]
 * @param {number} [options.maxLines=8]
 * @param {number} [options.maxCharsPerLine=42]
 * @param {number} [options.maxTotalChars=320]
 * @param {{width?: number, height?: number, sizeBytes?: number}|null} [options.imageMeta=null]
 * @returns {{title: string, body: string, footer: string, truncated: boolean}}
 */
export function formatPopoverTextPreview(item, {
    maxLines = 8,
    maxCharsPerLine = 42,
    maxTotalChars = 320,
    imageMeta = null,
} = {}) {
    if (!item || typeof item !== 'object')
        return {title: '', body: '', footer: '', truncated: false};

    const classification = classifyShelfItemPreview(item);
    const label = typeof item.label === 'string' && item.label.trim()
        ? item.label.replace(INLINE_CONTROL_STRIP_RE, '').trim()
        : '';
    const subtitle = typeof item.subtitle === 'string' && item.subtitle.trim()
        ? item.subtitle.replace(INLINE_CONTROL_STRIP_RE, '').trim()
        : '';

    if (classification.kind === SHELF_PREVIEW_KINDS.TEXT) {
        const rawText = extractRawText(item);
        const normalizedForStats = rawText
            .replace(/\r\n?/g, '\n')
            .replace(INLINE_CONTROL_STRIP_RE, '')
            .trim();
        const charCount = normalizedForStats.length;
        const lineCount = normalizedForStats ? normalizedForStats.split('\n').length : 0;

        const {lines, truncated} = wrapParagraphs(rawText, {
            maxLines: Number.isInteger(maxLines) && maxLines >= 1 ? maxLines : 8,
            maxCharsPerLine: Number.isInteger(maxCharsPerLine) && maxCharsPerLine >= 8 ? maxCharsPerLine : 42,
            maxTotalChars: Number.isInteger(maxTotalChars) && maxTotalChars >= 16 ? maxTotalChars : 320,
        });

        const footerParts = [item.isLink ? 'Link' : 'Text'];
        if (charCount > 0)
            footerParts.push(`${charCount} ${charCount === 1 ? 'char' : 'chars'}`);
        if (lineCount > 1)
            footerParts.push(`${lineCount} lines`);
        if (item.pinned)
            footerParts.push('Pinned');

        return {
            title: item.isLink ? 'Saved Link' : 'Text Snippet',
            body: lines.join('\n'),
            footer: footerParts.join(' \u00b7 '),
            truncated,
        };
    }

    if (classification.kind === SHELF_PREVIEW_KINDS.IMAGE_CACHE ||
        classification.kind === SHELF_PREVIEW_KINDS.IMAGE_FILE) {
        const footerParts = [];
        const ext = classification.extension ? classification.extension.toUpperCase() : '';
        if (ext)
            footerParts.push(ext);
        if (imageMeta && Number.isFinite(imageMeta.width) && Number.isFinite(imageMeta.height) &&
            imageMeta.width > 0 && imageMeta.height > 0) {
            footerParts.push(`${Math.round(imageMeta.width)}\u00d7${Math.round(imageMeta.height)}`);
        }
        const sizeLabel = formatByteSizeCompact(imageMeta?.sizeBytes ?? item.byteLength);
        if (sizeLabel)
            footerParts.push(sizeLabel);
        else if (subtitle && footerParts.length === 0)
            footerParts.push(subtitle);
        if (item.pinned)
            footerParts.push('Pinned');

        return {
            title: label || (ext ? `Image (${ext})` : 'Image'),
            body: '',
            footer: footerParts.join(' \u00b7 '),
            truncated: false,
        };
    }

    // Fallback for regular non-image files or missing files
    const footerParts = [];
    if (item.missing)
        footerParts.push('Missing file');
    else if (subtitle)
        footerParts.push(subtitle);
    else if (item.kind === 'file' || item.type === 'file')
        footerParts.push('File');

    if (typeof item.path === 'string' && item.path.trim()) {
        const pathText = item.path.replace(INLINE_CONTROL_STRIP_RE, '').trim();
        const lastSlash = pathText.lastIndexOf('/');
        const parentDir = lastSlash > 0 ? pathText.slice(0, lastSlash) : '';
        if (parentDir)
            footerParts.push(truncateLine(parentDir, 36).text);
    }
    if (item.pinned)
        footerParts.push('Pinned');

    return {
        title: label || 'Shelf item',
        body: '',
        footer: footerParts.join(' \u00b7 '),
        truncated: false,
    };
}

/**
 * Computes aspect-ratio-preserving thumbnail dimensions bounded by
 * `maxDimension` without upscaling images smaller than the target bound.
 *
 * @param {number} srcWidth
 * @param {number} srcHeight
 * @param {number} [maxDimension=DEFAULT_SLOT_THUMB_SIZE]
 * @returns {{width: number, height: number}}
 */
export function computeScaledThumbnailDimensions(
    srcWidth,
    srcHeight,
    maxDimension = DEFAULT_SLOT_THUMB_SIZE
) {
    const w = Number.isFinite(srcWidth) && srcWidth > 0 ? srcWidth : 1;
    const h = Number.isFinite(srcHeight) && srcHeight > 0 ? srcHeight : 1;
    const maxDim = Number.isFinite(maxDimension) && maxDimension >= 1
        ? Math.round(maxDimension)
        : DEFAULT_SLOT_THUMB_SIZE;

    const longest = Math.max(w, h);
    if (longest <= maxDim)
        return {width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h))};

    const scale = maxDim / longest;
    return {
        width: Math.max(1, Math.round(w * scale)),
        height: Math.max(1, Math.round(h * scale)),
    };
}

/**
 * Computes screen-clamped coordinates for the quick-preview popover aligned to
 * a shelf slot. Prefers placement directly below the slot, flips above if it
 * would overflow the monitor bottom edge, and clamps horizontally/vertically
 * inside monitor bounds.
 *
 * @param {object} params
 * @returns {{x: number, y: number}}
 */
export function computeQuickPreviewPosition({
    anchorX = 0,
    anchorY = 0,
    anchorWidth = 0,
    anchorHeight = 0,
    popoverWidth = 0,
    popoverHeight = 0,
    monitor = null,
    gap = QUICK_PREVIEW_GAP_PX,
    margin = QUICK_PREVIEW_MARGIN_PX,
} = {}) {
    const ax = Number.isFinite(anchorX) ? anchorX : 0;
    const ay = Number.isFinite(anchorY) ? anchorY : 0;
    const aw = Number.isFinite(anchorWidth) && anchorWidth > 0 ? anchorWidth : 0;
    const ah = Number.isFinite(anchorHeight) && anchorHeight > 0 ? anchorHeight : 0;
    const pw = Number.isFinite(popoverWidth) && popoverWidth > 0 ? popoverWidth : 0;
    const ph = Number.isFinite(popoverHeight) && popoverHeight > 0 ? popoverHeight : 0;
    const safeGap = Number.isFinite(gap) && gap >= 0 ? gap : QUICK_PREVIEW_GAP_PX;
    const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : QUICK_PREVIEW_MARGIN_PX;

    let x = Math.round(ax + (aw - pw) / 2);
    let y = Math.round(ay + ah + safeGap);

    if (monitor &&
        Number.isFinite(monitor.x) &&
        Number.isFinite(monitor.y) &&
        Number.isFinite(monitor.width) &&
        Number.isFinite(monitor.height) &&
        monitor.width > 0 &&
        monitor.height > 0) {
        const minX = monitor.x + safeMargin;
        const maxX = Math.max(minX, monitor.x + monitor.width - pw - safeMargin);
        x = Math.min(Math.max(x, minX), maxX);

        const maxBottom = monitor.y + monitor.height - safeMargin;
        const minY = monitor.y + safeMargin;
        if (y + ph > maxBottom) {
            const aboveY = Math.round(ay - ph - safeGap);
            y = Math.max(minY, aboveY);
        }
        const maxY = Math.max(minY, maxBottom - ph);
        y = Math.min(Math.max(y, minY), maxY);
    }

    return {x, y};
}
