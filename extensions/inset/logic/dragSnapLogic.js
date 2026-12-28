/**
 * logic/dragSnapLogic.js
 *
 * Pure, dependency-free edge/corner drag-snap hit-testing and manual drag
 * target resolution for Nomon Inset.
 *
 * Architectural contract:
 * - Zero imports from gi://, ../services/, or ../ui/.
 * - Deterministic integer pixel math safe for fractional scaling and
 *   multi-monitor work areas.
 */

import {
    TILE_SLOTS,
    computeTiledRect,
    sanitizeScaleFactor,
} from './insetGeometry.js';
import {
    SNAP_LAYOUT_PRESETS,
    computePresetZones,
    hitTestPresetZone,
} from './snapLayoutPresets.js';

export const DEFAULT_EDGE_THRESHOLD_PX = 24;
export const DEFAULT_CORNER_SIZE_PX = 120;

const SLOT_LABELS = Object.freeze({
    [TILE_SLOTS.FILL]: 'Fill',
    [TILE_SLOTS.LEFT]: 'Left Half',
    [TILE_SLOTS.RIGHT]: 'Right Half',
    [TILE_SLOTS.TOP]: 'Top Half',
    [TILE_SLOTS.BOTTOM]: 'Bottom Half',
    [TILE_SLOTS.TOP_LEFT]: 'Top-Left Quarter',
    [TILE_SLOTS.TOP_RIGHT]: 'Top-Right Quarter',
    [TILE_SLOTS.BOTTOM_LEFT]: 'Bottom-Left Quarter',
    [TILE_SLOTS.BOTTOM_RIGHT]: 'Bottom-Right Quarter',
    [TILE_SLOTS.LEFT_THIRD]: 'Left Third',
    [TILE_SLOTS.CENTER_THIRD]: 'Center Third',
    [TILE_SLOTS.RIGHT_THIRD]: 'Right Third',
    [TILE_SLOTS.LEFT_TWO_THIRDS]: 'Left Two-Thirds',
    [TILE_SLOTS.RIGHT_TWO_THIRDS]: 'Right Two-Thirds',
});

/**
 * Returns a human-readable label for a tiling slot.
 */
export function getTileSlotLabel(slot) {
    return SLOT_LABELS[slot] ?? '';
}

/**
 * Finds the index of the monitor whose geometry contains `(pointerX, pointerY)`.
 * Falls back to `-1` if no monitor matches.
 */
export function findMonitorIndexAtPoint(pointerX, pointerY, monitors = []) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY) || !Array.isArray(monitors))
        return -1;

    for (let i = 0; i < monitors.length; i++) {
        const mon = monitors[i];
        if (!mon || !Number.isFinite(mon.x) || !Number.isFinite(mon.y))
            continue;
        if (mon.width <= 0 || mon.height <= 0)
            continue;
        if (
            pointerX >= mon.x &&
            pointerX < mon.x + mon.width &&
            pointerY >= mon.y &&
            pointerY < mon.y + mon.height
        )
            return i;
    }

    return -1;
}

/**
 * Maps a pointer position inside `workArea` (or monitor bounds) to an
 * edge/corner snap slot, or `null` if the pointer is in the interior or
 * outside `workArea`.
 */
