/**
 * shared/themeLogic.js
 *
 * Pure, zero-dependency color math, theme configuration validation, GNOME
 * accent/surface mapping, and effective palette resolution for all Nomon apps
 * and GNOME Shell extensions.
 *
 * Zero gi://, resource:///, ui/, or services/ imports.
 */

export const THEME_CONFIG_VERSION = 1;

export const THEME_MODES = Object.freeze({
    SYSTEM: 'system',
    DARK: 'dark',
    LIGHT: 'light',
});

export const THEME_SURFACE_PRESETS = Object.freeze({
    OBSIDIAN: 'obsidian',
    GNOME: 'gnome',
    GRAPHITE: 'graphite',
    MIDNIGHT: 'midnight',
    CUSTOM: 'custom',
});

export const THEME_ACCENT_MODES = Object.freeze({
    NOMON: 'nomon',
    GNOME: 'gnome',
    PRESET: 'preset',
    CUSTOM: 'custom',
});

export const ACCENT_PRESETS = Object.freeze([
    Object.freeze({id: 'blue', label: 'Blue', dark: '#78aeed', light: '#1c71d8'}),
    Object.freeze({id: 'teal', label: 'Teal', dark: '#5cd1d8', light: '#167a80'}),
    Object.freeze({id: 'green', label: 'Green', dark: '#57e389', light: '#1f7a44'}),
    Object.freeze({id: 'yellow', label: 'Yellow', dark: '#f6d32d', light: '#9a6700'}),
    Object.freeze({id: 'orange', label: 'Orange', dark: '#ff9f43', light: '#b85000'}),
    Object.freeze({id: 'red', label: 'Red', dark: '#ff7b72', light: '#c01c28'}),
    Object.freeze({id: 'pink', label: 'Pink', dark: '#f67bc2', light: '#b02875'}),
    Object.freeze({id: 'purple', label: 'Purple', dark: '#c084fc', light: '#7a33b5'}),
    Object.freeze({id: 'brown', label: 'Brown', dark: '#c9a684', light: '#7a5436'}),
    Object.freeze({id: 'slate', label: 'Slate', dark: '#9aaec4', light: '#4e6278'}),
]);

export const GNOME_ACCENT_COLOR_MAP = Object.freeze({
    blue: Object.freeze({dark: '#78aeed', light: '#1c71d8'}),
    teal: Object.freeze({dark: '#5cd1d8', light: '#167a80'}),
    green: Object.freeze({dark: '#57e389', light: '#1f7a44'}),
    yellow: Object.freeze({dark: '#f6d32d', light: '#9a6700'}),
    orange: Object.freeze({dark: '#ff9f43', light: '#b85000'}),
    red: Object.freeze({dark: '#ff7b72', light: '#c01c28'}),
    pink: Object.freeze({dark: '#f67bc2', light: '#b02875'}),
    purple: Object.freeze({dark: '#c084fc', light: '#7a33b5'}),
    slate: Object.freeze({dark: '#9aaec4', light: '#4e6278'}),
    brown: Object.freeze({dark: '#c9a684', light: '#7a5436'}),
    bark: Object.freeze({dark: '#c2a78f', light: '#6f5946'}),
    sage: Object.freeze({dark: '#98b498', light: '#4f6d50'}),
    olive: Object.freeze({dark: '#a5b57c', light: '#4f6629'}),
    viridian: Object.freeze({dark: '#58b39b', light: '#1a6e59'}),
    prussiangreen: Object.freeze({dark: '#67b0b8', light: '#24666e'}),
    magenta: Object.freeze({dark: '#db7bbf', light: '#9c2d7c'}),
    wartybrown: Object.freeze({dark: '#c9a684', light: '#7a5436'}),
});

