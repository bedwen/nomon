/**
 * extensions/clip/logic/imagePreview.js
 *
 * Pure preview model and CSS URL sanitization helpers for Nomon Clip rows.
 * Zero GI/Shell/service dependencies.
 */

import {parseColorLiteral} from './clipClassifier.js';

export const THUMBNAIL_MAX_SIZE = 68;

export const KIND_ICONS = Object.freeze({
    text: 'text-x-generic-symbolic',
    code: 'utilities-terminal-symbolic',
    url: 'web-browser-symbolic',
    color: 'color-select-symbolic',
    files: 'folder-documents-symbolic',
    image: 'image-x-generic-symbolic',
});

/**
 * Validates that a persisted image filename is a plain single-segment basename
 * without path separators, parent traversal, or NUL bytes.
 *
 * @param {unknown} filename
 * @returns {boolean}
 */
export function isValidImageFilename(filename) {
    if (typeof filename !== 'string')
        return false;

    const trimmed = filename.trim();
    if (!trimmed)
        return false;

    if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..') || trimmed.includes('\0'))
        return false;

    return true;
}

/**
 * Resolves the thumbnail or fallback image path for a clipboard image filename
 * without performing any synchronous disk I/O.
 *
 * @param {unknown} imageFile
 * @param {object} [options]
 * @param {(imageFile: string) => (string|null)} [options.resolveThumbPath]
 * @param {(imageFile: string) => (string|null)} [options.resolveImagePath]
 * @returns {{path: string|null, thumbPath: string|null, fullPath: string|null, isThumbnail: boolean}}
 */
export function resolveThumbnailPath(imageFile, {resolveThumbPath, resolveImagePath} = {}) {
    if (!isValidImageFilename(imageFile)) {
        return {
            path: null,
            thumbPath: null,
            fullPath: null,
            isThumbnail: false,
        };
    }

    const cleanName = imageFile.trim();
    let thumbPath = null;
    if (typeof resolveThumbPath === 'function') {
        try {
            const candidate = resolveThumbPath(cleanName);
            if (isValidLocalImagePath(candidate))
                thumbPath = candidate.trim();
        } catch {
            thumbPath = null;
        }
    }

    let fullPath = null;
    if (typeof resolveImagePath === 'function') {
        try {
            const candidate = resolveImagePath(cleanName);
            if (isValidLocalImagePath(candidate))
                fullPath = candidate.trim();
        } catch {
            fullPath = null;
        }
    }

    if (thumbPath) {
        return {
            path: thumbPath,
            thumbPath,
            fullPath,
            isThumbnail: true,
        };
    }

    if (fullPath) {
        return {
            path: fullPath,
            thumbPath: null,
            fullPath,
            isThumbnail: false,
        };
    }

    return {
        path: null,
        thumbPath: null,
        fullPath: null,
        isThumbnail: false,
    };
}

/**
 * Validates that a candidate local image path is an absolute POSIX path
 * without control characters or parent-directory traversal segments.
 *
 * @param {unknown} imagePath
 * @returns {boolean}
 */
export function isValidLocalImagePath(imagePath) {
    if (typeof imagePath !== 'string')
        return false;

    const trimmed = imagePath.trim();
    if (!trimmed || !trimmed.startsWith('/'))
        return false;

    if (/[\0\r\n]/.test(trimmed))
        return false;

    if (/(?:^|\/)\.\.(?:\/|$)/.test(trimmed))
        return false;

    return true;
}

/**
 * Sanitizes a local `file://` URI for safe interpolation inside a CSS
 * `url("...")` declaration. Returns null for empty, non-`file://`, or
 * control-character-bearing values.
 *
 * @param {unknown} uri
 * @returns {string|null}
 */
export function sanitizeCssUrl(uri) {
    if (typeof uri !== 'string')
        return null;

    const trimmed = uri.trim();
    if (!trimmed || !trimmed.startsWith('file://') || /[\0\r\n]/.test(trimmed))
        return null;

    return trimmed
        .replace(/\\/g, '%5C')
        .replace(/"/g, '%22')
        .replace(/'/g, '%27')
        .replace(/\(/g, '%28')
        .replace(/\)/g, '%29');
}

/**
 * Builds an inline St CSS declaration for an image thumbnail background.
 *
 * @param {unknown} fileUri
 * @returns {string|null}
 */
export function buildImageThumbnailStyle(fileUri) {
    const safeUri = sanitizeCssUrl(fileUri);
    if (!safeUri)
        return null;
    return `background-image: url("${safeUri}");`;
}

/**
 * Resolves the leading preview model for a clipboard item row without
 * performing any synchronous disk I/O.
 *
 * @param {object|null|undefined} item
 * @param {object} [options]
 * @param {(imageFile: string) => (string|null)} [options.resolveThumbPath]
 * @param {(imageFile: string) => (string|null)} [options.resolveImagePath]
 * @param {(imagePath: string) => (string|null)} [options.pathToFileUri]
 * @returns {{type: 'color', colorValue: string}
 *   | {type: 'image', imagePath: string, uri: string, style: string, isThumbnail: boolean}
 *   | {type: 'icon', iconName: string}}
 */
export function resolveItemPreviewModel(item, {resolveThumbPath, resolveImagePath, pathToFileUri} = {}) {
    if (item?.kind === 'color' && typeof item.colorValue === 'string') {
        const safeColor = parseColorLiteral(item.colorValue.trim());
        if (safeColor) {
            return {
                type: 'color',
                colorValue: safeColor,
            };
        }
    }

    if (item?.kind === 'image') {
        let candidatePath = null;
        let isThumbnail = false;
        if (typeof item.imagePath === 'string' && item.imagePath.trim()) {
            candidatePath = item.imagePath.trim();
        } else if (typeof item.imageFile === 'string' && item.imageFile.trim()) {
            const resolved = resolveThumbnailPath(item.imageFile.trim(), {
                resolveThumbPath,
                resolveImagePath,
            });
            candidatePath = resolved.path;
            isThumbnail = resolved.isThumbnail;
        }

        if (isValidLocalImagePath(candidatePath) && typeof pathToFileUri === 'function') {
            const normalizedPath = candidatePath.trim();
            let rawUri = null;
            try {
                rawUri = pathToFileUri(normalizedPath);
            } catch {
                rawUri = null;
            }
            const style = buildImageThumbnailStyle(rawUri);
            if (style) {
                return {
                    type: 'image',
                    imagePath: normalizedPath,
                    uri: sanitizeCssUrl(rawUri),
                    style,
                    isThumbnail,
                };
            }
        }

        return {
            type: 'icon',
            iconName: KIND_ICONS.image,
        };
    }

    return {
        type: 'icon',
        iconName: KIND_ICONS[item?.kind] ?? KIND_ICONS.text,
    };
}
