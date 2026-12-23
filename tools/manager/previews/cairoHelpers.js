/**
 * tools/manager/previews/cairoHelpers.js
 *
 * Pure Cairo drawing primitives and design-token color parsers used by
 * Nomon Manager's HiDPI mini GNOME desktop vector previews.
 */

import Cairo from 'cairo';

import {
    NOMON_COLORS,
    getNomonColors,
    resolveThemeState,
} from '../../../shared/designTokens.js';

const COLOR_CACHE_MAX_ENTRIES = 256;
const COLOR_CACHE = new Map();
const DEFAULT_RGBA = Object.freeze([1, 1, 1, 1]);

/**
 * Parses a CSS hex (#rrggbb) or rgba(r, g, b, a) string into normalized [r, g, b, a].
 * Results are cached to avoid repeated regex parsing during Cairo repaints.
 *
 * @param {string} colorStr
 * @returns {readonly [number, number, number, number]}
 */
export function parseColorToRgba(colorStr) {
    if (typeof colorStr !== 'string')
        return DEFAULT_RGBA;

    const trimmed = colorStr.trim();
    const cached = COLOR_CACHE.get(trimmed);
    if (cached)
        return cached;

    let parsed = DEFAULT_RGBA;

    const hexMatch = /^#([0-9a-f]{6})$/i.exec(trimmed);
    if (hexMatch) {
        const hex = hexMatch[1];
        const r = parseInt(hex.slice(0, 2), 16) / 255;
        const g = parseInt(hex.slice(2, 4), 16) / 255;
        const b = parseInt(hex.slice(4, 6), 16) / 255;
        parsed = Object.freeze([r, g, b, 1]);
    } else {
        const rgbaMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed);
        if (rgbaMatch) {
            const r = Math.min(255, Math.max(0, Number(rgbaMatch[1]))) / 255;
            const g = Math.min(255, Math.max(0, Number(rgbaMatch[2]))) / 255;
            const b = Math.min(255, Math.max(0, Number(rgbaMatch[3]))) / 255;
            const a = rgbaMatch[4] !== undefined
                ? Math.min(1, Math.max(0, Number(rgbaMatch[4])))
                : 1;
            parsed = Object.freeze([r, g, b, a]);
        }
    }

    if (COLOR_CACHE.size < COLOR_CACHE_MAX_ENTRIES)
        COLOR_CACHE.set(trimmed, parsed);

    return parsed;
}

/**
 * Resolves a frozen, semantic Cairo drawing palette adapted to the active
 * Adwaita theme state (Dark, Light, High Contrast Dark, High Contrast Light).
 *
 * @param {object|null|undefined} [themeState=null]
 * @returns {Readonly<{
 *   dark: boolean,
 *   highContrast: boolean,
 *   variant: string,
 *   colors: typeof NOMON_COLORS,
 *   overlaySurface: string,
 *   overlaySurfaceAlpha: number,
 *   overlayBorder: string,
 *   overlayBorderAlpha: number,
 *   overlayBorderWidth: number,
 *   cardSurface: string,
 *   cardSurfaceAlpha: number,
 *   cardBorder: string,
 *   cardBorderAlpha: number,
 *   controlSurface: string,
 *   controlAlpha: number,
 *   activeBg: string,
 *   inkOnActive: string,
 *   inkHighlight: string,
 *   inkPrimary: string,
 *   inkSecondary: string,
 *   inkMuted: string,
 *   focusAccent: string,
 *   borderExpanded: string,
 *   borderSubtle: string,
 *   strokeWidth: number,
 *   thinStrokeWidth: number,
 *   inactiveAlpha: number,
 * }>}
 */
