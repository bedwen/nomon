/**
 * extensions/touchpad/services/actions/mprisActions.js
 *
 * Domain action handler for MPRIS2 media playback commands using the
 * event-driven MprisPlayerCache and async D-Bus helpers (`dbusCall`,
 * `dbusGetProperty`) with cancellable tracking.
 */

import {dbusCall, dbusGetProperty} from '../../lib/shared/async.js';
import {clamp} from '../../logic/actionRegistryLogic.js';
import {MprisPlayerCache} from '../mprisPlayerCache.js';

const MPRIS_TIMEOUT_MS = 1500;
const SEEK_SCALE_US = 30_000_000;
const SEEK_THROTTLE_MS = 80;

export function createMprisActions({tracker, bus = null}) {
    const cache = new MprisPlayerCache({
        tracker,
        bus,
        call: (busName, objectPath, interfaceName, methodName, options) =>
            dbusCall(busName, objectPath, interfaceName, methodName, options),
        getProperty: (busName, objectPath, interfaceName, propertyName, options) =>
            dbusGetProperty(busName, objectPath, interfaceName, propertyName, options),
        timeoutMs: MPRIS_TIMEOUT_MS,
        seekThrottleMs: SEEK_THROTTLE_MS,
    });

    const invokeMpris = (method, parameters = null) => {
        cache.invoke(method, parameters).catch(() => {
            // No active MPRIS player or D-Bus call cancelled
        });
    };

    return {
        actionIds: ['media-track', 'media-seek', 'media-play-pause', 'media-next', 'media-prev'],

        executeContinuous(actionId, delta) {
            if (actionId !== 'media-seek' || !Number.isFinite(delta) || delta === 0)
                return null;
            const offsetUs = Math.round(delta * SEEK_SCALE_US);
            if (offsetUs !== 0)
                cache.queueSeek(offsetUs); // Coalesced single-flight 'Seek'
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
            cache.dispose();
        },
    };
}
