/**
 * shared/shellThemeCssLogic.js
 *
 * Pure CSS override generator for GNOME Shell `St` stylesheets.
 * Every emitted selector is strictly scoped to `.nomon-<slug>-*` to satisfy
 * conflict-free CSS rules and scripts/check.sh validation.
 *
 * Zero gi://, resource:///, ui/, or services/ imports.
 */

import {hexToRgb, rgbaString} from './themeLogic.js';

function accentAlpha(colors, alpha) {
    const rgb = hexToRgb(colors.focusAccent);
    return rgbaString(rgb, alpha);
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

    const blocks = [
        `/* Generated runtime theme overrides for Nomon Island */`,
        `.nomon-island-pill,
.nomon-island-pill-expanded,
.nomon-island-pill-micro {
    background-color: ${c.surfaceBase};
    border-color: ${isHc ? c.borderExpanded : c.borderExpanded};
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
.nomon-island-shelf-section {
    background-color: ${c.surfaceCard};
    border-color: ${c.borderCard};
    color: ${c.inkPrimary};
}`,
        `.nomon-island-unified-divider {
    background-color: ${c.borderCard};
}`,
        `.nomon-island-media-title,
.nomon-island-notif-heading,
.nomon-island-notif-title,
.nomon-island-shelf-title,
.nomon-island-shelf-slot-label,
.nomon-island-shelf-preview-title,
.nomon-island-shelf-preview-body,
.nomon-island-osd-droplet-icon,
.nomon-island-osd-droplet-pct,
.nomon-island-osd-droplet-status {
    color: ${c.inkPrimary};
}`,
        `.nomon-island-media-artist,
.nomon-island-media-time,
.nomon-island-notif-body,
.nomon-island-shelf-count,
.nomon-island-shelf-preview-footer {
    color: ${c.inkMuted};
}`,
        `.nomon-island-micro-dot-active,
.nomon-island-workspace-dot-active,
.nomon-island-icon-btn-active,
.nomon-island-workspace-pill-active,
.nomon-island-mini-action-btn-active,
.nomon-island-focus-btn-active,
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
.nomon-island-media-card {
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

.nomon-focus-icon-btn:hover,
.nomon-focus-extend-btn:hover,
.nomon-focus-break-secondary-btn:hover,
.nomon-focus-break-banner-btn:hover {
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
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '3px' : '2px';
    const previewBg = accentAlpha(c, isHc ? 0.30 : 0.22);
    const swapBg = accentAlpha(c, isHc ? 0.36 : 0.28);
    const previewBorder = accentAlpha(c, isHc ? 1.0 : 0.88);
    const labelBg = c.surfaceMenu;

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
    background-color: ${c.surfaceCard};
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
    const isHc = Boolean(resolvedTheme.highContrast);
    const borderWidth = isHc ? '2px' : '1px';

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
.nomon-touchpad-tile-active .nomon-touchpad-tile-key {
    color: ${c.inkOnActive};
}

.nomon-touchpad-finger-dot {
    background-color: ${c.focusAccent};
    border-color: ${c.inkHighlight};
}

.nomon-touchpad-level-track {
    background-color: ${c.surfaceControlHover};
}

.nomon-touchpad-level-fill,
.nomon-touchpad-edge-fill {
    background-color: ${c.focusAccent};
}
`;
}

const BUILDERS = Object.freeze({
    island: buildIslandOverrideCss,
    clip: buildClipOverrideCss,
    focus: buildFocusOverrideCss,
    file: buildFileOverrideCss,
    inset: buildInsetOverrideCss,
    touchpad: buildTouchpadOverrideCss,
});

/**
 * Generates a scoped `.nomon-<slug>-*` CSS override stylesheet for the given
 * extension slug and resolved theme object. Returns `''` when no runtime
 * override is needed.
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
    return builder(resolvedTheme);
}
