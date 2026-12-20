/**
 * tools/focus/logic/ambientPresetsLogic.js
 *
 * Pure definitions for zero-dependency procedural ambient audio presets
 * rendered natively via GStreamer (`audiotestsrc` + optional filters).
 */

export const AMBIENT_PRESETS = Object.freeze([
    Object.freeze({
        id: 'off',
        label: 'Off',
        icon: 'audio-volume-muted-symbolic',
        wave: null,
        baseGain: 0,
        filter: null,
    }),
    Object.freeze({
        id: 'brown',
        label: 'Brown Noise',
        icon: 'audio-speakers-symbolic',
        wave: 'red-noise',
        baseGain: 0.45,
        filter: {element: 'audiocheblimit', props: {mode: 'low-pass', cutoff: 420, poles: 2}},
    }),
    Object.freeze({
        id: 'pink',
        label: 'Pink Noise',
        icon: 'audio-headphones-symbolic',
        wave: 'pink-noise',
        baseGain: 0.35,
        filter: {element: 'audiocheblimit', props: {mode: 'low-pass', cutoff: 1800, poles: 2}},
    }),
    Object.freeze({
        id: 'rain',
        label: 'Soft Rain',
        icon: 'weather-showers-symbolic',
        wave: 'pink-noise',
        baseGain: 0.38,
        filter: {element: 'audiochebband', props: {mode: 'band-pass', 'lower-frequency': 300, 'upper-frequency': 2400, poles: 2}},
    }),
    Object.freeze({
        id: 'wind',
        label: 'Gentle Wind',
        icon: 'weather-windy-symbolic',
        wave: 'white-noise',
        baseGain: 0.28,
        filter: {element: 'audiochebband', props: {mode: 'band-pass', 'lower-frequency': 180, 'upper-frequency': 760, poles: 2}},
    }),
]);

export function getAmbientPreset(presetId) {
    return AMBIENT_PRESETS.find(p => p.id === presetId) ?? AMBIENT_PRESETS[0];
}

export function clampVolume(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return 0.5;
    if (value < 0)
        return 0;
    if (value > 1)
        return 1;
    return value;
}

export function computeEffectiveGain(presetId, userVolume) {
    const preset = getAmbientPreset(presetId);
    if (!preset.wave)
        return 0;
    return preset.baseGain * clampVolume(userVolume);
}
