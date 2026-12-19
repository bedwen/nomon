/**
 * tests/frame.test.js
 *
 * Unit and architectural contract tests for Nomon Frame (extensions/frame/):
 * - Pure geometry and gap-aware tiling math (half, quarter, padded fill)
 * - Nomon Island top clearance (primary vs secondary monitor, custom clearance)
 * - Fractional scaling and multi-monitor work area offsets
 * - Window eligibility filters and auto-pad maximize policy
 * - Per-window ReentrancyGuard tokens, suppression windows, and idempotency
 * - Unidirectional SOLID layering, GNOME Shell 50 safety, and schema/prefs contracts
 */

import GLib from 'gi://GLib';
import System from 'system';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    runSuites,
    test,
} from './harness.js';
import {listDirectory, readTextFile} from '../shared/async.js';
import {
    TILING_ACTIONS,
    TILING_SLOTS,
    getTilingAction,
    isValidSlot,
} from '../extensions/frame/logic/tilingSlots.js';
import {
    DEFAULT_ISLAND_TOP_CLEARANCE,
    computeEffectiveGaps,
    computePaddedWorkArea,
    computeSlotGeometry,
    isGeometryAlreadyApplied,
    sanitizeGap,
} from '../extensions/frame/logic/frameGeometry.js';
import {
    WINDOW_TYPE_NORMAL,
    isEligibleWindow,
    isFullyMaximized,
    isMaximizedAny,
    shouldAutoPadWindow,
} from '../extensions/frame/logic/windowPolicy.js';
import {
    DEFAULT_SUPPRESSION_MS,
    ReentrancyGuard,
} from '../extensions/frame/logic/reentrancyPolicy.js';

describe('Nomon Frame - Tiling Slot Registry', () => {
    test('defines all 9 tiling actions with unique slots and setting keys', () => {
        assertEqual(TILING_ACTIONS.length, 9);

        const slots = new Set(TILING_ACTIONS.map(a => a.slot));
        const keys = new Set(TILING_ACTIONS.map(a => a.settingKey));
        assertEqual(slots.size, 9);
        assertEqual(keys.size, 9);

        for (const slot of Object.values(TILING_SLOTS)) {
            assertEqual(isValidSlot(slot), true, `slot ${slot} should be valid`);
            const action = getTilingAction(slot);
            assert(action !== null, `action metadata missing for ${slot}`);
            assert(action.settingKey.startsWith('tile-'), `unexpected key ${action.settingKey}`);
        }

        assertEqual(isValidSlot('unknown-slot'), false);
        assertEqual(getTilingAction('unknown-slot'), null);
    });
});

