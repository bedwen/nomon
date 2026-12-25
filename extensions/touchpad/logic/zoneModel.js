/**
 * Pure normalized [0..1] touchpad surface layout and hit-testing model.
 * No platform or UI imports allowed.
 */

export const DEFAULT_HYSTERESIS = 0.015;

const GRID_TILE_GAP = 0.012;

const GRID_DIMENSIONS = Object.freeze({
    none: Object.freeze({rows: 0, cols: 0, count: 0}),
    '2x2': Object.freeze({rows: 2, cols: 2, count: 4}),
    '2x3': Object.freeze({rows: 2, cols: 3, count: 6}),
    '3x3': Object.freeze({rows: 3, cols: 3, count: 9}),
});

/**
 * Clamp a numeric value to the normalized [0, 1] interval.
 * @param {number} value
 * @returns {number}
 */
export function clamp01(value) {
    if (!Number.isFinite(value))
        return 0;
    if (value < 0)
        return 0;
    if (value > 1)
        return 1;
    return value;
}

/**
 * Clamp a numeric value to [min, max].
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clampRange(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

/**
 * Check whether an action ID represents an active (non-disabled) assignment.
 * @param {unknown} action
 * @returns {boolean}
 */
function isActiveAction(action) {
    return typeof action === 'string' && action.length > 0 && action !== 'none';
}

/**
 * Normalize a layout rect entry from `computeSurfaceLayout(...)`.
 * @param {object} entry
 * @returns {{x: number, y: number, w: number, h: number}|null}
 */
export function readLayoutRect(entry) {
    const src = entry?.rect ?? entry;
    if (!src)
        return null;
    const x = Number(src.x);
    const y = Number(src.y);
    const w = Number(src.w ?? src.width);
    const h = Number(src.h ?? src.height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h))
        return null;
    return {x, y, w, h};
}

/**
 * Parse a grid layout string into dimensions.
 * Unknown layouts default to '2x3'.
 * @param {string} layout
 * @returns {{rows: number, cols: number, count: number}}
 */
export function parseGridDimensions(layout) {
    const dims = GRID_DIMENSIONS[layout] ?? GRID_DIMENSIONS['2x3'];
    return {rows: dims.rows, cols: dims.cols, count: dims.count};
}

/**
 * Compute non-overlapping normalized [0..1] geometry for edges, center grid, and tiles.
 * @param {object} [config]
 * @param {number} [config.edgeWidthPercent=14]
 * @param {number} [config.deadzonePercent=3]
 * @param {string} [config.leftEdgeAction='brightness']
 * @param {string} [config.rightEdgeAction='volume']
 * @param {string} [config.topEdgeAction='media-track']
 * @param {string} [config.bottomEdgeAction='workspace']
 * @param {string} [config.gridLayout='2x3']
 * @param {string[]} [config.gridActions=[]]
 * @returns {{edges: Array<object>, gridRect: {x: number, y: number, w: number, h: number}, tiles: Array<object>, edgeWidth: number, deadzone: number, rows: number, cols: number}}
 */