export const SURFACE_PRESET_SPECS = Object.freeze({
    [THEME_SURFACE_PRESETS.OBSIDIAN]: Object.freeze({
        id: THEME_SURFACE_PRESETS.OBSIDIAN,
        label: 'Obsidian (Default)',
        darkHex: '#0a0a0c',
        lightHex: '#fafafa',
    }),
    [THEME_SURFACE_PRESETS.GNOME]: Object.freeze({
        id: THEME_SURFACE_PRESETS.GNOME,
        label: 'GNOME Neutral',
        darkHex: '#1e1e22',
        lightHex: '#fafafa',
    }),
    [THEME_SURFACE_PRESETS.GRAPHITE]: Object.freeze({
        id: THEME_SURFACE_PRESETS.GRAPHITE,
        label: 'Graphite',
        darkHex: '#18181b',
        lightHex: '#f4f4f5',
    }),
    [THEME_SURFACE_PRESETS.MIDNIGHT]: Object.freeze({
        id: THEME_SURFACE_PRESETS.MIDNIGHT,
        label: 'Midnight',
        darkHex: '#0d1117',
        lightHex: '#f3f6fa',
    }),
    [THEME_SURFACE_PRESETS.CUSTOM]: Object.freeze({
        id: THEME_SURFACE_PRESETS.CUSTOM,
        label: 'Custom',
        darkHex: '#0a0a0c',
        lightHex: '#fafafa',
    }),
});

export const DEFAULT_THEME_CONFIG = Object.freeze({
    version: THEME_CONFIG_VERSION,
    mode: THEME_MODES.SYSTEM,
    syncGnomeTheme: false,
    surfacePreset: THEME_SURFACE_PRESETS.OBSIDIAN,
    customSurfaceHex: '#0a0a0c',
    accentMode: THEME_ACCENT_MODES.NOMON,
    accentPreset: 'blue',
    customAccentHex: '#78aeed',
    accentActiveControls: true,
});

const VALID_MODES = new Set(Object.values(THEME_MODES));
const VALID_SURFACE_PRESETS = new Set(Object.values(THEME_SURFACE_PRESETS));
const VALID_ACCENT_MODES = new Set(Object.values(THEME_ACCENT_MODES));
const ACCENT_PRESET_MAP = new Map(ACCENT_PRESETS.map(entry => [entry.id, entry]));

const BASE_DARK_PALETTE = Object.freeze({
    surfaceBase: '#0a0a0c',
    surfaceMenu: 'rgba(11, 11, 13, 0.97)',
    surfaceCard: 'rgba(255, 255, 255, 0.06)',
    surfaceControl: 'rgba(255, 255, 255, 0.09)',
    surfaceControlHover: 'rgba(255, 255, 255, 0.18)',
    surfaceControlPress: 'rgba(255, 255, 255, 0.26)',
    surfaceDisabled: 'rgba(255, 255, 255, 0.04)',
    borderSubtle: 'rgba(255, 255, 255, 0.05)',
    borderCard: 'rgba(255, 255, 255, 0.07)',
    borderExpanded: 'rgba(255, 255, 255, 0.08)',
    inkHighlight: '#ffffff',
    inkPrimary: '#f5f5f7',
    inkSecondary: 'rgba(245, 245, 247, 0.84)',
    inkMuted: 'rgba(245, 245, 247, 0.56)',
    inkDisabled: 'rgba(245, 245, 247, 0.34)',
    inkOnActive: '#0a0a0c',
    activeBg: '#ffffff',
    activeBgHover: 'rgba(255, 255, 255, 0.90)',
    focusAccent: '#78aeed',
    focusRing: 'rgba(120, 174, 237, 0.95)',
    semanticDanger: '#ff453a',
    semanticWarning: '#ff9f0a',
    semanticNotice: '#ffd60a',
});

const BASE_LIGHT_PALETTE = Object.freeze({
    surfaceBase: '#fafafa',
    surfaceMenu: 'rgba(255, 255, 255, 0.98)',
    surfaceCard: '#ffffff',
    surfaceControl: 'rgba(0, 0, 0, 0.06)',
    surfaceControlHover: 'rgba(0, 0, 0, 0.11)',
    surfaceControlPress: 'rgba(0, 0, 0, 0.16)',
    surfaceDisabled: 'rgba(0, 0, 0, 0.04)',
    borderSubtle: 'rgba(0, 0, 0, 0.08)',
    borderCard: 'rgba(0, 0, 0, 0.12)',
    borderExpanded: 'rgba(0, 0, 0, 0.16)',
    inkHighlight: '#0a0a0c',
    inkPrimary: '#1c1c1e',
    inkSecondary: 'rgba(28, 28, 30, 0.80)',
    inkMuted: 'rgba(28, 28, 30, 0.58)',
    inkDisabled: 'rgba(28, 28, 30, 0.36)',
    inkOnActive: '#ffffff',
    activeBg: '#1c1c1e',
    activeBgHover: 'rgba(28, 28, 30, 0.88)',
    focusAccent: '#1c71d8',
    focusRing: 'rgba(28, 113, 216, 0.95)',
    semanticDanger: '#c01c28',
    semanticWarning: '#ae5f00',
    semanticNotice: '#9a6700',
});

