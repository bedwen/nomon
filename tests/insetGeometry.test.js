/**
 * tests/insetGeometry.test.js
 *
 * Unit tests for extensions/inset/logic/insetGeometry.js covering padded
 * maximize, gap-aware half/quarter/fill tiling, multi-monitor offsets,
 * zero/oversized gap clamping, Nomon Island clearance, fractional-scale
 * tolerance matching, and window eligibility filtering.
 */

import Gtk from 'gi://Gtk?version=4.0';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';

import {
    DEFAULT_FOCUS_BORDER_COLOR,
    DEFAULT_FOCUS_BORDER_WIDTH,
    FLOATING_FOCUS_BORDER_RADIUS,
    MAXIMIZED_FOCUS_BORDER_RADIUS,
    MAX_FOCUS_BORDER_WIDTH,
    MIN_FOCUS_BORDER_WIDTH,
    TILED_FOCUS_BORDER_RADIUS,
    buildFocusBorderStyle,
    clampFocusBorderWidth,
    computeFocusBorderGeometry,
    computeFocusBorderState,
    hexToRgba,
    isFocusBorderEligible,
    normalizeFocusBorderColor,
    resolveFocusBorderCornerRadius,
    rgbToHex,
} from '../extensions/inset/logic/focusBorderLogic.js';
import {
    DEFAULT_ISLAND_CLEARANCE_PX,
    DEFAULT_TOP_PANEL_HEIGHT_PX,
    DOCK_EDGES,
    MIN_WINDOW_HEIGHT,
    MIN_WINDOW_WIDTH,
    TILE_KEYBINDING_KEYS,
    TILE_SLOTS,
    VALID_TILE_SLOTS,
    clamp,
    clampGapsToWorkArea,
    clampRectToWorkArea,
    computeDockClearance,
    computeFallbackRestoreRect,
    computeFlipTransform,
    computeIslandClearance,
    computePaddedRect,
    computeTiledRect,
    computeVisualRect,
    dispatchOsdFeedback,
    findShortcutConflicts,
    hasAnyMaximizeFlag,
    isEligibleWindow,
    isTrackableWindow,
    isValidAcceleratorString,
    isValidTileSlot,
    isWindowCoveringWorkArea,
    normalizeAccelerator,
    normalizeGaps,
    rebaseFlipFromRect,
    rectsMatch,
    shouldRestoreOnMaximize,
    resolveDockPreferredMonitor,
    resolveTopPanelLogicalHeight,
    sanitizeScaleFactor,
    shouldApplyDockClearance,
    shouldWindowInsetHandleGeometry,
    shouldWindowInsetTrackWindows,
} from '../extensions/inset/logic/insetGeometry.js';

describe('insetGeometry: helpers & gap normalization', () => {
    test('clamp constrains values and handles non-finite inputs', () => {
        assertEqual(clamp(5, 0, 10), 5);
        assertEqual(clamp(-3, 0, 10), 0);
        assertEqual(clamp(42, 0, 10), 10);
        assertEqual(clamp(NaN, 4, 10), 4);
        assertEqual(clamp(Infinity, 2, 10), 2);
    });

    test('normalizeGaps adds island clearance only on primary monitor when enabled', () => {
        const gaps = {
            topGap: 12,
            bottomGap: 14,
            sideGap: 16,
            innerGap: 10,
            respectIslandTopGap: true,
            islandTopClearance: 44,
        };

        const primary = normalizeGaps(gaps, {isPrimaryMonitor: true});
        assertEqual(primary.topGap, 56);
        assertEqual(primary.bottomGap, 14);
        assertEqual(primary.leftGap, 16);
        assertEqual(primary.rightGap, 16);
        assertEqual(primary.innerGap, 10);

        const secondary = normalizeGaps(gaps, {isPrimaryMonitor: false});
        assertEqual(secondary.topGap, 12);

        const disabled = normalizeGaps({...gaps, respectIslandTopGap: false}, {isPrimaryMonitor: true});
        assertEqual(disabled.topGap, 12);
    });

    test('normalizeGaps sanitizes negative and non-finite gaps to safe non-negative integers', () => {
        const normalized = normalizeGaps({
            topGap: -10,
            bottomGap: NaN,
            sideGap: 12.6,
            innerGap: 999,
            respectIslandTopGap: true,
            islandTopClearance: -5,
        }, {isPrimaryMonitor: true, detectedIslandClearance: 0});

        assertEqual(normalized.topGap, 0);
        assertEqual(normalized.bottomGap, 0);
        assertEqual(normalized.sideGap, 13);
        assertEqual(normalized.innerGap, 256);
    });

    test('computeIslandClearance and computeDockClearance calculate accurate clearances', () => {
        // Default floating pill with hidden top panel
        assertEqual(computeIslandClearance({topHuggingMode: false, topMargin: 8, compactHeight: 32}), 40);
        // Top-hugging pill uses actual top-hugging height + border (26px) instead of raw compactHeight
        assertEqual(computeIslandClearance({topHuggingMode: true, topMargin: 8, compactHeight: 32}), 26);
        assertEqual(computeIslandClearance({topHuggingMode: true, topMargin: 12, compactHeight: 44}), 26);
        // Micro-capsule mode with Inset active (default): Island suppresses micro-pill-mode and stays full compact pill
        assertEqual(computeIslandClearance({microPillMode: true, insetActive: true, topHuggingMode: false, topMargin: 8, compactHeight: 32}), 40);
        assertEqual(computeIslandClearance({microPillMode: true, topHuggingMode: false, topMargin: 8, compactHeight: 32}), 40);
        assertEqual(computeIslandClearance({microPillMode: true, insetActive: true, topHuggingMode: true, topMargin: 8, compactHeight: 32}), 26);
        assertEqual(computeIslandClearance({microPillMode: true, topHuggingMode: true, topMargin: 8, compactHeight: 32}), 26);
        // Micro-capsule mode when Inset is inactive: uses 18px height + 4px top margin (22px floating, 18px top-hugging)
        assertEqual(computeIslandClearance({microPillMode: true, insetActive: false, topHuggingMode: false, topMargin: 8, compactHeight: 32}), 22);
        assertEqual(computeIslandClearance({microPillMode: true, insetActive: false, topHuggingMode: true, topMargin: 8, compactHeight: 32}), 18);
        // Visible top panel (hideTopPanel = false) subtracts workArea.y top panel height without double-counting
        assertEqual(computeIslandClearance({hideTopPanel: false, topHuggingMode: false, topMargin: 8, compactHeight: 32, topPanelHeight: 32}), 8);
        assertEqual(computeIslandClearance({hideTopPanel: false, topHuggingMode: false, topMargin: 0, compactHeight: 32, topPanelHeight: 32}), 0);
        assertEqual(computeIslandClearance({hideTopPanel: false, topHuggingMode: true, topMargin: 8, compactHeight: 32, topPanelHeight: 32}), 0);
        assertEqual(computeIslandClearance({hideTopPanel: false, microPillMode: true, insetActive: true, topMargin: 8, compactHeight: 32, topPanelHeight: 32}), 8);
        assertEqual(computeIslandClearance({hideTopPanel: false, microPillMode: true, insetActive: true, topHuggingMode: true, topMargin: 8, compactHeight: 32, topPanelHeight: 32}), 0);
        assertEqual(computeIslandClearance({hideTopPanel: false, microPillMode: true, insetActive: false, topMargin: 8, compactHeight: 32, topPanelHeight: 32}), 0);
        assertEqual(computeIslandClearance({hideTopPanel: false, topHuggingMode: false, topMargin: 16, compactHeight: 40, topPanelHeight: 32}), 24);

        assertEqual(computeDockClearance({dockFixed: false, dashMaxIconSize: 44}), 64);
        assertEqual(computeDockClearance({dockFixed: true, dashMaxIconSize: 44}), 0);
    });

    test('normalizeGaps applies floating dock clearance on the matching edge and auto-detects Island clearance when 0', () => {
        const gaps = {
            topGap: 12,
            bottomGap: 12,
            sideGap: 12,
            innerGap: 10,
            respectIslandTopGap: true,
            islandTopClearance: 0,
            respectDockGap: true,
            dockClearance: 0,
        };

        const bottomDock = normalizeGaps(gaps, {
            isPrimaryMonitor: true,
            detectedIslandClearance: 40,
            dockEdge: DOCK_EDGES.BOTTOM,
            detectedDockClearance: 78,
        });
        assertEqual(bottomDock.topGap, 52);
        assertEqual(bottomDock.bottomGap, 90);
        assertEqual(bottomDock.leftGap, 12);
        assertEqual(bottomDock.rightGap, 12);

        const leftDock = normalizeGaps(gaps, {
            isPrimaryMonitor: true,
            detectedIslandClearance: DEFAULT_ISLAND_CLEARANCE_PX,
            dockEdge: DOCK_EDGES.LEFT,
            detectedDockClearance: 70,
        });
        assertEqual(leftDock.leftGap, 82);
        assertEqual(leftDock.rightGap, 12);
        assertEqual(leftDock.bottomGap, 12);

        const disabledDock = normalizeGaps({...gaps, respectDockGap: false}, {
            isPrimaryMonitor: true,
            detectedIslandClearance: 40,
            dockEdge: DOCK_EDGES.BOTTOM,
            detectedDockClearance: 78,
        });
        assertEqual(disabledDock.bottomGap, 12);
    });

    test('isValidTileSlot and keybinding definitions stay consistent', () => {
        for (const slot of VALID_TILE_SLOTS)
            assert(isValidTileSlot(slot), `Expected ${slot} to be valid`);

        assertEqual(isValidTileSlot('unknown'), false);
        assertEqual(isValidTileSlot(null), false);
        assertEqual(isValidTileSlot(42), false);
        assertEqual(TILE_KEYBINDING_KEYS.length, VALID_TILE_SLOTS.length);

        const boundSlots = new Set(TILE_KEYBINDING_KEYS.map(entry => entry.slot));
        for (const slot of VALID_TILE_SLOTS)
            assert(boundSlots.has(slot), `Missing keybinding definition for slot ${slot}`);
    });
});

describe('insetGeometry: computePaddedRect', () => {
    const primaryWorkArea = {x: 70, y: 0, width: 1850, height: 1080};

    test('insets maximize rect cleanly inside work area with outer gaps', () => {
        const rect = computePaddedRect(primaryWorkArea, {
            topGap: 12,
            bottomGap: 12,
            sideGap: 12,
            respectIslandTopGap: false,
        });

        assertDeepEqual(rect, {
            x: 82,
            y: 12,
            width: 1826,
            height: 1056,
        });
    });

    test('applies Nomon Island top clearance on primary monitor only', () => {
        const gaps = {
            topGap: 12,
            bottomGap: 12,
            sideGap: 12,
            respectIslandTopGap: true,
            islandTopClearance: 44,
        };

        const primary = computePaddedRect(primaryWorkArea, gaps, {isPrimaryMonitor: true});
        assertDeepEqual(primary, {
            x: 82,
            y: 56,
            width: 1826,
            height: 1012,
        });

        const secondaryArea = {x: 1920, y: 0, width: 2560, height: 1440};
        const secondary = computePaddedRect(secondaryArea, gaps, {isPrimaryMonitor: false});
        assertDeepEqual(secondary, {
            x: 1932,
            y: 12,
            width: 2536,
            height: 1416,
        });
    });

    test('supports zero gaps filling the entire work area exactly', () => {
        const rect = computePaddedRect({x: 0, y: 32, width: 1920, height: 1048}, {
            topGap: 0,
            bottomGap: 0,
            sideGap: 0,
            respectIslandTopGap: false,
        });

        assertDeepEqual(rect, {x: 0, y: 32, width: 1920, height: 1048});
    });

    test('clamps oversized gaps to preserve minimum window dimensions', () => {
        const smallArea = {x: 0, y: 0, width: 200, height: 150};
        const rect = computePaddedRect(smallArea, {
            topGap: 128,
            bottomGap: 128,
            sideGap: 128,
            respectIslandTopGap: false,
        });

        assert(rect !== null);
        assert(rect.width >= MIN_WINDOW_WIDTH);
        assert(rect.height >= MIN_WINDOW_HEIGHT);
        assert(rect.x >= smallArea.x);
        assert(rect.y >= smallArea.y);
        assert(rect.x + rect.width <= smallArea.x + smallArea.width);
        assert(rect.y + rect.height <= smallArea.y + smallArea.height);
    });

    test('handles monitors smaller than minimum window size without overflowing', () => {
        const tinyArea = {x: 10, y: 20, width: 40, height: 30};
        const rect = computePaddedRect(tinyArea, {
            topGap: 12,
            bottomGap: 12,
            sideGap: 12,
        });

        assertDeepEqual(rect, tinyArea);
    });

    test('rounds fractional-scaling work areas deterministically', () => {
        const scaledArea = {x: 0.4, y: 28.6, width: 1536.2, height: 835.4};
        const rect = computePaddedRect(scaledArea, {
            topGap: 10,
            bottomGap: 10,
            sideGap: 10,
            respectIslandTopGap: false,
        });

        assert(Number.isInteger(rect.x));
        assert(Number.isInteger(rect.y));
        assert(Number.isInteger(rect.width));
        assert(Number.isInteger(rect.height));
        assertDeepEqual(rect, {x: 10, y: 39, width: 1516, height: 815});
    });

    test('returns null for invalid work areas', () => {
        assertEqual(computePaddedRect(null, {}), null);
        assertEqual(computePaddedRect({x: 0, y: 0, width: 0, height: 100}, {}), null);
        assertEqual(computePaddedRect({x: 0, y: 0, width: 100, height: -50}, {}), null);
        assertEqual(computePaddedRect({x: NaN, y: 0, width: 100, height: 100}, {}), null);
    });
});

