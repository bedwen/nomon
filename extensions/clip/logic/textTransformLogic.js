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

export const CONTEXTUAL_TEXT_TRANSFORMS = Object.freeze([
    Object.freeze({
        id: 'json-pretty',
        label: 'JSON Format',
        accessibleName: 'Pretty-print valid JSON',
    }),
    Object.freeze({
        id: 'json-minify',
        label: 'JSON Min',
        accessibleName: 'Minify valid JSON',
    }),
    Object.freeze({
        id: 'url-clean',
        label: 'Clean URL',
        accessibleName: 'Strip tracking parameters from URL',
    }),
    Object.freeze({
        id: 'base64-encode',
        label: 'Base64 Enc',
        accessibleName: 'Encode text as UTF-8 Base64',
    }),
    Object.freeze({
        id: 'base64-decode',
        label: 'Base64 Dec',
        accessibleName: 'Decode valid Base64 as UTF-8 text',
    }),
    Object.freeze({
        id: 'markdown-to-plain',
        label: 'Plain Text',
        accessibleName: 'Convert Markdown text to plain text',
    }),
]);

export const ALL_TEXT_TRANSFORMS = Object.freeze([
    ...QUICK_TEXT_TRANSFORMS,
    ...CONTEXTUAL_TEXT_TRANSFORMS,
]);

const TRACKING_QUERY_PARAMS = new Set([
    'fbclid',
    'gclid',
    'mc_cid',
    'mc_eid',
    'ref',
]);

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++)
    BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;

