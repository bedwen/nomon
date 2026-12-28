/**
 * logic/snapLayoutPresets.js
 *
 * Pure, dependency-free multi-zone snap layout presets and modifier matching
 * for Nomon Inset.
 *
 * Architectural contract:
 * - Zero imports from gi://, ../services/, or ../ui/.
 * - Deterministic integer pixel math safe for fractional scaling and
 *   multi-monitor work areas.
 */

import {
    DEFAULT_ISLAND_CLEARANCE_PX,
    DOCK_EDGES,
    MIN_WINDOW_HEIGHT,
    MIN_WINDOW_WIDTH,
    TILE_SLOTS,
    clampGapsToWorkArea,
    computeTiledRect,
    normalizeGaps,
    sanitizeScaleFactor,
} from './insetGeometry.js';

export const SNAP_LAYOUT_PRESETS = Object.freeze({
    GRID_2X2: '2x2',
    THIRDS: 'thirds',
    PRIORITY_CENTER: 'priority-center',
});

export const VALID_SNAP_LAYOUT_PRESETS = Object.freeze(Object.values(SNAP_LAYOUT_PRESETS));

export const SNAP_LAYOUT_PRESET_OPTIONS = Object.freeze([
    Object.freeze({
        id: SNAP_LAYOUT_PRESETS.GRID_2X2,
        label: '2x2 Grid',
        description: 'Four balanced quarter zones',
    }),
    Object.freeze({
        id: SNAP_LAYOUT_PRESETS.THIRDS,
        label: 'Thirds',
        description: 'Three equal vertical columns',
    }),
    Object.freeze({
        id: SNAP_LAYOUT_PRESETS.PRIORITY_CENTER,
        label: 'Priority Center',
        description: 'Wide 50% center column flanked by 25% side columns',
    }),
]);

export const SNAP_OVERLAY_MODIFIERS = Object.freeze({
    SHIFT: 'shift',
    CTRL: 'ctrl',
    ALT: 'alt',
    SUPER: 'super',
});

export const VALID_SNAP_OVERLAY_MODIFIERS = Object.freeze(Object.values(SNAP_OVERLAY_MODIFIERS));

export const SNAP_OVERLAY_MODIFIER_OPTIONS = Object.freeze([
    Object.freeze({id: SNAP_OVERLAY_MODIFIERS.SHIFT, label: 'Shift'}),
    Object.freeze({id: SNAP_OVERLAY_MODIFIERS.CTRL, label: 'Ctrl'}),
    Object.freeze({id: SNAP_OVERLAY_MODIFIERS.ALT, label: 'Alt'}),
    Object.freeze({id: SNAP_OVERLAY_MODIFIERS.SUPER, label: 'Super'}),
]);

const PRESET_SET = new Set(VALID_SNAP_LAYOUT_PRESETS);
const MODIFIER_SET = new Set(VALID_SNAP_OVERLAY_MODIFIERS);

// Standard Clutter.ModifierType bitmask fallbacks for pure tests.
export const DEFAULT_MODIFIER_MASKS = Object.freeze({
    SHIFT_MASK: 1 << 0,
    CONTROL_MASK: 1 << 2,
    MOD1_MASK: 1 << 3,
    MOD4_MASK: 1 << 6,
    SUPER_MASK: 1 << 26,
});

/**
 * Normalizes a preset identifier, falling back to `thirds`.
 */
export function normalizePresetId(presetId) {
    if (typeof presetId === 'string' && PRESET_SET.has(presetId))
        return presetId;
    return SNAP_LAYOUT_PRESETS.THIRDS;
}

/**
 * Normalizes an overlay modifier identifier, falling back to `shift`.
 */
export function normalizeOverlayModifier(modifierId) {
    if (typeof modifierId === 'string' && MODIFIER_SET.has(modifierId))
        return modifierId;
    return SNAP_OVERLAY_MODIFIERS.SHIFT;
}

/**
 * Returns true if the configured overlay modifier is currently held in the
 * pointer modifier bitmask `modifierState`.
 */
