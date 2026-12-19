/**
 * logic/frameGeometry.js
 *
 * Single responsibility: pure geometry, gap clamping, Nomon Island top
 * clearance, half/quarter/fill tiling slot calculation, and idempotency checks.
 * Zero GNOME/GI dependencies.
 */

import {TILING_SLOTS, isValidSlot} from './tilingSlots.js';

/**
 * Default vertical clearance (px) matching Nomon Island's default resting
 * geometry (8px top margin + 32px compact height).
 */
export const DEFAULT_ISLAND_TOP_CLEARANCE = 40;
export const MAX_GAP_PX = 128;
export const MIN_USABLE_SPAN_PX = 120;
export const DEFAULT_GEOMETRY_TOLERANCE_PX = 2;

function finiteInt(value, fallback = 0) {
    return Number.isFinite(value) ? Math.round(value) : fallback;
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/**
 * Normalizes and clamps a raw gap value in pixels.
 */
export function sanitizeGap(value, fallback = 0) {
    return clamp(finiteInt(value, fallback), 0, MAX_GAP_PX);
}

/**
 * Resolves effective outer and inner gaps, adding Nomon Island top clearance
 * when `respectIslandTopGap` is enabled on the primary monitor.
 */
export function computeEffectiveGaps({
    topGap = 12,
    bottomGap = 12,
    sideGap = 12,
    innerGap = 12,
    respectIslandTopGap = false,
    islandTopClearance = DEFAULT_ISLAND_TOP_CLEARANCE,
    isPrimaryMonitor = true,
} = {}) {
    const baseTop = sanitizeGap(topGap, 12);
    const bottom = sanitizeGap(bottomGap, 12);
    const side = sanitizeGap(sideGap, 12);
    const inner = sanitizeGap(innerGap, 12);
    const extraTop = respectIslandTopGap && isPrimaryMonitor
        ? Math.max(0, finiteInt(islandTopClearance, DEFAULT_ISLAND_TOP_CLEARANCE))
        : 0;

    return {
        top: baseTop + extraTop,
        bottom,
        side,
        inner,
    };
}

/**
 * Computes the padded fill rectangle inside `workArea`, safely clamping gaps
 * so the resulting width and height never collapse below a usable span.
 */
export function computePaddedWorkArea(workArea, gapOptions = {}) {
    if (!workArea ||
        !Number.isFinite(workArea.x) ||
        !Number.isFinite(workArea.y) ||
        !Number.isFinite(workArea.width) ||
        !Number.isFinite(workArea.height) ||
        workArea.width <= 0 ||
        workArea.height <= 0) {
        return null;
    }

    const areaX = Math.round(workArea.x);
    const areaY = Math.round(workArea.y);
    const areaW = Math.max(1, Math.round(workArea.width));
    const areaH = Math.max(1, Math.round(workArea.height));

    const gaps = computeEffectiveGaps(gapOptions);
    const minSpanW = Math.min(MIN_USABLE_SPAN_PX, areaW);
    const minSpanH = Math.min(MIN_USABLE_SPAN_PX, areaH);

    // Clamp horizontal side gaps symmetrically if workArea is narrow.
    const maxSide = Math.max(0, Math.floor((areaW - minSpanW) / 2));
    const side = Math.min(gaps.side, maxSide);

    // Clamp vertical gaps proportionally if top + bottom exceeds available slack.
    const maxVerticalSlack = Math.max(0, areaH - minSpanH);
    let top = gaps.top;
    let bottom = gaps.bottom;
    if (top + bottom > maxVerticalSlack) {
        const total = top + bottom;
        top = total > 0 ? Math.floor((top / total) * maxVerticalSlack) : 0;
        bottom = maxVerticalSlack - top;
    }

    const width = Math.max(1, areaW - 2 * side);
    const height = Math.max(1, areaH - top - bottom);

    return {
        x: areaX + side,
        y: areaY + top,
        width,
        height,
        innerGap: gaps.inner,
    };
}

/**
 * Computes pixel-exact target geometry `{x, y, width, height}` for any
 * supported tiling slot inside `workArea` (multi-monitor and fractional-scaling safe).
 */
export function computeSlotGeometry(workArea, slot, gapOptions = {}) {
    if (!isValidSlot(slot))
        return null;

    const padded = computePaddedWorkArea(workArea, gapOptions);
    if (!padded)
        return null;

    const {x: availX, y: availY, width: availW, height: availH} = padded;

    if (slot === TILING_SLOTS.FILL) {
        return {
            x: availX,
            y: availY,
            width: availW,
            height: availH,
        };
    }

    // Clamp inner gap so each split half keeps at least 1px (or half of min span).
    const maxInnerX = Math.max(0, availW - 2);
    const maxInnerY = Math.max(0, availH - 2);
    const innerX = Math.min(padded.innerGap, maxInnerX);
    const innerY = Math.min(padded.innerGap, maxInnerY);

    const leftW = Math.max(1, Math.floor((availW - innerX) / 2));
    const rightW = Math.max(1, availW - innerX - leftW);
    const rightX = availX + leftW + innerX;

    const topH = Math.max(1, Math.floor((availH - innerY) / 2));
    const bottomH = Math.max(1, availH - innerY - topH);
    const bottomY = availY + topH + innerY;

    switch (slot) {
    case TILING_SLOTS.LEFT:
        return {x: availX, y: availY, width: leftW, height: availH};
    case TILING_SLOTS.RIGHT:
        return {x: rightX, y: availY, width: rightW, height: availH};
    case TILING_SLOTS.TOP:
        return {x: availX, y: availY, width: availW, height: topH};
    case TILING_SLOTS.BOTTOM:
        return {x: availX, y: bottomY, width: availW, height: bottomH};
    case TILING_SLOTS.TOP_LEFT:
        return {x: availX, y: availY, width: leftW, height: topH};
    case TILING_SLOTS.TOP_RIGHT:
        return {x: rightX, y: availY, width: rightW, height: topH};
    case TILING_SLOTS.BOTTOM_LEFT:
        return {x: availX, y: bottomY, width: leftW, height: bottomH};
    case TILING_SLOTS.BOTTOM_RIGHT:
        return {x: rightX, y: bottomY, width: rightW, height: bottomH};
    default:
        return null;
    }
}

/**
 * Returns true if `currentRect` already matches `targetRect` within
 * `tolerancePx` on all four components (prevents redundant Wayland / fractional
 * scaling resize loops).
 */
export function isGeometryAlreadyApplied(
    currentRect,
    targetRect,
    tolerancePx = DEFAULT_GEOMETRY_TOLERANCE_PX
) {
    if (!currentRect || !targetRect)
        return false;

    const tol = Math.max(0, finiteInt(tolerancePx, DEFAULT_GEOMETRY_TOLERANCE_PX));
    if (!Number.isFinite(currentRect.x) || !Number.isFinite(currentRect.y) ||
        !Number.isFinite(currentRect.width) || !Number.isFinite(currentRect.height) ||
        !Number.isFinite(targetRect.x) || !Number.isFinite(targetRect.y) ||
        !Number.isFinite(targetRect.width) || !Number.isFinite(targetRect.height)) {
        return false;
    }

    return (
        Math.abs(currentRect.x - targetRect.x) <= tol &&
        Math.abs(currentRect.y - targetRect.y) <= tol &&
        Math.abs(currentRect.width - targetRect.width) <= tol &&
        Math.abs(currentRect.height - targetRect.height) <= tol
    );
}