const HTTP_URL_RE = /^(https?):\/\/([^/?#\s]+)([^?#\s]*)(\?[^#\s]*)?(#[^\s]*)?$/i;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const MARKDOWN_HEADING_RE = /^#{1,6}[ \t]+\S/;
const MARKDOWN_FENCE_RE = /^(?:```|~~~)/;
const MARKDOWN_QUOTE_RE = /^>[ \t]+\S/;
const MARKDOWN_UL_RE = /^[-*+][ \t]+\S/;
const MARKDOWN_OL_RE = /^\d+\.[ \t]+\S/;
const MARKDOWN_HR_RE = /^(?:---+|\*\*\*+|___+)$/;
const MARKDOWN_BOLD_STAR_RE = /\*\*[^*\n]+\*\*/;
const MARKDOWN_BOLD_UNDER_RE = /__[^_\n]+__/;
const MARKDOWN_STRIKE_RE = /~~[^~\n]+~~/;
const MARKDOWN_INLINE_CODE_RE = /`[^`\n]+`/;

/**
 * Resolves the positive integer byte limit.
 *
 * @param {number} maxBytes
 * @returns {number}
 */
function resolveMaxBytes(maxBytes) {
    return Number.isFinite(maxBytes) && maxBytes > 0
        ? Math.floor(maxBytes)
        : DEFAULT_MAX_TEXT_BYTES;
}

/**
 * Pure UTF-8 string -> Uint8Array encoder (zero GI dependencies).
 *
 * @param {string} text
 * @returns {Uint8Array}
 */
function encodeUtf8Bytes(text) {
    if (typeof TextEncoder === 'function')
        return new TextEncoder().encode(text);

    const out = [];
    for (let i = 0; i < text.length; i++) {
        let code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
                i++;
            } else {
                code = 0xfffd;
            }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            code = 0xfffd;
        }

        if (code <= 0x7f) {
            out.push(code);
        } else if (code <= 0x7ff) {
            out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if (code <= 0xffff) {
            out.push(
                0xe0 | (code >> 12),
                0x80 | ((code >> 6) & 0x3f),
                0x80 | (code & 0x3f)
            );
        } else {
            out.push(
                0xf0 | (code >> 18),
                0x80 | ((code >> 12) & 0x3f),
                0x80 | ((code >> 6) & 0x3f),
                0x80 | (code & 0x3f)
            );
        }
    }
    return new Uint8Array(out);
}

/**
 * Pure strict UTF-8 Uint8Array -> string decoder (returns null on invalid UTF-8).
 *
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
function decodeUtf8BytesStrict(bytes) {
    if (typeof TextDecoder === 'function') {
        try {
            return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
        } catch {
            return null;
        }
    }

    let out = '';
    let i = 0;
    while (i < bytes.length) {
        const b0 = bytes[i++];
        let cp;
        if (b0 <= 0x7f) {
            cp = b0;
        } else if (b0 >= 0xc2 && b0 <= 0xdf) {
            if (i >= bytes.length)
                return null;
            const b1 = bytes[i++];
            if ((b1 & 0xc0) !== 0x80)
                return null;
            cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
        } else if (b0 >= 0xe0 && b0 <= 0xef) {
            if (i + 1 >= bytes.length)
                return null;
            const b1 = bytes[i++];
            const b2 = bytes[i++];
            if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80)
                return null;
            if (b0 === 0xe0 && b1 < 0xa0)
                return null;
            if (b0 === 0xed && b1 >= 0xa0)
                return null;
            cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        } else if (b0 >= 0xf0 && b0 <= 0xf4) {
            if (i + 2 >= bytes.length)
                return null;
            const b1 = bytes[i++];
            const b2 = bytes[i++];
            const b3 = bytes[i++];
            if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80)
                return null;
            if (b0 === 0xf0 && b1 < 0x90)
                return null;
            if (b0 === 0xf4 && b1 >= 0x90)
                return null;
            cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        } else {
            return null;
        }

        if (cp <= 0xffff) {
            out += String.fromCharCode(cp);
        } else {
            const adj = cp - 0x10000;
            out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
        }
    }
    return out;
}

/**
 * Parses and validates an HTTP/HTTPS URL using pure string parsing.
 *
 * @param {unknown} text
 * @returns {{scheme: string, authority: string, path: string, query: string, fragment: string}|null}
 */
function parseHttpUrl(text) {
    if (typeof text !== 'string')
        return null;
    const trimmed = text.trim();
    if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed))
        return null;

    const match = trimmed.match(HTTP_URL_RE);
    if (!match)
        return null;

    const authority = match[2];
    const hostPort = authority.includes('@')
        ? authority.slice(authority.lastIndexOf('@') + 1)
        : authority;
    if (!hostPort || hostPort.startsWith(':'))
        return null;

    if (hostPort.startsWith('[')) {
        const closeIdx = hostPort.indexOf(']');
        if (closeIdx <= 1)
            return null;
        const rest = hostPort.slice(closeIdx + 1);
        if (rest && !/^:\d+$/.test(rest))
            return null;
    } else {
        const colonIdx = hostPort.indexOf(':');
        if (colonIdx !== -1) {
            const host = hostPort.slice(0, colonIdx);
            const port = hostPort.slice(colonIdx + 1);
            if (!host || !/^\d+$/.test(port))
                return null;
        }
    }

    return {
        scheme: match[1],
        authority,
        path: match[3] || '',
        query: match[4] || '',
        fragment: match[5] || '',
    };
}

/**
 * Returns whether a query parameter name is a known tracking parameter.
 *
 * @param {string} rawKey
 * @returns {boolean}
 */
function isTrackingQueryParam(rawKey) {
    if (typeof rawKey !== 'string' || !rawKey)
        return false;
    let key = rawKey;
    try {
        key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    } catch {
        // Keep raw key if malformed percent encoding
    }
    const lower = key.toLowerCase();
    return lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower);
}

/**
 * Checks whether trimmed text is valid JSON within `maxBytes`.
 *
 * @param {unknown} text
 * @param {object} [options]
 * @param {number} [options.maxBytes=DEFAULT_MAX_TEXT_BYTES]
 * @returns {boolean}
 */
export function isValidJsonText(text, {maxBytes = DEFAULT_MAX_TEXT_BYTES} = {}) {
    if (typeof text !== 'string')
        return false;
    const trimmed = text.trim();
    if (!trimmed || computeTextByteLength(trimmed) > resolveMaxBytes(maxBytes))
        return false;
    try {
        JSON.parse(trimmed);
        return true;
    } catch {
        return false;
    }
}

/**
 * Pretty-prints valid JSON text (2-space indentation), or returns `null`.
 *
 * @param {unknown} text
 * @returns {string|null}
 */
