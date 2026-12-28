/**
 * services/volumeService.js
 *
 * Single responsibility: observe and control the default audio output sink
 * via GNOME Shell's native Gvc.MixerControl (event-driven, zero polling).
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {DEFAULT_OUTPUT_ICON} from '../logic/audioOutputLogic.js';
import {
    VolumeMixerCoordinator,
    VolumeOutputTracker,
    hasQuickSettingsSlider,
} from './volumeLogic.js';

const DEFAULT_RESTORE_RATIO = 0.25;

export class VolumeService {
    constructor(tracker, onChange) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._control = null;
        this._controlScope = null;
        this._outputTracker = null;
        this._stream = null;
        this._streamScope = null;
        this._lastNonZeroVolume = 0;
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._unbindStream();
            this._outputTracker = null;
            this._controlScope?.dispose();
            this._controlScope = null;
            this._control = null;
            this._onChange = null;
            this._tracker = null;
        });

        this._coordinator = new VolumeMixerCoordinator(this._tracker, {
            layoutManager: Main.layoutManager ?? null,
            isQuickSettingsReady: () => {
                const quickSettingsMenu = Main.panel?.statusArea?.quickSettings?.menu ?? null;
                return hasQuickSettingsSlider(quickSettingsMenu?.box, {
                    isDisposed: isObjectDisposed,
                });
            },
            onReady: () => this._attachMixerControl(),
        });
        this._coordinator.start();

        if (!this._control)
            this._emit();
    }

    _attachMixerControl() {
        if (this._disposed || this._control || !this._tracker)
            return;

        this._control = Volume.getMixerControl();
        if (!this._control || isObjectDisposed(this._control)) {
            this._control = null;
            this._emit();
            return;
        }

        this._controlScope = this._tracker.createScope();
        this._controlScope.connect(this._control, 'default-sink-changed', () => this._bindDefaultSink());
        this._controlScope.connect(this._control, 'state-changed', () => this._bindDefaultSink());
        this._outputTracker = new VolumeOutputTracker(
            this._control,
            this._controlScope,
            () => this._emit(),
            {isDisposed: isObjectDisposed}
        );

        this._bindDefaultSink();
    }

    _unbindStream() {
        this._streamScope?.dispose();
        this._streamScope = null;
        this._stream = null;
        this._lastNonZeroVolume = 0;
    }

    _bindDefaultSink() {
        if (this._disposed || !this._control || isObjectDisposed(this._control))
            return;

        const nextStream = this._control.get_default_sink();
        this._outputTracker?.syncFromDefaultSink();
        if (nextStream === this._stream) {
            this._emit();
            return;
        }

        this._unbindStream();
        this._stream = nextStream;

        if (this._stream && !isObjectDisposed(this._stream)) {
            if (this._stream.volume > 0)
                this._lastNonZeroVolume = this._stream.volume;

            this._streamScope = this._tracker.createScope();
            this._streamScope.connect(this._stream, 'notify::volume', () => this._emit());
            this._streamScope.connect(this._stream, 'notify::is-muted', () => this._emit());
        } else {
            this._stream = null;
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

    _getOutputSnapshot() {
        return this._outputTracker?.getSnapshot() ?? {
            activeOutputId: null,
            activeOutputName: '',
            activeOutputIcon: DEFAULT_OUTPUT_ICON,
            outputs: [],
        };
    }

    _emit() {
        if (this._disposed)
            return;

        const outputSnapshot = this._getOutputSnapshot();
        const maxNorm = this._control && !isObjectDisposed(this._control)
            ? this._control.get_vol_max_norm()
            : 0;
        if (!this._stream || isObjectDisposed(this._stream) || !maxNorm) {
            this._onChange?.({
                available: false,
                level: 0,
                percentage: 0,
                muted: true,
                iconName: 'audio-volume-muted-symbolic',
                ...outputSnapshot,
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
            ...outputSnapshot,
        });
    }

    setOutputDevice(deviceId) {
        if (this._disposed || !this._control || isObjectDisposed(this._control))
            return false;

        return Boolean(this._outputTracker?.setOutputDevice(deviceId));
    }

    setLevel(level) {
        if (this._disposed || !this._control || isObjectDisposed(this._control))
            return null;

        const maxNorm = this._control.get_vol_max_norm();
        if (!this._stream || isObjectDisposed(this._stream) || !maxNorm)
            return null;

        const clamped = Math.max(0, Math.min(1, level));
        const targetVolume = Math.round(clamped * maxNorm);
        const muted = targetVolume <= 0;

        if (muted) {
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

        const effectiveLevel = muted ? 0 : targetVolume / maxNorm;
        return {
            available: true,
            level: effectiveLevel,
            percentage: Math.round(effectiveLevel * 100),
            muted,
            iconName: this._iconFor(effectiveLevel, muted),
        };
    }

    step(delta) {
        if (this._disposed || !this._control || isObjectDisposed(this._control))
            return null;

        const maxNorm = this._control.get_vol_max_norm();
        if (!this._stream || isObjectDisposed(this._stream) || !maxNorm)
            return null;

        const current = this._stream.is_muted ? 0 : this._stream.volume / maxNorm;
        return this.setLevel(current + delta);
    }

    toggleMute() {
        if (this._disposed || !this._stream || isObjectDisposed(this._stream))
            return;

        const nextMuted = !this._stream.is_muted;
        if (!nextMuted && this._stream.volume <= 0) {
            const maxNorm = this._control && !isObjectDisposed(this._control)
                ? this._control.get_vol_max_norm()
                : 0;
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
