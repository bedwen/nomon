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
    SPLIT_ORIENTATIONS,
    SWAP_DIRECTIONS,
    chooseSplitOrientation,
    computeBspRects,
    containsLeaf,
    createLeaf,
    findNeighborLeaf,
    insertLeaf,
    listLeafIds,
    reconcileTree,
    removeLeaf,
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
        assertEqual(AUTO_TILE_KEYBINDING_KEYS.length, 7);
        const keys = AUTO_TILE_KEYBINDING_KEYS.map(entry => entry.key);
        assert(keys.includes('toggle-auto-tile'));
        assert(keys.includes('toggle-floating'));
        assert(keys.includes('rotate-split'));
        assert(keys.includes('swap-left'));
        assert(keys.includes('swap-right'));
        assert(keys.includes('swap-up'));
        assert(keys.includes('swap-down'));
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
        assert(autoTileSrc.includes('_cachedGaps'), 'AutoTileService must cache GSettings gap values');
        assert(autoTileSrc.includes('this._getMonitorLayoutInfo(monitorIndex, gaps, envClearances)'),
            'AutoTileService must pass pre-fetched envClearances into per-monitor loop');
    });
});