const BASE_HC_DARK_PALETTE = Object.freeze({
    surfaceBase: '#000000',
    surfaceMenu: '#000000',
    surfaceCard: '#121214',
    surfaceControl: '#1c1c20',
    surfaceControlHover: '#2e2e34',
    surfaceControlPress: '#404048',
    surfaceDisabled: '#0d0d0f',
    borderSubtle: 'rgba(255, 255, 255, 0.55)',
    borderCard: 'rgba(255, 255, 255, 0.80)',
    borderExpanded: '#ffffff',
    inkHighlight: '#ffffff',
    inkPrimary: '#ffffff',
    inkSecondary: 'rgba(255, 255, 255, 0.94)',
    inkMuted: 'rgba(255, 255, 255, 0.84)',
    inkDisabled: 'rgba(255, 255, 255, 0.55)',
    inkOnActive: '#000000',
    activeBg: '#ffffff',
    activeBgHover: 'rgba(255, 255, 255, 0.90)',
    focusAccent: '#99c1f1',
    focusRing: '#ffffff',
    semanticDanger: '#ff7b72',
    semanticWarning: '#ffb84d',
    semanticNotice: '#ffe066',
});

const BASE_HC_LIGHT_PALETTE = Object.freeze({
    surfaceBase: '#ffffff',
    surfaceMenu: '#ffffff',
    surfaceCard: '#f6f6f7',
    surfaceControl: '#ececef',
    surfaceControlHover: '#dcdce2',
    surfaceControlPress: '#c8c8d0',
    surfaceDisabled: '#f2f2f4',
    borderSubtle: 'rgba(0, 0, 0, 0.55)',
    borderCard: 'rgba(0, 0, 0, 0.80)',
    borderExpanded: '#000000',
    inkHighlight: '#000000',
    inkPrimary: '#000000',
    inkSecondary: 'rgba(0, 0, 0, 0.92)',
    inkMuted: 'rgba(0, 0, 0, 0.82)',
    inkDisabled: 'rgba(0, 0, 0, 0.55)',
    inkOnActive: '#ffffff',
    activeBg: '#000000',
    activeBgHover: 'rgba(0, 0, 0, 0.86)',
    focusAccent: '#0b4ea2',
    focusRing: '#000000',
    semanticDanger: '#a51d2d',
    semanticWarning: '#8a4500',
    semanticNotice: '#6e4900',
});

function clampByte(n) {
    return Math.min(255, Math.max(0, Math.round(n)));
}

function clampUnit(n) {
    return Math.min(1, Math.max(0, n));
}

/**
 * Normalizes a hex color string (`#rgb`, `#rrggbb`, with or without leading `#`)
 * to lowercase `#rrggbb`. Returns `fallback` when invalid.
 *
 * @param {string|null|undefined} raw
 * @param {string|null} [fallback=null]
 * @returns {string|null}
 */
export function normalizeHexColor(raw, fallback = null) {
    if (typeof raw !== 'string')
        return fallback;
    const trimmed = raw.trim();
    if (!trimmed)
        return fallback;

    const bare = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
    if (/^[0-9a-f]{3}$/i.test(bare)) {
        const [r, g, b] = bare.toLowerCase();
        return `#${r}${r}${g}${g}${b}${b}`;
    }
    if (/^[0-9a-f]{6}$/i.test(bare))
        return `#${bare.toLowerCase()}`;

    return fallback;
}

/**
 * Converts a hex color string to an `[r, g, b]` tuple in `[0..255]`.
 *
 * @param {string} hex
 * @returns {[number, number, number]}
 */
export function hexToRgb(hex) {
    const normalized = normalizeHexColor(hex, '#000000');
    return [
        parseInt(normalized.slice(1, 3), 16),
        parseInt(normalized.slice(3, 5), 16),
        parseInt(normalized.slice(5, 7), 16),
    ];
}

/**
 * Converts an `[r, g, b]` tuple in `[0..255]` to lowercase `#rrggbb`.
 *
 * @param {readonly number[]} rgb
 * @returns {string}
 */
