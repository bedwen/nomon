/**
 * tools/manager/ui/previewCard.js
 *
 * Rounded dark-glass Gtk.DrawingArea card that delegates Cairo rendering
 * to the injected PreviewRegistry (Open/Closed Principle).
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {resolveThemeState} from '../../../shared/designTokens.js';
import {setAccessibleLabel} from '../../../shared/gtkA11y.js';
import {formatManagerDisplayName} from '../logic/extensionModel.js';

function resolveInitialTheme(themeState) {
    if (themeState !== null && themeState !== undefined)
        return resolveThemeState(themeState);
    try {
        const styleManager = Adw.StyleManager?.get_default?.();
        if (styleManager)
            return resolveThemeState(styleManager);
    } catch {
        // Fall back to default theme state in headless test environments
    }
    return resolveThemeState(null);
}

export class PreviewCard {
    /**
     * @param {import('../logic/previewRegistry.js').PreviewRegistry} registry
     * @param {object|null} [themeState=null]
     */
    constructor(registry, themeState = null) {
        this._registry = registry;
        this._extension = null;
        this._themeState = resolveInitialTheme(themeState);
        this._lastRenderKey = null;
        this._lastTooltip = null;

        this._drawingArea = new Gtk.DrawingArea({
            hexpand: true,
            vexpand: false,
            content_width: 440,
            content_height: 224,
            accessible_role: Gtk.AccessibleRole.IMG,
        });
        setAccessibleLabel(this._drawingArea, 'Desktop preview');

        this._drawingArea.set_draw_func((_area, cr, width, height) => {
            const uuid = this._extension?.uuid ?? null;
            const renderer = this._registry.resolve(uuid);
            const theme = resolveThemeState(this._themeState);
            try {
                renderer(cr, width, height, {extension: this._extension, theme});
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

    _buildRenderKey(extension, themeState) {
        const uuid = extension?.uuid ?? null;
        const isActive = Boolean(extension?.status?.isActive);
        const theme = resolveThemeState(themeState);
        return `${uuid ?? ''}:${isActive ? '1' : '0'}:${theme.variant}`;
    }

    setTheme(themeState) {
        const nextTheme = resolveThemeState(themeState);
        const prevVariant = this._themeState?.variant ?? null;
        this._themeState = nextTheme;
        if (nextTheme.variant !== prevVariant) {
            this._lastRenderKey = this._buildRenderKey(this._extension, nextTheme);
            this._drawingArea.queue_draw();
        }
    }

    setExtension(extension) {
        this._extension = extension ?? null;
        const nextRenderKey = this._buildRenderKey(this._extension, this._themeState);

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
            setAccessibleLabel(this._drawingArea, nextTooltip);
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