describe('insetGeometry: computeTiledRect', () => {
    const area = {x: 0, y: 0, width: 1000, height: 800};
    const gaps = {topGap: 10, bottomGap: 10, sideGap: 10, innerGap: 20, respectIslandTopGap: false};

    test('fill matches computePaddedRect', () => {
        assertDeepEqual(
            computeTiledRect(area, TILE_SLOTS.FILL, gaps),
            computePaddedRect(area, gaps)
        );
    });

    test('left and right halves sum with innerGap to exact inner width', () => {
        const left = computeTiledRect(area, TILE_SLOTS.LEFT, gaps);
        const right = computeTiledRect(area, TILE_SLOTS.RIGHT, gaps);

        assertDeepEqual(left, {x: 10, y: 10, width: 480, height: 780});
        assertDeepEqual(right, {x: 510, y: 10, width: 480, height: 780});
        assertEqual(right.x - (left.x + left.width), gaps.innerGap);
        assertEqual(right.x + right.width, area.x + area.width - gaps.sideGap);
    });

    test('top and bottom halves sum with innerGap to exact inner height', () => {
        const top = computeTiledRect(area, TILE_SLOTS.TOP, gaps);
        const bottom = computeTiledRect(area, TILE_SLOTS.BOTTOM, gaps);

        assertDeepEqual(top, {x: 10, y: 10, width: 980, height: 380});
        assertDeepEqual(bottom, {x: 10, y: 410, width: 980, height: 380});
        assertEqual(bottom.y - (top.y + top.height), gaps.innerGap);
        assertEqual(bottom.y + bottom.height, area.y + area.height - gaps.bottomGap);
    });

    test('quarter tiles preserve outer and inner gaps on odd dimensions without pixel drift', () => {
        const oddArea = {x: 1920, y: 35, width: 1535, height: 863};
        const oddGaps = {topGap: 11, bottomGap: 13, sideGap: 9, innerGap: 7, respectIslandTopGap: false};

        const tl = computeTiledRect(oddArea, TILE_SLOTS.TOP_LEFT, oddGaps);
        const tr = computeTiledRect(oddArea, TILE_SLOTS.TOP_RIGHT, oddGaps);
        const bl = computeTiledRect(oddArea, TILE_SLOTS.BOTTOM_LEFT, oddGaps);
        const br = computeTiledRect(oddArea, TILE_SLOTS.BOTTOM_RIGHT, oddGaps);

        // Horizontal alignment and exact inner gap
        assertEqual(tr.x - (tl.x + tl.width), oddGaps.innerGap);
        assertEqual(br.x - (bl.x + bl.width), oddGaps.innerGap);
        assertEqual(tl.x, oddArea.x + oddGaps.sideGap);
        assertEqual(tr.x + tr.width, oddArea.x + oddArea.width - oddGaps.sideGap);

        // Vertical alignment and exact inner gap
        assertEqual(bl.y - (tl.y + tl.height), oddGaps.innerGap);
        assertEqual(br.y - (tr.y + tr.height), oddGaps.innerGap);
        assertEqual(tl.y, oddArea.y + oddGaps.topGap);
        assertEqual(bl.y + bl.height, oddArea.y + oddArea.height - oddGaps.bottomGap);

        // Matching sibling dimensions
        assertEqual(tl.y, tr.y);
        assertEqual(bl.y, br.y);
        assertEqual(tl.width, bl.width);
        assertEqual(tr.width, br.width);
    });

    test('negative multi-monitor coordinates compute valid positions', () => {
        const leftMonitor = {x: -1920, y: -120, width: 1920, height: 1080};
        const rightHalf = computeTiledRect(leftMonitor, TILE_SLOTS.RIGHT, {
            topGap: 10,
            bottomGap: 10,
            sideGap: 10,
            innerGap: 10,
        });

        assertEqual(rightHalf.x, -955);
        assertEqual(rightHalf.y, -110);
        assertEqual(rightHalf.width, 945);
        assertEqual(rightHalf.height, 1060);
        assertEqual(rightHalf.x + rightHalf.width, -10);
    });

    test('clamps inner gap when tiling on a tight work area', () => {
        const tightArea = {x: 0, y: 0, width: 180, height: 180};
        const clamped = clampGapsToWorkArea(tightArea, normalizeGaps({
            topGap: 10,
            bottomGap: 10,
            sideGap: 10,
            innerGap: 120,
        }), {columns: 2, rows: 2});

        assert(clamped !== null);
        assert(clamped.innerX <= 32);
        assert(clamped.innerY <= 32);

        const tl = computeTiledRect(tightArea, TILE_SLOTS.TOP_LEFT, {
            topGap: 10,
            bottomGap: 10,
            sideGap: 10,
            innerGap: 120,
        });
        assert(tl.width >= MIN_WINDOW_WIDTH);
        assert(tl.height >= MIN_WINDOW_HEIGHT);
    });

    test('returns null for invalid slot names or invalid work area', () => {
        assertEqual(computeTiledRect(area, 'center', gaps), null);
        assertEqual(computeTiledRect(null, TILE_SLOTS.LEFT, gaps), null);
    });
});

describe('insetGeometry: rectsMatch & isEligibleWindow', () => {
    test('rectsMatch compares within tolerance for fractional-scaling stability', () => {
        const a = {x: 100, y: 56, width: 1200, height: 800};
        const b = {x: 101, y: 55, width: 1198, height: 801};
        const c = {x: 105, y: 56, width: 1200, height: 800};

        assertEqual(rectsMatch(a, b, 2), true);
        assertEqual(rectsMatch(a, b, 0), false);
        assertEqual(rectsMatch(a, c, 2), false);
        assertEqual(rectsMatch(null, a), false);
    });

    test('isEligibleWindow accepts normal resizable non-modal windows', () => {
        assertEqual(isEligibleWindow({
            windowType: 0,
            isFullscreen: false,
            isModal: false,
            hasTransientFor: false,
            allowsResize: true,
            isOverrideRedirect: false,
            isSkipTaskbar: false,
            isMinimized: false,
        }), true);
    });

    test('isEligibleWindow accepts maximized windows even when Mutter reports allowsResize=false', () => {
        assertEqual(isEligibleWindow({
            windowType: 0,
            isFullscreen: false,
            isMaximized: true,
            isModal: false,
            hasTransientFor: false,
            allowsResize: false,
            isOverrideRedirect: false,
            isSkipTaskbar: false,
            isMinimized: false,
        }), true);
    });

    test('isEligibleWindow excludes fullscreen, modal, transient, unresizable, and special windows', () => {
        const base = {
            windowType: 0,
            isFullscreen: false,
            isModal: false,
            hasTransientFor: false,
            allowsResize: true,
            isOverrideRedirect: false,
            isSkipTaskbar: false,
            isMinimized: false,
        };

        assertEqual(isEligibleWindow({...base, isFullscreen: true}), false);
        assertEqual(isEligibleWindow({...base, isModal: true}), false);
        assertEqual(isEligibleWindow({...base, hasTransientFor: true}), false);
        assertEqual(isEligibleWindow({...base, allowsResize: false}), false);
        assertEqual(isEligibleWindow({...base, isOverrideRedirect: true}), false);
        assertEqual(isEligibleWindow({...base, isSkipTaskbar: true}), false);
        assertEqual(isEligibleWindow({...base, isMinimized: true}), false);
        assertEqual(isEligibleWindow({...base, windowType: 1}), false);
        assertEqual(isEligibleWindow(null), false);
    });

    test('computeFlipTransform calculates GPU FLIP deltas and skips negligible motion', () => {
        const flip = computeFlipTransform(
            {x: 100, y: 80, width: 1000, height: 800},
            {x: 12, y: 52, width: 500, height: 800}
        );
        assertDeepEqual(flip, {
            translationX: 88,
            translationY: 28,
            scaleX: 2.0,
            scaleY: 1.0,
        });

        // Negligible 1px jitter returns null (no animation)
        assertEqual(
            computeFlipTransform(
                {x: 12, y: 52, width: 500, height: 800},
                {x: 13, y: 52, width: 500, height: 800}
            ),
            null
        );

        // Extreme ratios are clamped safely
        const extreme = computeFlipTransform(
            {x: 0, y: 0, width: 50, height: 2000},
            {x: 0, y: 0, width: 1000, height: 100}
        );
        assertEqual(extreme.scaleX, 0.25);
        assertEqual(extreme.scaleY, 4.0);

        // Invalid inputs return null
        assertEqual(computeFlipTransform(null, {x: 0, y: 0, width: 100, height: 100}), null);
        assertEqual(computeFlipTransform({x: 0, y: 0, width: 0, height: 100}, {x: 0, y: 0, width: 100, height: 100}), null);
    });

    test('windowInsetService schedules deferred retries via _scheduleApply', async () => {
        const src = await readTextFile('extensions/inset/services/windowInsetService.js');
        assert(
            !src.includes('_scheduleWindowSlot'),
            'windowInsetService must not call nonexistent _scheduleWindowSlot'
        );
        assert(
            src.includes('this._scheduleApply(metaWindow, deferred.slot'),
            'windowInsetService must schedule deferred slot application via _scheduleApply'
        );
        assert(
            src.includes('isWindowCoveringWorkArea('),
            'windowInsetService must detect unmaximized work-area-covering windows when re-enabling Inset'
        );
        assert(
            src.includes('!this._paddedMaximized.has(metaWindow)'),
            'windowInsetService must not drop deferred auto-maximize retries after unmaximize already ran'
        );
        assert(
            src.includes('moveToTarget(false, true)'),
            'windowInsetService must recompute fresh workArea and clearances on UNMAXIMIZE_CONFIRM_DELAY_MS'
        );
    });

    test('isWindowCoveringWorkArea matches edge-to-edge fill windows and excludes floating, half-tiled, and already-padded windows', () => {
        const fullWorkArea = {x: 0, y: 0, width: 1920, height: 1080};
        const dockedWorkArea = {x: 70, y: 0, width: 1850, height: 1080};

        // Exact edge-to-edge full-workarea window
        assertEqual(
            isWindowCoveringWorkArea({x: 0, y: 0, width: 1920, height: 1080}, fullWorkArea),
            true
        );
        // Slightly inset within tolerance (e.g. fractional scaling rounding)
        assertEqual(
            isWindowCoveringWorkArea({x: 2, y: 2, width: 1916, height: 1076}, fullWorkArea),
            true
        );
        // Pre-dock edge-to-edge window after dock appears and shrinks workArea
        assertEqual(
            isWindowCoveringWorkArea({x: 0, y: 0, width: 1920, height: 1080}, dockedWorkArea),
            true
        );

        // Already padded window (y=52 below Island clearance) is not edge-to-edge
        assertEqual(
            isWindowCoveringWorkArea({x: 12, y: 52, width: 1896, height: 1016}, fullWorkArea),
            false
        );
        // Small floating window in top-left or center is excluded
        assertEqual(
            isWindowCoveringWorkArea({x: 0, y: 0, width: 800, height: 600}, fullWorkArea),
            false
        );
        assertEqual(
            isWindowCoveringWorkArea({x: 200, y: 150, width: 900, height: 600}, fullWorkArea),
            false
        );
        // Left-half tiled window is excluded
        assertEqual(
            isWindowCoveringWorkArea({x: 0, y: 0, width: 960, height: 1080}, fullWorkArea),
            false
        );
        // Invalid inputs safely return false
        assertEqual(isWindowCoveringWorkArea(null, fullWorkArea), false);
        assertEqual(isWindowCoveringWorkArea(fullWorkArea, null), false);
        assertEqual(isWindowCoveringWorkArea({x: 0, y: 0, width: 0, height: 1080}, fullWorkArea), false);
    });
});