export function getPreviewPalette(themeState = null) {
    const {dark, highContrast, variant} = resolveThemeState(themeState);
    const colors = getNomonColors({dark, highContrast});

    return Object.freeze({
        dark,
        highContrast,
        variant,
        colors,
        overlaySurface: dark ? colors.surfaceBase : colors.surfaceCard,
        overlaySurfaceAlpha: highContrast ? 1.0 : 0.98,
        overlayBorder: dark
            ? (highContrast ? colors.borderExpanded : colors.inkHighlight)
            : colors.borderExpanded,
        overlayBorderAlpha: highContrast ? 0.96 : (dark ? 0.24 : 0.34),
        overlayBorderWidth: highContrast ? 1.8 : 1.1,
        cardSurface: colors.surfaceCard,
        cardSurfaceAlpha: highContrast
            ? (dark ? 0.92 : 0.96)
            : (dark ? 0.08 : 0.94),
        cardBorder: colors.borderCard,
        cardBorderAlpha: highContrast ? 0.88 : (dark ? 0.14 : 0.24),
        controlSurface: colors.surfaceControl,
        controlAlpha: highContrast
            ? (dark ? 0.92 : 0.96)
            : (dark ? 0.14 : 0.10),
        activeBg: colors.activeBg,
        inkOnActive: colors.inkOnActive,
        inkHighlight: colors.inkHighlight,
        inkPrimary: colors.inkPrimary,
        inkSecondary: colors.inkSecondary,
        inkMuted: colors.inkMuted,
        focusAccent: colors.focusAccent,
        borderExpanded: colors.borderExpanded,
        borderSubtle: colors.borderSubtle,
        strokeWidth: highContrast ? 1.6 : 1.0,
        thinStrokeWidth: highContrast ? 1.3 : 0.8,
        inactiveAlpha: highContrast ? 0.65 : 0.42,
    });
}

/**
 * Sets the Cairo source color from a design token string with optional alpha override.
 *
 * @param {any} cr
 * @param {string} colorStr
 * @param {number|null} [alphaOverride=null]
 */
export function setTokenColor(cr, colorStr, alphaOverride = null) {
    const [r, g, b, a] = parseColorToRgba(colorStr);
    cr.setSourceRGBA(r, g, b, alphaOverride !== null ? alphaOverride : a);
}

/**
 * Appends a crisp rounded-rectangle path to the Cairo context.
 *
 * @param {any} cr
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @param {number} radius
 */
export function roundedRectPath(cr, x, y, width, height, radius) {
    const w = Math.max(0, width);
    const h = Math.max(0, height);
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));

    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

/**
 * Draws the shared mini GNOME desktop canvas: obsidian wallpaper gradient,
 * subtle atmospheric highlight, and floating bottom dock capsule.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [options]
 * @param {boolean} [options.showTopBar=false] Draws a subtle default top bar when Island is not active.
 * @param {boolean} [options.showDock=true]
 */