export function detectEdgeSnapSlot(
    pointerX,
    pointerY,
    workArea,
    {
        scaleFactor = 1,
        edgeThresholdPx = DEFAULT_EDGE_THRESHOLD_PX,
        cornerSizePx = DEFAULT_CORNER_SIZE_PX,
    } = {}
) {
    if (
        !Number.isFinite(pointerX) ||
        !Number.isFinite(pointerY) ||
        !workArea ||
        !Number.isFinite(workArea.x) ||
        !Number.isFinite(workArea.y) ||
        !Number.isFinite(workArea.width) ||
        !Number.isFinite(workArea.height) ||
        workArea.width <= 0 ||
        workArea.height <= 0
    )
        return null;

    const rightEdge = workArea.x + workArea.width;
    const bottomEdge = workArea.y + workArea.height;

    if (
        pointerX < workArea.x ||
        pointerX >= rightEdge ||
        pointerY < workArea.y ||
        pointerY >= bottomEdge
    )
        return null;

    const safeScale = sanitizeScaleFactor(scaleFactor);
    const rawEdge = Number.isFinite(edgeThresholdPx) && edgeThresholdPx > 0
        ? Math.round(edgeThresholdPx * safeScale)
        : Math.round(DEFAULT_EDGE_THRESHOLD_PX * safeScale);
    const rawCorner = Number.isFinite(cornerSizePx) && cornerSizePx > 0
        ? Math.round(cornerSizePx * safeScale)
        : Math.round(DEFAULT_CORNER_SIZE_PX * safeScale);

    const edge = Math.min(rawEdge, Math.floor(Math.min(workArea.width, workArea.height) / 4));
    const cornerX = Math.min(rawCorner, Math.floor(workArea.width / 3));
    const cornerY = Math.min(rawCorner, Math.floor(workArea.height / 3));

    const nearLeft = pointerX - workArea.x < edge;
    const nearRight = rightEdge - pointerX <= edge;
    const nearTop = pointerY - workArea.y < edge;
    const nearBottom = bottomEdge - pointerY <= edge;

    if (!nearLeft && !nearRight && !nearTop && !nearBottom)
        return null;

    const inTopBand = pointerY - workArea.y < cornerY;
    const inBottomBand = bottomEdge - pointerY <= cornerY;
    const inLeftBand = pointerX - workArea.x < cornerX;
    const inRightBand = rightEdge - pointerX <= cornerX;

    if ((nearLeft && inTopBand) || (nearTop && inLeftBand))
        return TILE_SLOTS.TOP_LEFT;
    if ((nearRight && inTopBand) || (nearTop && inRightBand))
        return TILE_SLOTS.TOP_RIGHT;
    if ((nearLeft && inBottomBand) || (nearBottom && inLeftBand))
        return TILE_SLOTS.BOTTOM_LEFT;
    if ((nearRight && inBottomBand) || (nearBottom && inRightBand))
        return TILE_SLOTS.BOTTOM_RIGHT;

    if (nearLeft)
        return TILE_SLOTS.LEFT;
    if (nearRight)
        return TILE_SLOTS.RIGHT;
    if (nearTop)
        return TILE_SLOTS.FILL;
    if (nearBottom)
        return TILE_SLOTS.BOTTOM;

    return null;
}

/**
 * Resolves the active manual drag target (`auto-tile` OFF):
 * - When `overlayActive` is true (configured modifier held), computes all
 *   zones for `presetId` and highlights the hovered zone.
 * - Otherwise, tests monitor edges/corners and computes the snapped slot rect.
 */
export function resolveManualDragTarget({
    pointerX,
    pointerY,
    workArea,
    monitorBounds = null,
    presetId = SNAP_LAYOUT_PRESETS.THIRDS,
    overlayActive = false,
    gaps = {},
    geometryOptions = {},
    edgeThresholdPx = DEFAULT_EDGE_THRESHOLD_PX,
    cornerSizePx = DEFAULT_CORNER_SIZE_PX,
} = {}) {
    if (!workArea || workArea.width <= 0 || workArea.height <= 0)
        return {mode: 'none', slot: null, label: '', targetRect: null, zones: [], activeZone: null};

    if (overlayActive) {
        const zones = computePresetZones(workArea, presetId, gaps, geometryOptions);
        const activeZone = hitTestPresetZone(pointerX, pointerY, zones);
        return {
            mode: 'overlay',
            slot: activeZone?.slot ?? null,
            label: activeZone?.label ?? '',
            targetRect: activeZone?.rect ?? null,
            zones,
            activeZone,
        };
    }

    const hitBounds = monitorBounds && monitorBounds.width > 0 && monitorBounds.height > 0
        ? monitorBounds
        : workArea;
    const slot = detectEdgeSnapSlot(pointerX, pointerY, hitBounds, {
        scaleFactor: geometryOptions.scaleFactor ?? 1,
        edgeThresholdPx,
        cornerSizePx,
    });
    if (!slot)
        return {mode: 'none', slot: null, label: '', targetRect: null, zones: [], activeZone: null};

    const targetRect = computeTiledRect(workArea, slot, gaps, geometryOptions);
    if (!targetRect)
        return {mode: 'none', slot: null, label: '', targetRect: null, zones: [], activeZone: null};

    return {
        mode: 'edge',
        slot,
        label: getTileSlotLabel(slot),
        targetRect,
        zones: [],
        activeZone: null,
    };
}