export function rgbToHex(rgb) {
    const r = clampByte(rgb?.[0] ?? 0).toString(16).padStart(2, '0');
    const g = clampByte(rgb?.[1] ?? 0).toString(16).padStart(2, '0');
    const b = clampByte(rgb?.[2] ?? 0).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
}

/**
 * Formats an `[r, g, b]` tuple and alpha as a CSS `rgba(r, g, b, a)` string.
 *
 * @param {readonly number[]} rgb
 * @param {number} [alpha=1]
 * @returns {string}
 */
export function rgbaString(rgb, alpha = 1) {
    const r = clampByte(rgb?.[0] ?? 0);
    const g = clampByte(rgb?.[1] ?? 0);
    const b = clampByte(rgb?.[2] ?? 0);
    const a = Number(clampUnit(alpha).toFixed(2));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * Linearly interpolates between two RGB tuples (`t=0` -> A, `t=1` -> B).
 *
 * @param {readonly number[]} rgbA
 * @param {readonly number[]} rgbB
 * @param {number} t
 * @returns {[number, number, number]}
 */
export function mixRgb(rgbA, rgbB, t) {
    const f = clampUnit(t);
    return [
        clampByte(rgbA[0] + (rgbB[0] - rgbA[0]) * f),
        clampByte(rgbA[1] + (rgbB[1] - rgbA[1]) * f),
        clampByte(rgbA[2] + (rgbB[2] - rgbA[2]) * f),
    ];
}

/**
 * Computes WCAG 2.1 relative luminance for an `[r, g, b]` tuple in `[0..255]`.
 *
 * @param {readonly number[]} rgb
 * @returns {number}
 */
export function relativeLuminance(rgb) {
    const linearize = channel => {
        const s = clampUnit((channel ?? 0) / 255);
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const r = linearize(rgb[0]);
    const g = linearize(rgb[1]);
    const b = linearize(rgb[2]);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Computes WCAG 2.1 contrast ratio between two RGB tuples (`>= 1`).
 *
 * @param {readonly number[]} rgbA
 * @param {readonly number[]} rgbB
 * @returns {number}
 */
export function contrastRatio(rgbA, rgbB) {
    const lumA = relativeLuminance(rgbA);
    const lumB = relativeLuminance(rgbB);
    const lighter = Math.max(lumA, lumB);
    const darker = Math.min(lumA, lumB);
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Picks pure white (`#ffffff`) or obsidian (`#0a0a0c`) depending on which
 * achieves higher WCAG contrast against `bgRgb`.
 *
 * @param {readonly number[]} bgRgb
 * @returns {'#ffffff'|'#0a0a0c'}
 */
export function pickContrastingInk(bgRgb) {
    const whiteContrast = contrastRatio(bgRgb, [255, 255, 255]);
    const darkContrast = contrastRatio(bgRgb, [10, 10, 12]);
    return whiteContrast >= darkContrast ? '#ffffff' : '#0a0a0c';
}

/**
 * Resolves a GNOME desktop `accent-color` name (and optional live RGBA hex) to
 * a calibrated `#rrggbb` hex string for the active dark/light polarity.
 *
 * @param {string|null|undefined} accentName
 * @param {object} [options]
 * @param {boolean} [options.dark=true]
 * @param {string|null} [options.rgbaHex=null]
 * @returns {string}
 */
export function resolveGnomeAccentHex(accentName, {dark = true, rgbaHex = null} = {}) {
    const liveHex = normalizeHexColor(rgbaHex, null);
    if (liveHex)
        return liveHex;

    const key = typeof accentName === 'string' ? accentName.trim().toLowerCase() : '';
    const mapped = GNOME_ACCENT_COLOR_MAP[key] ?? GNOME_ACCENT_COLOR_MAP.blue;
    return dark ? mapped.dark : mapped.light;
}

/**
 * Sanitizes an optionally sampled GNOME Shell/toolkit surface color hex.
 * Rejects invalid strings, pure `#000000` in dark mode (often a top bar), and
 * overly dark surfaces in light mode, falling back to `SURFACE_PRESET_SPECS.gnome`.
 *
 * @param {string|null|undefined} rawHex
 * @param {boolean} [dark=true]
 * @returns {string}
 */
export function sanitizeGnomeSurfaceHex(rawHex, dark = true) {
    const fallback = dark
        ? SURFACE_PRESET_SPECS[THEME_SURFACE_PRESETS.GNOME].darkHex
        : SURFACE_PRESET_SPECS[THEME_SURFACE_PRESETS.GNOME].lightHex;
    const normalized = normalizeHexColor(rawHex, null);
    if (!normalized)
        return fallback;

    const rgb = hexToRgb(normalized);
    const lum = relativeLuminance(rgb);
    if (dark) {
        if (normalized === '#000000' || lum > 0.25)
            return fallback;
    } else {
        if (lum < 0.55)
            return fallback;
    }
    return normalized;
}

/**
 * Ensures an accent color maintains legible contrast against `surfaceRgb` by
 * gently nudging it toward white or dark ink when contrast drops below `minRatio`.
 *
 * @param {string} accentHex
 * @param {readonly number[]} surfaceRgb
 * @param {boolean} surfaceIsDark
 * @param {number} [minRatio=3.0]
 * @returns {string}
 */
function ensureAccentContrast(accentHex, surfaceRgb, surfaceIsDark, minRatio = 3.0) {
    let rgb = hexToRgb(accentHex);
    if (contrastRatio(rgb, surfaceRgb) >= minRatio)
        return rgbToHex(rgb);

    const target = surfaceIsDark ? [255, 255, 255] : [10, 10, 12];
    for (let step = 1; step <= 8; step++) {
        const candidate = mixRgb(rgb, target, step * 0.1);
        if (contrastRatio(candidate, surfaceRgb) >= minRatio)
            return rgbToHex(candidate);
    }
    return rgbToHex(mixRgb(rgb, target, 0.7));
}

/**
 * Normalizes and validates an arbitrary raw theme configuration object into a
 * frozen canonical config object.
 *
 * @param {object|null|undefined} raw
 * @returns {Readonly<typeof DEFAULT_THEME_CONFIG>}
 */
export function normalizeThemeConfig(raw = null) {
    const src = raw && typeof raw === 'object' ? raw : {};

    const mode = VALID_MODES.has(src.mode)
        ? src.mode
        : DEFAULT_THEME_CONFIG.mode;
    const syncGnomeTheme = typeof src.syncGnomeTheme === 'boolean'
        ? src.syncGnomeTheme
        : DEFAULT_THEME_CONFIG.syncGnomeTheme;
    const surfacePreset = VALID_SURFACE_PRESETS.has(src.surfacePreset)
        ? src.surfacePreset
        : DEFAULT_THEME_CONFIG.surfacePreset;
    const customSurfaceHex = normalizeHexColor(
        src.customSurfaceHex,
        DEFAULT_THEME_CONFIG.customSurfaceHex
    );
    const accentMode = VALID_ACCENT_MODES.has(src.accentMode)
        ? src.accentMode
        : DEFAULT_THEME_CONFIG.accentMode;
    const accentPresetRaw = typeof src.accentPreset === 'string'
        ? src.accentPreset.trim().toLowerCase()
        : '';
    const accentPreset = ACCENT_PRESET_MAP.has(accentPresetRaw)
        ? accentPresetRaw
        : DEFAULT_THEME_CONFIG.accentPreset;
    const customAccentHex = normalizeHexColor(
        src.customAccentHex,
        DEFAULT_THEME_CONFIG.customAccentHex
    );
    const accentActiveControls = typeof src.accentActiveControls === 'boolean'
        ? src.accentActiveControls
        : DEFAULT_THEME_CONFIG.accentActiveControls;

    return Object.freeze({
        version: THEME_CONFIG_VERSION,
        mode,
        syncGnomeTheme,
        surfacePreset,
        customSurfaceHex,
        accentMode,
        accentPreset,
        customAccentHex,
        accentActiveControls,
    });
}

/**
 * Safely parses JSON text into a normalized frozen theme config. Returns
 * `DEFAULT_THEME_CONFIG` on malformed input or non-object roots.
 *
 * @param {string|null|undefined} text
 * @returns {Readonly<typeof DEFAULT_THEME_CONFIG>}
 */
export function parseThemeConfigJson(text) {
    if (typeof text !== 'string' || !text.trim())
        return DEFAULT_THEME_CONFIG;
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            return DEFAULT_THEME_CONFIG;
        return normalizeThemeConfig(parsed);
    } catch {
        return DEFAULT_THEME_CONFIG;
    }
}

/**
 * Serializes a theme config into deterministic pretty-printed JSON with a
 * trailing newline.
 *
 * @param {object|null|undefined} config
 * @returns {string}
 */
export function serializeThemeConfig(config) {
    const normalized = normalizeThemeConfig(config);
    return `${JSON.stringify(normalized, null, 2)}\n`;
}

/**
 * Returns true when `config` matches `DEFAULT_THEME_CONFIG` after normalization.
 *
 * @param {object|null|undefined} config
 * @returns {boolean}
 */
export function isDefaultThemeConfig(config) {
    const n = normalizeThemeConfig(config);
    return n.mode === DEFAULT_THEME_CONFIG.mode &&
        n.syncGnomeTheme === DEFAULT_THEME_CONFIG.syncGnomeTheme &&
        n.surfacePreset === DEFAULT_THEME_CONFIG.surfacePreset &&
        n.customSurfaceHex === DEFAULT_THEME_CONFIG.customSurfaceHex &&
        n.accentMode === DEFAULT_THEME_CONFIG.accentMode &&
        n.accentPreset === DEFAULT_THEME_CONFIG.accentPreset &&
        n.customAccentHex === DEFAULT_THEME_CONFIG.customAccentHex &&
        n.accentActiveControls === DEFAULT_THEME_CONFIG.accentActiveControls;
}

function readBoolProp(obj, keys, fallback) {
    if (!obj || typeof obj !== 'object')
        return fallback;
    for (const key of keys) {
        if (typeof obj[key] === 'boolean')
            return obj[key];
    }
    return fallback;
}

function resolveSystemDark(systemTheme, gnomeTheme) {
    if (typeof gnomeTheme?.dark === 'boolean')
        return gnomeTheme.dark;
    if (typeof gnomeTheme?.colorScheme === 'string') {
        return gnomeTheme.colorScheme.trim().toLowerCase() !== 'prefer-light';
    }
    if (systemTheme && typeof systemTheme === 'object') {
        if (typeof systemTheme.dark === 'boolean')
            return systemTheme.dark;
        if (typeof systemTheme.get_dark === 'function')
            return Boolean(systemTheme.get_dark());
    }
    return true;
}

function resolveSystemHighContrast(systemTheme, gnomeTheme) {
    if (typeof gnomeTheme?.highContrast === 'boolean')
        return gnomeTheme.highContrast;
    if (systemTheme && typeof systemTheme === 'object') {
        const direct = readBoolProp(systemTheme, ['highContrast', 'high_contrast'], null);
        if (direct !== null)
            return direct;
        if (typeof systemTheme.get_high_contrast === 'function')
            return Boolean(systemTheme.get_high_contrast());
    }
    return false;
}

function deriveSurfaceColors(surfaceHex, surfaceIsDark) {
    const rgb = hexToRgb(surfaceHex);
    const menuRgb = surfaceIsDark
        ? mixRgb(rgb, [255, 255, 255], 0.02)
        : mixRgb(rgb, [255, 255, 255], 0.5);

    if (surfaceIsDark) {
        return {
            surfaceBase: surfaceHex,
            surfaceMenu: rgbaString(menuRgb, 0.97),
            surfaceCard: 'rgba(255, 255, 255, 0.07)',
            surfaceControl: 'rgba(255, 255, 255, 0.10)',
            surfaceControlHover: 'rgba(255, 255, 255, 0.18)',
            surfaceControlPress: 'rgba(255, 255, 255, 0.26)',
            surfaceDisabled: 'rgba(255, 255, 255, 0.04)',
            borderSubtle: 'rgba(255, 255, 255, 0.07)',
            borderCard: 'rgba(255, 255, 255, 0.10)',
            borderExpanded: 'rgba(255, 255, 255, 0.13)',
            inkHighlight: '#ffffff',
            inkPrimary: '#f5f5f7',
            inkSecondary: 'rgba(245, 245, 247, 0.84)',
            inkMuted: 'rgba(245, 245, 247, 0.58)',
            inkDisabled: 'rgba(245, 245, 247, 0.36)',
            inkOnActive: '#0a0a0c',
            activeBg: '#ffffff',
            activeBgHover: 'rgba(255, 255, 255, 0.90)',
            focusAccent: '#78aeed',
            focusRing: 'rgba(120, 174, 237, 0.95)',
            semanticDanger: '#ff453a',
            semanticWarning: '#ff9f0a',
            semanticNotice: '#ffd60a',
        };
    }

    return {
        surfaceBase: surfaceHex,
        surfaceMenu: rgbaString(menuRgb, 0.98),
        surfaceCard: rgbToHex(mixRgb(rgb, [255, 255, 255], 0.65)),
        surfaceControl: 'rgba(0, 0, 0, 0.06)',
        surfaceControlHover: 'rgba(0, 0, 0, 0.11)',
        surfaceControlPress: 'rgba(0, 0, 0, 0.16)',
        surfaceDisabled: 'rgba(0, 0, 0, 0.04)',
        borderSubtle: 'rgba(0, 0, 0, 0.09)',
        borderCard: 'rgba(0, 0, 0, 0.13)',
        borderExpanded: 'rgba(0, 0, 0, 0.18)',
        inkHighlight: '#0a0a0c',
        inkPrimary: '#1c1c1e',
        inkSecondary: 'rgba(28, 28, 30, 0.82)',
        inkMuted: 'rgba(28, 28, 30, 0.60)',
        inkDisabled: 'rgba(28, 28, 30, 0.38)',
        inkOnActive: '#ffffff',
        activeBg: '#1c1c1e',
        activeBgHover: 'rgba(28, 28, 30, 0.88)',
        focusAccent: '#1c71d8',
        focusRing: 'rgba(28, 113, 216, 0.95)',
        semanticDanger: '#c01c28',
        semanticWarning: '#ae5f00',
        semanticNotice: '#9a6700',
    };
}

/**
 * Resolves the complete effective Nomon theme state and concrete color palette
 * from the active system theme, user theme config, and live GNOME theme info.
 *
 * @param {object} [params]
 * @param {object|null} [params.systemTheme=null]
 * @param {object|null} [params.themeConfig=null]
 * @param {object|null} [params.gnomeTheme=null]
 * @returns {Readonly<object>}
 */
export function resolveEffectiveTheme({
    systemTheme = null,
    themeConfig = null,
    gnomeTheme = null,
} = {}) {
    const config = normalizeThemeConfig(themeConfig);
    const systemDark = resolveSystemDark(systemTheme, gnomeTheme);
    const highContrast = resolveSystemHighContrast(systemTheme, gnomeTheme);

    const effectiveMode = config.syncGnomeTheme ? THEME_MODES.SYSTEM : config.mode;
    const effectiveSurfacePreset = config.syncGnomeTheme
        ? THEME_SURFACE_PRESETS.GNOME
        : config.surfacePreset;
    const effectiveAccentMode = config.syncGnomeTheme
        ? THEME_ACCENT_MODES.GNOME
        : config.accentMode;

    let dark = systemDark;
    if (effectiveMode === THEME_MODES.DARK)
        dark = true;
    else if (effectiveMode === THEME_MODES.LIGHT)
        dark = false;

    const variant = highContrast
        ? (dark ? 'high-contrast-dark' : 'high-contrast-light')
        : (dark ? 'dark' : 'light');

    const basePalette = highContrast
        ? (dark ? BASE_HC_DARK_PALETTE : BASE_HC_LIGHT_PALETTE)
        : (dark ? BASE_DARK_PALETTE : BASE_LIGHT_PALETTE);

    // Resolve surface hex
    let surfaceHex = basePalette.surfaceBase;
    let hasCustomSurface = false;
    if (!highContrast) {
        if (effectiveSurfacePreset === THEME_SURFACE_PRESETS.CUSTOM) {
            surfaceHex = config.customSurfaceHex;
            hasCustomSurface = surfaceHex !== basePalette.surfaceBase;
        } else if (effectiveSurfacePreset === THEME_SURFACE_PRESETS.GNOME) {
            surfaceHex = sanitizeGnomeSurfaceHex(gnomeTheme?.surfaceHex ?? null, dark);
            hasCustomSurface = surfaceHex !== basePalette.surfaceBase;
        } else if (effectiveSurfacePreset !== THEME_SURFACE_PRESETS.OBSIDIAN) {
            const spec = SURFACE_PRESET_SPECS[effectiveSurfacePreset];
            if (spec) {
                surfaceHex = dark ? spec.darkHex : spec.lightHex;
                hasCustomSurface = surfaceHex !== basePalette.surfaceBase;
            }
        }
    }

    const surfaceRgb = hexToRgb(surfaceHex);
    const surfaceIsDark = highContrast
        ? dark
        : (hasCustomSurface ? relativeLuminance(surfaceRgb) <= 0.42 : dark);

    // Resolve accent hex
    let rawAccentHex = null;
    if (effectiveAccentMode === THEME_ACCENT_MODES.GNOME) {
        rawAccentHex = resolveGnomeAccentHex(gnomeTheme?.accentName ?? null, {
            dark: surfaceIsDark,
            rgbaHex: gnomeTheme?.accentRgbaHex ?? null,
        });
    } else if (effectiveAccentMode === THEME_ACCENT_MODES.PRESET) {
        const preset = ACCENT_PRESET_MAP.get(config.accentPreset) ?? ACCENT_PRESETS[0];
        rawAccentHex = surfaceIsDark ? preset.dark : preset.light;
    } else if (effectiveAccentMode === THEME_ACCENT_MODES.CUSTOM) {
        rawAccentHex = config.customAccentHex;
    }

    let accentHex = basePalette.focusAccent;
    let hasCustomAccent = false;
    if (rawAccentHex) {
        if (highContrast) {
            const ratio = contrastRatio(hexToRgb(rawAccentHex), surfaceRgb);
            if (ratio >= 4.5) {
                accentHex = rawAccentHex;
                hasCustomAccent = accentHex !== basePalette.focusAccent;
            }
        } else {
            accentHex = ensureAccentContrast(rawAccentHex, surfaceRgb, surfaceIsDark, 3.0);
            hasCustomAccent = true;
        }
    }

    const hasCustomColors = hasCustomSurface || hasCustomAccent;

    let colors;
    if (!hasCustomColors) {
        colors = basePalette;
    } else {
        const derived = highContrast
            ? {...basePalette}
            : (hasCustomSurface ? deriveSurfaceColors(surfaceHex, surfaceIsDark) : {...basePalette});

        if (hasCustomAccent) {
            const accentRgb = hexToRgb(accentHex);
            derived.focusAccent = accentHex;
            if (!highContrast) {
                derived.focusRing = rgbaString(accentRgb, 0.95);
                if (config.accentActiveControls) {
                    derived.activeBg = accentHex;
                    const hoverTarget = surfaceIsDark ? [255, 255, 255] : [10, 10, 12];
                    derived.activeBgHover = rgbaString(mixRgb(accentRgb, hoverTarget, 0.14), 0.94);
                    derived.inkOnActive = pickContrastingInk(accentRgb);
                }
            }
        }

        colors = Object.freeze(derived);
    }

    return Object.freeze({
        dark,
        highContrast,
        variant,
        effectiveMode,
        surfacePreset: effectiveSurfacePreset,
        accentMode: effectiveAccentMode,
        syncGnomeTheme: config.syncGnomeTheme,
        hasCustomColors,
        colors,
        accentHex,
        surfaceHex,
        config,
    });
}

/**
 * Computes a deterministic fingerprint string for a resolved theme state so
 * GTK/Cairo surfaces can skip redundant repaints when theme properties have not
 * changed.
 *
 * @param {object|null|undefined} themeState
 * @returns {string}
 */
/**
 * Returns the localized label for an accent preset id (or the preset id if unknown).
 *
 * @param {string} id
 * @param {((text: string) => string)|{t?: (text: string) => string}|null} [t=null]
 * @returns {string}
 */
export function getAccentPresetLabel(id, t = null) {
    const translate = typeof t === 'function'
        ? t
        : (typeof t?.t === 'function' ? t.t : (s => s));
    const preset = ACCENT_PRESET_MAP.get(id);
    return translate(preset ? preset.label : String(id ?? ''));
}

/**
 * Returns the localized label for a surface preset id (or the preset id if unknown).
 *
 * @param {string} id
 * @param {((text: string) => string)|{t?: (text: string) => string}|null} [t=null]
 * @returns {string}
 */
export function getSurfacePresetLabel(id, t = null) {
    const translate = typeof t === 'function'
        ? t
        : (typeof t?.t === 'function' ? t.t : (s => s));
    const spec = SURFACE_PRESET_SPECS[id];
    return translate(spec ? spec.label : String(id ?? ''));
}

export function getThemeFingerprint(themeState) {
    if (!themeState)
        return '';
    return JSON.stringify([
        Boolean(themeState.dark),
        Boolean(themeState.highContrast),
        themeState.variant ?? null,
        Boolean(themeState.hasCustomColors),
        themeState.surfaceHex ?? null,
        themeState.accentHex ?? null,
        themeState.colors ?? null,
    ]);
}