export function prettyPrintJson(text) {
    if (typeof text !== 'string')
        return null;
    const trimmed = text.trim();
    if (!trimmed)
        return null;
    try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
        return null;
    }
}

/**
 * Minifies valid JSON text, or returns `null`.
 *
 * @param {unknown} text
 * @returns {string|null}
 */
export function minifyJson(text) {
    if (typeof text !== 'string')
        return null;
    const trimmed = text.trim();
    if (!trimmed)
        return null;
    try {
        return JSON.stringify(JSON.parse(trimmed));
    } catch {
        return null;
    }
}

/**
 * Checks whether trimmed text is a valid HTTP/HTTPS URL within `maxBytes`.
 *
 * @param {unknown} text
 * @param {object} [options]
 * @param {number} [options.maxBytes=DEFAULT_MAX_TEXT_BYTES]
 * @returns {boolean}
 */
export function isValidHttpUrl(text, {maxBytes = DEFAULT_MAX_TEXT_BYTES} = {}) {
    if (typeof text !== 'string')
        return false;
    const trimmed = text.trim();
    if (!trimmed || computeTextByteLength(trimmed) > resolveMaxBytes(maxBytes))
        return false;
    return parseHttpUrl(trimmed) !== null;
}

/**
 * Strips known tracking query parameters (`utm_*`, `fbclid`, `gclid`,
 * `mc_cid`, `mc_eid`, `ref`) from a valid HTTP/HTTPS URL using pure parsing.
 * Returns `null` for non-HTTP/HTTPS or invalid URLs.
 *
 * @param {unknown} text
 * @returns {string|null}
 */
export function cleanUrlTrackingParams(text) {
    const parsed = parseHttpUrl(text);
    if (!parsed)
        return null;

    let cleanQuery = '';
    if (parsed.query.length > 1) {
        const parts = parsed.query.slice(1).split('&');
        const kept = [];
        for (const part of parts) {
            if (!part)
                continue;
            const eqIdx = part.indexOf('=');
            const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
            if (!isTrackingQueryParam(rawKey))
                kept.push(part);
        }
        if (kept.length > 0)
            cleanQuery = `?${kept.join('&')}`;
    }

    return `${parsed.scheme}://${parsed.authority}${parsed.path}${cleanQuery}${parsed.fragment}`;
}

/**
 * Encodes a UTF-8 string into standard RFC 4648 Base64 using pure JS.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function encodeBase64Utf8(text) {
    if (typeof text !== 'string' || text.length === 0)
        return '';

    const bytes = encodeUtf8Bytes(text);
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i];
        const has1 = i + 1 < bytes.length;
        const has2 = i + 2 < bytes.length;
        const b1 = has1 ? bytes[i + 1] : 0;
        const b2 = has2 ? bytes[i + 2] : 0;

        out += BASE64_ALPHABET[b0 >> 2];
        out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
        out += has1 ? BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
        out += has2 ? BASE64_ALPHABET[b2 & 0x3f] : '=';
    }
    return out;
}

/**
 * Decodes a strict RFC 4648 Base64 string into UTF-8 text using pure JS.
 * Returns `null` if input is not valid Base64 or does not decode to valid
 * non-control UTF-8 text.
 *
 * @param {unknown} text
 * @returns {string|null}
 */
