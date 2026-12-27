/**
 * extensions/touchpad/services/actions/audioActions.js
 *
 * Domain action handler for speaker and microphone volume/mute controls
 * via GNOME Shell's mixer control API. Throttles `stream.push_volume()` IPC
 * calls during continuous high-rate drags while keeping UI feedback immediate.
 */

import GLib from 'gi://GLib';

const Volume = await import('resource:///org/gnome/shell/ui/status/volume.js').catch(() => null);

import {clamp, formatPercent} from '../../logic/actionRegistryLogic.js';

export const VOLUME_PUSH_INTERVAL_MS = 40;

function defaultGetMixerStream(kind) {
    try {
        const control = Volume?.getMixerControl?.() ?? null;
        if (!control)
            return {control: null, stream: null};
        const stream = kind === 'source'
            ? control.get_default_source?.() ?? null
            : control.get_default_sink?.() ?? null;
        return {control, stream};
    } catch {
        return {control: null, stream: null};
    }
}

function defaultNowMs() {
    return GLib.get_monotonic_time() / 1000;
}

function defaultScheduleTimeout(ms, cb) {
    return GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        cb();
        return GLib.SOURCE_REMOVE;
    });
}

function defaultRemoveSource(id) {
    if (!id)
        return;
    try {
        GLib.Source.remove(id);
    } catch {
        // Source already removed
    }
}

function volumeIcon(level, muted) {
    if (muted || level <= 0.001)
        return 'audio-volume-muted-symbolic';
    if (level < 0.34)
        return 'audio-volume-low-symbolic';
    if (level < 0.67)
        return 'audio-volume-medium-symbolic';
    return 'audio-volume-high-symbolic';
}

function micIcon(level, muted) {
    if (muted || level <= 0.001)
        return 'microphone-sensitivity-muted-symbolic';
    if (level < 0.34)
        return 'microphone-sensitivity-low-symbolic';
    if (level < 0.67)
        return 'microphone-sensitivity-medium-symbolic';
    return 'microphone-sensitivity-high-symbolic';
}