describe('Nomon Frame - Pure Geometry & Gap-Aware Tiling Math', () => {
    test('computes padded fill geometry with outer gaps', () => {
        const workArea = {x: 0, y: 0, width: 1920, height: 1080};
        const rect = computeSlotGeometry(workArea, TILING_SLOTS.FILL, {
            topGap: 16,
            bottomGap: 20,
            sideGap: 12,
            innerGap: 10,
            respectIslandTopGap: false,
        });

        assertDeepEqual(rect, {
            x: 12,
            y: 16,
            width: 1896,
            height: 1044,
        });
    });

    test('computes left/right and top/bottom halves with exact inner-gap separation', () => {
        const workArea = {x: 0, y: 0, width: 1920, height: 1080};
        const gaps = {topGap: 12, bottomGap: 12, sideGap: 12, innerGap: 16, respectIslandTopGap: false};

        const fill = computeSlotGeometry(workArea, TILING_SLOTS.FILL, gaps);
        const left = computeSlotGeometry(workArea, TILING_SLOTS.LEFT, gaps);
        const right = computeSlotGeometry(workArea, TILING_SLOTS.RIGHT, gaps);
        const top = computeSlotGeometry(workArea, TILING_SLOTS.TOP, gaps);
        const bottom = computeSlotGeometry(workArea, TILING_SLOTS.BOTTOM, gaps);

        // Horizontal halves: exact inner gap and outer edge alignment
        assertEqual(left.x, fill.x);
        assertEqual(right.x - (left.x + left.width), 16);
        assertEqual(right.x + right.width, fill.x + fill.width);
        assertEqual(left.y, fill.y);
        assertEqual(right.y, fill.y);
        assertEqual(left.height, fill.height);
        assertEqual(right.height, fill.height);

        // Vertical halves: exact inner gap and outer edge alignment
        assertEqual(top.y, fill.y);
        assertEqual(bottom.y - (top.y + top.height), 16);
        assertEqual(bottom.y + bottom.height, fill.y + fill.height);
        assertEqual(top.x, fill.x);
        assertEqual(bottom.x, fill.x);
        assertEqual(top.width, fill.width);
        assertEqual(bottom.width, fill.width);
    });

    test('computes all four quarters with zero overlap and exact inner-gap symmetry', () => {
        const workArea = {x: 0, y: 32, width: 2560, height: 1408};
        const gaps = {topGap: 10, bottomGap: 14, sideGap: 18, innerGap: 12, respectIslandTopGap: false};

        const fill = computeSlotGeometry(workArea, TILING_SLOTS.FILL, gaps);
        const tl = computeSlotGeometry(workArea, TILING_SLOTS.TOP_LEFT, gaps);
        const tr = computeSlotGeometry(workArea, TILING_SLOTS.TOP_RIGHT, gaps);
        const bl = computeSlotGeometry(workArea, TILING_SLOTS.BOTTOM_LEFT, gaps);
        const br = computeSlotGeometry(workArea, TILING_SLOTS.BOTTOM_RIGHT, gaps);

        assertEqual(tl.x, fill.x);
        assertEqual(tl.y, fill.y);
        assertEqual(tr.x - (tl.x + tl.width), 12);
        assertEqual(tr.x + tr.width, fill.x + fill.width);
        assertEqual(bl.y - (tl.y + tl.height), 12);
        assertEqual(br.y - (tr.y + tr.height), 12);
        assertEqual(bl.y + bl.height, fill.y + fill.height);
        assertEqual(br.y + br.height, fill.y + fill.height);
        assertEqual(br.x + br.width, fill.x + fill.width);
        assertEqual(bl.x, tl.x);
        assertEqual(br.x, tr.x);
    });

    test('adds Nomon Island top clearance only when respect-island-top-gap is enabled on primary monitor', () => {
        const workArea = {x: 0, y: 0, width: 1920, height: 1080};

        const primaryWithIsland = computeSlotGeometry(workArea, TILING_SLOTS.FILL, {
            topGap: 12,
            bottomGap: 12,
            sideGap: 12,
            respectIslandTopGap: true,
            isPrimaryMonitor: true,
        });
        assertEqual(primaryWithIsland.y, 12 + DEFAULT_ISLAND_TOP_CLEARANCE);
        assertEqual(primaryWithIsland.height, 1080 - (12 + DEFAULT_ISLAND_TOP_CLEARANCE) - 12);

        const primaryCustomClearance = computeEffectiveGaps({
            topGap: 10,
            bottomGap: 10,
            sideGap: 10,
            innerGap: 8,
            respectIslandTopGap: true,
            islandTopClearance: 48,
            isPrimaryMonitor: true,
        });
        assertEqual(primaryCustomClearance.top, 58);

        const secondaryMonitor = computeSlotGeometry(workArea, TILING_SLOTS.FILL, {
            topGap: 12,
            bottomGap: 12,
            sideGap: 12,
            respectIslandTopGap: true,
            isPrimaryMonitor: false,
        });
        assertEqual(secondaryMonitor.y, 12);
        assertEqual(secondaryMonitor.height, 1080 - 24);
    });

    test('handles fractional-scaling odd dimensions and negative/offset multi-monitor work areas cleanly', () => {
        // Fractional scaling (e.g. 125% on 1920x1080 -> 1535.6x863.4 with ubuntu-dock 48px left offset)
        const fractionalWorkArea = {x: 48.4, y: 0.2, width: 1487.3, height: 863.6};
        const gaps = {topGap: 11, bottomGap: 11, sideGap: 11, innerGap: 11, respectIslandTopGap: false};

        const fill = computeSlotGeometry(fractionalWorkArea, TILING_SLOTS.FILL, gaps);
        const left = computeSlotGeometry(fractionalWorkArea, TILING_SLOTS.LEFT, gaps);
        const right = computeSlotGeometry(fractionalWorkArea, TILING_SLOTS.RIGHT, gaps);
        const top = computeSlotGeometry(fractionalWorkArea, TILING_SLOTS.TOP, gaps);
        const bottom = computeSlotGeometry(fractionalWorkArea, TILING_SLOTS.BOTTOM, gaps);

        // Every coordinate and dimension must be an exact integer
        for (const r of [fill, left, right, top, bottom]) {
            assert(Number.isInteger(r.x) && Number.isInteger(r.y), 'x/y must be integers');
            assert(Number.isInteger(r.width) && Number.isInteger(r.height), 'width/height must be integers');
        }
        assertEqual(right.x - (left.x + left.width), 11);
        assertEqual(right.x + right.width, fill.x + fill.width);
        assertEqual(bottom.y - (top.y + top.height), 11);
        assertEqual(bottom.y + bottom.height, fill.y + fill.height);

        // Monitor placed to the left & above primary (negative workArea origin)
        const leftMonitor = {x: -1920, y: -120, width: 1920, height: 1080};
        const br = computeSlotGeometry(leftMonitor, TILING_SLOTS.BOTTOM_RIGHT, {
            topGap: 12,
            bottomGap: 12,
            sideGap: 12,
            innerGap: 12,
            respectIslandTopGap: true,
            isPrimaryMonitor: false,
        });
        assertEqual(br.x + br.width, -12);
        assertEqual(br.y + br.height, 948);
    });

    test('clamps excessive gaps safely on tiny work areas and rejects invalid inputs', () => {
        assertEqual(sanitizeGap(-10), 0);
        assertEqual(sanitizeGap(999), 128);
        assertEqual(computePaddedWorkArea(null), null);
        assertEqual(computePaddedWorkArea({x: 0, y: 0, width: 0, height: 500}), null);
        assertEqual(computeSlotGeometry({x: 0, y: 0, width: 800, height: 600}, 'invalid'), null);

        const tiny = computeSlotGeometry({x: 0, y: 0, width: 160, height: 140}, TILING_SLOTS.TOP_LEFT, {
            topGap: 120,
            bottomGap: 120,
            sideGap: 120,
            innerGap: 120,
            respectIslandTopGap: true,
        });
        assert(tiny !== null, 'tiny work area should still produce valid clamped rect');
        assert(tiny.width >= 1 && tiny.height >= 1, 'clamped rect must have positive dimensions');
    });
});

