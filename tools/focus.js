#!/usr/bin/env -S gjs -m
/**
 * tools/focus.js
 *
 * Standalone native GTK 4 / Libadwaita Nomon Focus application.
 * Synchronizes live with `org.nomon.Focus` when the focus@nomon.local Shell
 * extension is active, and runs seamlessly standalone with the exact same
 * pure timer logic when the extension is absent or disabled.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {computeFocusStats, toLocalDateKey} from '../shared/focusSessionsLogic.js';
import {FOCUS_PHASES, FOCUS_STATUS, getPhaseLabel} from '../shared/focusTimerLogic.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {ThemeConfigService} from '../shared/themeConfigService.js';
import {
    DEFAULT_DAILY_GOAL_SESSIONS,
    clampDailyGoalSessions,
    computeDailyGoalProgress,
    shouldNotifyDailyGoalReached,
} from '../extensions/focus/logic/dailyGoalLogic.js';
import {
    computePrayerAdjustedDuration,
    parseSalahStateForFocus,
} from '../extensions/focus/logic/salahFocusLogic.js';
import {normalizeDurationPresetValues} from './focus/logic/focusDurationPresetLogic.js';
import {
    DEFAULT_SETUP_VALUES,
    normalizeSetupValues,
    shouldShowFirstRunSetup,
} from './focus/logic/focusSetupLogic.js';
import {AmbientAudioService} from './focus/services/ambientAudioService.js';
import {FocusDbusClient} from './focus/services/focusDbusClient.js';
import {FocusSessionFileService} from './focus/services/focusSessionFileService.js';
import {LocalFocusTimerService} from './focus/services/localFocusTimerService.js';
import {querySalahStateJson} from './focus/services/salahFocusBridgeClient.js';
import {NomonFocusWindow} from './focus/ui/focusWindow.js';

const FOCUS_SETTINGS_SCHEMA = 'org.gnome.shell.extensions.nomon-focus';

function loadFocusSettings() {
    try {
        const defaultSource = Gio.SettingsSchemaSource.get_default();
        const schema = defaultSource?.lookup(FOCUS_SETTINGS_SCHEMA, true);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    } catch {
        // Fall through to local schema lookup
    }

    const candidateDirs = [
        GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'gnome-shell',
            'extensions',
            'focus@nomon.local',
            'schemas',
        ]),
    ];
    try {
        const [selfFile] = GLib.filename_from_uri(import.meta.url);
        const selfDir = selfFile ? GLib.path_get_dirname(GLib.path_get_dirname(selfFile)) : null;
        if (selfDir) {
            candidateDirs.push(
                GLib.build_filenamev([selfDir, 'dist', 'focus@nomon.local', 'schemas']),
                GLib.build_filenamev([selfDir, 'extensions', 'focus', 'schemas'])
            );
        }
    } catch {
        // Ignore path resolution errors
    }

    for (const dir of candidateDirs) {
        try {
            const source = Gio.SettingsSchemaSource.new_from_directory(
                dir,
                Gio.SettingsSchemaSource.get_default(),
                false
            );
            const schema = source?.lookup(FOCUS_SETTINGS_SCHEMA, false);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Schema directory missing or uncompiled
        }
    }

    return null;
}

export class NomonFocusApp {
    constructor() {
        this._tracker = new ResourceTracker();
        this._window = null;
        this._dbus = null;
        this._localTimer = null;
        this._sessionStore = null;
        this._audio = null;
        this._settings = null;
        this._soundEnabled = false;
        this._dailyGoalSessions = DEFAULT_DAILY_GOAL_SESSIONS;
        this._lastGoalNotifiedDateKey = null;
        this._currentTimerStatus = FOCUS_STATUS.IDLE;
        this._reloadCancellable = null;
        this._reloadCoalesceId = 0;

        this._app = new Adw.Application({
            application_id: 'local.nomon.Focus',
            flags: Gio.ApplicationFlags.FLAGS_NONE,
        });

        this._tracker.connect(this._app, 'activate', () => this._onActivate());
        this._tracker.connect(this._app, 'shutdown', () => this._onShutdown());
        this._registerAppActions();
    }

    _registerAppActions() {
        const closeAction = new Gio.SimpleAction({name: 'close-window'});
        this._tracker.connect(closeAction, 'activate', () => {
            this._window?.close();
        });
        this._app.add_action(closeAction);
        this._app.set_accels_for_action('app.close-window', ['<Primary>w']);

        const quitAction = new Gio.SimpleAction({name: 'quit'});
        this._tracker.connect(quitAction, 'activate', () => {
            this._app.quit();
        });
        this._app.add_action(quitAction);
        this._app.set_accels_for_action('app.quit', ['<Primary>q']);

        const toggleAction = new Gio.SimpleAction({name: 'toggle-timer'});
        this._tracker.connect(toggleAction, 'activate', () => {
            this._toggleTimer(this._window?.selectedTag);
        });
        this._app.add_action(toggleAction);
        this._app.set_accels_for_action('app.toggle-timer', ['<Primary>space']);

        const setupAction = new Gio.SimpleAction({name: 'open-setup'});
        this._tracker.connect(setupAction, 'activate', () => {
            this.openSetupWizard();
        });
        this._app.add_action(setupAction);
    }

    _attachWindowShortcuts(window) {
        const gtkWin = window?.gtkWindow;
        if (!gtkWin)
            return;

        const keyController = new Gtk.EventControllerKey();
        this._tracker.connect(keyController, 'key-pressed', (_ctrl, keyval, _keycode, state) => {
            if (window.isSetupDialogOpen())
                return false;

            const mods = state & Gtk.accelerator_get_default_mod_mask();
            if (mods !== 0)
                return false;

            if (keyval === Gdk.KEY_Escape) {
                if (window.isDurationPopoverOpen()) {
                    window.dismissDurationPopover();
                    return true;
                }
                if (window.isTagPopoverOpen()) {
                    window.dismissTagPopover();
                    return true;
                }
                window.close();
                return true;
            }

            if (keyval === Gdk.KEY_space) {
                if (
                    window.isDurationPopoverOpen() ||
                    window.isTagPopoverOpen() ||
                    window.isTextInputFocused()
                ) {
                    return false;
                }
                this._toggleTimer(window.selectedTag);
                return true;
            }

            return false;
        });
        gtkWin.add_controller(keyController);
    }

    get _activeTimer() {
        return this._dbus?.isConnected ? this._dbus : this._localTimer;
    }

    _readSalahAwareSettings() {
        if (!this._settings)
            return {enabled: false, bufferMinutes: 3};
        try {
            const schema = this._settings.settings_schema;
            const enabled = (!schema || schema.has_key('synergy-salah-aware'))
                ? Boolean(this._settings.get_boolean('synergy-salah-aware'))
                : false;
            const bufferMinutes = (!schema || schema.has_key('synergy-salah-buffer-minutes'))
                ? this._settings.get_int('synergy-salah-buffer-minutes')
                : 3;
            return {enabled, bufferMinutes};
        } catch {
            return {enabled: false, bufferMinutes: 3};
        }
    }

    async _checkPrayerSuggestionBeforeStart(plannedMinutes) {
        const {enabled, bufferMinutes} = this._readSalahAwareSettings();
        if (!enabled || this._tracker?.disposed)
            return null;
        const cancellable = this._tracker.createCancellable();
        try {
            const rawJson = await querySalahStateJson({cancellable});
            if (!rawJson || this._tracker?.disposed)
                return null;
            const parsed = parseSalahStateForFocus(rawJson);
            if (!parsed)
                return null;
            const suggestion = computePrayerAdjustedDuration({
                plannedMinutes,
                minutesUntilNextPrayer: parsed.minutesUntilNextPrayer,
                bufferMinutes,
                prayerName: parsed.prayerName,
            });
            return suggestion.shouldSuggest ? suggestion : null;
        } finally {
            this._tracker?.releaseCancellable(cancellable);
        }
    }

    _acceptPrayerSuggestion(minutes, tag) {
        if (!Number.isFinite(minutes) || minutes <= 0)
            return;
        if (this._dbus?.isConnected) {
            this._dbus.startWithDurationMinutes(minutes, tag);
        } else if (this._localTimer) {
            this._localTimer.startWithDurationMinutes(minutes, tag);
        }
    }

    _toggleTimer(tag) {
        const startWithPrayerCheck = state => {
            const isStartingFocusFromIdle = state?.status === FOCUS_STATUS.IDLE &&
                (state?.phase ?? FOCUS_PHASES.FOCUS) === FOCUS_PHASES.FOCUS;
            const plannedMinutes = Math.max(
                1,
                Math.round((state?.totalSec ?? this._readLocalTimerConfig().focusDurationMin * 60) / 60)
            );
            if (isStartingFocusFromIdle && this._readSalahAwareSettings().enabled) {
                this._checkPrayerSuggestionBeforeStart(plannedMinutes).then(suggestion => {
                    if (this._tracker?.disposed)
                        return;
                    if (suggestion) {
                        this._window?.showPrayerSuggestion?.(suggestion);
                    } else {
                        this._window?.hidePrayerSuggestion?.();
                        if (this._dbus?.isConnected)
                            this._dbus.start(tag);
                        else
                            this._localTimer?.start(tag);
                    }
                }).catch(() => {
                    if (this._dbus?.isConnected)
                        this._dbus.start(tag);
                    else
                        this._localTimer?.start(tag);
                });
                return;
            }
            this._window?.hidePrayerSuggestion?.();
            if (this._dbus?.isConnected)
                this._dbus.start(tag);
            else
                this._localTimer?.start(tag);
        };

        if (this._dbus?.isConnected) {
            this._dbus.getState().then(state => {
                if (state?.status === FOCUS_STATUS.RUNNING) {
                    this._window?.hidePrayerSuggestion?.();
                    return this._dbus.pause();
                }
                startWithPrayerCheck(state);
                return true;
            }).catch(() => {});
        } else if (this._localTimer) {
            const local = this._localTimer.getState();
            if (local.status === FOCUS_STATUS.RUNNING) {
                this._window?.hidePrayerSuggestion?.();
                this._localTimer.pause();
            } else {
                startWithPrayerCheck(local);
            }
        }
    }

    run(argv = []) {
        return this._app.run(argv);
    }

    _onShutdown() {
        this._cancelActiveReload();
        if (this._reloadCoalesceId) {
            this._tracker.removeSource(this._reloadCoalesceId);
            this._reloadCoalesceId = 0;
        }
        this._tracker.dispose();
        this._window = null;
    }

    _onActivate() {
        if (this._window) {
            this._window.present();
            return;
        }

        const styleManager = Adw.StyleManager.get_default();
        if (styleManager)
            styleManager.set_color_scheme(Adw.ColorScheme.DEFAULT);

        this._themeConfigService = new ThemeConfigService(this._tracker, {
            getExtraGnomeTheme: () => {
                if (!styleManager || typeof styleManager.get_accent_color_rgba !== 'function')
                    return null;
                try {
                    const rgba = styleManager.get_accent_color_rgba();
                    if (rgba && typeof rgba.red === 'number') {
                        const hexByte = v => Math.min(255, Math.max(0, Math.round(v * 255)))
                            .toString(16)
                            .padStart(2, '0');
                        return {
                            accentRgbaHex: `#${hexByte(rgba.red)}${hexByte(rgba.green)}${hexByte(rgba.blue)}`,
                        };
                    }
                } catch {
                    // Accent color RGBA unavailable
                }
                return null;
            },
            onChange: (_resolved, config, gnomeTheme) => {
                this._window?.setThemeConfig?.(config, gnomeTheme);
            },
        });

        this._audio = new AmbientAudioService(this._tracker);
        this._settings = loadFocusSettings();
        this._soundEnabled = this._settings
            ? Boolean(this._settings.get_boolean('sound-enabled'))
            : false;
        this._dailyGoalSessions = this._settings
            ? clampDailyGoalSessions(this._settings.get_int('daily-goal-sessions'))
            : DEFAULT_DAILY_GOAL_SESSIONS;

        if (this._settings) {
            this._tracker.connect(this._settings, 'changed::sound-enabled', () => {
                this._soundEnabled = Boolean(this._settings.get_boolean('sound-enabled'));
                this._window?.setSoundEnabled(this._soundEnabled);
            });
            this._tracker.connect(this._settings, 'changed::daily-goal-sessions', () => {
                this._dailyGoalSessions = clampDailyGoalSessions(
                    this._settings.get_int('daily-goal-sessions')
                );
                this._window?.setDailyGoalSessions(this._dailyGoalSessions);
            });
            for (const key of ['focus-duration-min', 'short-break-min', 'long-break-min']) {
                this._tracker.connect(this._settings, `changed::${key}`, () => {
                    const config = this._readLocalTimerConfig();
                    this._localTimer?.updateConfig(config);
                    this._window?.setDurationConfig(config);
                });
            }
        }

        this._sessionStore = new FocusSessionFileService(this._tracker, {
            onChanged: () => this._reloadSessions(),
        });

        this._localTimer = new LocalFocusTimerService(this._tracker, {
            config: this._readLocalTimerConfig(),
            onStateChanged: state => {
                if (!this._dbus?.isConnected) {
                    this._currentTimerStatus = state?.status ?? FOCUS_STATUS.IDLE;
                    this._window?.updateTimerState(state);
                }
            },
            onSessionCompleted: session => {
                this._sessionStore?.recordSession(session).then(updated => {
                    if (Array.isArray(updated) && updated.length > 0) {
                        this._window?.updateSessions(updated);
                        if (!this._dbus?.isConnected && session?.phase === FOCUS_PHASES.FOCUS) {
                            const nowDate = session?.endedAt ? new Date(session.endedAt) : new Date();
                            const todayDateKey = toLocalDateKey(nowDate);
                            const todaySessions = computeFocusStats(updated, nowDate).todaySessions;
                            const shouldNotify = shouldNotifyDailyGoalReached({
                                todaySessions,
                                goalSessions: this._dailyGoalSessions,
                                todayDateKey,
                                lastNotifiedDateKey: this._lastGoalNotifiedDateKey,
                                previousTodaySessions: Math.max(0, todaySessions - 1),
                            });
                            if (shouldNotify) {
                                this._lastGoalNotifiedDateKey = todayDateKey;
                                const progress = computeDailyGoalProgress(
                                    todaySessions,
                                    this._dailyGoalSessions
                                );
                                const noun = progress.target === 1 ? 'session' : 'sessions';
                                this._window?.showToast(
                                    `Daily goal reached (${progress.completed} / ${progress.target} ${noun})`
                                );
                            }
                        }
                    } else {
                        this._reloadSessions();
                    }
                });
            },
            onPhaseFinished: ({finishedPhase}) => {
                if (!this._dbus?.isConnected) {
                    if (this._soundEnabled)
                        this._audio?.playCompletionChime();
                    this._window?.showToast(`${getPhaseLabel(finishedPhase)} complete`);
                }
            },
        });

        this._dbus = new FocusDbusClient(this._tracker, {
            onConnectionChanged: connected => {
                if (connected) {
                    // Stop any local timer so the Shell timer is the single source of truth
                    if (this._localTimer?.getState().status !== FOCUS_STATUS.IDLE)
                        this._localTimer?.stop();
                } else {
                    const localState = this._localTimer?.getState();
                    this._currentTimerStatus = localState?.status ?? FOCUS_STATUS.IDLE;
                    this._window?.updateTimerState(localState);
                }
            },
            onStateChanged: state => {
                if (typeof state?.soundEnabled === 'boolean')
                    this._soundEnabled = state.soundEnabled;
                this._currentTimerStatus = state?.status ?? FOCUS_STATUS.IDLE;
                this._window?.updateTimerState(state);
            },
            onSessionCompleted: () => {
                this._reloadSessions();
            },
        });

        this._window = new NomonFocusWindow({
            application: this._app,
            tracker: this._tracker,
            callbacks: {
                onToggle: tag => this._toggleTimer(tag),
                onAcceptPrayerSuggestion: (minutes, tag) => this._acceptPrayerSuggestion(minutes, tag),
                onStop: () => {
                    this._window?.hidePrayerSuggestion?.();
                    this._activeTimer?.stop();
                },
                onSkip: () => this._activeTimer?.skip(),
                onExtend: (deltaSec = 300) => this._activeTimer?.extend?.(deltaSec),
                onSetPhase: phase => this._activeTimer?.setPhase(phase),
                onSetTag: tag => this._activeTimer?.setTag(tag),
                onTagFilterChanged: () => {},
                onTagRemoved: () => {},
                onApplyDurations: durations => this._applyDurationPreset(durations),
                onSetDailyGoal: goal => this._setDailyGoalSessions(goal),
                onExportHistory: (targetPath, format, sessions, cancellable) =>
                    this._sessionStore?.exportSessionsToFile(targetPath, format, sessions, {cancellable}),
                onToggleSound: enabled => {
                    const next = Boolean(enabled);
                    this._soundEnabled = next;
                    this._window?.setSoundEnabled(next);
                    if (this._settings && this._settings.get_boolean('sound-enabled') !== next)
                        this._settings.set_boolean('sound-enabled', next);
                    if (this._dbus?.isConnected)
                        this._dbus.setSoundEnabled(next);
                },
                onSelectPreset: async presetId => {
                    const ok = await this._audio.setPreset(presetId);
                    if (!ok && presetId !== 'off' && !this._tracker.disposed)
                        this._window?.showToast('GStreamer ambient audio is unavailable');
                    return ok;
                },
                onVolumeChanged: vol => {
                    this._audio.setVolume(vol);
                },
            },
        });

        this._attachWindowShortcuts(this._window);
        this._window.setSoundEnabled(this._soundEnabled);
        this._window.setDailyGoalSessions(this._dailyGoalSessions);
        this._window.setDurationConfig(this._readLocalTimerConfig());
        const initialState = this._localTimer.getState();
        this._currentTimerStatus = initialState?.status ?? FOCUS_STATUS.IDLE;
        this._window.updateTimerState(initialState);
        this._reloadSessions({immediate: true});
        this._window.present();

        const setupCompleted = this._settings
            ? Boolean(this._settings.get_boolean('setup-completed'))
            : true;
        if (shouldShowFirstRunSetup({setupCompleted, hasSettings: Boolean(this._settings)})) {
            this._tracker.idle(() => {
                this.openSetupWizard();
                return false;
            });
        }
    }

    _setDailyGoalSessions(rawGoal) {
        const next = clampDailyGoalSessions(rawGoal);
        this._dailyGoalSessions = next;
        if (this._settings && this._settings.get_int('daily-goal-sessions') !== next)
            this._settings.set_int('daily-goal-sessions', next);
        this._window?.setDailyGoalSessions(next);
    }

    _applyDurationPreset(rawDurations) {
        const next = normalizeDurationPresetValues(rawDurations);
        let changed = false;

        if (this._settings) {
            if (this._settings.get_int('focus-duration-min') !== next.focusDurationMin) {
                this._settings.set_int('focus-duration-min', next.focusDurationMin);
                changed = true;
            }
            if (this._settings.get_int('short-break-min') !== next.shortBreakMin) {
                this._settings.set_int('short-break-min', next.shortBreakMin);
                changed = true;
            }
            if (this._settings.get_int('long-break-min') !== next.longBreakMin) {
                this._settings.set_int('long-break-min', next.longBreakMin);
                changed = true;
            }
        } else {
            const current = this._localTimer?._config;
            changed = !current ||
                current.focusDurationMin !== next.focusDurationMin ||
                current.shortBreakMin !== next.shortBreakMin ||
                current.longBreakMin !== next.longBreakMin;
            this._localTimer?.updateConfig(next);
        }

        this._window?.setDurationConfig(next);

        const isActive =
            this._currentTimerStatus === FOCUS_STATUS.RUNNING ||
            this._currentTimerStatus === FOCUS_STATUS.PAUSED;
        if (changed && isActive)
            this._window?.showToast('Durations saved — applies on next phase or reset');
    }

    _readLocalTimerConfig() {
        const values = this._readSetupValues();
        return {
            focusDurationMin: values.focusDurationMin,
            shortBreakMin: values.shortBreakMin,
            longBreakMin: values.longBreakMin,
        };
    }

    _readSetupValues() {
        if (!this._settings)
            return {...DEFAULT_SETUP_VALUES, soundEnabled: this._soundEnabled};

        return normalizeSetupValues({
            focusDurationMin: this._settings.get_int('focus-duration-min'),
            shortBreakMin: this._settings.get_int('short-break-min'),
            longBreakMin: this._settings.get_int('long-break-min'),
            soundEnabled: this._settings.get_boolean('sound-enabled'),
            pauseOnLockscreen: this._settings.get_boolean('pause-on-lockscreen'),
            autoResumeAfterUnlock: this._settings.get_boolean('auto-resume-after-unlock'),
            breakAlertMode: this._settings.get_string('break-alert-mode'),
            displayMode: this._settings.get_string('display-mode'),
        });
    }

    _markSetupCompleted() {
        if (this._settings && !this._settings.get_boolean('setup-completed'))
            this._settings.set_boolean('setup-completed', true);
    }

    _applySetupValues(rawValues) {
        const values = normalizeSetupValues(rawValues);
        this._soundEnabled = values.soundEnabled;
        this._window?.setSoundEnabled(values.soundEnabled);

        if (this._settings) {
            if (this._settings.get_int('focus-duration-min') !== values.focusDurationMin)
                this._settings.set_int('focus-duration-min', values.focusDurationMin);
            if (this._settings.get_int('short-break-min') !== values.shortBreakMin)
                this._settings.set_int('short-break-min', values.shortBreakMin);
            if (this._settings.get_int('long-break-min') !== values.longBreakMin)
                this._settings.set_int('long-break-min', values.longBreakMin);
            if (this._settings.get_boolean('sound-enabled') !== values.soundEnabled)
                this._settings.set_boolean('sound-enabled', values.soundEnabled);
            if (this._settings.get_boolean('pause-on-lockscreen') !== values.pauseOnLockscreen)
                this._settings.set_boolean('pause-on-lockscreen', values.pauseOnLockscreen);
            if (this._settings.get_boolean('auto-resume-after-unlock') !== values.autoResumeAfterUnlock)
                this._settings.set_boolean('auto-resume-after-unlock', values.autoResumeAfterUnlock);
            if (this._settings.get_string('break-alert-mode') !== values.breakAlertMode)
                this._settings.set_string('break-alert-mode', values.breakAlertMode);
            if (this._settings.get_string('display-mode') !== values.displayMode)
                this._settings.set_string('display-mode', values.displayMode);
            this._markSetupCompleted();
        }

        if (this._dbus?.isConnected)
            this._dbus.setSoundEnabled(values.soundEnabled);

        this._localTimer?.updateConfig({
            focusDurationMin: values.focusDurationMin,
            shortBreakMin: values.shortBreakMin,
            longBreakMin: values.longBreakMin,
        });
        this._window?.setDurationConfig({
            focusDurationMin: values.focusDurationMin,
            shortBreakMin: values.shortBreakMin,
            longBreakMin: values.longBreakMin,
        });
        this._window?.showToast('Focus setup saved');
    }

    openSetupWizard() {
        if (!this._window || this._tracker.disposed)
            return;

        this._window.presentSetupDialog({
            initialValues: this._readSetupValues(),
            onComplete: values => this._applySetupValues(values),
            onSkip: () => this._markSetupCompleted(),
        });
    }

    _cancelActiveReload() {
        if (!this._reloadCancellable)
            return;
        const active = this._reloadCancellable;
        this._reloadCancellable = null;
        try {
            active.cancel();
        } catch {
            // Already cancelled
        }
        this._tracker?.releaseCancellable(active);
    }

    _reloadSessions({immediate = false} = {}) {
        if (!this._sessionStore || this._tracker.disposed)
            return;

        if (this._reloadCoalesceId) {
            this._tracker.removeSource(this._reloadCoalesceId);
            this._reloadCoalesceId = 0;
        }

        if (immediate) {
            this._executeReloadSessions();
            return;
        }

        // Coalesce duplicate file-monitor + D-Bus SessionCompleted triggers
        this._reloadCoalesceId = this._tracker.timeout(50, () => {
            this._reloadCoalesceId = 0;
            this._executeReloadSessions();
            return false;
        });
    }

    _executeReloadSessions() {
        if (!this._sessionStore || this._tracker.disposed)
            return;

        this._cancelActiveReload();
        const cancellable = this._tracker.createCancellable();
        this._reloadCancellable = cancellable;

        this._sessionStore.loadSessions(cancellable)
            .then(sessions => {
                if (
                    !this._tracker.disposed &&
                    !cancellable.is_cancelled() &&
                    this._reloadCancellable === cancellable
                ) {
                    this._window?.updateSessions(sessions);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (this._reloadCancellable === cancellable)
                    this._reloadCancellable = null;
                this._tracker.releaseCancellable(cancellable);
            });
    }
}

if (
    System.programInvocationName?.endsWith('tools/focus.js') ||
    System.programInvocationName?.endsWith('/focus.js') ||
    System.programInvocationName === 'focus.js'
) {
    const app = new NomonFocusApp();
    app.run(ARGV);
}
