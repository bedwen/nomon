/**
 * logic/tooltipLogic.js
 *
 * Single responsibility: pure positioning math and timing constants for
 * Nomon Island's hover tooltips (zero GNOME/Clutter imports).
 */

export const TOOLTIP_DELAY_MS = 350;
export const TOOLTIP_GAP_PX = 6;
export const TOOLTIP_EDGE_MARGIN_PX = 8;

/**
 * Computes clamped screen coordinates for a tooltip anchored to a button.
 * Places the tooltip horizontally centered under the anchor by default,
 * flipping above the anchor if placing it below would overflow the monitor
 * bottom edge, and clamping within monitor bounds.
 *
 * @param {object} params
 * @returns {{x: number, y: number}}
 */
export function computeTooltipPosition({
    anchorX = 0,
    anchorY = 0,
    anchorWidth = 0,
    anchorHeight = 0,
    tooltipWidth = 0,
    tooltipHeight = 0,
    monitor = null,
    gap = TOOLTIP_GAP_PX,
    margin = TOOLTIP_EDGE_MARGIN_PX,
} = {}) {
    const ax = Number.isFinite(anchorX) ? anchorX : 0;
    const ay = Number.isFinite(anchorY) ? anchorY : 0;
    const aw = Number.isFinite(anchorWidth) && anchorWidth > 0 ? anchorWidth : 0;
    const ah = Number.isFinite(anchorHeight) && anchorHeight > 0 ? anchorHeight : 0;
    const tw = Number.isFinite(tooltipWidth) && tooltipWidth > 0 ? tooltipWidth : 0;
    const th = Number.isFinite(tooltipHeight) && tooltipHeight > 0 ? tooltipHeight : 0;
    const safeGap = Number.isFinite(gap) && gap >= 0 ? gap : TOOLTIP_GAP_PX;
    const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : TOOLTIP_EDGE_MARGIN_PX;

    let x = Math.round(ax + (aw - tw) / 2);
    let y = Math.round(ay + ah + safeGap);

    if (monitor &&
        Number.isFinite(monitor.x) &&
        Number.isFinite(monitor.y) &&
        Number.isFinite(monitor.width) &&
        Number.isFinite(monitor.height) &&
        monitor.width > 0 &&
        monitor.height > 0) {
        const minX = monitor.x + safeMargin;
        const maxX = Math.max(minX, monitor.x + monitor.width - tw - safeMargin);
        x = Math.min(Math.max(x, minX), maxX);

        const maxBottom = monitor.y + monitor.height - safeMargin;
        if (y + th > maxBottom) {
            const aboveY = Math.round(ay - th - safeGap);
            const minY = monitor.y + safeMargin;
            y = Math.max(minY, aboveY);
        }
    }

    return {x, y};
}
