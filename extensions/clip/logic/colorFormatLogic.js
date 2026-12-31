/**
 * extensions/clip/logic/colorFormatLogic.js
 *
 * Pure, GI-independent CSS color parsing and HEX / RGB / HSL format conversion
 * helpers for Nomon Clip quick actions.
 */

const MAX_COLOR_INPUT_LEN = 128;

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_RE = /^(rgba?|hsla?)\(([^()]*)\)$/i;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const PERCENT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)%$/;
const HUE_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:deg)?$/i;

export const COLOR_COPY_ACTIONS = Object.freeze([
    Object.freeze({
        id: 'hex',
        label: 'Copy HEX',
        accessibleName: 'Copy color as HEX',
    }),
    Object.freeze({
        id: 'rgb',
        label: 'Copy RGB',
        accessibleName: 'Copy color as RGB',
    }),
    Object.freeze({
        id: 'hsl',
        label: 'Copy HSL',
        accessibleName: 'Copy color as HSL',
    }),
    Object.freeze({
        id: 'rgba',
        label: 'Copy RGBA',
        accessibleName: 'Copy color as RGBA',
    }),
    Object.freeze({
        id: 'hsla',
        label: 'Copy HSLA',
        accessibleName: 'Copy color as HSLA',
    }),
]);

/**
 * Returns the calm contextual copy actions for a CSS color string:
 * opaque colors show HEX / RGB / HSL; translucent colors surface HEX / RGBA / HSLA
 * so alpha is always preserved cleanly.
 *
 * @param {unknown} input
 * @returns {Array<{id: string, label: string, accessibleName: string}>}
 */
export function getContextualColorCopyActions(input) {
    const parsed = parseCssColor(input);
    if (!parsed)
        return [];
    if (roundAlpha(parsed.a ?? 1) < 1) {
        return [
            COLOR_COPY_ACTIONS[0],
            COLOR_COPY_ACTIONS[3],
            COLOR_COPY_ACTIONS[4],
        ];
    }
    return [
        COLOR_COPY_ACTIONS[0],
        COLOR_COPY_ACTIONS[1],
        COLOR_COPY_ACTIONS[2],
    ];
}

function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    return Math.min(max, Math.max(min, value));
}

function normalizeZero(value) {
    return value === 0 ? 0 : value;
}

function parseAlphaToken(token) {
    if (typeof token !== 'string')
        return null;
    const trimmed = token.trim();
    if (!trimmed)
        return null;

    if (PERCENT_RE.test(trimmed)) {
        const pct = Number(trimmed.slice(0, -1));
        if (!Number.isFinite(pct))
            return null;
        return normalizeZero(clamp(pct / 100, 0, 1));
    }

    if (NUMBER_RE.test(trimmed)) {
        const num = Number(trimmed);
        if (!Number.isFinite(num))
            return null;
        return normalizeZero(clamp(num, 0, 1));
    }

    return null;
}

function parseRgbChannelToken(token) {
    if (typeof token !== 'string')
        return null;
    const trimmed = token.trim();
    if (!trimmed)
        return null;

    if (PERCENT_RE.test(trimmed)) {
        const pct = Number(trimmed.slice(0, -1));
        if (!Number.isFinite(pct) || pct < 0 || pct > 100)
            return null;
        return normalizeZero(Math.round((pct / 100) * 255));
    }

    if (NUMBER_RE.test(trimmed)) {
        const num = Number(trimmed);
        if (!Number.isFinite(num) || num < 0 || num > 255)
            return null;
        return normalizeZero(Math.round(num));
    }

    return null;
}

function parsePercentChannelToken(token) {
    if (typeof token !== 'string')
        return null;
    const trimmed = token.trim();
    if (!PERCENT_RE.test(trimmed))
        return null;
    const pct = Number(trimmed.slice(0, -1));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100)
        return null;
    return normalizeZero(pct);
}

function parseHueToken(token) {
    if (typeof token !== 'string')
        return null;
    const trimmed = token.trim();
    if (!HUE_RE.test(trimmed))
        return null;
    const numericPart = trimmed.toLowerCase().endsWith('deg')
        ? trimmed.slice(0, -3)
        : trimmed;
    const deg = Number(numericPart);
    if (!Number.isFinite(deg) || deg < 0 || deg > 360)
        return null;
    return normalizeZero(deg === 360 ? 0 : deg);
}

