/**
 * tests/focus.test.js
 *
 * Unit tests for Nomon Focus pure domain logic, session persistence & stats,
 * companion/integrated/standalone geometry, ambient presets, chart scaling,
 * and Nomon Manager preview registration.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    NOMON_COLORS,
    NOMON_HIGH_CONTRAST_DARK_COLORS,
    NOMON_HIGH_CONTRAST_LIGHT_COLORS,
    NOMON_LIGHT_COLORS,
    THEME_VARIANTS,
    getNomonColors,
    resolveThemeState,
} from '../shared/designTokens.js';
import {resolveMonitorScaleFactor} from '../shared/popupModal.js';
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
    DEFAULT_SETUP_VALUES,
    SETUP_BREAK_ALERT_OPTIONS,
    SETUP_DISPLAY_MODE_OPTIONS,
    clampDuration,
    normalizeSetupValues,
    shouldShowFirstRunSetup,
    shouldShowShellSetupControls,
} from '../tools/focus/logic/focusSetupLogic.js';
import {
    DEFAULT_FOCUS_TAGS,
    deserializeCustomTags,
    deserializeTagStoreState,
    isDefaultFocusTag,
    mergeSessionTags,
    normalizeCustomTags,
    serializeCustomTags,
    serializeTagStoreState,
} from '../tools/focus/logic/focusTagLogic.js';
import {
    SHORTCUT_ACTIONS,
    resolveFocusShortcutAction,
    shouldConfirmWindowClose,
} from '../tools/focus/logic/focusShortcutLogic.js';
import {FocusTagStoreService} from '../tools/focus/services/focusTagStoreService.js';
import {
    CUSTOM_DURATION_PRESET_ID,
    DEFAULT_DURATION_PRESET_VALUES,
    DURATION_PRESET_BOUNDS,
    DURATION_PRESETS,
    getDurationPresetById,
    matchDurationPreset,
    normalizeDurationPresetValues,
} from '../tools/focus/logic/focusDurationPresetLogic.js';
import {
    FOCUS_PRESENTATION_MODES,
    computeCapsulePosition,
    computeFlipOffset,
    resolveCapsulePresentation,
    resolveCompanionCapsuleHeight,
} from '../extensions/focus/logic/focusGeometryLogic.js';
import {
    BREAK_ALERT_MODES,
    SNOOZE_DURATION_SEC,
    activateBreakAlert,
    createBreakAlertState,
    dismissBreakAlert,
    formatBreakPrompt,
    isSnoozeExpired,
    normalizeBreakAlertMode,
    resolveBreakAlertPresentation,
    shouldTriggerBreakAlert,
    snoozeBreakAlert,
} from '../extensions/focus/logic/focusBreakAlertLogic.js';
import {
    LOCKSCREEN_ACTIONS,
    clearLockscreenPauseFlag,
    createLockscreenState,
    evaluateLockscreenTransition,
    isLockscreenActive,
} from '../extensions/focus/logic/focusLockscreenLogic.js';
import {
    MAX_TAG_LENGTH,
    sanitizeDbusTag,
    serializeTimerState,
    validateDbusPhase,
    validateHostAnchor,
    validateShortcutAccelerator,
} from '../extensions/focus/logic/focusValidationLogic.js';
import {
    DAILY_GOAL_MAX,
    DAILY_GOAL_MIN,
    DEFAULT_DAILY_GOAL_SESSIONS,
    clampDailyGoalSessions,
    computeDailyGoalProgress,
    formatDailyGoalCount,
    shouldNotifyDailyGoalReached,
} from '../extensions/focus/logic/dailyGoalLogic.js';
import {FocusAppLauncherService} from '../extensions/focus/services/focusAppLauncherService.js';
import {FocusDailyGoalService} from '../extensions/focus/services/focusDailyGoalService.js';
import {FocusDbusService} from '../extensions/focus/services/focusDbusService.js';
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
import {drawTabularTime} from '../tools/focus/ui/timerRingWidget.js';
import {AmbientAudioService} from '../tools/focus/services/ambientAudioService.js';
import {
    MAX_DBUS_JSON_BYTES,
    validateFocusDbusStatePayload,
    validateFocusSessionPayload,
} from '../tools/focus/services/focusDbusClient.js';
import {FocusSessionFileService} from '../tools/focus/services/focusSessionFileService.js';
import {NomonFocusApp} from '../tools/focus.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {ThemeConfigService} from '../shared/themeConfigService.js';
import {createNomonPreviewRegistry} from '../tools/manager/previews/desktopPreviews.js';
import {assert, assertDeepEqual, assertEqual, describe, sleep, test} from './harness.js';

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

    test('single-pass stats and series match edge cases (raw/normalized, invalid fields, boundaries, DST) and prune out-of-window records', async () => {
        const now = new Date(2026, 2, 12, 18, 0, 0); // Mar 12, 2026 (crosses spring DST in US/EU zones)
        const localIso = (y, m, d, h = 12, min = 0, sec = 0) => new Date(y, m, d, h, min, sec).toISOString();

        const mixedSessions = [
            // Invalid records that must be skipped identically to normalizeSessionRecord
            null,
            undefined,
            'not-an-object',
            {endedAt: 0, durationSec: 1500, phase: 'focus', completed: true},
            {endedAt: '', durationSec: 1500, phase: 'focus', completed: true},
            {endedAt: null, durationSec: 1500, phase: 'focus', completed: true},
            {endedAt: 'not-a-date', durationSec: 1500, phase: 'focus', completed: true},
            {endedAt: localIso(2026, 2, 12, 10), durationSec: 0, phase: 'focus', completed: true},
            {endedAt: localIso(2026, 2, 12, 10), durationSec: -30, phase: 'focus', completed: true},
            {endedAt: localIso(2026, 2, 12, 10), durationSec: NaN, phase: 'focus', completed: true},
            {endedAt: localIso(2026, 2, 12, 10), durationSec: 1500, phase: 'focus', completed: false},
            {endedAt: localIso(2026, 2, 12, 10), durationSec: 300, phase: 'short_break', completed: true},
            {endedAt: localIso(2026, 2, 12, 10), durationSec: 900, phase: 'long_break', completed: true},
            // Valid records with missing/unknown phase (defaults to focus), numeric/Date endedAt, and boundary timestamps
            {endedAt: localIso(2026, 2, 12, 0, 0, 1), durationSec: 1200.4, tag: '  Deep Work  '},
            {endedAt: new Date(2026, 2, 11, 23, 59, 59), durationSec: 600, phase: 'unknown-phase', tag: ''},
            {endedAt: new Date(2026, 2, 6, 0, 0, 0).getTime(), durationSec: 900, phase: 'focus', tag: 'Boundary'},
            // Just before 7-day window (Mar 5 23:59:59) -> must be excluded from 7-day daily series
            {endedAt: localIso(2026, 2, 5, 23, 59, 59), durationSec: 1800, phase: 'focus', tag: 'OutsideDaily'},
            // Future record (tomorrow 00:00:00) -> must be excluded from daily series ending today
            {endedAt: localIso(2026, 2, 13, 0, 0, 0), durationSec: 1800, phase: 'focus', tag: 'Future'},
        ];

        const stats = computeFocusStats(mixedSessions, now);
        assertEqual(stats.totalSessions, 5);
        assertEqual(stats.todaySessions, 1);
        assertEqual(stats.todayFocusSec, 1200);
        assertEqual(stats.totalFocusSec, 1200 + 600 + 900 + 1800 + 1800);
        assertEqual(stats.tagBreakdown.find(t => t.tag === 'Deep Work').totalSec, 1800);
        assertEqual(stats.tagBreakdown.find(t => t.tag === 'Deep Work').count, 2);

        const daily = computeDailySeries(mixedSessions, 7, now);
        assertEqual(daily.length, 7);
        assertEqual(daily[0].dateKey, '2026-03-06');
        assertEqual(daily[0].totalSec, 900);
        assertEqual(daily[5].dateKey, '2026-03-11');
        assertEqual(daily[5].totalSec, 600);
        assertEqual(daily[6].dateKey, '2026-03-12');
        assertEqual(daily[6].totalSec, 1200);
        assertEqual(daily.reduce((sum, d) => sum + d.totalSec, 0), 2700);

        const weekly = computeWeeklySeries(mixedSessions, 6, now);
        assertEqual(weekly.length, 6);
        // Week of Mar 2 (includes Mar 5 & Mar 6 = 2700s), Week of Mar 9 (includes Mar 11, Mar 12, Mar 13 = 3600s)
        assertEqual(weekly[4].weekKey, '2026-03-02');
        assertEqual(weekly[4].totalSec, 2700);
        assertEqual(weekly[5].weekKey, '2026-03-09');
        assertEqual(weekly[5].totalSec, 3600);

        // 2000-session dataset: out-of-window historical records do not pollute daily/weekly buckets
        const largeHistory = [];
        for (let i = 0; i < 1995; i++) {
            const d = new Date(2025, 0, 1 + (i % 300), 10, 0, 0);
            largeHistory.push({
                id: `old-${i}`,
                startedAt: d.toISOString(),
                endedAt: new Date(d.getTime() + 1500_000).toISOString(),
                durationSec: 1500,
                phase: 'focus',
                tag: i % 2 === 0 ? 'Coding' : 'Deep Work',
                completed: true,
            });
        }
        for (let i = 0; i < 5; i++) {
            const d = new Date(2026, 2, 12, 9 + i, 0, 0);
            largeHistory.push({
                id: `recent-${i}`,
                startedAt: d.toISOString(),
                endedAt: new Date(d.getTime() + 1500_000).toISOString(),
                durationSec: 1500,
                phase: 'focus',
                tag: 'Coding',
                completed: true,
            });
        }

        const largeStats = computeFocusStats(largeHistory, now);
        assertEqual(largeStats.totalSessions, 2000);
        assertEqual(largeStats.todaySessions, 5);
        assertEqual(largeStats.todayFocusSec, 7500);

        const largeDaily = computeDailySeries(largeHistory, 7, now);
        assertEqual(largeDaily[6].totalSec, 7500);
        assertEqual(largeDaily.reduce((sum, d) => sum + d.count, 0), 5);

        const largeWeekly = computeWeeklySeries(largeHistory, 6, now);
        assertEqual(largeWeekly[5].totalSec, 7500);
        assertEqual(largeWeekly.reduce((sum, w) => sum + w.count, 0), 5);

        // Verify focusWindow.js uses bounded reverse loop instead of full-array filter/slice/reverse
        const winSrc = await readTextFile('tools/focus/ui/focusWindow.js');
        assert(
            !winSrc.includes('.slice(-6)'),
            'focusWindow.js updateSessions should use a bounded reverse loop instead of filter().slice(-6).reverse()'
        );
        assert(
            winSrc.includes('recent.length < 6'),
            'focusWindow.js updateSessions should stop once 6 recent completed focus sessions are collected'
        );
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

    test('computeFlipOffset accumulates interrupted horizontal FLIP, 2D Island expand/collapse, and zero-delta/reset edge cases', () => {
        // Interrupted horizontal FLIP: moving from x=100 -> x=140 while still at translation_x=-15
        const interruptedX = computeFlipOffset({
            prevX: 100,
            prevY: 10,
            nextX: 140,
            nextY: 10,
            currentTranslationX: -15,
            currentTranslationY: 0,
        });
        assertDeepEqual(interruptedX, {
            translationX: -55,
            translationY: 0,
            hasDelta: true,
        });

        // 2D Island expand/collapse: both X and Y change (compact y=10 -> expanded y=14)
        const expand2d = computeFlipOffset({
            prevX: 1068,
            prevY: 10,
            nextX: 1180,
            nextY: 14,
            currentTranslationX: 0,
            currentTranslationY: 0,
        });
        assertDeepEqual(expand2d, {
            translationX: -112,
            translationY: -4,
            hasDelta: true,
        });

        // Interrupted collapse reversing mid-flight with residual 2D translations
        const collapseInterrupted = computeFlipOffset({
            prevX: 1180,
            prevY: 14,
            nextX: 1068,
            nextY: 10,
            currentTranslationX: -40,
            currentTranslationY: -2,
        });
        assertDeepEqual(collapseInterrupted, {
            translationX: 72,
            translationY: 2,
            hasDelta: true,
        });

        // Exact cancellation / zero delta
        const cancelled = computeFlipOffset({
            prevX: 200,
            prevY: 20,
            nextX: 250,
            nextY: 30,
            currentTranslationX: 50,
            currentTranslationY: 10,
        });
        assertDeepEqual(cancelled, {
            translationX: 0,
            translationY: 0,
            hasDelta: false,
        });

        // Zero-delta / non-finite fallback safety
        const empty = computeFlipOffset({
            prevX: NaN,
            prevY: Infinity,
            nextX: undefined,
            nextY: null,
            currentTranslationX: NaN,
            currentTranslationY: undefined,
        });
        assertDeepEqual(empty, {
            translationX: 0,
            translationY: 0,
            hasDelta: false,
        });
    });

    test('FocusCapsuleView caches display-mode/top-margin, diffs per-second ticks, and applies 2D FLIP with translation_y management', async () => {
        const viewSrc = await readTextFile('extensions/focus/ui/focusCapsuleView.js');

        // Cached GSettings in constructor and updated in changed:: handlers
        assert(viewSrc.includes("this._displayMode = this._settings.get_string('display-mode')"));
        assert(viewSrc.includes("this._topMargin = this._settings.get_int('top-margin')"));
        assert(viewSrc.includes('const displayMode = this._displayMode;'));
        assert(viewSrc.includes('topMargin: this._topMargin,'));

        // Per-second tick diffing on status, phase, and time text length
        assert(viewSrc.includes('this._lastRenderedStatus'));
        assert(viewSrc.includes('this._lastRenderedPhase'));
        assert(viewSrc.includes('this._lastRenderedTimeLength'));
        assert(viewSrc.includes('if (!statusChanged && !phaseChanged)'));
        assert(viewSrc.includes('if (timeLengthChanged && this._visible)'));

        // 2D FLIP via computeFlipOffset without prevY === pos.y restriction in the FLIP branch
        assert(viewSrc.includes('computeFlipOffset('), 'FocusCapsuleView must call computeFlipOffset()');
        assert(
            !/animateFlip\s*&&[\s\S]*?prevY === pos\.y/.test(viewSrc),
            'FocusCapsuleView must not restrict animateFlip to prevY === pos.y'
        );
        assert(viewSrc.includes("remove_transition('translation-x')"));
        assert(viewSrc.includes("remove_transition('translation-y')"));
        assert(viewSrc.includes('translation_y: 0'));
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
        assert(
            focusSrc.includes("this._tracker.connect(styleManager, 'notify::dark'") &&
                focusSrc.includes("this._tracker.connect(styleManager, 'notify::high-contrast'") &&
                focusSrc.includes('this._themeConfigService?.notifyIfChanged?.()'),
            'tools/focus.js must connect styleManager notify::dark and notify::high-contrast to ThemeConfigService.notifyIfChanged()'
        );
    });

    test('NomonFocusApp._readAdwGnomeThemeExtras forwards dark, highContrast, and accentRgbaHex safely to ThemeConfigService', () => {
        const readExtras = NomonFocusApp.prototype._readAdwGnomeThemeExtras;

        assertEqual(readExtras(null), null);
        assertEqual(readExtras(undefined), null);
        assertDeepEqual(readExtras({}), {});

        const propResult = readExtras({
            dark: false,
            high_contrast: true,
            get_accent_color_rgba: () => ({red: 1, green: 0.5, blue: 0}),
        });
        assertDeepEqual(propResult, {
            dark: false,
            highContrast: true,
            accentRgbaHex: '#ff8000',
        });

        const getterResult = readExtras({
            get_dark: () => false,
            get_high_contrast: () => true,
        });
        assertDeepEqual(getterResult, {
            dark: false,
            highContrast: true,
        });

        const throwingManager = {
            get dark() {
                throw new Error('unavailable');
            },
            get high_contrast() {
                throw new Error('unavailable');
            },
            get_accent_color_rgba() {
                throw new Error('unavailable');
            },
        };
        assertDeepEqual(readExtras(throwingManager), {});

        const tracker = new ResourceTracker();
        try {
            const fakeIface = {
                settings_schema: {has_key: () => true},
                get_string: key => (key === 'color-scheme' ? 'default' : 'blue'),
            };
            const fakeA11y = {
                settings_schema: {has_key: () => true},
                get_boolean: () => false,
            };
            const fakeStyleManager = {dark: false, high_contrast: true};
            const svc = new ThemeConfigService(tracker, {
                interfaceSettings: fakeIface,
                a11ySettings: fakeA11y,
                getExtraGnomeTheme: () => readExtras(fakeStyleManager),
                autoLoad: false,
                watchFile: false,
            });

            const state = svc.getGnomeThemeState();
            assertEqual(state.dark, false, 'Default color-scheme with styleManager.dark=false must resolve as Light');
            assertEqual(state.highContrast, true, 'styleManager.high_contrast=true must resolve as High Contrast');
        } finally {
            tracker.dispose();
        }
    });
});

describe('Nomon Focus hardening, efficiency, and UX', () => {
    test('validates and bounds D-Bus tag, phase, and host anchor inputs', () => {
        // Tag sanitization: strip control chars, trim, cap to 64 chars
        assertEqual(sanitizeDbusTag('  Deep\x00\x07\nWork\x1b\x7f  '), 'DeepWork');
        assertEqual(sanitizeDbusTag('a'.repeat(100)).length, MAX_TAG_LENGTH);
        assertEqual(sanitizeDbusTag('\x00\x01\t  '), '');
        assertEqual(sanitizeDbusTag(null), '');

        // Phase validation: canonical values + hyphenated aliases
        assertEqual(validateDbusPhase('focus'), 'focus');
        assertEqual(validateDbusPhase('work'), 'focus');
        assertEqual(validateDbusPhase('WORK'), 'focus');
        assertEqual(validateDbusPhase('short_break'), 'short_break');
        assertEqual(validateDbusPhase('short-break'), 'short_break');
        assertEqual(validateDbusPhase('long_break'), 'long_break');
        assertEqual(validateDbusPhase('long-break'), 'long_break');
        assertEqual(validateDbusPhase('invalid'), null);
        assertEqual(validateDbusPhase(''), null);
        assertEqual(validateDbusPhase(null), null);

        // Host anchor validation: finite numbers within sensible bounds
        assertDeepEqual(validateHostAnchor(860.4, 8.2, 200.1, 32.6, 1, 0), {
            x: 860,
            y: 8,
            width: 200,
            height: 33,
            visible: true,
            expanded: false,
        });
        assertDeepEqual(validateHostAnchor(-1920, 0, 200, 32, true, false), {
            x: -1920,
            y: 0,
            width: 200,
            height: 32,
            visible: true,
            expanded: false,
        });
        assertEqual(validateHostAnchor(NaN, 0, 200, 32, true, false), null);
        assertEqual(validateHostAnchor(Infinity, 0, 200, 32, true, false), null);
        assertEqual(validateHostAnchor(100000, 0, 200, 32, true, false), null);
        assertEqual(validateHostAnchor(0, 0, -10, 32, true, false), null);
        assertEqual(validateHostAnchor(0, 0, 200, 99999, true, false), null);
    });

    test('FocusDbusService enforces input validation and diffs StateChanged emissions', () => {
        const tracker = new ResourceTracker();
        const received = {
            starts: [],
            tags: [],
            phases: [],
            anchors: [],
            signals: [],
        };

        const svc = new FocusDbusService(tracker, {
            autoExport: false,
            getState: () => ({status: 'idle', remainingSec: 1500}),
            onStart: tag => {
                received.starts.push(tag);
                return true;
            },
            onSetTag: tag => {
                received.tags.push(tag);
                return true;
            },
            onSetPhase: phase => {
                received.phases.push(phase);
                return true;
            },
            onHostAnchor: anchor => {
                received.anchors.push(anchor);
            },
        });

        // Attach mock D-Bus implementation to inspect emitted signals
        svc._dbusImpl = {
            emit_signal: (name, variant) => {
                received.signals.push({name, payload: variant.deepUnpack()[0]});
            },
            unexport: () => {},
        };

        // Start & SetTag sanitize control characters and length
        assertEqual(svc.Start(`  Coding\x00\n${'x'.repeat(80)}`), true);
        assertEqual(received.starts[0].length, MAX_TAG_LENGTH);
        assert(!received.starts[0].includes('\x00') && !received.starts[0].includes('\n'));

        assertEqual(svc.SetTag('\x00\x07   '), false);
        assertEqual(received.tags.length, 0);
        assertEqual(svc.SetTag('  Design\r\n '), true);
        assertEqual(received.tags[0], 'Design');

        // SetPhase rejects invalid phases and normalizes valid aliases
        assertEqual(svc.SetPhase('bogus'), false);
        assertEqual(svc.SetPhase(''), false);
        assertEqual(svc.SetPhase('work'), true);
        assertEqual(svc.SetPhase('short-break'), true);
        assertEqual(svc.SetPhase('long-break'), true);
        assertDeepEqual(received.phases, ['focus', 'short_break', 'long_break']);

        // ReportHostAnchor drops invalid bounds/NaN and accepts valid anchors
        svc.ReportHostAnchor(NaN, 8, 200, 32, true, false);
        svc.ReportHostAnchor(99999, 8, 200, 32, true, false);
        svc.ReportHostAnchor(0, 0, -5, 32, true, false);
        assertEqual(received.anchors.length, 0);

        svc.ReportHostAnchor(800, 10, 220, 34, true, false);
        assertEqual(received.anchors.length, 1);
        assertEqual(received.anchors[0].x, 800);

        // Diffed StateChanged emission: identical payloads are not re-broadcast
        const stateA = {status: 'running', remainingSec: 1500, phase: 'focus'};
        assertEqual(svc.emitStateChanged(stateA), true);
        assertEqual(svc.emitStateChanged({...stateA}), false);
        assertEqual(received.signals.length, 1);
        assertEqual(received.signals[0].payload, serializeTimerState(stateA));

        const stateB = {status: 'running', remainingSec: 1499, phase: 'focus'};
        assertEqual(svc.emitStateChanged(stateB), true);
        assertEqual(received.signals.length, 2);

        tracker.dispose();
    });

    test('session storage writes atomically with PRIVATE | REPLACE_DESTINATION (0600 mode)', async () => {
        const [storageSrc, sessionFileSrc] = await Promise.all([
            readTextFile('extensions/focus/services/focusStorageService.js'),
            readTextFile('tools/focus/services/focusSessionFileService.js'),
        ]);

        for (const [label, src] of [
            ['focusStorageService.js', storageSrc],
            ['focusSessionFileService.js', sessionFileSrc],
        ]) {
            assert(
                src.includes('writeTextFile(') && src.includes('{privateOnly: true}'),
                `${label} must use shared writeTextFile(..., {privateOnly: true})`
            );
            assert(
                !src.includes('setModeAsync'),
                `${label} must not rely on a post-write setModeAsync TOCTOU chmod`
            );
        }

        // Functional test on real filesystem using a temporary directory
        const tmpDir = GLib.dir_make_tmp('nomon-focus-private-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const service = new FocusSessionFileService(tracker, {baseDir: tmpDir});
            const saved = await service.recordSession({
                id: 'priv-1',
                startedAt: '2026-12-20T09:00:00.000Z',
                endedAt: '2026-12-20T09:25:00.000Z',
                durationSec: 1500,
                phase: 'focus',
                tag: 'Deep Work',
                completed: true,
            });
            assertEqual(saved.length, 1);

            const file = Gio.File.new_for_path(service.path);
            const info = file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
            const mode = info.get_attribute_uint32('unix::mode') & 0o777;
            assertEqual(mode, 0o600, `Expected 0600 permissions, got 0${mode.toString(8)}`);

            // Verify overwriting an existing 0644 file atomically tightens it to 0600
            const looseInfo = new Gio.FileInfo();
            looseInfo.set_attribute_uint32('unix::mode', 0o644);
            file.set_attributes_from_info(looseInfo, Gio.FileQueryInfoFlags.NONE, null);

            await service.recordSession({
                id: 'priv-2',
                startedAt: '2026-12-20T10:00:00.000Z',
                endedAt: '2026-12-20T10:25:00.000Z',
                durationSec: 1500,
                phase: 'focus',
                tag: 'Coding',
                completed: true,
            });
            const infoAfter = file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
            const modeAfter = infoAfter.get_attribute_uint32('unix::mode') & 0o777;
            assertEqual(modeAfter, 0o600, `Expected 0600 after overwrite, got 0${modeAfter.toString(8)}`);
        } finally {
            tracker.dispose();
            try {
                const f = Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'sessions.json']));
                if (f.query_exists(null))
                    f.delete(null);
                Gio.File.new_for_path(tmpDir).delete(null);
            } catch {
                // Best-effort temp cleanup
            }
        }
    });

    test('FocusAppLauncherService passes Wayland activation context and XDG_ACTIVATION_TOKEN', () => {
        const launchCalls = [];
        const envSet = {};
        const spawned = [];
        let createdWithTimestamp = null;

        const mockContext = {
            get_startup_notify_id: () => 'wayland-token-xyz',
        };
        const mockGlobal = {
            get_current_time: () => 0,
            display: {
                get_current_time_roundtrip: () => 424242,
            },
            create_app_launch_context: (ts, ws) => {
                createdWithTimestamp = {ts, ws};
                return mockContext;
            },
        };

        // 1. Desktop entry launch receives Meta.LaunchContext
        const launcherDesktop = new FocusAppLauncherService({
            shellGlobal: mockGlobal,
            desktopAppInfoLoader: () => ({
                launch: (files, ctx) => launchCalls.push({files, ctx}),
            }),
        });
        assertEqual(launcherDesktop.open(), true);
        assertDeepEqual(createdWithTimestamp, {ts: 424242, ws: -1});
        assertEqual(launchCalls.length, 1);
        assertEqual(launchCalls[0].ctx, mockContext);

        // 2. Subprocess fallback propagates XDG_ACTIVATION_TOKEN and DESKTOP_STARTUP_ID
        const launcherSubproc = new FocusAppLauncherService({
            shellGlobal: mockGlobal,
            desktopAppInfoLoader: () => null,
            findProgramInPath: () => '/usr/local/bin/nomon-focus',
            subprocessLauncherFactory: () => ({
                setenv: (k, v) => {
                    envSet[k] = v;
                },
                spawnv: argv => spawned.push(argv),
            }),
        });
        assertEqual(launcherSubproc.open(), true);
        assertEqual(envSet.XDG_ACTIVATION_TOKEN, 'wayland-token-xyz');
        assertEqual(envSet.DESKTOP_STARTUP_ID, 'wayland-token-xyz');
        assertDeepEqual(spawned, [['/usr/local/bin/nomon-focus']]);
    });

    test('FocusTimerService caches GSettings reads and diffs emitted state payloads', async () => {
        const src = await readTextFile('extensions/focus/services/focusTimerService.js');
        assert(src.includes('_refreshSettingsCache()'), 'FocusTimerService must cache GSettings reads');
        assert(src.includes('_lastEmittedStateJson'), 'FocusTimerService must diff emitted state payloads');

        const getStateMatch = src.match(/getState\(\)\s*\{[\s\S]*?\n    \}/);
        assert(getStateMatch !== null, 'Expected getState() in focusTimerService.js');
        assert(
            !getStateMatch[0].includes('this._settings.get_'),
            'FocusTimerService.getState() must read cached values instead of calling GSettings on every tick'
        );

        const onTickMatch = src.match(/_onTick\(\)\s*\{[\s\S]*?\n    \}/);
        assert(onTickMatch !== null, 'Expected _onTick() in focusTimerService.js');
        assert(
            !onTickMatch[0].includes('this._settings.get_'),
            'FocusTimerService._onTick() must use cached GSettings config'
        );
    });

    test('AmbientAudioService stops pipeline at 0 volume and resumes when volume rises above 0', async () => {
        const tracker = new ResourceTracker();
        const pipelineStates = [];
        let pipelinesCreated = 0;

        class MockElement {
            constructor(factoryName, name) {
                this.factoryName = factoryName;
                this.name = name;
            }

            set_property() {}
            link() {
                return true;
            }
        }

        class MockPipeline {
            constructor({name}) {
                this.name = name;
                pipelinesCreated++;
            }

            add() {}
            set_state(state) {
                pipelineStates.push(state);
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
            util_set_object_arg: () => {},
        };

        const service = new AmbientAudioService(tracker, {
            gstLoader: async () => ({default: mockGst}),
        });

        // Start brown noise at default volume -> PLAYING
        assertEqual(await service.setPreset('brown'), true);
        assertEqual(pipelineStates[pipelineStates.length - 1], mockGst.State.PLAYING);

        // Set volume to 0 -> stops pipeline to NULL so audio hardware can sleep
        service.setVolume(0);
        assertEqual(pipelineStates[pipelineStates.length - 1], mockGst.State.NULL);

        // Repeated 0 volume does not emit redundant NULL transitions
        const countAtZero = pipelineStates.length;
        service.setVolume(0);
        assertEqual(pipelineStates.length, countAtZero);

        // Raising volume above 0 resumes pipeline to PLAYING
        service.setVolume(0.4);
        assertEqual(pipelineStates[pipelineStates.length - 1], mockGst.State.PLAYING);

        // Selecting a new preset while muted at volume 0 does not open a pipeline
        service.setVolume(0);
        const createdBefore = pipelinesCreated;
        assertEqual(await service.setPreset('pink'), true);
        assertEqual(service.presetId, 'pink');
        assertEqual(pipelinesCreated, createdBefore);

        tracker.dispose();
    });

    test('TimerRingWidget renders tabular numerals with zero horizontal jitter', () => {
        const drawn = [];
        // Mock proportional font where '1' is much narrower than '8'
        const mockWidths = {
            '0': 26, '1': 14, '2': 25, '3': 25, '4': 26,
            '5': 25, '6': 26, '7': 24, '8': 28, '9': 26,
            ':': 10,
        };
        let lastX = 0;
        let lastY = 0;
        const mockCr = {
            textExtents: str => {
                const w = mockWidths[str] ?? 26;
                return {width: w, height: 34, xBearing: 1, xAdvance: w + 2};
            },
            moveTo: (x, y) => {
                lastX = x;
                lastY = y;
            },
            showText: ch => {
                drawn.push({ch, x: lastX, y: lastY});
            },
        };

        drawn.length = 0;
        drawTabularTime(mockCr, 120, 120, '11:11');
        const colon11 = drawn.find(d => d.ch === ':');

        drawn.length = 0;
        drawTabularTime(mockCr, 120, 120, '88:88');
        const colon88 = drawn.find(d => d.ch === ':');

        assert(colon11 && colon88, 'Expected colon glyph to be drawn');
        assertEqual(colon11.x, colon88.x, 'Colon X coordinate must stay fixed between 11:11 and 88:88');
        assertEqual(colon11.y, colon88.y, 'Baseline Y coordinate must stay fixed between 11:11 and 88:88');
    });

    test('validates keyboard shortcuts and wires prefs.js and tools/focus.js shortcuts', async () => {
        assertEqual(validateShortcutAccelerator('<Super><Alt>f').valid, true);
        assertEqual(validateShortcutAccelerator('<Primary><Shift>p').valid, true);
        assertEqual(validateShortcutAccelerator('').valid, true);
        assertEqual(validateShortcutAccelerator('   ').value, '');

        assertEqual(validateShortcutAccelerator('f').valid, false);
        assertEqual(validateShortcutAccelerator('space').valid, false);
        assertEqual(validateShortcutAccelerator('<Unknown>f').valid, false);
        assertEqual(validateShortcutAccelerator('<Super>').valid, false);
        assertEqual(validateShortcutAccelerator('<Super>f\n').valid, false);
        assertEqual(validateShortcutAccelerator(`<Super>${'a'.repeat(70)}`).valid, false);

        const [prefsSrc, focusAppSrc, capsuleSrc] = await Promise.all([
            readTextFile('tools/manager/ui/settings/focusSettingsPage.js'),
            readTextFile('tools/focus.js'),
            readTextFile('extensions/focus/ui/focusCapsuleView.js'),
        ]);

        assert(prefsSrc.includes('createShortcutRecorderRow('), 'focusSettingsPage.js must use visual shortcut recorder');
        assert(!prefsSrc.includes('GTK accelerator'), 'focusSettingsPage.js must not use raw accelerator text entry');
        assert(focusAppSrc.includes("'<Primary>w'"), 'tools/focus.js must bind Ctrl+W close shortcut');
        assert(focusAppSrc.includes('Gdk.KEY_Escape'), 'tools/focus.js must handle Escape close shortcut');
        assert(focusAppSrc.includes('Gdk.KEY_space'), 'tools/focus.js must handle Space toggle shortcut');
        assert(capsuleSrc.includes('_transitionSeq'), 'FocusCapsuleView must guard rapid transitions with _transitionSeq');
    });

    test('deserializeSessions enforces item/size bounds and FocusDbusService rate-limits OpenApp()', () => {
        // 1. deserializeSessions caps item count and rejects oversized raw payloads
        const sessions = Array.from({length: 10}, (_, i) => ({
            id: `sess-${i}-${'x'.repeat(200)}`,
            startedAt: `2026-12-20T09:${String(i).padStart(2, '0')}:00.000Z`,
            endedAt: `2026-12-20T09:${String(i + 1).padStart(2, '0')}:00.000Z`,
            durationSec: 60,
            phase: 'focus',
            tag: 'Work',
            completed: true,
        }));
        const raw = JSON.stringify({version: 1, sessions});
        const capped = deserializeSessions(raw, {maxSessions: 3});
        assertEqual(capped.length, 3);
        assert(capped[0].id.startsWith('sess-7-'), 'Should retain most recent sessions when capped');
        assert(capped[0].id.length <= 128, 'Session id length must be bounded');
        assertEqual(deserializeSessions(raw, {maxRawBytes: 32}).length, 0);

        // 2. FocusDbusService rate-limits OpenApp() during cooldown window
        const tracker = new ResourceTracker();
        let nowMs = 5000;
        let launchCount = 0;
        const svc = new FocusDbusService(tracker, {
            autoExport: false,
            openAppCooldownMs: 1500,
            nowFn: () => nowMs,
            getState: () => ({}),
            onOpenApp: () => {
                launchCount += 1;
                return true;
            },
        });

        assertEqual(svc.OpenApp(), true);
        assertEqual(launchCount, 1);

        nowMs += 500;
        assertEqual(svc.OpenApp(), false, 'OpenApp() must return false within cooldown window');
        assertEqual(launchCount, 1);

        nowMs += 1100;
        assertEqual(svc.OpenApp(), true, 'OpenApp() must succeed again after cooldown expires');
        assertEqual(launchCount, 2);

        tracker.dispose();
    });

    test('FocusSessionFileService and FocusStorageService reject symlinked directories and session files', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-focus-symlink-sec-XXXXXX');
        const removeRecursive = dirPath => {
            const file = Gio.File.new_for_path(dirPath);
            try {
                const info = file.query_info(
                    'standard::type,standard::is-symlink',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                    null
                );
                if (!info.get_is_symlink() && info.get_file_type() === Gio.FileType.DIRECTORY) {
                    const enumerator = file.enumerate_children(
                        'standard::name',
                        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                        null
                    );
                    let child;
                    while ((child = enumerator.next_file(null)) !== null)
                        removeRecursive(GLib.build_filenamev([dirPath, child.get_name()]));
                    enumerator.close(null);
                }
                file.delete(null);
            } catch {
                // Ignore
            }
        };

        try {
            const outsideDir = GLib.build_filenamev([tmpRoot, 'outside']);
            GLib.mkdir_with_parents(outsideDir, 0o700);
            const outsideFile = GLib.build_filenamev([outsideDir, 'sessions.json']);
            const samplePayload = JSON.stringify({
                version: 1,
                sessions: [{
                    id: 's1',
                    startedAt: '2026-12-20T09:00:00.000Z',
                    endedAt: '2026-12-20T09:25:00.000Z',
                    durationSec: 1500,
                    phase: 'focus',
                    tag: 'Work',
                    completed: true,
                }],
            });
            GLib.file_set_contents(outsideFile, samplePayload);

            // 1. Symlinked baseDir is rejected for load and save
            const tracker = new ResourceTracker();
            const linkBase = GLib.build_filenamev([tmpRoot, 'link-base']);
            Gio.File.new_for_path(linkBase).make_symbolic_link(outsideDir, null);
            const svcLinkBase = new FocusSessionFileService(tracker, {baseDir: linkBase});
            assertDeepEqual(await svcLinkBase.loadSessions(), [],
                'loadSessions must return empty array for symlinked baseDir');
            const recorded = await svcLinkBase.recordSession({
                id: 's2',
                startedAt: '2026-12-20T10:00:00.000Z',
                endedAt: '2026-12-20T10:25:00.000Z',
                durationSec: 1500,
                phase: 'focus',
                tag: 'Blocked',
                completed: true,
            });
            assertDeepEqual(recorded, [],
                'recordSession must refuse symlinked baseDir');
            assertEqual(await readTextFile(outsideFile), samplePayload,
                'Outside sessions.json must remain untouched when baseDir is a symlink');

            // 2. Real baseDir with symlinked sessions.json is rejected on load
            const realBase = GLib.build_filenamev([tmpRoot, 'real-base']);
            GLib.mkdir_with_parents(realBase, 0o700);
            Gio.File.new_for_path(GLib.build_filenamev([realBase, 'sessions.json'])).make_symbolic_link(outsideFile, null);
            const svcLinkFile = new FocusSessionFileService(tracker, {baseDir: realBase});
            assertDeepEqual(await svcLinkFile.loadSessions(), [],
                'loadSessions must refuse symlinked sessions.json via noFollowSymlinks');
            tracker.dispose();

            // 3. FocusStorageService upholds identical symlink rejection contract
            const storageSrc = await readTextFile('extensions/focus/services/focusStorageService.js');
            assert(storageSrc.includes('isRealDirectoryAsync('),
                'FocusStorageService must verify _baseDir with isRealDirectoryAsync before every read/write');
            assert(storageSrc.includes('noFollowSymlinks: true'),
                'FocusStorageService must pass {noFollowSymlinks: true} to readTextFile');
            assert(!storageSrc.includes('_dirReady'),
                'FocusStorageService must not cache _dirReady across filesystem operations');
        } finally {
            removeRecursive(tmpRoot);
        }
    });

    test('FocusDbusClient validates incoming D-Bus state and session JSON payloads', () => {
        // 1. Oversized payload rejected
        const oversized = 'x'.repeat(MAX_DBUS_JSON_BYTES + 1);
        assertEqual(validateFocusDbusStatePayload(oversized), null);
        assertEqual(validateFocusSessionPayload(oversized), null);

        // 2. Malformed JSON and non-object payloads rejected
        assertEqual(validateFocusDbusStatePayload('{not-json'), null);
        assertEqual(validateFocusDbusStatePayload('[]'), null);
        assertEqual(validateFocusSessionPayload('null'), null);

        // 3. Invalid enum / numeric bounds rejected
        assertEqual(validateFocusDbusStatePayload(JSON.stringify({
            phase: 'bogus',
            status: 'running',
            remainingSec: 60,
            totalSec: 1500,
        })), null);
        assertEqual(validateFocusDbusStatePayload(JSON.stringify({
            phase: 'focus',
            status: 'running',
            remainingSec: -5,
            totalSec: 1500,
        })), null);
        assertEqual(validateFocusDbusStatePayload(JSON.stringify({
            phase: 'focus',
            status: 'running',
            remainingSec: 60,
            totalSec: 999999,
        })), null);

        // 4. Valid state payload is sanitized (tag stripped of control chars & bounded to 64 chars)
        const validState = validateFocusDbusStatePayload(JSON.stringify({
            phase: 'focus',
            status: 'running',
            remainingSec: 1200,
            totalSec: 1500,
            completedFocusSessions: 2,
            sessionsBeforeLongBreak: 4,
            tag: `Deep\n\tWork ${'a'.repeat(100)}`,
            startedAt: '2026-12-20T09:00:00.000Z',
        }));
        assert(validState !== null, 'Valid state payload should be accepted');
        assertEqual(validState.phase, 'focus');
        assertEqual(validState.remainingSec, 1200);
        assert(!/[\n\t]/.test(validState.tag), 'Control chars must be stripped from tag');
        assert(validState.tag.length <= 64, 'Tag must be bounded to 64 chars');

        // 5. Valid & invalid session payloads
        assertEqual(validateFocusSessionPayload(JSON.stringify({phase: 'invalid', durationSec: 60})), null);
        assertEqual(validateFocusSessionPayload(JSON.stringify({phase: 'focus', durationSec: -1})), null);
        const validSession = validateFocusSessionPayload(JSON.stringify({
            id: 'sess-1',
            startedAt: '2026-12-20T09:00:00.000Z',
            endedAt: '2026-12-20T09:25:00.000Z',
            durationSec: 1500,
            phase: 'focus',
            tag: 'Study\x07',
            completed: true,
        }));
        assert(validSession !== null, 'Valid session payload should be accepted');
        assertEqual(validSession.tag, 'Study');
    });

    test('NomonFocusApp._reloadSessions coalesces rapid triggers, cancels in-flight reloads, and releases cancellables', async () => {
        const tracker = new ResourceTracker();
        let loadCalls = 0;
        const observedCancellables = [];
        const appliedSessions = [];
        let pendingResolvers = [];

        const mockApp = {
            _tracker: tracker,
            _reloadCoalesceId: 0,
            _reloadCancellable: null,
            _window: {
                updateSessions(sessions) {
                    appliedSessions.push(sessions);
                },
            },
            _sessionStore: {
                loadSessions(cancellable) {
                    loadCalls += 1;
                    observedCancellables.push(cancellable);
                    return new Promise(resolve => {
                        pendingResolvers.push(() => resolve([{id: `run-${loadCalls}`}]));
                    });
                },
            },
            _cancelActiveReload: NomonFocusApp.prototype._cancelActiveReload,
            _executeReloadSessions: NomonFocusApp.prototype._executeReloadSessions,
            _reloadSessions: NomonFocusApp.prototype._reloadSessions,
        };

        try {
            // 1. Multiple rapid coalesced triggers result in a single loadSessions() call
            mockApp._reloadSessions();
            mockApp._reloadSessions();
            mockApp._reloadSessions();
            await sleep(80);
            assertEqual(loadCalls, 1, 'Rapid duplicate triggers should coalesce into one reload');
            assertEqual(tracker._cancellables.size, 1, 'One active reload cancellable should be tracked while in-flight');

            // 2. Starting a new immediate reload cancels the in-flight cancellable and ignores stale completion
            mockApp._reloadSessions({immediate: true});
            assertEqual(loadCalls, 2);
            assertEqual(observedCancellables[0].is_cancelled(), true,
                'First in-flight reload cancellable must be cancelled when a newer reload starts');

            // Resolve stale first call, then second call
            pendingResolvers[0]();
            await sleep(10);
            assertEqual(appliedSessions.length, 0, 'Stale cancelled reload must not overwrite UI state');

            pendingResolvers[1]();
            await sleep(10);
            assertEqual(appliedSessions.length, 1);
            assertEqual(appliedSessions[0][0].id, 'run-2');

            // 3. All reload cancellables have been released from ResourceTracker (no leak)
            assertEqual(tracker._cancellables.size, 0,
                'Completed and cancelled reload cancellables must be released from ResourceTracker');
        } finally {
            tracker.dispose();
        }
    });
});

describe('Nomon Focus lockscreen, sound toggle, and break alert logic', () => {
    test('detects GNOME Shell lockscreen and unlock-dialog session mode safely', () => {
        assertEqual(isLockscreenActive({currentMode: 'user'}), false);
        assertEqual(isLockscreenActive({currentMode: 'unlock-dialog'}), true);
        assertEqual(isLockscreenActive({currentMode: 'user', isLocked: true}), true);
        assertEqual(isLockscreenActive({currentMode: 'user', screenShieldLocked: true}), true);
        assertEqual(isLockscreenActive({currentMode: 'user', screenShieldActive: true}), true);
        assertEqual(isLockscreenActive(), false);
    });

    test('keeps timer running on lockscreen by default and distinguishes lock-paused vs manual-paused timers', () => {
        // 1. Default OFF (pauseOnLockscreen: false) keeps running timer ticking
        let lockState = createLockscreenState();
        let res = evaluateLockscreenTransition(lockState, {
            locked: true,
            timerStatus: FOCUS_STATUS.RUNNING,
            pauseOnLockscreen: false,
            autoResumeAfterUnlock: false,
        });
        assertEqual(res.action, LOCKSCREEN_ACTIONS.NONE);
        assertEqual(res.state.locked, true);
        assertEqual(res.state.pausedByLockscreen, false);

        res = evaluateLockscreenTransition(res.state, {
            locked: false,
            timerStatus: FOCUS_STATUS.RUNNING,
            pauseOnLockscreen: false,
            autoResumeAfterUnlock: true,
        });
        assertEqual(res.action, LOCKSCREEN_ACTIONS.NONE);
        assertEqual(res.state.locked, false);

        // 2. Opt-in pauseOnLockscreen: true pauses running timer; autoResumeAfterUnlock: false stays paused
        res = evaluateLockscreenTransition(createLockscreenState(), {
            locked: true,
            timerStatus: FOCUS_STATUS.RUNNING,
            pauseOnLockscreen: true,
            autoResumeAfterUnlock: false,
        });
        assertEqual(res.action, LOCKSCREEN_ACTIONS.PAUSE);
        assertEqual(res.state.pausedByLockscreen, true);

        const unlockNoResume = evaluateLockscreenTransition(res.state, {
            locked: false,
            timerStatus: FOCUS_STATUS.PAUSED,
            pauseOnLockscreen: true,
            autoResumeAfterUnlock: false,
        });
        assertEqual(unlockNoResume.action, LOCKSCREEN_ACTIONS.NONE);
        assertEqual(unlockNoResume.state.pausedByLockscreen, false);

        // 3. Opt-in pauseOnLockscreen + autoResumeAfterUnlock resumes lock-paused timer
        res = evaluateLockscreenTransition(createLockscreenState(), {
            locked: true,
            timerStatus: FOCUS_STATUS.RUNNING,
            pauseOnLockscreen: true,
            autoResumeAfterUnlock: true,
        });
        assertEqual(res.action, LOCKSCREEN_ACTIONS.PAUSE);
        assertEqual(res.state.pausedByLockscreen, true);

        const unlockResume = evaluateLockscreenTransition(res.state, {
            locked: false,
            timerStatus: FOCUS_STATUS.PAUSED,
            pauseOnLockscreen: true,
            autoResumeAfterUnlock: true,
        });
        assertEqual(unlockResume.action, LOCKSCREEN_ACTIONS.RESUME);
        assertEqual(unlockResume.state.locked, false);
        assertEqual(unlockResume.state.pausedByLockscreen, false);

        // 4. Manually paused timer is NEVER auto-resumed after unlock
        const manualLock = evaluateLockscreenTransition(createLockscreenState(), {
            locked: true,
            timerStatus: FOCUS_STATUS.PAUSED,
            pauseOnLockscreen: true,
            autoResumeAfterUnlock: true,
        });
        assertEqual(manualLock.action, LOCKSCREEN_ACTIONS.NONE);
        assertEqual(manualLock.state.pausedByLockscreen, false);

        const manualUnlock = evaluateLockscreenTransition(manualLock.state, {
            locked: false,
            timerStatus: FOCUS_STATUS.PAUSED,
            pauseOnLockscreen: true,
            autoResumeAfterUnlock: true,
        });
        assertEqual(manualUnlock.action, LOCKSCREEN_ACTIONS.NONE);

        // 5. Clearing lockscreen pause flag prevents resume if state changed externally
        const cleared = clearLockscreenPauseFlag(res.state);
        assertEqual(cleared.locked, true);
        assertEqual(cleared.pausedByLockscreen, false);
        const afterClearUnlock = evaluateLockscreenTransition(cleared, {
            locked: false,
            timerStatus: FOCUS_STATUS.PAUSED,
            pauseOnLockscreen: true,
            autoResumeAfterUnlock: true,
        });
        assertEqual(afterClearUnlock.action, LOCKSCREEN_ACTIONS.NONE);
    });

    test('hides Focus capsule whenever lockscreen is active', () => {
        const companionLocked = resolveCapsulePresentation({
            displayMode: 'companion',
            islandActive: true,
            anchor: {visible: true},
            timerStatus: 'running',
            inFullscreen: false,
            locked: true,
        });
        assertEqual(companionLocked.visible, false);

        const standaloneLocked = resolveCapsulePresentation({
            displayMode: 'companion',
            islandActive: false,
            anchor: null,
            timerStatus: 'running',
            inFullscreen: false,
            locked: true,
        });
        assertEqual(standaloneLocked.visible, false);
    });

    test('resolves break alert modes, suppression, snooze, and prompt copy', () => {
        assertEqual(normalizeBreakAlertMode('overlay'), BREAK_ALERT_MODES.OVERLAY);
        assertEqual(normalizeBreakAlertMode('banner'), BREAK_ALERT_MODES.BANNER);
        assertEqual(normalizeBreakAlertMode('none'), BREAK_ALERT_MODES.NONE);
        assertEqual(normalizeBreakAlertMode('invalid'), BREAK_ALERT_MODES.BANNER);
        assertEqual(SNOOZE_DURATION_SEC, 300);

        // Triggers only when focus finishes into a break and mode !== none
        assertEqual(shouldTriggerBreakAlert({
            finishedPhase: FOCUS_PHASES.FOCUS,
            nextPhase: FOCUS_PHASES.SHORT_BREAK,
            breakAlertMode: 'overlay',
        }), true);
        assertEqual(shouldTriggerBreakAlert({
            finishedPhase: FOCUS_PHASES.FOCUS,
            nextPhase: FOCUS_PHASES.LONG_BREAK,
            breakAlertMode: 'banner',
        }), true);
        assertEqual(shouldTriggerBreakAlert({
            finishedPhase: FOCUS_PHASES.SHORT_BREAK,
            nextPhase: FOCUS_PHASES.FOCUS,
            breakAlertMode: 'overlay',
        }), false);
        assertEqual(shouldTriggerBreakAlert({
            finishedPhase: FOCUS_PHASES.FOCUS,
            nextPhase: FOCUS_PHASES.SHORT_BREAK,
            breakAlertMode: 'none',
        }), false);

        // Presentation respects mode, fullscreen, and lockscreen suppression
        const active = activateBreakAlert(createBreakAlertState(), {breakPhase: FOCUS_PHASES.SHORT_BREAK});
        assertDeepEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'overlay',
            inFullscreen: false,
            locked: false,
        }), {visible: true, mode: 'overlay', suppressedReason: null});

        assertDeepEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'banner',
            inFullscreen: false,
            locked: false,
        }), {visible: true, mode: 'banner', suppressedReason: null});

        assertEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'overlay',
            inFullscreen: true,
            locked: false,
        }).suppressedReason, 'fullscreen');

        assertEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'banner',
            inFullscreen: false,
            locked: true,
        }).suppressedReason, 'lockscreen');

        assertEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'none',
            inFullscreen: false,
            locked: false,
        }).suppressedReason, 'none');

        // Multi-monitor fullscreen rules: primary suppresses all, secondary downgrades overlay -> banner
        assertDeepEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'overlay',
            primaryFullscreen: true,
            anyMonitorFullscreen: true,
            locked: false,
        }), {visible: false, mode: 'overlay', suppressedReason: 'fullscreen'});

        assertDeepEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'banner',
            primaryFullscreen: true,
            anyMonitorFullscreen: true,
            locked: false,
        }), {visible: false, mode: 'banner', suppressedReason: 'fullscreen'});

        assertDeepEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'overlay',
            primaryFullscreen: false,
            anyMonitorFullscreen: true,
            locked: false,
        }), {visible: true, mode: 'banner', suppressedReason: null});

        assertDeepEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'banner',
            primaryFullscreen: false,
            anyMonitorFullscreen: true,
            locked: false,
        }), {visible: true, mode: 'banner', suppressedReason: null});

        assertDeepEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'overlay',
            primaryFullscreen: false,
            anyMonitorFullscreen: false,
            locked: false,
        }), {visible: true, mode: 'overlay', suppressedReason: null});

        assertDeepEqual(resolveBreakAlertPresentation({
            alertState: active,
            breakAlertMode: 'banner',
            primaryFullscreen: false,
            anyMonitorFullscreen: false,
            locked: false,
        }), {visible: true, mode: 'banner', suppressedReason: null});

        // Snooze & expiry
        const snoozed = snoozeBreakAlert(active, {nowMs: 1000});
        assertEqual(snoozed.active, false);
        assertEqual(snoozed.breakPhase, FOCUS_PHASES.SHORT_BREAK);
        assertEqual(snoozed.snoozedUntilMs, 1000 + 300_000);
        assertEqual(isSnoozeExpired(snoozed, 200_000), false);
        assertEqual(isSnoozeExpired(snoozed, 301_000), true);

        const dismissed = dismissBreakAlert();
        assertEqual(dismissed.active, false);
        assertEqual(dismissed.dismissed, true);

        const shortPrompt = formatBreakPrompt({
            breakPhase: FOCUS_PHASES.SHORT_BREAK,
            remainingSec: 300,
            timerStatus: FOCUS_STATUS.IDLE,
        });
        assertEqual(shortPrompt.title, 'Short Break');
        assertEqual(shortPrompt.countdownText, '05:00');
        assertEqual(shortPrompt.startLabel, 'Start Break');

        const longRunningPrompt = formatBreakPrompt({
            breakPhase: FOCUS_PHASES.LONG_BREAK,
            remainingSec: 845,
            timerStatus: FOCUS_STATUS.RUNNING,
        });
        assertEqual(longRunningPrompt.title, 'Long Break');
        assertEqual(longRunningPrompt.countdownText, '14:05');
        assertEqual(longRunningPrompt.startLabel, 'Continue Break');
    });

    test('verifies GSettings schema defaults, metadata session-modes, prefs reset keys, and UI contracts', async () => {
        // 1. Compile schema into a temp dir and inspect live GSettings defaults
        const tmpDir = GLib.dir_make_tmp('nomon-focus-schema-XXXXXX');
        try {
            const schemaSrc = await readTextFile('extensions/focus/schemas/org.gnome.shell.extensions.nomon-focus.gschema.xml');
            const xmlPath = GLib.build_filenamev([tmpDir, 'org.gnome.shell.extensions.nomon-focus.gschema.xml']);
            GLib.file_set_contents(xmlPath, schemaSrc);

            const proc = Gio.Subprocess.new(
                ['glib-compile-schemas', tmpDir],
                Gio.SubprocessFlags.STDERR_PIPE
            );
            const ok = proc.wait_check(null);
            assertEqual(ok, true, 'glib-compile-schemas must succeed on Focus schema');

            const source = Gio.SettingsSchemaSource.new_from_directory(tmpDir, null, false);
            const schema = source.lookup('org.gnome.shell.extensions.nomon-focus', false);
            assert(schema !== null, 'Expected compiled org.gnome.shell.extensions.nomon-focus schema');

            assertEqual(schema.get_key('sound-enabled').get_default_value().deepUnpack(), false);
            assertEqual(schema.get_key('pause-on-lockscreen').get_default_value().deepUnpack(), false);
            assertEqual(schema.get_key('auto-resume-after-unlock').get_default_value().deepUnpack(), false);
            assertEqual(schema.get_key('break-alert-mode').get_default_value().deepUnpack(), 'banner');
            assertEqual(schema.get_key('setup-completed').get_default_value().deepUnpack(), false);
        } finally {
            try {
                for (const name of ['org.gnome.shell.extensions.nomon-focus.gschema.xml', 'gschemas.compiled']) {
                    const f = Gio.File.new_for_path(GLib.build_filenamev([tmpDir, name]));
                    if (f.query_exists(null))
                        f.delete(null);
                }
                Gio.File.new_for_path(tmpDir).delete(null);
            } catch {
                // Best-effort temp cleanup
            }
        }

        // 2. Metadata, prefs, D-Bus sound toggle, and overlay/banner contracts
        const [metaRaw, prefsSrc, overlaySrc, bannerSrc] = await Promise.all([
            readTextFile('extensions/focus/metadata.json'),
            readTextFile('tools/manager/ui/settings/focusSettingsPage.js'),
            readTextFile('extensions/focus/ui/focusBreakOverlayView.js'),
            readTextFile('extensions/focus/ui/focusBreakBannerView.js'),
        ]);

        const meta = JSON.parse(metaRaw);
        assertDeepEqual(meta['session-modes'], ['user', 'unlock-dialog']);

        for (const key of ['break-alert-mode', 'pause-on-lockscreen', 'auto-resume-after-unlock']) {
            assert(prefsSrc.includes(`'${key}'`), `focusSettingsPage.js must reference ${key}`);
        }

        assert(overlaySrc.includes('affectsStruts: false'), 'Break overlay must set affectsStruts: false');
        assert(overlaySrc.includes('Clutter.KEY_Escape'), 'Break overlay must dismiss on Escape');
        assert(overlaySrc.includes('Main.popModal'), 'Break overlay must release modal grab');

        assert(bannerSrc.includes('affectsStruts: false'), 'Break banner must set affectsStruts: false');
        assert(!bannerSrc.includes('pushModal'), 'Break banner must never acquire a modal grab');
        assert(!bannerSrc.includes('grab_key_focus'), 'Break banner must never steal keyboard focus');

        // 3. D-Bus SetSoundEnabled & state payload soundEnabled propagation
        const tracker = new ResourceTracker();
        let soundToggleVal = null;
        const dbus = new FocusDbusService(tracker, {
            autoExport: false,
            getState: () => ({status: 'idle', phase: 'focus', remainingSec: 1500, soundEnabled: false}),
            onSetSoundEnabled: enabled => {
                soundToggleVal = enabled;
                return true;
            },
        });
        assertEqual(dbus.SetSoundEnabled(true), true);
        assertEqual(soundToggleVal, true);
        tracker.dispose();

        const validated = validateFocusDbusStatePayload(JSON.stringify({
            phase: 'focus',
            status: 'running',
            remainingSec: 1200,
            totalSec: 1500,
            soundEnabled: true,
        }));
        assertEqual(validated?.soundEnabled, true);
    });

    test('focusSetupLogic normalizes durations, lockscreen sub-toggle, modes, and first-run trigger', async () => {
        assertEqual(clampDuration(500, 1, 120, 25), 120);
        assertEqual(clampDuration(0, 1, 60, 5), 1);
        assertEqual(clampDuration(Number.NaN, 1, 60, 15), 15);

        assertDeepEqual(normalizeSetupValues(), DEFAULT_SETUP_VALUES);

        const normalized = normalizeSetupValues({
            focusDurationMin: 45.4,
            shortBreakMin: 10,
            longBreakMin: 90,
            soundEnabled: true,
            pauseOnLockscreen: false,
            autoResumeAfterUnlock: true,
            breakAlertMode: 'banner',
            displayMode: 'integrated',
        });
        assertDeepEqual(normalized, {
            focusDurationMin: 45,
            shortBreakMin: 10,
            longBreakMin: 60,
            soundEnabled: true,
            pauseOnLockscreen: false,
            autoResumeAfterUnlock: false,
            breakAlertMode: 'banner',
            displayMode: 'integrated',
        });

        const withLockAutoResume = normalizeSetupValues({
            pauseOnLockscreen: true,
            autoResumeAfterUnlock: true,
            breakAlertMode: 'invalid-mode',
            displayMode: 'invalid-display',
        });
        assertEqual(withLockAutoResume.pauseOnLockscreen, true);
        assertEqual(withLockAutoResume.autoResumeAfterUnlock, true);
        assertEqual(withLockAutoResume.breakAlertMode, 'banner');
        assertEqual(withLockAutoResume.displayMode, 'companion');

        assertEqual(SETUP_BREAK_ALERT_OPTIONS.length, 3);
        assertEqual(SETUP_DISPLAY_MODE_OPTIONS.length, 2);

        assertEqual(shouldShowFirstRunSetup({setupCompleted: false, hasSettings: true}), true);
        assertEqual(shouldShowFirstRunSetup({setupCompleted: true, hasSettings: true}), false);
        assertEqual(shouldShowFirstRunSetup({setupCompleted: false, hasSettings: false}), false);

        const [focusAppSrc, focusWindowSrc, setupDialogSrc] = await Promise.all([
            readTextFile('tools/focus.js'),
            readTextFile('tools/focus/ui/focusWindow.js'),
            readTextFile('tools/focus/ui/focusSetupDialog.js'),
        ]);
        assert(focusAppSrc.includes("name: 'open-setup'"), 'tools/focus.js must register app.open-setup action');
        assert(focusAppSrc.includes('setup-completed'), 'tools/focus.js must persist setup-completed');
        assert(focusWindowSrc.includes('Run Setup Wizard'), 'focusWindow.js must expose Run Setup Wizard menu item');
        assert(setupDialogSrc.includes('Adw.Dialog'), 'focusSetupDialog.js must use Libadwaita Adw.Dialog');
        assert(setupDialogSrc.includes('Skip') && setupDialogSrc.includes('Done'), 'focusSetupDialog.js must provide Skip and Done actions');
    });
});

describe('Focus companion capsule height matching', () => {
    test('resolveCompanionCapsuleHeight matches compact Island height and respects clamps', async () => {
        assertEqual(resolveCompanionCapsuleHeight({
            mode: FOCUS_PRESENTATION_MODES.COMPANION,
            anchor: {height: 32, expanded: false},
            scaleFactor: 1,
        }), 32);
        assertEqual(resolveCompanionCapsuleHeight({
            mode: FOCUS_PRESENTATION_MODES.COMPANION,
            anchor: {height: 12, expanded: false},
            scaleFactor: 1,
        }), 24);
        assertEqual(resolveCompanionCapsuleHeight({
            mode: FOCUS_PRESENTATION_MODES.COMPANION,
            anchor: {height: 30, expanded: false},
            scaleFactor: 2,
        }), 48);
        assertEqual(resolveCompanionCapsuleHeight({
            mode: FOCUS_PRESENTATION_MODES.COMPANION,
            anchor: {height: 320, expanded: true},
            scaleFactor: 1,
        }), null);
        assertEqual(resolveCompanionCapsuleHeight({
            mode: FOCUS_PRESENTATION_MODES.STANDALONE,
            anchor: {height: 32, expanded: false},
            scaleFactor: 1,
        }), null);

        const viewSrc = await readTextFile('extensions/focus/ui/focusCapsuleView.js');
        assert(viewSrc.includes('resolveCompanionCapsuleHeight('), 'FocusCapsuleView must call resolveCompanionCapsuleHeight()');
        assert(viewSrc.includes('this._container.set_height(desiredActorHeight)'), 'FocusCapsuleView must sync explicit actor height');
    });
});

async function loadBreakAlertRuntimeModules() {
    const [testFile] = GLib.filename_from_uri(import.meta.url);
    const testDir = GLib.path_get_dirname(testFile);
    const repoRoot = GLib.path_get_dirname(testDir);
    const tmpDir = GLib.dir_make_tmp('nomon-focus-break-alert-XXXXXX');

    const mocksSource = `
export class MockSignalSource {
    constructor() {
        this._nextId = 1;
        this._handlers = new Map();
        this._finalized = false;
    }

    connect(signal, callback) {
        const id = this._nextId++;
        this._handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this._handlers.delete(id);
    }

    emit(signal, ...args) {
        let last;
        for (const entry of [...this._handlers.values()]) {
            if (entry.signal === signal)
                last = entry.callback(this, ...args);
        }
        return last;
    }

    is_finalized() {
        return this._finalized;
    }
}

export class MockActor extends MockSignalSource {
    constructor(props = {}) {
        super();
        this._children = [];
        this.visible = props.visible ?? true;
        this.opacity = props.opacity ?? 255;
        this.translation_y = 0;
        this.scale_x = 1.0;
        this.scale_y = 1.0;
        this.x = props.x ?? 0;
        this.y = props.y ?? 0;
        this.width = props.width ?? 0;
        this.height = props.height ?? 0;
        this.reactive = props.reactive ?? false;
        this.can_focus = props.can_focus ?? false;
        this.style_class = props.style_class ?? '';
        this.preferredWidthCalls = 0;
        this.preferredHeightCalls = 0;
        this.setPositionCalls = 0;
        this.removeAllTransitionsCalls = 0;
        this.easeCalls = 0;
        this.destroyCalls = 0;
        this.grabKeyFocusCalls = 0;
        this._natWidth = 420;
        this._natHeight = 44;
    }

    set_pivot_point(_x, _y) {}

    add_child(child) {
        this._children.push(child);
    }

    set_child(child) {
        this._child = child;
    }

    remove_all_transitions() {
        this.removeAllTransitionsCalls += 1;
    }

    ease(params) {
        this.easeCalls += 1;
        params?.onComplete?.();
    }

    get_preferred_width(_forHeight) {
        this.preferredWidthCalls += 1;
        return [this._natWidth, this._natWidth];
    }

    get_preferred_height(_forWidth) {
        this.preferredHeightCalls += 1;
        return [this._natHeight, this._natHeight];
    }

    set_position(x, y) {
        this.setPositionCalls += 1;
        this.x = x;
        this.y = y;
    }

    grab_key_focus() {
        this.grabKeyFocusCalls += 1;
    }

    destroy() {
        this.destroyCalls += 1;
        this._finalized = true;
    }
}

export class MockLabel extends MockActor {
    constructor(props = {}) {
        super(props);
        this.clutter_text = {ellipsize: 0};
        this._text = props.text ?? '';
        this.textWriteCount = 0;
    }

    get text() {
        return this._text;
    }

    set text(value) {
        this.textWriteCount += 1;
        this._text = value;
    }
}

export class MockButton extends MockActor {
    constructor(props = {}) {
        super(props);
        this._label = props.label ?? '';
        this._accessibleName = props.accessible_name ?? '';
        this.labelWriteCount = 0;
        this.accessibleNameWriteCount = 0;
    }

    get label() {
        return this._label;
    }

    set label(value) {
        this.labelWriteCount += 1;
        this._label = value;
    }

    get accessible_name() {
        return this._accessibleName;
    }

    set accessible_name(value) {
        this.accessibleNameWriteCount += 1;
        this._accessibleName = value;
    }
}

export const mockEnv = {
    enableAnimations: false,
    themeContext: null,
    layoutManager: null,
    panel: {visible: true, height: 32},
    modalGrabs: [],
    popModalCalls: 0,
    reset() {
        this.enableAnimations = false;
        this.themeContext = new MockSignalSource();
        this.themeContext.scale_factor = 1;
        const lm = new MockSignalSource();
        lm.uiGroup = {};
        lm.monitors = [{x: 0, y: 0, width: 1920, height: 1080}];
        lm.primaryIndex = 0;
        Object.defineProperty(lm, 'primaryMonitor', {
            get() {
                return this.monitors[this.primaryIndex] ?? null;
            },
        });
        lm.chromeActors = [];
        lm.addChrome = actor => lm.chromeActors.push(actor);
        lm.removeChrome = actor => {
            const idx = lm.chromeActors.indexOf(actor);
            if (idx >= 0)
                lm.chromeActors.splice(idx, 1);
        };
        this.layoutManager = lm;
        this.panel = {visible: true, height: 32};
        this.modalGrabs = [];
        this.popModalCalls = 0;
    },
};
mockEnv.reset();

export const Atk = {
    Role: {
        ALERT: 2,
        DIALOG: 14,
        PUSH_BUTTON: 42,
    },
};

export const Clutter = {
    ActorAlign: {CENTER: 1},
    Orientation: {VERTICAL: 1},
    AnimationMode: {EASE_OUT_EXPO: 1},
    EventType: {KEY_PRESS: 1},
    KEY_Escape: 65307,
    EVENT_PROPAGATE: false,
    EVENT_STOP: true,
};

export const Pango = {
    EllipsizeMode: {NONE: 0},
};

export const Shell = {
    ActionMode: {POPUP: 1},
};

export const St = {
    BoxLayout: MockActor,
    Widget: MockActor,
    Bin: MockActor,
    Label: MockLabel,
    Button: MockButton,
    Settings: {
        get: () => ({enable_animations: mockEnv.enableAnimations}),
    },
    ThemeContext: {
        get_for_stage: () => mockEnv.themeContext,
    },
};

export const Main = {
    get layoutManager() {
        return mockEnv.layoutManager;
    },
    get panel() {
        return mockEnv.panel;
    },
    pushModal(actor, opts) {
        const grab = {actor, opts};
        mockEnv.modalGrabs.push(grab);
        return grab;
    },
    popModal(_grab) {
        mockEnv.popModalCalls += 1;
    },
};
`;

    const rewriteImports = src => src
        .replace(/'\.\.\/lib\/shared\/([^']+)'/g, `'file://${repoRoot}/shared/$1'`)
        .replace(/'\.\.\/logic\/([^']+)'/g, `'file://${repoRoot}/extensions/focus/logic/$1'`)
        .replace(/import Atk from 'gi:\/\/Atk';/g, "import {Atk} from './mocks.js';")
        .replace(/import Clutter from 'gi:\/\/Clutter';/g, "import {Clutter} from './mocks.js';")
        .replace(/import Pango from 'gi:\/\/Pango';/g, "import {Pango} from './mocks.js';")
        .replace(/import St from 'gi:\/\/St';/g, "import {St} from './mocks.js';")
        .replace(/import Shell from 'gi:\/\/Shell';/g, "import {Shell} from './mocks.js';")
        .replace(/import \* as Main from 'resource:\/\/\/org\/gnome\/shell\/ui\/main\.js';/g, "import {Main} from './mocks.js';");

    const [serviceSrc, fullscreenSrc, bannerSrc, overlaySrc] = await Promise.all([
        readTextFile('extensions/focus/services/focusBreakAlertService.js'),
        readTextFile('extensions/focus/services/focusFullscreenService.js'),
        readTextFile('extensions/focus/ui/focusBreakBannerView.js'),
        readTextFile('extensions/focus/ui/focusBreakOverlayView.js'),
    ]);

    const files = [
        ['mocks.js', mocksSource],
        ['focusBreakAlertService.js', rewriteImports(serviceSrc)],
        ['focusFullscreenService.js', rewriteImports(fullscreenSrc)],
        ['focusBreakBannerView.js', rewriteImports(bannerSrc)],
        ['focusBreakOverlayView.js', rewriteImports(overlaySrc)],
    ];

    for (const [name, content] of files)
        GLib.file_set_contents(GLib.build_filenamev([tmpDir, name]), content);

    const [mocksMod, serviceMod, fullscreenMod, bannerMod, overlayMod] = await Promise.all([
        import(`file://${tmpDir}/mocks.js`),
        import(`file://${tmpDir}/focusBreakAlertService.js`),
        import(`file://${tmpDir}/focusFullscreenService.js`),
        import(`file://${tmpDir}/focusBreakBannerView.js`),
        import(`file://${tmpDir}/focusBreakOverlayView.js`),
    ]);

    const cleanup = () => {
        try {
            for (const [name] of files) {
                const f = Gio.File.new_for_path(GLib.build_filenamev([tmpDir, name]));
                if (f.query_exists(null))
                    f.delete(null);
            }
            Gio.File.new_for_path(tmpDir).delete(null);
        } catch {
            // Best-effort temp cleanup
        }
    };

    return {
        mockEnv: mocksMod.mockEnv,
        MockSignalSource: mocksMod.MockSignalSource,
        FocusBreakAlertService: serviceMod.FocusBreakAlertService,
        FocusFullscreenService: fullscreenMod.FocusFullscreenService,
        FocusBreakBannerView: bannerMod.FocusBreakBannerView,
        FocusBreakOverlayView: overlayMod.FocusBreakOverlayView,
        cleanup,
    };
}

describe('Focus break alert 1 Hz update efficiency & caching', () => {
    test('avoids redundant GSettings reads, layout measurements, label writes, and hidden hide() work across 60 steady-state 1 Hz ticks', async () => {
        const runtime = await loadBreakAlertRuntimeModules();
        const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'global');
        const prevGlobal = globalThis.global;

        try {
            const {
                mockEnv,
                MockSignalSource,
                FocusBreakAlertService,
                FocusBreakBannerView,
                FocusBreakOverlayView,
            } = runtime;
            mockEnv.reset();

            const mockStage = new MockSignalSource();
            mockStage.get_key_focus = () => null;
            globalThis.global = {stage: mockStage};

            class CountingMockSettings extends MockSignalSource {
                constructor(initial = {}) {
                    super();
                    this._values = {...initial};
                    this.getStringCalls = {};
                    this.getIntCalls = {};
                }

                get_string(key) {
                    this.getStringCalls[key] = (this.getStringCalls[key] ?? 0) + 1;
                    return this._values[key];
                }

                get_int(key) {
                    this.getIntCalls[key] = (this.getIntCalls[key] ?? 0) + 1;
                    return this._values[key];
                }

                setValue(key, value) {
                    this._values[key] = value;
                    this.emit(`changed::${key}`);
                }
            }

            const tracker = new ResourceTracker();
            const settings = new CountingMockSettings({
                'break-alert-mode': 'banner',
                'top-margin': 10,
            });

            const overlayView = new FocusBreakOverlayView(tracker);
            const bannerView = new FocusBreakBannerView(tracker, settings);

            let overlayReleaseCalls = 0;
            let overlayDestroyCalls = 0;
            const origRelease = overlayView._releaseModalAndFocus.bind(overlayView);
            const origDestroy = overlayView._destroyActors.bind(overlayView);
            overlayView._releaseModalAndFocus = () => {
                overlayReleaseCalls += 1;
                return origRelease();
            };
            overlayView._destroyActors = () => {
                overlayDestroyCalls += 1;
                return origDestroy();
            };

            const alertService = new FocusBreakAlertService(tracker, settings, {
                onPresentationChanged: presentation => {
                    if (presentation.visible && presentation.mode === BREAK_ALERT_MODES.OVERLAY) {
                        bannerView.hide({immediate: true});
                        overlayView.show({
                            breakPhase: presentation.breakPhase,
                            timerState: presentation.timerState,
                        });
                    } else if (presentation.visible && presentation.mode === BREAK_ALERT_MODES.BANNER) {
                        overlayView.hide();
                        bannerView.show({
                            breakPhase: presentation.breakPhase,
                            timerState: presentation.timerState,
                        });
                    } else {
                        const immediate = presentation.suppressedReason === 'lockscreen';
                        overlayView.hide();
                        bannerView.hide({immediate});
                    }
                },
            });

            // Constructor reads each GSettings key exactly once
            assertEqual(settings.getStringCalls['break-alert-mode'], 1);
            assertEqual(settings.getIntCalls['top-margin'], 1);

            // Trigger break alert in banner mode (first show)
            alertService.onPhaseFinished({
                finishedPhase: FOCUS_PHASES.FOCUS,
                nextPhase: FOCUS_PHASES.SHORT_BREAK,
                state: {phase: FOCUS_PHASES.SHORT_BREAK, status: FOCUS_STATUS.IDLE, remainingSec: 300},
            });

            assertEqual(bannerView._visible, true);
            assertEqual(bannerView._container.preferredWidthCalls, 1, 'First show measures preferred width once');
            assertEqual(bannerView._container.preferredHeightCalls, 1, 'First show measures preferred height once');
            assertEqual(bannerView._container.setPositionCalls, 1, 'First show sets position once');
            assertEqual(bannerView._titleLabel.textWriteCount, 1);
            assertEqual(bannerView._timeLabel.textWriteCount, 1);
            assertEqual(bannerView._startBtn.labelWriteCount, 1);
            assertEqual(bannerView._startBtn.accessibleNameWriteCount, 1);
            assertEqual(overlayReleaseCalls, 0, 'Hidden overlay hide() must not release modal/focus');
            assertEqual(overlayDestroyCalls, 0, 'Hidden overlay hide() must not destroy actors');

            // Simulate 60 seconds of steady-state 1 Hz ticks in banner mode (04:59 -> 04:00)
            for (let sec = 299; sec >= 240; sec--) {
                alertService.updateTimerState({
                    phase: FOCUS_PHASES.SHORT_BREAK,
                    status: FOCUS_STATUS.IDLE,
                    remainingSec: sec,
                });
            }

            assertEqual(settings.getStringCalls['break-alert-mode'], 1, '0 redundant break-alert-mode reads across 60 ticks');
            assertEqual(settings.getIntCalls['top-margin'], 1, '0 redundant top-margin reads across 60 ticks');
            assertEqual(bannerView._container.preferredWidthCalls, 1, '0 redundant get_preferred_width calls across 60 ticks');
            assertEqual(bannerView._container.preferredHeightCalls, 1, '0 redundant get_preferred_height calls across 60 ticks');
            assertEqual(bannerView._container.setPositionCalls, 1, '0 redundant set_position calls across 60 ticks');
            assertEqual(bannerView._titleLabel.textWriteCount, 1, '0 redundant title writes across 60 ticks');
            assertEqual(bannerView._startBtn.labelWriteCount, 1, '0 redundant start button label writes across 60 ticks');
            assertEqual(bannerView._startBtn.accessibleNameWriteCount, 1, '0 redundant accessible_name writes across 60 ticks');
            assertEqual(bannerView._timeLabel.textWriteCount, 61, 'Countdown label updates once per tick');
            assertEqual(bannerView._timeLabel.text, '04:00');
            assertEqual(overlayReleaseCalls, 0, '0 redundant overlay _releaseModalAndFocus calls across 60 ticks');
            assertEqual(overlayDestroyCalls, 0, '0 redundant overlay _destroyActors calls across 60 ticks');

            // Switch to overlay mode via changed::break-alert-mode signal
            settings.setValue('break-alert-mode', 'overlay');
            assertEqual(settings.getStringCalls['break-alert-mode'], 2, 'Mode change updates cache once');
            assertEqual(bannerView._visible, false);
            assertEqual(overlayView._visible, true);

            const bannerHideTransitionsAfterHide = bannerView._container.removeAllTransitionsCalls;
            const titleLabelRef = overlayView._titleLabel;
            const subtitleLabelRef = overlayView._subtitleLabel;
            const countdownLabelRef = overlayView._countdownLabel;
            const startBtnRef = overlayView._startBtn;
            assertEqual(titleLabelRef.textWriteCount, 1);
            assertEqual(subtitleLabelRef.textWriteCount, 1);
            assertEqual(countdownLabelRef.textWriteCount, 1);
            assertEqual(startBtnRef.labelWriteCount, 1);
            assertEqual(startBtnRef.accessibleNameWriteCount, 1);

            // Simulate 60 seconds of steady-state 1 Hz ticks in overlay mode (03:59 -> 03:00)
            for (let sec = 239; sec >= 180; sec--) {
                alertService.updateTimerState({
                    phase: FOCUS_PHASES.SHORT_BREAK,
                    status: FOCUS_STATUS.IDLE,
                    remainingSec: sec,
                });
            }

            assertEqual(settings.getStringCalls['break-alert-mode'], 2, '0 redundant break-alert-mode reads in overlay mode');
            assertEqual(bannerView._container.removeAllTransitionsCalls, bannerHideTransitionsAfterHide,
                'Hidden banner hide() must early-return without touching transitions');
            assertEqual(titleLabelRef.textWriteCount, 1, '0 redundant overlay title writes across 60 ticks');
            assertEqual(subtitleLabelRef.textWriteCount, 1, '0 redundant overlay subtitle writes across 60 ticks');
            assertEqual(startBtnRef.labelWriteCount, 1, '0 redundant overlay start label writes across 60 ticks');
            assertEqual(startBtnRef.accessibleNameWriteCount, 1, '0 redundant overlay accessible_name writes across 60 ticks');
            assertEqual(countdownLabelRef.textWriteCount, 61, 'Overlay countdown updates once per tick');
            assertEqual(countdownLabelRef.text, '03:00');

            // Start Break -> Continue Break updates overlay button label & accessible_name
            alertService.updateTimerState({
                phase: FOCUS_PHASES.SHORT_BREAK,
                status: FOCUS_STATUS.RUNNING,
                remainingSec: 179,
            });
            assertEqual(startBtnRef.label, 'Continue Break');
            assertEqual(startBtnRef.accessible_name, 'Continue Break');
            assertEqual(startBtnRef.labelWriteCount, 2);
            assertEqual(startBtnRef.accessibleNameWriteCount, 2);

            // Overlay monitors-changed rebuilds actors and resets content cache so rebuilt labels are populated
            mockEnv.layoutManager.emit('monitors-changed');
            assertEqual(overlayView._titleLabel.text, 'Short Break');
            assertEqual(overlayView._subtitleLabel.text, 'Focus session complete. Step away and rest your eyes.');
            assertEqual(overlayView._countdownLabel.text, '02:59');
            assertEqual(overlayView._startBtn.label, 'Continue Break');
            assertEqual(overlayView._titleLabel.textWriteCount, 1);

            // Switching break-alert-mode to 'none' dismisses alert and hides both views cleanly
            settings.setValue('break-alert-mode', 'none');
            assertEqual(overlayView._visible, false);
            assertEqual(bannerView._visible, false);
            const releaseAfterDismiss = overlayReleaseCalls;
            const destroyAfterDismiss = overlayDestroyCalls;
            for (let i = 0; i < 10; i++) {
                overlayView.hide();
                bannerView.hide({immediate: true});
            }
            assertEqual(overlayReleaseCalls, releaseAfterDismiss, 'Repeated hidden overlay hide() is a no-op');
            assertEqual(overlayDestroyCalls, destroyAfterDismiss, 'Repeated hidden overlay hide() does not destroy actors');

            tracker.dispose();
        } finally {
            if (hadGlobal)
                globalThis.global = prevGlobal;
            else
                delete globalThis.global;
            runtime.cleanup();
        }
    });

    test('updates banner position and labels on layout-affecting changes, monitor/scale/margin signals, and first show after hidden changes', async () => {
        const runtime = await loadBreakAlertRuntimeModules();
        const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'global');
        const prevGlobal = globalThis.global;

        try {
            const {
                mockEnv,
                MockSignalSource,
                FocusBreakBannerView,
            } = runtime;
            mockEnv.reset();

            const mockStage = new MockSignalSource();
            mockStage.get_key_focus = () => null;
            globalThis.global = {stage: mockStage};

            class MockBannerSettings extends MockSignalSource {
                constructor(topMargin) {
                    super();
                    this._topMargin = topMargin;
                    this.getIntCalls = 0;
                }

                get_int(key) {
                    if (key === 'top-margin') {
                        this.getIntCalls += 1;
                        return this._topMargin;
                    }
                    return 0;
                }

                setTopMargin(value) {
                    this._topMargin = value;
                    this.emit('changed::top-margin');
                }
            }

            const tracker = new ResourceTracker();
            const settings = new MockBannerSettings(8);
            const bannerView = new FocusBreakBannerView(tracker, settings);

            // While hidden, monitor/scale/top-margin signals skip _syncPosition()
            settings.setTopMargin(20);
            mockEnv.layoutManager.emit('monitors-changed');
            mockEnv.themeContext.scale_factor = 2;
            mockEnv.themeContext.emit('notify::scale-factor');
            assertEqual(settings.getIntCalls, 2, 'top-margin cache updated on signal while hidden');
            assertEqual(bannerView._container.preferredWidthCalls, 0, 'Skipped layout measurement while hidden');
            assertEqual(bannerView._container.setPositionCalls, 0, 'Skipped set_position while hidden');

            // First show computes position using updated top-margin (20) and scale-factor (2)
            bannerView.show({
                breakPhase: FOCUS_PHASES.SHORT_BREAK,
                timerState: {phase: FOCUS_PHASES.SHORT_BREAK, status: FOCUS_STATUS.IDLE, remainingSec: 6000},
            });
            assertEqual(bannerView._container.preferredWidthCalls, 1);
            assertEqual(bannerView._container.setPositionCalls, 1);
            assertEqual(bannerView._timeLabel.text, '100:00');
            // y = monitor.y(0) + panelHeight(32) + Math.round((20 + 48) * 2) = 168
            assertEqual(bannerView._container.y, 168);

            // Same-length countdown tick does not reposition (100:00 -> 100:00 no-op, 6000 -> 6001 still length 6)
            bannerView.show({
                breakPhase: FOCUS_PHASES.SHORT_BREAK,
                timerState: {phase: FOCUS_PHASES.SHORT_BREAK, status: FOCUS_STATUS.IDLE, remainingSec: 6001},
            });
            assertEqual(bannerView._timeLabel.text, '100:01');
            assertEqual(bannerView._container.setPositionCalls, 1);

            // Countdown text length change (100:01 -> 99:59, length 6 -> 5) triggers reposition
            bannerView.show({
                breakPhase: FOCUS_PHASES.SHORT_BREAK,
                timerState: {phase: FOCUS_PHASES.SHORT_BREAK, status: FOCUS_STATUS.IDLE, remainingSec: 5999},
            });
            assertEqual(bannerView._timeLabel.text, '99:59');
            assertEqual(bannerView._container.preferredWidthCalls, 2);
            assertEqual(bannerView._container.setPositionCalls, 2);

            // Start Break -> Continue Break transition updates button and triggers reposition
            bannerView.update({
                breakPhase: FOCUS_PHASES.SHORT_BREAK,
                timerState: {phase: FOCUS_PHASES.SHORT_BREAK, status: FOCUS_STATUS.RUNNING, remainingSec: 5998},
            });
            assertEqual(bannerView._startBtn.label, 'Continue Break');
            assertEqual(bannerView._startBtn.accessible_name, 'Continue Break');
            assertEqual(bannerView._container.setPositionCalls, 3);

            // top-margin change while visible updates cached value and repositions
            settings.setTopMargin(30);
            assertEqual(bannerView._container.setPositionCalls, 4);
            // y = 32 + Math.round((30 + 48) * 2) = 188
            assertEqual(bannerView._container.y, 188);

            // monitors-changed while visible repositions
            mockEnv.layoutManager.monitors = [{x: 100, y: 0, width: 2560, height: 1440}];
            mockEnv.layoutManager.emit('monitors-changed');
            assertEqual(bannerView._container.setPositionCalls, 5);

            // notify::scale-factor while visible repositions
            mockEnv.themeContext.scale_factor = 1;
            mockEnv.themeContext.emit('notify::scale-factor');
            assertEqual(bannerView._container.setPositionCalls, 6);
            // y = 32 + Math.round((30 + 48) * 1) = 110
            assertEqual(bannerView._container.y, 110);

            // Short Break -> Long Break title change repositions
            bannerView.show({
                breakPhase: FOCUS_PHASES.LONG_BREAK,
                timerState: {phase: FOCUS_PHASES.LONG_BREAK, status: FOCUS_STATUS.RUNNING, remainingSec: 900},
            });
            assertEqual(bannerView._titleLabel.text, 'Long Break');
            assertEqual(bannerView._container.setPositionCalls, 7);

            tracker.dispose();
        } finally {
            if (hadGlobal)
                globalThis.global = prevGlobal;
            else
                delete globalThis.global;
            runtime.cleanup();
        }
    });
});

describe('Focus multi-monitor fullscreen break alert downgrade', () => {
    test('FocusFullscreenService detects primary and secondary monitor fullscreen and handles edge cases safely', async () => {
        const runtime = await loadBreakAlertRuntimeModules();
        const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'global');
        const prevGlobal = globalThis.global;
        const tracker = new ResourceTracker();

        try {
            const {mockEnv, MockSignalSource, FocusFullscreenService} = runtime;
            mockEnv.reset();
            mockEnv.layoutManager.monitors = [
                {x: 0, y: 0, width: 1920, height: 1080},
                {x: 1920, y: 0, width: 2560, height: 1440},
                {x: 4480, y: 0, width: 1920, height: 1080},
            ];
            mockEnv.layoutManager.primaryIndex = 0;

            const fullscreenByMonitor = new Map([
                [0, false],
                [1, false],
                [2, false],
            ]);
            let throwOnMonitorIndex = -1;

            const mockDisplay = new MockSignalSource();
            mockDisplay.get_monitor_in_fullscreen = idx => {
                if (idx === throwOnMonitorIndex)
                    throw new Error(`monitor ${idx} unavailable`);
                return Boolean(fullscreenByMonitor.get(idx));
            };
            const mockWorkspaceManager = new MockSignalSource();
            globalThis.global = {
                display: mockDisplay,
                workspace_manager: mockWorkspaceManager,
            };

            const events = [];
            const service = new FocusFullscreenService(tracker, state => {
                events.push(state);
            });

            // Initial sync with no fullscreen windows
            service.sync();
            assertDeepEqual(events, [{primaryFullscreen: false, anyMonitorFullscreen: false}]);

            // Duplicate sync with unchanged state is deduplicated
            service.sync();
            assertEqual(events.length, 1);

            // Secondary monitor (index 1) enters fullscreen
            fullscreenByMonitor.set(1, true);
            mockDisplay.emit('in-fullscreen-changed');
            assertDeepEqual(events.at(-1), {primaryFullscreen: false, anyMonitorFullscreen: true});
            assertEqual(service.isPrimaryMonitorFullscreen(), false);

            // Monitor 1 throws, monitor 2 is fullscreen -> still safely detects monitor 2
            throwOnMonitorIndex = 1;
            fullscreenByMonitor.set(2, true);
            assertDeepEqual(service.getFullscreenState(), {
                primaryFullscreen: false,
                anyMonitorFullscreen: true,
            });
            throwOnMonitorIndex = -1;

            // Primary monitor enters fullscreen -> both flags true
            fullscreenByMonitor.set(0, true);
            mockDisplay.emit('in-fullscreen-changed');
            assertDeepEqual(events.at(-1), {primaryFullscreen: true, anyMonitorFullscreen: true});
            assertEqual(service.isPrimaryMonitorFullscreen(), true);

            // Invalid primaryIndex safely defaults primaryFullscreen to false while still detecting secondary
            mockEnv.layoutManager.primaryIndex = 99;
            mockEnv.layoutManager.emit('monitors-changed');
            assertDeepEqual(events.at(-1), {primaryFullscreen: false, anyMonitorFullscreen: true});

            // All monitors exit fullscreen via active-workspace-changed
            mockEnv.layoutManager.primaryIndex = 0;
            fullscreenByMonitor.set(0, false);
            fullscreenByMonitor.set(1, false);
            fullscreenByMonitor.set(2, false);
            mockWorkspaceManager.emit('active-workspace-changed');
            assertDeepEqual(events.at(-1), {primaryFullscreen: false, anyMonitorFullscreen: false});

            // Disposed service returns safe false defaults
            tracker.dispose();
            assertDeepEqual(service.getFullscreenState(), {
                primaryFullscreen: false,
                anyMonitorFullscreen: false,
            });
        } finally {
            tracker.dispose();
            if (hadGlobal)
                globalThis.global = prevGlobal;
            else
                delete globalThis.global;
            runtime.cleanup();
        }
    });

    test('downgrades overlay break alert to primary-monitor banner on secondary fullscreen without modal grab and releases active overlay grab live', async () => {
        const runtime = await loadBreakAlertRuntimeModules();
        const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'global');
        const prevGlobal = globalThis.global;
        const tracker = new ResourceTracker();

        try {
            const {
                mockEnv,
                MockSignalSource,
                FocusBreakAlertService,
                FocusFullscreenService,
                FocusBreakBannerView,
                FocusBreakOverlayView,
            } = runtime;
            mockEnv.reset();
            mockEnv.layoutManager.monitors = [
                {x: 0, y: 0, width: 1920, height: 1080},
                {x: 1920, y: 0, width: 2560, height: 1440},
            ];
            mockEnv.layoutManager.primaryIndex = 0;

            const fullscreenByMonitor = new Map([
                [0, false],
                [1, true],
            ]);
            const mockDisplay = new MockSignalSource();
            mockDisplay.get_monitor_in_fullscreen = idx => Boolean(fullscreenByMonitor.get(idx));
            const mockStage = new MockSignalSource();
            mockStage.get_key_focus = () => null;
            globalThis.global = {
                display: mockDisplay,
                stage: mockStage,
            };

            class MultiMonitorMockSettings extends MockSignalSource {
                constructor(initial = {}) {
                    super();
                    this._values = {...initial};
                }

                get_string(key) {
                    return this._values[key];
                }

                get_int(key) {
                    return this._values[key];
                }

                setValue(key, value) {
                    this._values[key] = value;
                    this.emit(`changed::${key}`);
                }
            }

            const settings = new MultiMonitorMockSettings({
                'break-alert-mode': 'overlay',
                'top-margin': 6,
            });

            const overlayView = new FocusBreakOverlayView(tracker);
            const bannerView = new FocusBreakBannerView(tracker, settings);

            let overlayShowCalls = 0;
            let overlayHideCalls = 0;
            let bannerShowCalls = 0;
            const origOverlayShow = overlayView.show.bind(overlayView);
            const origOverlayHide = overlayView.hide.bind(overlayView);
            const origBannerShow = bannerView.show.bind(bannerView);
            overlayView.show = args => {
                overlayShowCalls += 1;
                return origOverlayShow(args);
            };
            overlayView.hide = () => {
                overlayHideCalls += 1;
                return origOverlayHide();
            };
            bannerView.show = args => {
                bannerShowCalls += 1;
                return origBannerShow(args);
            };

            const capsuleFullscreenUpdates = [];
            let capsuleInFullscreen = false;
            const mockCapsuleView = {
                updateFullscreen(inFullscreen) {
                    const next = Boolean(inFullscreen);
                    if (capsuleInFullscreen === next)
                        return;
                    capsuleInFullscreen = next;
                    capsuleFullscreenUpdates.push(next);
                },
            };

            const alertService = new FocusBreakAlertService(tracker, settings, {
                onPresentationChanged: presentation => {
                    if (presentation.visible && presentation.mode === BREAK_ALERT_MODES.OVERLAY) {
                        bannerView.hide({immediate: true});
                        overlayView.show({
                            breakPhase: presentation.breakPhase,
                            timerState: presentation.timerState,
                        });
                    } else if (presentation.visible && presentation.mode === BREAK_ALERT_MODES.BANNER) {
                        overlayView.hide();
                        bannerView.show({
                            breakPhase: presentation.breakPhase,
                            timerState: presentation.timerState,
                        });
                    } else {
                        const immediate = presentation.suppressedReason === 'lockscreen';
                        overlayView.hide();
                        bannerView.hide({immediate});
                    }
                },
            });

            const fullscreenService = new FocusFullscreenService(tracker, fullscreenState => {
                mockCapsuleView.updateFullscreen(fullscreenState.primaryFullscreen);
                alertService.updateFullscreen(fullscreenState);
            });
            fullscreenService.sync();

            // 1. Secondary monitor is fullscreen while break-alert-mode is 'overlay':
            //    overlay.show is NOT called, no modal grab is acquired, banner.show IS called on primary monitor,
            //    and FocusCapsuleView is not hidden.
            const initialPresentation = alertService.onPhaseFinished({
                finishedPhase: FOCUS_PHASES.FOCUS,
                nextPhase: FOCUS_PHASES.SHORT_BREAK,
                state: {phase: FOCUS_PHASES.SHORT_BREAK, status: FOCUS_STATUS.IDLE, remainingSec: 300},
            });
            assertDeepEqual(initialPresentation, {
                visible: true,
                mode: BREAK_ALERT_MODES.BANNER,
                suppressedReason: null,
            });
            assertEqual(overlayShowCalls, 0, 'Overlay must not open when secondary monitor is fullscreen');
            assertEqual(mockEnv.modalGrabs.length, 0, 'No global modal grab may be acquired during secondary fullscreen');
            assertEqual(bannerShowCalls, 1, 'Banner must open on primary monitor as non-modal fallback');
            assertEqual(bannerView._visible, true);
            assertEqual(overlayView._visible, false);
            assertEqual(capsuleInFullscreen, false, 'Capsule must stay visible when only secondary monitor is fullscreen');
            assertEqual(capsuleFullscreenUpdates.length, 0);

            // 2. Secondary monitor exits fullscreen -> active break alert upgrades to overlay with modal grab
            fullscreenByMonitor.set(1, false);
            mockDisplay.emit('in-fullscreen-changed');
            assertEqual(overlayShowCalls, 1);
            assertEqual(overlayView._visible, true);
            assertEqual(bannerView._visible, false);
            assertEqual(mockEnv.modalGrabs.length, 1, 'Overlay acquires modal grab when no monitor is fullscreen');
            assertEqual(overlayView._monitorActors.length, 2);

            // 3. Secondary monitor enters fullscreen while overlay is open ->
            //    overlay.hide is called, modal grab is popped, actors are destroyed, and banner opens
            const hideCountBefore = overlayHideCalls;
            fullscreenByMonitor.set(1, true);
            mockDisplay.emit('in-fullscreen-changed');
            assert(overlayHideCalls > hideCountBefore, 'Overlay.hide must be called when secondary enters fullscreen');
            assertEqual(overlayView._visible, false);
            assertEqual(mockEnv.popModalCalls, 1, 'Active modal grab must be released immediately');
            assertEqual(overlayView._monitorActors.length, 0, 'Overlay actors must be destroyed');
            assertEqual(bannerView._visible, true, 'Banner must open on primary monitor');
            assertEqual(capsuleInFullscreen, false, 'Capsule remains unaffected by secondary fullscreen');

            // 4. Primary monitor enters fullscreen -> both views suppressed, capsule hides
            fullscreenByMonitor.set(0, true);
            mockDisplay.emit('in-fullscreen-changed');
            assertEqual(overlayView._visible, false);
            assertEqual(bannerView._visible, false);
            assertEqual(capsuleInFullscreen, true, 'Capsule hides when primary monitor enters fullscreen');
            assertDeepEqual(capsuleFullscreenUpdates, [true]);

            // 5. Primary exits fullscreen while secondary stays fullscreen with mode='banner' ->
            //    banner shows on primary monitor and capsule restores
            settings.setValue('break-alert-mode', 'banner');
            fullscreenByMonitor.set(0, false);
            mockDisplay.emit('in-fullscreen-changed');
            assertEqual(bannerView._visible, true);
            assertEqual(overlayView._visible, false);
            assertEqual(capsuleInFullscreen, false);
            assertDeepEqual(capsuleFullscreenUpdates, [true, false]);

            tracker.dispose();
        } finally {
            tracker.dispose();
            if (hadGlobal)
                globalThis.global = prevGlobal;
            else
                delete globalThis.global;
            runtime.cleanup();
        }
    });
});

describe('tools/focus/logic/focusDurationPresetLogic', () => {
    test('defines immutable built-in duration presets (25/5/15, 50/10/20, 90/20/30)', () => {
        assert(Object.isFrozen(DURATION_PRESETS), 'DURATION_PRESETS must be frozen');
        assertEqual(DURATION_PRESETS.length, 3);
        assertDeepEqual(
            DURATION_PRESETS.map(p => [p.id, p.label, p.focusDurationMin, p.shortBreakMin, p.longBreakMin]),
            [
                ['25-5', '25 / 5', 25, 5, 15],
                ['50-10', '50 / 10', 50, 10, 20],
                ['90-20', '90 / 20', 90, 20, 30],
            ]
        );
        for (const preset of DURATION_PRESETS)
            assert(Object.isFrozen(preset), `Preset ${preset.id} must be frozen`);

        assertDeepEqual(getDurationPresetById('50-10'), DURATION_PRESETS[1]);
        assertEqual(getDurationPresetById(CUSTOM_DURATION_PRESET_ID), null);
        assertEqual(getDurationPresetById('unknown'), null);
        assertEqual(getDurationPresetById(null), null);
    });

    test('normalizeDurationPresetValues enforces schema bounds and safe fallbacks', () => {
        assertDeepEqual(normalizeDurationPresetValues(), DEFAULT_DURATION_PRESET_VALUES);
        assertDeepEqual(normalizeDurationPresetValues(null), DEFAULT_DURATION_PRESET_VALUES);

        // Lower and upper boundary clamping
        assertDeepEqual(
            normalizeDurationPresetValues({focusDurationMin: 0, shortBreakMin: -5, longBreakMin: 0}),
            {
                focusDurationMin: DURATION_PRESET_BOUNDS.focusMin,
                shortBreakMin: DURATION_PRESET_BOUNDS.shortBreakMin,
                longBreakMin: DURATION_PRESET_BOUNDS.longBreakMin,
            }
        );
        assertDeepEqual(
            normalizeDurationPresetValues({focusDurationMin: 500, shortBreakMin: 99, longBreakMin: 120}),
            {
                focusDurationMin: DURATION_PRESET_BOUNDS.focusMax,
                shortBreakMin: DURATION_PRESET_BOUNDS.shortBreakMax,
                longBreakMin: DURATION_PRESET_BOUNDS.longBreakMax,
            }
        );

        // Rounding and numeric strings
        assertDeepEqual(
            normalizeDurationPresetValues({focusDurationMin: 39.6, shortBreakMin: '8', longBreakMin: 17.4}),
            {focusDurationMin: 40, shortBreakMin: 8, longBreakMin: 17}
        );

        // Invalid / non-finite / empty / boolean values fall back to defaults
        assertDeepEqual(
            normalizeDurationPresetValues({focusDurationMin: NaN, shortBreakMin: '', longBreakMin: null}),
            DEFAULT_DURATION_PRESET_VALUES
        );
        assertDeepEqual(
            normalizeDurationPresetValues({focusDurationMin: Infinity, shortBreakMin: true, longBreakMin: false}),
            DEFAULT_DURATION_PRESET_VALUES
        );
    });

    test('matchDurationPreset distinguishes built-in presets from custom durations', () => {
        assertEqual(matchDurationPreset({focusDurationMin: 25, shortBreakMin: 5, longBreakMin: 15}), '25-5');
        assertEqual(matchDurationPreset({focusDurationMin: 50, shortBreakMin: 10, longBreakMin: 20}), '50-10');
        assertEqual(matchDurationPreset({focusDurationMin: 90, shortBreakMin: 20, longBreakMin: 30}), '90-20');

        // Any mismatch in focus, short break, or long break yields custom
        assertEqual(
            matchDurationPreset({focusDurationMin: 40, shortBreakMin: 8, longBreakMin: 15}),
            CUSTOM_DURATION_PRESET_ID
        );
        assertEqual(
            matchDurationPreset({focusDurationMin: 25, shortBreakMin: 5, longBreakMin: 20}),
            CUSTOM_DURATION_PRESET_ID
        );
        assertEqual(
            matchDurationPreset({focusDurationMin: 50, shortBreakMin: 15, longBreakMin: 20}),
            CUSTOM_DURATION_PRESET_ID
        );

        // Normalizes fractional values before matching
        assertEqual(
            matchDurationPreset({focusDurationMin: 50.2, shortBreakMin: 9.8, longBreakMin: 20.1}),
            '50-10'
        );
    });

    test('duration preset wiring writes only changed GSettings and toasts without resetting active runs', () => {
        const stored = {
            'focus-duration-min': 25,
            'short-break-min': 5,
            'long-break-min': 15,
        };
        const writes = [];
        const toasts = [];
        const windowConfigs = [];
        let stopCalls = 0;

        const fakeApp = {
            _settings: {
                get_int: key => stored[key],
                set_int: (key, val) => {
                    stored[key] = val;
                    writes.push({key, val});
                },
            },
            _localTimer: {
                stop: () => {
                    stopCalls += 1;
                },
            },
            _window: {
                setDurationConfig: cfg => windowConfigs.push(cfg),
                showToast: msg => toasts.push(msg),
            },
            _currentTimerStatus: FOCUS_STATUS.IDLE,
        };

        // Idle preset switch writes changed keys and shows no active-session toast
        NomonFocusApp.prototype._applyDurationPreset.call(fakeApp, {
            focusDurationMin: 50,
            shortBreakMin: 10,
            longBreakMin: 20,
        });
        assertDeepEqual(writes, [
            {key: 'focus-duration-min', val: 50},
            {key: 'short-break-min', val: 10},
            {key: 'long-break-min', val: 20},
        ]);
        assertEqual(toasts.length, 0);
        assertEqual(stopCalls, 0);
        assertDeepEqual(windowConfigs[0], {focusDurationMin: 50, shortBreakMin: 10, longBreakMin: 20});

        // Running session: only changed keys are written, countdown is not reset, toast is shown
        writes.length = 0;
        fakeApp._currentTimerStatus = FOCUS_STATUS.RUNNING;
        NomonFocusApp.prototype._applyDurationPreset.call(fakeApp, {
            focusDurationMin: 40,
            shortBreakMin: 10,
            longBreakMin: 20,
        });
        assertDeepEqual(writes, [{key: 'focus-duration-min', val: 40}]);
        assertEqual(stopCalls, 0);
        assertEqual(toasts.length, 1);

        // Paused session with unchanged values: no writes, no toast
        writes.length = 0;
        toasts.length = 0;
        fakeApp._currentTimerStatus = FOCUS_STATUS.PAUSED;
        NomonFocusApp.prototype._applyDurationPreset.call(fakeApp, {
            focusDurationMin: 40,
            shortBreakMin: 10,
            longBreakMin: 20,
        });
        assertEqual(writes.length, 0);
        assertEqual(toasts.length, 0);

        // Paused session with changed values: writes and shows toast without resetting
        NomonFocusApp.prototype._applyDurationPreset.call(fakeApp, {
            focusDurationMin: 90,
            shortBreakMin: 20,
            longBreakMin: 30,
        });
        assertEqual(writes.length, 3);
        assertEqual(stopCalls, 0);
        assertEqual(toasts.length, 1);
    });

    test('duration preset architecture, accessibility, keyboard guard, and prefs contracts hold', async () => {
        const logicSrc = await readTextFile('tools/focus/logic/focusDurationPresetLogic.js');
        assert(!logicSrc.includes('gi://'), 'focusDurationPresetLogic.js must have zero gi:// imports');

        const winSrc = await readTextFile('tools/focus/ui/focusWindow.js');
        assert(winSrc.includes('DURATION_PRESETS'), 'focusWindow.js must render built-in duration presets');
        assert(winSrc.includes('new Gtk.SpinButton'), 'focusWindow.js must use Gtk.SpinButton in Custom popover');
        assert(winSrc.includes('focus instanceof Gtk.SpinButton'), 'isTextInputFocused must guard Gtk.SpinButton');
        assert(winSrc.includes('setDurationConfig('), 'focusWindow.js must expose setDurationConfig');

        const appSrc = await readTextFile('tools/focus.js');
        assert(appSrc.includes('onApplyDurations:'), 'tools/focus.js must wire onApplyDurations');
        assert(appSrc.includes('setDurationConfig('), 'tools/focus.js must sync duration config to window');
        assert(appSrc.includes('window.isDurationPopoverOpen()'), 'tools/focus.js must guard shortcuts for duration popover');

        const prefsSrc = await readTextFile('tools/manager/ui/settings/focusSettingsPage.js');
        assert(prefsSrc.includes('Quick Presets'), 'focusSettingsPage.js must add Quick Presets row');
        assert(prefsSrc.includes('syncPresetHighlights'), 'focusSettingsPage.js must sync active preset state');
    });
});

describe('extensions/focus/logic/dailyGoalLogic & FocusDailyGoalService', () => {
    test('computeDailyGoalProgress handles disabled, partial, exact, exceeded, and invalid inputs', () => {
        // Disabled (goal = 0)
        assertDeepEqual(computeDailyGoalProgress(0, 0), {
            completed: 0,
            target: 0,
            ratio: 0,
            reached: false,
            remaining: 0,
            enabled: false,
        });
        assertDeepEqual(computeDailyGoalProgress(5, 0), {
            completed: 5,
            target: 0,
            ratio: 0,
            reached: false,
            remaining: 0,
            enabled: false,
        });

        // Partial progress
        assertDeepEqual(computeDailyGoalProgress(0, 4), {
            completed: 0,
            target: 4,
            ratio: 0,
            reached: false,
            remaining: 4,
            enabled: true,
        });
        assertDeepEqual(computeDailyGoalProgress(2, 4), {
            completed: 2,
            target: 4,
            ratio: 0.5,
            reached: false,
            remaining: 2,
            enabled: true,
        });

        // Exact completion
        assertDeepEqual(computeDailyGoalProgress(4, 4), {
            completed: 4,
            target: 4,
            ratio: 1,
            reached: true,
            remaining: 0,
            enabled: true,
        });

        // Exceeded goal (ratio capped at 1, remaining at 0)
        assertDeepEqual(computeDailyGoalProgress(7, 4), {
            completed: 7,
            target: 4,
            ratio: 1,
            reached: true,
            remaining: 0,
            enabled: true,
        });

        // Negative, NaN, Infinity, null, undefined, and fractional inputs
        assertDeepEqual(computeDailyGoalProgress(-3, 4), {
            completed: 0,
            target: 4,
            ratio: 0,
            reached: false,
            remaining: 4,
            enabled: true,
        });
        assertDeepEqual(computeDailyGoalProgress(2, -4), {
            completed: 2,
            target: 0,
            ratio: 0,
            reached: false,
            remaining: 0,
            enabled: false,
        });
        assertDeepEqual(computeDailyGoalProgress(NaN, NaN), {
            completed: 0,
            target: 0,
            ratio: 0,
            reached: false,
            remaining: 0,
            enabled: false,
        });
        assertDeepEqual(computeDailyGoalProgress(Infinity, -Infinity), {
            completed: 0,
            target: 0,
            ratio: 0,
            reached: false,
            remaining: 0,
            enabled: false,
        });
        assertDeepEqual(computeDailyGoalProgress(null, undefined), {
            completed: 0,
            target: 0,
            ratio: 0,
            reached: false,
            remaining: 0,
            enabled: false,
        });
        assertDeepEqual(computeDailyGoalProgress(2.9, 4.7), {
            completed: 2,
            target: 4,
            ratio: 0.5,
            reached: false,
            remaining: 2,
            enabled: true,
        });
    });

    test('clampDailyGoalSessions and formatDailyGoalCount enforce bounds and labels', () => {
        assertEqual(DAILY_GOAL_MIN, 0);
        assertEqual(DAILY_GOAL_MAX, 24);
        assertEqual(DEFAULT_DAILY_GOAL_SESSIONS, 4);

        assertEqual(clampDailyGoalSessions(0), 0);
        assertEqual(clampDailyGoalSessions(24), 24);
        assertEqual(clampDailyGoalSessions(-5), 0);
        assertEqual(clampDailyGoalSessions(99), 24);
        assertEqual(clampDailyGoalSessions(5.6), 6);
        assertEqual(clampDailyGoalSessions(NaN), 4);
        assertEqual(clampDailyGoalSessions('4'), 4);
        assertEqual(clampDailyGoalSessions(null, 0), 0);

        assertEqual(formatDailyGoalCount(computeDailyGoalProgress(0, 0)), 'Off');
        assertEqual(formatDailyGoalCount(computeDailyGoalProgress(1, 1)), '1 / 1 session');
        assertEqual(formatDailyGoalCount(computeDailyGoalProgress(3, 4)), '3 / 4 sessions');
        assertEqual(formatDailyGoalCount(computeDailyGoalProgress(6, 4)), '6 / 4 sessions');
    });

    test('shouldNotifyDailyGoalReached enforces once-per-day and threshold-crossing rules', () => {
        const day1 = '2026-12-30';
        const day2 = '2026-12-31';

        // Below goal -> false
        assertEqual(shouldNotifyDailyGoalReached({
            todaySessions: 3,
            previousTodaySessions: 2,
            goalSessions: 4,
            todayDateKey: day1,
            lastNotifiedDateKey: null,
        }), false);

        // Exact goal reached -> true
        assertEqual(shouldNotifyDailyGoalReached({
            todaySessions: 4,
            previousTodaySessions: 3,
            goalSessions: 4,
            todayDateKey: day1,
            lastNotifiedDateKey: null,
        }), true);

        // Additional session on same day -> false
        assertEqual(shouldNotifyDailyGoalReached({
            todaySessions: 5,
            previousTodaySessions: 4,
            goalSessions: 4,
            todayDateKey: day1,
            lastNotifiedDateKey: day1,
        }), false);

        // Goal raised on same day after already notified -> still false
        assertEqual(shouldNotifyDailyGoalReached({
            todaySessions: 6,
            previousTodaySessions: 5,
            goalSessions: 6,
            todayDateKey: day1,
            lastNotifiedDateKey: day1,
        }), false);

        // Threshold already crossed before this session (e.g. after restart) -> false
        assertEqual(shouldNotifyDailyGoalReached({
            todaySessions: 5,
            previousTodaySessions: 4,
            goalSessions: 4,
            todayDateKey: day1,
            lastNotifiedDateKey: null,
        }), false);

        // Disabled goal -> false
        assertEqual(shouldNotifyDailyGoalReached({
            todaySessions: 4,
            previousTodaySessions: 3,
            goalSessions: 0,
            todayDateKey: day1,
            lastNotifiedDateKey: null,
        }), false);

        // Missing date key -> false
        assertEqual(shouldNotifyDailyGoalReached({
            todaySessions: 4,
            previousTodaySessions: 3,
            goalSessions: 4,
            todayDateKey: '',
            lastNotifiedDateKey: null,
        }), false);

        // Next calendar day rollover -> true
        assertEqual(shouldNotifyDailyGoalReached({
            todaySessions: 4,
            previousTodaySessions: 3,
            goalSessions: 4,
            todayDateKey: day2,
            lastNotifiedDateKey: day1,
        }), true);
    });

    test('FocusDailyGoalService notifies once per day, ignores setting toggles, and cleans up signals', () => {
        const tracker = new ResourceTracker();
        const handlers = new Map();
        let nextId = 1;
        let goalValue = 2;

        const mockSettings = {
            get_int: key => (key === 'daily-goal-sessions' ? goalValue : 0),
            connect: (sig, cb) => {
                const id = nextId++;
                handlers.set(id, {sig, cb});
                return id;
            },
            disconnect: id => {
                handlers.delete(id);
            },
            emit: sig => {
                for (const entry of [...handlers.values()]) {
                    if (entry.sig === sig)
                        entry.cb();
                }
            },
        };

        const alerts = [];
        const service = new FocusDailyGoalService(tracker, mockSettings, {
            onGoalReached: payload => alerts.push(payload),
        });

        assertEqual(handlers.size, 1);
        assertEqual(service.getGoalSessions(), 2);

        // First session (1/2) -> no alert
        assertEqual(service.handleFocusSessionCompleted({
            todaySessions: 1,
            todayDateKey: '2026-12-30',
        }), false);
        assertEqual(alerts.length, 0);

        // Second session (2/2) -> triggers once
        assertEqual(service.handleFocusSessionCompleted({
            todaySessions: 2,
            todayDateKey: '2026-12-30',
        }), true);
        assertEqual(alerts.length, 1);
        assertEqual(alerts[0].progress.completed, 2);
        assertEqual(alerts[0].progress.target, 2);
        assertEqual(service.getLastNotifiedDateKey(), '2026-12-30');

        // Third session (3/2) -> no duplicate
        assertEqual(service.handleFocusSessionCompleted({
            todaySessions: 3,
            todayDateKey: '2026-12-30',
        }), false);
        assertEqual(alerts.length, 1);

        // Toggling setting on same day does not trigger notification
        goalValue = 0;
        mockSettings.emit('changed::daily-goal-sessions');
        assertEqual(service.getGoalSessions(), 0);
        assertEqual(alerts.length, 1);

        goalValue = 4;
        mockSettings.emit('changed::daily-goal-sessions');
        assertEqual(service.getGoalSessions(), 4);
        assertEqual(alerts.length, 1);

        // Reaching new higher goal on the same day still does not duplicate
        assertEqual(service.handleFocusSessionCompleted({
            todaySessions: 4,
            todayDateKey: '2026-12-30',
        }), false);
        assertEqual(alerts.length, 1);

        // Next day triggers once again
        assertEqual(service.handleFocusSessionCompleted({
            todaySessions: 4,
            previousTodaySessions: 3,
            todayDateKey: '2026-12-31',
        }), true);
        assertEqual(alerts.length, 2);

        // Disposal disconnects all settings signals and blocks subsequent calls
        tracker.dispose();
        assertEqual(handlers.size, 0);
        assertEqual(service.handleFocusSessionCompleted({
            todaySessions: 4,
            previousTodaySessions: 3,
            todayDateKey: '2027-01-01',
        }), false);
        assertEqual(alerts.length, 2);
    });

    test('daily goal schema, prefs, UI, and extension wiring contracts hold', async () => {
        const [schemaSrc, logicSrc, prefsSrc, winSrc, appSrc, extSrc, feedbackSrc] = await Promise.all([
            readTextFile('extensions/focus/schemas/org.gnome.shell.extensions.nomon-focus.gschema.xml'),
            readTextFile('extensions/focus/logic/dailyGoalLogic.js'),
            readTextFile('tools/manager/ui/settings/focusSettingsPage.js'),
            readTextFile('tools/focus/ui/focusWindow.js'),
            readTextFile('tools/focus.js'),
            readTextFile('extensions/focus/extension.js'),
            readTextFile('extensions/focus/services/focusFeedbackService.js'),
        ]);

        assert(schemaSrc.includes('name="daily-goal-sessions" type="i"'), 'Schema must define daily-goal-sessions int key');
        assert(schemaSrc.includes('<range min="0" max="24"/>'), 'Schema must clamp daily-goal-sessions to 0..24');
        assert(!logicSrc.includes('gi://'), 'dailyGoalLogic.js must have zero gi:// imports');

        assert(prefsSrc.includes("'daily-goal-sessions'"), 'prefs.js must bind and reset daily-goal-sessions');
        assert(winSrc.includes('new Gtk.ProgressBar'), 'focusWindow.js must render Gtk.ProgressBar for daily goal');
        assert(winSrc.includes('setDailyGoalSessions('), 'focusWindow.js must expose setDailyGoalSessions');
        assert(winSrc.includes('onSetDailyGoal'), 'focusWindow.js must emit onSetDailyGoal callback');

        assert(appSrc.includes('changed::daily-goal-sessions'), 'tools/focus.js must watch daily-goal-sessions');
        assert(appSrc.includes('onSetDailyGoal:'), 'tools/focus.js must wire onSetDailyGoal');

        assert(extSrc.includes('FocusDailyGoalService'), 'extension.js must wire FocusDailyGoalService');
        assert(feedbackSrc.includes('notifyDailyGoalReached('), 'focusFeedbackService.js must expose notifyDailyGoalReached');
    });
});

describe('Focus UX Harmony, Persistent Custom Tags & Break Notification Coordination', () => {
    test('focusTagLogic and FocusTagStoreService persist custom tags asynchronously with owner-only permissions', async () => {
        assertEqual(isDefaultFocusTag('Deep Work'), true);
        assertEqual(isDefaultFocusTag('deep work'), true);
        assertEqual(isDefaultFocusTag('Research'), false);

        const normalized = normalizeCustomTags([
            'Deep Work',
            '  Research\u0007  ',
            'research',
            'Writing',
            '',
            null,
            'A'.repeat(50),
        ]);
        assertDeepEqual(normalized, ['Research', 'Writing', 'A'.repeat(32)]);
        assertDeepEqual(deserializeCustomTags(serializeCustomTags(normalized)), normalized);
        assertDeepEqual(deserializeCustomTags('{"tags": ["Alpha", "Coding", "alpha"]}'), ['Alpha']);
        assertDeepEqual(deserializeCustomTags('not-json'), []);
        assert(DEFAULT_FOCUS_TAGS.includes('Deep Work'));

        const tmpRoot = GLib.dir_make_tmp('nomon-focus-tags-XXXXXX');
        const storeDir = GLib.build_filenamev([tmpRoot, 'nomon-focus']);
        const tracker = new ResourceTracker();
        try {
            const store = new FocusTagStoreService(tracker, {baseDir: storeDir});
            assertEqual(store.path, GLib.build_filenamev([storeDir, 'tags.json']));
            assertDeepEqual(await store.loadTags(), []);

            const saved = await store.saveTags(['Research', 'Deep Work', 'Writing', 'research']);
            assertDeepEqual(saved, ['Research', 'Writing']);

            const reloaded = await store.loadTags();
            assertDeepEqual(reloaded, ['Research', 'Writing']);

            // Verify 0o700 directory mode and owner-only file mode
            const dirInfo = Gio.File.new_for_path(storeDir).query_info(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            assertEqual(dirInfo.get_attribute_uint32('unix::mode') & 0o777, 0o700);

            const fileInfo = Gio.File.new_for_path(store.path).query_info(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            assertEqual(fileInfo.get_attribute_uint32('unix::mode') & 0o077, 0);

            // Corrupt JSON falls back cleanly to []
            GLib.file_set_contents(store.path, '{bad-json');
            assertDeepEqual(await store.loadTags(), []);

            // Symlinked directory is refused safely
            const linkDir = GLib.build_filenamev([tmpRoot, 'symlink-focus']);
            Gio.File.new_for_path(linkDir).make_symbolic_link(storeDir, null);
            const symlinkStore = new FocusTagStoreService(tracker, {baseDir: linkDir});
            assertDeepEqual(await symlinkStore.loadTags(), []);
        } finally {
            tracker.dispose();
            try {
                for (const rel of ['nomon-focus/tags.json', 'nomon-focus', 'symlink-focus']) {
                    const f = Gio.File.new_for_path(GLib.build_filenamev([tmpRoot, rel]));
                    if (f.query_exists(null))
                        f.delete(null);
                }
                Gio.File.new_for_path(tmpRoot).delete(null);
            } catch {
                // Best-effort temp cleanup
            }
        }
    });

    test('FocusBreakAlertService and FocusFeedbackService coordinate break banner visibility with desktop notifications', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-focus-feedback-XXXXXX');
        const runtime = await loadBreakAlertRuntimeModules();
        const tracker = new ResourceTracker();
        try {
            const feedbackSrc = await readTextFile('extensions/focus/services/focusFeedbackService.js');
            const timerLogicPath = GLib.build_filenamev([
                GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])),
                'shared',
                'focusTimerLogic.js',
            ]);
            const mockMainPath = GLib.build_filenamev([tmpDir, 'mockMain.js']);
            const patchedFeedbackPath = GLib.build_filenamev([tmpDir, 'focusFeedbackService.js']);

            GLib.file_set_contents(mockMainPath, `
export const notifications = [];
export function notify(title, body) {
    notifications.push({title, body});
}
`);
            const patchedSrc = feedbackSrc
                .replace(
                    "import * as Main from 'resource:///org/gnome/shell/ui/main.js';",
                    `import * as Main from 'file://${mockMainPath}';`
                )
                .replace(
                    "from '../lib/shared/focusTimerLogic.js'",
                    `from 'file://${timerLogicPath}'`
                );
            GLib.file_set_contents(patchedFeedbackPath, patchedSrc);

            const [mockMain, feedbackMod] = await Promise.all([
                import(`file://${mockMainPath}`),
                import(`file://${patchedFeedbackPath}`),
            ]);

            const soundCalls = [];
            const prevGlobalDisplay = globalThis.global;
            globalThis.global = {
                display: {
                    get_sound_player: () => ({
                        play_from_theme: (name, desc) => soundCalls.push({name, desc}),
                    }),
                },
            };

            try {
                class CoordMockSettings extends runtime.MockSignalSource {
                    constructor(initial = {}) {
                        super();
                        this._values = {...initial};
                    }

                    get_string(key) {
                        return this._values[key];
                    }

                    get_boolean(key) {
                        return Boolean(this._values[key]);
                    }

                    setValue(key, value) {
                        this._values[key] = value;
                        this.emit(`changed::${key}`);
                    }
                }

                const settings = new CoordMockSettings({
                    'break-alert-mode': 'banner',
                    'sound-enabled': true,
                    'notifications-enabled': true,
                });
                const breakAlertService = new runtime.FocusBreakAlertService(tracker, settings, {});
                const feedbackService = new feedbackMod.FocusFeedbackService(settings);

                // 1. Focus ends with default 'banner' visible -> suppress Main.notify, still play sound
                const focusDoneInfo = {
                    finishedPhase: FOCUS_PHASES.FOCUS,
                    nextPhase: FOCUS_PHASES.SHORT_BREAK,
                    state: {phase: FOCUS_PHASES.SHORT_BREAK, status: FOCUS_STATUS.IDLE, remainingSec: 300},
                };
                const bannerPres = breakAlertService.onPhaseFinished(focusDoneInfo);
                assertEqual(bannerPres.visible, true);
                assertEqual(bannerPres.mode, 'banner');
                feedbackService.notifyPhaseFinished(focusDoneInfo, {
                    locked: false,
                    suppressNotification: Boolean(bannerPres?.visible),
                });
                assertEqual(mockMain.notifications.length, 0, 'Visible break banner suppresses duplicate Main.notify');
                assertEqual(soundCalls.length, 1, 'Completion sound still plays when break banner is visible');

                // 2. Break ends -> break alert not shown -> Main.notify fires
                const breakDoneInfo = {
                    finishedPhase: FOCUS_PHASES.SHORT_BREAK,
                    nextPhase: FOCUS_PHASES.FOCUS,
                    state: {phase: FOCUS_PHASES.FOCUS, status: FOCUS_STATUS.IDLE, remainingSec: 1500},
                };
                const breakEndPres = breakAlertService.onPhaseFinished(breakDoneInfo);
                assertEqual(breakEndPres.visible, false);
                feedbackService.notifyPhaseFinished(breakDoneInfo, {
                    locked: false,
                    suppressNotification: Boolean(breakEndPres?.visible),
                });
                assertEqual(mockMain.notifications.length, 1, 'Break completion sends Main.notify');

                // 3. Fullscreen suppresses banner -> Main.notify fires as fallback
                breakAlertService.updateFullscreen(true);
                const fsPres = breakAlertService.onPhaseFinished(focusDoneInfo);
                assertEqual(fsPres.visible, false);
                assertEqual(fsPres.suppressedReason, 'fullscreen');
                feedbackService.notifyPhaseFinished(focusDoneInfo, {
                    locked: false,
                    suppressNotification: Boolean(fsPres?.visible),
                });
                assertEqual(mockMain.notifications.length, 2, 'Fullscreen suppression falls back to Main.notify');

                // 4. 'none' mode -> break alert disabled -> Main.notify fires
                breakAlertService.updateFullscreen(false);
                settings.setValue('break-alert-mode', 'none');
                const nonePres = breakAlertService.onPhaseFinished(focusDoneInfo);
                assertEqual(nonePres.visible, false);
                feedbackService.notifyPhaseFinished(focusDoneInfo, {
                    locked: false,
                    suppressNotification: Boolean(nonePres?.visible),
                });
                assertEqual(mockMain.notifications.length, 3, 'None mode still sends Main.notify');

                // 5. Missing nomon-focus companion app notification
                feedbackService.notifyAppUnavailable();
                assertEqual(mockMain.notifications.length, 4);
                assert(
                    mockMain.notifications[3].body.includes('nomon-focus'),
                    'Missing app notification must mention nomon-focus'
                );
            } finally {
                globalThis.global = prevGlobalDisplay;
            }
        } finally {
            tracker.dispose();
            runtime.cleanup();
            try {
                for (const name of ['mockMain.js', 'focusFeedbackService.js']) {
                    const f = Gio.File.new_for_path(GLib.build_filenamev([tmpDir, name]));
                    if (f.query_exists(null))
                        f.delete(null);
                }
                Gio.File.new_for_path(tmpDir).delete(null);
            } catch {
                // Best-effort temp cleanup
            }
        }
    });

    test('shouldShowShellSetupControls and Focus UI/app/extension UX harmony contracts hold', async () => {
        assertEqual(shouldShowShellSetupControls({shellConnected: true, hasSettings: true}), true);
        assertEqual(shouldShowShellSetupControls({shellConnected: false, hasSettings: true}), false);
        assertEqual(shouldShowShellSetupControls({shellConnected: true, hasSettings: false}), false);
        assertEqual(shouldShowShellSetupControls({shellConnected: false, hasSettings: false}), false);

        const [appSrc, winSrc, setupSrc, extSrc] = await Promise.all([
            readTextFile('tools/focus.js'),
            readTextFile('tools/focus/ui/focusWindow.js'),
            readTextFile('tools/focus/ui/focusSetupDialog.js'),
            readTextFile('extensions/focus/extension.js'),
        ]);

        // Part A: Adw.ViewSwitcher, app icon registration, Escape non-closing, safe D-Bus handoff, error toasts, tag store
        assert(winSrc.includes('new Adw.ViewSwitcher('), 'focusWindow.js must use Adw.ViewSwitcher');
        assert(!winSrc.includes("label: '|'"), 'focusWindow.js must remove custom |-separated header nav');
        assert(winSrc.includes('_registerAppIcon()'), 'focusWindow.js must register app icon');
        assert(winSrc.includes('Gtk.Window.set_default_icon_name('), 'focusWindow.js must set default window icon');
        assert(winSrc.includes('setSyncStatus('), 'focusWindow.js must expose setSyncStatus indicator');
        assert(winSrc.includes('setHandoffBannerVisible('), 'focusWindow.js must expose D-Bus handoff Adw.Banner');
        assert(winSrc.includes('new Adw.Banner('), 'focusWindow.js must use Adw.Banner');

        assert(!appSrc.includes('window.close();\n                return true;'), 'Escape must not close window');
        assert(appSrc.includes("window.getActiveTab?.() === 'stats'"), 'Escape must return from Statistics to Timer');
        assert(appSrc.includes('_runDbusAction('), 'tools/focus.js must route D-Bus calls through error helper');
        assert(appSrc.includes('_holdingLocalTimer'), 'tools/focus.js must hold local timer on D-Bus connect');
        assert(appSrc.includes('FocusTagStoreService'), 'tools/focus.js must wire FocusTagStoreService');

        // Part B: Inline first-run banner (no auto modal), Shell-aware setup dialog, extension coordination
        assert(winSrc.includes('setFirstRunBannerVisible('), 'focusWindow.js must expose inline first-run banner');
        assert(
            !appSrc.includes('this._tracker.idle(() => {\n                this.openSetupWizard();'),
            'tools/focus.js must not auto-open blocking setup modal on first launch'
        );
        assert(setupSrc.includes('shouldShowShellSetupControls('), 'focusSetupDialog.js must hide Shell-only controls when disconnected');
        assert(extSrc.includes('suppressNotification'), 'extension.js must pass suppressNotification to feedbackService');
        assert(extSrc.includes('notifyAppUnavailable()'), 'extension.js must notify when nomon-focus fails to launch');
    });

    test('resolveFocusShortcutAction and shouldConfirmWindowClose guard Escape, Space, and active local close', () => {
        // Bare Escape dismisses overlays in strict priority order
        assertDeepEqual(
            resolveFocusShortcutAction({
                key: 'escape',
                durationPopoverOpen: true,
                tagPopoverOpen: true,
                mainMenuOpen: true,
                dropdownOpen: true,
                suggestionVisible: true,
                activeTab: 'stats',
            }),
            {action: SHORTCUT_ACTIONS.DISMISS_DURATION_POPOVER, handled: true}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({
                key: 'escape',
                tagPopoverOpen: true,
                mainMenuOpen: true,
            }),
            {action: SHORTCUT_ACTIONS.DISMISS_TAG_POPOVER, handled: true}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({
                key: 'escape',
                mainMenuOpen: true,
                dropdownOpen: true,
            }),
            {action: SHORTCUT_ACTIONS.DISMISS_MAIN_MENU, handled: true}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({
                key: 'escape',
                dropdownOpen: true,
                suggestionVisible: true,
            }),
            {action: SHORTCUT_ACTIONS.DISMISS_DROPDOWN, handled: true}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({
                key: 'escape',
                suggestionVisible: true,
                activeTab: 'stats',
            }),
            {action: SHORTCUT_ACTIONS.DISMISS_SUGGESTION, handled: true}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({
                key: 'escape',
                activeTab: 'stats',
            }),
            {action: SHORTCUT_ACTIONS.SWITCH_TO_TIMER_TAB, handled: true}
        );

        // Bare Escape with nothing open on Timer tab never closes window (running, paused, or idle)
        for (const status of [FOCUS_STATUS.RUNNING, FOCUS_STATUS.PAUSED, FOCUS_STATUS.IDLE]) {
            assertDeepEqual(
                resolveFocusShortcutAction({key: 'escape', activeTab: 'timer', timerStatus: status}),
                {action: SHORTCUT_ACTIONS.NONE, handled: false}
            );
        }

        // Bare Space only toggles timer on Timer tab when no popover/menu/dropdown is open and focus is not interactive
        assertDeepEqual(
            resolveFocusShortcutAction({key: 'space', activeTab: 'timer', interactiveControlFocused: false}),
            {action: SHORTCUT_ACTIONS.TOGGLE_TIMER, handled: true}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({key: 'space', activeTab: 'stats', interactiveControlFocused: false}),
            {action: SHORTCUT_ACTIONS.NONE, handled: false}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({key: 'space', activeTab: 'timer', interactiveControlFocused: true}),
            {action: SHORTCUT_ACTIONS.NONE, handled: false}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({key: 'space', activeTab: 'timer', mainMenuOpen: true}),
            {action: SHORTCUT_ACTIONS.NONE, handled: false}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({key: 'space', activeTab: 'timer', dropdownOpen: true}),
            {action: SHORTCUT_ACTIONS.NONE, handled: false}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({key: 'space', activeTab: 'timer', hasModifiers: true}),
            {action: SHORTCUT_ACTIONS.NONE, handled: false}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({key: 'escape', setupDialogOpen: true, tagPopoverOpen: true}),
            {action: SHORTCUT_ACTIONS.NONE, handled: false}
        );
        assertDeepEqual(
            resolveFocusShortcutAction({key: 'escape', closeConfirmOpen: true, tagPopoverOpen: true}),
            {action: SHORTCUT_ACTIONS.NONE, handled: false}
        );

        // Close confirmation only when local timer is running or paused and not backed by Shell D-Bus
        assertEqual(shouldConfirmWindowClose({usingDbus: false, timerStatus: FOCUS_STATUS.RUNNING}), true);
        assertEqual(shouldConfirmWindowClose({usingDbus: false, timerStatus: FOCUS_STATUS.PAUSED}), true);
        assertEqual(shouldConfirmWindowClose({usingDbus: false, timerStatus: FOCUS_STATUS.IDLE}), false);
        assertEqual(shouldConfirmWindowClose({usingDbus: true, timerStatus: FOCUS_STATUS.RUNNING}), false);
        assertEqual(shouldConfirmWindowClose({usingDbus: true, timerStatus: FOCUS_STATUS.PAUSED}), false);
    });

    test('focusTagLogic and FocusTagStoreService persist hidden legacy tags and prevent reappearance on updateSessions', async () => {
        const serialized = serializeTagStoreState({
            tags: ['Project A', 'Deep Work', 'Project B'],
            hiddenTags: ['Old Legacy', 'project a', 'Coding', 'old legacy'],
        });
        const parsed = deserializeTagStoreState(serialized);
        assertDeepEqual(parsed, {
            tags: ['Project A', 'Project B'],
            hiddenTags: ['Old Legacy'],
        });
        assertDeepEqual(deserializeCustomTags(serialized), ['Project A', 'Project B']);

        // mergeSessionTags ignores hidden legacy tags case-insensitively and adds unseen tags
        const merged = mergeSessionTags(
            [...DEFAULT_FOCUS_TAGS, 'Project A'],
            ['Old Legacy', 'old legacy', 'New Session Tag', 'Project A'],
            ['Old Legacy']
        );
        assertEqual(merged.changed, true);
        assert(merged.tags.includes('New Session Tag'));
        assert(!merged.tags.includes('Old Legacy'));

        const noChange = mergeSessionTags(
            [...DEFAULT_FOCUS_TAGS],
            ['Old Legacy'],
            ['old legacy']
        );
        assertEqual(noChange.changed, false);
        assertDeepEqual(noChange.tags, [...DEFAULT_FOCUS_TAGS]);

        // FocusTagStoreService round-trips tags + hiddenTags with 0o700 dir and 0o600 file
        const tmpRoot = GLib.dir_make_tmp('nomon-focus-tagstate-XXXXXX');
        const storeDir = GLib.build_filenamev([tmpRoot, 'nomon-focus']);
        const tracker = new ResourceTracker();
        try {
            const store = new FocusTagStoreService(tracker, {baseDir: storeDir});
            const saved = await store.saveTagState({
                tags: ['Architecture', 'Deep Work'],
                hiddenTags: ['Legacy Sprint'],
            });
            assertDeepEqual(saved, {
                tags: ['Architecture'],
                hiddenTags: ['Legacy Sprint'],
            });
            const reloaded = await store.loadTagState();
            assertDeepEqual(reloaded, {
                tags: ['Architecture'],
                hiddenTags: ['Legacy Sprint'],
            });
        } finally {
            tracker.dispose();
            try {
                for (const rel of ['nomon-focus/tags.json', 'nomon-focus']) {
                    const f = Gio.File.new_for_path(GLib.build_filenamev([tmpRoot, rel]));
                    if (f.query_exists(null))
                        f.delete(null);
                }
                Gio.File.new_for_path(tmpRoot).delete(null);
            } catch {
                // Best-effort temp cleanup
            }
        }
    });

    test('Part A & Part B wiring contracts hold across extension and standalone Focus app', async () => {
        const [timerSvcSrc, extSrc, appSrc, winSrc, shortcutLogicSrc] = await Promise.all([
            readTextFile('extensions/focus/services/focusTimerService.js'),
            readTextFile('extensions/focus/extension.js'),
            readTextFile('tools/focus.js'),
            readTextFile('tools/focus/ui/focusWindow.js'),
            readTextFile('tools/focus/logic/focusShortcutLogic.js'),
        ]);

        assert(!shortcutLogicSrc.includes('gi://'), 'focusShortcutLogic.js must have zero gi:// imports');
        assert(timerSvcSrc.includes('FOCUS_TIMER_SETTINGS_KEYS'), 'FocusTimerService must use FOCUS_TIMER_SETTINGS_KEYS');
        assert(timerSvcSrc.includes('readFocusTimerConfig('), 'FocusTimerService must use shared readFocusTimerConfig');
        assert(extSrc.includes('onSkipBreak: () => timerService.setPhase(FOCUS_PHASES.FOCUS)'),
            'extension.js break alert skipBreak must switch cleanly to FOCUS without auto-start conflicts');

        assert(appSrc.includes('FOCUS_TIMER_SETTINGS_KEYS'), 'tools/focus.js must watch all 7 timer GSettings keys');
        assert(appSrc.includes('readFocusTimerConfig('), 'tools/focus.js must use shared readFocusTimerConfig');
        assert(appSrc.includes('resolveFocusShortcutAction('), 'tools/focus.js must use pure shortcut decision helper');
        assert(appSrc.includes("close-request"), 'tools/focus.js must handle close-request confirmation');
        assert(appSrc.includes('shouldConfirmWindowClose('), 'tools/focus.js must check shouldConfirmWindowClose');
        assert(appSrc.includes('_persistTagState('), 'tools/focus.js must persist tags on set/remove/change');

        for (const widgetClass of [
            'Gtk.Button',
            'Gtk.MenuButton',
            'Gtk.DropDown',
            'Gtk.ToggleButton',
            'Gtk.Switch',
            'Gtk.CheckButton',
        ]) {
            assert(winSrc.includes(widgetClass), `focusWindow.js must guard ${widgetClass} for bare Space`);
        }
        assert(winSrc.includes('Adw.AlertDialog'), 'focusWindow.js must use Adw.AlertDialog for close confirmation');
        assert(winSrc.includes('mergeSessionTags('), 'focusWindow.js updateSessions must use mergeSessionTags');
    });

    test('FocusCapsuleView and FocusBreakBannerView cap primaryMonitor scale via resolveMonitorScaleFactor', async () => {
        const [capsuleSrc, bannerSrc] = await Promise.all([
            readTextFile('extensions/focus/ui/focusCapsuleView.js'),
            readTextFile('extensions/focus/ui/focusBreakBannerView.js'),
        ]);

        for (const [label, src] of [
            ['focusCapsuleView.js', capsuleSrc],
            ['focusBreakBannerView.js', bannerSrc],
        ]) {
            assert(
                src.includes("import {getStageScaleFactor, resolveMonitorScaleFactor} from '../lib/shared/popupModal.js';"),
                `${label} must import getStageScaleFactor and resolveMonitorScaleFactor from ../lib/shared/popupModal.js`
            );
            assert(
                src.includes('monitor: Main.layoutManager?.primaryMonitor ?? null') &&
                src.includes('stageScaleFactor: getStageScaleFactor(St, globalThis.global?.stage ?? null)'),
                `${label}._getScaleFactor() must cap Main.layoutManager.primaryMonitor against stageScaleFactor`
            );
        }

        // Verify 100% primary monitor alongside 200% secondary monitor keeps scale 1
        const primaryMonitor = {x: 0, y: 0, width: 1920, height: 1080, geometry_scale: 1};
        const cappedScale = resolveMonitorScaleFactor({
            monitor: primaryMonitor,
            stageScaleFactor: 2,
        });
        assertEqual(cappedScale, 1);

        const posCapped = computeCapsulePosition({
            mode: FOCUS_PRESENTATION_MODES.STANDALONE,
            monitor: primaryMonitor,
            anchor: null,
            capsuleWidth: 128,
            capsuleHeight: 32,
            topMargin: 6,
            panelHeight: 32,
            scaleFactor: cappedScale,
        });
        const pos1x = computeCapsulePosition({
            mode: FOCUS_PRESENTATION_MODES.STANDALONE,
            monitor: primaryMonitor,
            anchor: null,
            capsuleWidth: 128,
            capsuleHeight: 32,
            topMargin: 6,
            panelHeight: 32,
            scaleFactor: 1,
        });
        assertDeepEqual(posCapped, pos1x, 'Focus capsule on 100% primary monitor must position at 1x scale');

        assertEqual(
            resolveCompanionCapsuleHeight({
                mode: FOCUS_PRESENTATION_MODES.COMPANION,
                anchor: {x: 800, y: 6, width: 200, height: 32},
                scaleFactor: cappedScale,
            }),
            resolveCompanionCapsuleHeight({
                mode: FOCUS_PRESENTATION_MODES.COMPANION,
                anchor: {x: 800, y: 6, width: 200, height: 32},
                scaleFactor: 1,
            }),
            'Companion capsule height on 100% primary monitor must not double-scale'
        );
    });
});
