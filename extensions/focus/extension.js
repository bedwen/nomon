/**
 * extensions/focus/extension.js
 *
 * Thin composition root for Nomon Focus (focus@nomon.local).
 * Wires decoupled services and the floating capsule view via dependency
 * injection and guarantees deterministic teardown in disable().
 */

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {computeFocusStats, toLocalDateKey} from './lib/shared/focusSessionsLogic.js';
import {FOCUS_PHASES} from './lib/shared/focusTimerLogic.js';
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
import {FocusBreakBannerView} from './ui/focusBreakBannerView.js';
import {FocusBreakOverlayView} from './ui/focusBreakOverlayView.js';
import {FocusCapsuleView} from './ui/focusCapsuleView.js';

export default class NomonFocusExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        new ShellThemeService(this._tracker, 'focus');

        const storageService = new FocusStorageService(this._tracker);
        const dndService = new FocusDndService(this._tracker, this._settings);
        const feedbackService = new FocusFeedbackService(this._settings);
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

        const timerService = new FocusTimerService(this._tracker, this._settings, {
            onStateChanged: state => {
                dndService.sync(state);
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
                feedbackService.notifyPhaseFinished(info, {locked});
                breakAlertService?.onPhaseFinished(info);
            },
        });

        capsuleView = new FocusCapsuleView(this._tracker, this._settings, {
            onToggle: () => timerService.toggle(),
            onSkip: () => timerService.skip(),
            onExtend: deltaSec => timerService.extend(deltaSec),
            onOpenApp: () => appLauncher.open(),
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
            onSkipBreak: () => timerService.skip(),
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

        const fullscreenService = new FocusFullscreenService(this._tracker, inFullscreen => {
            capsuleView.updateFullscreen(inFullscreen);
            breakAlertService.updateFullscreen(inFullscreen);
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
            onPause: () => timerService.pause(),
            onToggle: () => timerService.toggle(),
            onStop: () => timerService.stop(),
            onSkip: () => timerService.skip(),
            onExtend: deltaSec => timerService.extend(deltaSec),
            onSetTag: tag => timerService.setTag(tag),
            onSetPhase: phase => timerService.setPhase(phase),
            onSetSoundEnabled: enabled => timerService.setSoundEnabled(enabled),
            onOpenApp: () => appLauncher.open(),
            onHostAnchor: anchor => hostMonitor.setHostAnchor(anchor),
        });
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
