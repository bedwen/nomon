/**
 * extensions/clip/logic/clipClassifier.js
 *
 * Pure clipboard content classification (color, url, files, code, text),
 * safe plain-text preview formatting, and terminal-safe paste preparation.
 * Zero GI/Shell dependencies.
 */

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COLOR_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i;
const HSL_COLOR_RE = /^hsla?\(\s*(\d{1,3}(?:\.\d+)?)\s*,\s*(\d{1,3})%\s*,\s*(\d{1,3})%(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const CODE_HINT_RE = /(?:^|\s)(?:function|const|let|var|import|export|class|return|def|async|await|SELECT|FROM|WHERE)\b|[{};]=>|===/;

/**
 * Validates and normalizes a CSS color literal for swatch rendering.
 * Returns null if the text is not a single valid color literal.
 *
 * @param {string} trimmed
 * @returns {string|null}
 */
export function parseColorLiteral(trimmed) {
    if (typeof trimmed !== 'string' || !trimmed)
        return null;

    if (HEX_COLOR_RE.test(trimmed))
        return trimmed.toLowerCase();

    const rgb = trimmed.match(RGB_COLOR_RE);
    if (rgb) {
        const r = Number(rgb[1]);
        const g = Number(rgb[2]);
        const b = Number(rgb[3]);
        if (r > 255 || g > 255 || b > 255)
            return null;
        return trimmed;
    }

    const hsl = trimmed.match(HSL_COLOR_RE);
    if (hsl) {
        const h = Number(hsl[1]);
        const s = Number(hsl[2]);
        const l = Number(hsl[3]);
        if (h > 360 || s > 100 || l > 100)
            return null;
        return trimmed;
    }

    return null;
}

const MAX_COLOR_LITERAL_LEN = 128;
const MAX_URL_LEN = 8192;
const MAX_CODE_SCAN_CHARS = 16384;

function isWhitespaceChar(str, index) {
    const code = str.charCodeAt(index);
    if (code <= 0x20)
        return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0b || code === 0x0c;
    if (code < 0x80)
        return false;
    return /\s/.test(str[index]);
}

function findTrimBounds(str, start = 0, end = str.length) {
    let s = start;
    let e = end;
    while (s < e && isWhitespaceChar(str, s))
        s++;
    while (e > s && isWhitespaceChar(str, e - 1))
        e--;
    return [s, e];
}

function isLocalFileUri(line) {
    if (line.startsWith('file:///'))
        return true;
    return line.length >= 17 && line.slice(0, 17).toLowerCase() === 'file://localhost/';
}

const PARENT_TRAVERSAL_SEGMENT_RE = /(?:^|[\\/]|%2f|%5c)(?:\.|%2e){2}(?:[\\/]|%2f|%5c|$)/i;
const CONTROL_OR_NUL_RE = /[\0\r\n]|%00/i;

/**
 * Validates that a candidate string is a safe local `file:///` (or
 * `file://localhost/`) URI without NUL bytes, line breaks, or `..` parent
 * directory traversal segments.
 *
 * @param {unknown} uri
 * @returns {boolean}
 */
export function isValidLocalFileUri(uri) {
    if (typeof uri !== 'string')
        return false;

    const trimmed = uri.trim();
    if (!trimmed || CONTROL_OR_NUL_RE.test(trimmed))
        return false;

    if (!isLocalFileUri(trimmed))
        return false;

    const pathPart = trimmed.startsWith('file:///')
        ? trimmed.slice(7)
        : trimmed.slice(16);

    if (!pathPart.startsWith('/'))
        return false;

    if (PARENT_TRAVERSAL_SEGMENT_RE.test(pathPart))
        return false;

    return true;
}

/**
 * Validates and deduplicates local `file://` URIs and formats them into an
 * `x-special/gnome-copied-files` payload (`copy\n<uri>...` or `cut\n<uri>...`).
 * Rejects invalid schemes, empty inputs, NUL bytes, line breaks, and `..`
 * parent directory traversal segments. Returns null if no valid URIs remain.
 *
 * @param {unknown} uris
 * @param {'copy'|'cut'} [operation='copy']
 * @returns {string|null}
 */
export function formatGnomeCopiedFilesPayload(uris, operation = 'copy') {
    if (!Array.isArray(uris) || uris.length === 0)
        return null;

    const validUris = [];
    const seen = new Set();
    for (const candidate of uris) {
        if (!isValidLocalFileUri(candidate))
            continue;
        const normalized = candidate.trim();
        if (seen.has(normalized))
            continue;
        seen.add(normalized);
        validUris.push(normalized);
    }

    if (validUris.length === 0)
        return null;

    const op = operation === 'cut' ? 'cut' : 'copy';
    return `${op}\n${validUris.join('\n')}`;
}

/**
 * Parses a local `file://` URI list or `x-special/gnome-copied-files` text
 * payload into deduplicated URIs in a single pass.
 *
 * @param {string} raw
 * @returns {string[]}
 */
export function extractLocalFileUris(raw) {
    if (typeof raw !== 'string' || raw.length === 0)
        return [];

    const uris = [];
    const seen = new Set();
    let pos = 0;
    let lineIndex = 0;
    const len = raw.length;

    while (pos <= len) {
        let nl = raw.indexOf('\n', pos);
        if (nl === -1)
            nl = len;
        const lineEnd = nl > pos && raw.charCodeAt(nl - 1) === 0x0d ? nl - 1 : nl;
        const [s, e] = findTrimBounds(raw, pos, lineEnd);

        if (s < e) {
            const firstChar = raw.charCodeAt(s);
            if (firstChar !== 0x23 /* '#' */) {
                const line = raw.slice(s, e);
                if (!(lineIndex === 0 && (line === 'copy' || line === 'cut'))) {
                    if (isLocalFileUri(line) && !seen.has(line)) {
                        seen.add(line);
                        uris.push(line);
                    }
                }
            }
        }

        if (nl === len)
            break;
        pos = nl + 1;
        lineIndex++;
    }

    return uris;
}

/**
 * Single-pass file-URI block validator for `classifyTextContent`.
 * Returns deduplicated local file URIs if and only if at least one local
 * `file:///` (or `file://localhost/`) URI is present and every non-empty line
 * (other than `copy`/`cut`) starts with `file://`.
 *
 * @param {string} rawText
 * @param {number} start
 * @param {number} end
 * @returns {string[]|null}
 */
function parseStrictFileUriBlock(rawText, start, end) {
    const uris = [];
    const seen = new Set();
    let pos = start;
    let lineIndex = 0;

    while (pos <= end) {
        let nl = rawText.indexOf('\n', pos);
        if (nl === -1 || nl > end)
            nl = end;
        const lineEnd = nl > pos && rawText.charCodeAt(nl - 1) === 0x0d ? nl - 1 : nl;
        const [s, e] = findTrimBounds(rawText, pos, lineEnd);

        if (s < e) {
            const line = rawText.slice(s, e);
            if (line !== 'copy' && line !== 'cut') {
                if (!line.startsWith('file://'))
                    return null;
                if (isLocalFileUri(line) && !seen.has(line)) {
                    seen.add(line);
                    uris.push(line);
                }
            } else if (lineIndex > 0) {
                // `copy`/`cut` only ignored by extractLocalFileUris on line 0,
                // while classifyTextContent's filter allows them on any line.
            }
        }

        if (nl === end)
            break;
        pos = nl + 1;
        lineIndex++;
    }

    return uris.length > 0 ? uris : null;
}

/**
 * Extracts hostname from an `http(s)` URL without requiring GI/GLib APIs.
 *
 * @param {string} url
 * @returns {string|null}
 */
export function extractUrlHost(url) {
    if (typeof url !== 'string')
        return null;
    const match = url.trim().match(/^https?:\/\/([^/:?#]+)/i);
    return match ? match[1].toLowerCase() : null;
}

/**
 * Classifies copied text into `'color'`, `'url'`, `'files'`, `'code'`, or `'text'`.
 *
 * @param {string} rawText
 * @returns {{kind: 'color'|'url'|'files'|'code'|'text', colorValue: string|null, host: string|null, uris: string[]}}
 */
export function classifyTextContent(rawText) {
    if (typeof rawText !== 'string' || rawText.length === 0)
        return {kind: 'text', colorValue: null, host: null, uris: []};

    const [start, end] = findTrimBounds(rawText, 0, rawText.length);
    if (start >= end)
        return {kind: 'text', colorValue: null, host: null, uris: []};

    // Fast-path check on the first non-empty line before scanning for file URIs
    const firstNl = rawText.indexOf('\n', start);
    const isMultiline = firstNl !== -1 && firstNl < end;
    const firstLineRawEnd = isMultiline ? firstNl : end;
    const firstLineEnd = firstLineRawEnd > start && rawText.charCodeAt(firstLineRawEnd - 1) === 0x0d
        ? firstLineRawEnd - 1
        : firstLineRawEnd;
    const [flStart, flEnd] = findTrimBounds(rawText, start, firstLineEnd);
    const flLen = flEnd - flStart;

    if (
        (flLen === 4 && rawText.startsWith('copy', flStart)) ||
        (flLen === 3 && rawText.startsWith('cut', flStart)) ||
        (flLen >= 7 && rawText.startsWith('file://', flStart))
    ) {
        const uris = parseStrictFileUriBlock(rawText, start, end);
        if (uris)
            return {kind: 'files', colorValue: null, host: null, uris};
    }

    const trimmedLen = end - start;
    if (!isMultiline) {
        if (trimmedLen <= MAX_COLOR_LITERAL_LEN) {
            const candidate = rawText.slice(start, end);
            const colorValue = parseColorLiteral(candidate);
            if (colorValue)
                return {kind: 'color', colorValue, host: null, uris: []};
            if (URL_RE.test(candidate))
                return {kind: 'url', colorValue: null, host: extractUrlHost(candidate), uris: []};
        } else if (trimmedLen <= MAX_URL_LEN) {
            const firstCode = rawText.charCodeAt(start);
            if (firstCode === 0x68 /* 'h' */ || firstCode === 0x48 /* 'H' */) {
                const candidate = rawText.slice(start, end);
                if (URL_RE.test(candidate))
                    return {kind: 'url', colorValue: null, host: extractUrlHost(candidate), uris: []};
            }
        }
    }

    const scanEnd = Math.min(end, start + MAX_CODE_SCAN_CHARS);
    const sample = rawText.slice(start, scanEnd);
    if (CODE_HINT_RE.test(sample)) {
        if (isMultiline || sample.includes('{') || sample.includes('=>') || sample.includes(';'))
            return {kind: 'code', colorValue: null, host: null, uris: []};
    }

    return {kind: 'text', colorValue: null, host: null, uris: []};
}

/**
 * Formats a concise single-line preview string safe for plain St.Label display.
 * Scans only enough characters to build at most `maxChars` visible characters.
 *
 * @param {string} rawText
 * @param {number} [maxChars=140]
 * @returns {string}
 */
export function formatPreviewText(rawText, maxChars = 140) {
    if (typeof rawText !== 'string' || rawText.length === 0)
        return '';

    let out = '';
    let pendingSpace = false;
    let truncated = false;
    const len = rawText.length;
    const minKeep = Math.max(1, maxChars);

    for (let i = 0; i < len; i++) {
        if (isWhitespaceChar(rawText, i)) {
            if (out.length > 0)
                pendingSpace = true;
            continue;
        }

        if (pendingSpace) {
            if (out.length >= maxChars && out.length >= minKeep) {
                truncated = true;
                break;
            }
            out += ' ';
            pendingSpace = false;
        }

        if (out.length >= maxChars && out.length >= minKeep) {
            truncated = true;
            break;
        }

        out += rawText[i];
    }

    if (truncated || out.length > maxChars)
        return `${out.slice(0, Math.max(1, maxChars - 1))}…`;
    return out;
}

export const DEFAULT_FULL_PREVIEW_MAX_CHARS = 16384;
export const DEFAULT_FULL_PREVIEW_MAX_LINES = 200;

/**
 * Formats multi-line text for safe plain-text full preview inside the Clip
 * palette, capping both line count and character length so very large entries
 * (for example > 16 KB) render responsively with a clear truncation notice.
 *
 * @param {string} rawText
 * @param {object} [options]
 * @param {number} [options.maxChars=DEFAULT_FULL_PREVIEW_MAX_CHARS]
 * @param {number} [options.maxLines=DEFAULT_FULL_PREVIEW_MAX_LINES]
 * @returns {{
 *   text: string,
 *   truncated: boolean,
 *   totalChars: number,
 *   totalLines: number,
 *   shownChars: number,
 *   shownLines: number,
 *   notice: string|null,
 * }}
 */
export function formatFullPreviewText(
    rawText,
    {
        maxChars = DEFAULT_FULL_PREVIEW_MAX_CHARS,
        maxLines = DEFAULT_FULL_PREVIEW_MAX_LINES,
    } = {}
) {
    if (typeof rawText !== 'string' || rawText.length === 0) {
        return {
            text: '',
            truncated: false,
            totalChars: 0,
            totalLines: 0,
            shownChars: 0,
            shownLines: 0,
            notice: null,
        };
    }

    const charLimit = Number.isFinite(maxChars) && maxChars > 0
        ? Math.floor(maxChars)
        : DEFAULT_FULL_PREVIEW_MAX_CHARS;
    const lineLimit = Number.isFinite(maxLines) && maxLines > 0
        ? Math.floor(maxLines)
        : DEFAULT_FULL_PREVIEW_MAX_LINES;

    const rawLen = rawText.length;
    const parts = [];
    let chunkStart = 0;
    let i = 0;
    let shownChars = 0;
    let shownLines = 1;
    let skippedCrInPrefix = 0;
    let truncatedByLines = false;
    let truncatedByChars = false;

    while (i < rawLen) {
        if (shownChars >= charLimit) {
            truncatedByChars = true;
            break;
        }

        const code = rawText.charCodeAt(i);
        const isCr = code === 0x0d; // '\r'
        const isLf = code === 0x0a; // '\n'

        if (isCr || isLf) {
            if (shownLines >= lineLimit) {
                truncatedByLines = true;
                break;
            }

            if (isCr) {
                const isCrLf = i + 1 < rawLen && rawText.charCodeAt(i + 1) === 0x0a;
                if (i > chunkStart)
                    parts.push(rawText.slice(chunkStart, i));
                parts.push('\n');
                if (isCrLf) {
                    skippedCrInPrefix++;
                    i += 2;
                } else {
                    i++;
                }
                chunkStart = i;
            } else {
                i++;
            }

            shownLines++;
            shownChars++;
            continue;
        }

        shownChars++;
        i++;
    }

    let body;
    if (parts.length === 0) {
        body = i === rawLen && chunkStart === 0
            ? rawText
            : rawText.slice(chunkStart, i);
    } else {
        if (i > chunkStart)
            parts.push(rawText.slice(chunkStart, i));
        body = parts.join('');
    }

    const truncated = truncatedByChars || truncatedByLines;
    if (!truncated) {
        const totalChars = rawLen - skippedCrInPrefix;
        return {
            text: body,
            truncated: false,
            totalChars,
            totalLines: shownLines,
            shownChars,
            shownLines,
            notice: null,
        };
    }

    let totalLines = shownLines;
    let totalChars = rawLen - skippedCrInPrefix;
    let notice;

    if (truncatedByLines && !truncatedByChars) {
        if (rawLen <= charLimit) {
            let skippedCrInTail = 0;
            for (let j = i; j < rawLen; j++) {
                const tailCode = rawText.charCodeAt(j);
                if (tailCode === 0x0d) {
                    totalLines++;
                    if (j + 1 < rawLen && rawText.charCodeAt(j + 1) === 0x0a) {
                        skippedCrInTail++;
                        j++;
                    }
                } else if (tailCode === 0x0a) {
                    totalLines++;
                }
            }
            totalChars = rawLen - skippedCrInPrefix - skippedCrInTail;
            notice = `[Truncated — showing ${shownLines} of ${totalLines} lines]`;
        } else {
            totalLines = shownLines + 1;
            notice = `[Truncated — showing first ${shownLines} lines]`;
        }
    } else {
        notice = `[Truncated — showing ${shownChars} of ${totalChars} characters]`;
    }

    return {
        text: `${body}\n\n${notice}`,
        truncated: true,
        totalChars,
        totalLines,
        shownChars,
        shownLines,
        notice,
    };
}

/**
 * Prepares text before restoring to the clipboard/pasting.
 * Optionally strips trailing newline characters to mitigate accidental
 * command execution when pasting into terminals.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {boolean} [options.stripTrailingNewline=true]
 * @returns {string}
 */
export function preparePasteText(text, {stripTrailingNewline = true} = {}) {
    if (typeof text !== 'string')
        return '';
    if (!stripTrailingNewline)
        return text;
    return text.replace(/[\r\n]+$/, '');
}

/**
 * Formats a structured Nomon File handoff reason into a distinct, actionable,
 * plain-language user notification message without raw D-Bus errors.
 *
 * @param {string|null|undefined} reason
 * @returns {string}
 */
export function formatNomonFileHandoffNotice(reason) {
    switch (reason) {
    case 'file-unavailable':
        return 'Nomon File is not enabled. Enable the Nomon File extension to open files from clipboard history.';
    case 'missing-files':
        return 'The file could not be found. It may have been moved or deleted.';
    case 'no-matching-action':
        return 'No supported Nomon File actions are available for this file type.';
    case 'no-files':
        return 'This clipboard entry does not contain a local file or image.';
    default:
        return 'Could not open this item in Nomon File.';
    }
}

/**
 * Formats a structured Nomon Shelf handoff reason into a concise, actionable,
 * plain-language user notification message without raw D-Bus errors.
 *
 * @param {string|null|undefined} reason
 * @returns {string}
 */
export function formatShelfHandoffNotice(reason) {
    switch (reason) {
    case 'shelf-unavailable':
        return 'Nomon Shelf is not available. Enable the Nomon Shelf extension to stage clipboard items.';
    case 'disabled':
        return 'Sending items to Nomon Shelf is disabled in Nomon Clip preferences.';
    case 'image-missing':
        return 'The clipboard image file could not be found.';
    case 'empty-image':
        return 'The clipboard image is empty and could not be sent to Nomon Shelf.';
    case 'image-read-failed':
        return 'Could not read the clipboard image to send to Nomon Shelf.';
    case 'no-files':
        return 'This clipboard entry does not contain any files to send to Nomon Shelf.';
    case 'empty-text':
        return 'This clipboard entry has no text to send to Nomon Shelf.';
    case 'invalid-reply':
        return 'Received an unexpected response from Nomon Shelf.';
    case 'full':
        return 'Nomon Shelf is full. Remove an item or clear a slot before sending more.';
    case 'image-too-large':
        return 'This image is too large for Nomon Shelf.';
    case 'text-too-large':
        return 'This text entry is too large for Nomon Shelf.';
    case 'cache-limit-exceeded':
        return 'Nomon Shelf image storage is full. Clear staged images before sending more.';
    case 'rate-limited':
        return 'Too many items sent to Nomon Shelf. Please wait a moment and try again.';
    case 'invalid-item':
        return 'This clipboard entry cannot be sent to Nomon Shelf.';
    default:
        return 'Could not send this item to Nomon Shelf.';
    }
}
