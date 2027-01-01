/**
 * tools/focus/ui/styles.js
 *
 * Theme-aware GTK 4 CSS provider derived from shared/designTokens.js and DESIGN.md,
 * adapting dynamically to system light, dark, and GNOME High Contrast themes.
 */

import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {getNomonColors, resolveThemeState} from '../../../shared/designTokens.js';

/**
 * Generates theme-aware GTK 4 CSS for Nomon Focus.
 *
 * @param {object|null|undefined} [themeState=null]
 * @returns {string}
 */
export function buildFocusAppCss(themeState = null) {
    const {dark, highContrast} = resolveThemeState(themeState);
    const colors = getNomonColors(themeState);
    const hasCustom = Boolean(themeState?.hasCustomColors && themeState?.colors && !highContrast);
    const borderWidth = highContrast ? '2px' : '1px';

    const dividerColor = highContrast
        ? colors.borderSubtle
        : (dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.08)');
    const syncMutedBg = highContrast
        ? colors.surfaceCard
        : (dark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.04)');
    const syncDotLocal = highContrast
        ? colors.inkMuted
        : (dark ? 'rgba(245, 245, 247, 0.45)' : 'rgba(28, 28, 30, 0.42)');
    const dropdownHoverBorder = highContrast
        ? colors.borderExpanded
        : (dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.22)');
    const popoverBg = highContrast
        ? colors.surfaceMenu
        : (hasCustom ? colors.surfaceMenu : (dark ? '#121216' : '#ffffff'));
    const popoverBorder = highContrast
        ? colors.borderExpanded
        : (dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.14)');
    const popoverShadow = dark
        ? '0 16px 38px rgba(0, 0, 0, 0.62)'
        : '0 12px 32px rgba(0, 0, 0, 0.14)';
    const dropdownItemHoverBg = highContrast
        ? colors.surfaceControlHover
        : (dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)');
    const dropdownItemActiveBg = highContrast
        ? colors.surfaceControlPress
        : (dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.09)');
    const activeChipBorder = highContrast
        ? `border: ${borderWidth} solid ${colors.borderExpanded};`
        : 'border: none;';

    return `
window.nomon-focus-window {
    background-color: ${colors.surfaceBase};
    color: ${colors.inkPrimary};
}

.nomon-focus-card {
    background-color: ${colors.surfaceCard};
    border: ${borderWidth} solid ${colors.borderCard};
    border-radius: 14px;
    padding: 14px;
}

.nomon-focus-divider {
    background-color: ${dividerColor};
    min-height: 1px;
    margin: 4px 0;
}

.nomon-focus-sync-indicator {
    background-color: ${syncMutedBg};
    border: ${borderWidth} solid ${colors.borderSubtle};
    border-radius: 999px;
    padding: 3px 9px;
}

.nomon-focus-sync-dot {
    min-width: 7px;
    min-height: 7px;
    border-radius: 999px;
    background-color: ${syncDotLocal};
}

.nomon-focus-sync-indicator.nomon-focus-sync-synced .nomon-focus-sync-dot {
    background-color: ${colors.focusAccent};
}

.nomon-focus-sync-indicator.nomon-focus-sync-pending .nomon-focus-sync-dot {
    background-color: ${colors.activeBg};
}

.nomon-focus-sync-label {
    font-size: 11px;
    font-weight: 600;
    color: ${colors.inkSecondary};
}

.nomon-focus-banner-row {
    background-color: ${colors.surfaceCard};
    border-bottom: ${borderWidth} solid ${colors.borderCard};
}

banner.nomon-focus-inline-banner > revealer > widget {
    background-color: transparent;
    color: ${colors.inkPrimary};
}

button.nomon-focus-banner-secondary-btn {
    margin-right: 8px;
    font-size: 12px;
    font-weight: 600;
}

menubutton.nomon-focus-dropdown-btn > button {
    background-color: ${colors.surfaceCard};
    color: ${colors.inkPrimary};
    border: ${borderWidth} solid ${colors.borderCard};
    border-radius: 10px;
    padding: 8px 12px;
    font-size: 13px;
    font-weight: 500;
}

menubutton.nomon-focus-dropdown-btn > button:hover {
    background-color: ${colors.surfaceControlHover};
    border-color: ${dropdownHoverBorder};
}

.nomon-focus-dropdown-chevron {
    color: ${colors.inkMuted};
}

popover.nomon-focus-popover > contents {
    background-color: ${popoverBg};
    color: ${colors.inkPrimary};
    border: ${borderWidth} solid ${popoverBorder};
    border-radius: 12px;
    padding: 0;
    box-shadow: ${popoverShadow};
}

button.nomon-focus-dropdown-item {
    background: none;
    background-image: none;
    border: none;
    border-radius: 8px;
    padding: 6px 10px;
    color: ${colors.inkSecondary};
    font-size: 12px;
    font-weight: 500;
}

button.nomon-focus-dropdown-item:hover {
    background-color: ${dropdownItemHoverBg};
    color: ${colors.inkHighlight};
}

button.nomon-focus-dropdown-item-active {
    background-color: ${dropdownItemActiveBg};
    color: ${colors.inkHighlight};
    font-weight: 600;
}

.nomon-focus-dropdown-check {
    color: ${colors.focusAccent};
}

entry.nomon-focus-dropdown-entry {
    min-height: 30px;
    font-size: 12px;
    border-radius: 8px;
}

button.nomon-focus-dropdown-add-btn {
    min-width: 30px;
    min-height: 30px;
    padding: 0;
    border-radius: 8px;
    border: ${borderWidth} solid ${colors.borderCard};
    background-color: ${colors.surfaceControl};
    color: ${colors.inkPrimary};
}

button.nomon-focus-dropdown-add-btn:hover {
    background-color: ${colors.surfaceControlHover};
}

.nomon-focus-phase-bar {
    background-color: ${colors.surfaceCard};
    border: ${borderWidth} solid ${colors.borderCard};
    border-radius: 999px;
    padding: 3px;
}

button.nomon-focus-chip {
    background-color: transparent;
    border-radius: 999px;
    border: none;
    padding: 6px 14px;
    font-size: 12px;
    font-weight: 600;
    color: ${colors.inkSecondary};
    transition: background-color 120ms ease, color 120ms ease;
}

button.nomon-focus-chip:hover {
    background-color: ${colors.surfaceControlHover};
    color: ${colors.inkHighlight};
}

button.nomon-focus-chip-active {
    background-color: ${colors.activeBg};
    color: ${colors.inkOnActive};
    ${activeChipBorder}
}

button.nomon-focus-chip-active:hover {
    background-color: ${colors.activeBgHover};
    color: ${colors.inkOnActive};
}

button.nomon-focus-primary-btn {
    background-color: ${colors.activeBg};
    color: ${colors.inkOnActive};
    border: ${highContrast ? `${borderWidth} solid ${colors.borderExpanded}` : 'none'};
    border-radius: 999px;
    padding: 10px 26px;
    font-size: 14px;
    font-weight: 600;
}

button.nomon-focus-primary-btn:hover {
    background-color: ${colors.activeBgHover};
    color: ${colors.inkOnActive};
}

button.nomon-focus-secondary-btn {
    background-color: ${colors.surfaceControl};
    color: ${colors.inkPrimary};
    border-radius: 999px;
    border: ${borderWidth} solid ${colors.borderCard};
    padding: 10px 14px;
}

button.nomon-focus-secondary-btn:hover {
    background-color: ${colors.surfaceControlHover};
}

button.nomon-focus-extend-btn {
    padding: 10px 12px;
    font-size: 12px;
    font-weight: 600;
    font-feature-settings: "tnum";
}

button.nomon-focus-export-btn {
    background-color: ${colors.surfaceControl};
    color: ${colors.inkPrimary};
    border-radius: 999px;
    border: ${borderWidth} solid ${colors.borderCard};
    padding: 5px 12px;
    font-size: 12px;
    font-weight: 600;
    transition: background-color 120ms ease, color 120ms ease;
}

button.nomon-focus-export-btn:hover {
    background-color: ${colors.surfaceControlHover};
    color: ${colors.inkHighlight};
}

button.nomon-focus-sound-muted {
    color: ${colors.inkMuted};
}

button.nomon-focus-tag-chip {
    background-color: ${colors.surfaceControl};
    color: ${colors.inkSecondary};
    border-radius: 999px;
    border: ${borderWidth} solid ${highContrast ? colors.borderCard : colors.borderSubtle};
    padding: 4px 10px;
    font-size: 11px;
    font-weight: 600;
}

button.nomon-focus-tag-chip:hover {
    background-color: ${colors.surfaceControlHover};
    color: ${colors.inkHighlight};
}

button.nomon-focus-tag-chip-active {
    background-color: ${colors.activeBg};
    color: ${colors.inkOnActive};
    border-color: ${colors.activeBg};
}

button.nomon-focus-tag-pill {
    background-color: ${colors.surfaceCard};
    color: ${colors.inkSecondary};
    border-radius: 999px;
    border: ${borderWidth} solid ${highContrast ? colors.borderCard : colors.borderSubtle};
    padding: 3px 10px;
    min-height: 24px;
    font-size: 11px;
    font-weight: 500;
    transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

button.nomon-focus-tag-pill:hover {
    background-color: ${colors.surfaceControlHover};
    color: ${colors.inkHighlight};
    border-color: ${dropdownHoverBorder};
}

button.nomon-focus-tag-pill-active {
    background-color: ${colors.activeBg};
    color: ${colors.inkOnActive};
    border-color: ${colors.activeBg};
    font-weight: 600;
}

button.nomon-focus-tag-pill-active:hover {
    background-color: ${colors.activeBgHover};
    color: ${colors.inkOnActive};
}

button.nomon-focus-tag-remove-btn {
    background: none;
    background-image: none;
    border: none;
    box-shadow: none;
    border-radius: 6px;
    padding: 2px;
    min-width: 22px;
    min-height: 22px;
    color: ${colors.inkMuted};
}

button.nomon-focus-tag-remove-btn:hover {
    background-color: ${dropdownItemHoverBg};
    color: ${colors.inkHighlight};
}

dropdown.nomon-focus-filter-dropdown > button {
    background-color: ${colors.surfaceCard};
    color: ${colors.inkPrimary};
    border: ${borderWidth} solid ${colors.borderCard};
    border-radius: 999px;
    padding: 4px 12px;
    min-height: 28px;
    font-size: 11px;
    font-weight: 600;
}

dropdown.nomon-focus-filter-dropdown > button:hover {
    background-color: ${colors.surfaceControlHover};
    border-color: ${dropdownHoverBorder};
}

.nomon-focus-heatmap-summary {
    font-size: 11px;
    color: ${colors.inkMuted};
    font-feature-settings: "tnum";
}

menubutton.nomon-focus-duration-custom-btn > button {
    background-color: ${colors.surfaceControl};
    color: ${colors.inkSecondary};
    border-radius: 999px;
    border: ${borderWidth} solid ${highContrast ? colors.borderCard : colors.borderSubtle};
    padding: 4px 10px;
    min-height: 0;
    font-size: 11px;
    font-weight: 600;
}

menubutton.nomon-focus-duration-custom-btn > button:hover {
    background-color: ${colors.surfaceControlHover};
    color: ${colors.inkHighlight};
}

menubutton.nomon-focus-duration-custom-btn.nomon-focus-tag-chip-active > button {
    background-color: ${colors.activeBg};
    color: ${colors.inkOnActive};
    border-color: ${colors.activeBg};
}

menubutton.nomon-focus-duration-custom-btn.nomon-focus-tag-chip-active > button:hover {
    background-color: ${colors.activeBgHover};
    color: ${colors.inkOnActive};
}

button.nomon-focus-duration-apply-btn {
    padding: 6px 14px;
    font-size: 12px;
}

.nomon-focus-duration-field-label {
    font-size: 12px;
    font-weight: 500;
    color: ${colors.inkSecondary};
}

.nomon-focus-kpi-value {
    font-size: 22px;
    font-weight: 700;
    color: ${colors.inkHighlight};
    font-feature-settings: "tnum";
}

.nomon-focus-kpi-label {
    font-size: 11px;
    font-weight: 600;
    color: ${colors.inkMuted};
}

.nomon-focus-section-title {
    font-size: 13px;
    font-weight: 600;
    color: ${colors.inkPrimary};
}

.nomon-focus-muted {
    font-size: 12px;
    color: ${colors.inkMuted};
}

.nomon-focus-goal-compact {
    background-color: ${colors.surfaceCard};
    border: ${borderWidth} solid ${colors.borderCard};
    border-radius: 12px;
    padding: 10px 12px;
}

.nomon-focus-prayer-chip {
    background-color: ${colors.surfaceCard};
    border: ${borderWidth} solid ${colors.borderCard};
    border-radius: 12px;
    padding: 8px 12px;
}

.nomon-focus-goal-count {
    font-size: 13px;
    font-weight: 600;
    color: ${colors.inkHighlight};
    font-feature-settings: "tnum";
}

.nomon-focus-goal-status-reached {
    font-size: 12px;
    font-weight: 600;
    color: ${colors.focusAccent};
}

progressbar.nomon-focus-goal-progress > trough {
    min-height: 7px;
    border-radius: 999px;
    background-color: ${colors.surfaceControl};
}

progressbar.nomon-focus-goal-progress > trough > progress {
    min-height: 7px;
    border-radius: 999px;
    background-color: ${colors.activeBg};
}

progressbar.nomon-focus-goal-progress.nomon-focus-goal-reached > trough > progress {
    background-color: ${colors.focusAccent};
}

progressbar.nomon-focus-goal-progress-compact > trough {
    min-height: 5px;
}

progressbar.nomon-focus-goal-progress-compact > trough > progress {
    min-height: 5px;
}

window.nomon-focus-window button:focus-visible,
window.nomon-focus-window menubutton > button:focus-visible {
    outline: 2px solid ${colors.focusRing};
    outline-offset: 1px;
}
`;
}

export function installFocusAppStyles(themeState = null, tracker = null, precomputedCss = null) {
    const display = Gdk.Display.get_default();
    if (!display)
        return null;

    const provider = new Gtk.CssProvider();
    provider.load_from_string(typeof precomputedCss === 'string' ? precomputedCss : buildFocusAppCss(themeState));
    Gtk.StyleContext.add_provider_for_display(
        display,
        provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    );

    tracker?.addCleanup(() => {
        try {
            Gtk.StyleContext.remove_provider_for_display(display, provider);
        } catch {
            // Display already closed
        }
    });

    return provider;
}