/**
 * Splits functional color arguments in either legacy comma-separated syntax
 * (`a, b, c[, alpha]`) or CSS Color 4 space-separated syntax (`a b c [/ alpha]`).
 * Rejects mixed comma + space syntax or trailing delimiters.
 *
 * @param {string} rawArgs
 * @returns {{channels: string[], alpha: string|null}|null}
 */
function splitFunctionalArgs(rawArgs) {
    const trimmed = rawArgs.trim();
    if (!trimmed)
        return null;

    if (trimmed.includes(',')) {
        if (trimmed.includes('/'))
            return null;
        const parts = trimmed.split(',');
        if (parts.length !== 3 && parts.length !== 4)
            return null;
        const cleaned = parts.map(p => p.trim());
        if (cleaned.some(p => p.length === 0))
            return null;
        return {
            channels: cleaned.slice(0, 3),
            alpha: cleaned.length === 4 ? cleaned[3] : null,
        };
    }

    const slashParts = trimmed.split('/');
    if (slashParts.length > 2)
        return null;

    const channels = slashParts[0].trim().split(/\s+/).filter(Boolean);
    if (channels.length !== 3)
        return null;

    let alpha = null;
    if (slashParts.length === 2) {
        const alphaPart = slashParts[1].trim();
        if (!alphaPart || /\s/.test(alphaPart))
            return null;
        alpha = alphaPart;
    }

    return {channels, alpha};
}

function hslToRgb(h, s, l) {
    const sNorm = s / 100;
    const lNorm = l / 100;
    const c = (1 - Math.abs(2 * lNorm - 1)) * sNorm;
    const hPrime = (h % 360) / 60;
    const x = c * (1 - Math.abs((hPrime % 2) - 1));

    let r1 = 0;
    let g1 = 0;
    let b1 = 0;

    if (hPrime >= 0 && hPrime < 1) {
        r1 = c;
        g1 = x;
    } else if (hPrime < 2) {
        r1 = x;
        g1 = c;
    } else if (hPrime < 3) {
        g1 = c;
        b1 = x;
    } else if (hPrime < 4) {
        g1 = x;
        b1 = c;
    } else if (hPrime < 5) {
        r1 = x;
        b1 = c;
    } else {
        r1 = c;
        b1 = x;
    }

    const m = lNorm - c / 2;
    return {
        r: normalizeZero(clamp(Math.round((r1 + m) * 255), 0, 255)),
        g: normalizeZero(clamp(Math.round((g1 + m) * 255), 0, 255)),
        b: normalizeZero(clamp(Math.round((b1 + m) * 255), 0, 255)),
    };
}

function rgbToHsl(r, g, b) {
    const rNorm = r / 255;
    const gNorm = g / 255;
    const bNorm = b / 255;

    const max = Math.max(rNorm, gNorm, bNorm);
    const min = Math.min(rNorm, gNorm, bNorm);
    const delta = max - min;
    const l = (max + min) / 2;

    let h = 0;
    let s = 0;

    if (delta !== 0) {
        s = delta / (1 - Math.abs(2 * l - 1));
        if (max === rNorm)
            h = 60 * (((gNorm - bNorm) / delta) % 6);
        else if (max === gNorm)
            h = 60 * ((bNorm - rNorm) / delta + 2);
        else
            h = 60 * ((rNorm - gNorm) / delta + 4);

        if (h < 0)
            h += 360;
    }

    return {
        h: normalizeZero(Math.round(h) % 360),
        s: normalizeZero(clamp(Math.round(s * 100), 0, 100)),
        l: normalizeZero(clamp(Math.round(l * 100), 0, 100)),
    };
}

function toHexByte(value) {
    return clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
}

function roundAlpha(alpha) {
    const clamped = clamp(alpha, 0, 1);
    return normalizeZero(Math.round(clamped * 1000) / 1000);
}

