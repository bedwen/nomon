/**
 * tools/manager/previewRegistry.js
 *
 * Open/Closed SOLID registry and factory for extension desktop previews.
 * Future Nomon extensions can register a custom Cairo preview renderer without
 * modifying core UI classes.
 */

import {
    drawFramePreview,
    drawGenericNomonPreview,
    drawInsetPreview,
    drawIslandPreview,
} from './previewRenderers.js';

export const GENERIC_PREVIEW_DESCRIPTOR = Object.freeze({
    id: 'generic',
    title: 'Nomon Desktop Preview',
    caption: 'GNOME Shell extension preview',
    draw: drawGenericNomonPreview,
});

/**
 * Registry mapping extension UUIDs to Cairo preview renderer descriptors.
 */
export class PreviewRegistry {
    constructor(fallback = GENERIC_PREVIEW_DESCRIPTOR) {
        if (!fallback || typeof fallback.draw !== 'function')
            throw new TypeError('PreviewRegistry fallback must provide a draw(cr, width, height, ext) function');

        this._fallback = Object.freeze({
            id: fallback.id || 'generic',
            title: fallback.title || 'Nomon Desktop Preview',
            caption: fallback.caption || 'GNOME Shell extension preview',
            draw: fallback.draw,
        });
        this._renderers = new Map();
    }

    /**
     * Registers a preview renderer for a specific extension UUID.
     * Accepts either a draw function or a descriptor object `{id, title, caption, draw}`.
     *
     * @param {string} uuid
     * @param {Function|{id?: string, title?: string, caption?: string, draw: Function}} renderer
     * @returns {this}
     */
    register(uuid, renderer) {
        if (typeof uuid !== 'string' || !uuid.trim())
            throw new TypeError('PreviewRegistry.register() requires a non-empty UUID string');

        const key = uuid.trim();
        const descriptor = typeof renderer === 'function'
            ? {id: key, title: key, caption: 'Extension preview', draw: renderer}
            : renderer;

        if (!descriptor || typeof descriptor.draw !== 'function')
            throw new TypeError(`Preview renderer for "${key}" must provide a draw() function`);

        this._renderers.set(key, Object.freeze({
            id: descriptor.id || key,
            title: descriptor.title || key,
            caption: descriptor.caption || 'Extension preview',
            draw: descriptor.draw,
        }));
        return this;
    }

    /**
     * Removes a registered renderer for the given UUID.
     *
     * @param {string} uuid
     * @returns {boolean}
     */
    unregister(uuid) {
        if (typeof uuid !== 'string')
            return false;
        return this._renderers.delete(uuid.trim());
    }

    /**
     * Returns true if a dedicated preview renderer is registered for the UUID.
     *
     * @param {string} uuid
     * @returns {boolean}
     */
    has(uuid) {
        if (typeof uuid !== 'string')
            return false;
        return this._renderers.has(uuid.trim());
    }

    /**
     * Lists all explicitly registered extension UUIDs.
     *
     * @returns {string[]}
     */
    listRegisteredUuids() {
        return Array.from(this._renderers.keys());
    }

    /**
     * Resolves the preview descriptor for a UUID, falling back to the generic
     * Nomon desktop preview when no dedicated renderer is registered.
     *
     * @param {string|null|undefined} uuid
     * @returns {{id: string, title: string, caption: string, draw: Function, isFallback: boolean}}
     */
    resolve(uuid) {
        const key = typeof uuid === 'string' ? uuid.trim() : '';
        const found = key ? this._renderers.get(key) : null;
        if (found)
            return {...found, isFallback: false};
        return {...this._fallback, isFallback: true};
    }
}

/**
 * Factory creating a PreviewRegistry pre-populated with built-in Nomon ecosystem
 * extension previews (`island@nomon.local`, `inset@nomon.local`, `frame@nomon.local`).
 *
 * @returns {PreviewRegistry}
 */
export function createDefaultPreviewRegistry() {
    const registry = new PreviewRegistry();

    registry.register('island@nomon.local', {
        id: 'island',
        title: 'Dynamic Island',
        caption: 'Floating dark-glass top capsule with live media, clock, and workspace pills',
        draw: drawIslandPreview,
    });

    registry.register('inset@nomon.local', {
        id: 'inset',
        title: 'Padded Window Inset',
        caption: 'macOS-style uniform outer and inner margins around floating desktop windows',
        draw: drawInsetPreview,
    });

    registry.register('frame@nomon.local', {
        id: 'frame',
        title: 'Gap-Aware Tiling Frame',
        caption: 'Structured gap-aware tiling with crisp active-window framing',
        draw: drawFramePreview,
    });

    return registry;
}

export const defaultPreviewRegistry = createDefaultPreviewRegistry();
