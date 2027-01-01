/**
 * extensions/file/logic/radialGeometry.js
 *
 * Pure geometry, angle math, hit-testing, and monitor work-area clamping
 * for the Nomon File radial wheel menu. Zero GI/Shell dependencies.
 */

export const WHEEL_INNER_DEAD_ZONE = 46;
export const WHEEL_RADIUS = 132;
export const OUTER_RING_INNER = 140;
export const OUTER_RING_OUTER = 204;
export const CANVAS_MARGIN = 24;
export const WHEEL_CANVAS_SIZE = (OUTER_RING_OUTER + CANVAS_MARGIN) * 2;
export const CENTER_PILL_MAX_WIDTH = 84;
export const CENTER_PILL_TEXT_MAX_WIDTH = 66;
export const PRIMARY_SLICE_LABEL_OFFSET = -2;

export const DROP_CAPSULE_OFFSET_X = 28;
export const DROP_CAPSULE_OFFSET_Y = 24;
export const DROP_CAPSULE_PADDING = 12;
export const DROP_CAPSULE_REANCHOR_DISTANCE = 160;
export const DROP_CAPSULE_HIT_MARGIN = 12;

const TWO_PI = Math.PI * 2;

/**
 * Normalizes a display scale factor to a positive finite number (default 1).
 *
 * @param {number} scaleFactor
 * @returns {number}
 */
export function normalizeScaleFactor(scaleFactor) {
    return Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
}

/**
 * Returns radial wheel dimensions scaled to physical stage pixels for the
 * active display scale factor.
 *
 * @param {number} [scaleFactor=1]
 * @returns {{
 *   scaleFactor: number,
 *   innerDeadZone: number,
 *   wheelRadius: number,
 *   outerInner: number,
 *   outerOuter: number,
 *   canvasMargin: number,
 *   canvasSize: number,
 * }}
 */
export function getScaledRadialMetrics(scaleFactor = 1) {
    const scale = normalizeScaleFactor(scaleFactor);
    return {
        scaleFactor: scale,
        innerDeadZone: WHEEL_INNER_DEAD_ZONE * scale,
        wheelRadius: WHEEL_RADIUS * scale,
        outerInner: OUTER_RING_INNER * scale,
        outerOuter: OUTER_RING_OUTER * scale,
        canvasMargin: CANVAS_MARGIN * scale,
        canvasSize: Math.round(WHEEL_CANVAS_SIZE * scale),
    };
}

/**
 * Returns drop capsule positioning offsets, work-area padding, re-anchor
 * distance, and hit-test margin scaled for the active monitor HiDPI factor.
 *
 * @param {number} [scaleFactor=1]
 * @returns {{
 *   scaleFactor: number,
 *   offsetX: number,
 *   offsetY: number,
 *   padding: number,
 *   reanchorDistance: number,
 *   hitMargin: number,
 * }}
 */
export function getScaledDropCapsuleMetrics(scaleFactor = 1) {
    const scale = normalizeScaleFactor(scaleFactor);
    return {
        scaleFactor: scale,
        offsetX: Math.round(DROP_CAPSULE_OFFSET_X * scale),
        offsetY: Math.round(DROP_CAPSULE_OFFSET_Y * scale),
        padding: Math.round(DROP_CAPSULE_PADDING * scale),
        reanchorDistance: DROP_CAPSULE_REANCHOR_DISTANCE * scale,
        hitMargin: Math.round(DROP_CAPSULE_HIT_MARGIN * scale),
    };
}

/**
 * Converts actor-local DnD drop coordinates `(localX, localY)` to stage
 * coordinates using the drop target actor's transformed stage origin, falling
 * back to the current stage pointer position when unavailable.
 *
 * @param {number} localX
 * @param {number} localY
 * @param {object} [sources]
 * @param {[number, number]|null} [sources.actorPosition=null]
 * @param {[number, number]|null} [sources.pointerPosition=null]
 * @returns {[number, number]}
 */
