/**
 * tools/manager/ui/styles.js
 *
 * Scoped .nomon-manager-* GTK 4 / Libadwaita CSS derived directly from
 * shared/designTokens.js (DESIGN.md).
 */

import {NOMON_DESIGN_TOKENS} from '../../../shared/designTokens.js';

/**
 * Generates scoped GTK 4 CSS for Nomon Manager using shared design tokens.
 *
 * @param {typeof NOMON_DESIGN_TOKENS} [tokens=NOMON_DESIGN_TOKENS]
 * @returns {string}
 */
export function buildManagerCss(tokens = NOMON_DESIGN_TOKENS) {
    const {colors, radii, spacing, motion} = tokens;
    const windowRadius = 20;

    return `
window.nomon-manager-window {
    background-color: ${colors.surfaceBase};
    color: ${colors.inkPrimary};
    border-radius: ${windowRadius}px;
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
    padding: 10px 12px 10px 10px;
    background-color: transparent;
    border: 1px solid transparent;
    transition: background-color ${motion.stateMs}ms ease, border-color ${motion.stateMs}ms ease;
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:hover {
    background-color: ${colors.surfaceCard};
    border-color: ${colors.borderCard};
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:selected {
    background-color: rgba(255, 255, 255, 0.13);
    border-color: rgba(255, 255, 255, 0.24);
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:selected:hover {
    background-color: rgba(255, 255, 255, 0.16);
    border-color: rgba(255, 255, 255, 0.28);
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:focus-visible {
    outline: 2px solid ${colors.focusRing};
    outline-offset: -2px;
}

.nomon-manager-row-indicator {
    min-width: 3px;
    min-height: 22px;
    border-radius: ${radii.pill}px;
    background-color: ${colors.inkHighlight};
    opacity: 0;
    transition: opacity ${motion.stateMs}ms ease;
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:selected .nomon-manager-row-indicator {
    opacity: 1;
}

.nomon-manager-row-title {
    color: ${colors.inkSecondary};
    font-weight: 600;
    font-size: 10.5pt;
}

.nomon-manager-sidebar-list > row.nomon-manager-ext-row:selected .nomon-manager-row-title {
    color: ${colors.inkHighlight};
}

.nomon-manager-row-meta {
    color: ${colors.inkMuted};
    font-size: 8.5pt;
}

.nomon-manager-pill {
    border-radius: ${radii.pill}px;
    padding: 2px 9px;
    font-size: 8pt;
    font-weight: 600;
    letter-spacing: 0.2px;
}

.nomon-manager-pill-enabled {
    background-color: ${colors.activeBg};
    color: ${colors.inkOnActive};
}

.nomon-manager-pill-disabled {
    background-color: ${colors.surfaceControl};
    color: ${colors.inkSecondary};
    border: 1px solid ${colors.borderCard};
}

.nomon-manager-pill-error {
    background-color: rgba(255, 69, 58, 0.18);
    color: ${colors.semanticDanger};
    border: 1px solid rgba(255, 69, 58, 0.42);
}

.nomon-manager-pill-warning {
    background-color: rgba(255, 159, 10, 0.16);
    color: ${colors.semanticWarning};
    border: 1px solid rgba(255, 159, 10, 0.38);
}

.nomon-manager-pill-neutral {
    background-color: ${colors.surfaceDisabled};
    color: ${colors.inkMuted};
    border: 1px solid ${colors.borderSubtle};
}

.nomon-manager-version-pill {
    border-radius: ${radii.pill}px;
    padding: 2px 8px;
    font-size: 8pt;
    font-weight: 600;
    background-color: ${colors.surfaceCard};
    color: ${colors.inkSecondary};
    border: 1px solid ${colors.borderCard};
}

.nomon-manager-preview-card {
    background-color: ${colors.surfaceCard};
    border: 1px solid ${colors.borderExpanded};
    border-radius: ${radii.expanded}px;
    padding: 12px;
}

.nomon-manager-hero-card {
    background-color: ${colors.surfaceCard};
    border: 1px solid ${colors.borderCard};
    border-radius: ${radii.compact}px;
    padding: 16px 18px;
}

.nomon-manager-window .boxed-list {
    border-radius: ${radii.compact}px;
    background-color: ${colors.surfaceCard};
    border: 1px solid ${colors.borderCard};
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
    font-size: 16pt;
    font-weight: 700;
}

.nomon-manager-hero-uuid {
    color: ${colors.inkMuted};
    font-family: monospace;
    font-size: 9pt;
}

.nomon-manager-hero-description {
    color: ${colors.inkSecondary};
    font-size: 10pt;
}

.nomon-manager-error-card {
    background-color: rgba(255, 69, 58, 0.10);
    border: 1px solid rgba(255, 69, 58, 0.36);
    border-radius: ${radii.card}px;
    padding: 12px 14px;
}

.nomon-manager-error-title {
    color: ${colors.semanticDanger};
    font-weight: 700;
    font-size: 9.5pt;
}

.nomon-manager-error-body {
    color: ${colors.inkPrimary};
    font-family: monospace;
    font-size: 8.5pt;
}

.nomon-manager-section-label {
    color: ${colors.inkMuted};
    font-size: 8.5pt;
    font-weight: 600;
    letter-spacing: 0.4px;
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
`;
}
