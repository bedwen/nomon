/**
 * extensions/focus/extension.js
 *
 * Thin composition root for Nomon Focus (focus@nomon.local).
 * Wires decoupled services and the floating capsule view via dependency
 * injection and guarantees deterministic teardown in disable().
 */

import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {createDbusProxy, dbusCall} from './lib/shared/async.js';
import {DbusCompanionBridge} from './lib/shared/dbusCompanionBridge.js';
import {ResourceTracker, isObjectDisposed} from './lib/shared/lifecycle.js';
import {computeFocusStats, toLocalDateKey} from './lib/shared/focusSessionsLogic.js';
import {FOCUS_PHASES, FOCUS_STATUS} from './lib/shared/focusTimerLogic.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';

import {FocusAppLauncherService} from './services/focusAppLauncherService.js';
import {FocusBreakAlertService} from './services/focusBreakAlertService.js';
import {FocusDailyGoalService} from './services/focusDailyGoalService.js';
import {FocusDbusService} from './services/focusDbusService.js';
import {FocusDndService} from './services/focusDndService.js';
import {FocusFeedbackService} from './services/focusFeedbackService.js';
import {FocusFullscreenService} from './services/focusFullscreenService.js';
import {FocusHostMonitorService} from './services/focusHostMonitorService.js';
import {FocusKeybindingService} from './services/focusKeybindingService.js';
import {FocusLockscreenService} from './services/focusLockscreenService.js';
import {FocusStorageService} from './services/focusStorageService.js';
import {FocusTimerService} from './services/focusTimerService.js';
import {BREAK_ALERT_MODES} from './logic/focusBreakAlertLogic.js';
import {
    computePrayerAdjustedDuration,
    formatPrayerSuggestionMessage,
    parseSalahStateForFocus,
} from './logic/salahFocusLogic.js';
import {FocusBreakBannerView} from './ui/focusBreakBannerView.js';
import {FocusBreakOverlayView} from './ui/focusBreakOverlayView.js';
import {FocusCapsuleView} from './ui/focusCapsuleView.js';

