/**
 * tools/manager/ui/previewCard.js
 *
 * Rounded dark-glass Gtk.DrawingArea card that delegates Cairo rendering
 * to the injected PreviewRegistry (Open/Closed Principle).
 */

import Gtk from 'gi://Gtk?version=4.0';

import {formatManagerDisplayName} from '../logic/extensionModel.js';

export class PreviewCard {
    /**
     * @param {import('../logic/previewRegistry.js').PreviewRegistry} registry
     */
    constructor(registry) {
        this._registry = registry;
        this._extension = null;
        this._lastRenderKey = null;
        this._lastTooltip = null;

        this._drawingArea = new Gtk.DrawingArea({
            hexpand: true,
            vexpand: false,
            content_width: 440,
            content_height: 224,
            accessible_role: Gtk.AccessibleRole.IMG,
        });

        this._drawingArea.set_draw_func((_area, cr, width, height) => {
            const uuid = this._extension?.uuid ?? null;
            const renderer = this._registry.resolve(uuid);
            try {
                renderer(cr, width, height, {extension: this._extension});
            } catch (err) {
                console.error(`[Nomon Manager] Preview draw error (${uuid ?? 'fallback'}):`, err);
            }
        });

        this._frame = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            hexpand: true,
            css_classes: ['nomon-manager-preview-card'],
        });
        this._frame.append(this._drawingArea);
    }

    get widget() {
        return this._frame;
    }

    setExtension(extension) {
        this._extension = extension ?? null;
        const uuid = this._extension?.uuid ?? null;
        const isActive = Boolean(this._extension?.status?.isActive);
        const nextRenderKey = `${uuid ?? ''}:${isActive ? '1' : '0'}`;

        let nextTooltip = 'Desktop preview';
        if (this._extension) {
            const displayName = this._extension.displayName ||
                formatManagerDisplayName(this._extension.name) ||
                this._extension.name;
            nextTooltip = `Desktop preview for ${displayName}`;
        }

        if (nextTooltip !== this._lastTooltip) {
            this._lastTooltip = nextTooltip;
            this._drawingArea.set_tooltip_text(nextTooltip);
        }

        if (nextRenderKey !== this._lastRenderKey) {
            this._lastRenderKey = nextRenderKey;
            this._drawingArea.queue_draw();
        }
    }

    dispose() {
        try {
            this._drawingArea.set_draw_func(null);
        } catch {
            // Widget already finalized
        }
        this._extension = null;
        this._lastRenderKey = null;
        this._lastTooltip = null;
    }
}
