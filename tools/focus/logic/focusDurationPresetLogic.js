/**
 * tools/focus/logic/focusDurationPresetLogic.js
 *
 * Re-exports the single-source-of-truth Focus duration preset and lockscreen
 * rule logic from `shared/focusPresetLogic.js`. Zero GI/GTK imports.
 */

export {
    CUSTOM_DURATION_PRESET_ID,
    DEFAULT_DURATION_PRESET_VALUES,
    DURATION_PRESET_BOUNDS,
    DURATION_PRESETS,
    getDurationPresetById,
    matchDurationPreset,
    normalizeDurationPresetValues,
    resolveLockscreenAutoResumeState,
} from '../../../shared/focusPresetLogic.js';
