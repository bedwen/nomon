/**
 * logic/insetGeometry.js
 *
 * Pure, dependency-free geometry, gap clamping, tiling math, and window
 * eligibility rules for Nomon Inset.
 *
 * Architectural contract:
 * - Zero imports from gi://, ../services/, or ../ui/.
 * - Deterministic integer pixel math safe for fractional scaling and
 *   multi-monitor work areas.
 */

export const TILE_SLOTS = Object.freeze({
    FILL: 'fill',
    LEFT: 'left',
    RIGHT: 'right',
    TOP: 'top',
    BOTTOM: 'bottom',
    TOP_LEFT: 'top-left',
    TOP_RIGHT: 'top-right',
    BOTTOM_LEFT: 'bottom-left',
    BOTTOM_RIGHT: 'bottom-right',
});

export const VALID_TILE_SLOTS = Object.freeze(Object.values(TILE_SLOTS));

export const TILE_KEYBINDING_KEYS = Object.freeze([
    Object.freeze({slot: TILE_SLOTS.FILL, key: 'tile-fill', label: 'Fill with Gaps'}),
    Object.freeze({slot: TILE_SLOTS.LEFT, key: 'tile-left', label: 'Left Half'}),
    Object.freeze({slot: TILE_SLOTS.RIGHT, key: 'tile-right', label: 'Right Half'}),
    Object.freeze({slot: TILE_SLOTS.TOP, key: 'tile-top', label: 'Top Half'}),
    Object.freeze({slot: TILE_SLOTS.BOTTOM, key: 'tile-bottom', label: 'Bottom Half'}),
    Object.freeze({slot: TILE_SLOTS.TOP_LEFT, key: 'tile-top-left', label: 'Top-Left Quarter'}),
    Object.freeze({slot: TILE_SLOTS.TOP_RIGHT, key: 'tile-top-right', label: 'Top-Right Quarter'}),
    Object.freeze({slot: TILE_SLOTS.BOTTOM_LEFT, key: 'tile-bottom-left', label: 'Bottom-Left Quarter'}),
    Object.freeze({slot: TILE_SLOTS.BOTTOM_RIGHT, key: 'tile-bottom-right', label: 'Bottom-Right Quarter'}),
]);

export const DOCK_EDGES = Object.freeze({
    NONE: 'NONE',
    TOP: 'TOP',
    BOTTOM: 'BOTTOM',
    LEFT: 'LEFT',
    RIGHT: 'RIGHT',
});

export const MIN_WINDOW_WIDTH = 64;
export const MIN_WINDOW_HEIGHT = 64;
export const MAX_GAP_PX = 256;
export const DEFAULT_RECT_TOLERANCE_PX = 2;
export const DEFAULT_ISLAND_CLEARANCE_PX = 40;
export const DOCK_CHROME_PADDING_PX = 20;
export const MIN_FLIP_SCALE = 0.25;
export const MAX_FLIP_SCALE = 4.0;
export const FLIP_DELTA_THRESHOLD_PX = 2;
export const FLIP_SCALE_THRESHOLD = 0.01;

const SLOT_SET = new Set(VALID_TILE_SLOTS);

/**
 * Clamps a numeric value into [min, max]. Non-finite values fall back to min.
 */
export function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    return Math.min(max, Math.max(min, value));
}

function sanitizeNonNegativeInt(value, fallback = 0, max = MAX_GAP_PX) {
    if (!Number.isFinite(value))
        return Math.round(clamp(fallback, 0, max));
    return Math.round(clamp(value, 0, max));
}

function sanitizeWorkArea(workArea) {
    if (!workArea || typeof workArea !== 'object')
        return null;

    const x = Number.isFinite(workArea.x) ? Math.round(workArea.x) : NaN;
    const y = Number.isFinite(workArea.y) ? Math.round(workArea.y) : NaN;
    const width = Number.isFinite(workArea.width) ? Math.round(workArea.width) : NaN;
    const height = Number.isFinite(workArea.height) ? Math.round(workArea.height) : NaN;

    if (!Number.isFinite(x) || !Number.isFinite(y) || width <= 0 || height <= 0)
        return null;

    return {x, y, width, height};
}

