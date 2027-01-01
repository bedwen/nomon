/**
 * logic/bspLayout.js
 *
 * Pure, dependency-free Binary Space Partitioning (BSP) auto-tiling layout
 * engine for Nomon Inset.
 *
 * Architectural contract:
 * - Zero imports from gi://, ../services/, or ../ui/.
 * - Deterministic integer pixel partitioning with zero drift between siblings.
 * - Immutable tree transforms so state transitions are predictable and testable.
 */

import {
    MIN_WINDOW_HEIGHT,
    MIN_WINDOW_WIDTH,
    clamp,
} from './insetGeometry.js';

export const SPLIT_ORIENTATIONS = Object.freeze({
    HORIZONTAL: 'horizontal',
    VERTICAL: 'vertical',
});

export const SWAP_DIRECTIONS = Object.freeze({
    LEFT: 'left',
    RIGHT: 'right',
    UP: 'up',
    DOWN: 'down',
});

export const BSP_DROP_ACTIONS = Object.freeze({
    SWAP: 'swap',
    SPLIT_LEFT: 'split-left',
    SPLIT_RIGHT: 'split-right',
    SPLIT_TOP: 'split-top',
    SPLIT_BOTTOM: 'split-bottom',
});

export const DEFAULT_BSP_EDGE_ZONE_RATIO = 0.28;

export const AUTO_TILE_KEYBINDING_KEYS = Object.freeze([
    Object.freeze({action: 'toggle-auto-tile', key: 'toggle-auto-tile', label: 'Toggle Auto-Tiling'}),
    Object.freeze({action: 'toggle-floating', key: 'toggle-floating', label: 'Toggle Window Floating'}),
    Object.freeze({action: 'toggle-floating-app', key: 'toggle-floating-app', label: 'Toggle App Floating Rule'}),
    Object.freeze({action: 'rotate-split', key: 'rotate-split', label: 'Rotate Split Orientation'}),
    Object.freeze({action: 'swap-left', key: 'swap-left', label: 'Swap Window Left'}),
    Object.freeze({action: 'swap-right', key: 'swap-right', label: 'Swap Window Right'}),
    Object.freeze({action: 'swap-up', key: 'swap-up', label: 'Swap Window Up'}),
    Object.freeze({action: 'swap-down', key: 'swap-down', label: 'Swap Window Down'}),
    Object.freeze({action: 'resize-grow-width', key: 'resize-grow-width', label: 'Grow Tiled Window Width'}),
    Object.freeze({action: 'resize-shrink-width', key: 'resize-shrink-width', label: 'Shrink Tiled Window Width'}),
    Object.freeze({action: 'resize-grow-height', key: 'resize-grow-height', label: 'Grow Tiled Window Height'}),
    Object.freeze({action: 'resize-shrink-height', key: 'resize-shrink-height', label: 'Shrink Tiled Window Height'}),
    Object.freeze({action: 'equalize-splits', key: 'equalize-splits', label: 'Equalize Split Ratios'}),
    Object.freeze({action: 'toggle-zoom', key: 'toggle-zoom', label: 'Toggle Zoom (Monocle)'}),
    Object.freeze({action: 'promote-primary', key: 'promote-primary', label: 'Promote Window to Primary'}),
    Object.freeze({action: 'focus-left', key: 'focus-left', label: 'Focus Window Left'}),
    Object.freeze({action: 'focus-right', key: 'focus-right', label: 'Focus Window Right'}),
    Object.freeze({action: 'focus-up', key: 'focus-up', label: 'Focus Window Up'}),
    Object.freeze({action: 'focus-down', key: 'focus-down', label: 'Focus Window Down'}),
]);

export const DEFAULT_SPLIT_RATIO = 0.5;
export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;
export const DEFAULT_SPLIT_RATIO_STEP = 0.05;

// Safe minimum leaf dimensions when splitting in insertLeaf(), kept comfortably
// above typical GTK 4 client minimum widths (~208px) so dense chained launches
// stay balanced instead of collapsing into overlapping slivers.
export const MIN_SPLIT_TILE_WIDTH = 240;
export const MIN_SPLIT_TILE_HEIGHT = 180;

/**
 * Creates a BSP leaf node representing a single managed window identifier.
 */
export function createLeaf(id) {
    return {type: 'leaf', id};
}

/**
 * Creates a BSP internal split node dividing space between `first` and `second`.
 */
export function createSplit(orientation, first, second, ratio = DEFAULT_SPLIT_RATIO) {
    const safeOrientation = orientation === SPLIT_ORIENTATIONS.VERTICAL
        ? SPLIT_ORIENTATIONS.VERTICAL
        : SPLIT_ORIENTATIONS.HORIZONTAL;
    const safeRatio = clamp(
        Number.isFinite(ratio) ? ratio : DEFAULT_SPLIT_RATIO,
        MIN_SPLIT_RATIO,
        MAX_SPLIT_RATIO
    );

    return {
        type: 'split',
        orientation: safeOrientation,
        ratio: safeRatio,
        first,
        second,
    };
}

/**
 * Chooses the natural split orientation for a rectangle:
 * splits horizontally (side-by-side) when wider than tall, vertically otherwise.
 */
export function chooseSplitOrientation(rect) {
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height))
        return SPLIT_ORIENTATIONS.HORIZONTAL;

    return rect.width >= rect.height
        ? SPLIT_ORIENTATIONS.HORIZONTAL
        : SPLIT_ORIENTATIONS.VERTICAL;
}

