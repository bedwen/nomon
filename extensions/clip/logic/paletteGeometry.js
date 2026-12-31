/**
 * extensions/clip/logic/paletteGeometry.js
 *
 * Pure layout math for centering the Nomon Clip obsidian palette cleanly
 * inside the active monitor work area. Zero GI/Shell dependencies.
 */

export const DEFAULT_PALETTE_WIDTH = 560;
export const DEFAULT_PALETTE_HEIGHT = 620;
export const MIN_VISIBLE_LIST_ROWS = 3;
export const ESTIMATED_ROW_HEIGHT = 54;
export const MIN_LIST_HEIGHT = 168;
export const MIN_DETAIL_SCROLL_HEIGHT = 72;
export const MAX_DETAIL_SCROLL_HEIGHT = 180;
export const MIN_DETAIL_IMAGE_HEIGHT = 88;
export const MAX_DETAIL_IMAGE_HEIGHT = 140;

const PALETTE_VERTICAL_PADDING = 26;
const PALETTE_BASE_CHROME_HEIGHT = 130;
const INCOGNITO_BANNER_OVERHEAD = 40;
const DETAIL_PANEL_BASE_CHROME = 52;
const DETAIL_ACTION_BAR_OVERHEAD = 34;
const DETAIL_IMAGE_CHROME_OVERHEAD = 84;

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

/**
 * Computes balanced logical max-heights for the inline detail panel and
 * minimum list height so the clipboard list retains at least 3 visible rows
 * even when the preview panel, transform/color action bar, and incognito
 * banner are open simultaneously.
 *
 * @param {object} [options]
 * @param {number} [options.paletteHeight=DEFAULT_PALETTE_HEIGHT] Logical palette height.
 * @param {boolean} [options.incognito=false] Whether the incognito banner is visible.
 * @param {boolean} [options.hasActionBar=false] Whether the transform or color action bar is visible.
 * @param {'preview'|'edit'} [options.mode='preview'] Active detail panel mode.
 * @returns {{
 *   listMinHeight: number,
 *   detailScrollMaxHeight: number,
 *   detailImageMaxHeight: number,
 *   remainingListHeight: number,
 *   visibleListRows: number,
 * }}
 */
export function computeDetailPanelBudget({
    paletteHeight = DEFAULT_PALETTE_HEIGHT,
    incognito = false,
    hasActionBar = false,
    mode = 'preview',
} = {}) {
    const logicalHeight = Number.isFinite(paletteHeight) && paletteHeight > 0
        ? paletteHeight
        : DEFAULT_PALETTE_HEIGHT;
    const incognitoOverhead = incognito ? INCOGNITO_BANNER_OVERHEAD : 0;
    const availableForSplit = Math.max(
        0,
        logicalHeight - PALETTE_VERTICAL_PADDING - PALETTE_BASE_CHROME_HEIGHT - incognitoOverhead
    );

    const actionBarOverhead = (mode === 'preview' && hasActionBar) ? DETAIL_ACTION_BAR_OVERHEAD : 0;
    const detailChrome = DETAIL_PANEL_BASE_CHROME + actionBarOverhead;

    const listMinHeight = availableForSplit >= MIN_LIST_HEIGHT + detailChrome + MIN_DETAIL_SCROLL_HEIGHT
        ? MIN_LIST_HEIGHT
        : Math.max(ESTIMATED_ROW_HEIGHT, Math.min(MIN_LIST_HEIGHT, Math.floor(availableForSplit * 0.48)));

    const rawDetailScroll = availableForSplit - listMinHeight - detailChrome;
    const detailScrollMaxHeight = Math.round(
        Math.max(MIN_DETAIL_SCROLL_HEIGHT, Math.min(MAX_DETAIL_SCROLL_HEIGHT, rawDetailScroll))
    );

    const rawImageHeight = availableForSplit - listMinHeight - DETAIL_IMAGE_CHROME_OVERHEAD;
    const detailImageMaxHeight = Math.round(
        Math.max(MIN_DETAIL_IMAGE_HEIGHT, Math.min(MAX_DETAIL_IMAGE_HEIGHT, rawImageHeight))
    );

    const remainingListHeight = Math.max(0, Math.round(availableForSplit - (detailScrollMaxHeight + detailChrome)));
    const visibleListRows = Math.floor(remainingListHeight / ESTIMATED_ROW_HEIGHT);

    return {
        listMinHeight: Math.round(listMinHeight),
        detailScrollMaxHeight,
        detailImageMaxHeight,
        remainingListHeight,
        visibleListRows,
    };
}

/**
 * Computes horizontal scroll overflow state from adjustment bounds so filter
 * chip overflow indicators appear only when content exceeds the viewport.
 *
 * @param {object} [options]
 * @param {number} [options.value=0] Current adjustment value.
 * @param {number} [options.upper=0] Adjustment upper bound.
 * @param {number} [options.pageSize=0] Visible viewport page size.
 * @param {number} [options.lower=0] Adjustment lower bound.
 * @param {number} [options.tolerance=1] Sub-pixel rounding tolerance.
 * @returns {{overflowing: boolean, canScrollLeft: boolean, canScrollRight: boolean}}
 */
export function computeHorizontalOverflow({
    value = 0,
    upper = 0,
    pageSize = 0,
    lower = 0,
    tolerance = 1,
} = {}) {
    const val = Number.isFinite(value) ? value : 0;
    const lo = Number.isFinite(lower) ? lower : 0;
    const up = Number.isFinite(upper) ? upper : 0;
    const page = Number.isFinite(pageSize) ? pageSize : 0;
    const tol = Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : 1;

    const maxScroll = Math.max(0, up - lo - page);
    const overflowing = page > 0 && maxScroll > tol;
    return {
        overflowing,
        canScrollLeft: overflowing && (val - lo) > tol,
        canScrollRight: overflowing && (up - page - val) > tol,
    };
}