describe('insetGeometry: HiDPI scaling, dock eligibility, FLIP visual continuity, and shortcut conflicts', () => {
    test('sanitizeScaleFactor and normalizeGaps scale gaps and clearances on HiDPI monitors', () => {
        assertEqual(sanitizeScaleFactor(1), 1);
        assertEqual(sanitizeScaleFactor(2), 2);
        assertEqual(sanitizeScaleFactor(0), 1);
        assertEqual(sanitizeScaleFactor(NaN), 1);
        assertEqual(sanitizeScaleFactor(8), 4);

        const gaps = {
            topGap: 12,
            bottomGap: 12,
            sideGap: 12,
            innerGap: 10,
            respectIslandTopGap: true,
            islandTopClearance: 0,
            respectDockGap: true,
            dockClearance: 0,
        };

        const hidpi = normalizeGaps(gaps, {
            isPrimaryMonitor: true,
            detectedIslandClearance: 40,
            dockEdge: DOCK_EDGES.BOTTOM,
            detectedDockClearance: 64,
            scaleFactor: 2,
        });

        assertEqual(hidpi.topGap, 104);
        assertEqual(hidpi.bottomGap, 152);
        assertEqual(hidpi.leftGap, 24);
        assertEqual(hidpi.rightGap, 24);
        assertEqual(hidpi.innerGap, 20);

        const workArea4k = {x: 0, y: 0, width: 3840, height: 2160};
        const leftHalf = computeTiledRect(workArea4k, TILE_SLOTS.LEFT, gaps, {
            isPrimaryMonitor: true,
            detectedIslandClearance: 40,
            dockEdge: DOCK_EDGES.BOTTOM,
            detectedDockClearance: 64,
            scaleFactor: 2,
        });
        const rightHalf = computeTiledRect(workArea4k, TILE_SLOTS.RIGHT, gaps, {
            isPrimaryMonitor: true,
            detectedIslandClearance: 40,
            dockEdge: DOCK_EDGES.BOTTOM,
            detectedDockClearance: 64,
            scaleFactor: 2,
        });

        assertEqual(leftHalf.x, 24);
        assertEqual(leftHalf.y, 104);
        assertEqual(rightHalf.x - (leftHalf.x + leftHalf.width), 20);
        assertEqual(rightHalf.x + rightHalf.width, 3840 - 24);
        assertEqual(leftHalf.y + leftHalf.height, 2160 - 152);
    });

    test('shouldApplyDockClearance handles primary, secondary, multi-monitor, and preferred-monitor', () => {
        assertEqual(shouldApplyDockClearance({
            isPrimaryMonitor: true,
            monitorIndex: 0,
            primaryIndex: 0,
            dockMultiMonitor: false,
            dockPreferredMonitor: -1,
        }), true);

        assertEqual(shouldApplyDockClearance({
            isPrimaryMonitor: false,
            monitorIndex: 1,
            primaryIndex: 0,
            dockMultiMonitor: false,
            dockPreferredMonitor: -1,
        }), false);

        assertEqual(shouldApplyDockClearance({
            isPrimaryMonitor: false,
            monitorIndex: 1,
            primaryIndex: 0,
            dockMultiMonitor: true,
            dockPreferredMonitor: -1,
        }), true);

        assertEqual(shouldApplyDockClearance({
            isPrimaryMonitor: false,
            monitorIndex: 1,
            primaryIndex: 0,
            dockMultiMonitor: false,
            dockPreferredMonitor: 1,
        }), true);

        assertEqual(shouldApplyDockClearance({
            isPrimaryMonitor: true,
            monitorIndex: 0,
            primaryIndex: 0,
            dockMultiMonitor: false,
            dockPreferredMonitor: 1,
        }), false);
    });

    test('computeVisualRect preserves current visual transform when FLIP animation is interrupted', () => {
        const visual = computeVisualRect(
            {x: 12, y: 52, width: 900, height: 800},
            {translationX: 120, translationY: -20, scaleX: 0.5, scaleY: 1.25}
        );
        assertDeepEqual(visual, {
            x: 132,
            y: 32,
            width: 450,
            height: 1000,
        });

        // Identity transform leaves rect unchanged
        assertDeepEqual(
            computeVisualRect({x: 10, y: 20, width: 500, height: 400}, null),
            {x: 10, y: 20, width: 500, height: 400}
        );

        // Invalid frame rect returns null
        assertEqual(computeVisualRect(null, {translationX: 10}), null);
        assertEqual(computeVisualRect({x: 0, y: 0, width: 0, height: 100}, {}), null);
    });

    test('normalizeAccelerator and findShortcutConflicts detect internal and GNOME system collisions', () => {
        assertEqual(normalizeAccelerator('<Super><Alt>Left'), '<Alt><Super>left');
        assertEqual(normalizeAccelerator('<Alt><Super>left'), '<Alt><Super>left');
        assertEqual(normalizeAccelerator('<Primary><Super>Right'), '<Control><Super>right');
        assertEqual(normalizeAccelerator('<Ctrl><Super>Right'), '<Control><Super>right');
        assertEqual(normalizeAccelerator('disabled'), '');
        assertEqual(normalizeAccelerator(''), '');

        const conflicts = findShortcutConflicts(
            [
                {key: 'tile-left', label: 'Left Half', accelerators: ['<Super><Alt>Left']},
                {key: 'tile-right', label: 'Right Half', accelerators: ['<Super><Control>Right']},
                {key: 'tile-top', label: 'Top Half', accelerators: ['<Ctrl><Super>right']},
            ],
            [
                {source: 'GNOME WM', label: 'switch-to-workspace-left', accelerators: ['<Super><Alt>Left']},
            ]
        );

        assert(conflicts.has('tile-left'), 'Expected GNOME WM conflict for <Super><Alt>Left');
        assertEqual(conflicts.get('tile-left')[0].type, 'system');
        assertEqual(conflicts.get('tile-left')[0].label, 'switch-to-workspace-left');

        assert(conflicts.has('tile-right'), 'Expected internal conflict for duplicate <Super><Control>Right');
        assertEqual(conflicts.get('tile-right')[0].type, 'internal');
        assertEqual(conflicts.get('tile-right')[0].label, 'Top Half');

        assert(conflicts.has('tile-top'), 'Expected symmetric internal conflict on tile-top');
        assertEqual(conflicts.get('tile-top')[0].label, 'Right Half');
    });

    test('P2 service, prefs, schema, and test-visual.sh contracts stay enforced', async () => {
        const insetServiceSrc = await readTextFile('extensions/inset/services/windowInsetService.js');
        assert(insetServiceSrc.includes('_preMaximizeBounds'), 'WindowInsetService must track pre-maximize bounds');
        assert(insetServiceSrc.includes('grab-op-begin'), 'WindowInsetService must clear managed slots on user grab-op-begin');
        assert(insetServiceSrc.includes('_restorePreMaximizeBounds'), 'WindowInsetService must restore pre-maximize bounds');

        const autoTileSrc = await readTextFile('extensions/inset/services/autoTileService.js');
        assert(autoTileSrc.includes('RELAYOUT_DEBOUNCE_MS'), 'AutoTileService must debounce relayouts');
        assert(autoTileSrc.includes('syncEnabledState'), 'AutoTileService must lazily track windows when enabled');
        assert(autoTileSrc.includes('markWindowFloating'), 'AutoTileService must support marking manually tiled windows floating');
        assert(autoTileSrc.includes('osdWindowManager'), 'AutoTileService must show OSD feedback on toggle');

        const envSyncSrc = await readTextFile('extensions/inset/services/environmentSyncService.js');
        assert(envSyncSrc.includes('_isDockActive'), 'EnvironmentSyncService must verify dock extension is active');
        assert(
            envSyncSrc.includes('DOCK_EXTENSION_UUIDS') && envSyncSrc.includes("from '../logic/dockAutoHideLogic.js'"),
            'EnvironmentSyncService must import DOCK_EXTENSION_UUIDS from dockAutoHideLogic.js'
        );
        assert(envSyncSrc.includes('multi-monitor'), 'EnvironmentSyncService must read multi-monitor dock setting');

        const motionSrc = await readTextFile('extensions/inset/services/windowMotionService.js');
        assert(!motionSrc.includes('remove_all_transitions'), 'WindowMotionService must not call blanket remove_all_transitions()');
        assert(motionSrc.includes('remove_transition'), 'WindowMotionService must remove only FLIP property transitions');
        assert(motionSrc.includes('computeVisualRect'), 'WindowMotionService must preserve visual transform on interruption');

        const schemaSrc = await readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml');
        assert(!schemaSrc.includes('&lt;Super&gt;&lt;Alt&gt;Left'), 'Schema must not default to conflicting <Super><Alt>Left');
        assert(!schemaSrc.includes('&lt;Super&gt;&lt;Alt&gt;Right'), 'Schema must not default to conflicting <Super><Alt>Right');
        assert(!schemaSrc.includes('micro-capsule'), 'Schema must not inaccurately claim to disable micro-capsule mode');
        for (const key of ['focus-left', 'focus-right', 'focus-up', 'focus-down'])
            assert(schemaSrc.includes(`name="${key}"`), `Schema must declare ${key}`);

        const focusBindings = [
            {key: 'focus-left', label: 'Focus Window Left', accelerators: ['<Super><Control>h']},
            {key: 'focus-right', label: 'Focus Window Right', accelerators: ['<Super><Control>l']},
            {key: 'focus-up', label: 'Focus Window Up', accelerators: ['<Super><Control>k']},
            {key: 'focus-down', label: 'Focus Window Down', accelerators: ['<Super><Control>j']},
        ];
        const focusConflicts = findShortcutConflicts(focusBindings, [
            {source: 'GNOME WM', label: 'Left', accelerators: ['<Super><Control>Left']},
            {source: 'Nomon Inset', label: 'Bottom Left', accelerators: ['<Super><Alt>j']},
            {source: 'Nomon Inset', label: 'Bottom Right', accelerators: ['<Super><Alt>k']},
        ]);
        assertEqual(focusConflicts.size, 0, 'Directional focus defaults must not conflict');

        assert(autoTileSrc.includes('focusNeighbor('), 'AutoTileService must define focusNeighbor()');
        assert(autoTileSrc.includes("case 'focus-left':"), 'handleAction must route focus-left');
        assert(autoTileSrc.includes('targetWindow.activate('), 'focusNeighbor must activate target window without mutating BSP tree');

        const prefsSrc = await readTextFile('tools/manager/ui/settings/insetSettingsPage.js');
        assert(prefsSrc.includes('createShortcutRecorderRow'), 'insetSettingsPage.js must use visual shortcut recorder');
        assert(prefsSrc.includes('auto-pad-maximize'), 'insetSettingsPage.js must expose auto-pad-maximize');
        assert(!prefsSrc.includes('micro-capsule'), 'insetSettingsPage.js must not inaccurately claim to disable micro-capsule mode');

        const visualShSrc = await readTextFile('scripts/test-visual.sh');
        assert(visualShSrc.includes('XDG_DATA_HOME="$TMP_XDG_DATA_HOME"'), 'test-visual.sh must isolate XDG_DATA_HOME');
    });
});

describe('insetGeometry: window tracking filter, auto-tile coordination, caching, and prefs GTK4/Adw APIs', () => {
    test('isTrackableWindow rejects menus, popups, dialogs, and special windows while allowing normal windows', () => {
        const normal = {
            windowType: 0,
            isFullscreen: false,
            isMaximized: false,
            isModal: false,
            hasTransientFor: false,
            allowsResize: true,
            isOverrideRedirect: false,
            isSkipTaskbar: false,
            isMinimized: false,
        };

        assertEqual(isTrackableWindow(normal), true);
        // Normal windows that start minimized, fullscreen, or maximized must remain trackable
        // so state transitions (unminimize, unfullscreen, unmaximize) are observed.
        assertEqual(isTrackableWindow({...normal, isMinimized: true}), true);
        assertEqual(isTrackableWindow({...normal, isFullscreen: true}), true);
        assertEqual(isTrackableWindow({...normal, isMaximized: true, allowsResize: false}), true);

        // Menus, popups, tooltips, docks, dialogs, modal, transient, override-redirect, skip-taskbar
        assertEqual(isTrackableWindow({...normal, windowType: 1}), false);
        assertEqual(isTrackableWindow({...normal, windowType: 6}), false);
        assertEqual(isTrackableWindow({...normal, isOverrideRedirect: true}), false);
        assertEqual(isTrackableWindow({...normal, isSkipTaskbar: true}), false);
        assertEqual(isTrackableWindow({...normal, isModal: true}), false);
        assertEqual(isTrackableWindow({...normal, hasTransientFor: true}), false);
        assertEqual(isTrackableWindow(null), false);
    });

    test('shouldWindowInsetHandleGeometry and shouldWindowInsetTrackWindows enforce single geometry authority', () => {
        // When auto-tile is enabled, WindowInsetService yields geometry authority and proactive tracking
        assertEqual(shouldWindowInsetHandleGeometry({autoTileEnabled: true}), false);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: true, autoPadMaximize: true}), false);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: true, autoPadMaximize: false}), false);

        // When auto-tile is disabled, WindowInsetService owns geometry and tracks only if auto-pad is on
        assertEqual(shouldWindowInsetHandleGeometry({autoTileEnabled: false}), true);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: false, autoPadMaximize: true}), true);
        assertEqual(shouldWindowInsetTrackWindows({autoTileEnabled: false, autoPadMaximize: false}), false);
    });

    test('WindowInsetService, EnvironmentSyncService, and extension.js coordinate authority and cache GSettings', async () => {
        const [insetServiceSrc, envSyncSrc, extensionSrc] = await Promise.all([
            readTextFile('extensions/inset/services/windowInsetService.js'),
            readTextFile('extensions/inset/services/environmentSyncService.js'),
            readTextFile('extensions/inset/extension.js'),
        ]);

        // WindowInsetService tracking, filtering, coordination, and GSettings caching
        assert(insetServiceSrc.includes('isTrackableWindow'), 'WindowInsetService must filter non-normal/menu windows via isTrackableWindow');
        assert(insetServiceSrc.includes('shouldWindowInsetHandleGeometry'), 'WindowInsetService must gate monitor/workarea updates on single geometry authority');
        assert(insetServiceSrc.includes('shouldWindowInsetTrackWindows'), 'WindowInsetService must gate proactive window tracking on auto-tile/auto-pad state');
        assert(insetServiceSrc.includes('syncTrackingState'), 'WindowInsetService must attach/detach tracking cleanly on toggle');
        assert(insetServiceSrc.includes('InsetGapSettingsReader'), 'WindowInsetService must cache GSettings gap values via InsetGapSettingsReader');
        assert(insetServiceSrc.includes('if (this._tracker.disposed || !this._shouldHandleGeometry())'),
            'reapplyManagedWindows must be a no-op while auto-tile is enabled');

        // EnvironmentSyncService clearance caching
        assert(envSyncSrc.includes('_cachedClearances'), 'EnvironmentSyncService must cache detected clearances');
        assert(envSyncSrc.includes('_invalidateCacheAndNotify'), 'EnvironmentSyncService must invalidate cached clearances on changed::* signals');

        // Composition root coordinates both services on auto-tile and auto-pad-maximize toggles
        assert(extensionSrc.includes('windowInsetService?.syncTrackingState()'),
            'extension.js must synchronize WindowInsetService tracking state when auto-tile or auto-pad-maximize changes');
    });

    test('insetSettingsPage.js uses visual shortcut recorder and non-deprecated GTK4/Adw APIs', async () => {
        const prefsSrc = await readTextFile('tools/manager/ui/settings/insetSettingsPage.js');
        const helpersSrc = await readTextFile('tools/manager/ui/settings/settingsHelpers.js');

        assert(prefsSrc.includes('createShortcutRecorderRow('), 'insetSettingsPage.js must use visual shortcut recorder');
        assert(helpersSrc.includes('Gtk.PropagationPhase?.CAPTURE'), 'settingsHelpers.js must use capture phase for key recording');
        assert(!prefsSrc.includes('Gtk.ShortcutLabel') && !helpersSrc.includes('Gtk.ShortcutLabel'),
            'settings UI must not use deprecated Gtk.ShortcutLabel');
        assert(!prefsSrc.includes("'dim-label'") && !helpersSrc.includes("'dim-label'"),
            'settings UI must not use deprecated dim-label CSS class');
        assert(helpersSrc.includes("'dimmed'"), 'settingsHelpers.js must use dimmed CSS class');

        // Verify GTK4 accelerator_parse + accelerator_get_label behavior directly
        const [okSuper, keyvalSuper, modsSuper] = Gtk.accelerator_parse('<Super><Alt>t');
        assertEqual(okSuper, true);
        assert(keyvalSuper > 0);
        const labelSuper = Gtk.accelerator_get_label(keyvalSuper, modsSuper);
        assert(labelSuper.includes('Super') && labelSuper.includes('Alt') && labelSuper.includes('T'),
            `Expected formatted Super+Alt+T label, got: ${labelSuper}`);

        const [okEmpty, keyvalEmpty] = Gtk.accelerator_parse('');
        assertEqual(okEmpty && keyvalEmpty > 0, false);
    });
});