/**
 * Returns all leaf IDs in left-to-right tree order.
 */
export function listLeafIds(root, out = []) {
    if (!root)
        return out;

    if (root.type === 'leaf') {
        out.push(root.id);
        return out;
    }

    listLeafIds(root.first, out);
    listLeafIds(root.second, out);
    return out;
}

/**
 * Returns true if `root` contains a leaf with `id`.
 */
export function containsLeaf(root, id) {
    if (!root)
        return false;
    if (root.type === 'leaf')
        return root.id === id;
    return containsLeaf(root.first, id) || containsLeaf(root.second, id);
}

/**
 * Splits a 1D span into two balanced segments separated by `gap`, preserving:
 * firstSize + effectiveGap + secondSize === totalSpan.
 */
function splitDimension(start, totalSpan, gap, ratio, minSegment) {
    const safeSpan = Math.max(1, Math.round(totalSpan));
    const safeGap = Math.max(0, Math.round(Number.isFinite(gap) ? gap : 0));
    const minEach = Math.min(Math.max(1, Math.round(minSegment)), Math.floor(safeSpan / 2));
    const maxGap = Math.max(0, safeSpan - 2 * minEach);
    const effectiveGap = Math.min(safeGap, maxGap);
    const usable = Math.max(2, safeSpan - effectiveGap);

    const rawFirst = Math.round(usable * clamp(ratio, MIN_SPLIT_RATIO, MAX_SPLIT_RATIO));
    const firstSize = clamp(rawFirst, minEach, Math.max(minEach, usable - minEach));
    const secondSize = Math.max(1, safeSpan - effectiveGap - firstSize);

    return {
        first: {start, size: firstSize},
        second: {start: start + firstSize + effectiveGap, size: secondSize},
    };
}

/**
 * Computes exact integer frame rectangles for every leaf in `root` within
 * `innerRect`, separating sibling panes by `innerGap`.
 *
 * When `zoomedLeafId` is provided and present in `root`, that leaf receives
 * the full `innerRect` (preserving outer inset gaps) without mutating or
 * destroying the underlying BSP tree.
 *
 * Returns a Map<id, {x, y, width, height}>.
 */
export function computeBspRects(
    root,
    innerRect,
    innerGap = 0,
    {
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
        zoomedLeafId = null,
    } = {}
) {
    const rects = new Map();
    if (!root || !innerRect || innerRect.width <= 0 || innerRect.height <= 0)
        return rects;

    const safeRootRect = {
        x: Math.round(innerRect.x),
        y: Math.round(innerRect.y),
        width: Math.round(innerRect.width),
        height: Math.round(innerRect.height),
    };

    const visit = (node, rect) => {
        if (!node)
            return;

        if (node.type === 'leaf') {
            rects.set(node.id, rect);
            return;
        }

        if (node.orientation === SPLIT_ORIENTATIONS.VERTICAL) {
            const split = splitDimension(rect.y, rect.height, innerGap, node.ratio, minHeight);
            visit(node.first, {
                x: rect.x,
                y: split.first.start,
                width: rect.width,
                height: split.first.size,
            });
            visit(node.second, {
                x: rect.x,
                y: split.second.start,
                width: rect.width,
                height: split.second.size,
            });
        } else {
            const split = splitDimension(rect.x, rect.width, innerGap, node.ratio, minWidth);
            visit(node.first, {
                x: split.first.start,
                y: rect.y,
                width: split.first.size,
                height: rect.height,
            });
            visit(node.second, {
                x: split.second.start,
                y: rect.y,
                width: split.second.size,
                height: rect.height,
            });
        }
    };

    visit(root, safeRootRect);

    if (zoomedLeafId !== null && zoomedLeafId !== undefined && rects.has(zoomedLeafId)) {
        rects.set(zoomedLeafId, {
            x: safeRootRect.x,
            y: safeRootRect.y,
            width: safeRootRect.width,
            height: safeRootRect.height,
        });
    }

    return rects;
}

function findLargestLeafId(rects) {
    let bestId = null;
    let bestArea = -1;
    for (const [id, rect] of rects.entries()) {
        const area = rect.width * rect.height;
        if (area > bestArea) {
            bestArea = area;
            bestId = id;
        }
    }
    return bestId;
}

function replaceLeafWithSplit(node, targetId, newId, orientation) {
    if (!node)
        return null;

    if (node.type === 'leaf') {
        if (node.id !== targetId)
            return node;
        return createSplit(orientation, node, createLeaf(newId), DEFAULT_SPLIT_RATIO);
    }

    const nextFirst = replaceLeafWithSplit(node.first, targetId, newId, orientation);
    if (nextFirst !== node.first)
        return createSplit(node.orientation, nextFirst, node.second, node.ratio);

    const nextSecond = replaceLeafWithSplit(node.second, targetId, newId, orientation);
    if (nextSecond !== node.second)
        return createSplit(node.orientation, node.first, nextSecond, node.ratio);

    return node;
}

function splitResultSize(span, gap) {
    const safeSpan = Math.max(1, Math.round(span));
    const safeGap = Math.max(0, Math.round(Number.isFinite(gap) ? gap : 0));
    return Math.floor(Math.max(0, safeSpan - safeGap) / 2);
}

