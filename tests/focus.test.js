/**
 * tests/focus.test.js
 *
 * Unit tests for Nomon Focus pure domain logic, session persistence & stats,
 * companion/integrated/standalone geometry, ambient presets, chart scaling,
 * and Nomon Manager preview registration.
 */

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
import {createNomonPreviewRegistry} from '../tools/manager/previews/desktopPreviews.js';
import {assert, assertEqual, describe, test} from './harness.js';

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
});