describe('insetGeometry: GNOME 50/51 OSD, partial-maximize, connector resolution, FLIP rebase, and shortcut validation', () => {
    test('dispatchOsdFeedback uses feature detection (showOne -> showAll -> legacy show)', () => {
        const calls = [];

        // GNOME 50/51 with showOne + showAll and valid monitorIndex -> calls showOne
        const gnome50Mgr = {
            showOne: (monitor, icon, label) => calls.push({fn: 'showOne', monitor, icon, label}),
            showAll: (icon, label) => calls.push({fn: 'showAll', icon, label}),
            show: (monitor, icon, label) => calls.push({fn: 'show', monitor, icon, label}),
        };
        assertEqual(dispatchOsdFeedback(gnome50Mgr, {monitorIndex: 1, icon: 'ico', label: 'Auto-Tile: On'}), true);
        assertDeepEqual(calls[0], {fn: 'showOne', monitor: 1, icon: 'ico', label: 'Auto-Tile: On'});

        // GNOME 50/51 with showOne + showAll and invalid monitorIndex (-1) -> falls back to showAll
        assertEqual(dispatchOsdFeedback(gnome50Mgr, {monitorIndex: -1, icon: 'ico2', label: 'Auto-Tile: Off'}), true);
        assertDeepEqual(calls[1], {fn: 'showAll', icon: 'ico2', label: 'Auto-Tile: Off'});

        // Manager with only showAll -> calls showAll
        const showAllOnly = {
            showAll: (icon, label) => calls.push({fn: 'showAllOnly', icon, label}),
        };
        assertEqual(dispatchOsdFeedback(showAllOnly, {monitorIndex: 0, icon: 'ico3', label: 'Window: Floating'}), true);
        assertDeepEqual(calls[2], {fn: 'showAllOnly', icon: 'ico3', label: 'Window: Floating'});

        // Legacy GNOME Shell manager with only show -> calls show
        const legacyMgr = {
            show: (monitor, icon, label) => calls.push({fn: 'legacyShow', monitor, icon, label}),
        };
        assertEqual(dispatchOsdFeedback(legacyMgr, {monitorIndex: 0, icon: 'ico4', label: 'Window: Tiled'}), true);
        assertDeepEqual(calls[3], {fn: 'legacyShow', monitor: 0, icon: 'ico4', label: 'Window: Tiled'});

        // Missing or empty manager safely returns false
        assertEqual(dispatchOsdFeedback(null, {monitorIndex: 0, icon: 'x', label: 'y'}), false);
        assertEqual(dispatchOsdFeedback({}, {monitorIndex: 0, icon: 'x', label: 'y'}), false);
    });

    test('hasAnyMaximizeFlag detects partial horizontal/vertical maximize as well as full maximize', () => {
        // Horizontal-only partial maximize (flag 1)
        assertEqual(hasAnyMaximizeFlag({isMaximized: false, maximizedFlags: 1}), true);
        assertEqual(hasAnyMaximizeFlag({isMaximized: false, maximizedHorizontally: true, maximizedVertically: false}), true);

        // Vertical-only partial maximize (GNOME built-in half-tile, flag 2)
        assertEqual(hasAnyMaximizeFlag({isMaximized: false, maximizedFlags: 2}), true);
        assertEqual(hasAnyMaximizeFlag({isMaximized: false, maximizedHorizontally: false, maximizedVertically: true}), true);

        // Full maximize (flag 3 or isMaximized=true)
        assertEqual(hasAnyMaximizeFlag({isMaximized: true, maximizedFlags: 3}), true);
        assertEqual(hasAnyMaximizeFlag({isMaximized: true, maximizedFlags: 0}), true);

        // Unmaximized window
        assertEqual(hasAnyMaximizeFlag({
            isMaximized: false,
            maximizedFlags: 0,
            maximizedHorizontally: false,
            maximizedVertically: false,
        }), false);
    });

    test('resolveDockPreferredMonitor resolves preferred-monitor-by-connector with index fallback', () => {
        const connectorMap = new Map([
            ['eDP-1', 0],
            ['DP-2', 1],
            ['HDMI-A-1', 2],
        ]);
        const resolveConnector = name => (connectorMap.has(name) ? connectorMap.get(name) : -1);

        // Connector match takes precedence over legacy index
        assertEqual(resolveDockPreferredMonitor({
            preferredMonitorByConnector: 'DP-2',
            preferredMonitor: -2,
            primaryIndex: 0,
            resolveConnector,
        }), 1);

        // Explicit 'primary' connector resolves to primaryIndex
        assertEqual(resolveDockPreferredMonitor({
            preferredMonitorByConnector: 'primary',
            preferredMonitor: -2,
            primaryIndex: 2,
            resolveConnector,
        }), 2);

        // Disconnected connector falls back to numeric preferred-monitor index when valid
        assertEqual(resolveDockPreferredMonitor({
            preferredMonitorByConnector: 'DP-9',
            preferredMonitor: 1,
            primaryIndex: 0,
            resolveConnector,
        }), 1);

        // Disconnected connector with negative preferred-monitor falls back to -1 (primary)
        assertEqual(resolveDockPreferredMonitor({
            preferredMonitorByConnector: 'DP-9',
            preferredMonitor: -2,
            primaryIndex: 0,
            resolveConnector,
        }), -1);

        // Empty connector uses numeric preferred-monitor index
        assertEqual(resolveDockPreferredMonitor({
            preferredMonitorByConnector: '',
            preferredMonitor: 2,
            primaryIndex: 0,
            resolveConnector,
        }), 2);
    });

    test('rebaseFlipFromRect rebases mid-animation Wayland FLIP from live visual transform instead of stale geometry', () => {
        // Animation #1 moved from A (0,0,900,800) to baseRect B (920,0,900,800).
        // At flush time of Animation #2 (to C), actor has eased partway so tx = -120.
        const baseRectB = {x: 920, y: 0, width: 900, height: 800};
        const stalePreMoveRectA = {x: 0, y: 0, width: 900, height: 800};

        const rebased = rebaseFlipFromRect({
            isAnimating: true,
            baseRect: baseRectB,
            fallbackFromRect: stalePreMoveRectA,
            transform: {translationX: -120, translationY: 0, scaleX: 1.0, scaleY: 1.0},
        });
        assertDeepEqual(rebased, {x: 800, y: 0, width: 900, height: 800});

        // When no animation is active, uses fallbackFromRect
        const idle = rebaseFlipFromRect({
            isAnimating: false,
            baseRect: baseRectB,
            fallbackFromRect: stalePreMoveRectA,
            transform: {translationX: -120, translationY: 0, scaleX: 1.0, scaleY: 1.0},
        });
        assertDeepEqual(idle, stalePreMoveRectA);
    });

    test('isValidAcceleratorString validates GTK/GNOME shortcut strings strictly', () => {
        assertEqual(isValidAcceleratorString('<Super><Alt>t'), true);
        assertEqual(isValidAcceleratorString('<Control><Super>Left'), true);
        assertEqual(isValidAcceleratorString('<Primary><Shift>Return'), true);
        assertEqual(isValidAcceleratorString('F12'), true);
        assertEqual(isValidAcceleratorString('f1'), true);

        // Rejects invalid, bare, or malformed shortcuts
        assertEqual(isValidAcceleratorString(''), false);
        assertEqual(isValidAcceleratorString('disabled'), false);
        assertEqual(isValidAcceleratorString('a'), false);
        assertEqual(isValidAcceleratorString('<Shift>a'), false);
        assertEqual(isValidAcceleratorString('<Super>'), false);
        assertEqual(isValidAcceleratorString('<UnknownMod>a'), false);
        assertEqual(isValidAcceleratorString('<Super>Left Right'), false);
        assertEqual(isValidAcceleratorString('<Super><Alt>bad<key>'), false);
        assertEqual(isValidAcceleratorString(null), false);
    });

    test('Inset services and prefs enforce GNOME 50/51 OSD, partial-maximize, monitor-move, FLIP rebase, floating reset, and shortcut validation contracts', async () => {
        const [autoTileSrc, insetServiceSrc, envSyncSrc, motionSrc, prefsSrc] = await Promise.all([
            readTextFile('extensions/inset/services/autoTileService.js'),
            readTextFile('extensions/inset/services/windowInsetService.js'),
            readTextFile('extensions/inset/services/environmentSyncService.js'),
            readTextFile('extensions/inset/services/windowMotionService.js'),
            readTextFile('tools/manager/ui/settings/insetSettingsPage.js'),
        ]);

        // 1. GNOME 50/51 OSD dispatch & floating reset + drag-to-float OSD
        assert(autoTileSrc.includes('dispatchOsdFeedback('), 'autoTileService must use dispatchOsdFeedback for GNOME 50/51 OSD compatibility');
        assert(autoTileSrc.includes('isWindowAnyMaximized('), 'autoTileService must detect partial maximize before resizing');
        assert(autoTileSrc.includes('this._floatingWindowIds.clear()'), 'autoTileService must clear stale floating window IDs on toggle');
        assert(autoTileSrc.includes("this._showOsdFeedback('window-restore-symbolic', 'Window: Floating', metaWindow)"),
            'autoTileService must show OSD feedback when a dragged window becomes floating');

        // 2. Partial-maximize unmaximize, window-entered-monitor tracking, and closed-window leak cleanup
        assert(insetServiceSrc.includes('isWindowAnyMaximized('), 'windowInsetService must detect partial maximize before resizing');
        assert(insetServiceSrc.includes("'window-entered-monitor'"), 'windowInsetService must track window-entered-monitor for keyboard monitor moves');
        assert(insetServiceSrc.includes("this._tracker.connect(this._windowManager, 'destroy'"), 'windowInsetService must purge closed windows on windowManager destroy');
        assert(insetServiceSrc.includes('this._preMaximizeBounds.delete(metaWindow)'), 'windowInsetService must purge _preMaximizeBounds when clearing window scopes');

        // 3. Dock connector resolution, Island mode watching & negative schema caching
        assert(envSyncSrc.includes("'preferred-monitor-by-connector'"), 'environmentSyncService must watch and read preferred-monitor-by-connector');
        assert(envSyncSrc.includes('resolveDockPreferredMonitor('), 'environmentSyncService must resolve dock monitor via connector with index fallback');
        assert(envSyncSrc.includes('createNegativeSchemaCache('), 'environmentSyncService must negative-cache missing optional schemas');
        assert(
            envSyncSrc.includes("'hide-top-panel'") &&
            envSyncSrc.includes("'top-hugging-mode'") &&
            envSyncSrc.includes("'micro-pill-mode'"),
            'environmentSyncService must watch hide-top-panel, top-hugging-mode, and micro-pill-mode in ISLAND_WATCH_KEYS'
        );
        assert(
            envSyncSrc.includes('hideTopPanel,') &&
            envSyncSrc.includes('microPillMode,') &&
            envSyncSrc.includes('insetActive: true,') &&
            envSyncSrc.includes('topPanelHeight,'),
            'environmentSyncService must pass hideTopPanel, microPillMode, insetActive: true, and topPanelHeight into computeIslandClearance'
        );
        assert(
            envSyncSrc.includes("'workareas-changed'"),
            'environmentSyncService must invalidate cached clearances on workareas-changed'
        );

        // 4. Wayland FLIP live rebase
        assert(motionSrc.includes('_actorBaseRects'), 'windowMotionService must track committed actor base rects for FLIP rebasing');
        assert(motionSrc.includes('rebaseFlipFromRect('), 'windowMotionService must rebase mid-animation Wayland FLIP via rebaseFlipFromRect');
        assert(motionSrc.includes('const liveFromRect = this._readCurrentVisualRect(actor, fromRect);'),
            'windowMotionService must recompute live visual rect at Wayland flush time');

        // 5. Visual shortcut recorder in insetSettingsPage.js (no raw accelerator entry)
        assert(prefsSrc.includes('createShortcutRecorderRow('),
            'insetSettingsPage.js must use createShortcutRecorderRow');
        assert(!prefsSrc.includes('GTK accelerator'),
            'insetSettingsPage.js must not expose raw accelerator text entries');
    });

    test('computeFallbackRestoreRect returns centered clamped bounds and WindowInsetService handles partial-max & fallback restore', async () => {
        const wa = {x: 100, y: 40, width: 1280, height: 720};
        const r = computeFallbackRestoreRect(wa);
        assertEqual(r.width, 960);
        assertEqual(r.height, 540);
        assertEqual(r.x, 260);
        assertEqual(r.y, 130);

        const tiny = computeFallbackRestoreRect({x: 0, y: 0, width: 50, height: 40});
        assertEqual(tiny.width, 50);
        assertEqual(tiny.height, 40);
        assertEqual(tiny.x, 0);
        assertEqual(tiny.y, 0);

        assertEqual(computeFallbackRestoreRect(null), null);
        assertEqual(computeFallbackRestoreRect({x: 0, y: 0, width: 0, height: 100}), null);

        const insetServiceSrc = await readTextFile('extensions/inset/services/windowInsetService.js');
        assert(insetServiceSrc.includes('computeFallbackRestoreRect('),
            'WindowInsetService must fall back to computeFallbackRestoreRect when pre-maximize bounds are absent');
        assert(
            /GNOME built-in horizontal\/vertical half-tile[\s\S]*?this\._managedSlots\.delete\(metaWindow\);/.test(insetServiceSrc),
            'WindowInsetService must yield ownership on GNOME native half-tile maximize'
        );

        assertEqual(shouldRestoreOnMaximize({isPaddedMaximized: true, hasObservedUnmaximized: false, elapsedMs: 1000}), false);
        assertEqual(shouldRestoreOnMaximize({isPaddedMaximized: true, hasObservedUnmaximized: true, elapsedMs: 100}), false);
        assertEqual(shouldRestoreOnMaximize({isPaddedMaximized: true, hasObservedUnmaximized: true, elapsedMs: 350}), true);
        assertEqual(shouldRestoreOnMaximize({isPaddedMaximized: false, hasObservedUnmaximized: true, elapsedMs: 1000}), false);
    });
});

describe('insetGeometry: WindowMotionService actor map & destroy-listener cleanup', () => {
    function createMockActor() {
        let nextSigId = 1;
        const listeners = new Map();
        const easeCalls = [];
        const removedTransitions = [];
        return {
            translation_x: 0,
            translation_y: 0,
            scale_x: 1,
            scale_y: 1,
            destroyed: false,
            easeCalls,
            removedTransitions,
            listeners,
            set_pivot_point() {},
            set_translation(x, y) {
                this.translation_x = x;
                this.translation_y = y;
            },
            set_scale(sx, sy) {
                this.scale_x = sx;
                this.scale_y = sy;
            },
            remove_transition(name) {
                removedTransitions.push(name);
            },
            ease(opts) {
                easeCalls.push(opts);
            },
            connect(signal, cb) {
                const id = nextSigId++;
                listeners.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                listeners.delete(id);
            },
            emit(signal) {
                for (const entry of [...listeners.values()]) {
                    if (entry.signal === signal)
                        entry.cb(this);
                }
            },
        };
    }

    function createMockWindow(actor, frameRect) {
        let nextSigId = 1;
        const listeners = new Map();
        const win = {
            frameRect: {...frameRect},
            listeners,
            get_compositor_private: () => actor,
            get_frame_rect: () => ({...win.frameRect}),
            connect(signal, cb) {
                const id = nextSigId++;
                listeners.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                listeners.delete(id);
            },
            emit(signal) {
                for (const entry of [...listeners.values()]) {
                    if (entry.signal === signal)
                        entry.cb(win);
                }
            },
        };
        return win;
    }

    test('cleans up all actor maps and destroy listeners on skipped, completed, cancelled, and destroyed transitions', async () => {
        const [{ResourceTracker}, {WindowMotionService}] = await Promise.all([
            import('../shared/lifecycle.js'),
            import('../extensions/inset/services/windowMotionService.js'),
        ]);

        const tracker = new ResourceTracker();
        const service = new WindowMotionService(tracker, {
            animationsEnabled: () => true,
            animationMode: 1,
        });

        const assertActorClean = (actor, label) => {
            assertEqual(service._activeActors.has(actor), false, `${label}: _activeActors must not retain actor`);
            assertEqual(service._actorBaseRects.has(actor), false, `${label}: _actorBaseRects must not retain actor`);
            assertEqual(service._actorGenerations.has(actor), false, `${label}: _actorGenerations must not retain actor`);
            assertEqual(service._pendingSyncScopes.has(actor), false, `${label}: _pendingSyncScopes must not retain actor`);
            assertEqual(service._actorDestroyIds.has(actor), false, `${label}: _actorDestroyIds must not retain actor`);
            assertEqual(actor.listeners.size, 0, `${label}: actor destroy listener must be disconnected`);
        };

        // 1. Skipped animation when fromRect === toRect (!initialTransform)
        const actorSkip = createMockActor();
        const winSkip = createMockWindow(actorSkip, {x: 100, y: 100, width: 800, height: 600});
        service.animateWindow(winSkip, {x: 100, y: 100, width: 800, height: 600}, {x: 100, y: 100, width: 800, height: 600});
        assertEqual(actorSkip.easeCalls.length, 0);
        assertActorClean(actorSkip, 'skipped !initialTransform');

        // 2. Normal completion via Wayland position-changed + onStopped
        const actorDone = createMockActor();
        const winDone = createMockWindow(actorDone, {x: 0, y: 0, width: 800, height: 600});
        service.animateWindow(winDone, {x: 0, y: 0, width: 800, height: 600}, {x: 400, y: 0, width: 800, height: 600});
        assertEqual(service._pendingSyncScopes.has(actorDone), true);
        assertEqual(service._actorDestroyIds.has(actorDone), true);

        winDone.frameRect = {x: 400, y: 0, width: 800, height: 600};
        winDone.emit('position-changed');
        assertEqual(actorDone.easeCalls.length, 1);
        assertEqual(service._activeActors.has(actorDone), true);

        actorDone.easeCalls[0].onStopped();
        assertActorClean(actorDone, 'normal onStopped completion');

        // 3. Skipped animation after Wayland sync timeout when committed rect still matches fromRect (!transform)
        const actorNoopSync = createMockActor();
        const winNoopSync = createMockWindow(actorNoopSync, {x: 50, y: 50, width: 600, height: 500});
        service.animateWindow(winNoopSync, {x: 50, y: 50, width: 600, height: 500}, {x: 300, y: 50, width: 600, height: 500});
        await new Promise(resolve => tracker.timeout(90, () => { resolve(); return false; }));
        assertEqual(actorNoopSync.easeCalls.length, 0);
        assertActorClean(actorNoopSync, 'skipped !transform after Wayland sync');

        // 4. Actor destroyed mid-animation cleans up all maps immediately
        const actorDestroyedMid = createMockActor();
        const winDestroyedMid = createMockWindow(actorDestroyedMid, {x: 0, y: 0, width: 500, height: 500});
        service.animateWindow(winDestroyedMid, {x: 0, y: 0, width: 500, height: 500}, {x: 200, y: 0, width: 500, height: 500});
        winDestroyedMid.frameRect = {x: 200, y: 0, width: 500, height: 500};
        winDestroyedMid.emit('position-changed');
        assertEqual(service._activeActors.has(actorDestroyedMid), true);

        actorDestroyedMid.emit('destroy');
        assertActorClean(actorDestroyedMid, 'actor destroy during active animation');

        // 5. Actor destroyed during pending Wayland sync cleans up sync scope and maps
        const actorDestroyedSync = createMockActor();
        const winDestroyedSync = createMockWindow(actorDestroyedSync, {x: 0, y: 0, width: 500, height: 500});
        service.animateWindow(winDestroyedSync, {x: 0, y: 0, width: 500, height: 500}, {x: 250, y: 0, width: 500, height: 500});
        assertEqual(service._pendingSyncScopes.has(actorDestroyedSync), true);
        actorDestroyedSync.emit('destroy');
        assertActorClean(actorDestroyedSync, 'actor destroy during pending sync');

        // 6. Re-triggered transition supersedes previous sync scope and cleans up after final onStopped
        const actorRetrigger = createMockActor();
        const winRetrigger = createMockWindow(actorRetrigger, {x: 0, y: 0, width: 500, height: 500});
        service.animateWindow(winRetrigger, {x: 0, y: 0, width: 500, height: 500}, {x: 200, y: 0, width: 500, height: 500});
        service.animateWindow(winRetrigger, {x: 0, y: 0, width: 500, height: 500}, {x: 400, y: 0, width: 500, height: 500});
        winRetrigger.frameRect = {x: 400, y: 0, width: 500, height: 500};
        winRetrigger.emit('position-changed');
        assertEqual(actorRetrigger.easeCalls.length, 1);
        actorRetrigger.easeCalls[0].onStopped();
        assertActorClean(actorRetrigger, 're-triggered transition completion');

        tracker.dispose();
    });
});

