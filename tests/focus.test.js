/**
 * tests/focus.test.js
 *
 * Unit tests for Nomon Focus pure domain logic, session persistence & stats,
 * companion/integrated/standalone geometry, ambient presets, chart scaling,
 * and Nomon Manager preview registration.
 */

import {
    NOMON_COLORS,
    NOMON_HIGH_CONTRAST_DARK_COLORS,
    NOMON_HIGH_CONTRAST_LIGHT_COLORS,
    NOMON_LIGHT_COLORS,
    THEME_VARIANTS,
    getNomonColors,
    resolveThemeState,
} from '../shared/designTokens.js';
import {
    FOCUS_PHASES,
    FOCUS_STATUS,
    advanceTimerState,
    createInitialTimerState,
    formatTimeRemaining,
    pauseTimerState,
    setPhaseState,
    skipPhaseState,
    startTimerState,
    stopTimerState,
} from '../shared/focusTimerLogic.js';
import {
    appendSession,
    computeDailySeries,
    computeFocusStats,
    computeWeeklySeries,
    deserializeSessions,
    serializeSessions,
    toLocalDateKey,
} from '../shared/focusSessionsLogic.js';
import {
    FOCUS_PRESENTATION_MODES,
    computeCapsulePosition,
    resolveCapsulePresentation,
} from '../extensions/focus/logic/focusGeometryLogic.js';
import {
    AMBIENT_PRESETS,
    clampVolume,
    computeEffectiveGain,
} from '../tools/focus/logic/ambientPresetsLogic.js';
import {
    buildChartDataset,
    formatDurationShort,
} from '../tools/focus/logic/focusChartLogic.js';
import {
    getStatsChartPalette,
    getTimerRingPalette,
} from '../tools/focus/logic/focusThemeLogic.js';
import {buildFocusAppCss} from '../tools/focus/ui/styles.js';
import {AmbientAudioService} from '../tools/focus/services/ambientAudioService.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {createNomonPreviewRegistry} from '../tools/manager/previews/desktopPreviews.js';
import {assert, assertDeepEqual, assertEqual, describe, test} from './harness.js';

