/**
 * tools/manager/ui/styles.js
 *
 * Scoped .nomon-manager-* GTK 4 / Libadwaita CSS derived directly from
 * shared/designTokens.js (DESIGN.md).
 */

import {
    NOMON_DESIGN_TOKENS,
    getNomonDesignTokens,
    resolveThemeState,
} from '../../../shared/designTokens.js';
import {ACCENT_PRESETS, hexToRgb, rgbaString} from '../../../shared/themeLogic.js';

/**
 * Generates scoped GTK 4 CSS for Nomon Manager using shared design tokens.
 *
 * @param {typeof NOMON_DESIGN_TOKENS} [tokens=NOMON_DESIGN_TOKENS]
 * @param {object|null} [themeState=null]
 * @returns {string}
 */
export function buildManagerCss(tokens = NOMON_DESIGN_TOKENS, themeState = null) {
    const resolvedTheme = resolveThemeState(themeState);
    const {dark, highContrast} = resolvedTheme;
    const {colors, radii, spacing, motion} = tokens;
    const windowRadius = 20;
    const uiFontFamily = "'Adwaita Sans', 'Ubuntu Sans', 'Inter', sans-serif";
    const borderWidth = highContrast ? '2px' : '1px';

    const selectedRowBg = highContrast
        ? (dark ? 'rgba(255, 255, 255, 0.20)' : 'rgba(0, 0, 0, 0.14)')
        : (dark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(0, 0, 0, 0.08)');
    const selectedRowBorder = highContrast
        ? colors.borderExpanded
        : (dark ? 'rgba(255, 255, 255, 0.24)' : 'rgba(0, 0, 0, 0.18)');
    const selectedRowHoverBg = highContrast
        ? (dark ? 'rgba(255, 255, 255, 0.26)' : 'rgba(0, 0, 0, 0.20)')
        : (dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.11)');
    const selectedRowHoverBorder = highContrast
        ? colors.borderExpanded
        : (dark ? 'rgba(255, 255, 255, 0.28)' : 'rgba(0, 0, 0, 0.24)');

    const errorPillBg = highContrast
        ? (dark ? 'rgba(255, 123, 114, 0.24)' : 'rgba(165, 29, 45, 0.14)')
        : (dark ? 'rgba(255, 69, 58, 0.18)' : 'rgba(192, 28, 40, 0.12)');
    const errorPillBorder = highContrast
        ? colors.semanticDanger
        : (dark ? 'rgba(255, 69, 58, 0.42)' : 'rgba(192, 28, 40, 0.44)');

    const warningPillBg = highContrast
        ? (dark ? 'rgba(255, 184, 77, 0.24)' : 'rgba(138, 69, 0, 0.14)')
        : (dark ? 'rgba(255, 159, 10, 0.16)' : 'rgba(174, 95, 0, 0.12)');
    const warningPillBorder = highContrast
        ? colors.semanticWarning
        : (dark ? 'rgba(255, 159, 10, 0.38)' : 'rgba(174, 95, 0, 0.44)');

    const accentRgb = hexToRgb(colors.focusAccent);
    const swatchPresetRules = ACCENT_PRESETS
        .map(preset => `button.nomon-manager-swatch-${preset.id} {\n    background-color: ${dark ? preset.dark : preset.light};\n}`)
        .join('\n\n');
    const badgePillBg = highContrast
        ? rgbaString(accentRgb, dark ? 0.24 : 0.14)
        : rgbaString(accentRgb, dark ? 0.14 : 0.10);
    const badgePillBorder = highContrast
        ? colors.focusAccent
        : rgbaString(accentRgb, dark ? 0.36 : 0.34);

    const errorCardBg = highContrast
        ? (dark ? 'rgba(255, 123, 114, 0.16)' : 'rgba(165, 29, 45, 0.10)')
        : (dark ? 'rgba(255, 69, 58, 0.10)' : 'rgba(192, 28, 40, 0.08)');
    const errorCardBorder = highContrast
        ? colors.semanticDanger
        : (dark ? 'rgba(255, 69, 58, 0.36)' : 'rgba(192, 28, 40, 0.38)');

    return `
window.nomon-manager-window {
    background-color: ${colors.surfaceBase};
    color: ${colors.inkPrimary};
    border-radius: ${windowRadius}px;
    font-family: ${uiFontFamily};
}

window.nomon-manager-window label,
window.nomon-manager-window .boxed-list row,
window.nomon-manager-window .boxed-list row label {
    font-family: ${uiFontFamily};
}

window.nomon-manager-window.maximized,
window.nomon-manager-window.fullscreen,
window.nomon-manager-window.tiled,
window.nomon-manager-window.tiled-top,
window.nomon-manager-window.tiled-right,
window.nomon-manager-window.tiled-bottom,
window.nomon-manager-window.tiled-left {
    border-radius: 0px;
}

.nomon-manager-split-view,
.nomon-manager-window .sidebar-pane,
.nomon-manager-sidebar-pane,
.nomon-manager-detail-pane {
    background-color: ${colors.surfaceBase};
    border: none;
    border-right: none;
    box-shadow: none;
}

.nomon-manager-headerbar {
    background-color: transparent;
    box-shadow: none;
    border-bottom: none;
}

.nomon-manager-sidebar-list {
    background-color: transparent;
    padding: ${spacing.splitRowGap}px 10px 12px 12px;
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row {
    border-radius: ${radii.card}px;
    margin-bottom: ${spacing.chipGap}px;
    padding: 9px 12px;
    background-color: transparent;
    border: ${borderWidth} solid transparent;
    transition: background-color ${motion.stateMs}ms ease, border-color ${motion.stateMs}ms ease;
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:hover {
    background-color: ${colors.surfaceCard};
    border-color: ${colors.borderCard};
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:selected {
    background-color: ${selectedRowBg};
    border-color: ${selectedRowBorder};
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:selected:hover {
    background-color: ${selectedRowHoverBg};
    border-color: ${selectedRowHoverBorder};
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:focus-visible {
    outline: 2px solid ${colors.focusRing};
    outline-offset: -2px;
}

.nomon-manager-row-title {
    color: ${colors.inkSecondary};
    font-weight: 500;
    font-size: 10pt;
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:selected .nomon-manager-row-title {
    color: ${colors.inkHighlight};
    font-weight: 600;
}

.nomon-manager-row-meta {
    color: ${colors.inkMuted};
    font-size: 8.5pt;
    font-weight: 400;
}

.nomon-manager-status-dot {
    min-width: 14px;
    min-height: 14px;
}

.nomon-manager-status-dot-warning {
    color: ${colors.semanticWarning};
}

.nomon-manager-status-dot-error {
    color: ${colors.semanticDanger};
}

.nomon-manager-status-dot-update {
    color: ${colors.focusAccent};
}

.nomon-manager-status-dot-neutral {
    color: ${colors.inkMuted};
}

.nomon-manager-pill {
    border-radius: ${radii.pill}px;
    padding: 2px 9px;
    font-size: 8pt;
    font-weight: 600;
}

.nomon-manager-pill-error {
    background-color: ${errorPillBg};
    color: ${colors.semanticDanger};
    border: ${borderWidth} solid ${errorPillBorder};
}

.nomon-manager-pill-warning {
    background-color: ${warningPillBg};
    color: ${colors.semanticWarning};
    border: ${borderWidth} solid ${warningPillBorder};
}

.nomon-manager-pill-neutral {
    background-color: ${colors.surfaceDisabled};
    color: ${colors.inkMuted};
    border: ${borderWidth} solid ${highContrast ? colors.borderCard : colors.borderSubtle};
}

.nomon-manager-version-pill {
    border-radius: ${radii.pill}px;
    padding: 2px 8px;
    font-size: 8pt;
    font-weight: 500;
    background-color: ${colors.surfaceCard};
    color: ${colors.inkSecondary};
    border: ${borderWidth} solid ${colors.borderCard};
}

.nomon-manager-badge-pill {
    border-radius: ${radii.pill}px;
    padding: 2px 8px;
    font-size: 8pt;
    font-weight: 600;
    background-color: ${badgePillBg};
    color: ${colors.focusAccent};
    border: ${borderWidth} solid ${badgePillBorder};
}

.nomon-manager-preview-card {
    background-color: ${colors.surfaceCard};
    border: ${borderWidth} solid ${colors.borderExpanded};
    border-radius: ${radii.expanded}px;
    padding: 12px;
}

.nomon-manager-hero-card {
    background-color: transparent;
    border: none;
    border-radius: 0;
    padding: 6px 2px 4px 2px;
}

.nomon-manager-detail-content {
    padding: 20px 24px 28px 24px;
}

.nomon-manager-inline-settings {
    margin: 0;
    padding: 0;
}

.nomon-manager-inline-settings preferencesgroup {
    margin-bottom: 18px;
}

.nomon-manager-destructive-menu-item {
    color: ${colors.semanticDanger};
}

.nomon-manager-window .boxed-list {
    border-radius: ${radii.compact}px;
    background-color: ${colors.surfaceCard};
    border: ${borderWidth} solid ${colors.borderCard};
    box-shadow: none;
}

.nomon-manager-window .boxed-list > row:first-child {
    border-top-left-radius: ${radii.compact}px;
    border-top-right-radius: ${radii.compact}px;
}

.nomon-manager-window .boxed-list > row:last-child {
    border-bottom-left-radius: ${radii.compact}px;
    border-bottom-right-radius: ${radii.compact}px;
}

.nomon-manager-hero-title {
    color: ${colors.inkHighlight};
    font-size: 15.5pt;
    font-weight: 600;
}

window.nomon-manager-window .nomon-manager-hero-uuid {
    color: ${colors.inkMuted};
    font-family: monospace;
    font-size: 8.5pt;
}

.nomon-manager-hero-description {
    color: ${colors.inkSecondary};
    font-size: 9.5pt;
    font-weight: 400;
}

.nomon-manager-error-card {
    background-color: ${errorCardBg};
    border: ${borderWidth} solid ${errorCardBorder};
    border-radius: ${radii.card}px;
    padding: 12px 14px;
}

.nomon-manager-error-title {
    color: ${colors.semanticDanger};
    font-weight: 600;
    font-size: 9.5pt;
}

window.nomon-manager-window .nomon-manager-error-body {
    color: ${colors.inkPrimary};
    font-family: monospace;
    font-size: 8.5pt;
}

.nomon-manager-error-actions {
    margin-top: 4px;
}

.nomon-manager-error-action-btn {
    min-height: 26px;
    padding: 3px 10px;
    font-size: 8.5pt;
}

.nomon-manager-section-label {
    color: ${colors.inkMuted};
    font-size: 8.5pt;
    font-weight: 600;
    margin-left: 4px;
}

.nomon-manager-action-btn {
    border-radius: ${radii.chip}px;
    transition: background-color ${motion.microMs}ms ease;
}

.nomon-manager-action-btn:focus-visible {
    outline: 2px solid ${colors.focusRing};
    outline-offset: 1px;
}

.nomon-manager-brand-suffix {
    color: ${colors.inkPrimary};
    font-size: 15px;
    font-weight: 500;
}

.nomon-manager-brand-wordmark {
    color: ${colors.inkHighlight};
    font-size: 16px;
    font-weight: 700;
}

.nomon-manager-menu-item {
    border-radius: 8px;
    padding: 4px 10px;
}

.nomon-manager-search {
    min-height: 30px;
    border-radius: 10px;
}

.nomon-manager-filter-chip {
    min-height: 24px;
    padding: 2px 6px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background-color: transparent;
    color: ${colors.inkSecondary};
}

.nomon-manager-filter-chip:hover {
    background-color: ${dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)'};
    color: ${colors.inkPrimary};
}

.nomon-manager-filter-active,
.nomon-manager-filter-active:hover {
    background-color: ${selectedRowBg};
    color: ${colors.inkHighlight};
}

.nomon-manager-keycap {
    border-radius: ${radii.chip}px;
    padding: 3px 8px;
    font-family: monospace;
    font-size: 8.5pt;
    font-weight: 600;
    background-color: ${colors.surfaceCard};
    color: ${colors.inkPrimary};
    border: ${borderWidth} solid ${colors.borderCard};
}

.nomon-manager-keycap-conflict {
    background-color: ${warningPillBg};
    color: ${colors.semanticWarning};
    border: ${borderWidth} solid ${warningPillBorder};
}

button.nomon-manager-keycap-btn {
    min-height: 26px;
    min-width: 96px;
    padding: 3px 10px;
    background-image: none;
    box-shadow: none;
    transition: background-color ${motion.microMs}ms ease, border-color ${motion.microMs}ms ease;
}

button.nomon-manager-keycap-btn:hover {
    background-color: ${colors.surfaceControl};
    border-color: ${colors.borderExpanded};
}

button.nomon-manager-keycap-btn:focus-visible {
    outline: 2px solid ${colors.focusRing};
    outline-offset: 1px;
}

button.nomon-manager-keycap-recording,
button.nomon-manager-keycap-recording:hover {
    background-color: ${badgePillBg};
    color: ${colors.focusAccent};
    border-color: ${colors.focusAccent};
}

.nomon-manager-appearance-preview {
    background-color: ${colors.surfaceBase};
    border: ${borderWidth} solid ${colors.borderExpanded};
    border-radius: ${radii.expanded}px;
    padding: 14px 16px;
}

.nomon-manager-preview-surface-pill {
    background-color: ${colors.surfaceCard};
    border: ${borderWidth} solid ${colors.borderCard};
    border-radius: ${radii.pill}px;
    padding: 6px 10px;
}

.nomon-manager-preview-accent-dot {
    background-color: ${colors.focusAccent};
    border-radius: ${radii.pill}px;
    min-width: 10px;
    min-height: 10px;
}

.nomon-manager-preview-title {
    color: ${colors.inkHighlight};
    font-size: 9.5pt;
    font-weight: 600;
}

.nomon-manager-preview-muted {
    color: ${colors.inkMuted};
    font-family: monospace;
    font-size: 8pt;
}

.nomon-manager-preview-active-chip {
    background-color: ${colors.activeBg};
    color: ${colors.inkOnActive};
    border-radius: ${radii.pill}px;
    padding: 3px 10px;
    font-size: 8pt;
    font-weight: 600;
}

.nomon-manager-preview-idle-chip {
    background-color: ${colors.surfaceControl};
    color: ${colors.inkPrimary};
    border: ${borderWidth} solid ${colors.borderCard};
    border-radius: ${radii.pill}px;
    padding: 3px 10px;
    font-size: 8pt;
    font-weight: 600;
}

button.nomon-manager-swatch-btn {
    min-width: 22px;
    min-height: 22px;
    padding: 0;
    border-radius: ${radii.pill}px;
    border: 2px solid transparent;
    background-image: none;
    box-shadow: none;
}

button.nomon-manager-swatch-btn-active {
    border-color: ${colors.inkHighlight};
    outline: 2px solid ${colors.focusRing};
    outline-offset: 1px;
}

${swatchPresetRules}

entry.nomon-manager-hex-entry {
    font-family: monospace;
    font-size: 8.5pt;
    min-height: 28px;
    border-radius: ${radii.chip}px;
}

.nomon-manager-hub-headerbar {
    background-color: ${colors.surfaceBase};
    border-bottom: ${borderWidth} solid ${colors.borderCard};
}

.nomon-manager-hub-page {
    background-color: ${colors.surfaceBase};
}

.nomon-manager-detail-mode-toggle {
    background-color: ${colors.surfaceControl};
    border-radius: ${radii.pill}px;
    padding: 2px;
}

button.nomon-manager-keycap-recording {
    border-color: ${colors.focusAccent};
    color: ${colors.inkHighlight};
}
`;
}

/**
 * Convenience helper that resolves design tokens for the given theme state
 * and builds the matching Nomon Manager CSS.
 *
 * @param {object|null|undefined} [themeState=null]
 * @returns {string}
 */
export function buildManagerCssForTheme(themeState = null) {
    const resolved = resolveThemeState(themeState);
    return buildManagerCss(getNomonDesignTokens(themeState ?? resolved), resolved);
}
