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
 * @param {number} [options.width=DEFAULT_PALETTE_WIDTH] Logical palette width.
 * @param {number} [options.height=DEFAULT_PALETTE_HEIGHT] Logical palette height.
 * @param {number} [options.margin=16] Logical margin from monitor edges.
 * @param {number} [options.scaleFactor=1] Display HiDPI scale factor.
 * @returns {{x: number, y: number, width: number, height: number}}
 */
export function computePaletteRect(
    workArea,
    {
        width = DEFAULT_PALETTE_WIDTH,
        height = DEFAULT_PALETTE_HEIGHT,
        margin = 16,
        scaleFactor = 1,
    } = {}
) {
    const scale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const waX = Number.isFinite(workArea?.x) ? workArea.x : 0;
    const waY = Number.isFinite(workArea?.y) ? workArea.y : 0;
    const waW = Number.isFinite(workArea?.width) && workArea.width > 0 ? workArea.width : Math.round(1280 * scale);
    const waH = Number.isFinite(workArea?.height) && workArea.height > 0 ? workArea.height : Math.round(720 * scale);
    const pad = (Number.isFinite(margin) && margin >= 0 ? margin : 16) * scale;

    const scaledW = (Number.isFinite(width) && width > 0 ? width : DEFAULT_PALETTE_WIDTH) * scale;
    const scaledH = (Number.isFinite(height) && height > 0 ? height : DEFAULT_PALETTE_HEIGHT) * scale;
    const minW = Math.min(280 * scale, Math.max(1, waW - pad * 2));
    const minH = Math.min(240 * scale, Math.max(1, waH - pad * 2));

    const clampedW = Math.max(minW, Math.min(scaledW, waW - pad * 2));
    const clampedH = Math.max(minH, Math.min(scaledH, waH - pad * 2));

    return {
        x: Math.round(waX + (waW - clampedW) / 2),
        y: Math.round(waY + (waH - clampedH) / 2),
        width: Math.round(clampedW),
        height: Math.round(clampedH),
    };
}
