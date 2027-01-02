/**
 * tests/gnome50Fixes.test.js
 *
 * Comprehensive GJS unit and integration-contract tests covering:
 * 1. Fullscreen top-edge pointer reveal (isPointerInTopRevealZone + TopEdgeBarrier dual-trigger & HiDPI contracts)
 * 2. Outside-click collapse of expanded island (classifyExpandedDismissEvent + pushModal/get_event_actor/ActionMode.POPUP contracts)
 * 3. Compact pill clock truncation fix (Pango.EllipsizeMode.NONE, battery/clock relayout, border allowance, spacer removal)
 * 4. Workspace indicator style preference (normalizeWorkspaceIndicatorStyle, computeCompactDotWindow, schema/prefs/UI/CSS contracts)
 * 5. Quick Settings / Calendar close-animation anchor restore (shouldRestoreMenuAnchor + ShellMenuService deferred restore contracts)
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
import {readTextFile} from '../shared/async.js';
import {
    classifyExpandedDismissEvent,
    isPointerInTopRevealZone,
    shouldRestoreMenuAnchor,
} from '../extensions/island/logic/fullscreenPolicy.js';
import {
    DEFAULT_COMPACT_HEIGHT,
    MAX_COMPACT_HEIGHT,
    MIN_COMPACT_HEIGHT,
    computeCompactPillStyle,
    resolveCompactHeight,
} from '../extensions/island/logic/pillStyleLogic.js';
import {
    MAX_COMPACT_WORKSPACE_DOTS,
    WORKSPACE_INDICATOR_STYLES,
    computeCompactDotWindow,
    normalizeWorkspaceIndicatorStyle,
} from '../extensions/island/logic/workspaceLogic.js';

describe('1. Fullscreen Top-Edge Pointer Reveal & Top Reveal Zone', () => {
    test('isPointerInTopRevealZone() covers the topMargin gap above the pill and pill bounds', () => {
        const geometry = {x: 880, y: 8, width: 160, height: 36};

        // Resting at y = 0 directly above the pill (topMargin dead zone)
        assertEqual(isPointerInTopRevealZone(960, 0, geometry, 0), true);
        assertEqual(isPointerInTopRevealZone(880, 4, geometry, 0), true);
        assertEqual(isPointerInTopRevealZone(1040, 7, geometry, 0), true);

        // Inside the pill itself and on its bottom edge
        assertEqual(isPointerInTopRevealZone(950, 20, geometry, 0), true);
        assertEqual(isPointerInTopRevealZone(950, 44, geometry, 0), true);

        // Outside horizontally or below pill bottom
        assertEqual(isPointerInTopRevealZone(879, 0, geometry, 0), false);
        assertEqual(isPointerInTopRevealZone(1041, 0, geometry, 0), false);
        assertEqual(isPointerInTopRevealZone(960, 45, geometry, 0), false);
        assertEqual(isPointerInTopRevealZone(960, -1, geometry, 0), false);

        // Multi-monitor non-zero monitorY offset
        const offsetGeom = {x: 1920 + 880, y: 1080 + 8, width: 160, height: 36};
        assertEqual(isPointerInTopRevealZone(1920 + 950, 1080, offsetGeom, 1080), true);
        assertEqual(isPointerInTopRevealZone(1920 + 950, 1079, offsetGeom, 1080), false);
        assertEqual(isPointerInTopRevealZone(1920 + 950, 1080 + 45, offsetGeom, 1080), false);

        // Invalid inputs fail safely
        assertEqual(isPointerInTopRevealZone(NaN, 0, geometry, 0), false);
        assertEqual(isPointerInTopRevealZone(960, 0, null, 0), false);
        assertEqual(isPointerInTopRevealZone(960, 0, {x: 0, y: 8, width: 0, height: 36}, 0), false);
    });

    test('TopEdgeBarrier uses dual-trigger hover strip + Meta.Barrier::hit with HiDPI scaling', async () => {
        const [barrierSrc, shellSrc, geomSrc] = await Promise.all([
            readTextFile('extensions/island/services/topEdgeBarrier.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
        ]);

        assert(!barrierSrc.includes('PressureBarrier'), 'TopEdgeBarrier must not rely on Layout.PressureBarrier');
        assert(barrierSrc.includes('new St.Widget('), 'TopEdgeBarrier must create a transparent St.Widget hover hotzone');
        assert(barrierSrc.includes('Main.layoutManager.addChrome(this._hoverStrip'), 'Hover strip must be registered with addChrome');
        assert(barrierSrc.includes('Main.layoutManager.removeChrome(strip)'), 'Hover strip must be removed via removeChrome on cleanup');
        assert(barrierSrc.includes("'enter-event'"), 'Hover strip must connect enter-event');
        assert(barrierSrc.includes("'leave-event'"), 'Hover strip must connect leave-event to cancel dwell');
        assert(barrierSrc.includes('BUTTON1_MASK'), 'TopEdgeBarrier must ignore triggers while mouse buttons are held');
        assert(barrierSrc.includes("this._barrier, 'hit'"), 'TopEdgeBarrier must connect directly to Meta.Barrier::hit');
        assert(barrierSrc.includes('Shell.ActionMode.NORMAL'), 'TopEdgeBarrier must gate triggers on Shell.ActionMode.NORMAL');
        assert(barrierSrc.includes('syncGeometry(compactWidth, scaleFactor'), 'syncGeometry must accept scaleFactor');
        assert(barrierSrc.includes('SENSOR_PADDING_X * scale'), 'TopEdgeBarrier must HiDPI-scale sensor padding');
        assert(barrierSrc.includes('EDGE_MARGIN_X * scale'), 'TopEdgeBarrier must HiDPI-scale edge margin');
        assert(barrierSrc.includes('ADJACENT_MONITOR_MARGIN_X * scale'), 'TopEdgeBarrier must HiDPI-scale adjacent monitor margin');
        assert(barrierSrc.includes('MIN_BARRIER_WIDTH * scale'), 'TopEdgeBarrier must HiDPI-scale minimum barrier width');
        assert(barrierSrc.includes('Math.max(2, Math.round(HOVER_STRIP_HEIGHT * scale))'), 'TopEdgeBarrier must HiDPI-scale hotzone strip height');

        assert(shellSrc.includes('this._edgeBarrier.syncGeometry(actualCompactWidth, scaleFactor)'),
            'IslandShell._syncEdgeSensor must pass actual compact width and scaleFactor');
        assert(geomSrc.includes('isPointerInTopRevealZone('),
            'IslandGeometryCalculator must check isPointerInTopRevealZone when fullscreen rehide timer fires');
        assert(shellSrc.includes('global.get_pointer()'),
            'IslandShell must sample global.get_pointer() once on rehide timer fire');
    });
});

describe('2. Outside-Click Collapse of Expanded Island', () => {
    const TYPES = {
        KEY_PRESS: 1,
        BUTTON_PRESS: 2,
        BUTTON_RELEASE: 3,
        MOTION: 4,
        TOUCH_BEGIN: 5,
        TOUCH_END: 6,
    };
    const ESCAPE = 65307;

    test('classifyExpandedDismissEvent() handles Escape, outside click/touch, null actor, inside pill, and slider drag', () => {
        // Escape collapses and stops propagation
        assertEqual(
            classifyExpandedDismissEvent({
                eventType: TYPES.KEY_PRESS,
                keySymbol: ESCAPE,
                targetInsidePill: true,
                types: TYPES,
                escapeKey: ESCAPE,
            }),
            'collapse-stop'
        );

        // Non-Escape key propagates
        assertEqual(
            classifyExpandedDismissEvent({
                eventType: TYPES.KEY_PRESS,
                keySymbol: 65,
                targetInsidePill: true,
                types: TYPES,
                escapeKey: ESCAPE,
            }),
            'propagate'
        );

        // Outside click or touch (including null actor resolved as targetInsidePill: false) collapses and stops
        assertEqual(
            classifyExpandedDismissEvent({
                eventType: TYPES.BUTTON_PRESS,
                targetInsidePill: false,
                types: TYPES,
                escapeKey: ESCAPE,
            }),
            'collapse-stop'
        );
        assertEqual(
            classifyExpandedDismissEvent({
                eventType: TYPES.TOUCH_BEGIN,
                targetInsidePill: false,
                types: TYPES,
                escapeKey: ESCAPE,
            }),
            'collapse-stop'
        );

        // Click/touch inside pill or child actor propagates to interactive controls
        assertEqual(
            classifyExpandedDismissEvent({
                eventType: TYPES.BUTTON_PRESS,
                targetInsidePill: true,
                types: TYPES,
                escapeKey: ESCAPE,
            }),
            'propagate'
        );
        assertEqual(
            classifyExpandedDismissEvent({
                eventType: TYPES.TOUCH_BEGIN,
                targetInsidePill: true,
                types: TYPES,
                escapeKey: ESCAPE,
            }),
            'propagate'
        );

        // Slider drag motion and release always propagate even if pointer drags outside pill bounds
        assertEqual(
            classifyExpandedDismissEvent({
                eventType: TYPES.MOTION,
                targetInsidePill: false,
                types: TYPES,
                escapeKey: ESCAPE,
            }),
            'propagate'
        );
        assertEqual(
            classifyExpandedDismissEvent({
                eventType: TYPES.BUTTON_RELEASE,
                targetInsidePill: false,
                types: TYPES,
                escapeKey: ESCAPE,
            }),
            'propagate'
        );
    });

    test('IslandShell uses Main.pushModal/popModal, stage.get_event_actor, and KeybindingService enables ActionMode.POPUP', async () => {
        const [shellSrc, interactSrc, keySrc] = await Promise.all([
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandInteractionController.js'),
            readTextFile('extensions/island/services/keybindingService.js'),
        ]);

        assert(shellSrc.includes("import Shell from 'gi://Shell'"), 'IslandShell must import Shell');
        assert(shellSrc.includes('Main.pushModal(actor, params)') && interactSrc.includes('this._modalGrab = this._pushModal(pill'),
            'IslandShell and IslandInteractionController must acquire modal grab on expand');
        assert(shellSrc.includes('popupActionMode: Shell.ActionMode.POPUP') && interactSrc.includes('actionMode: this._popupActionMode'),
            'Modal grab must use Shell.ActionMode.POPUP');
        assert(shellSrc.includes('Main.popModal(grab)') && interactSrc.includes('this._popModal(grab)'),
            'IslandShell and IslandInteractionController must pop modal grab on collapse/destroy');
        assert(interactSrc.includes('currentStage.get_event_actor(event)'),
            'IslandInteractionController must resolve target actor via stage.get_event_actor');
        assert(interactSrc.includes('isActorInsidePill(actor)'),
            'IslandInteractionController must guard null actors before calling pill.contains()');
        assert(interactSrc.includes('classifyExpandedDismissEvent('),
            'IslandInteractionController must delegate event classification to classifyExpandedDismissEvent');

        const focusCaptureIdx = shellSrc.indexOf('this._interactions?.capturePreviousFocus();');
        const enterScopeIdx = shellSrc.indexOf('this._interactions?.enterExpandedDismissScope(');
        assert(
            focusCaptureIdx > 0 && enterScopeIdx > 0 && focusCaptureIdx < enterScopeIdx,
            'IslandShell._handleModeChanged must capture previous key focus before calling enterExpandedDismissScope()'
        );

        assert(
            keySrc.includes('Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP'),
            'KeybindingService must include Shell.ActionMode.POPUP so the toggle shortcut works while expanded'
        );
    });
});

describe('3. Compact Pill Clock Truncation Fix', () => {
    test('CompactView prevents ellipsizing on clock/battery/rec/workspace labels and removes spacer widgets', async () => {
        const [compactSrc, liveActivitySrc, wsWidgetSrc, geomSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/compactLiveActivityView.js'),
            readTextFile('extensions/island/ui/workspaceIndicatorWidget.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(compactSrc.includes('this._clockLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE'),
            'Clock label must disable Pango ellipsization');
        assert(compactSrc.includes('this._batteryLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE'),
            'Battery label must disable Pango ellipsization');
        assert(liveActivitySrc.includes('this._recLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE'),
            'Recording label must disable Pango ellipsization');
        assert(wsWidgetSrc.includes('this._workspaceLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE'),
            'Workspace badge label must disable Pango ellipsization');
        assert(compactSrc.includes('this._trackLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END'),
            'Track label must retain END ellipsization');
        assert(!compactSrc.includes('new St.Widget({x_expand: true})'),
            'CompactView must not use redundant x_expand spacer widgets inside _infoGroup');
        assert(compactSrc.includes('BATTERY_EXTRA_WIDTH'),
            'CompactView.getExtraWidth must account for battery badge width');
        assert(compactSrc.includes('this._batteryPresent'),
            'CompactView must track _batteryPresent for width calculation and relayout signaling');

        assert(geomSrc.includes('chromeAllowance'),
            'IslandGeometryCalculator.computeCompactDimensions must include surface border/chrome allowance');
        assert(extSrc.includes('if (compactView.updateBattery(batteryState))\n                shell.relayout(true, \'resize\')'),
            'extension.js must trigger shell.relayout when async BatteryService updates compact pill width');
        assert(extSrc.includes('const compactChanged = compactView.updateClock(clockState);'),
            'extension.js must trigger shell.relayout when clock text width changes');
        assert(cssSrc.includes('font-feature-settings: "tnum";'),
            'stylesheet.css should apply tabular numerals to .nomon-island-clock');
    });
});

describe('4. Workspace Indicator Style Preference (GNOME Dots vs Numbers)', () => {
    test('normalizeWorkspaceIndicatorStyle() validates choices and defaults safely to numbers', () => {
        assertEqual(normalizeWorkspaceIndicatorStyle('dots'), WORKSPACE_INDICATOR_STYLES.DOTS);
        assertEqual(normalizeWorkspaceIndicatorStyle('numbers'), WORKSPACE_INDICATOR_STYLES.NUMBERS);
        assertEqual(normalizeWorkspaceIndicatorStyle('invalid'), WORKSPACE_INDICATOR_STYLES.NUMBERS);
        assertEqual(normalizeWorkspaceIndicatorStyle(null), WORKSPACE_INDICATOR_STYLES.NUMBERS);
        assertEqual(normalizeWorkspaceIndicatorStyle(undefined), WORKSPACE_INDICATOR_STYLES.NUMBERS);
        assertEqual(MAX_COMPACT_WORKSPACE_DOTS, 5);
    });

    test('computeCompactDotWindow() centers a sliding window cleanly across 1, 3, 5, 8, and 12 workspaces', () => {
        assertDeepEqual(computeCompactDotWindow(0, 0), {
            start: 0,
            end: 0,
            activeIndex: -1,
            hasMoreLeft: false,
            hasMoreRight: false,
            indices: [],
        });

        // 1 workspace
        assertDeepEqual(computeCompactDotWindow(0, 1), {
            start: 0,
            end: 1,
            activeIndex: 0,
            hasMoreLeft: false,
            hasMoreRight: false,
            indices: [0],
        });

        // 3 workspaces
        assertDeepEqual(computeCompactDotWindow(1, 3), {
            start: 0,
            end: 3,
            activeIndex: 1,
            hasMoreLeft: false,
            hasMoreRight: false,
            indices: [0, 1, 2],
        });

        // 5 workspaces (fits exactly within maxVisible = 5)
        assertDeepEqual(computeCompactDotWindow(2, 5), {
            start: 0,
            end: 5,
            activeIndex: 2,
            hasMoreLeft: false,
            hasMoreRight: false,
            indices: [0, 1, 2, 3, 4],
        });

        // 8 workspaces: start, middle, end
        assertDeepEqual(computeCompactDotWindow(0, 8), {
            start: 0,
            end: 5,
            activeIndex: 0,
            hasMoreLeft: false,
            hasMoreRight: true,
            indices: [0, 1, 2, 3, 4],
        });
        assertDeepEqual(computeCompactDotWindow(4, 8), {
            start: 2,
            end: 7,
            activeIndex: 4,
            hasMoreLeft: true,
            hasMoreRight: true,
            indices: [2, 3, 4, 5, 6],
        });
        assertDeepEqual(computeCompactDotWindow(7, 8), {
            start: 3,
            end: 8,
            activeIndex: 7,
            hasMoreLeft: true,
            hasMoreRight: false,
            indices: [3, 4, 5, 6, 7],
        });

        // 12 workspaces: start, middle, end, and out-of-bounds clamping
        assertDeepEqual(computeCompactDotWindow(1, 12), {
            start: 0,
            end: 5,
            activeIndex: 1,
            hasMoreLeft: false,
            hasMoreRight: true,
            indices: [0, 1, 2, 3, 4],
        });
        assertDeepEqual(computeCompactDotWindow(6, 12), {
            start: 4,
            end: 9,
            activeIndex: 6,
            hasMoreLeft: true,
            hasMoreRight: true,
            indices: [4, 5, 6, 7, 8],
        });
        assertDeepEqual(computeCompactDotWindow(11, 12), {
            start: 7,
            end: 12,
            activeIndex: 11,
            hasMoreLeft: true,
            hasMoreRight: false,
            indices: [7, 8, 9, 10, 11],
        });
        assertDeepEqual(computeCompactDotWindow(99, 12), {
            start: 7,
            end: 12,
            activeIndex: 11,
            hasMoreLeft: true,
            hasMoreRight: false,
            indices: [7, 8, 9, 10, 11],
        });
    });

    test('schema, prefs, views, extension, and CSS wire workspace-indicator-style cleanly', async () => {
        const [schemaSrc, prefsSrc, helpersSrc, compactSrc, wsWidgetSrc, wsSecSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('tools/manager/ui/settings/settingsHelpers.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/workspaceIndicatorWidget.js'),
            readTextFile('extensions/island/ui/workspaceSectionView.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(
            /<key name="workspace-indicator-style" type="s">[\s\S]*?<choice value="dots"\/>[\s\S]*?<choice value="numbers"\/>[\s\S]*?<default>'numbers'<\/default>/.test(schemaSrc),
            'Schema must define workspace-indicator-style with dots/numbers choices and numbers default'
        );
        assert(prefsSrc.includes('Adw.ComboRow'), 'islandSettingsPage.js must use Adw.ComboRow for workspace style');
        assert(prefsSrc.includes("{id: 'dots', label: 'Dots'}"), 'islandSettingsPage.js must expose Dots option');
        assert(prefsSrc.includes("{id: 'numbers', label: 'Numbers'}"), 'islandSettingsPage.js must expose Numbers option');
        assert(prefsSrc.includes("bindComboRow(tracker, workspaceStyleRow, settings, 'workspace-indicator-style', WORKSPACE_INDICATOR_STYLE_OPTIONS)"),
            'islandSettingsPage.js must bind workspace-indicator-style via bindComboRow');
        assert(helpersSrc.includes('notify::selected') && helpersSrc.includes('changed::${key}'),
            'settingsHelpers.js bindComboRow must sync combo selections bidirectionally');
        assert(!prefsSrc.includes("bind('show-workspace-indicator'") && !prefsSrc.includes('changed::show-workspace-indicator'),
            'Workspace style row must remain sensitive independently of show-workspace-indicator');

        assert(compactSrc.includes('setWorkspaceIndicatorStyle(style)'), 'CompactView must expose setWorkspaceIndicatorStyle()');
        assert(compactSrc.includes('WorkspaceIndicatorWidget') && wsWidgetSrc.includes('computeCompactDotWindow('),
            'CompactView and WorkspaceIndicatorWidget must use computeCompactDotWindow()');
        assert(!wsSecSrc.includes('nomon-island-workspace-dot-btn'), 'WorkspaceSectionView must render numbers-only pills in expanded view');
        assert(!wsSecSrc.includes("text: 'Workspaces'"), 'WorkspaceSectionView must omit the Workspaces text label');

        assert(extSrc.includes("'workspace-indicator-style'"), 'extension.js must initialize and watch workspace-indicator-style');
        assert(extSrc.includes('compactView.setWorkspaceIndicatorStyle('), 'extension.js must sync compactView workspace style');

        for (const cls of [
            '.nomon-island-workspace-badge-dots',
            '.nomon-island-workspace-dots',
            '.nomon-island-workspace-dot',
            '.nomon-island-workspace-dot-active',
            '.nomon-island-workspace-dot-edge',
        ]) {
            assert(cssSrc.includes(cls), `stylesheet.css must define ${cls}`);
        }
    });
});

describe('5. Quick Settings / Calendar Close-Animation Anchor Restore', () => {
    test('shouldRestoreMenuAnchor() defers restore while BoxPointer is still visible and blocks restore on rapid re-open', () => {
        // Closing with animation: open-state-changed(false) fires at t = 0 while BoxPointer is still visible
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'open-state-changed',
                isOpen: false,
                boxPointerVisible: true,
            }),
            false
        );

        // Closing without animation (PopupAnimation.NONE): BoxPointer is already hidden at t = 0
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'open-state-changed',
                isOpen: false,
                boxPointerVisible: false,
            }),
            true
        );

        // Opening never restores
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'open-state-changed',
                isOpen: true,
                boxPointerVisible: false,
            }),
            false
        );

        // After 150ms fade/slide-up finishes, menu-closed fires while menu.isOpen === false -> restore!
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'menu-closed',
                isOpen: false,
                boxPointerVisible: false,
            }),
            true
        );

        // Safety net: notify::visible fires when BoxPointer hides while menu.isOpen === false -> restore!
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'notify-visible',
                isOpen: false,
                boxPointerVisible: false,
            }),
            true
        );
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'notify-visible',
                isOpen: false,
                boxPointerVisible: true,
            }),
            false
        );

        // Rapid re-open during 150ms close animation: menu.isOpen === true blocks stale menu-closed / notify-visible
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'menu-closed',
                isOpen: true,
                boxPointerVisible: true,
            }),
            false
        );
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'notify-visible',
                isOpen: true,
                boxPointerVisible: false,
            }),
            false
        );
    });

    test('ShellMenuService defers anchor restore via menu-closed and notify::visible', async () => {
        const src = await readTextFile('extensions/island/services/shellMenuService.js');

        assert(src.includes('shouldRestoreMenuAnchor('), 'ShellMenuService must use shouldRestoreMenuAnchor');
        assert(src.includes('_isMenuBoxPointerVisible(menu)'), 'ShellMenuService must inspect BoxPointer visibility');
        assert(src.includes("scope.connect(menu, 'menu-closed'"), 'ShellMenuService must connect menu-closed via scoped tracker');
        assert(src.includes("scope.connect(anchoredBoxPointer, 'notify::visible'"),
            'ShellMenuService must connect notify::visible on anchoredBoxPointer via scoped tracker');
        assert(src.includes('BoxPointer.PopupAnimation.NONE'),
            'ShellMenuService destroy/restore must still close open menus with PopupAnimation.NONE');
    });
});

describe('6. Icon-Only Calendar & System Header Buttons in Expanded View', () => {
    test('ExpandedView renders Calendar, Quick Settings, and headerExtraButtons as accessible icon-only buttons', async () => {
        const viewSrc = await readTextFile('extensions/island/ui/expandedView.js');
        const cssSrc = await readTextFile('extensions/island/stylesheet.css');
        const scenarioSrc = await readTextFile('extensions/island/test-visual-scenario.sh');

        // Header triggers: clickable date opens Calendar, headerExtraButtons live in a unified capsule, Quick Settings is icon-only
        assert(!viewSrc.includes("'view-grid-symbolic'"), 'ExpandedView should not include Overview icon in header');
        assert(viewSrc.includes("'document-edit-symbolic'") && viewSrc.includes('nomon-island-edit-btn'),
            'ExpandedView must include the Edit Mode pencil button in header');
        assert(viewSrc.includes("'Customize compact pill'"), 'Edit Mode button must keep accessible_name');
        assert(!viewSrc.includes("'x-office-calendar-symbolic'"), 'ExpandedView should open Calendar via clickable date button rather than separate Calendar icon');
        assert(viewSrc.includes('nomon-island-header-date-btn'), 'ExpandedView must wrap date label in a clickable Calendar button');
        assert(viewSrc.includes("'emblem-system-symbolic'"), 'ExpandedView must include Quick Settings / System icon');
        assert(viewSrc.includes('headerExtraButtons'), 'ExpandedView must support headerExtraButtons for connectivity/power toggles');
        assert(viewSrc.includes('nomon-island-header-capsule'), 'ExpandedView must group headerExtraButtons inside a unified header capsule');
        assert(viewSrc.includes("'Open Calendar and Notifications'"), 'Clickable date button must keep Calendar accessible_name');
        assert(viewSrc.includes("'Open Quick Settings'"), 'Quick Settings button must keep accessible_name');
        assert(viewSrc.includes('accessible_name: accessibleName'), 'Icon action buttons must set accessible_name');
        assert(viewSrc.includes('can_focus: true'), 'Icon action buttons must remain keyboard focusable');

        // Visible text labels and text-button helper/class are removed
        assert(!viewSrc.includes('_createActionButton'), 'ExpandedView should not retain unused _createActionButton');
        assert(!viewSrc.includes('nomon-island-action-btn'), 'ExpandedView should not use text action button style class');
        assert(!viewSrc.includes("'Calendar'"), 'Calendar button should not render a visible Calendar text label');
        assert(!viewSrc.includes("'System'"), 'System button should not render a visible System text label');

        // Stylesheet provides balanced circular icon button styling with hover/focus/active states
        for (const cls of [
            '.nomon-island-icon-btn',
            '.nomon-island-icon-btn:hover',
            '.nomon-island-icon-btn:focus',
            '.nomon-island-icon-btn:active',
            '.nomon-island-action-icon',
        ]) {
            assert(cssSrc.includes(cls), `stylesheet.css must define ${cls}`);
        }
        assert(!cssSrc.includes('.nomon-island-action-btn'), 'stylesheet.css should remove unused .nomon-island-action-btn rules');

        // Visual scenario locates the Quick Settings button by icon button class / accessible_name / icon_name
        assert(scenarioSrc.includes("has_style_class_name?.('nomon-island-icon-btn')"),
            'test-visual-scenario.sh must query .nomon-island-icon-btn');
        assert(scenarioSrc.includes("accessible_name === 'Open Quick Settings'"),
            'test-visual-scenario.sh must support accessible_name lookup for Quick Settings');
        assert(!scenarioSrc.includes("has_style_class_name?.('nomon-island-action-btn')"),
            'test-visual-scenario.sh must not rely on removed .nomon-island-action-btn class');
    });
});

describe('7. Slimmer Compact Pill & Safe Size Bounds (compact-height + compact-width)', () => {
    test('resolveCompactHeight() and computeCompactPillStyle() clamp safely and scale border-radius & padding', () => {
        assertEqual(MIN_COMPACT_HEIGHT, 26);
        assertEqual(MAX_COMPACT_HEIGHT, 44);
        assertEqual(DEFAULT_COMPACT_HEIGHT, 32);

        // Valid values within [26, 44]
        assertEqual(resolveCompactHeight(26), 26);
        assertEqual(resolveCompactHeight(32), 32);
        assertEqual(resolveCompactHeight(44), 44);
        assertEqual(resolveCompactHeight(31.6), 32);

        // Out-of-range values clamp cleanly
        assertEqual(resolveCompactHeight(12), 26);
        assertEqual(resolveCompactHeight(80), 44);

        // Invalid / non-positive inputs fall back to default 32
        assertEqual(resolveCompactHeight(0), 32);
        assertEqual(resolveCompactHeight(-10), 32);
        assertEqual(resolveCompactHeight(NaN), 32);
        assertEqual(resolveCompactHeight(null), 32);
        assertEqual(resolveCompactHeight(undefined), 32);

        // Capsule border-radius is always Math.round(height / 2) and vertical padding scales sleekly
        assertDeepEqual(computeCompactPillStyle(26), {
            height: 26,
            borderRadius: 13,
            verticalPadding: 2,
            innerMinHeight: 24,
        });
        assertDeepEqual(computeCompactPillStyle(32), {
            height: 32,
            borderRadius: 16,
            verticalPadding: 3,
            innerMinHeight: 30,
        });
        assertDeepEqual(computeCompactPillStyle(44), {
            height: 44,
            borderRadius: 22,
            verticalPadding: 6,
            innerMinHeight: 42,
        });
    });

    test('schema, prefs, IslandShell, animator, extension, and CSS wire compact-height and 80px compact-width min', async () => {
        const [schemaSrc, prefsSrc, helpersSrc, backupSvcSrc, geomSrc, animatorSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('tools/manager/ui/settings/settingsHelpers.js'),
            readTextFile('tools/manager/services/settingsBackupService.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/ui/animator.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        // GSettings schema bounds & defaults
        assert(
            /<key name="compact-width" type="i">[\s\S]*?<default>150<\/default>[\s\S]*?<range min="80" max="320"\/>/.test(schemaSrc),
            'Schema must lower compact-width minimum to 80 while keeping max 320 and default 150'
        );
        assert(
            /<key name="compact-height" type="i">[\s\S]*?<default>32<\/default>[\s\S]*?<range min="26" max="44"\/>[\s\S]*?<summary>Compact height<\/summary>[\s\S]*?<description>Height of the island pill in compact mode \(pixels\)\.<\/description>/.test(schemaSrc),
            'Schema must define compact-height (i, default 32, range 26..44) with summary and description'
        );

        // Preferences UI spin rows & Reset to Defaults coverage
        assert(
            /key:\s*'compact-width'[\s\S]*?title:\s*'Compact Width \(px\)'[\s\S]*?lower:\s*80[\s\S]*?upper:\s*320[\s\S]*?step:\s*4/.test(prefsSrc),
            'islandSettingsPage.js must lower compact-width spin row minimum to 80'
        );
        assert(
            /key:\s*'compact-height'[\s\S]*?title:\s*'Compact Height \(px\)'[\s\S]*?lower:\s*26[\s\S]*?upper:\s*44[\s\S]*?step:\s*1[\s\S]*?pageIncrement:\s*4/.test(prefsSrc),
            'islandSettingsPage.js must add compact-height spin row with range 26..44, step 1, pageIncrement 4'
        );
        assert(
            prefsSrc.includes('createIntSpinRow') && helpersSrc.includes('page_increment: pageIncrement'),
            'settingsHelpers.js createIntSpinRow (used by islandSettingsPage.js) must wire page_increment into Gtk.Adjustment'
        );
        assert(backupSvcSrc.includes('schema.list_keys()') && backupSvcSrc.includes('settings.reset(key)'),
            'settingsBackupService.js Reset to Defaults must dynamically reset all schema keys including compact-height');

        // IslandGeometryCalculator, IslandAnimator, extension.js wiring
        assert(!geomSrc.includes('const COMPACT_HEIGHT = 36'),
            'IslandGeometryCalculator must not hardcode COMPACT_HEIGHT = 36');
        assert(geomSrc.includes("this._settings.get_int('compact-height')"),
            'IslandGeometryCalculator must read compact-height from GSettings');
        assert(geomSrc.includes('resolveCompactHeight('),
            'IslandGeometryCalculator must clamp/fallback compact-height safely via resolveCompactHeight');
        assert(geomSrc.includes('computeCompactPillStyle('),
            'IslandGeometryCalculator must scale compact vertical padding and min-height from compact-height');
        assert(geomSrc.includes('Math.round(logicalHeight / 2)'),
            'IslandGeometryCalculator must derive compact pill border-radius from Math.round(height / 2)');
        assert(animatorSrc.includes('const FALLBACK_PILL_HEIGHT = DEFAULT_COMPACT_HEIGHT;'),
            'IslandAnimator must use DEFAULT_COMPACT_HEIGHT as FALLBACK_PILL_HEIGHT');
        assert(extSrc.includes("'compact-height'"),
            'extension.js must watch compact-height in watchSettings to trigger relayout');

        // Stylesheet adjustments for sleek 26-32px compact rendering
        assert(!cssSrc.includes('min-height: 36px;'),
            'stylesheet.css must remove hardcoded min-height: 36px from .nomon-island-compact');
        assert(cssSrc.includes('padding: 3px 12px 3px 6px;'),
            'stylesheet.css must use slimmer vertical padding and balanced left clearance (3px 12px 3px 6px) on .nomon-island-compact');
    });
});

// Allow running this file standalone via `gjs -m tests/gnome50Fixes.test.js`
if (System.programInvocationName?.endsWith('gnome50Fixes.test.js')) {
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