export default class NomonFocusExtension extends Extension {
    enable() {
        this.initTranslations();
        this._translator = {
            t: s => this.gettext(s),
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        new ShellThemeService(this._tracker, 'focus');

        const storageService = new FocusStorageService(this._tracker);
        const dndService = new FocusDndService(this._tracker, this._settings);
        const feedbackService = new FocusFeedbackService(this._settings, {
            translator: this._translator,
        });
        const dailyGoalService = new FocusDailyGoalService(this._tracker, this._settings, {
            onGoalReached: ({progress, locked}) => {
                feedbackService.notifyDailyGoalReached(progress, {locked});
            },
        });
        const appLauncher = new FocusAppLauncherService();

        let dbusService = null;
        let capsuleView = null;
        let lockscreenService = null;
        let breakAlertService = null;
        let breakOverlayView = null;
        let breakBannerView = null;
        let insetProfileApplied = false;
        let prayerNotificationSource = null;

        const insetBridge = new DbusCompanionBridge(this._tracker, {
            extensionUuid: 'inset@nomon.local',
            dbusName: 'org.nomon.Inset',
            dbusPath: '/org/nomon/Inset',
            dbusInterface: 'org.nomon.Inset',
            createDbusProxy,
            dbusCall,
            extensionManager: Main.extensionManager,
            onUnavailable: () => {
                insetProfileApplied = false;
            },
        });

        const salahBridge = new DbusCompanionBridge(this._tracker, {
            extensionUuid: 'salah@nomon.local',
            dbusName: 'org.nomon.Salah',
            dbusPath: '/org/nomon/Salah',
            dbusInterface: 'org.nomon.Salah',
            createDbusProxy,
            dbusCall,
            extensionManager: Main.extensionManager,
        });

        const restoreInsetProfile = () => {
            if (!insetProfileApplied)
                return;
            insetProfileApplied = false;
            insetBridge.invoke('RestorePreviousProfile', {
                replyType: '(b)',
                timeoutMs: 2000,
            });
        };

        const syncInsetFocusMode = state => {
            const enabled = Boolean(this._settings?.get_boolean('synergy-inset-focus-mode'));
            if (!enabled || !insetBridge.available) {
                if (!enabled)
                    restoreInsetProfile();
                return;
            }
            const shouldApply = state?.phase === FOCUS_PHASES.FOCUS &&
                state?.status === FOCUS_STATUS.RUNNING;
            if (shouldApply && !insetProfileApplied) {
                const profileId = (this._settings?.get_string('synergy-inset-focus-profile') || 'zen').trim() || 'zen';
                insetProfileApplied = true;
                insetBridge.call('ApplyProfile', {
                    parameters: new GLib.Variant('(s)', [profileId]),
                    replyType: '(b)',
                    timeoutMs: 2000,
                })?.then(reply => {
                    const [ok] = reply?.deepUnpack?.() ?? [false];
                    if (!ok)
                        insetProfileApplied = false;
                })?.catch(() => {
                    insetProfileApplied = false;
                });
            } else if (!shouldApply && (
                state?.phase !== FOCUS_PHASES.FOCUS ||
                state?.status === FOCUS_STATUS.IDLE
            )) {
                restoreInsetProfile();
            }
        };

        this._tracker.connect(this._settings, 'changed::synergy-inset-focus-mode', () => {
            if (!this._settings?.get_boolean('synergy-inset-focus-mode'))
                restoreInsetProfile();
            else
                syncInsetFocusMode(timerService.getState());
        });

        this._tracker.addCleanup(() => {
            restoreInsetProfile();
            const source = prayerNotificationSource;
            prayerNotificationSource = null;
            if (source && !isObjectDisposed(source)) {
                try {
                    source.destroy();
                } catch {
                    // Already destroyed
                }
            }
        });

        const showPrayerSuggestionNotification = (suggestion, tag) => {
            if (this._tracker?.disposed || !suggestion?.shouldSuggest)
                return;
            try {
                if (!prayerNotificationSource || isObjectDisposed(prayerNotificationSource)) {
                    prayerNotificationSource = new MessageTray.Source({
                        title: 'Nomon Focus',
                        iconName: 'alarm-symbolic',
                    });
                    const src = prayerNotificationSource;
                    this._tracker.connect(src, 'destroy', () => {
                        if (prayerNotificationSource === src)
                            prayerNotificationSource = null;
                    });
                    Main.messageTray.add(src);
                }
                const notification = new MessageTray.Notification({
                    source: prayerNotificationSource,
                    title: 'Prayer-Aware Focus',
                    body: formatPrayerSuggestionMessage(suggestion),
                });
                notification.addAction(`Run ${suggestion.suggestedMinutes} min`, () => {
                    if (!this._tracker?.disposed)
                        timerService.startWithDurationMinutes(suggestion.suggestedMinutes, tag);
                });
                prayerNotificationSource.addNotification(notification);
            } catch {
                // Best-effort notification
            }
        };

        const checkPrayerSuggestionAsync = async (tag, plannedMinutes) => {
            if (
                this._tracker?.disposed ||
                !this._settings?.get_boolean('synergy-salah-aware') ||
                !salahBridge.available
            ) {
                return;
            }
            try {
                const reply = await salahBridge.call('GetState', {
                    replyType: '(s)',
                    timeoutMs: 2000,
                });
                if (this._tracker?.disposed)
                    return;
                const [raw] = reply?.deepUnpack?.() ?? ['{}'];
                const parsed = parseSalahStateForFocus(raw);
                if (!parsed)
                    return;
                const bufferMinutes = this._settings.get_int('synergy-salah-buffer-minutes');
                const suggestion = computePrayerAdjustedDuration({
                    plannedMinutes,
                    minutesUntilNextPrayer: parsed.minutesUntilNextPrayer,
                    bufferMinutes,
                    prayerName: parsed.prayerName,
                });
                if (suggestion.shouldSuggest)
                    showPrayerSuggestionNotification(suggestion, tag);
            } catch {
                // Salah unavailable or timed out
            }
        };

        let lastTimerStatus = FOCUS_STATUS.IDLE;
        const timerService = new FocusTimerService(this._tracker, this._settings, {
            onStateChanged: state => {
                const wasIdle = lastTimerStatus === FOCUS_STATUS.IDLE;
                lastTimerStatus = state?.status ?? FOCUS_STATUS.IDLE;
                dndService.sync(state);
                syncInsetFocusMode(state);
                if (
                    wasIdle &&
                    state?.status === FOCUS_STATUS.RUNNING &&
                    state?.phase === FOCUS_PHASES.FOCUS
                ) {
                    const plannedMinutes = Math.max(1, Math.round((state.totalSec ?? 0) / 60));
                    checkPrayerSuggestionAsync(state.tag, plannedMinutes).catch(() => {});
                }
                lockscreenService?.onTimerStateChanged(state);
                capsuleView?.updateTimerState(state);
                breakAlertService?.updateTimerState(state);
                dbusService?.emitStateChanged(state);
            },
            onSessionCompleted: session => {
                storageService.recordSession(session).then(updatedSessions => {
                    if (
                        this._tracker?.disposed ||
                        !Array.isArray(updatedSessions) ||
                        session?.phase !== FOCUS_PHASES.FOCUS
                    ) {
                        return;
                    }
                    const nowDate = session?.endedAt ? new Date(session.endedAt) : new Date();
                    const stats = computeFocusStats(updatedSessions, nowDate);
                    const locked = lockscreenService?.isLocked() ?? false;
                    dailyGoalService.handleFocusSessionCompleted({
                        todaySessions: stats.todaySessions,
                        todayDateKey: toLocalDateKey(nowDate),
                        previousTodaySessions: Math.max(0, stats.todaySessions - 1),
                        locked,
                    });
                }).catch(() => {});
                dbusService?.emitSessionCompleted(session);
            },
            onPhaseFinished: info => {
                const locked = lockscreenService?.isLocked() ?? false;
                const presentation = breakAlertService?.onPhaseFinished(info);
                const suppressNotification = Boolean(presentation?.visible);
                feedbackService.notifyPhaseFinished(info, {locked, suppressNotification});
            },
        });

        const openCompanionApp = () => {
            const opened = appLauncher.open();
            if (!opened)
                feedbackService.notifyAppUnavailable();
            return opened;
        };

        capsuleView = new FocusCapsuleView(this._tracker, this._settings, {
            onToggle: () => timerService.toggle(),
            onSkip: () => timerService.skip(),
            onExtend: deltaSec => timerService.extend(deltaSec),
            onOpenApp: () => openCompanionApp(),
            onToggleSound: () => {
                const current = this._settings.get_boolean('sound-enabled');
                timerService.setSoundEnabled(!current);
            },
        });

        breakOverlayView = new FocusBreakOverlayView(this._tracker, {
            onStartBreak: () => breakAlertService?.startBreak(),
            onSnooze: () => breakAlertService?.snoozeBreak(),
            onSkipBreak: () => breakAlertService?.skipBreak(),
            onDismiss: () => breakAlertService?.dismiss(),
        });

        breakBannerView = new FocusBreakBannerView(this._tracker, this._settings, {
            onStartBreak: () => breakAlertService?.startBreak(),
            onSnooze: () => breakAlertService?.snoozeBreak(),
            onDismiss: () => breakAlertService?.dismiss(),
        });

        breakAlertService = new FocusBreakAlertService(this._tracker, this._settings, {
            onStartBreak: () => timerService.start(),
            onPauseBreak: () => timerService.pause(),
            onSkipBreak: () => timerService.setPhase(FOCUS_PHASES.FOCUS),
            onPresentationChanged: presentation => {
                if (presentation.visible && presentation.mode === BREAK_ALERT_MODES.OVERLAY) {
                    breakBannerView.hide({immediate: true});
                    breakOverlayView.show({
                        breakPhase: presentation.breakPhase,
                        timerState: presentation.timerState,
                    });
                } else if (presentation.visible && presentation.mode === BREAK_ALERT_MODES.BANNER) {
                    breakOverlayView.hide();
                    breakBannerView.show({
                        breakPhase: presentation.breakPhase,
                        timerState: presentation.timerState,
                    });
                } else {
                    const immediate = presentation.suppressedReason === 'lockscreen';
                    breakOverlayView.hide();
                    breakBannerView.hide({immediate});
                }
            },
        });

        const hostMonitor = new FocusHostMonitorService(this._tracker, hostState => {
            capsuleView.updateHostState(hostState);
        });

        capsuleView.updateHostState(hostMonitor.getState());
        capsuleView.updateTimerState(timerService.getState());

        const fullscreenService = new FocusFullscreenService(this._tracker, fullscreenState => {
            capsuleView.updateFullscreen(fullscreenState.primaryFullscreen);
            breakAlertService.updateFullscreen(fullscreenState);
        });
        fullscreenService.sync();

        lockscreenService = new FocusLockscreenService(this._tracker, this._settings, {
            getTimerStatus: () => timerService.getState().status,
            onLockStateChanged: locked => {
                capsuleView.updateLocked(locked);
                breakAlertService.updateLocked(locked);
            },
            onPauseForLock: () => timerService.pause(),
            onResumeFromLock: () => timerService.start(),
        });
        lockscreenService.sync();

        new FocusKeybindingService(this._tracker, this._settings, {
            onToggle: () => timerService.toggle(),
        });

        dbusService = new FocusDbusService(this._tracker, {
            getState: () => timerService.getState(),
            onStart: tag => timerService.start(tag),
            onStartWithDuration: (minutes, tag) => timerService.startWithDurationMinutes(minutes, tag),
            onPause: () => timerService.pause(),
            onToggle: () => timerService.toggle(),
            onStop: () => timerService.stop(),
            onSkip: () => timerService.skip(),
            onExtend: deltaSec => timerService.extend(deltaSec),
            onSetTag: tag => timerService.setTag(tag),
            onSetPhase: phase => timerService.setPhase(phase),
            onSetSoundEnabled: enabled => timerService.setSoundEnabled(enabled),
            onOpenApp: () => openCompanionApp(),
            onHostAnchor: anchor => hostMonitor.setHostAnchor(anchor),
        });
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
