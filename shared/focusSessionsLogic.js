/**
 * shared/focusSessionsLogic.js
 *
 * Pure, zero-dependency persistence serialization and statistics calculation
 * for Nomon Focus sessions (`~/.local/share/nomon-focus/sessions.json`).
 */

import {DEFAULT_FOCUS_CONFIG, FOCUS_PHASES, isValidPhase, normalizeTag} from './focusTimerLogic.js';

export const SESSIONS_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_SESSIONS = 2000;
export const MAX_SESSIONS_RAW_BYTES = 4 * 1024 * 1024;
const MAX_SESSION_ID_LENGTH = 128;

const DAY_LABELS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
const MONDAY_DAY_LABELS = Object.freeze(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
const MONTH_LABELS = Object.freeze([
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]);
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_HEATMAP_WEEKS = 12;
const MAX_HEATMAP_WEEKS = 52;

function pad2(n) {
    return String(n).padStart(2, '0');
}

/**
 * Formats a Date or ISO timestamp into a local `YYYY-MM-DD` date key.
 *
 * @param {Date|string|number} dateOrIso
 * @returns {string}
 */
export function toLocalDateKey(dateOrIso) {
    const date = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
    if (Number.isNaN(date.getTime()))
        return '';
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function getLocalDayStart(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function getMondayStart(date) {
    const dayStart = getLocalDayStart(date);
    const weekday = dayStart.getDay();
    const diff = weekday === 0 ? -6 : 1 - weekday;
    dayStart.setDate(dayStart.getDate() + diff);
    return dayStart;
}

/**
 * Normalizes a single persisted session record; returns null if unusable.
 *
 * @param {any} raw
 * @returns {object|null}
 */
export function normalizeSessionRecord(raw) {
    if (!raw || typeof raw !== 'object')
        return null;

    const durationSec = typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec)
        ? Math.max(0, Math.round(raw.durationSec))
        : 0;
    if (durationSec <= 0)
        return null;

    const endedAtDate = raw.endedAt ? new Date(raw.endedAt) : null;
    if (!endedAtDate || Number.isNaN(endedAtDate.getTime()))
        return null;
    const endedAt = endedAtDate.toISOString();

    const startedAtDate = raw.startedAt ? new Date(raw.startedAt) : null;
    const startedAt = startedAtDate && !Number.isNaN(startedAtDate.getTime())
        ? startedAtDate.toISOString()
        : new Date(endedAtDate.getTime() - durationSec * 1000).toISOString();

    const phase = isValidPhase(raw.phase) ? raw.phase : FOCUS_PHASES.FOCUS;
    const id = typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim().slice(0, MAX_SESSION_ID_LENGTH)
        : `${endedAtDate.getTime()}-${durationSec}`;

    return {
        id,
        startedAt,
        endedAt,
        durationSec,
        phase,
        tag: normalizeTag(raw.tag, DEFAULT_FOCUS_CONFIG.defaultTag),
        completed: raw.completed !== false,
    };
}

/**
 * Deserializes sessions JSON safely, returning `[]` on missing, oversized, or
 * corrupt input. Caps the number of retained records to `maxSessions`.
 *
 * @param {string|null|undefined} rawJson
 * @param {object} [options]
 * @param {number} [options.maxSessions=DEFAULT_MAX_SESSIONS]
 * @param {number} [options.maxRawBytes=MAX_SESSIONS_RAW_BYTES]
 * @returns {Array<object>}
 */
export function deserializeSessions(
    rawJson,
    {maxSessions = DEFAULT_MAX_SESSIONS, maxRawBytes = MAX_SESSIONS_RAW_BYTES} = {}
) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return [];

    const rawLimit = Number.isFinite(maxRawBytes) && maxRawBytes > 0
        ? Math.floor(maxRawBytes)
        : MAX_SESSIONS_RAW_BYTES;
    if (rawJson.length > rawLimit)
        return [];

    const limit = Number.isFinite(maxSessions) && maxSessions > 0
        ? Math.floor(maxSessions)
        : DEFAULT_MAX_SESSIONS;

    try {
        const parsed = JSON.parse(rawJson);
        const list = Array.isArray(parsed)
            ? parsed
            : (Array.isArray(parsed?.sessions) ? parsed.sessions : []);

        const startIdx = list.length > limit ? list.length - limit : 0;
        const normalized = [];
        for (let i = startIdx; i < list.length; i++) {
            const record = normalizeSessionRecord(list[i]);
            if (record)
                normalized.push(record);
        }
        return normalized;
    } catch {
        return [];
    }
}

/**
 * Serializes session records into schema-versioned JSON.
 *
 * @param {Array<object>} sessions
 * @returns {string}
 */
export function serializeSessions(sessions = []) {
    const safeList = [];
    for (const item of Array.isArray(sessions) ? sessions : []) {
        const record = normalizeSessionRecord(item);
        if (record)
            safeList.push(record);
    }
    return `${JSON.stringify({version: SESSIONS_SCHEMA_VERSION, sessions: safeList}, null, 2)}\n`;
}

/**
 * Appends a session record while trimming to `maxRecords`.
 *
 * @param {Array<object>} sessions
 * @param {object} rawRecord
 * @param {number} [maxRecords=DEFAULT_MAX_SESSIONS]
 * @returns {Array<object>}
 */
export function appendSession(sessions, rawRecord, maxRecords = DEFAULT_MAX_SESSIONS) {
    const base = Array.isArray(sessions) ? sessions.slice() : [];
    const record = normalizeSessionRecord(rawRecord);
    if (!record)
        return base;

    base.push(record);
    const limit = Math.max(1, Math.round(maxRecords));
    return base.length > limit ? base.slice(base.length - limit) : base;
}

const MAX_DATE_MS = 8640000000000000;

function formatLocalDateKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseEndedAtMs(rawEndedAt) {
    if (!rawEndedAt)
        return NaN;
    if (typeof rawEndedAt === 'string')
        return Date.parse(rawEndedAt);
    if (typeof rawEndedAt === 'number') {
        return Number.isFinite(rawEndedAt) && Math.abs(rawEndedAt) <= MAX_DATE_MS
            ? Math.trunc(rawEndedAt)
            : NaN;
    }
    if (rawEndedAt instanceof Date)
        return rawEndedAt.getTime();
    return new Date(rawEndedAt).getTime();
}

function extractCompletedFocusDurationSec(raw) {
    if (!raw || typeof raw !== 'object' || raw.completed === false)
        return 0;

    if (raw.phase !== FOCUS_PHASES.FOCUS && isValidPhase(raw.phase))
        return 0;

    if (typeof raw.durationSec !== 'number' || !Number.isFinite(raw.durationSec))
        return 0;

    const durationSec = Math.round(raw.durationSec);
    return durationSec > 0 ? durationSec : 0;
}

function computeStreaks(dayKeySet, nowDate) {
    if (dayKeySet.size === 0)
        return {currentStreakDays: 0, bestStreakDays: 0};

    // Current streak: consecutive local days ending today (or yesterday if today has no session yet)
    const today = getLocalDayStart(nowDate);
    let cursor = new Date(today.getTime());
    if (!dayKeySet.has(formatLocalDateKey(cursor))) {
        cursor.setDate(cursor.getDate() - 1);
    }

    let currentStreakDays = 0;
    while (dayKeySet.has(formatLocalDateKey(cursor))) {
        currentStreakDays += 1;
        cursor.setDate(cursor.getDate() - 1);
    }

    // Best streak across all distinct sorted dates
    const sortedKeys = Array.from(dayKeySet).sort();
    let bestStreakDays = 0;
    let runLength = 0;
    let prevTime = null;

    for (const key of sortedKeys) {
        const [y, m, d] = key.split('-').map(Number);
        const dayTime = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
        if (prevTime !== null && Math.round((dayTime - prevTime) / MS_PER_DAY) === 1) {
            runLength += 1;
        } else {
            runLength = 1;
        }
        if (runLength > bestStreakDays)
            bestStreakDays = runLength;
        prevTime = dayTime;
    }

    return {currentStreakDays, bestStreakDays};
}

/**
 * Computes aggregate KPI statistics, streaks, and tag breakdown.
 *
 * @param {Array<object>} sessions
 * @param {Date} [nowDate=new Date()]
 * @returns {{todayFocusSec: number, todaySessions: number, totalFocusSec: number, totalSessions: number, currentStreakDays: number, bestStreakDays: number, tagBreakdown: Array<{tag: string, totalSec: number, count: number}>}}
 */
export function computeFocusStats(sessions, nowDate = new Date()) {
    const todayKey = toLocalDateKey(nowDate);
    const dayKeys = new Set();
    const tagMap = new Map();

    let todayFocusSec = 0;
    let todaySessions = 0;
    let totalFocusSec = 0;
    let totalSessions = 0;

    if (Array.isArray(sessions)) {
        for (let i = 0; i < sessions.length; i++) {
            const raw = sessions[i];
            const durationSec = extractCompletedFocusDurationSec(raw);
            if (durationSec <= 0)
                continue;

            const endedAtMs = parseEndedAtMs(raw.endedAt);
            if (Number.isNaN(endedAtMs))
                continue;

            totalSessions += 1;
            totalFocusSec += durationSec;

            const key = formatLocalDateKey(new Date(endedAtMs));
            dayKeys.add(key);
            if (key === todayKey) {
                todayFocusSec += durationSec;
                todaySessions += 1;
            }

            const tag = normalizeTag(raw.tag, DEFAULT_FOCUS_CONFIG.defaultTag);
            const existing = tagMap.get(tag);
            if (existing) {
                existing.totalSec += durationSec;
                existing.count += 1;
            } else {
                tagMap.set(tag, {tag, totalSec: durationSec, count: 1});
            }
        }
    }

    const {currentStreakDays, bestStreakDays} = computeStreaks(dayKeys, nowDate);
    const tagBreakdown = Array.from(tagMap.values()).sort((a, b) => b.totalSec - a.totalSec);

    return {
        todayFocusSec,
        todaySessions,
        totalFocusSec,
        totalSessions,
        currentStreakDays,
        bestStreakDays,
        tagBreakdown,
    };
}

/**
 * Builds a daily focus time series for the last `days` local days (inclusive of today).
 *
 * @param {Array<object>} sessions
 * @param {number} [days=7]
 * @param {Date} [nowDate=new Date()]
 * @returns {Array<{dateKey: string, label: string, totalSec: number, minutes: number, count: number}>}
 */
export function computeDailySeries(sessions, days = 7, nowDate = new Date()) {
    const count = Math.max(1, Math.round(days));
    const buckets = new Map();
    const series = [];

    const today = getLocalDayStart(nowDate);
    const windowStartMs = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - (count - 1),
        0, 0, 0, 0
    ).getTime();
    const windowEndMs = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() + 1,
        0, 0, 0, 0
    ).getTime();

    for (let i = count - 1; i >= 0; i--) {
        const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i, 0, 0, 0, 0);
        const dateKey = formatLocalDateKey(d);
        const entry = {
            dateKey,
            label: DAY_LABELS[d.getDay()],
            totalSec: 0,
            minutes: 0,
            count: 0,
        };
        buckets.set(dateKey, entry);
        series.push(entry);
    }

    if (Array.isArray(sessions)) {
        for (let i = 0; i < sessions.length; i++) {
            const raw = sessions[i];
            const durationSec = extractCompletedFocusDurationSec(raw);
            if (durationSec <= 0)
                continue;

            const endedAtMs = parseEndedAtMs(raw.endedAt);
            if (Number.isNaN(endedAtMs) || endedAtMs < windowStartMs || endedAtMs >= windowEndMs)
                continue;

            const key = formatLocalDateKey(new Date(endedAtMs));
            const bucket = buckets.get(key);
            if (bucket) {
                bucket.totalSec += durationSec;
                bucket.count += 1;
            }
        }
    }

    for (const entry of series) {
        entry.minutes = Math.round(entry.totalSec / 60);
    }

    return series;
}

