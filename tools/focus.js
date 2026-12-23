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
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {FOCUS_STATUS, getPhaseLabel} from '../shared/focusTimerLogic.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {AmbientAudioService} from './focus/services/ambientAudioService.js';
import {FocusDbusClient} from './focus/services/focusDbusClient.js';
import {FocusSessionFileService} from './focus/services/focusSessionFileService.js';
import {LocalFocusTimerService} from './focus/services/localFocusTimerService.js';
import {NomonFocusWindow} from './focus/ui/focusWindow.js';

export class NomonFocusApp {
    constructor() {
        this._tracker = new ResourceTracker();
        this._window = null;
        this._dbus = null;
        this._localTimer = null;
        this._sessionStore = null;
        this._audio = null;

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
    }

    _attachWindowShortcuts(window) {
        const gtkWin = window?.gtkWindow;
        if (!gtkWin)
            return;

        const keyController = new Gtk.EventControllerKey();
        this._tracker.connect(keyController, 'key-pressed', (_ctrl, keyval, _keycode, state) => {
            const mods = state & Gtk.accelerator_get_default_mod_mask();
            if (mods !== 0)
                return false;

            if (keyval === Gdk.KEY_Escape) {
                if (window.isTagPopoverOpen()) {
                    window.dismissTagPopover();
                    return true;
                }
                window.close();
                return true;
            }

            if (keyval === Gdk.KEY_space) {
                if (window.isTagPopoverOpen() || window.isTextInputFocused())
                    return false;
                this._toggleTimer(window.selectedTag);
                return true;
            }

            return false;
        });
        gtkWin.add_controller(keyController);
    }

    _toggleTimer(tag) {
        if (this._dbus?.isConnected) {
            this._dbus.getState().then(state => {
                if (state?.status === FOCUS_STATUS.RUNNING)
                    return this._dbus.pause();
                return this._dbus.start(tag);
            }).catch(() => {});
        } else if (this._localTimer) {
            const local = this._localTimer.getState();
            if (local.status === FOCUS_STATUS.RUNNING)
                this._localTimer.pause();
            else
                this._localTimer.start(tag);
        }
    }

    run(argv = []) {
        return this._app.run(argv);
    }

    _onShutdown() {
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

        this._audio = new AmbientAudioService(this._tracker);

        this._sessionStore = new FocusSessionFileService(this._tracker, {
            onChanged: () => this._reloadSessions(),
        });

        this._localTimer = new LocalFocusTimerService(this._tracker, {
            onStateChanged: state => {
                if (!this._dbus?.isConnected)
                    this._window?.updateTimerState(state);
            },
            onSessionCompleted: session => {
                this._sessionStore?.recordSession(session).then(updated => {
                    if (Array.isArray(updated) && updated.length > 0)
                        this._window?.updateSessions(updated);
                    else
                        this._reloadSessions();
                });
            },
            onPhaseFinished: ({finishedPhase}) => {
                if (!this._dbus?.isConnected) {
                    this._audio?.playCompletionChime();
                    this._window?.showToast(`${getPhaseLabel(finishedPhase)} complete`);
                }
            },
        });

        this._dbus = new FocusDbusClient(this._tracker, {
            onConnectionChanged: connected => {
                this._window?.setSyncedMode(connected);
                if (connected) {
                    // Stop any local timer so the Shell timer is the single source of truth
                    if (this._localTimer?.getState().status !== FOCUS_STATUS.IDLE)
                        this._localTimer?.stop();
                } else {
                    this._window?.updateTimerState(this._localTimer?.getState());
                }
            },
            onStateChanged: state => {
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
                onStop: () => {
                    if (this._dbus.isConnected)
                        this._dbus.stop();
                    else
                        this._localTimer.stop();
                },
                onSkip: () => {
                    if (this._dbus.isConnected)
                        this._dbus.skip();
                    else
                        this._localTimer.skip();
                },
                onSetPhase: phase => {
                    if (this._dbus.isConnected)
                        this._dbus.setPhase(phase);
                    else
                        this._localTimer.setPhase(phase);
                },
                onSetTag: tag => {
                    if (this._dbus.isConnected)
                        this._dbus.setTag(tag);
                    else
                        this._localTimer.setTag(tag);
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
        this._window.setSyncedMode(this._dbus.isConnected);
        this._window.updateTimerState(this._localTimer.getState());
        this._reloadSessions();
        this._window.present();
    }

    _reloadSessions() {
        if (!this._sessionStore || this._tracker.disposed)
            return;
        const cancellable = this._tracker.createCancellable();
        this._sessionStore.loadSessions(cancellable)
            .then(sessions => {
                if (!this._tracker.disposed)
                    this._window?.updateSessions(sessions);
            })
            .catch(() => {});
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