/**
 * Parses a CSS color string (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`,
 * `rgb()`, `rgba()`, `hsl()`, `hsla()`) into normalized RGBA channels.
 *
 * @param {unknown} input
 * @returns {{r: number, g: number, b: number, a: number}|null}
 */
export function parseCssColor(input) {
    if (typeof input !== 'string')
        return null;

    const trimmed = input.trim();
    if (!trimmed || trimmed.length > MAX_COLOR_INPUT_LEN)
        return null;

    const hexMatch = trimmed.match(HEX_RE);
    if (hexMatch) {
        const digits = hexMatch[1];
        if (digits.length === 3 || digits.length === 4) {
            const r = parseInt(digits[0] + digits[0], 16);
            const g = parseInt(digits[1] + digits[1], 16);
            const b = parseInt(digits[2] + digits[2], 16);
            const a = digits.length === 4
                ? parseInt(digits[3] + digits[3], 16) / 255
                : 1;
            return {r, g, b, a: normalizeZero(clamp(a, 0, 1))};
        }

        const r = parseInt(digits.slice(0, 2), 16);
        const g = parseInt(digits.slice(2, 4), 16);
        const b = parseInt(digits.slice(4, 6), 16);
        const a = digits.length === 8
            ? parseInt(digits.slice(6, 8), 16) / 255
            : 1;
        return {r, g, b, a: normalizeZero(clamp(a, 0, 1))};
    }

    const funcMatch = trimmed.match(FUNC_RE);
    if (!funcMatch)
        return null;

    const fn = funcMatch[1].toLowerCase();
    const args = splitFunctionalArgs(funcMatch[2]);
    if (!args)
        return null;

    let alpha = 1;
    if (args.alpha !== null) {
        alpha = parseAlphaToken(args.alpha);
        if (alpha === null)
            return null;
    }

    if (fn === 'rgb' || fn === 'rgba') {
        const r = parseRgbChannelToken(args.channels[0]);
        const g = parseRgbChannelToken(args.channels[1]);
        const b = parseRgbChannelToken(args.channels[2]);
        if (r === null || g === null || b === null)
            return null;
        return {r, g, b, a: alpha};
    }

    if (fn === 'hsl' || fn === 'hsla') {
        const h = parseHueToken(args.channels[0]);
        const s = parsePercentChannelToken(args.channels[1]);
        const l = parsePercentChannelToken(args.channels[2]);
        if (h === null || s === null || l === null)
            return null;
        const {r, g, b} = hslToRgb(h, s, l);
        return {r, g, b, a: alpha};
    }

    return null;
}

/**
 * Formats a parsed RGBA color as lowercase `#rrggbb` (opaque) or `#rrggbbaa`
 * (when alpha rounds below 255).
 *
 * @param {{r: number, g: number, b: number, a?: number}} color
 * @returns {string}
 */
export function formatColorHex(color) {
    const rHex = toHexByte(color.r);
    const gHex = toHexByte(color.g);
    const bHex = toHexByte(color.b);
    const alphaByte = clamp(Math.round((color.a ?? 1) * 255), 0, 255);
    if (alphaByte < 255)
        return `#${rHex}${gHex}${bHex}${toHexByte(alphaByte)}`;
    return `#${rHex}${gHex}${bHex}`;
}

/**
 * Formats a parsed RGBA color as `rgb(r, g, b)` (opaque) or
 * `rgba(r, g, b, a)` (when rounded alpha is below 1).
 *
 * @param {{r: number, g: number, b: number, a?: number}} color
 * @returns {string}
 */
