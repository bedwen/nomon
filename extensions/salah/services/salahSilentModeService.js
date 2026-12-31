/**
 * extensions/salah/services/salahSilentModeService.js
 *
 * Opt-in Silent Prayer Mode service:
 * - Mutes/unmutes system output audio via GNOME Shell's public Volume/Gvc mixer
 *   control (graceful no-op in headless/test environments).
 * - Sends async MPRIS `Pause` D-Bus calls via `shared/async.js` when enabled.
 * - Schedules auto-restore with `ResourceTracker` timeout.
 * - Detects manual user unmute on the sink so timer expiry never overrides it.
 * - Cleanly restores audio and releases all resources in `disable()`/`dispose()`.
 */

import GLib from 'gi://GLib';

const {dbusCall, dbusGetProperty} = await import('../lib/shared/async.js')
    .catch(() => import('../../../shared/async.js'));
const Volume = await import('resource:///org/gnome/shell/ui/status/volume.js')
    .catch(() => null);

import {
    DEFAULT_SILENT_MODE_DURATION_MINUTES,
    activateSilentMode,
    clampSilentModeDurationMinutes,
    createSilentModeState,
    getRemainingSeconds,
    markManualUnmute,
    restoreSilentMode,
    shouldAutoRestore,
} from '../logic/salahSilentModeLogic.js';

const DBUS_SERVICE = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const DBUS_INTERFACE = 'org.freedesktop.DBus';
const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const MPRIS_CALL_TIMEOUT_MS = 2000;

function defaultGetMixerControl() {
    try {
        return Volume?.getMixerControl?.() ?? null;
    } catch {
        return null;
    }
}

export class SalahSilentModeService {
    constructor(
        tracker,
        settings,
        {
            getMixerControl = defaultGetMixerControl,
            dbusCallFn = dbusCall,
            dbusGetPropertyFn = dbusGetProperty,
            nowMsFn = () => Date.now(),
            onStateChanged = null,
        } = {}
    ) {
        this._tracker = tracker;
        this._settings = settings;
        this._getMixerControl = getMixerControl;
        this._dbusCall = dbusCallFn;
        this._dbusGetProperty = dbusGetPropertyFn;
        this._nowMs = nowMsFn;
        this._onStateChanged = onStateChanged;

        this._state = createSilentModeState();
        this._restoreTimerId = 0;
        this._sinkScope = null;
        this._settingMuteInternally = false;
        this._disposed = false;

        this._tracker?.addCleanup(() => this.dispose());
    }

    getState() {
        return this._state;
    }

    isActive() {
        return Boolean(this._state.active);
    }

    getRemainingSeconds(nowMs = this._nowMs()) {
        return getRemainingSeconds(this._state, nowMs);
    }

    _readDurationMinutes(overrideMinutes) {
        if (typeof overrideMinutes === 'number' && Number.isFinite(overrideMinutes))
            return clampSilentModeDurationMinutes(overrideMinutes);
        try {
            return clampSilentModeDurationMinutes(
                this._settings?.get_int?.('silent-mode-duration-minutes') ??
                DEFAULT_SILENT_MODE_DURATION_MINUTES
            );
        } catch {
            return DEFAULT_SILENT_MODE_DURATION_MINUTES;
        }
    }

    _readPauseMedia(overridePauseMedia) {
        if (typeof overridePauseMedia === 'boolean')
            return overridePauseMedia;
        try {
            return Boolean(this._settings?.get_boolean?.('silent-mode-pause-media') ?? true);
        } catch {
            return true;
        }
    }

    _getDefaultSink() {
        try {
            const control = this._getMixerControl?.() ?? null;
            return control?.get_default_sink?.() ?? null;
        } catch {
            return null;
        }
    }

    _setSinkMuted(sink, muted) {
        if (!sink || typeof sink.change_is_muted !== 'function')
            return false;
        this._settingMuteInternally = true;
        try {
            sink.change_is_muted(Boolean(muted));
            return true;
        } catch {
            return false;
        } finally {
            this._settingMuteInternally = false;
        }
    }

    _clearRestoreTimer() {
        if (this._restoreTimerId) {
            this._tracker?.removeSource?.(this._restoreTimerId);
            this._restoreTimerId = 0;
        }
    }

    _detachSinkWatcher() {
        if (this._sinkScope) {
            this._sinkScope.dispose();
            this._sinkScope = null;
        }
    }

    _attachSinkWatcher(sink) {
        this._detachSinkWatcher();
        if (!sink || !this._tracker || typeof sink.connect !== 'function')
            return;

        this._sinkScope = this._tracker.createScope();
        this._sinkScope.connect(sink, 'notify::is-muted', () => {
            if (this._disposed || this._settingMuteInternally)
                return;
            if (!this._state.active || !this._state.mutedByUs)
                return;
            if (!Boolean(sink.is_muted))
                this.markUserManualUnmute();
        });
    }

    /**
     * Records a manual user unmute so timer expiration never re-mutes or
     * overwrites audio state.
     */
    markUserManualUnmute() {
        if (this._disposed || !this._state.active)
            return this._state;
        this._clearRestoreTimer();
        this._detachSinkWatcher();
        this._state = markManualUnmute(this._state);
        this._onStateChanged?.(this._state);
        return this._state;
    }