/**
 * Builds a weekly focus time series for the last `weeks` Monday-aligned weeks.
 *
 * @param {Array<object>} sessions
 * @param {number} [weeks=6]
 * @param {Date} [nowDate=new Date()]
 * @returns {Array<{weekKey: string, label: string, totalSec: number, minutes: number, count: number}>}
 */
export function computeWeeklySeries(sessions, weeks = 6, nowDate = new Date()) {
    const count = Math.max(1, Math.round(weeks));
    const buckets = new Map();
    const series = [];

    const currentMonday = getMondayStart(nowDate);
    const windowStartMs = new Date(
        currentMonday.getFullYear(),
        currentMonday.getMonth(),
        currentMonday.getDate() - (count - 1) * 7,
        0, 0, 0, 0
    ).getTime();
    const windowEndMs = new Date(
        currentMonday.getFullYear(),
        currentMonday.getMonth(),
        currentMonday.getDate() + 7,
        0, 0, 0, 0
    ).getTime();

    for (let i = count - 1; i >= 0; i--) {
        const monday = new Date(
            currentMonday.getFullYear(),
            currentMonday.getMonth(),
            currentMonday.getDate() - i * 7,
            0, 0, 0, 0
        );
        const weekKey = formatLocalDateKey(monday);
        const label = `${pad2(monday.getMonth() + 1)}/${pad2(monday.getDate())}`;
        const entry = {
            weekKey,
            label,
            totalSec: 0,
            minutes: 0,
            count: 0,
        };
        buckets.set(weekKey, entry);
        series.push(entry);
    }

    if (Array.isArray(sessions)) {
        for (let i = 0; i < sessions.length; i++) {
            const raw = sessions[i];
            const durationSec = extractCompletedFocusDurationSec(raw);
            if (durationSec <= 0)
                continue;

            const endedAtMs = parseEndedAtMs(raw.endedAt);
            if (Number.isNaN(endedAtMs) || endedAtMs < windowStartMs || endedAtMs >= windowEndMs)
                continue;

            const weekKey = formatLocalDateKey(getMondayStart(new Date(endedAtMs)));
            const bucket = buckets.get(weekKey);
            if (bucket) {
                bucket.totalSec += durationSec;
                bucket.count += 1;
            }
        }
    }

    for (const entry of series) {
        entry.minutes = Math.round(entry.totalSec / 60);
    }

    return series;
}

