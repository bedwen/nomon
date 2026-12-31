/**
 * extensions/focus/logic/salahFocusLogic.js
 *
 * Pure, GI-free domain logic for Prayer-Aware Pomodoro (Salah ↔ Focus synergy).
 */

const MS_PER_MINUTE = 60_000;

/**
 * Computes whether Focus should suggest shortening a planned session so it
 * finishes with a buffer before the next prayer time.
 *
 * @param {object} params
 * @param {number} params.plannedMinutes
 * @param {number} params.minutesUntilNextPrayer
 * @param {number} [params.bufferMinutes=3]
 * @param {number} [params.minSessionMinutes=5]
 * @param {string} [params.prayerName='']
 * @returns {{shouldSuggest: boolean, suggestedMinutes: number, prayerName: string, minutesRemaining: number}}
 */
export function computePrayerAdjustedDuration({
    plannedMinutes,
    minutesUntilNextPrayer,
    bufferMinutes = 3,
    minSessionMinutes = 5,
    prayerName = '',
} = {}) {
    const planned = Number.isFinite(plannedMinutes) ? Math.max(0, Math.round(plannedMinutes)) : 0;
    const remaining = Number.isFinite(minutesUntilNextPrayer)
        ? Math.max(0, Math.floor(minutesUntilNextPrayer))
        : 0;
    const buffer = Number.isFinite(bufferMinutes) ? Math.max(0, Math.round(bufferMinutes)) : 0;
    const minMinutes = Number.isFinite(minSessionMinutes) ? Math.max(1, Math.round(minSessionMinutes)) : 5;
    const safePrayerName = typeof prayerName === 'string' ? prayerName.trim() : '';

    if (planned <= 0 || remaining <= 0) {
        return {
            shouldSuggest: false,
            suggestedMinutes: planned,
            prayerName: safePrayerName,
            minutesRemaining: remaining,
        };
    }

    const availableMinutes = Math.floor(remaining - buffer);
    if (availableMinutes < minMinutes || availableMinutes >= planned) {
        return {
            shouldSuggest: false,
            suggestedMinutes: planned,
            prayerName: safePrayerName,
            minutesRemaining: remaining,
        };
    }

    return {
        shouldSuggest: true,
        suggestedMinutes: availableMinutes,
        prayerName: safePrayerName,
        minutesRemaining: remaining,
    };
}

/**
 * Parses a countdown string such as "00:18", "01:15", or "18m" into whole minutes.
 *
 * @param {unknown} raw
 * @returns {number|null}
 */
export function parseCountdownToMinutes(raw) {
    if (typeof raw !== 'string')
        return null;
    const trimmed = raw.trim();
    if (!trimmed)
        return null;

    const hhmm = trimmed.match(/^(\d{1,2}):(\d{2})$/);
    if (hhmm) {
        const hours = Number.parseInt(hhmm[1], 10);
        const mins = Number.parseInt(hhmm[2], 10);
        if (Number.isFinite(hours) && Number.isFinite(mins) && mins >= 0 && mins < 60)
            return hours * 60 + mins;
    }

    const minsOnly = trimmed.match(/^(\d+)\s*m$/i);
    if (minsOnly) {
        const mins = Number.parseInt(minsOnly[1], 10);
        if (Number.isFinite(mins) && mins >= 0)
            return mins;
    }

    return null;
}

/**
 * Extracts prayer countdown details from an `org.nomon.Salah.GetState()` payload
 * (object or JSON string).
 *
 * @param {string|object|null|undefined} rawState
 * @returns {{prayerName: string, minutesUntilNextPrayer: number}|null}
 */
export function parseSalahStateForFocus(rawState) {
    let parsed = rawState;
    if (typeof rawState === 'string') {
        try {
            parsed = JSON.parse(rawState);
        } catch {
            return null;
        }
    }

    if (!parsed || typeof parsed !== 'object' || parsed.configured !== true)
        return null;

    const prayerName = (
        (typeof parsed.nextPrayerLabel === 'string' && parsed.nextPrayerLabel.trim()) ||
        (typeof parsed.nextPrayer === 'string' && parsed.nextPrayer.trim()) ||
        'Next prayer'
    );

    if (Number.isFinite(parsed.nextPrayerRemainingMinutes) && parsed.nextPrayerRemainingMinutes > 0) {
        return {
            prayerName,
            minutesUntilNextPrayer: Math.ceil(parsed.nextPrayerRemainingMinutes),
        };
    }

    if (Number.isFinite(parsed.nextPrayerRemainingMs) && parsed.nextPrayerRemainingMs > 0) {
        return {
            prayerName,
            minutesUntilNextPrayer: Math.ceil(parsed.nextPrayerRemainingMs / MS_PER_MINUTE),
        };
    }

    const fallbackMinutes = parseCountdownToMinutes(parsed.nextPrayerIn);
    if (fallbackMinutes !== null && fallbackMinutes > 0) {
        return {
            prayerName,
            minutesUntilNextPrayer: fallbackMinutes,
        };
    }

    return null;
}

/**
 * Formats a calm, plain-language prayer suggestion message.
 *
 * @param {{prayerName: string, minutesRemaining: number, suggestedMinutes: number}} suggestion
 * @returns {string}
 */
export function formatPrayerSuggestionMessage(suggestion) {
    if (!suggestion)
        return '';
    const name = suggestion.prayerName || 'Next prayer';
    return `${name} in ${suggestion.minutesRemaining} min — run ${suggestion.suggestedMinutes} min session instead?`;
}
