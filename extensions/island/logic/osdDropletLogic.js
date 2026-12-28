/**
 * extensions/island/logic/osdDropletLogic.js
 *
 * Pure, GI/Clutter-free classification, normalization, visibility policy,
 * and geometry calculation for Nomon Island's slim liquid-droplet OSD chin.
 */

const VOLUME_ICON_PREFIX = 'audio-volume-';
const BRIGHTNESS_ICON_PREFIX = 'display-brightness';

const BASE_BODY_WIDTH = 128;
const BASE_FILLET_WIDTH = 14;
const BASE_HEIGHT = 24;

function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    return Math.max(min, Math.min(max, value));
}

/**
 * Classifies a GNOME OSD icon name into a droplet OSD kind.
 * Returns null for unrelated OSDs (keyboard layout, caps lock, airplane mode, etc.)
 * so they pass straight through to GNOME Shell's native OsdWindowManager.
 *
 * @param {string|null|undefined} iconName
 * @returns {{kind: 'volume'|'brightness', iconName: string}|null}
 */
export function classifyOsdIcon(iconName) {
    if (typeof iconName !== 'string')
        return null;

    const normalized = iconName.trim();
    if (!normalized)
        return null;

    if (normalized.startsWith(VOLUME_ICON_PREFIX))
        return {kind: 'volume', iconName: normalized};

    if (normalized.startsWith(BRIGHTNESS_ICON_PREFIX))
        return {kind: 'brightness', iconName: normalized};

    return null;
}

/**
 * Normalizes raw GNOME OsdWindowManager level/maxLevel values into a clean
 * percentage + clamped [0, 1] ratio for the droplet progress bar.
 *
 * @param {object} params
 * @param {'volume'|'brightness'} params.kind
 * @param {string} params.iconName
 * @param {number|null|undefined} params.level
 * @param {number|null|undefined} [params.maxLevel]
 * @returns {{kind: 'volume'|'brightness', iconName: string, level: number, percentage: number, muted: boolean}}
 */
export function normalizeOsdPayload({kind, iconName, level, maxLevel = 1} = {}) {
    const safeMax = Number.isFinite(maxLevel) && maxLevel > 0 ? maxLevel : 1;
    const rawLevel = Number.isFinite(level) ? level : 0;
    const ratio = clamp(rawLevel / safeMax, 0, 1);
    const percentage = Math.round(ratio * 100);
    const muted = kind === 'volume' && (
        String(iconName || '').includes('muted') || percentage === 0
    );

    return {
        kind: kind === 'brightness' ? 'brightness' : 'volume',
        iconName: typeof iconName === 'string' && iconName.trim()
            ? iconName.trim()
            : (kind === 'brightness' ? 'display-brightness-symbolic' : 'audio-volume-medium-symbolic'),
        level: muted ? 0 : ratio,
        percentage: muted ? 0 : percentage,
        muted,
    };
}

/**
 * Determines whether Nomon Island should intercept a volume/brightness OSD
 * and whether to display the liquid droplet chin.
 *
 * - When hidden in fullscreen (or pill invisible): do not intercept so GNOME's
 *   native OSD still gives feedback during fullscreen playback.
 * - When expanded: suppress GNOME's redundant OSD because the expanded card
 *   already displays live inline controls, without stacking a droplet below it.
 * - When compact or micro-capsule: intercept and show the slim liquid droplet.
 *
 * @param {object} state
 * @param {boolean} [state.visible=true]
 * @param {string} [state.mode='compact']
 * @param {boolean} [state.hiddenForFullscreen=false]
 * @returns {{intercept: boolean, showDroplet: boolean}}
 */
export function resolveOsdAction({
    visible = true,
    mode = 'compact',
    hiddenForFullscreen = false,
} = {}) {
    if (!visible || hiddenForFullscreen)
        return {intercept: false, showDroplet: false};

    if (mode === 'expanded')
        return {intercept: true, showDroplet: false};

    return {intercept: true, showDroplet: true};
}

/**
 * Computes the pixel-aligned position, body width, shoulder fillet width, and
 * fusion mode of the slim droplet chin anchored beneath the Island pill.
 *
 * @param {object} params
 * @param {{x: number, y: number, width: number, height: number}|null} params.anchorRect
 * @param {number} [params.scaleFactor=1]
 * @returns {{x: number, y: number, totalWidth: number, bodyWidth: number, filletWidth: number, height: number, fused: boolean}|null}
 */
export function computeDropletGeometry({anchorRect, scaleFactor = 1} = {}) {
    if (!anchorRect || !Number.isFinite(anchorRect.x) || !Number.isFinite(anchorRect.y) ||
        !Number.isFinite(anchorRect.width) || !Number.isFinite(anchorRect.height) ||
        anchorRect.width <= 0 || anchorRect.height <= 0)
        return null;

    const sf = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const height = Math.round(BASE_HEIGHT * sf);
    const bodyWidth = Math.round(BASE_BODY_WIDTH * sf);
    const maxFillet = Math.round(BASE_FILLET_WIDTH * sf);
    const minPillWidthForFusion = bodyWidth + Math.round(12 * sf);
    const fused = anchorRect.width >= minPillWidthForFusion;

    const availableShoulder = fused
        ? Math.max(0, Math.floor((anchorRect.width - bodyWidth) / 2) - Math.round(4 * sf))
        : 0;
    const filletWidth = fused ? Math.min(maxFillet, Math.max(Math.round(6 * sf), availableShoulder)) : 0;
    const totalWidth = bodyWidth + filletWidth * 2;
    const x = Math.round(anchorRect.x + (anchorRect.width - totalWidth) / 2);
    const y = fused
        ? Math.round(anchorRect.y + anchorRect.height - 1)
        : Math.round(anchorRect.y + anchorRect.height + Math.round(5 * sf));

    return {
        x,
        y,
        totalWidth,
        bodyWidth,
        filletWidth,
        height,
        fused,
    };
}