describe('focusBorderLogic: eligibility, normalization, HiDPI geometry, and wiring contracts', () => {
    const normalWindow = {
        windowType: 0,
        isMinimized: false,
        isFullscreen: false,
        isOverrideRedirect: false,
        isSkipTaskbar: false,
        isUnmanaged: false,
        onActiveWorkspace: true,
    };

    test('isFocusBorderEligible allows normal active-workspace windows and respects enabled, overview, and auto-tile-only flags', () => {
        assertEqual(
            isFocusBorderEligible(normalWindow, {
                enabled: true,
                autoTileOnly: true,
                autoTileEnabled: true,
                overviewVisible: false,
            }),
            true
        );

        // auto-tile-only enabled while auto-tile is off -> hidden
        assertEqual(
            isFocusBorderEligible(normalWindow, {
                enabled: true,
                autoTileOnly: true,
                autoTileEnabled: false,
                overviewVisible: false,
            }),
            false
        );

        // auto-tile-only disabled while auto-tile is off -> shown
        assertEqual(
            isFocusBorderEligible(normalWindow, {
                enabled: true,
                autoTileOnly: false,
                autoTileEnabled: false,
                overviewVisible: false,
            }),
            true
        );

        // focus-border-enabled off -> hidden
        assertEqual(
            isFocusBorderEligible(normalWindow, {
                enabled: false,
                autoTileOnly: false,
                autoTileEnabled: true,
                overviewVisible: false,
            }),
            false
        );

        // Overview visible -> hidden immediately
        assertEqual(
            isFocusBorderEligible(normalWindow, {
                enabled: true,
                autoTileOnly: false,
                autoTileEnabled: true,
                overviewVisible: true,
            }),
            false
        );
    });

    test('isFocusBorderEligible rejects fullscreen, minimized, unmanaged, off-workspace, and non-normal windows', () => {
        const opts = {enabled: true, autoTileOnly: false, autoTileEnabled: true, overviewVisible: false};

        assertEqual(isFocusBorderEligible({...normalWindow, isFullscreen: true}, opts), false);
        assertEqual(isFocusBorderEligible({...normalWindow, isMinimized: true}, opts), false);
        assertEqual(isFocusBorderEligible({...normalWindow, isUnmanaged: true}, opts), false);
        assertEqual(isFocusBorderEligible({...normalWindow, onActiveWorkspace: false}, opts), false);
        assertEqual(isFocusBorderEligible({...normalWindow, windowType: 1}, opts), false);
        assertEqual(isFocusBorderEligible({...normalWindow, isOverrideRedirect: true}, opts), false);
        assertEqual(isFocusBorderEligible({...normalWindow, isSkipTaskbar: true}, opts), false);
        assertEqual(isFocusBorderEligible(null, opts), false);
    });

    test('clampFocusBorderWidth clamps values to 1..8 px with safe fallback', () => {
        assertEqual(MIN_FOCUS_BORDER_WIDTH, 1);
        assertEqual(MAX_FOCUS_BORDER_WIDTH, 8);
        assertEqual(DEFAULT_FOCUS_BORDER_WIDTH, 2);

        assertEqual(clampFocusBorderWidth(0), 1);
        assertEqual(clampFocusBorderWidth(-10), 1);
        assertEqual(clampFocusBorderWidth(1), 1);
        assertEqual(clampFocusBorderWidth(4), 4);
        assertEqual(clampFocusBorderWidth(3.6), 4);
        assertEqual(clampFocusBorderWidth(8), 8);
        assertEqual(clampFocusBorderWidth(24), 8);
        assertEqual(clampFocusBorderWidth(NaN), 2);
        assertEqual(clampFocusBorderWidth(Infinity), 2);
        assertEqual(clampFocusBorderWidth('4'), 2);
        assertEqual(clampFocusBorderWidth(null), 2);
    });

    test('normalizeFocusBorderColor and rgbToHex validate hex strings and fall back to #78aeed', () => {
        assertEqual(DEFAULT_FOCUS_BORDER_COLOR, '#78aeed');
        assertEqual(normalizeFocusBorderColor('#78AEED'), '#78aeed');
        assertEqual(normalizeFocusBorderColor('  #3584e4  '), '#3584e4');
        assertEqual(normalizeFocusBorderColor('#AbC'), '#aabbcc');

        // Invalid or unsafe strings fall back to default accent color
        assertEqual(normalizeFocusBorderColor(''), '#78aeed');
        assertEqual(normalizeFocusBorderColor('blue'), '#78aeed');
        assertEqual(normalizeFocusBorderColor('#12345'), '#78aeed');
        assertEqual(normalizeFocusBorderColor('#gggggg'), '#78aeed');
        assertEqual(normalizeFocusBorderColor('#ffffff; background: red'), '#78aeed');
        assertEqual(normalizeFocusBorderColor(null), '#78aeed');
        assertEqual(normalizeFocusBorderColor(42), '#78aeed');

        assertEqual(rgbToHex(120, 174, 237), '#78aeed');
        assertEqual(rgbToHex(-10, 300, 0), '#00ff00');
        assertEqual(rgbToHex(NaN, 16, 255), '#0010ff');
    });

    test('computeFocusBorderGeometry scales border width for HiDPI and computes separate logical cssBorderWidth', () => {
        const frame = {x: 100, y: 80, width: 900, height: 600};

        // 1x display (and Wayland scale-monitor-framebuffer 1:1 mode)
        assertDeepEqual(computeFocusBorderGeometry(frame, 2, 1), {
            rect: {x: 98, y: 78, width: 904, height: 604},
            borderWidth: 2,
            cssBorderWidth: 2,
        });

        // Uniform 2x HiDPI: outer rect expands by 6 stage px, St CSS stays logical 3px
        assertDeepEqual(computeFocusBorderGeometry(frame, 3, 2), {
            rect: {x: 94, y: 74, width: 912, height: 612},
            borderWidth: 6,
            cssBorderWidth: 3,
        });

        // Mixed DPI: 1x monitor on 2x stage divides by stage scale so physical width stays 2px
        assertDeepEqual(computeFocusBorderGeometry(frame, 2, 1, 2), {
            rect: {x: 98, y: 78, width: 904, height: 604},
            borderWidth: 2,
            cssBorderWidth: 1,
        });

        // Mixed DPI 1px border on 2x or 3x stage never drops below 1px CSS width
        assertDeepEqual(computeFocusBorderGeometry(frame, 1, 1, 2), {
            rect: {x: 99, y: 79, width: 902, height: 602},
            borderWidth: 1,
            cssBorderWidth: 1,
        });
        assertDeepEqual(computeFocusBorderGeometry(frame, 1, 1, 3), {
            rect: {x: 99, y: 79, width: 902, height: 602},
            borderWidth: 1,
            cssBorderWidth: 1,
        });

        // Out-of-range width and negative multi-monitor coordinates
        assertDeepEqual(
            computeFocusBorderGeometry({x: -1900, y: -40, width: 1200, height: 800}, 99, 1),
            {
                rect: {x: -1908, y: -48, width: 1216, height: 816},
                borderWidth: 8,
                cssBorderWidth: 8,
            }
        );

        // Invalid frame rects return null
        assertEqual(computeFocusBorderGeometry(null, 2, 1), null);
        assertEqual(computeFocusBorderGeometry({x: 0, y: 0, width: 0, height: 400}, 2, 1), null);
        assertEqual(computeFocusBorderGeometry({x: 0, y: 0, width: 400, height: -20}, 2, 1), null);
        assertEqual(computeFocusBorderGeometry({x: NaN, y: 0, width: 400, height: 400}, 2, 1), null);
    });

    test('computeFocusBorderState combines eligibility, geometry, logical cssBorderWidth, and color normalization', () => {
        const state = computeFocusBorderState(
            normalWindow,
            {x: 20, y: 40, width: 800, height: 600},
            {
                enabled: true,
                autoTileOnly: true,
                autoTileEnabled: true,
                overviewVisible: false,
                borderWidth: 3,
                borderColor: '#F6D32D',
                scaleFactor: 2,
                stageScaleFactor: 2,
            }
        );

        assertDeepEqual(state, {
            rect: {x: 14, y: 34, width: 812, height: 612},
            borderWidth: 6,
            cssBorderWidth: 3,
            borderColor: '#f6d32d',
        });

        const mixedDpiState = computeFocusBorderState(
            normalWindow,
            {x: 20, y: 40, width: 800, height: 600},
            {
                enabled: true,
                autoTileOnly: true,
                autoTileEnabled: true,
                overviewVisible: false,
                borderWidth: 2,
                borderColor: '#78aeed',
                scaleFactor: 1,
                stageScaleFactor: 2,
            }
        );

        assertDeepEqual(mixedDpiState, {
            rect: {x: 18, y: 38, width: 804, height: 604},
            borderWidth: 2,
            cssBorderWidth: 1,
            borderColor: '#78aeed',
        });

        // Hidden when auto-tile is off and auto-tile-only is true
        assertEqual(
            computeFocusBorderState(
                normalWindow,
                {x: 20, y: 40, width: 800, height: 600},
                {enabled: true, autoTileOnly: true, autoTileEnabled: false}
            ),
            null
        );

        // Hidden when fullscreen
        assertEqual(
            computeFocusBorderState(
                {...normalWindow, isFullscreen: true},
                {x: 0, y: 0, width: 1920, height: 1080},
                {enabled: true, autoTileOnly: false, autoTileEnabled: true}
            ),
            null
        );
    });

    test('focus border service, overlay, schema, stylesheet, extension, and prefs maintain contracts', async () => {
        const [logicSrc, serviceSrc, overlaySrc, cssSrc, schemaSrc, extSrc, prefsSrc] = await Promise.all([
            readTextFile('extensions/inset/logic/focusBorderLogic.js'),
            readTextFile('extensions/inset/services/focusBorderService.js'),
            readTextFile('extensions/inset/ui/focusBorderOverlay.js'),
            readTextFile('extensions/inset/stylesheet.css'),
            readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml'),
            readTextFile('extensions/inset/extension.js'),
            readTextFile('tools/manager/ui/settings/insetSettingsPage.js'),
        ]);

        assert(!/^\s*import\b.*['"]gi:\/\//m.test(logicSrc), 'focusBorderLogic.js must not import gi:// modules');
        assert(!/^\s*import\b.*['"]resource:\/\/\//m.test(logicSrc), 'focusBorderLogic.js must not import Shell resources');

        assert(!/^\s*import\b.*['"]\.\.\/ui\//m.test(serviceSrc), 'focusBorderService.js must not import from ui/');
        assert(serviceSrc.includes('createScope()'), 'focusBorderService.js must use per-window child scope');
        for (const sig of [
            'notify::focus-window',
            'position-changed',
            'size-changed',
            'notify::minimized',
            'notify::fullscreen',
            'unmanaged',
            'showing',
            'hiding',
            'active-workspace-changed',
            'monitors-changed',
            'notify::scale-factor',
            'setThemeState',
        ])
            assert(serviceSrc.includes(sig), `focusBorderService.js must track ${sig}`);

        assert(!/^\s*import\b.*['"]\.\.\/services\//m.test(overlaySrc), 'focusBorderOverlay.js must not import from services/');
        assert(overlaySrc.includes('new St.Widget('), 'focusBorderOverlay.js must create an St.Widget');
        assert(overlaySrc.includes('reactive: false'), 'focusBorderOverlay.js must be non-reactive');
        assert(overlaySrc.includes('can_focus: false'), 'focusBorderOverlay.js must not accept focus');
        assert(overlaySrc.includes('set_position('), 'focusBorderOverlay.js must update position immediately');
        assert(overlaySrc.includes('set_size('), 'focusBorderOverlay.js must update size immediately');
        assert(overlaySrc.includes('nomon-inset-focus-border'), 'focusBorderOverlay.js must apply .nomon-inset-focus-border');

        assert(cssSrc.includes('.nomon-inset-focus-border'), 'stylesheet.css must define .nomon-inset-focus-border');

        for (const key of [
            'focus-border-enabled',
            'focus-border-auto-tile-only',
            'focus-border-width',
            'focus-border-color',
        ]) {
            assert(schemaSrc.includes(`name="${key}"`), `Schema must declare ${key}`);
            assert(prefsSrc.includes(key), `prefs.js must expose ${key}`);
        }

        assert(extSrc.includes('FocusBorderOverlay'), 'extension.js must wire FocusBorderOverlay');
        assert(extSrc.includes('FocusBorderService'), 'extension.js must wire FocusBorderService');
        assert(extSrc.includes('FOCUS_BORDER_SETTING_KEYS'), 'extension.js must watch focus border settings');
        assert(
            extSrc.includes('onThemeChanged:') && extSrc.includes('setThemeState('),
            'extension.js must forward ShellThemeService onThemeChanged updates to FocusBorderService'
        );
        assert(prefsSrc.includes("title: 'Focus Border'"), 'prefs.js must include Focus Border preferences group');
    });

    test('FocusBorderService caches GSettings, detaches passive window signals, re-attaches on enable, and coalesces geometry bursts', async () => {
        const [{default: GLib}, {ResourceTracker}, {FocusBorderService}] = await Promise.all([
            import('gi://GLib'),
            import('../shared/lifecycle.js'),
            import('../extensions/inset/services/focusBorderService.js'),
        ]);

        const flushIdle = () => new Promise(resolve => {
            GLib.idle_add(GLib.PRIORITY_LOW, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });

        const createSignalEmitter = () => {
            const handlers = new Map();
            let nextId = 1;
            return {
                handlers,
                connect(signal, cb) {
                    const id = nextId++;
                    handlers.set(id, {signal, cb});
                    return id;
                },
                disconnect(id) {
                    handlers.delete(id);
                },
                emit(signal, ...args) {
                    for (const entry of [...handlers.values()]) {
                        if (entry.signal === signal)
                            entry.cb(this, ...args);
                    }
                },
                countFor(signal) {
                    let n = 0;
                    for (const entry of handlers.values()) {
                        if (entry.signal === signal)
                            n += 1;
                    }
                    return n;
                },
            };
        };

        const createMockSettings = (initial, {withConnect = true} = {}) => {
            const values = {...initial};
            let reads = 0;
            const emitter = createSignalEmitter();
            const obj = {
                settings_schema: {
                    has_key: key => Object.prototype.hasOwnProperty.call(values, key),
                },
                get_boolean(key) {
                    reads += 1;
                    return Boolean(values[key]);
                },
                get_int(key) {
                    reads += 1;
                    return values[key];
                },
                get_string(key) {
                    reads += 1;
                    return String(values[key]);
                },
                getReadCount: () => reads,
                resetReadCount: () => {
                    reads = 0;
                },
                set(key, val) {
                    values[key] = val;
                    if (withConnect)
                        emitter.emit(`changed::${key}`);
                },
            };
            if (withConnect) {
                obj.connect = (sig, cb) => emitter.connect(sig, cb);
                obj.disconnect = id => emitter.disconnect(id);
            }
            return obj;
        };

        const createMockWindow = (rect = {x: 100, y: 80, width: 900, height: 600}) => {
            const emitter = createSignalEmitter();
            let frameRectCalls = 0;
            return {
                ...emitter,
                minimized: false,
                fullscreen: false,
                override_redirect: false,
                skip_taskbar: false,
                get_window_type: () => 0,
                is_on_all_workspaces: () => true,
                get_monitor: () => 0,
                get_frame_rect() {
                    frameRectCalls += 1;
                    return {...rect};
                },
                setRect(next) {
                    rect = {...next};
                },
                getFrameRectCalls: () => frameRectCalls,
                resetFrameRectCalls: () => {
                    frameRectCalls = 0;
                },
            };
        };

        // (a) & (d) Active service: 0 GSettings reads during N geometry signals + idle coalescing
        const tracker = new ResourceTracker();
        const settings = createMockSettings({
            'focus-border-enabled': true,
            'focus-border-auto-tile-only': false,
            'auto-tile': false,
            'focus-border-width': 2,
            'focus-border-color': '#78aeed',
        });
        const win = createMockWindow();
        const display = {
            ...createSignalEmitter(),
            get_focus_window: () => win,
        };
        const overview = {...createSignalEmitter(), visible: false};
        const emissions = [];
        let scaleCalls = 0;

        const service = new FocusBorderService(tracker, settings, {
            display,
            workspaceManager: null,
            layoutManager: null,
            overview,
            normalWindowType: 0,
            getStageScaleFactor: () => {
                scaleCalls += 1;
                return 1;
            },
            onFocusBorderChange: state => emissions.push(state),
        });

        assertEqual(win.countFor('position-changed'), 1);
        assertEqual(win.countFor('size-changed'), 1);
        assert(emissions[emissions.length - 1] !== null, 'Expected active border state after setup');

        settings.resetReadCount();
        emissions.length = 0;

        // Emit 10 rapid geometry signals in one turn -> 0 GSettings reads, coalesced into 1 sync()
        for (let i = 0; i < 5; i++) {
            win.setRect({x: 100 + i * 10, y: 80, width: 900, height: 600});
            win.emit('position-changed');
            win.setRect({x: 100 + i * 10, y: 80, width: 900 + i * 5, height: 600});
            win.emit('size-changed');
        }
        assertEqual(emissions.length, 0, 'Geometry signals must be deferred to idle coalescing');
        await flushIdle();
        assertEqual(emissions.length, 1, '10 burst geometry signals must coalesce into 1 sync()');
        assertEqual(settings.getReadCount(), 0, 'N geometry signals must perform 0 GSettings reads');

        // Immediate signals (notify::minimized, overview showing) do not wait for idle
        win.minimized = true;
        win.emit('notify::minimized');
        assertEqual(emissions.length, 2, 'notify::minimized must sync immediately');
        assertEqual(emissions[1], null);
        win.minimized = false;
        win.emit('notify::minimized');
        assert(emissions[emissions.length - 1] !== null);

        // Pending idle sync is cancelled when window becomes unmanaged
        emissions.length = 0;
        win.emit('position-changed');
        win.emit('unmanaged');
        assertEqual(emissions.length, 1);
        assertEqual(emissions[0], null);
        await flushIdle();
        assertEqual(emissions.length, 1, 'Pending idle sync must be cancelled on unmanaged');

        tracker.dispose();

        // (b) & (c) Disabled / auto-tile-only passive detachment + re-enabling re-attaches scope
        const tracker2 = new ResourceTracker();
        const settings2 = createMockSettings({
            'focus-border-enabled': true,
            'focus-border-auto-tile-only': true,
            'auto-tile': false,
            'focus-border-width': 3,
            'focus-border-color': '#57e389',
        });
        const win2 = createMockWindow();
        const display2 = {
            ...createSignalEmitter(),
            get_focus_window: () => win2,
        };
        const emissions2 = [];
        scaleCalls = 0;

        const service2 = new FocusBorderService(tracker2, settings2, {
            display: display2,
            workspaceManager: null,
            layoutManager: null,
            overview: {...createSignalEmitter(), visible: false},
            normalWindowType: 0,
            getStageScaleFactor: () => {
                scaleCalls += 1;
                return 1;
            },
            onFocusBorderChange: state => emissions2.push(state),
        });

        assertEqual(win2.countFor('position-changed'), 0, 'Must not connect position-changed when auto-tile-only is true and auto-tile is false');
        assertEqual(win2.countFor('size-changed'), 0, 'Must not connect size-changed when inactive');
        assertEqual(win2.getFrameRectCalls(), 0, 'Inactive sync() must early-exit before reading frame rect');
        assertEqual(scaleCalls, 0, 'Inactive sync() must early-exit before reading stage scale factor');

        // Re-enable by toggling auto-tile -> re-attaches window scope and emits border state
        settings2.set('auto-tile', true);
        assertEqual(win2.countFor('position-changed'), 1, 'Re-enabling via auto-tile must attach position-changed');
        assertEqual(win2.countFor('size-changed'), 1, 'Re-enabling via auto-tile must attach size-changed');
        assert(emissions2[emissions2.length - 1] !== null, 'Re-enabling must emit focus border state');

        // Disabling focus-border-enabled detaches window scope again
        settings2.set('focus-border-enabled', false);
        assertEqual(win2.countFor('position-changed'), 0, 'Disabling focus-border-enabled must detach position-changed');
        assertEqual(win2.countFor('size-changed'), 0, 'Disabling focus-border-enabled must detach size-changed');
        assertEqual(emissions2[emissions2.length - 1], null);

        // Overview visible early-exits before querying window frame rect
        settings2.set('focus-border-enabled', true);
        win2.resetFrameRectCalls();
        service2._overviewVisible = true;
        service2.sync();
        assertEqual(win2.getFrameRectCalls(), 0, 'Overview-visible sync() must early-exit before reading frame rect');

        tracker2.dispose();

        // Plain mock settings without connect() works safely
        const tracker3 = new ResourceTracker();
        const plainSettings = createMockSettings({
            'focus-border-enabled': true,
            'focus-border-auto-tile-only': false,
            'auto-tile': false,
            'focus-border-width': 2,
            'focus-border-color': '#78aeed',
        }, {withConnect: false});
        const win3 = createMockWindow();
        const emissions3 = [];
        new FocusBorderService(tracker3, plainSettings, {
            display: {...createSignalEmitter(), get_focus_window: () => win3},
            workspaceManager: null,
            layoutManager: null,
            overview: null,
            normalWindowType: 0,
            getStageScaleFactor: () => 1,
            onFocusBorderChange: state => emissions3.push(state),
        });
        assertEqual(emissions3[emissions3.length - 1] !== null, true, 'Plain mock settings without connect must work safely');
        tracker3.dispose();
    });

    test('hexToRgba, resolveFocusBorderCornerRadius, and buildFocusBorderStyle produce refined adaptive focus border styling', () => {
        assertEqual(hexToRgba('#78aeed', 0.72), 'rgba(120, 174, 237, 0.72)');
        assertEqual(hexToRgba('#abc', 0.5), 'rgba(170, 187, 204, 0.5)');
        assertEqual(hexToRgba('invalid', 2), 'rgba(120, 174, 237, 1)');
        assertEqual(hexToRgba('#000000', -1), 'rgba(0, 0, 0, 0)');

        assertEqual(resolveFocusBorderCornerRadius({isTiled: false, isMaximized: false}), FLOATING_FOCUS_BORDER_RADIUS);
        assertEqual(resolveFocusBorderCornerRadius({isTiled: true, isMaximized: false}), TILED_FOCUS_BORDER_RADIUS);
        assertEqual(resolveFocusBorderCornerRadius({isTiled: true, isMaximized: true}), MAXIMIZED_FOCUS_BORDER_RADIUS);
        assertEqual(resolveFocusBorderCornerRadius({isTiled: false, isMaximized: true}), MAXIMIZED_FOCUS_BORDER_RADIUS);

        const tiledStyle = buildFocusBorderStyle({
            borderWidth: 2,
            borderColor: '#78aeed',
            cornerRadius: TILED_FOCUS_BORDER_RADIUS,
        });
        assert(tiledStyle.includes('border-width: 2px;'));
        assert(tiledStyle.includes('border-color: rgba(120, 174, 237, 0.72);'));
        assert(tiledStyle.includes(`border-radius: ${TILED_FOCUS_BORDER_RADIUS}px;`));
        assert(tiledStyle.includes('box-shadow: 0 0 8px 0 rgba(120, 174, 237, 0.24)'));
        assert(tiledStyle.includes('inset 0 0 0 1px rgba(255, 255, 255, 0.10)'));
        assert(!tiledStyle.includes('#78aeed'), 'Inline style must use soft translucent rgba instead of flat hex');

        const lightStyle = buildFocusBorderStyle({
            borderWidth: 2,
            borderColor: '#1c71d8',
            cornerRadius: FLOATING_FOCUS_BORDER_RADIUS,
            dark: false,
            highContrast: false,
        });
        assert(lightStyle.includes('border-width: 2px;'));
        assert(lightStyle.includes('border-color: rgba(28, 113, 216, 0.88);'));
        assert(lightStyle.includes('box-shadow: 0 0 8px 0 rgba(28, 113, 216, 0.18), inset 0 0 0 1px rgba(0, 0, 0, 0.12);'));
        assert(!lightStyle.includes('rgba(255, 255, 255'), 'Light theme focus border must use dark inner highlight instead of white');

        const hcDarkStyle = buildFocusBorderStyle({
            borderWidth: 3,
            borderColor: '#99c1f1',
            cornerRadius: TILED_FOCUS_BORDER_RADIUS,
            dark: true,
            highContrast: true,
        });
        assertEqual(
            hcDarkStyle,
            `border-width: 3px; border-color: rgba(153, 193, 241, 1); border-radius: ${TILED_FOCUS_BORDER_RADIUS}px; box-shadow: none;`
        );

        const hcLightStyle = buildFocusBorderStyle({
            borderWidth: 2,
            borderColor: '#0b4ea2',
            cornerRadius: FLOATING_FOCUS_BORDER_RADIUS,
            dark: false,
            highContrast: true,
        });
        assertEqual(
            hcLightStyle,
            `border-width: 2px; border-color: rgba(11, 78, 162, 1); border-radius: ${FLOATING_FOCUS_BORDER_RADIUS}px; box-shadow: none;`
        );
    });

    test('FocusBorderService tracks notify::scale-factor, handles disposed themeContext, propagates theme state, and FocusBorderOverlay uses cssBorderWidth', async () => {
        const [{ResourceTracker}, {FocusBorderService}, {FocusBorderOverlay}] = await Promise.all([
            import('../shared/lifecycle.js'),
            import('../extensions/inset/services/focusBorderService.js'),
            import('../extensions/inset/ui/focusBorderOverlay.js'),
        ]);

        const createEmitter = () => {
            const handlers = new Map();
            let nextId = 1;
            return {
                connect(signal, cb) {
                    const id = nextId++;
                    handlers.set(id, {signal, cb});
                    return id;
                },
                disconnect(id) {
                    handlers.delete(id);
                },
                emit(signal, ...args) {
                    for (const entry of [...handlers.values()]) {
                        if (entry.signal === signal)
                            entry.cb(this, ...args);
                    }
                },
                countFor(signal) {
                    let n = 0;
                    for (const entry of handlers.values()) {
                        if (entry.signal === signal)
                            n += 1;
                    }
                    return n;
                },
            };
        };

        const tracker = new ResourceTracker();
        let monitorScale = 2;
        const themeContext = {
            ...createEmitter(),
            scale_factor: 2,
        };
        const win = {
            ...createEmitter(),
            minimized: false,
            fullscreen: false,
            get_window_type: () => 0,
            is_on_all_workspaces: () => true,
            get_monitor: () => 0,
            get_frame_rect: () => ({x: 100, y: 80, width: 900, height: 600}),
        };
        const display = {
            ...createEmitter(),
            get_focus_window: () => win,
        };
        const layoutManager = {
            ...createEmitter(),
            monitors: [{get geometry_scale() { return monitorScale; }}],
        };
        const settings = {
            settings_schema: {has_key: () => true},
            get_boolean: key => key === 'focus-border-enabled',
            get_int: () => 3,
            get_string: () => '#78aeed',
        };
        const emissions = [];

        const service = new FocusBorderService(tracker, settings, {
            display,
            workspaceManager: null,
            layoutManager,
            overview: {...createEmitter(), visible: false},
            normalWindowType: 0,
            themeContext,
            themeState: {dark: true, highContrast: false},
            onFocusBorderChange: state => emissions.push(state),
        });

        assertEqual(themeContext.countFor('notify::scale-factor'), 1);
        assertEqual(emissions.length, 1);
        assertDeepEqual(emissions[0].rect, {x: 94, y: 74, width: 912, height: 612});
        assertEqual(emissions[0].borderWidth, 6);
        assertEqual(emissions[0].cssBorderWidth, 3);
        assertEqual(emissions[0].dark, true);
        assertEqual(emissions[0].highContrast, false);

        // Mixed DPI: window moves onto a 1x monitor while stage scale remains 2
        monitorScale = 1;
        service.sync();
        assertDeepEqual(emissions[emissions.length - 1].rect, {x: 97, y: 77, width: 906, height: 606});
        assertEqual(emissions[emissions.length - 1].borderWidth, 3);
        assertEqual(emissions[emissions.length - 1].cssBorderWidth, 2);

        // Live notify::scale-factor change to 1x resyncs immediately
        themeContext.scale_factor = 1;
        themeContext.emit('notify::scale-factor');
        assertDeepEqual(emissions[emissions.length - 1].rect, {x: 97, y: 77, width: 906, height: 606});
        assertEqual(emissions[emissions.length - 1].borderWidth, 3);
        assertEqual(emissions[emissions.length - 1].cssBorderWidth, 3);

        // Live theme update via setThemeState triggers immediate resync with new flags
        service.setThemeState({dark: false, highContrast: false});
        assertEqual(emissions[emissions.length - 1].dark, false);
        assertEqual(emissions[emissions.length - 1].highContrast, false);

        service.setThemeState({dark: false, highContrast: true});
        assertEqual(emissions[emissions.length - 1].dark, false);
        assertEqual(emissions[emissions.length - 1].highContrast, true);

        // Verify FocusBorderOverlay uses cssBorderWidth and invalidates styleKey on theme changes
        const styleCalls = [];
        const mockActor = {
            visible: false,
            opacity: 0,
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            get_parent: () => windowGroup,
            set_position(x, y) { this.x = x; this.y = y; },
            set_size(w, h) { this.width = w; this.height = h; },
            set_style(s) { styleCalls.push(s); },
            add_style_class_name() {},
            remove_style_class_name() {},
            remove_transition() {},
            remove_all_transitions() {},
            destroy() {},
        };
        const windowGroup = {
            add_child() {},
            remove_child() {},
            set_child_above_sibling() {},
        };
        const overlay = new FocusBorderOverlay(tracker, {
            windowGroup,
            animationsEnabled: () => false,
            createActor: () => mockActor,
        });

        overlay.show(emissions[0]); // 2x HiDPI dark: borderWidth=6, cssBorderWidth=3
        assertEqual(styleCalls.length, 1);
        assert(styleCalls[0].includes('border-width: 3px;'), 'Overlay must use logical cssBorderWidth instead of pre-scaled borderWidth');
        assert(styleCalls[0].includes('rgba(255, 255, 255, 0.10)'), 'Dark state must use dark focus border style');

        // Identical state does not re-invoke set_style
        overlay.show(emissions[0]);
        assertEqual(styleCalls.length, 1);

        // Switching to Light theme invalidates styleKey and applies light inline style
        overlay.show({...emissions[0], dark: false, highContrast: false});
        assertEqual(styleCalls.length, 2);
        assert(styleCalls[1].includes('rgba(0, 0, 0, 0.12)'), 'Light state must update inline style');

        // Switching to High-Contrast invalidates styleKey and disables glow
        overlay.show({...emissions[0], dark: false, highContrast: true});
        assertEqual(styleCalls.length, 3);
        assert(styleCalls[2].includes('box-shadow: none;'), 'High-Contrast state must remove glow');
        assert(styleCalls[2].includes('rgba(120, 174, 237, 1)'), 'High-Contrast state must use opaque stroke');

        tracker.dispose();
        assertEqual(themeContext.countFor('notify::scale-factor'), 0, 'notify::scale-factor must disconnect on dispose');

        // Unavailable or disposed themeContext safely falls back to scale 1
        const tracker2 = new ResourceTracker();
        const disposedCtx = {
            get scale_factor() {
                throw new Error('disposed');
            },
        };
        const fallbackEmissions = [];
        new FocusBorderService(tracker2, settings, {
            display,
            workspaceManager: null,
            layoutManager: null,
            overview: null,
            normalWindowType: 0,
            themeContext: disposedCtx,
            onFocusBorderChange: state => fallbackEmissions.push(state),
        });
        assertEqual(fallbackEmissions.length, 1);
        assertEqual(fallbackEmissions[0].borderWidth, 3);
        assertEqual(fallbackEmissions[0].cssBorderWidth, 3);
        tracker2.dispose();
    });

    test('FocusBorderOverlay attaches to global.window_group below shell chrome and stacks above focused MetaWindowActor', async () => {
        const [overlaySrc, cssSrc, extSrc] = await Promise.all([
            readTextFile('extensions/inset/ui/focusBorderOverlay.js'),
            readTextFile('extensions/inset/stylesheet.css'),
            readTextFile('extensions/inset/extension.js'),
        ]);

        assert(
            overlaySrc.includes('globalThis.global?.window_group'),
            'FocusBorderOverlay must attach to global.window_group'
        );
        assert(
            !overlaySrc.includes('Main.layoutManager?.uiGroup') && !overlaySrc.includes('this._getUiGroup'),
            'FocusBorderOverlay must NOT attach to Main.layoutManager.uiGroup'
        );
        assert(
            overlaySrc.includes('windowGroup.set_child_above_sibling(actor, windowActor)'),
            'FocusBorderOverlay must stack directly above focused windowActor in window_group'
        );
        assert(
            overlaySrc.includes('windowActor.get_parent?.() === windowGroup'),
            'FocusBorderOverlay must verify windowActor parent before calling set_child_above_sibling'
        );
        assert(
            overlaySrc.includes('nomon-inset-focus-border-tiled'),
            'FocusBorderOverlay must toggle tiled style class for sharp tiled window corners'
        );
        assert(
            cssSrc.includes('.nomon-inset-focus-border-tiled'),
            'stylesheet.css must define .nomon-inset-focus-border-tiled'
        );
        assert(
            cssSrc.includes('box-shadow:'),
            'stylesheet.css must include subtle box-shadow styling on focus border'
        );
        assert(
            extSrc.includes('isWindowTiled:'),
            'extension.js must wire isWindowTiled into FocusBorderService'
        );
    });

    test('FocusBorderService emits windowActor, tracks display restacked, and propagates tiled corner radius', async () => {
        const [{default: GLib}, {ResourceTracker}, {FocusBorderService}] = await Promise.all([
            import('gi://GLib'),
            import('../shared/lifecycle.js'),
            import('../extensions/inset/services/focusBorderService.js'),
        ]);

        const flushIdle = () => new Promise(resolve => {
            GLib.idle_add(GLib.PRIORITY_LOW, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });

        const createEmitter = () => {
            const handlers = new Map();
            let nextId = 1;
            return {
                connect(signal, cb) {
                    const id = nextId++;
                    handlers.set(id, {signal, cb});
                    return id;
                },
                disconnect(id) {
                    handlers.delete(id);
                },
                emit(signal, ...args) {
                    for (const entry of [...handlers.values()]) {
                        if (entry.signal === signal)
                            entry.cb(this, ...args);
                    }
                },
            };
        };

        const tracker = new ResourceTracker();
        const mockWindowActor = {id: 'window-actor-1'};
        let tiledFlag = true;
        const win = {
            ...createEmitter(),
            minimized: false,
            fullscreen: false,
            maximized_horizontally: false,
            maximized_vertically: false,
            get_window_type: () => 0,
            is_on_all_workspaces: () => true,
            get_monitor: () => 0,
            get_frame_rect: () => ({x: 8, y: 40, width: 620, height: 672}),
            get_compositor_private: () => mockWindowActor,
        };
        const display = {
            ...createEmitter(),
            get_focus_window: () => win,
        };
        const settings = {
            settings_schema: {has_key: () => true},
            get_boolean: key => key === 'focus-border-enabled',
            get_int: () => 2,
            get_string: () => '#78aeed',
        };
        const emissions = [];

        new FocusBorderService(tracker, settings, {
            display,
            workspaceManager: null,
            layoutManager: null,
            overview: {...createEmitter(), visible: false},
            normalWindowType: 0,
            getStageScaleFactor: () => 1,
            isWindowTiled: () => tiledFlag,
            onFocusBorderChange: state => emissions.push(state),
        });

        assertEqual(emissions.length, 1);
        assertEqual(emissions[0].windowActor, mockWindowActor, 'Emitted state must include focused windowActor');
        assertEqual(emissions[0].isTiled, true);
        assertEqual(emissions[0].cornerRadius, TILED_FOCUS_BORDER_RADIUS);

        // Restack triggers a coalesced sync so overlay re-stacks above windowActor
        emissions.length = 0;
        tiledFlag = false;
        display.emit('restacked');
        display.emit('restacked');
        assertEqual(emissions.length, 0, 'Restacked bursts should coalesce on idle');
        await flushIdle();
        assertEqual(emissions.length, 1);
        assertEqual(emissions[0].windowActor, mockWindowActor);
        assertEqual(emissions[0].isTiled, false);
        assertEqual(emissions[0].cornerRadius, FLOATING_FOCUS_BORDER_RADIUS);

        // Maximized transition updates corner radius immediately
        win.maximized_horizontally = true;
        win.maximized_vertically = true;
        win.emit('notify::maximized-horizontally');
        assertEqual(emissions[emissions.length - 1].isMaximized, true);
        assertEqual(emissions[emissions.length - 1].cornerRadius, MAXIMIZED_FOCUS_BORDER_RADIUS);

        tracker.dispose();
    });

    test('shouldRestoreOnMaximize guards against premature restore before padded bounds are confirmed and WindowInsetService settles async Mutter 51 unmaximize', async () => {
        // Unconfirmed padded bounds must NEVER trigger fallback restore (prevents 960x516 jump)
        assertEqual(
            shouldRestoreOnMaximize({
                isPaddedMaximized: true,
                hasObservedUnmaximized: true,
                hasConfirmedPaddedBounds: false,
                elapsedMs: 1000,
            }),
            false
        );
        assertEqual(
            shouldRestoreOnMaximize({
                isPaddedMaximized: true,
                hasObservedUnmaximized: true,
                hasConfirmedPaddedBounds: true,
                elapsedMs: 400,
            }),
            true
        );

        const serviceSrc = await readTextFile('extensions/inset/services/windowInsetService.js');
        assert(
            serviceSrc.includes('hasConfirmedPaddedBounds: Boolean(meta?.confirmedPaddedBounds)'),
            'WindowInsetService must pass hasConfirmedPaddedBounds to shouldRestoreOnMaximize'
        );
        assert(
            serviceSrc.includes('_attachPostUnmaximizeSettle('),
            'WindowInsetService must attach bounded post-unmaximize settle watcher'
        );
        assert(
            serviceSrc.includes('this._clearSettleScope(metaWindow)'),
            'WindowInsetService must clear post-unmaximize settle scope on grab-op-begin, untrack, and fullscreen'
        );
        assert(
            serviceSrc.includes('MAX_POST_UNMAXIMIZE_SETTLE_REAPPLIES'),
            'WindowInsetService must bound post-unmaximize settle retries to prevent infinite loops'
        );
        assert(
            serviceSrc.includes('fromFirstFrame && this._paddedMaximized.has(metaWindow)'),
            'WindowInsetService first-frame handler must recover unconfirmed auto-padded windows'
        );
    });

    test('WindowMotionService emits FLIP start, retarget, and stop callbacks with transform parameters', async () => {
        const [{ResourceTracker}, {WINDOW_TRANSITION_DURATION_MS, WindowMotionService}] = await Promise.all([
            import('../shared/lifecycle.js'),
            import('../extensions/inset/services/windowMotionService.js'),
        ]);

        const createActor = () => {
            let nextId = 1;
            const listeners = new Map();
            const easeCalls = [];
            return {
                translation_x: 0,
                translation_y: 0,
                scale_x: 1,
                scale_y: 1,
                easeCalls,
                set_pivot_point() {},
                remove_transition() {},
                ease(opts) {
                    easeCalls.push(opts);
                },
                connect(signal, cb) {
                    const id = nextId++;
                    listeners.set(id, {signal, cb});
                    return id;
                },
                disconnect(id) {
                    listeners.delete(id);
                },
                emit(signal) {
                    for (const entry of [...listeners.values()]) {
                        if (entry.signal === signal)
                            entry.cb(this);
                    }
                },
            };
        };

        const createWindow = (actor, frameRect) => ({
            frameRect: {...frameRect},
            get_compositor_private: () => actor,
            get_frame_rect: () => ({...frameRect}),
            connect: () => 1,
            disconnect() {},
        });

        const tracker = new ResourceTracker();
        const starts = [];
        const stops = [];
        const service = new WindowMotionService(tracker, {
            animationsEnabled: () => true,
            animationMode: 19,
            onFlipStart: event => starts.push(event),
            onFlipStop: event => stops.push(event),
        });

        const actor1 = createActor();
        const win1 = createWindow(actor1, {x: 400, y: 0, width: 800, height: 600});
        service.animateWindow(win1, {x: 0, y: 0, width: 400, height: 600}, {x: 400, y: 0, width: 800, height: 600});

        assertEqual(starts.length, 1);
        assertEqual(starts[0].windowActor, actor1);
        assertEqual(starts[0].translationX, -400);
        assertEqual(starts[0].translationY, 0);
        assertEqual(starts[0].scaleX, 0.5);
        assertEqual(starts[0].scaleY, 1);
        assertEqual(starts[0].duration, WINDOW_TRANSITION_DURATION_MS);
        assertEqual(starts[0].mode, 19);
        assertEqual(stops.length, 0);

        // Retarget mid-animation emits a new FLIP start
        actor1.translation_x = -200;
        actor1.scale_x = 0.75;
        const win1Retarget = createWindow(actor1, {x: 800, y: 0, width: 800, height: 600});
        service.animateWindow(win1Retarget, {x: 400, y: 0, width: 800, height: 600}, {x: 800, y: 0, width: 800, height: 600});
        assertEqual(starts.length, 2);
        assertEqual(starts[1].windowActor, actor1);
        assertEqual(starts[1].duration, WINDOW_TRANSITION_DURATION_MS);

        // Stale onStopped from first ease does not emit stop
        actor1.easeCalls[0].onStopped();
        assertEqual(stops.length, 0);

        // Current onStopped emits stop
        actor1.easeCalls[1].onStopped();
        assertEqual(stops.length, 1);
        assertEqual(stops[0].windowActor, actor1);

        // Active transition stopped on tracker.dispose()
        const actor2 = createActor();
        const win2 = createWindow(actor2, {x: 200, y: 0, width: 600, height: 600});
        service.animateWindow(win2, {x: 0, y: 0, width: 600, height: 600}, {x: 200, y: 0, width: 600, height: 600});
        assertEqual(starts.length, 3);
        tracker.dispose();
        assertEqual(stops.length, 2);
        assertEqual(stops[1].windowActor, actor2);
    });

    test('FocusBorderOverlay applies GPU FLIP transforms, separates opacity, clears on focus change/hide, and respects reduced motion', async () => {
        const [{ResourceTracker}, {FocusBorderOverlay}] = await Promise.all([
            import('../shared/lifecycle.js'),
            import('../extensions/inset/ui/focusBorderOverlay.js'),
        ]);

        const createMockBorderActor = () => {
            const easeCalls = [];
            const removedTransitions = [];
            let parent = null;
            const actor = {
                visible: false,
                opacity: 0,
                translation_x: 0,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                pivot: null,
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                style: '',
                easeCalls,
                removedTransitions,
                get_parent: () => parent,
                _setParent: p => { parent = p; },
                set_position(x, y) { this.x = x; this.y = y; },
                set_size(w, h) { this.width = w; this.height = h; },
                set_style(s) { this.style = s; },
                add_style_class_name() {},
                remove_style_class_name() {},
                set_pivot_point(x, y) { this.pivot = [x, y]; },
                remove_transition(name) { removedTransitions.push(name); },
                remove_all_transitions() { removedTransitions.push('*'); },
                ease(opts) { easeCalls.push(opts); },
                destroy() {},
            };
            return actor;
        };

        const createMockWindowGroup = () => {
            const children = [];
            return {
                children,
                add_child(child) {
                    children.push(child);
                    child._setParent?.(this);
                },
                remove_child(child) {
                    const idx = children.indexOf(child);
                    if (idx >= 0)
                        children.splice(idx, 1);
                    child._setParent?.(null);
                },
                set_child_above_sibling() {},
            };
        };

        // 1. Animations enabled: opacity fade-in and FLIP transform are separated
        const tracker = new ResourceTracker();
        const windowGroup = createMockWindowGroup();
        const borderActor = createMockBorderActor();
        const winActorA = {id: 'win-a', get_parent: () => windowGroup};
        const winActorB = {id: 'win-b', get_parent: () => windowGroup};

        const overlay = new FocusBorderOverlay(tracker, {
            windowGroup,
            animationsEnabled: () => true,
            createActor: () => borderActor,
        });

        overlay.show({
            rect: {x: 400, y: 0, width: 800, height: 600},
            borderWidth: 2,
            borderColor: '#78aeed',
            windowActor: winActorA,
            isTiled: true,
        });

        assertEqual(borderActor.visible, true);
        assertEqual(borderActor.easeCalls.length, 1);
        assertEqual(borderActor.easeCalls[0].opacity, 255);
        assert(!borderActor.removedTransitions.includes('*'), 'show() must not call blanket remove_all_transitions()');

        const applied = overlay.applyFlipTransform({
            translationX: -400,
            translationY: 0,
            scaleX: 0.5,
            scaleY: 1.0,
            duration: 180,
            mode: 19,
        });
        assertEqual(applied, true);
        assertDeepEqual(borderActor.pivot, [0, 0]);
        assertEqual(borderActor.translation_x, -400);
        assertEqual(borderActor.scale_x, 0.5);
        assertEqual(borderActor.easeCalls.length, 2);
        assertEqual(borderActor.easeCalls[1].translation_x, 0);
        assertEqual(borderActor.easeCalls[1].translation_y, 0);
        assertEqual(borderActor.easeCalls[1].scale_x, 1.0);
        assertEqual(borderActor.easeCalls[1].scale_y, 1.0);
        assertEqual(borderActor.easeCalls[1].duration, 180);
        assertEqual(borderActor.easeCalls[1].mode, 19);
        assert(!('x' in borderActor.easeCalls[1]) && !('width' in borderActor.easeCalls[1]), 'FLIP must only animate GPU-composited properties');

        // Switching focus to a different windowActor clears the active FLIP transform
        overlay.show({
            rect: {x: 0, y: 0, width: 400, height: 600},
            borderWidth: 2,
            borderColor: '#78aeed',
            windowActor: winActorB,
            isTiled: true,
        });
        assertEqual(borderActor.translation_x, 0);
        assertEqual(borderActor.scale_x, 1.0);

        // Stale onStopped from winActorA does not interfere after winActorB starts a new FLIP
        overlay.applyFlipTransform({
            translationX: 120,
            translationY: 40,
            scaleX: 1.2,
            scaleY: 0.9,
            duration: 180,
            mode: 19,
        });
        borderActor.easeCalls[1].onStopped();
        assertEqual(borderActor.translation_x, 120, 'stale FLIP onStopped must not reset newer FLIP');

        // hide() clears FLIP transforms and hides actor
        overlay.hide();
        assertEqual(borderActor.translation_x, 0);
        assertEqual(borderActor.translation_y, 0);
        assertEqual(borderActor.scale_x, 1.0);
        assertEqual(borderActor.scale_y, 1.0);
        assertEqual(borderActor.visible, false);
        tracker.dispose();

        // 2. Reduced motion: animationsEnabled=false never calls .ease()
        const rmTracker = new ResourceTracker();
        const rmGroup = createMockWindowGroup();
        const rmActor = createMockBorderActor();
        const rmOverlay = new FocusBorderOverlay(rmTracker, {
            windowGroup: rmGroup,
            animationsEnabled: () => false,
            createActor: () => rmActor,
        });

        rmOverlay.show({
            rect: {x: 100, y: 50, width: 600, height: 400},
            borderWidth: 2,
            borderColor: '#78aeed',
            windowActor: {id: 'win-rm', get_parent: () => rmGroup},
        });
        assertEqual(rmActor.visible, true);
        assertEqual(rmActor.opacity, 255);
        assertEqual(rmActor.easeCalls.length, 0, 'FocusBorderOverlay.show() must skip .ease() when animations are disabled');

        const rmFlip = rmOverlay.applyFlipTransform({
            translationX: -100,
            translationY: 0,
            scaleX: 0.8,
            scaleY: 1.0,
            duration: 180,
            mode: 19,
        });
        assertEqual(rmFlip, false);
        assertEqual(rmActor.easeCalls.length, 0, 'FocusBorderOverlay.applyFlipTransform() must skip .ease() when animations are disabled');
        rmTracker.dispose();

        // 3. Extension wiring contract & unidirectional layering
        const [extSrc, overlaySrc] = await Promise.all([
            readTextFile('extensions/inset/extension.js'),
            readTextFile('extensions/inset/ui/focusBorderOverlay.js'),
        ]);
        assert(
            extSrc.includes('onFlipStart:') && extSrc.includes('focusBorderOverlay.applyFlipTransform('),
            'extension.js must bridge WindowMotionService onFlipStart to focusBorderOverlay.applyFlipTransform'
        );
        assert(
            extSrc.includes('onFlipStop:') && extSrc.includes('focusBorderOverlay.clearFlipTransform('),
            'extension.js must bridge WindowMotionService onFlipStop to focusBorderOverlay.clearFlipTransform'
        );
        assert(
            !/from\s+['"]\.\.\/services\/|import\s*\(\s*['"]\.\.\/services\//.test(overlaySrc),
            'focusBorderOverlay.js must never import from ../services/'
        );
    });
});

describe('insetGeometry: multi-monitor pre-maximize bounds clamping & zero-top-strut panel height', () => {
    test('clampRectToWorkArea preserves in-bounds rects on the same monitor and clamps oversized rects', () => {
        const workArea = {x: 0, y: 32, width: 1920, height: 1048};

        // Already inside workArea -> exact preservation
        const inside = {x: 200, y: 120, width: 900, height: 600};
        assertDeepEqual(
            clampRectToWorkArea(inside, workArea, {sourceWorkArea: workArea}),
            inside
        );

        // Oversized rect from a larger 4K monitor -> shrunk and placed inside target workArea
        const oversized = {x: 2500, y: 1600, width: 2800, height: 1600};
        assertDeepEqual(
            clampRectToWorkArea(oversized, workArea),
            {x: 0, y: 32, width: 1920, height: 1048}
        );

        // Off-screen rect (e.g. disconnected external monitor to the right or left)
        const offRight = {x: 2200, y: 150, width: 800, height: 600};
        assertDeepEqual(
            clampRectToWorkArea(offRight, workArea),
            {x: 1120, y: 150, width: 800, height: 600}
        );

        const offLeft = {x: -1200, y: -200, width: 800, height: 600};
        assertDeepEqual(
            clampRectToWorkArea(offLeft, workArea),
            {x: 0, y: 32, width: 800, height: 600}
        );
    });

    test('clampRectToWorkArea preserves relative offset from sourceWorkArea across monitors', () => {
        const sourceWorkArea = {x: 0, y: 32, width: 1920, height: 1048};
        const secondaryWorkArea = {x: 1920, y: 0, width: 1280, height: 720};

        // Relative offset (100, 80) from sourceWorkArea -> preserved on secondaryWorkArea
        const rect = {x: 100, y: 112, width: 800, height: 500};
        assertDeepEqual(
            clampRectToWorkArea(rect, secondaryWorkArea, {sourceWorkArea}),
            {x: 2020, y: 80, width: 800, height: 500}
        );

        // Relative offset near bottom-right of larger monitor -> clamped strictly inside smaller monitor
        const bottomRight = {x: 1000, y: 400, width: 800, height: 500};
        const clamped = clampRectToWorkArea(bottomRight, secondaryWorkArea, {sourceWorkArea});
        assertDeepEqual(clamped, {x: 2400, y: 220, width: 800, height: 500});
        assert(clamped.x >= secondaryWorkArea.x);
        assert(clamped.y >= secondaryWorkArea.y);
        assert(clamped.x + clamped.width <= secondaryWorkArea.x + secondaryWorkArea.width);
        assert(clamped.y + clamped.height <= secondaryWorkArea.y + secondaryWorkArea.height);
    });

    test('clampRectToWorkArea enforces minWidth/minHeight and rejects invalid inputs', () => {
        const tinyWorkArea = {x: 10, y: 20, width: 50, height: 40};
        assertDeepEqual(
            clampRectToWorkArea({x: 0, y: 0, width: 10, height: 10}, tinyWorkArea),
            {x: 10, y: 20, width: 50, height: 40}
        );

        const normalArea = {x: 0, y: 0, width: 1000, height: 800};
        assertDeepEqual(
            clampRectToWorkArea({x: 50, y: 60, width: 20, height: 30}, normalArea, {minWidth: 120, minHeight: 90}),
            {x: 50, y: 60, width: 120, height: 90}
        );

        assertEqual(clampRectToWorkArea(null, normalArea), null);
        assertEqual(clampRectToWorkArea({x: 0, y: 0, width: 0, height: 100}, normalArea), null);
        assertEqual(clampRectToWorkArea({x: 0, y: 0, width: 100, height: 100}, null), null);
        assertEqual(clampRectToWorkArea({x: NaN, y: 0, width: 100, height: 100}, normalArea), null);
    });

    test('resolveTopPanelLogicalHeight returns 0 when workArea has zero or negative top strut even if panelBox has positive height', () => {
        // Bottom or side panel layout: workArea.y === monitor.y while panelBox still reports positive height
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {x: 0, y: 0, width: 1920, height: 1080},
                workArea: {x: 0, y: 0, width: 1920, height: 1032},
                panelBox: {y: 1032, height: 48, visible: true},
                scaleFactor: 1,
            }),
            0
        );

        // Side panel layout on stacked monitor (non-zero monitor.y)
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {x: 0, y: 1080, width: 1920, height: 1080},
                workArea: {x: 48, y: 1080, width: 1872, height: 1080},
                panelBox: {y: 1080, height: 48, visible: true},
                scaleFactor: 2,
            }),
            0
        );

        // Defensive negative top strut also returns 0
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {y: 100},
                workArea: {y: 90},
                panelBox: {y: 0, height: 32, visible: true},
                scaleFactor: 1,
            }),
            0
        );

        // Integrates cleanly with computeIslandClearance when hideTopPanel is false and top strut is 0
        assertEqual(
            computeIslandClearance({
                hideTopPanel: false,
                topMargin: 8,
                compactHeight: 32,
                topPanelHeight: 0,
            }),
            40
        );
    });

    test('resolveTopPanelLogicalHeight computes scaled positive top strut and only falls back when monitor or workArea is unavailable', () => {
        // Standard top bar at 1x and 2x HiDPI and 1.25x fractional scaling
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {x: 0, y: 0, width: 1920, height: 1080},
                workArea: {x: 0, y: 32, width: 1920, height: 1048},
                panelBox: {y: 0, height: 48, visible: true},
                scaleFactor: 1,
            }),
            32
        );
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {x: 0, y: 0, width: 3840, height: 2160},
                workArea: {x: 0, y: 64, width: 3840, height: 2096},
                scaleFactor: 2,
            }),
            32
        );
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {x: 0, y: 1080, width: 1920, height: 1080},
                workArea: {x: 0, y: 1120, width: 1920, height: 1040},
                scaleFactor: 1.25,
            }),
            32
        );

        // Missing workArea -> falls back to visible top-aligned panelBox.height
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {y: 0},
                workArea: null,
                panelBox: {y: 0, height: 36, visible: true},
                scaleFactor: 1,
            }),
            36
        );
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: null,
                workArea: null,
                panelBox: {height: 72, visible: true},
                scaleFactor: 2,
            }),
            36
        );

        // Missing workArea with hidden or bottom-aligned panelBox -> falls back to DEFAULT_TOP_PANEL_HEIGHT_PX
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {y: 0},
                workArea: null,
                panelBox: {y: 0, height: 36, visible: false},
                scaleFactor: 1,
            }),
            DEFAULT_TOP_PANEL_HEIGHT_PX
        );
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: {y: 0},
                workArea: null,
                panelBox: {y: 1032, height: 48, visible: true},
                scaleFactor: 1,
            }),
            DEFAULT_TOP_PANEL_HEIGHT_PX
        );
        assertEqual(
            resolveTopPanelLogicalHeight({
                monitor: null,
                workArea: null,
                panelBox: null,
                scaleFactor: 0,
            }),
            DEFAULT_TOP_PANEL_HEIGHT_PX
        );
    });

    test('WindowInsetService and EnvironmentSyncService wire multi-monitor bounds clamping and panel height resolution', async () => {
        const [insetServiceSrc, envSyncSrc] = await Promise.all([
            readTextFile('extensions/inset/services/windowInsetService.js'),
            readTextFile('extensions/inset/services/environmentSyncService.js'),
        ]);

        assert(
            insetServiceSrc.includes('clampRectToWorkArea('),
            'WindowInsetService must use clampRectToWorkArea'
        );
        assert(
            insetServiceSrc.includes('this._adaptPreMaximizeBoundsToMonitor(metaWindow, monitorIndex)'),
            'WindowInsetService window-entered-monitor handler must adapt pre-maximize bounds to the new monitor'
        );
        assert(
            insetServiceSrc.includes('workArea: ctx?.workArea ?? null'),
            'WindowInsetService._recordPreMaximizeBounds must store source monitor workArea alongside saved rect'
        );
        assert(
            envSyncSrc.includes('resolveTopPanelLogicalHeight({'),
            'EnvironmentSyncService._getTopPanelLogicalHeight must delegate to resolveTopPanelLogicalHeight'
        );
    });
});