/**
 * Computes Nomon Island's vertical clearance from its layout settings.
 */
export function computeIslandClearance({
    topHuggingMode = false,
    topMargin = 8,
    compactHeight = 32,
} = {}) {
    const margin = topHuggingMode ? 0 : sanitizeNonNegativeInt(topMargin, 8, 64);
    const height = sanitizeNonNegativeInt(compactHeight, 32, 64);
    return margin + height;
}

/**
 * Computes floating dock clearance from Dash-to-Dock / Ubuntu Dock settings.
 * Returns 0 when the dock is fixed (it already reserves work-area struts).
 */
export function computeDockClearance({
    dockFixed = false,
    dashMaxIconSize = 44,
} = {}) {
    if (dockFixed)
        return 0;

    const iconSize = sanitizeNonNegativeInt(dashMaxIconSize, 44, 128);
    return iconSize + DOCK_CHROME_PADDING_PX;
}

/**
 * Normalizes gap settings and resolves effective outer clearances for
 * Nomon Island (primary monitor top edge) and a floating/intellihide dock
 * (along the configured dock edge).
 */
export function normalizeGaps(
    gaps = {},
    {
        isPrimaryMonitor = false,
        detectedIslandClearance = DEFAULT_ISLAND_CLEARANCE_PX,
        dockEdge = DOCK_EDGES.NONE,
        detectedDockClearance = 0,
    } = {}
) {
    const baseTop = sanitizeNonNegativeInt(gaps.topGap, 0);
    const baseBottom = sanitizeNonNegativeInt(gaps.bottomGap, 0);
    const sideGap = sanitizeNonNegativeInt(gaps.sideGap, 0);
    const innerGap = sanitizeNonNegativeInt(gaps.innerGap, 0);

    const respectIslandTopGap = Boolean(gaps.respectIslandTopGap);
    const configuredIsland = sanitizeNonNegativeInt(gaps.islandTopClearance, 0);
    const islandClearance = configuredIsland > 0
        ? configuredIsland
        : sanitizeNonNegativeInt(detectedIslandClearance, DEFAULT_ISLAND_CLEARANCE_PX);
    const extraTop = respectIslandTopGap && isPrimaryMonitor ? islandClearance : 0;

    const respectDockGap = Boolean(gaps.respectDockGap);
    const configuredDock = sanitizeNonNegativeInt(gaps.dockClearance, 0);
    const resolvedDockClearance = configuredDock > 0
        ? configuredDock
        : sanitizeNonNegativeInt(detectedDockClearance, 0);
    const extraDock = respectDockGap ? resolvedDockClearance : 0;

    const normalizedEdge = typeof dockEdge === 'string'
        ? dockEdge.toUpperCase()
        : DOCK_EDGES.NONE;

    let topGap = baseTop + extraTop;
    let bottomGap = baseBottom;
    let leftGap = sideGap;
    let rightGap = sideGap;

    if (extraDock > 0) {
        switch (normalizedEdge) {
        case DOCK_EDGES.BOTTOM:
            bottomGap += extraDock;
            break;
        case DOCK_EDGES.TOP:
            topGap += extraDock;
            break;
        case DOCK_EDGES.LEFT:
            leftGap += extraDock;
            break;
        case DOCK_EDGES.RIGHT:
            rightGap += extraDock;
            break;
        default:
            break;
        }
    }

    return {
        topGap,
        bottomGap,
        leftGap,
        rightGap,
        sideGap,
        innerGap,
    };
}

/**
 * Clamps two opposing gaps so their sum never collapses the available span
 * below `minSpan`. Preserves relative ratios when shrinking oversized gaps.
 */
