/**
 * tools/focus/logic/focusThemeLogic.js
 *
 * Pure, GTK-free theme palette resolvers for Nomon Focus Cairo widgets
 * (TimerRingWidget and StatsChartWidget) across light, dark, and GNOME
 * High Contrast modes.
 */

import {getNomonColors, resolveThemeState} from '../../../shared/designTokens.js';

function parseHexRgb(hex) {
    const clean = hex.replace('#', '');
    return [
        parseInt(clean.slice(0, 2), 16) / 255,
        parseInt(clean.slice(2, 4), 16) / 255,
        parseInt(clean.slice(4, 6), 16) / 255,
    ];
}

/**
 * Resolves Cairo RGBA colors and stroke metrics for TimerRingWidget.
 *
 * @param {object|null|undefined} themeState
 * @returns {Readonly<object>}
 */
export function getTimerRingPalette(themeState = null) {
    const {dark, highContrast, variant} = resolveThemeState(themeState);
    const colors = getNomonColors(themeState);
    const hasCustom = Boolean(themeState?.hasCustomColors && themeState?.colors && !highContrast);
    const highlightRgb = parseHexRgb(colors.inkHighlight);
    const activeRgb = parseHexRgb(hasCustom ? colors.activeBg : colors.inkHighlight);
    const primaryRgb = parseHexRgb(colors.inkPrimary);
    const accentRgb = parseHexRgb(colors.focusAccent);

    if (highContrast) {
        return Object.freeze({
            variant,
            lineWidth: 9,
            trackRgba: dark
                ? Object.freeze([1, 1, 1, 0.34])
                : Object.freeze([0, 0, 0, 0.28]),
            focusArcRgb: Object.freeze(highlightRgb),
            breakArcRgb: Object.freeze(accentRgb),
            runningAlpha: 1.0,
            pausedAlpha: 0.72,
            idleAlpha: 0.65,
            phaseFocusRgba: Object.freeze([...primaryRgb, 0.92]),
            phaseBreakRgba: Object.freeze([...accentRgb, 1.0]),
            timeRgba: Object.freeze([...highlightRgb, 1.0]),
            timePausedAlpha: 0.80,
            subTextRgba: Object.freeze([...primaryRgb, 0.88]),
        });
    }

    if (dark) {
        return Object.freeze({
            variant,
            lineWidth: 8,
            trackRgba: Object.freeze([1, 1, 1, 0.08]),
            focusArcRgb: Object.freeze(activeRgb),
            breakArcRgb: Object.freeze(accentRgb),
            runningAlpha: 0.96,
            pausedAlpha: 0.45,
            idleAlpha: 0.30,
            phaseFocusRgba: Object.freeze([...primaryRgb, 0.56]),
            phaseBreakRgba: Object.freeze([...primaryRgb, 0.90]),
            timeRgba: Object.freeze([...highlightRgb, 1.0]),
            timePausedAlpha: 0.65,
            subTextRgba: Object.freeze([...primaryRgb, 0.56]),
        });
    }

    return Object.freeze({
        variant,
        lineWidth: 8,
        trackRgba: Object.freeze([0, 0, 0, 0.11]),
        focusArcRgb: Object.freeze(activeRgb),
        breakArcRgb: Object.freeze(accentRgb),
        runningAlpha: 0.94,
        pausedAlpha: 0.48,
        idleAlpha: 0.34,
        phaseFocusRgba: Object.freeze([...primaryRgb, 0.64]),
        phaseBreakRgba: Object.freeze([...accentRgb, 0.96]),
        timeRgba: Object.freeze([...highlightRgb, 1.0]),
        timePausedAlpha: 0.62,
        subTextRgba: Object.freeze([...primaryRgb, 0.64]),
    });
}

/**
 * Resolves Cairo RGBA colors for StatsChartWidget.
 *
 * @param {object|null|undefined} themeState
 * @returns {Readonly<object>}
 */
