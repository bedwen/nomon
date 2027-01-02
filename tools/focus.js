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
import {
    FOCUS_PHASES,
    FOCUS_STATUS,
    FOCUS_TIMER_SETTINGS_KEYS,
    getPhaseLabel,
    readFocusTimerConfig,
} from '../shared/focusTimerLogic.js';
import {initGtkGettext} from '../shared/gtkGettext.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {launchNomonManager} from '../shared/prefsBridge.js';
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
import {
    SHORTCUT_ACTIONS,
    resolveFocusShortcutAction,
    shouldConfirmWindowClose,
} from './focus/logic/focusShortcutLogic.js';
import {serializeTagStoreState} from './focus/logic/focusTagLogic.js';
import {AmbientAudioService} from './focus/services/ambientAudioService.js';
import {FocusDbusClient} from './focus/services/focusDbusClient.js';
import {FocusSessionFileService} from './focus/services/focusSessionFileService.js';
import {FocusTagStoreService} from './focus/services/focusTagStoreService.js';
import {LocalFocusTimerService} from './focus/services/localFocusTimerService.js';
import {querySalahStateJson} from './focus/services/salahFocusBridgeClient.js';
import {NomonFocusWindow} from './focus/ui/focusWindow.js';

const FOCUS_SETTINGS_SCHEMA = 'org.gnome.shell.extensions.nomon-focus';

function translateText(i18n, msg) {
    return typeof i18n?.t === 'function' ? i18n.t(msg) : msg;
}

function translatePlural(i18n, singular, plural, count) {
    return typeof i18n?.tn === 'function'
        ? i18n.tn(singular, plural, count)
        : (count === 1 ? singular : plural);
}

