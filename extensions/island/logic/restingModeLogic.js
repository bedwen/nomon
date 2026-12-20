/**
 * logic/restingModeLogic.js
 *
 * Single responsibility: pure bidirectional mapping between Nomon Island's
 * unified Resting Mode selector ('floating' | 'top-hugging' | 'micro-capsule')
 * and the backwards-compatible GSettings boolean keys (`top-hugging-mode` and
 * `micro-pill-mode`).
 */

export const RESTING_MODES = Object.freeze({
    FLOATING: 'floating',
    TOP_HUGGING: 'top-hugging',
    MICRO_CAPSULE: 'micro-capsule',
});

export const RESTING_MODE_OPTIONS = Object.freeze([
    Object.freeze({
        id: RESTING_MODES.FLOATING,
        label: 'Floating',
        description: 'Standard floating pill below the top screen edge.',
    }),
    Object.freeze({
        id: RESTING_MODES.TOP_HUGGING,
        label: 'Top-Hugging',
        description: 'Slim compact pill flush against the top screen edge.',
    }),
    Object.freeze({
        id: RESTING_MODES.MICRO_CAPSULE,
        label: 'Micro-Capsule',
        description: 'Minimal resting dot capsule that reveals the pill on hover.',
    }),
]);

/**
 * Resolves the unified resting mode ID from the underlying boolean keys.
 * If both legacy booleans are true simultaneously, micro-capsule takes precedence.
 */
export function resolveRestingMode({topHuggingMode = false, microPillMode = false} = {}) {
    if (microPillMode)
        return RESTING_MODES.MICRO_CAPSULE;
    if (topHuggingMode)
        return RESTING_MODES.TOP_HUGGING;
    return RESTING_MODES.FLOATING;
}

/**
 * Maps a resting mode ID to the atomic boolean key pair.
 */
export function restingModeToBooleans(mode) {
    if (mode === RESTING_MODES.MICRO_CAPSULE)
        return {topHuggingMode: false, microPillMode: true};
    if (mode === RESTING_MODES.TOP_HUGGING)
        return {topHuggingMode: true, microPillMode: false};
    return {topHuggingMode: false, microPillMode: false};
}

/**
 * Returns the 0-based combo-row index for a resting mode ID.
 */
export function restingModeToIndex(mode) {
    const idx = RESTING_MODE_OPTIONS.findIndex(opt => opt.id === mode);
    return idx >= 0 ? idx : 0;
}

/**
 * Returns the resting mode ID for a 0-based combo-row index.
 */
export function indexToRestingMode(index) {
    return RESTING_MODE_OPTIONS[index]?.id ?? RESTING_MODES.FLOATING;
}
