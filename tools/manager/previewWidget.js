/**
 * tools/manager/previewWidget.js
 *
 * HiDPI-friendly GTK 4 DrawingArea card rendering pure Cairo mini GNOME
 * desktop vector previews inside a rounded dark-glass Nomon frame.
 */

import Gtk from 'gi://Gtk?version=4.0';

import {defaultPreviewRegistry} from './previewRegistry.js';

/**
 * Rounded dark-glass preview card for the currently selected extension.
 */
export class DesktopPreviewCard {
    constructor(registry = defaultPreviewRegistry) {
        this._registry = registry;
        this._extension = null;
        this._descriptor = registry.resolve(null);

        this._frame = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
            css_classes: ['nomon-manager-preview-frame'],
        });

        this._drawingArea = new Gtk.DrawingArea({
            hexpand: true,
            content_width: 440,
            content_height: 224,
        });
        this._drawingArea.set_draw_func((_area, cr, width, height) => {
            try {
                this._descriptor.draw(cr, width, height, this._extension);
            } catch (err) {
                console.error('[Nomon Manager] Preview draw error:', err);
            }
        });
        this._frame.append(this._drawingArea);

        const footer = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            margin_start: 4,
            margin_end: 4,
        });

        this._tagLabel = new Gtk.Label({
            label: this._descriptor.title,
            css_classes: ['nomon-manager-preview-tag'],
            valign: Gtk.Align.CENTER,
        });
        footer.append(this._tagLabel);

        this._captionLabel = new Gtk.Label({
            label: this._descriptor.caption,
            xalign: 0,
            hexpand: true,
            ellipsize: 3, // Pango.EllipsizeMode.END
            css_classes: ['nomon-manager-preview-caption'],
            valign: Gtk.Align.CENTER,
        });
        footer.append(this._captionLabel);

        this._frame.append(footer);
    }

    get widget() {
        return this._frame;
    }

    /**
     * Updates the preview card to render the given extension model.
     *
     * @param {object|null} extension
     */
    setExtension(extension) {
        this._extension = extension ?? null;
        this._descriptor = this._registry.resolve(extension?.uuid);
        this._tagLabel.set_label(this._descriptor.title);
        this._captionLabel.set_label(this._descriptor.caption);
        this._drawingArea.queue_draw();
    }
}
