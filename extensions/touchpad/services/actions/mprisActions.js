/**
 * extensions/touchpad/services/actions/mprisActions.js
 *
 * Domain action handler for MPRIS2 media playback commands using
 * async D-Bus helpers (`dbusCall`, `dbusGetProperty`) with cancellable tracking.
 */

import {dbusCall, dbusGetProperty} from '../../lib/shared/async.js';

const DBUS_BUS_NAME = 'org.freedesktop.DBus';
const DBUS_OBJECT_PATH = '/org/freedesktop/DBus';
const DBUS_INTERFACE = 'org.freedesktop.DBus';
const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_OBJECT_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_INTERFACE = 'org.mpris.MediaPlayer2.Player';
const MPRIS_TIMEOUT_MS = 1500;

export function createMprisActions({tracker}) {
    let disposed = false;

    const dispatchMprisAsync = async (method, cancellable) => {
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
                timeoutMs: MPRIS_TIMEOUT_MS,
                cancellable,
            }
        );
    };

    const invokeMpris = method => {
        if (disposed)
            return;

        const cancellable = tracker.createCancellable();
        dispatchMprisAsync(method, cancellable)
            .catch(() => {
                // No active MPRIS player or D-Bus call cancelled
            })
            .finally(() => {
                tracker?.releaseCancellable?.(cancellable);
            });
    };

    return {
        actionIds: ['media-track', 'media-play-pause', 'media-next', 'media-prev'],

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
        },
    };
}
