/**
 * tests/bspLayout.test.js
 *
 * Unit tests for extensions/inset/logic/bspLayout.js covering BSP
 * BSP binary tree insertion, removal/collapse, exact gap-aware pixel
 * partitioning, swap, split rotation, directional neighbor search, and
 * workspace tree reconciliation.
 */

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';

import {
    AUTO_TILE_KEYBINDING_KEYS,
    BSP_DROP_ACTIONS,
    DEFAULT_SPLIT_RATIO,
    DEFAULT_SPLIT_RATIO_STEP,
    MAX_SPLIT_RATIO,
    MIN_SPLIT_RATIO,
    MIN_SPLIT_TILE_HEIGHT,
    MIN_SPLIT_TILE_WIDTH,
    SPLIT_ORIENTATIONS,
    SWAP_DIRECTIONS,
    adjustSplitRatio,
    chooseSplitOrientation,
    computeBspRects,
    containsLeaf,
    createLeaf,
    createSplit,
    equalizeSplitRatios,
    findNeighborLeaf,
    getPrimaryLeafId,
    insertLeaf,
    listLeafIds,
    promoteLeafToPrimary,
    reconcileTree,
    removeLeaf,
    resolveBspDropTarget,
    resolveNextZoomedLeafId,
    rotateSplitForLeaf,
    shouldScheduleAutoTileRelayout,
    swapLeaves,
} from '../extensions/inset/logic/bspLayout.js';

const AREA = {x: 12, y: 52, width: 1896, height: 952};

describe('bspLayout: tree insertion, removal, and split orientation', () => {
    test('chooseSplitOrientation splits along the longest axis', () => {
        assertEqual(chooseSplitOrientation({width: 1000, height: 600}), SPLIT_ORIENTATIONS.HORIZONTAL);
        assertEqual(chooseSplitOrientation({width: 600, height: 600}), SPLIT_ORIENTATIONS.HORIZONTAL);
        assertEqual(chooseSplitOrientation({width: 500, height: 900}), SPLIT_ORIENTATIONS.VERTICAL);
    });

    test('insertLeaf builds a balanced 1 -> 2 -> 3 spiral BSP tree', () => {
        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        assertDeepEqual(listLeafIds(tree), [1]);

        let rects = computeBspRects(tree, AREA, 10);
        assertDeepEqual(rects.get(1), AREA);

        // 2nd window splits horizontally (width 1896 > height 952)
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        assertEqual(tree.type, 'split');
        assertEqual(tree.orientation, SPLIT_ORIENTATIONS.HORIZONTAL);
        assertDeepEqual(listLeafIds(tree), [1, 2]);

        rects = computeBspRects(tree, AREA, 10);
        const r1 = rects.get(1);
        const r2 = rects.get(2);
        assertEqual(r2.x - (r1.x + r1.width), 10);
        assertEqual(r1.width + 10 + r2.width, AREA.width);
        assertEqual(r1.height, AREA.height);
        assertEqual(r2.height, AREA.height);

        // 3rd window targeting right half (943x952 -> height > width) splits vertically
        tree = insertLeaf(tree, 3, {targetId: 2, innerRect: AREA, innerGap: 10});
        rects = computeBspRects(tree, AREA, 10);
        const r2After = rects.get(2);
        const r3After = rects.get(3);
        assertEqual(r3After.y - (r2After.y + r2After.height), 10);
        assertEqual(r2After.height + 10 + r3After.height, AREA.height);
        assertEqual(r2After.x, r3After.x);
        assertEqual(r2After.width, r3After.width);
    });

    test('insertLeaf keeps 8-window 1280x720 chained targetId launches balanced with zero overlaps', () => {
        const innerAreas = [
            {x: 0, y: 0, width: 1280, height: 720},
            {x: 12, y: 52, width: 1256, height: 656},
        ];

        for (const innerRect of innerAreas) {
            let tree = null;
            let focusedId = null;
            for (let id = 1; id <= 8; id++) {
                tree = insertLeaf(tree, id, {
                    targetId: focusedId,
                    innerRect,
                    innerGap: 10,
                });
                focusedId = id;
            }

            const rects = computeBspRects(tree, innerRect, 10);
            assertEqual(rects.size, 8, 'All 8 windows must be present in BSP tree');

            const entries = Array.from(rects.entries());
            for (const [id, rect] of entries) {
                assert(rect.x >= innerRect.x, `Window ${id} x=${rect.x} inside left margin`);
                assert(rect.y >= innerRect.y, `Window ${id} y=${rect.y} inside top margin`);
                assert(
                    rect.x + rect.width <= innerRect.x + innerRect.width,
                    `Window ${id} right edge overflows inset margin`
                );
                assert(
                    rect.y + rect.height <= innerRect.y + innerRect.height,
                    `Window ${id} bottom edge overflows inset margin`
                );
                assert(
                    rect.width >= MIN_SPLIT_TILE_WIDTH,
                    `Window ${id} width ${rect.width} must stay >= ${MIN_SPLIT_TILE_WIDTH}px (above GTK4 min-width)`
                );
                assert(
                    rect.height >= MIN_SPLIT_TILE_HEIGHT,
                    `Window ${id} height ${rect.height} must stay >= ${MIN_SPLIT_TILE_HEIGHT}px`
                );
            }

            // Pairwise zero-overlap verification
            for (let i = 0; i < entries.length; i++) {
                const [idA, a] = entries[i];
                for (let j = i + 1; j < entries.length; j++) {
                    const [idB, b] = entries[j];
                    const overlaps =
                        a.x < b.x + b.width &&
                        a.x + a.width > b.x &&
                        a.y < b.y + b.height &&
                        a.y + a.height > b.y;
                    assert(!overlaps, `Windows ${idA} and ${idB} must not overlap`);
                }
            }
        }
    });

    test('insertLeaf falls back to alternate axis or largest leaf under dense chained launches', () => {
        // Tall narrow target where horizontal split would be < minWidth, so it splits vertically instead
        const narrowStrip = {x: 0, y: 0, width: 420, height: 420};
        const tree = insertLeaf(createLeaf(1), 2, {
            targetId: 1,
            innerRect: narrowStrip,
            innerGap: 10,
            minTileWidth: 240,
            minTileHeight: 180,
        });
        assertEqual(tree.orientation, SPLIT_ORIENTATIONS.VERTICAL);

        // 12-window chained launch on 1280x720 must never collapse into tiny slivers
        const area = {x: 12, y: 52, width: 1256, height: 656};
        let dense = null;
        let focused = null;
        for (let id = 1; id <= 12; id++) {
            dense = insertLeaf(dense, id, {targetId: focused, innerRect: area, innerGap: 10});
            focused = id;
        }
        const denseRects = computeBspRects(dense, area, 10);
        assertEqual(denseRects.size, 12);
        for (const [id, rect] of denseRects.entries()) {
            assert(rect.width >= 208, `Window ${id} width ${rect.width} must stay >= 208px`);
            assert(rect.height >= 140, `Window ${id} height ${rect.height} must stay >= 140px`);
        }
    });

    test('insertLeaf ignores duplicate leaf IDs', () => {
        let tree = createLeaf(10);
        tree = insertLeaf(tree, 10, {innerRect: AREA, innerGap: 10});
        assertDeepEqual(listLeafIds(tree), [10]);
    });

    test('removeLeaf collapses parent splits and returns null when empty', () => {
        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 3, {targetId: 2, innerRect: AREA, innerGap: 10});

        tree = removeLeaf(tree, 2);
        assertEqual(containsLeaf(tree, 2), false);
        assertDeepEqual(listLeafIds(tree), [1, 3]);

        // Remaining 2 windows reclaim the full width cleanly
        const rects = computeBspRects(tree, AREA, 10);
        assertEqual(rects.get(1).width + 10 + rects.get(3).width, AREA.width);
        assertEqual(rects.get(3).height, AREA.height);

        tree = removeLeaf(tree, 1);
        assertDeepEqual(listLeafIds(tree), [3]);
        assertDeepEqual(computeBspRects(tree, AREA, 10).get(3), AREA);

        tree = removeLeaf(tree, 3);
        assertEqual(tree, null);
    });
});

