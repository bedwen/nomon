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
    LEFT_THIRD: 'left-third',
    CENTER_THIRD: 'center-third',
    RIGHT_THIRD: 'right-third',
    LEFT_TWO_THIRDS: 'left-two-thirds',
    RIGHT_TWO_THIRDS: 'right-two-thirds',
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
    Object.freeze({slot: TILE_SLOTS.LEFT_THIRD, key: 'tile-left-third', label: 'Left Third'}),
    Object.freeze({slot: TILE_SLOTS.CENTER_THIRD, key: 'tile-center-third', label: 'Center Third'}),
    Object.freeze({slot: TILE_SLOTS.RIGHT_THIRD, key: 'tile-right-third', label: 'Right Third'}),
    Object.freeze({slot: TILE_SLOTS.LEFT_TWO_THIRDS, key: 'tile-left-two-thirds', label: 'Left Two-Thirds'}),
    Object.freeze({slot: TILE_SLOTS.RIGHT_TWO_THIRDS, key: 'tile-right-two-thirds', label: 'Right Two-Thirds'}),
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
export const DEFAULT_WORKAREA_COVER_TOLERANCE_PX = 8;
export const DEFAULT_ISLAND_CLEARANCE_PX = 40;
export const DEFAULT_TOP_PANEL_HEIGHT_PX = 32;
export const TOP_HUGGING_ISLAND_CLEARANCE_PX = 26;
export const MICRO_CAPSULE_HEIGHT_PX = 18;
export const MICRO_CAPSULE_TOP_MARGIN_PX = 4;
export const DOCK_CHROME_PADDING_PX = 20;
export const MIN_FLIP_SCALE = 0.25;
export const MAX_FLIP_SCALE = 4.0;
export const FLIP_DELTA_THRESHOLD_PX = 2;
export const FLIP_SCALE_THRESHOLD = 0.01;
export const MIN_SCALE_FACTOR = 1;
export const MAX_SCALE_FACTOR = 4;

const SLOT_SET = new Set(VALID_TILE_SLOTS);

const MODIFIER_ALIASES = Object.freeze({
    ctrl: 'Control',
    control: 'Control',
    primary: 'Control',
    alt: 'Alt',
    mod1: 'Alt',
    shift: 'Shift',
    super: 'Super',
    mod4: 'Super',
    meta: 'Meta',
    hyper: 'Hyper',
});

const CANONICAL_MODIFIER_ORDER = Object.freeze([
    'Control',
    'Alt',
    'Shift',
    'Super',
    'Meta',
    'Hyper',
]);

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

export function sanitizeScaleFactor(scaleFactor = 1) {
    if (!Number.isFinite(scaleFactor) || scaleFactor <= 0)
        return 1;
    return clamp(scaleFactor, MIN_SCALE_FACTOR, MAX_SCALE_FACTOR);
}

/**
 * Determines whether floating dock clearance should be applied to a given
 * monitor based on Dash-to-Dock / Ubuntu Dock multi-monitor configuration.
 */
export function shouldApplyDockClearance({
    isPrimaryMonitor = false,
    monitorIndex = 0,
    primaryIndex = 0,
    dockMultiMonitor = false,
    dockPreferredMonitor = -1,
} = {}) {
    if (dockMultiMonitor)
        return true;

    if (Number.isInteger(dockPreferredMonitor) && dockPreferredMonitor >= 0)
        return monitorIndex === dockPreferredMonitor;

    if (Number.isInteger(monitorIndex) && Number.isInteger(primaryIndex))
        return isPrimaryMonitor || monitorIndex === primaryIndex;

    return Boolean(isPrimaryMonitor);
}

/**
 * Resolves the preferred monitor index for Dash-to-Dock / Ubuntu Dock using
 * `preferred-monitor-by-connector` (e.g. `'primary'`, `'DP-1'`, `'HDMI-1'`),
 * falling back to the legacy numeric `preferred-monitor` index and finally `-1`
 * (primary monitor).
 */
export function resolveDockPreferredMonitor({
    preferredMonitorByConnector = '',
    preferredMonitor = -1,
    primaryIndex = 0,
    resolveConnector = null,
} = {}) {
    const connector = typeof preferredMonitorByConnector === 'string'
        ? preferredMonitorByConnector.trim()
        : '';

    if (connector.length > 0) {
        if (connector.toLowerCase() === 'primary')
            return Number.isInteger(primaryIndex) && primaryIndex >= 0 ? primaryIndex : -1;

        if (typeof resolveConnector === 'function') {
            try {
                const resolved = resolveConnector(connector);
                if (Number.isInteger(resolved) && resolved >= 0)
                    return resolved;
            } catch {
                // Fall back to numeric preferred-monitor index
            }
        }
    }

    if (Number.isInteger(preferredMonitor) && preferredMonitor >= 0)
        return preferredMonitor;

    return -1;
}