export function decodeBase64Utf8(text) {
    if (typeof text !== 'string')
        return null;
    const trimmed = text.trim();
    if (trimmed.length < 4)
        return null;

    // Allow only standard RFC 4648 Base64 characters and line breaks
    let compact = '';
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === '\n' || ch === '\r')
            continue;
        const code = ch.charCodeAt(0);
        if (ch === '=' || (code < 128 && BASE64_LOOKUP[code] !== -1))
            compact += ch;
        else
            return null;
    }

    if (compact.length < 4 || compact.length % 4 !== 0)
        return null;

    const firstPad = compact.indexOf('=');
    let padCount = 0;
    if (firstPad !== -1) {
        padCount = compact.length - firstPad;
        if (padCount > 2)
            return null;
        for (let i = firstPad; i < compact.length; i++) {
            if (compact[i] !== '=')
                return null;
        }
    }

    const byteLen = (compact.length / 4) * 3 - padCount;
    if (byteLen <= 0)
        return null;

    const bytes = new Uint8Array(byteLen);
    let outIdx = 0;
    for (let i = 0; i < compact.length; i += 4) {
        const c0 = BASE64_LOOKUP[compact.charCodeAt(i)];
        const c1 = BASE64_LOOKUP[compact.charCodeAt(i + 1)];
        const c2 = compact[i + 2] === '=' ? -1 : BASE64_LOOKUP[compact.charCodeAt(i + 2)];
        const c3 = compact[i + 3] === '=' ? -1 : BASE64_LOOKUP[compact.charCodeAt(i + 3)];
        if (c0 === -1 || c1 === -1)
            return null;
        if (c2 === -1 && c3 !== -1)
            return null;

        bytes[outIdx++] = (c0 << 2) | (c1 >> 4);
        if (c2 !== -1) {
            bytes[outIdx++] = ((c1 & 0x0f) << 4) | (c2 >> 2);
            if (c3 !== -1)
                bytes[outIdx++] = ((c2 & 0x03) << 6) | c3;
        }
    }

    const decoded = decodeUtf8BytesStrict(bytes);
    if (decoded === null || decoded.length === 0 || CONTROL_CHAR_RE.test(decoded))
        return null;
    return decoded;
}

/**
 * Checks whether input looks like valid decodable UTF-8 Base64 text.
 *
 * @param {unknown} text
 * @param {object} [options]
 * @param {number} [options.maxBytes=DEFAULT_MAX_TEXT_BYTES]
 * @returns {boolean}
 */
export function isDecodableBase64Text(text, {maxBytes = DEFAULT_MAX_TEXT_BYTES} = {}) {
    if (typeof text !== 'string')
        return false;
    const trimmed = text.trim();
    const limit = resolveMaxBytes(maxBytes);
    if (trimmed.length < 4 || computeTextByteLength(trimmed) > limit)
        return false;
    const decoded = decodeBase64Utf8(trimmed);
    if (decoded === null || decoded.trim().length === 0)
        return false;
    return computeTextByteLength(decoded) <= limit;
}

/**
 * Linear-time scanner replacing Markdown links `[text](url)` and images
 * `![alt](url)` with their plain-text label without backtracking regexes.
 *
 * @param {string} line
 * @returns {{text: string, matched: boolean}}
 */
function stripMarkdownLinksAndImages(line) {
    let out = '';
    let i = 0;
    let matched = false;
    while (i < line.length) {
        const isImage = line[i] === '!' && i + 1 < line.length && line[i + 1] === '[';
        if (isImage || line[i] === '[') {
            const labelStart = isImage ? i + 2 : i + 1;
            const labelEnd = line.indexOf(']', labelStart);
            if (labelEnd !== -1 && labelEnd + 1 < line.length && line[labelEnd + 1] === '(') {
                const urlEnd = line.indexOf(')', labelEnd + 2);
                if (urlEnd !== -1 && (isImage || labelEnd > labelStart)) {
                    out += line.slice(labelStart, labelEnd);
                    i = urlEnd + 1;
                    matched = true;
                    continue;
                }
            }
        }
        out += line[i++];
    }
    return {text: out, matched};
}

/**
 * Linear-time inline Markdown emphasis stripper (`**`, `__`, `~~`, `` ` ``,
 * `*`, `_`) without catastrophic backtracking.
 *
 * @param {string} line
 * @returns {string}
 */
function stripInlineMarkdown(line) {
    const linked = stripMarkdownLinksAndImages(line).text;
    let s = linked
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/\*\*([^*\n]+)\*\*/g, '$1')
        .replace(/__([^_\n]+)__/g, '$1')
        .replace(/~~([^~\n]+)~~/g, '$1')
        .replace(/\*([^*\n]+)\*/g, '$1');

    // Strip underscore italics only on word boundaries to preserve snake_case
    let out = '';
    let i = 0;
    while (i < s.length) {
        if (s[i] === '_') {
            const prev = i > 0 ? s[i - 1] : '';
            const isBoundaryBefore = !prev || !/[a-zA-Z0-9]/.test(prev);
            if (isBoundaryBefore) {
                const close = s.indexOf('_', i + 1);
                if (close > i + 1) {
                    const next = close + 1 < s.length ? s[close + 1] : '';
                    const isBoundaryAfter = !next || !/[a-zA-Z0-9]/.test(next);
                    const inner = s.slice(i + 1, close);
                    if (isBoundaryAfter && inner.trim().length > 0 && !inner.startsWith(' ') && !inner.endsWith(' ')) {
                        out += inner;
                        i = close + 1;
                        continue;
                    }
                }
            }
        }
        out += s[i++];
    }
    return out;
}