export function resolveDropStageCoords(localX, localY, {actorPosition = null, pointerPosition = null} = {}) {
    const hasLocal = Number.isFinite(localX) && Number.isFinite(localY);
    const hasActorPos = Array.isArray(actorPosition) &&
        Number.isFinite(actorPosition[0]) &&
        Number.isFinite(actorPosition[1]);

    if (hasLocal && hasActorPos)
        return [actorPosition[0] + localX, actorPosition[1] + localY];

    const hasPointer = Array.isArray(pointerPosition) &&
        Number.isFinite(pointerPosition[0]) &&
        Number.isFinite(pointerPosition[1]);
    if (hasPointer)
        return [pointerPosition[0], pointerPosition[1]];

    if (hasLocal)
        return [localX, localY];

    return [0, 0];
}

/**
 * Normalizes any angle in radians into [0, 2*PI).
 *
 * @param {number} rad
 * @returns {number}
 */
export function normalizeAngle(rad) {
    if (!Number.isFinite(rad))
        return 0;
    const mod = rad % TWO_PI;
    return mod < 0 ? mod + TWO_PI : mod;
}

/**
 * Computes evenly spaced primary slice angle ranges starting from startAngle.
 *
 * @param {number} count Number of slices.
 * @param {number} [startAngle=-Math.PI / 2] Starting angle (top center by default).
 * @returns {Array<{index: number, start: number, end: number, mid: number, span: number}>}
 */
export function computeSliceAngles(count, startAngle = -Math.PI / 2) {
    if (!Number.isFinite(count) || count <= 0)
        return [];

    const total = Math.floor(count);
    const span = TWO_PI / total;
    const slices = [];

    for (let i = 0; i < total; i++) {
        const start = startAngle + i * span;
        const end = start + span;
        slices.push({
            index: i,
            start,
            end,
            mid: start + span / 2,
            span,
        });
    }

    return slices;
}

/**
 * Computes outer sub-arc slice angles centered around a parent slice midpoint.
 * Automatically shrinks sliceSpan if needed so the arc never overlaps itself.
 *
 * @param {number} parentMid Midpoint angle of the parent slice in radians.
 * @param {number} count Number of sub-actions.
 * @param {number} [sliceSpan=Math.PI / 6] Preferred angular width per sub-slice.
 * @param {number} [gapRad=0.04] Small angular gap between adjacent sub-slices.
 * @returns {Array<{index: number, start: number, end: number, mid: number, span: number}>}
 */
export function computeSubArcAngles(parentMid, count, sliceSpan = Math.PI / 6, gapRad = 0.04) {
    if (!Number.isFinite(count) || count <= 0)
        return [];

    const total = Math.floor(count);
    const maxTotalSpan = Math.min(Math.PI * 1.4, TWO_PI - gapRad * total);
    const effectiveGap = total > 1 ? Math.max(0, gapRad) : 0;
    const effectiveSpan = Math.min(
        sliceSpan,
        (maxTotalSpan - effectiveGap * (total - 1)) / total
    );
    const totalSpan = effectiveSpan * total + effectiveGap * (total - 1);
    const firstStart = parentMid - totalSpan / 2;

    const subSlices = [];
    for (let i = 0; i < total; i++) {
        const start = firstStart + i * (effectiveSpan + effectiveGap);
        const end = start + effectiveSpan;
        subSlices.push({
            index: i,
            start,
            end,
            mid: start + effectiveSpan / 2,
            span: effectiveSpan,
        });
    }

    return subSlices;
}

