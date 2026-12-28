/**
 * tests/islandSimplification.test.js
 *
 * Unit and contract tests for the Nomon Island simplification:
 * 1. Expanded sections logic (defaults, sanitization, toggling, contextual visibility)
 * 2. Unified resting mode logic (Floating / Top-Hugging / Micro-Capsule mapping)
 * 3. Declarative CompanionRegistry lifecycle and DI
 * 4. Extracted FullscreenRevealCoordinator standalone lifecycle
 * 5. Schema, 3-tab Libadwaita prefs, contextual card collapse, and shared CSS contracts
 */

import {
    describe,
    test,
    assert,
    assertEqual,
    assertDeepEqual,
} from './harness.js';
import {readTextFile} from '../shared/async.js';

import {
    EXPANDED_SECTION_DEFINITIONS,
    DEFAULT_EXPANDED_SECTIONS,
    sanitizeExpandedSections,
    isExpandedSectionEnabled,
    toggleExpandedSection,
    shouldShowFocusCard,
    shouldShowCompanionCard,
    computeQuickControlsLayout,
} from '../extensions/island/logic/expandedSectionsLogic.js';

import {
    RESTING_MODES,
    RESTING_MODE_OPTIONS,
    resolveRestingMode,
    restingModeToBooleans,
    restingModeToIndex,
    indexToRestingMode,
} from '../extensions/island/logic/restingModeLogic.js';

import {
    classifyOsdIcon,
    normalizeOsdPayload,
    resolveOsdAction,
    computeDropletGeometry,
} from '../extensions/island/logic/osdDropletLogic.js';

import {CompanionRegistry} from '../extensions/island/services/companionRegistry.js';
import {FullscreenRevealCoordinator} from '../extensions/island/ui/fullscreenRevealCoordinator.js';
import {ResourceTracker} from '../shared/lifecycle.js';

describe('Island Simplification: Expanded Sections Logic', () => {
    test('defaults to minimalist workspaces, volume, brightness, and inset cards', () => {
        assertDeepEqual(DEFAULT_EXPANDED_SECTIONS, ['workspaces', 'volume', 'brightness', 'inset']);
        assert(EXPANDED_SECTION_DEFINITIONS.length === 7, 'Catalog should contain 7 configurable expanded sections');
    });

    test('sanitizeExpandedSections filters unknown IDs, deduplicates, and accepts empty arrays', () => {
        assertDeepEqual(sanitizeExpandedSections(['workspaces', 'invalid', 'volume', 'workspaces']), ['workspaces', 'volume']);
        assertDeepEqual(sanitizeExpandedSections([]), []);
        assertDeepEqual(sanitizeExpandedSections(null), ['workspaces', 'volume', 'brightness', 'inset']);
        assertDeepEqual(sanitizeExpandedSections('not-an-array'), ['workspaces', 'volume', 'brightness', 'inset']);
    });

    test('isExpandedSectionEnabled and toggleExpandedSection maintain canonical order', () => {
        assertEqual(isExpandedSectionEnabled(['workspaces', 'volume'], 'workspaces'), true);
        assertEqual(isExpandedSectionEnabled(['workspaces', 'volume'], 'quick-actions'), false);
        assertEqual(isExpandedSectionEnabled(['workspaces', 'volume'], 'unknown-id'), false);

        const withActions = toggleExpandedSection(['workspaces', 'volume'], 'quick-actions', true);
        assertEqual(withActions.changed, true);
        assertDeepEqual(withActions.sections, ['workspaces', 'quick-actions', 'volume']);

        const withoutVolume = toggleExpandedSection(withActions.sections, 'volume', false);
        assertEqual(withoutVolume.changed, true);
        assertDeepEqual(withoutVolume.sections, ['workspaces', 'quick-actions']);

        // Disabling an already-disabled section is idempotent
        const noOp = toggleExpandedSection(withoutVolume.sections, 'salah', false);
        assertEqual(noOp.changed, false);
        assertDeepEqual(noOp.sections, ['workspaces', 'quick-actions']);
    });

    test('shouldShowFocusCard auto-shows when active and hides when idle unless pinned', () => {
        assertEqual(shouldShowFocusCard({available: false, status: 'running', pinned: true}), false);
        assertEqual(shouldShowFocusCard({available: true, status: 'idle', pinned: false}), false);
        assertEqual(shouldShowFocusCard({available: true, status: 'idle', pinned: true}), true);
        assertEqual(shouldShowFocusCard({available: true, status: 'running', pinned: false}), true);
        assertEqual(shouldShowFocusCard({available: true, status: 'paused', pinned: false}), true);
        assertEqual(shouldShowFocusCard({available: true, status: 'running', pinned: true}), true);
    });

    test('shouldShowCompanionCard requires both availability and enabled section', () => {
        assertEqual(shouldShowCompanionCard({available: false, enabled: true}), false);
        assertEqual(shouldShowCompanionCard({available: true, enabled: false}), false);
        assertEqual(shouldShowCompanionCard({available: true, enabled: true}), true);
    });

    test('computeQuickControlsLayout handles both, volume-only, brightness-only, unsupported brightness, and hidden states', () => {
        assertDeepEqual(
            computeQuickControlsLayout({volumeEnabled: true, brightnessEnabled: true, brightnessAvailable: true}),
            {visible: true, showVolume: true, showBrightness: true, split: true}
        );
        assertDeepEqual(
            computeQuickControlsLayout({volumeEnabled: true, brightnessEnabled: true, brightnessAvailable: false}),
            {visible: true, showVolume: true, showBrightness: false, split: false}
        );
        assertDeepEqual(
            computeQuickControlsLayout({volumeEnabled: true, brightnessEnabled: false, brightnessAvailable: true}),
            {visible: true, showVolume: true, showBrightness: false, split: false}
        );
        assertDeepEqual(
            computeQuickControlsLayout({volumeEnabled: false, brightnessEnabled: true, brightnessAvailable: true}),
            {visible: true, showVolume: false, showBrightness: true, split: false}
        );
        assertDeepEqual(
            computeQuickControlsLayout({volumeEnabled: false, brightnessEnabled: true, brightnessAvailable: false}),
            {visible: false, showVolume: false, showBrightness: false, split: false}
        );
        assertDeepEqual(
            computeQuickControlsLayout({volumeEnabled: false, brightnessEnabled: false, brightnessAvailable: true}),
            {visible: false, showVolume: false, showBrightness: false, split: false}
        );
    });
});