describe('shared/focusTimerLogic', () => {
    test('formats remaining time as MM:SS', () => {
        assertEqual(formatTimeRemaining(1500), '25:00');
        assertEqual(formatTimeRemaining(65), '01:05');
        assertEqual(formatTimeRemaining(0), '00:00');
        assertEqual(formatTimeRemaining(-4), '00:00');
        assertEqual(formatTimeRemaining(59.2), '01:00');
    });

    test('transitions through start, pause, resume, and stop', () => {
        const cfg = {focusDurationMin: 25, shortBreakMin: 5, longBreakMin: 15, sessionsBeforeLongBreak: 4};
        let state = createInitialTimerState(cfg);
        assertEqual(state.status, FOCUS_STATUS.IDLE);
        assertEqual(state.remainingSec, 1500);

        state = startTimerState(state, cfg, {tag: 'Coding', nowIso: '2026-12-20T10:00:00.000Z'});
        assertEqual(state.status, FOCUS_STATUS.RUNNING);
        assertEqual(state.tag, 'Coding');
        assertEqual(state.startedAtIso, '2026-12-20T10:00:00.000Z');

        const ticked = advanceTimerState(state, 10, cfg, {nowIso: '2026-12-20T10:00:10.000Z'});
        assertEqual(ticked.phaseFinished, false);
        assertEqual(ticked.completedSession, null);
        assertEqual(ticked.state.remainingSec, 1490);

        const paused = pauseTimerState(ticked.state);
        assertEqual(paused.status, FOCUS_STATUS.PAUSED);

        const resumed = startTimerState(paused, cfg, {nowIso: '2026-12-20T10:05:00.000Z'});
        assertEqual(resumed.status, FOCUS_STATUS.RUNNING);
        assertEqual(resumed.remainingSec, 1490);
        assertEqual(resumed.startedAtIso, '2026-12-20T10:00:00.000Z');

        const stopped = stopTimerState(resumed, cfg);
        assertEqual(stopped.status, FOCUS_STATUS.IDLE);
        assertEqual(stopped.remainingSec, 1500);
    });

    test('completes focus phase, emits session, and rotates to long break on cycle', () => {
        const cfg = {
            focusDurationMin: 1,
            shortBreakMin: 5,
            longBreakMin: 15,
            sessionsBeforeLongBreak: 2,
            autoStartBreaks: false,
            autoStartFocus: true,
        };

        let state = startTimerState(createInitialTimerState(cfg), cfg, {
            tag: 'Deep Work',
            nowIso: '2026-12-20T10:00:00.000Z',
        });

        const res1 = advanceTimerState(state, 60, cfg, {nowIso: '2026-12-20T10:01:00.000Z'});
        assertEqual(res1.phaseFinished, true);
        assertEqual(res1.finishedPhase, FOCUS_PHASES.FOCUS);
        assertEqual(res1.nextPhase, FOCUS_PHASES.SHORT_BREAK);
        assertEqual(res1.state.status, FOCUS_STATUS.IDLE);
        assertEqual(res1.state.completedSessions, 1);
        assert(res1.completedSession !== null, 'Expected completed session record');
        assertEqual(res1.completedSession.durationSec, 60);

        // Short break auto-starts focus when finished
        let breakState = startTimerState(res1.state, cfg, {nowIso: '2026-12-20T10:02:00.000Z'});
        const res2 = advanceTimerState(breakState, 300, cfg, {nowIso: '2026-12-20T10:07:00.000Z'});
        assertEqual(res2.nextPhase, FOCUS_PHASES.FOCUS);
        assertEqual(res2.state.status, FOCUS_STATUS.RUNNING);
        assertEqual(res2.completedSession, null);

        // Second completed focus session triggers long break
        const res3 = advanceTimerState(res2.state, 60, cfg, {nowIso: '2026-12-20T10:08:00.000Z'});
        assertEqual(res3.nextPhase, FOCUS_PHASES.LONG_BREAK);
        assertEqual(res3.state.completedSessions, 2);
    });

    test('skips and switches phases cleanly', () => {
        const cfg = {focusDurationMin: 25, shortBreakMin: 5, longBreakMin: 15, sessionsBeforeLongBreak: 4};
        const skipped = skipPhaseState(createInitialTimerState(cfg), cfg);
        assertEqual(skipped.state.phase, FOCUS_PHASES.SHORT_BREAK);
        assertEqual(skipped.state.status, FOCUS_STATUS.IDLE);
        assertEqual(skipped.state.remainingSec, 300);

        const longBreak = setPhaseState(skipped.state, FOCUS_PHASES.LONG_BREAK, cfg);
        assertEqual(longBreak.phase, FOCUS_PHASES.LONG_BREAK);
        assertEqual(longBreak.remainingSec, 900);
    });
});

