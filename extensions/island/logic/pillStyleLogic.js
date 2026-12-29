/**
 * logic/pillStyleLogic.js
 *
 * Single responsibility: pure, GNOME/Clutter-free compact pill and
 * Micro-Capsule width/height bounds, margins, surface border-radius, and
 * status dot calculations for Nomon Island.
 */

import {MIN_DIMENSION, clamp, finiteOr} from './motionMath.js';

export const MIN_COMPACT_HEIGHT = 26;
export const MAX_COMPACT_HEIGHT = 44;
export const DEFAULT_COMPACT_HEIGHT = 32;
export const TOP_HUGGING_COMPACT_HEIGHT = 24;
export const MICRO_CAPSULE_HEIGHT = 18;
export const MICRO_CAPSULE_MIN_WIDTH = 64;
export const MICRO_CAPSULE_DEFAULT_WIDTH = 68;
export const MICRO_CAPSULE_TOP_MARGIN = 4;
export const MICRO_CAPSULE_COLLAPSE_DELAY_MS = 400;

/**
 * Resolves the effective display scale factor for a target monitor in
 * mixed-DPI and fractional/logical framebuffer setups.
 * - When both `monitor.geometry_scale` and `stageScaleFactor` are valid,
 *   caps the returned factor to `Math.min(monitorScale, stageScaleFactor)` so
 *   GNOME 50/51 logical `scale-monitor-framebuffer` mode (`stageScaleFactor = 1`)
 *   never double-scales UI geometry while mixed-DPI physical integer scaling
 *   (`stageScaleFactor = 2`, `monitor.geometry_scale = 1`) keeps per-monitor scale.
 * - Falls back to whichever factor is valid, and finally `1`.
 */
export function resolveMonitorScaleFactor({monitor = null, stageScaleFactor = null} = {}) {
    const monitorScale = monitor?.geometry_scale;
    const hasMonitorScale = Number.isFinite(monitorScale) && monitorScale > 0;
    const hasStageScale = Number.isFinite(stageScaleFactor) && stageScaleFactor > 0;

    if (hasMonitorScale && hasStageScale)
        return Math.min(monitorScale, stageScaleFactor);

    if (hasMonitorScale)
        return monitorScale;

    if (hasStageScale)
        return stageScaleFactor;

    return 1;
}

/**
 * Resolves and clamps the compact-height preference to the safe [26, 44] px
 * range, falling back to DEFAULT_COMPACT_HEIGHT (32) for invalid values.
 */
export function resolveCompactHeight(rawHeight) {
    if (!Number.isFinite(rawHeight) || rawHeight <= 0)
        return DEFAULT_COMPACT_HEIGHT;

    return clamp(Math.round(rawHeight), MIN_COMPACT_HEIGHT, MAX_COMPACT_HEIGHT);
}

/**
 * Resolves the effective top margin (px) for the island pill.
 * - Returns 0 in slim top-hugging mode so the pill attaches flush to the top
 *   screen edge without reserving workspace struts.
 * - Returns MICRO_CAPSULE_TOP_MARGIN (4px) when resting in floating
 *   micro-capsule mode so it floats subtly away from the screen edge.
 */
export function computeEffectiveTopMargin(
    rawTopMargin,
    topHuggingMode = false,
    {microCapsule = false} = {}
) {
    if (topHuggingMode)
        return 0;

    if (microCapsule)
        return MICRO_CAPSULE_TOP_MARGIN;

    if (!Number.isFinite(rawTopMargin))
        return 0;

    return Math.max(0, Math.round(rawTopMargin));
}

/**
 * Computes logical styling metrics for the resting Micro-Capsule.
 * - Always 18px tall with a 9px capsule radius (applied to bottom corners only
 *   when top-hugging mode is also active).
 * - Floats 4px from the top edge unless top-hugging mode pins it to 0px.
 */
