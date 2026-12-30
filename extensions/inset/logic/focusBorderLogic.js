/**
 * logic/focusBorderLogic.js
 *
 * Pure, dependency-free eligibility, color normalization, width clamping,
 * and HiDPI-scaled geometry logic for the Nomon Inset active window focus
 * border overlay.
 *
 * Architectural contract:
 * - Zero imports from gi://, resource:///, ../services/, ../ui/, or ../lib/shared/.
 * - Deterministic integer pixel math safe for fractional and integer scaling.
 */

export const DEFAULT_FOCUS_BORDER_COLOR = '#78aeed';
export const DEFAULT_FOCUS_BORDER_WIDTH = 2;
export const MIN_FOCUS_BORDER_WIDTH = 1;
export const MAX_FOCUS_BORDER_WIDTH = 8;

const MIN_SCALE_FACTOR = 1;
const MAX_SCALE_FACTOR = 4;

const HEX_SHORT_RE = /^#([0-9a-f]{3})$/i;
const HEX_FULL_RE = /^#([0-9a-f]{6})$/i;

function sanitizeScaleFactor(scaleFactor = 1) {
    if (!Number.isFinite(scaleFactor) || scaleFactor <= 0)
        return 1;
    return Math.min(MAX_SCALE_FACTOR, Math.max(MIN_SCALE_FACTOR, scaleFactor));
}

/**
 * Clamps a border width to the valid integer range [1, 8] px.
 * Non-finite inputs fall back to DEFAULT_FOCUS_BORDER_WIDTH (2).
 */
export function clampFocusBorderWidth(width) {
    if (typeof width !== 'number' || !Number.isFinite(width))
        return DEFAULT_FOCUS_BORDER_WIDTH;
    return Math.min(MAX_FOCUS_BORDER_WIDTH, Math.max(MIN_FOCUS_BORDER_WIDTH, Math.round(width)));
}

/**
 * Validates and normalizes a CSS hex color string (#RGB or #RRGGBB) to
 * lowercase #rrggbb. Invalid or unsafe values fall back to '#78aeed'.
 */
export function normalizeFocusBorderColor(color) {
    if (typeof color !== 'string')
        return DEFAULT_FOCUS_BORDER_COLOR;

    const trimmed = color.trim();
    const fullMatch = HEX_FULL_RE.exec(trimmed);
    if (fullMatch)
        return `#${fullMatch[1].toLowerCase()}`;

    const shortMatch = HEX_SHORT_RE.exec(trimmed);
    if (shortMatch) {
        const [r, g, b] = shortMatch[1].toLowerCase();
        return `#${r}${r}${g}${g}${b}${b}`;
    }

    return DEFAULT_FOCUS_BORDER_COLOR;
}

/**
 * Converts RGB channel values (0-255) to a normalized lowercase #rrggbb string.
 */
export function rgbToHex(r, g, b) {
    const toHex = channel => {
        const clamped = Number.isFinite(channel)
            ? Math.min(255, Math.max(0, Math.round(channel)))
            : 0;
        return clamped.toString(16).padStart(2, '0');
    };
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Determines whether a window should display the active focus border overlay.
 */
export function isFocusBorderEligible(windowInfo, {
    enabled = true,
    autoTileOnly = true,
    autoTileEnabled = false,
    overviewVisible = false,
    normalWindowType = 0,
} = {}) {
    if (!enabled || overviewVisible)
        return false;

    if (autoTileOnly && !autoTileEnabled)
        return false;

    if (!windowInfo || typeof windowInfo !== 'object')
        return false;

    if (windowInfo.isUnmanaged)
        return false;

    if (windowInfo.windowType !== normalWindowType)
        return false;

    if (windowInfo.isMinimized || windowInfo.isFullscreen)
        return false;

    if (windowInfo.isOverrideRedirect || windowInfo.isSkipTaskbar)
        return false;

    if (windowInfo.onActiveWorkspace !== true)
        return false;

    return true;
}

/**
 * Computes HiDPI-scaled outer border geometry around a window's frameRect.
 * Returns null if frameRect is invalid or non-positive.
 */
export function computeFocusBorderGeometry(
    frameRect,
    borderWidth = DEFAULT_FOCUS_BORDER_WIDTH,
    scaleFactor = 1
) {
    if (!frameRect || typeof frameRect !== 'object')
        return null;

    const {x, y, width, height} = frameRect;
    if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
    )
        return null;

    const safeScale = sanitizeScaleFactor(scaleFactor);
    const clampedWidth = clampFocusBorderWidth(borderWidth);
    const scaledBorderWidth = Math.max(1, Math.round(clampedWidth * safeScale));

    const baseX = Math.round(x);
    const baseY = Math.round(y);
    const baseWidth = Math.round(width);
    const baseHeight = Math.round(height);

    return {
        rect: {
            x: baseX - scaledBorderWidth,
            y: baseY - scaledBorderWidth,
            width: baseWidth + scaledBorderWidth * 2,
            height: baseHeight + scaledBorderWidth * 2,
        },
        borderWidth: scaledBorderWidth,
    };
}

/**
 * Computes the complete focus border overlay state ({ rect, borderWidth, borderColor })
 * or null when the border should be hidden.
 */
export function computeFocusBorderState(windowInfo, frameRect, {
    enabled = true,
    autoTileOnly = true,
    autoTileEnabled = false,
    overviewVisible = false,
    normalWindowType = 0,
    borderWidth = DEFAULT_FOCUS_BORDER_WIDTH,
    borderColor = DEFAULT_FOCUS_BORDER_COLOR,
    scaleFactor = 1,
} = {}) {
    if (!isFocusBorderEligible(windowInfo, {
        enabled,
        autoTileOnly,
        autoTileEnabled,
        overviewVisible,
        normalWindowType,
    }))
        return null;

    const geometry = computeFocusBorderGeometry(frameRect, borderWidth, scaleFactor);
    if (!geometry)
        return null;

    return {
        rect: geometry.rect,
        borderWidth: geometry.borderWidth,
        borderColor: normalizeFocusBorderColor(borderColor),
    };
}
