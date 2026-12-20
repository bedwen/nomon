/**
 * extensions/clip/logic/paletteGeometry.js
 *
 * Pure layout math for centering the Nomon Clip obsidian palette cleanly
 * inside the active monitor work area. Zero GI/Shell dependencies.
 */

export const DEFAULT_PALETTE_WIDTH = 480;
export const DEFAULT_PALETTE_HEIGHT = 540;

/**
 * Computes a work-area-clamped rectangle centered on the given monitor work area.
 *
 * @param {{x: number, y: number, width: number, height: number}} workArea
 * @param {object} [options]
 * @param {number} [options.width=DEFAULT_PALETTE_WIDTH]
 * @param {number} [options.height=DEFAULT_PALETTE_HEIGHT]
 * @param {number} [options.margin=16]
 * @returns {{x: number, y: number, width: number, height: number}}
 */
export function computePaletteRect(
    workArea,
    {width = DEFAULT_PALETTE_WIDTH, height = DEFAULT_PALETTE_HEIGHT, margin = 16} = {}
) {
    const waX = Number.isFinite(workArea?.x) ? workArea.x : 0;
    const waY = Number.isFinite(workArea?.y) ? workArea.y : 0;
    const waW = Number.isFinite(workArea?.width) && workArea.width > 0 ? workArea.width : 1280;
    const waH = Number.isFinite(workArea?.height) && workArea.height > 0 ? workArea.height : 720;
    const pad = Number.isFinite(margin) && margin >= 0 ? margin : 16;

    const clampedW = Math.max(280, Math.min(width, waW - pad * 2));
    const clampedH = Math.max(240, Math.min(height, waH - pad * 2));

    return {
        x: Math.round(waX + (waW - clampedW) / 2),
        y: Math.round(waY + (waH - clampedH) / 2),
        width: Math.round(clampedW),
        height: Math.round(clampedH),
    };
}
