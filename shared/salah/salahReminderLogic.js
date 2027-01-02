/**
 * shared/salah/salahReminderLogic.js
 *
 * Pure, testable pre-prayer reminder and exact-time notification evaluation.
 * Zero I/O, zero GNOME Shell imports.
 */

import {normalizeTranslator} from './salahTranslator.js';
import {MS_PER_MINUTE} from './solarAstronomy.js';

const N_ = s => s;

export const FIVE_SALAH = Object.freeze([
    'fajr',
    'dhuhr',
    'asr',
    'maghrib',
    'isha',
]);

export const SALAH_LABELS = Object.freeze({
    fajr: N_('Fajr'),
    sunrise: N_('Sunrise'),
    dhuhr: N_('Dhuhr'),
    asr: N_('Asr'),
    maghrib: N_('Maghrib'),
    isha: N_('Isha'),
});

/**
 * Returns the localized display label for a prayer identifier.
 * Falls back to the English default when no translator `t` is supplied.
 *
 * @param {string} prayer
 * @param {(text: string) => string} [t]
 * @returns {string}
 */
export function getSalahLabel(prayer, t) {
    const {t: translate} = normalizeTranslator(t);
    const raw = SALAH_LABELS[prayer];
    return raw ? translate(raw) : prayer;
}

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
    t,
    tn,
    tp,
}) {
    if (!prayerTimes || typeof nowMs !== 'number' || !Number.isFinite(nowMs))
        return [];

    const translator = (t && typeof t === 'object')
        ? normalizeTranslator(t)
        : normalizeTranslator({t, tn, tp});
    const {t: translate, tn: tnFn} = translator;
    const triggered = [];
    const safeLeadMinutes = Math.max(0, Math.trunc(reminderMinutes));
    const leadWindowMs = safeLeadMinutes * MS_PER_MINUTE;

    for (const prayer of FIVE_SALAH) {
        const targetMs = prayerTimes[prayer];
        if (typeof targetMs !== 'number' || !Number.isFinite(targetMs))
            continue;

        const remainingMs = targetMs - nowMs;
        const label = getSalahLabel(prayer, translator);

        if (reminderEnabled && safeLeadMinutes > 0
            && remainingMs > AT_TIME_EARLY_WINDOW_MS
            && remainingMs <= leadWindowMs) {
            const key = `${dateKey}:${prayer}:pre:${safeLeadMinutes}`;
            if (!firedKeys.has(key)) {
                const minsLeft = Math.max(1, Math.ceil(remainingMs / MS_PER_MINUTE));
                const formattedTime = formatTime(targetMs);
                // Translators: Pre-prayer reminder title. Keep {prayer} and {minutes} placeholders.
                const titleTemplate = (tn => tn(
                    '{prayer} in {minutes} minute',
                    '{prayer} in {minutes} min',
                    minsLeft
                ))(tnFn);
                triggered.push({
                    key,
                    kind: 'pre',
                    prayer,
                    remainingMinutes: minsLeft,
                    title: titleTemplate
                        .replace('{prayer}', label)
                        .replace('{minutes}', String(minsLeft)),
                    body: translate(N_('{prayer} prayer begins at {time}.'))
                        .replace('{prayer}', label)
                        .replace('{time}', formattedTime),
                });
            }
        }

        if (notifyAtTime
            && remainingMs <= AT_TIME_EARLY_WINDOW_MS
            && remainingMs >= -AT_TIME_LATE_WINDOW_MS) {
            const key = `${dateKey}:${prayer}:at`;
            if (!firedKeys.has(key)) {
                const formattedTime = formatTime(targetMs);
                triggered.push({
                    key,
                    kind: 'at',
                    prayer,
                    remainingMinutes: 0,
                    title: translate(N_('{prayer} Prayer Time'))
                        .replace('{prayer}', label),
                    body: translate(N_('It is now time for {prayer} ({time}).'))
                        .replace('{prayer}', label)
                        .replace('{time}', formattedTime),
                });
            }
        }
    }

    return triggered;
}