/**
 * Tests whether a normalized angle lies inside the counterclockwise angular
 * interval [start, end] (handling wraparound across 0 / 2*PI).
 *
 * @param {number} angle
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
export function isAngleInArc(angle, start, end) {
    const span = end - start;
    if (span >= TWO_PI - 1e-9)
        return true;
    if (span <= 0)
        return false;

    const rel = normalizeAngle(angle - start);
    return rel >= 0 && rel <= span + 1e-9;
}

/**
 * Performs hit-testing against the radial wheel and optional active sub-arc.
 *
 * @param {number} dx Pointer X offset from wheel center.
 * @param {number} dy Pointer Y offset from wheel center.
 * @param {Array<{index: number, start: number, end: number}>} slices Primary ring slices.
 * @param {Array<{index: number, start: number, end: number}>|null} [activeSubSlices=null] Outer ring sub-slices.
 * @param {object} [options]
 * @param {number} [options.scaleFactor=1]
 * @param {number|null} [options.innerDeadZone=null]
 * @param {number|null} [options.wheelRadius=null]
 * @param {number|null} [options.outerInner=null]
 * @param {number|null} [options.outerOuter=null]
 * @returns {{zone: 'dead'|'inner'|'outer'|'outside', sliceIndex: number, subIndex: number, distance: number, angle: number}}
 */
export function hitTestRadial(
    dx,
    dy,
    slices = [],
    activeSubSlices = null,
    {
        scaleFactor = 1,
        innerDeadZone = null,
        wheelRadius = null,
        outerInner = null,
        outerOuter = null,
    } = {}
) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy))
        return {zone: 'outside', sliceIndex: -1, subIndex: -1, distance: Infinity, angle: 0};

    const metrics = getScaledRadialMetrics(scaleFactor);
    const effInnerDeadZone = Number.isFinite(innerDeadZone) ? innerDeadZone : metrics.innerDeadZone;
    const effWheelRadius = Number.isFinite(wheelRadius) ? wheelRadius : metrics.wheelRadius;
    const effOuterInner = Number.isFinite(outerInner) ? outerInner : metrics.outerInner;
    const effOuterOuter = Number.isFinite(outerOuter) ? outerOuter : metrics.outerOuter;

    const distance = Math.hypot(dx, dy);
    const angle = normalizeAngle(Math.atan2(dy, dx));

    if (distance < effInnerDeadZone)
        return {zone: 'dead', sliceIndex: -1, subIndex: -1, distance, angle};

    if (distance <= effWheelRadius) {
        for (let i = 0; i < slices.length; i++) {
            const slice = slices[i];
            if (isAngleInArc(angle, slice.start, slice.end))
                return {zone: 'inner', sliceIndex: slice.index ?? i, subIndex: -1, distance, angle};
        }
        return {zone: 'outside', sliceIndex: -1, subIndex: -1, distance, angle};
    }

    if (Array.isArray(activeSubSlices) && activeSubSlices.length > 0 && distance <= effOuterOuter) {
        // Treat the tiny gap between wheelRadius and outerInner as outer band so
        // fluid outward motion never flickers off the sub-arc.
        if (distance >= Math.min(effWheelRadius, effOuterInner)) {
            for (let i = 0; i < activeSubSlices.length; i++) {
                const sub = activeSubSlices[i];
                if (isAngleInArc(angle, sub.start, sub.end)) {
                    return {
                        zone: 'outer',
                        sliceIndex: -1,
                        subIndex: sub.index ?? i,
                        distance,
                        angle,
                    };
                }
            }
        }
    }

    return {zone: 'outside', sliceIndex: -1, subIndex: -1, distance, angle};
}

/**
 * Computes polar-to-cartesian coordinates relative to (cx, cy).
 *
 * @param {number} cx
 * @param {number} cy
 * @param {number} radius
 * @param {number} angle
 * @returns {{x: number, y: number}}
 */
export function polarToCartesian(cx, cy, radius, angle) {
    return {
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
    };
}

/**
 * Clamps the radial menu canvas origin so the wheel stays fully inside the
 * monitor work area while centering as closely as possible on the pointer.
 *
 * @param {number} pointerX
 * @param {number} pointerY
 * @param {number} canvasSize Square canvas dimension in logical pixels.
 * @param {{x: number, y: number, width: number, height: number}} workArea
 * @param {number} [padding=12] Minimum distance from work-area edges.
 * @returns {{x: number, y: number, centerX: number, centerY: number}}
 */
