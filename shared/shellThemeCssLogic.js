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

import {hexToRgb, rgbaString} from './themeLogic.js';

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

function buildIslandOverrideCss(resolvedTheme) {
    if (!resolvedTheme?.hasCustomColors)
        return '';

    const c = resolvedTheme.colors;
    const isLight = !resolvedTheme.dark;
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';
    const focusShadow = `inset 0 0 0 2px ${c.focusRing}`;
    const accentTint = accentAlpha(c, isLight ? 0.16 : 0.22);
    const accentBorder = accentAlpha(c, isLight ? 0.55 : 0.65);
    const sliderTrack = isLight ? 'rgba(0, 0, 0, 0.16)' : 'rgba(255, 255, 255, 0.16)';

    const blocks = [
        `/* Generated runtime theme overrides for Nomon Island */`,
        `.nomon-island-pill,
.nomon-island-pill-expanded,
.nomon-island-pill-micro {
    background-color: ${c.surfaceBase};
    border-color: ${c.borderExpanded};
    color: ${c.inkPrimary};
}`,
        `.nomon-island-tooltip,
.nomon-island-osd-droplet,
.nomon-island-shelf-drop-drawer,
.nomon-island-shelf-preview-popover,
.nomon-island-shelf-drag-ghost {
    background-color: ${c.surfaceMenu};
    border-color: ${c.borderExpanded};
    color: ${c.inkPrimary};
}`,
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
        `.nomon-island-unified-bar,
.nomon-island-media-card,
.nomon-island-shelf-section,
.nomon-island-quick-row,
.nomon-island-quick-row-split,
.nomon-island-inset-card,
.nomon-island-focus-card,
.nomon-island-salah-card {
    background-color: ${c.surfaceCard};
    border-color: ${c.borderCard};
    color: ${c.inkPrimary};
}`,
        `.nomon-island-unified-divider,
.nomon-island-quick-divider {
    background-color: ${c.borderCard};
}`,
        `.nomon-island-clock,
.nomon-island-battery-icon,
.nomon-island-battery-label,
.nomon-island-header-date,
.nomon-island-workspace-badge-label,
.nomon-island-media-title,
.nomon-island-notif-heading,
.nomon-island-notif-title,
.nomon-island-shelf-title,
.nomon-island-shelf-slot-label,
.nomon-island-shelf-preview-title,
.nomon-island-shelf-preview-body,
.nomon-island-osd-droplet-icon,
.nomon-island-osd-droplet-pct,
.nomon-island-osd-droplet-status,
.nomon-island-quick-icon,
.nomon-island-quick-pct,
.nomon-island-salah-hijri,
.nomon-island-salah-time {
    color: ${c.inkPrimary};
}`,
        `.nomon-island-media-artist,
.nomon-island-media-time,
.nomon-island-notif-body,
.nomon-island-shelf-count,
.nomon-island-shelf-preview-footer,
.nomon-island-salah-name {
    color: ${c.inkMuted};
}`,
        `.nomon-island-workspace-badge,
.nomon-island-icon-btn,
.nomon-island-ctrl-btn,
.nomon-island-salah-slot,
.nomon-island-salah-countdown {
    background-color: ${c.surfaceControl};
    border-color: ${c.borderCard};
    color: ${c.inkPrimary};
}`,
        `.nomon-island-workspace-badge:hover,
.nomon-island-icon-btn:hover,
.nomon-island-ctrl-btn:hover,
.nomon-island-workspace-pill:hover,
.nomon-island-inset-btn:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkHighlight};
}`,
        `.nomon-island-workspace-dot {
    background-color: ${c.inkDisabled};
}`,
        `.nomon-island-workspace-pill,
.nomon-island-inset-btn {
    color: ${c.inkSecondary};
}`,
        `.nomon-island-inset-btn-active {
    background-color: ${accentTint};
    border-color: ${accentBorder};
    color: ${c.inkHighlight};
}`,
        `.nomon-island-inset-btn-active:hover {
    background-color: ${accentAlpha(c, isLight ? 0.24 : 0.30)};
    color: ${c.inkHighlight};
}`,
        `.nomon-island-salah-slot-active {
    background-color: ${accentTint};
    border-color: ${accentBorder};
}`,
        `.nomon-island-salah-slot-active .nomon-island-salah-name,
.nomon-island-salah-slot-active .nomon-island-salah-time {
    color: ${c.inkHighlight};
}`,
        `.nomon-island-micro-dot-active,
.nomon-island-workspace-dot-active,
.nomon-island-icon-btn-active,
.nomon-island-workspace-pill-active,
.nomon-island-mini-action-btn-active,
.nomon-island-focus-btn-active,
.nomon-island-ctrl-btn-primary,
.nomon-island-output-toggle-btn-active,
.nomon-island-bluetooth-toggle-btn-active,
.nomon-island-bluetooth-power-btn-active,
.nomon-island-audio-device-btn-active {
    background-color: ${c.activeBg};
    color: ${c.inkOnActive};
}`,
        `.nomon-island-icon-btn-active:hover,
.nomon-island-workspace-pill-active:hover,
.nomon-island-mini-action-btn-active:hover,
.nomon-island-focus-btn-active:hover,
.nomon-island-ctrl-btn-primary:hover,
.nomon-island-output-toggle-btn-active:hover,
.nomon-island-bluetooth-toggle-btn-active:hover,
.nomon-island-audio-device-btn-active:hover {
    background-color: ${c.activeBgHover};
    color: ${c.inkOnActive};
}`,
        `.nomon-island-pill-quick-btn-active {
    background-color: ${accentTint};
    color: ${c.focusAccent};
    border-color: ${accentBorder};
}`,
        `.nomon-island-micro-status-notification,
.nomon-island-notif-badge-dot {
    background-color: ${c.focusAccent};
}`,
        `.nomon-island-shelf-slot-pinned {
    border-color: ${accentBorder};
}`,
        `.nomon-island-shelf-slot-pin-active {
    color: ${c.focusAccent};
}`,
        `.nomon-island-shelf-drop-slot-hover {
    background-color: ${accentTint};
    border-color: ${accentBorder};
}`,
        `.nomon-island-slider {
    color: ${c.inkPrimary};
    -barlevel-background-color: ${sliderTrack};
    -barlevel-active-background-color: ${c.activeBg};
}`,
        `.nomon-island-slider:focus,
.nomon-island-media-seek-slider {
    -barlevel-active-background-color: ${c.focusAccent};
}`,
        `.nomon-island-pill-quick-btn:focus,
.nomon-island-workspace-badge:focus,
.nomon-island-icon-btn:focus,
.nomon-island-workspace-pill:focus,
.nomon-island-mini-action-btn:focus,
.nomon-island-chip:focus,
.nomon-island-ctrl-btn:focus,
.nomon-island-notif-row:focus,
.nomon-island-notif-action-btn:focus,
.nomon-island-shelf-slot-main:focus {
    box-shadow: ${focusShadow};
}`,
        `.nomon-island-bt-badge {
    border-color: ${accentBorder};
    color: ${c.focusAccent};
}`,
    ];

    if (isHc) {
        blocks.push(`.nomon-island-pill,
.nomon-island-pill-expanded,
.nomon-island-shelf-section,
.nomon-island-media-card,
.nomon-island-quick-row,
.nomon-island-salah-card {
    border-width: ${borderWidth};
    border-color: ${c.borderExpanded};
}`);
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
.nomon-clip-chip:focus,
.nomon-clip-detail-btn:focus {
    border-color: ${focusBorder};
    box-shadow: inset 0 0 0 1px ${focusBorder};
}

.nomon-clip-icon-btn,
.nomon-clip-detail-btn {
    background-color: ${c.surfaceControl};
    border: ${borderWidth} solid ${c.borderCard};
    color: ${c.inkPrimary};
}

.nomon-clip-icon-btn:hover,
.nomon-clip-detail-btn:hover {
    background-color: ${c.surfaceControlHover};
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
.nomon-clip-detail-image-meta {
    color: ${c.inkMuted};
}

.nomon-clip-detail-scroll {
    background-color: ${c.surfaceDisabled};
    border-color: ${c.borderSubtle};
}

.nomon-clip-row-btn {
    color: ${c.inkMuted};
}

.nomon-clip-row-btn:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkPrimary};
}

.nomon-clip-item-selected .nomon-clip-row-btn {
    color: ${c.inkSecondary};
}

.nomon-clip-item-selected .nomon-clip-row-btn:hover {
    background-color: ${c.surfaceControlHover};
    color: ${c.inkHighlight};
}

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

    return `/* Generated runtime theme overrides for Nomon Focus */
.nomon-focus-capsule,
.nomon-focus-break-card,
.nomon-focus-break-banner {
    background-color: ${c.surfaceBase};
    border: ${borderWidth} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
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
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';

    return `/* Generated runtime theme overrides for Nomon File */
.nomon-file-center-pill,
.nomon-file-tooltip,
.nomon-file-drop-capsule {
    background-color: ${c.surfaceBase};
    border: ${borderWidth} solid ${c.borderExpanded};
    color: ${c.inkPrimary};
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

const BUILDERS = Object.freeze({
    island: buildIslandOverrideCss,
    clip: buildClipOverrideCss,
    command: buildCommandOverrideCss,
    focus: buildFocusOverrideCss,
    file: buildFileOverrideCss,
    inset: buildInsetOverrideCss,
    touchpad: buildTouchpadOverrideCss,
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
