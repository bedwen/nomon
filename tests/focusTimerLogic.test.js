/**
 * tests/focusTimerLogic.test.js
 *
 * Unit tests for live active session extension (`extendTimerState`),
 * D-Bus `Extend` validation, and standalone `LocalFocusTimerService.extend`.
 */

import {
    DEFAULT_EXTEND_SEC,
    DEFAULT_FOCUS_CONFIG,
    FOCUS_PHASES,
    FOCUS_STATUS,
    FOCUS_TIMER_SETTINGS_KEYS,
    MAX_EXTEND_SEC,
    MAX_REMAINING_SEC,
    MIN_EXTEND_SEC,
    advanceTimerState,
    createInitialTimerState,
    extendTimerState,
    pauseTimerState,
    readFocusTimerConfig,
    skipPhaseState,
    startTimerState,
} from '../shared/focusTimerLogic.js';
import {FocusDbusService} from '../extensions/focus/services/focusDbusService.js';
import {LocalFocusTimerService} from '../tools/focus/services/localFocusTimerService.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {assert, assertDeepEqual, assertEqual, describe, test} from './harness.js';

describe('shared/focusTimerLogic extendTimerState', () => {
    test('is a no-op when timer is idle or state is missing', () => {
        const cfg = {focusDurationMin: 25, shortBreakMin: 5, longBreakMin: 15};
        const idle = createInitialTimerState(cfg);
        const snapshot = JSON.stringify(idle);

        const next = extendTimerState(idle, 300, 1_700_000_000_000);
        assertEqual(next, idle);
        assertEqual(JSON.stringify(idle), snapshot);
        assertEqual(extendTimerState(null, 300, 1_700_000_000_000), null);
    });

    test('extends a running session immutably and updates remainingSec, totalSec, durationSec, and endAtMs', () => {
        const cfg = {focusDurationMin: 25, shortBreakMin: 5, longBreakMin: 15};
        const running = startTimerState(createInitialTimerState(cfg), cfg, {
            tag: 'Deep Work',
            nowIso: '2026-12-28T10:00:00.000Z',
        });
        const ticked = advanceTimerState(running, 300, cfg, {
            nowIso: '2026-12-28T10:05:00.000Z',
        }).state;
        const beforeSnapshot = JSON.stringify(ticked);
        const nowMs = 1_798_452_300_000;

        const extended = extendTimerState(ticked, DEFAULT_EXTEND_SEC, nowMs);
        assert(extended !== ticked, 'Expected a new state object');
        assertEqual(JSON.stringify(ticked), beforeSnapshot);
        assertEqual(extended.status, FOCUS_STATUS.RUNNING);
        assertEqual(extended.phase, FOCUS_PHASES.FOCUS);
        assertEqual(extended.remainingSec, 1500);
        assertEqual(extended.totalSec, 1800);
        assertEqual(extended.durationSec, 1800);
        assertEqual(extended.endAtMs, nowMs + 1500 * 1000);
    });

    test('extends a paused session immutably and clears endAtMs', () => {
        const cfg = {focusDurationMin: 20, shortBreakMin: 5, longBreakMin: 15};
        const running = startTimerState(createInitialTimerState(cfg), cfg, {
            tag: 'Coding',
            nowIso: '2026-12-28T10:00:00.000Z',
        });
        const paused = pauseTimerState(running);
        const beforeSnapshot = JSON.stringify(paused);

        const extended = extendTimerState(paused, 300, 1_798_452_600_000);
        assert(extended !== paused, 'Expected a new state object');
        assertEqual(JSON.stringify(paused), beforeSnapshot);
        assertEqual(extended.status, FOCUS_STATUS.PAUSED);
        assertEqual(extended.remainingSec, 1500);
        assertEqual(extended.totalSec, 1500);
        assertEqual(extended.durationSec, 1500);
        assertEqual(extended.endAtMs, null);
    });

    test('clamps deltaSeconds to [60, 3600] and caps remainingSec at 7200s', () => {
        const cfg = {focusDurationMin: 10, shortBreakMin: 5, longBreakMin: 15};
        const running = startTimerState(createInitialTimerState(cfg), cfg, {
            nowIso: '2026-12-28T10:00:00.000Z',
        });
        const nowMs = 1_798_453_000_000;

        const minClamped = extendTimerState(running, 10, nowMs);
        assertEqual(minClamped.remainingSec, 600 + MIN_EXTEND_SEC);
        assertEqual(minClamped.totalSec, 600 + MIN_EXTEND_SEC);

        const maxClamped = extendTimerState(running, 99_999, nowMs);
        assertEqual(maxClamped.remainingSec, 600 + MAX_EXTEND_SEC);
        assertEqual(maxClamped.totalSec, 600 + MAX_EXTEND_SEC);

        const nearCap = {
            ...running,
            remainingSec: 7000,
            totalSec: 7000,
        };
        const capped = extendTimerState(nearCap, 600, nowMs);
        assertEqual(capped.remainingSec, MAX_REMAINING_SEC);
        assertEqual(capped.totalSec, 7200);
        assertEqual(capped.durationSec, 7200);
        assertEqual(capped.endAtMs, nowMs + MAX_REMAINING_SEC * 1000);

        const atCap = extendTimerState(capped, 300, nowMs);
        assertEqual(atCap.remainingSec, MAX_REMAINING_SEC);
        assertEqual(atCap.totalSec, 7200);
    });
});

