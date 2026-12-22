/**
 * logic/topEdgeGeometry.js
 *
 * Single responsibility: pure, GNOME/Clutter-free top-edge monitor segment
 * and barrier geometry calculations for fullscreen reveal.
 */

import {clamp} from './motionMath.js';

export const DEFAULT_TOP_EDGE_MARGIN_RATIO = 0.18;
export const DEFAULT_TOP_EDGE_WINDOW_TOLERANCE_PX = 4;

/**
 * Computes the safe top-edge fullscreen reveal segment on the primary monitor:
 * - Spans a generous central portion of the primary monitor's top edge (~64%
 *   by default via `edgeMarginRatio = 0.18` on each side) so natural upward
 *   mouse flicks/bumps reliably trigger without needing a dead-center bullseye,
 *   while keeping the top-left GNOME Hot Corner, left browser tabs (e.g. x=180
 *   on 1280px), and top-right window controls safely excluded.
 * - Still honors `compactWidth + sensorPaddingX * 2` on narrower screens,
 *   clamped to `[scaledEdgeMarginX, primaryMonitor.width - scaledEdgeMarginX]`.
 * - Subtracts any horizontal span covered by a monitor positioned directly
 *   above the primary monitor so vertical pointer travel is never blocked.
 */
export function computeTopEdgeSegment({
    primaryMonitor,
    monitors = null,
    compactWidth = 0,
    scaleFactor = 1,
    sensorPaddingX = 24,
    edgeMarginX = 64,
    edgeMarginRatio = DEFAULT_TOP_EDGE_MARGIN_RATIO,
    adjacentMarginX = 16,
    minBarrierWidth = 48,
    hoverStripHeight = 6,
} = {}) {
    if (!primaryMonitor || !Number.isFinite(primaryMonitor.width) || primaryMonitor.width <= 0)
        return null;

    const scale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const scaledPaddingX = Math.round(sensorPaddingX * scale);
    const scaledEdgeMarginX = Math.round(edgeMarginX * scale);
    const scaledAdjacentMarginX = Math.round(adjacentMarginX * scale);
    const scaledMinWidth = Math.round(minBarrierWidth * scale);
    const stripHeight = Math.max(2, Math.round(hoverStripHeight * scale));

    const hardMaxWidth = primaryMonitor.width - scaledEdgeMarginX * 2;
    if (hardMaxWidth < scaledMinWidth)
        return null;

    const safeMarginRatio = Number.isFinite(edgeMarginRatio)
        ? clamp(edgeMarginRatio, 0, 0.45)
        : DEFAULT_TOP_EDGE_MARGIN_RATIO;
    const safeEdgeMarginX = Math.max(
        scaledEdgeMarginX,
        Math.round(primaryMonitor.width * safeMarginRatio)
    );
    const centralSpanWidth = Math.max(0, primaryMonitor.width - safeEdgeMarginX * 2);

    const safeCompactWidth = Number.isFinite(compactWidth) && compactWidth > 0
        ? Math.round(compactWidth)
        : 0;
    const desiredWidth = Math.max(
        centralSpanWidth,
        safeCompactWidth + scaledPaddingX * 2,
        scaledMinWidth
    );
    const width = Math.min(desiredWidth, hardMaxWidth);
    const initialX1 = primaryMonitor.x + Math.round((primaryMonitor.width - width) / 2);
    const initialX2 = initialX1 + width;
    const y = primaryMonitor.y;

    let segments = [{x1: initialX1, x2: initialX2}];
    const allMonitors = Array.isArray(monitors) && monitors.length > 0 ? monitors : [primaryMonitor];

    for (const other of allMonitors) {
        if (!other || other === primaryMonitor)
            continue;

        // Only monitors extending above the primary monitor's top edge can be blocked
        if (other.y >= y || other.y + other.height < y)
            continue;

        const blockStart = other.x - scaledAdjacentMarginX;
        const blockEnd = other.x + other.width + scaledAdjacentMarginX;
        const nextSegments = [];

        for (const seg of segments) {
            if (blockEnd <= seg.x1 || blockStart >= seg.x2) {
                nextSegments.push(seg);
            } else {
                if (blockStart > seg.x1)
                    nextSegments.push({x1: seg.x1, x2: blockStart});
                if (blockEnd < seg.x2)
                    nextSegments.push({x1: blockEnd, x2: seg.x2});
            }
        }

        segments = nextSegments;
        if (segments.length === 0)
            return null;
    }

    const monitorCenterX = primaryMonitor.x + primaryMonitor.width / 2;
    let best = null;
    for (const seg of segments) {
        const segWidth = seg.x2 - seg.x1;
        if (segWidth < scaledMinWidth)
            continue;

        if (!best) {
            best = seg;
            continue;
        }

        const bestWidth = best.x2 - best.x1;
        if (segWidth > bestWidth) {
            best = seg;
        } else if (segWidth === bestWidth) {
            const segDist = Math.abs((seg.x1 + seg.x2) / 2 - monitorCenterX);
            const bestDist = Math.abs((best.x1 + best.x2) / 2 - monitorCenterX);
            if (segDist < bestDist)
                best = seg;
        }
    }

    if (!best)
        return null;

    return {x1: best.x1, x2: best.x2, y, height: stripHeight};
}