/**
 * Normalizes a heatmap intensity bucket in [0, 4] relative to `maxSec`.
 *
 * @param {number} totalSec
 * @param {number} maxSec
 * @returns {0|1|2|3|4}
 */
function normalizeIntensityBucket(totalSec, maxSec) {
    if (!Number.isFinite(totalSec) || totalSec <= 0 || !Number.isFinite(maxSec) || maxSec <= 0)
        return 0;
    const ratio = totalSec / maxSec;
    if (ratio <= 0.25)
        return 1;
    if (ratio <= 0.50)
        return 2;
    if (ratio <= 0.75)
        return 3;
    return 4;
}

/**
 * Computes a Monday-aligned weekly/monthly activity heatmap grid with
 * normalized intensity buckets (`0..4`), daily metadata, available tags,
 * and tag-filtered aggregates.
 *
 * Pure JS with zero GI/UI/service imports.
 *
 * @param {Array<object>} sessions
 * @param {object} [options]
 * @param {number} [options.weeks=12] Number of weeks to include (1..52).
 * @param {string|null} [options.tagFilter=null] Optional case-insensitive tag filter.
 * @param {Date|string|number} [options.now=new Date()] Reference date.
 * @returns {{
 *   weeks: number,
 *   tagFilter: string|null,
 *   startDateKey: string,
 *   endDateKey: string,
 *   todayDateKey: string,
 *   cells: Array<{dateKey: string, label: string, dayOfWeek: number, weekIndex: number, totalSec: number, minutes: number, count: number, intensity: 0|1|2|3|4, isToday: boolean, isFuture: boolean}>,
 *   columns: Array<Array<object>>,
 *   monthLabels: Array<{weekIndex: number, label: string}>,
 *   availableTags: string[],
 *   maxSec: number,
 *   maxMinutes: number,
 *   totalFocusSec: number,
 *   totalMinutes: number,
 *   totalSessions: number,
 *   activeDays: number,
 * }}
 */
