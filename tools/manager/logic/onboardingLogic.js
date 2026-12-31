/**
 * tools/manager/logic/onboardingLogic.js
 *
 * Pure, GI-free state model and step metadata for Nomon Manager's
 * brand-neutral 3-step First-Run Quick Setup flow.
 */

export const ONBOARDING_STATE_VERSION = 1;

export const DEFAULT_ONBOARDING_STATE = Object.freeze({
    version: ONBOARDING_STATE_VERSION,
    completed: false,
    dismissedAt: null,
    selectedProfileId: null,
});

export const ONBOARDING_STEPS = Object.freeze([
    Object.freeze({
        id: 'profile',
        title: 'Choose a Starter Profile',
        description: 'Pick which Nomon extensions fit your desktop. You can change this anytime.',
    }),
    Object.freeze({
        id: 'appearance',
        title: 'Pick Your Appearance',
        description: 'Select a color mode or follow your system desktop theme automatically.',
    }),
    Object.freeze({
        id: 'wayland',
        title: 'Ready to Go',
        description: 'Review your setup and learn when a one-time Wayland re-login is needed.',
    }),
]);

/**
 * Safely parses persisted onboarding/manager state JSON.
 * Never throws; returns a copy of `DEFAULT_ONBOARDING_STATE` on missing or corrupt input.
 *
 * @param {string|null|undefined} rawText
 * @returns {{version: number, completed: boolean, dismissedAt: string|null, selectedProfileId: string|null}}
 */
export function parseOnboardingStateJson(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim())
        return {...DEFAULT_ONBOARDING_STATE};

    let parsed;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        return {...DEFAULT_ONBOARDING_STATE};
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return {...DEFAULT_ONBOARDING_STATE};

    const completed = parsed.completed === true;
    const dismissedAt = typeof parsed.dismissedAt === 'string' && parsed.dismissedAt.trim()
        ? parsed.dismissedAt.trim()
        : null;
    const selectedProfileId = typeof parsed.selectedProfileId === 'string' && parsed.selectedProfileId.trim()
        ? parsed.selectedProfileId.trim()
        : null;

    return {
        version: ONBOARDING_STATE_VERSION,
        completed,
        dismissedAt,
        selectedProfileId,
    };
}

/**
 * Serializes onboarding state deterministically to formatted JSON with trailing newline.
 *
 * @param {object} [state]
 * @returns {string}
 */
export function serializeOnboardingState(state = DEFAULT_ONBOARDING_STATE) {
    const normalized = {
        version: ONBOARDING_STATE_VERSION,
        completed: state?.completed === true,
        dismissedAt: typeof state?.dismissedAt === 'string' && state.dismissedAt.trim()
            ? state.dismissedAt.trim()
            : null,
        selectedProfileId: typeof state?.selectedProfileId === 'string' && state.selectedProfileId.trim()
            ? state.selectedProfileId.trim()
            : null,
    };
    return `${JSON.stringify(normalized, null, 2)}\n`;
}

/**
 * Returns true when the First-Run Quick Setup dialog should be displayed.
 *
 * @param {object|null|undefined} state
 * @param {{force?: boolean}} [options={}]
 * @returns {boolean}
 */
export function shouldShowOnboarding(state, {force = false} = {}) {
    if (force)
        return true;
    if (!state || typeof state !== 'object')
        return true;
    return state.completed !== true;
}