/**
 * Pure hit-test for whether pointer coordinates (pointerX, pointerY) fall
 * within an active top-edge fullscreen sensor segment {x1, x2, y, height}.
 */
export function isPointerInTopEdgeSegment(pointerX, pointerY, segment) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY) || !segment)
        return false;

    const {x1, x2, y, height} = segment;
    if (!Number.isFinite(x1) || !Number.isFinite(x2) ||
        !Number.isFinite(y) || !Number.isFinite(height) ||
        x2 <= x1 || height <= 0)
        return false;

    return (
        pointerX >= x1 &&
        pointerX <= x2 &&
        pointerY >= y &&
        pointerY <= y + height
    );
}

/**
 * Pure hit-test for whether a window frame rectangle touches or crosses the
 * top edge of the primary monitor (e.g. a zero-inset edge-to-edge tiled or
 * maximized window while the top panel is hidden).
 */
export function isWindowTouchingTopEdge(
    winRect,
    monitorRect,
    {tolerance = DEFAULT_TOP_EDGE_WINDOW_TOLERANCE_PX} = {}
) {
    if (!winRect || !monitorRect)
        return false;

    if (
        !Number.isFinite(winRect.x) ||
        !Number.isFinite(winRect.y) ||
        !Number.isFinite(winRect.width) ||
        !Number.isFinite(winRect.height) ||
        winRect.width <= 0 ||
        winRect.height <= 0 ||
        !Number.isFinite(monitorRect.x) ||
        !Number.isFinite(monitorRect.y) ||
        !Number.isFinite(monitorRect.width) ||
        !Number.isFinite(monitorRect.height) ||
        monitorRect.width <= 0 ||
        monitorRect.height <= 0
    )
        return false;

    const safeTol = Number.isFinite(tolerance) && tolerance >= 0
        ? tolerance
        : DEFAULT_TOP_EDGE_WINDOW_TOLERANCE_PX;

    const overlapsHorizontally =
        winRect.x < monitorRect.x + monitorRect.width &&
        winRect.x + winRect.width > monitorRect.x;
    const touchesTop =
        winRect.y <= monitorRect.y + safeTol &&
        winRect.y + winRect.height > monitorRect.y;

    return Boolean(overlapsHorizontally && touchesTop);
}

/**
 * Pure window eligibility filter for primary-monitor top-edge and covering
 * window detection.
 *
 * Excludes minimized windows, windows not showing on the active workspace,
 * skip-taskbar windows, override-redirect windows, non-normal window types
 * (docks, desktop, popups, dialogs, tooltips), and sticky desktop/overlay
 * windows placed on all workspaces (e.g. Desktop Icons NG / DING background
 * windows). Keeps genuine maximized, tiled, or fullscreen user windows on the
 * active workspace eligible.
 */
export function isEligibleTopEdgeWindow(info, {normalWindowType = 0} = {}) {
    if (!info || typeof info !== 'object')
        return false;

    if (info.isMinimized)
        return false;

    if (info.showingOnWorkspace === false)
        return false;

    if (info.isSkipTaskbar)
        return false;

    if (info.isOverrideRedirect)
        return false;

    if (info.windowType !== normalWindowType)
        return false;

    if (info.isOnAllWorkspaces)
        return false;

    return true;
}
