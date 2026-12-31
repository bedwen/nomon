/**
 * extensions/salah/logic/salahSilentModeLogic.js
 *
 * Pure state machine for opt-in Silent Prayer Mode.
 * Tracks whether audio was muted by Nomon Salah, which MPRIS players were
 * paused, when auto-restore should trigger, and whether the user manually
 * unmuted (so timer expiration NEVER overrides a manual user unmute).
 *
 * Zero GI/D-Bus/UI/service imports.
 */

export const DEFAULT_SILENT_MODE_DURATION_MINUTES = 15;
export const MIN_SILENT_MODE_DURATION_MINUTES = 1;
export const MAX_SILENT_MODE_DURATION_MINUTES = 60;

const MS_PER_MINUTE = 60_000;

/**
 * Clamps a silent mode duration in minutes to [1, 60].
 *
 * @param {number} minutes
 * @returns {number}
 */
export function clampSilentModeDurationMinutes(minutes) {
    if (typeof minutes !== 'number' || !Number.isFinite(minutes))
        return DEFAULT_SILENT_MODE_DURATION_MINUTES;
    return Math.min(
        MAX_SILENT_MODE_DURATION_MINUTES,
        Math.max(MIN_SILENT_MODE_DURATION_MINUTES, Math.round(minutes))
    );
}

/**
 * Normalizes a list of MPRIS bus names to unique non-empty strings.
 *
 * @param {any} players
 * @returns {string[]}
 */
function normalizePlayerList(players) {
    if (!Array.isArray(players))
        return [];
    const seen = new Set();
    const result = [];
    for (const item of players) {
        if (typeof item !== 'string')
            continue;
        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed))
            continue;
        seen.add(trimmed);
        result.push(trimmed);
    }
    return result;
}

/**
 * Creates a clean inactive Silent Prayer Mode state object.
 *
 * @returns {{active: boolean, mutedByUs: boolean, pausedMprisPlayers: string[], endsAtMs: number|null, userManuallyUnmuted: boolean}}
 */
export function createSilentModeState() {
    return {
        active: false,
        mutedByUs: false,
        pausedMprisPlayers: [],
        endsAtMs: null,
        userManuallyUnmuted: false,
    };
}

/**
 * Transitions the state machine into active Silent Prayer Mode.
 * Preserves `mutedByUs = true` if already actively muted by us, otherwise sets
 * `mutedByUs = !wasAlreadyMuted` so pre-muted speakers are never unmuted on
 * timer expiry.
 *
 * @param {object|null|undefined} state
 * @param {object} [options]
 * @param {number} [options.nowMs=Date.now()]
 * @param {number} [options.durationMinutes=DEFAULT_SILENT_MODE_DURATION_MINUTES]
 * @param {boolean} [options.wasAlreadyMuted=false]
 * @param {string[]} [options.pausedMprisPlayers=[]]
 * @returns {{active: boolean, mutedByUs: boolean, pausedMprisPlayers: string[], endsAtMs: number, userManuallyUnmuted: boolean}}
 */
export function activateSilentMode(
    state,
    {
        nowMs = Date.now(),
        durationMinutes = DEFAULT_SILENT_MODE_DURATION_MINUTES,
        wasAlreadyMuted = false,
        pausedMprisPlayers = [],
    } = {}
) {
    const safeNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : 0;
    const safeDuration = clampSilentModeDurationMinutes(durationMinutes);
    const endsAtMs = safeNowMs + safeDuration * MS_PER_MINUTE;

    const alreadyMutedByUs = Boolean(state?.active && state?.mutedByUs && !state?.userManuallyUnmuted);
    const mutedByUs = alreadyMutedByUs || !Boolean(wasAlreadyMuted);

    const existingPlayers = state?.active ? normalizePlayerList(state?.pausedMprisPlayers) : [];
    const mergedPlayers = normalizePlayerList([...existingPlayers, ...normalizePlayerList(pausedMprisPlayers)]);

    return {
        active: true,
        mutedByUs,
        pausedMprisPlayers: mergedPlayers,
        endsAtMs,
        userManuallyUnmuted: false,
    };
}

/**
 * Records that the user manually unmuted system output audio while Silent
 * Prayer Mode was active. Auto-restore will never override this decision.
 *
 * @param {object|null|undefined} state
 * @returns {{active: boolean, mutedByUs: boolean, pausedMprisPlayers: string[], endsAtMs: number|null, userManuallyUnmuted: boolean}}
 */
export function markManualUnmute(state) {
    if (!state?.active)
        return createSilentModeState();

    return {
        active: true,
        mutedByUs: false,
        pausedMprisPlayers: normalizePlayerList(state.pausedMprisPlayers),
        endsAtMs: typeof state.endsAtMs === 'number' && Number.isFinite(state.endsAtMs)
            ? state.endsAtMs
            : null,
        userManuallyUnmuted: true,
    };
}

/**
 * Determines whether the auto-restore timer should unmute system output audio
 * at `nowMs`. Strictly returns `false` if the user manually unmuted, if audio
 * was already muted beforehand (`!mutedByUs`), or if the window has not ended.
 *
 * @param {object|null|undefined} state
 * @param {number} nowMs
 * @returns {boolean}
 */
export function shouldAutoRestore(state, nowMs) {
    if (!state?.active)
        return false;
    if (state.userManuallyUnmuted)
        return false;
    if (!state.mutedByUs)
        return false;
    if (typeof state.endsAtMs !== 'number' || !Number.isFinite(state.endsAtMs))
        return false;
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs))
        return false;

    return nowMs >= state.endsAtMs;
}

/**
 * Returns the clean reset/restored Silent Prayer Mode state.
 *
 * @returns {{active: boolean, mutedByUs: boolean, pausedMprisPlayers: string[], endsAtMs: number|null, userManuallyUnmuted: boolean}}
 */
export function restoreSilentMode() {
    return createSilentModeState();
}

/**
 * Alias for resetting Silent Prayer Mode back to its inactive initial state.
 *
 * @returns {{active: boolean, mutedByUs: boolean, pausedMprisPlayers: string[], endsAtMs: number|null, userManuallyUnmuted: boolean}}
 */
export function resetSilentMode() {
    return createSilentModeState();
}

/**
 * Computes whole remaining seconds until Silent Prayer Mode expires.
 *
 * @param {object|null|undefined} state
 * @param {number} nowMs
 * @returns {number}
 */
export function getRemainingSeconds(state, nowMs) {
    if (!state?.active)
        return 0;
    if (typeof state.endsAtMs !== 'number' || !Number.isFinite(state.endsAtMs))
        return 0;
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs))
        return 0;

    return Math.max(0, Math.ceil((state.endsAtMs - nowMs) / 1000));
}