function resolveSafeSplitOrientation(rect, innerGap, minTileWidth, minTileHeight) {
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height))
        return null;

    const primary = chooseSplitOrientation(rect);
    const canSplitHorizontal = splitResultSize(rect.width, innerGap) >= minTileWidth;
    const canSplitVertical = splitResultSize(rect.height, innerGap) >= minTileHeight;

    if (primary === SPLIT_ORIENTATIONS.HORIZONTAL) {
        if (canSplitHorizontal)
            return SPLIT_ORIENTATIONS.HORIZONTAL;
        if (canSplitVertical)
            return SPLIT_ORIENTATIONS.VERTICAL;
        return null;
    }

    if (canSplitVertical)
        return SPLIT_ORIENTATIONS.VERTICAL;
    if (canSplitHorizontal)
        return SPLIT_ORIENTATIONS.HORIZONTAL;
    return null;
}

/**
 * Inserts `newId` into `root` by splitting `targetId` (or the largest leaf if
 * `targetId` is omitted, absent, or too small to split safely) along a safe
 * axis that preserves minimum tile dimensions.
 */
export function insertLeaf(
    root,
    newId,
    {
        targetId = null,
        innerRect = null,
        innerGap = 0,
        minTileWidth = MIN_SPLIT_TILE_WIDTH,
        minTileHeight = MIN_SPLIT_TILE_HEIGHT,
    } = {}
) {
    if (newId === null || newId === undefined)
        return root;

    if (!root)
        return createLeaf(newId);

    if (containsLeaf(root, newId))
        return root;

    const referenceRect = innerRect && innerRect.width > 0 && innerRect.height > 0
        ? innerRect
        : {x: 0, y: 0, width: 1920, height: 1080};

    const rects = computeBspRects(root, referenceRect, innerGap);
    const largestId = findLargestLeafId(rects);
    const hasExplicitTarget = targetId !== null && targetId !== undefined && rects.has(targetId);

    let chosenTarget = hasExplicitTarget ? targetId : largestId;
    if (chosenTarget === null || chosenTarget === undefined)
        return root;

    let orientation = resolveSafeSplitOrientation(
        rects.get(chosenTarget),
        innerGap,
        minTileWidth,
        minTileHeight
    );

    if (!orientation && hasExplicitTarget && largestId !== null && largestId !== chosenTarget) {
        const largestRect = rects.get(largestId);
        const targetRect = rects.get(chosenTarget);
        const largestOrientation = resolveSafeSplitOrientation(
            largestRect,
            innerGap,
            minTileWidth,
            minTileHeight
        );
        if (largestOrientation) {
            chosenTarget = largestId;
            orientation = largestOrientation;
        } else if (largestRect.width * largestRect.height > targetRect.width * targetRect.height) {
            chosenTarget = largestId;
            orientation = chooseSplitOrientation(largestRect);
        }
    }

    if (!orientation)
        orientation = chooseSplitOrientation(rects.get(chosenTarget));

    return replaceLeafWithSplit(root, chosenTarget, newId, orientation);
}

/**
 * Removes `targetId` from `root` and collapses its parent split into the
 * surviving sibling. Returns `null` if `root` becomes empty.
 */
export function removeLeaf(root, targetId) {
    if (!root)
        return null;

    if (root.type === 'leaf')
        return root.id === targetId ? null : root;

    if (root.first.type === 'leaf' && root.first.id === targetId)
        return root.second;

    if (root.second.type === 'leaf' && root.second.id === targetId)
        return root.first;

    const nextFirst = removeLeaf(root.first, targetId);
    if (nextFirst !== root.first) {
        if (!nextFirst)
            return root.second;
        return createSplit(root.orientation, nextFirst, root.second, root.ratio);
    }

    const nextSecond = removeLeaf(root.second, targetId);
    if (nextSecond !== root.second) {
        if (!nextSecond)
            return root.first;
        return createSplit(root.orientation, root.first, nextSecond, root.ratio);
    }

    return root;
}

/**
 * Swaps two leaf IDs in place while preserving tree structure and split ratios.
 */
export function swapLeaves(root, idA, idB) {
    if (!root || idA === idB || !containsLeaf(root, idA) || !containsLeaf(root, idB))
        return root;

    const visit = node => {
        if (node.type === 'leaf') {
            if (node.id === idA)
                return createLeaf(idB);
            if (node.id === idB)
                return createLeaf(idA);
            return node;
        }

        const nextFirst = visit(node.first);
        const nextSecond = visit(node.second);
        if (nextFirst === node.first && nextSecond === node.second)
            return node;
        return createSplit(node.orientation, nextFirst, nextSecond, node.ratio);
    };

    return visit(root);
}

/**
 * Returns the leftmost (primary/first) leaf ID in `root`, or `null` if empty.
 */
export function getPrimaryLeafId(root) {
    let node = root;
    while (node && node.type !== 'leaf')
        node = node.first;
    return node ? node.id : null;
}

/**
 * Immutably promotes `leafId` to the primary (leftmost/first) leaf slot in
 * `root` by swapping it with the current primary leaf while preserving tree
 * structure and split ratios.
 *
 * Returns `root` unchanged if `root` is empty, `leafId` is missing, or
 * `leafId` is already the primary leaf.
 */
export function promoteLeafToPrimary(root, leafId) {
    if (!root || leafId === null || leafId === undefined)
        return root;

    const primaryId = getPrimaryLeafId(root);
    if (primaryId === null || primaryId === leafId)
        return root;

    if (!containsLeaf(root, leafId))
        return root;

    return swapLeaves(root, leafId, primaryId);
}