describe('Focus extend service & D-Bus wiring', () => {
    test('FocusDbusService.Extend forwards rounded finite delta and rejects invalid input', () => {
        const tracker = new ResourceTracker();
        const received = [];
        try {
            const dbus = new FocusDbusService(tracker, {
                autoExport: false,
                getState: () => ({}),
                onExtend: sec => {
                    received.push(sec);
                    return true;
                },
            });

            assertEqual(dbus.Extend(300), true);
            assertEqual(dbus.Extend(120.4), true);
            assertEqual(dbus.Extend(NaN), false);
            assertEqual(dbus.Extend('300'), false);
            assertEqual(received.length, 2);
            assertEqual(received[0], 300);
            assertEqual(received[1], 120);
        } finally {
            tracker.dispose();
        }
    });

    test('LocalFocusTimerService.extend updates active sessions and ignores idle state', () => {
        const tracker = new ResourceTracker();
        const emitted = [];
        try {
            const svc = new LocalFocusTimerService(tracker, {
                config: {focusDurationMin: 25, shortBreakMin: 5, longBreakMin: 15},
                onStateChanged: state => emitted.push(state),
            });

            assertEqual(svc.extend(300), false);
            assertEqual(svc.getState().remainingSec, 1500);

            svc.start('Deep Work');
            assertEqual(svc.extend(300), true);
            assertEqual(svc.getState().remainingSec, 1800);
            assertEqual(svc.getState().totalSec, 1800);

            svc.pause();
            assertEqual(svc.extend(300), true);
            assertEqual(svc.getState().status, FOCUS_STATUS.PAUSED);
            assertEqual(svc.getState().remainingSec, 2100);
            assert(emitted.length >= 3, 'Expected state change notifications');
        } finally {
            tracker.dispose();
        }
    });
});