export function drawDesktopBackdrop(
    cr,
    width,
    height,
    {showTopBar = false, showDock = true, theme = null} = {}
) {
    const {dark, highContrast} = resolveThemeState(theme);
    const colors = getNomonColors({dark, highContrast});
    const outerRadius = Math.min(16, Math.max(10, Math.min(width, height) * 0.065));

    cr.save();
    roundedRectPath(cr, 0.5, 0.5, width - 1, height - 1, outerRadius);
    cr.clip();

    // Wallpaper gradient adapted to dark/light/high-contrast desktop themes
    const bgGrad = new Cairo.LinearGradient(0, 0, width, height);
    if (dark) {
        bgGrad.addColorStopRGBA(0, 0.065, 0.078, 0.115, 1);
        bgGrad.addColorStopRGBA(0.55, 0.045, 0.050, 0.072, 1);
        bgGrad.addColorStopRGBA(1, 0.039, 0.039, 0.047, 1);
    } else if (highContrast) {
        bgGrad.addColorStopRGBA(0, 0.96, 0.97, 0.99, 1);
        bgGrad.addColorStopRGBA(1, 0.90, 0.92, 0.96, 1);
    } else {
        bgGrad.addColorStopRGBA(0, 0.90, 0.93, 0.97, 1);
        bgGrad.addColorStopRGBA(0.55, 0.86, 0.89, 0.94, 1);
        bgGrad.addColorStopRGBA(1, 0.83, 0.86, 0.91, 1);
    }
    cr.setSource(bgGrad);
    cr.paint();

    // Subtle soft radial horizon glow in top-left and bottom-right
    const topGlow = new Cairo.RadialGradient(
        width * 0.24, height * 0.18, 2,
        width * 0.24, height * 0.18, Math.max(width, height) * 0.55
    );
    const [fr, fg, fb] = parseColorToRgba(colors.focusAccent);
    topGlow.addColorStopRGBA(0, fr, fg, fb, dark ? 0.14 : (highContrast ? 0.10 : 0.16));
    topGlow.addColorStopRGBA(1, fr, fg, fb, 0);
    cr.setSource(topGlow);
    cr.paint();

    // Optional subtle GNOME top bar (used for non-Island previews)
    if (showTopBar) {
        const barH = Math.max(12, Math.round(height * 0.075));
        setTokenColor(cr, dark ? NOMON_COLORS.surfaceBase : colors.surfaceCard, dark ? 0.86 : 0.94);
        cr.rectangle(0, 0, width, barH);
        cr.fill();

        // Center clock indicator pill
        const clockW = Math.max(26, width * 0.09);
        const clockH = Math.max(3, barH * 0.28);
        roundedRectPath(cr, (width - clockW) / 2, (barH - clockH) / 2, clockW, clockH, clockH / 2);
        setTokenColor(cr, colors.inkPrimary, highContrast ? 0.96 : 0.72);
        cr.fill();

        // Left activity pill
        const actW = Math.max(12, width * 0.038);
        roundedRectPath(cr, 10, (barH - clockH) / 2, actW, clockH, clockH / 2);
        setTokenColor(cr, colors.inkPrimary, highContrast ? 0.82 : 0.50);
        cr.fill();

        // Right system indicator dots
        for (let i = 0; i < 3; i++) {
            const dotR = Math.max(1.5, barH * 0.14);
            cr.arc(width - 12 - i * (dotR * 3.1), barH / 2, dotR, 0, Math.PI * 2);
            setTokenColor(cr, colors.inkPrimary, highContrast ? 0.85 : 0.55);
            cr.fill();
        }
    }

    // Bottom floating GNOME dock capsule
    if (showDock) {
        const dockH = Math.max(16, Math.round(height * 0.095));
        const dockW = Math.min(width * 0.44, Math.max(108, dockH * 6.8));
        const dockX = (width - dockW) / 2;
        const dockY = height - dockH - Math.max(7, Math.round(height * 0.038));

        roundedRectPath(cr, dockX, dockY, dockW, dockH, dockH / 2);
        setTokenColor(cr, dark ? NOMON_COLORS.surfaceBase : colors.surfaceCard, dark ? 0.88 : 0.94);
        cr.fillPreserve();
        setTokenColor(
            cr,
            colors.borderExpanded,
            highContrast ? 0.90 : (dark ? 0.14 : 0.20)
        );
        cr.setLineWidth(highContrast ? 1.5 : 1);
        cr.stroke();

        // Minimalist app icons inside dock
        const iconCount = 5;
        const iconSize = Math.max(7, dockH * 0.54);
        const iconGap = Math.max(5, iconSize * 0.55);
        const totalIconsW = iconCount * iconSize + (iconCount - 1) * iconGap;
        const startX = dockX + (dockW - totalIconsW) / 2;
        const iconY = dockY + (dockH - iconSize) / 2;

        for (let i = 0; i < iconCount; i++) {
            const ix = startX + i * (iconSize + iconGap);
            roundedRectPath(cr, ix, iconY, iconSize, iconSize, iconSize * 0.28);
            if (i === 1) {
                setTokenColor(cr, colors.activeBg, 0.90);
            } else if (i === 2) {
                setTokenColor(cr, colors.focusAccent, highContrast ? 0.96 : 0.72);
            } else {
                setTokenColor(cr, colors.inkPrimary, highContrast ? 0.40 : 0.18);
            }
            cr.fill();
        }
    }

    cr.restore();

    // Crisp outer hairline frame
    roundedRectPath(cr, 0.5, 0.5, width - 1, height - 1, outerRadius);
    setTokenColor(cr, colors.borderExpanded, highContrast ? 0.92 : (dark ? 0.12 : 0.22));
    cr.setLineWidth(highContrast ? 1.8 : 1);
    cr.stroke();
}

/**
 * Draws a miniature GNOME application window card adapted to the active theme.
 *
 * @param {any} cr
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @param {object} [options]
 * @param {boolean} [options.focused=false]
 * @param {boolean} [options.accentOutline=false]
 * @param {number} [options.radius=9]
 * @param {boolean} [options.showContentLines=true]
 * @param {object|null} [options.theme=null]
 */
