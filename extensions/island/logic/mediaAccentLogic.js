/**
 * logic/mediaAccentLogic.js
 *
 * Pure, dependency-free color validation, WCAG contrast selection, and
 * inline St CSS style builders for the Nomon Island compact media badge,
 * ambient pill glow, and standalone Bluetooth capsule.
 *
 * Zero GI imports so this module can be unit-tested directly in GJS.
 */

export const DEFAULT_MEDIA_ACCENT_COLOR = '#78aeed';

const HEX6_RE = /^#[0-9a-f]{6}$/;
const HEX3_RE = /^#[0-9a-f]{3}$/;

function clampChannel(value) {
    if (!Number.isFinite(value))
        return 0;
    return Math.min(255, Math.max(0, Math.round(value)));
}

function channelToHex(value) {
    return clampChannel(value).toString(16).padStart(2, '0');
}

function linearizeSrgb(channel) {
    const s = clampChannel(channel) / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/**
 * Validates and normalizes a CSS hex color string to lowercase `#rrggbb`.
 * Accepts `#RRGGBB` and `#RGB`; returns `fallback` on any invalid input.
 */
export function normalizeHexColor(raw, fallback = DEFAULT_MEDIA_ACCENT_COLOR) {
    if (typeof raw !== 'string')
        return fallback;
    const trimmed = raw.trim().toLowerCase();
    if (HEX6_RE.test(trimmed))
        return trimmed;
    if (HEX3_RE.test(trimmed)) {
        const [, r, g, b] = trimmed;
        return `#${r}${r}${g}${g}${b}${b}`;
    }
    return fallback;
}

/**
 * Parses a valid hex color (falling back to DEFAULT_MEDIA_ACCENT_COLOR)
 * into integer `{r, g, b}` channels in [0, 255].
 */
export function parseHexRgb(hex) {
    const normalized = normalizeHexColor(hex);
    return {
        r: parseInt(normalized.slice(1, 3), 16),
        g: parseInt(normalized.slice(3, 5), 16),
        b: parseInt(normalized.slice(5, 7), 16),
    };
}

/**
 * Converts integer `{r, g, b}` channels (clamped to 0..255) to lowercase `#rrggbb`.
 */
export function rgbToHex(r, g, b) {
    return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`;
}

/**
 * Picks a high-contrast foreground icon color (`#0a0a0c` or `#ffffff`)
 * against the supplied background hex color using WCAG relative luminance.
 */
export function computeContrastInkColor(hex) {
    const {r, g, b} = parseHexRgb(hex);
    const luminance =
        0.2126 * linearizeSrgb(r) +
        0.7152 * linearizeSrgb(g) +
        0.0722 * linearizeSrgb(b);
    return luminance > 0.36 ? '#0a0a0c' : '#ffffff';
}

function rgbToHsl(r, g, b) {
    const rn = clampChannel(r) / 255;
    const gn = clampChannel(g) / 255;
    const bn = clampChannel(b) / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const delta = max - min;
    const l = (max + min) / 2;

    if (delta === 0)
        return {h: 0, s: 0, l};

    const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let h;
    if (max === rn)
        h = ((gn - bn) / delta) + (gn < bn ? 6 : 0);
    else if (max === gn)
        h = ((bn - rn) / delta) + 2;
    else
        h = ((rn - gn) / delta) + 4;
    h *= 60;
    return {h, s, l};
}

function hslToRgb(h, s, l) {
    const hue = ((h % 360) + 360) % 360;
    if (s <= 0) {
        const gray = clampChannel(l * 255);
        return {r: gray, g: gray, b: gray};
    }

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hueToChannel = t => {
        let wrapped = t;
        if (wrapped < 0)
            wrapped += 1;
        if (wrapped > 1)
            wrapped -= 1;
        if (wrapped < 1 / 6)
            return p + (q - p) * 6 * wrapped;
        if (wrapped < 1 / 2)
            return q;
        if (wrapped < 2 / 3)
            return p + (q - p) * (2 / 3 - wrapped) * 6;
        return p;
    };

    const hk = hue / 360;
    return {
        r: clampChannel(hueToChannel(hk + 1 / 3) * 255),
        g: clampChannel(hueToChannel(hk) * 255),
        b: clampChannel(hueToChannel(hk - 1 / 3) * 255),
    };
}

/**
 * Derives a secondary glow color shifted by +24 degrees in hue so the two
 * crossfading ambient gradient layers create a cohesive multi-tone sheen.
 */
export function deriveSecondaryGlowRgb({r, g, b}) {
    const hsl = rgbToHsl(r, g, b);
    const shiftedHue = (hsl.h + 24) % 360;
    const sat = hsl.s < 0.08 ? hsl.s : Math.max(0.25, hsl.s);
    const light = Math.min(0.75, Math.max(0.35, hsl.l));
    return hslToRgb(shiftedHue, sat, light);
}

/**
 * Builds inline St CSS strings for the compact media capsule ambient layers,
 * circular status badge/icon, and standalone Bluetooth badge.
 */
export function buildMediaAccentStyles(rawColor, {dark = true, paused = false} = {}) {
    const color = normalizeHexColor(rawColor);
    const primary = parseHexRgb(color);
    const secondary = deriveSecondaryGlowRgb(primary);
    const aStart = dark ? '0.28' : '0.22';
    const aEnd = '0.03';
    const bStart = '0.03';
    const bEnd = dark ? '0.22' : '0.16';
    const btAlpha = dark ? '0.20' : '0.15';

    const ambientAStyle =
        `border-radius: 999px; background-gradient-direction: horizontal; ` +
        `background-gradient-start: rgba(${primary.r}, ${primary.g}, ${primary.b}, ${aStart}); ` +
        `background-gradient-end: rgba(${primary.r}, ${primary.g}, ${primary.b}, ${aEnd});`;

    const ambientBStyle =
        `border-radius: 999px; background-gradient-direction: horizontal; ` +
        `background-gradient-start: rgba(${secondary.r}, ${secondary.g}, ${secondary.b}, ${bStart}); ` +
        `background-gradient-end: rgba(${secondary.r}, ${secondary.g}, ${secondary.b}, ${bEnd});`;

    const badgeStyle = paused
        ? `background-color: ${dark ? '#ffd60a' : '#b57600'};`
        : `background-color: ${color};`;

    const iconStyle = paused
        ? `color: ${dark ? '#0a0a0c' : '#ffffff'};`
        : `color: ${computeContrastInkColor(color)};`;

    const btBadgeStyle = `background-color: rgba(${primary.r}, ${primary.g}, ${primary.b}, ${btAlpha});`;
    const btIconStyle = `color: ${color};`;

    return {
        color,
        ambientAStyle,
        ambientBStyle,
        badgeStyle,
        iconStyle,
        btBadgeStyle,
        btIconStyle,
    };
}