    async _pausePlayingMprisPlayers() {
        if (this._disposed)
            return [];

        const cancellable = this._tracker?.createCancellable?.() ?? null;
        const pausedPlayers = [];
        try {
            const reply = await this._dbusCall(
                DBUS_SERVICE,
                DBUS_PATH,
                DBUS_INTERFACE,
                'ListNames',
                {
                    replyType: '(as)',
                    timeoutMs: MPRIS_CALL_TIMEOUT_MS,
                    cancellable,
                }
            );
            if (this._disposed)
                return [];

            const unpacked = reply && typeof reply.deepUnpack === 'function'
                ? reply.deepUnpack()
                : reply;
            const names = Array.isArray(unpacked?.[0]) ? unpacked[0] : (Array.isArray(unpacked) ? unpacked : []);
            const mprisNames = names.filter(
                name => typeof name === 'string' && name.startsWith(MPRIS_PREFIX)
            );

            for (const busName of mprisNames) {
                if (this._disposed || cancellable?.is_cancelled?.())
                    break;
                try {
                    const status = await this._dbusGetProperty(
                        busName,
                        MPRIS_PATH,
                        MPRIS_PLAYER_IFACE,
                        'PlaybackStatus',
                        {
                            timeoutMs: MPRIS_CALL_TIMEOUT_MS,
                            cancellable,
                        }
                    );
                    if (status !== 'Playing')
                        continue;

                    await this._dbusCall(
                        busName,
                        MPRIS_PATH,
                        MPRIS_PLAYER_IFACE,
                        'Pause',
                        {
                            parameters: null,
                            timeoutMs: MPRIS_CALL_TIMEOUT_MS,
                            cancellable,
                        }
                    );
                    pausedPlayers.push(busName);
                } catch {
                    // Player disappeared or does not support Pause
                }
            }
        } catch {
            // Session D-Bus unavailable in headless environment
        } finally {
            if (cancellable)
                this._tracker?.releaseCancellable?.(cancellable);
        }

        return pausedPlayers;
    }

    /**
     * Activates Silent Prayer Mode: mutes output audio (if not already muted),
     * optionally pauses playing MPRIS players asynchronously, and schedules
     * automatic restore after `durationMinutes`.
     *
     * @param {object} [options]
     * @param {number} [options.durationMinutes]
     * @param {boolean} [options.pauseMedia]
     * @returns {Promise<object>}
     */
    async activate({durationMinutes, pauseMedia} = {}) {
        if (this._disposed)
            return this._state;

        const safeDuration = this._readDurationMinutes(durationMinutes);
        const shouldPauseMedia = this._readPauseMedia(pauseMedia);
        const nowMs = this._nowMs();

        const sink = this._getDefaultSink();
        const wasAlreadyMuted = Boolean(sink?.is_muted);

        if (sink && !wasAlreadyMuted)
            this._setSinkMuted(sink, true);

        const pausedMprisPlayers = shouldPauseMedia
            ? await this._pausePlayingMprisPlayers()
            : [];

        if (this._disposed) {
            if (sink && !wasAlreadyMuted)
                this._setSinkMuted(sink, false);
            return this._state;
        }

        this._state = activateSilentMode(this._state, {
            nowMs,
            durationMinutes: safeDuration,
            wasAlreadyMuted,
            pausedMprisPlayers,
        });

        if (this._state.mutedByUs && sink)
            this._attachSinkWatcher(sink);

        this._scheduleRestoreTimer(safeDuration * 60);
        this._onStateChanged?.(this._state);
        return this._state;
    }

    _scheduleRestoreTimer(durationSec) {
        this._clearRestoreTimer();
        if (this._disposed || !this._tracker)
            return;

        const safeSec = Math.max(1, Math.ceil(durationSec));
        this._restoreTimerId = this._tracker.timeoutSeconds(safeSec, () => {
            this._restoreTimerId = 0;
            this._onRestoreTimeout();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onRestoreTimeout() {
        if (this._disposed)
            return;

        if (shouldAutoRestore(this._state, this._nowMs())) {
            this.restore({manual: false});
            return;
        }

        // User manually unmuted or audio was already muted beforehand: reset without touching audio.
        this._detachSinkWatcher();
        this._state = restoreSilentMode();
        this._onStateChanged?.(this._state);
    }

    /**
     * Immediately restores system audio if Nomon Salah muted it and the user
     * has not manually unmuted beforehand. Resets silent mode state.
     *
     * @param {object} [options]
     * @param {boolean} [options.manual=false]
     * @returns {boolean} True if system audio was unmuted.
     */
    restore({manual = false} = {}) {
        this._clearRestoreTimer();
        this._detachSinkWatcher();

        let restoredAudio = false;
        const canRestore = manual
            ? Boolean(this._state.active && this._state.mutedByUs)
            : Boolean(this._state.active && this._state.mutedByUs && !this._state.userManuallyUnmuted);

        if (canRestore) {
            const sink = this._getDefaultSink();
            if (sink && Boolean(sink.is_muted))
                restoredAudio = this._setSinkMuted(sink, false);
        }

        this._state = restoreSilentMode();
        this._onStateChanged?.(this._state);
        return restoredAudio;
    }

    dispose() {
        if (this._disposed)
            return;
        this.restore({manual: false});
        this._disposed = true;
        this._onStateChanged = null;
        this._getMixerControl = null;
    }
}