describe('shared/focusSessionsLogic', () => {
    test('serializes, deserializes, and survives corrupt JSON', () => {
        assertEqual(deserializeSessions('').length, 0);
        assertEqual(deserializeSessions('{bad-json').length, 0);

        const list = appendSession([], {
            id: 's1',
            startedAt: '2026-12-20T09:00:00.000Z',
            endedAt: '2026-12-20T09:25:00.000Z',
            durationSec: 1500,
            phase: 'focus',
            tag: 'Deep Work',
            completed: true,
        });
        const roundTrip = deserializeSessions(serializeSessions(list));
        assertEqual(roundTrip.length, 1);
        assertEqual(roundTrip[0].tag, 'Deep Work');
        assertEqual(roundTrip[0].durationSec, 1500);
    });

    test('computes today totals, streaks, tag breakdown, and daily/weekly series', () => {
        const now = new Date(2026, 11, 20, 18, 0, 0); // Dec 20, 2026 local
        const dayOffsetIso = offsetDays => {
            const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetDays, 12, 0, 0);
            return d.toISOString();
        };

        const sessions = [
            {endedAt: dayOffsetIso(0), durationSec: 1500, phase: 'focus', tag: 'Coding', completed: true},
            {endedAt: dayOffsetIso(0), durationSec: 1800, phase: 'focus', tag: 'Reading', completed: true},
            {endedAt: dayOffsetIso(1), durationSec: 1500, phase: 'focus', tag: 'Coding', completed: true},
            {endedAt: dayOffsetIso(2), durationSec: 1500, phase: 'focus', tag: 'Coding', completed: true},
            {endedAt: dayOffsetIso(5), durationSec: 1500, phase: 'focus', tag: 'Design', completed: true},
        ];

        const stats = computeFocusStats(sessions, now);
        assertEqual(stats.todaySessions, 2);
        assertEqual(stats.todayFocusSec, 3300);
        assertEqual(stats.totalSessions, 5);
        assertEqual(stats.currentStreakDays, 3);
        assertEqual(stats.bestStreakDays, 3);
        assertEqual(stats.tagBreakdown[0].tag, 'Coding');
        assertEqual(stats.tagBreakdown[0].count, 3);

        const daily = computeDailySeries(sessions, 7, now);
        assertEqual(daily.length, 7);
        assertEqual(daily[6].dateKey, toLocalDateKey(now));
        assertEqual(daily[6].minutes, 55);

        const weekly = computeWeeklySeries(sessions, 6, now);
        assertEqual(weekly.length, 6);
        assert(weekly[5].minutes >= 55, 'Expected current week bucket to include today');
    });
});

describe('extensions/focus/logic/focusGeometryLogic', () => {
    test('resolves companion, integrated, and standalone presentation modes', () => {
        const companionIdle = resolveCapsulePresentation({
            displayMode: 'companion',
            islandActive: true,
            anchor: {visible: true},
            timerStatus: 'idle',
        });
        assertEqual(companionIdle.mode, FOCUS_PRESENTATION_MODES.COMPANION);
        assertEqual(companionIdle.visible, false);

        const companionRunning = resolveCapsulePresentation({
            displayMode: 'companion',
            islandActive: true,
            anchor: {visible: true},
            timerStatus: 'running',
        });
        assertEqual(companionRunning.visible, true);

        const integratedRunning = resolveCapsulePresentation({
            displayMode: 'integrated',
            islandActive: true,
            anchor: {visible: true},
            timerStatus: 'running',
        });
        assertEqual(integratedRunning.mode, FOCUS_PRESENTATION_MODES.INTEGRATED);
        assertEqual(integratedRunning.visible, false);

        const standaloneFallback = resolveCapsulePresentation({
            displayMode: 'integrated',
            islandActive: false,
            anchor: null,
            timerStatus: 'running',
        });
        assertEqual(standaloneFallback.mode, FOCUS_PRESENTATION_MODES.STANDALONE);
        assertEqual(standaloneFallback.visible, true);

        const companionFullscreen = resolveCapsulePresentation({
            displayMode: 'companion',
            islandActive: true,
            anchor: {visible: true},
            timerStatus: 'running',
            inFullscreen: true,
        });
        assertEqual(companionFullscreen.visible, false);

        const standaloneFullscreen = resolveCapsulePresentation({
            displayMode: 'companion',
            islandActive: false,
            anchor: null,
            timerStatus: 'running',
            inFullscreen: true,
        });
        assertEqual(standaloneFullscreen.visible, false);

        const companionHostHidden = resolveCapsulePresentation({
            displayMode: 'companion',
            islandActive: true,
            anchor: {visible: false},
            timerStatus: 'running',
            inFullscreen: false,
        });
        assertEqual(companionHostHidden.visible, false);
    });

    test('positions companion capsule to the right, flips left near edge, and centers standalone', () => {
        const monitor = {x: 0, y: 0, width: 1920, height: 1080};

        const right = computeCapsulePosition({
            mode: 'companion',
            monitor,
            anchor: {x: 860, y: 8, width: 200, height: 32, visible: true, expanded: false},
            capsuleWidth: 120,
            capsuleHeight: 28,
            scaleFactor: 1,
        });
        assertEqual(right.side, 'right');
        assertEqual(right.x, 1068);
        assertEqual(right.y, 10);

        const left = computeCapsulePosition({
            mode: 'companion',
            monitor,
            anchor: {x: 1700, y: 8, width: 200, height: 32, visible: true, expanded: false},
            capsuleWidth: 120,
            capsuleHeight: 28,
            scaleFactor: 1,
        });
        assertEqual(left.side, 'left');
        assertEqual(left.x, 1572);

        const standalone = computeCapsulePosition({
            mode: 'standalone',
            monitor,
            anchor: null,
            capsuleWidth: 120,
            capsuleHeight: 28,
            topMargin: 6,
            panelHeight: 32,
            scaleFactor: 1,
        });
        assertEqual(standalone.side, 'center');
        assertEqual(standalone.x, 900);
        assertEqual(standalone.y, 38);
    });
});