/**
 * Detects whether text contains recognizable Markdown syntax within `maxBytes`.
 * Uses linear-time line scans and non-backtracking regexes only.
 *
 * @param {unknown} text
 * @param {object} [options]
 * @param {number} [options.maxBytes=DEFAULT_MAX_TEXT_BYTES]
 * @returns {boolean}
 */
export function hasMarkdownSyntax(text, {maxBytes = DEFAULT_MAX_TEXT_BYTES} = {}) {
    if (typeof text !== 'string' || !text.trim())
        return false;
    if (computeTextByteLength(text) > resolveMaxBytes(maxBytes))
        return false;

    const lines = text.split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trimStart();
        if (!line)
            continue;
        if (
            MARKDOWN_FENCE_RE.test(line) ||
            MARKDOWN_HEADING_RE.test(line) ||
            MARKDOWN_QUOTE_RE.test(line) ||
            MARKDOWN_UL_RE.test(line) ||
            MARKDOWN_OL_RE.test(line) ||
            MARKDOWN_HR_RE.test(line.trimEnd())
        ) {
            return true;
        }
        if (stripMarkdownLinksAndImages(line).matched)
            return true;
        if (
            MARKDOWN_BOLD_STAR_RE.test(line) ||
            MARKDOWN_BOLD_UNDER_RE.test(line) ||
            MARKDOWN_STRIKE_RE.test(line) ||
            MARKDOWN_INLINE_CODE_RE.test(line)
        ) {
            return true;
        }
    }
    return false;
}

/**
 * Converts Markdown text to readable plain text without catastrophic backtracking.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function markdownToPlainText(text) {
    if (typeof text !== 'string' || !text)
        return '';

    const lines = text.split(/\r?\n/);
    const outLines = [];
    let inFence = false;

    for (const rawLine of lines) {
        const trimmedStart = rawLine.trimStart();
        if (MARKDOWN_FENCE_RE.test(trimmedStart)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) {
            outLines.push(rawLine);
            continue;
        }
        if (MARKDOWN_HR_RE.test(trimmedStart.trimEnd()))
            continue;

        let line = rawLine
            .replace(/^[ \t]*#{1,6}[ \t]+/, '')
            .replace(/^[ \t]*>[ \t]?/, '')
            .replace(/^[ \t]*[-*+][ \t]+/, '')
            .replace(/^[ \t]*\d+\.[ \t]+/, '');

        // Strip trailing ATX closing hashes when separated by whitespace
        line = line.replace(/[ \t]+#+[ \t]*$/, '');
        outLines.push(stripInlineMarkdown(line));
    }

    return outLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Returns the calm, contextually relevant list of transform chips for a given
 * clipboard item. Always includes the 4 basic quick transforms for valid
 * transformable items within `maxBytes`, plus only matching smart transforms.
 *
 * @param {object|null|undefined} item
 * @param {object} [options]
 * @param {number} [options.maxBytes=DEFAULT_MAX_TEXT_BYTES]
 * @returns {Array<{id: string, label: string, accessibleName: string}>}
 */