export function drawMiniWindow(
    cr,
    x,
    y,
    width,
    height,
    {focused = false, accentOutline = false, radius = 9, showContentLines = true, theme = null} = {}
) {
    if (width <= 8 || height <= 8)
        return;

    const {dark, highContrast} = resolveThemeState(theme);
    const colors = getNomonColors({dark, highContrast});
    const r = Math.min(radius, width / 4, height / 4);

    // Window body
    roundedRectPath(cr, x, y, width, height, r);
    if (dark) {
        setTokenColor(cr, NOMON_COLORS.surfaceBase, focused ? 0.90 : 0.72);
        cr.fillPreserve();

        // Subtle glass sheen overlay
        setTokenColor(cr, NOMON_COLORS.inkHighlight, focused ? 0.065 : 0.035);
        cr.fillPreserve();
    } else {
        setTokenColor(cr, colors.surfaceCard, focused ? 0.98 : 0.88);
        cr.fillPreserve();
    }

    // Border hairline or active focus outline
    if (accentOutline) {
        setTokenColor(cr, colors.focusAccent, highContrast ? 1.0 : 0.85);
        cr.setLineWidth(highContrast ? 2.0 : 1.5);
    } else if (focused) {
        setTokenColor(
            cr,
            dark ? NOMON_COLORS.inkHighlight : colors.borderExpanded,
            highContrast ? 0.92 : (dark ? 0.22 : 0.28)
        );
        cr.setLineWidth(highContrast ? 1.8 : 1.1);
    } else {
        setTokenColor(cr, colors.borderCard, highContrast ? 0.70 : (dark ? 0.11 : 0.18));
        cr.setLineWidth(highContrast ? 1.4 : 1);
    }
    cr.stroke();

    // Headerbar divider & minimal window controls
    const headerH = Math.min(16, Math.max(10, height * 0.18));
    const dotR = Math.max(1.5, Math.min(2.3, headerH * 0.16));
    const dotY = y + headerH / 2;

    // Headerbar subtle title pill
    const titleW = Math.min(width * 0.34, 48);
    const titleH = Math.max(2.5, dotR * 1.3);
    roundedRectPath(cr, x + (width - titleW) / 2, dotY - titleH / 2, titleW, titleH, titleH / 2);
    setTokenColor(cr, colors.inkPrimary, highContrast ? (focused ? 0.88 : 0.56) : (focused ? 0.42 : 0.22));
    cr.fill();

    // Right close dot
    cr.arc(x + width - 8, dotY, dotR, 0, Math.PI * 2);
    setTokenColor(cr, colors.inkPrimary, highContrast ? (focused ? 0.90 : 0.58) : (focused ? 0.45 : 0.24));
    cr.fill();

    // Header hairline separator
    cr.moveTo(x + 1, y + headerH);
    cr.lineTo(x + width - 1, y + headerH);
    setTokenColor(cr, colors.borderCard, highContrast ? 0.65 : (dark ? 0.10 : 0.16));
    cr.setLineWidth(highContrast ? 1.2 : 0.8);
    cr.stroke();

    if (!showContentLines)
        return;

    // Subtle abstract UI content lines inside the window
    const padX = Math.max(8, width * 0.08);
    const contentTop = y + headerH + Math.max(6, height * 0.09);
    const availH = y + height - contentTop - 6;
    if (availH < 10)
        return;

    const lineH = Math.max(3, Math.min(5, availH * 0.14));
    const lineGap = Math.max(5, lineH * 1.85);
    const widths = [0.68, 0.48, 0.58];

    for (let i = 0; i < widths.length; i++) {
        const ly = contentTop + i * lineGap;
        if (ly + lineH > y + height - 6)
            break;
        const lw = Math.max(12, (width - padX * 2) * widths[i]);
        roundedRectPath(cr, x + padX, ly, lw, lineH, lineH / 2);
        const focusedAlpha = highContrast ? (i === 0 ? 0.62 : 0.36) : (i === 0 ? 0.26 : 0.14);
        const unfocusedAlpha = highContrast ? (i === 0 ? 0.36 : 0.22) : (i === 0 ? 0.14 : 0.08);
        setTokenColor(cr, colors.inkPrimary, focused ? focusedAlpha : unfocusedAlpha);
        cr.fill();
    }
}
