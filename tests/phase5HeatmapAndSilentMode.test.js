/**
 * tests/phase5HeatmapAndSilentMode.test.js
 *
 * Unit and contract tests for Phase 5:
 * - Nomon Focus pure `computeHeatmapGrid()`, obsidian heatmap palette, Cairo
 *   heatmap widget, tag selector/pills, and tag filter dropdown.
 * - Nomon Salah opt-in Silent Prayer Mode schema defaults, pure state machine,
 *   async service behavior, notification integration (`audio-volume-muted-symbolic`
 *   + "Unmute Now" action), extension wiring, and manager settings bindings.
 */

import GLib from 'gi://GLib';

import {describe, test, assert, assertEqual} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {computeHeatmapGrid} from '../shared/focusSessionsLogic.js';
import {getHeatmapPalette} from '../tools/focus/logic/focusThemeLogic.js';
import {buildFocusAppCss} from '../tools/focus/ui/styles.js';
import {
    DEFAULT_SILENT_MODE_DURATION_MINUTES,
    MAX_SILENT_MODE_DURATION_MINUTES,
    MIN_SILENT_MODE_DURATION_MINUTES,
    activateSilentMode,
    clampSilentModeDurationMinutes,
    createSilentModeState,
    getRemainingSeconds,
    markManualUnmute,
    resetSilentMode,
    restoreSilentMode,
    shouldAutoRestore,
} from '../extensions/salah/logic/salahSilentModeLogic.js';