export function getContextualTransforms(item, {maxBytes = DEFAULT_MAX_TEXT_BYTES} = {}) {
    if (!item || !isTransformableClipKind(item.kind))
        return [];

    const text = typeof item.text === 'string' ? item.text : '';
    const limit = resolveMaxBytes(maxBytes);
    if (!text || text.trim().length === 0 || computeTextByteLength(text) > limit)
        return [];

    const transforms = [...QUICK_TEXT_TRANSFORMS];
    const smart = [];

    if (isValidJsonText(text, {maxBytes: limit})) {
        smart.push(CONTEXTUAL_TEXT_TRANSFORMS[0], CONTEXTUAL_TEXT_TRANSFORMS[1]);
    }
    if (isValidHttpUrl(text, {maxBytes: limit})) {
        smart.push(CONTEXTUAL_TEXT_TRANSFORMS[2]);
    }
    // Base64 encode is always available for bounded text; decode only when valid UTF-8 Base64
    smart.push(CONTEXTUAL_TEXT_TRANSFORMS[3]);
    if (isDecodableBase64Text(text, {maxBytes: limit})) {
        smart.push(CONTEXTUAL_TEXT_TRANSFORMS[4]);
    }
    if (hasMarkdownSyntax(text, {maxBytes: limit})) {
        smart.push(CONTEXTUAL_TEXT_TRANSFORMS[5]);
    }

    return [...transforms, ...smart];
}

const TRANSFORM_HANDLERS = Object.freeze({
    trim: trimText,
    'single-line': singleLineText,
    uppercase: uppercaseText,
    lowercase: lowercaseText,
    'json-pretty': prettyPrintJson,
    'json-minify': minifyJson,
    'url-clean': cleanUrlTrackingParams,
    'base64-encode': encodeBase64Utf8,
    'base64-decode': decodeBase64Utf8,
    'markdown-to-plain': markdownToPlainText,
});

/**
 * Applies a named quick or contextual text transform to an existing clipboard
 * text payload while enforcing maximum UTF-8 byte limits and rejecting empty
 * or invalid inputs.
 *
 * @param {unknown} text
 * @param {string} transformId
 * @param {object} [options]
 * @param {number} [options.maxBytes=DEFAULT_MAX_TEXT_BYTES]
 * @returns {{
 *   ok: boolean,
 *   text: string,
 *   byteSize: number,
 *   reason: null|'unknown-transform'|'too-large'|'empty'|'invalid-input',
 * }}
 */
export function applyTextTransform(
    text,
    transformId,
    {maxBytes = DEFAULT_MAX_TEXT_BYTES} = {}
) {
    const handler = typeof transformId === 'string' &&
        Object.prototype.hasOwnProperty.call(TRANSFORM_HANDLERS, transformId)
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

    const limit = resolveMaxBytes(maxBytes);

    if (computeTextByteLength(text) > limit) {
        return {
            ok: false,
            text: '',
            byteSize: 0,
            reason: 'too-large',
        };
    }

    const transformed = handler(text);
    if (transformed === null) {
        return {
            ok: false,
            text: '',
            byteSize: 0,
            reason: 'invalid-input',
        };
    }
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
 * based on the current `auto-paste` preference and backend availability.
 *
 * @param {boolean} [autoPaste=false]
 * @param {boolean} [autoPasteAvailable=true]
 * @returns {string}
 */
export function formatSelectFooterHint(autoPaste = false, autoPasteAvailable = true) {
    if (Boolean(autoPaste)) {
        return Boolean(autoPasteAvailable)
            ? 'Enter Paste · Shift Copy'
            : 'Enter Copy · Auto-paste unavailable';
    }
    return 'Enter Copy · Shift Paste';
}

/**
 * Formats a concise single-line contextual footer hint bar tailored to the
 * active palette mode (`list`, `preview`, or `edit`).
 *
 * @param {object} [options]
 * @param {'list'|'preview'|'edit'} [options.mode='list']
 * @param {boolean} [options.autoPaste=false]
 * @param {boolean} [options.autoPasteAvailable=true]
 * @param {boolean} [options.editable=true]
 * @returns {string}
 */
export function formatContextualFooterHint({
    mode = 'list',
    autoPaste = false,
    autoPasteAvailable = true,
    editable = true,
} = {}) {
    if (mode === 'edit')
        return 'Ctrl+Enter Save · Esc Cancel';
    if (mode === 'preview') {
        return editable
            ? 'Ctrl+Space Close · F2 Edit · Esc Back'
            : 'Ctrl+Space Close · Ctrl+P Pin · Esc Back';
    }
    return `${formatSelectFooterHint(autoPaste, autoPasteAvailable)} · Ctrl+Space Preview · F2 Edit · Esc Close`;
}