describe('bspLayout: swap, rotate split, and directional neighbor discovery', () => {
    test('swapLeaves exchanges two leaf positions while preserving geometry', () => {
        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 3, {targetId: 2, innerRect: AREA, innerGap: 10});

        const before = computeBspRects(tree, AREA, 10);
        const swapped = swapLeaves(tree, 1, 3);
        const after = computeBspRects(swapped, AREA, 10);

        assertDeepEqual(after.get(1), before.get(3));
        assertDeepEqual(after.get(3), before.get(1));
        assertDeepEqual(after.get(2), before.get(2));
    });

    test('rotateSplitForLeaf flips immediate parent split orientation', () => {
        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        assertEqual(tree.orientation, SPLIT_ORIENTATIONS.HORIZONTAL);

        const verticalTree = rotateSplitForLeaf(tree, 1);
        assertEqual(verticalTree.orientation, SPLIT_ORIENTATIONS.VERTICAL);

        const rects = computeBspRects(verticalTree, AREA, 10);
        assertEqual(rects.get(1).width, AREA.width);
        assertEqual(rects.get(2).y - (rects.get(1).y + rects.get(1).height), 10);

        const backToHorizontal = rotateSplitForLeaf(verticalTree, 2);
        assertEqual(backToHorizontal.orientation, SPLIT_ORIENTATIONS.HORIZONTAL);
    });

    test('findNeighborLeaf locates exact directional neighbors in 3-pane layout', () => {
        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 3, {targetId: 2, innerRect: AREA, innerGap: 10});
        const rects = computeBspRects(tree, AREA, 10);

        assertEqual(findNeighborLeaf(rects, 1, SWAP_DIRECTIONS.LEFT), null);
        assert(
            findNeighborLeaf(rects, 1, SWAP_DIRECTIONS.RIGHT) === 2 ||
            findNeighborLeaf(rects, 1, SWAP_DIRECTIONS.RIGHT) === 3
        );
        assertEqual(findNeighborLeaf(rects, 2, SWAP_DIRECTIONS.LEFT), 1);
        assertEqual(findNeighborLeaf(rects, 2, SWAP_DIRECTIONS.DOWN), 3);
        assertEqual(findNeighborLeaf(rects, 3, SWAP_DIRECTIONS.UP), 2);
        assertEqual(findNeighborLeaf(rects, 3, SWAP_DIRECTIONS.LEFT), 1);
        assertEqual(findNeighborLeaf(rects, 3, SWAP_DIRECTIONS.DOWN), null);
    });
});

