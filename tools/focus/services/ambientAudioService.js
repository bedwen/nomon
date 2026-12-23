/**
 * tools/focus/services/ambientAudioService.js
 *
 * Zero-dependency ambient sound synthesizer and completion chime player built
 * natively with GStreamer (`gi://Gst`). Initializes lazily and tears down all
 * pipelines cleanly to Gst.State.NULL on dispose().
 */

import {
    clampVolume,
    computeEffectiveGain,
    getAmbientPreset,
} from '../logic/ambientPresetsLogic.js';

function setElementProperty(Gst, element, prop, val) {
    if (typeof val === 'string' && typeof Gst.util_set_object_arg === 'function')
        Gst.util_set_object_arg(element, prop, val);
    else
        element.set_property(prop, val);
}

export class AmbientAudioService {
    constructor(tracker, {gstLoader = null} = {}) {
        this._tracker = tracker;
        this._gstLoader = gstLoader;
        this._gst = null;
        this._gstLoadPromise = null;
        this._gstReady = false;
        this._pipeline = null;
        this._volumeEl = null;
        this._pipelineActive = false;
        this._chimePipeline = null;
        this._chimeTimerId = 0;
        this._presetId = 'off';
        this._volume = 0.55;
        this._presetRequestId = 0;
        this._chimeRequestId = 0;
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._presetRequestId++;
            this._chimeRequestId++;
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

    async _ensureGst() {
        if (this._gstReady && this._gst)
            return this._gst;

        if (!this._gstLoadPromise) {
            this._gstLoadPromise = (async () => {
                try {
                    const mod = this._gstLoader
                        ? await this._gstLoader()
                        : await import('gi://Gst');
                    const Gst = mod?.default ?? mod;
                    if (!Gst)
                        return null;
                    Gst.init(null);
                    this._gst = Gst;
                    this._gstReady = true;
                    return Gst;
                } catch (err) {
                    console.warn('[Nomon Focus App] GStreamer unavailable:', err?.message ?? err);
                    return null;
                }
            })();
        }

        return this._gstLoadPromise;
    }

    _teardownPipeline() {
        if (this._pipeline) {
            try {
                if (this._gst)
                    this._pipeline.set_state(this._gst.State.NULL);
            } catch {
                // Already stopped
            }
            this._pipeline = null;
            this._volumeEl = null;
        }
        this._pipelineActive = false;
    }

    _stopChime() {
        if (this._chimeTimerId) {
            this._tracker.removeSource(this._chimeTimerId);
            this._chimeTimerId = 0;
        }
        if (this._chimePipeline) {
            try {
                if (this._gst)
                    this._chimePipeline.set_state(this._gst.State.NULL);
            } catch {
                // Already stopped
            }
            this._chimePipeline = null;
        }
    }

    async setPreset(presetId) {
        if (this._disposed)
            return false;

        const requestId = ++this._presetRequestId;
        const preset = getAmbientPreset(presetId);
        this._teardownPipeline();

        if (!preset.wave) {
            this._presetId = preset.id;
            return true;
        }

        const effectiveGain = computeEffectiveGain(preset.id, this._volume);
        if (effectiveGain <= 0) {
            this._presetId = preset.id;
            return true;
        }

        const Gst = await this._ensureGst();
        if (this._disposed || requestId !== this._presetRequestId)
            return false;

        if (!Gst) {
            this._presetId = 'off';
            return false;
        }

        this._presetId = preset.id;

        if (computeEffectiveGain(preset.id, this._volume) <= 0)
            return true;

        try {
            const pipeline = new Gst.Pipeline({name: `nomon-focus-${preset.id}`});
            const src = Gst.ElementFactory.make('audiotestsrc', 'src');
            const convert = Gst.ElementFactory.make('audioconvert', 'convert');
            const resample = Gst.ElementFactory.make('audioresample', 'resample');
            const volume = Gst.ElementFactory.make('volume', 'volume');
            const sink = Gst.ElementFactory.make('autoaudiosink', 'sink');

            if (!src || !convert || !resample || !volume || !sink) {
                this._presetId = 'off';
                return false;
            }

            setElementProperty(Gst, src, 'wave', preset.wave);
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
                            setElementProperty(Gst, filter, prop, val);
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
                this._presetId = 'off';
                return false;
            }

            pipeline.set_state(Gst.State.PLAYING);
            this._pipeline = pipeline;
            this._volumeEl = volume;
            this._pipelineActive = true;
            return true;
        } catch (err) {
            console.warn('[Nomon Focus App] Failed to start ambient audio:', err?.message ?? err);
            this._presetId = 'off';
            this._teardownPipeline();
            return false;
        }
    }

    setVolume(value) {
        this._volume = clampVolume(value);
        if (this._disposed)
            return;

        const gain = computeEffectiveGain(this._presetId, this._volume);

        if (gain <= 0) {
            if (this._volumeEl) {
                try {
                    this._volumeEl.set_property('volume', 0);
                } catch {
                    // Pipeline transitioning
                }
            }
            if (this._pipeline && this._pipelineActive && this._gst) {
                try {
                    this._pipeline.set_state(this._gst.State.NULL);
                } catch {
                    // Already stopped
                }
                this._pipelineActive = false;
            }
            return;
        }

        if (this._pipeline && this._volumeEl) {
            try {
                this._volumeEl.set_property('volume', gain);
                if (!this._pipelineActive && this._gst) {
                    this._pipeline.set_state(this._gst.State.PLAYING);
                    this._pipelineActive = true;
                }
            } catch {
                // Pipeline transitioning
            }
        } else if (this._presetId !== 'off') {
            this.setPreset(this._presetId).catch(() => {});
        }
    }

    async playCompletionChime() {
        if (this._disposed)
            return false;

        const requestId = ++this._chimeRequestId;
        const Gst = await this._ensureGst();
        if (this._disposed || requestId !== this._chimeRequestId || !Gst)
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

            setElementProperty(Gst, src, 'wave', 'sine');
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