/**
 * Reconciles the temporary zoom (monocle) leaf ID for a workspace/monitor
 * across a BSP tree update.
 *
 * Automatically clears zoom (returns `null`) when:
 * - No leaf is currently zoomed.
 * - The zoomed leaf is no longer in `nextLeafIds` (closed, floated,
 *   minimized/fullscreened, or moved to another workspace/monitor).
 * - Fewer than 2 tiled leaves remain on the monitor.
 * - Any new tiled leaf not present in `prevLeafIds` arrived on the monitor.
 */
export function resolveNextZoomedLeafId({
    currentZoomedId = null,
    prevLeafIds = [],
    nextLeafIds = [],
} = {}) {
    if (currentZoomedId === null || currentZoomedId === undefined)
        return null;

    if (!Array.isArray(nextLeafIds) || nextLeafIds.length < 2)
        return null;

    const nextSet = new Set(nextLeafIds);
    if (!nextSet.has(currentZoomedId))
        return null;

    const prevSet = new Set(Array.isArray(prevLeafIds) ? prevLeafIds : []);
    for (const id of nextSet) {
        if (!prevSet.has(id))
            return null;
    }

    return currentZoomedId;
}

/**
 * Flips the split orientation (horizontal <-> vertical) of the immediate
 * parent split containing `targetId`.
 */
export function rotateSplitForLeaf(root, targetId) {
    if (!root || root.type === 'leaf')
        return root;

    const isDirectChild =
        (root.first.type === 'leaf' && root.first.id === targetId) ||
        (root.second.type === 'leaf' && root.second.id === targetId);

    if (isDirectChild) {
        const flipped = root.orientation === SPLIT_ORIENTATIONS.HORIZONTAL
            ? SPLIT_ORIENTATIONS.VERTICAL
            : SPLIT_ORIENTATIONS.HORIZONTAL;
        return createSplit(flipped, root.first, root.second, root.ratio);
    }

    const nextFirst = rotateSplitForLeaf(root.first, targetId);
    if (nextFirst !== root.first)
        return createSplit(root.orientation, nextFirst, root.second, root.ratio);

    const nextSecond = rotateSplitForLeaf(root.second, targetId);
    if (nextSecond !== root.second)
        return createSplit(root.orientation, root.first, nextSecond, root.ratio);

    return root;
}

/**
 * Walks up from `leafId` to find the nearest ancestor split matching
 * `orientation` ('horizontal' for width, 'vertical' for height), adjusts its
 * `ratio` by `+delta` if `leafId` is in `first` or `-delta` if in `second`
 * (so positive `delta` grows the focused leaf and negative `delta` shrinks it),
 * clamps to [MIN_SPLIT_RATIO, MAX_SPLIT_RATIO], and returns a new immutable
 * tree. Returns the original `root` unchanged if `leafId` is missing, no
 * matching split ancestor exists, or the clamped ratio is unchanged.
 */
export function adjustSplitRatio(
    root,
    leafId,
    orientation,
    delta = DEFAULT_SPLIT_RATIO_STEP
) {
    if (
        !root ||
        root.type === 'leaf' ||
        leafId === null ||
        leafId === undefined ||
        (orientation !== SPLIT_ORIENTATIONS.HORIZONTAL &&
            orientation !== SPLIT_ORIENTATIONS.VERTICAL) ||
        !Number.isFinite(delta) ||
        delta === 0
    )
        return root;

    const visit = node => {
        if (!node)
            return {found: false, adjusted: false, node};

        if (node.type === 'leaf')
            return {found: node.id === leafId, adjusted: false, node};

        const firstResult = visit(node.first);
        if (firstResult.found) {
            if (firstResult.adjusted) {
                const nextNode = firstResult.node === node.first
                    ? node
                    : createSplit(node.orientation, firstResult.node, node.second, node.ratio);
                return {found: true, adjusted: true, node: nextNode};
            }
            if (node.orientation === orientation) {
                const nextRatio = Math.round(
                    clamp(node.ratio + delta, MIN_SPLIT_RATIO, MAX_SPLIT_RATIO) * 1e6
                ) / 1e6;
                const nextNode = nextRatio === node.ratio
                    ? node
                    : createSplit(node.orientation, node.first, node.second, nextRatio);
                return {found: true, adjusted: true, node: nextNode};
            }
            return {found: true, adjusted: false, node};
        }

        const secondResult = visit(node.second);
        if (secondResult.found) {
            if (secondResult.adjusted) {
                const nextNode = secondResult.node === node.second
                    ? node
                    : createSplit(node.orientation, node.first, secondResult.node, node.ratio);
                return {found: true, adjusted: true, node: nextNode};
            }
            if (node.orientation === orientation) {
                const nextRatio = Math.round(
                    clamp(node.ratio - delta, MIN_SPLIT_RATIO, MAX_SPLIT_RATIO) * 1e6
                ) / 1e6;
                const nextNode = nextRatio === node.ratio
                    ? node
                    : createSplit(node.orientation, node.first, node.second, nextRatio);
                return {found: true, adjusted: true, node: nextNode};
            }
            return {found: true, adjusted: false, node};
        }

        return {found: false, adjusted: false, node};
    };

    return visit(root).node;
}