function resolveRepoRootDir() {
    try {
        const [selfFile] = GLib.filename_from_uri(import.meta.url);
        return selfFile ? GLib.path_get_dirname(GLib.path_get_dirname(selfFile)) : null;
    } catch {
        return null;
    }
}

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
        this._i18n = initGtkGettext({
            domain: 'nomon-focus',
            rootDir: resolveRepoRootDir(),
            moduleUrl: import.meta.url,
        });
        this._window = null;
        this._dbus = null;
        this._localTimer = null;
        this._sessionStore = null;
        this._tagStore = null;
        this._audio = null;
        this._settings = null;
        this._soundEnabled = false;
        this._dailyGoalSessions = DEFAULT_DAILY_GOAL_SESSIONS;
        this._lastGoalNotifiedDateKey = null;
        this._currentTimerStatus = FOCUS_STATUS.IDLE;
        this._holdingLocalTimer = false;
        this._lastDbusState = null;
        this._reloadCancellable = null;
        this._reloadCoalesceId = 0;
        this._allowClose = false;
        this._lastSavedTagStateJson = null;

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

        const managerSettingsAction = new Gio.SimpleAction({name: 'open-manager-settings'});
        this._tracker.connect(managerSettingsAction, 'activate', () => {
            this.openFullSettingsInManager().catch(() => {});
        });
        this._app.add_action(managerSettingsAction);
    }

    _attachWindowShortcuts(window) {
        const gtkWin = window?.gtkWindow;
        if (!gtkWin)
            return;

        this._tracker.connect(gtkWin, 'close-request', () => {
            if (this._allowClose)
                return false;
            const localStatus = this._localTimer?.getState?.()?.status ?? FOCUS_STATUS.IDLE;
            if (!shouldConfirmWindowClose({
                usingDbus: this._isUsingDbus(),
                timerStatus: localStatus,
            })) {
                return false;
            }
            window.presentCloseConfirmDialog?.({
                onConfirm: () => {
                    this._allowClose = true;
                    window.close();
                },
            });
            return true;
        });

        const keyController = new Gtk.EventControllerKey();
        this._tracker.connect(keyController, 'key-pressed', (_ctrl, keyval, _keycode, state) => {
            const mods = state & Gtk.accelerator_get_default_mod_mask();
            const key = keyval === Gdk.KEY_Escape
                ? 'escape'
                : (keyval === Gdk.KEY_space ? 'space' : '');
            if (!key)
                return false;

            const activeTab = window.getActiveTab?.() === 'stats' ? 'stats' : 'timer';
            const decision = resolveFocusShortcutAction({
                key,
                hasModifiers: mods !== 0,
                setupDialogOpen: window.isSetupDialogOpen(),
                closeConfirmOpen: Boolean(window.isCloseConfirmOpen?.()),
                durationPopoverOpen: window.isDurationPopoverOpen(),
                tagPopoverOpen: window.isTagPopoverOpen(),
                mainMenuOpen: Boolean(window.isMainMenuOpen?.()),
                dropdownOpen: Boolean(window.isDropdownOpen?.()),
                suggestionVisible: Boolean(window.isPrayerSuggestionVisible?.()),
                activeTab,
                interactiveControlFocused: Boolean(
                    window.isInteractiveControlFocused?.() ?? window.isTextInputFocused()
                ),
                timerStatus: this._currentTimerStatus,
            });

            switch (decision.action) {
            case SHORTCUT_ACTIONS.DISMISS_DURATION_POPOVER:
                window.dismissDurationPopover();
                return true;
            case SHORTCUT_ACTIONS.DISMISS_TAG_POPOVER:
                window.dismissTagPopover();
                return true;
            case SHORTCUT_ACTIONS.DISMISS_MAIN_MENU:
                window.dismissMainMenu?.();
                return true;
            case SHORTCUT_ACTIONS.DISMISS_DROPDOWN:
                window.dismissDropdown?.();
                return true;
            case SHORTCUT_ACTIONS.DISMISS_SUGGESTION:
                window.hidePrayerSuggestion?.();
                return true;
            case SHORTCUT_ACTIONS.SWITCH_TO_TIMER_TAB:
                window.setActiveTab('timer');
                return true;
            case SHORTCUT_ACTIONS.TOGGLE_TIMER:
                this._toggleTimer(window.selectedTag);
                return true;
            default:
                return decision.handled;
            }
        });
        gtkWin.add_controller(keyController);
    }

    _isUsingDbus() {
        return Boolean(this._dbus?.isConnected) && !this._holdingLocalTimer;
    }

    get _activeTimer() {
        return this._isUsingDbus() ? this._dbus : this._localTimer;
    }

    _runDbusAction(actionLabel, callFn) {
        return Promise.resolve()
            .then(() => callFn())
            .then(result => {
                if (result === false && !this._tracker?.disposed)
                    this._window?.showToast(`Failed to ${actionLabel} on Shell timer`);
                return result;
            })
            .catch(() => {
                if (!this._tracker?.disposed)
                    this._window?.showToast(`Failed to ${actionLabel} on Shell timer`);
                return false;
            });
    }

    _invokeTimerAction(actionLabel, callFn) {
        if (this._isUsingDbus())
            return this._runDbusAction(actionLabel, callFn);
        try {
            return callFn();
        } catch {
            return false;
        }
    }

    _syncHeaderStatus() {
        if (!this._window)
            return;
        if (this._isUsingDbus())
            this._window.setSyncStatus('synced');
        else if (this._dbus?.isConnected && this._holdingLocalTimer)
            this._window.setSyncStatus('pending');
        else
            this._window.setSyncStatus('local');
    }

    _switchToShellTimer() {
        if (!this._dbus?.isConnected) {
            this._holdingLocalTimer = false;
            this._window?.setHandoffBannerVisible(false);
            this._syncHeaderStatus();
            return;
        }

        this._holdingLocalTimer = false;
        this._window?.setHandoffBannerVisible(false);
        if (this._localTimer?.getState().status !== FOCUS_STATUS.IDLE)
            this._localTimer?.stop();
        this._syncHeaderStatus();

        if (this._lastDbusState) {
            this._currentTimerStatus = this._lastDbusState.status ?? FOCUS_STATUS.IDLE;
            this._window?.updateTimerState(this._lastDbusState);
        } else {
            this._runDbusAction('sync state', () => this._dbus.getState().then(state => {
                if (!state)
                    return false;
                this._lastDbusState = state;
                if (this._isUsingDbus() && !this._tracker?.disposed) {
                    this._currentTimerStatus = state.status ?? FOCUS_STATUS.IDLE;
                    this._window?.updateTimerState(state);
                }
                return true;
            }));
        }
    }

    _keepLocalTimer() {
        this._window?.setHandoffBannerVisible(false);
        this._syncHeaderStatus();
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
        if (this._isUsingDbus()) {
            this._runDbusAction('start timer', () => this._dbus.startWithDurationMinutes(minutes, tag));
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
                        if (this._isUsingDbus())
                            this._runDbusAction('start timer', () => this._dbus.start(tag));
                        else
                            this._localTimer?.start(tag);
                    }
                }).catch(() => {
                    if (this._isUsingDbus())
                        this._runDbusAction('start timer', () => this._dbus.start(tag));
                    else
                        this._localTimer?.start(tag);
                });
                return;
            }
            this._window?.hidePrayerSuggestion?.();
            if (this._isUsingDbus())
                this._runDbusAction('start timer', () => this._dbus.start(tag));
            else
                this._localTimer?.start(tag);
        };

        if (this._isUsingDbus()) {
            this._runDbusAction('toggle timer', () => this._dbus.getState().then(state => {
                if (!state)
                    return false;
                if (state.status === FOCUS_STATUS.RUNNING) {
                    this._window?.hidePrayerSuggestion?.();
                    return this._dbus.pause();
                }
                startWithPrayerCheck(state);
                return true;
            }));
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
        this._themeConfigService = null;
    }

    _readAdwGnomeThemeExtras(styleManager) {
        if (!styleManager)
            return null;
        const extra = {};
        try {
            if (typeof styleManager.dark === 'boolean') {
                extra.dark = styleManager.dark;
            } else if (typeof styleManager.get_dark === 'function') {
                const dark = styleManager.get_dark();
                if (typeof dark === 'boolean')
                    extra.dark = dark;
            }
        } catch {
            // Dark theme state unavailable
        }
        try {
            if (typeof styleManager.high_contrast === 'boolean') {
                extra.highContrast = styleManager.high_contrast;
            } else if (typeof styleManager.get_high_contrast === 'function') {
                const highContrast = styleManager.get_high_contrast();
                if (typeof highContrast === 'boolean')
                    extra.highContrast = highContrast;
            }
        } catch {
            // High-contrast state unavailable
        }
        if (typeof styleManager.get_accent_color_rgba === 'function') {
            try {
                const rgba = styleManager.get_accent_color_rgba();
                if (rgba && typeof rgba.red === 'number') {
                    const hexByte = v => Math.min(255, Math.max(0, Math.round(v * 255)))
                        .toString(16)
                        .padStart(2, '0');
                    extra.accentRgbaHex = `#${hexByte(rgba.red)}${hexByte(rgba.green)}${hexByte(rgba.blue)}`;
                }
            } catch {
                // Accent color RGBA unavailable
            }
        }
        return extra;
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
            getExtraGnomeTheme: () => this._readAdwGnomeThemeExtras(styleManager),
            onChange: (_resolved, config, gnomeTheme) => {
                this._window?.setThemeConfig?.(config, gnomeTheme);
            },
        });

        if (styleManager && typeof styleManager.connect === 'function') {
            this._tracker.connect(styleManager, 'notify::dark', () => {
                this._themeConfigService?.notifyIfChanged?.();
            });
            this._tracker.connect(styleManager, 'notify::high-contrast', () => {
                this._themeConfigService?.notifyIfChanged?.();
            });
        }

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
            for (const key of FOCUS_TIMER_SETTINGS_KEYS) {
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
        this._tagStore = new FocusTagStoreService(this._tracker);

        this._localTimer = new LocalFocusTimerService(this._tracker, {
            config: this._readLocalTimerConfig(),
            onStateChanged: state => {
                if (!this._isUsingDbus()) {
                    if (
                        this._holdingLocalTimer &&
                        this._dbus?.isConnected &&
                        state?.status === FOCUS_STATUS.IDLE
                    ) {
                        this._switchToShellTimer();
                        return;
                    }
                    this._currentTimerStatus = state?.status ?? FOCUS_STATUS.IDLE;
                    this._window?.updateTimerState(state);
                }
            },
            onSessionCompleted: session => {
                this._sessionStore?.recordSession(session).then(updated => {
                    if (Array.isArray(updated) && updated.length > 0) {
                        this._window?.updateSessions(updated);
                        if (!this._isUsingDbus() && session?.phase === FOCUS_PHASES.FOCUS) {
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
                                const noun = translatePlural(this._i18n, 'session', 'sessions', progress.target);
                                this._window?.showToast(
                                    translateText(this._i18n, 'Daily goal reached (%d / %d %s)')
                                        .replace('%d', String(progress.completed))
                                        .replace('%d', String(progress.target))
                                        .replace('%s', noun)
                                );
                            }
                        }
                    } else {
                        this._reloadSessions();
                    }
                });
            },
            onPhaseFinished: ({finishedPhase}) => {
                if (!this._isUsingDbus()) {
                    if (this._soundEnabled)
                        this._audio?.playCompletionChime();
                    const phaseLabel = getPhaseLabel(finishedPhase, this._i18n);
                    this._window?.showToast(
                        translateText(this._i18n, '%s complete').replace('%s', phaseLabel)
                    );
                }
            },
        });

        this._dbus = new FocusDbusClient(this._tracker, {
            onConnectionChanged: connected => {
                if (connected) {
                    const localStatus = this._localTimer?.getState().status;
                    const localActive = localStatus === FOCUS_STATUS.RUNNING ||
                        localStatus === FOCUS_STATUS.PAUSED;
                    if (localActive) {
                        this._holdingLocalTimer = true;
                        this._window?.setHandoffBannerVisible(true);
                    } else {
                        this._holdingLocalTimer = false;
                        this._window?.setHandoffBannerVisible(false);
                    }
                } else {
                    this._holdingLocalTimer = false;
                    this._lastDbusState = null;
                    this._window?.setHandoffBannerVisible(false);
                    const localState = this._localTimer?.getState();
                    this._currentTimerStatus = localState?.status ?? FOCUS_STATUS.IDLE;
                    this._window?.updateTimerState(localState);
                }
                this._syncHeaderStatus();
            },
            onStateChanged: state => {
                this._lastDbusState = state;
                if (!this._isUsingDbus())
                    return;
                if (typeof state?.soundEnabled === 'boolean')
                    this._soundEnabled = state.soundEnabled;
                this._currentTimerStatus = state?.status ?? FOCUS_STATUS.IDLE;
                this._window?.updateTimerState(state);
            },
            onSessionCompleted: () => {
                this._reloadSessions();
            },
        });

        const rootDir = resolveRepoRootDir();
        const iconSearchPath = rootDir
            ? GLib.build_filenamev([rootDir, 'assets', 'icons'])
            : null;

        this._window = new NomonFocusWindow({
            application: this._app,
            tracker: this._tracker,
            iconSearchPath,
            translator: this._i18n,
            callbacks: {
                onToggle: tag => this._toggleTimer(tag),
                onAcceptPrayerSuggestion: (minutes, tag) => this._acceptPrayerSuggestion(minutes, tag),
                onStop: () => {
                    this._window?.hidePrayerSuggestion?.();
                    this._invokeTimerAction('stop timer', () => this._activeTimer?.stop());
                },
                onSkip: () => this._invokeTimerAction('skip phase', () => this._activeTimer?.skip()),
                onExtend: (deltaSec = 300) => this._invokeTimerAction(
                    'extend timer',
                    () => this._activeTimer?.extend?.(deltaSec)
                ),
                onSetPhase: phase => this._invokeTimerAction(
                    'switch phase',
                    () => this._activeTimer?.setPhase(phase)
                ),
                onSetTag: tag => {
                    const result = this._invokeTimerAction(
                        'update tag',
                        () => this._activeTimer?.setTag(tag)
                    );
                    this._persistTagState();
                    return result;
                },
                onTagFilterChanged: () => {},
                onTagRemoved: () => {
                    this._persistTagState();
                },
                onTagsChanged: (tags, hiddenTags) => {
                    this._persistTagState({tags, hiddenTags});
                },
                onSwitchToShellTimer: () => this._switchToShellTimer(),
                onKeepLocalTimer: () => this._keepLocalTimer(),
                onOpenSetup: () => this.openSetupWizard(),
                onDismissFirstRunSetup: () => this._markSetupCompleted(),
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
                    if (this._isUsingDbus())
                        this._runDbusAction('update sound setting', () => this._dbus.setSoundEnabled(next));
                },
                onSelectPreset: async presetId => {
                    const ok = await this._audio.setPreset(presetId);
                    if (!ok && presetId !== 'off' && !this._tracker.disposed)
                        this._window?.showToast(translateText(this._i18n, 'GStreamer ambient audio is unavailable'));
                    return ok;
                },
                onVolumeChanged: vol => {
                    this._audio.setVolume(vol);
                },
            },
        });

        this._attachWindowShortcuts(this._window);
        this._syncHeaderStatus();
        this._window.setSoundEnabled(this._soundEnabled);
        this._window.setDailyGoalSessions(this._dailyGoalSessions);
        this._window.setDurationConfig(this._readLocalTimerConfig());
        const initialState = this._localTimer.getState();
        this._currentTimerStatus = initialState?.status ?? FOCUS_STATUS.IDLE;
        this._window.updateTimerState(initialState);
        this._reloadSessions({immediate: true});
        this._loadCustomTags();

        const setupCompleted = this._settings
            ? Boolean(this._settings.get_boolean('setup-completed'))
            : true;
        this._window.setFirstRunBannerVisible(
            shouldShowFirstRunSetup({setupCompleted, hasSettings: Boolean(this._settings)})
        );
        this._window.present();
    }

    _persistTagState(explicitState = null) {
        if (!this._tagStore || this._tracker?.disposed)
            return;
        const nextState = explicitState
            ? {
                tags: explicitState.tags,
                hiddenTags: explicitState.hiddenTags ?? this._window?.getHiddenTags?.() ?? [],
            }
            : this._window?.getTagStoreState?.();
        if (!nextState)
            return;
        const serialized = serializeTagStoreState(nextState);
        if (serialized === this._lastSavedTagStateJson)
            return;
        this._lastSavedTagStateJson = serialized;
        this._tagStore.saveTagState(nextState);
    }

    _loadCustomTags() {
        if (!this._tagStore || this._tracker.disposed)
            return;
        const cancellable = this._tracker.createCancellable();
        this._tagStore.loadTagState(cancellable)
            .then(state => {
                if (this._tracker.disposed || cancellable.is_cancelled() || !state)
                    return;
                this._lastSavedTagStateJson = serializeTagStoreState(state);
                if (state.tags.length > 0 || state.hiddenTags.length > 0)
                    this._window?.setTagState(state);
            })
            .catch(() => {})
            .finally(() => {
                this._tracker.releaseCancellable(cancellable);
            });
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
            this._window?.showToast(translateText(this._i18n, 'Durations saved — applies on next phase or reset'));
    }

    _readLocalTimerConfig() {
        return readFocusTimerConfig(this._settings);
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
        this._window?.setFirstRunBannerVisible(false);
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

        if (this._isUsingDbus())
            this._runDbusAction('update sound setting', () => this._dbus.setSoundEnabled(values.soundEnabled));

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
        this._window?.showToast(translateText(this._i18n, 'Focus setup saved'));
    }

    openSetupWizard() {
        if (!this._window || this._tracker.disposed)
            return;

        this._window.presentSetupDialog({
            initialValues: this._readSetupValues(),
            shellConnected: Boolean(this._dbus?.isConnected),
            hasSettings: Boolean(this._settings),
            onComplete: values => this._applySetupValues(values),
            onSkip: () => this._markSetupCompleted(),
        });
    }

    async openFullSettingsInManager({launchManagerFn = launchNomonManager} = {}) {
        if (this._tracker.disposed)
            return {ok: false, argv: null, reason: 'Application is closing.'};

        const scope = this._tracker.createScope();
        const cancellable = scope.createCancellable();
        try {
            const repoRoot = resolveRepoRootDir();
            const extensionPath = repoRoot
                ? GLib.build_filenamev([repoRoot, 'extensions', 'focus'])
                : null;
            const result = await launchManagerFn('focus', {
                cancellable,
                extensionPath,
            });
            if (this._tracker.disposed || scope.disposed)
                return result;
            if (!result?.ok) {
                this._window?.showToast?.(
                    result?.reason || 'Nomon Manager could not be launched.'
                );
            }
            return result;
        } catch (err) {
            const message = err?.message || String(err);
            if (!this._tracker.disposed)
                this._window?.showToast?.(`Could not open Nomon Manager: ${message}`);
            return {ok: false, argv: null, reason: message};
        } finally {
            scope.dispose();
        }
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
