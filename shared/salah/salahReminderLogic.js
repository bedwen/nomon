/**
 * shared/salah/salahReminderLogic.js
 *
 * Pure, testable pre-prayer reminder and exact-time notification evaluation.
 * Zero I/O, zero GNOME Shell imports.
 */

import {MS_PER_MINUTE} from './solarAstronomy.js';

export const FIVE_SALAH = Object.freeze([
    'fajr',
    'dhuhr',
    'asr',
    'maghrib',
    'isha',
]);

export const SALAH_LABELS = Object.freeze({
    fajr: 'Fajr',
    sunrise: 'Sunrise',
    dhuhr: 'Dhuhr',
    asr: 'Asr',
    maghrib: 'Maghrib',
    isha: 'Isha',
});

const AT_TIME_EARLY_WINDOW_MS = 30_000;
const AT_TIME_LATE_WINDOW_MS = 60_000;

/**
 * Evaluates which prayer reminder or at-time notifications should fire now.
 * Returns newly triggered notification descriptors without mutating `firedKeys`.
 */
export function evaluateSalahReminders({
    nowMs,
    dateKey,
    prayerTimes,
    formatTime,
    reminderEnabled = true,
    reminderMinutes = 15,
    notifyAtTime = true,
    firedKeys = new Set(),
}) {
    if (!prayerTimes || typeof nowMs !== 'number' || !Number.isFinite(nowMs))
        return [];

    const triggered = [];
    const safeLeadMinutes = Math.max(0, Math.trunc(reminderMinutes));
    const leadWindowMs = safeLeadMinutes * MS_PER_MINUTE;

    for (const prayer of FIVE_SALAH) {
        const targetMs = prayerTimes[prayer];
        if (typeof targetMs !== 'number' || !Number.isFinite(targetMs))
            continue;

        const remainingMs = targetMs - nowMs;
        const label = SALAH_LABELS[prayer];

        if (reminderEnabled && safeLeadMinutes > 0
            && remainingMs > AT_TIME_EARLY_WINDOW_MS
            && remainingMs <= leadWindowMs) {
            const key = `${dateKey}:${prayer}:pre:${safeLeadMinutes}`;
            if (!firedKeys.has(key)) {
                const minsLeft = Math.max(1, Math.ceil(remainingMs / MS_PER_MINUTE));
                triggered.push({
                    key,
                    kind: 'pre',
                    prayer,
                    remainingMinutes: minsLeft,
                    title: `${label} in ${minsLeft} min`,
                    body: `${label} prayer begins at ${formatTime(targetMs)}.`,
                });
            }
        }

        if (notifyAtTime
            && remainingMs <= AT_TIME_EARLY_WINDOW_MS
            && remainingMs >= -AT_TIME_LATE_WINDOW_MS) {
            const key = `${dateKey}:${prayer}:at`;
            if (!firedKeys.has(key)) {
                triggered.push({
                    key,
                    kind: 'at',
                    prayer,
                    remainingMinutes: 0,
                    title: `${label} Prayer Time`,
                    body: `It is now time for ${label} (${formatTime(targetMs)}).`,
                });
            }
        }
    }

    return triggered;
}
