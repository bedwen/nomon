/**
 * logic/mediaAccentLogic.js
 *
 * Pure, dependency-free color validation, WCAG contrast selection, compact
 * audio icon resolution, and inline St CSS style builders for the Nomon
 * Island compact media badge, ambient pill glow, and standalone Bluetooth
 * indicator.
 *
 * Zero GI imports so this module can be unit-tested directly in GJS.
 */

export const DEFAULT_MEDIA_ACCENT_COLOR = '#78aeed';

const HEX6_RE = /^#[0-9a-f]{6}$/;
const HEX3_RE = /^#[0-9a-f]{3}$/;
const DARK_PILL_BG_RGB = {r: 10, g: 10, b: 12};
const LIGHT_PILL_BG_RGB = {r: 245, g: 245, b: 247};
const DARK_ICON_WHITE = '#ffffff';
const LIGHT_ICON_INK = '#1d1d1f';
const DARK_MUTED_ICON_COLOR = 'rgba(255, 255, 255, 0.78)';
const LIGHT_MUTED_ICON_COLOR = 'rgba(29, 29, 31, 0.72)';
const MIN_ICON_CONTRAST_RATIO = 4.5;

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

function computeRelativeLuminance({r, g, b}) {
    return (
        0.2126 * linearizeSrgb(r) +
        0.7152 * linearizeSrgb(g) +
        0.0722 * linearizeSrgb(b)
    );
}

function computeContrastRatio(rgbA, rgbB) {
    const lumA = computeRelativeLuminance(rgbA);
    const lumB = computeRelativeLuminance(rgbB);
    const lighter = Math.max(lumA, lumB);
    const darker = Math.min(lumA, lumB);
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Picks a high-contrast foreground icon color (`#0a0a0c` or `#ffffff`)
 * against the supplied background hex color using WCAG relative luminance.
 */
export function computeContrastInkColor(hex) {
    const luminance = computeRelativeLuminance(parseHexRgb(hex));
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
 * Adjusts an accent hex color so a bare symbolic icon keeps readable WCAG AA
 * contrast (>= 4.5:1) against the dark or light compact pill surface while
 * harmonizing with the media ambient glow.
 */
export function computeReadableAccentInkColor(rawColor, {dark = true} = {}) {
    const color = normalizeHexColor(rawColor);
    const rgb = parseHexRgb(color);
    const surface = dark ? DARK_PILL_BG_RGB : LIGHT_PILL_BG_RGB;
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);

    if (hsl.s < 0.06)
        return dark ? DARK_ICON_WHITE : LIGHT_ICON_INK;

    if (computeContrastRatio(rgb, surface) >= MIN_ICON_CONTRAST_RATIO)
        return color;

    let low = dark ? hsl.l : 0.14;
    let high = dark ? 0.92 : hsl.l;
    let bestRgb = hslToRgb(hsl.h, Math.max(0.25, hsl.s), dark ? 0.92 : 0.14);

    for (let i = 0; i < 16; i += 1) {
        const mid = (low + high) / 2;
        const candidate = hslToRgb(hsl.h, hsl.s, mid);
        const ratio = computeContrastRatio(candidate, surface);
        if (ratio >= MIN_ICON_CONTRAST_RATIO) {
            bestRgb = candidate;
            if (dark)
                high = mid;
            else
                low = mid;
        } else if (dark) {
            low = mid;
        } else {
            high = mid;
        }
    }

    if (computeContrastRatio(bestRgb, surface) < MIN_ICON_CONTRAST_RATIO)
        return dark ? DARK_ICON_WHITE : LIGHT_ICON_INK;

    return rgbToHex(bestRgb.r, bestRgb.g, bestRgb.b);
}

/**
 * Resolves the compact pill audio icon kind and fallback symbolic icon name
 * for speaker vs Bluetooth output in unmuted and muted states.
 */
export function resolveCompactAudioIcon({bluetoothConnected = false, muted = false} = {}) {
    const isMuted = Boolean(muted);
    if (bluetoothConnected) {
        return {
            kind: 'bluetooth',
            muted: isMuted,
            iconName: isMuted ? 'bluetooth-disabled-symbolic' : 'bluetooth-active-symbolic',
        };
    }
    return {
        kind: 'speaker',
        muted: isMuted,
        iconName: isMuted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic',
    };
}

/**
 * Builds inline St CSS strings for the compact media capsule ambient layers,
 * bare media icon, and standalone Bluetooth indicator.
 */
export function buildMediaAccentStyles(rawColor, {dark = true, paused = false, muted = false} = {}) {
    const color = normalizeHexColor(rawColor);
    const primary = parseHexRgb(color);
    const secondary = deriveSecondaryGlowRgb(primary);
    const aStart = dark ? '0.28' : '0.22';
    const aEnd = '0.03';
    const bStart = '0.03';
    const bEnd = dark ? '0.22' : '0.16';

    const ambientAStyle =
        `border-radius: 999px; background-gradient-direction: horizontal; ` +
        `background-gradient-start: rgba(${primary.r}, ${primary.g}, ${primary.b}, ${aStart}); ` +
        `background-gradient-end: rgba(${primary.r}, ${primary.g}, ${primary.b}, ${aEnd});`;

    const ambientBStyle =
        `border-radius: 999px; background-gradient-direction: horizontal; ` +
        `background-gradient-start: rgba(${secondary.r}, ${secondary.g}, ${secondary.b}, ${bStart}); ` +
        `background-gradient-end: rgba(${secondary.r}, ${secondary.g}, ${secondary.b}, ${bEnd});`;

    const cleanInk = dark ? DARK_ICON_WHITE : LIGHT_ICON_INK;
    const mutedInk = dark ? DARK_MUTED_ICON_COLOR : LIGHT_MUTED_ICON_COLOR;

    const badgeStyle = 'background-color: transparent;';
    let iconColor = cleanInk;
    if (muted)
        iconColor = mutedInk;
    else if (!paused)
        iconColor = computeReadableAccentInkColor(color, {dark});
    const iconStyle = `color: ${iconColor};`;

    const btBadgeStyle = 'background-color: transparent;';
    const btIconStyle = `color: ${muted ? mutedInk : cleanInk};`;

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