describe('tools/focus logic and Manager preview', () => {
    test('computes ambient audio gains safely', () => {
        assert(AMBIENT_PRESETS.length >= 4, 'Expected ambient sound presets');
        assertEqual(clampVolume(1.5), 1);
        assertEqual(clampVolume(-0.2), 0);
        assertEqual(computeEffectiveGain('off', 0.8), 0);
        assert(computeEffectiveGain('brown', 0.5) > 0, 'Expected positive gain for brown noise');
    });

    test('formats durations and builds chart datasets', () => {
        assertEqual(formatDurationShort(0), '0m');
        assertEqual(formatDurationShort(1500), '25m');
        assertEqual(formatDurationShort(4500), '1h 15m');
        assertEqual(formatDurationShort(7200), '2h');

        const ds = buildChartDataset([], 'daily');
        assertEqual(ds.bars.length, 7);
        assertEqual(ds.maxMinutes, 60);
    });

    test('registers focus@nomon.local in the Manager PreviewRegistry', () => {
        const registry = createNomonPreviewRegistry();
        assert(registry.has('focus@nomon.local'), 'Expected focus@nomon.local preview renderer');
    });

    test('AmbientAudioService uses lazy dynamic GStreamer import and degrades cleanly when unavailable', async () => {
        const src = await readTextFile('tools/focus/services/ambientAudioService.js');
        assert(
            !/^\s*import\s+Gst\s+from\s+['"]gi:\/\/Gst['"]/m.test(src),
            'ambientAudioService.js must not statically import gi://Gst at top level'
        );

        const tracker = new ResourceTracker();
        let loadAttempts = 0;
        const service = new AmbientAudioService(tracker, {
            gstLoader: async () => {
                loadAttempts++;
                throw new Error('Typelib file for namespace Gst not found');
            },
        });

        // Turning off should not even attempt to load GStreamer
        assertEqual(await service.setPreset('off'), true);
        assertEqual(loadAttempts, 0);

        // Selecting a sound preset when GStreamer is unavailable degrades cleanly
        assertEqual(await service.setPreset('brown'), false);
        assertEqual(service.presetId, 'off');
        assertEqual(loadAttempts, 1);

        // Completion chime also degrades cleanly and reuses the cached load result
        assertEqual(await service.playCompletionChime(), false);
        assertEqual(loadAttempts, 1);

        tracker.dispose();
    });

    test('AmbientAudioService sets GEnum string properties via Gst.util_set_object_arg and cleans up on dispose', async () => {
        const tracker = new ResourceTracker();
        const utilArgCalls = [];
        const setPropCalls = [];
        const pipelineStates = [];

        class MockElement {
            constructor(factoryName, name) {
                this.factoryName = factoryName;
                this.name = name;
            }

            set_property(prop, val) {
                if (typeof val === 'string')
                    throw new TypeError(`GEnum property ${prop} cannot be set from string ${val}`);
                setPropCalls.push({element: this.name, prop, val});
            }

            link(_other) {
                return true;
            }
        }

        class MockPipeline {
            constructor({name}) {
                this.name = name;
                this.elements = [];
            }

            add(el) {
                this.elements.push(el);
            }

            set_state(state) {
                pipelineStates.push({name: this.name, state});
            }
        }

        const mockGst = {
            State: {NULL: 1, PLAYING: 4},
            init: () => {},
            Pipeline: MockPipeline,
            ElementFactory: {
                make: (factoryName, name) => new MockElement(factoryName, name),
                find: () => true,
            },
            util_set_object_arg: (element, prop, val) => {
                utilArgCalls.push({element: element.name, prop, val});
            },
        };

        const service = new AmbientAudioService(tracker, {
            gstLoader: async () => ({default: mockGst}),
        });

        assertEqual(await service.setPreset('brown'), true);
        assertEqual(service.presetId, 'brown');
        assertDeepEqual(utilArgCalls, [
            {element: 'src', prop: 'wave', val: 'red-noise'},
            {element: 'filter', prop: 'mode', val: 'low-pass'},
        ]);

        assertEqual(await service.playCompletionChime(), true);
        assert(
            utilArgCalls.some(c => c.element === 'chime-src' && c.prop === 'wave' && c.val === 'sine'),
            'Expected chime wave property to be set via Gst.util_set_object_arg'
        );

        tracker.dispose();
        assert(
            pipelineStates.some(s => s.name === 'nomon-focus-brown' && s.state === mockGst.State.NULL),
            'Expected ambient pipeline to transition to NULL on dispose'
        );
        assert(
            pipelineStates.some(s => s.name === 'nomon-focus-chime' && s.state === mockGst.State.NULL),
            'Expected chime pipeline to transition to NULL on dispose'
        );
    });

    test('FocusTimerService emits state (restoring Auto-DND) before firing onPhaseFinished', async () => {
        const src = await readTextFile('extensions/focus/services/focusTimerService.js');
        const tickMatch = src.match(/_onTick\(\)\s*\{[\s\S]*?\n    \}/);
        assert(tickMatch !== null, 'Expected _onTick() method in focusTimerService.js');
        const tickBody = tickMatch[0];
        const emitIdx = tickBody.indexOf('this._emitState()');
        const finishedIdx = tickBody.indexOf('this._onPhaseFinished?.(');
        assert(emitIdx !== -1 && finishedIdx !== -1, 'Expected both _emitState() and _onPhaseFinished in _onTick()');
        assert(
            emitIdx < finishedIdx,
            'FocusTimerService._onTick() must call _emitState() (restoring Auto-DND) before _onPhaseFinished()'
        );
    });

    test('resolves dark, light, and High Contrast theme states and color tokens', () => {
        const darkState = resolveThemeState({dark: true, high_contrast: false});
        assertEqual(darkState.variant, THEME_VARIANTS.DARK);
        assertEqual(getNomonColors(darkState), NOMON_COLORS);

        const lightState = resolveThemeState({dark: false, high_contrast: false});
        assertEqual(lightState.variant, THEME_VARIANTS.LIGHT);
        assertEqual(getNomonColors(lightState), NOMON_LIGHT_COLORS);

        const hcDark = resolveThemeState({dark: true, high_contrast: true});
        assertEqual(hcDark.variant, THEME_VARIANTS.HIGH_CONTRAST_DARK);
        assertEqual(getNomonColors(hcDark), NOMON_HIGH_CONTRAST_DARK_COLORS);

        const hcLight = resolveThemeState({get_dark: () => false, get_high_contrast: () => true});
        assertEqual(hcLight.variant, THEME_VARIANTS.HIGH_CONTRAST_LIGHT);
        assertEqual(getNomonColors(hcLight), NOMON_HIGH_CONTRAST_LIGHT_COLORS);
    });

    test('buildFocusAppCss adapts surfaces, popovers, and borders across light, dark, and High Contrast', () => {
        const darkCss = buildFocusAppCss({dark: true, highContrast: false});
        assert(darkCss.includes(NOMON_COLORS.surfaceBase), 'Dark CSS must use dark surfaceBase');
        assert(darkCss.includes('#121216'), 'Dark CSS must use dark popover surface');

        const lightCss = buildFocusAppCss({dark: false, highContrast: false});
        assert(lightCss.includes(NOMON_LIGHT_COLORS.surfaceBase), 'Light CSS must use light surfaceBase');
        assert(lightCss.includes(NOMON_LIGHT_COLORS.inkPrimary), 'Light CSS must use dark inkPrimary');
        assert(!lightCss.includes('#121216'), 'Light CSS must not hardcode dark popover surface');

        const hcLightCss = buildFocusAppCss({dark: false, highContrast: true});
        assert(hcLightCss.includes(NOMON_HIGH_CONTRAST_LIGHT_COLORS.surfaceBase), 'HC light CSS must use pure white surface');
        assert(hcLightCss.includes('border: 2px solid'), 'HC CSS must use crisp 2px borders');

        const hcDarkCss = buildFocusAppCss({dark: true, highContrast: true});
        assert(hcDarkCss.includes(NOMON_HIGH_CONTRAST_DARK_COLORS.surfaceBase), 'HC dark CSS must use pure black surface');
        assert(hcDarkCss.includes('border: 2px solid'), 'HC dark CSS must use crisp 2px borders');
    });

    test('Cairo timer ring and stats chart palettes adapt cleanly across all theme variants', () => {
        const variants = [
            {dark: true, highContrast: false},
            {dark: false, highContrast: false},
            {dark: true, highContrast: true},
            {dark: false, highContrast: true},
        ];

        for (const state of variants) {
            const ring = getTimerRingPalette(state);
            const chart = getStatsChartPalette(state);
            for (const rgba of [ring.trackRgba, ring.phaseFocusRgba, ring.timeRgba, ring.subTextRgba]) {
                assertEqual(rgba.length, 4);
                for (const c of rgba)
                    assert(Number.isFinite(c) && c >= 0 && c <= 1, `Invalid ring RGBA channel: ${c}`);
            }
            for (const rgba of [chart.gridZeroRgba, chart.gridRgba, chart.barCurrentRgba, chart.barPastRgba]) {
                assertEqual(rgba.length, 4);
                for (const c of rgba)
                    assert(Number.isFinite(c) && c >= 0 && c <= 1, `Invalid chart RGBA channel: ${c}`);
            }
        }

        const lightRing = getTimerRingPalette({dark: false, highContrast: false});
        const darkRing = getTimerRingPalette({dark: true, highContrast: false});
        assert(lightRing.timeRgba[0] < 0.2, 'Light mode timer digits must use dark ink');
        assert(darkRing.timeRgba[0] > 0.9, 'Dark mode timer digits must use bright ink');
        assert(lightRing.trackRgba[0] === 0, 'Light mode timer track must use dark translucent stroke');

        const hcRing = getTimerRingPalette({dark: false, highContrast: true});
        const hcChart = getStatsChartPalette({dark: false, highContrast: true});
        assert(hcRing.lineWidth > lightRing.lineWidth, 'High Contrast ring must increase stroke width');
        assert(hcChart.barStrokeRgba !== null, 'High Contrast chart bars must include an outline stroke');
    });

    test('Nomon Focus follows system ColorScheme.DEFAULT and cleans up StyleManager signals via ResourceTracker', async () => {
        const focusSrc = await readTextFile('tools/focus.js');
        assert(focusSrc.includes('Adw.ColorScheme.DEFAULT'), 'tools/focus.js must use Adw.ColorScheme.DEFAULT');
        assert(!focusSrc.includes('Adw.ColorScheme.PREFER_DARK'), 'tools/focus.js must not force PREFER_DARK');

        const winSrc = await readTextFile('tools/focus/ui/focusWindow.js');
        assert(winSrc.includes("this._tracker.connect(this._styleManager, 'notify::dark'"), 'focusWindow.js must track notify::dark');
        assert(winSrc.includes("this._tracker.connect(this._styleManager, 'notify::high-contrast'"), 'focusWindow.js must track notify::high-contrast');
    });
});