/**
 * Returns true if a window is fully OR partially maximized (horizontal,
 * vertical, or both axes), so GNOME built-in half-tiled windows are detected
 * and unmaximized cleanly before resizing.
 */
export function hasAnyMaximizeFlag({
    isMaximized = false,
    maximizedFlags = 0,
    maximizedHorizontally = false,
    maximizedVertically = false,
} = {}) {
    if (maximizedHorizontally || maximizedVertically)
        return true;
    if (typeof maximizedFlags === 'number' && maximizedFlags !== 0)
        return true;
    return Boolean(isMaximized);
}

/**
 * Dispatches an OSD notification across GNOME Shell 50/51 (`showOne` /
 * `showAll`) and legacy (`show`) OsdWindowManager APIs via feature detection.
 */
export function dispatchOsdFeedback(osdManager, {
    monitorIndex = -1,
    icon = null,
    label = '',
} = {}) {
    if (!osdManager || typeof osdManager !== 'object')
        return false;

    const hasValidMonitor = Number.isInteger(monitorIndex) && monitorIndex >= 0;

    if (hasValidMonitor && typeof osdManager.showOne === 'function') {
        osdManager.showOne(monitorIndex, icon, label);
        return true;
    }

    if (typeof osdManager.showAll === 'function') {
        osdManager.showAll(icon, label);
        return true;
    }

    if (typeof osdManager.show === 'function') {
        osdManager.show(monitorIndex, icon, label);
        return true;
    }

    return false;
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
 * Resolves the top panel's reserved logical height in pixels.
 *
 * When valid `monitor` and `workArea` coordinates are available, computes
 * `topStrut = workArea.y - monitor.y`:
 * - If `topStrut <= 0` (e.g. bottom or side panel layouts with zero top strut),
 *   returns `0` directly without falling back to `panelBox.height` or default.
 * - Otherwise returns `Math.round(topStrut / safeScale)`.
 *
 * Only falls back to a visible, top-aligned `panelBox.height` or
 * `DEFAULT_TOP_PANEL_HEIGHT_PX` when `monitor` or `workArea` cannot be read.
 */
export function resolveTopPanelLogicalHeight({
    monitor = null,
    workArea = null,
    panelBox = null,
    scaleFactor = 1,
} = {}) {
    const safeScale = sanitizeScaleFactor(scaleFactor);
    const hasMonitorY = Boolean(monitor && typeof monitor === 'object' && Number.isFinite(monitor.y));
    const hasWorkAreaY = Boolean(workArea && typeof workArea === 'object' && Number.isFinite(workArea.y));

    if (hasMonitorY && hasWorkAreaY) {
        const topStrut = workArea.y - monitor.y;
        if (topStrut <= 0)
            return 0;
        return Math.round(topStrut / safeScale);
    }

    if (panelBox && typeof panelBox === 'object' && panelBox.visible !== false) {
        const referenceTop = hasMonitorY ? monitor.y : 0;
        const isTopAligned = !Number.isFinite(panelBox.y) || panelBox.y <= referenceTop + 1;
        if (isTopAligned && Number.isFinite(panelBox.height) && panelBox.height > 0)
            return Math.round(panelBox.height / safeScale);
    }

    return DEFAULT_TOP_PANEL_HEIGHT_PX;
}

/**
 * Computes Nomon Island's vertical clearance from its layout settings.
 *
 * - Floating default (`hideTopPanel = true`, `topHuggingMode = false`,
 *   `microPillMode = false`): `topMargin + compactHeight` (default 40px).
 * - Slim top-hugging mode (`topHuggingMode = true`): uses the actual
 *   top-hugging pill height + border (`TOP_HUGGING_ISLAND_CLEARANCE_PX`, 26px)
 *   instead of raw `compact-height`.
 * - Micro-capsule mode (`microPillMode = true`): matches Nomon Island's
 *   `resolveMicroCapsuleState()` contract — only reduces clearance to the 18px
 *   micro-capsule height plus 4px top margin (22px floating, 18px top-hugging)
 *   when `!insetActive`. While Inset framing is active (`insetActive = true`,
 *   the default), Island suppresses micro-capsule mode and stays rendered as
 *   the full compact pill, so full compact clearance is preserved.
 * - Visible top panel (`hideTopPanel = false`): subtracts the top panel's
 *   reserved work-area strut (`topPanelHeight`, default 32px) so `workArea.y`
 *   is never double-counted, returning only positive excess (or 0).
 */
export function computeIslandClearance({
    hideTopPanel = true,
    topHuggingMode = false,
    microPillMode = false,
    insetActive = true,
    topMargin = 8,
    compactHeight = 32,
    topPanelHeight = DEFAULT_TOP_PANEL_HEIGHT_PX,
} = {}) {
    const effectiveMicroPill = Boolean(microPillMode && !insetActive);
    let pillBottom;
    if (effectiveMicroPill) {
        const margin = topHuggingMode ? 0 : MICRO_CAPSULE_TOP_MARGIN_PX;
        pillBottom = margin + MICRO_CAPSULE_HEIGHT_PX;
    } else if (topHuggingMode) {
        pillBottom = TOP_HUGGING_ISLAND_CLEARANCE_PX;
    } else {
        const margin = sanitizeNonNegativeInt(topMargin, 8, 64);
        const height = sanitizeNonNegativeInt(compactHeight, 32, 64);
        pillBottom = margin + height;
    }

    if (!hideTopPanel) {
        const reservedTop = sanitizeNonNegativeInt(topPanelHeight, DEFAULT_TOP_PANEL_HEIGHT_PX, 128);
        return Math.max(0, pillBottom - reservedTop);
    }

    return pillBottom;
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
 * Resolves effective gap settings for a monitor given the number of tiled windows.
 * When `gaps.smartGaps` is true and exactly one tiled window is present, outer
 * monitor gaps (`topGap`, `bottomGap`, `sideGap`) are zeroed while preserving
 * `insetEnabled`, `innerGap`, Island top clearance, and dock clearance settings.
 */
export function resolveEffectiveGaps(gaps = {}, {tiledWindowCount = 0} = {}) {
    if (gaps?.smartGaps && tiledWindowCount === 1) {
        return {
            ...gaps,
            topGap: 0,
            bottomGap: 0,
            sideGap: 0,
        };
    }
    return {...gaps};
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
        scaleFactor = 1,
    } = {}
) {
    const safeScale = sanitizeScaleFactor(scaleFactor);
    const scalePx = value => Math.round(value * safeScale);

    const innerGap = scalePx(sanitizeNonNegativeInt(gaps.innerGap, 0));
    if (gaps.insetEnabled === false) {
        return {
            topGap: 0,
            bottomGap: 0,
            leftGap: 0,
            rightGap: 0,
            sideGap: 0,
            innerGap,
        };
    }

    const baseTop = scalePx(sanitizeNonNegativeInt(gaps.topGap, 0));
    const baseBottom = scalePx(sanitizeNonNegativeInt(gaps.bottomGap, 0));
    const sideGap = scalePx(sanitizeNonNegativeInt(gaps.sideGap, 0));

    const respectIslandTopGap = Boolean(gaps.respectIslandTopGap);
    const configuredIsland = sanitizeNonNegativeInt(gaps.islandTopClearance, 0);
    const islandClearance = configuredIsland > 0
        ? configuredIsland
        : sanitizeNonNegativeInt(detectedIslandClearance, DEFAULT_ISLAND_CLEARANCE_PX);
    const extraTop = respectIslandTopGap && isPrimaryMonitor ? scalePx(islandClearance) : 0;

    const respectDockGap = Boolean(gaps.respectDockGap);
    const configuredDock = sanitizeNonNegativeInt(gaps.dockClearance, 0);
    const resolvedDockClearance = configuredDock > 0
        ? configuredDock
        : sanitizeNonNegativeInt(detectedDockClearance, 0);
    const extraDock = respectDockGap ? scalePx(resolvedDockClearance) : 0;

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

export const PAD_MAXIMIZE_TOGGLE_COOLDOWN_MS = 350;

/**
 * Pure policy deciding whether a `notify::maximized-*` transition on a window
 * should restore its previous (or fallback) unmaximized bounds instead of
 * re-applying auto-pad-maximize. Prevents late Wayland unmaximize acks on
 * newly launched maximized windows from immediately un-padding themselves.
 */
export function shouldRestoreOnMaximize({
    isPaddedMaximized = false,
    hasObservedUnmaximized = false,
    hasConfirmedPaddedBounds = true,
    elapsedMs = 0,
    minToggleDelayMs = PAD_MAXIMIZE_TOGGLE_COOLDOWN_MS,
} = {}) {
    if (!isPaddedMaximized || !hasObservedUnmaximized || !hasConfirmedPaddedBounds)
        return false;
    const threshold = Number.isFinite(minToggleDelayMs) && minToggleDelayMs >= 0
        ? minToggleDelayMs
        : PAD_MAXIMIZE_TOGGLE_COOLDOWN_MS;
    return Number.isFinite(elapsedMs) && elapsedMs >= threshold;
}

/**
 * Computes a centered fallback restore rectangle sized to `ratio` (default 75%)
 * of `workArea`, clamped safely within `workArea` bounds. Used when a window
 * that originally launched maximized is unmaximized without recorded pre-maximize
 * bounds.
 */
export function computeFallbackRestoreRect(
    workArea,
    {
        ratio = 0.75,
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    const safeArea = sanitizeWorkArea(workArea);
    if (!safeArea)
        return null;

    const safeRatio = clamp(Number.isFinite(ratio) ? ratio : 0.75, 0.3, 0.95);
    const safeMinW = Math.min(safeArea.width, Math.max(1, Math.round(minWidth)));
    const safeMinH = Math.min(safeArea.height, Math.max(1, Math.round(minHeight)));
    const width = Math.min(safeArea.width, Math.max(safeMinW, Math.round(safeArea.width * safeRatio)));
    const height = Math.min(safeArea.height, Math.max(safeMinH, Math.round(safeArea.height * safeRatio)));
    const x = Math.round(safeArea.x + (safeArea.width - width) / 2);
    const y = Math.round(safeArea.y + (safeArea.height - height) / 2);

    return {x, y, width, height};
}

/**
 * Clamps a window rectangle strictly inside `workArea`, constraining width and
 * height to `[minWidth..workArea.width]` and `[minHeight..workArea.height]`
 * (bounded by `workArea` dimensions).
 *
 * When a valid `sourceWorkArea` is provided, preserves the rectangle's relative
 * offset from `sourceWorkArea` before clamping `x` and `y` inside `workArea`.
 * Returns `null` if `rect` or `workArea` is invalid.
 */
export function clampRectToWorkArea(
    rect,
    workArea,
    {
        sourceWorkArea = null,
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    const safeArea = sanitizeWorkArea(workArea);
    const safeRect = sanitizeWorkArea(rect);
    if (!safeArea || !safeRect)
        return null;

    const safeMinW = Math.min(
        safeArea.width,
        Math.max(1, Math.round(Number.isFinite(minWidth) ? minWidth : MIN_WINDOW_WIDTH))
    );
    const safeMinH = Math.min(
        safeArea.height,
        Math.max(1, Math.round(Number.isFinite(minHeight) ? minHeight : MIN_WINDOW_HEIGHT))
    );

    const width = clamp(safeRect.width, safeMinW, safeArea.width);
    const height = clamp(safeRect.height, safeMinH, safeArea.height);

    const safeSource = sanitizeWorkArea(sourceWorkArea);
    const candidateX = safeSource
        ? safeArea.x + (safeRect.x - safeSource.x)
        : safeRect.x;
    const candidateY = safeSource
        ? safeArea.y + (safeRect.y - safeSource.y)
        : safeRect.y;

    const maxX = safeArea.x + safeArea.width - width;
    const maxY = safeArea.y + safeArea.height - height;
    const x = clamp(candidateX, safeArea.x, maxX);
    const y = clamp(candidateY, safeArea.y, maxY);

    return {x, y, width, height};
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
        scaleFactor = 1,
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    const safeArea = sanitizeWorkArea(workArea);
    if (!safeArea)
        return null;

    const safeScale = sanitizeScaleFactor(scaleFactor);
    const normalized = normalizeGaps(gaps, {
        isPrimaryMonitor,
        detectedIslandClearance,
        dockEdge,
        detectedDockClearance,
        scaleFactor: safeScale,
    });
    const clamped = clampGapsToWorkArea(safeArea, normalized, {
        columns: 1,
        rows: 1,
        minWidth: Math.round(minWidth * safeScale),
        minHeight: Math.round(minHeight * safeScale),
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
 * Splits a 1D span into three balanced columns separated by `gap`.
 * Guarantees: first + gap + second + gap + third === totalSpan with zero
 * pixel overflow or overlap.
 */
export function splitSpanThirds(start, totalSpan, gap) {
    const safeGap = Math.max(0, Math.min(gap, Math.floor(Math.max(0, totalSpan - 3) / 2)));
    const usable = Math.max(0, totalSpan - 2 * safeGap);
    const base = Math.floor(usable / 3);
    const remainder = usable - base * 3;
    const firstSize = base + (remainder === 2 ? 1 : 0);
    const secondSize = base + (remainder === 1 ? 1 : 0);
    const thirdSize = usable - firstSize - secondSize;
    const secondStart = start + firstSize + safeGap;
    const thirdStart = secondStart + secondSize + safeGap;
    return {
        first: {start, size: firstSize},
        second: {start: secondStart, size: secondSize},
        third: {start: thirdStart, size: thirdSize},
        gap: safeGap,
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
        scaleFactor = 1,
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    if (!isValidTileSlot(slot))
        return null;

    const safeArea = sanitizeWorkArea(workArea);
    if (!safeArea)
        return null;

    const safeScale = sanitizeScaleFactor(scaleFactor);

    if (slot === TILE_SLOTS.FILL) {
        return computePaddedRect(safeArea, gaps, {
            isPrimaryMonitor,
            detectedIslandClearance,
            dockEdge,
            detectedDockClearance,
            scaleFactor: safeScale,
            minWidth,
            minHeight,
        });
    }

    const isThirdsSlot =
        slot === TILE_SLOTS.LEFT_THIRD ||
        slot === TILE_SLOTS.CENTER_THIRD ||
        slot === TILE_SLOTS.RIGHT_THIRD ||
        slot === TILE_SLOTS.LEFT_TWO_THIRDS ||
        slot === TILE_SLOTS.RIGHT_TWO_THIRDS;

    const columns = isThirdsSlot
        ? 3
        : (
            slot === TILE_SLOTS.LEFT ||
            slot === TILE_SLOTS.RIGHT ||
            slot === TILE_SLOTS.TOP_LEFT ||
            slot === TILE_SLOTS.TOP_RIGHT ||
            slot === TILE_SLOTS.BOTTOM_LEFT ||
            slot === TILE_SLOTS.BOTTOM_RIGHT
                ? 2
                : 1
        );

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
        scaleFactor: safeScale,
    });
    const clamped = clampGapsToWorkArea(safeArea, normalized, {
        columns,
        rows,
        minWidth: Math.round(minWidth * safeScale),
        minHeight: Math.round(minHeight * safeScale),
    });

    if (!clamped)
        return null;

    const {innerRect, innerX, innerY} = clamped;

    if (isThirdsSlot) {
        const thirds = splitSpanThirds(innerRect.x, innerRect.width, innerX);
        switch (slot) {
        case TILE_SLOTS.LEFT_THIRD:
            return {
                x: thirds.first.start,
                y: innerRect.y,
                width: thirds.first.size,
                height: innerRect.height,
            };
        case TILE_SLOTS.CENTER_THIRD:
            return {
                x: thirds.second.start,
                y: innerRect.y,
                width: thirds.second.size,
                height: innerRect.height,
            };
        case TILE_SLOTS.RIGHT_THIRD:
            return {
                x: thirds.third.start,
                y: innerRect.y,
                width: thirds.third.size,
                height: innerRect.height,
            };
        case TILE_SLOTS.LEFT_TWO_THIRDS:
            return {
                x: thirds.first.start,
                y: innerRect.y,
                width: thirds.first.size + thirds.gap + thirds.second.size,
                height: innerRect.height,
            };
        case TILE_SLOTS.RIGHT_TWO_THIRDS:
            return {
                x: thirds.second.start,
                y: innerRect.y,
                width: thirds.second.size + thirds.gap + thirds.third.size,
                height: innerRect.height,
            };
        default:
            return null;
        }
    }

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
 * Returns true if `frameRect` covers or fills `workArea` across all four edges
 * within `tolerancePx` (e.g. an unmaximized edge-to-edge fill window left behind
 * while Inset framing was disabled, or spanning a pre-dock work area).
 * Returns false for invalid rectangles, small floating windows, half-tiled
 * windows, or windows already inset beyond `tolerancePx`.
 */
export function isWindowCoveringWorkArea(
    frameRect,
    workArea,
    tolerancePx = DEFAULT_WORKAREA_COVER_TOLERANCE_PX
) {
    if (!frameRect || !workArea)
        return false;

    if (
        !Number.isFinite(frameRect.x) ||
        !Number.isFinite(frameRect.y) ||
        !Number.isFinite(frameRect.width) ||
        !Number.isFinite(frameRect.height) ||
        frameRect.width <= 0 ||
        frameRect.height <= 0 ||
        !Number.isFinite(workArea.x) ||
        !Number.isFinite(workArea.y) ||
        !Number.isFinite(workArea.width) ||
        !Number.isFinite(workArea.height) ||
        workArea.width <= 0 ||
        workArea.height <= 0
    )
        return false;

    const tol = Number.isFinite(tolerancePx) && tolerancePx >= 0
        ? tolerancePx
        : DEFAULT_WORKAREA_COVER_TOLERANCE_PX;

    const coversLeft = frameRect.x <= workArea.x + tol;
    const coversTop = frameRect.y <= workArea.y + tol;
    const coversRight = frameRect.x + frameRect.width >= workArea.x + workArea.width - tol;
    const coversBottom = frameRect.y + frameRect.height >= workArea.y + workArea.height - tol;

    return Boolean(coversLeft && coversTop && coversRight && coversBottom);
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
 * Pure window tracking filter for attaching per-window signal scopes.
 * Rejects non-normal windows (menus, popups, tooltips, docks, splashes,
 * dialogs), override-redirect windows, skip-taskbar windows, modal dialogs,
 * and transient child windows, while still allowing normal windows that are
 * currently minimized, fullscreen, or temporarily unresizable (e.g. maximized)
 * so state transitions can be observed.
 */
export function isTrackableWindow(info, {normalWindowType = 0} = {}) {
    if (!info || typeof info !== 'object')
        return false;

    if (info.windowType !== normalWindowType)
        return false;

    if (info.isOverrideRedirect)
        return false;

    if (info.isSkipTaskbar)
        return false;

    if (info.isModal)
        return false;

    if (info.hasTransientFor)
        return false;

    return true;
}

/**
 * Normalizes a list of WM_CLASS exclusion entries: trims whitespace, drops
 * non-string or empty entries, and deduplicates case-insensitively while
 * preserving first-seen casing and order.
 */
export function normalizeFloatingAppClasses(classes) {
    if (!classes || typeof classes[Symbol.iterator] !== 'function')
        return [];

    const normalized = [];
    const seen = new Set();

    for (const entry of classes) {
        if (typeof entry !== 'string')
            continue;
        const trimmed = entry.trim();
        if (!trimmed)
            continue;
        const lower = trimmed.toLowerCase();
        if (seen.has(lower))
            continue;
        seen.add(lower);
        normalized.push(trimmed);
    }

    return normalized;
}

/**
 * Resolves the preferred application class identifier for a window descriptor,
 * preferring `wmClass` and falling back to `wmClassInstance`.
 */
export function resolveWindowClassName(info) {
    if (typeof info === 'string')
        return info.trim();
    if (!info || typeof info !== 'object')
        return '';

    const wmClass = typeof info.wmClass === 'string' ? info.wmClass.trim() : '';
    if (wmClass)
        return wmClass;

    const wmClassInstance = typeof info.wmClassInstance === 'string'
        ? info.wmClassInstance.trim()
        : '';
    return wmClassInstance;
}

function collectLowerWindowClasses(info) {
    const candidates = new Set();
    if (typeof info === 'string') {
        const trimmed = info.trim();
        if (trimmed)
            candidates.add(trimmed.toLowerCase());
        return candidates;
    }

    if (!info || typeof info !== 'object')
        return candidates;

    if (typeof info.wmClass === 'string') {
        const trimmed = info.wmClass.trim();
        if (trimmed)
            candidates.add(trimmed.toLowerCase());
    }

    if (typeof info.wmClassInstance === 'string') {
        const trimmed = info.wmClassInstance.trim();
        if (trimmed)
            candidates.add(trimmed.toLowerCase());
    }

    return candidates;
}

/**
 * Returns true if a window's `wmClass` or `wmClassInstance` matches any entry
 * in `excludedClasses` (case-insensitive, trimmed, ignoring empty entries).
 */
export function isWindowExcludedByClass(info, excludedClasses) {
    const candidates = collectLowerWindowClasses(info);
    if (candidates.size === 0)
        return false;

    if (!excludedClasses || typeof excludedClasses[Symbol.iterator] !== 'function')
        return false;

    for (const entry of excludedClasses) {
        if (typeof entry !== 'string')
            continue;
        const trimmed = entry.trim();
        if (!trimmed)
            continue;
        if (candidates.has(trimmed.toLowerCase()))
            return true;
    }

    return false;
}

/**
 * Adds a WM_CLASS entry to a floating application list with trimming and
 * case-insensitive deduplication.
 */
export function addFloatingAppClass(classes, className) {
    const normalized = normalizeFloatingAppClasses(classes);
    const trimmed = typeof className === 'string' ? className.trim() : '';
    if (!trimmed)
        return {classes: normalized, added: false, value: ''};

    const lower = trimmed.toLowerCase();
    const existing = normalized.find(entry => entry.toLowerCase() === lower);
    if (existing)
        return {classes: normalized, added: false, value: existing};

    return {
        classes: [...normalized, trimmed],
        added: true,
        value: trimmed,
    };
}

/**
 * Removes all case-insensitive matches for `className` from a floating
 * application list.
 */
export function removeFloatingAppClass(classes, className) {
    const normalized = normalizeFloatingAppClasses(classes);
    const trimmed = typeof className === 'string' ? className.trim() : '';
    if (!trimmed)
        return {classes: normalized, removed: false, value: ''};

    const lower = trimmed.toLowerCase();
    const next = normalized.filter(entry => entry.toLowerCase() !== lower);
    return {
        classes: next,
        removed: next.length !== normalized.length,
        value: trimmed,
    };
}

/**
 * Toggles a window's application class in a persistent floating list.
 * If the window matches any entry via `wmClass` or `wmClassInstance`, all
 * matching entries are removed. Otherwise the resolved class name (`wmClass`,
 * falling back to `wmClassInstance`) is appended.
 */
export function toggleFloatingAppClass(classes, infoOrClassName) {
    const normalized = normalizeFloatingAppClasses(classes);
    const candidates = collectLowerWindowClasses(infoOrClassName);
    const primaryClass = resolveWindowClassName(infoOrClassName);

    if (candidates.size === 0 || !primaryClass) {
        return {
            classes: normalized,
            excluded: false,
            className: '',
            changed: false,
        };
    }

    const matched = normalized.find(entry => candidates.has(entry.toLowerCase()));
    if (matched) {
        const next = normalized.filter(entry => !candidates.has(entry.toLowerCase()));
        return {
            classes: next,
            excluded: false,
            className: matched,
            changed: true,
        };
    }

    return {
        classes: [...normalized, primaryClass],
        excluded: true,
        className: primaryClass,
        changed: true,
    };
}

/**
 * Resolves whether a window is currently floating under combined per-window
 * state and persistent WM_CLASS exclusion rules.
 */
export function isWindowFloating({
    isManuallyFloating = false,
    isClassExcluded = false,
    isForcedTiled = false,
} = {}) {
    if (isManuallyFloating)
        return true;
    if (isClassExcluded)
        return !isForcedTiled;
    return false;
}

/**
 * Computes the next per-window floating override state when the user invokes
 * per-window `toggleFloatingFocused()` without mutating persistent class rules.
 */
export function computeNextWindowFloatState({
    isManuallyFloating = false,
    isClassExcluded = false,
    isForcedTiled = false,
} = {}) {
    const currentlyFloating = isWindowFloating({
        isManuallyFloating,
        isClassExcluded,
        isForcedTiled,
    });

    if (currentlyFloating) {
        return {
            isManuallyFloating: false,
            isForcedTiled: Boolean(isClassExcluded),
            nowFloating: false,
        };
    }

    return {
        isManuallyFloating: !isClassExcluded,
        isForcedTiled: false,
        nowFloating: true,
    };
}

/**
 * Determines whether WindowInsetService is the geometry authority on
 * monitor/workarea/workspace changes. When auto-tile is active, AutoTileService
 * is the single authority so WindowInsetService must not reapply saved slots.
 */
export function shouldWindowInsetHandleGeometry({autoTileEnabled = false} = {}) {
    return !autoTileEnabled;
}

/**
 * Determines whether WindowInsetService should proactively attach per-window
 * signal scopes to track newly created and existing normal windows.
 */
export function shouldWindowInsetTrackWindows({
    autoTileEnabled = false,
    autoPadMaximize = false,
    insetEnabled = true,
} = {}) {
    return !autoTileEnabled && Boolean(autoPadMaximize) && Boolean(insetEnabled);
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

/**
 * Computes the current on-screen visual rectangle of a window actor given its
 * layout `frameRect` and any active Clutter FLIP transform (assuming pivot 0,0).
 * Used to preserve visual continuity when interrupting an in-flight animation.
 */
export function computeVisualRect(frameRect, transform = null) {
    if (
        !frameRect ||
        !Number.isFinite(frameRect.x) ||
        !Number.isFinite(frameRect.y) ||
        !Number.isFinite(frameRect.width) ||
        !Number.isFinite(frameRect.height) ||
        frameRect.width <= 0 ||
        frameRect.height <= 0
    )
        return null;

    if (!transform || typeof transform !== 'object') {
        return {
            x: frameRect.x,
            y: frameRect.y,
            width: frameRect.width,
            height: frameRect.height,
        };
    }

    const tx = Number.isFinite(transform.translationX) ? transform.translationX : 0;
    const ty = Number.isFinite(transform.translationY) ? transform.translationY : 0;
    const sx = Number.isFinite(transform.scaleX) && transform.scaleX > 0
        ? clamp(transform.scaleX, MIN_FLIP_SCALE, MAX_FLIP_SCALE)
        : 1.0;
    const sy = Number.isFinite(transform.scaleY) && transform.scaleY > 0
        ? clamp(transform.scaleY, MIN_FLIP_SCALE, MAX_FLIP_SCALE)
        : 1.0;

    return {
        x: Math.round(frameRect.x + tx),
        y: Math.round(frameRect.y + ty),
        width: Math.max(1, Math.round(frameRect.width * sx)),
        height: Math.max(1, Math.round(frameRect.height * sy)),
    };
}

/**
 * Rebases the starting rectangle for a new FLIP animation from the actor's
 * live visual transform relative to its committed `baseRect` when an earlier
 * animation is still active, preventing backward jumps during rapid Wayland
 * tiling transitions.
 */
export function rebaseFlipFromRect({
    isAnimating = false,
    baseRect = null,
    fallbackFromRect = null,
    transform = null,
} = {}) {
    if (isAnimating) {
        const anchor = baseRect ?? fallbackFromRect;
        const visual = computeVisualRect(anchor, transform);
        if (visual)
            return visual;
    }

    return fallbackFromRect ?? baseRect ?? null;
}

const PRIMARY_MODIFIER_SET = new Set(['Control', 'Alt', 'Super', 'Meta', 'Hyper']);
const FUNCTION_KEY_REGEX = /^f([1-9]|[12][0-9]|3[0-5])$/i;

/**
 * Validates a GTK/GNOME keyboard shortcut accelerator string.
 * Requires known `<Modifier>` tokens, a non-empty key token without internal
 * whitespace or stray angle brackets, and either a primary (non-Shift)
 * modifier or a function key (`F1`–`F35`).
 */
export function isValidAcceleratorString(accel) {
    if (typeof accel !== 'string')
        return false;

    const trimmed = accel.trim();
    if (!trimmed || trimmed.toLowerCase() === 'disabled')
        return false;

    if (/\s/.test(trimmed))
        return false;

    let rest = trimmed;
    let hasPrimaryModifier = false;
    const modRegex = /^<([^<>]+)>/;
    let match = modRegex.exec(rest);

    while (match) {
        const canonical = MODIFIER_ALIASES[match[1].toLowerCase()];
        if (!canonical)
            return false;
        if (PRIMARY_MODIFIER_SET.has(canonical))
            hasPrimaryModifier = true;
        rest = rest.slice(match[0].length);
        match = modRegex.exec(rest);
    }

    if (!rest || rest.includes('<') || rest.includes('>'))
        return false;

    if (!hasPrimaryModifier && !FUNCTION_KEY_REGEX.test(rest))
        return false;

    return true;
}

/**
 * Normalizes a GTK/GNOME accelerator string (e.g. `<Alt><Super>left`) into a
 * canonical comparable form (`<Alt><Super>left` -> `<Alt><Super>left` with
 * canonical modifier ordering `<Control><Alt><Shift><Super><Meta><Hyper>key`).
 * Returns `''` for empty or invalid accelerators.
 */
export function normalizeAccelerator(accel) {
    if (typeof accel !== 'string')
        return '';

    const trimmed = accel.trim();
    if (!trimmed || trimmed.toLowerCase() === 'disabled')
        return '';

    const modifiers = new Set();
    let rest = trimmed;
    const modRegex = /^<([^>]+)>/;
    let match = modRegex.exec(rest);

    while (match) {
        const rawMod = match[1].trim().toLowerCase();
        const canonical = MODIFIER_ALIASES[rawMod];
        if (canonical)
            modifiers.add(canonical);
        else if (rawMod.length > 0)
            modifiers.add(match[1].trim());
        rest = rest.slice(match[0].length);
        match = modRegex.exec(rest);
    }

    const key = rest.trim().toLowerCase();
    if (!key)
        return '';

    const orderedMods = [];
    for (const mod of CANONICAL_MODIFIER_ORDER) {
        if (modifiers.has(mod)) {
            orderedMods.push(`<${mod}>`);
            modifiers.delete(mod);
        }
    }
    for (const extraMod of Array.from(modifiers).sort())
        orderedMods.push(`<${extraMod}>`);

    return `${orderedMods.join('')}${key}`;
}

/**
 * Detects conflicts for a set of Nomon Inset shortcuts against both sibling
 * Inset shortcuts and external GNOME system shortcuts.
 *
 * @param {Array<{key: string, label: string, accelerators: string[]}>} insetBindings
 * @param {Array<{source: string, label: string, accelerators: string[]}>} [systemBindings]
 * @returns {Map<string, Array<{type: 'internal'|'system', label: string, source?: string}>>}
 */
export function findShortcutConflicts(insetBindings = [], systemBindings = []) {
    const conflicts = new Map();
    const insetByAccel = new Map();
    const systemByAccel = new Map();

    for (const binding of insetBindings) {
        if (!binding || !binding.key)
            continue;
        for (const raw of binding.accelerators ?? []) {
            const norm = normalizeAccelerator(raw);
            if (!norm)
                continue;
            if (!insetByAccel.has(norm))
                insetByAccel.set(norm, []);
            insetByAccel.get(norm).push(binding);
        }
    }

    for (const sys of systemBindings) {
        if (!sys)
            continue;
        for (const raw of sys.accelerators ?? []) {
            const norm = normalizeAccelerator(raw);
            if (!norm)
                continue;
            if (!systemByAccel.has(norm))
                systemByAccel.set(norm, []);
            systemByAccel.get(norm).push(sys);
        }
    }

    for (const binding of insetBindings) {
        if (!binding || !binding.key)
            continue;
        const found = [];
        const seen = new Set();

        for (const raw of binding.accelerators ?? []) {
            const norm = normalizeAccelerator(raw);
            if (!norm)
                continue;

            for (const other of insetByAccel.get(norm) ?? []) {
                if (other.key === binding.key)
                    continue;
                const sig = `internal:${other.key}`;
                if (!seen.has(sig)) {
                    seen.add(sig);
                    found.push({type: 'internal', label: other.label || other.key});
                }
            }

            for (const sys of systemByAccel.get(norm) ?? []) {
                const sig = `system:${sys.source || ''}:${sys.label || ''}`;
                if (!seen.has(sig)) {
                    seen.add(sig);
                    found.push({
                        type: 'system',
                        source: sys.source || 'GNOME',
                        label: sys.label || 'System shortcut',
                    });
                }
            }
        }

        if (found.length > 0)
            conflicts.set(binding.key, found);
    }

    return conflicts;
}
