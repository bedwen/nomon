/**
 * extensions/clip/logic/textTransformLogic.js
 *
 * Pure, GI-independent text transform helpers for existing clipboard items
 * and one-shot Shift+Enter auto-paste selection behavior resolution.
 */

export const DEFAULT_MAX_TEXT_BYTES = 262144;

export const TRANSFORMABLE_CLIP_KINDS = new Set(['text', 'code', 'url']);

export const QUICK_TEXT_TRANSFORMS = Object.freeze([
    Object.freeze({
        id: 'trim',
        label: 'Trim',
        accessibleName: 'Trim leading and trailing whitespace',
    }),
    Object.freeze({
        id: 'single-line',
        label: '1-Line',
        accessibleName: 'Collapse whitespace to a single line',
    }),
    Object.freeze({
        id: 'uppercase',
        label: 'UPPER',
        accessibleName: 'Convert text to uppercase',
    }),
    Object.freeze({
        id: 'lowercase',
        label: 'lower',
        accessibleName: 'Convert text to lowercase',
    }),
]);

/**
 * Returns whether a clipboard item kind supports quick text transforms.
 * Only text, code, and URL entries are transformable.
 *
 * @param {unknown} kind
 * @returns {boolean}
 */
export function isTransformableClipKind(kind) {
    return typeof kind === 'string' && TRANSFORMABLE_CLIP_KINDS.has(kind);
}

/**
 * Computes UTF-8 byte length for a string without GI dependencies.
 *
 * @param {unknown} text
 * @returns {number}
 */
export function computeTextByteLength(text) {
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
 * Removes leading and trailing whitespace from text.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function trimText(text) {
    return typeof text === 'string' ? text.trim() : '';
}

/**
 * Collapses all newline and whitespace runs into single spaces and trims ends.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function singleLineText(text) {
    return typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
}

/**
 * Converts text to uppercase.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function uppercaseText(text) {
    return typeof text === 'string' ? text.toUpperCase() : '';
}

/**
 * Converts text to lowercase.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function lowercaseText(text) {
    return typeof text === 'string' ? text.toLowerCase() : '';
}

const TRANSFORM_HANDLERS = Object.freeze({
    trim: trimText,
    'single-line': singleLineText,
    uppercase: uppercaseText,
    lowercase: lowercaseText,
});

/**
 * Applies a named quick text transform to an existing clipboard text payload
 * while enforcing maximum UTF-8 byte limits and rejecting empty results.
 *
 * @param {unknown} text
 * @param {'trim'|'single-line'|'uppercase'|'lowercase'} transformId
 * @param {object} [options]
 * @param {number} [options.maxBytes=DEFAULT_MAX_TEXT_BYTES]
 * @returns {{
 *   ok: boolean,
 *   text: string,
 *   byteSize: number,
 *   reason: null|'unknown-transform'|'too-large'|'empty',
 * }}
 */
export function applyTextTransform(
    text,
    transformId,
    {maxBytes = DEFAULT_MAX_TEXT_BYTES} = {}
) {
    const handler = typeof transformId === 'string'
        ? TRANSFORM_HANDLERS[transformId]
        : null;
    if (!handler) {
        return {
            ok: false,
            text: '',
            byteSize: 0,
            reason: 'unknown-transform',
        };
    }

    if (typeof text !== 'string' || text.length === 0) {
        return {
            ok: false,
            text: '',
            byteSize: 0,
            reason: 'empty',
        };
    }

    const limit = Number.isFinite(maxBytes) && maxBytes > 0
        ? Math.floor(maxBytes)
        : DEFAULT_MAX_TEXT_BYTES;

    if (computeTextByteLength(text) > limit) {
        return {
            ok: false,
            text: '',
            byteSize: 0,
            reason: 'too-large',
        };
    }

    const transformed = handler(text);
    if (transformed.length === 0 || transformed.trim().length === 0) {
        return {
            ok: false,
            text: '',
            byteSize: 0,
            reason: 'empty',
        };
    }

    const byteSize = computeTextByteLength(transformed);
    if (byteSize > limit) {
        return {
            ok: false,
            text: '',
            byteSize: 0,
            reason: 'too-large',
        };
    }

    return {
        ok: true,
        text: transformed,
        byteSize,
        reason: null,
    };
}

/**
 * Resolves whether selecting a clipboard item should copy-only or auto-paste,
 * inverting the configured `autoPaste` preference for a single selection when
 * Shift is held.
 *
 * @param {object} [options]
 * @param {boolean} [options.autoPaste=false]
 * @param {boolean} [options.shiftPressed=false]
 * @returns {{autoPaste: boolean, mode: 'copy'|'paste', inverted: boolean}}
 */
export function resolveSelectBehavior({autoPaste = false, shiftPressed = false} = {}) {
    const baseAutoPaste = Boolean(autoPaste);
    const inverted = Boolean(shiftPressed);
    const shouldAutoPaste = inverted ? !baseAutoPaste : baseAutoPaste;
    return {
        autoPaste: shouldAutoPaste,
        mode: shouldAutoPaste ? 'paste' : 'copy',
        inverted,
    };
}

/**
 * Formats the primary Enter / Shift+Enter hint label for the palette footer
 * based on the current `auto-paste` preference.
 *
 * @param {boolean} [autoPaste=false]
 * @returns {string}
 */
export function formatSelectFooterHint(autoPaste = false) {
    return Boolean(autoPaste)
        ? 'Enter Paste · Shift+Enter Copy'
        : 'Enter Copy · Shift+Enter Paste';
}
