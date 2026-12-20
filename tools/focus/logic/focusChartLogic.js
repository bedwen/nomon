/**
 * tools/focus/logic/focusChartLogic.js
 *
 * Pure formatting and scaling helpers for the Focus Cairo statistics chart.
 */

import {computeDailySeries, computeWeeklySeries} from '../../../shared/focusSessionsLogic.js';

export function formatDurationShort(totalSec) {
    const safe = Number.isFinite(totalSec) && totalSec > 0 ? Math.round(totalSec) : 0;
    const totalMinutes = Math.round(safe / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    if (hours > 0 && minutes > 0)
        return `${hours}h ${minutes}m`;
    if (hours > 0)
        return `${hours}h`;
    return `${minutes}m`;
}

export function computeChartMaxMinutes(bars, minMax = 60) {
    let peak = 0;
    for (const bar of Array.isArray(bars) ? bars : []) {
        if (bar && Number.isFinite(bar.minutes) && bar.minutes > peak)
            peak = bar.minutes;
    }
    if (peak <= 0)
        return minMax;

    // Round up to a clean multiple of 30m or 60m for readable grid ticks
    const step = peak <= 90 ? 30 : 60;
    return Math.max(minMax, Math.ceil(peak / step) * step);
}

export function buildChartDataset(sessions, granularity = 'daily', nowDate = new Date()) {
    const isWeekly = granularity === 'weekly';
    const bars = isWeekly
        ? computeWeeklySeries(sessions, 6, nowDate)
        : computeDailySeries(sessions, 7, nowDate);
    const maxMinutes = computeChartMaxMinutes(bars, isWeekly ? 120 : 60);
    const ticks = [0, Math.round(maxMinutes / 2), maxMinutes];

    return {
        granularity: isWeekly ? 'weekly' : 'daily',
        bars,
        maxMinutes,
        ticks,
    };
}