describe('Nomon Frame - Window Eligibility & Auto-Pad Policy', () => {
    const baseWindow = {
        windowType: WINDOW_TYPE_NORMAL,
        normalType: WINDOW_TYPE_NORMAL,
        isFullscreen: false,
        isOverrideRedirect: false,
        isSkipTaskbar: false,
        hasTransientParent: false,
        isAttachedDialog: false,
        isModal: false,
        allowsResize: true,
        allowsMove: true,
        isMinimized: false,
    };

    test('accepts standard resizable movable NORMAL windows', () => {
        assertEqual(isEligibleWindow(baseWindow), true);
    });

    test('rejects fullscreen, modal, dialog, transient, unresizable, unmovable, override-redirect, skip-taskbar, and minimized windows', () => {
        assertEqual(isEligibleWindow({...baseWindow, isFullscreen: true}), false);
        assertEqual(isEligibleWindow({...baseWindow, windowType: 3}), false); // DIALOG
        assertEqual(isEligibleWindow({...baseWindow, windowType: 4}), false); // MODAL_DIALOG
        assertEqual(isEligibleWindow({...baseWindow, isModal: true}), false);
        assertEqual(isEligibleWindow({...baseWindow, isAttachedDialog: true}), false);
        assertEqual(isEligibleWindow({...baseWindow, hasTransientParent: true}), false);
        assertEqual(isEligibleWindow({...baseWindow, isOverrideRedirect: true}), false);
        assertEqual(isEligibleWindow({...baseWindow, isSkipTaskbar: true}), false);
        assertEqual(isEligibleWindow({...baseWindow, allowsResize: false}), false);
        assertEqual(isEligibleWindow({...baseWindow, allowsMove: false}), false);
        assertEqual(isEligibleWindow({...baseWindow, isMinimized: true}), false);
    });

    test('evaluates maximize state and auto-pad-maximized decisions accurately', () => {
        assertEqual(isFullyMaximized({maximizedHorizontally: true, maximizedVertically: true}), true);
        assertEqual(isFullyMaximized({maximizedHorizontally: true, maximizedVertically: false}), false);
        assertEqual(isMaximizedAny({maximizedHorizontally: false, maximizedVertically: true}), true);
        assertEqual(isMaximizedAny({maximizedHorizontally: false, maximizedVertically: false}), false);

        assertEqual(shouldAutoPadWindow({
            autoPadEnabled: true,
            eligible: true,
            fullyMaximized: true,
            suppressed: false,
        }), true);
        assertEqual(shouldAutoPadWindow({
            autoPadEnabled: false,
            eligible: true,
            fullyMaximized: true,
            suppressed: false,
        }), false);
        assertEqual(shouldAutoPadWindow({
            autoPadEnabled: true,
            eligible: true,
            fullyMaximized: true,
            suppressed: true,
        }), false);
        assertEqual(shouldAutoPadWindow({
            autoPadEnabled: true,
            eligible: false,
            fullyMaximized: true,
            suppressed: false,
        }), false);
    });
});