export function computeSurfaceLayout(config = {}) {
    const {
        edgeWidthPercent = 14,
        deadzonePercent = 3,
        leftEdgeAction = 'brightness',
        rightEdgeAction = 'volume',
        topEdgeAction = 'media-track',
        bottomEdgeAction = 'workspace',
        gridLayout = '2x3',
        gridActions = [],
    } = config;

    const edgeWidth = clampRange(edgeWidthPercent / 100, 0.08, 0.25);
    const deadzone = clampRange(deadzonePercent / 100, 0.01, 0.10);

    const hasLeft = isActiveAction(leftEdgeAction);
    const hasRight = isActiveAction(rightEdgeAction);
    const hasTop = isActiveAction(topEdgeAction);
    const hasBottom = isActiveAction(bottomEdgeAction);

    const leftW = hasLeft ? edgeWidth : 0;
    const rightW = hasRight ? edgeWidth : 0;
    const topH = hasTop ? edgeWidth : 0;
    const bottomH = hasBottom ? edgeWidth : 0;

    const edges = [];

    if (hasLeft) {
        edges.push({
            id: 'left',
            edge: 'left',
            axis: 'vertical',
            action: leftEdgeAction,
            rect: {x: 0, y: 0, w: edgeWidth, h: 1},
        });
    }

    if (hasRight) {
        edges.push({
            id: 'right',
            edge: 'right',
            axis: 'vertical',
            action: rightEdgeAction,
            rect: {x: 1 - edgeWidth, y: 0, w: edgeWidth, h: 1},
        });
    }

    const horizSpanW = Math.max(0, 1 - leftW - rightW);

    if (hasTop && horizSpanW > 0) {
        edges.push({
            id: 'top',
            edge: 'top',
            axis: 'horizontal',
            action: topEdgeAction,
            rect: {x: leftW, y: 0, w: horizSpanW, h: edgeWidth},
        });
    }

    if (hasBottom && horizSpanW > 0) {
        edges.push({
            id: 'bottom',
            edge: 'bottom',
            axis: 'horizontal',
            action: bottomEdgeAction,
            rect: {x: leftW, y: 1 - edgeWidth, w: horizSpanW, h: edgeWidth},
        });
    }

    const gx = leftW + deadzone;
    const gy = topH + deadzone;
    const gw = Math.max(0, 1 - leftW - rightW - deadzone * 2);
    const gh = Math.max(0, 1 - topH - bottomH - deadzone * 2);
    const gridRect = {x: gx, y: gy, w: gw, h: gh};

    const {rows, cols, count} = parseGridDimensions(gridLayout);
    const tiles = [];

    if (count > 0 && gw > 0 && gh > 0) {
        const totalGapX = GRID_TILE_GAP * (cols - 1);
        const totalGapY = GRID_TILE_GAP * (rows - 1);
        const tileW = Math.max(0, (gw - totalGapX) / cols);
        const tileH = Math.max(0, (gh - totalGapY) / rows);
        const actions = Array.isArray(gridActions) ? gridActions : [];

        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
                const tileIndex = row * cols + col;
                const rawAction = actions[tileIndex];
                const action = typeof rawAction === 'string' && rawAction.length > 0
                    ? rawAction
                    : 'none';
                tiles.push({
                    tileIndex,
                    row,
                    col,
                    id: `tile-${tileIndex}`,
                    action,
                    rect: {
                        x: gx + col * (tileW + GRID_TILE_GAP),
                        y: gy + row * (tileH + GRID_TILE_GAP),
                        w: tileW,
                        h: tileH,
                    },
                });
            }
        }
    }

    return {
        edges,
        gridRect,
        tiles,
        edgeWidth,
        deadzone,
        rows,
        cols,
    };
}

/**
 * Test whether a normalized point falls inside a rectangle expanded by padding.
 * @param {number} x
 * @param {number} y
 * @param {{x: number, y: number, w: number, h: number}} rect
 * @param {number} padding
 * @returns {boolean}
 */
function pointInRect(x, y, rect, padding = 0) {
    return (
        x >= rect.x - padding &&
        x <= rect.x + rect.w + padding &&
        y >= rect.y - padding &&
        y <= rect.y + rect.h + padding
    );
}

/**
 * Hit-test a normalized [0..1] point against a computed surface layout with optional hysteresis.
 * @param {number} x
 * @param {number} y
 * @param {{edges: Array<object>, tiles: Array<object>}} layout
 * @param {{activeZoneId?: string|null, hysteresis?: number}} [options]
 * @returns {{kind: 'edge'|'grid'|'deadzone', id: string, edge?: string, axis?: string, action?: string, tileIndex?: number, row?: number, col?: number}}
 */
export function hitTestSurface(x, y, layout, {activeZoneId = null, hysteresis = DEFAULT_HYSTERESIS} = {}) {
    const px = clamp01(x);
    const py = clamp01(y);
    const pad = Number.isFinite(hysteresis) && hysteresis > 0 ? hysteresis : 0;
    const edges = layout?.edges ?? [];
    const tiles = layout?.tiles ?? [];

    if (activeZoneId) {
        const activeEdge = edges.find(edge => edge.id === activeZoneId);
        if (activeEdge && pointInRect(px, py, activeEdge.rect, pad)) {
            return {
                kind: 'edge',
                id: activeEdge.id,
                edge: activeEdge.edge,
                axis: activeEdge.axis,
                action: activeEdge.action,
            };
        }

        const activeTile = tiles.find(tile => tile.id === activeZoneId);
        if (activeTile && pointInRect(px, py, activeTile.rect, pad)) {
            return {
                kind: 'grid',
                id: activeTile.id,
                tileIndex: activeTile.tileIndex,
                row: activeTile.row,
                col: activeTile.col,
                action: activeTile.action,
            };
        }
    }

    for (const edge of edges) {
        if (pointInRect(px, py, edge.rect, 0)) {
            return {
                kind: 'edge',
                id: edge.id,
                edge: edge.edge,
                axis: edge.axis,
                action: edge.action,
            };
        }
    }

    for (const tile of tiles) {
        if (pointInRect(px, py, tile.rect, 0)) {
            return {
                kind: 'grid',
                id: tile.id,
                tileIndex: tile.tileIndex,
                row: tile.row,
                col: tile.col,
                action: tile.action,
            };
        }
    }

    return {
        kind: 'deadzone',
        id: 'deadzone',
    };
}
