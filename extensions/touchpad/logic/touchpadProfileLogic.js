/**
 * extensions/touchpad/logic/touchpadProfileLogic.js
 *
 * Pure policy helpers for contextual touchpad profiles (Shift secondary layer,
 * browser tab-switching top edge), startup Layer 1/2 handshake gating, and
 * physical-aspect-ratio HiDPI HUD surface sizing.
 * Zero GI, Shell, or UI imports.
 */

export const DEFAULT_ASPECT_RATIO = 1.625;
export const MIN_ASPECT_RATIO = 1.15;
export const MAX_ASPECT_RATIO = 2.2;
export const BASE_HUD_SURFACE_HEIGHT = 192;

export const BROWSER_WM_CLASS_TOKENS = Object.freeze([
    'firefox',
    'chromium',
    'google-chrome',
    'chrome',
    'brave',
    'vivaldi',
    'zen',
    'microsoft-edge',
    'msedge',
    'epiphany',
    'org.gnome.epiphany',
    'opera',
    'librewolf',
    'floorp',
    'waterfox',
    'thorium',
    'helium',
]);

function clampRange(value, min, max, fallback) {
    if (!Number.isFinite(value))
        return fallback;
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

/**
 * Returns true if a window WM_CLASS string matches a known web browser.
 *
 * @param {string|null|undefined} wmClass
 * @returns {boolean}
 */
export function isBrowserWmClass(wmClass) {
    if (typeof wmClass !== 'string' || wmClass.length === 0)
        return false;

    const normalized = wmClass.toLowerCase();
    return BROWSER_WM_CLASS_TOKENS.some(token => normalized.includes(token));
}

/**
 * Resolve effective surface layout configuration given transient Shift state
 * and optional browser context.
 *
 * @param {object} baseConfig
 * @param {object} [context]
 * @param {boolean} [context.shiftActive=false]
 * @param {string} [context.focusedWmClass='']
 * @param {boolean} [context.contextBrowserTopEdge=false]
 * @returns {{config: object, contextTag: string, shiftActive: boolean, browserContextActive: boolean}}
 */
export function resolveEffectiveSurfaceConfig(
    baseConfig,
    {shiftActive = false, focusedWmClass = '', contextBrowserTopEdge = false} = {}
) {
    const config = {...(baseConfig ?? {})};
    const tags = [];
    const activeShift = Boolean(shiftActive);
    const browserContextActive = Boolean(contextBrowserTopEdge && isBrowserWmClass(focusedWmClass));

    if (activeShift) {
        const secondary = Array.isArray(config.secondaryGridActions)
            ? config.secondaryGridActions
            : [];
        const hasAnySecondaryAction = secondary.some(
            action => typeof action === 'string' && action.length > 0 && action !== 'none'
        );
        if (hasAnySecondaryAction)
            config.gridActions = secondary;
        tags.push('Shift');
    }

    if (browserContextActive) {
        config.topEdgeAction = 'browser-tab';
        tags.push('Browser');
    }

    return {
        config,
        contextTag: tags.join(' · '),
        shiftActive: activeShift,
        browserContextActive,
    };
}

/**
 * Choose the initial HUD layer label without flashing Gesture -> Physical.
 *
 * @param {{inputMode?: string, lastResolvedLayer?: number|null}} [params]
 * @returns {1|2}
 */
export function resolveStartupHudLayer({inputMode = 'auto', lastResolvedLayer = null} = {}) {
    if (inputMode === 'gesture')
        return 2;
    if (inputMode === 'physical')
        return 1;
    return lastResolvedLayer === 1 ? 1 : 2;
}

/**
 * Returns true while Layer 2 fallback events should wait for the evdev helper
 * handshake so early finger movement never misfires as a Layer 2 scroll.
 *
 * @param {{inputMode?: string, awaitingPhysicalStatus?: boolean}} [params]
 * @returns {boolean}
 */
export function shouldDeferLayer2Input({inputMode = 'auto', awaitingPhysicalStatus = false} = {}) {
    return Boolean(awaitingPhysicalStatus && inputMode !== 'gesture');
}

/**
 * Compute HiDPI-scaled HUD surface dimensions preserving physical touchpad
 * aspect ratio while bounding HUD size safely inside the active monitor.
 *
 * @param {{aspectRatio?: number, scaleFactor?: number, monitorWidth?: number, monitorHeight?: number}} [params]
 * @returns {{width: number, height: number}}
 */
export function computeHudSurfaceDimensions({
    aspectRatio = DEFAULT_ASPECT_RATIO,
    scaleFactor = 1,
    monitorWidth = 1920,
    monitorHeight = 1080,
} = {}) {
    const safeAspect = clampRange(aspectRatio, MIN_ASPECT_RATIO, MAX_ASPECT_RATIO, DEFAULT_ASPECT_RATIO);
    const safeScale = clampRange(scaleFactor, 1, 3, 1);
    const safeMonW = Number.isFinite(monitorWidth) && monitorWidth > 0 ? monitorWidth : 1920;
    const safeMonH = Number.isFinite(monitorHeight) && monitorHeight > 0 ? monitorHeight : 1080;

    let height = Math.round(BASE_HUD_SURFACE_HEIGHT * safeScale);
    let width = Math.round(height * safeAspect);

    const maxW = Math.max(220, Math.floor(safeMonW * 0.42));
    const maxH = Math.max(140, Math.floor(safeMonH * 0.36));

    if (width > maxW) {
        const ratio = maxW / width;
        width = maxW;
        height = Math.round(height * ratio);
    }
    if (height > maxH) {
        const ratio = maxH / height;
        height = maxH;
        width = Math.round(width * ratio);
    }

    if (height < 140)
        height = 140;
    if (width < 220)
        width = 220;

    return {
        width: Math.round(width),
        height: Math.round(height),
    };
}