export function computeMicroCapsuleStyle({topHuggingMode = false} = {}) {
    const height = MICRO_CAPSULE_HEIGHT;
    return {
        height,
        minWidth: MICRO_CAPSULE_MIN_WIDTH,
        defaultWidth: MICRO_CAPSULE_DEFAULT_WIDTH,
        borderRadius: Math.round(height / 2),
        topMargin: topHuggingMode ? 0 : MICRO_CAPSULE_TOP_MARGIN,
        verticalPadding: topHuggingMode ? 1 : 2,
        horizontalPadding: 10,
        innerMinHeight: Math.max(0, height - (topHuggingMode ? 1 : 2)),
    };
}

/**
 * Computes scaled Micro-Capsule width (px) from measured natural width once
 * mapped on stage, or falls back to a clean dot-count estimate around 64-76px
 * before mapping.
 */
export function computeMicroCapsuleWidth({
    measuredNaturalWidth = 0,
    dotCount = 1,
    hasStatusDot = false,
    scaleFactor = 1,
} = {}) {
    const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const minWidth = Math.max(MIN_DIMENSION, Math.round(MICRO_CAPSULE_MIN_WIDTH * safeScale));
    const safeNat = finiteOr(measuredNaturalWidth, 0);

    if (safeNat > 0) {
        const chromeAllowance = Math.round(4 * safeScale);
        return Math.max(minWidth, Math.ceil(safeNat) + chromeAllowance);
    }

    const safeDots = clamp(Math.round(finiteOr(dotCount, 1)), 1, 5);
    const activeDashWidth = 12;
    const inactiveDotWidth = 4;
    const dotSpacing = 4;
    const dotsContentWidth = activeDashWidth + (safeDots - 1) * (inactiveDotWidth + dotSpacing);
    const statusWidth = hasStatusDot ? 9 : 0;
    const paddingAndChrome = 24;
    const logicalWidth = Math.max(
        MICRO_CAPSULE_DEFAULT_WIDTH,
        dotsContentWidth + statusWidth + paddingAndChrome
    );
    return Math.max(minWidth, Math.round(logicalWidth * safeScale));
}

/**
 * Resolves the single subtle status accent dot shown inside the Micro-Capsule.
 * Priority: screen recording (red) > unread notifications (accent) > active media (green) > none.
 */
export function resolveMicroCapsuleStatus({
    isRecording = false,
    hasUnreadNotifications = false,
    mediaPlaying = false,
} = {}) {
    if (isRecording)
        return 'recording';
    if (hasUnreadNotifications)
        return 'notification';
    if (mediaPlaying)
        return 'media';
    return 'none';
}

/**
 * Resolves the effective compact pill height (px).
 * Uses the slimmer TOP_HUGGING_COMPACT_HEIGHT (24px) when top-hugging mode is
 * active; otherwise resolves compact-height within [26, 44] px.
 */
export function computeEffectiveCompactHeight(rawHeight, topHuggingMode = false) {
    if (topHuggingMode)
        return TOP_HUGGING_COMPACT_HEIGHT;

    return resolveCompactHeight(rawHeight);
}

/**
 * Computes compact pill styling metrics derived from compact-height:
 * - In floating mode (topHuggingMode = false):
 *   - borderRadius: Math.round(height / 2) for a true capsule silhouette
 *   - verticalPadding: scaled smoothly from 2px (at 26px) to 6px (at 44px)
 *   - innerMinHeight: logical height minus the 2px outer surface border
 * - In slim top-hugging mode (topHuggingMode = true):
 *   - height: TOP_HUGGING_COMPACT_HEIGHT (24px)
 *   - borderRadius: 12px (applied to bottom corners only)
 *   - verticalPadding: 1px to keep compact icons and labels unclipped
 *   - innerMinHeight: logical height minus the 1px bottom border (top border is 0)
 */