export function getStatsChartPalette(themeState = null) {
    const {dark, highContrast, variant} = resolveThemeState(themeState);
    const colors = getNomonColors(themeState);
    const hasCustom = Boolean(themeState?.hasCustomColors && themeState?.colors && !highContrast);
    const highlightRgb = parseHexRgb(colors.inkHighlight);
    const activeRgb = parseHexRgb(hasCustom ? colors.activeBg : colors.inkHighlight);
    const primaryRgb = parseHexRgb(colors.inkPrimary);
    const accentRgb = parseHexRgb(colors.focusAccent);

    if (highContrast) {
        return Object.freeze({
            variant,
            gridLineWidth: 1.25,
            gridZeroRgba: dark
                ? Object.freeze([1, 1, 1, 0.72])
                : Object.freeze([0, 0, 0, 0.72]),
            gridRgba: dark
                ? Object.freeze([1, 1, 1, 0.36])
                : Object.freeze([0, 0, 0, 0.34]),
            tickTextRgba: Object.freeze([...primaryRgb, 0.90]),
            barCurrentRgba: Object.freeze([...highlightRgb, 1.0]),
            barPastRgba: Object.freeze([...accentRgb, 1.0]),
            barEmptyRgba: dark
                ? Object.freeze([1, 1, 1, 0.32])
                : Object.freeze([0, 0, 0, 0.28]),
            barStrokeRgba: Object.freeze([...highlightRgb, 0.95]),
            valueTextRgba: Object.freeze([...primaryRgb, 0.96]),
            xLabelCurrentRgba: Object.freeze([...highlightRgb, 1.0]),
            xLabelRgba: Object.freeze([...primaryRgb, 0.88]),
        });
    }

    if (dark) {
        return Object.freeze({
            variant,
            gridLineWidth: 1,
            gridZeroRgba: Object.freeze([1, 1, 1, 0.14]),
            gridRgba: Object.freeze([1, 1, 1, 0.06]),
            tickTextRgba: Object.freeze([0.96, 0.96, 0.97, 0.45]),
            barCurrentRgba: hasCustom
                ? Object.freeze([...activeRgb, 0.96])
                : Object.freeze([1, 1, 1, 0.96]),
            barPastRgba: Object.freeze([...accentRgb, 0.80]),
            barEmptyRgba: Object.freeze([1, 1, 1, 0.08]),
            barStrokeRgba: null,
            valueTextRgba: Object.freeze([0.96, 0.96, 0.97, 0.72]),
            xLabelCurrentRgba: Object.freeze([0.96, 0.96, 0.97, 0.95]),
            xLabelRgba: Object.freeze([0.96, 0.96, 0.97, 0.56]),
        });
    }

    return Object.freeze({
        variant,
        gridLineWidth: 1,
        gridZeroRgba: Object.freeze([0, 0, 0, 0.20]),
        gridRgba: Object.freeze([0, 0, 0, 0.09]),
        tickTextRgba: Object.freeze([...primaryRgb, 0.60]),
        barCurrentRgba: Object.freeze([...activeRgb, 0.92]),
        barPastRgba: Object.freeze([...accentRgb, 0.86]),
        barEmptyRgba: Object.freeze([0, 0, 0, 0.10]),
        barStrokeRgba: null,
        valueTextRgba: Object.freeze([...primaryRgb, 0.82]),
        xLabelCurrentRgba: Object.freeze([...highlightRgb, 0.96]),
        xLabelRgba: Object.freeze([...primaryRgb, 0.62]),
    });
}

/**
 * Resolves Cairo RGBA colors for HeatmapWidget intensity levels (0..4).
 *
 * @param {object|null|undefined} themeState
 * @returns {Readonly<object>}
 */
export function getHeatmapPalette(themeState = null) {
    const {dark, highContrast, variant} = resolveThemeState(themeState);
    const colors = getNomonColors(themeState);
    const hasCustom = Boolean(themeState?.hasCustomColors && themeState?.colors && !highContrast);
    const highlightRgb = parseHexRgb(colors.inkHighlight);
    const activeRgb = parseHexRgb(hasCustom ? colors.activeBg : colors.inkHighlight);
    const primaryRgb = parseHexRgb(colors.inkPrimary);

    if (highContrast) {
        return Object.freeze({
            variant,
            levels: Object.freeze([
                Object.freeze(dark ? [1, 1, 1, 0.08] : [0, 0, 0, 0.08]),
                Object.freeze([...primaryRgb, 0.30]),
                Object.freeze([...primaryRgb, 0.54]),
                Object.freeze([...highlightRgb, 0.78]),
                Object.freeze([...highlightRgb, 1.0]),
            ]),
            cellStrokeRgba: Object.freeze(dark ? [1, 1, 1, 0.42] : [0, 0, 0, 0.42]),
            futureCellRgba: Object.freeze(dark ? [1, 1, 1, 0.03] : [0, 0, 0, 0.03]),
            todayBorderRgba: Object.freeze([...highlightRgb, 1.0]),
            hoverBorderRgba: Object.freeze([...highlightRgb, 1.0]),
            labelTextRgba: Object.freeze([...primaryRgb, 0.92]),
        });
    }

    if (dark) {
        return Object.freeze({
            variant,
            levels: Object.freeze([
                Object.freeze([1, 1, 1, 0.05]),
                Object.freeze([...activeRgb, 0.18]),
                Object.freeze([...activeRgb, 0.36]),
                Object.freeze([...activeRgb, 0.62]),
                Object.freeze([...activeRgb, 0.92]),
            ]),
            cellStrokeRgba: Object.freeze([1, 1, 1, 0.04]),
            futureCellRgba: Object.freeze([1, 1, 1, 0.02]),
            todayBorderRgba: Object.freeze([...highlightRgb, 0.72]),
            hoverBorderRgba: Object.freeze([...highlightRgb, 0.95]),
            labelTextRgba: Object.freeze([0.96, 0.96, 0.97, 0.50]),
        });
    }

    return Object.freeze({
        variant,
        levels: Object.freeze([
            Object.freeze([0, 0, 0, 0.06]),
            Object.freeze([...activeRgb, 0.22]),
            Object.freeze([...activeRgb, 0.42]),
            Object.freeze([...activeRgb, 0.66]),
            Object.freeze([...activeRgb, 0.92]),
        ]),
        cellStrokeRgba: Object.freeze([0, 0, 0, 0.06]),
        futureCellRgba: Object.freeze([0, 0, 0, 0.02]),
        todayBorderRgba: Object.freeze([...highlightRgb, 0.72]),
        hoverBorderRgba: Object.freeze([...highlightRgb, 0.95]),
        labelTextRgba: Object.freeze([...primaryRgb, 0.62]),
    });
}