describe('shared/focusTimerLogic preference-aware skipPhaseState & 7-key config reader', () => {
    test('skipPhaseState keeps idle in idle and transitions active states according to autoStart preferences', () => {
        const nowIso = '2026-12-28T11:00:00.000Z';
        const cfgNoAuto = {
            focusDurationMin: 25,
            shortBreakMin: 5,
            longBreakMin: 15,
            sessionsBeforeLongBreak: 2,
            autoStartBreaks: false,
            autoStartFocus: false,
        };
        const cfgAutoAll = {
            ...cfgNoAuto,
            autoStartBreaks: true,
            autoStartFocus: true,
        };

        // 1. Skipping from idle stays idle even if auto-start flags are enabled
        const idleSkip = skipPhaseState(createInitialTimerState(cfgAutoAll), cfgAutoAll, {nowIso});
        assertEqual(idleSkip.state.status, FOCUS_STATUS.IDLE);
        assertEqual(idleSkip.state.phase, FOCUS_PHASES.SHORT_BREAK);
        assertEqual(idleSkip.state.remainingSec, 300);
        assertEqual(idleSkip.state.completedSessions, 0);
        assertEqual(idleSkip.state.startedAtIso, null);

        // 2. Skipping from running focus with autoStartBreaks=false -> paused break (capsule stays visible)
        const runningFocus = startTimerState(createInitialTimerState(cfgNoAuto), cfgNoAuto, {
            tag: 'Deep Work',
            nowIso: '2026-12-28T10:30:00.000Z',
        });
        const pausedBreak = skipPhaseState(runningFocus, cfgNoAuto, {nowIso}).state;
        assertEqual(pausedBreak.status, FOCUS_STATUS.PAUSED);
        assertEqual(pausedBreak.phase, FOCUS_PHASES.SHORT_BREAK);
        assertEqual(pausedBreak.remainingSec, 300);
        assertEqual(pausedBreak.completedSessions, 0);
        assertEqual(pausedBreak.startedAtIso, null);

        // 3. Skipping from paused break with autoStartFocus=false -> paused focus
        const pausedFocus = skipPhaseState(pausedBreak, cfgNoAuto, {nowIso}).state;
        assertEqual(pausedFocus.status, FOCUS_STATUS.PAUSED);
        assertEqual(pausedFocus.phase, FOCUS_PHASES.FOCUS);
        assertEqual(pausedFocus.remainingSec, 1500);
        assertEqual(pausedFocus.completedSessions, 0);
        assertEqual(pausedFocus.startedAtIso, null);

        // 4. Skipping from running/paused focus with autoStartBreaks=true -> running break
        const autoBreak = skipPhaseState(pausedFocus, cfgAutoAll, {nowIso}).state;
        assertEqual(autoBreak.status, FOCUS_STATUS.RUNNING);
        assertEqual(autoBreak.phase, FOCUS_PHASES.SHORT_BREAK);
        assertEqual(autoBreak.remainingSec, 300);
        assertEqual(autoBreak.completedSessions, 0);
        assertEqual(autoBreak.startedAtIso, nowIso);

        // 5. Skipping from running break with autoStartFocus=true -> running focus
        const autoFocus = skipPhaseState(autoBreak, cfgAutoAll, {nowIso}).state;
        assertEqual(autoFocus.status, FOCUS_STATUS.RUNNING);
        assertEqual(autoFocus.phase, FOCUS_PHASES.FOCUS);
        assertEqual(autoFocus.remainingSec, 1500);
        assertEqual(autoFocus.completedSessions, 0);
        assertEqual(autoFocus.startedAtIso, nowIso);

        // 6. Respects sessionsBeforeLongBreak without incrementing completedSessions
        const nearLongBreak = {...runningFocus, completedSessions: 1};
        const skippedToLong = skipPhaseState(nearLongBreak, cfgNoAuto, {nowIso}).state;
        assertEqual(skippedToLong.phase, FOCUS_PHASES.LONG_BREAK);
        assertEqual(skippedToLong.remainingSec, 900);
        assertEqual(skippedToLong.completedSessions, 1);
        assertEqual(skippedToLong.status, FOCUS_STATUS.PAUSED);
    });

    test('readFocusTimerConfig reads all 7 timer GSettings keys and falls back cleanly when absent', () => {
        assertDeepEqual(FOCUS_TIMER_SETTINGS_KEYS, [
            'focus-duration-min',
            'short-break-min',
            'long-break-min',
            'sessions-before-long-break',
            'auto-start-breaks',
            'auto-start-focus',
            'default-tag',
        ]);
        assertDeepEqual(readFocusTimerConfig(null), DEFAULT_FOCUS_CONFIG);

        const values = {
            'focus-duration-min': 45,
            'short-break-min': 8,
            'long-break-min': 20,
            'sessions-before-long-break': 3,
            'auto-start-breaks': true,
            'auto-start-focus': true,
            'default-tag': '  Architecture  ',
        };
        const mockSettings = {
            settings_schema: {has_key: key => Object.prototype.hasOwnProperty.call(values, key)},
            get_int: key => values[key],
            get_boolean: key => values[key],
            get_string: key => values[key],
        };
        assertDeepEqual(readFocusTimerConfig(mockSettings), {
            focusDurationMin: 45,
            shortBreakMin: 8,
            longBreakMin: 20,
            sessionsBeforeLongBreak: 3,
            autoStartBreaks: true,
            autoStartFocus: true,
            defaultTag: 'Architecture',
        });

        // Partial schema missing some keys falls back to defaults for missing entries
        const partialSettings = {
            settings_schema: {has_key: key => key === 'auto-start-breaks'},
            get_int: () => {
                throw new Error('should not read absent int key');
            },
            get_boolean: key => (key === 'auto-start-breaks'),
            get_string: () => {
                throw new Error('should not read absent string key');
            },
        };
        assertDeepEqual(readFocusTimerConfig(partialSettings), {
            ...DEFAULT_FOCUS_CONFIG,
            autoStartBreaks: true,
        });
    });

    test('LocalFocusTimerService syncs ticker on skip and applies live 7-key config via applyConfigToTimerState', () => {
        const tracker = new ResourceTracker();
        try {
            const svc = new LocalFocusTimerService(tracker, {
                config: {
                    focusDurationMin: 25,
                    shortBreakMin: 5,
                    longBreakMin: 15,
                    sessionsBeforeLongBreak: 4,
                    autoStartBreaks: false,
                    autoStartFocus: false,
                    defaultTag: 'Research',
                },
            });
            assertEqual(svc.getState().tag, 'Research');
            assertEqual(svc.getState().sessionsUntilLongBreak, 4);

            // Live config update while idle updates durations & cycle count
            svc.updateConfig({
                focusDurationMin: 30,
                sessionsBeforeLongBreak: 2,
                autoStartBreaks: false,
            });
            assertEqual(svc.getState().remainingSec, 1800);
            assertEqual(svc.getState().sessionsUntilLongBreak, 2);

            // Skip from idle stays idle with ticker stopped
            svc.skip();
            assertEqual(svc.getState().status, FOCUS_STATUS.IDLE);
            assertEqual(svc.getState().phase, FOCUS_PHASES.SHORT_BREAK);
            assertEqual(svc._tickSourceId, 0);

            // Start focus, then update config live without interrupting active run
            svc.setPhase(FOCUS_PHASES.FOCUS);
            svc.start();
            assert(svc._tickSourceId !== 0, 'Expected ticker running after start');
            svc.updateConfig({
                focusDurationMin: 50,
                sessionsBeforeLongBreak: 6,
                autoStartBreaks: false,
            });
            assertEqual(svc.getState().status, FOCUS_STATUS.RUNNING);
            assertEqual(svc.getState().totalSec, 1800);
            assertEqual(svc.getState().sessionsUntilLongBreak, 6);

            // Skip with autoStartBreaks=false -> paused & ticker stopped
            svc.skip();
            assertEqual(svc.getState().status, FOCUS_STATUS.PAUSED);
            assertEqual(svc.getState().phase, FOCUS_PHASES.SHORT_BREAK);
            assertEqual(svc._tickSourceId, 0);

            // Enable autoStartFocus and skip from paused break -> running focus & ticker started
            svc.updateConfig({autoStartFocus: true});
            svc.skip();
            assertEqual(svc.getState().status, FOCUS_STATUS.RUNNING);
            assertEqual(svc.getState().phase, FOCUS_PHASES.FOCUS);
            assert(svc._tickSourceId !== 0, 'Expected ticker started when skip auto-starts next phase');
        } finally {
            tracker.dispose();
        }
    });
});