describe('Nomon Frame - Re-entrancy Guard & Idempotency Policy', () => {
    test('invalidates stale operation tokens when a newer request supersedes an older idle callback', () => {
        const guard = new ReentrancyGuard({suppressionMs: 250});

        const t1 = guard.nextToken(101);
        assertEqual(guard.isCurrentToken(101, t1), true);

        const t2 = guard.nextToken(101);
        assertEqual(guard.isCurrentToken(101, t1), false);
        assertEqual(guard.isCurrentToken(101, t2), true);

        // Other windows remain independent
        const otherToken = guard.nextToken(202);
        assertEqual(guard.isCurrentToken(101, t2), true);
        assertEqual(guard.isCurrentToken(202, otherToken), true);

        guard.clearWindow(101);
        assertEqual(guard.isCurrentToken(101, t2), false);
        assertEqual(guard.isCurrentToken(202, otherToken), true);

        guard.clear();
        assertEqual(guard.size, 0);
    });

    test('suppresses re-entrant auto-pad signals during cooldown and expires cleanly', () => {
        const guard = new ReentrancyGuard({suppressionMs: DEFAULT_SUPPRESSION_MS});

        assertEqual(guard.isSuppressed(42, 1000), false);
        guard.suppress(42, 1000, 300);

        assertEqual(guard.isSuppressed(42, 1000), true);
        assertEqual(guard.isSuppressed(42, 1299), true);
        assertEqual(guard.isSuppressed(42, 1300), false);

        // Extending suppression keeps the later deadline
        guard.suppress(42, 2000, 400);
        guard.suppress(42, 2050, 100);
        assertEqual(guard.isSuppressed(42, 2350), true);
        assertEqual(guard.isSuppressed(42, 2400), false);
    });

    test('isGeometryAlreadyApplied() detects matching rects within fractional-scaling tolerance', () => {
        const target = {x: 12, y: 52, width: 942, height: 1016};

        assertEqual(isGeometryAlreadyApplied({x: 12, y: 52, width: 942, height: 1016}, target), true);
        assertEqual(isGeometryAlreadyApplied({x: 13, y: 51, width: 941, height: 1018}, target, 2), true);
        assertEqual(isGeometryAlreadyApplied({x: 15, y: 52, width: 942, height: 1016}, target, 2), false);
        assertEqual(isGeometryAlreadyApplied(null, target), false);
    });
});