describe('Island Simplification: Unified Resting Mode Logic', () => {
    test('resolveRestingMode maps boolean settings with micro-capsule precedence', () => {
        assertEqual(resolveRestingMode({topHuggingMode: false, microPillMode: false}), RESTING_MODES.FLOATING);
        assertEqual(resolveRestingMode({topHuggingMode: true, microPillMode: false}), RESTING_MODES.TOP_HUGGING);
        assertEqual(resolveRestingMode({topHuggingMode: false, microPillMode: true}), RESTING_MODES.MICRO_CAPSULE);
        assertEqual(resolveRestingMode({topHuggingMode: true, microPillMode: true}), RESTING_MODES.MICRO_CAPSULE);
    });

    test('restingModeToBooleans maps each mode back to atomic GSettings booleans', () => {
        assertDeepEqual(restingModeToBooleans(RESTING_MODES.FLOATING), {topHuggingMode: false, microPillMode: false});
        assertDeepEqual(restingModeToBooleans(RESTING_MODES.TOP_HUGGING), {topHuggingMode: true, microPillMode: false});
        assertDeepEqual(restingModeToBooleans(RESTING_MODES.MICRO_CAPSULE), {topHuggingMode: false, microPillMode: true});
        assertDeepEqual(restingModeToBooleans('unknown'), {topHuggingMode: false, microPillMode: false});
    });

    test('combo index helpers round-trip cleanly across all resting modes', () => {
        assertEqual(RESTING_MODE_OPTIONS.length, 3);
        for (let i = 0; i < RESTING_MODE_OPTIONS.length; i++) {
            const mode = indexToRestingMode(i);
            assertEqual(restingModeToIndex(mode), i);
        }
        assertEqual(indexToRestingMode(99), RESTING_MODES.FLOATING);
        assertEqual(restingModeToIndex('unknown'), 0);
    });
});

