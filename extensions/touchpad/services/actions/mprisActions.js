/**
 * extensions/touchpad/services/actions/mprisActions.js
 *
 * Domain action handler for MPRIS2 media playback commands using
 * async D-Bus helpers (`dbusCall`, `dbusGetProperty`) with cancellable tracking.
 */

import GLib from 'gi://GLib';

import {dbusCall, dbusGetProperty} from '../../lib/shared/async.js';
import {clamp} from '../../logic/actionRegistryLogic.js';

const DBUS_BUS_NAME = 'org.freedesktop.DBus';
const DBUS_OBJECT_PATH = '/org/freedesktop/DBus';
const DBUS_INTERFACE = 'org.freedesktop.DBus';
const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_OBJECT_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_INTERFACE = 'org.mpris.MediaPlayer2.Player';
const MPRIS_TIMEOUT_MS = 1500;
const SEEK_SCALE_US = 30_000_000;
const SEEK_THROTTLE_MS = 80;

export function createMprisActions({tracker}) {
    let disposed = false;
    let pendingSeekUs = 0;

    const dispatchMprisAsync = async (method, cancellable, parameters = null) => {
        const reply = await dbusCall(
            DBUS_BUS_NAME,
            DBUS_OBJECT_PATH,
            DBUS_INTERFACE,
            'ListNames',
            {
                replyType: '(as)',
                timeoutMs: MPRIS_TIMEOUT_MS,
                cancellable,
            }
        );

        const unpacked = reply?.deepUnpack?.() ?? [];
        const names = Array.isArray(unpacked[0]) ? unpacked[0] : [];
        const players = names.filter(
            name => typeof name === 'string' && name.startsWith(MPRIS_PREFIX)
        );
        if (players.length === 0)
            return;

        let target = players[0];
        if (players.length > 1) {
            for (const player of players) {
                if (disposed || cancellable.is_cancelled())
                    return;
                try {
                    const status = await dbusGetProperty(
                        player,
                        MPRIS_OBJECT_PATH,
                        MPRIS_PLAYER_INTERFACE,
                        'PlaybackStatus',
                        {
                            timeoutMs: MPRIS_TIMEOUT_MS,
                            cancellable,
                        }
                    );
                    if (status === 'Playing') {
                        target = player;
                        break;
                    }
                } catch {
                    // Try next player
                }
            }
        }

        if (disposed || cancellable.is_cancelled())
            return;

        await dbusCall(
            target,
            MPRIS_OBJECT_PATH,
            MPRIS_PLAYER_INTERFACE,
            method,
            {
                parameters,
                timeoutMs: MPRIS_TIMEOUT_MS,
                cancellable,
            }
        );
    };

    const invokeMpris = (method, parameters = null) => {
        if (disposed)
            return;

        const cancellable = tracker.createCancellable();
        dispatchMprisAsync(method, cancellable, parameters)
            .catch(() => {
                // No active MPRIS player or D-Bus call cancelled
            })
            .finally(() => {
                tracker?.releaseCancellable?.(cancellable);
            });
    };

    const flushSeekThrottled = tracker.throttle(SEEK_THROTTLE_MS, () => {
        if (disposed || pendingSeekUs === 0)
            return;
        const offsetUs = pendingSeekUs;
        pendingSeekUs = 0;
        invokeMpris('Seek', new GLib.Variant('(x)', [offsetUs]));
    });

    return {
        actionIds: ['media-track', 'media-seek', 'media-play-pause', 'media-next', 'media-prev'],

        executeContinuous(actionId, delta) {
            if (actionId !== 'media-seek' || !Number.isFinite(delta) || delta === 0)
                return null;
            const offsetUs = Math.round(delta * SEEK_SCALE_US);
            if (offsetUs !== 0) {
                pendingSeekUs += offsetUs;
                flushSeekThrottled();
            }
            const sec = Math.round(offsetUs / 1_000_000);
            const displaySec = sec === 0 ? (offsetUs > 0 ? '+1s' : '-1s') : `${sec >= 0 ? '+' : ''}${sec}s`;
            return {
                label: 'Media Seek',
                valueText: displaySec,
                level: clamp(0.5 + delta, 0, 1),
                iconName: offsetUs >= 0 ? 'media-seek-forward-symbolic' : 'media-seek-backward-symbolic',
            };
        },

        executeStep(actionId, dir) {
            if (actionId !== 'media-track')
                return null;
            invokeMpris(dir > 0 ? 'Next' : 'Previous');
            return {
                label: 'Media',
                valueText: dir > 0 ? 'Next Track' : 'Previous Track',
                level: dir > 0 ? 1 : 0,
                iconName: dir > 0 ? 'media-skip-forward-symbolic' : 'media-skip-backward-symbolic',
            };
        },

        executeTile(actionId) {
            if (actionId === 'media-play-pause') {
                invokeMpris('PlayPause');
                return {
                    label: 'Media',
                    valueText: 'Play / Pause',
                    iconName: 'media-playback-start-symbolic',
                };
            }
            if (actionId === 'media-next') {
                invokeMpris('Next');
                return {
                    label: 'Media',
                    valueText: 'Next Track',
                    iconName: 'media-skip-forward-symbolic',
                };
            }
            if (actionId === 'media-prev') {
                invokeMpris('Previous');
                return {
                    label: 'Media',
                    valueText: 'Previous Track',
                    iconName: 'media-skip-backward-symbolic',
                };
            }
            return null;
        },

        getState(actionId) {
            if (actionId === 'media-track') {
                return {
                    label: 'Media Track',
                    valueText: 'Skip',
                    level: 0.5,
                    active: false,
                    iconName: 'media-skip-forward-symbolic',
                };
            }
            if (actionId === 'media-seek') {
                return {
                    label: 'Media Seek',
                    valueText: 'Scrub',
                    level: 0.5,
                    active: false,
                    iconName: 'media-seek-forward-symbolic',
                };
            }
            if (actionId === 'media-play-pause') {
                return {
                    label: 'Play / Pause',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'media-playback-start-symbolic',
                };
            }
            if (actionId === 'media-next') {
                return {
                    label: 'Next Track',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'media-skip-forward-symbolic',
                };
            }
            if (actionId === 'media-prev') {
                return {
                    label: 'Previous Track',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'media-skip-backward-symbolic',
                };
            }
            return null;
        },

        dispose() {
            disposed = true;
            pendingSeekUs = 0;
        },
    };
}