function resolveSplitBounds(totalSpan, gap, minSegment) {
    const safeSpan = Math.max(1, Math.round(totalSpan));
    const safeGap = Math.max(0, Math.round(Number.isFinite(gap) ? gap : 0));
    const minEach = Math.min(Math.max(1, Math.round(minSegment)), Math.floor(safeSpan / 2));
    const maxGap = Math.max(0, safeSpan - 2 * minEach);
    const effectiveGap = Math.min(safeGap, maxGap);
    const usable = Math.max(2, safeSpan - effectiveGap);
    return {safeSpan, minEach, effectiveGap, usable};
}

function findLeafPathWithRects(root, leafId, rootRect, innerGap, minWidth, minHeight) {
    const path = [];

    const visit = (node, rect) => {
        if (!node)
            return false;

        if (node.type === 'leaf')
            return node.id === leafId;

        if (node.orientation === SPLIT_ORIENTATIONS.VERTICAL) {
            const split = splitDimension(rect.y, rect.height, innerGap, node.ratio, minHeight);
            const firstRect = {
                x: rect.x,
                y: split.first.start,
                width: rect.width,
                height: split.first.size,
            };
            path.push({node, rect, side: 'first'});
            if (visit(node.first, firstRect))
                return true;
            path.pop();

            const secondRect = {
                x: rect.x,
                y: split.second.start,
                width: rect.width,
                height: split.second.size,
            };
            path.push({node, rect, side: 'second'});
            if (visit(node.second, secondRect))
                return true;
            path.pop();
            return false;
        }

        const split = splitDimension(rect.x, rect.width, innerGap, node.ratio, minWidth);
        const firstRect = {
            x: split.first.start,
            y: rect.y,
            width: split.first.size,
            height: rect.height,
        };
        path.push({node, rect, side: 'first'});
        if (visit(node.first, firstRect))
            return true;
        path.pop();

        const secondRect = {
            x: split.second.start,
            y: rect.y,
            width: split.second.size,
            height: rect.height,
        };
        path.push({node, rect, side: 'second'});
        if (visit(node.second, secondRect))
            return true;
        path.pop();
        return false;
    };

    return visit(root, rootRect) ? path : null;
}

function updateRatioAtPathDepth(root, path, targetDepth, nextRatio) {
    const rebuild = (node, depth) => {
        if (depth === targetDepth)
            return createSplit(node.orientation, node.first, node.second, nextRatio);

        const step = path[depth];
        if (step.side === 'first') {
            const nextFirst = rebuild(node.first, depth + 1);
            return nextFirst === node.first
                ? node
                : createSplit(node.orientation, nextFirst, node.second, node.ratio);
        }

        const nextSecond = rebuild(node.second, depth + 1);
        return nextSecond === node.second
            ? node
            : createSplit(node.orientation, node.first, nextSecond, node.ratio);
    };

    return rebuild(root, 0);
}

/**
 * Computes updated BSP split ratios for `leafId` given a target frame
 * rectangle `targetRect` and active dragged `edges` (`{left, right, top, bottom}`).
 *
 * Edge-to-ancestor mapping:
 * - `right`  -> nearest horizontal ancestor where `leafId` is in `first`
 * - `left`   -> nearest horizontal ancestor where `leafId` is in `second`
 * - `bottom` -> nearest vertical ancestor where `leafId` is in `first`
 * - `top`    -> nearest vertical ancestor where `leafId` is in `second`
 *
 * Outer workspace boundary edges with no matching ancestor split are safely
 * ignored. Ratios are clamped strictly to `[MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]`
 * while respecting `minWidth` and `minHeight`. Returns a new immutable tree,
 * or the original `root` unchanged if no ratio changes.
 */
