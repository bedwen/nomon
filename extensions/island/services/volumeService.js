/**
 * services/volumeService.js
 *
 * Single responsibility: observe and control the default audio output sink
 * via GNOME Shell's native Gvc.MixerControl (event-driven, zero polling).
 */

import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

const DEFAULT_RESTORE_RATIO = 0.25;

export class VolumeService {
    constructor(tracker, onChange) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._control = Volume.getMixerControl();
        this._stream = null;
        this._streamScope = null;
        this._lastNonZeroVolume = 0;

        this._tracker.connect(this._control, 'default-sink-changed', () => this._bindDefaultSink());
        this._tracker.connect(this._control, 'state-changed', () => this._bindDefaultSink());
        this._tracker.addCleanup(() => this._unbindStream());

        this._bindDefaultSink();
    }

    _unbindStream() {
        this._streamScope?.dispose();
        this._streamScope = null;
        this._stream = null;
        this._lastNonZeroVolume = 0;
    }

    _bindDefaultSink() {
        const nextStream = this._control.get_default_sink();
        if (nextStream === this._stream) {
            this._emit();
            return;
        }

        this._unbindStream();
        this._stream = nextStream;

        if (this._stream) {
            if (this._stream.volume > 0)
                this._lastNonZeroVolume = this._stream.volume;

            this._streamScope = this._tracker.createScope();
            this._streamScope.connect(this._stream, 'notify::volume', () => this._emit());
            this._streamScope.connect(this._stream, 'notify::is-muted', () => this._emit());
        }

        this._emit();
    }

    _iconFor(level, muted) {
        if (muted || level <= 0.001)
            return 'audio-volume-muted-symbolic';
        if (level < 0.34)
            return 'audio-volume-low-symbolic';
        if (level < 0.67)
            return 'audio-volume-medium-symbolic';
        return 'audio-volume-high-symbolic';
    }

    _emit() {
        const maxNorm = this._control.get_vol_max_norm();
        if (!this._stream || !maxNorm) {
            this._onChange?.({
                available: false,
                level: 0,
                percentage: 0,
                muted: true,
                iconName: 'audio-volume-muted-symbolic',
            });
            return;
        }

        if (this._stream.volume > 0)
            this._lastNonZeroVolume = this._stream.volume;

        const muted = Boolean(this._stream.is_muted);
        const rawLevel = Math.max(0, Math.min(1, this._stream.volume / maxNorm));
        const effectiveLevel = muted ? 0 : rawLevel;

        this._onChange?.({
            available: true,
            level: effectiveLevel,
            percentage: Math.round(effectiveLevel * 100),
            muted,
            iconName: this._iconFor(effectiveLevel, muted),
        });
    }

    setLevel(level) {
        const maxNorm = this._control.get_vol_max_norm();
        if (!this._stream || !maxNorm)
            return;

        const clamped = Math.max(0, Math.min(1, level));
        const targetVolume = Math.round(clamped * maxNorm);

        if (targetVolume <= 0) {
            if (this._stream.volume > 0)
                this._lastNonZeroVolume = this._stream.volume;
            this._stream.volume = 0;
            if (!this._stream.is_muted)
                this._stream.change_is_muted(true);
        } else {
            this._lastNonZeroVolume = targetVolume;
            this._stream.volume = targetVolume;
            if (this._stream.is_muted)
                this._stream.change_is_muted(false);
        }
        this._stream.push_volume();
    }

    step(delta) {
        const maxNorm = this._control.get_vol_max_norm();
        if (!this._stream || !maxNorm)
            return;

        const current = this._stream.is_muted ? 0 : this._stream.volume / maxNorm;
        this.setLevel(current + delta);
    }

    toggleMute() {
        if (!this._stream)
            return;

        const nextMuted = !this._stream.is_muted;
        if (!nextMuted && this._stream.volume <= 0) {
            const maxNorm = this._control.get_vol_max_norm();
            if (maxNorm > 0) {
                const restored = this._lastNonZeroVolume > 0
                    ? Math.min(this._lastNonZeroVolume, maxNorm)
                    : Math.max(1, Math.round(maxNorm * DEFAULT_RESTORE_RATIO));
                this._stream.volume = restored;
                this._stream.push_volume();
            }
        }

        this._stream.change_is_muted(nextMuted);
    }
}
