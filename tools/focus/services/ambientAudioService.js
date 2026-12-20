/**
 * tools/focus/services/ambientAudioService.js
 *
 * Zero-dependency ambient sound synthesizer and completion chime player built
 * natively with GStreamer (`gi://Gst`). Initializes lazily and tears down all
 * pipelines cleanly to Gst.State.NULL on dispose().
 */

import Gst from 'gi://Gst';

import {
    clampVolume,
    computeEffectiveGain,
    getAmbientPreset,
} from '../logic/ambientPresetsLogic.js';

export class AmbientAudioService {
    constructor(tracker) {
        this._tracker = tracker;
        this._gstReady = false;
        this._pipeline = null;
        this._volumeEl = null;
        this._chimePipeline = null;
        this._chimeTimerId = 0;
        this._presetId = 'off';
        this._volume = 0.55;
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._stopChime();
            this._teardownPipeline();
        });
    }

    get presetId() {
        return this._presetId;
    }

    get volume() {
        return this._volume;
    }

    _ensureGst() {
        if (this._gstReady)
            return true;
        try {
            Gst.init(null);
            this._gstReady = true;
            return true;
        } catch (err) {
            console.warn('[Nomon Focus App] GStreamer unavailable:', err?.message ?? err);
            return false;
        }
    }

    _teardownPipeline() {
        if (this._pipeline) {
            try {
                this._pipeline.set_state(Gst.State.NULL);
            } catch {
                // Already stopped
            }
            this._pipeline = null;
            this._volumeEl = null;
        }
    }

    _stopChime() {
        if (this._chimeTimerId) {
            this._tracker.removeSource(this._chimeTimerId);
            this._chimeTimerId = 0;
        }
        if (this._chimePipeline) {
            try {
                this._chimePipeline.set_state(Gst.State.NULL);
            } catch {
                // Already stopped
            }
            this._chimePipeline = null;
        }
    }

    setPreset(presetId) {
        if (this._disposed)
            return false;

        const preset = getAmbientPreset(presetId);
        this._teardownPipeline();

        if (!preset.wave) {
            this._presetId = preset.id;
            return true;
        }

        if (!this._ensureGst()) {
            this._presetId = 'off';
            return false;
        }

        this._presetId = preset.id;

        try {
            const pipeline = new Gst.Pipeline({name: `nomon-focus-${preset.id}`});
            const src = Gst.ElementFactory.make('audiotestsrc', 'src');
            const convert = Gst.ElementFactory.make('audioconvert', 'convert');
            const resample = Gst.ElementFactory.make('audioresample', 'resample');
            const volume = Gst.ElementFactory.make('volume', 'volume');
            const sink = Gst.ElementFactory.make('autoaudiosink', 'sink');

            if (!src || !convert || !resample || !volume || !sink)
                return false;

            src.set_property('wave', preset.wave);
            src.set_property('volume', 1.0);
            src.set_property('is-live', true);
            volume.set_property('volume', computeEffectiveGain(preset.id, this._volume));

            pipeline.add(src);
            pipeline.add(convert);
            pipeline.add(resample);

            let filter = null;
            if (preset.filter && Gst.ElementFactory.find(preset.filter.element)) {
                filter = Gst.ElementFactory.make(preset.filter.element, 'filter');
                if (filter) {
                    for (const [prop, val] of Object.entries(preset.filter.props ?? {})) {
                        try {
                            filter.set_property(prop, val);
                        } catch {
                            // Skip unsupported property version
                        }
                    }
                    pipeline.add(filter);
                }
            }

            pipeline.add(volume);
            pipeline.add(sink);

            let linked = false;
            if (filter) {
                linked = src.link(convert) &&
                    convert.link(resample) &&
                    resample.link(filter) &&
                    filter.link(volume) &&
                    volume.link(sink);
            } else {
                linked = src.link(convert) &&
                    convert.link(resample) &&
                    resample.link(volume) &&
                    volume.link(sink);
            }

            if (!linked) {
                pipeline.set_state(Gst.State.NULL);
                return false;
            }

            pipeline.set_state(Gst.State.PLAYING);
            this._pipeline = pipeline;
            this._volumeEl = volume;
            return true;
        } catch (err) {
            console.warn('[Nomon Focus App] Failed to start ambient audio:', err?.message ?? err);
            this._teardownPipeline();
            return false;
        }
    }

    setVolume(value) {
        this._volume = clampVolume(value);
        if (this._volumeEl && !this._disposed) {
            try {
                this._volumeEl.set_property('volume', computeEffectiveGain(this._presetId, this._volume));
            } catch {
                // Pipeline transitioning
            }
        }
    }

    playCompletionChime() {
        if (this._disposed || !this._ensureGst())
            return false;

        this._stopChime();

        try {
            const pipeline = new Gst.Pipeline({name: 'nomon-focus-chime'});
            const src = Gst.ElementFactory.make('audiotestsrc', 'chime-src');
            const convert = Gst.ElementFactory.make('audioconvert', 'chime-convert');
            const volume = Gst.ElementFactory.make('volume', 'chime-volume');
            const sink = Gst.ElementFactory.make('autoaudiosink', 'chime-sink');
            if (!src || !convert || !volume || !sink)
                return false;

            src.set_property('wave', 'sine');
            src.set_property('freq', 528.0);
            src.set_property('is-live', true);
            volume.set_property('volume', Math.max(0.1, this._volume * 0.35));

            pipeline.add(src);
            pipeline.add(convert);
            pipeline.add(volume);
            pipeline.add(sink);

            if (!src.link(convert) || !convert.link(volume) || !volume.link(sink)) {
                pipeline.set_state(Gst.State.NULL);
                return false;
            }

            this._chimePipeline = pipeline;
            pipeline.set_state(Gst.State.PLAYING);

            this._chimeTimerId = this._tracker.timeout(350, () => {
                this._chimeTimerId = 0;
                this._stopChime();
                return false;
            });
            return true;
        } catch {
            this._stopChime();
            return false;
        }
    }
}