export function resizeLeafByEdges(
    root,
    leafId,
    innerRect,
    innerGap = 0,
    targetRect = null,
    edges = null,
    {
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    if (
        !root ||
        root.type === 'leaf' ||
        leafId === null ||
        leafId === undefined ||
        !innerRect ||
        !Number.isFinite(innerRect.x) ||
        !Number.isFinite(innerRect.y) ||
        !Number.isFinite(innerRect.width) ||
        !Number.isFinite(innerRect.height) ||
        innerRect.width <= 0 ||
        innerRect.height <= 0 ||
        !targetRect ||
        !Number.isFinite(targetRect.x) ||
        !Number.isFinite(targetRect.y) ||
        !Number.isFinite(targetRect.width) ||
        !Number.isFinite(targetRect.height) ||
        !edges ||
        (!edges.left && !edges.right && !edges.top && !edges.bottom)
    )
        return root;

    const safeRootRect = {
        x: Math.round(innerRect.x),
        y: Math.round(innerRect.y),
        width: Math.round(innerRect.width),
        height: Math.round(innerRect.height),
    };

    const edgeSpecs = [
        {
            active: Boolean(edges.left),
            orientation: SPLIT_ORIENTATIONS.HORIZONTAL,
            side: 'second',
            minSegment: minWidth,
            computeDesiredFirst: (rect, effectiveGap) => targetRect.x - rect.x - effectiveGap,
        },
        {
            active: Boolean(edges.right),
            orientation: SPLIT_ORIENTATIONS.HORIZONTAL,
            side: 'first',
            minSegment: minWidth,
            computeDesiredFirst: rect => (targetRect.x + targetRect.width) - rect.x,
        },
        {
            active: Boolean(edges.top),
            orientation: SPLIT_ORIENTATIONS.VERTICAL,
            side: 'second',
            minSegment: minHeight,
            computeDesiredFirst: (rect, effectiveGap) => targetRect.y - rect.y - effectiveGap,
        },
        {
            active: Boolean(edges.bottom),
            orientation: SPLIT_ORIENTATIONS.VERTICAL,
            side: 'first',
            minSegment: minHeight,
            computeDesiredFirst: rect => (targetRect.y + targetRect.height) - rect.y,
        },
    ];

    let nextRoot = root;

    for (const spec of edgeSpecs) {
        if (!spec.active)
            continue;

        const path = findLeafPathWithRects(
            nextRoot,
            leafId,
            safeRootRect,
            innerGap,
            minWidth,
            minHeight
        );
        if (!path)
            return root;

        let matchDepth = -1;
        for (let i = path.length - 1; i >= 0; i--) {
            const step = path[i];
            if (step.node.orientation === spec.orientation && step.side === spec.side) {
                matchDepth = i;
                break;
            }
        }

        if (matchDepth < 0)
            continue;

        const {node, rect} = path[matchDepth];
        const totalSpan = spec.orientation === SPLIT_ORIENTATIONS.VERTICAL
            ? rect.height
            : rect.width;
        const {minEach, effectiveGap, usable} = resolveSplitBounds(
            totalSpan,
            innerGap,
            spec.minSegment
        );

        const desiredFirst = spec.computeDesiredFirst(rect, effectiveGap);
        const maxFirst = Math.max(minEach, usable - minEach);
        const clampedFirst = clamp(desiredFirst, minEach, maxFirst);
        const rawRatio = clampedFirst / usable;
        const nextRatio = Math.round(
            clamp(rawRatio, MIN_SPLIT_RATIO, MAX_SPLIT_RATIO) * 1e6
        ) / 1e6;

        if (nextRatio === node.ratio)
            continue;

        nextRoot = updateRatioAtPathDepth(nextRoot, path, matchDepth, nextRatio);
    }

    return nextRoot;
}

/**
 * Recursively resets all split nodes in `root` to `DEFAULT_SPLIT_RATIO` (0.5),
 * returning a new immutable tree (or the original `root` if already equalized).
 */
export function equalizeSplitRatios(root) {
    if (!root || root.type === 'leaf')
        return root;

    const nextFirst = equalizeSplitRatios(root.first);
    const nextSecond = equalizeSplitRatios(root.second);

    if (
        root.ratio === DEFAULT_SPLIT_RATIO &&
        nextFirst === root.first &&
        nextSecond === root.second
    )
        return root;

    return createSplit(root.orientation, nextFirst, nextSecond, DEFAULT_SPLIT_RATIO);
}

/**
 * Finds the nearest geometric neighbor leaf to `sourceId` in `direction`
 * ('left' | 'right' | 'up' | 'down'). Returns `null` if none exists.
 */
export function findNeighborLeaf(rects, sourceId, direction) {
    if (!rects || !rects.has(sourceId))
        return null;

    const src = rects.get(sourceId);
    const srcCx = src.x + src.width / 2;
    const srcCy = src.y + src.height / 2;

    let bestId = null;
    let bestScore = Infinity;

    for (const [candidateId, rect] of rects.entries()) {
        if (candidateId === sourceId)
            continue;

        const candCx = rect.x + rect.width / 2;
        const candCy = rect.y + rect.height / 2;

        let primaryGap = 0;
        let perpOverlap = 0;
        let perpDistance = 0;

        switch (direction) {
        case SWAP_DIRECTIONS.LEFT:
            if (candCx >= srcCx)
                continue;
            primaryGap = Math.max(0, src.x - (rect.x + rect.width));
            perpOverlap = Math.min(src.y + src.height, rect.y + rect.height) - Math.max(src.y, rect.y);
            perpDistance = Math.abs(candCy - srcCy);
            break;
        case SWAP_DIRECTIONS.RIGHT:
            if (candCx <= srcCx)
                continue;
            primaryGap = Math.max(0, rect.x - (src.x + src.width));
            perpOverlap = Math.min(src.y + src.height, rect.y + rect.height) - Math.max(src.y, rect.y);
            perpDistance = Math.abs(candCy - srcCy);
            break;
        case SWAP_DIRECTIONS.UP:
            if (candCy >= srcCy)
                continue;
            primaryGap = Math.max(0, src.y - (rect.y + rect.height));
            perpOverlap = Math.min(src.x + src.width, rect.x + rect.width) - Math.max(src.x, rect.x);
            perpDistance = Math.abs(candCx - srcCx);
            break;
        case SWAP_DIRECTIONS.DOWN:
            if (candCy <= srcCy)
                continue;
            primaryGap = Math.max(0, rect.y - (src.y + src.height));
            perpOverlap = Math.min(src.x + src.width, rect.x + rect.width) - Math.max(src.x, rect.x);
            perpDistance = Math.abs(candCx - srcCx);
            break;
        default:
            return null;
        }

        // Strongly prefer directly adjacent panes sharing an edge over diagonal panes.
        const overlapPenalty = perpOverlap > 0 ? 0 : 10000;
        const score = overlapPenalty + primaryGap * 10 + perpDistance;

        if (score < bestScore) {
            bestScore = score;
            bestId = candidateId;
        }
    }

    return bestId;
}

/**
 * Reconciles a BSP tree against the current ordered list of active eligible
 * window IDs: removes stale leaves and inserts new ones cleanly.
 */
export function reconcileTree(
    root,
    activeIds = [],
    {focusedId = null, innerRect = null, innerGap = 0} = {}
) {
    const activeSet = new Set(activeIds);
    let nextTree = root;

    // 1. Prune leaves that are no longer active
    for (const existingId of listLeafIds(nextTree)) {
        if (!activeSet.has(existingId))
            nextTree = removeLeaf(nextTree, existingId);
    }

    // 2. Insert newly arrived windows
    for (const id of activeIds) {
        if (!containsLeaf(nextTree, id)) {
            const splitTarget = focusedId !== null && focusedId !== id && containsLeaf(nextTree, focusedId)
                ? focusedId
                : null;
            nextTree = insertLeaf(nextTree, id, {
                targetId: splitTarget,
                innerRect,
                innerGap,
            });
        }
    }

    return nextTree;
}

/**
 * Determines whether an auto-tile window lifecycle event should schedule a
 * full active-workspace BSP relayout.
 *
 * Returns false when auto-tile is disabled or when the event affects a window
 * that is neither tracked in the active workspace's BSP tree nor a tileable
 * window on the active workspace (e.g. menus, popups, floating windows, or
 * events on inactive workspaces).
 */
export function shouldScheduleAutoTileRelayout({
    autoTileEnabled = false,
    isInActiveTree = false,
    isTileable = false,
    isOnActiveWorkspace = false,
} = {}) {
    if (!autoTileEnabled)
        return false;

    if (isInActiveTree)
        return true;

    return Boolean(isTileable && isOnActiveWorkspace);
}

function replaceLeafWithDirectionalSplit(node, targetId, newId, orientation, newFirst) {
    if (!node)
        return null;

    if (node.type === 'leaf') {
        if (node.id !== targetId)
            return node;
        const newLeaf = createLeaf(newId);
        return newFirst
            ? createSplit(orientation, newLeaf, node, DEFAULT_SPLIT_RATIO)
            : createSplit(orientation, node, newLeaf, DEFAULT_SPLIT_RATIO);
    }

    const nextFirst = replaceLeafWithDirectionalSplit(node.first, targetId, newId, orientation, newFirst);
    if (nextFirst !== node.first)
        return createSplit(node.orientation, nextFirst, node.second, node.ratio);

    const nextSecond = replaceLeafWithDirectionalSplit(node.second, targetId, newId, orientation, newFirst);
    if (nextSecond !== node.second)
        return createSplit(node.orientation, node.first, nextSecond, node.ratio);

    return node;
}

const BSP_DROP_ACTION_LABELS = Object.freeze({
    [BSP_DROP_ACTIONS.SWAP]: 'Swap',
    [BSP_DROP_ACTIONS.SPLIT_LEFT]: 'Split Left',
    [BSP_DROP_ACTIONS.SPLIT_RIGHT]: 'Split Right',
    [BSP_DROP_ACTIONS.SPLIT_TOP]: 'Split Top',
    [BSP_DROP_ACTIONS.SPLIT_BOTTOM]: 'Split Bottom',
});

/**
 * Resolves a pointer position over an existing BSP layout (`tileRects`) into
 * a smart drop target:
 * - Center of a hovered tile -> `swap` (full tile preview).
 * - Near any of the 4 edges of a hovered tile -> `split-left`, `split-right`,
 *   `split-top`, or `split-bottom` (half-tile preview respecting `innerGap`).
 *
 * Ignores `draggedId` so dragging a window over its own current tile does not
 * produce a self-drop preview.
 */
export function resolveBspDropTarget(
    pointerX,
    pointerY,
    tileRects,
    draggedId,
    {
        innerGap = 0,
        edgeZoneRatio = DEFAULT_BSP_EDGE_ZONE_RATIO,
        minWidth = MIN_WINDOW_WIDTH,
        minHeight = MIN_WINDOW_HEIGHT,
    } = {}
) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY) || !tileRects)
        return null;

    const entries = tileRects instanceof Map
        ? tileRects
        : Object.entries(tileRects);

    let targetId = null;
    let targetRect = null;

    for (const [id, rect] of entries) {
        if (id === draggedId || !rect || rect.width <= 0 || rect.height <= 0)
            continue;
        if (
            pointerX >= rect.x &&
            pointerX < rect.x + rect.width &&
            pointerY >= rect.y &&
            pointerY < rect.y + rect.height
        ) {
            targetId = id;
            targetRect = rect;
            break;
        }
    }

    if (targetId === null || !targetRect)
        return null;

    const safeRatio = clamp(
        Number.isFinite(edgeZoneRatio) ? edgeZoneRatio : DEFAULT_BSP_EDGE_ZONE_RATIO,
        0.1,
        0.45
    );
    const relX = (pointerX - targetRect.x) / targetRect.width;
    const relY = (pointerY - targetRect.y) / targetRect.height;

    const inCenter =
        relX >= safeRatio &&
        relX <= 1 - safeRatio &&
        relY >= safeRatio &&
        relY <= 1 - safeRatio;

    if (inCenter) {
        return {
            targetId,
            action: BSP_DROP_ACTIONS.SWAP,
            label: BSP_DROP_ACTION_LABELS[BSP_DROP_ACTIONS.SWAP],
            previewRect: {
                x: Math.round(targetRect.x),
                y: Math.round(targetRect.y),
                width: Math.round(targetRect.width),
                height: Math.round(targetRect.height),
            },
        };
    }

    const distLeft = relX;
    const distRight = 1 - relX;
    const distTop = relY;
    const distBottom = 1 - relY;
    const minDist = Math.min(distLeft, distRight, distTop, distBottom);

    let action = BSP_DROP_ACTIONS.SPLIT_LEFT;
    if (minDist === distRight)
        action = BSP_DROP_ACTIONS.SPLIT_RIGHT;
    else if (minDist === distTop)
        action = BSP_DROP_ACTIONS.SPLIT_TOP;
    else if (minDist === distBottom)
        action = BSP_DROP_ACTIONS.SPLIT_BOTTOM;

    let previewRect;
    if (action === BSP_DROP_ACTIONS.SPLIT_LEFT || action === BSP_DROP_ACTIONS.SPLIT_RIGHT) {
        const split = splitDimension(targetRect.x, targetRect.width, innerGap, DEFAULT_SPLIT_RATIO, minWidth);
        const seg = action === BSP_DROP_ACTIONS.SPLIT_LEFT ? split.first : split.second;
        previewRect = {
            x: seg.start,
            y: Math.round(targetRect.y),
            width: seg.size,
            height: Math.round(targetRect.height),
        };
    } else {
        const split = splitDimension(targetRect.y, targetRect.height, innerGap, DEFAULT_SPLIT_RATIO, minHeight);
        const seg = action === BSP_DROP_ACTIONS.SPLIT_TOP ? split.first : split.second;
        previewRect = {
            x: Math.round(targetRect.x),
            y: seg.start,
            width: Math.round(targetRect.width),
            height: seg.size,
        };
    }

    return {
        targetId,
        action,
        label: BSP_DROP_ACTION_LABELS[action],
        previewRect,
    };
}

