/**
 * tests/focusTimerLogic.test.js
 *
 * Unit tests for live active session extension (`extendTimerState`),
 * D-Bus `Extend` validation, and standalone `LocalFocusTimerService.extend`.
 */

import {
    DEFAULT_EXTEND_SEC,
    FOCUS_PHASES,
    FOCUS_STATUS,
    MAX_EXTEND_SEC,
    MAX_REMAINING_SEC,
    MIN_EXTEND_SEC,
    advanceTimerState,
    createInitialTimerState,
    extendTimerState,
    pauseTimerState,
    startTimerState,
} from '../shared/focusTimerLogic.js';
import {FocusDbusService} from '../extensions/focus/services/focusDbusService.js';
import {LocalFocusTimerService} from '../tools/focus/services/localFocusTimerService.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {assert, assertEqual, describe, test} from './harness.js';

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
