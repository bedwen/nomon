/**
 * tools/manager/styles.js
 *
 * Scoped dark-glass / capsule CSS for Nomon Manager layered cleanly on top of
 * Libadwaita (Adw). All classes are strictly prefixed with `.nomon-manager-*`.
 */

import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

export const MANAGER_CSS = `
/* Nomon Manager — Dark Glass & Capsule Aesthetic */

.nomon-manager-window {
    background-color: #0e1015;
}

.nomon-manager-sidebar {
    background-color: rgba(14, 16, 22, 0.94);
    border-right: 1px solid rgba(255, 255, 255, 0.07);
}

.nomon-manager-sidebar-list {
    background-color: transparent;
    padding: 8px;
}

.nomon-manager-sidebar-row {
    border-radius: 12px;
    padding: 8px 10px;
    margin: 2px 0;
    border: 1px solid transparent;
    transition: background-color 140ms ease, border-color 140ms ease;
}

.nomon-manager-sidebar-row:hover {
    background-color: rgba(255, 255, 255, 0.05);
}

.nomon-manager-sidebar-row:selected {
    background-color: rgba(120, 174, 237, 0.14);
    border-color: rgba(120, 174, 237, 0.34);
}

.nomon-manager-sidebar-title {
    font-weight: 600;
}

.nomon-manager-sidebar-version {
    font-size: 0.82em;
    opacity: 0.62;
}

/* Status capsule pills */
.nomon-manager-pill {
    border-radius: 999px;
    padding: 2px 9px;
    font-size: 0.78em;
    font-weight: 600;
    border: 1px solid rgba(255, 255, 255, 0.10);
}

.nomon-manager-pill-enabled {
    background-color: rgba(48, 209, 88, 0.18);
    border-color: rgba(48, 209, 88, 0.42);
    color: #5be07d;
}

.nomon-manager-pill-disabled {
    background-color: rgba(255, 255, 255, 0.07);
    border-color: rgba(255, 255, 255, 0.14);
    color: rgba(245, 245, 247, 0.78);
}

.nomon-manager-pill-error {
    background-color: rgba(255, 69, 58, 0.20);
    border-color: rgba(255, 69, 58, 0.45);
    color: #ff6961;
}

.nomon-manager-pill-warning {
    background-color: rgba(255, 159, 10, 0.18);
    border-color: rgba(255, 159, 10, 0.42);
    color: #ffb340;
}

.nomon-manager-pill-muted {
    background-color: rgba(255, 255, 255, 0.04);
    border-color: rgba(255, 255, 255, 0.10);
    color: rgba(245, 245, 247, 0.58);
}

/* Detail preview card frame */
.nomon-manager-preview-frame {
    background-color: #0a0a0c;
    border: 1px solid rgba(255, 255, 255, 0.10);
    border-radius: 18px;
    padding: 12px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
}

.nomon-manager-preview-caption {
    font-size: 0.84em;
    opacity: 0.72;
}

.nomon-manager-preview-tag {
    border-radius: 999px;
    padding: 2px 8px;
    font-size: 0.74em;
    font-weight: 600;
    background-color: rgba(120, 174, 237, 0.16);
    border: 1px solid rgba(120, 174, 237, 0.32);
    color: #8cc0f8;
}

/* Extension hero header */
.nomon-manager-hero-card {
    background-color: rgba(18, 21, 29, 0.86);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 16px;
    padding: 16px 18px;
}

.nomon-manager-uuid {
    font-family: monospace;
    font-size: 0.84em;
    opacity: 0.68;
}

.nomon-manager-error-box {
    background-color: rgba(255, 69, 58, 0.12);
    border: 1px solid rgba(255, 69, 58, 0.34);
    border-radius: 12px;
    padding: 10px 14px;
    color: #ff857e;
}
`;

/**
 * Installs scoped Nomon Manager CSS on the default GDK display and registers
 * automatic cleanup with the provided ResourceTracker.
 *
 * @param {import('../../shared/lifecycle.js').ResourceTracker} tracker
 * @returns {Gtk.CssProvider|null}
 */
export function installManagerStyles(tracker) {
    const display = Gdk.Display.get_default();
    if (!display)
        return null;

    const provider = new Gtk.CssProvider();
    if (typeof provider.load_from_string === 'function')
        provider.load_from_string(MANAGER_CSS);
    else
        provider.load_from_data(MANAGER_CSS, -1);

    Gtk.StyleContext.add_provider_for_display(
        display,
        provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    );

    tracker.addCleanup(() => {
        try {
            Gtk.StyleContext.remove_provider_for_display(display, provider);
        } catch {
            // Display already closed during shutdown
        }
    });

    return provider;
}
