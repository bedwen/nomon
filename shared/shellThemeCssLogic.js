/**
 * shared/shellThemeCssLogic.js
 *
 * Pure CSS override generator for GNOME Shell `St` stylesheets.
 * Every emitted selector is strictly scoped to `.nomon-<slug>-*` and repeats
 * its leading scoped class 4× (specificity `(0,4,0)`) so runtime overrides
 * loaded via `St.Theme.load_stylesheet()` (which uses `g_slist_prepend()`)
 * reliably win over static `(0,1,0)`–`(0,3,0)` rules in
 * `extensions/<slug>/stylesheet.css` while leaving inline `set_style()` intact.
 *
 * Zero gi://, resource:///, ui/, or services/ imports.
 */

import {hexToRgb, mixRgb, pickContrastingInk, rgbToHex, rgbaString} from './themeLogic.js';

const SPECIFICITY_REPEAT = 4;

function accentAlpha(colors, alpha) {
    const rgb = hexToRgb(colors.focusAccent);
    return rgbaString(rgb, alpha);
}

/**
 * Repeats the leading `.nomon-<slug>-*` class token in a single CSS selector
 * so it reaches `(0,4,0)` specificity while remaining strictly scoped.
 *
 * @param {string} selector
 * @param {string} slug
 * @returns {string}
 */
export function boostScopedSelector(selector, slug) {
    const trimmed = selector.trim();
    if (!trimmed)
        return trimmed;
    const prefix = `.nomon-${slug}-`;
    if (!trimmed.startsWith(prefix))
        return trimmed;

    const match = trimmed.match(/^(\.[A-Za-z0-9_-]+)/);
    if (!match)
        return trimmed;

    const leadingClass = match[1];
    return leadingClass.repeat(SPECIFICITY_REPEAT) + trimmed.slice(leadingClass.length);
}

/**
 * Boosts the specificity of every selector block in a generated CSS string.
 * Preserves block comments and declaration bodies verbatim.
 *
 * @param {string} css
 * @param {string} slug
 * @returns {string}
 */