function clampPair(first, second, totalSpan, minSpan) {
    const effectiveMin = Math.min(Math.max(1, Math.round(minSpan)), totalSpan);
    const maxTotalGap = Math.max(0, totalSpan - effectiveMin);
    const sum = first + second;

    if (sum <= maxTotalGap)
        return [first, second];

    if (maxTotalGap === 0)
        return [0, 0];

    if (sum === 0)
        return [0, 0];

    const scaledFirst = Math.floor((first / sum) * maxTotalGap);
    const scaledSecond = maxTotalGap - scaledFirst;
    return [scaledFirst, scaledSecond];
}

/**
 * Clamps normalized outer and inner gaps to fit inside `workArea` while
 * guaranteeing each resulting pane remains at least `minWidth × minHeight`
 * (or the work area dimension when the monitor is smaller than the minimum).
 */
export function clampGapsToWorkArea(
    workArea,
    gaps,
    {
        columns = 1,
        rows = 1,
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    const safeArea = sanitizeWorkArea(workArea);
    if (!safeArea)
        return null;

    const safeCols = Math.max(1, Math.round(Number.isFinite(columns) ? columns : 1));
    const safeRows = Math.max(1, Math.round(Number.isFinite(rows) ? rows : 1));
    const requiredInnerWidth = safeCols * minWidth;
    const requiredInnerHeight = safeRows * minHeight;

    const [leftGap, rightGap] = clampPair(
        gaps.leftGap,
        gaps.rightGap,
        safeArea.width,
        requiredInnerWidth
    );
    const [topGap, bottomGap] = clampPair(
        gaps.topGap,
        gaps.bottomGap,
        safeArea.height,
        requiredInnerHeight
    );

    const availWidth = safeArea.width - leftGap - rightGap;
    const availHeight = safeArea.height - topGap - bottomGap;

    let innerX = 0;
    if (safeCols > 1) {
        const minPerCol = Math.min(Math.max(1, Math.round(minWidth)), Math.floor(availWidth / safeCols));
        const maxInnerX = Math.max(0, Math.floor((availWidth - safeCols * minPerCol) / (safeCols - 1)));
        innerX = Math.min(gaps.innerGap, maxInnerX);
    }

    let innerY = 0;
    if (safeRows > 1) {
        const minPerRow = Math.min(Math.max(1, Math.round(minHeight)), Math.floor(availHeight / safeRows));
        const maxInnerY = Math.max(0, Math.floor((availHeight - safeRows * minPerRow) / (safeRows - 1)));
        innerY = Math.min(gaps.innerGap, maxInnerY);
    }

    return {
        leftGap,
        rightGap,
        topGap,
        bottomGap,
        innerX,
        innerY,
        innerRect: {
            x: safeArea.x + leftGap,
            y: safeArea.y + topGap,
            width: availWidth,
            height: availHeight,
        },
    };
}

/**
 * Computes a padded rectangle inset cleanly within `workArea`.
 *
 * Returns `null` if `workArea` is invalid or non-positive in size.
 */
export function computePaddedRect(
    workArea,
    gaps = {},
    {
        isPrimaryMonitor = false,
        detectedIslandClearance = DEFAULT_ISLAND_CLEARANCE_PX,
        dockEdge = DOCK_EDGES.NONE,
        detectedDockClearance = 0,
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    const safeArea = sanitizeWorkArea(workArea);
    if (!safeArea)
        return null;

    const normalized = normalizeGaps(gaps, {
        isPrimaryMonitor,
        detectedIslandClearance,
        dockEdge,
        detectedDockClearance,
    });
    const clamped = clampGapsToWorkArea(safeArea, normalized, {
        columns: 1,
        rows: 1,
        minWidth,
        minHeight,
    });

    if (!clamped)
        return null;

    return {
        x: clamped.innerRect.x,
        y: clamped.innerRect.y,
        width: clamped.innerRect.width,
        height: clamped.innerRect.height,
    };
}

/**
 * Splits a 1D span into two balanced halves separated by `gap`.
 * Guarantees: first + gap + second === totalSpan.
 */
function splitSpan(start, totalSpan, gap) {
    const usable = Math.max(2, totalSpan - gap);
    const firstSize = Math.floor(usable / 2);
    const secondSize = totalSpan - gap - firstSize;
    return {
        first: {start, size: firstSize},
        second: {start: start + firstSize + gap, size: secondSize},
    };
}

/**
 * Returns whether `slot` is one of the supported tiling slot names.
 */
export function isValidTileSlot(slot) {
    return typeof slot === 'string' && SLOT_SET.has(slot);
}

/**
 * Computes a gap-aware rectangle for the requested tiling `slot` inside
 * `workArea`. Returns `null` for invalid work areas or unknown slot names.
 */
export function computeTiledRect(
    workArea,
    slot,
    gaps = {},
    {
        isPrimaryMonitor = false,
        detectedIslandClearance = DEFAULT_ISLAND_CLEARANCE_PX,
        dockEdge = DOCK_EDGES.NONE,
        detectedDockClearance = 0,
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    if (!isValidTileSlot(slot))
        return null;

    const safeArea = sanitizeWorkArea(workArea);
    if (!safeArea)
        return null;

    if (slot === TILE_SLOTS.FILL) {
        return computePaddedRect(safeArea, gaps, {
            isPrimaryMonitor,
            detectedIslandClearance,
            dockEdge,
            detectedDockClearance,
            minWidth,
            minHeight,
        });
    }

    const columns =
        slot === TILE_SLOTS.LEFT ||
        slot === TILE_SLOTS.RIGHT ||
        slot === TILE_SLOTS.TOP_LEFT ||
        slot === TILE_SLOTS.TOP_RIGHT ||
        slot === TILE_SLOTS.BOTTOM_LEFT ||
        slot === TILE_SLOTS.BOTTOM_RIGHT
            ? 2
            : 1;

    const rows =
        slot === TILE_SLOTS.TOP ||
        slot === TILE_SLOTS.BOTTOM ||
        slot === TILE_SLOTS.TOP_LEFT ||
        slot === TILE_SLOTS.TOP_RIGHT ||
        slot === TILE_SLOTS.BOTTOM_LEFT ||
        slot === TILE_SLOTS.BOTTOM_RIGHT
            ? 2
            : 1;

    const normalized = normalizeGaps(gaps, {
        isPrimaryMonitor,
        detectedIslandClearance,
        dockEdge,
        detectedDockClearance,
    });
    const clamped = clampGapsToWorkArea(safeArea, normalized, {
        columns,
        rows,
        minWidth,
        minHeight,
    });

    if (!clamped)
        return null;

    const {innerRect, innerX, innerY} = clamped;
    const xSplit = columns === 2
        ? splitSpan(innerRect.x, innerRect.width, innerX)
        : {first: {start: innerRect.x, size: innerRect.width}, second: null};
    const ySplit = rows === 2
        ? splitSpan(innerRect.y, innerRect.height, innerY)
        : {first: {start: innerRect.y, size: innerRect.height}, second: null};

    switch (slot) {
    case TILE_SLOTS.LEFT:
        return {
            x: xSplit.first.start,
            y: innerRect.y,
            width: xSplit.first.size,
            height: innerRect.height,
        };
    case TILE_SLOTS.RIGHT:
        return {
            x: xSplit.second.start,
            y: innerRect.y,
            width: xSplit.second.size,
            height: innerRect.height,
        };
    case TILE_SLOTS.TOP:
        return {
            x: innerRect.x,
            y: ySplit.first.start,
            width: innerRect.width,
            height: ySplit.first.size,
        };
    case TILE_SLOTS.BOTTOM:
        return {
            x: innerRect.x,
            y: ySplit.second.start,
            width: innerRect.width,
            height: ySplit.second.size,
        };
    case TILE_SLOTS.TOP_LEFT:
        return {
            x: xSplit.first.start,
            y: ySplit.first.start,
            width: xSplit.first.size,
            height: ySplit.first.size,
        };
    case TILE_SLOTS.TOP_RIGHT:
        return {
            x: xSplit.second.start,
            y: ySplit.first.start,
            width: xSplit.second.size,
            height: ySplit.first.size,
        };
    case TILE_SLOTS.BOTTOM_LEFT:
        return {
            x: xSplit.first.start,
            y: ySplit.second.start,
            width: xSplit.first.size,
            height: ySplit.second.size,
        };
    case TILE_SLOTS.BOTTOM_RIGHT:
        return {
            x: xSplit.second.start,
            y: ySplit.second.start,
            width: xSplit.second.size,
            height: ySplit.second.size,
        };
    default:
        return null;
    }
}

/**
 * Returns true if two window frame rectangles match within `tolerance` pixels
 * on all four components. Used to prevent fractional-scaling resize loops.
 */
export function rectsMatch(a, b, tolerance = DEFAULT_RECT_TOLERANCE_PX) {
    if (!a || !b)
        return false;

    const tol = Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : DEFAULT_RECT_TOLERANCE_PX;
    return (
        Math.abs(a.x - b.x) <= tol &&
        Math.abs(a.y - b.y) <= tol &&
        Math.abs(a.width - b.width) <= tol &&
        Math.abs(a.height - b.height) <= tol
    );
}

/**
 * Pure window eligibility filter.
 * Rejects fullscreen windows, modal dialogs, transient/child windows,
 * unresizable windows, override-redirect, skip-taskbar, minimized, and
 * non-normal window types.
 */
export function isEligibleWindow(info, {normalWindowType = 0} = {}) {
    if (!info || typeof info !== 'object')
        return false;

    if (info.isFullscreen)
        return false;

    if (info.isModal)
        return false;

    if (info.hasTransientFor)
        return false;

    // Mutter reports allows_resize() as false while a window is maximized,
    // even for normal resizable windows.
    if (info.allowsResize === false && !info.isMaximized)
        return false;

    if (info.isOverrideRedirect)
        return false;

    if (info.isSkipTaskbar)
        return false;

    if (info.isMinimized)
        return false;

    if (info.windowType !== normalWindowType)
        return false;

    return true;
}

/**
 * Computes GPU-composited FLIP (First-Last-Invert-Play) initial transform
 * values (`translationX`, `translationY`, `scaleX`, `scaleY`) that visually
 * place an actor at `fromRect` while its layout geometry is already `toRect`.
 *
 * Returns `null` if either rect is invalid or if the delta is below the
 * animation threshold (no transition needed).
 */
export function computeFlipTransform(fromRect, toRect) {
    if (!fromRect || !toRect)
        return null;

    if (
        !Number.isFinite(fromRect.x) ||
        !Number.isFinite(fromRect.y) ||
        !Number.isFinite(fromRect.width) ||
        !Number.isFinite(fromRect.height) ||
        !Number.isFinite(toRect.x) ||
        !Number.isFinite(toRect.y) ||
        !Number.isFinite(toRect.width) ||
        !Number.isFinite(toRect.height) ||
        fromRect.width <= 0 ||
        fromRect.height <= 0 ||
        toRect.width <= 0 ||
        toRect.height <= 0
    )
        return null;

    const translationX = Math.round(fromRect.x - toRect.x);
    const translationY = Math.round(fromRect.y - toRect.y);
    const scaleX = clamp(fromRect.width / toRect.width, MIN_FLIP_SCALE, MAX_FLIP_SCALE);
    const scaleY = clamp(fromRect.height / toRect.height, MIN_FLIP_SCALE, MAX_FLIP_SCALE);

    const hasMotion =
        Math.abs(translationX) > FLIP_DELTA_THRESHOLD_PX ||
        Math.abs(translationY) > FLIP_DELTA_THRESHOLD_PX ||
        Math.abs(scaleX - 1.0) > FLIP_SCALE_THRESHOLD ||
        Math.abs(scaleY - 1.0) > FLIP_SCALE_THRESHOLD;

    if (!hasMotion)
        return null;

    return {
        translationX,
        translationY,
        scaleX,
        scaleY,
    };
}