export function createAudioActions({
    getMixerStream = defaultGetMixerStream,
    nowMs = defaultNowMs,
    scheduleTimeout = defaultScheduleTimeout,
    removeSource = defaultRemoveSource,
    pushIntervalMs = VOLUME_PUSH_INTERVAL_MS,
} = {}) {
    const safePushIntervalMs = Number.isFinite(pushIntervalMs) && pushIntervalMs > 0
        ? Math.floor(pushIntervalMs)
        : VOLUME_PUSH_INTERVAL_MS;
    const throttleByKind = {
        sink: {lastPushMs: -Infinity, timerId: 0, pendingStream: null},
        source: {lastPushMs: -Infinity, timerId: 0, pendingStream: null},
    };
    let disposed = false;

    const clearPendingPush = kind => {
        const slot = throttleByKind[kind];
        if (!slot)
            return;
        if (slot.timerId) {
            removeSource(slot.timerId);
            slot.timerId = 0;
        }
        slot.pendingStream = null;
    };

    const scheduleOrPushVolume = (kind, stream) => {
        const slot = throttleByKind[kind];
        if (!slot || disposed)
            return;

        const now = nowMs();
        const elapsed = now - slot.lastPushMs;

        if (elapsed >= safePushIntervalMs) {
            clearPendingPush(kind);
            slot.lastPushMs = now;
            stream.push_volume();
            return;
        }

        slot.pendingStream = stream;
        if (slot.timerId)
            return;

        const delayMs = Math.max(1, Math.ceil(safePushIntervalMs - elapsed));
        slot.timerId = scheduleTimeout(delayMs, () => {
            slot.timerId = 0;
            const pending = slot.pendingStream;
            slot.pendingStream = null;
            if (disposed || !pending)
                return;
            slot.lastPushMs = nowMs();
            try {
                pending.push_volume();
            } catch {
                // Stream may have been closed before trailing flush
            }
        });
    };

    const readMixerState = kind => {
        const {control, stream} = getMixerStream(kind);
        if (!control || !stream)
            return {available: false, level: 0, muted: false};

        const maxNorm = Math.max(1, control.get_vol_max_norm?.() ?? 65536);
        const level = clamp((stream.volume ?? 0) / maxNorm, 0, 1);
        const muted = Boolean(stream.is_muted);
        return {available: true, level, muted};
    };

    const adjustMixerStream = (kind, delta) => {
        const {control, stream} = getMixerStream(kind);
        if (!control || !stream)
            return null;

        const maxNorm = Math.max(1, control.get_vol_max_norm?.() ?? 65536);
        const currentLevel = clamp((stream.volume ?? 0) / maxNorm, 0, 1);
        const nextLevel = clamp(currentLevel + delta, 0, 1);
        const nextVolume = Math.round(nextLevel * maxNorm);

        try {
            stream.volume = nextVolume;
            if (delta > 0 && nextVolume > 0 && stream.is_muted)
                stream.change_is_muted(false);
            scheduleOrPushVolume(kind, stream);
        } catch {
            return null;
        }

        const muted = Boolean(stream.is_muted) && !(delta > 0 && nextVolume > 0);
        const isMic = kind === 'source';
        return {
            label: isMic ? 'Microphone' : 'Volume',
            valueText: formatPercent(nextLevel),
            level: nextLevel,
            iconName: isMic
                ? micIcon(nextLevel, muted)
                : volumeIcon(nextLevel, muted),
        };
    };

    const toggleMute = kind => {
        const {stream} = getMixerStream(kind);
        if (!stream)
            return null;

        const nextMuted = !Boolean(stream.is_muted);
        try {
            stream.change_is_muted(nextMuted);
        } catch {
            return null;
        }

        const isMic = kind === 'source';
        return {
            label: isMic ? 'Microphone' : 'Volume',
            valueText: nextMuted ? 'Muted' : 'Unmuted',
            iconName: isMic
                ? (nextMuted ? 'microphone-sensitivity-muted-symbolic' : 'audio-input-microphone-symbolic')
                : (nextMuted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic'),
        };
    };

    return {
        actionIds: ['volume', 'mic-volume', 'volume-mute', 'mic-mute'],

        executeContinuous(actionId, delta) {
            if (actionId === 'volume')
                return adjustMixerStream('sink', delta);
            if (actionId === 'mic-volume')
                return adjustMixerStream('source', delta);
            return null;
        },

        executeTile(actionId) {
            if (actionId === 'volume-mute')
                return toggleMute('sink');
            if (actionId === 'mic-mute')
                return toggleMute('source');
            return null;
        },

        getState(actionId) {
            if (actionId === 'volume') {
                const state = readMixerState('sink');
                return {
                    label: 'Volume',
                    valueText: state.muted ? 'Muted' : formatPercent(state.level),
                    level: state.muted ? 0 : state.level,
                    active: !state.muted && state.level > 0,
                    iconName: volumeIcon(state.level, state.muted),
                };
            }
            if (actionId === 'volume-mute') {
                const state = readMixerState('sink');
                return {
                    label: 'Mute Audio',
                    valueText: state.muted ? 'Muted' : formatPercent(state.level),
                    level: state.muted ? 0 : state.level,
                    active: state.muted,
                    iconName: volumeIcon(state.level, state.muted),
                };
            }
            if (actionId === 'mic-volume') {
                const state = readMixerState('source');
                return {
                    label: 'Microphone',
                    valueText: state.muted ? 'Muted' : formatPercent(state.level),
                    level: state.muted ? 0 : state.level,
                    active: !state.muted && state.level > 0,
                    iconName: micIcon(state.level, state.muted),
                };
            }
            if (actionId === 'mic-mute') {
                const state = readMixerState('source');
                return {
                    label: 'Mute Mic',
                    valueText: state.muted ? 'Muted' : 'Live',
                    level: state.muted ? 0 : state.level,
                    active: state.muted,
                    iconName: micIcon(state.level, state.muted),
                };
            }
            return null;
        },

        dispose() {
            disposed = true;
            clearPendingPush('sink');
            clearPendingPush('source');
        },
    };
}