describe('Nomon Frame - Architecture, Lifecycle & Schema Contracts', () => {
    test('enforces strict unidirectional layering in extensions/frame/', async () => {
        const [logicFiles, serviceFiles] = await Promise.all([
            listDirectory('extensions/frame/logic'),
            listDirectory('extensions/frame/services'),
        ]);

        assert(logicFiles.filter(f => f.endsWith('.js')).length >= 4, 'expected pure logic modules');
        assert(serviceFiles.filter(f => f.endsWith('.js')).length >= 4, 'expected service modules');

        for (const name of logicFiles.filter(f => f.endsWith('.js'))) {
            const src = await readTextFile(`extensions/frame/logic/${name}`);
            assert(!/from\s+['"]gi:\/\//.test(src), `logic/${name} must not import gi://`);
            assert(!/from\s+['"]resource:\/\/\//.test(src), `logic/${name} must not import resource:///`);
            assert(!/from\s+['"]\.\.\/ui\//.test(src), `logic/${name} must not import ../ui/`);
            assert(!/from\s+['"]\.\.\/services\//.test(src), `logic/${name} must not import ../services/`);
        }

        for (const name of serviceFiles.filter(f => f.endsWith('.js'))) {
            const src = await readTextFile(`extensions/frame/services/${name}`);
            assert(!/from\s+['"]\.\.\/ui\//.test(src), `services/${name} must not import ../ui/`);
        }
    });

    test('enforces GNOME Shell 50 safety: zero struts, deferred idle move_resize_frame, disposed guards, and clean disable()', async () => {
        const [applierSrc, trackerSrc, keybindingSrc, extSrc] = await Promise.all([
            readTextFile('extensions/frame/services/frameApplier.js'),
            readTextFile('extensions/frame/services/windowTrackerService.js'),
            readTextFile('extensions/frame/services/keybindingService.js'),
            readTextFile('extensions/frame/extension.js'),
        ]);

        assert(!applierSrc.includes('addChrome'), 'frameApplier.js must never reserve workspace struts or add chrome');
        assert(!extSrc.includes('addChrome'), 'extension.js must never reserve workspace struts or add chrome');
        assert(applierSrc.includes('isObjectDisposed'), 'frameApplier.js must guard disposed objects');
        assert(applierSrc.includes('this._tracker.idle('), 'frameApplier.js must defer move_resize_frame via ResourceTracker.idle');
        assert(applierSrc.includes('getWorkAreaForMonitor('), 'frameApplier.js must use Main.layoutManager.getWorkAreaForMonitor');

        assert(trackerSrc.includes('isObjectDisposed'), 'windowTrackerService.js must guard disposed objects');
        assert(trackerSrc.includes('createScope()'), 'windowTrackerService.js must use per-window child ResourceTracker scopes');

        assert(keybindingSrc.includes('Main.wm.addKeybinding('), 'keybindingService.js must register keybindings via Main.wm.addKeybinding');
        assert(keybindingSrc.includes('Main.wm.removeKeybinding('), 'keybindingService.js must clean up keybindings via Main.wm.removeKeybinding');

        assert(extSrc.includes('this._tracker?.dispose()'), 'extension.js must dispose ResourceTracker on disable()');
    });

    test('metadata.json, GSettings schema, and prefs.js align on UUID, schema ID, and all keys', async () => {
        const [metaRaw, schemaXml, prefsSrc] = await Promise.all([
            readTextFile('extensions/frame/metadata.json'),
            readTextFile('extensions/frame/schemas/org.gnome.shell.extensions.nomon-frame.gschema.xml'),
            readTextFile('extensions/frame/prefs.js'),
        ]);

        const meta = JSON.parse(metaRaw);
        assertEqual(meta.uuid, 'frame@nomon.local');
        assertEqual(meta.name, 'Nomon Frame');
        assertEqual(meta['settings-schema'], 'org.gnome.shell.extensions.nomon-frame');
        assert(Array.isArray(meta['shell-version']) && meta['shell-version'].includes('50'));

        const requiredKeys = [
            'auto-pad-maximized',
            'respect-island-top-gap',
            'top-gap',
            'bottom-gap',
            'side-gap',
            'inner-gap',
            ...TILING_ACTIONS.map(a => a.settingKey),
        ];

        for (const key of requiredKeys) {
            assert(
                schemaXml.includes(`name="${key}"`),
                `GSettings schema missing required key: ${key}`
            );
        }

        assert(prefsSrc.includes("'auto-pad-maximized'"), 'prefs.js must expose auto-pad-maximized');
        assert(prefsSrc.includes("'respect-island-top-gap'"), 'prefs.js must expose respect-island-top-gap');
        assert(prefsSrc.includes("'top-gap'"), 'prefs.js must expose top-gap');
        assert(prefsSrc.includes("'bottom-gap'"), 'prefs.js must expose bottom-gap');
        assert(prefsSrc.includes("'side-gap'"), 'prefs.js must expose side-gap');
        assert(prefsSrc.includes("'inner-gap'"), 'prefs.js must expose inner-gap');
        assert(prefsSrc.includes('TILING_ACTIONS'), 'prefs.js must expose all tiling shortcuts from TILING_ACTIONS');
    });
});

// Allow running this file standalone via `gjs -m tests/frame.test.js`
if (System.programInvocationName?.endsWith('frame.test.js')) {
    const loop = new GLib.MainLoop(null, false);
    let exitCode = 1;

    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        runSuites()
            .then(({failed}) => {
                exitCode = failed === 0 ? 0 : 1;
            })
            .catch(err => {
                printerr(`Fatal test error: ${err?.message ?? err}`);
                if (err?.stack)
                    printerr(err.stack);
                exitCode = 1;
            })
            .finally(() => {
                loop.quit();
            });
        return GLib.SOURCE_REMOVE;
    });

    loop.run();
    System.exit(exitCode);
}