describe('bspLayout: reconciliation & edge cases', () => {
    test('reconcileTree prunes closed windows and inserts new ones targeting focused leaf', () => {
        let tree = reconcileTree(null, [10, 20], {innerRect: AREA, innerGap: 10});
        assertDeepEqual(listLeafIds(tree), [10, 20]);

        // Window 20 closes, window 30 opens while 10 is focused
        tree = reconcileTree(tree, [10, 30], {focusedId: 10, innerRect: AREA, innerGap: 10});
        assertDeepEqual(listLeafIds(tree), [10, 30]);

        // All windows closed
        tree = reconcileTree(tree, [], {innerRect: AREA, innerGap: 10});
        assertEqual(tree, null);
    });

    test('computeBspRects preserves integer boundaries with odd dimensions and oversized gaps', () => {
        const oddArea = {x: 13, y: 55, width: 301, height: 201};
        let tree = insertLeaf(null, 1, {innerRect: oddArea, innerGap: 99});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: oddArea, innerGap: 99});
        tree = insertLeaf(tree, 3, {targetId: 2, innerRect: oddArea, innerGap: 99});

        const rects = computeBspRects(tree, oddArea, 99);
        for (const rect of rects.values()) {
            assert(Number.isInteger(rect.x));
            assert(Number.isInteger(rect.y));
            assert(Number.isInteger(rect.width));
            assert(Number.isInteger(rect.height));
            assert(rect.width > 0);
            assert(rect.height > 0);
            assert(rect.x >= oddArea.x);
            assert(rect.y >= oddArea.y);
            assert(rect.x + rect.width <= oddArea.x + oddArea.width);
            assert(rect.y + rect.height <= oddArea.y + oddArea.height);
        }
    });

    test('AUTO_TILE_KEYBINDING_KEYS exports all expected auto-tiling actions', () => {
        assertEqual(AUTO_TILE_KEYBINDING_KEYS.length, 19);
        const keys = AUTO_TILE_KEYBINDING_KEYS.map(entry => entry.key);
        assert(keys.includes('toggle-auto-tile'));
        assert(keys.includes('toggle-floating'));
        assert(keys.includes('toggle-floating-app'));
        assert(keys.includes('rotate-split'));
        assert(keys.includes('swap-left'));
        assert(keys.includes('swap-right'));
        assert(keys.includes('swap-up'));
        assert(keys.includes('swap-down'));
        assert(keys.includes('resize-grow-width'));
        assert(keys.includes('resize-shrink-width'));
        assert(keys.includes('resize-grow-height'));
        assert(keys.includes('resize-shrink-height'));
        assert(keys.includes('equalize-splits'));
        assert(keys.includes('toggle-zoom'));
        assert(keys.includes('promote-primary'));
        assert(keys.includes('focus-left'));
        assert(keys.includes('focus-right'));
        assert(keys.includes('focus-up'));
        assert(keys.includes('focus-down'));
    });

    test('findNeighborLeaf resolves four-way directional focus targets in a 2x2 grid', () => {
        const rects = new Map([
            [1, {x: 0, y: 0, width: 500, height: 400}],
            [2, {x: 510, y: 0, width: 500, height: 400}],
            [3, {x: 0, y: 410, width: 500, height: 400}],
            [4, {x: 510, y: 410, width: 500, height: 400}],
        ]);
        assertEqual(findNeighborLeaf(rects, 1, SWAP_DIRECTIONS.RIGHT), 2);
        assertEqual(findNeighborLeaf(rects, 1, SWAP_DIRECTIONS.DOWN), 3);
        assertEqual(findNeighborLeaf(rects, 1, SWAP_DIRECTIONS.LEFT), null);
        assertEqual(findNeighborLeaf(rects, 1, SWAP_DIRECTIONS.UP), null);
        assertEqual(findNeighborLeaf(rects, 4, SWAP_DIRECTIONS.LEFT), 3);
        assertEqual(findNeighborLeaf(rects, 4, SWAP_DIRECTIONS.UP), 2);
    });

    test('shouldScheduleAutoTileRelayout filters disabled mode, inactive workspaces, and ineligible windows', () => {
        // Disabled auto-tile never schedules relayout
        assertEqual(shouldScheduleAutoTileRelayout({
            autoTileEnabled: false,
            isInActiveTree: true,
            isTileable: true,
            isOnActiveWorkspace: true,
        }), false);

        // Tileable window on active workspace schedules relayout
        assertEqual(shouldScheduleAutoTileRelayout({
            autoTileEnabled: true,
            isInActiveTree: false,
            isTileable: true,
            isOnActiveWorkspace: true,
        }), true);

        // Window already in active workspace tree (e.g. being minimized/fullscreened/moved away) schedules relayout
        assertEqual(shouldScheduleAutoTileRelayout({
            autoTileEnabled: true,
            isInActiveTree: true,
            isTileable: false,
            isOnActiveWorkspace: false,
        }), true);

        // Event on an inactive workspace does NOT schedule relayout
        assertEqual(shouldScheduleAutoTileRelayout({
            autoTileEnabled: true,
            isInActiveTree: false,
            isTileable: true,
            isOnActiveWorkspace: false,
        }), false);

        // Ineligible/menu/popup/floating window not in active tree does NOT schedule relayout
        assertEqual(shouldScheduleAutoTileRelayout({
            autoTileEnabled: true,
            isInActiveTree: false,
            isTileable: false,
            isOnActiveWorkspace: true,
        }), false);
    });

    test('AutoTileService scopes listeners when disabled, filters menus/inactive workspaces, and caches settings', async () => {
        const autoTileSrc = await readTextFile('extensions/inset/services/autoTileService.js');

        // Enabled-only signal scope attached/detached cleanly on toggle
        assert(autoTileSrc.includes('_enabledScope'), 'AutoTileService must manage a dedicated _enabledScope');
        assert(autoTileSrc.includes('_attachEnabledListeners'), 'AutoTileService must attach listeners only when enabled');
        assert(autoTileSrc.includes('_detachEnabledListeners'), 'AutoTileService must detach listeners cleanly when disabled');
        assert(autoTileSrc.includes('this._enabledScope.createScope()'),
            'Per-window scopes must be children of _enabledScope');

        // Ineligible window and inactive workspace filtering
        assert(autoTileSrc.includes('isTrackableWindow'), 'AutoTileService must filter ineligible windows before creating scopes');
        assert(autoTileSrc.includes('shouldScheduleAutoTileRelayout'), 'AutoTileService must gate relayouts via shouldScheduleAutoTileRelayout');
        assert(autoTileSrc.includes('_isWindowInActiveWorkspaceTree'), 'AutoTileService must distinguish active workspace trees from inactive ones');

        // GSettings caching and single clearances lookup outside per-monitor loop
        assert(autoTileSrc.includes('InsetGapSettingsReader'), 'AutoTileService must cache GSettings gap values via InsetGapSettingsReader');
        assert(
            autoTileSrc.includes('this._getMonitorLayoutInfo(monitorIndex, gaps, envClearances)') ||
            autoTileSrc.includes('this._getMonitorLayoutInfo(monitorIndex, effectiveGaps, envClearances)'),
            'AutoTileService must pass pre-fetched envClearances into per-monitor loop'
        );

        // Inactive tree pruning, windowManager map/first-frame tracking, and confirm timer cancellation
        assert(autoTileSrc.includes('removeLeaf(tree, id)'),
            'AutoTileService._untrackWindow must prune closed window IDs from every workspace tree');
        assert(autoTileSrc.includes("scope.connect(this._windowManager, 'map'"),
            'AutoTileService must watch windowManager map + first-frame for Wayland windows that launch maximized');
        assert(autoTileSrc.includes('_cancelConfirmTimer()'),
            'AutoTileService must cancel pending post-unmaximize confirm timers when disabled or destroyed');
    });
});

