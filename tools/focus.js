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

import {FOCUS_STATUS, getPhaseLabel} from '../shared/focusTimerLogic.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {AmbientAudioService} from './focus/services/ambientAudioService.js';
import {FocusDbusClient} from './focus/services/focusDbusClient.js';
import {FocusSessionFileService} from './focus/services/focusSessionFileService.js';
import {LocalFocusTimerService} from './focus/services/localFocusTimerService.js';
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

    get _activeTimer() {
        return this._dbus?.isConnected ? this._dbus : this._localTimer;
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

        this._audio = new AmbientAudioService(this._tracker);
        this._settings = loadFocusSettings();
        this._soundEnabled = this._settings
            ? Boolean(this._settings.get_boolean('sound-enabled'))
            : false;

        if (this._settings) {
            this._tracker.connect(this._settings, 'changed::sound-enabled', () => {
                this._soundEnabled = Boolean(this._settings.get_boolean('sound-enabled'));
                this._window?.setSoundEnabled(this._soundEnabled);
            });
        }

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
                    this._window?.updateTimerState(this._localTimer?.getState());
                }
            },
            onStateChanged: state => {
                if (typeof state?.soundEnabled === 'boolean')
                    this._soundEnabled = state.soundEnabled;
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
                onStop: () => this._activeTimer?.stop(),
                onSkip: () => this._activeTimer?.skip(),
                onSetPhase: phase => this._activeTimer?.setPhase(phase),
                onSetTag: tag => this._activeTimer?.setTag(tag),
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
        this._window.updateTimerState(this._localTimer.getState());
        this._reloadSessions({immediate: true});
        this._window.present();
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
