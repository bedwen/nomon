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

/**
 * Parses a local `file://` URI list or `x-special/gnome-copied-files` text
 * payload into deduplicated URIs.
 *
 * @param {string} raw
 * @returns {string[]}
 */
export function extractLocalFileUris(raw) {
    if (typeof raw !== 'string' || !raw.trim())
        return [];

    const lines = raw.split(/\r?\n/);
    const uris = [];
    const seen = new Set();

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#'))
            continue;
        if (i === 0 && (line === 'copy' || line === 'cut'))
            continue;
        if (line.startsWith('file:///') || line.toLowerCase().startsWith('file://localhost/')) {
            if (!seen.has(line)) {
                seen.add(line);
                uris.push(line);
            }
        }
    }

    return uris;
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
    if (typeof rawText !== 'string')
        return {kind: 'text', colorValue: null, host: null, uris: []};

    const trimmed = rawText.trim();
    if (!trimmed)
        return {kind: 'text', colorValue: null, host: null, uris: []};

    const uris = extractLocalFileUris(trimmed);
    if (uris.length > 0 && trimmed.split(/\r?\n/).filter(l => l.trim() && l.trim() !== 'copy' && l.trim() !== 'cut').every(l => l.trim().startsWith('file://'))) {
        return {kind: 'files', colorValue: null, host: null, uris};
    }

    if (!trimmed.includes('\n')) {
        const colorValue = parseColorLiteral(trimmed);
        if (colorValue)
            return {kind: 'color', colorValue, host: null, uris: []};

        if (URL_RE.test(trimmed))
            return {kind: 'url', colorValue: null, host: extractUrlHost(trimmed), uris: []};
    }

    if (trimmed.includes('\n') && CODE_HINT_RE.test(trimmed))
        return {kind: 'code', colorValue: null, host: null, uris: []};

    if (CODE_HINT_RE.test(trimmed) && (trimmed.includes('{') || trimmed.includes('=>') || trimmed.includes(';')))
        return {kind: 'code', colorValue: null, host: null, uris: []};

    return {kind: 'text', colorValue: null, host: null, uris: []};
}

/**
 * Formats a concise single-line preview string safe for plain St.Label display.
 *
 * @param {string} rawText
 * @param {number} [maxChars=140]
 * @returns {string}
 */
export function formatPreviewText(rawText, maxChars = 140) {
    if (typeof rawText !== 'string')
        return '';
    const collapsed = rawText.replace(/\s+/g, ' ').trim();
    if (collapsed.length <= maxChars)
        return collapsed;
    return `${collapsed.slice(0, Math.max(1, maxChars - 1))}…`;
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