export function boostCssSpecificity(css, slug) {
    if (!css)
        return '';
    return css.replace(
        /(\/\*[\s\S]*?\*\/)|(\{[^{}]*\})|([^{}/]+(?=\{))/g,
        (match, comment, declarationBlock, selectorList) => {
            if (comment || declarationBlock)
                return match;
            const parts = selectorList
                .split(',')
                .map(part => boostScopedSelector(part, slug))
                .filter(Boolean);
            if (parts.length === 0)
                return selectorList;
            const leadingNewline = selectorList.startsWith('\n') ? '\n' : '';
            return `${leadingNewline}${parts.join(',\n')}`;
        }
    );
}

/**
 * Declarative semantic role registry for Nomon Island runtime CSS overrides.
 * Every selector is strictly scoped to `.nomon-island-*` and mapped to a
 * design-token role so newly added Island UI controls stay harmonized across
 * dark, light, high-contrast, and custom accent/surface themes.
 */
export const ISLAND_SEMANTIC_ROLES = Object.freeze({
    surfacesBase: Object.freeze([
        '.nomon-island-pill',
        '.nomon-island-pill-expanded',
        '.nomon-island-pill-micro',
    ]),
    surfacesOverlay: Object.freeze([
        '.nomon-island-tooltip',
        '.nomon-island-osd-droplet',
        '.nomon-island-shelf-drop-drawer',
        '.nomon-island-shelf-preview-popover',
        '.nomon-island-shelf-drag-ghost',
        '.nomon-island-editor-drag-ghost',
        '.nomon-island-push',
        '.nomon-island-volume-feedback',
    ]),
    surfacesCard: Object.freeze([
        '.nomon-island-card',
        '.nomon-island-unified-bar',
        '.nomon-island-media-card',
        '.nomon-island-shelf-section',
        '.nomon-island-quick-row',
        '.nomon-island-quick-row-split',
        '.nomon-island-inset-card',
        '.nomon-island-focus-card',
        '.nomon-island-salah-card',
        '.nomon-island-workspace-row',
        '.nomon-island-mini-actions-card',
        '.nomon-island-mic-row',
        '.nomon-island-app-mixer-row',
        '.nomon-island-header-capsule',
        '.nomon-island-shelf-slot',
        '.nomon-island-shelf-slot-thumb',
        '.nomon-island-shelf-slot-text-preview',
        '.nomon-island-shelf-drop-slot',
        '.nomon-island-shelf-drop-slot-filled',
        '.nomon-island-shelf-preview-image',
        '.nomon-island-editor-strip-scroll',
        '.nomon-island-editor-reorder-bar',
        '.nomon-island-notif-child-row',
        '.nomon-island-art',
        '.nomon-island-push-icon-box',
        '.nomon-island-activity-pill',
        '.nomon-island-shelf-status',
    ]),
    transparentSurfaces: Object.freeze([
        '.nomon-island-dot',
        '.nomon-island-dot-paused',
        '.nomon-island-media-raise-btn',
        '.nomon-island-media-controls',
        '.nomon-island-capsule-icon-bin',
        '.nomon-island-shelf-drop-strip',
    ]),
    dividers: Object.freeze([
        '.nomon-island-unified-divider',
        '.nomon-island-quick-divider',
        '.nomon-island-stats-separator',
    ]),
    topBorders: Object.freeze([
        '.nomon-island-audio-drawer',
        '.nomon-island-brightness-row-separated',
    ]),
    leftBorders: Object.freeze([
        '.nomon-island-notif-group-drawer',
    ]),
    textPrimary: Object.freeze([
        '.nomon-island-clock',
        '.nomon-island-battery-icon',
        '.nomon-island-battery-label',
        '.nomon-island-header-date',
        '.nomon-island-header-cap-icon',
        '.nomon-island-workspace-badge-label',
        '.nomon-island-media-title',
        '.nomon-island-compact-track',
        '.nomon-island-notif-heading',
        '.nomon-island-notif-title',
        '.nomon-island-notif-child-title',
        '.nomon-island-notif-icon',
        '.nomon-island-notif-badge-icon',
        '.nomon-island-push-title',
        '.nomon-island-push-icon',
        '.nomon-island-shelf-title',
        '.nomon-island-shelf-slot-label',
        '.nomon-island-shelf-slot-icon',
        '.nomon-island-shelf-drop-slot-icon',
        '.nomon-island-shelf-drop-slot-label',
        '.nomon-island-shelf-preview-title',
        '.nomon-island-shelf-preview-body',
        '.nomon-island-osd-droplet-icon',
        '.nomon-island-osd-droplet-pct',
        '.nomon-island-osd-droplet-status',
        '.nomon-island-quick-icon',
        '.nomon-island-quick-pct',
        '.nomon-island-salah-hijri',
        '.nomon-island-salah-time',
        '.nomon-island-stat-value',
        '.nomon-island-dot-icon',
        '.nomon-island-art-icon',
        '.nomon-island-volume-feedback-icon',
        '.nomon-island-volume-feedback-label',
        '.nomon-island-activity-icon',
        '.nomon-island-activity-label',
        '.nomon-island-activity-pct',
        '.nomon-island-focus-pill-label',
        '.nomon-island-player-switch-icon',
        '.nomon-island-player-switch-label',
        '.nomon-island-audio-device-icon',
        '.nomon-island-app-mixer-icon',
        '.nomon-island-app-mixer-label',
        '.nomon-island-app-mixer-mute-icon',
        '.nomon-island-wifi-drawer-title',
        '.nomon-island-bluetooth-drawer-title',
        '.nomon-island-wifi-refresh-icon',
        '.nomon-island-editor-title',
        '.nomon-island-editor-chip-icon',
        '.nomon-island-editor-chip-label',
        '.nomon-island-editor-picker-icon',
        '.nomon-island-editor-picker-label',
        '.nomon-island-editor-selected-label',
    ]),
    inheritedText: Object.freeze([
        '.nomon-island-audio-device-label',
    ]),
    textSecondary: Object.freeze([
        '.nomon-island-workspace-pill',
        '.nomon-island-inset-btn',
        '.nomon-island-bt-icon',
        '.nomon-island-bt-count',
        '.nomon-island-keep-awake-icon',
        '.nomon-island-night-light-icon',
        '.nomon-island-player-switch-chevron',
        '.nomon-island-wifi-lock-icon',
        '.nomon-island-app-mixer-pct',
        '.nomon-island-editor-picker-heading',
        '.nomon-island-editor-picker-add-icon',
    ]),
    textMuted: Object.freeze([
        '.nomon-island-media-artist',
        '.nomon-island-media-time',
        '.nomon-island-notif-body',
        '.nomon-island-notif-child-body',
        '.nomon-island-push-body',
        '.nomon-island-shelf-count',
        '.nomon-island-shelf-preview-footer',
        '.nomon-island-salah-name',
        '.nomon-island-stat-caption',
        '.nomon-island-idle-note',
        '.nomon-island-osd-droplet-muted',
        '.nomon-island-pill-quick-btn-muted',
        '.nomon-island-wifi-empty-label',
        '.nomon-island-wifi-pending-label',
        '.nomon-island-bluetooth-empty-label',
        '.nomon-island-bluetooth-pending-label',
        '.nomon-island-power-profile-pending-label',
        '.nomon-island-app-mixer-pct-muted',
        '.nomon-island-editor-hint',
    ]),
    controlsNeutral: Object.freeze([
        '.nomon-island-workspace-badge',
        '.nomon-island-icon-btn',
        '.nomon-island-ctrl-btn',
        '.nomon-island-salah-slot',
        '.nomon-island-salah-countdown',
        '.nomon-island-salah-setup-btn',
        '.nomon-island-wifi-power-btn',
        '.nomon-island-bluetooth-power-btn',
        '.nomon-island-audio-device-btn',
        '.nomon-island-shelf-clear-btn',
        '.nomon-island-shelf-action-btn',
        '.nomon-island-focus-extend-btn',
        '.nomon-island-focus-icon-btn',
        '.nomon-island-focus-pill-btn',
        '.nomon-island-header-cap-btn',
        '.nomon-island-header-date-btn',
        '.nomon-island-capsule-icon-btn',
        '.nomon-island-quick-side-btn',
        '.nomon-island-player-switch',
        '.nomon-island-notif-clear',
        '.nomon-island-notif-clear-group',
        '.nomon-island-notif-count',
        '.nomon-island-push-action-btn',
        '.nomon-island-push-dismiss',
        '.nomon-island-push-main',
        '.nomon-island-shelf-slot-pin',
        '.nomon-island-shelf-slot-remove',
        '.nomon-island-editor-chip',
        '.nomon-island-editor-chip-main',
        '.nomon-island-editor-chip-remove',
        '.nomon-island-editor-count',
        '.nomon-island-editor-nudge-btn',
        '.nomon-island-editor-picker-item',
        '.nomon-island-editor-remove-btn',
        '.nomon-island-editor-reset-btn',
        '.nomon-island-media-raisable',
        '.nomon-island-keep-awake-badge',
    ]),
    controlsNeutralHover: Object.freeze([
        '.nomon-island-workspace-badge',
        '.nomon-island-icon-btn',
        '.nomon-island-ctrl-btn',
        '.nomon-island-workspace-pill',
        '.nomon-island-inset-btn',
        '.nomon-island-wifi-power-btn',
        '.nomon-island-bluetooth-power-btn',
        '.nomon-island-audio-device-btn',
        '.nomon-island-shelf-clear-btn',
        '.nomon-island-shelf-action-btn',
        '.nomon-island-focus-extend-btn',
        '.nomon-island-focus-icon-btn',
        '.nomon-island-focus-pill-btn',
        '.nomon-island-header-cap-btn',
        '.nomon-island-header-date-btn',
        '.nomon-island-capsule-icon-btn',
        '.nomon-island-quick-side-btn',
        '.nomon-island-player-switch',
        '.nomon-island-notif-clear',
        '.nomon-island-notif-clear-group',
        '.nomon-island-notif-count',
        '.nomon-island-notif-child-row',
        '.nomon-island-push-action-btn',
        '.nomon-island-push-dismiss',
        '.nomon-island-push-main',
        '.nomon-island-shelf-slot-pin',
        '.nomon-island-shelf-slot-remove',
        '.nomon-island-editor-chip-remove',
        '.nomon-island-editor-nudge-btn',
        '.nomon-island-editor-picker-item',
        '.nomon-island-editor-remove-btn',
        '.nomon-island-editor-reset-btn',
        '.nomon-island-salah-setup-btn',
        '.nomon-island-media-raisable',
    ]),
    controlsDisabled: Object.freeze([
        '.nomon-island-ctrl-btn-disabled',
        '.nomon-island-inset-btn-disabled',
        '.nomon-island-mini-action-btn-unavailable',
        '.nomon-island-pill-quick-btn-unavailable',
        '.nomon-island-editor-picker-item-disabled',
        '.nomon-island-editor-nudge-disabled',
    ]),
    dotsNeutral: Object.freeze([
        '.nomon-island-workspace-dot',
        '.nomon-island-workspace-dot-edge',
        '.nomon-island-micro-dot',
        '.nomon-island-micro-dot-edge',
        '.nomon-island-micro-status-dot',
        '.nomon-island-focus-pill-paused',
    ]),
    progressTracks: Object.freeze([
        '.nomon-island-osd-droplet-track',
        '.nomon-island-activity-track',
    ]),
    progressFills: Object.freeze([
        '.nomon-island-osd-droplet-fill',
        '.nomon-island-activity-fill',
        '.nomon-island-activity-indeterminate',
        '.nomon-island-focus-pill-dot',
        '.nomon-island-editor-drop-indicator',
    ]),
    activeButtons: Object.freeze([
        '.nomon-island-micro-dot-active',
        '.nomon-island-workspace-dot-active',
        '.nomon-island-icon-btn-active',
        '.nomon-island-workspace-pill-active',
        '.nomon-island-mini-action-btn-active',
        '.nomon-island-focus-btn-active',
        '.nomon-island-ctrl-btn-primary',
        '.nomon-island-output-toggle-btn-active',
        '.nomon-island-app-mixer-toggle-btn-active',
        '.nomon-island-wifi-toggle-btn-active',
        '.nomon-island-power-profile-toggle-btn-active',
        '.nomon-island-bluetooth-toggle-btn-active',
        '.nomon-island-bluetooth-power-btn-active',
        '.nomon-island-wifi-power-btn-active',
        '.nomon-island-audio-device-btn-active',
        '.nomon-island-night-light-btn-active',
        '.nomon-island-notif-count-expanded',
    ]),
    activeButtonsHover: Object.freeze([
        '.nomon-island-icon-btn-active',
        '.nomon-island-workspace-pill-active',
        '.nomon-island-mini-action-btn-active',
        '.nomon-island-focus-btn-active',
        '.nomon-island-ctrl-btn-primary',
        '.nomon-island-output-toggle-btn-active',
        '.nomon-island-app-mixer-toggle-btn-active',
        '.nomon-island-wifi-toggle-btn-active',
        '.nomon-island-power-profile-toggle-btn-active',
        '.nomon-island-bluetooth-toggle-btn-active',
        '.nomon-island-bluetooth-power-btn-active',
        '.nomon-island-wifi-power-btn-active',
        '.nomon-island-audio-device-btn-active',
        '.nomon-island-night-light-btn-active',
    ]),
    activeRowChildren: Object.freeze([
        '.nomon-island-audio-device-btn-active .nomon-island-audio-device-icon',
        '.nomon-island-audio-device-btn-active .nomon-island-audio-device-check',
    ]),
    accentTintedSurfaces: Object.freeze([
        '.nomon-island-inset-btn-active',
        '.nomon-island-salah-slot-active',
        '.nomon-island-shelf-drop-slot-hover',
        '.nomon-island-editor-chip-selected',
        '.nomon-island-activity-pill-done',
        '.nomon-island-shelf-status-success',
        '.nomon-island-shelf-slot-copied',
        '.nomon-island-shelf-slot-copied-badge',
    ]),
    accentSolidDots: Object.freeze([
        '.nomon-island-micro-status-notification',
        '.nomon-island-notif-badge-dot',
        '.nomon-island-micro-status-media',
        '.nomon-island-focus-pill-dot-break',
    ]),
    accentTextIcons: Object.freeze([
        '.nomon-island-shelf-slot-pin-active',
        '.nomon-island-audio-device-check',
    ]),
    semanticWarningText: Object.freeze([
        '.nomon-island-power-profile-degraded-label',
        '.nomon-island-stat-hot',
    ]),
    semanticWarningSurfaces: Object.freeze([
        '.nomon-island-shelf-status-warning',
        '.nomon-island-editor-count-full',
    ]),
    semanticWarningBorders: Object.freeze([
        '.nomon-island-shelf-slot-missing',
    ]),
    semanticDangerSurfaces: Object.freeze([
        '.nomon-island-mic-mute-btn-muted',
        '.nomon-island-app-mixer-mute-btn-muted',
        '.nomon-island-bluetooth-error-bar',
        '.nomon-island-shelf-status-error',
        '.nomon-island-shelf-drop-slot-rejected',
        '.nomon-island-activity-pill-error',
    ]),
    semanticDangerButtons: Object.freeze([
        '.nomon-island-rec-btn',
    ]),
    semanticDangerButtonChildren: Object.freeze([
        '.nomon-island-rec-icon',
        '.nomon-island-rec-label',
    ]),
    semanticDangerDots: Object.freeze([
        '.nomon-island-micro-status-recording',
    ]),
    focusRings: Object.freeze([
        '.nomon-island-pill-quick-btn:focus',
        '.nomon-island-workspace-badge:focus',
        '.nomon-island-icon-btn:focus',
        '.nomon-island-workspace-pill:focus',
        '.nomon-island-mini-action-btn:focus',
        '.nomon-island-chip:focus',
        '.nomon-island-ctrl-btn:focus',
        '.nomon-island-notif-row:focus',
        '.nomon-island-notif-child-row:focus',
        '.nomon-island-notif-action-btn:focus',
        '.nomon-island-notif-clear:focus',
        '.nomon-island-notif-clear-group:focus',
        '.nomon-island-notif-count:focus',
        '.nomon-island-shelf-slot-main:focus',
        '.nomon-island-shelf-window-main:focus',
        '.nomon-island-shelf-clear-btn:focus',
        '.nomon-island-shelf-action-btn:focus',
        '.nomon-island-focus-extend-btn:focus',
        '.nomon-island-focus-icon-btn:focus',
        '.nomon-island-audio-device-btn:focus',
        '.nomon-island-wifi-power-btn:focus',
        '.nomon-island-bluetooth-power-btn:focus',
        '.nomon-island-header-cap-btn:focus',
        '.nomon-island-header-date-btn:focus',
        '.nomon-island-capsule-icon-btn:focus',
        '.nomon-island-player-switch:focus',
        '.nomon-island-push-action-btn:focus',
        '.nomon-island-push-dismiss:focus',
        '.nomon-island-push-main:focus',
        '.nomon-island-media-raisable:focus',
        '.nomon-island-rec-btn:focus',
        '.nomon-island-salah-setup-btn:focus',
        '.nomon-island-editor-chip-main:focus',
        '.nomon-island-editor-chip-remove:focus',
        '.nomon-island-editor-nudge-btn:focus',
        '.nomon-island-editor-picker-item:focus',
        '.nomon-island-editor-reset-btn:focus',
    ]),
    highContrastBorders: Object.freeze([
        '.nomon-island-pill',
        '.nomon-island-pill-expanded',
        '.nomon-island-shelf-section',
        '.nomon-island-media-card',
        '.nomon-island-quick-row',
        '.nomon-island-salah-card',
        '.nomon-island-app-mixer-row',
        '.nomon-island-bluetooth-error-bar',
        '.nomon-island-shelf-status',
    ]),
});

function formatCssRule(selectors, declarations) {
    return `${selectors.join(',\n')} {\n${declarations.map(d => `    ${d}`).join('\n')}\n}`;
}

function buildIslandOverrideCss(resolvedTheme) {
    if (resolvedTheme.dark && !resolvedTheme.highContrast && !resolvedTheme.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';
    const focusShadow = `inset 0 0 0 2px ${c.focusRing}`;
    const accentTint = accentAlpha(c, isLight ? 0.16 : 0.22);
    const accentHoverTint = accentAlpha(c, isLight ? 0.24 : 0.30);
    const accentBorder = accentAlpha(c, isLight ? 0.55 : 0.65);
    const warningTint = rgbaString(hexToRgb(c.semanticWarning), isLight ? 0.14 : 0.20);
    const warningBorder = rgbaString(hexToRgb(c.semanticWarning), isLight ? 0.45 : 0.55);
    const dangerRgb = hexToRgb(c.semanticDanger);
    const dangerInk = pickContrastingInk(dangerRgb);
    const dangerHoverBg = rgbToHex(mixRgb(dangerRgb, isLight ? [0, 0, 0] : [255, 255, 255], 0.12));
    const dangerTint = rgbaString(dangerRgb, isLight ? 0.14 : 0.22);
    const dangerHoverTint = rgbaString(dangerRgb, isLight ? 0.22 : 0.32);
    const dangerBorder = rgbaString(dangerRgb, isLight ? 0.45 : 0.55);
    const sliderTrack = isLight ? 'rgba(0, 0, 0, 0.16)' : 'rgba(255, 255, 255, 0.16)';
    const r = ISLAND_SEMANTIC_ROLES;

    const blocks = [
        `/* Generated runtime theme overrides for Nomon Island */`,
        formatCssRule(r.surfacesBase, [
            `background-color: ${c.surfaceBase};`,
            `border-color: ${c.borderExpanded};`,
            `color: ${c.inkPrimary};`,
        ]),
        formatCssRule(r.surfacesOverlay, [
            `background-color: ${c.surfaceMenu};`,
            `border-color: ${c.borderExpanded};`,
            `color: ${c.inkPrimary};`,
        ]),
        `.nomon-island-themed-menu,
.nomon-island-themed-menu .popup-menu-content {
    background-color: ${c.surfaceMenu};
    border-color: ${c.borderExpanded};
    color: ${c.inkPrimary};
}`,
        `.nomon-island-themed-menu .popup-menu-item,
.nomon-island-themed-menu .calendar-day-base,
.nomon-island-themed-menu .message,
.nomon-island-themed-menu .message-title {
    color: ${c.inkPrimary};
}`,
        `.nomon-island-themed-menu .message-body,
.nomon-island-themed-menu .calendar-other-month-day {
    color: ${c.inkMuted};
}`,
        `.nomon-island-themed-menu .quick-toggle,
.nomon-island-themed-menu .icon-button,
.nomon-island-themed-menu .quick-toggle-menu {
    background-color: ${c.surfaceControl};
    color: ${c.inkPrimary};
}`,
        `.nomon-island-themed-menu .quick-toggle:hover,
.nomon-island-themed-menu .icon-button:hover {
    background-color: ${c.surfaceControlHover};
}`,
        `.nomon-island-themed-menu .quick-toggle:checked,
.nomon-island-themed-menu .quick-menu-toggle .quick-toggle:checked,
.nomon-island-themed-menu .quick-menu-toggle .quick-toggle-arrow:checked {
    background-color: ${c.activeBg};
    color: ${c.inkOnActive};
}`,
        `.nomon-island-themed-menu .slider {
    -barlevel-active-background-color: ${c.focusAccent};
}`,
        formatCssRule(r.surfacesCard, [
            `background-color: ${c.surfaceCard};`,
            `border-color: ${c.borderCard};`,
            `color: ${c.inkPrimary};`,
        ]),
        formatCssRule(r.transparentSurfaces, [
            `background-color: transparent;`,
        ]),
        formatCssRule(r.dividers, [
            `background-color: ${c.borderCard};`,
        ]),
        formatCssRule(r.topBorders, [
            `border-top-color: ${c.borderCard};`,
        ]),
        formatCssRule(r.leftBorders, [
            `border-left-color: ${c.borderCard};`,
        ]),
        formatCssRule(r.textPrimary, [
            `color: ${c.inkPrimary};`,
        ]),
        formatCssRule(r.inheritedText, [
            `color: inherit;`,
        ]),
        formatCssRule(r.textSecondary, [
            `color: ${c.inkSecondary};`,
        ]),
        formatCssRule(r.textMuted, [
            `color: ${c.inkMuted};`,
        ]),
        formatCssRule(r.controlsNeutral, [
            `background-color: ${c.surfaceControl};`,
            `border-color: ${c.borderCard};`,
            `color: ${c.inkPrimary};`,
        ]),
        formatCssRule(
            r.controlsNeutralHover.map(sel => `${sel}:hover`),
            [
                `background-color: ${c.surfaceControlHover};`,
                `color: ${c.inkHighlight};`,
            ]
        ),
        formatCssRule(r.controlsDisabled, [
            `background-color: ${c.surfaceDisabled};`,
            `color: ${c.inkDisabled};`,
        ]),
        formatCssRule(r.dotsNeutral, [
            `background-color: ${c.inkDisabled};`,
        ]),
        formatCssRule(r.progressTracks, [
            `background-color: ${sliderTrack};`,
        ]),
        formatCssRule(r.progressFills, [
            `background-color: ${c.activeBg};`,
        ]),
        formatCssRule(r.accentTintedSurfaces, [
            `background-color: ${accentTint};`,
            `border-color: ${accentBorder};`,
            `color: ${c.inkHighlight};`,
        ]),
        `.nomon-island-inset-btn-active:hover {
    background-color: ${accentHoverTint};
    color: ${c.inkHighlight};
}`,
        `.nomon-island-salah-slot-active .nomon-island-salah-name,
.nomon-island-salah-slot-active .nomon-island-salah-time {
    color: ${c.inkHighlight};
}`,
        formatCssRule(r.accentSolidDots, [
            `background-color: ${c.focusAccent};`,
        ]),
        formatCssRule(r.accentTextIcons, [
            `color: ${c.focusAccent};`,
        ]),
        `.nomon-island-pill-quick-btn-active {
    background-color: ${accentTint};
    color: ${c.focusAccent};
    border-color: ${accentBorder};
}`,
        `.nomon-island-shelf-slot-pinned {
    border-color: ${accentBorder};
}`,
        `.nomon-island-bt-badge {
    border-color: ${accentBorder};
    color: ${c.focusAccent};
}`,
        formatCssRule(r.activeButtons, [
            `background-color: ${c.activeBg};`,
            `color: ${c.inkOnActive};`,
        ]),
        formatCssRule(
            r.activeButtonsHover.map(sel => `${sel}:hover`),
            [
                `background-color: ${c.activeBgHover};`,
                `color: ${c.inkOnActive};`,
            ]
        ),
        formatCssRule(r.activeRowChildren, [
            `color: ${c.inkOnActive};`,
        ]),
        formatCssRule(r.semanticWarningText, [
            `color: ${c.semanticWarning};`,
        ]),
        formatCssRule(r.semanticWarningSurfaces, [
            `background-color: ${warningTint};`,
            `border-color: ${warningBorder};`,
            `color: ${c.semanticWarning};`,
        ]),
        formatCssRule(r.semanticWarningBorders, [
            `border-color: ${warningBorder};`,
        ]),
        formatCssRule(r.semanticDangerSurfaces, [
            `background-color: ${dangerTint};`,
            `border-color: ${dangerBorder};`,
            `color: ${c.semanticDanger};`,
        ]),
        `.nomon-island-mic-mute-btn-muted:hover,
.nomon-island-app-mixer-mute-btn-muted:hover {
    background-color: ${dangerHoverTint};
    color: ${c.semanticDanger};
}`,
        formatCssRule(r.semanticDangerButtons, [
            `background-color: ${c.semanticDanger};`,
            `border-color: ${dangerBorder};`,
            `color: ${dangerInk};`,
        ]),
        formatCssRule(
            r.semanticDangerButtons.map(sel => `${sel}:hover`),
            [
                `background-color: ${dangerHoverBg};`,
                `color: ${dangerInk};`,
            ]
        ),
        formatCssRule(r.semanticDangerButtonChildren, [
            `color: ${dangerInk};`,
        ]),
        formatCssRule(r.semanticDangerDots, [
            `background-color: ${c.semanticDanger};`,
        ]),
        `.nomon-island-slider,
.nomon-island-capsule-slider,
.nomon-island-app-mixer-slider {
    color: ${c.inkPrimary};
    -barlevel-background-color: ${sliderTrack};
    -barlevel-active-background-color: ${c.activeBg};
}`,
        `.nomon-island-slider:focus,
.nomon-island-capsule-slider:focus,
.nomon-island-media-seek-slider {
    -barlevel-active-background-color: ${c.focusAccent};
}`,
        formatCssRule(r.focusRings, [
            `box-shadow: ${focusShadow};`,
        ]),
    ];

    if (isHc) {
        blocks.push(formatCssRule(r.highContrastBorders, [
            `border-width: ${borderWidth};`,
            `border-color: ${c.borderExpanded};`,
        ]));
    }

    return `${blocks.join('\n\n')}\n`;
}

function buildClipOverrideCss(resolvedTheme) {
    if (resolvedTheme.dark && !resolvedTheme.highContrast && !resolvedTheme.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';
    const accentTint = accentAlpha(c, isLight ? 0.14 : 0.24);
    const accentBorder = accentAlpha(c, isLight ? 0.55 : 0.62);
    const dangerTint = rgbaString(hexToRgb(c.semanticDanger), isLight ? 0.14 : 0.24);
    const dangerHoverTint = rgbaString(hexToRgb(c.semanticDanger), isLight ? 0.22 : 0.34);
    const dangerBorder = rgbaString(hexToRgb(c.semanticDanger), isHc ? 1.0 : (isLight ? 0.55 : 0.72));
    const warningTint = rgbaString(hexToRgb(c.semanticWarning), isLight ? 0.12 : 0.14);
    const warningBorder = rgbaString(hexToRgb(c.semanticWarning), isHc ? 1.0 : (isLight ? 0.48 : 0.35));
    const focusBorder = isHc ? c.borderExpanded : c.focusRing;

    return `/* Generated runtime theme overrides for Nomon Clip */
.nomon-clip-palette {
    background-color: ${c.surfaceBase};
    border: ${borderWidth} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
}

.nomon-clip-search,
.nomon-clip-detail-editor {
    background-color: ${c.surfaceCard};
    border: ${borderWidth} solid ${c.borderCard};
    color: ${c.inkPrimary};
    selected-color: ${c.inkOnActive};
    selection-background-color: ${c.activeBg};
    caret-color: ${c.focusAccent};
}

.nomon-clip-search StLabel.hint-text {
    color: ${c.inkMuted};
}

.nomon-clip-search:focus,
.nomon-clip-detail-editor:focus,
.nomon-clip-icon-btn:focus,
.nomon-clip-chips-nav-btn:focus,
.nomon-clip-chip:focus,
.nomon-clip-detail-btn:focus,
.nomon-clip-transform-btn:focus,
.nomon-clip-color-action-btn:focus {
    border-color: ${focusBorder};
    box-shadow: inset 0 0 0 1px ${focusBorder};
}

.nomon-clip-icon-btn,
.nomon-clip-chips-nav-btn,
.nomon-clip-detail-btn,
.nomon-clip-transform-btn,
.nomon-clip-color-action-btn {
    background-color: ${c.surfaceControl};
    border: ${borderWidth} solid ${c.borderCard};
    color: ${c.inkPrimary};
}

.nomon-clip-icon-btn:hover,
.nomon-clip-chips-nav-btn:hover,
.nomon-clip-detail-btn:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkHighlight};
}

.nomon-clip-transform-btn:hover,
.nomon-clip-color-action-btn:hover {
    background-color: ${c.surfaceControlHover};
    border-color: ${accentBorder};
    color: ${c.inkHighlight};
}

.nomon-clip-icon-btn:active,
.nomon-clip-chips-nav-btn:active,
.nomon-clip-transform-btn:active,
.nomon-clip-color-action-btn:active {
    background-color: ${c.surfaceControlPress};
}

.nomon-clip-clear-confirm {
    background-color: ${dangerTint};
    border-color: ${dangerBorder};
    color: ${c.semanticDanger};
}

.nomon-clip-clear-confirm:hover {
    background-color: ${dangerHoverTint};
    border-color: ${dangerBorder};
    color: ${c.semanticDanger};
}

.nomon-clip-incognito-banner {
    background-color: ${warningTint};
    border: ${borderWidth} solid ${warningBorder};
}

.nomon-clip-incognito-label {
    color: ${c.semanticWarning};
}

.nomon-clip-chip,
.nomon-clip-item,
.nomon-clip-detail {
    background-color: ${c.surfaceCard};
    border: ${borderWidth} solid ${c.borderCard};
    color: ${c.inkSecondary};
}

.nomon-clip-chip:hover,
.nomon-clip-item:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkPrimary};
}

.nomon-clip-icon-btn-active,
.nomon-clip-chip-active {
    background-color: ${c.activeBg};
    border-color: ${c.activeBg};
    color: ${c.inkOnActive};
}

.nomon-clip-icon-btn-active:hover,
.nomon-clip-chip-active:hover {
    background-color: ${c.activeBgHover};
    color: ${c.inkOnActive};
}

.nomon-clip-item-selected {
    background-color: ${c.surfaceControl};
    border-color: ${accentBorder};
    color: ${c.inkHighlight};
}

.nomon-clip-item-selected .nomon-clip-item-index {
    background-color: ${accentTint};
    border-color: ${accentBorder};
    color: ${c.inkHighlight};
}

.nomon-clip-item-icon {
    color: ${c.inkSecondary};
}

.nomon-clip-item-selected .nomon-clip-item-icon,
.nomon-clip-item-selected .nomon-clip-item-preview {
    color: ${c.inkHighlight};
}

.nomon-clip-item-selected .nomon-clip-item-meta {
    color: ${c.inkSecondary};
}

.nomon-clip-swatch {
    border: ${borderWidth} solid ${c.borderCard};
}

.nomon-clip-thumb {
    border: ${borderWidth} solid ${c.borderCard};
    background-color: ${c.surfaceControl};
}

.nomon-clip-item-selected .nomon-clip-swatch,
.nomon-clip-item-selected .nomon-clip-thumb {
    border-color: ${c.borderExpanded};
}

.nomon-clip-item-index {
    background-color: ${c.surfaceControl};
    border-color: ${c.borderCard};
    color: ${c.inkMuted};
}

.nomon-clip-item-preview,
.nomon-clip-detail-text,
.nomon-clip-detail-title {
    color: ${c.inkPrimary};
}

.nomon-clip-item-meta,
.nomon-clip-empty-label,
.nomon-clip-empty-subtitle,
.nomon-clip-hint,
.nomon-clip-detail-image-meta,
.nomon-clip-detail-image-fallback {
    color: ${c.inkMuted};
}

.nomon-clip-empty-icon {
    color: ${c.inkDisabled};
}

.nomon-clip-detail-scroll {
    background-color: ${c.surfaceDisabled};
    border-color: ${c.borderSubtle};
}

.nomon-clip-detail-image {
    border: ${borderWidth} solid ${c.borderCard};
    background-color: ${c.surfaceCard};
}

.nomon-clip-detail-feedback {
    background-color: ${dangerTint};
    border: ${borderWidth} solid ${dangerBorder};
    color: ${c.semanticDanger};
}

.nomon-clip-detail-feedback-success {
    background-color: ${accentTint};
    border-color: ${accentBorder};
    color: ${isHc ? c.inkPrimary : c.focusAccent};
}

.nomon-clip-row-btn {
    color: ${c.inkMuted};
}

.nomon-clip-row-btn:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkPrimary};
}

.nomon-clip-row-btn-delete:hover {
    background-color: ${dangerTint};
    color: ${c.semanticDanger};
}

.nomon-clip-item-selected .nomon-clip-row-btn {
    color: ${c.inkSecondary};
}

.nomon-clip-item-selected .nomon-clip-row-btn:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkHighlight};
}

.nomon-clip-item-selected .nomon-clip-row-btn-delete:hover {
    background-color: ${dangerTint};
    color: ${c.semanticDanger};
}

.nomon-clip-row-pin-indicator,
.nomon-clip-row-btn-pinned,
.nomon-clip-item-selected .nomon-clip-row-btn-pinned {
    color: ${c.focusAccent};
}

.nomon-clip-detail-btn-primary {
    background-color: ${c.activeBg};
    border-color: ${c.activeBg};
    color: ${c.inkOnActive};
}

.nomon-clip-detail-btn-primary:hover {
    background-color: ${c.activeBgHover};
    color: ${c.inkOnActive};
}

.nomon-clip-footer {
    border-top-color: ${c.borderSubtle};
}
`;
}

function buildFocusOverrideCss(resolvedTheme) {
    if (resolvedTheme.dark && !resolvedTheme.highContrast && !resolvedTheme.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';
    const accentBorder = accentAlpha(c, isLight ? 0.50 : 0.55);
    const focusShadow = `inset 0 0 0 2px ${c.focusRing}`;
    const backdropPrimary = isHc
        ? 'rgba(0, 0, 0, 0.84)'
        : (isLight ? 'rgba(0, 0, 0, 0.42)' : 'rgba(6, 7, 10, 0.72)');
    const backdropSecondary = isHc
        ? 'rgba(0, 0, 0, 0.68)'
        : (isLight ? 'rgba(0, 0, 0, 0.28)' : 'rgba(6, 7, 10, 0.54)');

    return `/* Generated runtime theme overrides for Nomon Focus */
.nomon-focus-capsule,
.nomon-focus-break-card,
.nomon-focus-break-banner {
    background-color: ${c.surfaceBase};
    border: ${borderWidth} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
}

.nomon-focus-capsule-paused {
    border: ${borderWidth} solid ${c.borderSubtle};
}

.nomon-focus-break-backdrop {
    background-color: ${backdropPrimary};
}

.nomon-focus-break-backdrop-secondary {
    background-color: ${backdropSecondary};
}

.nomon-focus-break-banner {
    border-color: ${isHc ? c.borderExpanded : accentBorder};
}

.nomon-focus-dot {
    background-color: ${c.inkHighlight};
}

.nomon-focus-dot-break {
    background-color: ${c.focusAccent};
}

.nomon-focus-dot-paused {
    background-color: ${c.inkDisabled};
}

.nomon-focus-time,
.nomon-focus-break-title,
.nomon-focus-break-banner-title {
    color: ${c.inkPrimary};
}

.nomon-focus-time-paused,
.nomon-focus-break-subtitle,
.nomon-focus-break-hint {
    color: ${c.inkMuted};
}

.nomon-focus-break-countdown,
.nomon-focus-break-banner-time {
    color: ${c.focusAccent};
}

.nomon-focus-icon-btn,
.nomon-focus-extend-btn,
.nomon-focus-break-secondary-btn,
.nomon-focus-break-banner-btn {
    background-color: ${c.surfaceControl};
    border-color: ${c.borderCard};
    color: ${c.inkPrimary};
}

.nomon-focus-icon-btn-muted {
    background-color: ${c.surfaceDisabled};
    color: ${c.inkMuted};
}

.nomon-focus-icon-btn:hover,
.nomon-focus-extend-btn:hover,
.nomon-focus-break-secondary-btn:hover,
.nomon-focus-break-banner-btn:hover,
.nomon-focus-open-btn:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkHighlight};
}

.nomon-focus-break-primary-btn,
.nomon-focus-break-banner-primary-btn {
    background-color: ${c.activeBg};
    color: ${c.inkOnActive};
}

.nomon-focus-break-primary-btn:hover,
.nomon-focus-break-banner-primary-btn:hover {
    background-color: ${c.activeBgHover};
    color: ${c.inkOnActive};
}

.nomon-focus-open-btn:focus,
.nomon-focus-icon-btn:focus,
.nomon-focus-extend-btn:focus,
.nomon-focus-break-secondary-btn:focus {
    box-shadow: ${focusShadow};
}
`;
}

function buildFileOverrideCss(resolvedTheme) {
    if (resolvedTheme.dark && !resolvedTheme.highContrast && !resolvedTheme.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';
    const warningBorder = rgbaString(hexToRgb(c.semanticWarning), isHc ? 1.0 : (isLight ? 0.55 : 0.65));

    return `/* Generated runtime theme overrides for Nomon File */
.nomon-file-center-pill,
.nomon-file-tooltip,
.nomon-file-drop-capsule {
    background-color: ${c.surfaceBase};
    border: ${borderWidth} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
}

.nomon-file-tooltip-warn {
    border-color: ${warningBorder};
    color: ${c.semanticWarning};
}

.nomon-file-center-pill-busy {
    border-color: ${c.focusRing};
}

.nomon-file-center-title,
.nomon-file-drop-icon,
.nomon-file-drop-label {
    color: ${c.inkPrimary};
}

.nomon-file-center-subtitle {
    color: ${c.inkMuted};
}

.nomon-file-center-status {
    color: ${c.focusAccent};
}

.nomon-file-drop-capsule-hover {
    background-color: ${c.activeBg};
    border-color: ${c.focusAccent};
    color: ${c.inkOnActive};
}

.nomon-file-drop-capsule-hover .nomon-file-drop-icon,
.nomon-file-drop-capsule-hover .nomon-file-drop-label {
    color: ${c.inkOnActive};
}
`;
}

function buildInsetOverrideCss(resolvedTheme) {
    if (resolvedTheme.dark && !resolvedTheme.highContrast && !resolvedTheme.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '3px' : '2px';
    const previewBg = accentAlpha(c, isHc ? 0.30 : 0.22);
    const swapBg = accentAlpha(c, isHc ? 0.36 : 0.28);
    const previewBorder = accentAlpha(c, isHc ? 1.0 : 0.88);
    const focusBorderColor = accentAlpha(c, isHc ? 1.0 : (isLight ? 0.88 : 0.72));
    const focusBorderShadow = isHc
        ? 'none'
        : `0 0 8px 0 ${accentAlpha(c, isLight ? 0.18 : 0.24)}, inset 0 0 0 1px ${c.borderSubtle}`;
    const labelBg = c.surfaceMenu;
    const zoneTileBg = rgbaString(
        hexToRgb(c.surfaceBase),
        isHc ? 0.52 : (isLight ? 0.34 : 0.42)
    );

    return `/* Generated runtime theme overrides for Nomon Inset */
.nomon-inset-snap-preview {
    background-color: ${previewBg};
    border: ${borderWidth} solid ${previewBorder};
}

.nomon-inset-snap-preview-swap {
    background-color: ${swapBg};
    border: ${borderWidth} solid ${c.focusRing};
}

.nomon-inset-snap-label,
.nomon-inset-zone-label {
    background-color: ${labelBg};
    border: ${isHc ? '2px' : '1px'} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
}

.nomon-inset-zone-tile {
    background-color: ${zoneTileBg};
    border: ${isHc ? '2px' : '1px'} solid ${c.borderCard};
}

.nomon-inset-zone-tile-active {
    background-color: ${swapBg};
    border: ${borderWidth} solid ${c.focusRing};
}

.nomon-inset-focus-border {
    border-width: ${borderWidth};
    border-color: ${focusBorderColor};
    box-shadow: ${focusBorderShadow};
}
`;
}

function buildTouchpadOverrideCss(resolvedTheme) {
    if (resolvedTheme.dark && !resolvedTheme.highContrast && !resolvedTheme.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';
    const edgeFillBg = accentAlpha(c, isLight ? 0.26 : 0.30);
    const toggledBg = accentAlpha(c, isLight ? 0.16 : 0.22);
    const toggledBorder = accentAlpha(c, 0.55);
    const noticeTint = rgbaString(hexToRgb(c.semanticNotice), isLight ? 0.14 : 0.16);
    const noticeBorder = rgbaString(hexToRgb(c.semanticNotice), isHc ? 1.0 : (isLight ? 0.48 : 0.38));

    return `/* Generated runtime theme overrides for Nomon Touchpad */
.nomon-touchpad-hud {
    background-color: ${c.surfaceBase};
    border: ${borderWidth} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
}

.nomon-touchpad-header-icon,
.nomon-touchpad-title {
    color: ${c.inkPrimary};
}

.nomon-touchpad-value-pill,
.nomon-touchpad-tile {
    background-color: ${c.surfaceControl};
    border: ${borderWidth} solid ${c.borderCard};
    color: ${c.inkPrimary};
}

.nomon-touchpad-tile-icon {
    color: ${c.inkPrimary};
}

.nomon-touchpad-tile-toggled {
    background-color: ${toggledBg};
    border-color: ${toggledBorder};
}

.nomon-touchpad-tile-toggled .nomon-touchpad-tile-icon {
    color: ${c.focusAccent};
}

.nomon-touchpad-tile-status-dot {
    background-color: ${c.focusAccent};
}

.nomon-touchpad-badge,
.nomon-touchpad-tile-key {
    color: ${c.inkMuted};
}

.nomon-touchpad-surface,
.nomon-touchpad-edge {
    background-color: ${c.surfaceCard};
    border: ${borderWidth} solid ${c.borderCard};
    color: ${c.inkSecondary};
}

.nomon-touchpad-edge-label,
.nomon-touchpad-edge-icon {
    color: ${c.inkSecondary};
}

.nomon-touchpad-edge-active,
.nomon-touchpad-tile-active {
    background-color: ${c.activeBg};
    border-color: ${c.activeBg};
    color: ${c.inkOnActive};
}

.nomon-touchpad-edge-active .nomon-touchpad-edge-label,
.nomon-touchpad-edge-active .nomon-touchpad-edge-icon,
.nomon-touchpad-tile-active .nomon-touchpad-tile-icon,
.nomon-touchpad-tile-active .nomon-touchpad-tile-key {
    color: ${c.inkOnActive};
}

.nomon-touchpad-tile-active .nomon-touchpad-tile-status-dot {
    background-color: ${c.inkOnActive};
}

.nomon-touchpad-finger-dot {
    background-color: ${c.focusAccent};
    border-color: ${c.inkHighlight};
}

.nomon-touchpad-level-track {
    background-color: ${c.surfaceControlHover};
}

.nomon-touchpad-level-fill {
    background-color: ${c.focusAccent};
}

.nomon-touchpad-edge-fill {
    background-color: ${edgeFillBg};
}

.nomon-touchpad-fallback-banner {
    background-color: ${noticeTint};
    border: ${borderWidth} solid ${noticeBorder};
}

.nomon-touchpad-fallback-icon {
    color: ${c.semanticNotice};
}

.nomon-touchpad-fallback-label {
    color: ${c.inkPrimary};
}
`;
}

function buildCommandOverrideCss(resolvedTheme) {
    if (resolvedTheme.dark && !resolvedTheme.highContrast && !resolvedTheme.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';
    const focusShadow = `inset 0 0 0 2px ${c.focusRing}`;
    const accentTint = accentAlpha(c, isLight ? 0.16 : 0.22);
    const accentHoverTint = accentAlpha(c, isLight ? 0.22 : 0.28);
    const accentBorder = accentAlpha(c, isLight ? 0.55 : 0.65);
    const dangerTint = rgbaString(hexToRgb(c.semanticDanger), isLight ? 0.14 : 0.22);
    const dangerBorder = rgbaString(hexToRgb(c.semanticDanger), isLight ? 0.55 : 0.65);

    return `/* Generated runtime theme overrides for Nomon Command */
.nomon-command-palette {
    background-color: ${c.surfaceBase};
    border: ${borderWidth} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
}

.nomon-command-search-row {
    background-color: ${c.surfaceControl};
    border: ${borderWidth} solid ${c.borderCard};
}

.nomon-command-search-row-focused {
    border-color: ${c.focusAccent};
    box-shadow: ${focusShadow};
}

.nomon-command-search {
    color: ${c.inkPrimary};
    caret-color: ${c.focusAccent};
    selected-color: ${c.inkOnActive};
    selection-background-color: ${c.activeBg};
}

.nomon-command-search StLabel.hint-text {
    color: ${c.inkMuted};
}

.nomon-command-search-icon,
.nomon-command-row-subtitle,
.nomon-command-empty-subtitle,
.nomon-command-footer-hint {
    color: ${c.inkMuted};
}

.nomon-command-row {
    background-color: ${c.surfaceCard};
    border-color: ${c.borderCard};
}

.nomon-command-row:hover {
    background-color: ${c.surfaceControlHover};
}

.nomon-command-row-selected {
    background-color: ${accentTint};
    border-color: ${accentBorder};
}

.nomon-command-row-selected:hover {
    background-color: ${accentHoverTint};
    border-color: ${accentBorder};
}

.nomon-command-row-title,
.nomon-command-row-icon,
.nomon-command-empty-title {
    color: ${c.inkPrimary};
}

.nomon-command-row-badge,
.nomon-command-hint-chip {
    background-color: ${c.surfaceControl};
    border-color: ${c.borderCard};
    color: ${c.inkSecondary};
}

.nomon-command-hint-chip:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkPrimary};
}

.nomon-command-hint-chip-active {
    background-color: ${c.activeBg};
    border-color: ${c.activeBg};
    color: ${c.inkOnActive};
}

.nomon-command-row-selected .nomon-command-row-badge {
    background-color: ${accentTint};
    border-color: ${accentBorder};
    color: ${isHc ? c.inkPrimary : c.focusAccent};
}

.nomon-command-prefix-pill {
    background-color: ${accentTint};
    border-color: ${accentBorder};
    color: ${c.focusAccent};
}

.nomon-command-status-bar {
    background-color: ${c.surfaceControl};
    border: ${borderWidth} solid ${c.borderCard};
    color: ${c.inkPrimary};
}

.nomon-command-status-bar-success {
    background-color: ${accentTint};
    border-color: ${accentBorder};
    color: ${isHc ? c.inkPrimary : c.focusAccent};
}

.nomon-command-status-bar-error {
    background-color: ${dangerTint};
    border-color: ${dangerBorder};
    color: ${c.semanticDanger};
}

.nomon-command-status-icon,
.nomon-command-status-label {
    color: inherit;
}
`;
}

function buildShelfOverrideCss(resolvedTheme) {
    if (resolvedTheme.dark && !resolvedTheme.highContrast && !resolvedTheme.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';
    const dangerBorder = rgbaString(hexToRgb(c.semanticDanger), isHc ? 1.0 : (isLight ? 0.65 : 0.55));
    const surfaceBg = isHc
        ? c.surfaceBase
        : rgbaString(hexToRgb(c.surfaceBase), isLight ? 0.96 : 0.94);

    return `/* Generated runtime theme overrides for Nomon Shelf */
.nomon-shelf-surface {
    background-color: ${surfaceBg};
    border: ${borderWidth} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
}

.nomon-shelf-slot {
    background-color: ${c.surfaceCard};
    border: ${borderWidth} solid ${c.borderCard};
    color: ${c.inkPrimary};
}

.nomon-shelf-slot-label {
    color: ${c.inkPrimary};
}

.nomon-shelf-slot-missing {
    border-color: ${dangerBorder};
}
`;
}

const BUILDERS = Object.freeze({
    island: buildIslandOverrideCss,
    clip: buildClipOverrideCss,
    command: buildCommandOverrideCss,
    focus: buildFocusOverrideCss,
    file: buildFileOverrideCss,
    inset: buildInsetOverrideCss,
    touchpad: buildTouchpadOverrideCss,
    shelf: buildShelfOverrideCss,
});

/**
 * Generates a specificity-boosted, strictly `.nomon-<slug>-*` scoped CSS
 * override stylesheet for the given extension slug and resolved theme object.
 * Returns `''` when no runtime override is needed.
 *
 * @param {string} slug
 * @param {object} resolvedTheme
 * @returns {string}
 */
export function buildExtensionThemeOverrideCss(slug, resolvedTheme) {
    if (!slug || !resolvedTheme || typeof resolvedTheme !== 'object' || !resolvedTheme.colors)
        return '';
    const builder = BUILDERS[slug];
    if (!builder)
        return '';
    return boostCssSpecificity(builder(resolvedTheme), slug);
}