export function formatColorRgb(color) {
    const r = normalizeZero(clamp(Math.round(color.r), 0, 255));
    const g = normalizeZero(clamp(Math.round(color.g), 0, 255));
    const b = normalizeZero(clamp(Math.round(color.b), 0, 255));
    const alpha = roundAlpha(color.a ?? 1);
    if (alpha < 1)
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Formats a parsed RGBA color as `hsl(h, s%, l%)` (opaque) or
 * `hsla(h, s%, l%, a)` (when rounded alpha is below 1).
 *
 * @param {{r: number, g: number, b: number, a?: number}} color
 * @returns {string}
 */
export function formatColorHsl(color) {
    const r = normalizeZero(clamp(Math.round(color.r), 0, 255));
    const g = normalizeZero(clamp(Math.round(color.g), 0, 255));
    const b = normalizeZero(clamp(Math.round(color.b), 0, 255));
    const {h, s, l} = rgbToHsl(r, g, b);
    const alpha = roundAlpha(color.a ?? 1);
    if (alpha < 1)
        return `hsla(${h}, ${s}%, ${l}%, ${alpha})`;
    return `hsl(${h}, ${s}%, ${l}%)`;
}

/**
 * Formats a parsed RGBA color explicitly as `rgba(r, g, b, a)`, always
 * preserving the normalized alpha channel even when opaque.
 *
 * @param {{r: number, g: number, b: number, a?: number}} color
 * @returns {string}
 */
export function formatColorRgba(color) {
    const r = normalizeZero(clamp(Math.round(color.r), 0, 255));
    const g = normalizeZero(clamp(Math.round(color.g), 0, 255));
    const b = normalizeZero(clamp(Math.round(color.b), 0, 255));
    const alpha = roundAlpha(color.a ?? 1);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Formats a parsed RGBA color explicitly as `hsla(h, s%, l%, a)`, always
 * preserving the normalized alpha channel even when opaque.
 *
 * @param {{r: number, g: number, b: number, a?: number}} color
 * @returns {string}
 */
export function formatColorHsla(color) {
    const r = normalizeZero(clamp(Math.round(color.r), 0, 255));
    const g = normalizeZero(clamp(Math.round(color.g), 0, 255));
    const b = normalizeZero(clamp(Math.round(color.b), 0, 255));
    const {h, s, l} = rgbToHsl(r, g, b);
    const alpha = roundAlpha(color.a ?? 1);
    return `hsla(${h}, ${s}%, ${l}%, ${alpha})`;
}

const FORMAT_HANDLERS = Object.freeze({
    hex: formatColorHex,
    rgb: formatColorRgb,
    hsl: formatColorHsl,
    rgba: formatColorRgba,
    hsla: formatColorHsla,
});

/**
 * Converts a CSS color string into the requested target format (`hex`, `rgb`,
 * `hsl`, `rgba`, or `hsla`).
 *
 * @param {unknown} input
 * @param {'hex'|'rgb'|'hsl'|'rgba'|'hsla'} formatId
 * @returns {{
 *   ok: boolean,
 *   format: 'hex'|'rgb'|'hsl'|'rgba'|'hsla'|null,
 *   value: string,
 *   reason: null|'unknown-format'|'invalid-color',
 * }}
 */
export function convertCssColor(input, formatId) {
    const normalizedFormat = typeof formatId === 'string'
        ? formatId.trim().toLowerCase()
        : '';
    const formatter = Object.prototype.hasOwnProperty.call(FORMAT_HANDLERS, normalizedFormat)
        ? FORMAT_HANDLERS[normalizedFormat]
        : null;
    if (!formatter) {
        return {
            ok: false,
            format: null,
            value: '',
            reason: 'unknown-format',
        };
    }

    const parsed = parseCssColor(input);
    if (!parsed) {
        return {
            ok: false,
            format: normalizedFormat,
            value: '',
            reason: 'invalid-color',
        };
    }

    return {
        ok: true,
        format: normalizedFormat,
        value: formatter(parsed),
        reason: null,
    };
}

/**
 * Convenience helper returning all five formatted representations (`hex`,
 * `rgb`, `hsl`, `rgba`, `hsla`) for a valid CSS color string, or `null` if invalid.
 *
 * @param {unknown} input
 * @returns {{hex: string, rgb: string, hsl: string, rgba: string, hsla: string}|null}
 */
export function formatAllColorFormats(input) {
    const parsed = parseCssColor(input);
    if (!parsed)
        return null;
    return {
        hex: formatColorHex(parsed),
        rgb: formatColorRgb(parsed),
        hsl: formatColorHsl(parsed),
        rgba: formatColorRgba(parsed),
        hsla: formatColorHsla(parsed),
    };
}
