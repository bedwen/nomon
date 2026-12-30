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
    zones = null,
    edgeThresholdPx = DEFAULT_EDGE_THRESHOLD_PX,
    cornerSizePx = DEFAULT_CORNER_SIZE_PX,
} = {}) {
    if (!workArea || workArea.width <= 0 || workArea.height <= 0)
        return {mode: 'none', slot: null, label: '', targetRect: null, zones: [], activeZone: null};

    if (overlayActive) {
        const resolvedZones = Array.isArray(zones)
            ? zones
            : computePresetZones(workArea, presetId, gaps, geometryOptions);
        const activeZone = hitTestPresetZone(pointerX, pointerY, resolvedZones);
        return {
            mode: 'overlay',
            slot: activeZone?.slot ?? null,
            label: activeZone?.label ?? '',
            targetRect: activeZone?.rect ?? null,
            zones: resolvedZones,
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

function previewTargetsMatch(prev, nextRect, nextOpts) {
    if (!nextRect)
        return prev === null;
    if (!prev)
        return false;

    const nextLabel = typeof nextOpts?.label === 'string' ? nextOpts.label : '';
    const nextVariant = nextOpts?.variant === 'swap' ? 'swap' : 'default';

    return (
        prev.x === Math.round(nextRect.x) &&
        prev.y === Math.round(nextRect.y) &&
        prev.width === Math.round(nextRect.width) &&
        prev.height === Math.round(nextRect.height) &&
        prev.label === nextLabel &&
        prev.variant === nextVariant
    );
}

function snapshotPreviewTarget(rect, opts) {
    if (!rect)
        return null;
    return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        label: typeof opts?.label === 'string' ? opts.label : '',
        variant: opts?.variant === 'swap' ? 'swap' : 'default',
    };
}

/**
 * Pure per-drag-session cache and equality guard for BSP drag-to-tile polling.
 * Avoids redundant layout, BSP rect, and preview callback work across 30 Hz ticks.
 */
export class BspDragSessionCache {
    constructor() {
        this._gaps = null;
        this._envClearances = null;
        this._lastPoll = null;
        this._layoutInfoByKey = new Map();
        this._rectsByKey = new Map();
        this._lastPreview = null;
    }

    syncContext(gaps, readEnvClearances) {
        if (this._gaps !== gaps) {
            this.invalidate();
            this._gaps = gaps;
            this._envClearances = typeof readEnvClearances === 'function'
                ? (readEnvClearances() ?? {})
                : {};
        }
        return {
            gaps: this._gaps,
            envClearances: this._envClearances,
        };
    }

    shouldSkipPoll(pointerX, pointerY, wsIndex, monitorIndex, tree) {
        if (
            this._lastPoll &&
            this._lastPoll.pointerX === pointerX &&
            this._lastPoll.pointerY === pointerY &&
            this._lastPoll.wsIndex === wsIndex &&
            this._lastPoll.monitorIndex === monitorIndex &&
            this._lastPoll.tree === tree
        )
            return true;

        this._lastPoll = {pointerX, pointerY, wsIndex, monitorIndex, tree};
        return false;
    }

    clearLastPoll() {
        this._lastPoll = null;
    }

    getOrComputeLayoutInfo(monitorIndex, hasTree, computeFn) {
        const cacheKey = `${monitorIndex}:${hasTree ? 'tiled' : 'empty'}`;
        if (this._layoutInfoByKey.has(cacheKey))
            return this._layoutInfoByKey.get(cacheKey);
        const layoutInfo = computeFn();
        this._layoutInfoByKey.set(cacheKey, layoutInfo);
        return layoutInfo;
    }

    getOrComputeBspRects(key, tree, layoutInfo, computeFn) {
        const cached = this._rectsByKey.get(key);
        if (cached && cached.tree === tree && cached.layoutInfo === layoutInfo)
            return cached.rects;
        const rects = computeFn();
        this._rectsByKey.set(key, {tree, layoutInfo, rects});
        return rects;
    }

    shouldEmitPreview(rect, opts = null) {
        if (previewTargetsMatch(this._lastPreview, rect, opts))
            return false;
        this._lastPreview = snapshotPreviewTarget(rect, opts);
        return true;
    }

    hasVisiblePreview() {
        return this._lastPreview !== null;
    }

    invalidate() {
        this._gaps = null;
        this._envClearances = null;
        this._lastPoll = null;
        this._layoutInfoByKey.clear();
        this._rectsByKey.clear();
    }

    reset() {
        this.invalidate();
        this._lastPreview = null;
    }
}

/**
 * Pure per-drag-session cache and equality guard for manual drag-snap polling.
 * Avoids redundant monitor context, preset zone, and overlay callback work across 30 Hz ticks.
 */
export class ManualDragSessionCache {
    constructor() {
        this._gaps = null;
        this._envClearances = null;
        this._presetId = null;
        this._overlayModifier = null;
        this._lastPoll = null;
        this._monitorDataByIndex = new Map();
        this._lastSnapPreview = null;
        this._lastZoneOverlay = null;
    }

    syncContext(gaps, presetId, overlayModifier, readEnvClearances) {
        if (
            this._gaps !== gaps ||
            this._presetId !== presetId ||
            this._overlayModifier !== overlayModifier
        ) {
            this.invalidate();
            this._gaps = gaps;
            this._presetId = presetId;
            this._overlayModifier = overlayModifier;
            this._envClearances = typeof readEnvClearances === 'function'
                ? (readEnvClearances() ?? {})
                : {};
        }
        return {
            gaps: this._gaps,
            envClearances: this._envClearances,
        };
    }

    shouldSkipPoll(pointerX, pointerY, modifierState) {
        if (
            this._lastPoll &&
            this._lastPoll.pointerX === pointerX &&
            this._lastPoll.pointerY === pointerY &&
            this._lastPoll.modifierState === modifierState
        )
            return true;

        this._lastPoll = {pointerX, pointerY, modifierState};
        return false;
    }

    clearLastPoll() {
        this._lastPoll = null;
    }

    getOrComputeMonitorData(monitorIndex, computeFn) {
        if (this._monitorDataByIndex.has(monitorIndex))
            return this._monitorDataByIndex.get(monitorIndex);
        const data = computeFn();
        const entry = data ? {...data, zones: null} : null;
        this._monitorDataByIndex.set(monitorIndex, entry);
        return entry;
    }

    getOrComputePresetZones(monitorData, computeFn) {
        if (!monitorData)
            return [];
        if (!monitorData.zones)
            monitorData.zones = computeFn();
        return monitorData.zones;
    }

    shouldEmitSnapPreview(rect, opts = null) {
        if (previewTargetsMatch(this._lastSnapPreview, rect, opts))
            return false;
        this._lastSnapPreview = snapshotPreviewTarget(rect, opts);
        return true;
    }

    shouldEmitZoneOverlay(zones, activeZoneId = null) {
        if (!Array.isArray(zones) || zones.length === 0) {
            if (this._lastZoneOverlay === null)
                return false;
            this._lastZoneOverlay = null;
            return true;
        }
        if (
            this._lastZoneOverlay &&
            this._lastZoneOverlay.zones === zones &&
            this._lastZoneOverlay.activeZoneId === activeZoneId
        )
            return false;
        this._lastZoneOverlay = {zones, activeZoneId};
        return true;
    }

    hasVisibleSnapPreview() {
        return this._lastSnapPreview !== null;
    }

    hasVisibleZoneOverlay() {
        return this._lastZoneOverlay !== null;
    }

    invalidate() {
        this._gaps = null;
        this._envClearances = null;
        this._presetId = null;
        this._overlayModifier = null;
        this._lastPoll = null;
        this._monitorDataByIndex.clear();
    }

    reset() {
        this.invalidate();
        this._lastSnapPreview = null;
        this._lastZoneOverlay = null;
    }
}