describe('Island Simplification: CompanionRegistry', () => {
    test('manages declarative companion registration, expanded-sections gating, relayout, and disposal', () => {
        const tracker = new ResourceTracker();
        const events = [];
        const sectionStates = {};

        const registry = new CompanionRegistry(tracker, [
            {
                id: 'alpha',
                sectionKey: 'inset',
                createView: () => ({
                    actor: {id: 'alpha-actor'},
                    setSectionEnabled: enabled => {
                        sectionStates.alpha = enabled;
                        return true;
                    },
                    updateState: state => {
                        events.push(`view:alpha:${state.val}`);
                        return true;
                    },
                }),
                createService: (scope, onState) => {
                    events.push('start:alpha');
                    scope.addCleanup(() => events.push('destroy:alpha'));
                    return {
                        emit: val => onState({val}),
                    };
                },
            },
            {
                id: 'beta',
                sectionKey: 'focus',
                createView: () => ({
                    actor: {id: 'beta-actor'},
                    setSectionEnabled: enabled => {
                        sectionStates.beta = enabled;
                        return false;
                    },
                    updateState: () => false,
                }),
                createService: scope => {
                    events.push('start:beta');
                    scope.addCleanup(() => events.push('destroy:beta'));
                    return {};
                },
            },
        ]);

        const views = registry.initViews();
        assertEqual(views.length, 2);
        assertEqual(registry.getView('alpha').actor.id, 'alpha-actor');
        assertEqual(registry.getView('beta').actor.id, 'beta-actor');

        const changed = registry.applyExpandedSections(new Set(['inset']));
        assertEqual(changed, true);
        assertEqual(sectionStates.alpha, true);
        assertEqual(sectionStates.beta, false);

        registry.startServices({onRelayout: () => events.push('relayout')});
        assertDeepEqual(events, ['start:alpha', 'start:beta']);

        registry.getService('alpha').emit('ok');
        assert(events.includes('view:alpha:ok'), 'Service state update must forward to companion view');
        assertEqual(events[events.length - 1], 'relayout');

        tracker.dispose();
        assert(events.includes('destroy:alpha'), 'Tracker disposal must destroy alpha companion service');
        assert(events.includes('destroy:beta'), 'Tracker disposal must destroy beta companion service');
    });
});

describe('Island Simplification: FullscreenRevealCoordinator', () => {
    test('handles standalone fullscreen hide, edge-hover reveal, shortcut toggle, and destroy', () => {
        const scope = new ResourceTracker();
        let hoverTimersCancelled = 0;
        let collapsedCount = 0;
        const visibilityChanges = [];
        const inhibitedStates = [];
        let edgeSyncCount = 0;

        const fakePill = {
            hover: false,
            visible: true,
            get_transformed_position: () => [440, 8],
            get_transformed_size: () => [280, 34],
        };
        const fakeSettings = {
            get_boolean: key => key === 'fullscreen-hover-reveal',
        };
        const fakeInhibitor = {
            setInhibited: val => inhibitedStates.push(val),
            dispose: () => inhibitedStates.push('disposed'),
        };

        const coord = new FullscreenRevealCoordinator(scope, fakeSettings, {
            geometry: {
                getMonitor: () => ({x: 0, y: 0, width: 1280, height: 800}),
            },
            unredirectInhibitor: fakeInhibitor,
            getPill: () => fakePill,
            hasLivePill: () => true,
            isUiGroupDisposed: () => false,
            getStage: () => null,
            getPointer: () => [600, 500],
            getState: () => ({mode: 'compact', menuOpen: false, isMicroCapsule: false}),
            onCancelAllHoverTimers: () => {
                hoverTimersCancelled += 1;
            },
            onCollapseToCompact: () => {
                collapsedCount += 1;
            },
            onClearShrinking: () => {},
            onSyncMicroCapsule: () => {},
            onFullscreenVisibilityChanged: payload => {
                visibilityChanges.push(payload.shouldHide);
                return false;
            },
            onSyncEdgeSensor: () => {
                edgeSyncCount += 1;
            },
            isObjectDisposed: () => true,
            eventPropagate: false,
            motionEventType: 1,
        });

        coord.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(coord.hiddenForFullscreen, true);
        assertEqual(hoverTimersCancelled, 1);
        assertDeepEqual(visibilityChanges, [true]);
        assert(edgeSyncCount >= 1, 'Edge sensor should sync on fullscreen state change');

        const revealed = coord.revealFromEdgeHover();
        assertEqual(revealed, true);
        assertEqual(coord.hiddenForFullscreen, false);
        assertEqual(collapsedCount, 1);
        assertDeepEqual(visibilityChanges, [true, false]);

        // First shortcut press while peeked escalates to shortcut-revealed (not yet hidden)
        const escalated = coord.toggleShortcut();
        assertEqual(escalated.handled, false);
        assertEqual(escalated.revealed, true);
        assertEqual(coord.hiddenForFullscreen, false);

        // Second shortcut press hides back into fullscreen
        const hiddenAgain = coord.toggleShortcut();
        assertEqual(hiddenAgain.handled, true);
        assertEqual(hiddenAgain.revealed, false);
        assertEqual(coord.hiddenForFullscreen, true);

        // Pressing shortcut while hidden reveals again
        const revealedAgain = coord.toggleShortcut();
        assertEqual(revealedAgain.handled, true);
        assertEqual(revealedAgain.revealed, true);
        assertEqual(coord.hiddenForFullscreen, false);

        coord.destroy();
        scope.dispose();
        assert(inhibitedStates.includes('disposed'), 'destroy() must dispose injected UnredirectInhibitor');
    });

    test('toggleShortcut() hides immediately on a single press when expanded in fullscreen', () => {
        const scope = new ResourceTracker();
        let currentMode = 'compact';
        let collapsedCount = 0;
        const visibilityChanges = [];

        const fakePill = {
            hover: false,
            visible: true,
        };
        const fakeSettings = {
            get_boolean: key => key === 'fullscreen-hover-reveal',
        };

        const coord = new FullscreenRevealCoordinator(scope, fakeSettings, {
            geometry: {
                getMonitor: () => ({x: 0, y: 0, width: 1280, height: 800}),
            },
            getPill: () => fakePill,
            hasLivePill: () => true,
            isUiGroupDisposed: () => false,
            getStage: () => null,
            getPointer: () => [600, 500],
            getState: () => ({mode: currentMode, menuOpen: false, isMicroCapsule: false}),
            onCollapseToCompact: () => {
                currentMode = 'compact';
                collapsedCount += 1;
            },
            onFullscreenVisibilityChanged: payload => {
                visibilityChanges.push(payload);
                return false;
            },
            isObjectDisposed: () => true,
        });

        coord.setFullscreenState({monitorInFullscreen: true, hideInFullscreen: true});
        assertEqual(coord.hiddenForFullscreen, true);

        // Reveal via edge hover, then user expands the island via click
        assertEqual(coord.revealFromEdgeHover(), true);
        assertEqual(coord.hiddenForFullscreen, false);
        currentMode = 'expanded';
        const collapsedBeforeShortcut = collapsedCount;

        // Single shortcut press while expanded must hide immediately instead of collapsing to compact first
        const result = coord.toggleShortcut();
        assertEqual(result.handled, true);
        assertEqual(result.revealed, false);
        assertEqual(coord.hiddenForFullscreen, true);
        assertEqual(currentMode, 'compact');
        assertEqual(collapsedCount, collapsedBeforeShortcut + 1);
        assertEqual(visibilityChanges.at(-1).shouldHide, true);
        assertEqual(visibilityChanges.at(-1).collapsedOnHide, true);

        coord.destroy();
        scope.dispose();
    });
});