export function computeHeatmapGrid(
    sessions,
    {weeks = DEFAULT_HEATMAP_WEEKS, tagFilter = null, now = new Date()} = {}
) {
    const safeWeeks = typeof weeks === 'number' && Number.isFinite(weeks) && weeks > 0
        ? Math.min(MAX_HEATMAP_WEEKS, Math.max(1, Math.round(weeks)))
        : DEFAULT_HEATMAP_WEEKS;

    const rawNow = now instanceof Date ? now : new Date(now);
    const nowDate = Number.isNaN(rawNow.getTime()) ? new Date() : rawNow;

    const today = getLocalDayStart(nowDate);
    const todayMs = today.getTime();
    const todayDateKey = formatLocalDateKey(today);
    const todayEndMs = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() + 1,
        0, 0, 0, 0
    ).getTime();

    const currentMonday = getMondayStart(today);
    const gridStart = new Date(
        currentMonday.getFullYear(),
        currentMonday.getMonth(),
        currentMonday.getDate() - (safeWeeks - 1) * 7,
        0, 0, 0, 0
    );
    const gridStartMs = gridStart.getTime();

    const normalizedTagFilter = typeof tagFilter === 'string' && tagFilter.trim()
        ? tagFilter.trim()
        : null;
    const tagFilterKey = normalizedTagFilter ? normalizedTagFilter.toLowerCase() : null;

    const buckets = new Map();
    const columns = [];
    const cells = [];
    const monthLabels = [];
    let lastMonth = -1;

    for (let w = 0; w < safeWeeks; w++) {
        const col = [];
        let weekHasNewMonth = null;
        for (let d = 0; d < 7; d++) {
            const offsetDays = w * 7 + d;
            const date = new Date(
                gridStart.getFullYear(),
                gridStart.getMonth(),
                gridStart.getDate() + offsetDays,
                0, 0, 0, 0
            );
            const dateKey = formatLocalDateKey(date);
            const dayMs = date.getTime();
            const isFuture = dayMs > todayMs;
            const cell = {
                dateKey,
                label: MONDAY_DAY_LABELS[d],
                dayOfWeek: d,
                weekIndex: w,
                totalSec: 0,
                minutes: 0,
                count: 0,
                intensity: 0,
                isToday: dateKey === todayDateKey,
                isFuture,
            };
            buckets.set(dateKey, cell);
            col.push(cell);
            cells.push(cell);

            const monthIdx = date.getMonth();
            if (w === 0 && d === 0) {
                weekHasNewMonth = monthIdx;
                lastMonth = monthIdx;
            } else if (monthIdx !== lastMonth && date.getDate() <= 7) {
                weekHasNewMonth = monthIdx;
                lastMonth = monthIdx;
            }
        }
        columns.push(col);
        if (weekHasNewMonth !== null)
            monthLabels.push({weekIndex: w, label: MONTH_LABELS[weekHasNewMonth]});
    }

    const availableTagTotals = new Map();
    const availableTagNames = new Map();
    let totalFocusSec = 0;
    let totalSessions = 0;

    if (Array.isArray(sessions)) {
        for (let i = 0; i < sessions.length; i++) {
            const raw = sessions[i];
            const durationSec = extractCompletedFocusDurationSec(raw);
            if (durationSec <= 0)
                continue;

            const endedAtMs = parseEndedAtMs(raw.endedAt);
            if (Number.isNaN(endedAtMs))
                continue;

            const tag = normalizeTag(raw.tag, DEFAULT_FOCUS_CONFIG.defaultTag);
            const tagKey = tag.toLowerCase();
            if (!availableTagNames.has(tagKey))
                availableTagNames.set(tagKey, tag);
            availableTagTotals.set(tagKey, (availableTagTotals.get(tagKey) ?? 0) + durationSec);

            if (tagFilterKey && tagKey !== tagFilterKey)
                continue;

            if (endedAtMs < gridStartMs || endedAtMs >= todayEndMs)
                continue;

            const dateKey = formatLocalDateKey(new Date(endedAtMs));
            const bucket = buckets.get(dateKey);
            if (bucket && !bucket.isFuture) {
                bucket.totalSec += durationSec;
                bucket.count += 1;
                totalFocusSec += durationSec;
                totalSessions += 1;
            }
        }
    }

    let maxSec = 0;
    let activeDays = 0;
    for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        cell.minutes = Math.round(cell.totalSec / 60);
        if (cell.totalSec > 0) {
            activeDays += 1;
            if (cell.totalSec > maxSec)
                maxSec = cell.totalSec;
        }
    }

    for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        cell.intensity = cell.isFuture ? 0 : normalizeIntensityBucket(cell.totalSec, maxSec);
    }

    const availableTags = Array.from(availableTagNames.entries())
        .sort((a, b) => {
            const diff = (availableTagTotals.get(b[0]) ?? 0) - (availableTagTotals.get(a[0]) ?? 0);
            if (diff !== 0)
                return diff;
            return a[1].localeCompare(b[1]);
        })
        .map(([, name]) => name);

    return {
        weeks: safeWeeks,
        tagFilter: normalizedTagFilter,
        startDateKey: cells.length > 0 ? cells[0].dateKey : todayDateKey,
        endDateKey: cells.length > 0 ? cells[cells.length - 1].dateKey : todayDateKey,
        todayDateKey,
        cells,
        columns,
        monthLabels,
        availableTags,
        maxSec,
        maxMinutes: Math.round(maxSec / 60),
        totalFocusSec,
        totalMinutes: Math.round(totalFocusSec / 60),
        totalSessions,
        activeDays,
    };
}
