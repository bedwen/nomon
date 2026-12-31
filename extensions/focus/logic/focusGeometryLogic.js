/**
 * extensions/focus/logic/focusGeometryLogic.js
 *
 * Pure geometry and presentation rules for the Nomon Focus Shell capsule.
 * Zero gi://, ui/, or services/ imports.
 */

export const FOCUS_PRESENTATION_MODES = Object.freeze({
    COMPANION: 'companion',
    INTEGRATED: 'integrated',
    STANDALONE: 'standalone',
});

const COMPANION_GAP_PX = 8;
const MONITOR_EDGE_MARGIN_PX = 8;

/**
 * Resolves whether the independent Focus capsule should be visible and which
 * presentation mode is active.
 *
 * @param {object} params
 * @param {string} [params.displayMode='companion']
 * @param {boolean} [params.islandActive=false]
 * @param {object|null} [params.anchor=null]
 * @param {string} [params.timerStatus='idle']
 * @param {boolean} [params.inFullscreen=false]
 * @param {boolean} [params.locked=false]
 * @returns {{visible: boolean, mode: string}}
 */
export function resolveCapsulePresentation({
    displayMode = FOCUS_PRESENTATION_MODES.COMPANION,
    islandActive = false,
    anchor = null,
    timerStatus = 'idle',
    inFullscreen = false,
    locked = false,
} = {}) {
    const isTimerActive = timerStatus === 'running' || timerStatus === 'paused';

    if (islandActive) {
        if (displayMode === FOCUS_PRESENTATION_MODES.INTEGRATED) {
            return {
                visible: false,
                mode: FOCUS_PRESENTATION_MODES.INTEGRATED,
            };
        }

        if (inFullscreen || locked) {
            return {
                visible: false,
                mode: FOCUS_PRESENTATION_MODES.COMPANION,
            };
        }

        const hostVisible = anchor ? (Boolean(anchor.visible) && !anchor.microCapsule) : true;
        return {
            visible: isTimerActive && hostVisible,
            mode: FOCUS_PRESENTATION_MODES.COMPANION,
        };
    }

    return {
        visible: isTimerActive && !inFullscreen && !locked,
        mode: FOCUS_PRESENTATION_MODES.STANDALONE,
    };
}

/**
 * Resolves the explicit height for the Focus capsule when docked beside a
 * compact Nomon Island pill so both capsules align vertically edge-to-edge.
 * Returns `null` in expanded or standalone modes to use natural CSS height.
 *
 * @param {object} params
 * @param {string} params.mode
 * @param {{height?: number, expanded?: boolean}|null} [params.anchor=null]
 * @param {number} [params.scaleFactor=1]
 * @returns {number|null}
 */
export function resolveCompanionCapsuleHeight({
    mode,
    anchor = null,
    scaleFactor = 1,
} = {}) {
    if (
        mode !== FOCUS_PRESENTATION_MODES.COMPANION ||
        !anchor ||
        anchor.expanded ||
        !Number.isFinite(anchor.height) ||
        anchor.height <= 0
    ) {
        return null;
    }
    const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    return Math.max(Math.round(24 * safeScale), Math.round(anchor.height));
}

/**
 * Computes screen coordinates for the Focus capsule in companion or standalone mode.
 *
 * @param {object} params
 * @param {string} params.mode
 * @param {{x: number, y: number, width: number, height: number}} params.monitor
 * @param {{x: number, y: number, width: number, height: number, visible?: boolean, expanded?: boolean}|null} [params.anchor=null]
 * @param {number} params.capsuleWidth
 * @param {number} params.capsuleHeight
 * @param {number} [params.topMargin=6]
 * @param {number} [params.panelHeight=0]
 * @param {number} [params.scaleFactor=1]
 * @returns {{x: number, y: number, side: 'right'|'left'|'center'}}
 */
export function computeCapsulePosition({
    mode,
    monitor,
    anchor = null,
    capsuleWidth,
    capsuleHeight,
    topMargin = 6,
    panelHeight = 0,
    scaleFactor = 1,
}) {
    const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const width = Math.max(1, Math.round(capsuleWidth));
    const height = Math.max(1, Math.round(capsuleHeight));
    const gap = Math.round(COMPANION_GAP_PX * safeScale);
    const edgeMargin = Math.round(MONITOR_EDGE_MARGIN_PX * safeScale);

    const minX = monitor.x + edgeMargin;
    const maxX = Math.max(minX, monitor.x + monitor.width - width - edgeMargin);
    const minY = monitor.y;
    const maxY = Math.max(minY, monitor.y + monitor.height - height - edgeMargin);

    if (
        mode === FOCUS_PRESENTATION_MODES.COMPANION &&
        anchor &&
        Number.isFinite(anchor.x) &&
        Number.isFinite(anchor.y) &&
        Number.isFinite(anchor.width) &&
        anchor.width > 0
    ) {
        let x = anchor.x + anchor.width + gap;
        let side = 'right';

        if (x + width > monitor.x + monitor.width - edgeMargin) {
            x = anchor.x - width - gap;
            side = 'left';
        }

        const anchorHeight = Number.isFinite(anchor.height) && anchor.height > 0 ? anchor.height : height;
        const yRaw = anchor.expanded
            ? anchor.y + Math.round(6 * safeScale)
            : anchor.y + Math.round((anchorHeight - height) / 2);

        return {
            x: Math.min(maxX, Math.max(minX, Math.round(x))),
            y: Math.min(maxY, Math.max(minY, Math.round(yRaw))),
            side,
        };
    }

    const x = monitor.x + Math.round((monitor.width - width) / 2);
    const y = monitor.y + Math.max(0, Math.round(panelHeight)) + Math.round(Math.max(0, topMargin) * safeScale);

    return {
        x: Math.min(maxX, Math.max(minX, x)),
        y: Math.min(maxY, Math.max(minY, y)),
        side: 'center',
    };
}

/**
 * Computes accumulated 2D FLIP translation offsets when moving an actor
 * from (prevX, prevY) to (nextX, nextY) while a prior FLIP translation
 * (currentTranslationX, currentTranslationY) may still be in progress.
 *
 * @param {object} params
 * @param {number} params.prevX
 * @param {number} params.prevY
 * @param {number} params.nextX
 * @param {number} params.nextY
 * @param {number} [params.currentTranslationX=0]
 * @param {number} [params.currentTranslationY=0]
 * @returns {{translationX: number, translationY: number, hasDelta: boolean}}
 */
export function computeFlipOffset({
    prevX,
    prevY,
    nextX,
    nextY,
    currentTranslationX = 0,
    currentTranslationY = 0,
} = {}) {
    const safePrevX = Number.isFinite(prevX) ? prevX : 0;
    const safePrevY = Number.isFinite(prevY) ? prevY : 0;
    const safeNextX = Number.isFinite(nextX) ? nextX : safePrevX;
    const safeNextY = Number.isFinite(nextY) ? nextY : safePrevY;
    const safeCurX = Number.isFinite(currentTranslationX) ? currentTranslationX : 0;
    const safeCurY = Number.isFinite(currentTranslationY) ? currentTranslationY : 0;

    const translationX = (safePrevX - safeNextX) + safeCurX;
    const translationY = (safePrevY - safeNextY) + safeCurY;

    return {
        translationX,
        translationY,
        hasDelta: translationX !== 0 || translationY !== 0,
    };
}