export function clampWheelPosition(pointerX, pointerY, canvasSize, workArea, padding = 12) {
    const size = Number.isFinite(canvasSize) && canvasSize > 0 ? canvasSize : WHEEL_CANVAS_SIZE;
    const safePadding = Number.isFinite(padding) && padding >= 0 ? padding : 0;

    const waX = Number.isFinite(workArea?.x) ? workArea.x : 0;
    const waY = Number.isFinite(workArea?.y) ? workArea.y : 0;
    const waW = Number.isFinite(workArea?.width) && workArea.width > 0 ? workArea.width : size;
    const waH = Number.isFinite(workArea?.height) && workArea.height > 0 ? workArea.height : size;

    const half = size / 2;
    const idealX = (Number.isFinite(pointerX) ? pointerX : waX + waW / 2) - half;
    const idealY = (Number.isFinite(pointerY) ? pointerY : waY + waH / 2) - half;

    const minX = waX + safePadding;
    const maxX = waX + waW - size - safePadding;
    const minY = waY + safePadding;
    const maxY = waY + waH - size - safePadding;

    const x = maxX >= minX
        ? Math.min(Math.max(idealX, minX), maxX)
        : waX + (waW - size) / 2;
    const y = maxY >= minY
        ? Math.min(Math.max(idealY, minY), maxY)
        : waY + (waH - size) / 2;

    const roundedX = Math.round(x);
    const roundedY = Math.round(y);
    return {
        x: roundedX,
        y: roundedY,
        centerX: roundedX + half,
        centerY: roundedY + half,
    };
}

/**
 * Resolves a keyboard navigation event for the radial wheel and its outer
 * submenu ring.
 *
 * When inside a submenu (`hoveredSubIndex >= 0` on a slice with `subActions`),
 * `escape`, `backspace`, and `left` navigate back to the root ring instead of
 * dismissing the menu or trapping keyboard focus. At the root ring, `escape`
 * dismisses the menu, `left` moves to the previous root slice, and `right`
 * enters the submenu (`enter-submenu`) when the focused slice has at least one
 * enabled sub-action (otherwise advancing to the next root slice).
 *
 * @param {{activeSliceIndex: number, hoveredSubIndex: number, busy?: boolean}} state
 * @param {'escape'|'backspace'|'left'|'right'|'up'|'down'|'tab'|'shift-tab'|'activate'|'other'} key
 * @param {Array<{enabled?: boolean, subActions?: Array<{enabled?: boolean}>}>} slices
 * @returns {{
 *   type: 'dismiss'|'enter-submenu'|'exit-submenu'|'select-slice'|'select-sub'|'activate'|'noop'|'propagate',
 *   sliceIndex?: number,
 *   subIndex?: number,
 * }}
 */