describe('bspLayout: split ratio resizing and equalization', () => {
    test('adjustSplitRatio grows and shrinks first vs second child consistently', () => {
        const tree = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createLeaf(1),
            createLeaf(2),
            DEFAULT_SPLIT_RATIO
        );

        // Positive delta on first child increases ratio and widens leaf 1
        const growFirst = adjustSplitRatio(tree, 1, SPLIT_ORIENTATIONS.HORIZONTAL, 0.05);
        assertEqual(growFirst.ratio, 0.55);
        const growFirstRects = computeBspRects(growFirst, AREA, 10);
        const baseRects = computeBspRects(tree, AREA, 10);
        assert(growFirstRects.get(1).width > baseRects.get(1).width);
        assert(growFirstRects.get(2).width < baseRects.get(2).width);

        // Negative delta on first child decreases ratio and narrows leaf 1
        const shrinkFirst = adjustSplitRatio(tree, 1, SPLIT_ORIENTATIONS.HORIZONTAL, -0.05);
        assertEqual(shrinkFirst.ratio, 0.45);
        const shrinkFirstRects = computeBspRects(shrinkFirst, AREA, 10);
        assert(shrinkFirstRects.get(1).width < baseRects.get(1).width);

        // Positive delta on second child decreases ratio so leaf 2 grows wider
        const growSecond = adjustSplitRatio(tree, 2, SPLIT_ORIENTATIONS.HORIZONTAL, 0.05);
        assertEqual(growSecond.ratio, 0.45);
        const growSecondRects = computeBspRects(growSecond, AREA, 10);
        assert(growSecondRects.get(2).width > baseRects.get(2).width);
        assert(growSecondRects.get(1).width < baseRects.get(1).width);

        // Negative delta on second child increases ratio so leaf 2 shrinks
        const shrinkSecond = adjustSplitRatio(tree, 2, SPLIT_ORIENTATIONS.HORIZONTAL, -0.05);
        assertEqual(shrinkSecond.ratio, 0.55);
        const shrinkSecondRects = computeBspRects(shrinkSecond, AREA, 10);
        assert(shrinkSecondRects.get(2).width < baseRects.get(2).width);

        // Vertical split grows and shrinks height symmetrically
        const vTree = createSplit(
            SPLIT_ORIENTATIONS.VERTICAL,
            createLeaf(1),
            createLeaf(2),
            DEFAULT_SPLIT_RATIO
        );
        assertEqual(adjustSplitRatio(vTree, 1, SPLIT_ORIENTATIONS.VERTICAL, 0.1).ratio, 0.6);
        assertEqual(adjustSplitRatio(vTree, 2, SPLIT_ORIENTATIONS.VERTICAL, 0.1).ratio, 0.4);
    });

    test('adjustSplitRatio walks up past opposite-orientation ancestors to the nearest matching split', () => {
        // Horizontal root: leaf 1 on left, vertical split (leaf 2 top, leaf 3 bottom) on right
        const tree = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createLeaf(1),
            createSplit(
                SPLIT_ORIENTATIONS.VERTICAL,
                createLeaf(2),
                createLeaf(3),
                0.5
            ),
            0.5
        );

        // Growing width of leaf 3 skips its immediate vertical parent and adjusts the horizontal root
        // Leaf 3 is in root.second, so positive delta decreases root.ratio (0.5 -> 0.45)
        const widerRight = adjustSplitRatio(tree, 3, SPLIT_ORIENTATIONS.HORIZONTAL, DEFAULT_SPLIT_RATIO_STEP);
        assertEqual(widerRight.ratio, 0.45);
        assertEqual(widerRight.second.ratio, 0.5);

        // Growing height of leaf 3 adjusts its immediate vertical parent (leaf 3 is second -> 0.5 -> 0.45)
        const tallerBottom = adjustSplitRatio(tree, 3, SPLIT_ORIENTATIONS.VERTICAL, DEFAULT_SPLIT_RATIO_STEP);
        assertEqual(tallerBottom.ratio, 0.5);
        assertEqual(tallerBottom.second.ratio, 0.45);

        // Nested same-orientation splits: only the nearest matching ancestor is adjusted
        const nestedH = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createLeaf(1),
            createSplit(
                SPLIT_ORIENTATIONS.HORIZONTAL,
                createLeaf(2),
                createLeaf(3),
                0.5
            ),
            0.5
        );
        const adjustedNested = adjustSplitRatio(nestedH, 2, SPLIT_ORIENTATIONS.HORIZONTAL, 0.1);
        assertEqual(adjustedNested.ratio, 0.5);
        assertEqual(adjustedNested.second.ratio, 0.6);
    });

    test('adjustSplitRatio clamps at MIN_SPLIT_RATIO (0.15) and MAX_SPLIT_RATIO (0.85)', () => {
        const tree = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createLeaf(1),
            createLeaf(2),
            0.8
        );

        const atMax = adjustSplitRatio(tree, 1, SPLIT_ORIENTATIONS.HORIZONTAL, 0.2);
        assertEqual(atMax.ratio, MAX_SPLIT_RATIO);

        // Growing again when already at MAX_SPLIT_RATIO is a no-op returning the original root
        const stillAtMax = adjustSplitRatio(atMax, 1, SPLIT_ORIENTATIONS.HORIZONTAL, 0.05);
        assertEqual(stillAtMax, atMax);

        const nearMin = createSplit(
            SPLIT_ORIENTATIONS.VERTICAL,
            createLeaf(1),
            createLeaf(2),
            0.2
        );
        const atMin = adjustSplitRatio(nearMin, 1, SPLIT_ORIENTATIONS.VERTICAL, -0.2);
        assertEqual(atMin.ratio, MIN_SPLIT_RATIO);

        const stillAtMin = adjustSplitRatio(atMin, 1, SPLIT_ORIENTATIONS.VERTICAL, -0.05);
        assertEqual(stillAtMin, atMin);
    });

    test('adjustSplitRatio returns original root unchanged on no-op cases and preserves immutability', () => {
        assertEqual(adjustSplitRatio(null, 1, SPLIT_ORIENTATIONS.HORIZONTAL, 0.05), null);

        const single = createLeaf(1);
        assertEqual(adjustSplitRatio(single, 1, SPLIT_ORIENTATIONS.HORIZONTAL, 0.05), single);

        const hOnly = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createLeaf(1),
            createLeaf(2),
            0.5
        );

        // Missing leaf
        assertEqual(adjustSplitRatio(hOnly, 99, SPLIT_ORIENTATIONS.HORIZONTAL, 0.05), hOnly);
        // No matching split orientation ancestor
        assertEqual(adjustSplitRatio(hOnly, 1, SPLIT_ORIENTATIONS.VERTICAL, 0.05), hOnly);
        // Zero or non-finite delta
        assertEqual(adjustSplitRatio(hOnly, 1, SPLIT_ORIENTATIONS.HORIZONTAL, 0), hOnly);
        assertEqual(adjustSplitRatio(hOnly, 1, SPLIT_ORIENTATIONS.HORIZONTAL, NaN), hOnly);
        // Invalid orientation
        assertEqual(adjustSplitRatio(hOnly, 1, 'diagonal', 0.05), hOnly);

        // Immutability check: original tree and nested subtrees must not be mutated
        const original = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createLeaf(1),
            createSplit(SPLIT_ORIENTATIONS.VERTICAL, createLeaf(2), createLeaf(3), 0.6),
            0.4
        );
        const updated = adjustSplitRatio(original, 2, SPLIT_ORIENTATIONS.VERTICAL, 0.1);
        assert(updated !== original);
        assert(updated.second !== original.second);
        assertEqual(original.ratio, 0.4);
        assertEqual(original.second.ratio, 0.6);
        assertEqual(updated.ratio, 0.4);
        assertEqual(updated.second.ratio, 0.7);
        // Untouched sibling subtree shares reference
        assertEqual(updated.first, original.first);
    });

    test('equalizeSplitRatios recursively resets all split ratios to 0.5 immutably', () => {
        assertEqual(equalizeSplitRatios(null), null);

        const single = createLeaf(1);
        assertEqual(equalizeSplitRatios(single), single);

        const uneven = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createSplit(SPLIT_ORIENTATIONS.VERTICAL, createLeaf(1), createLeaf(2), 0.75),
            createSplit(SPLIT_ORIENTATIONS.VERTICAL, createLeaf(3), createLeaf(4), 0.25),
            0.65
        );

        const equalized = equalizeSplitRatios(uneven);
        assert(equalized !== uneven);
        assertEqual(equalized.ratio, DEFAULT_SPLIT_RATIO);
        assertEqual(equalized.first.ratio, DEFAULT_SPLIT_RATIO);
        assertEqual(equalized.second.ratio, DEFAULT_SPLIT_RATIO);

        // Original tree remains untouched
        assertEqual(uneven.ratio, 0.65);
        assertEqual(uneven.first.ratio, 0.75);
        assertEqual(uneven.second.ratio, 0.25);

        // Equalizing an already-equalized tree returns the same root reference
        const alreadyEqual = equalizeSplitRatios(equalized);
        assertEqual(alreadyEqual, equalized);
    });

    test('schema, AutoTileService, and InsetKeybindingService wire split resize and equalize shortcuts', async () => {
        const schemaSrc = await readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml');
        const autoTileSrc = await readTextFile('extensions/inset/services/autoTileService.js');
        const keybindingSrc = await readTextFile('extensions/inset/services/insetKeybindingService.js');

        const expectedSchemaDefaults = [
            ['resize-grow-width', '&lt;Super&gt;&lt;Control&gt;&lt;Alt&gt;Right'],
            ['resize-shrink-width', '&lt;Super&gt;&lt;Control&gt;&lt;Alt&gt;Left'],
            ['resize-grow-height', '&lt;Super&gt;&lt;Control&gt;&lt;Alt&gt;Down'],
            ['resize-shrink-height', '&lt;Super&gt;&lt;Control&gt;&lt;Alt&gt;Up'],
            ['equalize-splits', '&lt;Super&gt;&lt;Alt&gt;e'],
        ];

        for (const [key, accel] of expectedSchemaDefaults) {
            assert(schemaSrc.includes(`name="${key}"`), `Schema must define key ${key}`);
            assert(schemaSrc.includes(`<default>['${accel}']</default>`), `Schema must define default ${accel} for ${key}`);
            assert(autoTileSrc.includes(`case '${key}':`), `AutoTileService.handleAction must handle ${key}`);
        }

        assert(autoTileSrc.includes('adjustSplitRatio('), 'AutoTileService must call adjustSplitRatio');
        assert(autoTileSrc.includes('equalizeSplitRatios('), 'AutoTileService must call equalizeSplitRatios');
        assert(keybindingSrc.includes('AUTO_TILE_KEYBINDING_KEYS'), 'InsetKeybindingService must register AUTO_TILE_KEYBINDING_KEYS');
        assert(keybindingSrc.includes('Main.wm.removeKeybinding'), 'InsetKeybindingService must unregister all keybindings on disable');
    });

    test('resolveBspDropTarget iterates Map directly without Array.from allocation and matches plain-object results', async () => {
        const bspLayoutSrc = await readTextFile('extensions/inset/logic/bspLayout.js');
        assert(
            !bspLayoutSrc.includes('Array.from(tileRects.entries())'),
            'resolveBspDropTarget must iterate Map directly without Array.from(tileRects.entries())'
        );
        assert(!/from\s+['"]gi:\/\//.test(bspLayoutSrc), 'bspLayout.js must not import gi://');
        assert(!/from\s+['"]\.\.\/services\//.test(bspLayoutSrc), 'bspLayout.js must not import ../services/');
        assert(!/from\s+['"]\.\.\/ui\//.test(bspLayoutSrc), 'bspLayout.js must not import ../ui/');

        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 3, {targetId: 2, innerRect: AREA, innerGap: 10});
        const rectMap = computeBspRects(tree, AREA, 10);
        const rectObj = Object.fromEntries(
            Array.from(rectMap.entries(), ([id, rect]) => [String(id), rect])
        );

        let entriesCalls = 0;
        const originalEntries = rectMap.entries.bind(rectMap);
        rectMap.entries = () => {
            entriesCalls += 1;
            return originalEntries();
        };

        const r2 = rectMap.get(2);
        const r3 = rectMap.get(3);

        const swapFromMap = resolveBspDropTarget(r2.x + r2.width / 2, r2.y + r2.height / 2, rectMap, 1, {innerGap: 10});
        const swapFromObj = resolveBspDropTarget(r2.x + r2.width / 2, r2.y + r2.height / 2, rectObj, '1', {innerGap: 10});
        assertEqual(swapFromMap.targetId, 2);
        assertEqual(swapFromMap.action, BSP_DROP_ACTIONS.SWAP);
        assertDeepEqual(swapFromMap.previewRect, swapFromObj.previewRect);

        const splitFromMap = resolveBspDropTarget(r3.x + 15, r3.y + r3.height / 2, rectMap, 1, {innerGap: 10});
        const splitFromObj = resolveBspDropTarget(r3.x + 15, r3.y + r3.height / 2, rectObj, '1', {innerGap: 10});
        assertEqual(splitFromMap.targetId, 3);
        assertEqual(splitFromMap.action, BSP_DROP_ACTIONS.SPLIT_LEFT);
        assertDeepEqual(splitFromMap.previewRect, splitFromObj.previewRect);

        assertEqual(entriesCalls, 0, 'resolveBspDropTarget must iterate Map via Symbol.iterator without calling entries()');
    });
});

describe('bspLayout: promote to primary and temporary zoom (monocle)', () => {
    test('getPrimaryLeafId returns the leftmost leaf across nested trees', () => {
        assertEqual(getPrimaryLeafId(null), null);
        assertEqual(getPrimaryLeafId(createLeaf(42)), 42);

        const nested = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createSplit(SPLIT_ORIENTATIONS.VERTICAL, createLeaf(10), createLeaf(20), 0.6),
            createSplit(SPLIT_ORIENTATIONS.VERTICAL, createLeaf(30), createLeaf(40), 0.4),
            0.55
        );
        assertEqual(getPrimaryLeafId(nested), 10);
    });

    test('promoteLeafToPrimary swaps target leaf with primary leaf immutably while preserving ratios and geometry', () => {
        const tree = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createLeaf(1),
            createSplit(SPLIT_ORIENTATIONS.VERTICAL, createLeaf(2), createLeaf(3), 0.65),
            0.4
        );

        const before = computeBspRects(tree, AREA, 10);
        const promoted = promoteLeafToPrimary(tree, 3);

        assert(promoted !== tree, 'promoteLeafToPrimary must return a new tree when swapping');
        assertEqual(getPrimaryLeafId(promoted), 3);
        assertDeepEqual(listLeafIds(promoted), [3, 2, 1]);

        // Split ratios and orientations remain intact
        assertEqual(promoted.ratio, 0.4);
        assertEqual(promoted.second.ratio, 0.65);
        assertEqual(promoted.orientation, SPLIT_ORIENTATIONS.HORIZONTAL);
        assertEqual(promoted.second.orientation, SPLIT_ORIENTATIONS.VERTICAL);

        // Original tree is not mutated
        assertEqual(getPrimaryLeafId(tree), 1);
        assertDeepEqual(listLeafIds(tree), [1, 2, 3]);

        // Geometry swaps cleanly between leaf 3 and leaf 1 while leaf 2 stays put
        const after = computeBspRects(promoted, AREA, 10);
        assertDeepEqual(after.get(3), before.get(1));
        assertDeepEqual(after.get(1), before.get(3));
        assertDeepEqual(after.get(2), before.get(2));
    });

    test('promoteLeafToPrimary returns root unchanged on no-op and edge cases', () => {
        assertEqual(promoteLeafToPrimary(null, 1), null);

        const single = createLeaf(1);
        assertEqual(promoteLeafToPrimary(single, 1), single);

        const tree = createSplit(
            SPLIT_ORIENTATIONS.HORIZONTAL,
            createLeaf(1),
            createLeaf(2),
            0.5
        );
        // Already primary leaf -> idempotent no-op
        assertEqual(promoteLeafToPrimary(tree, 1), tree);
        // Missing leaf or null/undefined ID -> unchanged
        assertEqual(promoteLeafToPrimary(tree, 99), tree);
        assertEqual(promoteLeafToPrimary(tree, null), tree);
        assertEqual(promoteLeafToPrimary(tree, undefined), tree);
    });

    test('computeBspRects expands zoomedLeafId to full padded innerRect without mutating the BSP tree', () => {
        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 3, {targetId: 2, innerRect: AREA, innerGap: 10});

        const normalRects = computeBspRects(tree, AREA, 10);
        const zoomedRects = computeBspRects(tree, AREA, 10, {zoomedLeafId: 3});

        // Zoomed leaf gets exact full padded work area
        assertDeepEqual(zoomedRects.get(3), AREA);
        // Underlying other leaves keep their BSP slots
        assertDeepEqual(zoomedRects.get(1), normalRects.get(1));
        assertDeepEqual(zoomedRects.get(2), normalRects.get(2));
        // Underlying tree structure is completely preserved
        assertDeepEqual(listLeafIds(tree), [1, 2, 3]);

        // Unzooming restores exact original BSP geometry
        const restoredRects = computeBspRects(tree, AREA, 10, {zoomedLeafId: null});
        assertDeepEqual(restoredRects.get(1), normalRects.get(1));
        assertDeepEqual(restoredRects.get(2), normalRects.get(2));
        assertDeepEqual(restoredRects.get(3), normalRects.get(3));

        // Missing zoomedLeafId is ignored cleanly
        const missingZoomRects = computeBspRects(tree, AREA, 10, {zoomedLeafId: 999});
        assertDeepEqual(missingZoomRects.get(1), normalRects.get(1));
        assertDeepEqual(missingZoomRects.get(2), normalRects.get(2));
        assertDeepEqual(missingZoomRects.get(3), normalRects.get(3));

        // Single-leaf tree with zoomedLeafId still fills AREA
        const single = createLeaf(7);
        assertDeepEqual(computeBspRects(single, AREA, 10, {zoomedLeafId: 7}).get(7), AREA);
    });

    test('resolveNextZoomedLeafId enforces all zoom auto-clear state transitions', () => {
        // No active zoom stays null
        assertEqual(resolveNextZoomedLeafId({
            currentZoomedId: null,
            prevLeafIds: [1, 2],
            nextLeafIds: [1, 2],
        }), null);

        // Unchanged leaf set keeps zoom active
        assertEqual(resolveNextZoomedLeafId({
            currentZoomedId: 2,
            prevLeafIds: [1, 2, 3],
            nextLeafIds: [1, 2, 3],
        }), 2);

        // Zoomed window closed, floated, or moved away clears zoom
        assertEqual(resolveNextZoomedLeafId({
            currentZoomedId: 2,
            prevLeafIds: [1, 2, 3],
            nextLeafIds: [1, 3],
        }), null);

        // New tiled window added to workspace/monitor clears zoom
        assertEqual(resolveNextZoomedLeafId({
            currentZoomedId: 2,
            prevLeafIds: [1, 2],
            nextLeafIds: [1, 2, 4],
        }), null);

        // Non-zoomed window closed while >= 2 windows remain keeps zoom
        assertEqual(resolveNextZoomedLeafId({
            currentZoomedId: 2,
            prevLeafIds: [1, 2, 3],
            nextLeafIds: [2, 3],
        }), 2);

        // Non-zoomed window closed leaving only 1 window clears zoom
        assertEqual(resolveNextZoomedLeafId({
            currentZoomedId: 2,
            prevLeafIds: [1, 2],
            nextLeafIds: [2],
        }), null);

        // Workspace emptied clears zoom
        assertEqual(resolveNextZoomedLeafId({
            currentZoomedId: 2,
            prevLeafIds: [1, 2],
            nextLeafIds: [],
        }), null);
    });

    test('schema, AutoTileService, InsetKeybindingService, and prefs wire toggle-zoom and promote-primary', async () => {
        const [schemaSrc, autoTileSrc, keybindingSrc, prefsSrc] = await Promise.all([
            readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml'),
            readTextFile('extensions/inset/services/autoTileService.js'),
            readTextFile('extensions/inset/services/insetKeybindingService.js'),
            readTextFile('tools/manager/ui/settings/insetSettingsPage.js'),
        ]);

        const expectedDefaults = [
            ['toggle-zoom', '&lt;Super&gt;&lt;Alt&gt;z'],
            ['promote-primary', '&lt;Super&gt;&lt;Alt&gt;p'],
        ];

        for (const [key, accel] of expectedDefaults) {
            assert(schemaSrc.includes(`<key name="${key}" type="as">`), `Schema must define key ${key}`);
            assert(schemaSrc.includes(`<default>['${accel}']</default>`), `Schema must define default ${accel} for ${key}`);
            assert(autoTileSrc.includes(`case '${key}':`), `AutoTileService.handleAction must handle ${key}`);
        }

        assert(autoTileSrc.includes('this._zoomedWindowIds = new Map()'), 'AutoTileService must track _zoomedWindowIds per ws:monitor');
        assert(autoTileSrc.includes('this._zoomedWindowIds.clear()'), 'AutoTileService must clear _zoomedWindowIds on cleanup/disable');
        assert(autoTileSrc.includes('toggleZoom()'), 'AutoTileService must implement toggleZoom()');
        assert(autoTileSrc.includes('promotePrimary()'), 'AutoTileService must implement promotePrimary()');
        assert(autoTileSrc.includes('promoteLeafToPrimary('), 'AutoTileService must call promoteLeafToPrimary()');
        assert(autoTileSrc.includes('resolveNextZoomedLeafId('), 'AutoTileService must reconcile zoom via resolveNextZoomedLeafId()');
        assert(autoTileSrc.includes('zoomedLeafId: nextZoomedId'), 'AutoTileService must pass zoomedLeafId to computeBspRects()');
        assert(autoTileSrc.includes('_clearZoomForWindowId('), 'AutoTileService must clear zoom when zoomed window closes or floats');
        assert(keybindingSrc.includes('AUTO_TILE_KEYBINDING_KEYS'), 'InsetKeybindingService must register AUTO_TILE_KEYBINDING_KEYS');
        assert(prefsSrc.includes('AUTO_TILE_SHORTCUTS'), 'insetSettingsPage.js must render shortcut rows for AUTO_TILE_SHORTCUTS');
    });
});