/**
 * Immutably applies a resolved BSP drop target (`swap` or directional split)
 * for `draggedId` onto `root`, preserving all BSP tree invariants.
 */
export function applyBspDrop(
    root,
    draggedId,
    dropTarget,
    {
        innerRect = null,
        innerGap = 0,
    } = {}
) {
    if (draggedId === null || draggedId === undefined)
        return root;

    if (!root)
        return createLeaf(draggedId);

    if (!dropTarget || dropTarget.targetId === null || dropTarget.targetId === undefined)
        return root;

    const {targetId, action} = dropTarget;
    if (targetId === draggedId || !containsLeaf(root, targetId))
        return root;

    if (action === BSP_DROP_ACTIONS.SWAP) {
        if (containsLeaf(root, draggedId))
            return swapLeaves(root, draggedId, targetId);
        return insertLeaf(root, draggedId, {targetId, innerRect, innerGap});
    }

    // Remove draggedId first if it already exists in this tree so no duplicate leaf is created.
    const baseTree = containsLeaf(root, draggedId) ? removeLeaf(root, draggedId) : root;
    if (!baseTree)
        return createLeaf(draggedId);

    switch (action) {
    case BSP_DROP_ACTIONS.SPLIT_LEFT:
        return replaceLeafWithDirectionalSplit(
            baseTree, targetId, draggedId, SPLIT_ORIENTATIONS.HORIZONTAL, true
        );
    case BSP_DROP_ACTIONS.SPLIT_RIGHT:
        return replaceLeafWithDirectionalSplit(
            baseTree, targetId, draggedId, SPLIT_ORIENTATIONS.HORIZONTAL, false
        );
    case BSP_DROP_ACTIONS.SPLIT_TOP:
        return replaceLeafWithDirectionalSplit(
            baseTree, targetId, draggedId, SPLIT_ORIENTATIONS.VERTICAL, true
        );
    case BSP_DROP_ACTIONS.SPLIT_BOTTOM:
        return replaceLeafWithDirectionalSplit(
            baseTree, targetId, draggedId, SPLIT_ORIENTATIONS.VERTICAL, false
        );
    default:
        return root;
    }
}