export function computeCompactPillStyle(height, {topHuggingMode = false} = {}) {
    if (topHuggingMode) {
        const safeHeight = TOP_HUGGING_COMPACT_HEIGHT;
        return {
            height: safeHeight,
            borderRadius: Math.round(safeHeight / 2),
            verticalPadding: 1,
            innerMinHeight: Math.max(0, safeHeight - 1),
        };
    }

    const safeHeight = resolveCompactHeight(height);
    const borderRadius = Math.round(safeHeight / 2);
    const verticalPadding = clamp(Math.round((safeHeight - 20) / 4), 2, 6);
    const innerMinHeight = Math.max(0, safeHeight - 2);
    return {
        height: safeHeight,
        borderRadius,
        verticalPadding,
        innerMinHeight,
    };
}

/**
 * Resolves the inline surface border-radius (px) for the pill surface.
 * - In compact mode while shrinking from expanded, keeps at least 24px so the
 *   transition starts smoothly from the expanded card's 24px corners and Cairo
 *   clamps the radius naturally to height/2 as the pill reaches capsule height.
 * - In settled compact mode, uses the exact capsule radius Math.round(height/2).
 * - Outside compact mode, returns null so CSS rules (.nomon-island-pill /
 *   .nomon-island-pill-expanded) control the radius.
 */
export function computeSurfaceBorderRadius({
    mode = 'compact',
    compactRadius = Math.round(DEFAULT_COMPACT_HEIGHT / 2),
    isShrinkingFromExpanded = false,
    expandedRadius = 24,
} = {}) {
    if (mode !== 'compact')
        return null;

    const safeCompactRadius = Math.max(1, Math.round(finiteOr(compactRadius, Math.round(DEFAULT_COMPACT_HEIGHT / 2))));
    if (isShrinkingFromExpanded) {
        const safeExpandedRadius = Math.max(1, Math.round(finiteOr(expandedRadius, 24)));
        return Math.max(safeCompactRadius, safeExpandedRadius);
    }

    return safeCompactRadius;
}

/**
 * Formats the inline surface style string for a resolved compact border radius.
 * - Returns null when radius is null (non-compact modes defer to stylesheet).
 * - In top-hugging mode, flattens top corners (`0 0 <r>px <r>px`) and removes
 *   the top border (`border-top-width: 0`) for a clean top-edge notch.
 */
export function formatCompactSurfaceStyle(radius, {topHuggingMode = false} = {}) {
    if (radius === null || radius === undefined || !Number.isFinite(radius))
        return null;

    const safeRadius = Math.max(1, Math.round(radius));
    if (topHuggingMode)
        return `border-radius: 0 0 ${safeRadius}px ${safeRadius}px; border-top-width: 0;`;

    return `border-radius: ${safeRadius}px;`;
}

/**
 * Computes compact pill width dynamically from the measured natural width of
 * visible compact content once mapped on stage, using compactBase strictly as
 * a minimum width floor (without stacking hardcoded extra-width estimates).
 * Falls back to compactBase + fallback extras only before the actor is mapped
 * on stage (measuredNaturalWidth <= 0).
 */
export function computeCompactWidth({
    compactBase = 150,
    measuredNaturalWidth = 0,
    chromeAllowance = 4,
    fallbackExtraWidth = 0,
    activityExtraWidth = 0,
    recordingExtraWidth = 0,
} = {}) {
    const safeBase = Math.max(MIN_DIMENSION, Math.round(finiteOr(compactBase, MIN_DIMENSION)));
    const safeNat = finiteOr(measuredNaturalWidth, 0);
    const safeChrome = Math.max(0, Math.round(finiteOr(chromeAllowance, 0)));

    if (safeNat > 0)
        return Math.max(safeBase, Math.ceil(safeNat) + safeChrome);

    const safeExtra =
        Math.max(0, Math.round(finiteOr(fallbackExtraWidth, 0))) +
        Math.max(0, Math.round(finiteOr(activityExtraWidth, 0))) +
        Math.max(0, Math.round(finiteOr(recordingExtraWidth, 0)));
    return Math.max(MIN_DIMENSION, safeBase + safeExtra);
}