function makeLocalIso(year, month, day, hour = 12, minute = 0) {
    return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

function makeFakeSettings(values = {}) {
    const store = new Map(Object.entries(values));
    return {
        get_boolean: key => Boolean(store.get(key)),
        get_int: key => Number(store.get(key) ?? 0),
        get_string: key => String(store.get(key) ?? ''),
        set_boolean: (key, val) => store.set(key, Boolean(val)),
        set_int: (key, val) => store.set(key, Number(val)),
        set_string: (key, val) => store.set(key, String(val)),
    };
}

function makeFakeSink({muted = false} = {}) {
    let isMuted = Boolean(muted);
    let nextId = 1;
    const handlers = new Map();
    const muteHistory = [];
    return {
        get is_muted() {
            return isMuted;
        },
        muteHistory,
        change_is_muted(val) {
            isMuted = Boolean(val);
            muteHistory.push(isMuted);
            for (const fn of handlers.values())
                fn();
        },
        simulateUserUnmute() {
            isMuted = false;
            for (const fn of handlers.values())
                fn();
        },
        connect(_signal, handler) {
            const id = nextId++;
            handlers.set(id, handler);
            return id;
        },
        disconnect(id) {
            handlers.delete(id);
        },
    };
}

describe('Phase 5: Focus computeHeatmapGrid()', () => {
    test('returns clean empty grid for empty or invalid input', () => {
        const now = new Date(2026, 11, 31, 15, 0, 0, 0); // Thursday
        const grid = computeHeatmapGrid([], {weeks: 12, now});

        assertEqual(grid.weeks, 12);
        assertEqual(grid.columns.length, 12);
        assertEqual(grid.cells.length, 12 * 7);
        assertEqual(grid.tagFilter, null);
        assertEqual(grid.availableTags.length, 0);
        assertEqual(grid.totalFocusSec, 0);
        assertEqual(grid.totalMinutes, 0);
        assertEqual(grid.totalSessions, 0);
        assertEqual(grid.activeDays, 0);
        assertEqual(grid.maxMinutes, 0);
        assert(grid.monthLabels.length >= 1, 'Expected at least one month label');
        assert(grid.cells.every(cell => cell.intensity === 0), 'All empty cells must have intensity 0');

        const todayCells = grid.cells.filter(c => c.isToday);
        assertEqual(todayCells.length, 1);
        assertEqual(todayCells[0].dateKey, '2026-12-31');

        const futureCells = grid.cells.filter(c => c.isFuture);
        assertEqual(futureCells.length, 3, 'Fri/Sat/Sun after Thu should be marked future');
    });

    test('normalizes daily intensity buckets across 0..4', () => {
        const now = new Date(2026, 11, 31, 18, 0, 0, 0);
        const sessions = [
            // 25 min -> ratio 0.25 -> bucket 1
            {durationSec: 25 * 60, endedAt: makeLocalIso(2026, 12, 28, 10), phase: 'focus', tag: 'Coding', completed: true},
            // 50 min -> ratio 0.50 -> bucket 2
            {durationSec: 50 * 60, endedAt: makeLocalIso(2026, 12, 29, 10), phase: 'focus', tag: 'Coding', completed: true},
            // 75 min -> ratio 0.75 -> bucket 3
            {durationSec: 75 * 60, endedAt: makeLocalIso(2026, 12, 30, 10), phase: 'focus', tag: 'Reading', completed: true},
            // 100 min -> ratio 1.00 -> bucket 4 (split across two sessions)
            {durationSec: 60 * 60, endedAt: makeLocalIso(2026, 12, 31, 9), phase: 'focus', tag: 'Deep Work', completed: true},
            {durationSec: 40 * 60, endedAt: makeLocalIso(2026, 12, 31, 11), phase: 'focus', tag: 'Deep Work', completed: true},
            // Non-focus and incomplete sessions must be ignored
            {durationSec: 90 * 60, endedAt: makeLocalIso(2026, 12, 27, 10), phase: 'short_break', tag: 'Break', completed: true},
            {durationSec: 90 * 60, endedAt: makeLocalIso(2026, 12, 26, 10), phase: 'focus', tag: 'Ignored', completed: false},
        ];

        const grid = computeHeatmapGrid(sessions, {weeks: 4, now});
        assertEqual(grid.weeks, 4);
        assertEqual(grid.cells.length, 28);
        assertEqual(grid.maxMinutes, 100);
        assertEqual(grid.totalMinutes, 250);
        assertEqual(grid.totalSessions, 5);
        assertEqual(grid.activeDays, 4);

        const byDate = new Map(grid.cells.map(c => [c.dateKey, c]));
        assertEqual(byDate.get('2026-12-28').intensity, 1);
        assertEqual(byDate.get('2026-12-29').intensity, 2);
        assertEqual(byDate.get('2026-12-30').intensity, 3);
        assertEqual(byDate.get('2026-12-31').intensity, 4);
        assertEqual(byDate.get('2026-12-31').count, 2);
        assertEqual(byDate.get('2026-12-31').minutes, 100);
        assertEqual(byDate.get('2026-12-27').intensity, 0);
        assertEqual(byDate.get('2026-12-26').intensity, 0);

        for (const cell of grid.cells) {
            assert(cell.intensity >= 0 && cell.intensity <= 4, `Intensity out of range: ${cell.intensity}`);
        }

        assertEqual(grid.availableTags.length, 3);
        assertEqual(grid.availableTags[0], 'Deep Work');
        assert(grid.availableTags.includes('Coding'), 'Expected Coding in availableTags');
        assert(grid.availableTags.includes('Reading'), 'Expected Reading in availableTags');
    });

    test('filters cells and aggregates case-insensitively while retaining all availableTags', () => {
        const now = new Date(2026, 11, 31, 18, 0, 0, 0);
        const sessions = [
            {durationSec: 30 * 60, endedAt: makeLocalIso(2026, 12, 29, 10), phase: 'focus', tag: 'Coding', completed: true},
            {durationSec: 60 * 60, endedAt: makeLocalIso(2026, 12, 31, 10), phase: 'focus', tag: 'Coding', completed: true},
            {durationSec: 120 * 60, endedAt: makeLocalIso(2026, 12, 30, 10), phase: 'focus', tag: 'Reading', completed: true},
            // Outside 1-week window
            {durationSec: 45 * 60, endedAt: makeLocalIso(2026, 11, 1, 10), phase: 'focus', tag: 'Coding', completed: true},
        ];

        const grid = computeHeatmapGrid(sessions, {weeks: 1, tagFilter: 'coding', now});
        assertEqual(grid.weeks, 1);
        assertEqual(grid.cells.length, 7);
        assertEqual(grid.tagFilter, 'coding');
        assertEqual(grid.totalMinutes, 90);
        assertEqual(grid.totalSessions, 2);
        assertEqual(grid.activeDays, 2);
        assertEqual(grid.maxMinutes, 60);
        assertEqual(grid.availableTags.length, 2);

        const byDate = new Map(grid.cells.map(c => [c.dateKey, c]));
        assertEqual(byDate.get('2026-12-29').intensity, 2);
        assertEqual(byDate.get('2026-12-30').intensity, 0);
        assertEqual(byDate.get('2026-12-31').intensity, 4);
    });

    test('heatmap palette and Focus CSS support dark, light, and high contrast modes', () => {
        const dark = getHeatmapPalette({dark: true, highContrast: false});
        const light = getHeatmapPalette({dark: false, highContrast: false});
        const hc = getHeatmapPalette({dark: true, highContrast: true});

        assertEqual(dark.levels.length, 5);
        assertEqual(light.levels.length, 5);
        assertEqual(hc.levels.length, 5);

        const css = buildFocusAppCss({dark: true, highContrast: false});
        assert(css.includes('.nomon-focus-tag-pill'), 'Expected tag pill style');
        assert(css.includes('.nomon-focus-filter-dropdown'), 'Expected tag filter dropdown style');
        assert(css.includes('.nomon-focus-heatmap-summary'), 'Expected heatmap summary style');
    });
});

describe('Phase 5: Salah Silent Prayer Mode pure state machine', () => {
    test('clamps duration safely and initializes clean inactive state', () => {
        assertEqual(DEFAULT_SILENT_MODE_DURATION_MINUTES, 15);
        assertEqual(MIN_SILENT_MODE_DURATION_MINUTES, 1);
        assertEqual(MAX_SILENT_MODE_DURATION_MINUTES, 60);
        assertEqual(clampSilentModeDurationMinutes(0), 1);
        assertEqual(clampSilentModeDurationMinutes(-5), 1);
        assertEqual(clampSilentModeDurationMinutes(99), 60);
        assertEqual(clampSilentModeDurationMinutes(NaN), 15);
        assertEqual(clampSilentModeDurationMinutes(12.6), 13);

        const initial = createSilentModeState();
        assertEqual(initial.active, false);
        assertEqual(initial.mutedByUs, false);
        assertEqual(initial.pausedMprisPlayers.length, 0);
        assertEqual(initial.endsAtMs, null);
        assertEqual(initial.userManuallyUnmuted, false);
        assertEqual(shouldAutoRestore(initial, 1000), false);
        assertEqual(getRemainingSeconds(initial, 1000), 0);
    });

    test('activate, remaining time, auto-restore, and reset transitions work accurately', () => {
        const nowMs = 1_000_000;
        const active = activateSilentMode(createSilentModeState(), {
            nowMs,
            durationMinutes: 15,
            wasAlreadyMuted: false,
            pausedMprisPlayers: [
                'org.mpris.MediaPlayer2.playerA',
                'org.mpris.MediaPlayer2.playerA',
                'org.mpris.MediaPlayer2.playerB',
            ],
        });

        assertEqual(active.active, true);
        assertEqual(active.mutedByUs, true);
        assertEqual(active.userManuallyUnmuted, false);
        assertEqual(active.endsAtMs, nowMs + 15 * 60_000);
        assertEqual(active.pausedMprisPlayers.length, 2);

        assertEqual(getRemainingSeconds(active, nowMs), 900);
        assertEqual(getRemainingSeconds(active, nowMs + 899_100), 1);
        assertEqual(getRemainingSeconds(active, nowMs + 900_000), 0);
        assertEqual(shouldAutoRestore(active, nowMs + 899_999), false);
        assertEqual(shouldAutoRestore(active, nowMs + 900_000), true);

        const restored = restoreSilentMode(active);
        assertEqual(restored.active, false);
        assertEqual(restored.mutedByUs, false);
        assertEqual(restored.pausedMprisPlayers.length, 0);
        assertEqual(restored.endsAtMs, null);
        assertEqual(resetSilentMode().active, false);
    });

    test('manual user unmute and pre-muted speakers are NEVER overridden by auto-restore', () => {
        const nowMs = 500_000;
        const active = activateSilentMode(createSilentModeState(), {
            nowMs,
            durationMinutes: 10,
            wasAlreadyMuted: false,
        });
        const manual = markManualUnmute(active);
        assertEqual(manual.active, true);
        assertEqual(manual.mutedByUs, false);
        assertEqual(manual.userManuallyUnmuted, true);
        assertEqual(shouldAutoRestore(manual, nowMs + 10 * 60_000 + 5000), false);

        const preMuted = activateSilentMode(createSilentModeState(), {
            nowMs,
            durationMinutes: 10,
            wasAlreadyMuted: true,
        });
        assertEqual(preMuted.active, true);
        assertEqual(preMuted.mutedByUs, false);
        assertEqual(shouldAutoRestore(preMuted, nowMs + 10 * 60_000 + 5000), false);

        // Inactive manual unmute stays inactive
        assertEqual(markManualUnmute(createSilentModeState()).active, false);
    });
});

describe('Phase 5: SalahSilentModeService & notification contract', () => {
    test('mutes output, pauses only playing MPRIS players, respects manual unmute, and restores on dispose', async () => {
        const {SalahSilentModeService} = await import('../extensions/salah/services/salahSilentModeService.js');
        const tracker = new ResourceTracker();
        const settings = makeFakeSettings({
            'silent-mode-enabled': true,
            'silent-mode-duration-minutes': 15,
            'silent-mode-pause-media': true,
        });
        const sink = makeFakeSink({muted: false});
        const pausedBusNames = [];
        let fakeNow = 10_000;

        const service = new SalahSilentModeService(tracker, settings, {
            getMixerControl: () => ({get_default_sink: () => sink}),
            nowMsFn: () => fakeNow,
            dbusCallFn: async (busName, _path, _iface, method) => {
                if (method === 'ListNames') {
                    return [[
                        'org.freedesktop.DBus',
                        'org.mpris.MediaPlayer2.activePlayer',
                        'org.mpris.MediaPlayer2.pausedPlayer',
                    ]];
                }
                if (method === 'Pause')
                    pausedBusNames.push(busName);
                return null;
            },
            dbusGetPropertyFn: async busName => (
                busName === 'org.mpris.MediaPlayer2.activePlayer' ? 'Playing' : 'Paused'
            ),
        });

        const state = await service.activate();
        assertEqual(state.active, true);
        assertEqual(state.mutedByUs, true);
        assertEqual(sink.is_muted, true);
        assertEqual(pausedBusNames.length, 1);
        assertEqual(pausedBusNames[0], 'org.mpris.MediaPlayer2.activePlayer');

        // Simulate user manually unmuting before timer expiry
        sink.simulateUserUnmute();
        assertEqual(service.getState().userManuallyUnmuted, true);
        assertEqual(service.getState().mutedByUs, false);

        // Advancing time past end must not touch sink mute state
        const historyCountBefore = sink.muteHistory.length;
        fakeNow += 16 * 60_000;
        service._onRestoreTimeout();
        assertEqual(sink.muteHistory.length, historyCountBefore);
        assertEqual(sink.is_muted, false);
        assertEqual(service.isActive(), false);

        // Re-activate and verify tracker.dispose() cleanly restores audio
        await service.activate({pauseMedia: false});
        assertEqual(sink.is_muted, true);
        tracker.dispose();
        assertEqual(sink.is_muted, false);
        assertEqual(service.isActive(), false);
    });

    test('pre-muted sink is not unmuted on restore', async () => {
        const {SalahSilentModeService} = await import('../extensions/salah/services/salahSilentModeService.js');
        const tracker = new ResourceTracker();
        const settings = makeFakeSettings({
            'silent-mode-enabled': true,
            'silent-mode-duration-minutes': 5,
            'silent-mode-pause-media': false,
        });
        const sink = makeFakeSink({muted: true});

        const service = new SalahSilentModeService(tracker, settings, {
            getMixerControl: () => ({get_default_sink: () => sink}),
            dbusCallFn: async () => [],
            dbusGetPropertyFn: async () => 'Paused',
        });

        const state = await service.activate();
        assertEqual(state.mutedByUs, false);
        assertEqual(service.restore({manual: true}), false);
        assertEqual(sink.is_muted, true);
        tracker.dispose();
    });

    test('SalahNotificationService triggers silent mode, uses muted icon, and adds Unmute Now action', async () => {
        const {
            SILENT_MODE_ICON,
            SalahNotificationService,
            UNMUTE_ACTION_LABEL,
        } = await import('../extensions/salah/services/salahNotificationService.js');
        assertEqual(SILENT_MODE_ICON, 'audio-volume-muted-symbolic');
        assertEqual(UNMUTE_ACTION_LABEL, 'Unmute Now');

        let activateCalls = 0;
        let restoreArgs = null;
        const addedSources = [];
        const addedNotifications = [];

        class FakeSource {
            constructor(props) {
                Object.assign(this, props);
            }
            connect() { return 1; }
            addNotification(n) { addedNotifications.push(n); }
            destroy() {}
        }
        class FakeNotification {
            constructor(props) {
                Object.assign(this, props);
                this.actions = [];
            }
            addAction(label, cb) {
                this.actions.push({label, cb});
            }
        }

        const settings = makeFakeSettings({
            'reminder-enabled': true,
            'reminder-minutes': 15,
            'notify-at-time': true,
            'sound-enabled': true,
            'silent-mode-enabled': true,
        });
        const silentModeService = {
            activate: async () => { activateCalls += 1; },
            restore: opts => { restoreArgs = opts; return true; },
        };

        const notifService = new SalahNotificationService(settings, {
            silentModeService,
            mainModule: {
                messageTray: {add: src => addedSources.push(src)},
                notify: () => {},
            },
            messageTrayModule: {Source: FakeSource, Notification: FakeNotification},
        });

        const targetMs = Date.UTC(2026, 11, 31, 12, 0, 0);
        const triggered = notifService.evaluateAndNotify({
            nowMs: targetMs,
            dateKey: '2026-12-31',
            prayerTimes: {dhuhr: targetMs},
            formatTime: () => '12:00',
        });

        assertEqual(triggered.length, 1);
        assertEqual(triggered[0].kind, 'at');
        assertEqual(activateCalls, 1);
        assertEqual(addedSources.length, 1);
        assertEqual(addedSources[0].iconName, 'audio-volume-muted-symbolic');
        assertEqual(addedNotifications.length, 1);
        assertEqual(addedNotifications[0].gicon?.get_names?.()[0], 'audio-volume-muted-symbolic');
        assert(addedNotifications[0].body.includes('Silent Mode'), 'Notification body should indicate Silent Mode');

        const unmuteAction = addedNotifications[0].actions.find(a => a.label === 'Unmute Now');
        assert(Boolean(unmuteAction), 'Expected Unmute Now notification action');
        unmuteAction.cb();
        assertEqual(restoreArgs?.manual, true);

        notifService.dispose();
    });

    test('Salah schema defaults, extension wiring, and Manager settings bindings match spec', async () => {
        const [schemaXml, extSrc, settingsSrc, logicSrc, focusLogicSrc, heatmapSrc, windowSrc] =
            await Promise.all([
                readTextFile('extensions/salah/schemas/org.gnome.shell.extensions.nomon-salah.gschema.xml'),
                readTextFile('extensions/salah/extension.js'),
                readTextFile('tools/manager/ui/settings/salahSettingsPage.js'),
                readTextFile('extensions/salah/logic/salahSilentModeLogic.js'),
                readTextFile('shared/focusSessionsLogic.js'),
                readTextFile('tools/focus/ui/heatmapWidget.js'),
                readTextFile('tools/focus/ui/focusWindow.js'),
            ]);

        assert(
            /<key name="silent-mode-enabled" type="b">\s*<default>false<\/default>/.test(schemaXml),
            'silent-mode-enabled must default to false'
        );
        assert(
            /<key name="silent-mode-duration-minutes" type="i">\s*<default>15<\/default>\s*<range min="1" max="60"\/>/.test(schemaXml),
            'silent-mode-duration-minutes must default to 15 with range 1..60'
        );
        assert(
            /<key name="silent-mode-pause-media" type="b">\s*<default>true<\/default>/.test(schemaXml),
            'silent-mode-pause-media must default to true'
        );

        assert(extSrc.includes('SalahSilentModeService'), 'extension.js must wire SalahSilentModeService');
        assert(extSrc.includes('notificationService.dispose()'), 'extension.js must dispose notificationService');

        for (const key of ['silent-mode-enabled', 'silent-mode-duration-minutes', 'silent-mode-pause-media']) {
            assert(settingsSrc.includes(`'${key}'`), `salahSettingsPage.js must bind ${key}`);
        }

        // Pure logic isolation checks
        assert(!/from\s+['"]gi:\/\//.test(logicSrc), 'salahSilentModeLogic.js must not import gi://');
        assert(!/from\s+['"]gi:\/\//.test(focusLogicSrc), 'focusSessionsLogic.js must not import gi://');
        assert(!/from\s+['"](\.\.\/)+services\//.test(heatmapSrc), 'heatmapWidget.js must not import services/');

        // Cairo heatmap + Motion/tooltip + Focus window UI checks
        assert(heatmapSrc.includes('Gtk.DrawingArea'), 'heatmapWidget.js must use Gtk.DrawingArea');
        assert(heatmapSrc.includes('Gtk.EventControllerMotion'), 'heatmapWidget.js must use Gtk.EventControllerMotion');
        assert(heatmapSrc.includes('query-tooltip'), 'heatmapWidget.js must handle query-tooltip');
        assert(windowSrc.includes('HeatmapWidget'), 'focusWindow.js must integrate HeatmapWidget');
        assert(windowSrc.includes('Gtk.DropDown'), 'focusWindow.js must include tag filter dropdown');
        assert(windowSrc.includes('nomon-focus-tag-pill'), 'focusWindow.js must render quick tag pills');

        // Confirm GLib is referenced cleanly if needed (schema compiles with glib-compile-schemas in build)
        assert(typeof GLib.get_monotonic_time === 'function', 'GLib sanity check');
    });
});