describe('Island Simplification: Schema, Contextual UI, 3-Tab Prefs & Shared CSS Contracts', () => {
    test('schema defines expanded-sections with minimalist default', async () => {
        const schemaSrc = await readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml');
        assert(schemaSrc.includes('name="expanded-sections" type="as"'), 'Schema must define expanded-sections string array key');
        assert(schemaSrc.includes("<default>['workspaces', 'volume', 'brightness', 'inset']</default>"),
            'expanded-sections default must be minimalist [workspaces, volume, brightness, inset]');
    });

    test('contextual cards collapse cleanly when idle or disabled', async () => {
        const [mediaSrc, focusSrc, insetSrc, salahSrc, expandedSrc] = await Promise.all([
            readTextFile('extensions/island/ui/mediaCardView.js'),
            readTextFile('extensions/island/ui/focusControlsView.js'),
            readTextFile('extensions/island/ui/insetControlsView.js'),
            readTextFile('extensions/island/ui/salahCardView.js'),
            readTextFile('extensions/island/ui/expandedView.js'),
        ]);

        assert(mediaSrc.includes('if (!this._hasPlayer || !this.actor.visible)\n            return 0;'),
            'MediaCardView must return 0px preferred height when no MPRIS player is active');
        assert(mediaSrc.includes('this._idleNote.visible = false;'),
            'MediaCardView must hide the idle placeholder note');
        assert(focusSrc.includes('shouldShowFocusCard('),
            'FocusControlsView must delegate contextual visibility to shouldShowFocusCard()');
        assert(insetSrc.includes('shouldShowCompanionCard('),
            'InsetControlsView must gate visibility via shouldShowCompanionCard()');
        assert(salahSrc.includes('shouldShowCompanionCard('),
            'SalahCardView must gate visibility via shouldShowCompanionCard()');
        assert(expandedSrc.includes('syncVisibility()'),
            'ExpandedSplitRow must expose syncVisibility() to adapt split/single/hidden layout');
    });

    test('prefs.js implements 3 Libadwaita tabs, unified Resting Mode, and collapsible Dimensions', async () => {
        const prefsSrc = await readTextFile('extensions/island/prefs.js');

        assert(prefsSrc.includes("title: 'Appearance'"), 'prefs.js must have an Appearance tab');
        assert(prefsSrc.includes("title: 'Behavior'"), 'prefs.js must have a Behavior tab');
        assert(prefsSrc.includes("title: 'Modules'"), 'prefs.js must have a Modules tab');
        assert(prefsSrc.includes("title: 'Resting mode'"), 'Appearance tab must expose unified Resting mode ComboRow');
        assert(prefsSrc.includes('new Adw.ExpanderRow(') && prefsSrc.includes("title: 'Dimensions &amp; Fine-Tuning'"),
            'Appearance tab must group numeric sizing controls inside a collapsible ExpanderRow');
        assert(!/title:\s*'[^']* & [^']*'/.test(prefsSrc),
            'Libadwaita row/group titles must escape ampersands as &amp; for Pango markup');
        assert(prefsSrc.includes('getAllExpandedSectionDefinitions'),
            'Modules tab must build expanded-sections toggles from getAllExpandedSectionDefinitions');
        assert(prefsSrc.includes("'expanded-sections'"),
            'Modules tab must persist expanded-sections changes to GSettings');
    });

    test('architectural SRP splits and shared CSS classes are wired cleanly', async () => {
        const [extSrc, regSrc, compactSrc, revealSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/services/companionRegistry.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(extSrc.includes('new CompanionRegistry('), 'extension.js must wire CompanionRegistry');
        assert(!regSrc.includes("from '../ui/"), 'CompanionRegistry in services/ must not import from ../ui/');
        assert(compactSrc.includes('new CompactLiveActivityView('),
            'CompactView must delegate recording and focus badges to CompactLiveActivityView');
        assert(revealSrc.includes('new FullscreenRevealCoordinator('),
            'IslandRevealController must delegate fullscreen coordination to FullscreenRevealCoordinator');
        assert(cssSrc.includes('.nomon-island-card'), 'stylesheet.css must define shared .nomon-island-card class');
        assert(cssSrc.includes('.nomon-island-chip'), 'stylesheet.css must define shared .nomon-island-chip class');
    });

    test('osdDropletLogic classifies volume/brightness OSDs, normalizes payloads, and computes fused geometry', () => {
        assertDeepEqual(
            classifyOsdIcon('audio-volume-high-symbolic'),
            {kind: 'volume', displayMode: 'bar', iconName: 'audio-volume-high-symbolic'}
        );
        assertDeepEqual(
            classifyOsdIcon('display-brightness-symbolic'),
            {kind: 'brightness', displayMode: 'bar', iconName: 'display-brightness-symbolic'}
        );
        assertEqual(classifyOsdIcon('input-keyboard-symbolic'), null);
        assertEqual(classifyOsdIcon(null), null);

        assertDeepEqual(
            normalizeOsdPayload({kind: 'volume', iconName: 'audio-volume-muted-symbolic', level: 0.4, maxLevel: 1}),
            {kind: 'volume', displayMode: 'bar', iconName: 'audio-volume-muted-symbolic', label: '', level: 0, percentage: 0, muted: true}
        );
        assertDeepEqual(
            normalizeOsdPayload({kind: 'brightness', iconName: 'display-brightness-symbolic', level: 0.75, maxLevel: 1}),
            {kind: 'brightness', displayMode: 'bar', iconName: 'display-brightness-symbolic', label: '', level: 0.75, percentage: 75, muted: false}
        );

        assertDeepEqual(resolveOsdAction({visible: true, mode: 'compact', hiddenForFullscreen: false}), {intercept: true, showDroplet: true});
        assertDeepEqual(resolveOsdAction({visible: true, mode: 'expanded', hiddenForFullscreen: false}), {intercept: true, showDroplet: false});
        assertDeepEqual(resolveOsdAction({visible: true, mode: 'compact', hiddenForFullscreen: true}), {intercept: false, showDroplet: false});

        const fused = computeDropletGeometry({anchorRect: {x: 500, y: 8, width: 220, height: 32}, scaleFactor: 1});
        assertEqual(fused.fused, true);
        assert(fused.filletWidth > 0, 'Fused droplet should include concave fillet shoulders');
        assertEqual(fused.y, 39, 'Fused droplet should overlap bottom border by 1px for seamless fusion');

        const standalone = computeDropletGeometry({anchorRect: {x: 600, y: 8, width: 70, height: 22}, scaleFactor: 1});
        assertEqual(standalone.fused, false);
        assertEqual(standalone.filletWidth, 0);
    });
});
