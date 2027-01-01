/**
 * tests/dragSnapAndBspDrop.test.js
 *
 * Unit and contract tests for Nomon Inset:
 * - Three-column and two-thirds tiling geometry (standard, ultrawide, odd widths,
 *   fractional scaling, multi-monitor, zero-inset, and oversized gap clamping)
 * - Snap layout presets (`2x2`, `thirds`, `priority-center`), modifier matching,
 *   and preset zone hit-testing
 * - Edge/corner drag-snap hit-testing and manual drag target resolution
 * - Smart BSP drag-to-tile split/swap target resolution and tree transforms
 * - Move-grab filtering and architectural/schema/CSS contracts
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
    BSP_DROP_ACTIONS,
    SPLIT_ORIENTATIONS,
    applyBspDrop,
    computeBspRects,
    containsLeaf,
    createLeaf,
    insertLeaf,
    listLeafIds,
    resolveBspDropTarget,
} from '../extensions/inset/logic/bspLayout.js';
import {
    BspDragSessionCache,
    DEFAULT_CORNER_SIZE_PX,
    DEFAULT_EDGE_THRESHOLD_PX,
    ManualDragSessionCache,
    detectEdgeSnapSlot,
    findMonitorIndexAtPoint,
    getTileSlotLabel,
    resolveManualDragTarget,
} from '../extensions/inset/logic/dragSnapLogic.js';
import {
    DOCK_EDGES,
    TILE_KEYBINDING_KEYS,
    TILE_SLOTS,
    VALID_TILE_SLOTS,
    computePaddedRect,
    computeTiledRect,
    isValidTileSlot,
    splitSpanThirds,
} from '../extensions/inset/logic/insetGeometry.js';
import {
    DEFAULT_MODIFIER_MASKS,
    SNAP_LAYOUT_PRESETS,
    SNAP_OVERLAY_MODIFIERS,
    computePresetZones,
    hitTestPresetZone,
    isOverlayModifierActive,
    normalizeOverlayModifier,
    normalizePresetId,
} from '../extensions/inset/logic/snapLayoutPresets.js';
import {isWindowMoveGrab} from '../extensions/inset/services/insetWindowUtils.js';

function assertNoOverlapAndWithinBounds(rects, bounds, labelPrefix) {
    for (let i = 0; i < rects.length; i++) {
        const a = rects[i];
        assert(a.width > 0 && a.height > 0, `${labelPrefix}[${i}] must have positive size`);
        assert(a.x >= bounds.x, `${labelPrefix}[${i}] x=${a.x} must stay >= ${bounds.x}`);
        assert(a.y >= bounds.y, `${labelPrefix}[${i}] y=${a.y} must stay >= ${bounds.y}`);
        assert(
            a.x + a.width <= bounds.x + bounds.width,
            `${labelPrefix}[${i}] right edge overflows bounds`
        );
        assert(
            a.y + a.height <= bounds.y + bounds.height,
            `${labelPrefix}[${i}] bottom edge overflows bounds`
        );

        for (let j = i + 1; j < rects.length; j++) {
            const b = rects[j];
            const overlaps =
                a.x < b.x + b.width &&
                a.x + a.width > b.x &&
                a.y < b.y + b.height &&
                a.y + a.height > b.y;
            assert(!overlaps, `${labelPrefix}[${i}] and [${j}] must not overlap`);
        }
    }
}

describe('insetGeometry: three-column and two-thirds tiling slots', () => {
    const gaps = {
        topGap: 8,
        bottomGap: 8,
        sideGap: 8,
        innerGap: 10,
        respectIslandTopGap: true,
        islandTopClearance: 40,
        respectDockGap: false,
    };

    test('all five third and two-thirds slots are registered in TILE_SLOTS and TILE_KEYBINDING_KEYS', () => {
        const expectedSlots = [
            TILE_SLOTS.LEFT_THIRD,
            TILE_SLOTS.CENTER_THIRD,
            TILE_SLOTS.RIGHT_THIRD,
            TILE_SLOTS.LEFT_TWO_THIRDS,
            TILE_SLOTS.RIGHT_TWO_THIRDS,
        ];
        for (const slot of expectedSlots) {
            assert(isValidTileSlot(slot), `Expected ${slot} to be a valid tile slot`);
            assert(VALID_TILE_SLOTS.includes(slot), `Expected ${slot} in VALID_TILE_SLOTS`);
            assert(
                TILE_KEYBINDING_KEYS.some(entry => entry.slot === slot),
                `Expected keybinding entry for ${slot}`
            );
            assert(getTileSlotLabel(slot).length > 0, `Expected label for ${slot}`);
        }
    });

    test('splitSpanThirds distributes remainder pixels with zero overflow across all mod-3 widths', () => {
        for (const totalSpan of [100, 101, 102, 1904, 1905, 1906, 3424]) {
            const split = splitSpanThirds(12, totalSpan, 10);
            assertEqual(split.first.start, 12);
            assertEqual(split.second.start, split.first.start + split.first.size + split.gap);
            assertEqual(split.third.start, split.second.start + split.second.size + split.gap);
            assertEqual(
                split.first.size + split.gap + split.second.size + split.gap + split.third.size,
                totalSpan,
                `Total width must match exactly for span=${totalSpan}`
            );
            assertEqual(split.third.start + split.third.size, 12 + totalSpan);
        }
    });

    test('three-column and two-thirds slots align cleanly on ultrawide, odd-width, fractional-scaled, and multi-monitor work areas', () => {
        const cases = [
            {
                name: 'ultrawide-primary',
                workArea: {x: 0, y: 0, width: 3440, height: 1440},
                opts: {isPrimaryMonitor: true, detectedIslandClearance: 40, scaleFactor: 1},
            },
            {
                name: 'odd-width-fractional-1.25',
                workArea: {x: 0, y: 0, width: 1919, height: 1080},
                opts: {isPrimaryMonitor: true, detectedIslandClearance: 40, scaleFactor: 1.25},
            },
            {
                name: 'fractional-1.5-with-bottom-dock',
                workArea: {x: 0, y: 0, width: 2560, height: 1440},
                opts: {
                    isPrimaryMonitor: true,
                    detectedIslandClearance: 40,
                    dockEdge: DOCK_EDGES.BOTTOM,
                    detectedDockClearance: 64,
                    scaleFactor: 1.5,
                },
            },
            {
                name: 'secondary-negative-offset-monitor',
                workArea: {x: -1920, y: 120, width: 1920, height: 1080},
                opts: {isPrimaryMonitor: false, scaleFactor: 1},
            },
            {
                name: 'secondary-right-monitor-2x',
                workArea: {x: 1920, y: 0, width: 3840, height: 2160},
                opts: {isPrimaryMonitor: false, scaleFactor: 2},
            },
        ];

        for (const testCase of cases) {
            const inner = computePaddedRect(testCase.workArea, gaps, testCase.opts);
            const leftThird = computeTiledRect(testCase.workArea, TILE_SLOTS.LEFT_THIRD, gaps, testCase.opts);
            const centerThird = computeTiledRect(testCase.workArea, TILE_SLOTS.CENTER_THIRD, gaps, testCase.opts);
            const rightThird = computeTiledRect(testCase.workArea, TILE_SLOTS.RIGHT_THIRD, gaps, testCase.opts);
            const leftTwoThirds = computeTiledRect(testCase.workArea, TILE_SLOTS.LEFT_TWO_THIRDS, gaps, testCase.opts);
            const rightTwoThirds = computeTiledRect(testCase.workArea, TILE_SLOTS.RIGHT_TWO_THIRDS, gaps, testCase.opts);

            assertNoOverlapAndWithinBounds([leftThird, centerThird, rightThird], inner, `${testCase.name}-thirds`);
            assertNoOverlapAndWithinBounds([leftTwoThirds, rightThird], inner, `${testCase.name}-left23`);
            assertNoOverlapAndWithinBounds([leftThird, rightTwoThirds], inner, `${testCase.name}-right23`);

            const expectedGap = Math.round(gaps.innerGap * testCase.opts.scaleFactor);
            assertEqual(centerThird.x - (leftThird.x + leftThird.width), expectedGap, `${testCase.name} gap1`);
            assertEqual(rightThird.x - (centerThird.x + centerThird.width), expectedGap, `${testCase.name} gap2`);
            assertEqual(rightThird.x + rightThird.width, inner.x + inner.width, `${testCase.name} flush right`);

            assertEqual(leftTwoThirds.x, leftThird.x);
            assertEqual(rightThird.x - (leftTwoThirds.x + leftTwoThirds.width), expectedGap);
            assertEqual(rightTwoThirds.x, centerThird.x);
            assertEqual(rightTwoThirds.x - (leftThird.x + leftThird.width), expectedGap);
            assertEqual(rightTwoThirds.x + rightTwoThirds.width, inner.x + inner.width);
        }
    });

    test('three-column slots clamp gracefully on tiny work areas with oversized gaps', () => {
        const tiny = {x: 0, y: 0, width: 240, height: 200};
        const hugeGaps = {topGap: 80, bottomGap: 80, sideGap: 80, innerGap: 80};
        const left = computeTiledRect(tiny, TILE_SLOTS.LEFT_THIRD, hugeGaps);
        const center = computeTiledRect(tiny, TILE_SLOTS.CENTER_THIRD, hugeGaps);
        const right = computeTiledRect(tiny, TILE_SLOTS.RIGHT_THIRD, hugeGaps);

        assertNoOverlapAndWithinBounds([left, center, right], tiny, 'tiny-thirds');
    });
});

describe('snapLayoutPresets: presets, modifier matching, and zone hit-testing', () => {
    const workArea = {x: 0, y: 0, width: 1920, height: 1080};
    const gaps = {topGap: 8, bottomGap: 8, sideGap: 8, innerGap: 10, respectIslandTopGap: false};

    test('normalizePresetId and normalizeOverlayModifier sanitize invalid values', () => {
        assertEqual(normalizePresetId('2x2'), SNAP_LAYOUT_PRESETS.GRID_2X2);
        assertEqual(normalizePresetId('thirds'), SNAP_LAYOUT_PRESETS.THIRDS);
        assertEqual(normalizePresetId('priority-center'), SNAP_LAYOUT_PRESETS.PRIORITY_CENTER);
        assertEqual(normalizePresetId('unknown'), SNAP_LAYOUT_PRESETS.THIRDS);
        assertEqual(normalizePresetId(null), SNAP_LAYOUT_PRESETS.THIRDS);

        assertEqual(normalizeOverlayModifier('shift'), SNAP_OVERLAY_MODIFIERS.SHIFT);
        assertEqual(normalizeOverlayModifier('ctrl'), SNAP_OVERLAY_MODIFIERS.CTRL);
        assertEqual(normalizeOverlayModifier('alt'), SNAP_OVERLAY_MODIFIERS.ALT);
        assertEqual(normalizeOverlayModifier('super'), SNAP_OVERLAY_MODIFIERS.SUPER);
        assertEqual(normalizeOverlayModifier('invalid'), SNAP_OVERLAY_MODIFIERS.SHIFT);
    });

    test('isOverlayModifierActive matches configured modifier bitmasks accurately', () => {
        assertEqual(isOverlayModifierActive(0, 'shift', DEFAULT_MODIFIER_MASKS), false);
        assertEqual(isOverlayModifierActive(DEFAULT_MODIFIER_MASKS.SHIFT_MASK, 'shift', DEFAULT_MODIFIER_MASKS), true);
        assertEqual(isOverlayModifierActive(DEFAULT_MODIFIER_MASKS.CONTROL_MASK, 'shift', DEFAULT_MODIFIER_MASKS), false);
        assertEqual(isOverlayModifierActive(DEFAULT_MODIFIER_MASKS.CONTROL_MASK, 'ctrl', DEFAULT_MODIFIER_MASKS), true);
        assertEqual(isOverlayModifierActive(DEFAULT_MODIFIER_MASKS.MOD1_MASK, 'alt', DEFAULT_MODIFIER_MASKS), true);
        assertEqual(isOverlayModifierActive(DEFAULT_MODIFIER_MASKS.SUPER_MASK, 'super', DEFAULT_MODIFIER_MASKS), true);
        assertEqual(isOverlayModifierActive(DEFAULT_MODIFIER_MASKS.MOD4_MASK, 'super', DEFAULT_MODIFIER_MASKS), true);
    });

    test('computePresetZones produces exact non-overlapping zones for 2x2, thirds, and priority-center', () => {
        const inner = computePaddedRect(workArea, gaps);

        const zones2x2 = computePresetZones(workArea, SNAP_LAYOUT_PRESETS.GRID_2X2, gaps);
        assertEqual(zones2x2.length, 4);
        assertNoOverlapAndWithinBounds(zones2x2.map(z => z.rect), inner, 'preset-2x2');

        const zonesThirds = computePresetZones(workArea, SNAP_LAYOUT_PRESETS.THIRDS, gaps);
        assertEqual(zonesThirds.length, 3);
        assertNoOverlapAndWithinBounds(zonesThirds.map(z => z.rect), inner, 'preset-thirds');

        const zonesPriority = computePresetZones(workArea, SNAP_LAYOUT_PRESETS.PRIORITY_CENTER, gaps);
        assertEqual(zonesPriority.length, 3);
        assertNoOverlapAndWithinBounds(zonesPriority.map(z => z.rect), inner, 'preset-priority-center');

        const [left, center, right] = zonesPriority.map(z => z.rect);
        assertEqual(left.width, right.width, 'Priority-center side columns must be symmetric');
        assert(center.width >= left.width * 2 - 2, 'Priority-center middle column must be ~50% width');
        assertEqual(center.x - (left.x + left.width), 10);
        assertEqual(right.x - (center.x + center.width), 10);
        assertEqual(right.x + right.width, inner.x + inner.width);
    });

    test('hitTestPresetZone resolves direct hits, inner-gap fallback, and out-of-bounds null', () => {
        const zones = computePresetZones(workArea, SNAP_LAYOUT_PRESETS.THIRDS, gaps);
        const [left, center, right] = zones;

        assertEqual(hitTestPresetZone(left.rect.x + 20, left.rect.y + 20, zones)?.id, left.id);
        assertEqual(hitTestPresetZone(center.rect.x + 50, center.rect.y + 50, zones)?.id, center.id);
        assertEqual(hitTestPresetZone(right.rect.x + 50, right.rect.y + 50, zones)?.id, right.id);

        // Pointer in the 10px inner gap between left and center smoothly resolves to a neighbor
        const gapX = left.rect.x + left.rect.width + 2;
        const gapHit = hitTestPresetZone(gapX, left.rect.y + 100, zones);
        assert(gapHit && (gapHit.id === left.id || gapHit.id === center.id), 'Inner gap hit should resolve cleanly');

        // Pointer outside the preset outer margins returns null
        assertEqual(hitTestPresetZone(0, 0, zones), null);
        assertEqual(hitTestPresetZone(5000, 5000, zones), null);
    });
});

describe('dragSnapLogic: edge/corner hit-testing and manual drag resolution', () => {
    const workArea = {x: 0, y: 0, width: 1920, height: 1080};
    const gaps = {topGap: 8, bottomGap: 8, sideGap: 8, innerGap: 10, respectIslandTopGap: false};

    test('detectEdgeSnapSlot maps all 4 corners, 4 edges, interior, and outside bounds', () => {
        assertEqual(detectEdgeSnapSlot(5, 5, workArea), TILE_SLOTS.TOP_LEFT);
        assertEqual(detectEdgeSnapSlot(1915, 5, workArea), TILE_SLOTS.TOP_RIGHT);
        assertEqual(detectEdgeSnapSlot(5, 1075, workArea), TILE_SLOTS.BOTTOM_LEFT);
        assertEqual(detectEdgeSnapSlot(1915, 1075, workArea), TILE_SLOTS.BOTTOM_RIGHT);

        assertEqual(detectEdgeSnapSlot(5, 540, workArea), TILE_SLOTS.LEFT);
        assertEqual(detectEdgeSnapSlot(1915, 540, workArea), TILE_SLOTS.RIGHT);
        assertEqual(detectEdgeSnapSlot(960, 5, workArea), TILE_SLOTS.FILL);
        assertEqual(detectEdgeSnapSlot(960, 1075, workArea), TILE_SLOTS.BOTTOM);

        // Interior returns null
        assertEqual(detectEdgeSnapSlot(960, 540, workArea), null);
        // Outside bounds returns null
        assertEqual(detectEdgeSnapSlot(-1, 540, workArea), null);
        assertEqual(detectEdgeSnapSlot(1920, 540, workArea), null);
    });

    test('detectEdgeSnapSlot scales thresholds with fractional scaleFactor and handles multi-monitor offsets', () => {
        const secondMonitor = {x: 1920, y: 0, width: 2560, height: 1440};
        // At 1.5x scale, edge threshold is round(24 * 1.5) = 36px
        assertEqual(
            detectEdgeSnapSlot(1920 + 30, 720, secondMonitor, {scaleFactor: 1.5}),
            TILE_SLOTS.LEFT
        );
        assertEqual(
            detectEdgeSnapSlot(1920 + 30, 720, secondMonitor, {scaleFactor: 1}),
            null
        );
        assertEqual(
            detectEdgeSnapSlot(1920 + 2555, 40, secondMonitor, {scaleFactor: 1.5}),
            TILE_SLOTS.TOP_RIGHT
        );
        assertEqual(DEFAULT_EDGE_THRESHOLD_PX, 24);
        assertEqual(DEFAULT_CORNER_SIZE_PX, 120);
    });

    test('findMonitorIndexAtPoint resolves multi-monitor indices', () => {
        const monitors = [
            {x: 0, y: 0, width: 1920, height: 1080},
            {x: 1920, y: 0, width: 2560, height: 1440},
        ];
        assertEqual(findMonitorIndexAtPoint(500, 500, monitors), 0);
        assertEqual(findMonitorIndexAtPoint(2500, 700, monitors), 1);
        assertEqual(findMonitorIndexAtPoint(-10, 500, monitors), -1);
    });

    test('resolveManualDragTarget switches cleanly between edge-snap and modifier multi-zone overlay', () => {
        const edgeRes = resolveManualDragTarget({
            pointerX: 10,
            pointerY: 540,
            workArea,
            presetId: SNAP_LAYOUT_PRESETS.THIRDS,
            overlayActive: false,
            gaps,
        });
        assertEqual(edgeRes.mode, 'edge');
        assertEqual(edgeRes.slot, TILE_SLOTS.LEFT);
        assertDeepEqual(edgeRes.targetRect, computeTiledRect(workArea, TILE_SLOTS.LEFT, gaps));

        // Holding modifier in center of screen shows multi-zone overlay and highlights center third
        const overlayRes = resolveManualDragTarget({
            pointerX: 960,
            pointerY: 540,
            workArea,
            presetId: SNAP_LAYOUT_PRESETS.THIRDS,
            overlayActive: true,
            gaps,
        });
        assertEqual(overlayRes.mode, 'overlay');
        assertEqual(overlayRes.zones.length, 3);
        assertEqual(overlayRes.activeZone?.id, TILE_SLOTS.CENTER_THIRD);
        assertEqual(overlayRes.slot, TILE_SLOTS.CENTER_THIRD);
        assertDeepEqual(overlayRes.targetRect, computeTiledRect(workArea, TILE_SLOTS.CENTER_THIRD, gaps));

        // Releasing modifier in center of screen hides overlay and produces no target
        const releasedRes = resolveManualDragTarget({
            pointerX: 960,
            pointerY: 540,
            workArea,
            presetId: SNAP_LAYOUT_PRESETS.THIRDS,
            overlayActive: false,
            gaps,
        });
        assertEqual(releasedRes.mode, 'none');
        assertEqual(releasedRes.targetRect, null);
    });
});

describe('bspLayout: smart BSP drag-to-tile split and swap logic', () => {
    const AREA = {x: 12, y: 52, width: 1896, height: 952};

    test('resolveBspDropTarget distinguishes center swap vs 4 directional splits and ignores draggedId', () => {
        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        const rects = computeBspRects(tree, AREA, 10);
        const r1 = rects.get(1);
        const r2 = rects.get(2);

        // Hovering own tile (window 1) returns null
        assertEqual(resolveBspDropTarget(r1.x + r1.width / 2, r1.y + r1.height / 2, rects, 1, {innerGap: 10}), null);

        // Hovering center of tile 2 -> swap with full tile 2 preview
        const swap = resolveBspDropTarget(r2.x + r2.width / 2, r2.y + r2.height / 2, rects, 1, {innerGap: 10});
        assertEqual(swap.targetId, 2);
        assertEqual(swap.action, BSP_DROP_ACTIONS.SWAP);
        assertDeepEqual(swap.previewRect, r2);

        // Hovering left edge of tile 2 -> split-left
        const splitLeft = resolveBspDropTarget(r2.x + 20, r2.y + r2.height / 2, rects, 1, {innerGap: 10});
        assertEqual(splitLeft.action, BSP_DROP_ACTIONS.SPLIT_LEFT);
        assertEqual(splitLeft.previewRect.x, r2.x);
        assert(splitLeft.previewRect.width < r2.width);

        // Hovering right edge of tile 2 -> split-right
        const splitRight = resolveBspDropTarget(r2.x + r2.width - 20, r2.y + r2.height / 2, rects, 1, {innerGap: 10});
        assertEqual(splitRight.action, BSP_DROP_ACTIONS.SPLIT_RIGHT);
        assertEqual(splitRight.previewRect.x + splitRight.previewRect.width, r2.x + r2.width);
        assertEqual(splitRight.previewRect.x - (splitLeft.previewRect.x + splitLeft.previewRect.width), 10);

        // Hovering top edge of tile 2 -> split-top
        const splitTop = resolveBspDropTarget(r2.x + r2.width / 2, r2.y + 20, rects, 1, {innerGap: 10});
        assertEqual(splitTop.action, BSP_DROP_ACTIONS.SPLIT_TOP);
        assertEqual(splitTop.previewRect.y, r2.y);

        // Hovering bottom edge of tile 2 -> split-bottom
        const splitBottom = resolveBspDropTarget(r2.x + r2.width / 2, r2.y + r2.height - 20, rects, 1, {innerGap: 10});
        assertEqual(splitBottom.action, BSP_DROP_ACTIONS.SPLIT_BOTTOM);
        assertEqual(splitBottom.previewRect.y + splitBottom.previewRect.height, r2.y + r2.height);
        assertEqual(splitBottom.previewRect.y - (splitTop.previewRect.y + splitTop.previewRect.height), 10);
    });

    test('applyBspDrop swaps leaves and splits directionally while preserving all BSP invariants', () => {
        let tree = insertLeaf(null, 1, {innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 2, {targetId: 1, innerRect: AREA, innerGap: 10});
        tree = insertLeaf(tree, 3, {targetId: 2, innerRect: AREA, innerGap: 10});

        // Swap 1 and 3 in place
        const swapped = applyBspDrop(tree, 1, {targetId: 3, action: BSP_DROP_ACTIONS.SWAP}, {innerRect: AREA, innerGap: 10});
        assertDeepEqual(listLeafIds(swapped), [3, 2, 1]);

        // Split-top: move leaf 1 above leaf 2
        const splitTop = applyBspDrop(tree, 1, {targetId: 2, action: BSP_DROP_ACTIONS.SPLIT_TOP}, {innerRect: AREA, innerGap: 10});
        const splitTopRects = computeBspRects(splitTop, AREA, 10);
        assertEqual(splitTopRects.size, 3);
        assert(splitTopRects.get(1).y < splitTopRects.get(2).y, 'Leaf 1 must be above leaf 2 after split-top');
        assertNoOverlapAndWithinBounds(Array.from(splitTopRects.values()), AREA, 'bsp-split-top');

        // Split-left: insert an external/floating window 4 to the left of leaf 1
        const splitLeft = applyBspDrop(tree, 4, {targetId: 1, action: BSP_DROP_ACTIONS.SPLIT_LEFT}, {innerRect: AREA, innerGap: 10});
        const splitLeftRects = computeBspRects(splitLeft, AREA, 10);
        assertEqual(splitLeftRects.size, 4);
        assert(splitLeftRects.get(4).x < splitLeftRects.get(1).x, 'External leaf 4 must be left of leaf 1');
        assertNoOverlapAndWithinBounds(Array.from(splitLeftRects.values()), AREA, 'bsp-split-left-external');

        // External swap safely inserts without losing target leaf
        const externalSwap = applyBspDrop(tree, 5, {targetId: 2, action: BSP_DROP_ACTIONS.SWAP}, {innerRect: AREA, innerGap: 10});
        assert(containsLeaf(externalSwap, 2) && containsLeaf(externalSwap, 5), 'External swap must retain both leaves');

        // Drop onto empty tree creates a single leaf
        const emptyDrop = applyBspDrop(null, 9, null, {innerRect: AREA, innerGap: 10});
        assertDeepEqual(emptyDrop, createLeaf(9));
        assertEqual(SPLIT_ORIENTATIONS.HORIZONTAL, 'horizontal');
    });
});

describe('Inset Drag-Snap & BSP Drop: move-grab filtering and architectural contracts', () => {
    test('isWindowMoveGrab accepts move grabs and rejects resize/non-window grabs', () => {
        const MockGrabOp = {
            NONE: 0,
            MOVING: 1,
            MOVING_UNCONSTRAINED: 2,
            KEYBOARD_MOVING: 3,
            RESIZING_E: 10,
            RESIZING_SE: 11,
            COMPOSITOR: 20,
            WAYLAND_POPUP: 21,
        };
        assertEqual(isWindowMoveGrab(MockGrabOp.MOVING, MockGrabOp), true);
        assertEqual(isWindowMoveGrab(MockGrabOp.MOVING_UNCONSTRAINED, MockGrabOp), true);
        assertEqual(isWindowMoveGrab(MockGrabOp.KEYBOARD_MOVING, MockGrabOp), true);
        assertEqual(isWindowMoveGrab(MockGrabOp.RESIZING_E, MockGrabOp), false);
        assertEqual(isWindowMoveGrab(MockGrabOp.RESIZING_SE, MockGrabOp), false);
        assertEqual(isWindowMoveGrab(MockGrabOp.NONE, MockGrabOp), false);
        assertEqual(isWindowMoveGrab(MockGrabOp.COMPOSITOR, MockGrabOp), false);
        assertEqual(isWindowMoveGrab(MockGrabOp.WAYLAND_POPUP, MockGrabOp), false);
    });

    test('schema, stylesheet, UI overlays, services, and prefs uphold Nomon architecture contracts', async () => {
        const [
            schemaSrc,
            cssSrc,
            previewSrc,
            zoneSrc,
            windowServiceSrc,
            autoTileSrc,
            prefsSrc,
            extSrc,
        ] = await Promise.all([
            readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml'),
            readTextFile('extensions/inset/stylesheet.css'),
            readTextFile('extensions/inset/ui/snapPreviewOverlay.js'),
            readTextFile('extensions/inset/ui/snapZoneOverlay.js'),
            readTextFile('extensions/inset/services/windowInsetService.js'),
            readTextFile('extensions/inset/services/autoTileService.js'),
            readTextFile('tools/manager/ui/settings/insetSettingsPage.js'),
            readTextFile('extensions/inset/extension.js'),
        ]);

        for (const key of [
            'drag-snap-enabled',
            'snap-layout-preset',
            'snap-overlay-modifier',
            'tile-left-third',
            'tile-center-third',
            'tile-right-third',
            'tile-left-two-thirds',
            'tile-right-two-thirds',
        ]) {
            assert(schemaSrc.includes(`name="${key}"`), `Schema must define ${key}`);
        }

        assert(cssSrc.includes('.nomon-inset-snap-preview'), 'Stylesheet must scope snap preview class');
        assert(cssSrc.includes('.nomon-inset-zone-tile-active'), 'Stylesheet must scope active zone class');

        for (const [name, src] of [['snapPreviewOverlay.js', previewSrc], ['snapZoneOverlay.js', zoneSrc]]) {
            assert(!/from\s+['"]\.\.\/services\//.test(src), `${name} must not import from services/`);
            assert(src.includes('affectsStruts: false'), `${name} must document/preserve affectsStruts: false`);
            assert(src.includes('addCleanup'), `${name} must register ResourceTracker cleanup`);
            assert(src.includes('reactive: false'), `${name} must remain non-reactive during window grabs`);
        }

        assert(!/from\s+['"]\.\.\/ui\//.test(windowServiceSrc), 'windowInsetService.js must not import from ui/');
        assert(!/from\s+['"]\.\.\/ui\//.test(autoTileSrc), 'autoTileService.js must not import from ui/');
        assert(extSrc.includes('SnapPreviewOverlay') && extSrc.includes('SnapZoneOverlay'), 'extension.js must wire overlays');
        assert(prefsSrc.includes('drag-snap-enabled') && prefsSrc.includes('snap-layout-preset') && prefsSrc.includes('snap-overlay-modifier'),
            'insetSettingsPage.js must expose all drag-snap settings');
    });

    test('BspDragSessionCache short-circuits steady pointers, caches per-monitor/tree rects, invalidates on tree change, and cleans up on restart', () => {
        const gaps = {topGap: 8, bottomGap: 8, sideGap: 8, innerGap: 10};
        const area0 = {x: 12, y: 52, width: 1896, height: 952};
        const area1 = {x: 1932, y: 12, width: 2536, height: 1416};

        let tree0 = insertLeaf(null, 1, {innerRect: area0, innerGap: 10});
        tree0 = insertLeaf(tree0, 2, {targetId: 1, innerRect: area0, innerGap: 10});
        const tree1 = insertLeaf(null, 3, {innerRect: area1, innerGap: 10});

        let envCalls = 0;
        let layoutCalls = 0;
        let bspRectCalls = 0;
        let previewCalls = 0;

        let session = new BspDragSessionCache();
        const runTick = (px, py, wsIndex, monitorIndex, tree) => {
            session.syncContext(gaps, () => {
                envCalls += 1;
                return {};
            });
            if (session.shouldSkipPoll(px, py, wsIndex, monitorIndex, tree))
                return;
            const layoutInfo = session.getOrComputeLayoutInfo(monitorIndex, Boolean(tree), () => {
                layoutCalls += 1;
                return {innerRect: monitorIndex === 0 ? area0 : area1, innerGap: 10};
            });
            const key = `${wsIndex}:${monitorIndex}`;
            const rects = session.getOrComputeBspRects(key, tree, layoutInfo, () => {
                bspRectCalls += 1;
                return computeBspRects(tree, layoutInfo.innerRect, layoutInfo.innerGap);
            });
            const target = resolveBspDropTarget(px, py, rects, 1, {innerGap: layoutInfo.innerGap});
            if (target && session.shouldEmitPreview(target.previewRect, {label: target.label, variant: target.action === BSP_DROP_ACTIONS.SWAP ? 'swap' : 'default'}))
                previewCalls += 1;
            else if (!target && session.shouldEmitPreview(null))
                previewCalls += 1;
        };

        // First tick computes layout, rects, and emits preview
        runTick(1400, 500, 0, 0, tree0);
        assertEqual(envCalls, 1);
        assertEqual(layoutCalls, 1);
        assertEqual(bspRectCalls, 1);
        assertEqual(previewCalls, 1);

        // Steady pointer on subsequent ticks short-circuits completely
        runTick(1400, 500, 0, 0, tree0);
        runTick(1400, 500, 0, 0, tree0);
        assertEqual(envCalls, 1);
        assertEqual(layoutCalls, 1);
        assertEqual(bspRectCalls, 1);
        assertEqual(previewCalls, 1);

        // Pointer moves within same tile center -> reuses cached layout and rects, does not re-emit identical preview
        runTick(1420, 510, 0, 0, tree0);
        assertEqual(layoutCalls, 1);
        assertEqual(bspRectCalls, 1);
        assertEqual(previewCalls, 1);

        // Monitor switch to monitor 1 -> computes monitor 1 once; moving back to monitor 0 reuses cache
        runTick(2500, 600, 0, 1, tree1);
        assertEqual(layoutCalls, 2);
        assertEqual(bspRectCalls, 2);
        assertEqual(previewCalls, 2);

        runTick(1400, 500, 0, 0, tree0);
        assertEqual(layoutCalls, 2);
        assertEqual(bspRectCalls, 2);
        assertEqual(previewCalls, 3);

        // Tree update on same monitor invalidates cached rects and steady-pointer guard
        const updatedTree0 = insertLeaf(tree0, 4, {targetId: 2, innerRect: area0, innerGap: 10});
        runTick(1400, 500, 0, 0, updatedTree0);
        assertEqual(layoutCalls, 2);
        assertEqual(bspRectCalls, 3);

        // Restarting drag creates a fresh session with empty caches
        session.reset();
        session = new BspDragSessionCache();
        runTick(1400, 500, 0, 0, updatedTree0);
        assertEqual(envCalls, 2);
        assertEqual(layoutCalls, 3);
        assertEqual(bspRectCalls, 4);
    });

    test('ManualDragSessionCache short-circuits steady pointers, caches per-monitor zones across movement and modifier toggles, and cleans up on restart', () => {
        const gaps = {topGap: 8, bottomGap: 8, sideGap: 8, innerGap: 10, respectIslandTopGap: false};
        const workAreas = [
            {x: 0, y: 0, width: 1920, height: 1080},
            {x: 1920, y: 0, width: 2560, height: 1440},
        ];

        let envCalls = 0;
        let ctxCalls = 0;
        let zoneComputeCalls = 0;
        let snapPreviewCalls = 0;
        let zoneOverlayCalls = 0;

        let session = new ManualDragSessionCache();
        const runTick = (px, py, modState) => {
            session.syncContext(gaps, SNAP_LAYOUT_PRESETS.THIRDS, 'shift', () => {
                envCalls += 1;
                return {};
            });
            if (session.shouldSkipPoll(px, py, modState))
                return null;

            const monitorIndex = findMonitorIndexAtPoint(px, py, workAreas);
            const monitorData = session.getOrComputeMonitorData(monitorIndex, () => {
                ctxCalls += 1;
                return {
                    ctx: {workArea: workAreas[monitorIndex], monitorBounds: workAreas[monitorIndex]},
                    geometryOptions: {isPrimaryMonitor: monitorIndex === 0, scaleFactor: 1},
                };
            });

            const overlayActive = isOverlayModifierActive(modState, 'shift', DEFAULT_MODIFIER_MASKS);
            const cachedZones = overlayActive
                ? session.getOrComputePresetZones(monitorData, () => {
                    zoneComputeCalls += 1;
                    return computePresetZones(monitorData.ctx.workArea, SNAP_LAYOUT_PRESETS.THIRDS, gaps, monitorData.geometryOptions);
                })
                : null;
            const target = resolveManualDragTarget({
                pointerX: px,
                pointerY: py,
                workArea: monitorData.ctx.workArea,
                monitorBounds: monitorData.ctx.monitorBounds,
                presetId: SNAP_LAYOUT_PRESETS.THIRDS,
                overlayActive,
                gaps,
                geometryOptions: monitorData.geometryOptions,
                zones: cachedZones,
            });

            if (target.mode === 'overlay') {
                if (session.shouldEmitSnapPreview(null))
                    snapPreviewCalls += 1;
                if (session.shouldEmitZoneOverlay(target.zones, target.activeZone?.id ?? null))
                    zoneOverlayCalls += 1;
            } else if (target.mode === 'edge' && target.targetRect) {
                if (session.shouldEmitZoneOverlay(null))
                    zoneOverlayCalls += 1;
                if (session.shouldEmitSnapPreview(target.targetRect, {label: target.label, variant: 'default'}))
                    snapPreviewCalls += 1;
            } else {
                if (session.shouldEmitSnapPreview(null))
                    snapPreviewCalls += 1;
                if (session.shouldEmitZoneOverlay(null))
                    zoneOverlayCalls += 1;
            }
            return target;
        };

        const shiftMask = DEFAULT_MODIFIER_MASKS.SHIFT_MASK;

        // First tick with Shift held on monitor 0 computes context and preset zones once
        const first = runTick(960, 540, shiftMask);
        assertEqual(first.mode, 'overlay');
        assertEqual(first.activeZone?.id, TILE_SLOTS.CENTER_THIRD);
        assertEqual(envCalls, 1);
        assertEqual(ctxCalls, 1);
        assertEqual(zoneComputeCalls, 1);
        assertEqual(zoneOverlayCalls, 1);
        assertEqual(snapPreviewCalls, 0);

        // Steady pointer + modifier short-circuits completely
        runTick(960, 540, shiftMask);
        runTick(960, 540, shiftMask);
        assertEqual(ctxCalls, 1);
        assertEqual(zoneComputeCalls, 1);
        assertEqual(zoneOverlayCalls, 1);

        // Pointer moves within same center zone -> no recompute and no redundant overlay callback
        runTick(980, 560, shiftMask);
        assertEqual(ctxCalls, 1);
        assertEqual(zoneComputeCalls, 1);
        assertEqual(zoneOverlayCalls, 1);

        // Pointer moves to left zone on same monitor -> reuses cached zones, updates overlay once
        const movedLeft = runTick(200, 540, shiftMask);
        assertEqual(movedLeft.activeZone?.id, TILE_SLOTS.LEFT_THIRD);
        assertEqual(ctxCalls, 1);
        assertEqual(zoneComputeCalls, 1);
        assertEqual(zoneOverlayCalls, 2);

        // Modifier released -> hides zone overlay; pressing modifier again reuses cached zones
        runTick(200, 540, 0);
        assertEqual(zoneOverlayCalls, 3);
        runTick(200, 540, shiftMask);
        assertEqual(zoneComputeCalls, 1);
        assertEqual(zoneOverlayCalls, 4);

        // Switch to monitor 1 -> computes monitor 1 context and zones once
        const mon1 = runTick(3200, 700, shiftMask);
        assertEqual(mon1.mode, 'overlay');
        assertEqual(ctxCalls, 2);
        assertEqual(zoneComputeCalls, 2);
        assertEqual(zoneOverlayCalls, 5);

        // Edge snap on monitor 0 without modifier -> hides overlay once, shows snap preview once
        runTick(5, 540, 0);
        assertEqual(ctxCalls, 2);
        assertEqual(zoneOverlayCalls, 6);
        assertEqual(snapPreviewCalls, 1);
        // Moving along left edge within same slot does not re-emit preview
        runTick(6, 560, 0);
        assertEqual(snapPreviewCalls, 1);

        // Restart drag clears cache so fresh session recomputes
        session.reset();
        session = new ManualDragSessionCache();
        runTick(960, 540, shiftMask);
        assertEqual(envCalls, 2);
        assertEqual(ctxCalls, 3);
        assertEqual(zoneComputeCalls, 3);
    });

    test('services wire drag-session caching and overlays guard redundant label writes and stacking updates', async () => {
        const [
            autoTileSrc,
            windowServiceSrc,
            previewSrc,
            zoneSrc,
            dragLogicSrc,
        ] = await Promise.all([
            readTextFile('extensions/inset/services/autoTileService.js'),
            readTextFile('extensions/inset/services/windowInsetService.js'),
            readTextFile('extensions/inset/ui/snapPreviewOverlay.js'),
            readTextFile('extensions/inset/ui/snapZoneOverlay.js'),
            readTextFile('extensions/inset/logic/dragSnapLogic.js'),
        ]);

        // Pure logic contract
        assert(!/from\s+['"]gi:\/\//.test(dragLogicSrc), 'dragSnapLogic.js must not import gi://');
        assert(!/from\s+['"]\.\.\/services\//.test(dragLogicSrc), 'dragSnapLogic.js must not import ../services/');
        assert(!/from\s+['"]\.\.\/ui\//.test(dragLogicSrc), 'dragSnapLogic.js must not import ../ui/');

        // AutoTileService session caching and equality guard
        assert(autoTileSrc.includes('new BspDragSessionCache()'), 'AutoTileService must create BspDragSessionCache on drag start');
        assert(autoTileSrc.includes('session.shouldSkipPoll('), 'AutoTileService._pollBspDrag must short-circuit unchanged polls');
        assert(autoTileSrc.includes('session.getOrComputeLayoutInfo('), 'AutoTileService._pollBspDrag must cache layoutInfo per monitor');
        assert(autoTileSrc.includes('session.getOrComputeBspRects('), 'AutoTileService._pollBspDrag must cache computeBspRects per (key, tree)');
        assert(autoTileSrc.includes('resolveBspDropTarget'), 'AutoTileService must import and call resolveBspDropTarget');

        // WindowInsetService session caching and equality guard
        assert(windowServiceSrc.includes('new ManualDragSessionCache()'), 'WindowInsetService must create ManualDragSessionCache on drag start');
        assert(windowServiceSrc.includes('session.shouldSkipPoll('), 'WindowInsetService._pollDragSnap must short-circuit unchanged polls');
        assert(windowServiceSrc.includes('session.getOrComputeMonitorData('), 'WindowInsetService._pollDragSnap must cache per-monitor context');
        assert(windowServiceSrc.includes('session.getOrComputePresetZones('), 'WindowInsetService._pollDragSnap must cache computePresetZones per monitor');

        // SnapPreviewOverlay label diffing and stacking guard
        assert(previewSrc.includes('this._lastLabelText'), 'SnapPreviewOverlay must track _lastLabelText');
        assert(previewSrc.includes('text !== this._lastLabelText'), 'SnapPreviewOverlay.show must update label only when text changes');
        assert(
            previewSrc.includes('!this._visible || uiGroup.get_last_child?.() !== actor'),
            'SnapPreviewOverlay.show must skip set_child_above_sibling when already visible and top-most'
        );

        // SnapZoneOverlay stacking guard
        assert(
            zoneSrc.includes('!this._visible || uiGroup.get_last_child?.() !== container'),
            'SnapZoneOverlay.show must skip set_child_above_sibling when already visible and top-most'
        );
    });

    test('SnapPreviewOverlay and SnapZoneOverlay honor reduced motion and preserve positive opacity on rapid re-entry', async () => {
        const [{ResourceTracker}, {SnapPreviewOverlay}, {SnapZoneOverlay}] = await Promise.all([
            import('../shared/lifecycle.js'),
            import('../extensions/inset/ui/snapPreviewOverlay.js'),
            import('../extensions/inset/ui/snapZoneOverlay.js'),
        ]);

        const createMockActor = () => {
            const easeCalls = [];
            let parent = null;
            return {
                visible: false,
                opacity: 0,
                style_class: '',
                text: '',
                easeCalls,
                get_parent: () => parent,
                _setParent: p => { parent = p; },
                set_position() {},
                set_size() {},
                add_child(child) { child._setParent?.(this); },
                remove_child(child) { child._setParent?.(null); },
                remove_all_transitions() {},
                ease(opts) { easeCalls.push(opts); },
                destroy() {},
            };
        };

        const createMockUiGroup = () => {
            const children = [];
            return {
                add_child(c) { children.push(c); c._setParent?.(this); },
                remove_child(c) {
                    const i = children.indexOf(c);
                    if (i >= 0) children.splice(i, 1);
                    c._setParent?.(null);
                },
                get_last_child: () => children[children.length - 1] ?? null,
                set_child_above_sibling() {},
            };
        };

        // 1. SnapPreviewOverlay: rapid re-entry preserves positive opacity
        const tracker1 = new ResourceTracker();
        const previewActor = createMockActor();
        const previewLabel = createMockActor();
        const previewOverlay = new SnapPreviewOverlay(tracker1, {
            uiGroup: createMockUiGroup(),
            animationsEnabled: () => true,
            createActor: () => ({actor: previewActor, label: previewLabel}),
        });

        previewOverlay.show({x: 0, y: 0, width: 960, height: 1080}, {label: 'Left Half'});
        assertEqual(previewActor.visible, true);
        assertEqual(previewActor.opacity, 0, 'initial show starts from opacity 0');
        assertEqual(previewActor.easeCalls.length, 1);

        // Simulate mid-fade-out (visible=true, opacity=170) then rapid show() re-entry
        previewActor.opacity = 170;
        previewOverlay.hide();
        assertEqual(previewActor.easeCalls.length, 2);
        previewOverlay.show({x: 960, y: 0, width: 960, height: 1080}, {label: 'Right Half'});
        assertEqual(previewActor.opacity, 170, 'rapid re-entry must preserve positive opacity instead of resetting to 0');
        assertEqual(previewActor.easeCalls.length, 3);
        assertEqual(previewActor.easeCalls[2].opacity, 255);
        tracker1.dispose();

        // 2. SnapPreviewOverlay: reduced motion skips .ease() on show and hide
        const tracker2 = new ResourceTracker();
        const rmPreviewActor = createMockActor();
        const rmPreview = new SnapPreviewOverlay(tracker2, {
            uiGroup: createMockUiGroup(),
            animationsEnabled: () => false,
            createActor: () => ({actor: rmPreviewActor, label: createMockActor()}),
        });
        rmPreview.show({x: 0, y: 0, width: 960, height: 1080});
        assertEqual(rmPreviewActor.visible, true);
        assertEqual(rmPreviewActor.opacity, 255);
        assertEqual(rmPreviewActor.easeCalls.length, 0, 'SnapPreviewOverlay.show() must skip .ease() under reduced motion');
        rmPreview.hide();
        assertEqual(rmPreviewActor.visible, false);
        assertEqual(rmPreviewActor.opacity, 0);
        assertEqual(rmPreviewActor.easeCalls.length, 0, 'SnapPreviewOverlay.hide() must skip .ease() under reduced motion');
        tracker2.dispose();

        // 3. SnapZoneOverlay: rapid re-entry preserves positive opacity
        const sampleZones = [
            {id: 'left', label: 'Left', rect: {x: 0, y: 0, width: 960, height: 1080}},
            {id: 'right', label: 'Right', rect: {x: 960, y: 0, width: 960, height: 1080}},
        ];
        const tracker3 = new ResourceTracker();
        const zoneContainer = createMockActor();
        const zoneOverlay = new SnapZoneOverlay(tracker3, {
            uiGroup: createMockUiGroup(),
            animationsEnabled: () => true,
            createContainer: () => zoneContainer,
            createTile: () => ({actor: createMockActor(), label: createMockActor()}),
        });

        zoneOverlay.show(sampleZones, 'left');
        assertEqual(zoneContainer.visible, true);
        assertEqual(zoneContainer.opacity, 0);
        assertEqual(zoneContainer.easeCalls.length, 1);

        zoneContainer.opacity = 160;
        zoneOverlay.hide();
        assertEqual(zoneContainer.easeCalls.length, 2);
        zoneOverlay.show(sampleZones, 'right');
        assertEqual(zoneContainer.opacity, 160, 'SnapZoneOverlay rapid re-entry must preserve positive opacity');
        assertEqual(zoneContainer.easeCalls.length, 3);
        assertEqual(zoneContainer.easeCalls[2].opacity, 255);
        tracker3.dispose();

        // 4. SnapZoneOverlay: reduced motion skips .ease() on show and hide
        const tracker4 = new ResourceTracker();
        const rmZoneContainer = createMockActor();
        const rmZone = new SnapZoneOverlay(tracker4, {
            uiGroup: createMockUiGroup(),
            animationsEnabled: () => false,
            createContainer: () => rmZoneContainer,
            createTile: () => ({actor: createMockActor(), label: createMockActor()}),
        });
        rmZone.show(sampleZones, 'left');
        assertEqual(rmZoneContainer.visible, true);
        assertEqual(rmZoneContainer.opacity, 255);
        assertEqual(rmZoneContainer.easeCalls.length, 0, 'SnapZoneOverlay.show() must skip .ease() under reduced motion');
        rmZone.hide();
        assertEqual(rmZoneContainer.visible, false);
        assertEqual(rmZoneContainer.opacity, 0);
        assertEqual(rmZoneContainer.easeCalls.length, 0, 'SnapZoneOverlay.hide() must skip .ease() under reduced motion');
        tracker4.dispose();
    });
});