export function resolveRadialKeyAction(state, key, slices = []) {
    const activeSliceIndex = Number.isInteger(state?.activeSliceIndex) ? state.activeSliceIndex : -1;
    const hoveredSubIndex = Number.isInteger(state?.hoveredSubIndex) ? state.hoveredSubIndex : -1;
    const busy = Boolean(state?.busy);
    const slice = activeSliceIndex >= 0 && activeSliceIndex < slices.length
        ? slices[activeSliceIndex]
        : null;
    const subActions = Array.isArray(slice?.subActions) ? slice.subActions : [];
    const subCount = subActions.length;
    const inSubmenu = subCount > 0 && hoveredSubIndex >= 0 && hoveredSubIndex < subCount;

    if (key === 'escape') {
        if (!busy && inSubmenu)
            return {type: 'exit-submenu', sliceIndex: activeSliceIndex, subIndex: -1};
        return {type: 'dismiss'};
    }

    if (busy || slices.length === 0)
        return {type: 'noop'};

    if (key === 'backspace') {
        if (inSubmenu)
            return {type: 'exit-submenu', sliceIndex: activeSliceIndex, subIndex: -1};
        return {type: 'noop'};
    }

    if (key === 'left') {
        if (inSubmenu)
            return {type: 'exit-submenu', sliceIndex: activeSliceIndex, subIndex: -1};
        const prev = activeSliceIndex < 0
            ? slices.length - 1
            : (activeSliceIndex - 1 + slices.length) % slices.length;
        return {type: 'select-slice', sliceIndex: prev, subIndex: -1};
    }

    if (key === 'right' && !inSubmenu && slice && slice.enabled !== false) {
        const firstEnabledSubIndex = subActions.findIndex(s => Boolean(s) && s.enabled !== false);
        if (firstEnabledSubIndex !== -1) {
            return {
                type: 'enter-submenu',
                sliceIndex: activeSliceIndex,
                subIndex: firstEnabledSubIndex,
            };
        }
    }

    if (key === 'tab' || key === 'right' || key === 'down') {
        if (inSubmenu) {
            return {
                type: 'select-sub',
                sliceIndex: activeSliceIndex,
                subIndex: (hoveredSubIndex + 1) % subCount,
            };
        }
        const next = activeSliceIndex < 0 ? 0 : (activeSliceIndex + 1) % slices.length;
        return {type: 'select-slice', sliceIndex: next, subIndex: -1};
    }

    if (key === 'shift-tab' || key === 'up') {
        if (inSubmenu) {
            return {
                type: 'select-sub',
                sliceIndex: activeSliceIndex,
                subIndex: (hoveredSubIndex - 1 + subCount) % subCount,
            };
        }
        const prev = activeSliceIndex < 0
            ? slices.length - 1
            : (activeSliceIndex - 1 + slices.length) % slices.length;
        return {type: 'select-slice', sliceIndex: prev, subIndex: -1};
    }

    if (key === 'activate')
        return {type: 'activate'};

    return {type: 'propagate'};
}

/**
 * Resolves the radial wheel tooltip text and warning style for the active
 * slice and optional hovered/focused sub-action.
 *
 * @param {object|null|undefined} slice
 * @param {{hoveredSubIndex?: number, keyboardFocus?: boolean}} [options]
 * @returns {{text: string, isWarn: boolean}}
 */
export function resolveRadialTooltip(slice, {hoveredSubIndex = -1, keyboardFocus = false} = {}) {
    if (!slice)
        return {text: '', isWarn: false};

    const subActions = Array.isArray(slice.subActions) ? slice.subActions : [];
    if (hoveredSubIndex >= 0 && hoveredSubIndex < subActions.length) {
        const sub = subActions[hoveredSubIndex];
        if (!sub.enabled && sub.missingPackage)
            return {text: `Install ${sub.missingPackage}`, isWarn: true};
        return {text: `${slice.label} → ${sub.label}`, isWarn: false};
    }

    if (!slice.enabled && slice.missingPackage)
        return {text: `Missing: ${slice.missingPackage}`, isWarn: true};

    if (subActions.length > 0) {
        const hasEnabledSub = subActions.some(s => Boolean(s) && s.enabled !== false);
        if (keyboardFocus && hasEnabledSub) {
            if (slice.directAction && slice.enabled)
                return {text: `Enter: ${slice.directAction.label} · → Options`, isWarn: false};
            return {
                text: slice.id === 'recipes'
                    ? 'Press → or Enter for recipes'
                    : 'Press → or Enter for options',
                isWarn: false,
            };
        }
        return {
            text: slice.id === 'recipes'
                ? 'Move outward to choose recipe'
                : 'Move outward to choose format',
            isWarn: false,
        };
    }

    if (slice.directAction)
        return {text: slice.directAction.label, isWarn: false};

    return {text: '', isWarn: false};
}