export function isOverlayModifierActive(
    modifierState,
    modifierId,
    masks = DEFAULT_MODIFIER_MASKS
) {
    if (!Number.isFinite(modifierState) || modifierState === 0)
        return false;

    const normalized = normalizeOverlayModifier(modifierId);
    const resolvedMasks = masks ?? DEFAULT_MODIFIER_MASKS;

    switch (normalized) {
    case SNAP_OVERLAY_MODIFIERS.SHIFT:
        return Boolean(modifierState & (resolvedMasks.SHIFT_MASK ?? DEFAULT_MODIFIER_MASKS.SHIFT_MASK));
    case SNAP_OVERLAY_MODIFIERS.CTRL:
        return Boolean(modifierState & (resolvedMasks.CONTROL_MASK ?? DEFAULT_MODIFIER_MASKS.CONTROL_MASK));
    case SNAP_OVERLAY_MODIFIERS.ALT:
        return Boolean(modifierState & (resolvedMasks.MOD1_MASK ?? DEFAULT_MODIFIER_MASKS.MOD1_MASK));
    case SNAP_OVERLAY_MODIFIERS.SUPER: {
        const superMask = resolvedMasks.SUPER_MASK ?? DEFAULT_MODIFIER_MASKS.SUPER_MASK;
        const mod4Mask = resolvedMasks.MOD4_MASK ?? DEFAULT_MODIFIER_MASKS.MOD4_MASK;
        return Boolean(modifierState & (superMask | mod4Mask));
    }
    default:
        return false;
    }
}

function buildPriorityCenterZones(workArea, gaps, geometryOptions) {
    const safeScale = sanitizeScaleFactor(geometryOptions.scaleFactor ?? 1);
    const minWidth = geometryOptions.minWidth ?? MIN_WINDOW_WIDTH;
    const minHeight = geometryOptions.minHeight ?? MIN_WINDOW_HEIGHT;
    const normalized = normalizeGaps(gaps, {
        isPrimaryMonitor: Boolean(geometryOptions.isPrimaryMonitor),
        detectedIslandClearance: geometryOptions.detectedIslandClearance ?? DEFAULT_ISLAND_CLEARANCE_PX,
        dockEdge: geometryOptions.dockEdge ?? DOCK_EDGES.NONE,
        detectedDockClearance: geometryOptions.detectedDockClearance ?? 0,
        scaleFactor: safeScale,
    });
    const clamped = clampGapsToWorkArea(workArea, normalized, {
        columns: 3,
        rows: 1,
        minWidth: Math.round(minWidth * safeScale),
        minHeight: Math.round(minHeight * safeScale),
    });
    if (!clamped)
        return [];

    const {innerRect, innerX} = clamped;
    const safeGap = Math.max(0, Math.min(innerX, Math.floor(Math.max(0, innerRect.width - 4) / 2)));
    const usable = Math.max(0, innerRect.width - 2 * safeGap);
    const sideWidth = Math.floor(usable / 4);
    const centerWidth = usable - 2 * sideWidth;

    const leftX = innerRect.x;
    const centerX = leftX + sideWidth + safeGap;
    const rightX = centerX + centerWidth + safeGap;

    return [
        {
            id: 'priority-left',
            label: 'Left',
            slot: null,
            rect: {x: leftX, y: innerRect.y, width: sideWidth, height: innerRect.height},
        },
        {
            id: 'priority-center',
            label: 'Focus Center',
            slot: null,
            rect: {x: centerX, y: innerRect.y, width: centerWidth, height: innerRect.height},
        },
        {
            id: 'priority-right',
            label: 'Right',
            slot: null,
            rect: {x: rightX, y: innerRect.y, width: sideWidth, height: innerRect.height},
        },
    ];
}

/**
 * Computes gap-aware, non-overlapping zone rectangles for the requested
 * layout preset inside `workArea`.
 *
 * Returns an array of `{id, label, slot, rect}` entries.
 */
