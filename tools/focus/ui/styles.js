/**
 * tools/focus/ui/styles.js
 *
 * Obsidian GTK 4 CSS provider derived from shared/designTokens.js and DESIGN.md.
 */

import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {NOMON_COLORS} from '../../../shared/designTokens.js';

const FOCUS_APP_CSS = `
window.nomon-focus-window {
    background-color: ${NOMON_COLORS.surfaceBase};
    color: ${NOMON_COLORS.inkPrimary};
}

.nomon-focus-card {
    background-color: ${NOMON_COLORS.surfaceCard};
    border: 1px solid ${NOMON_COLORS.borderCard};
    border-radius: 14px;
    padding: 14px;
}

.nomon-focus-divider {
    background-color: rgba(255, 255, 255, 0.06);
    min-height: 1px;
    margin: 4px 0;
}

button.nomon-focus-nav-btn {
    background: none;
    background-image: none;
    border: none;
    box-shadow: none;
    padding: 4px 2px;
    min-height: 0;
    min-width: 0;
    font-size: 13px;
    font-weight: 500;
    color: rgba(245, 245, 247, 0.48);
    transition: color 120ms ease;
}

button.nomon-focus-nav-btn:hover {
    background: none;
    color: ${NOMON_COLORS.inkPrimary};
}

button.nomon-focus-nav-btn-active {
    color: ${NOMON_COLORS.inkHighlight};
    font-weight: 600;
}

.nomon-focus-nav-sep {
    color: rgba(245, 245, 247, 0.22);
    font-size: 12px;
}

menubutton.nomon-focus-dropdown-btn > button {
    background-color: ${NOMON_COLORS.surfaceCard};
    color: ${NOMON_COLORS.inkPrimary};
    border: 1px solid ${NOMON_COLORS.borderCard};
    border-radius: 10px;
    padding: 8px 12px;
    font-size: 13px;
    font-weight: 500;
}

menubutton.nomon-focus-dropdown-btn > button:hover {
    background-color: ${NOMON_COLORS.surfaceControlHover};
    border-color: rgba(255, 255, 255, 0.16);
}

.nomon-focus-dropdown-chevron {
    color: ${NOMON_COLORS.inkMuted};
}

popover.nomon-focus-popover > contents {
    background-color: #121216;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
    padding: 0;
    box-shadow: 0 16px 38px rgba(0, 0, 0, 0.62);
}

button.nomon-focus-dropdown-item {
    background: none;
    background-image: none;
    border: none;
    border-radius: 8px;
    padding: 6px 10px;
    color: ${NOMON_COLORS.inkSecondary};
    font-size: 12px;
    font-weight: 500;
}

button.nomon-focus-dropdown-item:hover {
    background-color: rgba(255, 255, 255, 0.08);
    color: ${NOMON_COLORS.inkHighlight};
}

button.nomon-focus-dropdown-item-active {
    background-color: rgba(255, 255, 255, 0.10);
    color: ${NOMON_COLORS.inkHighlight};
    font-weight: 600;
}

.nomon-focus-dropdown-check {
    color: ${NOMON_COLORS.focusAccent};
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
    background-color: ${NOMON_COLORS.surfaceControl};
    color: ${NOMON_COLORS.inkPrimary};
}

button.nomon-focus-dropdown-add-btn:hover {
    background-color: ${NOMON_COLORS.surfaceControlHover};
}

.nomon-focus-phase-bar {
    background-color: ${NOMON_COLORS.surfaceCard};
    border: 1px solid ${NOMON_COLORS.borderCard};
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
    color: ${NOMON_COLORS.inkSecondary};
    transition: background-color 120ms ease, color 120ms ease;
}

button.nomon-focus-chip:hover {
    background-color: ${NOMON_COLORS.surfaceControlHover};
    color: ${NOMON_COLORS.inkHighlight};
}

button.nomon-focus-chip-active {
    background-color: ${NOMON_COLORS.activeBg};
    color: ${NOMON_COLORS.inkOnActive};
}

button.nomon-focus-chip-active:hover {
    background-color: ${NOMON_COLORS.activeBgHover};
    color: ${NOMON_COLORS.inkOnActive};
}

button.nomon-focus-primary-btn {
    background-color: ${NOMON_COLORS.activeBg};
    color: ${NOMON_COLORS.inkOnActive};
    border-radius: 999px;
    padding: 10px 26px;
    font-size: 14px;
    font-weight: 600;
}

button.nomon-focus-primary-btn:hover {
    background-color: ${NOMON_COLORS.activeBgHover};
    color: ${NOMON_COLORS.inkOnActive};
}

button.nomon-focus-secondary-btn {
    background-color: ${NOMON_COLORS.surfaceControl};
    color: ${NOMON_COLORS.inkPrimary};
    border-radius: 999px;
    border: 1px solid ${NOMON_COLORS.borderCard};
    padding: 10px 14px;
}

button.nomon-focus-secondary-btn:hover {
    background-color: ${NOMON_COLORS.surfaceControlHover};
}

button.nomon-focus-tag-chip {
    background-color: ${NOMON_COLORS.surfaceControl};
    color: ${NOMON_COLORS.inkSecondary};
    border-radius: 999px;
    border: 1px solid ${NOMON_COLORS.borderSubtle};
    padding: 4px 10px;
    font-size: 11px;
    font-weight: 600;
}

button.nomon-focus-tag-chip-active {
    background-color: ${NOMON_COLORS.activeBg};
    color: ${NOMON_COLORS.inkOnActive};
}

.nomon-focus-kpi-value {
    font-size: 22px;
    font-weight: 700;
    color: ${NOMON_COLORS.inkHighlight};
    font-feature-settings: "tnum";
}

.nomon-focus-kpi-label {
    font-size: 11px;
    font-weight: 600;
    color: ${NOMON_COLORS.inkMuted};
}

.nomon-focus-section-title {
    font-size: 13px;
    font-weight: 600;
    color: ${NOMON_COLORS.inkPrimary};
}

.nomon-focus-muted {
    font-size: 12px;
    color: ${NOMON_COLORS.inkMuted};
}
`;

export function installFocusAppStyles() {
    const display = Gdk.Display.get_default();
    if (!display)
        return null;

    const provider = new Gtk.CssProvider();
    provider.load_from_string(FOCUS_APP_CSS);
    Gtk.StyleContext.add_provider_for_display(
        display,
        provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    );
    return provider;
}
