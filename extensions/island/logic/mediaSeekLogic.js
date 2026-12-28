/**
 * logic/mediaSeekLogic.js
 *
 * Pure, zero-dependency playback position estimation, duration formatting,
 * and seek-bar ratio/microsecond conversion utilities for Nomon Island.
 */

const MICROSECONDS_PER_SECOND = 1_000_000;

/**
 * Returns whether the active media item supports interactive seeking.
 */
export function canSeekMedia({canSeek = false, length = null} = {}) {
    return Boolean(canSeek) && typeof length === 'number' && Number.isFinite(length) && length > 0;
}

/**
 * Estimates the current playback position in microseconds using a monotonic
 * clock delta and MPRIS playback rate, clamped safely to [0, lengthUs].
 */
export function estimatePlaybackPosition({
    positionUs = 0,
    lengthUs = null,
    rate = 1.0,
    playing = false,
    anchorTimeUs = null,
    nowUs = null,
} = {}) {
    const basePos = typeof positionUs === 'number' && Number.isFinite(positionUs)
        ? Math.max(0, positionUs)
        : 0;

    let estimated = basePos;
    if (playing &&
        typeof anchorTimeUs === 'number' && Number.isFinite(anchorTimeUs) &&
        typeof nowUs === 'number' && Number.isFinite(nowUs)) {
        const deltaUs = Math.max(0, nowUs - anchorTimeUs);
        const effectiveRate = typeof rate === 'number' && Number.isFinite(rate)
            ? Math.max(0, rate)
            : 1.0;
        estimated = basePos + deltaUs * effectiveRate;
    }

    const hasValidLength = typeof lengthUs === 'number' && Number.isFinite(lengthUs) && lengthUs > 0;
    const rounded = Math.round(estimated);
    if (hasValidLength)
        return Math.max(0, Math.min(Math.round(lengthUs), rounded));
    return Math.max(0, rounded);
}

/**
 * Formats a microsecond duration as mm:ss (under 1 hour) or h:mm:ss (1 hour or more).
 */
export function formatDuration(microseconds) {
    if (typeof microseconds !== 'number' || !Number.isFinite(microseconds) || microseconds <= 0)
        return '00:00';

    const totalSeconds = Math.floor(microseconds / MICROSECONDS_PER_SECOND);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    const mm = String(minutes).padStart(2, '0');
    const ss = String(seconds).padStart(2, '0');
    if (hours > 0)
        return `${hours}:${mm}:${ss}`;
    return `${mm}:${ss}`;
}

/**
 * Converts a microsecond playback position into a normalized slider ratio in [0, 1].
 */
export function positionToRatio(positionUs, lengthUs) {
    if (typeof lengthUs !== 'number' || !Number.isFinite(lengthUs) || lengthUs <= 0)
        return 0;
    if (typeof positionUs !== 'number' || !Number.isFinite(positionUs) || positionUs <= 0)
        return 0;

    return Math.max(0, Math.min(1, positionUs / lengthUs));
}

/**
 * Converts a normalized slider ratio in [0, 1] into a target microsecond position.
 */
export function ratioToPosition(ratio, lengthUs) {
    if (typeof lengthUs !== 'number' || !Number.isFinite(lengthUs) || lengthUs <= 0)
        return 0;
    if (typeof ratio !== 'number' || !Number.isFinite(ratio))
        return 0;

    const clamped = Math.max(0, Math.min(1, ratio));
    return Math.round(clamped * lengthUs);
}