export function computePresetZones(
    workArea,
    presetId = SNAP_LAYOUT_PRESETS.THIRDS,
    gaps = {},
    geometryOptions = {}
) {
    if (!workArea || !Number.isFinite(workArea.width) || !Number.isFinite(workArea.height))
        return [];
    if (workArea.width <= 0 || workArea.height <= 0)
        return [];

    const preset = normalizePresetId(presetId);

    if (preset === SNAP_LAYOUT_PRESETS.GRID_2X2) {
        const specs = [
            {id: TILE_SLOTS.TOP_LEFT, label: 'Top-Left', slot: TILE_SLOTS.TOP_LEFT},
            {id: TILE_SLOTS.TOP_RIGHT, label: 'Top-Right', slot: TILE_SLOTS.TOP_RIGHT},
            {id: TILE_SLOTS.BOTTOM_LEFT, label: 'Bottom-Left', slot: TILE_SLOTS.BOTTOM_LEFT},
            {id: TILE_SLOTS.BOTTOM_RIGHT, label: 'Bottom-Right', slot: TILE_SLOTS.BOTTOM_RIGHT},
        ];
        return specs
            .map(spec => ({
                ...spec,
                rect: computeTiledRect(workArea, spec.slot, gaps, geometryOptions),
            }))
            .filter(zone => Boolean(zone.rect));
    }

    if (preset === SNAP_LAYOUT_PRESETS.PRIORITY_CENTER)
        return buildPriorityCenterZones(workArea, gaps, geometryOptions);

    // Default: 'thirds'
    const specs = [
        {id: TILE_SLOTS.LEFT_THIRD, label: 'Left Third', slot: TILE_SLOTS.LEFT_THIRD},
        {id: TILE_SLOTS.CENTER_THIRD, label: 'Center Third', slot: TILE_SLOTS.CENTER_THIRD},
        {id: TILE_SLOTS.RIGHT_THIRD, label: 'Right Third', slot: TILE_SLOTS.RIGHT_THIRD},
    ];
    return specs
        .map(spec => ({
            ...spec,
            rect: computeTiledRect(workArea, spec.slot, gaps, geometryOptions),
        }))
        .filter(zone => Boolean(zone.rect));
}

function pointInRect(px, py, rect) {
    return (
        px >= rect.x &&
        px < rect.x + rect.width &&
        py >= rect.y &&
        py < rect.y + rect.height
    );
}

function distanceToRect(px, py, rect) {
    const dx = px < rect.x
        ? rect.x - px
        : (px > rect.x + rect.width ? px - (rect.x + rect.width) : 0);
    const dy = py < rect.y
        ? rect.y - py
        : (py > rect.y + rect.height ? py - (rect.y + rect.height) : 0);
    return dx + dy;
}

/**
 * Returns the preset zone under `(pointerX, pointerY)`.
 * If the pointer falls directly in an inner gap between zones (within the
 * preset's combined bounding box), snaps smoothly to the nearest zone.
 */
export function hitTestPresetZone(pointerX, pointerY, zones = []) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY) || !Array.isArray(zones) || zones.length === 0)
        return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const zone of zones) {
        const rect = zone?.rect;
        if (!rect)
            continue;
        if (pointInRect(pointerX, pointerY, rect))
            return zone;
        if (rect.x < minX)
            minX = rect.x;
        if (rect.y < minY)
            minY = rect.y;
        if (rect.x + rect.width > maxX)
            maxX = rect.x + rect.width;
        if (rect.y + rect.height > maxY)
            maxY = rect.y + rect.height;
    }

    // Smooth inner-gap fallback when pointer is between adjacent zones.
    if (pointerX < minX || pointerX > maxX || pointerY < minY || pointerY > maxY)
        return null;

    let bestZone = null;
    let bestDist = Infinity;
    for (const zone of zones) {
        if (!zone?.rect)
            continue;
        const dist = distanceToRect(pointerX, pointerY, zone.rect);
        if (dist < bestDist) {
            bestDist = dist;
            bestZone = zone;
        }
    }

    return bestZone;
}
