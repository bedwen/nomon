/**
 * extensions/focus/extension.js
 *
 * Thin composition root for Nomon Focus (focus@nomon.local).
 * Wires decoupled services and the floating capsule view via dependency
 * injection and guarantees deterministic teardown in disable().
 */

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';

import {FocusAppLauncherService} from './services/focusAppLauncherService.js';
import {FocusDbusService} from './services/focusDbusService.js';
import {FocusDndService} from './services/focusDndService.js';
import {FocusFeedbackService} from './services/focusFeedbackService.js';
import {FocusFullscreenService} from './services/focusFullscreenService.js';
import {FocusHostMonitorService} from './services/focusHostMonitorService.js';
import {FocusKeybindingService} from './services/focusKeybindingService.js';
import {FocusStorageService} from './services/focusStorageService.js';
import {FocusTimerService} from './services/focusTimerService.js';
import {FocusCapsuleView} from './ui/focusCapsuleView.js';

export default class NomonFocusExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();

        const storageService = new FocusStorageService(this._tracker);
        const dndService = new FocusDndService(this._tracker, this._settings);
        const feedbackService = new FocusFeedbackService(this._settings);
        const appLauncher = new FocusAppLauncherService();

        let dbusService = null;
        let capsuleView = null;

        const timerService = new FocusTimerService(this._tracker, this._settings, {
            onStateChanged: state => {
                dndService.sync(state);
                capsuleView?.updateTimerState(state);
                dbusService?.emitStateChanged(state);
            },
            onSessionCompleted: session => {
                storageService.recordSession(session);
                dbusService?.emitSessionCompleted(session);
            },
            onPhaseFinished: info => {
                feedbackService.notifyPhaseFinished(info);
            },
        });

        capsuleView = new FocusCapsuleView(this._tracker, this._settings, {
            onToggle: () => timerService.toggle(),
            onSkip: () => timerService.skip(),
            onOpenApp: () => appLauncher.open(),
        });

        const hostMonitor = new FocusHostMonitorService(this._tracker, hostState => {
            capsuleView.updateHostState(hostState);
        });

        capsuleView.updateHostState(hostMonitor.getState());
        capsuleView.updateTimerState(timerService.getState());

        const fullscreenService = new FocusFullscreenService(this._tracker, inFullscreen => {
            capsuleView.updateFullscreen(inFullscreen);
        });
        fullscreenService.sync();

        this._tracker.connect(this._settings, 'changed::auto-dnd', () => {
            dndService.sync(timerService.getState());
        });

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
            onSetTag: tag => timerService.setTag(tag),
            onSetPhase: phase => timerService.setPhase(phase),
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