/**
 * Immutably remaps a `Map<"${wsIndex}:${monitorIndex}", value>` when the
 * workspace at `removedIndex` is closed (e.g. GNOME dynamic workspaces):
 * - Removes entries belonging to `removedIndex`.
 * - Shifts entries with `wsIndex > removedIndex` down to `wsIndex - 1`.
 * - Preserves entries with `wsIndex < removedIndex` unchanged.
 *
 * Returns a new Map without mutating the input.
 */
export function remapWorkspaceTreesOnRemoval(trees, removedIndex) {
    const next = new Map();
    if (!(trees instanceof Map))
        return next;

    if (!Number.isInteger(removedIndex) || removedIndex < 0)
        return new Map(trees);

    for (const [key, value] of trees.entries()) {
        if (typeof key !== 'string')
            continue;
        const separatorIdx = key.indexOf(':');
        if (separatorIdx <= 0 || separatorIdx === key.length - 1)
            continue;
        const wsPart = key.slice(0, separatorIdx);
        if (!/^\d+$/.test(wsPart))
            continue;

        const wsIndex = Number.parseInt(wsPart, 10);
        if (wsIndex === removedIndex)
            continue;

        const monitorSuffix = key.slice(separatorIdx + 1);
        const nextWsIndex = wsIndex > removedIndex ? wsIndex - 1 : wsIndex;
        next.set(`${nextWsIndex}:${monitorSuffix}`, value);
    }

    return next;
}
